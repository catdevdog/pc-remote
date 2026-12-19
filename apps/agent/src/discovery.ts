// UDP 탐색 응답기: 폰 앱이 같은 망에 브로드캐스트하면 이 PC의 이름·포트를 돌려준다.
import dgram from 'node:dgram';
import { DISCOVERY_MAGIC, isPrivateIPv4, type DiscoveryReply } from '@pcremote/protocol';

export function startDiscovery(
  port: number,
  reply: () => DiscoveryReply,
  log: (level: 'info' | 'warn' | 'error', msg: string) => void,
): () => void {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (msg, rinfo) => {
    if (!isPrivateIPv4(rinfo.address)) return;
    if (msg.toString('utf8').trim() !== DISCOVERY_MAGIC) return;
    sock.send(Buffer.from(JSON.stringify(reply())), rinfo.port, rinfo.address);
  });
  sock.on('error', (e) => log('warn', `UDP 탐색 응답기 오류(포트 ${port}): ${e.message}`));
  sock.bind(port, '0.0.0.0', () => log('info', `UDP 탐색 응답 대기: 포트 ${port}`));
  return () => {
    try {
      sock.close();
    } catch {
      /* 이미 닫힘 */
    }
  };
}
