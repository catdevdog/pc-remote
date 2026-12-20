// PC 에이전트와의 연결: WebSocket 시그널링(페어링·인증) + WebRTC(영상 수신, 입력 송신, PC 메시지 수신)
import {
  DC_FILE_ID,
  DC_INPUT_ID,
  DC_MOVE_ID,
  PIN_PATTERN,
  PROTOCOL_VERSION,
  WS_PATH,
  authPayload,
  fingerprintPayload,
  pinDigestInput,
  pinPayload,
  type AgentMsg,
  type InputMsg,
  type SignalMsg,
} from '@pcremote/protocol';
import { hmacHex, safeEqual, sha256Hex } from './crypto';
import type { Target } from './platform';

export type ConnState = 'connecting' | 'authenticating' | 'pairing' | 'pin' | 'signaling' | 'connected' | 'disconnected' | 'error';

export type ReadyMsg = Extract<SignalMsg, { t: 'ready' }>;

export interface ReceiverStats {
  fps?: number;
  width?: number;
  height?: number;
  codec?: string;
  decoder?: string;
  powerEfficientDecoder?: boolean;
  rttMs?: number;
  jitterMs?: number;
  framesDropped?: number;
  bitrateKbps?: number;
  local?: string;
  remote?: string;
}

export interface Credentials {
  deviceId: string;
  key: string;
}

interface Handlers {
  onState(state: ConnState, detail?: string): void;
  onStream(stream: MediaStream): void;
  /** PC 승인 대기 중. 같은 코드가 PC 화면에 보인다 */
  onPairCode(code: string): void;
  onPaired(creds: Credentials): void;
  /** 저장된 기기 키가 더 이상 유효하지 않음 */
  onUnpaired(): void;
  onReady(msg: ReadyMsg): void;
  onAgentMsg(msg: AgentMsg): void;
  /** 파일 전송 채널이 만들어짐(연결될 때마다 새로) */
  onFileChannel(ch: RTCDataChannel): void;
}

type Stat = Record<string, unknown>;

const round2 = (v: number) => Math.round(v * 100) / 100;
const norm = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
const NO_RETRY = new Set(['denied', 'replaced', 'locked', 'bad-version', 'bad-signature', 'pin-failed', 'external-off']);

export class RemoteConnection {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private moveCh: RTCDataChannel | null = null;
  private inputCh: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private acc = { dx: 0, dy: 0 };
  private pendingAbs: { x: number; y: number } | null = null;
  private raf = 0;
  private closed = false;
  private errored = false;
  private prev = { bytes: 0, at: 0 };
  private creds: Credentials | null;
  private pinNonce: string | null = null;
  /** 오류가 재시도할 수 없는 종류인지 */
  fatal = false;

  constructor(
    private readonly target: Target,
    creds: Credentials | null,
    private readonly deviceName: string,
    private readonly agentId: string,
    private readonly h: Handlers,
  ) {
    this.creds = creds;
  }

  /** 외부 접속 PIN 보내기. 형식이 틀리면 false */
  submitPin(pin: string): boolean {
    if (!this.pinNonce || !this.creds || !PIN_PATTERN.test(pin)) return false;
    const digest = sha256Hex(pinDigestInput(this.agentId, pin));
    this.signal({ t: 'pin', mac: hmacHex(digest, pinPayload(this.pinNonce, this.creds.deviceId)) });
    this.pinNonce = null;
    this.h.onState('authenticating');
    return true;
  }

  connect() {
    const ws = new WebSocket(`ws://${this.target.host}:${this.target.port}${WS_PATH}`);
    this.ws = ws;
    this.h.onState('connecting');
    ws.onopen = () => {
      const dpr = window.devicePixelRatio || 1;
      const a = Math.round(screen.width * dpr);
      const b = Math.round(screen.height * dpr);
      this.h.onState('authenticating');
      this.signal({
        t: 'hello',
        v: PROTOCOL_VERSION,
        deviceId: this.creds?.deviceId,
        deviceName: this.deviceName,
        screen: { long: Math.max(a, b), short: Math.min(a, b) },
      });
    };
    ws.onmessage = (e) => {
      let msg: SignalMsg;
      try {
        msg = JSON.parse(String(e.data)) as SignalMsg;
      } catch {
        return;
      }
      this.onSignal(msg).catch((err: Error) => this.fail(`시그널 처리 오류: ${err.message}`));
    };
    ws.onclose = () => {
      this.teardownPc();
      if (!this.closed && !this.errored) this.h.onState('disconnected');
    };
  }

  close() {
    this.closed = true;
    if (this.ws?.readyState === WebSocket.OPEN) this.signal({ t: 'bye' });
    this.ws?.close();
    this.teardownPc();
  }

  // ── 입력 ──────────────────────────────────────────────────────────
  move(dx: number, dy: number) {
    this.acc.dx += dx;
    this.acc.dy += dy;
    this.schedule();
  }

  abs(x: number, y: number, reliable = false) {
    if (reliable) {
      this.pendingAbs = null;
      this.send({ t: 'abs', x: norm(x), y: norm(y) });
      return;
    }
    this.pendingAbs = { x, y };
    this.schedule();
  }

  /** 클릭·키·휠 등. 대기 중인 이동을 먼저 같은 채널로 보내 순서를 지킨다 */
  send(msg: InputMsg) {
    this.flush(true);
    this.sendOn(this.inputCh, msg);
  }

  get canSend() {
    return this.inputCh?.readyState === 'open';
  }

  private schedule() {
    if (!this.raf) this.raf = requestAnimationFrame(() => this.flush(false));
  }

  private flush(reliable: boolean) {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    const ch = reliable ? this.inputCh : this.moveCh;
    if (this.acc.dx || this.acc.dy) {
      this.sendOn(ch, { t: 'move', dx: round2(this.acc.dx), dy: round2(this.acc.dy) });
      this.acc = { dx: 0, dy: 0 };
    }
    if (this.pendingAbs) {
      const { x, y } = this.pendingAbs;
      this.pendingAbs = null;
      this.sendOn(ch, { t: 'abs', x: norm(x), y: norm(y) });
    }
  }

  private sendOn(ch: RTCDataChannel | null, msg: InputMsg) {
    if (ch?.readyState === 'open') ch.send(JSON.stringify(msg));
  }

  // ── 통계 ──────────────────────────────────────────────────────────
  async stats(): Promise<ReceiverStats | null> {
    const pc = this.pc;
    if (!pc) return null;
    const report = await pc.getStats();
    const all = new Map<string, Stat>();
    report.forEach((v: Stat) => all.set(v.id as string, v));
    let inb: Stat | undefined;
    let pair: Stat | undefined;
    for (const v of all.values()) {
      if (v.type === 'inbound-rtp' && v.kind === 'video') inb = v;
      if (v.type === 'transport' && typeof v.selectedCandidatePairId === 'string') pair = all.get(v.selectedCandidatePairId);
    }
    if (!pair) for (const v of all.values()) if (v.type === 'candidate-pair' && v.nominated && v.state === 'succeeded') pair = v;
    const now = performance.now();
    let bitrateKbps: number | undefined;
    if (inb && typeof inb.bytesReceived === 'number') {
      if (this.prev.at) bitrateKbps = Math.round(((inb.bytesReceived - this.prev.bytes) * 8) / (now - this.prev.at));
      this.prev = { bytes: inb.bytesReceived, at: now };
    }
    const codec = inb && typeof inb.codecId === 'string' ? all.get(inb.codecId) : undefined;
    const cand = (id: unknown) => {
      const c = typeof id === 'string' ? all.get(id) : undefined;
      return c ? `${c.candidateType} ${c.address ?? c.ip}:${c.port}` : undefined;
    };
    return {
      fps: inb?.framesPerSecond as number | undefined,
      width: inb?.frameWidth as number | undefined,
      height: inb?.frameHeight as number | undefined,
      codec: codec?.mimeType as string | undefined,
      decoder: inb?.decoderImplementation as string | undefined,
      powerEfficientDecoder: inb?.powerEfficientDecoder as boolean | undefined,
      rttMs: typeof pair?.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : undefined,
      jitterMs: typeof inb?.jitter === 'number' ? Math.round(inb.jitter * 1000) : undefined,
      framesDropped: inb?.framesDropped as number | undefined,
      bitrateKbps,
      local: cand(pair?.localCandidateId),
      remote: cand(pair?.remoteCandidateId),
    };
  }

  // ── 시그널링 ───────────────────────────────────────────────────────
  private signal(msg: SignalMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private fail(detail: string, fatal = false) {
    this.errored = true;
    this.fatal = fatal;
    this.h.onState('error', detail);
  }

  private async onSignal(msg: SignalMsg) {
    switch (msg.t) {
      case 'challenge': {
        if (!this.creds) return this.fail('인증 정보가 없습니다.');
        this.signal({ t: 'auth', mac: hmacHex(this.creds.key, authPayload(msg.nonce, this.creds.deviceId)) });
        return;
      }
      case 'pair-required': {
        if (this.creds) {
          // PC에서 이 기기를 해제했거나 PC를 다시 설치함 → 저장된 키를 버리고 새로 페어링
          this.creds = null;
          this.h.onUnpaired();
        }
        this.signal({ t: 'pair-request', deviceName: this.deviceName });
        return;
      }
      case 'pair-pending':
        this.h.onState('pairing');
        this.h.onPairCode(msg.code);
        return;
      case 'paired':
        this.creds = { deviceId: msg.deviceId, key: msg.key };
        this.h.onPaired(this.creds);
        return;
      case 'pin-required':
        this.pinNonce = msg.nonce;
        this.h.onState('pin');
        return;
      case 'ready':
        this.h.onReady(msg);
        this.createPc();
        return;
      case 'sdp': {
        const pc = this.pc;
        if (!pc || !this.creds || msg.sdp.type !== 'offer') return;
        const expected = hmacHex(this.creds.key, fingerprintPayload(msg.sdp.sdp ?? ''));
        if (typeof msg.sig !== 'string' || !safeEqual(msg.sig, expected)) {
          return this.fail('PC의 보안 서명이 맞지 않습니다. 같은 네트워크에 다른 장치가 끼어들었을 수 있어 연결을 막았습니다.', true);
        }
        await pc.setRemoteDescription(msg.sdp);
        for (const c of this.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        const sdp = pc.localDescription!.toJSON();
        this.signal({ t: 'sdp', sdp, sig: hmacHex(this.creds.key, fingerprintPayload(sdp.sdp ?? '')) });
        return;
      }
      case 'ice': {
        if (!msg.candidate) return;
        if (this.pc?.remoteDescription) await this.pc.addIceCandidate(msg.candidate).catch(() => {});
        else this.pendingIce.push(msg.candidate);
        return;
      }
      case 'error':
        if (msg.code === 'auth-failed' || msg.code === 'unpaired') this.h.onUnpaired();
        this.fail(msg.message, NO_RETRY.has(msg.code));
        return;
      case 'bye':
        this.fail('PC에서 연결을 종료했습니다.', true);
        return;
      default:
        return;
    }
  }

  private onDataMessage = (e: MessageEvent) => {
    try {
      const m = JSON.parse(String(e.data)) as AgentMsg;
      if (m && typeof m === 'object' && typeof m.t === 'string') this.h.onAgentMsg(m);
    } catch {
      /* 무시 */
    }
  };

  private createPc() {
    this.teardownPc();
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    this.prev = { bytes: 0, at: 0 };
    pc.ontrack = (e) => this.h.onStream(e.streams[0] ?? new MediaStream([e.track]));
    this.moveCh = pc.createDataChannel('move', { negotiated: true, id: DC_MOVE_ID, ordered: false, maxRetransmits: 0 });
    this.inputCh = pc.createDataChannel('input', { negotiated: true, id: DC_INPUT_ID, ordered: true });
    this.h.onFileChannel(pc.createDataChannel('file', { negotiated: true, id: DC_FILE_ID, ordered: true }));
    this.moveCh.onmessage = this.onDataMessage;
    this.inputCh.onmessage = this.onDataMessage;
    pc.onicecandidate = (e) => this.signal({ t: 'ice', candidate: e.candidate ? e.candidate.toJSON() : null });
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return;
      if (pc.connectionState === 'connected') this.h.onState('connected');
      else if (pc.connectionState === 'failed')
        this.fail('화면 연결에 실패했습니다. PC 방화벽에서 PC Remote가 허용돼 있는지 확인하세요.');
    };
    this.h.onState('signaling');
  }

  private teardownPc() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.pendingIce = [];
    this.moveCh = null;
    this.inputCh = null;
    this.pc?.close();
    this.pc = null;
  }
}
