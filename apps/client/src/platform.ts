// 실행 환경별 기능: 안드로이드 앱(Capacitor) 또는 브라우저
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Clipboard } from '@capacitor/clipboard';
import { App } from '@capacitor/app';
import { DEFAULT_PORT, INFO_PATH, type AgentInfo } from '@pcremote/protocol';

export const isNative = Capacitor.isNativePlatform();

interface FoundAgent {
  host: string;
  agentId: string;
  name: string;
  port: number;
  protocol: number;
}

/** 안드로이드 앱에 들어 있는 네이티브 플러그인(MainActivity 옆 PcRemotePlugin.java) */
interface PcRemoteNative {
  discover(o: { timeoutMs: number }): Promise<{ agents: FoundAgent[] }>;
  keepAwake(o: { on: boolean }): Promise<void>;
  immersive(o: { on: boolean }): Promise<void>;
  deviceName(): Promise<{ name: string }>;
}

const native = isNative ? registerPlugin<PcRemoteNative>('PcRemote') : null;

export interface Target {
  host: string;
  port: number;
}

/** 브라우저로 PC가 서빙한 페이지를 연 경우 그 PC */
export const sameOriginTarget = (): Target | null =>
  !isNative && location.hostname ? { host: location.hostname, port: Number(location.port) || 80 } : null;

export async function fetchInfo(t: Target, timeoutMs = 1500): Promise<AgentInfo | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${t.host}:${t.port}${INFO_PATH}`, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) return null;
    const info = (await res.json()) as AgentInfo;
    return info.app === 'pc-remote' ? info : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 같은 망의 PC 찾기: 앱은 UDP 브로드캐스트, 공통으로 PC 핫스팟 주소(192.168.137.1)도 확인 */
export async function discover(): Promise<(AgentInfo & { host: string })[]> {
  const found = new Map<string, AgentInfo & { host: string }>();
  const probes: Promise<void>[] = [];
  const probe = (t: Target) =>
    probes.push(
      fetchInfo(t).then((info) => {
        if (info) found.set(info.agentId, { ...info, host: t.host });
      }),
    );
  probe({ host: '192.168.137.1', port: DEFAULT_PORT });
  const same = sameOriginTarget();
  if (same) probe(same);
  if (native) {
    try {
      const { agents } = await native.discover({ timeoutMs: 1500 });
      for (const a of agents) probe({ host: a.host, port: a.port });
    } catch {
      /* UDP 실패는 무시 */
    }
  }
  await Promise.all(probes);
  return [...found.values()];
}

export async function deviceName(): Promise<string> {
  if (native) {
    try {
      return (await native.deviceName()).name;
    } catch {
      /* 아래로 */
    }
  }
  const m = /Android [\d.]+; ([^;)]+)/.exec(navigator.userAgent);
  if (m?.[1] && m[1] !== 'K') return m[1].trim();
  if (/iPhone/.test(navigator.userAgent)) return 'iPhone';
  if (/Android/.test(navigator.userAgent)) return '안드로이드 폰';
  return '웹 브라우저';
}

// ── 화면 유지·몰입 모드 ───────────────────────────────────────────────
let wakeLock: { release(): Promise<void> } | null = null;

export async function keepAwake(on: boolean) {
  if (native) {
    await native.keepAwake({ on }).catch(() => {});
    await native.immersive({ on }).catch(() => {});
    return;
  }
  try {
    const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (on && wl && !wakeLock) wakeLock = await wl.request('screen');
    if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    /* http 페이지에서는 지원하지 않음 */
  }
}

// ── 클립보드 ────────────────────────────────────────────────────────
export async function readClipboard(): Promise<string | null> {
  try {
    if (native) {
      const r = await Clipboard.read();
      return r.type.startsWith('text') ? r.value : null;
    }
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (native) await Clipboard.write({ string: text });
    else await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ── 뒤로가기(앱) ─────────────────────────────────────────────────────
export function onBackButton(handler: () => void): () => void {
  if (!native) return () => {};
  const sub = App.addListener('backButton', handler);
  return () => void sub.then((h) => h.remove());
}

export function exitApp() {
  if (native) void App.exitApp();
}
