// Tailscale 상태 확인. 설치 여부는 tailscale.exe, 연결 여부는 100.64/10 주소로 판단하고,
// MagicDNS 이름은 `tailscale status --json`에서 가져온다(없어도 동작에는 지장 없음).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { TailscaleState } from './bridge';
import type { LocalAddress } from './network';

const CANDIDATES =
  process.platform === 'win32'
    ? [
        path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
        path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Tailscale', 'tailscale.exe'),
      ]
    : ['/usr/bin/tailscale', '/usr/local/bin/tailscale'];

let cache: { at: number; dnsName?: string } = { at: 0 };
let running = false;

function cliPath(): string | null {
  return CANDIDATES.find((p) => fs.existsSync(p)) ?? null;
}

function refreshDnsName(cli: string) {
  if (running || Date.now() - cache.at < 30_000) return;
  running = true;
  execFile(cli, ['status', '--json'], { timeout: 4000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
    running = false;
    let dnsName: string | undefined;
    if (!err) {
      try {
        const j = JSON.parse(stdout) as { BackendState?: string; Self?: { DNSName?: string } };
        if (j.BackendState === 'Running' && j.Self?.DNSName) dnsName = j.Self.DNSName.replace(/\.$/, '');
      } catch {
        /* 형식이 바뀌었으면 이름 없이 쓴다 */
      }
    }
    cache = { at: Date.now(), dnsName };
  });
}

export function tailscaleState(addresses: LocalAddress[]): TailscaleState {
  const cli = cliPath();
  const ts = addresses.find((a) => a.kind === 'tailscale');
  if (cli && ts) refreshDnsName(cli);
  return {
    installed: cli !== null || ts !== undefined,
    connected: ts !== undefined,
    ip: ts?.address,
    dnsName: ts ? cache.dnsName : undefined,
  };
}
