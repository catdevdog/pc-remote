// 터치 제스처 → PC 마우스 입력 / 화면 확대
//
// 트랙패드 모드(기본)
//   한 손가락 이동 = 커서 상대 이동, 탭 = 좌클릭, 길게 누른 뒤 이동 = 드래그
//   두 손가락 탭 = 우클릭, 두 손가락 이동 = 스크롤, 핀치 = 화면 확대(커서를 따라감)
// 터치 모드
//   탭 = 그 위치 좌클릭, 끌기 = 그 위치에서 드래그, 길게 누름 = 우클릭
//   두 손가락 탭 = 우클릭, 핀치 = 확대, 두 손가락 이동 = 스크롤(확대 중에는 화면 이동)
// 공통: 세 손가락 탭 = 툴바 열기/닫기
// 실제 마우스(태블릿 등): 모드와 상관없이 포인터 위치 = PC 커서 위치, 버튼·휠은 그대로
import type { InputMsg, MouseButton } from '@pcremote/protocol';

export type ControlMode = 'trackpad' | 'touch';

export interface InputSink {
  move(dx: number, dy: number): void;
  abs(x: number, y: number, reliable?: boolean): void;
  send(msg: InputMsg): void;
}

export interface GestureOptions {
  sink(): InputSink | null;
  mode(): ControlMode;
  /** 화면 좌표 → 영상 안의 0~1 좌표. 영상 밖이면 null */
  toNormalized(clientX: number, clientY: number): { x: number; y: number } | null;
  /** 폰 CSS 1px당 PC 픽셀 수 */
  pcPerCss(): number;
  sensitivity(): number;
  /** 두 손가락 이동을 스크롤 대신 화면 이동으로 쓸지 */
  panInsteadOfScroll(): boolean;
  onPinch(factor: number, cx: number, cy: number): void;
  onPan(dx: number, dy: number): void;
  onThreeFingerTap(): void;
  /** 실제 마우스 입력을 처음 봄 */
  onMouseSeen(): void;
}

/** PointerEvent.buttons 비트 → 버튼 */
const MOUSE_BITS: [number, MouseButton][] = [
  [1, 'left'],
  [2, 'right'],
  [4, 'middle'],
];

const LONG_PRESS_MS = 450;
const MOVE_SLOP_PX = 8;
const TWO_TAP_MS = 280;
const THREE_TAP_MS = 400;
const SCROLL_SLOP_PX = 8;
const PINCH_SLOP_PX = 22;
const WHEEL_PER_PX = 2.5; // 손가락 48px ≈ 휠 한 칸(120)

type Phase = 'idle' | 'pending' | 'move' | 'drag' | 'two' | 'scroll' | 'pan' | 'pinch' | 'three' | 'done';

interface Pt {
  x: number;
  y: number;
  sx: number;
  sy: number;
}

const vibrate = (ms: number) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* 지원 안 함 */
  }
};

export class GestureController {
  private pts = new Map<number, Pt>();
  private phase: Phase = 'idle';
  private lpTimer = 0;
  private multiStart = 0;
  private last: { x: number; y: number } | null = null;
  private startCentroid = { x: 0, y: 0 };
  private startDist = 0;
  private lastDist = 0;
  private wheelAcc = { x: 0, y: 0 };
  // 실제 마우스
  private mouseDown = new Set<MouseButton>();
  private mouseWheel = { x: 0, y: 0 };
  private pendingAbs: { x: number; y: number } | null = null;
  private absRaf = 0;
  /** 마지막 오른쪽 버튼 누름 시각(안드로이드가 오른쪽 클릭을 뒤로가기로도 보내는 경우를 걸러 낸다) */
  lastSecondaryDown = 0;

  constructor(
    private readonly el: HTMLElement,
    private readonly o: GestureOptions,
  ) {
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('contextmenu', this.prevent);
    el.addEventListener('wheel', this.onWheel, { passive: false });
  }

  destroy() {
    this.el.removeEventListener('pointerdown', this.onDown);
    this.el.removeEventListener('pointermove', this.onMove);
    this.el.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('pointercancel', this.onUp);
    this.el.removeEventListener('contextmenu', this.prevent);
    this.el.removeEventListener('wheel', this.onWheel);
    this.clearLongPress();
    cancelAnimationFrame(this.absRaf);
    if (this.phase === 'drag') this.o.sink()?.send({ t: 'btn', b: 'left', down: false });
    this.releaseMouse();
  }

  // ── 실제 마우스 ──────────────────────────────────────────────────
  private releaseMouse() {
    const sink = this.o.sink();
    for (const b of this.mouseDown) sink?.send({ t: 'btn', b, down: false });
    this.mouseDown.clear();
  }

  private flushAbs = () => {
    this.absRaf = 0;
    const p = this.pendingAbs;
    this.pendingAbs = null;
    if (p) this.absAt(p.x, p.y, false);
  };

  /** 눌린 버튼 비트를 비교해 바뀐 것만 보낸다(여러 버튼을 함께 눌러도 맞게) */
  private syncButtons(e: PointerEvent) {
    const sink = this.o.sink();
    if (!sink) return;
    for (const [bit, b] of MOUSE_BITS) {
      const on = (e.buttons & bit) !== 0;
      if (on === this.mouseDown.has(b)) continue;
      if (on) {
        if (b === 'right') this.lastSecondaryDown = performance.now();
        // 누르는 위치를 먼저 정확히 맞춘다
        cancelAnimationFrame(this.absRaf);
        this.pendingAbs = null;
        this.absAt(e.clientX, e.clientY, true);
        this.mouseDown.add(b);
      } else {
        this.absAt(e.clientX, e.clientY, true);
        this.mouseDown.delete(b);
      }
      sink.send({ t: 'btn', b, down: on });
    }
  }

  private onMouse(e: PointerEvent) {
    this.o.onMouseSeen();
    if (e.type === 'pointerdown') {
      e.preventDefault();
      this.el.setPointerCapture(e.pointerId);
    }
    if (e.type === 'pointercancel') {
      this.releaseMouse();
      return;
    }
    if (e.type === 'pointermove' && e.buttons === this.bitsOf()) {
      // 위치만 바뀜: 화면 갱신 주기에 한 번만 보낸다
      this.pendingAbs = { x: e.clientX, y: e.clientY };
      if (!this.absRaf) this.absRaf = requestAnimationFrame(this.flushAbs);
      return;
    }
    this.syncButtons(e);
  }

  private bitsOf() {
    let bits = 0;
    for (const [bit, b] of MOUSE_BITS) if (this.mouseDown.has(b)) bits |= bit;
    return bits;
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const sink = this.o.sink();
    if (!sink) return;
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    let dy = -e.deltaY * unit;
    let dx = e.deltaX * unit;
    // 마우스 휠은 한 번에 크게 온다: 한 칸 = 120으로 맞춘다. 터치패드처럼 잘게 오면 비례해서 쌓는다
    if (e.deltaMode === 0 && Math.abs(dy) >= 40) dy = Math.sign(dy) * Math.max(1, Math.round(Math.abs(dy) / 100)) * 120;
    else dy *= 1.2;
    if (e.deltaMode === 0 && Math.abs(dx) >= 40) dx = Math.sign(dx) * Math.max(1, Math.round(Math.abs(dx) / 100)) * 120;
    else dx *= 1.2;
    this.mouseWheel.y += dy;
    this.mouseWheel.x += dx;
    const wy = Math.trunc(this.mouseWheel.y);
    const wx = Math.trunc(this.mouseWheel.x);
    if (!wy && !wx) return;
    this.mouseWheel.y -= wy;
    this.mouseWheel.x -= wx;
    sink.send({ t: 'wheel', dy: wy, dx: wx });
  };

  private prevent = (e: Event) => e.preventDefault();

  private onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return this.onMouse(e);
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    this.pts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
    const n = this.pts.size;
    if (n === 1) {
      this.phase = 'pending';
      if (this.o.mode() === 'touch') this.absAt(e.clientX, e.clientY, false);
      this.lpTimer = window.setTimeout(this.onLongPress, LONG_PRESS_MS);
    } else if (n === 2) {
      this.clearLongPress();
      if (this.phase === 'drag') return; // 드래그 중 두 번째 손가락은 무시
      this.phase = 'two';
      this.multiStart = e.timeStamp;
      this.last = this.centroid();
      this.startCentroid = this.last;
      this.startDist = this.lastDist = this.distance();
      this.wheelAcc = { x: 0, y: 0 };
    } else if (this.phase !== 'drag') {
      this.clearLongPress();
      if (this.phase !== 'three') this.multiStart = e.timeStamp;
      this.phase = 'three';
    }
  };

  private onLongPress = () => {
    this.lpTimer = 0;
    if (this.phase !== 'pending') return;
    const p = this.pts.values().next().value as Pt | undefined;
    const sink = this.o.sink();
    if (!p || !sink) return;
    vibrate(15);
    if (this.o.mode() === 'trackpad') {
      sink.send({ t: 'btn', b: 'left', down: true });
      this.phase = 'drag';
    } else {
      this.absAt(p.x, p.y, true);
      sink.send({ t: 'click', b: 'right' });
      this.phase = 'done';
    }
  };

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return this.onMouse(e);
    const p = this.pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    const sink = this.o.sink();

    switch (this.phase) {
      case 'pending': {
        if (!sink || Math.hypot(p.x - p.sx, p.y - p.sy) < MOVE_SLOP_PX) return;
        this.clearLongPress();
        if (this.o.mode() === 'trackpad') {
          this.phase = 'move';
          this.rel(sink, p.x - p.sx, p.y - p.sy);
        } else {
          this.phase = 'drag';
          this.absAt(p.sx, p.sy, true);
          sink.send({ t: 'btn', b: 'left', down: true });
          this.absAt(p.x, p.y, false);
        }
        return;
      }
      case 'move':
        if (sink) this.rel(sink, dx, dy);
        return;
      case 'drag':
        if (!sink) return;
        if (this.o.mode() === 'trackpad') this.rel(sink, dx, dy);
        else this.absAt(p.x, p.y, false);
        return;
      case 'two':
      case 'scroll':
      case 'pan':
      case 'pinch': {
        if (this.pts.size < 2) return;
        const c = this.centroid();
        const d = this.distance();
        const prev = this.last ?? c;
        this.last = c;
        const cdx = c.x - prev.x;
        const cdy = c.y - prev.y;
        if (this.phase === 'two') {
          const moved = Math.hypot(c.x - this.startCentroid.x, c.y - this.startCentroid.y);
          const spread = Math.abs(d - this.startDist);
          if (spread > PINCH_SLOP_PX && spread > moved) this.phase = 'pinch';
          else if (moved > SCROLL_SLOP_PX) this.phase = this.o.panInsteadOfScroll() ? 'pan' : 'scroll';
          else return;
        }
        if (this.phase === 'pinch') {
          if (this.lastDist > 0) this.o.onPinch(d / this.lastDist, c.x, c.y);
          this.o.onPan(cdx, cdy);
          this.lastDist = d;
        } else if (this.phase === 'pan') {
          this.o.onPan(cdx, cdy);
        } else if (sink) {
          this.wheel(sink, cdx, cdy);
        }
        return;
      }
      default:
        return;
    }
  };

  private onUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return this.onMouse(e);
    const p = this.pts.get(e.pointerId);
    if (!p) return;
    const center = this.centroid();
    this.pts.delete(e.pointerId);
    const n = this.pts.size;
    const tapped = e.type === 'pointerup';
    const sink = this.o.sink();

    switch (this.phase) {
      case 'pending':
        this.clearLongPress();
        if (n === 0) {
          if (tapped && sink) {
            if (this.o.mode() === 'touch') this.absAt(p.x, p.y, true);
            sink.send({ t: 'click', b: 'left' });
          }
          this.phase = 'idle';
        }
        return;
      case 'drag':
        if (n === 0) {
          sink?.send({ t: 'btn', b: 'left', down: false });
          this.phase = 'idle';
        }
        return;
      case 'two':
        if (tapped && sink && e.timeStamp - this.multiStart < TWO_TAP_MS) {
          if (this.o.mode() === 'touch') this.absAt(center.x, center.y, true);
          sink.send({ t: 'click', b: 'right' });
        }
        this.phase = n === 0 ? 'idle' : 'done';
        return;
      case 'three':
        if (n === 0) {
          if (tapped && e.timeStamp - this.multiStart < THREE_TAP_MS) this.o.onThreeFingerTap();
          this.phase = 'idle';
        }
        return;
      default:
        if (n === 0) this.phase = 'idle';
        else if (this.phase === 'pinch' || this.phase === 'scroll' || this.phase === 'pan') this.phase = 'done';
    }
  };

  private rel(sink: InputSink, dx: number, dy: number) {
    const k = this.o.pcPerCss() * this.o.sensitivity();
    sink.move(dx * k, dy * k);
  }

  private wheel(sink: InputSink, cdx: number, cdy: number) {
    // 손가락이 내려가면 내용도 내려간다(자연 스크롤) = 휠 위로(+)
    this.wheelAcc.y += cdy * WHEEL_PER_PX;
    this.wheelAcc.x += -cdx * WHEEL_PER_PX;
    const wy = Math.trunc(this.wheelAcc.y);
    const wx = Math.trunc(this.wheelAcc.x);
    if (!wy && !wx) return;
    this.wheelAcc.y -= wy;
    this.wheelAcc.x -= wx;
    sink.send({ t: 'wheel', dy: wy, dx: wx });
  }

  private absAt(x: number, y: number, reliable: boolean) {
    const n = this.o.toNormalized(x, y);
    if (n) this.o.sink()?.abs(n.x, n.y, reliable);
  }

  private centroid() {
    let x = 0;
    let y = 0;
    for (const p of this.pts.values()) {
      x += p.x;
      y += p.y;
    }
    const n = Math.max(1, this.pts.size);
    return { x: x / n, y: y / n };
  }

  private distance() {
    const [a, b] = [...this.pts.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  private clearLongPress() {
    if (this.lpTimer) clearTimeout(this.lpTimer);
    this.lpTimer = 0;
  }
}
