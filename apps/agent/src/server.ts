// HTTP(폰 웹 클라이언트, /api/info, APK 내려받기) + WebSocket 시그널링.
// 인증: 처음 보는 기기는 PC에서 승인(페어링) → 기기 키 발급. 이후에는 HMAC 챌린지-응답.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  APK_PATH,
  INFO_PATH,
  PROTOCOL_VERSION,
  WS_PATH,
  authPayload,
  isPrivateIPv4,
  pinPayload,
  routeOf,
  type AgentAddress,
  type AgentInfo,
  type Route,
  type SignalMsg,
} from '@pcremote/protocol';
import type { DeviceStore } from './devices';

export type HelloMsg = Extract<SignalMsg, { t: 'hello' }>;

export interface SessionInfo {
  id: string;
  deviceId: string;
  deviceName: string;
  key: string;
  remote: string;
  route: Route;
  screen: HelloMsg['screen'];
}

export interface AccessPolicy {
  allowExternal: boolean;
  /** 외부 접속 PIN 확인용 값. null이면 PIN을 묻지 않는다 */
  pinDigest: string | null;
}

export interface PairingRequest {
  deviceName: string;
  remote: string;
  code: string;
}

export interface ServerEvents {
  onSessionStart(s: SessionInfo): void;
  onSessionEnd(sessionId: string): void;
  onSignal(sessionId: string, msg: SignalMsg): void;
  /** PC 화면에 승인 창을 띄우고 결과를 돌려준다. signal이 끊기면 창을 닫는다 */
  requestPairing(req: PairingRequest, signal: AbortSignal): Promise<boolean>;
  log(level: 'info' | 'warn' | 'error', msg: string): void;
}

export interface SignalServer {
  readonly port: number;
  sendTo(sessionId: string, msg: SignalMsg): void;
  kick(reason: string, sessionId?: string): void;
  close(): void;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const MAX_FAILS = 5;
const LOCK_MS = 60_000;
const PAIR_TIMEOUT_MS = 60_000;
const PIN_TIMEOUT_MS = 90_000;

const normalize = (addr: string | undefined) => (addr ?? '').replace(/^::ffff:/, '');
const hmac = (key: string, data: string) => crypto.createHmac('sha256', key).update(data).digest('hex');

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function send(ws: WebSocket, msg: SignalMsg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function serveStatic(root: string, pathname: string, res: http.ServerResponse) {
  const base = path.resolve(root);
  const indexFile = path.join(base, 'index.html');
  if (!fs.existsSync(indexFile)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('폰 클라이언트 파일이 없습니다. 다시 설치하거나 npm run build 를 실행하세요.');
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = path.resolve(base, '.' + pathname);
  if (file !== base && !file.startsWith(base + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    const target = !err && st.isFile() ? file : indexFile;
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target)] ?? 'application/octet-stream',
      'Cache-Control': target === indexFile ? 'no-cache' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(target).pipe(res);
  });
}

export function startSignalServer(opts: {
  port: number;
  clientDir: string;
  apkPath: () => string | null;
  info: () => AgentInfo;
  devices: DeviceStore;
  policy: () => AccessPolicy;
  /** ready 메시지에 넣을 값 */
  readyExtras: () => { addresses: AgentAddress[]; saveDir: string };
  events: ServerEvents;
}): Promise<SignalServer> {
  const { events, devices } = opts;
  const fails = new Map<string, { count: number; until: number }>();
  let current: { id: string; ws: WebSocket } | null = null;
  let pairingBusy = false;

  const isLocked = (ip: string) => (fails.get(ip)?.until ?? 0) > Date.now();
  const fail = (ip: string, why: string) => {
    const count = (fails.get(ip)?.count ?? 0) + 1;
    fails.set(ip, { count, until: count >= MAX_FAILS ? Date.now() + LOCK_MS : 0 });
    events.log('warn', `${ip} ${why} (${count}회)`);
  };

  const server = http.createServer((req, res) => {
    const remote = normalize(req.socket.remoteAddress);
    if (!isPrivateIPv4(remote)) {
      res.writeHead(403).end();
      return;
    }
    let pathname = '/';
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://local').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (pathname === INFO_PATH) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(opts.info()));
      return;
    }
    if (pathname === APK_PATH) {
      const apk = opts.apkPath();
      if (!apk) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('APK가 없습니다.');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="pc-remote.apk"',
        'Content-Length': fs.statSync(apk).size,
      });
      fs.createReadStream(apk).pipe(res);
      return;
    }
    serveStatic(opts.clientDir, pathname, res);
  });

  const wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: 512 * 1024 });

  wss.on('connection', (ws, req) => {
    const remote = normalize(req.socket.remoteAddress);
    if (!isPrivateIPv4(remote)) {
      ws.close(1008, 'forbidden');
      return;
    }
    const route = routeOf(remote);
    type State =
      | { s: 'hello' }
      | { s: 'auth'; nonce: string; deviceId: string; hello: HelloMsg }
      | { s: 'pin'; nonce: string; deviceId: string; key: string; pinDigest: string; hello: HelloMsg }
      | { s: 'pair'; hello: HelloMsg }
      | { s: 'pairing' }
      | { s: 'session'; id: string };
    let st: State = { s: 'hello' };
    const abort = new AbortController();
    let timer = setTimeout(() => {
      if (st.s === 'hello' || st.s === 'auth') ws.close(1008, 'timeout');
    }, 10_000);

    const deny = (code: Extract<SignalMsg, { t: 'error' }>['code'], message: string) => {
      send(ws, { t: 'error', code, message });
      ws.close();
    };

    const startSession = (deviceId: string, key: string, hello: HelloMsg) => {
      clearTimeout(timer);
      if (current) {
        send(current.ws, { t: 'error', code: 'replaced', message: '다른 연결이 들어와 이 연결을 끊었습니다.' });
        current.ws.close();
      }
      const id = crypto.randomUUID();
      current = { id, ws };
      st = { s: 'session', id };
      fails.delete(remote);
      devices.touch(deviceId, remote);
      const info = opts.info();
      send(ws, { t: 'ready', sessionId: id, agentId: info.agentId, agentName: info.name, route, ...opts.readyExtras() });
      events.onSessionStart({
        id,
        deviceId,
        deviceName: devices.name(deviceId) ?? hello.deviceName,
        key,
        remote,
        route,
        screen: hello.screen,
      });
    };

    ws.on('message', (data) => {
      let msg: SignalMsg;
      try {
        msg = JSON.parse(String(data)) as SignalMsg;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      switch (st.s) {
        case 'hello': {
          if (msg.t !== 'hello') return;
          if (isLocked(remote)) return deny('locked', '인증 실패가 반복되어 잠시 잠겼습니다. 1분 뒤 다시 시도하세요.');
          if (msg.v !== PROTOCOL_VERSION) {
            return deny(
              'bad-version',
              msg.v < PROTOCOL_VERSION
                ? `폰 앱이 PC 프로그램보다 오래됐습니다(PC ${PROTOCOL_VERSION}, 폰 ${msg.v}). PC Remote 연결 탭의 '폰 앱 설치' QR로 새 앱을 받으세요.`
                : `PC 프로그램이 폰 앱보다 오래됐습니다(PC ${PROTOCOL_VERSION}, 폰 ${msg.v}). PC Remote를 최신 버전으로 설치하세요.`,
            );
          }
          if (route === 'tailscale' && !opts.policy().allowExternal) {
            events.log('warn', `외부 접속 거부(설정에서 꺼짐): ${remote}`);
            return deny('external-off', '이 PC는 밖에서 접속을 허용하지 않습니다. PC의 PC Remote 설정에서 밖에서 접속 허용을 켜세요.');
          }
          const deviceName = typeof msg.deviceName === 'string' ? msg.deviceName.slice(0, 60) : '';
          const hello: HelloMsg = { ...msg, deviceName };
          const key = typeof msg.deviceId === 'string' ? devices.key(msg.deviceId) : undefined;
          if (msg.deviceId && key) {
            const nonce = crypto.randomBytes(16).toString('hex');
            st = { s: 'auth', nonce, deviceId: msg.deviceId, hello };
            send(ws, { t: 'challenge', nonce });
          } else {
            st = { s: 'pair', hello };
            send(ws, { t: 'pair-required' });
          }
          return;
        }
        case 'auth': {
          if (msg.t !== 'auth' || typeof msg.mac !== 'string') return;
          const key = devices.key(st.deviceId);
          if (!key || !safeEqual(msg.mac, hmac(key, authPayload(st.nonce, st.deviceId)))) {
            fail(remote, '기기 인증 실패');
            return deny('auth-failed', '기기 인증에 실패했습니다. PC에서 기기가 해제됐다면 다시 페어링하세요.');
          }
          const pinDigest = route === 'tailscale' ? opts.policy().pinDigest : null;
          if (pinDigest) {
            // 외부 연결: 기기 키에 더해 사람이 아는 PIN을 한 번 더 확인한다
            const nonce = crypto.randomBytes(16).toString('hex');
            st = { s: 'pin', nonce, deviceId: st.deviceId, key, pinDigest, hello: st.hello };
            clearTimeout(timer);
            timer = setTimeout(() => ws.close(1008, 'timeout'), PIN_TIMEOUT_MS);
            send(ws, { t: 'pin-required', nonce });
            return;
          }
          return startSession(st.deviceId, key, st.hello);
        }
        case 'pin': {
          if (msg.t !== 'pin' || typeof msg.mac !== 'string') return;
          if (!safeEqual(msg.mac, hmac(st.pinDigest, pinPayload(st.nonce, st.deviceId)))) {
            fail(remote, '외부 접속 PIN 불일치');
            return deny('pin-failed', 'PIN이 맞지 않습니다. 다시 연결해 PIN을 입력하세요.');
          }
          return startSession(st.deviceId, st.key, st.hello);
        }
        case 'pair': {
          if (msg.t !== 'pair-request') return;
          if (isLocked(remote)) return deny('locked', '거절이 반복되어 잠시 잠겼습니다. 1분 뒤 다시 시도하세요.');
          if (pairingBusy) return deny('denied', 'PC에서 다른 기기의 승인을 기다리는 중입니다. 잠시 뒤 다시 시도하세요.');
          const hello = st.hello;
          const deviceName = (typeof msg.deviceName === 'string' && msg.deviceName.trim()) || hello.deviceName || '이름 없는 기기';
          const code = String(crypto.randomInt(0, 10_000)).padStart(4, '0');
          st = { s: 'pairing' };
          pairingBusy = true;
          clearTimeout(timer);
          send(ws, { t: 'pair-pending', code });
          events.log('info', `페어링 요청: ${deviceName} (${remote}), 코드 ${code}`);
          const timeout = setTimeout(() => abort.abort(), PAIR_TIMEOUT_MS);
          events
            .requestPairing({ deviceName, remote, code }, abort.signal)
            .then((ok) => {
              if (ws.readyState !== ws.OPEN) return;
              if (!ok) {
                fail(remote, '페어링 거절');
                return deny('denied', 'PC에서 연결을 허용하지 않았습니다.');
              }
              const { id, key } = devices.add(deviceName, remote);
              send(ws, { t: 'paired', deviceId: id, key });
              events.log('info', `페어링 완료: ${deviceName}`);
              startSession(id, key, { ...hello, deviceName });
            })
            .catch((e: Error) => deny('internal', `승인 처리 오류: ${e.message}`))
            .finally(() => {
              clearTimeout(timeout);
              pairingBusy = false;
            });
          return;
        }
        case 'session': {
          if (msg.t === 'sdp' || msg.t === 'ice' || msg.t === 'bye') events.onSignal(st.id, msg);
          return;
        }
        default:
          return;
      }
    });

    ws.on('close', () => {
      clearTimeout(timer);
      abort.abort();
      if (st.s !== 'session') return;
      const id = st.id;
      if (current?.id === id) current = null;
      events.onSessionEnd(id);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '0.0.0.0', () => {
      server.off('error', reject);
      resolve({
        port: opts.port,
        sendTo(id, msg) {
          if (current?.id === id) send(current.ws, msg);
        },
        kick(reason, id) {
          if (!current || (id && current.id !== id)) return;
          send(current.ws, { t: 'error', code: 'replaced', message: reason });
          current.ws.close();
        },
        close() {
          wss.close();
          server.close();
        },
      });
    });
  });
}
