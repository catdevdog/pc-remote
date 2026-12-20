// 실행 환경별 기능: 안드로이드 앱(Capacitor) 또는 브라우저
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Clipboard } from '@capacitor/clipboard';
import { App } from '@capacitor/app';
import { DEFAULT_PORT, INFO_PATH, isCgnatIPv4, type AgentAddress, type AgentInfo } from '@pcremote/protocol';
import { findPairingByHost } from './storage';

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
  fileOpen(o: { name: string; mime: string }): Promise<{ handle: string }>;
  fileWrite(o: { handle: string; data: string }): Promise<void>;
  fileClose(o: { handle: string }): Promise<{ uri: string; name: string; folder: string }>;
  fileAbort(o: { handle: string }): Promise<void>;
  fileView(o: { uri: string; mime: string }): Promise<void>;
  inputDevices(): Promise<InputDevices>;
  addListener(event: 'inputDevices', cb: (d: InputDevices) => void): Promise<{ remove(): Promise<void> }>;
}

export interface InputDevices {
  keyboard: boolean;
  mouse: boolean;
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

export type AddrKind = AgentAddress['kind'];

export const kindOfHost = (host: string): AddrKind =>
  host === '192.168.137.1' ? 'hotspot' : isCgnatIPv4(host) || host.endsWith('.ts.net') ? 'tailscale' : 'lan';

export interface Resolved {
  target: Target;
  info: AgentInfo;
  kind: AddrKind;
}

/**
 * 저장된 주소들을 동시에 확인해 연결할 주소를 고른다.
 * 같은 네트워크(LAN·핫스팟) 주소를 우선하고, Tailscale 주소만 응답하면 조금 기다렸다 그것을 쓴다.
 */
export function resolveTarget(t: Target, timeoutMs = 2500): Promise<Resolved | null> {
  const pairing = findPairingByHost(t.host);
  const seen = new Set<string>();
  const cands: { host: string; kind: AddrKind }[] = [];
  const add = (host: string, kind: AddrKind = kindOfHost(host)) => {
    if (!host || seen.has(host)) return;
    seen.add(host);
    cands.push({ host, kind });
  };
  add(t.host);
  for (const a of pairing?.addrs ?? []) if (a.kind !== 'tailscale') add(a.host, a.kind);
  for (const a of pairing?.addrs ?? []) if (a.kind === 'tailscale') add(a.host, a.kind);

  return new Promise((resolve) => {
    let left = cands.length;
    let best: (Resolved & { rank: number }) | null = null;
    let settled = false;
    let grace = 0;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      resolve(best ? { target: best.target, info: best.info, kind: best.kind } : null);
    };
    for (const c of cands) {
      void fetchInfo({ host: c.host, port: t.port }, timeoutMs).then((info) => {
        left--;
        if (info && (!pairing || info.agentId === pairing.agentId)) {
          const rank = c.kind === 'tailscale' ? 1 : 0;
          if (!best || rank < best.rank) best = { target: { host: c.host, port: t.port }, info, kind: c.kind, rank };
          if (rank === 0) return finish();
          if (!grace) grace = window.setTimeout(finish, 700);
        }
        if (left === 0) finish();
      });
    }
  });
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

// ── 받은 파일 저장 ───────────────────────────────────────────────────
export interface SaveSink {
  write(chunk: ArrayBuffer): Promise<void>;
  /** 저장을 마치고 열기용 주소와 실제 이름을 돌려준다 */
  close(): Promise<{ uri: string; name: string; folder: string }>;
  abort(): Promise<void>;
}

/** 브라우저에서는 메모리에 모았다가 내려받기로 넘기므로 크기 상한을 둔다 */
export const BROWSER_MAX_FILE = 512 * 1024 * 1024;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function openSaveSink(name: string, mime: string, size: number): Promise<SaveSink> {
  if (native) {
    const { handle } = await native.fileOpen({ name, mime });
    return {
      write: (chunk) => native.fileWrite({ handle, data: toBase64(chunk) }),
      close: () => native.fileClose({ handle }),
      abort: () => native.fileAbort({ handle }).catch(() => {}),
    };
  }
  if (size > BROWSER_MAX_FILE) throw new Error('브라우저로는 512MB까지 받을 수 있습니다. 안드로이드 앱을 쓰세요.');
  const parts: ArrayBuffer[] = [];
  return {
    write: async (chunk) => void parts.push(chunk),
    close: async () => {
      const url = URL.createObjectURL(new Blob(parts, { type: mime }));
      parts.length = 0;
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
      return { uri: url, name, folder: '브라우저 다운로드' };
    },
    abort: async () => void (parts.length = 0),
  };
}

export async function viewFile(uri: string, mime: string): Promise<string | null> {
  if (!native) {
    window.open(uri, '_blank');
    return null;
  }
  try {
    await native.fileView({ uri, mime });
    return null;
  } catch (e) {
    return (e as Error).message || '파일을 열 수 없습니다';
  }
}

// ── 실제 키보드·마우스 ───────────────────────────────────────────────
/**
 * 연결된 실제 키보드·마우스. 앱은 안드로이드 입력 장치 목록으로 바로 알고,
 * 브라우저는 알 수 없으므로 실제 키 입력·마우스 포인터가 처음 들어올 때 판단한다(hardware.ts).
 */
export async function getInputDevices(): Promise<InputDevices | null> {
  if (!native) return null;
  try {
    return await native.inputDevices();
  } catch {
    return null;
  }
}

export function onInputDevices(cb: (d: InputDevices) => void): () => void {
  if (!native) return () => {};
  let handle: { remove(): Promise<void> } | null = null;
  let stopped = false;
  void native
    .addListener('inputDevices', cb)
    .then((h) => {
      if (stopped) void h.remove();
      else handle = h;
    })
    .catch(() => {});
  return () => {
    stopped = true;
    void handle?.remove();
  };
}
