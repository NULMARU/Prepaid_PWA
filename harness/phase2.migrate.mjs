// 라이브 스키마 + 마이그레이션 문장 조합 검증(beta.60).
//
// phase2.e2e.mjs의 node:sqlite 어댑터는 **새 schema.sql을 통째로** 적재하므로 "지금 라이브 D1(옛 스키마 + 쌓인 행) 위에
// migrations-2026-11b.sql을 한 문장씩 실행한 DB"는 검증하지 않는다. 이 하니스가 그 조합을 본다:
//   ① 라이브 태그(기본 live-beta59)의 server/schema.sql을 git에서 꺼내 적재 — HEAD가 바뀌어도 같은 기준
//   ② 라이브에 있을 법한 행을 심는다: v1 머리(gen NULL) 가게, v2 머리+조각 가게, pk 없는 미사용 챌린지,
//      도메인이 적힌 옛 agency_keycheck 행, 처리 대기 명단(+암호문)
//   ③ migrations-2026-11b.sql을 **파일에서 읽어 한 문장씩** 실행(운영 방식 `--command` 그대로), 문 1 재실행 = duplicate column
//   ④ 새 schema.sql의 모든 표·컬럼·인덱스가 마이그레이션된 DB에 있는지
//   ⑤ 새 worker.js로 beta.59 앱식 호출(토큰 없는 재등록·seg_count 없는 머리 등)과 beta.60 새 호출이 통하는지, cron이 오류 없이 도는지
//
// 2026-11-29 운영자 대시보드(migrations-2026-11c.sql 1문)를 더하며 두 부분으로 나눴다:
//   [가] 위 ①~⑤ — 기준 MIGRATE_PREV_REF(기본 live-beta59) + 11b 7문 + 11c 1문(beta.60 배포 순서의 회귀, 이어서 11c까지)
//   [나] **지금 라이브** 기준 MIGRATE_BASE_REF(기본 live-beta62 — 서버 스키마는 beta.60 이후 그대로) 위에서
//        ⓐ 11c 적용 **전**: 새 worker.js가 대시보드 길만 503 dashboard_not_ready, 다른 API·일일 정리는 그대로, cron은 조용히 건너뜀
//        ⓑ 11c를 파일에서 읽어 한 문장씩 → 재실행 무오류 → 새 schema.sql ⊆ DB → 대시보드 200·cron이 weekly 생성
//
// 2026-12 보안 수정(migrations-2026-12.sql 5문)을 더하며 [다]를 붙였다: 지금 라이브(live-beta65) 스키마 위에서 12 적용 전·한 문장씩·적용 뒤.
//   [가]·[나]도 마지막에 12를 이어 실행한다(새 schema.sql과 비교하려면 필요).
//
// 실행: node harness/phase2.migrate.mjs          (기준 태그를 바꾸려면 MIGRATE_BASE_REF=live-beta63 · MIGRATE_PREV_REF=… 등)
// 네트워크·wrangler·라이브 서버 호출 없음(공공데이터는 '장애' 목, Resend는 fetch 스텁).
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import worker, { handle, makeD1Store } from '../server/src/worker.js';

const REPO = new URL('..', import.meta.url).pathname;
const BASE_REF = process.env.MIGRATE_PREV_REF || 'live-beta59';          // [가] 11b 회귀의 기준
const LIVE_REF = process.env.MIGRATE_BASE_REF || 'live-beta62';          // [나] 지금 라이브(11c 적용 전)
const MIG_FILE = new URL('../server/migrations-2026-11b.sql', import.meta.url);
const MIG_FILE_C = new URL('../server/migrations-2026-11c.sql', import.meta.url);
const MIG_FILE_12 = new URL('../server/migrations-2026-12.sql', import.meta.url);
const LIVE65_REF = process.env.MIGRATE_LIVE_REF || 'live-beta65';      // [다] 지금 라이브(2026-12 보안 수정 전)
// 마이그레이션 파일 → 실행 문장 배열(주석 줄 제외, ';'로 나눔 — 운영의 `--command` 한 문장씩과 같은 단위)
const stmtsOf = (file) => fs.readFileSync(file, 'utf8').split('\n')
  .filter(l => l.trim() && !l.trim().startsWith('--')).join('\n')
  .split(';').map(x => x.trim()).filter(Boolean);
const NEW_SCHEMA = new URL('../server/schema.sql', import.meta.url);

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? '✅' : '❌') + ' ' + m); };

let sqlite;
try { sqlite = await import('node:sqlite'); } catch (_) {
  console.log('⚠️  node:sqlite를 쓸 수 없는 Node 버전(' + process.version + ') — 이 하니스는 Node 22.5+가 필요하다');
  process.exit(1);
}

const subtle = globalThis.crypto.subtle, encU = new TextEncoder(), decU = new TextDecoder();
const b64 = (buf) => Buffer.from(new Uint8Array(buf)).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64')).buffer;
const sha = async (s) => Buffer.from(await subtle.digest('SHA-256', encU.encode(s))).toString('hex');
const genKey = () => subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
const spkiOf = async (kp) => b64(await subtle.exportKey('spki', kp.publicKey));

// ── node:sqlite → D1 바인딩 흉내(phase2.e2e.mjs와 같은 규칙: 문장당 바인딩 100개 상한, batch는 한 트랜잭션) ──
function makeD1(db) {
  const stmt = (sql, args) => {
    if (args.length > 100) throw new Error('D1 바인딩 상한 초과: ' + args.length);
    // D1 batch는 SELECT 문장의 결과 행도 돌려준다(D1Result.results) — 운영자 대시보드 스냅샷이 읽기 문장을 한 batch로 모은다.
    const isRead = /^\s*(SELECT|WITH)\b/i.test(sql);
    const runSync = () => {
      if (isRead) return { success: true, results: db.prepare(sql).all(...args).map(r => ({ ...r })), meta: {} };
      const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      bind: (...a) => stmt(sql, a),
      first: async (col) => { const r = db.prepare(sql).get(...args); return r ? (col ? r[col] : { ...r }) : null; },
      all: async () => ({ success: true, results: db.prepare(sql).all(...args).map(r => ({ ...r })), meta: {} }),
      run: async () => runSync(),
      _runSync: runSync
    };
  };
  return {
    prepare: (sql) => stmt(sql, []),
    batch: async (stmts) => {
      db.exec('BEGIN');
      try { const out = stmts.map(s => s._runSync()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  };
}

// ── ① 라이브 기준 스키마 ──
let oldSchema;
try { oldSchema = execFileSync('git', ['show', BASE_REF + ':server/schema.sql'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) {
  console.log('❌ git show ' + BASE_REF + ':server/schema.sql 실패 — 태그가 없으면 `git fetch --tags` 또는 MIGRATE_BASE_REF로 기준을 지정');
  process.exit(1);
}
const db = new sqlite.DatabaseSync(':memory:');
db.exec(oldSchema);
const colsOf = (d, tbl) => d.prepare('PRAGMA table_info(' + tbl + ')').all().map(c => c.name);
ok(!colsOf(db, 'auth_challenge').includes('pk') && colsOf(db, 'ledger_backup').includes('gen'),
  '기준(' + BASE_REF + ') 스키마 적재 — auth_challenge.pk 없음(마이그레이션 전), ledger_backup.gen 있음(beta.55 -11.sql 반영분)');

// ── ② 라이브에 있을 법한 행 ──
const now = Date.now(), DAY = 864e5;
const A = '3040000-101-2099-90001', B = '3040000-101-2099-90002', C = '3040000-101-2099-90003';
const kA = await genKey(), kB = await genKey(), kB2 = await genKey(), kC = await genKey();
const pkA = await spkiOf(kA), pkB = await spkiOf(kB), pkB2 = await spkiOf(kB2), pkC = await spkiOf(kC);
const regRow = db.prepare('INSERT INTO public_key_registry (restaurant_id,restaurant_name,public_key,registered_at,district,verified) VALUES (?,?,?,?,?,0)');
regRow.run(A, '시험가게가', pkA, now - 100 * DAY, '서울특별시 광진구');
regRow.run(B, '시험가게나', pkB, now - 90 * DAY, '서울특별시 광진구');
regRow.run(C, '시험가게다', pkC, now - 80 * DAY, null); // 관할 미채움(레거시) — 토큰 없는 치유 대상
// A = v1 머리(gen NULL, 한 덩어리), B = v2 머리 + 조각 2개
db.prepare('INSERT INTO ledger_backup (restaurant_id,blob,blob_hash,updated_at,gen) VALUES (?,?,?,?,NULL)').run(A, 'V1BLOB'.repeat(1000), 'h1', now - 3 * DAY);
db.prepare('INSERT INTO ledger_backup (restaurant_id,blob,blob_hash,updated_at,gen) VALUES (?,?,?,?,?)').run(B, 'HEADB', 'hb', now - 3 * DAY, 'gOLDGEN0001');
for (const n of [0, 1]) db.prepare('INSERT INTO ledger_backup_seg (restaurant_id,gen,seg_no,blob,blob_hash,updated_at) VALUES (?,?,?,?,?,?)').run(B, 'gOLDGEN0001', n, 'S'.repeat(57000), 'sh' + n, now - 3 * DAY);
// 옛 서버가 발급한 미사용 챌린지(pk 컬럼 없음 → 마이그레이션 뒤 NULL). 앱이 이미 복호화해 들고 있는 토큰이라고 가정.
const oldTok = 'OLDTOKEN-before-migration';
db.prepare('INSERT INTO auth_challenge (restaurant_id,token_hash,expires_at) VALUES (?,?,?)').run(A, await sha(oldTok), now + 4 * 60e3);
// 담당자가 이미 확인한 지문(옛 표, 도메인 있음) — 지문 값은 실제 공개키에서 얻는다(아래 ⑤에서 대조).
// 처리 대기 명단 + 암호문
db.prepare("INSERT INTO deposit_summary (id,institution,department,restaurant_id,restaurant_name,year_month,total_amount,member_count,batch_hash,dedupe_key,status,created_at) VALUES ('mig-sum1','광진구청','재무과',?,'시험가게가','2026-11',90000,1,'bh','sid:mig-1','PENDING',?)").run(A, now - 3600e3);
db.prepare("INSERT INTO encrypted_blob (id,summary_id,restaurant_id,ciphertext,created_at) VALUES ('mig-blob1','mig-sum1',?,'{}',?)").run(A, now - 3600e3);

// ── ③ 마이그레이션 문장을 파일에서 읽어 한 문장씩 ──
const migStmts = fs.readFileSync(MIG_FILE, 'utf8').split('\n')
  .filter(l => l.trim() && !l.trim().startsWith('--')).join('\n')
  .split(';').map(s => s.trim()).filter(Boolean);
ok(migStmts.length === 7, 'migrations-2026-11b.sql 실행 문장 7개(실제 ' + migStmts.length + ')');
let migErr = null;
for (const [i, s] of migStmts.entries()) { try { db.exec(s); } catch (e) { migErr = '문 ' + (i + 1) + ': ' + e.message; break; } }
ok(!migErr, '옛 스키마 + 기존 행 위에 7문을 순서대로 한 문장씩 실행 — 오류 없음' + (migErr ? ' (' + migErr + ')' : ''));
let dup = false;
try { db.exec(migStmts[0]); } catch (e) { dup = /duplicate column/i.test(e.message); }
ok(dup, '문 1(ALTER) 재실행은 duplicate column 오류(운영 문서대로 — 이미 적용됨)');
let rerunErr = null;
for (const s of migStmts.slice(1)) { try { db.exec(s); } catch (e) { rerunErr = e.message; } }
ok(!rerunErr, '문 2~7 재실행은 오류 없음(IF NOT EXISTS)' + (rerunErr ? ' (' + rerunErr + ')' : ''));
// 이어서 11c(운영자 대시보드 표) — beta.59 기준 DB도 11b → 11c 순서로 새 schema.sql에 닿는다.
let migCErr = null;
for (const s of stmtsOf(MIG_FILE_C)) { try { db.exec(s); } catch (e) { migCErr = e.message; } }
ok(!migCErr, '[가] 이어서 migrations-2026-11c.sql 실행 — 오류 없음' + (migCErr ? ' (' + migCErr + ')' : ''));
// 이어서 2026-12(보안 수정) — 새 schema.sql에 닿으려면 필요하다(문장별 검증은 [다]).
let mig12Err = null;
for (const s of stmtsOf(MIG_FILE_12)) { try { db.exec(s); } catch (e) { mig12Err = e.message; } }
ok(!mig12Err, '[가] 이어서 migrations-2026-12.sql 실행 — 오류 없음' + (mig12Err ? ' (' + mig12Err + ')' : ''));
// 이후는 예외(컬럼·표 없음 등)도 실패 1건으로 세고 결과를 찍는다.
try {
ok(db.prepare('SELECT pk FROM auth_challenge WHERE restaurant_id=?').get(A).pk === null
  && db.prepare('SELECT COUNT(*) c FROM ledger_backup_seg').get().c === 2
  && db.prepare('SELECT COUNT(*) c FROM public_key_registry').get().c === 3,
  '마이그레이션은 기존 행을 고치거나 지우지 않음(옛 챌린지 pk=NULL, 조각·가게 행 그대로)');

// ── ④ 새 schema.sql의 표·컬럼·인덱스가 모두 있는가 ──
const ref = new sqlite.DatabaseSync(':memory:');
ref.exec(fs.readFileSync(NEW_SCHEMA, 'utf8'));
const objs = (d, type) => d.prepare("SELECT name FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%'").all(type).map(r => r.name);
const missing = [];
for (const t of objs(ref, 'table')) {
  if (!objs(db, 'table').includes(t)) { missing.push('표 ' + t); continue; }
  const have = colsOf(db, t);
  for (const c of colsOf(ref, t)) if (!have.includes(c)) missing.push(t + '.' + c);
}
for (const ix of objs(ref, 'index')) if (!objs(db, 'index').includes(ix)) missing.push('인덱스 ' + ix);
ok(missing.length === 0, '마이그레이션된 라이브 DB ⊇ 새 schema.sql(표·컬럼·인덱스)' + (missing.length ? ' — 빠짐: ' + missing.join(', ') : ''));

// ── ⑤ 새 worker.js로 호출 ──
const store = makeD1Store(makeD1(db));
const env = { ALLOW_ORIGIN: '*', REQUIRE_AGENCY_AUTH: '1', AUTH_MODE: 'dev', searchRestaurants: async () => { throw new Error('공공API 장애(목)'); } };
const call = (method, path, body, headers, e = env) => handle(new Request('http://localhost' + path, {
  method, headers: { 'content-type': 'application/json', ...(headers || {}) }, body: body !== undefined ? JSON.stringify(body) : undefined
}), e, store);
const jsonOf = async (r) => { try { return await r.json(); } catch (_) { return {}; } };
const tok = async (rid, kp) => {
  const r = await call('POST', '/api/challenge', { restaurant_id: rid });
  if (r.status !== 200) return 'no-token-' + r.status;
  const { challenge_ct } = await r.json();
  return decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, kp.privateKey, unb64(challenge_ct)));
};
let r, jb;

// beta.59 앱식 호출
r = await call('GET', '/api/inbox?restaurant_id=' + A + '&auth_token=' + encodeURIComponent(oldTok));
ok(r.status === 200, 'beta.59: 마이그레이션 전에 발급된(pk NULL) 토큰으로 수신함 200 (실제 ' + r.status + ')');
r = await call('GET', '/api/inbox?restaurant_id=' + A + '&auth_token=' + encodeURIComponent(await tok(A, kA)));
jb = await jsonOf(r);
ok(r.status === 200 && JSON.stringify(jb).includes('mig-sum1'), 'beta.59: 새 챌린지(pk 기록)로 수신함 200 — 처리 대기 명단 보임');
r = await call('POST', '/api/challenge', { restaurant_id: A });
ok(r.status === 200 && db.prepare('SELECT COUNT(*) c FROM auth_challenge WHERE restaurant_id=? AND pk=?').get(A, pkA).c >= 1,
  '새 챌린지 발급이 pk 컬럼(문 1)에 발급 키를 씀');
r = await call('POST', '/api/approve', { summary_id: 'mig-sum1', status: 'APPROVED', restaurant_id: A, auth_token: await tok(A, kA) });
ok(r.status === 200 && !db.prepare("SELECT 1 FROM encrypted_blob WHERE summary_id='mig-sum1'").get(), 'beta.59: 승인 200 + 암호문 삭제');
r = await call('POST', '/api/approve', { summary_id: 'mig-sum1', status: 'APPROVED', restaurant_id: A, auth_token: await tok(A, kA) });
ok(r.status === 409, 'beta.59: 같은 명단 재승인 409(통보 재시도 경로)');
r = await call('POST', '/api/ledger-backup/get', { restaurant_id: A, auth_token: await tok(A, kA) });
jb = await jsonOf(r);
ok(r.status === 200 && String(jb.blob || '').startsWith('V1BLOB'), 'beta.59: v1 머리(gen NULL) 가게의 백업 get 200');
r = await call('POST', '/api/ledger-backup/seg/list', { restaurant_id: A, auth_token: await tok(A, kA) });
ok(r.status === 200, 'beta.59: v1 가게 seg/list 200');
let segOk = true;
for (const n of [0, 1]) {
  r = await call('POST', '/api/ledger-backup/seg', { restaurant_id: A, auth_token: await tok(A, kA), gen: 'gNEWA000001', seg_no: n, blob: 'Q'.repeat(57000), blob_hash: 'q' + n });
  if (r.status !== 200) segOk = false;
}
ok(segOk, 'beta.59: v1 가게가 v2 조각 2개 업로드 200(verified=0 — 미확인 할당량 안)');
r = await call('POST', '/api/ledger-backup', { restaurant_id: A, auth_token: await tok(A, kA), blob: 'HEADA', blob_hash: 'ha', gen: 'gNEWA000001' });
ok(r.status === 200 && db.prepare('SELECT gen FROM ledger_backup WHERE restaurant_id=?').get(A).gen === 'gNEWA000001',
  'beta.59: seg_count 없는 v2 머리 200(머리 gen 갱신)');
r = await call('POST', '/api/ledger-backup/seg', { restaurant_id: B, auth_token: await tok(B, kB), gen: 'gOLDGEN0001', seg_no: 1, blob: 'T'.repeat(58000), blob_hash: 'th' });
const rB = await call('POST', '/api/ledger-backup', { restaurant_id: B, auth_token: await tok(B, kB), blob: 'HEADB2', blob_hash: 'hb2', gen: 'gOLDGEN0001' });
ok(r.status === 200 && rB.status === 200 && db.prepare("SELECT COUNT(*) c FROM ledger_backup_seg WHERE restaurant_id=? AND gen='gOLDGEN0001'").get(B).c === 2,
  'beta.59: v2 가게가 같은 세대의 열린 조각 갱신 + 머리 200(조각 2개 유지)');
r = await call('POST', '/api/ledger-backup/seg/get', { restaurant_id: B, auth_token: await tok(B, kB), gen: 'gOLDGEN0001', seg_nos: [0, 1] });
jb = await jsonOf(r);
ok(r.status === 200 && (jb.segments || []).length === 2, 'beta.59: 기존 조각 seg/get 200');
r = await call('POST', '/api/register-key', { restaurant_id: C, restaurant_name: '시험가게다', public_key: pkC, district: '서울특별시 광진구' });
ok(r.status === 200 && db.prepare('SELECT district FROM public_key_registry WHERE restaurant_id=?').get(C).district != null,
  'beta.59: 토큰 없는 같은 키 재등록으로 비어 있던 관할 치유 200');
r = await call('POST', '/api/register-key', { restaurant_id: A, restaurant_name: '시험가게가', public_key: pkA, district: '서울특별시 광진구' });
ok(r.status === 200, 'beta.59: 토큰 없는 같은 키·같은 관할 재등록 200(멱등)');
r = await call('POST', '/api/deregister', { restaurant_id: A, auth_token: await tok(A, kA) });
ok(r.status === 200, 'beta.59: 등록 해제 200');
r = await call('POST', '/api/register-key', { restaurant_id: A, restaurant_name: '시험가게가', public_key: pkA, district: '서울특별시 광진구' });
jb = await jsonOf(r);
ok(r.status === 200 && jb.reactivated === true, 'beta.59: 토큰 없는 같은 키·같은 상호 되돌리기 200(구버전 호환)');
r = await call('POST', '/api/ledger-backup/get', { restaurant_id: A, auth_token: await tok(A, kA) });
ok(r.status === 200, 'beta.59: 되돌린 뒤 백업 get 200');

// 담당자: 옛 표(agency_keycheck)의 확인 기록이 새 서버 목록에 그대로 + 새 표(agency_keycheck_dom)에 쓰기
const agTok = 'MIG-AGENCY-TOKEN';
db.prepare('INSERT INTO agency_token (token_hash,email,email_domain,expires_at) VALUES (?,?,?,?)').run(await sha(agTok), 'h', 'gwangjin.go.kr', now + 3600e3);
const AGH = { 'X-Agency-Token': agTok };
r = await call('POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: A, fingerprint: '0000-0000' }, AGH);
const fpA = (await jsonOf(r)).current;
db.prepare('INSERT INTO agency_keycheck (institution,department,restaurant_id,fingerprint,checked_at,agency_domain) VALUES (?,?,?,?,?,?)').run('광진구청', '재무과', A, fpA, now - 10 * DAY, 'gwangjin.go.kr');
r = await call('GET', '/api/agency/keychecks?institution=' + encodeURIComponent('광진구청') + '&department=' + encodeURIComponent('재무과'), undefined, AGH);
jb = await jsonOf(r);
ok(r.status === 200 && (jb.keychecks || []).length === 1 && jb.keychecks[0].fingerprint === fpA, '옛 표(도메인 있음)의 지문 확인 기록이 새 서버 목록에 그대로 보임');
r = await call('POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: B, fingerprint: '0000-0000' }, AGH);
const fpB = (await jsonOf(r)).current;
r = await call('POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: B, fingerprint: fpB }, AGH);
ok(r.status === 200 && db.prepare('SELECT COUNT(*) c FROM agency_keycheck_person WHERE restaurant_id=?').get(B).c === 1
  && db.prepare('SELECT COUNT(*) c FROM agency_keycheck_dom WHERE restaurant_id=?').get(B).c === 0,
  '새 지문 확인은 agency_keycheck_person(2026-12 문 1)에 기록 — 예전 표(11b 문 7 agency_keycheck_dom)는 더 쓰지 않음');

// beta.60 새 호출: seg_count 머리, 다른 열쇠 인수 → 보관 칸(문 2~6), 보관 칸 읽기
for (const n of [0, 1]) await call('POST', '/api/ledger-backup/seg', { restaurant_id: B, auth_token: await tok(B, kB), gen: 'gNEWB000001', seg_no: n, blob: 'U'.repeat(1000), blob_hash: 'u' + n });
r = await call('POST', '/api/ledger-backup', { restaurant_id: B, auth_token: await tok(B, kB), blob: 'HEADB3', blob_hash: 'hb3', gen: 'gNEWB000001', seg_count: 2 });
ok(r.status === 200, 'beta.60: seg_count 실은 머리 200');
r = await call('POST', '/api/deregister', { restaurant_id: B, auth_token: await tok(B, kB) });
const rTk = await call('POST', '/api/register-key', { restaurant_id: B, restaurant_name: '시험가게나', public_key: pkB2, district: '서울특별시 광진구' });
ok(r.status === 200 && rTk.status === 200 && db.prepare('SELECT COUNT(*) c FROM ledger_backup_archive WHERE restaurant_id=?').get(B).c === 1
  && db.prepare('SELECT COUNT(*) c FROM ledger_backup_archive_seg').get().c >= 2,
  'beta.60: 해제된 가게를 다른 열쇠로 인수 200 — 옛 머리·조각이 보관 칸(문 2·4)으로');
r = await call('POST', '/api/ledger-archive/challenge', { restaurant_id: B, public_key: pkB });
jb = await jsonOf(r);
let arcTok = null;
if (r.status === 200) arcTok = decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, kB.privateKey, unb64(jb.challenge_ct)));
r = await call('POST', '/api/ledger-archive/get', { restaurant_id: B, public_key: pkB, auth_token: arcTok });
jb = await jsonOf(r);
ok(r.status === 200 && jb.blob === 'HEADB3', 'beta.60: 옛 열쇠로 보관 칸 챌린지(문 6)·읽기 200');

// 인증번호 예산(옛 stats_counter 표에 새 조건부 upsert 문장)
const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ ok: true, status: 200 });
try { r = await call('POST', '/api/agency/request-otp', { email: 'mig-otp@gwangjin.go.kr' }, undefined, { ...env, AUTH_MODE: 'prod', RESEND_API_KEY: 'mig', OTP_DAILY_BUDGET: '5' }); }
finally { globalThis.fetch = realFetch; }
ok(r.status === 200 && db.prepare("SELECT count FROM stats_counter WHERE name LIKE 'otp_sent_%'").get().count === 1, 'beta.60: 인증번호 예약(조건부 upsert)이 옛 stats_counter 표에서 동작');

// cron: 매시(미수령 만료만)·일일 전체 정리가 오류 없이
const logO = console.log, errO = console.error;
const errs = [];
console.log = () => {}; console.error = (...a) => errs.push(a.join(' '));
try {
  const waits = [];
  await worker.scheduled({ scheduledTime: Date.parse('2026-11-16T05:17:00Z'), cron: '17 * * * *' }, { DB: makeD1(db) }, { waitUntil: (p) => waits.push(p) });
  await worker.scheduled({ scheduledTime: Date.parse('2026-11-16T18:17:00Z'), cron: '17 * * * *' }, { DB: makeD1(db) }, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
} finally { console.log = logO; console.error = errO; }
ok(errs.length === 0, '매시 cron·일일 정리(보관 칸 정리 8단계 포함)가 마이그레이션된 DB에서 오류 없이' + (errs.length ? ' — ' + errs.join(' | ') : ''));
const cr = await store.cleanupTTL(Date.now() + 31 * DAY);
ok(Array.isArray(cr.errors) && cr.errors.length === 0 && cr.archivesPurged === 1, '31일 뒤 일일 정리: 오류 0, 보관 칸 1건 정리');

} catch (e) { ok(false, '예외로 중단됨: ' + ((e && e.message) || e)); }

// ══════════════════════════════════════════════════════════════════════════
// [나] 지금 라이브(LIVE_REF) 스키마 + migrations-2026-11c.sql(운영자 대시보드 표 admin_snapshot)
// ══════════════════════════════════════════════════════════════════════════
try {
let r, jb;
const jsonOf = async (x) => { try { return await x.json(); } catch (_) { return {}; } };
const objs = (d, type) => d.prepare("SELECT name FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%'").all(type).map(x => x.name);
let liveSchema = null;
try { liveSchema = execFileSync('git', ['show', LIVE_REF + ':server/schema.sql'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { ok(false, '[나] git show ' + LIVE_REF + ':server/schema.sql 실패 — 태그가 없으면 `git fetch --tags` 또는 MIGRATE_BASE_REF'); }
if (liveSchema != null) {
  const db2 = new sqlite.DatabaseSync(':memory:');
  db2.exec(liveSchema);
  const tables2 = () => db2.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x => x.name);
  ok(colsOf(db2, 'auth_challenge').includes('pk') && tables2().includes('ledger_backup_archive') && !tables2().includes('admin_snapshot'),
    '[나] 기준(' + LIVE_REF + ') 스키마 적재 — 11b 반영분 있음, admin_snapshot 없음(11c 적용 전)');
  // 라이브에 있을 법한 행: 가게 2곳(하나는 백업 머리+조각, 서명 조각 포함), 대기 명단, 담당자 토큰, 인증 메일 카운터, 180일 넘은 의견
  const now2 = Date.now();
  const L1 = '3040000-101-2099-91001', L2 = '3040000-101-2099-91002';
  const kL1 = await genKey(), pkL1 = await spkiOf(kL1), pkL2 = await spkiOf(await genKey());
  const reg2 = db2.prepare('INSERT INTO public_key_registry (restaurant_id,restaurant_name,public_key,registered_at,district,verified) VALUES (?,?,?,?,?,1)');
  reg2.run(L1, '라이브가게가', pkL1, now2 - 40 * DAY, '서울특별시 광진구');
  reg2.run(L2, '라이브가게나', pkL2, now2 - 20 * DAY, '서울특별시 광진구');
  db2.prepare('INSERT INTO ledger_backup (restaurant_id,blob,blob_hash,updated_at,gen) VALUES (?,?,?,?,?)').run(L1, 'HEADL1', 'h', now2 - 2 * DAY, 'gLIVE000001');
  for (const n of [0, 500]) db2.prepare('INSERT INTO ledger_backup_seg (restaurant_id,gen,seg_no,blob,blob_hash,updated_at) VALUES (?,?,?,?,?,?)').run(L1, 'gLIVE000001', n, 'S'.repeat(100), 'h' + n, now2 - 2 * DAY);
  db2.prepare("INSERT INTO deposit_summary (id,institution,department,restaurant_id,restaurant_name,year_month,total_amount,member_count,batch_hash,dedupe_key,status,created_at) VALUES ('live-sum1','광진구청','재무과',?,'라이브가게가','2026-11',90000,3,'bh','sid:live-1','PENDING',?)").run(L1, now2 - 3600e3);
  db2.prepare("INSERT INTO encrypted_blob (id,summary_id,restaurant_id,ciphertext,created_at) VALUES ('live-blob1','live-sum1',?,'{}',?)").run(L1, now2 - 3600e3);
  db2.prepare('INSERT INTO agency_token (token_hash,email,email_domain,expires_at) VALUES (?,?,?,?)').run('live-tok', 'h', 'gwangjin.go.kr', now2 + 30 * DAY);
  db2.prepare("INSERT INTO stats_counter (name,count) VALUES (?,4)").run('otp_sent_' + new Date(now2).toISOString().slice(0, 10));
  const oldFb = (id) => db2.prepare("INSERT INTO feedback (id,role,message,contact,created_at) VALUES (?,'기타','old',NULL,?)").run(id, now2 - 200 * DAY);
  const hasFb = (id) => !!db2.prepare('SELECT 1 c FROM feedback WHERE id=?').get(id);
  const D1b = makeD1(db2);
  const store2 = makeD1Store(D1b);
  const ADM2 = { 'X-Admin-Token': 'mig-admin' };
  const env2 = { ALLOW_ORIGIN: '*', REQUIRE_AGENCY_AUTH: '1', AUTH_MODE: 'dev', ADMIN_TOKEN: 'mig-admin', OTP_DAILY_BUDGET: '80', searchRestaurants: async () => { throw new Error('공공API 장애(목)'); } };
  const call2 = (method, path, body, headers) => handle(new Request('http://localhost' + path, {
    method, headers: { 'content-type': 'application/json', ...(headers || {}) }, body: body !== undefined ? JSON.stringify(body) : undefined
  }), env2, store2);
  const tok2 = async (rid, kp) => {
    const rr = await call2('POST', '/api/challenge', { restaurant_id: rid });
    if (rr.status !== 200) return 'no-token-' + rr.status;
    const { challenge_ct } = await rr.json();
    return decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, kp.privateKey, unb64(challenge_ct)));
  };
  const runDaily2 = async () => {
    const logO = console.log, errO = console.error, errs = [], logs = [];
    console.log = (...a) => logs.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    console.error = (...a) => errs.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    try {
      const waits = [];
      await worker.scheduled({ scheduledTime: Date.parse('2026-11-30T18:17:00Z'), cron: '17 * * * *' }, { DB: D1b, OTP_DAILY_BUDGET: '80' }, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    } finally { console.log = logO; console.error = errO; }
    return { errs, logs };
  };

  // ⓐ 11c 적용 전 — 새 worker.js
  for (const [m, pth] of [['GET', '/api/admin/dashboard'], ['POST', '/api/admin/dashboard/refresh']]) {
    r = await call2(m, pth, undefined, ADM2);
    ok(r.status === 503 && (await jsonOf(r)).error === 'dashboard_not_ready', '[나] 11c 전: ' + m + ' ' + pth + ' → 503 dashboard_not_ready');
  }
  r = await call2('GET', '/api/admin/dashboard', undefined, {});
  ok(r.status === 401, '[나] 11c 전: 토큰 없는 대시보드 호출은 401(표 유무를 흘리지 않음)');
  const pre = [];
  pre.push((await call2('GET', '/api/admin/stats', undefined, ADM2)).status);
  pre.push((await call2('GET', '/api/admin/registry', undefined, ADM2)).status);
  pre.push((await call2('GET', '/api/admin/actions', undefined, ADM2)).status);
  pre.push((await call2('GET', '/api/registered?ids=' + L1, undefined, {})).status);
  pre.push((await call2('GET', '/api/inbox-count?restaurant_id=' + L1, undefined, {})).status);
  pre.push((await call2('GET', '/api/inbox?restaurant_id=' + L1 + '&auth_token=' + encodeURIComponent(await tok2(L1, kL1)), undefined, {})).status);
  pre.push((await call2('POST', '/api/ledger-backup/get', { restaurant_id: L1, auth_token: await tok2(L1, kL1) })).status);
  pre.push((await call2('POST', '/api/ledger-backup/seg/list', { restaurant_id: L1, auth_token: await tok2(L1, kL1) })).status);
  ok(pre.every(x => x === 200), '[나] 11c 전: 다른 API(admin stats·registry·actions, registered, inbox-count, inbox, 백업 get·seg/list)는 그대로 200 — ' + pre.join(','));
  oldFb('live-fb-a');
  let d = await runDaily2();
  ok(d.errs.length === 0 && !hasFb('live-fb-a') && d.logs.some(l => /admin snapshot/.test(l) && /not_ready/.test(l)) && !tables2().includes('admin_snapshot'),
    '[나] 11c 전: 일일 회차가 error 로그 없이 정리(180일 의견 삭제)를 마치고 주간 스냅샷만 조용히 건너뜀' + (d.errs.length ? ' — ' + d.errs.join(' | ') : ''));

  // ⓑ 11c를 파일에서 읽어 한 문장씩
  const cStmts = stmtsOf(MIG_FILE_C);
  ok(cStmts.length === 1 && /^CREATE TABLE IF NOT EXISTS admin_snapshot\b/.test(cStmts[0]), '[나] migrations-2026-11c.sql 실행 문장 1개(CREATE TABLE IF NOT EXISTS admin_snapshot)');
  let cErr = null;
  for (const st of cStmts) { try { db2.exec(st); } catch (e) { cErr = e.message; } }
  for (const st of cStmts) { try { db2.exec(st); } catch (e) { cErr = cErr || ('재실행: ' + e.message); } }
  ok(!cErr && tables2().includes('admin_snapshot'), '[나] 11c 적용 + 재실행 오류 없음(IF NOT EXISTS)' + (cErr ? ' (' + cErr + ')' : ''));
  ok(db2.prepare('SELECT COUNT(*) c FROM public_key_registry').get().c === 2 && db2.prepare('SELECT COUNT(*) c FROM ledger_backup_seg').get().c === 2
    && db2.prepare("SELECT COUNT(*) c FROM deposit_summary WHERE status='PENDING'").get().c === 1, '[나] 11c는 기존 행을 고치거나 지우지 않음');
  // 이어서 2026-12 — 새 schema.sql과 비교하려면 필요하다(문장별 검증·적용 전 동작은 [다]).
  let c12Err = null;
  for (const st of stmtsOf(MIG_FILE_12)) { try { db2.exec(st); } catch (e) { c12Err = e.message; } }
  ok(!c12Err, '[나] 이어서 migrations-2026-12.sql 실행 — 오류 없음' + (c12Err ? ' (' + c12Err + ')' : ''));
  const ref2 = new sqlite.DatabaseSync(':memory:');
  ref2.exec(fs.readFileSync(NEW_SCHEMA, 'utf8'));
  const missing2 = [];
  for (const t of objs(ref2, 'table')) {
    if (!objs(db2, 'table').includes(t)) { missing2.push('표 ' + t); continue; }
    const have = colsOf(db2, t);
    for (const c of colsOf(ref2, t)) if (!have.includes(c)) missing2.push(t + '.' + c);
  }
  for (const ix of objs(ref2, 'index')) if (!objs(db2, 'index').includes(ix)) missing2.push('인덱스 ' + ix);
  ok(missing2.length === 0, '[나] ' + LIVE_REF + ' + 11c + 12 ⊇ 새 schema.sql(표·컬럼·인덱스)' + (missing2.length ? ' — 빠짐: ' + missing2.join(', ') : ''));
  r = await call2('GET', '/api/admin/dashboard', undefined, ADM2);
  jb = await jsonOf(r);
  const sn = jb.snapshot || {};
  ok(r.status === 200 && sn.v === 1 && sn.kind === 'manual' && sn.stores.active === 2 && sn.stores.with_backup === 1 && sn.stores.with_sigs === 1
    && sn.rosters.pending_now === 1 && sn.agency.tokens_active === 1 && sn.agency.otp_today === 4 && sn.storage.rows.sig_segs === 1,
    '[나] 11c 뒤: 대시보드 GET 200 — 라이브 모양의 행에서 가게 2·백업 1·서명 1·대기 1·토큰 1·오늘 인증 메일 4');
  ok(!JSON.stringify(jb).includes('광진구청') && !JSON.stringify(jb).includes('재무과') && !JSON.stringify(jb).includes('gwangjin.go.kr') && !JSON.stringify(jb).includes(pkL1),
    '[나] 11c 뒤: 응답에 기관명·부서명·도메인·공개키 없음');
  // 2차(계약 A.1·A.2): 라이브 모양의 행(머리·조각 열 그대로)에서 가게별 자료가 나오는가 — 문장 8의 JOIN이 라이브 스키마에서 도는지
  const ps = sn.per_store || [], p1 = ps.find(x => x.id === L1), p2 = ps.find(x => x.id === L2);
  ok(ps.length === 2 && p1 && p1.last_backup_at === now2 - 2 * DAY && p1.ledger_chars === 100 && p1.sig_chars === 100 && p1.sub7 === 1 && p1.appr7 === 0 && p1.pending === 1
    && p2 && p2.last_backup_at === null && p2.ledger_chars === 0 && p2.sig_chars === 0 && p2.sub7 === 0 && !('member_count' in p1) && !('total_amount' in p1),
    '[나] 11c 뒤: per_store — 백업 있는 가게(장부 100자·서명 100자·대기 1)·없는 가게(null·0), 인원·금액 없음');
  const ssr = jb.store_series || {};
  ok(Array.isArray(ssr.points) && ssr.points.length === 1 && ssr.points[0].kind === 'manual' && (ssr.stores || []).length === 2 && ssr.stores.every(x => x.s.length === 1),
    '[나] 11c 뒤: store_series — 점 1개(manual), 가게 2곳');
  oldFb('live-fb-b');
  d = await runDaily2();
  ok(d.errs.length === 0 && !hasFb('live-fb-b') && db2.prepare("SELECT COUNT(*) c FROM admin_snapshot WHERE kind='weekly'").get().c === 1,
    '[나] 11c 뒤: 일일 회차가 정리 + weekly 스냅샷 하나' + (d.errs.length ? ' — ' + d.errs.join(' | ') : ''));
}
} catch (e) { ok(false, '[나] 예외로 중단됨: ' + ((e && e.message) || e)); }

// ══════════════════════════════════════════════════════════════════════════
// [다] 지금 라이브(LIVE65_REF — 2026-12 보안 수정 전 서버 스키마) + migrations-2026-12.sql(한 문장씩)
//   ⓐ 12 적용 **전**: 새 worker.js가 죽지 않는다 — 확인 기록은 예전 표로 물러나 쓰고 읽으며(mine:false), seen_*는 예전 문장으로,
//      일일 정리는 error 로그 없이(새 단계는 표·컬럼이 없으면 건너뜀). 옛 앱식 호출·새 필드(registered)·새 검사(식별번호 형식)가 그대로.
//   ⓑ 12를 파일에서 읽어 한 문장씩 → 재실행(ALTER는 duplicate column, 나머지는 무오류) → 기존 행 그대로 → 새 schema.sql ⊆ DB
//   ⓒ 적용 뒤: 확인 기록이 사람 단위 표에(mine:true), 예전 기록은 남의 것(mine:false), 일일 정리가 seen_*의 빈 시각을 채운다.
// ══════════════════════════════════════════════════════════════════════════
try {
let r, jb;
const jsonOf = async (x) => { try { return await x.json(); } catch (_) { return {}; } };
const objs = (d, type) => d.prepare("SELECT name FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%'").all(type).map(x => x.name);
let s65 = null;
try { s65 = execFileSync('git', ['show', LIVE65_REF + ':server/schema.sql'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { ok(false, '[다] git show ' + LIVE65_REF + ':server/schema.sql 실패 — 태그가 없으면 `git fetch --tags` 또는 MIGRATE_LIVE_REF'); }
if (s65 != null) {
  const d3 = new sqlite.DatabaseSync(':memory:');
  d3.exec(s65);
  const tables3 = () => objs(d3, 'table');
  ok(tables3().includes('admin_snapshot') && !tables3().includes('agency_keycheck_person') && !colsOf(d3, 'seen_department').includes('last_seen_at'),
    '[다] 기준(' + LIVE65_REF + ') 스키마 적재 — admin_snapshot 있음, agency_keycheck_person·seen_*.last_seen_at 없음(12 적용 전)');
  const now3 = Date.now();
  const M1 = '3040000-101-2099-92001', M2 = '3040000-101-2099-92002', M3 = '3040000-104-2099-92003';
  const kM1 = await genKey(), kM2 = await genKey(), kM3 = await genKey();
  const pkM1 = await spkiOf(kM1), pkM2 = await spkiOf(kM2), pkM3 = await spkiOf(kM3);
  const fpOf = async (spki) => { const h = Buffer.from(await subtle.digest('SHA-256', unb64(spki))).toString('hex').slice(0, 8).toUpperCase(); return h.slice(0, 4) + '-' + h.slice(4); };
  const fpM1 = await fpOf(pkM1), fpM2 = await fpOf(pkM2);
  const reg3 = d3.prepare('INSERT INTO public_key_registry (restaurant_id,restaurant_name,public_key,registered_at,district,verified) VALUES (?,?,?,?,?,1)');
  reg3.run(M1, '다라식당', pkM1, now3 - 40 * DAY, '서울특별시 광진구');
  reg3.run(M2, '다라분식', pkM2, now3 - 30 * DAY, '서울특별시 광진구');
  d3.prepare('INSERT INTO ledger_backup (restaurant_id,blob,blob_hash,updated_at,gen) VALUES (?,?,?,?,?)').run(M1, 'H'.repeat(300), 'h', now3 - 2 * DAY, 'gM1LIVE0001');
  for (const n of [0, 1]) d3.prepare('INSERT INTO ledger_backup_seg (restaurant_id,gen,seg_no,blob,blob_hash,updated_at) VALUES (?,?,?,?,?,?)').run(M1, 'gM1LIVE0001', n, 'S'.repeat(1000), 'h' + n, now3 - 2 * DAY);
  d3.prepare("INSERT INTO deposit_summary (id,institution,department,restaurant_id,restaurant_name,year_month,total_amount,member_count,batch_hash,dedupe_key,status,created_at,agency_domain) VALUES ('m3-sum1','광진구청','재무과',?,'다라식당','2026-12',90000,3,'bh','sid:m3-1','PENDING',?,'gwangjin.go.kr')").run(M1, now3 - 3600e3);
  d3.prepare("INSERT INTO encrypted_blob (id,summary_id,restaurant_id,ciphertext,created_at) VALUES ('m3-blob1','m3-sum1',?,?,?)").run(M1, JSON.stringify({ encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' }), now3 - 3600e3);
  const TOK_A = 'MIG12-TOKEN-A', TOK_B = 'MIG12-TOKEN-B', EH_A = 'a'.repeat(64), EH_B = 'b'.repeat(64);
  d3.prepare('INSERT INTO agency_token (token_hash,email,email_domain,expires_at) VALUES (?,?,?,?)').run(await sha(TOK_A), EH_A, 'gwangjin.go.kr', now3 + 30 * DAY);
  d3.prepare('INSERT INTO agency_token (token_hash,email,email_domain,expires_at) VALUES (?,?,?,?)').run(await sha(TOK_B), EH_B, 'gwangjin.go.kr', now3 + 30 * DAY);
  d3.prepare('INSERT INTO agency_keycheck_dom (agency_domain,institution,department,restaurant_id,fingerprint,checked_at) VALUES (?,?,?,?,?,?)').run('gwangjin.go.kr', '광진구청', '재무과', M1, fpM1, now3 - 10 * DAY);
  d3.prepare("INSERT INTO seen_institution (name) VALUES ('광진구청')").run();
  d3.prepare('INSERT INTO seen_department (key) VALUES (?)').run('광진구청\u0001재무과'); // 서버의 키 규칙(기관 + U+0001 + 부서)
  d3.prepare('INSERT INTO seen_restaurant (restaurant_id) VALUES (?)').run(M1);
  d3.prepare("INSERT INTO stats_counter (name,count) VALUES ('sends',7)").run();
  const counts3 = () => ['public_key_registry', 'ledger_backup', 'ledger_backup_seg', 'deposit_summary', 'encrypted_blob', 'agency_token', 'agency_keycheck_dom', 'seen_institution', 'seen_department', 'seen_restaurant']
    .map(tb => tb + '=' + d3.prepare('SELECT COUNT(*) c FROM ' + tb).get().c).join(',');
  const D13 = makeD1(d3);
  const store3 = makeD1Store(D13);
  const env3 = { ALLOW_ORIGIN: '*', REQUIRE_AGENCY_AUTH: '1', AUTH_MODE: 'dev', searchRestaurants: async () => { throw new Error('공공API 장애(목)'); } };
  const call3 = (method, path, body, headers) => handle(new Request('http://localhost' + path, {
    method, headers: { 'content-type': 'application/json', ...(headers || {}) }, body: body !== undefined ? JSON.stringify(body) : undefined
  }), env3, store3);
  const tok3 = async (rid, kp) => {
    const rr = await call3('POST', '/api/challenge', { restaurant_id: rid });
    if (rr.status !== 200) return 'no-token-' + rr.status;
    const { challenge_ct } = await rr.json();
    return decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, kp.privateKey, unb64(challenge_ct)));
  };
  const KCQ = '/api/agency/keychecks?institution=' + encodeURIComponent('광진구청') + '&department=' + encodeURIComponent('재무과');
  const HA = { 'X-Agency-Token': TOK_A }, HB = { 'X-Agency-Token': TOK_B };
  const runDaily3 = async () => {
    const logO = console.log, errO = console.error, errs = [];
    console.log = () => {}; console.error = (...a) => errs.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    try {
      const waits = [];
      await worker.scheduled({ scheduledTime: Date.parse('2026-12-16T18:17:00Z'), cron: '17 * * * *' }, { DB: D13, OTP_DAILY_BUDGET: '80' }, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    } finally { console.log = logO; console.error = errO; }
    return errs;
  };
  const before3 = counts3();

  // ⓐ 12 적용 전 — 새 worker.js
  r = await call3('GET', KCQ, undefined, HA);
  jb = await jsonOf(r);
  const kA0 = (jb.keychecks || []).find(x => x.restaurant_id === M1);
  ok(r.status === 200 && kA0 && kA0.fingerprint === fpM1 && kA0.mine === false && kA0.key_hash === null && kA0.registered_at === now3 - 40 * DAY,
    '[다] 12 전: 확인 기록 조회 200 — 예전 표의 기록이 그대로 보이고 mine:false·key_hash null·registered_at 실림');
  r = await call3('POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: M2, fingerprint: fpM2 }, HA);
  ok(r.status === 200 && d3.prepare('SELECT COUNT(*) c FROM agency_keycheck_dom WHERE restaurant_id=?').get(M2).c === 1,
    '[다] 12 전: 확인 기록 쓰기 200 — 사람 단위 표가 없으면 예전 도메인 표로 물러나 쓴다(확인 절차가 멈추지 않음)');
  r = await call3('POST', '/api/submit', { summary: { institution: '광진구청', department: '세무과', restaurant_id: M1, restaurant_name: '다라식당', year_month: '2026-12', total_amount: 10000, member_count: 1, batch_hash: 'bh2', submission_id: 'm3-sub-0002' }, blob: { restaurant_id: M1, ciphertext: { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' } }, consent: { institution: '광진구청', department: '세무과', year_month: '2026-12' } }, HA);
  ok(r.status === 200 && !!d3.prepare('SELECT 1 c FROM seen_department WHERE key=?').get('광진구청\u0001세무과'),
    '[다] 12 전: 명단 제출 200 — seen_*는 예전 문장으로 기록(last_seen_at 컬럼 없음)');
  r = await call3('GET', '/api/inbox-count?restaurant_id=' + M1);
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.count === 2 && jb.registered === true, '[다] 12 전: inbox-count {count:2, registered:true}(새 필드)');
  r = await call3('POST', '/api/ledger-backup/seg', { restaurant_id: M1, auth_token: await tok3(M1, kM1), gen: 'gM1NEW00001', seg_no: 0, blob: 'N'.repeat(500), blob_hash: 'n0' });
  const rH = await call3('POST', '/api/ledger-backup', { restaurant_id: M1, auth_token: await tok3(M1, kM1), blob: 'H2'.repeat(100), blob_hash: 'h2', gen: 'gM1NEW00001', seg_count: 1 });
  const realSum = d3.prepare('SELECT (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg) c').get().c;
  const ctr = d3.prepare("SELECT count FROM stats_counter WHERE name='backup_chars_total'").get();
  ok(r.status === 200 && rH.status === 200 && ctr && ctr.count >= realSum,
    '[다] 12 전: 조각·머리 올리기 200 + 전체 백업 합계 행이 실제 합계로 만들어짐(' + (ctr && ctr.count) + ' ≥ ' + realSum + ')');
  r = await call3('POST', '/api/register-key', { restaurant_id: M3, restaurant_name: '다라카페', public_key: pkM3, district: '서울특별시 광진구' });
  const rBad = await call3('POST', '/api/register-key', { restaurant_id: M3 + ' ', restaurant_name: '다라카페', public_key: pkM3 });
  ok(r.status === 200 && rBad.status === 400 && (await jsonOf(rBad)).error === 'invalid_restaurant_id',
    '[다] 12 전: 카페 번호(가운데 104) 등록 200(공공 API 장애 → 판정 불가), 뒤 공백 붙은 번호 400 invalid_restaurant_id');
  let errs3 = await runDaily3();
  ok(errs3.length === 0, '[다] 12 전: 일일 정리가 error 로그 없이(새 단계는 표·컬럼이 없으면 건너뜀)' + (errs3.length ? ' — ' + errs3.join(' | ') : ''));

  // ⓑ 12를 파일에서 읽어 한 문장씩
  const st12 = stmtsOf(MIG_FILE_12);
  ok(st12.length === 6 && /^CREATE TABLE IF NOT EXISTS agency_keycheck_person\b/.test(st12[0]) && st12.slice(2, 5).every(s => /^ALTER TABLE seen_\w+ ADD COLUMN last_seen_at INTEGER$/.test(s))
    && st12[5] === 'ALTER TABLE deposit_summary ADD COLUMN sender_key TEXT',
    '[다] migrations-2026-12.sql 실행 문장 6개(표 1·인덱스 1·ALTER 3 + 보완 V1의 deposit_summary.sender_key)');
  const mid3 = counts3();
  let e12 = null;
  for (const [i, s] of st12.entries()) { try { d3.exec(s); } catch (e) { e12 = '문 ' + (i + 1) + ': ' + e.message; break; } }
  ok(!e12, '[다] ' + LIVE65_REF + ' + 기존 행 위에 6문을 순서대로 한 문장씩 — 오류 없음' + (e12 ? ' (' + e12 + ')' : ''));
  const re12 = st12.map(s => { try { d3.exec(s); return 'ok'; } catch (e) { return /duplicate column/i.test(e.message) ? 'dup' : 'ERR ' + e.message; } });
  ok(re12.join(',') === 'ok,ok,dup,dup,dup,dup', '[다] 재실행: 문 1·2 무오류(IF NOT EXISTS), 문 3~6 duplicate column(이미 적용 — 정상) — ' + re12.join(','));
  ok(counts3() === mid3, '[다] 12는 기존 행을 고치거나 지우지 않음 — ' + counts3());
  const ref3 = new sqlite.DatabaseSync(':memory:');
  ref3.exec(fs.readFileSync(NEW_SCHEMA, 'utf8'));
  const missing3 = [];
  for (const tb of objs(ref3, 'table')) {
    if (!objs(d3, 'table').includes(tb)) { missing3.push('표 ' + tb); continue; }
    const have = colsOf(d3, tb);
    for (const c of colsOf(ref3, tb)) if (!have.includes(c)) missing3.push(tb + '.' + c);
  }
  for (const ix of objs(ref3, 'index')) if (!objs(d3, 'index').includes(ix)) missing3.push('인덱스 ' + ix);
  ok(missing3.length === 0, '[다] ' + LIVE65_REF + ' + 12 ⊇ 새 schema.sql(표·컬럼·인덱스)' + (missing3.length ? ' — 빠짐: ' + missing3.join(', ') : ''));
  ok(!!d3.prepare('SELECT email_hash, key_hash FROM agency_keycheck_person LIMIT 0').all() && !!d3.prepare('SELECT last_seen_at FROM seen_department LIMIT 0').all()
    && !!d3.prepare('SELECT sender_key FROM deposit_summary LIMIT 0').all(),
    '[다] 배포 직전 확인 문장(agency_keycheck_person·seen_department.last_seen_at·deposit_summary.sender_key LIMIT 0)이 통과');
  // 보완(V1): 12 뒤 제출은 sender_key를 남기고, 12 전에 들어온 행은 NULL 그대로(행을 고치지 않음)
  r = await call3('POST', '/api/submit', { summary: { institution: '광진구청', department: '총무과', restaurant_id: M1, restaurant_name: '다라식당', year_month: '2026-12', total_amount: 10000, member_count: 1, batch_hash: 'bh3', submission_id: 'm3-sub-0003' }, blob: { restaurant_id: M1, ciphertext: { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' } } }, HA);
  const sk = d3.prepare("SELECT sender_key FROM deposit_summary WHERE dedupe_key='sid:m3-sub-0003'").get();
  const skOld = d3.prepare("SELECT sender_key FROM deposit_summary WHERE dedupe_key='sid:m3-sub-0002'").get();
  ok(r.status === 200 && sk && /^[0-9a-f]{32}$/.test(sk.sender_key || '') && skOld && skOld.sender_key === null,
    '[다] 12 뒤 제출은 보낸 사람 키(32자 해시)를 남기고, 12 전 행은 NULL 그대로');

  // ⓒ 적용 뒤
  r = await call3('POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: M1, fingerprint: fpM1 }, HA);
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.mine === true && /^[0-9a-f]{64}$/.test(jb.key_hash || '') && d3.prepare('SELECT COUNT(*) c FROM agency_keycheck_person WHERE restaurant_id=? AND email_hash=?').get(M1, EH_A).c === 1,
    '[다] 12 뒤: 확인 기록 쓰기는 사람 단위 표에(mine:true, key_hash 64자)');
  r = await call3('GET', KCQ, undefined, HA);
  jb = await jsonOf(r);
  const a1 = (jb.keychecks || []).find(x => x.restaurant_id === M1), a2 = (jb.keychecks || []).find(x => x.restaurant_id === M2);
  ok(r.status === 200 && a1 && a1.mine === true && a1.key_hash === jb.keychecks.find(x => x.restaurant_id === M1).key_hash && a2 && a2.mine === false,
    '[다] 12 뒤: A의 조회 — 다라식당은 내 기록(mine:true), 12 전에 예전 표로 쓴 다라분식은 남의 기록(mine:false)');
  r = await call3('GET', KCQ, undefined, HB);
  jb = await jsonOf(r);
  const b1 = (jb.keychecks || []).find(x => x.restaurant_id === M1);
  ok(r.status === 200 && b1 && b1.mine === false && b1.key_hash != null, '[다] 12 뒤: 같은 도메인의 B에게 A의 기록은 남의 기록(mine:false)');
  const oldStatus = [];
  oldStatus.push((await call3('GET', '/api/inbox?restaurant_id=' + M1 + '&auth_token=' + encodeURIComponent(await tok3(M1, kM1)))).status);
  oldStatus.push((await call3('POST', '/api/approve', { summary_id: 'm3-sum1', status: 'APPROVED', restaurant_id: M1, auth_token: await tok3(M1, kM1) })).status);
  oldStatus.push((await call3('POST', '/api/ledger-backup/get', { restaurant_id: M1, auth_token: await tok3(M1, kM1) })).status);
  oldStatus.push((await call3('POST', '/api/register-key', { restaurant_id: M2, restaurant_name: '다라분식', public_key: pkM2, district: '서울특별시 광진구' })).status);
  ok(oldStatus.every(x => x === 200), '[다] 12 뒤: 옛 앱식 호출(수신함·승인·백업 get·같은 열쇠 재등록) 200 — ' + oldStatus.join(','));
  errs3 = await runDaily3();
  const seenNull = ['seen_institution', 'seen_department', 'seen_restaurant'].map(tb => d3.prepare('SELECT COUNT(*) c FROM ' + tb + ' WHERE last_seen_at IS NULL').get().c);
  ok(errs3.length === 0 && seenNull.every(n => n === 0) && d3.prepare('SELECT COUNT(*) c FROM seen_department').get().c >= 2,
    '[다] 12 뒤: 일일 정리 error 0, seen_*의 빈 시각을 그날로 채움(행은 지우지 않음)' + (errs3.length ? ' — ' + errs3.join(' | ') : ''));
  void before3;
}
} catch (e) { ok(false, '[다] 예외로 중단됨: ' + ((e && e.stack) || e)); }

console.log(`\n결과: ${pass} 통과, ${fail} 실패 ([가] ${BASE_REF} + 11b + 11c + 12 · [나] ${LIVE_REF} + 11c + 12 · [다] ${LIVE65_REF} + 12)`);
process.exit(fail ? 1 : 0);
