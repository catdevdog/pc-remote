// 메인 프로세스 ↔ 렌더러(캡처 창, 메인 창, 승인 창) 사이 IPC 규격. 타입만 담는다.
import type { AgentMsg, DisplayInfo, FileMsg, QualityPreset, Route, SenderStats, SignalMsg, StreamConfig } from '@pcremote/protocol';
import type { Device } from './devices';

export type LogLevel = 'info' | 'warn' | 'error';

export interface SessionStartPayload {
  sessionId: string;
  config: StreamConfig;
  preset: QualityPreset;
  phoneScreen: { long: number; short: number };
  route: Route;
}

/** 메인 → 캡처 창: 이 파일을 폰으로 보내라(내용은 캡처 창이 fileRead로 당겨 간다) */
export interface OutgoingFileJob {
  id: string;
  name: string;
  size: number;
  mime: string;
}

export interface CaptureBridge {
  onStart(cb: (p: SessionStartPayload) => void): void;
  onStop(cb: (sessionId: string) => void): void;
  onSignal(cb: (sessionId: string, msg: SignalMsg) => void): void;
  /** 메인 → 폰으로 보낼 DataChannel 메시지(커서, 클립보드, 모니터 목록) */
  onAgentMsg(cb: (sessionId: string, msg: AgentMsg) => void): void;
  /** 캡처 대상 모니터가 바뀜 → 다시 캡처해 트랙을 바꾼다 */
  onSwitchDisplay(cb: (sessionId: string) => void): void;
  /** 파일 채널로 보낼 제어 메시지 */
  onFileCtl(cb: (sessionId: string, msg: FileMsg) => void): void;
  onFileOut(cb: (sessionId: string, job: OutgoingFileJob) => void): void;
  sendSignal(sessionId: string, msg: SignalMsg): void;
  sendInput(sessionId: string, msg: unknown): void;
  sendStats(stats: SenderStats): void;
  /** 입력 채널이 열림(모니터 목록 등 첫 상태를 보낼 시점) */
  channelOpen(sessionId: string): void;
  displaySwitched(sessionId: string, ok: boolean, message?: string): void;
  /** 폰에서 온 파일 제어 메시지 */
  fileIn(sessionId: string, msg: unknown): void;
  /** 폰에서 온 파일 조각 */
  fileData(sessionId: string, data: ArrayBuffer): void;
  /** 폰으로 보낼 파일 내용 읽기. 끝이면 빈 배열, 실패면 null */
  fileRead(id: string, offset: number, length: number): Promise<Uint8Array | null>;
  fileOutProgress(sessionId: string, id: string, sent: number, state: 'active' | 'done' | 'error' | 'canceled', message?: string): void;
  log(level: LogLevel, msg: string): void;
}

export interface Settings {
  autoStart: boolean;
  startHidden: boolean;
  clipboardSync: boolean;
  defaultPreset: QualityPreset;
  codec: StreamConfig['codec'];
  notifyOnConnect: boolean;
  /** Tailscale(100.64/10) 주소로 들어오는 연결 허용 */
  allowExternal: boolean;
  /** 외부 연결의 시작 화질 */
  externalPreset: QualityPreset;
  /** 외부 연결 때 PIN 확인(PIN은 따로 저장) */
  externalPin: boolean;
  /** 폰에서 보낸 파일 받기 */
  fileReceive: boolean;
  /** 받은 파일 저장 폴더. 비면 다운로드\PC Remote */
  downloadDir: string;
}

export interface ControlAddress {
  iface: string;
  address: string;
  kind: 'lan' | 'hotspot' | 'tailscale';
  hint?: string;
  url: string;
  qr: string;
}

export interface TailscaleState {
  /** tailscale.exe가 있음 */
  installed: boolean;
  /** 100.x 주소가 잡혀 있음 */
  connected: boolean;
  ip?: string;
  /** MagicDNS 이름(예: my-pc.tailnet-xxxx.ts.net) */
  dnsName?: string;
}

export interface TransferView {
  id: string;
  dir: 'in' | 'out';
  name: string;
  size: number;
  done: number;
  state: 'active' | 'queued' | 'done' | 'error' | 'canceled';
  message?: string;
  at: number;
}

export interface ControlState {
  version: string;
  electron: string;
  pcName: string;
  port: number;
  packaged: boolean;
  clientBuilt: boolean;
  inputBackend: string;
  addresses: ControlAddress[];
  apk: { url: string; qr: string } | null;
  session: {
    id: string;
    deviceId: string;
    deviceName: string;
    remote: string;
    route: Route;
    startedAt: number;
    display: string;
  } | null;
  displays: DisplayInfo[];
  devices: Device[];
  stats: SenderStats | null;
  cpu: { systemPercent: number; appReported: number };
  settings: Settings;
  pinSet: boolean;
  downloadDir: string;
  tailscale: TailscaleState;
  transfers: TransferView[];
  logs: { at: number; level: LogLevel; msg: string }[];
}

export interface ControlBridge {
  onState(cb: (s: ControlState) => void): void;
  setSettings(partial: Partial<Settings>): Promise<void>;
  /** PIN 설정(4~8자리 숫자). 빈 문자열이면 지운다. 실패하면 오류 문구 */
  setPin(pin: string): Promise<string | null>;
  pickDownloadDir(): Promise<void>;
  openDownloadDir(): void;
  /** 끌어다 놓은 파일을 폰으로 보낸다 */
  sendDroppedFiles(files: File[]): void;
  /** 파일 선택 창을 띄워 폰으로 보낸다 */
  pickAndSendFiles(): void;
  cancelTransfer(id: string): void;
  clearTransfers(): void;
  disconnect(): void;
  removeDevice(id: string): void;
  renameDevice(id: string, name: string): void;
  openClock(): void;
  openWebrtcInternals(): void;
  openLogs(): void;
  openExternal(url: string): void;
}

export interface PairPayload {
  deviceName: string;
  remote: string;
  code: string;
  expiresAt: number;
}

export interface PairBridge {
  onRequest(cb: (p: PairPayload) => void): void;
  answer(ok: boolean): void;
}
