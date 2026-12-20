import os from 'node:os';
import { isCgnatIPv4, isPrivateIPv4, type AgentAddress } from '@pcremote/protocol';

export interface LocalAddress {
  iface: string;
  address: string;
  kind: AgentAddress['kind'];
  hint?: string;
}

const HOTSPOT_IP = '192.168.137.1';
const ORDER: Record<AgentAddress['kind'], number> = { hotspot: 0, lan: 1, tailscale: 2 };

/** 폰이 접속할 수 있는 사설 IPv4 주소 목록. 핫스팟 → 일반 LAN → Tailscale 순 */
/** 폰이 닿을 수 없는 PC 안쪽 가상 어댑터(Hyper-V 기본 스위치, WSL, VirtualBox 호스트 전용, VMware NAT) */
const VIRTUAL_IFACE = /\((Default Switch|WSL[^)]*)\)|VirtualBox Host-Only|VMware Network Adapter VMnet/i;
/** 리눅스 컨테이너용 가상 어댑터(개발 환경) */
const LINUX_VIRTUAL = /^(docker|br-|veth)/;

export function listLocalAddresses(): LocalAddress[] {
  const out: LocalAddress[] = [];
  for (const [iface, list] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL_IFACE.test(iface) || LINUX_VIRTUAL.test(iface)) continue;
    for (const a of list ?? []) {
      const family = a.family as string | number;
      if ((family !== 'IPv4' && family !== 4) || a.internal) continue;
      if (!isPrivateIPv4(a.address) || a.address.startsWith('127.')) continue;
      const kind: AgentAddress['kind'] = a.address === HOTSPOT_IP ? 'hotspot' : isCgnatIPv4(a.address) ? 'tailscale' : 'lan';
      const hint = kind === 'hotspot' ? 'PC 핫스팟' : kind === 'tailscale' ? (/tailscale/i.test(iface) ? 'Tailscale' : 'Tailscale 또는 VPN') : undefined;
      out.push({ iface, address: a.address, kind, hint });
    }
  }
  return out.sort((x, y) => ORDER[x.kind] - ORDER[y.kind]);
}
