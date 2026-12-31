import { verifySession, verifyPassword, hashPassword, readCookie, signSession,
         cookieHeader, SESSION_COOKIE, SESSION_MAX_AGE, SESSION_MAX_AGE_LONG } from '../lib/auth.js';
import { findUser, sessionPayload, MIN_OWN_PASSWORD } from '../lib/users.js';
import { loadStore, saveStore, canWrite } from '../lib/store.js';
import { makeResetToken, userForResetToken, EMAIL_RE } from '../lib/reset.js';

const GAS = process.env.APPS_SCRIPT_URL ||
  'https://script.google.com/macros/s/AKfycbxJ1NDZxTpDsaVkb7GqlesBvlM_9lBBv2s4f53chZdqbHVnLZqOfVT1qzXVfsXW7qxA/exec';
/* 계정이 있든 없든 같은 시간 뒤에 같은 답을 준다 — 누가 계정이 있는지 알 수 없게 */
const FORGOT_FLOOR_MS = Number(process.env.FORGOT_FLOOR_MS ?? 6000);
const asked = new Map();
function tooMany(key, max, windowMs = 10 * 60_000) {
  const now = Date.now();
  const list = (asked.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) return true;
  list.push(now);
  asked.set(key, list);
  if (asked.size > 2000) asked.clear();
  return false;
}

async function sendResetMail(id) {
  const { data: store } = await loadStore({ fresh: true });
  const user = findUser(store, id);
  if (!user || !EMAIL_RE.test(user.email || '')) return;
  const token = await makeResetToken(user, process.env.SESSION_SECRET);
  const r = await fetch(GAS, {
    method: 'POST', redirect: 'follow', /* 대기 시간보다 먼저 끊어야 응답 시간으로 계정이 드러나지 않는다(요청이 닿았으면 메일은 그대로 감) */
    signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ mode: 'reset-mail', key: process.env.SHEET_READ_KEY || '', to: user.email, token }),
  });
  const body = await r.json();
  if (!body.success) throw new Error(body.error || 'mail_failed');
}

async function forgot(req, res) {
  const id = String(req.body.id || '').trim().slice(0, 40);
  if (!id) return res.status(400).json({ error: 'bad_id', message: '아이디를 입력해 주세요.' });
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (tooMany(`ip|${ip}`, 5)) return res.status(429).json({ error: 'too_many_attempts', message: '요청이 많습니다. 10분 뒤에 다시 해 주세요.' });
  const wait = new Promise((done) => setTimeout(done, FORGOT_FLOOR_MS));
  if (!tooMany(`id|${id.toLowerCase()}`, 2)) {
    await sendResetMail(id).catch((e) => console.warn('reset_mail_failed', e.message));
  }
  await wait;
  return res.status(200).json({ ok: true });
}

async function reset(req, res) {
  const password = String(req.body.password || '');
  if (password.length < MIN_OWN_PASSWORD || password.length > 256) {
    return res.status(400).json({ error: 'weak_password', message: `비밀번호는 ${MIN_OWN_PASSWORD}자 이상이어야 합니다.` });
  }
  const { data: store } = await loadStore({ fresh: true });
  const user = await userForResetToken(store, req.body.token, process.env.SESSION_SECRET);
  if (!user) return res.status(400).json({ error: 'bad_token', message: '링크가 만료됐거나 이미 사용됐습니다. 다시 요청해 주세요.' });
  Object.assign(user, await hashPassword(password), {
    mustChangePassword: false,
    passwordChangedAt: new Date().toISOString(),
  });
  await saveStore({ ...store, users: store.users });
  return res.status(200).json({ ok: true, id: user.id });
}

/* 본인 비밀번호 변경.
   초기 비밀번호(mustChangePassword) 상태에서는 현재 비밀번호 확인을 생략하지 않는다 —
   쪽지로 받은 번호를 아는 사람만 바꿀 수 있어야 하기 때문. */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  /* 비밀번호 찾기 — 로그인 전이라 세션 없이 받는다 */
  const action = (req.body || {}).action;
  if (action === 'forgot' || action === 'reset') {
    res.setHeader('Cache-Control', 'no-store');
    if (!process.env.SESSION_SECRET || !canWrite()) return res.status(503).json({ error: 'store_unavailable', message: '지금은 처리할 수 없습니다.' });
    return action === 'forgot' ? forgot(req, res) : reset(req, res);
  }

  const s = await verifySession(readCookie(req.headers.cookie, SESSION_COOKIE), process.env.SESSION_SECRET || '');
  if (!s) return res.status(401).json({ error: 'unauthorized' });
  if (!canWrite()) return res.status(503).json({ error: 'store_unavailable', message: '저장소를 사용할 수 없습니다.' });

  const { current, password } = req.body || {};
  if (String(password || '').length < MIN_OWN_PASSWORD) {
    return res.status(400).json({ error: 'weak_password', message: `비밀번호는 ${MIN_OWN_PASSWORD}자 이상이어야 합니다.` });
  }

  const { data: store } = await loadStore({ fresh: true });
  const users = store.users || [];
  const user = findUser(store, s.u);
  if (!user) return res.status(404).json({ error: 'not_found' });

  if (!(await verifyPassword(String(current || ''), user.salt, user.hash))) {
    return res.status(401).json({ error: 'bad_current', message: '현재 비밀번호가 올바르지 않습니다.' });
  }
  if (String(current) === String(password)) {
    return res.status(400).json({ error: 'same_password', message: '기존과 다른 비밀번호를 정해주세요.' });
  }

  Object.assign(user, await hashPassword(String(password)), {
    mustChangePassword: false,
    passwordChangedAt: new Date().toISOString(),
  });
  await saveStore({ ...store, users });

  // 변경 즉시 새 세션을 발급해 mc 플래그를 푼다
  // 남은 시간이 12시간보다 길면 '로그인 유지'로 들어온 것 — 그 선택을 이어 간다
  const maxAge = s.exp - Date.now() > SESSION_MAX_AGE * 1000 ? SESSION_MAX_AGE_LONG : SESSION_MAX_AGE;
  const token = await signSession(sessionPayload(user, maxAge), process.env.SESSION_SECRET);
  res.setHeader('Set-Cookie', cookieHeader(token, maxAge));
  return res.status(200).json({ ok: true });
}
