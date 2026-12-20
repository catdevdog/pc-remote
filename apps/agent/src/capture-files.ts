// 캡처 창의 파일 채널: 폰에서 온 것은 메인으로 넘기고, PC → 폰은 메인에서 조각을 당겨 와 보낸다.
import { FILE_CHUNK, type FileMsg } from '@pcremote/protocol';
import type { CaptureBridge, OutgoingFileJob } from './bridge';

const HIGH_WATER = 4 * 1024 * 1024;
const LOW_WATER = 1024 * 1024;

export interface FileChannel {
  /** 메인이 보낸 제어 메시지를 폰으로 */
  sendCtl(msg: FileMsg): void;
  /** 파일 하나 보내기(한 번에 하나씩) */
  sendJob(job: OutgoingFileJob): void;
}

export function setupFileChannel(sessionId: string, ch: RTCDataChannel, agent: CaptureBridge): FileChannel {
  ch.binaryType = 'arraybuffer';
  ch.bufferedAmountLowThreshold = LOW_WATER;
  let out: { id: string; cancel: boolean } | null = null;
  const queue: OutgoingFileJob[] = [];

  const rawSend = (msg: FileMsg) => {
    if (ch.readyState === 'open') ch.send(JSON.stringify(msg));
  };

  ch.onmessage = (e) => {
    if (typeof e.data === 'string') {
      let m: unknown;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      const msg = m as { t?: string; id?: string };
      if (msg?.t === 'f-cancel' && out && msg.id === out.id) out.cancel = true;
      agent.fileIn(sessionId, m);
    } else if (e.data instanceof ArrayBuffer) {
      agent.fileData(sessionId, e.data);
    }
  };

  const waitLow = () =>
    new Promise<void>((resolve) => {
      if (ch.bufferedAmount <= HIGH_WATER || ch.readyState !== 'open') return resolve();
      const done = () => {
        ch.removeEventListener('bufferedamountlow', done);
        ch.removeEventListener('close', done);
        resolve();
      };
      ch.addEventListener('bufferedamountlow', done);
      ch.addEventListener('close', done);
    });

  async function run(job: OutgoingFileJob) {
    const st = { id: job.id, cancel: false };
    out = st;
    let offset = 0;
    let lastReport = 0;
    try {
      rawSend({ t: 'f-start', id: job.id, name: job.name, size: job.size, mime: job.mime });
      while (offset < job.size) {
        if (st.cancel) {
          agent.fileOutProgress(sessionId, job.id, offset, 'canceled');
          return;
        }
        if (ch.readyState !== 'open') throw new Error('연결이 끊겼습니다');
        await waitLow();
        const chunk = await agent.fileRead(job.id, offset, FILE_CHUNK);
        if (st.cancel) continue;
        if (!chunk) throw new Error('파일을 읽지 못했습니다');
        if (!chunk.byteLength) throw new Error('보내는 중에 파일이 줄었습니다');
        ch.send(chunk as Uint8Array<ArrayBuffer>);
        offset += chunk.byteLength;
        const now = performance.now();
        if (now - lastReport > 250) {
          lastReport = now;
          agent.fileOutProgress(sessionId, job.id, offset - ch.bufferedAmount, 'active');
        }
      }
      rawSend({ t: 'f-end', id: job.id });
      agent.fileOutProgress(sessionId, job.id, offset, 'done');
    } catch (e) {
      rawSend({ t: 'f-cancel', id: job.id, reason: (e as Error).message });
      agent.fileOutProgress(sessionId, job.id, offset, 'error', (e as Error).message);
    } finally {
      if (out === st) out = null;
      const next = queue.shift();
      if (next) void run(next);
    }
  }

  return {
    sendCtl(msg) {
      if (msg.t === 'f-cancel' && out?.id === msg.id) out.cancel = true;
      rawSend(msg);
    },
    sendJob(job) {
      if (out) queue.push(job);
      else void run(job);
    },
  };
}
