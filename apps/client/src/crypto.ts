// HMAC-SHA256. http LAN 페이지에서는 crypto.subtle을 쓸 수 없어서 순수 JS 구현(@noble/hashes)을 쓴다.
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export const hmacHex = (key: string, data: string) => bytesToHex(hmac(sha256, utf8ToBytes(key), utf8ToBytes(data)));

/** 길이가 같을 때 끝까지 비교(타이밍 차이 최소화) */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export const sha256Hex = (data: string) => bytesToHex(sha256(utf8ToBytes(data)));
