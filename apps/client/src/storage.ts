// 페어링 정보 저장(브라우저/앱 WebView의 localStorage)

export interface Pairing {
  agentId: string;
  name: string;
  host: string;
  port: number;
  deviceId: string;
  key: string;
  lastConnected: number;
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

export function touchPairing(agentId: string, host: string, port: number, name?: string) {
  const p = getPairing(agentId);
  if (p) savePairing({ ...p, host, port, name: name ?? p.name, lastConnected: Date.now() });
}

// ── 사용자 설정 ──────────────────────────────────────────────────────
export interface Prefs {
  mode: 'trackpad' | 'touch';
  sensitivity: number;
  showStats: boolean;
  autoCopyClip: boolean;
  autoZoomTyping: boolean;
  seenHelp: boolean;
}

const PREFS_KEY = 'pcr.prefs';
const DEFAULT_PREFS: Prefs = {
  mode: 'trackpad',
  sensitivity: 1,
  showStats: false,
  autoCopyClip: true,
  autoZoomTyping: true,
  seenHelp: false,
};

export const loadPrefs = (): Prefs => ({ ...DEFAULT_PREFS, ...read<Partial<Prefs>>(PREFS_KEY, {}) });
export const savePrefs = (p: Prefs) => write(PREFS_KEY, p);
