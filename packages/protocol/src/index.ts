// 에이전트(PC)와 클라이언트(폰)가 공유하는 메시지 규격.
// 이 파일이 바뀌면 양쪽을 같이 다시 빌드한다.

export const PROTOCOL_VERSION = 4;
export const DEFAULT_PORT = 8787;
/** UDP 탐색 포트. 폰이 브로드캐스트하면 에이전트가 응답한다 */
export const DISCOVERY_PORT = 8788;
export const DISCOVERY_MAGIC = 'PCREMOTE_DISCOVER_V1';
export const WS_PATH = '/ws';
export const INFO_PATH = '/api/info';
export const APK_PATH = '/download/pc-remote.apk';

/** 협상(negotiated) DataChannel id. 양쪽이 같은 id로 직접 만든다 */
export const DC_MOVE_ID = 0; // 마우스 이동·커서 위치: 순서 무시, 재전송 없음
export const DC_INPUT_ID = 1; // 클릭·키·휠·클립보드: 순서 보장, 재전송
export const DC_FILE_ID = 2; // 파일 전송: 순서 보장, 재전송. 제어는 JSON 문자열, 내용은 바이너리 조각

export const MAX_CLIPBOARD = 100_000;

export type MouseButton = 'left' | 'right' | 'middle';

export const KEY_NAMES = [
  'backspace', 'tab', 'enter', 'shift', 'ctrl', 'alt', 'esc', 'space',
  'pageup', 'pagedown', 'end', 'home', 'left', 'up', 'right', 'down',
  'insert', 'delete', 'win', 'hangul', 'hanja', 'printscreen',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
  'a', 'c', 'd', 'e', 'l', 'r', 's', 't', 'v', 'w', 'x', 'y', 'z',
] as const;
export type KeyName = (typeof KEY_NAMES)[number];

/**
 * 실제 키보드(블루투스·USB)로 보낼 수 있는 키. 값은 KeyboardEvent.code.
 * PC는 물리 키 위치(스캔코드)로 입력하므로 PC의 입력기(한/영 상태)를 그대로 따른다.
 * Lang1 = 한/영, Lang2 = 한자.
 */
export const KB_CODES = [
  'Escape', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
  'Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
  'Minus', 'Equal', 'Backspace', 'Tab',
  'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash',
  'CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote', 'Enter',
  'ShiftLeft', 'IntlBackslash', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', 'IntlRo', 'ShiftRight',
  'ControlLeft', 'MetaLeft', 'AltLeft', 'Space', 'AltRight', 'MetaRight', 'ContextMenu', 'ControlRight',
  'Lang1', 'Lang2', 'IntlYen',
  'PrintScreen', 'ScrollLock', 'Pause', 'Insert', 'Home', 'PageUp', 'Delete', 'End', 'PageDown',
  'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
  'NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'NumpadAdd', 'NumpadEnter', 'NumpadDecimal',
  'Numpad0', 'Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5', 'Numpad6', 'Numpad7', 'Numpad8', 'Numpad9',
] as const;
export type KbCode = (typeof KB_CODES)[number];

export type QualityPreset = 'saver' | 'speed' | 'balanced' | 'quality';
export const QUALITY_PRESET_ORDER: readonly QualityPreset[] = ['saver', 'speed', 'balanced', 'quality'];

/** 연결 경로. tailscale = 100.64.0.0/10(CGNAT) 대역 주소로 들어온 연결 */
export type Route = 'lan' | 'tailscale';

/** 모니터 정보. 크기는 물리 픽셀 */
export interface DisplayInfo {
  id: string;
  label: string;
  width: number;
  height: number;
  primary: boolean;
}

/** PC가 폰에 알려 주는 접속 주소(재연결·외부 접속용) */
export interface AgentAddress {
  host: string;
  kind: 'lan' | 'hotspot' | 'tailscale';
}

/** 폰 → PC (DataChannel) */
export type InputMsg =
  /** 커서 상대 이동(PC 픽셀 단위) */
  | { t: 'move'; dx: number; dy: number }
  /** 커서 절대 이동. 캡처 중인 모니터 기준 0~1 정규화 좌표 */
  | { t: 'abs'; x: number; y: number }
  /** 버튼 누름/뗌(드래그용) */
  | { t: 'btn'; b: MouseButton; down: boolean }
  /** 클릭(누름+뗌) */
  | { t: 'click'; b: MouseButton }
  /** 휠. 120 = 한 칸. 양수 = 위로(세로), 오른쪽(가로) */
  | { t: 'wheel'; dy: number; dx: number }
  /** 유니코드 텍스트 입력(한글 포함) */
  | { t: 'text'; s: string }
  /** 키 한 번(조합키 포함). 예: {k:'c', mods:['ctrl']} */
  | { t: 'key'; k: KeyName; mods?: KeyName[] }
  /** 실제 키보드의 키 누름/뗌(자동 반복은 누름이 여러 번 온다) */
  | { t: 'kb'; code: KbCode; down: boolean }
  /** 눌린 키·버튼 전부 떼기 */
  | { t: 'release-all' }
  /** 폰 클립보드 → PC 클립보드 */
  | { t: 'clip-set'; text: string; paste?: boolean }
  /** 화질 프리셋 즉시 변경 */
  | { t: 'quality'; preset: QualityPreset }
  /** 캡처할 모니터 변경 */
  | { t: 'display'; id: string };

/** PC → 폰 (DataChannel) */
export type AgentMsg =
  /** 커서 위치. 캡처 중인 모니터 기준 0~1. 모니터 밖이면 visible=false */
  | { t: 'cursor'; x: number; y: number; visible: boolean }
  /** PC 클립보드가 바뀜 */
  | { t: 'clip'; text: string }
  /** 현재 화질 프리셋 */
  | { t: 'quality'; preset: QualityPreset }
  /** 모니터 목록과 캡처 중인 모니터 */
  | { t: 'displays'; list: DisplayInfo[]; current: string };

// ── 파일 전송(DataChannel 'file') ─────────────────────────────────────
// 보내는 쪽은 한 번에 한 파일씩 보낸다: f-start → 바이너리 조각들 → f-end.
// 방향마다 한 줄로만 흐르므로 바이너리 조각에는 id를 붙이지 않는다.

export const FILE_CHUNK = 64 * 1024;
export const MAX_FILE_NAME = 150;
/** 한 번에 받을 수 있는 PC 복사 파일 수 */
export const MAX_PULL_FILES = 50;

export type FileMsg =
  /** 파일 보내기 시작 */
  | { t: 'f-start'; id: string; name: string; size: number; mime: string }
  /** 마지막 조각까지 보냄 */
  | { t: 'f-end'; id: string }
  /** 받는 쪽이 저장을 마침. name은 실제 저장된 이름(중복 시 바뀜) */
  | { t: 'f-saved'; id: string; name: string }
  /** 어느 쪽이든 전송 취소 */
  | { t: 'f-cancel'; id: string; reason?: string }
  /** 받는 쪽 오류 */
  | { t: 'f-error'; id: string; message: string }
  /** 폰 → PC: PC 클립보드에 복사된 파일(탐색기에서 Ctrl+C)을 보내 달라 */
  | { t: 'f-pull' }
  /** PC → 폰: 보낼 파일 목록(f-pull 응답, 또는 PC에서 직접 보낼 때) */
  | { t: 'f-list'; files: { name: string; size: number }[]; skipped?: number; message?: string };
/** 시그널링(WebSocket) 메시지 */
export type SignalMsg =
  // 폰 → PC
  | {
      t: 'hello';
      v: number;
      /** 페어링된 기기 id. 처음이면 없음 */
      deviceId?: string;
      deviceName: string;
      /** 폰 화면의 긴 변/짧은 변(물리 픽셀). 전송 해상도 결정에 사용 */
      screen: { long: number; short: number };
    }
  | { t: 'auth'; mac: string }
  /** mac = HMAC(pinDigest, pinPayload) */
  | { t: 'pin'; mac: string }
  | { t: 'pair-request'; deviceName: string }
  // PC → 폰
  | { t: 'challenge'; nonce: string }
  | { t: 'pair-required' }
  /** PC에서 승인을 기다리는 중. 같은 숫자가 PC 화면에도 보인다 */
  | { t: 'pair-pending'; code: string }
  | { t: 'paired'; deviceId: string; key: string }
  /** 외부 접속 PIN 확인 요청 */
  | { t: 'pin-required'; nonce: string }
  | {
      t: 'ready';
      sessionId: string;
      agentId: string;
      agentName: string;
      route: Route;
      /** 이 PC에 접속할 수 있는 주소들. 폰은 저장해 두고 재연결 때 차례로 시도한다 */
      addresses: AgentAddress[];
      /** PC가 받은 파일을 저장하는 폴더 이름(표시용) */
      saveDir: string;
    }
  // 양방향
  /** sig: HMAC(기기 키, SDP의 DTLS 지문). 중간자 공격 방지 */
  | { t: 'sdp'; sdp: RTCSessionDescriptionInit; sig?: string }
  | { t: 'ice'; candidate: RTCIceCandidateInit | null }
  | {
      t: 'error';
      code:
        | 'bad-version'
        | 'unpaired'
        | 'auth-failed'
        | 'pin-failed'
        | 'external-off'
        | 'denied'
        | 'locked'
        | 'replaced'
        | 'bad-signature'
        | 'internal';
      message: string;
    }
  | { t: 'bye' };

/** GET /api/info 응답(CORS 허용) */
export interface AgentInfo {
  app: 'pc-remote';
  agentId: string;
  name: string;
  version: string;
  protocol: number;
  port: number;
  apk: boolean;
}

/** UDP 탐색 응답 */
export interface DiscoveryReply {
  magic: typeof DISCOVERY_MAGIC;
  agentId: string;
  name: string;
  port: number;
  protocol: number;
}

/** 에이전트 설정 */
export type VideoCodec = 'H264' | 'VP8' | 'VP9' | 'AV1';

export interface StreamConfig {
  codec: VideoCodec;
  /** bps */
  maxBitrate: number;
  maxFramerate: number;
  /** 전송 해상도 긴 변 상한(px) */
  maxLongSide: number;
  contentHint: 'motion' | 'detail' | 'text';
}

export const DEFAULT_STREAM_CONFIG: StreamConfig = {
  codec: 'H264',
  maxBitrate: 15_000_000,
  maxFramerate: 60,
  maxLongSide: 1920,
  contentHint: 'motion',
};

/** 화질 프리셋별 송신 파라미터. saver는 외부(LTE 등) 접속용 */
export const QUALITY_PRESETS: Record<
  QualityPreset,
  { maxBitrate: number; longSide: number; fps: number; hint: StreamConfig['contentHint'] }
> = {
  saver: { maxBitrate: 2_500_000, longSide: 1280, fps: 30, hint: 'detail' },
  speed: { maxBitrate: 6_000_000, longSide: 1280, fps: 60, hint: 'motion' },
  balanced: { maxBitrate: 15_000_000, longSide: 1920, fps: 60, hint: 'motion' },
  quality: { maxBitrate: 25_000_000, longSide: 2560, fps: 60, hint: 'text' },
};

/** 송신 측 통계(에이전트 캡처 창 → 메인) */
export interface SenderStats {
  at: number;
  connectionState: RTCPeerConnectionState | 'idle';
  codec?: string;
  encoderImplementation?: string;
  powerEfficientEncoder?: boolean;
  fps?: number;
  width?: number;
  height?: number;
  bitrateKbps?: number;
  qualityLimitationReason?: string;
  rttMs?: number;
  localCandidate?: string;
  remoteCandidate?: string;
}

// ── 인증 문자열 ──────────────────────────────────────────────────────
// 양쪽이 같은 문자열에 HMAC-SHA256(기기 키)를 계산해 비교한다.

export const authPayload = (nonce: string, deviceId: string) => `pcr-auth:${deviceId}:${nonce}`;

/** 외부 접속 PIN: PC는 pinDigest만 저장하고, 폰은 입력한 PIN으로 같은 값을 만든다 */
export const pinDigestInput = (agentId: string, pin: string) => `pcr-pin-digest:${agentId}:${pin}`;
export const pinPayload = (nonce: string, deviceId: string) => `pcr-pin:${deviceId}:${nonce}`;
export const PIN_PATTERN = /^\d{4,8}$/;

/** SDP의 a=fingerprint 줄을 모아 서명 대상 문자열을 만든다 */
export function fingerprintPayload(sdp: string): string {
  const fps = sdp
    .split(/\r?\n/)
    .filter((l) => l.startsWith('a=fingerprint:'))
    .map((l) => l.trim().toLowerCase());
  return `pcr-fp:${[...new Set(fps)].sort().join('|')}`;
}

/** Tailscale 등이 쓰는 CGNAT 대역(100.64.0.0/10) */
export function isCgnatIPv4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  return p.length === 4 && p[0] === 100 && (p[1] ?? 0) >= 64 && (p[1] ?? 0) <= 127 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
}

export const routeOf = (ip: string): Route => (isCgnatIPv4(ip) ? 'tailscale' : 'lan');

export function isPrivateIPv4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = p as [number, number, number, number];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 대역(Tailscale)
  if (a === 127) return true;
  return false;
}
