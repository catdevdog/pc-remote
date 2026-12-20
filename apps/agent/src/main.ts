import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerSaveBlocker,
  safeStorage,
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
  PIN_PATTERN,
  PROTOCOL_VERSION,
  QUALITY_PRESETS,
  QUALITY_PRESET_ORDER,
  fingerprintPayload,
  pinDigestInput,
  type AgentAddress,
  type AgentInfo,
  type AgentMsg,
  type DisplayInfo,
  type FileMsg,
  type QualityPreset,
  type Route,
  type SenderStats,
  type SignalMsg,
  type StreamConfig,
  type VideoCodec,
} from '@pcremote/protocol';
import type { ControlState, LogLevel, OutgoingFileJob, PairPayload, SessionStartPayload, Settings } from './bridge';
import { readClipboardFiles } from './clipboard-files';
import { DeviceStore } from './devices';
import { startDiscovery } from './discovery';
import { FileHub } from './files';
import { createInputBackend, sanitizeInput, type Rect } from './input';
import { listLocalAddresses } from './network';
import { startSignalServer, type PairingRequest, type SessionInfo, type SignalServer } from './server';
import { tailscaleState } from './tailscale';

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
  /** 외부 접속 PIN 확인값(DPAPI로 암호화) */
  pin?: { enc: boolean; data: string };
}

const DEFAULT_SETTINGS: Settings = {
  autoStart: true,
  startHidden: true,
  clipboardSync: true,
  defaultPreset: 'balanced',
  codec: 'H264',
  notifyOnConnect: true,
  allowExternal: true,
  externalPreset: 'saver',
  externalPin: false,
  fileReceive: true,
  downloadDir: '',
};
const CODECS: VideoCodec[] = ['H264', 'VP8', 'VP9', 'AV1'];
const PRESETS: readonly QualityPreset[] = QUALITY_PRESET_ORDER;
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
    allowExternal: bool(s.allowExternal, base.allowExternal),
    externalPreset: PRESETS.includes(s.externalPreset as QualityPreset) ? (s.externalPreset as QualityPreset) : base.externalPreset,
    externalPin: bool(s.externalPin, base.externalPin),
    fileReceive: bool(s.fileReceive, base.fileReceive),
    downloadDir: typeof s.downloadDir === 'string' && (s.downloadDir === '' || path.isAbsolute(s.downloadDir)) ? s.downloadDir : base.downloadDir,
  };
}

function loadConfig(): Persisted {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as Partial<Persisted>;
    const pin = raw.pin && typeof raw.pin.data === 'string' ? { enc: raw.pin.enc === true, data: raw.pin.data } : undefined;
    return {
      agentId: typeof raw.agentId === 'string' ? raw.agentId : crypto.randomUUID(),
      settings: sanitizeSettings(raw.settings ?? {}, DEFAULT_SETTINGS),
      pin,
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

function streamConfig(preset: QualityPreset): StreamConfig {
  const p = QUALITY_PRESETS[preset];
  return { ...DEFAULT_STREAM_CONFIG, codec: cfg.settings.codec, maxBitrate: p.maxBitrate, maxLongSide: p.longSide, contentHint: p.hint };
}

// ── 외부 접속 PIN ───────────────────────────────────────────────────
function pinDigest(): string | null {
  const p = cfg.pin;
  if (!p) return null;
  try {
    return p.enc ? safeStorage.decryptString(Buffer.from(p.data, 'base64')) : p.data;
  } catch (e) {
    log('error', `PIN을 읽지 못했습니다. 다시 설정하세요: ${(e as Error).message}`);
    return null;
  }
}

function setPin(pin: string): string | null {
  if (pin === '') {
    delete cfg.pin;
    cfg.settings.externalPin = false;
    saveConfig();
    log('info', '외부 접속 PIN 삭제');
    return null;
  }
  if (!PIN_PATTERN.test(pin)) return 'PIN은 숫자 4~8자리로 정하세요.';
  const digest = crypto.createHash('sha256').update(pinDigestInput(cfg.agentId, pin)).digest('hex');
  const enc = safeStorage.isEncryptionAvailable();
  cfg.pin = { enc, data: enc ? safeStorage.encryptString(digest).toString('base64') : digest };
  cfg.settings.externalPin = true;
  saveConfig();
  log('info', '외부 접속 PIN 설정');
  return null;
}

const downloadDir = () => cfg.settings.downloadDir || path.join(app.getPath('downloads'), 'PC Remote');
const downloadDirLabel = () => (cfg.settings.downloadDir ? cfg.settings.downloadDir : '다운로드\\PC Remote');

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
  route: Route;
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
/** 사용자가 고른 캡처 모니터(앱이 켜져 있는 동안 기억). null = 주 모니터 */
let selectedDisplayId: number | null = null;

const input = createInputBackend(log);

const files = new FileHub({
  saveDir: downloadDir,
  canReceive: () => cfg.settings.fileReceive,
  sendCtl: (msg: FileMsg) => current && captureWin?.webContents.send('session:file-ctl', current.id, msg),
  startOut: (job: OutgoingFileJob) => {
    if (current) captureWin?.webContents.send('session:file-out', current.id, job);
    else files.progress(job.id, 0, 'error', '연결이 없습니다');
  },
  onChange: () => void pushState(),
  onSaved: (name, full) => notify('파일 받음', `${name} · ${downloadDirLabel()}`, () => shell.showItemInFolder(full)),
  log,
});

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
function targetDisplay(): Display {
  if (selectedDisplayId !== null) {
    const d = screen.getAllDisplays().find((x) => x.id === selectedDisplayId);
    if (d) return d;
  }
  return screen.getPrimaryDisplay();
}

function listDisplays(): DisplayInfo[] {
  const primary = screen.getPrimaryDisplay().id;
  return screen
    .getAllDisplays()
    .slice()
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d, i) => ({
      id: String(d.id),
      label: d.label?.trim() || `모니터 ${i + 1}`,
      width: Math.round(d.size.width * d.scaleFactor),
      height: Math.round(d.size.height * d.scaleFactor),
      primary: d.id === primary,
    }));
}

function sendDisplays() {
  sendAgentMsg({ t: 'displays', list: listDisplays(), current: String(targetDisplay().id) });
}

/** 캡처 모니터 변경. 입력 좌표 기준을 먼저 바꾸고 캡처 창이 트랙을 교체한다 */
function selectDisplay(id: string) {
  const d = screen.getAllDisplays().find((x) => String(x.id) === id);
  if (!d || !current) return;
  if (d.id === targetDisplay().id) {
    sendDisplays();
    return;
  }
  selectedDisplayId = d.id;
  updateInputTarget();
  log('info', `캡처 모니터 변경: ${d.label || d.id} (${d.bounds.width}x${d.bounds.height})`);
  captureWin?.webContents.send('session:switch-display', current.id);
}

function onDisplaysChanged() {
  if (!current) return;
  const exists = selectedDisplayId === null || screen.getAllDisplays().some((d) => d.id === selectedDisplayId);
  updateInputTarget();
  if (!exists) {
    selectedDisplayId = null;
    log('warn', '캡처 중인 모니터가 분리돼 주 모니터로 바꿉니다');
    captureWin?.webContents.send('session:switch-display', current.id);
  } else {
    sendDisplays();
  }
}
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
  const first = list.find((a) => a.kind !== 'tailscale') ?? list[0];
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
      ? {
          id: current.id,
          deviceId: current.deviceId,
          deviceName: current.deviceName,
          remote: current.remote,
          route: current.route,
          startedAt: current.startedAt,
          display: String(targetDisplay().id),
        }
      : null,
    displays: listDisplays(),
    devices: devices.list(),
    stats: current ? lastStats : null,
    cpu,
    settings: cfg.settings,
    pinSet: !!cfg.pin,
    downloadDir: downloadDir(),
    tailscale: tailscaleState(list),
    transfers: files.list(),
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
  current = { id: s.id, deviceId: s.deviceId, deviceName: s.deviceName, remote: s.remote, route: s.route, key: s.key, startedAt: Date.now() };
  lastStats = null;
  updateInputTarget();
  if (sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-display-sleep');
  const clamp = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(8000, Math.max(0, v)) : 0);
  const preset = s.route === 'tailscale' ? cfg.settings.externalPreset : cfg.settings.defaultPreset;
  const payload: SessionStartPayload = {
    sessionId: s.id,
    config: streamConfig(preset),
    preset,
    phoneScreen: { long: clamp(s.screen?.long), short: clamp(s.screen?.short) },
    route: s.route,
  };
  captureWin?.webContents.send('session:start', payload);
  startSessionTimers();
  log('info', `세션 시작: ${s.deviceName} (${s.remote}, ${s.route === 'tailscale' ? '외부/Tailscale' : 'LAN'}, 화질 ${preset})`);
  // 외부 연결은 설정과 관계없이 항상 알린다
  if (s.route === 'tailscale') notify('밖에서 원격 연결됨', `${s.deviceName}이(가) Tailscale(${s.remote})로 이 PC를 제어하고 있습니다.`, showMain);
  else if (cfg.settings.notifyOnConnect) notify('원격 연결됨', `${s.deviceName}에서 이 PC를 제어하고 있습니다.`, showMain);
  updateTray();
  void pushState();
}

function onSessionEnd(id: string) {
  captureWin?.webContents.send('session:stop', id);
  if (current?.id !== id) return; // 교체된 이전 세션의 종료 이벤트
  log('info', `세션 종료: ${current.deviceName}`);
  current = null;
  files.abortAll('연결이 끊겼습니다');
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1d1f23' : '#e5e6e0',
    webPreferences: {
      preload: path.join(__dirname, 'preload-control.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void mainWin.loadFile(path.join(STATIC_DIR, 'control.html'));
  // 파일을 창에 떨어뜨려도 그 파일로 이동하지 않게
  mainWin.webContents.on('will-navigate', (e) => e.preventDefault());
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
const fromCapture = (e: IpcMainEvent | IpcMainInvokeEvent) => captureWin !== null && e.sender === captureWin.webContents;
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
    if (msg.t === 'display') {
      selectDisplay(msg.id);
      return;
    }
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
ipcMain.on('capture:channel-open', (e, id: string) => {
  if (fromCapture(e) && current?.id === id) sendDisplays();
});
ipcMain.on('capture:display-switched', (e, id: string, ok: boolean, message?: string) => {
  if (!fromCapture(e) || current?.id !== id) return;
  if (!ok) log('error', `모니터 전환 실패: ${message ?? ''}`);
  sendDisplays();
  void pushState();
});
ipcMain.on('capture:file-in', (e, id: string, msg: unknown) => {
  if (!fromCapture(e) || current?.id !== id) return;
  files.handleCtl(msg, () => {
    readClipboardFiles()
      .catch((err: Error) => {
        log('warn', `복사한 파일 목록을 읽지 못했습니다: ${err.message}`);
        return [] as string[];
      })
      .then((paths) => files.enqueue(paths, 'PC 클립보드'));
  });
});
ipcMain.on('capture:file-data', (e, id: string, data: ArrayBuffer | Uint8Array) => {
  if (fromCapture(e) && current?.id === id) files.handleData(data);
});
ipcMain.handle('capture:file-read', (e, id: string, offset: number, length: number) => {
  if (!fromCapture(e) || typeof id !== 'string' || !Number.isInteger(offset) || !Number.isInteger(length)) return null;
  return files.read(id, offset, length);
});
ipcMain.on('capture:file-out-progress', (e, sid: string, id: string, sent: number, state: 'active' | 'done' | 'error' | 'canceled', message?: string) => {
  if (fromCapture(e)) files.progress(id, sent, state, message);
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
ipcMain.handle('control:set-pin', (e, pin: unknown) => {
  if (!fromMain(e) || typeof pin !== 'string') return '잘못된 요청입니다.';
  const err = setPin(pin);
  void pushState();
  return err;
});
ipcMain.handle('control:pick-download-dir', async (e) => {
  if (!fromMain(e) || !mainWin) return;
  const r = await dialog.showOpenDialog(mainWin, {
    title: '받은 파일 저장 폴더',
    defaultPath: downloadDir(),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return;
  cfg.settings.downloadDir = r.filePaths[0];
  saveConfig();
  log('info', `저장 폴더 변경: ${cfg.settings.downloadDir}`);
  void pushState();
});
ipcMain.on('control:open-download-dir', (e) => {
  if (!fromMain(e)) return;
  const dir = downloadDir();
  fs.mkdirSync(dir, { recursive: true });
  void shell.openPath(dir);
});
const sendPaths = (paths: string[], origin: string) => {
  if (!current) {
    notify('보낼 수 없음', '폰이 연결돼 있을 때만 파일을 보낼 수 있습니다.');
    return;
  }
  void files.enqueue(paths, origin);
};
ipcMain.on('control:send-files', (e, paths: unknown) => {
  if (!fromMain(e) || !Array.isArray(paths)) return;
  sendPaths(paths.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p)), 'PC 창에 놓기');
});
ipcMain.on('control:pick-send-files', async (e) => {
  if (!fromMain(e) || !mainWin) return;
  const r = await dialog.showOpenDialog(mainWin, { title: '폰으로 보낼 파일', properties: ['openFile', 'multiSelections'] });
  if (!r.canceled) sendPaths(r.filePaths, '파일 선택');
});
ipcMain.on('control:cancel-transfer', (e, id: unknown) => fromMain(e) && typeof id === 'string' && files.cancel(id));
ipcMain.on('control:clear-transfers', (e) => fromMain(e) && files.clearFinished());
ipcMain.on('control:open-external', (e, url: unknown) => {
  // 안내 링크만 연다
  if (fromMain(e) && typeof url === 'string' && /^https:\/\/(tailscale\.com|github\.com\/catdevdog\/pc-remote)(\/|$)/.test(url)) void shell.openExternal(url);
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
      policy: () => ({ allowExternal: cfg.settings.allowExternal, pinDigest: cfg.settings.externalPin ? pinDigest() : null }),
      readyExtras: () => {
        const list = listLocalAddresses();
        const addresses: AgentAddress[] = list.map((a) => ({ host: a.address, kind: a.kind }));
        const dns = tailscaleState(list).dnsName;
        if (dns) addresses.push({ host: dns, kind: 'tailscale' });
        return { addresses, saveDir: downloadDirLabel() };
      },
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

  screen.on('display-metrics-changed', onDisplaysChanged);
  screen.on('display-added', onDisplaysChanged);
  screen.on('display-removed', onDisplaysChanged);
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
