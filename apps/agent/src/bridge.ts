// 메인 프로세스 ↔ 렌더러(캡처 창, 메인 창, 승인 창) 사이 IPC 규격. 타입만 담는다.
import type { AgentMsg, QualityPreset, SenderStats, SignalMsg, StreamConfig } from '@pcremote/protocol';
import type { Device } from './devices';

export type LogLevel = 'info' | 'warn' | 'error';

export interface SessionStartPayload {
  sessionId: string;
  config: StreamConfig;
  preset: QualityPreset;
  phoneScreen: { long: number; short: number };
}

export interface CaptureBridge {
  onStart(cb: (p: SessionStartPayload) => void): void;
  onStop(cb: (sessionId: string) => void): void;
  onSignal(cb: (sessionId: string, msg: SignalMsg) => void): void;
  /** 메인 → 폰으로 보낼 DataChannel 메시지(커서, 클립보드) */
  onAgentMsg(cb: (sessionId: string, msg: AgentMsg) => void): void;
  sendSignal(sessionId: string, msg: SignalMsg): void;
  sendInput(sessionId: string, msg: unknown): void;
  sendStats(stats: SenderStats): void;
  log(level: LogLevel, msg: string): void;
}

export interface Settings {
  autoStart: boolean;
  startHidden: boolean;
  clipboardSync: boolean;
  defaultPreset: QualityPreset;
  codec: StreamConfig['codec'];
  notifyOnConnect: boolean;
}

export interface ControlAddress {
  iface: string;
  address: string;
  hint?: string;
  url: string;
  qr: string;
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
  session: { id: string; deviceId: string; deviceName: string; remote: string; startedAt: number } | null;
  devices: Device[];
  stats: SenderStats | null;
  cpu: { systemPercent: number; appReported: number };
  settings: Settings;
  logs: { at: number; level: LogLevel; msg: string }[];
}

export interface ControlBridge {
  onState(cb: (s: ControlState) => void): void;
  setSettings(partial: Partial<Settings>): Promise<void>;
  disconnect(): void;
  removeDevice(id: string): void;
  renameDevice(id: string, name: string): void;
  openClock(): void;
  openWebrtcInternals(): void;
  openLogs(): void;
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
