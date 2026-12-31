/* 비밀번호 재설정 링크. 저장소에 아무것도 쓰지 않는다.
   서명에 지금의 salt·hash 를 섞으므로, 비밀번호가 한 번 바뀌면 그 링크는 저절로 죽는다. */
import { findUser } from './users.js';

export const RESET_MINUTES = 30;
export const EMAIL_RE = /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/;

const enc = (s) => new TextEncoder().encode(s);
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');

async function hmac(secret, body, user) {
  if (!secret) throw new Error('secret_missing');
  const key = await crypto.subtle.importKey('raw', enc(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc(`reset|${body}|${user.salt}|${user.hash}`))));
}

export async function makeResetToken(user, secret, now = Date.now()) {
  const body = b64(enc(JSON.stringify({ id: user.id, exp: now + RESET_MINUTES * 60_000 })));
  return `${body}.${await hmac(secret, body, user)}`;
}

/* 맞으면 그 계정, 아니면 null */
export async function userForResetToken(store, token, secret, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  let claim;
  try { claim = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!claim || typeof claim.id !== 'string' || !(claim.exp > now)) return null;
  const user = findUser(store, claim.id);
  if (!user) return null;
  const want = await hmac(secret, body, user);
  if (want.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0 ? user : null;
}
