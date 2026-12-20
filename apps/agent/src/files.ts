// 파일 전송(메인 프로세스 쪽). 폰 → PC는 여기서 디스크에 쓰고, PC → 폰은 캡처 창이 fileRead로 내용을 당겨 간다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { MAX_FILE_NAME, MAX_PULL_FILES, type FileMsg } from '@pcremote/protocol';
import type { OutgoingFileJob, TransferView } from './bridge';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface FileHubDeps {
  /** 받은 파일을 저장할 폴더(없으면 만든다) */
  saveDir(): string;
  canReceive(): boolean;
  /** 폰으로 파일 제어 메시지 보내기(연결이 없으면 무시) */
  sendCtl(msg: FileMsg): void;
  /** 캡처 창에 보내기 작업 시작을 알림 */
  startOut(job: OutgoingFileJob): void;
  onChange(): void;
  onSaved(name: string, fullPath: string): void;
  log: Log;
}

interface Incoming {
  id: string;
  name: string;
  size: number;
  received: number;
  tmp: string;
  stream: fs.WriteStream;
  view: TransferView;
  failed: boolean;
}

interface Outgoing extends OutgoingFileJob {
  file: string;
  view: TransferView;
  fh?: fsp.FileHandle;
}

const MAX_SIZE = 1e12;
const KEEP_VIEWS = 30;

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json', '.html': 'text/html',
  '.zip': 'application/zip', '.7z': 'application/x-7z-compressed', '.rar': 'application/vnd.rar',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.hwp': 'application/x-hwp', '.apk': 'application/vnd.android.package-archive',
};

export const mimeOf = (name: string) => MIME[path.extname(name).toLowerCase()] ?? 'application/octet-stream';

/** 폰에서 온 이름을 Windows에서 안전한 파일 이름으로 만든다 */
export function sanitizeFileName(raw: unknown): string {
  let n = String(raw ?? '').split(/[\\/]/).pop() ?? '';
  n = n.replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim().replace(/[. ]+$/, '');
  if (!n || /^\.+$/.test(n)) n = '받은 파일';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `_${n}`;
  if (n.length > MAX_FILE_NAME) {
    const ext = path.extname(n).slice(0, 16);
    n = n.slice(0, MAX_FILE_NAME - ext.length) + ext;
  }
  return n;
}

async function uniquePath(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 0; i < 10_000; i++) {
    const p = path.join(dir, i === 0 ? name : `${base} (${i})${ext}`);
    try {
      await fsp.access(p);
    } catch {
      return p;
    }
  }
  return path.join(dir, `${base} (${crypto.randomUUID().slice(0, 8)})${ext}`);
}

export class FileHub {
  private inc: Incoming | null = null;
  /** 거절한 수신 id: 뒤따라오는 조각을 버린다 */
  private skipId: string | null = null;
  private queue: Outgoing[] = [];
  private cur: Outgoing | null = null;
  private views: TransferView[] = [];
  /** 폰에서 온 메시지를 도착 순서대로 처리하기 위한 사슬(시작 처리에 비동기 작업이 있어서) */
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly d: FileHubDeps) {}

  private serial(task: () => void | Promise<void>) {
    this.chain = this.chain.then(task).catch((e: Error) => this.d.log('error', `파일 처리 오류: ${e.message}`));
  }

  list(): TransferView[] {
    return this.views;
  }

  clearFinished() {
    this.views = this.views.filter((v) => v.state === 'active' || v.state === 'queued');
    this.d.onChange();
  }

  private addView(v: TransferView) {
    this.views.unshift(v);
    if (this.views.length > KEEP_VIEWS) this.views.length = KEEP_VIEWS;
    this.d.onChange();
  }

  private finish(v: TransferView, state: TransferView['state'], message?: string) {
    v.state = state;
    v.message = message;
    v.at = Date.now();
    this.d.onChange();
  }

  // ── 폰 → PC ──────────────────────────────────────────────────────
  /** 폰에서 온 제어 메시지. f-pull은 onPull로 넘긴다 */
  handleCtl(raw: unknown, onPull: () => void) {
    this.serial(() => this.onCtl(raw, onPull));
  }

  handleData(data: ArrayBuffer | Uint8Array) {
    this.serial(() => this.onData(data));
  }

  private async onCtl(raw: unknown, onPull: () => void) {
    if (!raw || typeof raw !== 'object') return;
    const m = raw as Record<string, unknown>;
    const id = typeof m.id === 'string' ? m.id.slice(0, 64) : '';
    switch (m.t) {
      case 'f-start':
        await this.startIncoming(id, m.name, m.size);
        return;
      case 'f-end':
        await this.endIncoming(id);
        return;
      case 'f-cancel':
        if (this.inc?.id === id) this.abortIncoming('canceled', '폰에서 취소했습니다');
        else if (this.cur?.id === id) this.endOutgoing('canceled', '폰에서 취소했습니다');
        else if (this.skipId === id) this.skipId = null;
        return;
      case 'f-saved': {
        const v = this.views.find((x) => x.id === id && x.dir === 'out');
        if (v && v.state !== 'error') this.finish(v, 'done');
        return;
      }
      case 'f-error': {
        const v = this.views.find((x) => x.id === id && x.dir === 'out');
        const msg = typeof m.message === 'string' ? m.message.slice(0, 200) : '폰에서 저장하지 못했습니다';
        if (this.cur?.id === id) this.endOutgoing('error', msg);
        else if (v) this.finish(v, 'error', msg);
        return;
      }
      case 'f-pull':
        onPull();
        return;
      default:
        return;
    }
  }

  private async startIncoming(id: string, rawName: unknown, rawSize: unknown) {
    if (!id) return;
    if (this.inc) this.abortIncoming('error', '다음 파일이 시작돼 중단했습니다');
    const size = typeof rawSize === 'number' && Number.isInteger(rawSize) && rawSize >= 0 && rawSize <= MAX_SIZE ? rawSize : -1;
    const name = sanitizeFileName(rawName);
    if (!this.d.canReceive() || size < 0) {
      this.skipId = id;
      this.d.sendCtl({ t: 'f-error', id, message: size < 0 ? '파일 크기가 올바르지 않습니다' : 'PC에서 파일 받기가 꺼져 있습니다' });
      return;
    }
    const view: TransferView = { id, dir: 'in', name, size, done: 0, state: 'active', at: Date.now() };
    try {
      const dir = this.d.saveDir();
      await fsp.mkdir(dir, { recursive: true });
      const tmp = path.join(dir, `.${crypto.randomUUID()}.pcr-part`);
      const stream = fs.createWriteStream(tmp, { flags: 'wx' });
      const inc: Incoming = { id, name, size, received: 0, tmp, stream, view, failed: false };
      stream.on('error', (e) => {
        if (this.inc !== inc) return;
        this.d.log('error', `파일 쓰기 실패: ${e.message}`);
        this.d.sendCtl({ t: 'f-error', id, message: `PC에 저장하지 못했습니다: ${e.message}` });
        this.abortIncoming('error', e.message);
      });
      this.inc = inc;
      this.skipId = null;
      this.addView(view);
      this.d.log('info', `파일 받기 시작: ${name} (${size}바이트)`);
    } catch (e) {
      this.skipId = id;
      this.d.sendCtl({ t: 'f-error', id, message: `저장 폴더를 열 수 없습니다: ${(e as Error).message}` });
    }
  }

  private onData(data: ArrayBuffer | Uint8Array) {
    const inc = this.inc;
    if (!inc || inc.failed) return;
    const buf = Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    inc.received += buf.length;
    if (inc.received > inc.size) {
      this.d.sendCtl({ t: 'f-error', id: inc.id, message: '알린 크기보다 많은 데이터가 왔습니다' });
      this.abortIncoming('error', '크기 불일치');
      return;
    }
    inc.stream.write(buf);
    inc.view.done = inc.received;
    // 진행률 갱신은 상태 푸시 주기(1초)에 맡긴다
  }

  private async endIncoming(id: string) {
    const inc = this.inc;
    if (this.skipId === id) {
      this.skipId = null;
      return;
    }
    if (!inc || inc.id !== id || inc.failed) return;
    if (inc.received !== inc.size) {
      this.d.sendCtl({ t: 'f-error', id, message: '받은 크기가 맞지 않습니다' });
      this.abortIncoming('error', '크기 불일치');
      return;
    }
    this.inc = null;
    try {
      await new Promise<void>((res, rej) => inc.stream.end((err?: Error | null) => (err ? rej(err) : res())));
      const final = await uniquePath(path.dirname(inc.tmp), inc.name);
      await fsp.rename(inc.tmp, final);
      const savedName = path.basename(final);
      inc.view.name = savedName;
      this.finish(inc.view, 'done');
      this.d.sendCtl({ t: 'f-saved', id, name: savedName });
      this.d.log('info', `파일 받음: ${final}`);
      this.d.onSaved(savedName, final);
    } catch (e) {
      await fsp.rm(inc.tmp, { force: true }).catch(() => {});
      this.finish(inc.view, 'error', (e as Error).message);
      this.d.sendCtl({ t: 'f-error', id, message: `PC에 저장하지 못했습니다: ${(e as Error).message}` });
    }
  }

  private abortIncoming(state: 'error' | 'canceled', message: string) {
    const inc = this.inc;
    if (!inc) return;
    this.inc = null;
    inc.failed = true;
    inc.stream.destroy();
    void fsp.rm(inc.tmp, { force: true }).catch(() => {});
    this.finish(inc.view, state, message);
  }

  // ── PC → 폰 ──────────────────────────────────────────────────────
  /** 경로 목록을 폰으로 보낸다. 폴더는 건너뛴다 */
  async enqueue(paths: string[], origin: string) {
    const files: { name: string; size: number }[] = [];
    let skipped = 0;
    for (const p of paths.slice(0, MAX_PULL_FILES)) {
      try {
        const st = await fsp.stat(p);
        if (!st.isFile()) {
          skipped++;
          continue;
        }
        const id = crypto.randomUUID();
        const name = sanitizeFileName(path.basename(p));
        const view: TransferView = { id, dir: 'out', name, size: st.size, done: 0, state: 'queued', at: Date.now() };
        this.queue.push({ id, name, size: st.size, mime: mimeOf(name), file: p, view });
        files.push({ name, size: st.size });
        this.addView(view);
      } catch {
        skipped++;
      }
    }
    skipped += Math.max(0, paths.length - MAX_PULL_FILES);
    const message = !files.length
      ? skipped
        ? '보낼 수 있는 파일이 없습니다(폴더는 아직 보낼 수 없습니다).'
        : 'PC에서 복사한 파일이 없습니다. 탐색기에서 파일을 고르고 복사(Ctrl+C)한 뒤 다시 누르세요.'
      : undefined;
    this.d.sendCtl({ t: 'f-list', files, skipped: skipped || undefined, message });
    if (files.length) this.d.log('info', `폰으로 보내기(${origin}): ${files.length}개`);
    this.kick();
    return files.length;
  }

  private kick() {
    if (this.cur || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.cur = job;
    job.view.state = 'active';
    this.d.onChange();
    fsp
      .open(job.file, 'r')
      .then((fh) => {
        if (this.cur !== job) {
          void fh.close();
          return;
        }
        job.fh = fh;
        this.d.startOut({ id: job.id, name: job.name, size: job.size, mime: job.mime });
      })
      .catch((e: Error) => this.endOutgoing('error', `파일을 열 수 없습니다: ${e.message}`));
  }

  async read(id: string, offset: number, length: number): Promise<Uint8Array | null> {
    const job = this.cur;
    if (!job || job.id !== id || !job.fh) return null;
    const len = Math.max(0, Math.min(length, 1 << 20));
    const buf = Buffer.alloc(len);
    try {
      const { bytesRead } = await job.fh.read(buf, 0, len, offset);
      return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
    } catch {
      return null;
    }
  }

  /** 캡처 창이 알려 준 보내기 진행 */
  progress(id: string, sent: number, state: 'active' | 'done' | 'error' | 'canceled', message?: string) {
    const job = this.cur;
    if (!job || job.id !== id) return;
    job.view.done = Math.min(job.size, Math.max(0, sent));
    if (state === 'active') return;
    // 'done'은 다 보냈다는 뜻. 폰이 f-saved를 보내면 완료로 바뀐다
    this.endOutgoing(state === 'done' ? 'active' : state, message);
  }

  private endOutgoing(state: TransferView['state'], message?: string) {
    const job = this.cur;
    if (!job) return;
    this.cur = null;
    void job.fh?.close().catch(() => {});
    if (state === 'active') {
      job.view.done = job.size;
      this.d.onChange();
    } else {
      this.finish(job.view, state, message);
    }
    this.kick();
  }

  cancel(id: string) {
    if (this.inc?.id === id) {
      this.d.sendCtl({ t: 'f-cancel', id, reason: 'PC에서 취소했습니다' });
      this.abortIncoming('canceled', 'PC에서 취소했습니다');
      return;
    }
    if (this.cur?.id === id) {
      this.d.sendCtl({ t: 'f-cancel', id, reason: 'PC에서 취소했습니다' });
      this.endOutgoing('canceled', 'PC에서 취소했습니다');
      return;
    }
    const i = this.queue.findIndex((j) => j.id === id);
    if (i >= 0) {
      const [job] = this.queue.splice(i, 1);
      this.finish(job!.view, 'canceled');
    }
  }

  /** 연결이 끊김: 진행 중인 것을 모두 정리 */
  abortAll(reason: string) {
    this.abortIncoming('error', reason);
    this.skipId = null;
    if (this.cur) this.endOutgoing('error', reason);
    for (const job of this.queue.splice(0)) this.finish(job.view, 'canceled', reason);
    for (const v of this.views) if (v.dir === 'out' && v.state === 'active') this.finish(v, 'error', reason);
  }
}
