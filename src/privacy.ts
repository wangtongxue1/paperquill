/**
 * 隐私笔记的口令校验。
 *
 * 设计取舍：
 *  - 存档里只存 PBKDF2 派生值（salt + hash），绝不存明文口令；
 *  - 用 Web Crypto 的 PBKDF2-SHA256，浏览器 / WebView / 离线单文件三处都能跑；
 *  - 校验用恒定时间比较，避免按字节提前退出泄漏信息；
 *  - 这是「本机随手遮挡」级别的锁，不是加密：隐藏笔记的正文仍以明文躺在
 *    workspace.json 和 .md 镜像里。设置界面会如实写明这一点。
 */
import type { PrivacyCredential } from './types';

const ITERATIONS = 120_000;
const KEY_BITS = 256;
const SCHEME = 'pbkdf2-sha256';

const encoder = new TextEncoder();

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

function subtle(): SubtleCrypto {
  const api = globalThis.crypto;
  if (!api?.subtle) {
    throw new Error('当前环境不支持 Web Crypto，无法使用口令保护（请换用桌面版或现代浏览器）');
  }
  return api.subtle;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await subtle().importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    key,
    KEY_BITS,
  );
  return new Uint8Array(bits);
}

/** 生成一份新凭据（随机盐 + PBKDF2 派生值）。 */
export async function makeCredential(password: string): Promise<PrivacyCredential> {
  const clean = password ?? '';
  if (clean.length < 4) throw new Error('口令至少 4 位');
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  const hash = await derive(clean, salt, ITERATIONS);
  return { scheme: SCHEME, salt: toB64(salt), hash: toB64(hash), iterations: ITERATIONS, v: 1 };
}

/** 恒定时间比较两段字节，长度不同也走完整轮次。 */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** 校验口令；凭据为空 / 损坏时返回 false，不抛错给 UI。 */
export async function checkCredential(password: string, cred: PrivacyCredential | null | undefined): Promise<boolean> {
  if (!cred || !cred.salt || !cred.hash) return false;
  if (cred.scheme !== SCHEME) return false;
  const iterations = Number(cred.iterations) || ITERATIONS;
  if (iterations < 10_000 || iterations > 1_000_000) return false;
  try {
    const salt = fromB64(cred.salt);
    const expect = fromB64(cred.hash);
    const actual = await derive(password ?? '', salt, iterations);
    return equalBytes(actual, expect);
  } catch {
    return false;
  }
}

/** 凭据写入存档前做一次形状规整，挡住手工编辑坏 JSON 导致启动崩溃。 */
export function normalizeCredential(raw: unknown): PrivacyCredential | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, any>;
  if (typeof o.salt !== 'string' || typeof o.hash !== 'string') return null;
  return {
    scheme: typeof o.scheme === 'string' ? o.scheme : SCHEME,
    salt: o.salt,
    hash: o.hash,
    iterations: Number(o.iterations) || ITERATIONS,
    v: Number(o.v) || 1,
  };
}

