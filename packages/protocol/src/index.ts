// 에이전트(PC)와 클라이언트(폰)가 공유하는 메시지 규격.
// 이 파일이 바뀌면 양쪽을 같이 다시 빌드한다.

export const PROTOCOL_VERSION = 2;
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

export type QualityPreset = 'speed' | 'balanced' | 'quality';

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
  /** 눌린 키·버튼 전부 떼기 */
  | { t: 'release-all' }
  /** 폰 클립보드 → PC 클립보드 */
  | { t: 'clip-set'; text: string; paste?: boolean }
  /** 화질 프리셋 즉시 변경 */
  | { t: 'quality'; preset: QualityPreset };

/** PC → 폰 (DataChannel) */
export type AgentMsg =
  /** 커서 위치. 캡처 중인 모니터 기준 0~1. 모니터 밖이면 visible=false */
  | { t: 'cursor'; x: number; y: number; visible: boolean }
  /** PC 클립보드가 바뀜 */
  | { t: 'clip'; text: string }
  /** 현재 화질 프리셋 */
  | { t: 'quality'; preset: QualityPreset };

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
  | { t: 'pair-request'; deviceName: string }
  // PC → 폰
  | { t: 'challenge'; nonce: string }
  | { t: 'pair-required' }
  /** PC에서 승인을 기다리는 중. 같은 숫자가 PC 화면에도 보인다 */
  | { t: 'pair-pending'; code: string }
  | { t: 'paired'; deviceId: string; key: string }
  | { t: 'ready'; sessionId: string; agentId: string; agentName: string }
  // 양방향
  /** sig: HMAC(기기 키, SDP의 DTLS 지문). 중간자 공격 방지 */
  | { t: 'sdp'; sdp: RTCSessionDescriptionInit; sig?: string }
  | { t: 'ice'; candidate: RTCIceCandidateInit | null }
  | {
      t: 'error';
      code: 'bad-version' | 'unpaired' | 'auth-failed' | 'denied' | 'locked' | 'replaced' | 'bad-signature' | 'internal';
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

/** 화질 프리셋별 송신 파라미터 */
export const QUALITY_PRESETS: Record<QualityPreset, { maxBitrate: number; longSide: number; hint: StreamConfig['contentHint'] }> = {
  speed: { maxBitrate: 6_000_000, longSide: 1280, hint: 'motion' },
  balanced: { maxBitrate: 15_000_000, longSide: 1920, hint: 'motion' },
  quality: { maxBitrate: 25_000_000, longSide: 2560, hint: 'text' },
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

/** SDP의 a=fingerprint 줄을 모아 서명 대상 문자열을 만든다 */
export function fingerprintPayload(sdp: string): string {
  const fps = sdp
    .split(/\r?\n/)
    .filter((l) => l.startsWith('a=fingerprint:'))
    .map((l) => l.trim().toLowerCase());
  return `pcr-fp:${[...new Set(fps)].sort().join('|')}`;
}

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
