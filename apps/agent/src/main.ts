import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  desktopCapturer,
  ipcMain,
  nativeImage,
  powerSaveBlocker,
  screen,
  session,
  shell,
  type Display,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import {
  APK_PATH,
  DEFAULT_PORT,
  DEFAULT_STREAM_CONFIG,
  DISCOVERY_MAGIC,
  DISCOVERY_PORT,
  MAX_CLIPBOARD,
  PROTOCOL_VERSION,
  QUALITY_PRESETS,
  fingerprintPayload,
  type AgentInfo,
  type AgentMsg,
  type QualityPreset,
  type SenderStats,
  type SignalMsg,
  type StreamConfig,
  type VideoCodec,
} from '@pcremote/protocol';
import type { ControlState, LogLevel, PairPayload, SessionStartPayload, Settings } from './bridge';
import { DeviceStore } from './devices';
import { startDiscovery } from './discovery';
import { createInputBackend, sanitizeInput, type Rect } from './input';
import { listLocalAddresses } from './network';
import { startSignalServer, type PairingRequest, type SessionInfo, type SignalServer } from './server';

// ── Chromium 스위치: app ready 전에 넣어야 한다 ─────────────────────────
// WebRTC ICE 후보의 사설 IP를 mDNS(.local)로 가리지 않게 한다. 핫스팟처럼 mDNS 해석이 안 되는 망에서도 직결되게 하기 위함
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
if (process.env.PCR_ENABLE_FEATURES) app.commandLine.appendSwitch('enable-features', process.env.PCR_ENABLE_FEATURES);
// 숨김 캡처 창이 백그라운드로 취급돼 느려지지 않게
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

if (!app.requestSingleInstanceLock()) app.exit(0);
if (process.platform === 'win32') app.setAppUserModelId('io.github.catdevdog.pcremote');

const PORT = Number(process.env.PCR_PORT) || DEFAULT_PORT;
const START_HIDDEN = process.argv.includes('--hidden');
const STATIC_DIR = path.join(__dirname, '../static');
const RES_DIR = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../resources');
const CLIENT_DIR =
  process.env.PCR_CLIENT_DIR ??
  (app.isPackaged ? path.join(process.resourcesPath, 'client') : path.resolve(__dirname, '../../client/dist'));

// ── 로그(파일에도 남긴다) ─────────────────────────────────────────────
const logs: ControlState['logs'] = [];
let logFile: string | null = null;

function log(level: LogLevel, msg: string) {
  const at = Date.now();
  logs.push({ at, level, msg });
  if (logs.length > 300) logs.splice(0, logs.length - 300);
  const line = `${new Date(at).toISOString()} [${level}] ${msg}`;
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
  if (!logFile) return;
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2_000_000) fs.renameSync(logFile, `${logFile}.1`);
    fs.appendFileSync(logFile, line + '\n');
  } catch {
    /* 로그 실패는 무시 */
  }
}

// ── 설정 ────────────────────────────────────────────────────────────
interface Persisted {
  agentId: string;
  settings: Settings;
}

const DEFAULT_SETTINGS: Settings = {
  autoStart: true,
  startHidden: true,
  clipboardSync: true,
  defaultPreset: 'balanced',
  codec: 'H264',
  notifyOnConnect: true,
};
const CODECS: VideoCodec[] = ['H264', 'VP8', 'VP9', 'AV1'];
const PRESETS: QualityPreset[] = ['speed', 'balanced', 'quality'];
const configPath = () => path.join(app.getPath('userData'), 'pc-remote.json');

function sanitizeSettings(s: Partial<Settings>, base: Settings): Settings {
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  return {
    autoStart: bool(s.autoStart, base.autoStart),
    startHidden: bool(s.startHidden, base.startHidden),
    clipboardSync: bool(s.clipboardSync, base.clipboardSync),
    notifyOnConnect: bool(s.notifyOnConnect, base.notifyOnConnect),
    defaultPreset: PRESETS.includes(s.defaultPreset as QualityPreset) ? (s.defaultPreset as QualityPreset) : base.defaultPreset,
    codec: CODECS.includes(s.codec as VideoCodec) ? (s.codec as VideoCodec) : base.codec,
  };
}

function loadConfig(): Persisted {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as Partial<Persisted>;
    return {
      agentId: typeof raw.agentId === 'string' ? raw.agentId : crypto.randomUUID(),
      settings: sanitizeSettings(raw.settings ?? {}, DEFAULT_SETTINGS),
    };
  } catch {
    return { agentId: crypto.randomUUID(), settings: { ...DEFAULT_SETTINGS } };
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
  } catch (e) {
    log('error', `설정 저장 실패: ${(e as Error).message}`);
  }
}

function streamConfig(): StreamConfig {
  const p = QUALITY_PRESETS[cfg.settings.defaultPreset];
  return { ...DEFAULT_STREAM_CONFIG, codec: cfg.settings.codec, maxBitrate: p.maxBitrate, maxLongSide: p.longSide, contentHint: p.hint };
}

function applyAutoStart() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  app.setLoginItemSettings({ openAtLogin: cfg.settings.autoStart, args: ['--hidden'] });
}

// ── 상태 ────────────────────────────────────────────────────────────
interface Current {
  id: string;
  deviceId: string;
  deviceName: string;
  remote: string;
  key: string;
  startedAt: number;
}

let cfg: Persisted;
let devices: DeviceStore;
let server: SignalServer | null = null;
let stopDiscovery: (() => void) | null = null;
let captureWin: BrowserWindow | null = null;
let mainWin: BrowserWindow | null = null;
let pairWin: BrowserWindow | null = null;
let clockWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let current: Current | null = null;
let lastStats: SenderStats | null = null;
let sleepBlocker: number | null = null;
let sessionTimers: NodeJS.Timeout[] = [];
let lastClip = '';
let pending: { payload: PairPayload; resolve: (ok: boolean) => void } | null = null;
const qrCache = new Map<string, string>();

const input = createInputBackend(log);

function apkPath(): string | null {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'pc-remote.apk'), path.join(app.getPath('userData'), 'pc-remote.apk')]
    : [path.resolve(__dirname, '../../mobile/release/pc-remote.apk'), path.join(app.getPath('userData'), 'pc-remote.apk')];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function agentInfo(): AgentInfo {
  return {
    app: 'pc-remote',
    agentId: cfg.agentId,
    name: os.hostname(),
    version: app.getVersion(),
    protocol: PROTOCOL_VERSION,
    port: PORT,
    apk: apkPath() !== null,
  };
}

const hmac = (key: string, data: string) => crypto.createHmac('sha256', key).update(data).digest('hex');
const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ── 캡처 대상 모니터 ─────────────────────────────────────────────────
const targetDisplay = (): Display => screen.getPrimaryDisplay();
const toPhysical = (r: Rect): Rect => (process.platform === 'win32' ? screen.dipToScreenRect(null, r) : r);

function updateInputTarget() {
  const d = toPhysical(targetDisplay().bounds);
  const all = screen.getAllDisplays().map((x) => toPhysical(x.bounds));
  const minX = Math.min(...all.map((r) => r.x));
  const minY = Math.min(...all.map((r) => r.y));
  const maxX = Math.max(...all.map((r) => r.x + r.width));
  const maxY = Math.max(...all.map((r) => r.y + r.height));
  input.setTarget(d, { x: minX, y: minY, width: maxX - minX, height: maxY - minY });
}

// ── CPU 측정 ────────────────────────────────────────────────────────
let prevCpu = os.cpus().map((c) => c.times);
let cpu = { systemPercent: 0, appReported: 0 };
function sampleCpu() {
  const now = os.cpus().map((c) => c.times);
  let idle = 0;
  let total = 0;
  const sum = (x: os.CpuInfo['times']) => x.user + x.nice + x.sys + x.irq + x.idle;
  now.forEach((t, i) => {
    const p = prevCpu[i];
    if (!p) return;
    idle += t.idle - p.idle;
    total += sum(t) - sum(p);
  });
  prevCpu = now;
  const appReported = app.getAppMetrics().reduce((s, m) => s + m.cpu.percentCPUUsage, 0);
  cpu = { systemPercent: total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : 0, appReported: Math.round(appReported * 10) / 10 };
}

function logStats(s: SenderStats) {
  const hw = s.powerEfficientEncoder === undefined ? '미확인' : s.powerEfficientEncoder ? 'HW' : 'SW';
  log(
    'info',
    `[stats] ${s.connectionState} ${s.codec ?? '-'} enc=${s.encoderImplementation ?? '-'}(${hw}) ` +
      `${s.width ?? '-'}x${s.height ?? '-'}@${s.fps ?? '-'} ${s.bitrateKbps ?? '-'}kbps rtt=${s.rttMs ?? '-'}ms ` +
      `limit=${s.qualityLimitationReason ?? '-'} pc=${s.localCandidate ?? '-'} phone=${s.remoteCandidate ?? '-'} ` +
      `cpu=${cpu.systemPercent}% app=${cpu.appReported}%`,
  );
}

// ── 아이콘 ──────────────────────────────────────────────────────────
const icon = (name: string) => nativeImage.createFromPath(path.join(RES_DIR, name));

function updateTray() {
  if (!tray) return;
  tray.setImage(icon(current ? 'tray-active.png' : 'tray.png'));
  tray.setToolTip(current ? `PC Remote: ${current.deviceName} 연결됨` : 'PC Remote: 대기 중');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: current ? `연결됨: ${current.deviceName}` : '대기 중', enabled: false },
      { type: 'separator' },
      { label: '열기', click: showMain },
      { label: '연결 끊기', enabled: current !== null, click: () => server?.kick('PC에서 연결을 끊었습니다.') },
      { type: 'separator' },
      {
        label: 'Windows 시작 시 자동 실행',
        type: 'checkbox',
        checked: cfg.settings.autoStart,
        click: (item) => {
          cfg.settings.autoStart = item.checked;
          saveConfig();
          applyAutoStart();
          void pushState();
        },
      },
      { type: 'separator' },
      { label: '종료', click: quit },
    ]),
  );
}

function notify(title: string, body: string, onClick?: () => void) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: path.join(RES_DIR, 'icon.png'), silent: false });
  if (onClick) n.on('click', onClick);
  n.show();
}

// ── 메인 창 상태 ─────────────────────────────────────────────────────
async function qr(url: string) {
  let v = qrCache.get(url);
  if (!v) {
    v = await QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    qrCache.set(url, v);
  }
  return v;
}

async function pushState() {
  if (!mainWin || mainWin.isDestroyed() || !mainWin.isVisible()) return;
  const list = listLocalAddresses();
  const addresses = await Promise.all(
    list.map(async (a) => {
      const url = `http://${a.address}:${PORT}/`;
      return { ...a, url, qr: await qr(url) };
    }),
  );
  const first = list[0];
  const apkUrl = apkPath() && first ? `http://${first.address}:${PORT}${APK_PATH}` : null;
  const state: ControlState = {
    version: app.getVersion(),
    electron: process.versions.electron,
    pcName: os.hostname(),
    port: PORT,
    packaged: app.isPackaged,
    clientBuilt: fs.existsSync(path.join(CLIENT_DIR, 'index.html')),
    inputBackend: input.name,
    addresses,
    apk: apkUrl ? { url: apkUrl, qr: await qr(apkUrl) } : null,
    session: current
      ? { id: current.id, deviceId: current.deviceId, deviceName: current.deviceName, remote: current.remote, startedAt: current.startedAt }
      : null,
    devices: devices.list(),
    stats: current ? lastStats : null,
    cpu,
    settings: cfg.settings,
    logs: logs.slice(-60),
  };
  mainWin.webContents.send('control:state', state);
}

// ── 세션 ────────────────────────────────────────────────────────────
function sendAgentMsg(msg: AgentMsg) {
  if (current) captureWin?.webContents.send('session:agent-msg', current.id, msg);
}

function startSessionTimers() {
  stopSessionTimers();
  // 커서 위치(커서 따라가기 확대용). 바뀔 때만 보낸다
  let lx = -1;
  let ly = -1;
  sessionTimers.push(
    setInterval(() => {
      const p = screen.getCursorScreenPoint();
      const b = targetDisplay().bounds;
      const x = Math.round(((p.x - b.x) / b.width) * 10000) / 10000;
      const y = Math.round(((p.y - b.y) / b.height) * 10000) / 10000;
      if (x === lx && y === ly) return;
      lx = x;
      ly = y;
      sendAgentMsg({ t: 'cursor', x, y, visible: x >= 0 && x <= 1 && y >= 0 && y <= 1 });
    }, 33),
  );
  // PC 클립보드 → 폰 (Electron 45부터 clipboard API는 Promise를 돌려준다)
  let reading = false;
  void clipboard.readText().then((t) => (lastClip = t), () => {});
  sessionTimers.push(
    setInterval(() => {
      if (!cfg.settings.clipboardSync || reading) return;
      reading = true;
      clipboard
        .readText()
        .then((text) => {
          if (!text || text === lastClip) return;
          lastClip = text;
          if (text.length <= MAX_CLIPBOARD) sendAgentMsg({ t: 'clip', text });
        })
        .catch(() => {})
        .finally(() => (reading = false));
    }, 700),
  );
}

function stopSessionTimers() {
  sessionTimers.forEach(clearInterval);
  sessionTimers = [];
}

function onSessionStart(s: SessionInfo) {
  current = { id: s.id, deviceId: s.deviceId, deviceName: s.deviceName, remote: s.remote, key: s.key, startedAt: Date.now() };
  lastStats = null;
  updateInputTarget();
  if (sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-display-sleep');
  const clamp = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(8000, Math.max(0, v)) : 0);
  const payload: SessionStartPayload = {
    sessionId: s.id,
    config: streamConfig(),
    preset: cfg.settings.defaultPreset,
    phoneScreen: { long: clamp(s.screen?.long), short: clamp(s.screen?.short) },
  };
  captureWin?.webContents.send('session:start', payload);
  startSessionTimers();
  log('info', `세션 시작: ${s.deviceName} (${s.remote})`);
  if (cfg.settings.notifyOnConnect) notify('원격 연결됨', `${s.deviceName}에서 이 PC를 제어하고 있습니다.`, showMain);
  updateTray();
  void pushState();
}

function onSessionEnd(id: string) {
  captureWin?.webContents.send('session:stop', id);
  if (current?.id !== id) return; // 교체된 이전 세션의 종료 이벤트
  log('info', `세션 종료: ${current.deviceName}`);
  current = null;
  stopSessionTimers();
  input.releaseAll();
  if (sleepBlocker !== null) {
    powerSaveBlocker.stop(sleepBlocker);
    sleepBlocker = null;
  }
  updateTray();
  void pushState();
}

function onSignal(id: string, msg: SignalMsg) {
  if (current?.id !== id) return;
  if (msg.t === 'bye') {
    server?.kick('연결을 종료했습니다.', id);
    return;
  }
  if (msg.t === 'sdp') {
    const expected = hmac(current.key, fingerprintPayload(msg.sdp.sdp ?? ''));
    if (typeof msg.sig !== 'string' || !safeEqual(msg.sig, expected)) {
      log('error', 'SDP 서명 불일치. 중간자 공격 가능성이 있어 연결을 끊습니다.');
      server?.kick('보안 서명이 맞지 않아 연결을 끊었습니다.', id);
      return;
    }
  }
  captureWin?.webContents.send('session:signal', id, msg);
}

// ── 페어링 승인 ──────────────────────────────────────────────────────
function requestPairing(req: PairingRequest, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const payload: PairPayload = { ...req, expiresAt: Date.now() + 60_000 };
    const finish = (ok: boolean) => {
      if (!pending) return;
      pending = null;
      signal.removeEventListener('abort', onAbort);
      if (pairWin && !pairWin.isDestroyed()) pairWin.close();
      resolve(ok);
    };
    const onAbort = () => finish(false);
    signal.addEventListener('abort', onAbort);
    pending = { payload, resolve: finish };
    showPairWindow();
    notify('새 기기 연결 요청', `${req.deviceName} (코드 ${req.code})`, showPairWindow);
  });
}

function showPairWindow() {
  if (!pending) return;
  if (pairWin && !pairWin.isDestroyed()) {
    pairWin.show();
    pairWin.focus();
    pairWin.webContents.send('pair:request', pending.payload);
    return;
  }
  pairWin = new BrowserWindow({
    width: 420,
    height: 420,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    title: '새 기기 연결 요청',
    icon: path.join(RES_DIR, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload-pair.js'), contextIsolation: true, sandbox: true },
  });
  void pairWin.loadFile(path.join(STATIC_DIR, 'pair.html'));
  // 프리로드의 ready 신호는 페이지 스크립트보다 먼저 와서 놓칠 수 있다. 로드가 끝난 뒤에도 보낸다
  pairWin.webContents.on('did-finish-load', () => {
    if (pending) pairWin?.webContents.send('pair:request', pending.payload);
  });
  pairWin.on('closed', () => {
    pairWin = null;
    pending?.resolve(false);
  });
}

// ── 창 ──────────────────────────────────────────────────────────────
function createCaptureWindow() {
  captureWin = new BrowserWindow({
    show: false,
    width: 480,
    height: 320,
    title: 'PC Remote capture',
    webPreferences: {
      preload: path.join(__dirname, 'preload-capture.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  void captureWin.loadFile(path.join(STATIC_DIR, 'capture.html'));
  captureWin.on('closed', () => (captureWin = null));
}

function showMain() {
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
    void pushState();
    return;
  }
  mainWin = new BrowserWindow({
    width: 900,
    height: 680,
    minWidth: 720,
    minHeight: 560,
    title: 'PC Remote',
    autoHideMenuBar: true,
    icon: path.join(RES_DIR, 'icon.png'),
    backgroundColor: '#111318',
    webPreferences: {
      preload: path.join(__dirname, 'preload-control.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void mainWin.loadFile(path.join(STATIC_DIR, 'control.html'));
  mainWin.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    mainWin?.hide();
  });
  mainWin.on('show', () => void pushState());
  mainWin.on('closed', () => (mainWin = null));
}

function openClock() {
  if (clockWin && !clockWin.isDestroyed()) {
    clockWin.focus();
    return;
  }
  clockWin = new BrowserWindow({
    width: 760,
    height: 300,
    title: '지연 측정 시계',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  void clockWin.loadFile(path.join(STATIC_DIR, 'clock.html'));
  clockWin.on('closed', () => (clockWin = null));
}

function openWebrtcInternals() {
  const w = new BrowserWindow({ width: 1100, height: 800, title: 'webrtc-internals', autoHideMenuBar: true });
  w.loadURL('chrome://webrtc-internals').catch((e: Error) => {
    log('warn', `webrtc-internals 열기 실패: ${e.message}`);
    w.close();
  });
}

function quit() {
  quitting = true;
  app.quit();
}

// ── IPC ─────────────────────────────────────────────────────────────
const fromCapture = (e: IpcMainEvent) => captureWin !== null && e.sender === captureWin.webContents;
const fromMain = (e: IpcMainInvokeEvent | IpcMainEvent) => mainWin !== null && e.sender === mainWin.webContents;
const fromPair = (e: IpcMainEvent) => pairWin !== null && e.sender === pairWin.webContents;

ipcMain.on('capture:signal', (e, id: string, msg: SignalMsg) => {
  if (!fromCapture(e) || current?.id !== id) return;
  // 오퍼에 DTLS 지문 서명을 붙인다. 폰은 기기 키로 검증한다
  if (msg.t === 'sdp') msg = { ...msg, sig: hmac(current.key, fingerprintPayload(msg.sdp.sdp ?? '')) };
  server?.sendTo(id, msg);
});
ipcMain.on('capture:input', (e, id: string, raw: unknown) => {
  if (!fromCapture(e) || current?.id !== id) return;
  const msg = sanitizeInput(raw);
  if (!msg) return;
  try {
    if (msg.t === 'clip-set') {
      lastClip = msg.text;
      void clipboard
        .writeText(msg.text)
        .then(() => {
          if (msg.paste && current?.id === id) input.handle({ t: 'key', k: 'v', mods: ['ctrl'] });
        })
        .catch((err: Error) => log('error', `클립보드 쓰기 실패: ${err.message}`));
      return;
    }
    if (msg.t === 'quality') return; // 캡처 창이 직접 적용
    input.handle(msg);
  } catch (err) {
    log('error', `입력 처리 실패: ${(err as Error).message}`);
  }
});
ipcMain.on('capture:stats', (e, s: SenderStats) => {
  if (fromCapture(e)) lastStats = s;
});
ipcMain.on('capture:log', (e, level: LogLevel, msg: string) => {
  if (fromCapture(e)) log(level, `[capture] ${msg}`);
});

ipcMain.handle('control:set-settings', (e, partial: Partial<Settings>) => {
  if (!fromMain(e)) return;
  cfg.settings = sanitizeSettings(partial, cfg.settings);
  saveConfig();
  applyAutoStart();
  updateTray();
  log('info', `설정 변경: ${JSON.stringify(cfg.settings)}`);
  void pushState();
});
ipcMain.on('control:disconnect', (e) => fromMain(e) && server?.kick('PC에서 연결을 끊었습니다.'));
ipcMain.on('control:remove-device', (e, id: string) => {
  if (!fromMain(e) || typeof id !== 'string') return;
  const name = devices.name(id);
  devices.remove(id);
  if (current?.deviceId === id) server?.kick('PC에서 이 기기의 등록을 해제했습니다.');
  log('info', `기기 해제: ${name ?? id}`);
  void pushState();
});
ipcMain.on('control:rename-device', (e, id: string, name: string) => {
  if (!fromMain(e) || typeof id !== 'string' || typeof name !== 'string') return;
  devices.rename(id, name);
  void pushState();
});
ipcMain.on('control:open-clock', (e) => fromMain(e) && openClock());
ipcMain.on('control:open-internals', (e) => fromMain(e) && openWebrtcInternals());
ipcMain.on('control:open-logs', (e) => fromMain(e) && logFile && void shell.openPath(path.dirname(logFile)));
ipcMain.on('control:ready', (e) => fromMain(e) && void pushState());

ipcMain.on('pair:ready', (e) => {
  if (fromPair(e) && pending) pairWin?.webContents.send('pair:request', pending.payload);
});
ipcMain.on('pair:answer', (e, ok: unknown) => {
  if (fromPair(e)) pending?.resolve(ok === true);
});

// ── 시작 ────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  const logDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  logFile = path.join(logDir, 'agent.log');
  log('info', `PC Remote ${app.getVersion()} 시작 (Electron ${process.versions.electron}, ${app.isPackaged ? '설치본' : '개발'})`);

  cfg = loadConfig();
  saveConfig();
  applyAutoStart();
  devices = new DeviceStore(app.getPath('userData'), log);

  // getDisplayMedia 요청을 선택 창 없이 대상 모니터로 허용한다(캡처 창에서만)
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const ok = captureWin !== null && request.frame?.url?.startsWith('file:') === true;
    if (!ok) {
      callback({});
      return;
    }
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const id = String(targetDisplay().id);
        const src = sources.find((s) => s.display_id === id) ?? sources[0];
        if (!src) throw new Error('캡처할 화면이 없습니다');
        callback({ video: src });
      })
      .catch((err: Error) => {
        log('error', `화면 소스 조회 실패: ${err.message}`);
        callback({});
      });
  });

  createCaptureWindow();
  tray = new Tray(icon('tray.png'));
  tray.on('click', showMain);
  tray.on('double-click', showMain);
  updateTray();
  if (!(START_HIDDEN && cfg.settings.startHidden)) showMain();

  try {
    server = await startSignalServer({
      port: PORT,
      clientDir: CLIENT_DIR,
      apkPath,
      info: agentInfo,
      devices,
      events: { onSessionStart, onSessionEnd, onSignal, requestPairing, log },
    });
    log('info', `서버 시작: 포트 ${PORT}, 클라이언트 ${CLIENT_DIR}, APK ${apkPath() ?? '없음'}`);
  } catch (e) {
    log('error', `서버 시작 실패(포트 ${PORT} 사용 중?): ${(e as Error).message}`);
    notify('PC Remote 시작 실패', `포트 ${PORT}을 열 수 없습니다. 이미 실행 중인지 확인하세요.`);
  }
  stopDiscovery = startDiscovery(
    DISCOVERY_PORT,
    () => ({ magic: DISCOVERY_MAGIC, agentId: cfg.agentId, name: os.hostname(), port: PORT, protocol: PROTOCOL_VERSION }),
    log,
  );

  screen.on('display-metrics-changed', () => current && updateInputTarget());
  let tick = 0;
  setInterval(() => {
    sampleCpu();
    void pushState();
    // 연결 중에는 5초마다 통계를 로그로 남긴다
    if (current && lastStats && ++tick % 5 === 0) logStats(lastStats);
  }, 1000);
});

app.on('second-instance', showMain);
app.on('window-all-closed', () => {
  /* 트레이에 상주한다 */
});
app.on('before-quit', () => {
  quitting = true;
  input.releaseAll();
  stopDiscovery?.();
  server?.close();
});
