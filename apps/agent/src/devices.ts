// 페어링된 기기 저장소. 기기 키는 Windows DPAPI(safeStorage)로 암호화해 저장한다.
import { safeStorage } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number;
  lastIp?: string;
}

interface StoredDevice extends Device {
  key: string;
}

interface FileShape {
  v: 1;
  enc: boolean;
  data: string;
}

export class DeviceStore {
  private devices = new Map<string, StoredDevice>();
  private readonly file: string;

  constructor(
    dir: string,
    private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void,
  ) {
    this.file = path.join(dir, 'devices.json');
    this.load();
  }

  private load() {
    if (!fs.existsSync(this.file)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as FileShape;
      const json = raw.enc ? safeStorage.decryptString(Buffer.from(raw.data, 'base64')) : raw.data;
      const list = JSON.parse(json) as StoredDevice[];
      for (const d of list) if (d.id && d.key) this.devices.set(d.id, d);
    } catch (e) {
      this.log('error', `기기 목록을 읽지 못했습니다. 기기를 다시 페어링해야 합니다: ${(e as Error).message}`);
    }
  }

  private save() {
    const json = JSON.stringify([...this.devices.values()]);
    const enc = safeStorage.isEncryptionAvailable();
    const out: FileShape = { v: 1, enc, data: enc ? safeStorage.encryptString(json).toString('base64') : json };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(out));
    } catch (e) {
      this.log('error', `기기 목록 저장 실패: ${(e as Error).message}`);
    }
  }

  list(): Device[] {
    return [...this.devices.values()]
      .map(({ key: _key, ...d }) => d)
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  key(id: string): string | undefined {
    return this.devices.get(id)?.key;
  }

  name(id: string): string | undefined {
    return this.devices.get(id)?.name;
  }

  add(name: string, ip?: string): { id: string; key: string } {
    const id = crypto.randomUUID();
    const key = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.devices.set(id, { id, key, name: name.slice(0, 60) || '이름 없는 기기', createdAt: now, lastSeen: now, lastIp: ip });
    this.save();
    return { id, key };
  }

  touch(id: string, ip: string, name?: string) {
    const d = this.devices.get(id);
    if (!d) return;
    d.lastSeen = Date.now();
    d.lastIp = ip;
    if (name && name !== d.name && !d.name) d.name = name.slice(0, 60);
    this.save();
  }

  rename(id: string, name: string) {
    const d = this.devices.get(id);
    if (!d || !name.trim()) return;
    d.name = name.trim().slice(0, 60);
    this.save();
  }

  remove(id: string) {
    if (this.devices.delete(id)) this.save();
  }
}
