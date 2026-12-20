// 파일 전송(폰 쪽). DataChannel 'file' 하나로 양방향을 주고받는다.
// 보내는 쪽은 한 번에 한 파일씩: f-start → 바이너리 조각 → f-end. 받는 쪽은 저장 후 f-saved로 답한다.
import { FILE_CHUNK, type FileMsg } from '@pcremote/protocol';
import { openSaveSink, type SaveSink } from './platform';

export interface Transfer {
  id: string;
  dir: 'up' | 'down';
  name: string;
  size: number;
  done: number;
  mime: string;
  state: 'queued' | 'active' | 'saving' | 'done' | 'error' | 'canceled';
  message?: string;
  /** 받은 파일 열기용(앱: content:// 주소) */
  uri?: string;
  folder?: string;
}

interface Upload {
  t: Transfer;
  file: File;
  cancel: boolean;
}

interface Download {
  t: Transfer;
  sink: Promise<SaveSink>;
  /** 조각을 순서대로 쓰기 위한 사슬 */
  chain: Promise<void>;
  failed: boolean;
}

const HIGH_WATER = 4 * 1024 * 1024;
const LOW_WATER = 1024 * 1024;
const KEEP = 30;

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class FileTransfers {
  private ch: RTCDataChannel | null = null;
  private items: Transfer[] = [];
  private queue: Upload[] = [];
  private up: Upload | null = null;
  private down: Download | null = null;
  private notifyTimer = 0;

  constructor(
    private readonly onChange: (list: Transfer[]) => void,
    private readonly onNotice: (msg: string) => void,
  ) {}

  get list() {
    return this.items;
  }

  get connected() {
    return this.ch?.readyState === 'open';
  }

  attach(ch: RTCDataChannel) {
    this.ch = ch;
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = LOW_WATER;
    ch.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          this.onCtl(JSON.parse(e.data) as FileMsg);
        } catch {
          /* 형식 오류는 버린다 */
        }
      } else if (e.data instanceof ArrayBuffer) {
        this.onData(e.data);
      }
    };
    ch.onopen = () => this.pump();
    ch.onclose = () => this.detach('연결이 끊겼습니다');
  }

  /** 연결이 끊김: 진행 중인 것은 실패, 대기 중인 보내기는 다시 연결되면 이어서 보낸다 */
  detach(reason: string) {
    if (this.ch) this.ch.onmessage = null;
    this.ch = null;
    if (this.up) {
      this.up.cancel = true;
      this.end(this.up.t, 'error', reason);
      this.up = null;
    }
    if (this.down) this.abortDown('error', reason);
    for (const t of this.items) if (t.state === 'saving' && t.dir === 'up') this.end(t, 'error', reason);
    this.changed(true);
  }

  // ── 폰 → PC ──────────────────────────────────────────────────────
  send(files: File[]) {
    for (const file of files) {
      const t: Transfer = {
        id: newId(),
        dir: 'up',
        name: file.name || '파일',
        size: file.size,
        done: 0,
        mime: file.type || 'application/octet-stream',
        state: 'queued',
      };
      this.add(t);
      this.queue.push({ t, file, cancel: false });
    }
    this.pump();
  }

  /** PC 클립보드에 복사된 파일을 보내 달라고 요청 */
  pull() {
    return this.ctl({ t: 'f-pull' });
  }

  cancel(id: string) {
    const qi = this.queue.findIndex((u) => u.t.id === id);
    if (qi >= 0) {
      const [u] = this.queue.splice(qi, 1);
      this.end(u!.t, 'canceled');
      return;
    }
    if (this.up?.t.id === id) {
      this.up.cancel = true;
      this.ctl({ t: 'f-cancel', id, reason: '폰에서 취소했습니다' });
      return;
    }
    if (this.down?.t.id === id) {
      this.ctl({ t: 'f-cancel', id, reason: '폰에서 취소했습니다' });
      this.abortDown('canceled');
    }
  }

  clearFinished() {
    this.items = this.items.filter((t) => t.state === 'queued' || t.state === 'active' || t.state === 'saving');
    this.changed(true);
  }

  private ctl(msg: FileMsg): boolean {
    if (this.ch?.readyState !== 'open') return false;
    this.ch.send(JSON.stringify(msg));
    return true;
  }

  private waitLow(ch: RTCDataChannel) {
    return new Promise<void>((resolve) => {
      if (ch.bufferedAmount <= HIGH_WATER || ch.readyState !== 'open') return resolve();
      const done = () => {
        ch.removeEventListener('bufferedamountlow', done);
        ch.removeEventListener('close', done);
        resolve();
      };
      ch.addEventListener('bufferedamountlow', done);
      ch.addEventListener('close', done);
    });
  }

  private pump() {
    const ch = this.ch;
    if (this.up || !ch || ch.readyState !== 'open') return;
    const u = this.queue.shift();
    if (!u) return;
    this.up = u;
    void this.upload(ch, u);
  }

  private async upload(ch: RTCDataChannel, u: Upload) {
    const { t, file } = u;
    t.state = 'active';
    this.changed(true);
    let offset = 0;
    try {
      this.ctl({ t: 'f-start', id: t.id, name: t.name, size: t.size, mime: t.mime });
      while (offset < t.size) {
        if (u.cancel) {
          if (t.state === 'active') this.end(t, 'canceled');
          return;
        }
        if (ch.readyState !== 'open') throw new Error('연결이 끊겼습니다');
        await this.waitLow(ch);
        const chunk = await file.slice(offset, offset + FILE_CHUNK).arrayBuffer();
        if (u.cancel) continue;
        if (!chunk.byteLength) throw new Error('파일을 읽지 못했습니다');
        ch.send(chunk);
        offset += chunk.byteLength;
        t.done = Math.max(0, offset - ch.bufferedAmount);
        this.changed();
      }
      this.ctl({ t: 'f-end', id: t.id });
      t.done = t.size;
      t.state = 'saving'; // PC가 f-saved를 보내면 완료
      this.changed(true);
    } catch (e) {
      this.ctl({ t: 'f-cancel', id: t.id, reason: (e as Error).message });
      this.end(t, 'error', (e as Error).message);
    } finally {
      if (this.up === u) this.up = null;
      this.pump();
    }
  }

  // ── PC → 폰 ──────────────────────────────────────────────────────
  private onCtl(m: FileMsg) {
    switch (m.t) {
      case 'f-list':
        if (m.message) this.onNotice(m.message);
        else if (m.files.length) {
          const extra = m.skipped ? ` (폴더 등 ${m.skipped}개 제외)` : '';
          this.onNotice(`PC에서 파일 ${m.files.length}개를 받는 중${extra}`);
        }
        return;
      case 'f-start': {
        if (this.down) this.abortDown('error', '다음 파일이 시작돼 중단했습니다');
        const t: Transfer = { id: m.id, dir: 'down', name: m.name, size: m.size, done: 0, mime: m.mime, state: 'active' };
        this.add(t);
        const sink = openSaveSink(m.name, m.mime, m.size);
        const d: Download = { t, sink, chain: sink.then(() => {}), failed: false };
        d.chain = d.chain.catch((e: Error) => this.failDown(d, e.message));
        this.down = d;
        return;
      }
      case 'f-end': {
        const d = this.down;
        if (!d || d.t.id !== m.id) return;
        this.down = null;
        if (d.failed) return;
        d.t.state = 'saving';
        this.changed(true);
        d.chain = d.chain
          .then(async () => {
            if (d.failed) return;
            if (d.t.done !== d.t.size) throw new Error('받은 크기가 맞지 않습니다');
            const r = await (await d.sink).close();
            d.t.uri = r.uri;
            d.t.name = r.name;
            d.t.folder = r.folder;
            this.end(d.t, 'done');
            this.ctl({ t: 'f-saved', id: d.t.id, name: r.name });
          })
          .catch((e: Error) => this.failDown(d, e.message));
        return;
      }
      case 'f-cancel': {
        if (this.down?.t.id === m.id) this.abortDown('canceled', m.reason ?? 'PC에서 취소했습니다');
        else if (this.up?.t.id === m.id) {
          this.up.cancel = true;
          this.end(this.up.t, 'canceled', m.reason ?? 'PC에서 취소했습니다');
        }
        return;
      }
      case 'f-saved': {
        const t = this.items.find((x) => x.id === m.id && x.dir === 'up');
        if (!t) return;
        t.name = m.name;
        this.end(t, 'done');
        return;
      }
      case 'f-error': {
        const t = this.items.find((x) => x.id === m.id && x.dir === 'up');
        if (this.up?.t.id === m.id) this.up.cancel = true;
        if (t) this.end(t, 'error', m.message);
        return;
      }
      default:
        return;
    }
  }

  private onData(buf: ArrayBuffer) {
    const d = this.down;
    if (!d || d.failed) return;
    d.t.done += buf.byteLength;
    if (d.t.done > d.t.size) {
      this.ctl({ t: 'f-error', id: d.t.id, message: '알린 크기보다 많은 데이터가 왔습니다' });
      this.abortDown('error', '크기 불일치');
      return;
    }
    d.chain = d.chain.then(async () => {
      if (!d.failed) await (await d.sink).write(buf);
    });
    this.changed();
  }

  private failDown(d: Download, message: string) {
    if (d.failed) return;
    d.failed = true;
    if (this.down === d) this.down = null;
    this.ctl({ t: 'f-error', id: d.t.id, message: `폰에 저장하지 못했습니다: ${message}` });
    void d.sink.then((s) => s.abort()).catch(() => {});
    this.end(d.t, 'error', message);
  }

  private abortDown(state: 'error' | 'canceled', message?: string) {
    const d = this.down;
    if (!d) return;
    this.down = null;
    d.failed = true;
    void d.sink.then((s) => s.abort()).catch(() => {});
    this.end(d.t, state, message);
  }

  // ── 목록 ─────────────────────────────────────────────────────────
  private add(t: Transfer) {
    this.items = [t, ...this.items].slice(0, KEEP);
    this.changed(true);
  }

  private end(t: Transfer, state: Transfer['state'], message?: string) {
    t.state = state;
    t.message = message;
    this.changed(true);
  }

  /** 진행률은 자주 바뀌므로 묶어서 알린다 */
  private changed(now = false) {
    if (now) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = 0;
      this.onChange([...this.items]);
      return;
    }
    if (this.notifyTimer) return;
    this.notifyTimer = window.setTimeout(() => {
      this.notifyTimer = 0;
      this.onChange([...this.items]);
    }, 200);
  }
}
