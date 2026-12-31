#!/usr/bin/env node
/* 구글 주소록의 메일 주소를 계정에 넣는다(비밀번호 찾기용).
     node scripts/set-emails.mjs <구글주소록.csv>            # 미리보기
     node scripts/set-emails.mjs <구글주소록.csv> --apply    # 저장
   이름이 같은 계정에만 넣고, 이미 메일이 있는 계정은 두고 간다. */
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const apply = process.argv.includes('--apply');
if (!file) { console.error('사용법: node scripts/set-emails.mjs <구글주소록.csv> [--apply]'); process.exit(1); }

/* 따옴표 안의 쉼표·줄바꿈까지 읽는다 */
function parseCsv(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell);
  return rows.filter((r) => r.some((v) => v.trim()));
}

const bare = (v) => String(v || '').normalize('NFC').replace(/\(.*?\)|목사|강도사|전도사|간사|실장|팀장|\s/g, '');
const [head, ...body] = parseCsv(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const at = (k) => head.indexOf(k);
if (at('E-mail 1 - Value') < 0) { console.error('구글 주소록 CSV가 아닙니다.'); process.exit(1); }
const book = new Map();
for (const r of body) {
  const who = bare((r[at('Family Name')] || '') + (r[at('Given Name')] || '') || r[at('Name')]);
  const mail = (r[at('E-mail 1 - Value')] || '').split(':::')[0].trim().toLowerCase();
  if (who && mail) book.set(who, book.has(who) && book.get(who) !== mail ? '' : mail); // 동명이인은 비워 둔다
}

try {
  for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0 && !line.startsWith('#')) {
      const k = line.slice(0, i).trim();
      if (!process.env[k]) process.env[k] = line.slice(i + 1).trim().replace(/^"|"$/g, '');
    }
  }
} catch { /* 환경변수를 그대로 쓴다 */ }

const { loadStore, saveStore, canWrite } = await import('../lib/store.js');
const { EMAIL_RE } = await import('../lib/reset.js');
if (!canWrite()) { console.error('저장소에 접근할 수 없습니다.'); process.exit(1); }

const { data: store } = await loadStore({ fresh: true });
const users = store.users || [];
const set = [], kept = [], missing = [];
/* 이름이 같은 계정이 둘 이상이면 누구 메일인지 알 수 없으므로 넣지 않는다 */
const named = new Map();
for (const u of users) named.set(bare(u.name), (named.get(bare(u.name)) || 0) + 1);
for (const u of users) {
  if (u.email) { kept.push(u.name); continue; }
  const mail = named.get(bare(u.name)) > 1 ? '' : book.get(bare(u.name)) || book.get(bare(u.id));
  if (mail && EMAIL_RE.test(mail)) { u.email = mail; set.push(u.name); } else missing.push(u.name);
}
console.log(`계정 ${users.length} · 넣을 사람 ${set.length} · 이미 있음 ${kept.length} · 못 찾음 ${missing.length}`);
if (set.length) console.log('넣을 사람:', set.join(', '));
if (missing.length) console.log('못 찾음(관리자 화면에서 직접 입력):', missing.join(', '));
if (!apply) { console.log('미리보기입니다. 저장하려면 --apply'); process.exit(0); }
if (set.length) await saveStore({ ...store, users });
console.log('저장했습니다.');
