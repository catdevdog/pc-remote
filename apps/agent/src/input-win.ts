// Win32 SendInput으로 마우스·키보드 입력을 주입한다.
// 참고: SendInput은 UIPI 적용 대상이라 에이전트보다 높은 무결성 수준의 창(관리자 권한 창)에는 입력이 들어가지 않는다.
import koffi from 'koffi';
import type { InputMsg, KeyName, MouseButton } from '@pcremote/protocol';
import type { InputBackend, Rect } from './input';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
const MOUSEEVENTF_VIRTUALDESK = 0x4000;
const MOUSEEVENTF_ABSOLUTE = 0x8000;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;

const VK: Record<KeyName, number> = {
  backspace: 0x08, tab: 0x09, enter: 0x0d, shift: 0x10, ctrl: 0x11, alt: 0x12, esc: 0x1b, space: 0x20,
  pageup: 0x21, pagedown: 0x22, end: 0x23, home: 0x24, left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  insert: 0x2d, delete: 0x2e, win: 0x5b, hangul: 0x15, hanja: 0x19, printscreen: 0x2c,
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75, f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b,
  a: 0x41, c: 0x43, d: 0x44, e: 0x45, l: 0x4c, r: 0x52, s: 0x53, t: 0x54, v: 0x56, w: 0x57, x: 0x58, y: 0x59, z: 0x5a,
};

/** wVk로 보낼 때 확장 키 플래그가 필요한 키(방향키, Home/End, PgUp/PgDn, Ins/Del, Win) */
const EXTENDED_VK = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x5b]);

const BUTTON_FLAGS: Record<MouseButton, [down: number, up: number]> = {
  left: [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP],
  right: [MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP],
  middle: [MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP],
};

interface MouseIn { dx: number; dy: number; mouseData: number; dwFlags: number }
interface KeyIn { wVk: number; wScan: number; dwFlags: number }

/** libPath는 테스트에서 가짜 라이브러리를 넣기 위한 인자 */
export function createWinInput(log: Log, libPath = 'user32.dll'): InputBackend {
  // x64 Windows의 INPUT 구조체(40바이트)를 마우스용/키보드용 두 가지로 선언한다.
  // 공용체(union) 대신 키보드 쪽에 패딩을 붙여 크기를 맞춘다.
  const MOUSEINPUT = koffi.struct('PCR_MOUSEINPUT', {
    dx: 'int32_t', dy: 'int32_t', mouseData: 'uint32_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t',
  });
  const KEYBDINPUT = koffi.struct('PCR_KEYBDINPUT', {
    wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t',
  });
  const INPUT_M = koffi.struct('PCR_INPUT_MOUSE', { type: 'uint32_t', mi: MOUSEINPUT });
  const INPUT_K = koffi.struct('PCR_INPUT_KEYBD', { type: 'uint32_t', ki: KEYBDINPUT, _pad: koffi.array('uint8_t', 8) });

  const size = koffi.sizeof(INPUT_M);
  if (size !== koffi.sizeof(INPUT_K)) throw new Error('INPUT 구조체 크기 불일치');
  if (process.arch === 'x64' && size !== 40) throw new Error(`INPUT 구조체 크기 이상: ${size}`);

  const user32 = koffi.load(libPath);
  const SendInputM = user32.func('__stdcall', 'SendInput', 'uint32_t', ['uint32_t', koffi.pointer(INPUT_M), 'int32_t']);
  const SendInputK = user32.func('__stdcall', 'SendInput', 'uint32_t', ['uint32_t', koffi.pointer(INPUT_K), 'int32_t']);

  const PAD = [0, 0, 0, 0, 0, 0, 0, 0];
  let display: Rect = { x: 0, y: 0, width: 1920, height: 1080 };
  let desk: Rect = { ...display };
  let remX = 0;
  let remY = 0;
  let warnedBlocked = false;
  const pressedButtons = new Set<MouseButton>();
  const pressedKeys = new Set<number>();

  function check(sent: number, expected: number) {
    if (sent !== expected && !warnedBlocked) {
      warnedBlocked = true;
      log('warn', `SendInput ${expected}개 중 ${sent}개만 처리됨. 관리자 권한 창(UIPI) 또는 보안 화면일 수 있음`);
    }
    if (sent === expected) warnedBlocked = false;
  }

  function mouse(list: MouseIn[]) {
    if (!list.length) return;
    const arr = list.map((m) => ({ type: INPUT_MOUSE, mi: { ...m, time: 0, dwExtraInfo: 0 } }));
    check(SendInputM(arr.length, arr, size), arr.length);
  }

  function keys(list: KeyIn[]) {
    if (!list.length) return;
    const arr = list.map((k) => ({ type: INPUT_KEYBOARD, ki: { ...k, time: 0, dwExtraInfo: 0 }, _pad: PAD }));
    check(SendInputK(arr.length, arr, size), arr.length);
  }

  const vkEvent = (vk: number, up: boolean): KeyIn => ({
    wVk: vk,
    wScan: 0,
    dwFlags: (up ? KEYEVENTF_KEYUP : 0) | (EXTENDED_VK.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0),
  });

  function typeText(s: string) {
    const list: KeyIn[] = [];
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      if (ch === '\n' || ch === '\r') {
        list.push(vkEvent(VK.enter, false), vkEvent(VK.enter, true));
        continue;
      }
      if (ch === '\t') {
        list.push(vkEvent(VK.tab, false), vkEvent(VK.tab, true));
        continue;
      }
      // 서로게이트 쌍(이모지 등)은 UTF-16 코드 유닛 단위로 그대로 보낸다
      const unit = s.charCodeAt(i);
      list.push(
        { wVk: 0, wScan: unit, dwFlags: KEYEVENTF_UNICODE },
        { wVk: 0, wScan: unit, dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP },
      );
    }
    keys(list);
  }

  function absMove(nx: number, ny: number) {
    const px = display.x + nx * (display.width - 1);
    const py = display.y + ny * (display.height - 1);
    const ax = Math.round(((px - desk.x) * 65535) / Math.max(1, desk.width - 1));
    const ay = Math.round(((py - desk.y) * 65535) / Math.max(1, desk.height - 1));
    mouse([{ dx: ax, dy: ay, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK }]);
  }

  function button(b: MouseButton, down: boolean) {
    const [d, u] = BUTTON_FLAGS[b];
    mouse([{ dx: 0, dy: 0, mouseData: 0, dwFlags: down ? d : u }]);
    if (down) pressedButtons.add(b);
    else pressedButtons.delete(b);
  }

  function releaseAll() {
    for (const b of [...pressedButtons]) button(b, false);
    const ups = [...pressedKeys].map((vk) => vkEvent(vk, true));
    pressedKeys.clear();
    keys(ups);
    remX = remY = 0;
  }

  log('info', `입력 모듈 준비(SendInput, INPUT ${size}바이트)`);

  return {
    name: 'win32-sendinput',
    setTarget(d, v) {
      display = d;
      desk = v;
      log('info', `입력 대상 모니터 ${d.width}x${d.height} @(${d.x},${d.y}), 가상 데스크톱 ${v.width}x${v.height}`);
    },
    handle(msg: InputMsg) {
      switch (msg.t) {
        case 'move': {
          // 소수점 이동량은 누적했다가 정수만큼 보낸다
          remX += msg.dx;
          remY += msg.dy;
          const dx = Math.trunc(remX);
          const dy = Math.trunc(remY);
          remX -= dx;
          remY -= dy;
          if (dx || dy) mouse([{ dx, dy, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE }]);
          return;
        }
        case 'abs':
          return absMove(msg.x, msg.y);
        case 'btn':
          return button(msg.b, msg.down);
        case 'click': {
          const [d, u] = BUTTON_FLAGS[msg.b];
          return mouse([
            { dx: 0, dy: 0, mouseData: 0, dwFlags: d },
            { dx: 0, dy: 0, mouseData: 0, dwFlags: u },
          ]);
        }
        case 'wheel': {
          const list: MouseIn[] = [];
          // mouseData는 DWORD라 음수는 2의 보수로 넘긴다
          if (msg.dy) list.push({ dx: 0, dy: 0, mouseData: Math.round(msg.dy) >>> 0, dwFlags: MOUSEEVENTF_WHEEL });
          if (msg.dx) list.push({ dx: 0, dy: 0, mouseData: Math.round(msg.dx) >>> 0, dwFlags: MOUSEEVENTF_HWHEEL });
          return mouse(list);
        }
        case 'text':
          return typeText(msg.s);
        case 'key': {
          const mods = (msg.mods ?? []).map((m) => VK[m]);
          const k = VK[msg.k];
          return keys([
            ...mods.map((vk) => vkEvent(vk, false)),
            vkEvent(k, false),
            vkEvent(k, true),
            ...mods.reverse().map((vk) => vkEvent(vk, true)),
          ]);
        }
        case 'release-all':
          return releaseAll();
        default:
          return; // clip-set·quality는 메인/캡처 창에서 처리
      }
    },
    releaseAll,
  };
}
