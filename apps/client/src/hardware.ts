// 실제 키보드(블루투스·USB). 입력칸에 포커스를 주지 않고 키를 직접 받아 PC로 보내므로
// 안드로이드 키패드가 뜨지 않는다. PC에는 물리 키 위치(KeyboardEvent.code)로 보낸다.
import { KB_CODES, type InputMsg, type KbCode } from '@pcremote/protocol';

const KB_SET: ReadonlySet<string> = new Set(KB_CODES);

export interface HardwareKeyboardOptions {
  send(msg: InputMsg): boolean;
  /** 연결돼 있고 키를 받아도 되는지 */
  enabled(): boolean;
  /** 오른쪽 Alt = 한/영, 오른쪽 Ctrl = 한자 */
  koreanRightKeys(): boolean;
  /** 화상 키패드용 숨은 입력칸(이 칸에서 온 실제 키도 가로챈다) */
  softInput(): HTMLElement | null;
  /** 실제 키 입력을 처음 봄 */
  onSeen(): void;
}

const isOwnField = (t: EventTarget | null, soft: HTMLElement | null) => {
  if (!(t instanceof HTMLElement) || t === soft) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
};

export class HardwareKeyboard {
  private down = new Set<KbCode>();
  /** 마지막으로 Esc를 누른 시각(안드로이드가 Esc를 뒤로가기로도 보내는 경우를 걸러 낸다) */
  lastEscape = 0;

  constructor(private readonly o: HardwareKeyboardOptions) {
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKey, true);
    window.addEventListener('blur', this.reset);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  destroy() {
    this.reset();
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKey, true);
    window.removeEventListener('blur', this.reset);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') this.reset();
  };

  /** 누른 채로 남은 키를 PC에서 뗀다 */
  reset = () => {
    if (!this.down.size) return;
    for (const code of this.down) this.o.send({ t: 'kb', code, down: false });
    this.down.clear();
  };

  private onKey = (e: KeyboardEvent) => {
    if (!this.o.enabled() || !e.isTrusted) return;
    // 이 앱의 입력칸(PIN, 주소, 클립보드 글)에는 그대로 입력되게 둔다
    if (isOwnField(e.target, this.o.softInput())) return;
    // 화상 키패드·입력기에서 온 이벤트는 code가 비어 있거나 229다
    if (e.isComposing || e.keyCode === 229 || !e.code || e.key === 'Unidentified') return;
    let code = e.code;
    if (this.o.koreanRightKeys()) {
      if (code === 'AltRight') code = 'Lang1';
      else if (code === 'ControlRight') code = 'Lang2';
    }
    // 한/영 키는 기기마다 다른 이름으로 온다
    if (code === 'HangulMode' || e.key === 'HangulMode') code = 'Lang1';
    if (code === 'HanjaMode' || e.key === 'HanjaMode') code = 'Lang2';
    if (!KB_SET.has(code)) return; // 볼륨·미디어 키 등은 폰이 처리
    e.preventDefault();
    e.stopPropagation();
    const kc = code as KbCode;
    const down = e.type === 'keydown';
    if (down) {
      if (kc === 'Escape') this.lastEscape = performance.now();
      this.o.onSeen();
      this.down.add(kc);
      this.o.send({ t: 'kb', code: kc, down: true });
    } else if (this.down.delete(kc)) {
      this.o.send({ t: 'kb', code: kc, down: false });
    }
  };
}
