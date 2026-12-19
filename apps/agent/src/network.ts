import os from 'node:os';
import { isPrivateIPv4 } from '@pcremote/protocol';

export interface LocalAddress {
  iface: string;
  address: string;
  hint?: string;
}

const HOTSPOT_IP = '192.168.137.1';

/** 폰이 접속할 수 있는 사설 IPv4 주소 목록. 핫스팟 주소를 맨 앞에 둔다 */
export function listLocalAddresses(): LocalAddress[] {
  const out: LocalAddress[] = [];
  for (const [iface, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list ?? []) {
      const family = a.family as string | number;
      if ((family !== 'IPv4' && family !== 4) || a.internal) continue;
      if (!isPrivateIPv4(a.address) || a.address.startsWith('127.')) continue;
      let hint: string | undefined;
      if (a.address === HOTSPOT_IP) hint = 'PC 핫스팟';
      else if (a.address.startsWith('100.')) hint = 'Tailscale 등 VPN';
      out.push({ iface, address: a.address, hint });
    }
  }
  return out.sort((x, y) => Number(y.address === HOTSPOT_IP) - Number(x.address === HOTSPOT_IP));
}
