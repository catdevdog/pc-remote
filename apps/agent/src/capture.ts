// 숨김 캡처 창: 화면을 캡처해 WebRTC로 보내고, DataChannel로 받은 입력을 메인 프로세스로 넘긴다.
import {
  DC_FILE_ID,
  DC_INPUT_ID,
  DC_MOVE_ID,
  QUALITY_PRESETS,
  type AgentMsg,
  type QualityPreset,
  type SenderStats,
  type SignalMsg,
  type StreamConfig,
} from '@pcremote/protocol';
import type { CaptureBridge, SessionStartPayload } from './bridge';
import { setupFileChannel, type FileChannel } from './capture-files';

declare global {
  interface Window {
    agent: CaptureBridge;
  }
}

const agent = window.agent;
const statusEl = document.getElementById('status');

interface Session {
  id: string;
  cfg: StreamConfig;
  preset: QualityPreset;
  moveCh: RTCDataChannel;
  inputCh: RTCDataChannel;
  files: FileChannel;
  phone: SessionStartPayload['phoneScreen'];
  pc: RTCPeerConnection;
  stream: MediaStream;
  statsTimer: number;
  prevBytes: number;
  prevAt: number;
}

let s: Session | null = null;
let startSeq = 0;

function log(level: 'info' | 'warn' | 'error', msg: string) {
  agent.log(level, msg);
  if (statusEl) statusEl.textContent = msg;
}

function preferCodec(tr: RTCRtpTransceiver, codec: StreamConfig['codec']) {
  const caps = RTCRtpSender.getCapabilities('video');
  if (!caps) return;
  const mime = `video/${codec}`.toLowerCase();
  const preferred = caps.codecs.filter((c) => c.mimeType.toLowerCase() === mime);
  if (!preferred.length) {
    log('warn', `${codec} 코덱을 지원하지 않아 기본 순서를 씁니다`);
    return;
  }
  const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== mime);
  tr.setCodecPreferences([...preferred, ...rest]);
}

async function applySenderParams(sess: Session) {
  const sender = sess.pc.getSenders().find((x) => x.track?.kind === 'video');
  if (!sender) return;
  const track = sess.stream.getVideoTracks()[0];
  const settings = track?.getSettings();
  const preset = QUALITY_PRESETS[sess.preset];
  if (track) track.contentHint = preset.hint;
  const srcLong = Math.max(settings?.width ?? 0, settings?.height ?? 0);
  const targetLong = Math.min(preset.longSide, Math.max(sess.phone.long, 1280) || preset.longSide);
  const scale = srcLong > targetLong && targetLong > 0 ? srcLong / targetLong : 1;

  const p = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
  if (!p.encodings?.length) p.encodings = [{}];
  const enc = p.encodings[0]!;
  enc.maxBitrate = preset.maxBitrate;
  enc.maxFramerate = Math.min(sess.cfg.maxFramerate, preset.fps);
  enc.scaleResolutionDownBy = scale;
  p.degradationPreference = 'maintain-framerate';
  try {
    await sender.setParameters(p);
  } catch (e) {
    // degradationPreference를 지원하지 않는 경우 빼고 다시 시도
    delete p.degradationPreference;
    try {
      await sender.setParameters(p);
    } catch (e2) {
      log('warn', `송신 파라미터 적용 실패: ${(e2 as Error).message}`);
      return;
    }
    log('warn', `degradationPreference 미지원: ${(e as Error).message}`);
  }
  log(
    'info',
    `캡처 ${settings?.width}x${settings?.height}@${Math.round(settings?.frameRate ?? 0)} → 축소 ${scale.toFixed(2)}배, ` +
      `최대 ${(preset.maxBitrate / 1e6).toFixed(1)}Mbps, ${sess.cfg.codec}, 프리셋 ${sess.preset}`,
  );
}

/**
 * 대역폭 추정(BWE)은 약 300kbps에서 출발해 10초 넘게 걸려 올라간다.
 * LAN에서는 처음부터 선명하게 보이도록, 받은 answer SDP의 영상 코덱에 Chromium 전용 시작·최소·최대 비트레이트를 넣는다.
 */
function boostBitrate(sdp: string, cfg: StreamConfig): string {
  const maxKbps = Math.round(cfg.maxBitrate / 1000);
  const startKbps = Math.min(maxKbps, 8000);
  const minKbps = Math.min(startKbps, 1000);
  const params = `x-google-start-bitrate=${startKbps};x-google-min-bitrate=${minKbps};x-google-max-bitrate=${maxKbps}`;
  const lines = sdp.split('\r\n');
  const out: string[] = [];
  let inVideo = false;
  let videoPts: string[] = [];
  const codecOf = new Map<string, string>();
  const withFmtp = new Set<string>();

  const flushVideo = () => {
    // fmtp 줄이 없는 코덱(VP8 등)에는 새로 넣는다
    for (const pt of videoPts) {
      const name = codecOf.get(pt);
      if (!name || withFmtp.has(pt) || /^(rtx|red|ulpfec|flexfec-03)$/i.test(name)) continue;
      out.push(`a=fmtp:${pt} ${params}`);
    }
    videoPts = [];
    codecOf.clear();
    withFmtp.clear();
  };

  for (const line of lines) {
    if (line.startsWith('m=')) {
      if (inVideo) flushVideo();
      inVideo = line.startsWith('m=video');
      if (inVideo) videoPts = line.split(' ').slice(3);
      out.push(line);
      continue;
    }
    if (inVideo) {
      const rtpmap = /^a=rtpmap:(\d+) ([^/]+)/.exec(line);
      if (rtpmap) codecOf.set(rtpmap[1]!, rtpmap[2]!);
      const fmtp = /^a=fmtp:(\d+) /.exec(line);
      if (fmtp) {
        const pt = fmtp[1]!;
        withFmtp.add(pt);
        const name = codecOf.get(pt) ?? '';
        if (!/^(rtx|red|ulpfec|flexfec-03)$/i.test(name) && !line.includes('x-google-start-bitrate')) {
          out.push(`${line};${params}`);
          continue;
        }
      }
    }
    out.push(line);
  }
  if (inVideo) {
    // 마지막 m=video 섹션: 끝의 빈 줄 앞에 넣는다
    const tail = out.length && out[out.length - 1] === '' ? out.pop() : undefined;
    flushVideo();
    if (tail !== undefined) out.push(tail);
  }
  return out.join('\r\n');
}

function describeCandidate(c: Record<string, unknown> | undefined) {
  if (!c) return undefined;
  return `${c.candidateType} ${c.address ?? c.ip}:${c.port} ${c.protocol}`;
}

async function collectStats(sess: Session) {
  const report = await sess.pc.getStats();
  const all = new Map<string, Record<string, unknown>>();
  report.forEach((v: Record<string, unknown>) => all.set(v.id as string, v));
  let out: Record<string, unknown> | undefined;
  let pair: Record<string, unknown> | undefined;
  let remoteIn: Record<string, unknown> | undefined;
  for (const v of all.values()) {
    if (v.type === 'outbound-rtp' && v.kind === 'video') out = v;
    if (v.type === 'remote-inbound-rtp' && v.kind === 'video') remoteIn = v;
    if (v.type === 'transport' && typeof v.selectedCandidatePairId === 'string') pair = all.get(v.selectedCandidatePairId);
  }
  if (!pair) {
    for (const v of all.values()) if (v.type === 'candidate-pair' && v.nominated && v.state === 'succeeded') pair = v;
  }
  const now = performance.now();
  let bitrateKbps: number | undefined;
  if (out && typeof out.bytesSent === 'number') {
    if (sess.prevAt) bitrateKbps = Math.round(((out.bytesSent - sess.prevBytes) * 8) / (now - sess.prevAt));
    sess.prevBytes = out.bytesSent;
    sess.prevAt = now;
  }
  const codec = out && typeof out.codecId === 'string' ? all.get(out.codecId) : undefined;
  const rtt =
    typeof pair?.currentRoundTripTime === 'number'
      ? pair.currentRoundTripTime
      : typeof remoteIn?.roundTripTime === 'number'
        ? remoteIn.roundTripTime
        : undefined;
  const stats: SenderStats = {
    at: Date.now(),
    connectionState: sess.pc.connectionState,
    codec: codec ? `${codec.mimeType}${codec.sdpFmtpLine ? ` (${codec.sdpFmtpLine})` : ''}` : undefined,
    encoderImplementation: out?.encoderImplementation as string | undefined,
    powerEfficientEncoder: out?.powerEfficientEncoder as boolean | undefined,
    fps: out?.framesPerSecond as number | undefined,
    width: out?.frameWidth as number | undefined,
    height: out?.frameHeight as number | undefined,
    bitrateKbps,
    qualityLimitationReason: out?.qualityLimitationReason as string | undefined,
    rttMs: rtt !== undefined ? Math.round(rtt * 1000) : undefined,
    localCandidate: describeCandidate(all.get(pair?.localCandidateId as string)),
    remoteCandidate: describeCandidate(all.get(pair?.remoteCandidateId as string)),
  };
  agent.sendStats(stats);
}

function sendAgent(sess: Session, msg: AgentMsg) {
  // 커서 위치는 최신 값만 의미 있으므로 재전송 없는 채널로 보낸다
  const ch = msg.t === 'cursor' ? sess.moveCh : sess.inputCh;
  if (ch.readyState === 'open') ch.send(JSON.stringify(msg));
}

async function stop(reason?: string) {
  const sess = s;
  s = null;
  if (!sess) return;
  clearInterval(sess.statsTimer);
  sess.stream.getTracks().forEach((t) => t.stop());
  sess.pc.close();
  agent.sendStats({ at: Date.now(), connectionState: 'idle' });
  log('info', `캡처 중지${reason ? `: ${reason}` : ''}`);
}

/** 메인이 정한 대상 모니터를 캡처한다(setDisplayMediaRequestHandler가 고른다) */
const captureDisplay = (cfg: StreamConfig) =>
  navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: cfg.maxFramerate, max: cfg.maxFramerate } },
    audio: false,
  });

let switching = false;

/** 캡처 모니터 바꾸기: 새로 캡처해 송신 트랙만 바꾼다(재협상 없음) */
async function switchDisplay(sess: Session) {
  if (switching) return;
  switching = true;
  try {
    const stream = await captureDisplay(sess.cfg);
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('비디오 트랙 없음');
    if (s !== sess) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const sender = sess.pc.getSenders().find((x) => x.track?.kind === 'video');
    if (!sender) throw new Error('송신기 없음');
    await sender.replaceTrack(track);
    const old = sess.stream;
    sess.stream = stream;
    old.getTracks().forEach((t) => t.stop());
    track.onended = () => log('warn', '캡처 트랙이 끝났습니다');
    await applySenderParams(sess);
    agent.displaySwitched(sess.id, true);
  } catch (e) {
    log('error', `모니터 전환 실패: ${(e as Error).message}`);
    agent.displaySwitched(sess.id, false, (e as Error).message);
  } finally {
    switching = false;
  }
}

async function start(p: SessionStartPayload) {
  await stop('새 세션');
  const seq = ++startSeq;
  const cfg = p.config;
  const stream = await captureDisplay(cfg);
  if (seq !== startSeq) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('비디오 트랙 없음');
  track.contentHint = cfg.contentHint;

  const pc = new RTCPeerConnection({ iceServers: [] });
  const moveCh = pc.createDataChannel('move', { negotiated: true, id: DC_MOVE_ID, ordered: false, maxRetransmits: 0 });
  const inputCh = pc.createDataChannel('input', { negotiated: true, id: DC_INPUT_ID, ordered: true });
  const fileCh = pc.createDataChannel('file', { negotiated: true, id: DC_FILE_ID, ordered: true });
  const sess: Session = {
    id: p.sessionId,
    cfg,
    preset: p.preset,
    moveCh,
    inputCh,
    files: setupFileChannel(p.sessionId, fileCh, agent),
    phone: p.phoneScreen,
    pc,
    stream,
    statsTimer: 0,
    prevBytes: 0,
    prevAt: 0,
  };
  s = sess;

  const tr = pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] });
  preferCodec(tr, cfg.codec);

  for (const dc of [moveCh, inputCh]) {
    dc.onmessage = (e) => {
      let msg: unknown;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return; // 형식이 틀린 메시지는 버린다
      }
      const m = msg as { t?: string; preset?: string };
      if (m.t === 'quality' && typeof m.preset === 'string' && m.preset in QUALITY_PRESETS) {
        sess.preset = m.preset as QualityPreset;
        void applySenderParams(sess).then(() => sendAgent(sess, { t: 'quality', preset: sess.preset }));
        return;
      }
      agent.sendInput(sess.id, msg);
    };
  }
  inputCh.onopen = () => {
    sendAgent(sess, { t: 'quality', preset: sess.preset });
    agent.channelOpen(sess.id);
  };
  inputCh.onclose = () => agent.sendInput(sess.id, { t: 'release-all' });

  pc.onicecandidate = (e) => agent.sendSignal(sess.id, { t: 'ice', candidate: e.candidate ? e.candidate.toJSON() : null });
  pc.onconnectionstatechange = () => {
    log('info', `연결 상태: ${pc.connectionState}`);
    if (pc.connectionState === 'failed') log('error', 'ICE 연결 실패. 방화벽·AP 격리·mDNS 설정을 확인하세요.');
  };
  track.onended = () => log('warn', '캡처 트랙이 끝났습니다');

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  agent.sendSignal(sess.id, { t: 'sdp', sdp: pc.localDescription!.toJSON() });
  sess.statsTimer = window.setInterval(() => void collectStats(sess).catch(() => {}), 1000);
  log('info', `세션 ${sess.id.slice(0, 8)} 오퍼 전송`);
}

agent.onStart((p) => {
  start(p).catch((e: Error) => {
    log('error', `캡처 시작 실패: ${e.message}`);
    agent.sendSignal(p.sessionId, { t: 'error', code: 'internal', message: `PC 화면 캡처 실패: ${e.message}` });
  });
});

agent.onAgentMsg((id, msg) => {
  if (s?.id === id) sendAgent(s, msg);
});

agent.onSwitchDisplay((id) => {
  if (s?.id === id) void switchDisplay(s);
});

agent.onFileCtl((id, msg) => {
  if (s?.id === id) s.files.sendCtl(msg);
});

agent.onFileOut((id, job) => {
  if (s?.id === id) s.files.sendJob(job);
  else agent.fileOutProgress(id, job.id, 0, 'error', '연결이 없습니다');
});

agent.onStop((id) => {
  if (s?.id === id) void stop('세션 종료');
});

agent.onSignal(async (id, msg: SignalMsg) => {
  const sess = s;
  if (!sess || sess.id !== id) return;
  try {
    if (msg.t === 'sdp' && msg.sdp.type === 'answer') {
      await sess.pc.setRemoteDescription({ type: 'answer', sdp: boostBitrate(msg.sdp.sdp ?? '', sess.cfg) });
      await applySenderParams(sess);
    } else if (msg.t === 'ice' && msg.candidate) {
      // 폰 쪽 후보는 mDNS(.local)일 수 있다. 해석에 실패해도 PC 쪽 실제 IP 후보로 연결된다
      await sess.pc.addIceCandidate(msg.candidate).catch(() => {});
    }
  } catch (e) {
    log('error', `시그널 처리 실패: ${(e as Error).message}`);
  }
});

log('info', '캡처 창 준비됨');
