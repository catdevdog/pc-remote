// 페어링 정보 저장(브라우저/앱 WebView의 localStorage)
import type { AgentAddress } from '@pcremote/protocol';

export interface Pairing {
  agentId: string;
  name: string;
  /** 마지막으로 연결에 성공한 주소 */
  host: string;
  port: number;
  deviceId: string;
  key: string;
  lastConnected: number;
  /** PC가 알려 준 주소들(LAN, 핫스팟, Tailscale). 재연결 때 차례로 시도한다 */
  addrs?: AgentAddress[];
}

const KEY = 'pcr.pairings';

function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* 저장 불가 환경 */
  }
}

export const listPairings = (): Pairing[] =>
  read<Pairing[]>(KEY, [])
    .filter((p) => p && p.agentId && p.key)
    .sort((a, b) => b.lastConnected - a.lastConnected);

export const getPairing = (agentId: string) => listPairings().find((p) => p.agentId === agentId) ?? null;

export function savePairing(p: Pairing) {
  write(KEY, [p, ...listPairings().filter((x) => x.agentId !== p.agentId)]);
}

export function removePairing(agentId: string) {
  write(KEY, listPairings().filter((x) => x.agentId !== agentId));
}

export function touchPairing(agentId: string, host: string, port: number, name?: string, addrs?: AgentAddress[]) {
  const p = getPairing(agentId);
  if (p) savePairing({ ...p, host, port, name: name ?? p.name, addrs: addrs ?? p.addrs, lastConnected: Date.now() });
}

/** 이 주소를 쓰는 페어링(마지막 주소 또는 알려 받은 주소 중 하나) */
export const findPairingByHost = (host: string) =>
  listPairings().find((p) => p.host === host || p.addrs?.some((a) => a.host === host)) ?? null;

// ── 사용자 설정 ──────────────────────────────────────────────────────
export interface Prefs {
  mode: 'trackpad' | 'touch';
  sensitivity: number;
  showStats: boolean;
  autoCopyClip: boolean;
  autoZoomTyping: boolean;
  seenHelp: boolean;
  /** 실제 키보드의 오른쪽 Alt = 한/영, 오른쪽 Ctrl = 한자 */
  koreanRightKeys: boolean;
  /** 실제 마우스를 쓸 때 폰 포인터를 숨기고 PC 커서만 본다 */
  hidePointer: boolean;
}

const PREFS_KEY = 'pcr.prefs';
const DEFAULT_PREFS: Prefs = {
  mode: 'trackpad',
  sensitivity: 1,
  showStats: false,
  autoCopyClip: true,
  autoZoomTyping: true,
  seenHelp: false,
  koreanRightKeys: true,
  hidePointer: true,
};

export const loadPrefs = (): Prefs => ({ ...DEFAULT_PREFS, ...read<Partial<Prefs>>(PREFS_KEY, {}) });
export const savePrefs = (p: Prefs) => write(PREFS_KEY, p);
