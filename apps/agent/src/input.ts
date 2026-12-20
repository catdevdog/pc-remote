import { KB_CODES, KEY_NAMES, MAX_CLIPBOARD, QUALITY_PRESET_ORDER, type KbCode, type InputMsg, type KeyName, type MouseButton, type QualityPreset } from '@pcremote/protocol';
import { createWinInput } from './input-win';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InputBackend {
  readonly name: string;
  /** 캡처 중인 모니터와 가상 데스크톱 전체 영역(물리 픽셀) */
  setTarget(display: Rect, virtualDesktop: Rect): void;
  handle(msg: InputMsg): void;
  releaseAll(): void;
}

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export function createInputBackend(log: Log): InputBackend {
  if (process.platform === 'win32') {
    try {
      return createWinInput(log);
    } catch (e) {
      log('error', `입력 모듈 로드 실패: ${(e as Error).message}`);
    }
  }
  return createLoggingInput(log);
}

/** Windows가 아닐 때(개발용): 입력을 로그로만 남긴다 */
function createLoggingInput(log: Log): InputBackend {
  return {
    name: 'log-only',
    setTarget() {},
    handle(msg) {
      if (msg.t !== 'move' && msg.t !== 'abs') log('info', `input ${JSON.stringify(msg).slice(0, 200)}`);
    },
    releaseAll() {},
  };
}

const BUTTONS: readonly MouseButton[] = ['left', 'right', 'middle'];
const KEYS = new Set<string>(KEY_NAMES);
const MAX_TEXT = 512;
const PRESETS: readonly QualityPreset[] = QUALITY_PRESET_ORDER;

const num = (v: unknown, lim: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim ? v : null;
const isKey = (v: unknown): v is KeyName => typeof v === 'string' && KEYS.has(v);

/** 네트워크에서 온 값이므로 형태를 검사하고, 맞지 않으면 버린다 */
const KB_SET: ReadonlySet<string> = new Set(KB_CODES);

export function sanitizeInput(raw: unknown): InputMsg | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  switch (m.t) {
    case 'move': {
      const dx = num(m.dx, 10_000), dy = num(m.dy, 10_000);
      return dx === null || dy === null ? null : { t: 'move', dx, dy };
    }
    case 'abs': {
      const x = num(m.x, 1), y = num(m.y, 1);
      if (x === null || y === null || x < 0 || y < 0) return null;
      return { t: 'abs', x, y };
    }
    case 'btn':
      return BUTTONS.includes(m.b as MouseButton) && typeof m.down === 'boolean'
        ? { t: 'btn', b: m.b as MouseButton, down: m.down }
        : null;
    case 'click':
      return BUTTONS.includes(m.b as MouseButton) ? { t: 'click', b: m.b as MouseButton } : null;
    case 'wheel': {
      const dx = num(m.dx, 12_000), dy = num(m.dy, 12_000);
      return dx === null || dy === null ? null : { t: 'wheel', dx, dy };
    }
    case 'text':
      return typeof m.s === 'string' && m.s.length > 0 && m.s.length <= MAX_TEXT ? { t: 'text', s: m.s } : null;
    case 'key': {
      if (!isKey(m.k)) return null;
      const mods = Array.isArray(m.mods) ? m.mods.filter(isKey).slice(0, 4) : undefined;
      return { t: 'key', k: m.k, mods };
    }
    case 'kb':
      return typeof m.code === 'string' && KB_SET.has(m.code) && typeof m.down === 'boolean'
        ? { t: 'kb', code: m.code as KbCode, down: m.down }
        : null;
    case 'release-all':
      return { t: 'release-all' };
    case 'clip-set':
      return typeof m.text === 'string' && m.text.length <= MAX_CLIPBOARD
        ? { t: 'clip-set', text: m.text, paste: m.paste === true }
        : null;
    case 'quality':
      return PRESETS.includes(m.preset as QualityPreset) ? { t: 'quality', preset: m.preset as QualityPreset } : null;
    case 'display':
      return typeof m.id === 'string' && /^[\w-]{1,32}$/.test(m.id) ? { t: 'display', id: m.id } : null;
    default:
      return null;
  }
}
