// 다자간 연동 엔드투엔드 검증 (Cloudflare/실키 불필요).
// 실제 Worker 로직(handle) + 메모리 store + 목 LOCALDATA로 암호 전 구간 증명.
import worker, { handle, makeMemoryStore, makeD1Store, maybeWeeklySnapshot, buildAdminSnapshot, nextDailyRunAfter } from '../server/src/worker.js';
import * as WORKER from '../server/src/worker.js'; // 보완(V1) 단위 검사용 — 없는 이름은 undefined(수정 전 서버에서도 하니스가 뜬다)

const subtle = globalThis.crypto.subtle;
const encU = new TextEncoder(), decU = new TextDecoder();
// 시험용 가게 식별번호(2026-12 보안 수정): 서버는 관리번호 모양(`0000000-000-0000-00000`)과 진단용 `__diag_…`만 받는다.
// 하니스 안의 이름표('MGT-0001' 등)를 같은 실행 안에서 늘 같은 관리번호 모양 값으로 바꾼다. 앞자리 9는 실제 개방자치단체코드와 겹치지 않게.
const vidSeen = new Map();
function vid(label, mid = '101') {
  const s = String(label);
  if (s.startsWith('__diag_')) return s;
  let h = 0xcbf29ce484222325n;
  for (const ch of s) { h ^= BigInt(ch.codePointAt(0)); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  const d = h.toString().padStart(20, '0');
  const id = '9' + d.slice(0, 6) + '-' + mid + '-' + d.slice(6, 10) + '-' + d.slice(10, 15);
  const prev = vidSeen.get(id);
  if (prev != null && prev !== s) throw new Error('vid 충돌: ' + prev + ' / ' + s);
  vidSeen.set(id, s);
  return id;
}
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? '✅' : '❌') + ' ' + m); };

// ── 공유 crypto (PROTOCOL §2·§3·§4.1, 웹/앱과 동일) ──
function b64(buf){let s='';const b=new Uint8Array(buf);for(let i=0;i<b.length;i++)s+=String.fromCharCode(b[i]);return btoa(s)}
function unb64(s){const x=atob(s),u=new Uint8Array(x.length);for(let i=0;i<x.length;i++)u[i]=x.charCodeAt(i);return u.buffer}
async function sha256hex(str){const h=await subtle.digest('SHA-256',encU.encode(str));return Array.from(new Uint8Array(h)).map(v=>v.toString(16).padStart(2,'0')).join('')}
async function batchHash(items){return sha256hex(items.map(i=>i.name+'|'+i.dept+'|'+i.amount).sort().join('\n'))}
async function genKeyPair(){return subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['encrypt','decrypt'])}
async function encryptBlob(items,pub){
  const aesKey=await subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=await subtle.encrypt({name:'AES-GCM',iv},aesKey,encU.encode(JSON.stringify({v:1,items})));
  const raw=await subtle.exportKey('raw',aesKey);
  const encKey=await subtle.encrypt({name:'RSA-OAEP'},pub,raw);
  return{alg:'RSA-OAEP-2048+AES-256-GCM',encKey:b64(encKey),iv:b64(iv),ct:b64(ct)};
}
async function decryptBlob(blob,priv){
  const raw=await subtle.decrypt({name:'RSA-OAEP'},priv,unb64(blob.encKey));
  const aesKey=await subtle.importKey('raw',raw,{name:'AES-GCM'},false,['decrypt']);
  const pt=await subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(unb64(blob.iv))},aesKey,unb64(blob.ct));
  return JSON.parse(decU.decode(pt));
}
function assignDuplicateSuffix(rows){const g=new Map();rows.forEach(r=>{const k=(r.dept||'')+'|'+r.name;if(!g.has(k))g.set(k,[]);g.get(k).push(r)});let c=0;g.forEach(l=>{if(l.length<2)return;l.forEach((r,i)=>{if(!/[a-z]$/.test(r.name)){r.name+=String.fromCharCode(97+i);c++}})});return c}

// 공공데이터 목 카탈로그(F-01 등록 검증용). 서버는 최초 등록 시 이 목록으로 "그 restaurant_id가
// 실제로 있고 상호가 일치하는지"를 대조한다. 아래 call()은 /api/register-key 호출을 만나면
// 그 가게를 자동으로 카탈로그에 등재해 준다(기존 시나리오가 전부 '실존 가게'로 동작하게).
// 실존/이름 불일치·공공API 장애 회귀는 등재를 건너뛰는 callRaw()로 직접 호출해 검증한다.
const publicCatalog = new Map([[vid('MGT-0001'), '정식김밥'], [vid('MGT-0002'), '한밭식당']]);
const seedStore = (id, name) => publicCatalog.set(String(id), String(name == null ? '' : name));

const callRaw = (store, env, method, path, body) =>
  handle(new Request('http://localhost' + path, body !== undefined
    ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { method }), env, store);
const call = (store, env, method, path, body) => {
  if (method === 'POST' && path === '/api/register-key' && body && body.restaurant_id)
    seedStore(body.restaurant_id, body.restaurant_name);
  return callRaw(store, env, method, path, body);
};
// 헤더(X-Agency-Token 등)까지 지정해야 하는 호출용.
const callH = (store, env, method, path, body, headers) =>
  handle(new Request('http://localhost' + path, { method, headers: { 'content-type': 'application/json', ...(headers||{}) }, body: body !== undefined ? JSON.stringify(body) : undefined }), env, store);

// 소유 증명 챌린지-응답 전 과정을 실제 RSA 키로 수행 → auth_token(base64) 문자열 반환.
async function getAuthToken(store, env, restaurant_id, privateKey) {
  const r = await call(store, env, 'POST', '/api/challenge', { restaurant_id });
  if (r.status !== 200) return null;
  const { challenge_ct } = await r.json();
  const pt = await subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, unb64(challenge_ct));
  return decU.decode(pt);
}
// 수신함은 소유 증명 필수(F-02) — 매 호출마다 1회용 auth_token을 새로 받아 쿼리에 싣는다.
async function inboxOf(store, env, restaurant_id, privateKey) {
  const t = await getAuthToken(store, env, restaurant_id, privateKey);
  return await call(store, env, 'GET', '/api/inbox?restaurant_id=' + encodeURIComponent(restaurant_id) + '&auth_token=' + encodeURIComponent(t || ''));
}

// ══════════════════════════════════════════════════════════════════════════
// beta.55 — 서버 보강(E-1·E-2·E-4·E-5·E-8·E-10·D-3·D-7) + 조각 백업(§4.13) + D1 문장 실검증(T4)
// 같은 시나리오를 ① 메모리 store ② 실제 D1 store(makeD1Store) + node:sqlite 어댑터(schema.sql 적재)에
// 각각 돌린다. ②는 SQL 문장 자체(바인딩 수·컬럼명·ON CONFLICT·rowid·substr 등)를 실제 SQLite가 실행하므로
// "목은 통과하는데 D1 문장이 틀린" 경로를 잡는다(beta.26 교훈 — 목만으로는 라이브가 비어 있을 수 있다).
// ══════════════════════════════════════════════════════════════════════════

// node:sqlite → D1 바인딩 흉내(prepare/bind/first/all/run/batch). D1처럼 문장당 바인딩 100개 상한을 강제하고,
// batch는 하나의 트랜잭션(전부 반영 or 전부 취소)으로 실행한다. node:sqlite가 없으면 null.
async function makeSqliteD1() {
  let sqlite;
  try { sqlite = await import('node:sqlite'); } catch (_) { return null; }
  const fs = await import('node:fs');
  const db = new sqlite.DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  const plain = (row) => (row ? { ...row } : null);
  // 경합 주입 훅(beta.60 S-4): 정규식에 맞는 SQL이 .all()로 실행된 **직후** 한 번 fn을 부른다(조회와 삭제 사이에 끼어들기).
  const hooks = { afterAll: null };
  const stmt = (sql, args) => {
    if (args.length > 100) throw new Error('D1 바인딩 상한 초과: ' + args.length);
    // D1 batch는 SELECT 문장의 결과 행도 돌려준다(D1Result.results) — 운영자 대시보드 스냅샷이 읽기 문장을 한 batch로 모은다.
    const isRead = /^\s*(SELECT|WITH)\b/i.test(sql);
    const runSync = () => {
      if (isRead) return { success: true, results: db.prepare(sql).all(...args).map(plain), meta: {} };
      const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      bind: (...a) => stmt(sql, a),
      first: async (col) => { const row = plain(db.prepare(sql).get(...args)); return row ? (col ? row[col] : row) : null; },
      all: async () => {
        const out = { success: true, results: db.prepare(sql).all(...args).map(plain), meta: {} };
        const h = hooks.afterAll;
        if (h && h.re.test(sql)) { hooks.afterAll = null; h.fn(); }
        return out;
      },
      run: async () => runSync(),
      _runSync: runSync
    };
  };
  const D1 = {
    prepare: (sql) => stmt(sql, []),
    // 동기 실행 — 트랜잭션 도중에 다른 요청의 문장이 끼어들지 않는다(D1 batch와 같은 원자성).
    batch: async (stmts) => {
      db.exec('BEGIN');
      try { const out = stmts.map(s => s._runSync()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  };
  return { db, D1, hooks };
}

// 시간 흐름·내부 상태를 흉내 내는 store별 손잡이(테스트 전용). 메모리는 _dump(), D1은 SQL로 직접 고친다.
function memoryTweak(store) {
  const d = () => store._dump();
  return {
    setDeregAt(rid, ts) { d().keys.get(rid).deregistered_at = ts; },
    setAdminActionAt(rid, from, to) { d().adminActions.forEach(a => { if (a.restaurant_id === rid && a.created_at === from) a.created_at = to; }); },
    hasHead(rid) { return d().ledgerBackups.has(rid); },
    headGen(rid) { const h = d().ledgerBackups.get(rid); return h && h.gen != null ? h.gen : null; },
    segCount(rid) { return d().ledgerSegs ? [...d().ledgerSegs.values()].filter(x => x.restaurant_id === rid).length : 0; },
    // 세대별 행 수를 "gen:개수,…"(gen 이름순) 문자열로 — 어느 세대가 남았는지 한 번에 비교한다.
    segGens(rid) {
      const m = new Map();
      for (const x of (d().ledgerSegs || new Map()).values()) if (x.restaurant_id === rid) m.set(x.gen, (m.get(x.gen) || 0) + 1);
      return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([g, c]) => g + ':' + c).join(',');
    },
    openChallenges(rid) { return d().challenges.filter(c => c.restaurant_id === rid && c.expires_at > Date.now()).length; },
    otpAttempts(emailHash) { const o = d().agencyOtps.get(emailHash); return o ? o.attempts : null; },
    pendingCount(rid) { return d().summaries.filter(s => s.restaurant_id === rid && s.status === 'PENDING').length; },
    failCleanupStep(name) { if (!store._failCleanupStep) return false; store._failCleanupStep(name); return () => {}; },
    // ── beta.60 ──
    archiveCount(rid) { return d().archives ? [...d().archives.values()].filter(a => a.restaurant_id === rid).length : 0; },
    archiveSegCount(rid) {
      if (!d().archives) return 0;
      const ids = new Set([...d().archives.values()].filter(a => a.restaurant_id === rid).map(a => a.archive_id));
      return [...d().archiveSegs.values()].filter(x => ids.has(x.archive_id)).length;
    },
    setSegsUpdatedAt(rid, gen, ts) { for (const x of d().ledgerSegs.values()) if (x.restaurant_id === rid && x.gen === gen) x.updated_at = ts; },
    reactivateRaw(rid) { const k = d().keys.get(rid); if (k) k.deregistered_at = null; },
    setPublicKeyRaw(rid, spki) { const k = d().keys.get(rid); if (k) k.public_key = spki; },
    onAfterDeregSelect(fn) { if (store._hooks) store._hooks.afterDeregSelect = async () => { delete store._hooks.afterDeregSelect; fn(); }; },
    hasBlob(sid) { return d().blobs.some(b => b.summary_id === sid); },
    summaryStatus(sid) { const x = d().summaries.find(y => y.id === sid); return x ? x.status : null; },
    failApproveBatch() { if (!store._failNextBlobDelete) return false; store._failNextBlobDelete(true); return () => store._failNextBlobDelete(false); },
    failCounter() { if (!store._failCounterOps) return false; store._failCounterOps(true); return () => store._failCounterOps(false); },
    counter(name) { return d().counters.get(name) || 0; },
    setCounter(name, v) { d().counters.set(name, v); },
    seedLegacyKeycheck(k) { if (store._seedLegacyKeycheck) store._seedLegacyKeycheck(k); else d().keychecks.set(k.institution + '\u0000' + k.department + '\u0000' + k.restaurant_id, { ...k }); },
    agePending(sid, ts) { const x = d().summaries.find(y => y.id === sid); if (x) x.created_at = ts; },
    // ── 2026-12 보안 수정 ──
    seenAt(kind, key) { return d().seenAt ? (d().seenAt.get(kind + '\u0000' + key) ?? null) : undefined; },
    setSeenAt(kind, key, ts) { if (d().seenAt) d().seenAt.set(kind + '\u0000' + key, ts); },
    seenHas(kind, key) { return ({ inst: d().seenInstitutions, dept: d().seenDepartments, rest: d().seenRestaurants })[kind].has(key); },
    personRows(rid) { return d().keychecksPerson ? [...d().keychecksPerson.values()].filter(x => x.restaurant_id === rid).map(x => ({ ...x })) : []; },
    setPersonCheckedAt(rid, ts) { for (const x of (d().keychecksPerson || new Map()).values()) if (x.restaurant_id === rid) x.checked_at = ts; },
    registeredAt(rid) { const k = d().keys.get(rid); return k ? k.registered_at : null; },
    hasKey(rid) { return d().keys.has(rid); },
    realBackupTotal() { return store._realBackupTotal ? store._realBackupTotal() : null; },
    counterNames() { return [...d().counters.keys()]; }
  };
}
function d1Tweak(db, hooks) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const has = (tbl) => !!one("SELECT 1 c FROM sqlite_master WHERE type='table' AND name=?", tbl);
  const hide = (tbl) => { db.exec('ALTER TABLE ' + tbl + ' RENAME TO ' + tbl + '_hidden'); return () => db.exec('ALTER TABLE ' + tbl + '_hidden RENAME TO ' + tbl); };
  return {
    // ── beta.60 ── (표가 없는 옛 스키마면 0 — 단언이 실패하도록)
    archiveCount(rid) { return has('ledger_backup_archive') ? one('SELECT COUNT(*) c FROM ledger_backup_archive WHERE restaurant_id=?', rid).c : 0; },
    archiveSegCount(rid) { return has('ledger_backup_archive_seg') ? one('SELECT COUNT(*) c FROM ledger_backup_archive_seg s JOIN ledger_backup_archive a ON a.archive_id=s.archive_id WHERE a.restaurant_id=?', rid).c : 0; },
    setSegsUpdatedAt(rid, gen, ts) { db.prepare('UPDATE ledger_backup_seg SET updated_at=? WHERE restaurant_id=? AND gen=?').run(ts, rid, gen); },
    reactivateRaw(rid) { db.prepare('UPDATE public_key_registry SET deregistered_at=NULL WHERE restaurant_id=?').run(rid); },
    setPublicKeyRaw(rid, spki) { db.prepare('UPDATE public_key_registry SET public_key=? WHERE restaurant_id=?').run(spki, rid); },
    onAfterDeregSelect(fn) { hooks.afterAll = { re: /SELECT restaurant_id FROM public_key_registry WHERE deregistered_at IS NOT NULL AND deregistered_at </, fn }; },
    hasBlob(sid) { return !!one('SELECT 1 c FROM encrypted_blob WHERE summary_id=?', sid); },
    summaryStatus(sid) { const x = one('SELECT status FROM deposit_summary WHERE id=?', sid); return x ? x.status : null; },
    failApproveBatch() { return hide('encrypted_blob'); },
    failCounter() { return hide('stats_counter'); },
    counter(name) { const x = one('SELECT count FROM stats_counter WHERE name=?', name); return x ? x.count : 0; },
    setCounter(name, v) { db.prepare('INSERT INTO stats_counter (name,count) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET count=excluded.count').run(name, v); },
    seedLegacyKeycheck(k) { db.prepare('INSERT INTO agency_keycheck (institution,department,restaurant_id,fingerprint,checked_at,agency_domain) VALUES (?,?,?,?,?,?)').run(k.institution, k.department, k.restaurant_id, k.fingerprint, k.checked_at, k.agency_domain); },
    agePending(sid, ts) { db.prepare('UPDATE deposit_summary SET created_at=? WHERE id=?').run(ts, sid); },
    setDeregAt(rid, ts) { db.prepare('UPDATE public_key_registry SET deregistered_at=? WHERE restaurant_id=?').run(ts, rid); },
    setAdminActionAt(rid, from, to) { db.prepare('UPDATE admin_action_log SET created_at=? WHERE restaurant_id=? AND created_at=?').run(to, rid, from); },
    hasHead(rid) { return !!one('SELECT 1 c FROM ledger_backup WHERE restaurant_id=?', rid); },
    // 컬럼이 없는(마이그레이션 전) 스키마면 undefined — 단언이 실패하도록 그대로 둔다.
    headGen(rid) { try { const r = one('SELECT gen FROM ledger_backup WHERE restaurant_id=?', rid); return r ? r.gen : null; } catch (_) { return undefined; } },
    segCount(rid) { return one('SELECT COUNT(*) c FROM ledger_backup_seg WHERE restaurant_id=?', rid).c; },
    segGens(rid) {
      return db.prepare('SELECT gen, COUNT(*) c FROM ledger_backup_seg WHERE restaurant_id=? GROUP BY gen ORDER BY gen').all(rid)
        .map(x => x.gen + ':' + x.c).join(',');
    },
    openChallenges(rid) { return one('SELECT COUNT(*) c FROM auth_challenge WHERE restaurant_id=? AND expires_at>?', rid, Date.now()).c; },
    otpAttempts(emailHash) { const r = one('SELECT attempts FROM agency_otp WHERE email=?', emailHash); return r ? r.attempts : null; },
    pendingCount(rid) { return one("SELECT COUNT(*) c FROM deposit_summary WHERE restaurant_id=? AND status='PENDING'", rid).c; },
    // ── 2026-12 보안 수정 ──
    seenAt(kind, key) {
      const [tb, col] = ({ inst: ['seen_institution', 'name'], dept: ['seen_department', 'key'], rest: ['seen_restaurant', 'restaurant_id'] })[kind];
      try { const r = one('SELECT last_seen_at FROM ' + tb + ' WHERE ' + col + '=?', key); return r ? r.last_seen_at : null; } catch (_) { return undefined; }
    },
    setSeenAt(kind, key, ts) {
      const [tb, col] = ({ inst: ['seen_institution', 'name'], dept: ['seen_department', 'key'], rest: ['seen_restaurant', 'restaurant_id'] })[kind];
      db.prepare('UPDATE ' + tb + ' SET last_seen_at=? WHERE ' + col + '=?').run(ts, key);
    },
    seenHas(kind, key) {
      const [tb, col] = ({ inst: ['seen_institution', 'name'], dept: ['seen_department', 'key'], rest: ['seen_restaurant', 'restaurant_id'] })[kind];
      return !!one('SELECT 1 c FROM ' + tb + ' WHERE ' + col + '=?', key);
    },
    personRows(rid) { try { return db.prepare('SELECT * FROM agency_keycheck_person WHERE restaurant_id=?').all(rid).map(x => ({ ...x })); } catch (_) { return []; } },
    setPersonCheckedAt(rid, ts) { db.prepare('UPDATE agency_keycheck_person SET checked_at=? WHERE restaurant_id=?').run(ts, rid); },
    registeredAt(rid) { const r = one('SELECT registered_at FROM public_key_registry WHERE restaurant_id=?', rid); return r ? r.registered_at : null; },
    hasKey(rid) { return !!one('SELECT 1 c FROM public_key_registry WHERE restaurant_id=?', rid); },
    counterNames() { return db.prepare('SELECT name FROM stats_counter').all().map(x => x.name); },
    realBackupTotal() {
      return one('SELECT (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive_seg) c').c;
    },
    // 실제 D1 경로의 단계 실패: feedback 테이블을 잠시 다른 이름으로 치워 그 단계만 던지게 한다.
    // 고아 조각 단계는 조각 테이블을 치워 실패시킨다(같은 테이블을 쓰는 ⑤⑥도 그 실행에서는 함께 실패한다).
    failCleanupStep(name) {
      const tbl = name === 'feedback' ? 'feedback' : name === 'purge_orphan_segments' ? 'ledger_backup_seg' : null;
      if (!tbl) return false;
      db.exec('ALTER TABLE ' + tbl + ' RENAME TO ' + tbl + '_hidden');
      return () => db.exec('ALTER TABLE ' + tbl + '_hidden RENAME TO ' + tbl);
    }
  };
}

function hexOf(buf) { return Array.from(new Uint8Array(buf)).map(v => v.toString(16).padStart(2, '0')).join(''); }

async function beta55Suite(label, store, tw) {
  const T = (m) => '[beta.55 ' + label + '] ' + m;
  const ADMH = { 'X-Admin-Token': 'b55-admin-token' };
  const env = {
    ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '0', ADMIN_TOKEN: 'b55-admin-token',
    searchRestaurants: async (_env, region, q) => {
      const kw = String(q || '').trim();
      return [...publicCatalog].map(([restaurant_id, name]) => ({ restaurant_id, name, address: '서울 광진구', status: '영업/정상' }))
        .filter(x => !kw || x.name.includes(kw));
    }
  };
  const P = label === '메모리' ? 'B55M-' : 'B55D-'; // 두 실행이 같은 모듈 전역(카탈로그·레이트리밋 Map)을 공유하므로 id를 나눈다
  const IPB = label === '메모리' ? '198.51.100.' : '198.51.101.';
  const mk = async () => { const kp = await genKeyPair(); return { kp, spki: b64(await subtle.exportKey('spki', kp.publicKey)) }; };
  const reg = async (rid, k, extra = {}) => call(store, env, 'POST', '/api/register-key', { restaurant_id: rid, restaurant_name: '시험식당' + rid, public_key: k.spki, ...extra });
  const tok = (rid, k) => getAuthToken(store, env, rid, k.kp.privateKey);
  const cipher = { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' };
  const submit = (rid, sid, extraSummary = {}) => call(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 광진구', department: '세무과', restaurant_id: rid, restaurant_name: '시험식당', year_month: '2026-11', total_amount: 10000, member_count: 1, batch_hash: 'h-' + sid, submission_id: sid, ...extraSummary },
    blob: { restaurant_id: rid, ciphertext: cipher }
  });
  const noErr = (c) => !!c && Array.isArray(c.errors) && c.errors.length === 0; // 단계 오류 0(구 cron은 errors 필드가 없다 → 실패)
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  let r, jb;

  // ── 0) 핵심 흐름(T4): 등록 → 제출 → 수신함 → 승인 → 72시간 만료 cron → 해제·30일 휴지통 비우기 ──
  const RC = vid(P + 'CORE');
  const kC = await mk();
  r = await reg(RC, kC, { district: '서울특별시 광진구' });
  ok(r.status === 200, T('핵심: 등록 200'));
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RC);
  ok(r.status === 200 && (await jsonOf(r)).public_key === kC.spki, T('핵심: 공개키 조회 200'));
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  ok(((await jsonOf(r)).restaurants || []).some(x => x.restaurant_id === RC), T('핵심: 관할 목록에 노출'));
  r = await submit(RC, 'core-sid-0001');
  const coreA = await jsonOf(r);
  ok(r.status === 200 && !!coreA.summary_id, T('핵심: 제출 200'));
  r = await submit(RC, 'core-sid-0001');
  ok(r.status === 200 && (await jsonOf(r)).deduped === true, T('핵심: 같은 접수번호 재제출은 멱등(deduped)'));
  r = await submit(RC, 'core-sid-0002');
  const coreB = await jsonOf(r);
  r = await inboxOf(store, env, RC, kC.kp.privateKey);
  jb = await jsonOf(r);
  ok(r.status === 200 && Array.isArray(jb) && jb.length === 2 && jb[0].ciphertext && jb[0].ciphertext.ct === 'QQ==', T('핵심: 수신함 2건(암호문 왕복)'));
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RC);
  ok((await jsonOf(r)).count === 2, T('핵심: inbox-count 2'));
  r = await call(store, env, 'POST', '/api/approve', { summary_id: coreA.summary_id, status: 'APPROVED', restaurant_id: RC, auth_token: await tok(RC, kC) });
  ok(r.status === 200, T('핵심: 승인 200'));
  r = await call(store, env, 'POST', '/api/approve', { summary_id: coreA.summary_id, status: 'APPROVED', restaurant_id: RC, auth_token: await tok(RC, kC) });
  ok(r.status === 409, T('핵심: 같은 건 재승인 409(already_processed)'));
  const cronNow = Date.now() + 72 * 60 * 60 * 1000 + 60 * 1000; // 72시간 뒤의 cron
  let cr = await store.cleanupTTL(cronNow);
  ok(cr.expiredSummaries >= 1 && noErr(cr), T('핵심: 72시간 뒤 cron이 미수령 건을 EXPIRED로(단계 오류 0)'));
  ok(tw.pendingCount(RC) === 0, T('핵심: cron 뒤 PENDING 0건'));
  r = await submit(RC, 'core-sid-0002');
  ok(r.status === 200 && (await jsonOf(r)).status === 'EXPIRED', T('핵심: 만료된 건 재제출은 deduped + status EXPIRED'));
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RC, auth_token: await tok(RC, kC), blob: 'Y29yZQ==', blob_hash: 'hc' });
  ok(r.status === 200, T('핵심: 원장 백업 200'));
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RC, auth_token: await tok(RC, kC) });
  ok(r.status === 200, T('핵심: 해제 200'));
  cr = await store.cleanupTTL(Date.now());
  ok(cr.purgedDeregistered === 0 && tw.hasHead(RC), T('핵심: 해제 직후 cron은 휴지통을 비우지 않음'));
  tw.setDeregAt(RC, Date.now() - (30 * 24 * 60 * 60 * 1000 + 60 * 1000));
  cr = await store.cleanupTTL(Date.now());
  ok(cr.purgedDeregistered >= 1 && !tw.hasHead(RC), T('핵심: 30일 뒤 cron이 키 행·백업을 비움'));
  ok((await call(store, env, 'POST', '/api/challenge', { restaurant_id: RC })).status === 404, T('핵심: 비운 뒤 챌린지 404'));

  // ── 1) E-1: 무인증 챌린지로 슬롯을 채워도 사장님은 챌린지를 받아 쓸 수 있다 ──
  const R1 = vid(P + 'CHAL');
  const k1 = await mk();
  await reg(R1, k1);
  for (let i = 0; i < 5; i++) await call(store, env, 'POST', '/api/challenge', { restaurant_id: R1 }); // 공격자가 5칸을 채움
  ok(tw.openChallenges(R1) === 5, T('E-1: 공격자 발급 5건으로 슬롯이 가득 참'));
  r = await call(store, env, 'POST', '/api/challenge', { restaurant_id: R1 });
  ok(r.status === 200, T('E-1: 가득 차도 사장님 챌린지 발급 200(예전 429 too_many_challenges)'));
  let ownerTok = null;
  if (r.status === 200) {
    const { challenge_ct } = await jsonOf(r);
    ownerTok = decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, k1.kp.privateKey, unb64(challenge_ct)));
  }
  r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + R1 + '&auth_token=' + encodeURIComponent(ownerTok || ''));
  ok(r.status === 200, T('E-1: 그 챌린지로 소유 증명 성공(수신함 200)'));
  ok(tw.openChallenges(R1) <= 5, T('E-1: 미만료 챌린지 행 수 상한 5 유지'));

  // ── 2) E-2c: 공개키는 실제 RSA-OAEP 공개키여야 한다 ──
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid(P + 'BADKEY'), restaurant_name: '깨진키식당', public_key: 'QUJDRA==' });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_public_key', T('E-2c: 열리지 않는 공개키는 400 invalid_public_key'));
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + vid(P + 'BADKEY'));
  ok(r.status === 404, T('E-2c: 거절된 키는 저장되지 않음'));
  const kp1024 = await subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid(P + 'WEAKKEY'), restaurant_name: '약한키식당', public_key: b64(await subtle.exportKey('spki', kp1024.publicKey)) });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_public_key', T('E-2c: 1024비트 RSA는 400(2048~4096만)'));
  const kpEc = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid(P + 'ECKEY'), restaurant_name: '타원키식당', public_key: b64(await subtle.exportKey('spki', kpEc.publicKey)) });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_public_key', T('E-2c: RSA가 아닌 공개키(EC)는 400'));
  // 다른 열쇠 재등록(소유 증명) 경로도 같은 검사를 거친다.
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: R1, restaurant_name: '시험식당' + R1, public_key: 'QUJDRA==', auth_token: await tok(R1, k1) });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_public_key', T('E-2c: 키 교체 경로도 깨진 키는 400'));

  // ── 3) E-2b: 운영자가 휴지통에 넣은 가게는 7일간 다른 열쇠로 인수할 수 없다 ──
  const R3 = vid(P + 'LOCK');
  const k3 = await mk(), k3b = await mk();
  await reg(R3, k3);
  r = await callH(store, env, 'POST', '/api/admin/deregister', { restaurant_id: R3, confirm_id: R3, reason_code: 'squatting' }, ADMH);
  const admJ = await jsonOf(r);
  ok(r.status === 200 && typeof admJ.deregistered_at === 'number', T('E-2b: 운영자 휴지통 처리 200'));
  r = await reg(R3, k3b);
  jb = await jsonOf(r);
  ok(r.status === 409 && jb.error === 'takeover_locked' && jb.locked_until === admJ.deregistered_at + 7 * 24 * 60 * 60 * 1000,
    T('E-2b: 운영자 휴지통 7일 안에 다른 열쇠 인수 409 takeover_locked(locked_until 포함)'));
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + R3);
  ok(r.status === 404, T('E-2b: 잠금 거절 뒤에도 휴지통 상태 그대로(키 미교체)'));
  // beta.60(S-8): 같은 키 되돌리기도 소유 증명이 필요하다(운영자 휴지통은 구버전 호환 경로도 없다).
  r = await reg(R3, k3);
  ok(r.status === 401 && (await jsonOf(r)).error === 'auth_required', T('S-8: 운영자 휴지통 가게는 토큰 없는 같은 키 재등록 401(공개키만으로 운영자 조치를 풀 수 없음)'));
  r = await reg(R3, k3, { auth_token: await tok(R3, k3) });
  ok(r.status === 200 && (await jsonOf(r)).reactivated === true, T('E-2b: 원래 열쇠의 같은 키 재등록(되돌리기, 소유 증명)은 잠금과 무관하게 200'));
  r = await callH(store, env, 'POST', '/api/admin/deregister', { restaurant_id: R3, confirm_id: R3, reason_code: 'squatting' }, ADMH);
  const adm2 = await jsonOf(r);
  const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
  tw.setDeregAt(R3, eightDaysAgo);
  tw.setAdminActionAt(R3, adm2.deregistered_at, eightDaysAgo);
  r = await reg(R3, k3b);
  ok(r.status === 200 && !(await jsonOf(r)).reactivated, T('E-2b: 7일이 지나면 다른 열쇠 인수 200(선착순 인수 규칙 그대로)'));
  // 사장님 스스로의 해제(소유 증명)는 잠그지 않는다.
  const R3o = vid(P + 'SELF');
  const k3o = await mk(), k3o2 = await mk();
  await reg(R3o, k3o);
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: R3o, auth_token: await tok(R3o, k3o) });
  r = await reg(R3o, k3o2);
  ok(r.status === 200, T('E-2b: 사장님이 직접 해제한 가게는 잠금 없이 인수 가능(폐업·양도 경로)'));

  // ── 4) E-2a: 인수 때 옛 백업(머리·조각)을 지우지 않고, 새 주인에게 숨기고, 30일 뒤 cron이 지운다 ──
  const R4 = vid(P + 'TAKE');
  const k4 = await mk(), k4b = await mk();
  await reg(R4, k4);
  await call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: R4, auth_token: await tok(R4, k4), gen: 'oldgen-0001', seg_no: 0, blob: 'b2xkLXNlZw==', blob_hash: 'hs0' });
  await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: R4, auth_token: await tok(R4, k4), blob: 'b2xkLWhlYWQ=', blob_hash: 'hh', gen: 'oldgen-0001' });
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: R4, auth_token: await tok(R4, k4) });
  await new Promise(res => setTimeout(res, 3)); // 인수 시각이 백업 시각보다 확실히 뒤가 되게
  r = await reg(R4, k4b);
  ok(r.status === 200, T('E-2a: 다른 열쇠 인수 200'));
  // beta.60(S-5): 인수 시점에 옛 머리·조각을 지우지 않고 보관 칸으로 옮긴다(산 표에서는 빠짐 — 새 주인의 업로드가 닿지 않는다).
  ok(!tw.hasHead(R4) && tw.segCount(R4) === 0 && tw.archiveCount(R4) === 1 && tw.archiveSegCount(R4) === 1,
    T('E-2a/S-5: 인수 시점에 옛 머리·조각을 지우지 않고 보관 칸으로 옮김'));
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: R4, auth_token: await tok(R4, k4b) });
  ok(r.status === 404, T('E-2a: 새 주인 get은 404(인수 전 백업은 새 주인 것이 아님)'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/list', { restaurant_id: R4, auth_token: await tok(R4, k4b) });
  jb = await jsonOf(r);
  ok(r.status === 200 && Array.isArray(jb.segments) && (jb.segments || []).length === 0, T('E-2a: 새 주인 seg/list에 옛 조각 안 보임'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/get', { restaurant_id: R4, auth_token: await tok(R4, k4b), gen: 'oldgen-0001', seg_nos: [0] });
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.segments && (jb.segments || []).length === 0, T('E-2a: 새 주인 seg/get에 옛 조각 안 보임'));
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: R4, auth_token: await tok(R4, k4b) });
  ok(r.status === 404 && tw.archiveCount(R4) === 1 && tw.archiveSegCount(R4) === 1, T('E-2a: 새 주인 delete는 404이고 옛 백업(보관 칸)은 남음(cron 몫)'));
  r = await callH(store, env, 'GET', '/api/admin/registry', undefined, ADMH);
  jb = await jsonOf(r);
  ok(r.status === 200 && ((jb.restaurants || []).find(x => x.restaurant_id === R4) || {}).has_backup === false, T('E-2a: 관리자 목록 has_backup은 지금 주인 기준(false)'));
  cr = await store.cleanupTTL(Date.now());
  ok(tw.archiveCount(R4) === 1 && tw.archiveSegCount(R4) === 1, T('E-2a: 인수 30일 전에는 cron도 옛 백업(보관 칸)을 남김'));
  // 30일 하고 1분 뒤에 도는 cron(시각만 미래로 — 인수 시각·백업 시각의 선후 관계는 실제 그대로).
  cr = await store.cleanupTTL(Date.now() + 30 * 24 * 60 * 60 * 1000 + 60 * 1000);
  ok(!tw.hasHead(R4) && tw.segCount(R4) === 0 && tw.archiveCount(R4) === 0 && tw.archiveSegCount(R4) === 0 && noErr(cr), T('E-2a: 해제 30일 뒤 cron이 옛 머리·조각(보관 칸) 삭제'));
  ok((await call(store, env, 'GET', '/api/public-key?restaurant_id=' + R4)).status === 200, T('E-2a: 옛 백업 정리는 새 주인의 등록을 건드리지 않음'));
  // 새 주인이 새 백업을 올리면 그대로 보이고, 관리자 목록 has_backup도 true(머리 존재).
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: R4, auth_token: await tok(R4, k4b), blob: 'bmV3LWhlYWQ=', blob_hash: 'hn' });
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: R4, auth_token: await tok(R4, k4b) });
  ok(r.status === 200 && (await jsonOf(r)).blob === 'bmV3LWhlYWQ=', T('E-2a: 새 주인이 올린 백업은 get 200'));
  r = await callH(store, env, 'GET', '/api/admin/registry', undefined, ADMH);
  ok((((await jsonOf(r)).restaurants || []).find(x => x.restaurant_id === R4) || {}).has_backup === true, T('관리자 목록: 머리가 있으면 has_backup true'));
  // 인수 직후 새 주인이 새 머리를 올리면 옛 머리는 그 자리에서 대체된다.
  const R4c = vid(P + 'TAKE2');
  const k4c = await mk(), k4d = await mk();
  await reg(R4c, k4c);
  await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: R4c, auth_token: await tok(R4c, k4c), blob: 'b2xk', blob_hash: 'o' });
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: R4c, auth_token: await tok(R4c, k4c) });
  await new Promise(res => setTimeout(res, 3));
  await reg(R4c, k4d);
  await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: R4c, auth_token: await tok(R4c, k4d), blob: 'bmV3', blob_hash: 'n' });
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: R4c, auth_token: await tok(R4c, k4d) });
  ok(r.status === 200 && (await jsonOf(r)).blob === 'bmV3', T('E-2a: 새 주인이 머리를 올리면 옛 머리는 대체됨'));

  // ── 5) E-4: OTP 시도 횟수는 비교 전에 원자적으로 증가(병렬 대입 차단) ──
  const em = 'b55-otp-' + label.length + '@gwangjin.go.kr';
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: em });
  const devOtp = (await jsonOf(r)).dev_otp;
  const wrong = String(devOtp) === '123456' ? '654321' : '123456';
  const par = await Promise.all(Array.from({ length: 12 }, () => call(store, env, 'POST', '/api/agency/verify-otp', { email: em, otp: wrong })));
  const codes = await Promise.all(par.map(async x => (await jsonOf(x)).error));
  const n401 = codes.filter(c => c === 'invalid_otp').length, n429 = codes.filter(c => c === 'too_many_attempts').length;
  ok(n401 <= 5 && n401 + n429 === 12, T('E-4: 틀린 OTP 12건 동시 시도 → 비교는 최대 5건(나머지 429) — 예전엔 12건 모두 비교됨'));
  ok(tw.otpAttempts(await sha256hex(em)) <= 5, T('E-4: 저장된 attempts는 5를 넘지 않음'));
  r = await call(store, env, 'POST', '/api/agency/verify-otp', { email: em, otp: devOtp });
  ok(r.status === 429, T('E-4: 5회를 다 쓴 뒤에는 맞는 OTP도 429(too_many_attempts)'));
  const em2 = 'b55-otp2-' + label.length + '@gwangjin.go.kr';
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: em2 });
  const devOtp2 = (await jsonOf(r)).dev_otp;
  const par2 = await Promise.all(Array.from({ length: 4 }, () => call(store, env, 'POST', '/api/agency/verify-otp', { email: em2, otp: devOtp2 })));
  const toks2 = (await Promise.all(par2.map(jsonOf))).filter(x => x.token);
  ok(toks2.length === 1, T('E-4: 맞는 OTP를 동시에 4번 보내도 토큰은 정확히 1개'));

  // ── 6) E-5: 제출 대상 활성 확인 · 가게별 미수령 상한 30 · inbox 50건 ──
  r = await submit(vid(P + 'NOSUCH'), 'nosuch-sid-0001');
  ok(r.status === 404 && (await jsonOf(r)).error === 'not_registered', T('E-5: 등록되지 않은 가게로 제출 404 not_registered'));
  const R6t = vid(P + 'SUBTRASH');
  const k6t = await mk();
  await reg(R6t, k6t);
  r = await submit(R6t, 'trash-sid-0001');
  const trashSid = await jsonOf(r);
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: R6t, auth_token: await tok(R6t, k6t) });
  r = await submit(R6t, 'trash-sid-0002');
  ok(r.status === 404 && (await jsonOf(r)).error === 'not_registered', T('E-5: 휴지통 가게로 새 제출 404(없는 가게와 같은 응답 — §4.12)'));
  r = await submit(R6t, 'trash-sid-0001');
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.deduped === true && jb.summary_id === trashSid.summary_id, T('E-5: 이미 접수된 건의 재시도는 해제 뒤에도 멱등 응답(deduped)'));
  const R6 = vid(P + 'CAP');
  const k6 = await mk();
  await reg(R6, k6);
  let capOk = true, firstSid = null;
  // 2026-12(보완 V1): 이 묶음은 토큰 없는 제출 = '도메인 없음' 한 묶음 → 조직 도메인 상한 30건(보낸 사람·가게 전체 상한은 sec12·secV1).
  for (let i = 0; i < 30; i++) {
    const rr = await submit(R6, 'cap-sid-' + String(i).padStart(4, '0'));
    if (rr.status !== 200) capOk = false;
    if (i === 0) firstSid = (await jsonOf(rr)).summary_id;
  }
  ok(capOk, T('E-5: 같은 묶음 미수령 30건까지는 200'));
  r = await submit(R6, 'cap-sid-0030');
  jb = await jsonOf(r);
  ok(r.status === 429 && jb.error === 'too_many_pending' && jb.max === 30 && jb.scope === 'domain', T('E-5: 31번째는 429 too_many_pending(max 30, scope domain — 2026-12 보완)'));
  r = await submit(R6, 'cap-sid-0005');
  ok(r.status === 200 && (await jsonOf(r)).deduped === true, T('E-5: 상한에 차도 같은 접수번호 재시도는 멱등 200'));
  await call(store, env, 'POST', '/api/approve', { summary_id: firstSid, status: 'APPROVED', restaurant_id: R6, auth_token: await tok(R6, k6) });
  r = await submit(R6, 'cap-sid-0030');
  ok(r.status === 200, T('E-5: 1건을 받으면 다시 접수 가능'));
  // inbox는 한 번에 최대 50건(오래된 것부터). 상한 도입 전 쌓인 상태를 store에 직접 만들어 확인한다.
  const R6i = vid(P + 'INBOX');
  const k6i = await mk();
  await reg(R6i, k6i);
  const base = Date.now() - 60 * 60 * 1000;
  for (let i = 0; i < 55; i++) {
    await store.insertSubmission({
      summary: { id: P + 'ib-s-' + i, institution: '기관', department: '과', restaurant_id: R6i, restaurant_name: '수신함식당', year_month: '2026-11', total_amount: 1, member_count: 1, agency_domain: null, batch_hash: 'h-ib-' + i, dedupe_key: 'sid:ib-' + i, status: 'PENDING', created_at: base + (54 - i) * 1000 },
      blob: { id: P + 'ib-b-' + i, summary_id: P + 'ib-s-' + i, restaurant_id: R6i, ciphertext: JSON.stringify(cipher), delivered: 0, created_at: base },
      consent: null
    });
  }
  r = await inboxOf(store, env, R6i, k6i.kp.privateKey);
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.length === 50, T('E-5: inbox는 최대 50건'));
  ok(Array.isArray(jb) && jb.length && jb[0].summary_id === P + 'ib-s-54' && jb.every((x, i) => i === 0 || x.summary.created_at >= jb[i - 1].summary.created_at),
    T('E-5: inbox 순서는 예전과 같이 오래된 것부터'));
  r = await submit(R6i, 'ib-new-0001');
  ok(r.status === 429, T('E-5: 이미 많이 쌓인 가게(같은 보낸 쪽 55건)는 새 제출 429'));

  // ── 7) E-8: 진단 id 제외는 접두사 '__diag_' 그대로만(LIKE 와일드카드 오동작 수정) ──
  const RD = vid('XY' + 'diag_' + label.length + '_' + P.slice(3, 4));
  const kD = await mk(), kDiag = await mk();
  await reg(RD, kD, { district: '서울특별시 성북구' });
  await reg('__diag_' + P + 'x', kDiag, { district: '서울특별시 성북구' });
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('성북구'));
  jb = (await jsonOf(r)).restaurants || [];
  ok(jb.some(x => x.restaurant_id === RD), T('E-8: "XYdiag_…" 같은 실제 id는 목록에 나온다(예전 D1 LIKE는 숨김)'));
  ok(!jb.some(x => x.restaurant_id.startsWith('__diag_')), T('E-8: "__diag_" 진단 id는 계속 제외'));

  // ── 8) E-10: cron 한 단계가 실패해도 다음 단계는 계속된다 ──
  const R8 = vid(P + 'CRONSTEP');
  const k8 = await mk();
  await reg(R8, k8);
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: R8, auth_token: await tok(R8, k8) });
  tw.setDeregAt(R8, Date.now() - (30 * 24 * 60 * 60 * 1000 + 60 * 1000));
  const restore = tw.failCleanupStep('feedback');
  let crStep = null, crThrew = false;
  try { crStep = await store.cleanupTTL(Date.now()); } catch (_) { crThrew = true; }
  if (typeof restore === 'function') restore();
  ok(!crThrew && !!restore && crStep && Array.isArray(crStep.errors) && crStep.errors.some(e => e.startsWith('feedback')),
    T('E-10: 실패한 단계는 errors에 이름과 함께 기록되고 cron은 던지지 않음'));
  ok(!!restore && (await call(store, env, 'POST', '/api/challenge', { restaurant_id: R8 })).status === 404,
    T('E-10: 앞 단계(feedback)가 실패해도 뒤 단계(30일 휴지통 비우기)는 실행됨'));

  // ── 9) D-3: OTP 거절에 scope·retry_after_s(기존 error:'rate_limited'는 그대로) ──
  const em3 = 'b55-throttle-' + label.length + '@gwangjin.go.kr';
  await call(store, env, 'POST', '/api/agency/request-otp', { email: em3 });
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: em3 });
  jb = await jsonOf(r);
  ok(r.status === 429 && jb.error === 'rate_limited' && jb.scope === 'email' && jb.retry_after_s >= 1 && jb.retry_after_s <= 60,
    T('D-3: 같은 이메일 60초 재요청 → rate_limited + scope:"email" + retry_after_s(1~60)'));
  let ipJ = null;
  for (let i = 0; i < 7; i++) {
    const rr = await handle(new Request('http://localhost/api/agency/request-otp', { method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': IPB + '7' }, body: JSON.stringify({ email: 'b55-ip-' + i + '-' + label.length + '@gwangjin.go.kr' }) }), env, store);
    if (rr.status === 429) { ipJ = { i, ...(await jsonOf(rr)) }; break; }
  }
  ok(!!ipJ && ipJ.i === 5 && ipJ.error === 'rate_limited' && ipJ.scope === 'ip' && ipJ.retry_after_s > 60 && ipJ.retry_after_s <= 3600,
    T('D-3: 같은 IP 시간당 5회 초과 → rate_limited + scope:"ip" + retry_after_s(창 끝까지 남은 초, ≤3600)'));

  // ── 10) D-7: 이미 확인한 지문을 바꾸려면 confirm_change:true ──
  const emK = 'b55-kc-' + label.length + '@gwangjin.go.kr';
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: emK });
  r = await call(store, env, 'POST', '/api/agency/verify-otp', { email: emK, otp: (await jsonOf(r)).dev_otp });
  const AGT = { 'X-Agency-Token': (await jsonOf(r)).token };
  const R10 = vid(P + 'KC');
  const k10 = await mk(), k10b = await mk();
  await reg(R10, k10);
  const fpOf = async (spki) => { const h = hexOf(await subtle.digest('SHA-256', unb64(spki))).slice(0, 8).toUpperCase(); return h.slice(0, 4) + '-' + h.slice(4); };
  const kcBody = async (k, extra = {}) => ({ institution: '서울특별시 광진구', department: '세무과', restaurant_id: R10, fingerprint: await fpOf(k.spki), ...extra });
  r = await callH(store, env, 'POST', '/api/agency/keycheck', await kcBody(k10), AGT);
  ok(r.status === 200, T('D-7: 첫 확인 기록 200(이전 기록 없음 — confirm_change 불필요)'));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: R10, restaurant_name: '시험식당' + R10, public_key: k10b.spki, auth_token: await tok(R10, k10) });
  ok(r.status === 200, T('D-7: 사장님 키 교체(소유 증명) 200'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', await kcBody(k10b), AGT);
  jb = await jsonOf(r);
  ok(r.status === 409 && jb.error === 'fingerprint_changed' && jb.had_previous === true && jb.current === await fpOf(k10b.spki) && !('previous' in jb),
    T('D-7: 예전 확인값과 다른 새 지문은 confirm_change 없으면 409 fingerprint_changed(예전 값은 노출 안 함)'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', await kcBody(k10b, { confirm_change: true }), AGT);
  ok(r.status === 200, T('D-7: confirm_change:true면 200(담당자 웹 confirmKey의 재요청 흐름)'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', await kcBody(k10b), AGT);
  ok(r.status === 200, T('D-7: 같은 지문 재확인은 confirm_change 없이 200'));
  r = await callH(store, env, 'GET', '/api/agency/keychecks?institution=' + encodeURIComponent('서울특별시 광진구') + '&department=' + encodeURIComponent('세무과'), undefined, AGT);
  ok((((await jsonOf(r)).keychecks || []).find(x => x.restaurant_id === R10) || {}).fingerprint === await fpOf(k10b.spki), T('D-7: 확인 목록에는 새 지문'));

  // ── 11) 조각 백업 API(§4.13) ──
  const RS = vid(P + 'SEG');
  const kS = await mk();
  await reg(RS, kS);
  const seg = async (body) => call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RS, auth_token: await tok(RS, kS), ...body });
  for (const [bad, why] of [[{ gen: 'short', seg_no: 0, blob: 'QQ==' }, 'gen 8자 미만'], [{ gen: 'bad gen!!x', seg_no: 0, blob: 'QQ==' }, 'gen 허용 밖 문자'], [{ gen: 'x'.repeat(41), seg_no: 0, blob: 'QQ==' }, 'gen 40자 초과']]) {
    r = await seg(bad);
    ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_gen', T('seg: ' + why + ' → 400 invalid_gen'));
  }
  for (const n of [-1, 1000, '3', 1.5, null]) {
    r = await seg({ gen: 'gen-A-0001', seg_no: n, blob: 'QQ==' });
    ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_seg_no', T('seg: seg_no ' + JSON.stringify(n) + ' → 400 invalid_seg_no'));
  }
  r = await seg({ gen: 'gen-A-0001', seg_no: 0, blob: 'x'.repeat(400001) });
  ok(r.status === 400, T('seg: blob 400,000자 초과 → 400'));
  r = await seg({ gen: 'gen-A-0001', seg_no: 0, blob: '' });
  ok(r.status === 400, T('seg: 빈 blob → 400'));
  r = await seg({ gen: 'gen-A-0001', seg_no: 0, blob: 'QQ==', blob_hash: 'h'.repeat(201) });
  ok(r.status === 400, T('seg: blob_hash 200자 초과 → 400'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RS, gen: 'gen-A-0001', seg_no: 0, blob: 'QQ==' });
  ok(r.status === 401, T('seg: 소유 증명 없으면 401'));
  r = await seg({ gen: 'gen-A-0001', seg_no: 0, blob: 'x'.repeat(400000), blob_hash: 'ha0' });
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.ok === true && typeof jb.updated_at === 'number', T('seg: 정확히 400,000자 조각 업로드 200 {ok,updated_at}'));
  for (const n of [1, 2]) await seg({ gen: 'gen-A-0001', seg_no: n, blob: 'c2VnLUEt' + n, blob_hash: 'ha' + n });
  r = await seg({ gen: 'gen-A-0001', seg_no: 2, blob: 'c2VnLUEtMi12Mg==', blob_hash: 'ha2v2' });
  ok(r.status === 200 && tw.segCount(RS) === 3, T('seg: 같은 (gen,seg_no) 재업로드는 덮어쓰기(행 증가 없음)'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/get', { restaurant_id: RS, auth_token: await tok(RS, kS), gen: 'gen-A-0001', seg_nos: [2, 0, 7] });
  jb = await jsonOf(r);
  ok(r.status === 200 && (jb.segments || []).length === 2 && (jb.segments || [])[0].seg_no === 0 && (jb.segments || [])[0].blob.length === 400000
    && (jb.segments || [])[1].seg_no === 2 && (jb.segments || [])[1].blob === 'c2VnLUEtMi12Mg==' && (jb.segments || [])[1].blob_hash === 'ha2v2' && typeof (jb.segments || [])[1].updated_at === 'number',
    T('seg/get: 있는 번호만 {seg_no,blob,blob_hash,updated_at}로(없는 7은 빠짐)'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/get', { restaurant_id: RS, auth_token: await tok(RS, kS), gen: 'gen-A-0001', seg_nos: [0, 1, 2, 3, 4, 5] });
  ok(r.status === 400, T('seg/get: 한 번에 6개 이상은 400'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/get', { restaurant_id: RS, auth_token: await tok(RS, kS), gen: 'gen-A-0001', seg_nos: [] });
  ok(r.status === 400, T('seg/get: 빈 목록은 400'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/get', { restaurant_id: RS, gen: 'gen-A-0001', seg_nos: [0] });
  ok(r.status === 401, T('seg/get: 소유 증명 없으면 401'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/list', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  jb = await jsonOf(r);
  ok(r.status === 200 && (jb.segments || []).length === 3 && (jb.segments || []).every(x => x.gen === 'gen-A-0001' && typeof x.size === 'number' && !('blob' in x))
    && (jb.segments || [])[0].size === 400000 && (jb.segments || []).map(x => x.seg_no).join(',') === '0,1,2',
    T('seg/list: {gen,seg_no,blob_hash,updated_at,size}만(본문 없음), 번호 순'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/list', { restaurant_id: RS });
  ok(r.status === 401, T('seg/list: 소유 증명 없으면 401'));
  // 머리: gen 없는 v1 업로드는 조각을 건드리지 않는다.
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RS, auth_token: await tok(RS, kS), blob: 'djEtaGVhZA==', blob_hash: 'v1' });
  ok(r.status === 200 && tw.segCount(RS) === 3, T('head: gen 없는 v1 업로드는 조각 유지'));
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RS, auth_token: await tok(RS, kS), blob: 'aGVhZA==', blob_hash: 'hb', gen: 'bad gen' });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_gen', T('head: 형식이 틀린 gen은 400 invalid_gen'));
  // 새 세대 B 조각을 올리고 B 머리를 올리면 A 조각은 같은 배치로 지워진다.
  await seg({ gen: 'gen-B-0002', seg_no: 0, blob: 'c2VnLUI=', blob_hash: 'hb0' });
  ok(tw.segCount(RS) === 4, T('head: 머리 전까지는 두 세대가 공존(A 3 + B 1)'));
  // beta.60(S-9): 머리는 '최근 15분 동안 아무도 쓰지 않은' 다른 세대만 지운다 — A를 20분 전으로 돌려 둔다.
  tw.setSegsUpdatedAt(RS, 'gen-A-0001', Date.now() - 20 * 60 * 1000);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RS, auth_token: await tok(RS, kS), blob: 'aGVhZC1C', blob_hash: 'hB', gen: 'gen-B-0002' });
  ok(r.status === 200 && tw.segCount(RS) === 1, T('head: gen=B 머리 저장과 함께 (15분 넘게 조용한) 다른 세대(A) 조각 삭제'));
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  ok(r.status === 200 && (await jsonOf(r)).blob === 'aGVhZC1C', T('head: v1 get 계약 그대로({blob,blob_hash,updated_at})'));
  // 가게당 1,000행 상한(모든 세대 합계).
  if (store.upsertLedgerSeg) for (let i = 1; i < 1000; i++) await store.upsertLedgerSeg({ restaurant_id: RS, gen: 'gen-B-0002', seg_no: i, blob: 'QQ==', blob_hash: null, updated_at: Date.now() });
  ok(tw.segCount(RS) === 1000, T('seg 상한: 준비 — 1,000행'));
  r = await seg({ gen: 'gen-C-0003', seg_no: 0, blob: 'QQ==' });
  jb = await jsonOf(r);
  ok(r.status === 400 && jb.error === 'too_many_segments' && jb.max === 1000, T('seg 상한: 1,001번째 새 행은 400 too_many_segments'));
  r = await seg({ gen: 'gen-B-0002', seg_no: 999, blob: 'Qg==' });
  ok(r.status === 200, T('seg 상한: 이미 있는 행 덮어쓰기는 상한과 무관하게 200'));
  // 휴지통: 새 조각은 409, 되찾기(get·list)는 그대로.
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  r = await seg({ gen: 'gen-B-0002', seg_no: 0, blob: 'QQ==' });
  ok(r.status === 409 && (await jsonOf(r)).error === 'deregistered', T('seg: 휴지통 상태에서 업로드 409 deregistered'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/get', { restaurant_id: RS, auth_token: await tok(RS, kS), gen: 'gen-B-0002', seg_nos: [0] });
  ok(r.status === 200 && ((await jsonOf(r)).segments || []).length === 1, T('seg/get: 휴지통 상태에서도 되찾기 200'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/list', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  ok(r.status === 200 && ((await jsonOf(r)).segments || []).length === 1000, T('seg/list: 휴지통 상태에서도 200'));
  // 되돌린 뒤 사용자 삭제는 머리와 조각을 함께 지운다.
  await reg(RS, kS);
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  ok(r.status === 200 && !tw.hasHead(RS) && tw.segCount(RS) === 0, T('delete: 머리와 조각을 함께 삭제'));
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  ok(r.status === 404, T('delete: 지울 것이 없으면 예전처럼 404'));
  await seg({ gen: 'gen-D-0004', seg_no: 0, blob: 'QQ==' });
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  ok(r.status === 200 && tw.segCount(RS) === 0, T('delete: 머리 없이 조각만 있어도 지우고 200'));
  // 30일 휴지통 cron은 조각도 지운다.
  await seg({ gen: 'gen-E-0005', seg_no: 0, blob: 'QQ==' });
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RS, auth_token: await tok(RS, kS) });
  tw.setDeregAt(RS, Date.now() - (30 * 24 * 60 * 60 * 1000 + 60 * 1000));
  cr = await store.cleanupTTL(Date.now());
  ok(tw.segCount(RS) === 0 && noErr(cr), T('cron: 30일 휴지통 비우기가 조각도 삭제'));

  // ── 12) 고아 조각(머리가 오지 않은 세대) 정리 — cron ⑦(14일) + 업로드 중 상한(24시간 지난 고아 비우기) ──
  // 시각을 직접 정해 store 메서드로 행을 깐다(메모리·D1 같은 메서드). 머리는 gen을 실어 올려 실제 흐름처럼
  // "머리 시각에 살아 있던 세대 = 머리의 세대"가 되게 한 뒤, 그 뒤에 생긴 세대를 얹는다.
  const DAY = 24 * 60 * 60 * 1000;
  const N0 = Date.now();
  const putSegs = async (rid, gen, from, to, ts) => { for (let n = from; n < to; n++) await store.upsertLedgerSeg({ restaurant_id: rid, gen, seg_no: n, blob: 'QQ==', blob_hash: null, updated_at: ts }); };
  const putHead = async (rid, gen, ts) => store.upsertLedgerBackup({ restaurant_id: rid, blob: 'aGVhZA==', blob_hash: 'h', updated_at: ts, gen });
  // O1: 머리 세대(40일) + 오래된 고아(20일) + 최근 고아(3일) + 나이가 섞인 고아(20일·2일) + 진행 중 세대(1일)
  const O1 = vid(P + 'ORPH1');
  await putSegs(O1, 'headgen-0001', 0, 2, N0 - 40 * DAY); await putHead(O1, 'headgen-0001', N0 - 40 * DAY + 1);
  await putSegs(O1, 'orphan-old-01', 0, 3, N0 - 20 * DAY);
  await putSegs(O1, 'orphan-new-01', 0, 1, N0 - 3 * DAY);
  await putSegs(O1, 'mixedage-001', 0, 1, N0 - 20 * DAY); await putSegs(O1, 'mixedage-001', 1, 2, N0 - 2 * DAY);
  await putSegs(O1, 'current-0001', 0, 1, N0 - 1 * DAY);
  // O2: 모두 조용한 가게 — 머리 세대 60일, 고아 50일, 가장 최근 세대 30일(14일보다 오래돼도 '진행 중'으로 지킨다)
  const O2 = vid(P + 'ORPH2');
  await putSegs(O2, 'headgen-0002', 0, 2, N0 - 60 * DAY); await putHead(O2, 'headgen-0002', N0 - 60 * DAY + 1);
  await putSegs(O2, 'orphan-0002', 0, 1, N0 - 50 * DAY);
  await putSegs(O2, 'latest-0002', 0, 2, N0 - 30 * DAY);
  // O3: 머리가 한 번도 오지 않은 가게 — 가장 최근 세대만 남긴다
  const O3 = vid(P + 'ORPH3');
  await putSegs(O3, 'nohead-A-03', 0, 2, N0 - 30 * DAY);
  await putSegs(O3, 'nohead-B-03', 0, 1, N0 - 20 * DAY);
  // O4: 조각 1개짜리 가게 — 머리 세대의 유일한 조각이 머리 뒤에 다시 올라갔다(시각이 머리보다 늦다). 그 뒤 새 세대가 끊김.
  //     '머리 시각 이전 행이 있는 세대'로 판정하면 머리 세대를 잃는다 — '가장 먼저 시작된 세대'로 지켜야 한다.
  const O4 = vid(P + 'ORPH4');
  await putSegs(O4, 'single-0004', 0, 1, N0 - 40 * DAY); await putHead(O4, 'single-0004', N0 - 40 * DAY + 1);
  await putSegs(O4, 'single-0004', 0, 1, N0 - 30 * DAY);
  await putSegs(O4, 'newgen-0004', 0, 1, N0 - 20 * DAY);
  // O5: 오래된 머리 세대 하나뿐 — 손대지 않는다
  const O5 = vid(P + 'ORPH5');
  await putSegs(O5, 'only-00005', 0, 3, N0 - 100 * DAY); await putHead(O5, 'only-00005', N0 - 100 * DAY + 1);
  // O7(반례 — 오케스트레이터 검토): 머리 세대 G1(조각 1개) 뒤에 고아 G2가 생기고(같은 열쇠의 두 번째 기기 등),
  //     그 뒤 G1의 유일한 조각이 다시 올라가 G1의 시작 시각이 G2보다 늦어졌다. 진행 중 세대 G3도 있다.
  //     '가장 먼저 시작된 세대' 추정이면 G2를 지키고 진짜 머리 세대 G1을 지운다 → 머리에 저장된 gen으로 정확히 지켜야 한다.
  const O7 = vid(P + 'ORPH7');
  await putSegs(O7, 'g1-head-0007', 0, 1, N0 - 40 * DAY); await putHead(O7, 'g1-head-0007', N0 - 40 * DAY + 1);
  await putSegs(O7, 'g2-orph-0007', 0, 1, N0 - 35 * DAY);
  await putSegs(O7, 'g1-head-0007', 0, 1, N0 - 30 * DAY);
  await putSegs(O7, 'g3-curr-0007', 0, 1, N0 - 1 * DAY);
  // O8: 머리가 v1(gen 없음)으로 다시 올라오면 머리의 세대는 없다 — 예전 gen 머리의 세대도 고아로 본다(가장 최근 세대만 지킴).
  const O8 = vid(P + 'ORPH8');
  await putSegs(O8, 'oldhead-0008', 0, 2, N0 - 40 * DAY); await putHead(O8, 'oldhead-0008', N0 - 40 * DAY + 1);
  await putHead(O8, null, N0 - 39 * DAY);
  await putSegs(O8, 'latest-0008', 0, 1, N0 - 1 * DAY);
  ok(tw.headGen(O1) === 'headgen-0001' && tw.headGen(O8) === null, T('머리 gen: gen 머리는 gen을 저장, v1 머리(gen 없음)는 NULL로 되돌림'));
  cr = await store.cleanupTTL(N0);
  ok(noErr(cr) && cr.orphanSegments === 9, T('고아 cron: 단계 오류 0, 지운 행 수 9(O1 3 + O2 1 + O3 2 + O7 1 + O8 2)'));
  ok(tw.segGens(O7) === 'g1-head-0007:1,g3-curr-0007:1', T('고아 cron(반례): 조각이 다시 올라가 시작 시각이 늦어진 머리 세대도 머리의 gen으로 정확히 지키고, 고아 G2를 지움'));
  ok(tw.segGens(O8) === 'latest-0008:1' && tw.hasHead(O8), T('고아 cron: v1 머리로 바뀐 가게의 옛 gen 세대는 고아로 정리(머리는 그대로)'));
  ok(tw.segGens(O1) === 'current-0001:1,headgen-0001:2,mixedage-001:2,orphan-new-01:1', T('고아 cron: 14일 넘은 고아 세대만 삭제(머리 세대·최근 고아·진행 중 세대 유지)'));
  ok(tw.segGens(O1).includes('mixedage-001:2'), T('고아 cron: 세대 안에 최근 행이 있으면 오래된 행도 지우지 않음(세대 단위)'));
  ok(tw.hasHead(O1) && tw.hasHead(O2), T('고아 cron: 머리는 건드리지 않음'));
  ok(tw.segGens(O2) === 'headgen-0002:2,latest-0002:2', T('고아 cron: 가장 최근 세대와 머리 세대는 오래돼도 유지, 고아만 삭제'));
  ok(tw.segGens(O3) === 'nohead-B-03:1', T('고아 cron: 머리 없는 가게는 가장 최근 세대만 남김'));
  ok(tw.segGens(O4) === 'newgen-0004:1,single-0004:1', T('고아 cron: 유일한 조각이 다시 올라간 머리 세대도 지킴(가장 먼저 시작된 세대)'));
  ok(tw.segGens(O5) === 'only-00005:3', T('고아 cron: 지울 것이 없는 가게는 그대로'));
  cr = await store.cleanupTTL(N0);
  ok(noErr(cr) && cr.orphanSegments === 0 && tw.segGens(O1) === 'current-0001:1,headgen-0001:2,mixedage-001:2,orphan-new-01:1',
    T('고아 cron: 다시 돌려도 더 지우지 않음(0행)'));

  // 단계 격리: 고아 단계가 실패해도 cron은 던지지 않고 errors에 남는다 / 앞 단계가 실패해도 고아 단계는 돈다.
  const O6 = vid(P + 'ORPH6');
  await putSegs(O6, 'headgen-0006', 0, 1, N0 - 40 * DAY); await putHead(O6, 'headgen-0006', N0 - 40 * DAY + 1);
  await putSegs(O6, 'orphan-0006', 0, 2, N0 - 20 * DAY);
  await putSegs(O6, 'latest-0006', 0, 1, N0 - 1 * DAY);
  let restoreO = tw.failCleanupStep('purge_orphan_segments');
  crThrew = false; crStep = null;
  try { crStep = await store.cleanupTTL(N0); } catch (_) { crThrew = true; }
  if (typeof restoreO === 'function') restoreO();
  ok(!!restoreO && !crThrew && crStep && (crStep.errors || []).some(e => e.startsWith('purge_orphan_segments')) && tw.segGens(O6).includes('orphan-0006:2'),
    T('고아 cron: 이 단계가 실패하면 errors에 이름이 남고 cron은 던지지 않음(행은 그대로)'));
  restoreO = tw.failCleanupStep('feedback');
  crThrew = false; crStep = null;
  try { crStep = await store.cleanupTTL(N0); } catch (_) { crThrew = true; }
  if (typeof restoreO === 'function') restoreO();
  ok(!!restoreO && !crThrew && crStep && (crStep.errors || []).some(e => e.startsWith('feedback')) && tw.segGens(O6) === 'headgen-0006:1,latest-0006:1',
    T('고아 cron: 앞 단계(feedback)가 실패해도 고아 정리는 실행됨'));

  // 업로드 중 상한: 24시간 넘은 고아 세대를 그 자리에서 비우고 새 세대 업로드를 받는다.
  const capStore = async (sfx) => { const rid = vid(P + 'CAP' + sfx), k = await mk(); await reg(rid, k); return { rid, k }; };
  const segUp = async (c, gen, seg_no) => call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: c.rid, auth_token: await tok(c.rid, c.k), gen, seg_no, blob: 'bmV3', blob_hash: 'n' });
  const CA = await capStore('A');
  await putSegs(CA.rid, 'capheadgen01', 0, 2, N0 - 40 * DAY); await putHead(CA.rid, 'capheadgen01', N0 - 40 * DAY + 1);
  await putSegs(CA.rid, 'caporphan001', 0, 998, N0 - 2 * DAY);
  r = await segUp(CA, 'capnewgen001', 0);
  ok(r.status === 200 && tw.segGens(CA.rid) === 'capheadgen01:2,capnewgen001:1' && tw.hasHead(CA.rid),
    T('상한: 1,000행이어도 24시간 넘은 고아 세대를 비우고 새 세대 조각 200(머리·머리 세대 유지)'));
  const CB = await capStore('B');
  await putSegs(CB.rid, 'capheadgen02', 0, 2, N0 - 40 * DAY); await putHead(CB.rid, 'capheadgen02', N0 - 40 * DAY + 1);
  await putSegs(CB.rid, 'caporphan002', 0, 998, N0 - 60 * 60 * 1000);
  r = await segUp(CB, 'capnewgen002', 0);
  jb = await jsonOf(r);
  ok(r.status === 400 && jb.error === 'too_many_segments' && jb.max === 1000 && jb.reason === 'recent_orphans'
    && jb.retry_after_s > 22 * 3600 && jb.retry_after_s <= 23 * 3600 + 5,
    T('상한: 고아가 24시간 안 됐으면 400 too_many_segments + reason:"recent_orphans" + retry_after_s(≈23시간)'));
  ok(tw.segGens(CB.rid) === 'capheadgen02:2,caporphan002:998', T('상한: 24시간 안 된 고아는 지우지 않음'));
  const CC = await capStore('C');
  await putSegs(CC.rid, 'capheadgen03', 0, 1000, N0 - 40 * DAY); await putHead(CC.rid, 'capheadgen03', N0 - 40 * DAY + 1);
  r = await segUp(CC, 'capnewgen003', 0);
  jb = await jsonOf(r);
  ok(r.status === 400 && jb.error === 'too_many_segments' && jb.reason === 'full' && jb.retry_after_s === undefined && tw.segCount(CC.rid) === 1000,
    T('상한: 머리 세대만으로 찼으면 reason:"full"(기다려도 안 풀림), 아무것도 지우지 않음'));
  const CE = await capStore('E');
  await putSegs(CE.rid, 'capheadgen05', 0, 2, N0 - 40 * DAY); await putHead(CE.rid, 'capheadgen05', N0 - 40 * DAY + 1);
  await putSegs(CE.rid, 'cappending05', 0, 998, N0 - 3 * DAY);
  r = await segUp(CE, 'cappending05', 998);
  jb = await jsonOf(r);
  ok(r.status === 400 && jb.reason === 'full' && tw.segGens(CE.rid) === 'capheadgen05:2,cappending05:998',
    T('상한: 지금 올리는 세대는 오래됐어도 비우지 않음(이어 올리기 보호)'));
  // 상한 반례: 머리 세대 G1(조각 1개)이 고아 G2보다 늦게 다시 올라간 상태에서 새 세대 G3가 상한에 걸린다.
  //   추정 규칙이면 G1(머리의 세대)을 비우고 G2를 남긴다 → 머리의 gen으로 G1을 지키고 G2를 비워야 한다.
  const CF = await capStore('F');
  await putSegs(CF.rid, 'capg1head006', 0, 1, N0 - 40 * DAY); await putHead(CF.rid, 'capg1head006', N0 - 40 * DAY + 1);
  await putSegs(CF.rid, 'capg2orph006', 0, 999, N0 - 35 * DAY);
  await putSegs(CF.rid, 'capg1head006', 0, 1, N0 - 30 * DAY);
  r = await segUp(CF, 'capg3new0006', 0);
  ok(r.status === 200 && tw.segGens(CF.rid) === 'capg1head006:1,capg3new0006:1',
    T('상한(반례): 다시 올라간 머리 세대는 머리의 gen으로 지키고 고아만 비운 뒤 200'));
  // cron이 고아를 치운 뒤에는 새 세대 업로드가 그대로 된다(진행 중으로 보이는 가장 최근 고아는 cron이 남긴다).
  const CD = await capStore('D');
  await putSegs(CD.rid, 'capheadgen04', 0, 2, N0 - 40 * DAY); await putHead(CD.rid, 'capheadgen04', N0 - 40 * DAY + 1);
  await putSegs(CD.rid, 'caporphan04a', 0, 500, N0 - 20 * DAY);
  await putSegs(CD.rid, 'caporphan04b', 0, 498, N0 - 16 * DAY);
  cr = await store.cleanupTTL(N0);
  ok(noErr(cr) && tw.segGens(CD.rid) === 'capheadgen04:2,caporphan04b:498', T('상한: cron이 1,000행 중 고아 500행을 정리(가장 최근 세대는 남김)'));
  r = await segUp(CD, 'capnewgen004', 0);
  ok(r.status === 200 && tw.segGens(CD.rid) === 'capheadgen04:2,capnewgen004:1,caporphan04b:498', T('상한: cron 정리 뒤 새 세대 조각 업로드 200(상한 아래라 더 지우지 않음)'));
}

// ══════════════════════════════════════════════════════════════════════════
// beta.60 — 서버 보강 S-4~S-14·S-D2 (계약 .claude/reviews/beta60-contract.md §2)
// ══════════════════════════════════════════════════════════════════════════
// beta.62 — 서명 그림 조각을 같은 세대의 번호 500~999에 올린다(서버 무변경 가정의 증명).
// 메모리 store와 실제 D1 store(node:sqlite 어댑터)에 같은 시나리오를 돌린다. worker.js는 고치지 않았다 — 이 묶음이 그대로 통과해야 한다.
//   ① 500대 조각 put/get/list ② 머리 seg_count는 0..n-1(장부 조각)만 센다 ③ 세대 교체 때 500대도 함께 지워진다
//   ④ 해제→다른 열쇠 인수 때 보관 칸으로 함께 옮겨져 /api/ledger-archive/seg/get·list로 읽힌다 ⑤ 행·글자 상한에 함께 들고,
//   작은 자리표로 덮어 글자 자리를 비울 수 있다(앱의 '서명 조각 비우기') ⑥ 해제 30일 정리 때 함께 지워진다.
// ══════════════════════════════════════════════════════════════════════════
async function beta62Suite(label, store, tw) {
  const T = (m) => '[beta.62 ' + label + '] ' + m;
  const searchCatalog = async (_env, region, q) => {
    const kw = String(q || '').trim();
    return [...publicCatalog].map(([restaurant_id, name]) => ({ restaurant_id, name, address: '서울 광진구', status: '영업/정상' }))
      .filter(x => !kw || x.name.includes(kw));
  };
  const env = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '0', searchRestaurants: searchCatalog };
  const envDown = { ...env, searchRestaurants: async () => { throw new Error('공공API HTTP 503'); } };
  const P = label === '메모리' ? 'B62M-' : 'B62D-';
  const DAY = 24 * 60 * 60 * 1000;
  const mk = async () => { const kp = await genKeyPair(); return { kp, spki: b64(await subtle.exportKey('spki', kp.publicKey)) }; };
  const nameOf = (rid) => '시험식당' + rid;
  const post = (path, body, e = env) => call(store, e, 'POST', path, body);
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const tok = (rid, k) => getAuthToken(store, env, rid, k.kp.privateKey);
  const reg = async (rid, k, e = env) => call(store, e, 'POST', '/api/register-key', { restaurant_id: rid, restaurant_name: nameOf(rid), public_key: k.spki });
  const seg = async (rid, k, gen, seg_no, blob = 'QQ==') => post('/api/ledger-backup/seg', { restaurant_id: rid, auth_token: await tok(rid, k), gen, seg_no, blob, blob_hash: 'h' + seg_no });
  const head = async (rid, k, extra) => post('/api/ledger-backup', { restaurant_id: rid, auth_token: await tok(rid, k), blob: 'aGVhZA==', blob_hash: 'hh', ...extra });
  const section = async (name, fn) => { try { await fn(); } catch (e) { ok(false, T(name + ' 구역이 예외로 중단됨: ' + ((e && e.message) || e))); } };
  let r, jb;

  await section('put-get-list-count', async () => {
    const R = vid(P + 'SIG'), k = await mk();
    await reg(R, k);
    const g1 = 'siggen-00001';
    const puts = [await seg(R, k, g1, 0, 'bGVkMA=='), await seg(R, k, g1, 1, 'bGVkMQ=='), await seg(R, k, g1, 500, 'c2lnNTAw'), await seg(R, k, g1, 501, 'c2lnNTAx'), await seg(R, k, g1, 999, 'c2lnOTk5')];
    ok(puts.every(x => x.status === 200), T('① 같은 세대에 장부 조각 0·1과 서명 조각 500·501·999를 올리면 모두 200'));
    r = await seg(R, k, g1, 1000, 'eA==');
    ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_seg_no', T('① 번호 1000은 400 invalid_seg_no(500~999가 서명 몫의 끝)'));
    r = await post('/api/ledger-backup/seg/list', { restaurant_id: R, auth_token: await tok(R, k) });
    jb = await jsonOf(r);
    const nos = (jb.segments || []).filter(x => x.gen === g1).map(x => x.seg_no).sort((a, b) => a - b);
    ok(r.status === 200 && nos.join(',') === '0,1,500,501,999' && (jb.segments || []).every(x => typeof x.size === 'number' && !('blob' in x)), T('① seg/list가 500대 조각도 크기와 함께 돌려준다(본문 없이)'));
    r = await post('/api/ledger-backup/seg/get', { restaurant_id: R, auth_token: await tok(R, k), gen: g1, seg_nos: [501, 0, 500] });
    jb = await jsonOf(r);
    ok(r.status === 200 && (jb.segments || []).map(x => x.seg_no + ':' + x.blob).join(',') === '0:bGVkMA==,500:c2lnNTAw,501:c2lnNTAx', T('① seg/get이 500대 조각을 번호 순으로 돌려준다(장부 조각과 섞어도)'));
    r = await post('/api/ledger-backup/seg/get', { restaurant_id: R, auth_token: await tok(R, k), gen: g1, seg_nos: [500, 501, 502, 503, 504, 505] });
    ok(r.status === 400, T('① seg/get은 서명 조각도 한 번에 5개까지(6개 400)'));
    r = await head(R, k, { gen: g1, seg_count: 2 });
    ok(r.status === 200 && tw.headGen(R) === g1, T('② 머리 seg_count 2 — 장부 조각 0·1만 있으면 200(500대는 셈에 들지 않음)'));
    r = await head(R, k, { gen: g1, seg_count: 3 });
    ok(r.status === 409 && (await jsonOf(r)).error === 'segments_missing', T('② seg_count 3이면 409 — 500대 조각은 조각 2를 대신하지 않는다'));
    const R2 = vid(P + 'SIGONLY'), k2 = await mk();
    await reg(R2, k2);
    await seg(R2, k2, 'sigonly-0001', 500, 'c2ln');
    r = await head(R2, k2, { gen: 'sigonly-0001', seg_count: 1 });
    ok(r.status === 409, T('② 서명 조각만 있고 장부 조각 0이 없으면 seg_count 1 머리는 409'));
    r = await head(R2, k2, { gen: 'sigonly-0001' });
    ok(r.status === 200 && tw.segGens(R2) === 'sigonly-0001:1', T('② seg_count 없는 머리(거래 0건)는 200, 같은 세대의 서명 조각은 그대로'));
  });

  await section('gen-replace-archive', async () => {
    const R = vid(P + 'GEN'), k = await mk(), kN = await mk();
    await reg(R, k);
    const g1 = 'genold-00001', g2 = 'gennew-00002';
    await seg(R, k, g1, 0, 'b2xkMA=='); await seg(R, k, g1, 500, 'b2xkNTAw'); await seg(R, k, g1, 501, 'b2xkNTAx');
    await head(R, k, { gen: g1, seg_count: 1 });
    await seg(R, k, g2, 0, 'bmV3MA=='); await seg(R, k, g2, 500, 'bmV3NTAw');
    tw.setSegsUpdatedAt(R, g1, Date.now() - 20 * 60 * 1000);
    r = await head(R, k, { gen: g2, seg_count: 1 });
    ok(r.status === 200 && tw.segGens(R) === g2 + ':2', T('③ 새 세대 머리가 오면 옛 세대의 장부 조각과 500대 서명 조각이 함께 지워진다(새 세대 0·500만 남음)'));
    r = await post('/api/deregister', { restaurant_id: R, auth_token: await tok(R, k) });
    r = await reg(R, kN);
    ok(r.status === 200 && tw.archiveSegCount(R) === 2 && tw.segCount(R) === 0, T('④ 해제 뒤 다른 열쇠 인수 — 장부 조각과 서명 조각이 함께 보관 칸으로(산 표는 비움)'));
    const arcTok = async () => {
      const rr = await post('/api/ledger-archive/challenge', { restaurant_id: R, public_key: k.spki });
      if (rr.status !== 200) return null;
      const { challenge_ct } = await jsonOf(rr);
      try { return decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, k.kp.privateKey, unb64(challenge_ct))); } catch (_) { return null; }
    };
    r = await post('/api/ledger-archive/seg/list', { restaurant_id: R, public_key: k.spki, auth_token: await arcTok() });
    jb = await jsonOf(r);
    ok(r.status === 200 && (jb.segments || []).map(x => x.gen + ':' + x.seg_no).sort().join(',') === g2 + ':0,' + g2 + ':500', T('④ 보관 칸 seg/list에 500대 조각이 보인다'));
    r = await post('/api/ledger-archive/seg/get', { restaurant_id: R, public_key: k.spki, auth_token: await arcTok(), gen: g2, seg_nos: [500, 0] });
    jb = await jsonOf(r);
    ok(r.status === 200 && (jb.segments || []).map(x => x.seg_no + ':' + x.blob).join(',') === '0:bmV3MA==,500:bmV3NTAw', T('④ 옛 열쇠 소유 증명으로 /api/ledger-archive/seg/get이 500대 조각을 돌려준다'));
  });

  await section('quota', async () => {
    // ⑤ 미확인 가게(250행·1,200만 자): 서명 조각도 행·글자 상한에 든다.
    const RU = vid(P + 'UNVR'), kU = await mk();
    await reg(RU, kU, envDown);
    for (let i = 0; i < 249; i++) await store.upsertLedgerSeg({ restaurant_id: RU, gen: 'unvrow-00001', seg_no: i, blob: 'QQ==', blob_hash: null, updated_at: Date.now() });
    r = await seg(RU, kU, 'unvrow-00001', 500);
    const r2 = await seg(RU, kU, 'unvrow-00001', 501);
    jb = await jsonOf(r2);
    const r3 = await seg(RU, kU, 'unvrow-00001', 500, 'QkJC');
    ok(r.status === 200 && r2.status === 400 && jb.error === 'too_many_segments' && jb.max === 250 && r3.status === 200,
      T('⑤ 서명 조각도 가게당 행 수에 든다 — 250번째(500)는 200, 251번째(501)는 400 too_many_segments, 이미 있는 500 다시 올리기는 200'));
    const RC = vid(P + 'UNVC'), kC = await mk();
    await reg(RC, kC, envDown);
    const big = 'x'.repeat(400000);
    for (let i = 0; i < 30; i++) await store.upsertLedgerSeg({ restaurant_id: RC, gen: 'unvchr-00001', seg_no: 500 + i, blob: big, blob_hash: null, updated_at: Date.now() });
    r = await seg(RC, kC, 'unvchr-00001', 0, 'bGVkZ2Vy');
    jb = await jsonOf(r);
    ok(r.status === 400 && jb.error === 'backup_quota_exceeded' && jb.max_chars === 12000000, T('⑤ 서명 조각이 글자 상한을 채우면 장부 조각이 400 backup_quota_exceeded(max_chars)'));
    const trims = [];
    for (let i = 0; i < 30; i++) trims.push((await seg(RC, kC, 'unvchr-00001', 500 + i, 'eyJ2IjoxLCJ0cmltIjoxfQ==')).status);
    r = await seg(RC, kC, 'unvchr-00001', 0, 'bGVkZ2Vy');
    ok(trims.every(x => x === 200) && r.status === 200, T('⑤ 서명 조각을 작은 자리표로 덮어 쓰면(행 그대로·글자만 줄임) 장부 조각이 다시 200'));
    // ⑥ 해제 30일 정리 때 500대 조각도 함께 지워진다.
    const RD = vid(P + 'PURGE'), kD = await mk();
    await reg(RD, kD);
    await seg(RD, kD, 'purge-000001', 0); await seg(RD, kD, 'purge-000001', 500);
    await head(RD, kD, { gen: 'purge-000001', seg_count: 1 });
    await post('/api/deregister', { restaurant_id: RD, auth_token: await tok(RD, kD) });
    tw.setDeregAt(RD, Date.now() - 31 * DAY);
    await store.cleanupTTL(Date.now());
    ok(tw.segCount(RD) === 0 && !tw.hasHead(RD), T('⑥ 해제 30일 정리 — 머리와 함께 500대 서명 조각도 지워진다'));
  });
}

// ══════════════════════════════════════════════════════════════════════════
// 운영자 대시보드(2026-11-29, 계약 .claude/reviews/admin-dash-contract.md §1) — GET /api/admin/dashboard ·
// POST /api/admin/dashboard/refresh · 주간 스냅샷(일일 정리 회차) · admin_snapshot 표.
// 메모리 store와 실제 D1 store(node:sqlite 어댑터)에 같은 시나리오를 돌린다(새 store 인스턴스).
// 심은 자료의 각 숫자가 스냅샷과 일치하는지, 스냅샷 JSON에 개인정보·기관/부서 이름·공개키·토큰이 없는지를 고정한다.
// raw: store별 손잡이 { setSummary(id,{…}), setTakenOver(rid,ts), dropSnapshotTable()→restore, snapshotRows() }
// 새 단언은 수정 전 코드(git HEAD의 worker.js)에서 실패하는지 확인했다.
// ══════════════════════════════════════════════════════════════════════════
async function adminDashSuite(label, store, raw, D1raw) {
  const T = (m) => '[대시보드 ' + label + '] ' + m;
  const DAY = 24 * 60 * 60 * 1000, H = 60 * 60 * 1000;
  const ADM = 'dash-admin-token-' + (label === '메모리' ? 'mem' : 'd1'); // 머리 값은 ASCII만
  const ADMH = { 'X-Admin-Token': ADM };
  const env = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '0', ADMIN_TOKEN: ADM, OTP_DAILY_BUDGET: '80' };
  const envNoAdmin = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '0' };
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const section = async (name, fn) => { try { await fn(); } catch (e) { ok(false, T(name + ' 구역이 예외로 중단됨: ' + ((e && e.message) || e))); } };
  const P = label === '메모리' ? 'ADM-M-' : 'ADM-D-';
  const now = Date.now();
  let r, jb;

  // ── 심는 자료 ── (비밀 문자열은 스냅샷 어디에도 나오면 안 된다)
  const SECRETS = ['홍길동비밀직원', 'secret.officer@seoul.go.kr', 'EMAILHASH-SECRET-0001', 'TOKENHASH-SECRET', 'EMAILHASHTOKEN-SECRET',
    'PUBKEY-SECRET', 'shop.contact@example.com', 'open.kakao.com/o/SECRETLINK', 'FEEDBACK-SECRET-BODY', 'FEEDBACK-CONTACT-SECRET',
    '비밀기관청', '둘째기관', '셋째기관', '진단기관', '비밀부서과', '다른과', 'secretdomain.go.kr', 'other.go.kr', 'BACKUPBLOB-SECRET', 'SEGBLOB-SECRET', '9900000-DIAGNAME'];
  const A = (n) => vid(P + 'A').slice(0, -2) + String(n).padStart(2, '0'); // 관리번호 오름차순 = n 순서(정렬 단언용)
  const DIAG = '__diag_' + P + 'x', TR = vid(P + 'T1');
  const regAt = { 1: 100, 2: 60, 3: 50, 4: 3, 5: 20, 6: 40, 7: 45 };
  const dist = { 1: '서울특별시 광진구', 2: '서울특별시 광진구', 3: '부산광역시 중구', 4: null, 5: '서울특별시 광진구', 6: '서울특별시 성동구', 7: '서울특별시 성동구' };
  const ver = { 1: 1, 2: 1, 3: 0, 4: 0, 5: 1, 6: 1, 7: 1 };
  for (const n of [1, 2, 3, 4, 5, 6, 7])
    await store.registerKey({ restaurant_id: A(n), restaurant_name: '대시가게' + n, public_key: 'PUBKEY-SECRET-' + n, registered_at: now - regAt[n] * DAY, district: dist[n], verified: ver[n] });
  await store.registerKey({ restaurant_id: TR, restaurant_name: '휴지통가게', public_key: 'PUBKEY-SECRET-T', registered_at: now - 30 * DAY, district: '서울특별시 광진구', verified: 1 });
  await store.registerKey({ restaurant_id: DIAG, restaurant_name: '9900000-DIAGNAME', public_key: 'PUBKEY-SECRET-D', registered_at: now - 1 * DAY, district: '서울특별시 광진구', verified: 1 });
  await store.setContact(A(1), { kakao_link: 'https://open.kakao.com/o/SECRETLINK', email: 'shop.contact@example.com' });
  // 백업 머리(먼저) → 조각
  const headBlob = 'BACKUPBLOB-SECRET-' + 'h'.repeat(40);
  const heads = [[A(1), 1, 'genA00000001'], [A(2), 10, 'genB00000001'], [A(3), 40, null], [A(6), 2, 'genF00000001'], [A(7), 5, 'genC00000001'], [TR, 1, null], [DIAG, 1, null]];
  for (const [rid, ago, gen] of heads) await store.upsertLedgerBackup({ restaurant_id: rid, blob: headBlob, blob_hash: 'hh', updated_at: now - ago * DAY, gen });
  const segBlob = (n) => 'SEGBLOB-SECRET-' + 's'.repeat(n);
  // A(6)의 genF 조각은 인수 전 주인의 것(머리가 taken_over_at보다 앞) — per_store의 백업 크기에서 빠져야 한다(2차).
  const segs = [[A(1), 'genA00000001', 0, 10], [A(1), 'genA00000001', 500, 20], [A(2), 'genB00000001', 0, 30], [A(7), 'genC00000001', 0, 40], [A(7), 'genOLD000001', 500, 50],
    [A(6), 'genF00000001', 0, 60]];
  for (const [rid, gen, no, len] of segs) await store.upsertLedgerSeg({ restaurant_id: rid, gen, seg_no: no, blob: segBlob(len), blob_hash: 'sh', updated_at: now });
  raw.setTakenOver(A(6), now - 1 * DAY); // 인수 전(2일 전) 백업은 지금 주인의 것이 아니다 → 백업 없음으로
  // 명단 요약
  const sumDefs = [
    ['s1', A(1), '비밀기관청', '비밀부서과', 'APPROVED', 2 * DAY, 2 * H, 3, 27000],
    ['s2', A(1), '비밀기관청', '비밀부서과', 'APPROVED', 10 * DAY, 5 * H, 2, 18000],
    ['s3', A(2), '비밀기관청', '비밀부서과', 'APPROVED', 20 * DAY, 10 * H, 1, 9000],
    ['s4', A(2), '비밀기관청', '다른과', 'REJECTED', 3 * DAY, 1 * H, 4, 36000],
    ['s5', A(3), '둘째기관', '비밀부서과', 'EXPIRED', 12 * DAY, 72 * H, 5, 45000],
    ['s6', A(3), '둘째기관', '비밀부서과', 'PENDING', 1 * H, null, 6, 54000],
    ['s7', A(5), '둘째기관', '비밀부서과', 'PENDING', 50 * H, null, 7, 63000],
    ['s8', A(5), '셋째기관', '비밀부서과', 'APPROVED', 40 * DAY, 1 * H, 8, 72000],
    ['sd', DIAG, '진단기관', '비밀부서과', 'PENDING', 1 * H, null, 9, 81000]
  ];
  for (const [sid, rid, inst, dept, status, ago, dur, mc, amt] of sumDefs) {
    const id = P + sid;
    await store.insertSubmission({
      summary: { id, institution: inst, department: dept, restaurant_id: rid, restaurant_name: 'x', year_month: '2026-11', total_amount: amt, member_count: mc, batch_hash: 'bh' + id, dedupe_key: 'sid:' + id, status: 'PENDING', created_at: now - ago, agency_domain: 'secretdomain.go.kr' },
      blob: { id: 'b' + id, summary_id: id, restaurant_id: rid, ciphertext: JSON.stringify({ names: ['홍길동비밀직원'], who: 'secret.officer@seoul.go.kr' }), delivered: 0, created_at: now - ago },
      consent: sid === 's1' ? { id: 'c' + id, institution: inst, department: dept, year_month: '2026-11', agency_email_hash: 'EMAILHASH-SECRET-0001', consented_at: now - ago } : null
    });
    raw.setSummary(id, { status, created_at: now - ago, processed_at: dur == null ? null : now - ago + dur });
  }
  // 담당자 토큰: 살아 있는 3개(도메인 2종) + 만료 1개
  const tk = [['TOKENHASH-SECRET-1', 'secretdomain.go.kr', now + 30 * DAY], ['TOKENHASH-SECRET-2', 'secretdomain.go.kr', now + 60 * DAY],
    ['TOKENHASH-SECRET-3', 'other.go.kr', now + DAY], ['TOKENHASH-SECRET-4', 'other.go.kr', now - DAY]];
  for (const [th, dom, exp] of tk) await store.createAgencyToken({ token_hash: th, email_hash: 'EMAILHASHTOKEN-SECRET', expires_at: exp, email_domain: dom });
  // 카운터(인증 메일 일 카운터는 UTC 날짜 키)
  const dkey = (ago) => { const d = new Date(now - ago * DAY); return 'otp_sent_' + d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0'); };
  const otpSeed = [[0, 5], [1, 9], [6, 2], [7, 100]];
  for (const [ago, v] of otpSeed) await store.incrCounter(dkey(ago), v);
  const ymNow = new Date(now).getUTCFullYear() + '-' + String(new Date(now).getUTCMonth() + 1).padStart(2, '0');
  const otpMonthExp = otpSeed.filter(([ago]) => dkey(ago).startsWith('otp_sent_' + ymNow + '-')).reduce((a, [, v]) => a + v, 0);
  await store.incrCounter('sends', 7); await store.incrCounter('sends_' + ymNow, 3);
  await store.incrCounter('members_total', 50); await store.incrCounter('amount_total', 450000);
  await store.noteRestaurant(A(1)); await store.noteRestaurant(A(2)); await store.noteInstitution('비밀기관청'); await store.noteDepartment('비밀기관청비밀부서과');
  await store.insertFeedback({ id: P + 'f1', role: '음식점', message: 'FEEDBACK-SECRET-BODY', contact: 'FEEDBACK-CONTACT-SECRET', created_at: now - 2 * DAY });
  await store.insertFeedback({ id: P + 'f2', role: '기관', message: 'FEEDBACK-SECRET-BODY 2', contact: null, created_at: now - 20 * DAY });
  await store.adminDeregister({ restaurant_id: TR, now: now - 2 * DAY, log: { id: P + 'act1', action: 'deregister', restaurant_id: TR, reason_code: 'test', memo: null, created_at: now - 2 * DAY } });
  await store.upsertKeycheck({ institution: '비밀기관청', department: '비밀부서과', restaurant_id: A(1), fingerprint: 'ABCD-EF12', checked_at: now, agency_domain: 'secretdomain.go.kr' });

  const leakFree = (s) => SECRETS.filter(x => s.includes(x));
  let first = null;

  await section('auth', async () => {
    for (const [m, p] of [['GET', '/api/admin/dashboard'], ['POST', '/api/admin/dashboard/refresh']]) {
      r = await callH(store, envNoAdmin, m, p, undefined, ADMH);
      ok(r.status === 503 && (await jsonOf(r)).error === 'admin_not_configured', T(m + ' ' + p + ' — ADMIN_TOKEN 미설정이면 503 admin_not_configured'));
      r = await callH(store, env, m, p, undefined, {});
      ok(r.status === 401 && (await jsonOf(r)).error === 'unauthorized', T(m + ' ' + p + ' — 토큰 없이 401'));
      r = await callH(store, env, m, p, undefined, { 'X-Admin-Token': ADM + 'x' });
      ok(r.status === 401, T(m + ' ' + p + ' — 틀린 토큰 401'));
    }
    ok(raw.snapshotRows().length === 0, T('인증 실패·미설정 호출은 스냅샷을 만들지 않는다'));
    r = await callH(store, env, 'POST', '/api/admin/dashboard', undefined, ADMH);
    ok(r.status === 404, T('POST /api/admin/dashboard(메서드 다름)는 404'));
    r = await callH(store, env, 'GET', '/api/admin/dashboard/refresh', undefined, ADMH);
    ok(r.status === 404, T('GET /api/admin/dashboard/refresh(메서드 다름)는 404'));
  });

  await section('first-get', async () => {
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    jb = await jsonOf(r);
    first = jb;
    const s = jb.snapshot || {};
    ok(r.status === 200 && s.v === 1 && s.kind === 'manual' && jb.refreshed === true && typeof s.taken_at === 'number'
      && Array.isArray(jb.history) && typeof jb.weekly_due_at === 'number' && typeof jb.server_time === 'number',
      T('스냅샷이 하나도 없을 때 GET → 그 자리에서 manual 하나 만들어 200 { snapshot(v1), history, weekly_due_at, server_time }'));
    const rows = raw.snapshotRows();
    ok(rows.length === 1 && rows[0].kind === 'manual' && rows[0].taken_at === s.taken_at, T('만든 스냅샷이 admin_snapshot에 kind=manual 한 행으로 저장된다'));
    const st = s.stores || {};
    const expStores = { active: 7, verified: 5, unverified: 2, trashed: 1, new7: 1, new30: 2, with_backup: 4, with_sigs: 1, backup_fresh: 2, backup_stale: 1, backup_old: 1, no_backup: 3 };
    const got = {}; for (const k of Object.keys(expStores)) got[k] = st[k];
    ok(JSON.stringify(got) === JSON.stringify(expStores), T('stores 숫자가 심은 자료와 일치(진단 id 제외·휴지통/미확인 분류·인수 전 백업 제외·서명 조각은 머리 세대만) — ' + JSON.stringify(got)));
    ok(st.backup_fresh + st.backup_stale + st.backup_old + st.no_backup === st.active, T('백업 신선도 네 값의 합 = active'));
    ok(JSON.stringify(st.by_region) === JSON.stringify([{ name: '서울특별시 광진구', count: 3 }, { name: '서울특별시 성동구', count: 2 }, { name: '부산광역시 중구', count: 1 }]),
      T('by_region: active 가게의 관할 상위(많은 순, 휴지통·진단 제외, 관할 없음 제외) — ' + JSON.stringify(st.by_region)));
    const stale = s.stale || [];
    ok(stale.map(x => x.id).join(',') === [A(3), A(2), A(6), A(5)].join(',') && stale[0].last_backup_at === now - 40 * DAY && stale[2].last_backup_at === null
      && stale.every(x => Object.keys(x).sort().join(',') === 'id,last_backup_at,name') && stale[0].name === '대시가게3',
      T('stale: 8일 넘게 멈춘 백업(오래된 순) 뒤에 등록 8일 넘은 백업 없음 가게 — 관리번호·상호·마지막 시각만'));
    const ro = s.rosters || {};
    ok(JSON.stringify(ro.d7) === JSON.stringify({ submitted: 4, approved: 1, rejected: 1, expired: 0, pending: 2, headcount: 20, amount: 180000 }),
      T('rosters.d7(접수 시각 기준 7일, 진단 가게 제외) — ' + JSON.stringify(ro.d7)));
    ok(JSON.stringify(ro.d30) === JSON.stringify({ submitted: 7, approved: 3, rejected: 1, expired: 1, pending: 2, headcount: 28, amount: 252000 }),
      T('rosters.d30(30일 넘은 건 제외) — ' + JSON.stringify(ro.d30)));
    ok(ro.pending_now === 2 && ro.pending_over48h === 1, T('대기 중 2건, 그중 48시간 초과 1건(진단 가게 대기는 제외)'));
    ok(ro.approve_median_h === 5, T('지난 30일 승인 건 접수→승인 중앙값 = 5시간(2·5·10, 40일 전 승인은 제외) — ' + ro.approve_median_h));
    ok(ro.institutions30 === 2 && ro.departments30 === 3, T('지난 30일 기관 2곳·부서 3곳(개수만)'));
    r = await callH(store, env, 'GET', '/api/admin/stats', undefined, ADMH);
    const stats = await jsonOf(r);
    const { feedback: _fb, ...statsNoFb } = stats;
    ok(r.status === 200 && JSON.stringify(s.totals) === JSON.stringify(statsNoFb) && s.totals.pending === 3 && s.totals.restaurants.current === 8,
      T('totals = /api/admin/stats의 누적 값 그대로(의견 본문 목록만 뺌) — ' + JSON.stringify(s.totals)));
    ok(Object.keys(stats).sort().join(',') === 'amount_total,departments_total,feedback,institutions_total,members_total,pending,restaurants,sends',
      T('기존 /api/admin/stats 응답 모양은 그대로'));
    const ag = s.agency || {};
    ok(JSON.stringify(ag) === JSON.stringify({ tokens_active: 3, domains_active: 2, otp_today: 5, otp_7d: 16, otp_max_day_7d: 9, otp_month: otpMonthExp, otp_budget: 80 }),
      T('agency: 살아 있는 토큰 3·도메인 2(이름 없이), 인증 메일 오늘 5·7일 16·하루 최대 9·이번 달·예산 80 — ' + JSON.stringify(ag)));
    const sg = s.storage || {};
    const segChars = (f) => segs.filter(f).reduce((a, x) => a + segBlob(x[3]).length, 0);
    const expRows = { registry: 9, summaries: 9, blobs: 9, backups: 7, backup_segs: 4, sig_segs: 2, archives: 0, tokens: 4, consent: 1, feedback: 2, snapshots: 0 };
    ok(JSON.stringify(sg.rows) === JSON.stringify(expRows), T('storage.rows 표별 행 수 — ' + JSON.stringify(sg.rows)));
    ok(sg.backup_chars === headBlob.length * 7 + segChars(x => x[2] < 500) && sg.sig_chars === segChars(x => x[2] >= 500),
      T('storage.backup_chars(머리+장부 조각)·sig_chars(500~999 조각) 글자 수'));
    ok(sg.db_bytes === null && sg.db_limit_bytes === 500000000, T('db_bytes: 이 store는 크기를 모르니 null(0이 아니다), 한도 500,000,000'));
    ok(JSON.stringify(s.feedback) === JSON.stringify({ d7: 1, total: 2 }) && s.admin_actions30 === 1 && s.diag_rows === 1,
      T('feedback 7일 1·전체 2, 운영자 조치 30일 1, 진단 행 1'));
    const whole = JSON.stringify(jb) + '\n' + rows.map(x => x.data).join('\n');
    const leaks = leakFree(whole);
    ok(leaks.length === 0, T('응답 JSON·저장된 data 어디에도 직원명·이메일·이메일 해시·토큰·공개키·연락처·의견 본문·기관명·부서명·도메인·백업 본문·진단 가게 상호가 없다' + (leaks.length ? ' — 샌 것: ' + leaks.join(', ') : '')));
    ok(jb.history.length === 1 && jb.history[0].kind === 'manual' && jb.history[0].stores_active === 7 && jb.history[0].submitted7 === 4
      && jb.history[0].headcount7 === 20 && jb.history[0].amount7 === 180000 && jb.history[0].otp_7d === 16 && jb.history[0].with_sigs === 1
      && jb.history[0].stores_verified === 5 && jb.history[0].with_backup === 4 && jb.history[0].db_bytes === null
      && Object.keys(jb.history[0]).sort().join(',') === 'amount7,db_bytes,headcount7,kind,otp_7d,stores_active,stores_verified,submitted7,taken_at,with_backup,with_sigs',
      T('history: weekly가 없고 가장 최근이 manual이면 그 한 항목(계약 필드 11개)'));

    // ── 2차(구역 S2, 계약 A.1·A.2): 가게별 주간 자료 per_store + 응답 store_series ──
    const canon = (o) => (o && typeof o === 'object' ? JSON.stringify(Object.keys(o).sort().reduce((a, k) => (a[k] = o[k], a), {})) : String(o));
    const segLen = (n) => segBlob(n).length;
    const expPer = [
      [1, now - 1 * DAY, segLen(10), segLen(20), 1, 1, 0],  // 머리 세대 genA: 장부 0번·서명 500번, 2일 전 승인 1건
      [2, now - 10 * DAY, segLen(30), 0, 1, 0, 0],          // 3일 전 거절 1건(20일 전 승인은 7일 밖)
      [3, now - 40 * DAY, 0, 0, 1, 0, 1],                   // 머리만(gen 없음) → 크기 0, 1시간 전 대기 1건
      [4, null, 0, 0, 0, 0, 0],                             // 백업 없음 → null·0
      [5, null, 0, 0, 1, 0, 1],                             // 50시간 전 대기(7일 안), 40일 전 승인은 원자료 밖
      [6, null, 0, 0, 0, 0, 0],                             // 인수 전 옛 머리·옛 조각(genF 60자)은 제외
      [7, now - 5 * DAY, segLen(40), 0, 0, 0, 0]            // 머리 세대 genC만 — 다른 세대(genOLD 서명 50자)는 제외
    ].map(([n, lb, lc, sc, sub7, appr7, pending]) => ({ id: A(n), name: '대시가게' + n, district: dist[n], registered_at: now - regAt[n] * DAY, verified: ver[n],
      last_backup_at: lb, ledger_chars: lc, sig_chars: sc, sub7, appr7, pending }));
    const per = Array.isArray(s.per_store) ? s.per_store : null;
    ok(per && per.length === 7 && per.map(x => x.id).join(',') === expPer.map(x => x.id).join(','),
      T('per_store: active·진단 아님 가게 7곳만(휴지통·진단 제외), 관리번호 오름차순 — ' + (per ? per.map(x => x.id).join(',') : String(per))));
    for (const e of expPer) {
      const g = per && per.find(x => x.id === e.id);
      ok(g && canon(g) === canon(e), T('per_store ' + e.id + ' 값이 심은 자료와 일치 — ' + canon(g)));
    }
    const PER_KEYS = 'appr7,district,id,last_backup_at,ledger_chars,name,pending,registered_at,sig_chars,sub7,verified';
    ok(per && per.every(x => Object.keys(x).sort().join(',') === PER_KEYS) && !('per_store_more' in s),
      T('per_store 항목 키는 계약 11개뿐(인원·금액 키 없음), 300곳 이하면 per_store_more 없음'));
    ok(per && !/member|headcount|amount|count"/i.test(JSON.stringify(per)), T('per_store 어디에도 인원·금액 키가 없다'));
    const ss = jb.store_series || null;
    ok(ss && Array.isArray(ss.points) && ss.points.length === 1 && ss.points[0].taken_at === s.taken_at && ss.points[0].kind === 'manual'
      && Object.keys(ss.points[0]).sort().join(',') === 'kind,taken_at',
      T('store_series.points: weekly가 없고 가장 최근이 manual이면 그 한 점 {taken_at, kind}'));
    const ssStores = (ss && ss.stores) || [];
    ok(ssStores.length === 7 && ssStores.map(x => x.id).join(',') === expPer.map(x => x.id).join(',')
      && ssStores.every(x => Object.keys(x).sort().join(',') === 'district,id,name,registered_at,s,verified'),
      T('store_series.stores = 가장 최근 스냅샷의 per_store 가게(같은 순서), 항목 키 {id,name,district,registered_at,verified,s}'));
    const sOf = (e) => ({ backup_at: e.last_backup_at, ledger_chars: e.ledger_chars, sig_chars: e.sig_chars, sub7: e.sub7, appr7: e.appr7, pending: e.pending });
    ok(ssStores.length === 7 && ssStores.every((x, i) => Array.isArray(x.s) && x.s.length === 1 && canon(x.s[0]) === canon(sOf(expPer[i]))
      && x.name === expPer[i].name && x.district === expPer[i].district && x.registered_at === expPer[i].registered_at && x.verified === expPer[i].verified),
      T('store_series.stores[].s = 점마다 {backup_at, ledger_chars, sig_chars, sub7, appr7, pending}(점 1개)'));
    const perLeaks = leakFree(JSON.stringify(s.per_store || null) + JSON.stringify(ss));
    ok(perLeaks.length === 0, T('per_store·store_series에 직원명·이메일·해시·토큰·공개키·기관/부서 이름·백업 본문이 없다' + (perLeaks.length ? ' — ' + perLeaks.join(', ') : '')));
  });

  await section('debounce-manual', async () => {
    const t0 = first && first.snapshot && first.snapshot.taken_at;
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    jb = await jsonOf(r);
    ok(r.status === 200 && jb.refreshed === false && jb.snapshot.taken_at === t0 && raw.snapshotRows().length === 1, T('두 번째 GET은 새로 만들지 않고 저장된 것을 준다'));
    r = await callH(store, env, 'POST', '/api/admin/dashboard/refresh', undefined, ADMH);
    jb = await jsonOf(r);
    ok(r.status === 200 && jb.refreshed === false && jb.snapshot.taken_at === t0 && raw.snapshotRows().length === 1, T('30초 안의 [지금 갱신]은 새로 만들지 않고 방금 것을 준다(연타 방지)'));
    const realNow = Date.now;
    let t1 = null;
    try {
      Date.now = () => realNow() + 31 * 1000;
      r = await callH(store, env, 'POST', '/api/admin/dashboard/refresh', undefined, ADMH);
      jb = await jsonOf(r);
      t1 = jb.snapshot && jb.snapshot.taken_at;
    } finally { Date.now = realNow; }
    const rows = raw.snapshotRows();
    ok(r.status === 200 && jb.refreshed === true && t1 > t0 && rows.length === 1 && rows[0].taken_at === t1 && rows[0].kind === 'manual',
      T('31초 뒤 [지금 갱신] → 새 manual을 만들고 예전 manual은 지운다(manual은 가장 최근 한 건만)'));
    ok(jb.snapshot.storage.rows.snapshots === 1, T('새 스냅샷의 rows.snapshots는 만들기 직전 행 수(1)'));
  });

  await section('weekly', async () => {
    const W0 = now - 20 * DAY;
    let x = await maybeWeeklySnapshot(store, env, W0);
    ok(x && x.created === true, T('weekly가 하나도 없으면 일일 회차에서 하나 만든다'));
    x = await maybeWeeklySnapshot(store, env, W0 + 6 * DAY + 19 * H);
    ok(x && x.created === false, T('가장 최근 weekly가 6일 19시간 전이면 만들지 않는다'));
    x = await maybeWeeklySnapshot(store, env, W0 + 6 * DAY + 21 * H);
    ok(x && x.created === true, T('6일 21시간 전이면(6일 20시간 초과) 하나 더 만든다'));
    const W1 = W0 + 6 * DAY + 21 * H;
    const weeklies = raw.snapshotRows().filter(y => y.kind === 'weekly').map(y => y.taken_at).sort((a, b) => a - b);
    ok(weeklies.join(',') === [W0, W1].join(','), T('weekly 두 행(만든 시각 = 회차 시각)'));
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    jb = await jsonOf(r);
    const h = jb.history || [];
    ok(r.status === 200 && h.length === 3 && h[0].taken_at === W0 && h[1].taken_at === W1 && h[2].kind === 'manual' && h[0].kind === 'weekly'
      && jb.snapshot.kind === 'manual', T('history = weekly 오래된 순 + (가장 최근이 manual이면) 그 manual을 마지막에'));
    const due = jb.weekly_due_at, dd = new Date(due);
    ok(due > W1 + 6 * DAY + 20 * H && due <= W1 + 7 * DAY + 20 * H && dd.getUTCHours() === 18 && dd.getUTCMinutes() === 17,
      T('weekly_due_at = 마지막 weekly + 6일 20시간 뒤 첫 일일 회차(UTC 18:17) — ' + dd.toISOString()));
    // 2년 정리 + 52개 상한
    const tmpl = raw.snapshotRows().find(y => y.kind === 'weekly').data;
    const PR = W1 + DAY; // 정리 회차 시각 — 2년은 이 시각 기준
    await store.snapshotSave({ taken_at: PR - 731 * DAY, kind: 'weekly', data: tmpl });
    await store.snapshotSave({ taken_at: PR - 729 * DAY, kind: 'weekly', data: tmpl });
    x = await maybeWeeklySnapshot(store, env, PR);
    const ts = raw.snapshotRows().map(y => y.taken_at);
    ok(x && x.created === false && x.pruned === 1 && !ts.includes(PR - 731 * DAY) && ts.includes(PR - 729 * DAY), T('2년(730일) 지난 weekly는 일일 회차에서 지우고 729일 된 것은 남긴다'));
    for (let i = 0; i < 55; i++) await store.snapshotSave({ taken_at: now - (100 + i) * DAY, kind: 'weekly', data: tmpl });
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    jb = await jsonOf(r);
    const hw = (jb.history || []).filter(y => y.kind === 'weekly');
    ok(hw.length === 52 && hw[hw.length - 1].taken_at === W1 && hw.every((y, i) => i === 0 || y.taken_at > hw[i - 1].taken_at) && jb.history.length === 53,
      T('history의 weekly는 최근 52개를 오래된 순으로(+ manual 1)'));
    // 깨진 data 행은 history에서 건너뛴다(응답은 200)
    await store.snapshotSave({ taken_at: W1 - DAY, kind: 'weekly', data: '{not json' });
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    ok(r.status === 200, T('깨진 data 행이 섞여도 GET 200'));
  });

  // 2차(계약 A.2): store_series — 점 = 최근 weekly 최대 26개(오래된 순, 깨진 행 건너뜀) + (가장 최근이 manual이면) 꼬리,
  // 그 시점 스냅샷에 가게가 없으면 null, per_store가 없는 옛 스냅샷은 그 점이 전부 null.
  await section('store-series', async () => {
    const parse = (d) => { try { const o = JSON.parse(d); return o && typeof o === 'object' ? o : null; } catch (_) { return null; } };
    const tmplRow = raw.snapshotRows().find(y => y.kind === 'weekly' && parse(y.data));
    const tmplObj = parse(tmplRow.data);
    const OLD = now - 2 * DAY, NOA1 = now - 1 * DAY;
    const oldObj = { ...tmplObj }; delete oldObj.per_store;
    await store.snapshotSave({ taken_at: OLD, kind: 'weekly', data: JSON.stringify(oldObj) });
    await store.snapshotSave({ taken_at: NOA1, kind: 'weekly', data: JSON.stringify({ ...tmplObj, per_store: tmplObj.per_store.filter(x => x.id !== A(1)) }) });
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    jb = await jsonOf(r);
    const ss = jb.store_series || {}, pts = ss.points || [], sts = ss.stores || [];
    const all = raw.snapshotRows();
    const expW = all.filter(y => y.kind === 'weekly' && parse(y.data)).map(y => y.taken_at).sort((a, b) => b - a).slice(0, 26).reverse();
    const man = all.filter(y => y.kind === 'manual');
    ok(r.status === 200 && pts.length === 27 && pts.slice(0, 26).map(p => p.taken_at).join(',') === expW.join(',') && pts.slice(0, 26).every(p => p.kind === 'weekly')
      && man.length === 1 && pts[26].kind === 'manual' && pts[26].taken_at === man[0].taken_at && jb.snapshot.taken_at === man[0].taken_at,
      T('store_series.points = 최근 weekly 26개(오래된 순, 깨진 행 제외 — weekly가 26개를 넘어도 26개 상한) + manual 꼬리 — ' + pts.length + '점'));
    const broken = all.find(y => y.data === '{not json');
    ok(broken && !pts.some(p => p.taken_at === broken.taken_at), T('깨진 data 행은 점이 되지 않는다'));
    ok(sts.length === 7 && sts.map(x => x.id).join(',') === (jb.snapshot.per_store || []).map(x => x.id).join(',') && sts.every(x => Array.isArray(x.s) && x.s.length === pts.length),
      T('stores = 가장 최근 스냅샷의 per_store 가게, s는 points와 같은 길이'));
    const iOld = pts.findIndex(p => p.taken_at === OLD), iNo = pts.findIndex(p => p.taken_at === NOA1);
    ok(iOld >= 0 && sts.every(x => x.s[iOld] === null), T('per_store가 없는 옛 스냅샷의 점은 모든 가게가 null'));
    const st1 = sts.find(x => x.id === A(1)), st7 = sts.find(x => x.id === A(7));
    const t7 = tmplObj.per_store.find(x => x.id === A(7));
    ok(iNo >= 0 && st1 && st1.s[iNo] === null && st7 && st7.s[iNo] && st7.s[iNo].backup_at === t7.last_backup_at && st7.s[iNo].ledger_chars === t7.ledger_chars
      && Object.keys(st7.s[iNo]).sort().join(',') === 'appr7,backup_at,ledger_chars,pending,sig_chars,sub7',
      T('그 시점 스냅샷에 없는 가게는 그 점이 null, 있는 가게는 그 시점 값'));
    const latestPer = jb.snapshot.per_store || [];
    ok(sts.every((x, i) => { const e = latestPer[i], v = x.s[pts.length - 1]; return v && v.backup_at === e.last_backup_at && v.sig_chars === e.sig_chars && v.pending === e.pending && v.sub7 === e.sub7; }),
      T('마지막 점(manual) 값 = 가장 최근 스냅샷의 per_store'));
    // 가장 최근이 weekly면 manual 꼬리가 없다
    const WL = man[0].taken_at + 29 * 1000;
    await store.snapshotSave({ taken_at: WL, kind: 'weekly', data: JSON.stringify({ ...tmplObj, taken_at: WL, kind: 'weekly' }) });
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    jb = await jsonOf(r);
    const pts2 = (jb.store_series && jb.store_series.points) || [];
    ok(r.status === 200 && jb.snapshot.kind === 'weekly' && pts2.length === 26 && pts2.every(p => p.kind === 'weekly') && pts2[25].taken_at === WL
      && jb.store_series.stores.every(x => x.s.length === 26),
      T('가장 최근 스냅샷이 weekly면 points는 weekly 26개뿐(manual 꼬리 없음)'));
  });

  await section('not-ready', async () => {
    const restore = raw.dropSnapshotTable();
    try {
      for (const [m, p] of [['GET', '/api/admin/dashboard'], ['POST', '/api/admin/dashboard/refresh']]) {
        r = await callH(store, env, m, p, undefined, ADMH);
        ok(r.status === 503 && (await jsonOf(r)).error === 'dashboard_not_ready', T('표가 없으면(마이그레이션 전) ' + m + ' ' + p + ' → 503 dashboard_not_ready'));
      }
      r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, { 'X-Admin-Token': 'nope' });
      ok(r.status === 401, T('표가 없어도 틀린 토큰은 401(인증이 먼저)'));
      r = await callH(store, env, 'GET', '/api/admin/stats', undefined, ADMH);
      const r2 = await callH(store, env, 'GET', '/api/admin/registry', undefined, ADMH);
      const r3 = await callH(store, env, 'GET', '/api/admin/actions', undefined, ADMH);
      const r4 = await callH(store, env, 'GET', '/api/registered?ids=' + encodeURIComponent(A(1)), undefined, {});
      const r5 = await callH(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시'), undefined, {});
      ok([r, r2, r3, r4, r5].every(x => x.status === 200), T('표가 없어도 다른 API(admin/stats·registry·actions·registered·registered-list)는 200'));
      const x = await maybeWeeklySnapshot(store, env, Date.now());
      ok(x && x.skipped === 'not_ready', T('표가 없으면 주간 스냅샷은 조용히 건너뜀({ skipped:"not_ready" }, 던지지 않음)'));
    } finally { restore(); }
    r = await callH(store, env, 'GET', '/api/admin/dashboard', undefined, ADMH);
    ok(r.status === 200, T('표가 돌아오면 다시 200'));
  });

  await section('cors-ratelimit', async () => {
    const envC = { ...env, ALLOW_ORIGIN: 'https://agency.bapjangbu.com,https://app.bapjangbu.com' };
    const pre = await handle(new Request('http://localhost/api/admin/dashboard/refresh', { method: 'OPTIONS', headers: { Origin: 'https://app.bapjangbu.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-admin-token' } }), envC, store);
    ok(pre.status === 204 && pre.headers.get('Access-Control-Allow-Origin') === 'https://app.bapjangbu.com' && /POST/.test(pre.headers.get('Access-Control-Allow-Methods') || '')
      && /X-Admin-Token/i.test(pre.headers.get('Access-Control-Allow-Headers') || ''), T('CORS 사전 요청(app.bapjangbu.com, POST, X-Admin-Token) 허용'));
    const g = await handle(new Request('http://localhost/api/admin/dashboard', { method: 'GET', headers: { Origin: 'https://app.bapjangbu.com', ...ADMH } }), envC, store);
    ok(g.status === 200 && g.headers.get('Access-Control-Allow-Origin') === 'https://app.bapjangbu.com' && g.headers.get('Cache-Control') === 'no-store' && g.headers.get('X-Content-Type-Options') === 'nosniff',
      T('GET 응답에 CORS(출처 그대로)·보안 머리(no-store·nosniff)'));
    const ip = label === '메모리' ? '203.0.113.201' : '203.0.113.202';
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await handle(new Request('http://localhost/api/admin/dashboard', { method: 'GET', headers: { 'CF-Connecting-IP': ip, 'X-Admin-Token': 'guess' + i } }), env, store)).status);
    ok(codes.slice(0, 10).every(c => c === 401) && codes[10] === 429, T('토큰 추측은 운영자 한도(IP당 분당 10회)에 걸린다 — 11번째 429'));
  });

  if (D1raw) {
    await section('d1-size-after', async () => {
      // 실제 D1은 결과 meta.size_after에 DB 크기를 싣는다 — 어댑터 결과에 값을 얹어 그 값이 db_bytes로 가는지 본다.
      const sized = { prepare: (sql) => D1raw.prepare(sql), batch: async (stmts) => (await D1raw.batch(stmts)).map(x => ({ ...x, meta: { ...(x.meta || {}), size_after: 1234567 } })) };
      const st2 = makeD1Store(sized);
      const realNow = Date.now;
      try {
        Date.now = () => realNow() + 120 * 1000;
        r = await callH(st2, env, 'POST', '/api/admin/dashboard/refresh', undefined, ADMH);
        jb = await jsonOf(r);
      } finally { Date.now = realNow; }
      ok(r.status === 200 && jb.snapshot.storage.db_bytes === 1234567 && jb.history[jb.history.length - 1].db_bytes === 1234567,
        T('D1 결과 meta.size_after가 있으면 storage.db_bytes·history.db_bytes가 그 값'));
    });
  }
}

// 스냅샷 계산 단위 검사(store 무관): 중앙값 짝수·없음, 다음 회차 추정.
function adminDashUnit() {
  const T = (m) => '[대시보드 단위] ' + m;
  const now = Date.parse('2026-11-29T10:00:00Z');
  const DAY_U = 864e5;
  const base = { registry: [], counters: {}, counts: {}, heads: {}, segs: {} };
  const mk = (durs) => buildAdminSnapshot({ ...base, summaries: durs.map(h => ({ status: 'APPROVED', created_at: now - 50 * 3600000, processed_at: now - 50 * 3600000 + h * 3600000, member_count: 1, total_amount: 1 })) }, { now, kind: 'manual', env: {} });
  ok(mk([1, 2]).rosters.approve_median_h === 1.5 && mk([1, 2, 4, 8]).rosters.approve_median_h === 3 && mk([0.04]).rosters.approve_median_h === 0, T('중앙값: 짝수 개는 가운데 둘의 평균, 소수 1자리'));
  const e = mk([]);
  ok(e.rosters.approve_median_h === null && e.storage.db_bytes === null && e.stale.length === 0 && e.stores.by_region.length === 0 && e.agency.otp_budget === 80,
    T('승인 건이 없으면 중앙값 null(0 아님), 크기 모름 null, 예산 기본 80'));
  ok(nextDailyRunAfter(Date.parse('2026-11-29T18:17:00Z')) === Date.parse('2026-11-30T18:17:00Z') && nextDailyRunAfter(Date.parse('2026-11-29T18:16:59Z')) === Date.parse('2026-11-29T18:17:00Z'),
    T('다음 일일 회차 추정: 그 시각보다 뒤인 첫 UTC 18:17'));
  // 2차(계약 A.1): per_store 300곳 상한 — 넘으면 등록 오래된 순 300곳(관리번호 오름차순으로 다시 정렬) + per_store_more. 휴지통·진단은 셈 밖.
  const regs = [];
  for (let i = 0; i < 302; i++) regs.push({ restaurant_id: 'R' + String(1000 - i).padStart(4, '0'), restaurant_name: 'n' + i, district: null, registered_at: now - (400 - i) * DAY_U, verified: 1, deregistered_at: null, last_backup_at: null, has_sigs: 0 });
  regs.push({ restaurant_id: 'R0001', restaurant_name: 't', district: null, registered_at: now - 999 * DAY_U, verified: 1, deregistered_at: now - DAY_U, last_backup_at: null, has_sigs: 0 });
  regs.push({ restaurant_id: '__diag_R', restaurant_name: 'd', district: null, registered_at: now - 999 * DAY_U, verified: 1, deregistered_at: null, last_backup_at: null, has_sigs: 0 });
  const big = buildAdminSnapshot({ ...base, registry: regs, summaries: [] }, { now, kind: 'manual', env: {} });
  const ids = (big.per_store || []).map(x => x.restaurant_id || x.id);
  ok(ids.length === 300 && big.per_store_more === 2 && ids[0] === 'R0701' && ids[299] === 'R1000' && !ids.includes('R0700') && !ids.includes('R0699')
    && !ids.includes('R0001') && !ids.includes('__diag_R') && ids.every((x, i) => i === 0 || x > ids[i - 1]),
    T('per_store 상한 300곳: 등록 오래된 순 300곳을 관리번호 오름차순으로, 넘친 2곳은 per_store_more=2(휴지통·진단은 셈 밖)'));
  const fit = buildAdminSnapshot({ ...base, registry: regs.slice(0, 300), summaries: [] }, { now, kind: 'manual', env: {} });
  ok(fit.per_store && fit.per_store.length === 300 && !('per_store_more' in fit), T('딱 300곳이면 per_store_more 없음'));
  // 원자료에 인원·금액이 있어도 per_store에는 건수만
  const withSums = buildAdminSnapshot({ ...base, registry: regs.slice(0, 1), summaries: [
    { restaurant_id: 'R1000', status: 'APPROVED', created_at: now - DAY_U, processed_at: now - DAY_U + 3600000, member_count: 4, total_amount: 36000 },
    { restaurant_id: 'R1000', status: 'PENDING', created_at: now - 8 * DAY_U, processed_at: null, member_count: 2, total_amount: 18000 }] }, { now, kind: 'manual', env: {} });
  const p0 = withSums.per_store && withSums.per_store[0];
  ok(p0 && p0.sub7 === 1 && p0.appr7 === 1 && p0.pending === 1 && !JSON.stringify(withSums.per_store).includes('36000') && !JSON.stringify(withSums.per_store).includes('"4"'),
    T('per_store: 7일 접수 1·승인 1, 8일 전 대기도 대기 1 — 인원·금액은 들어가지 않는다'));
}

// 표·cron(실제 scheduled 진입점, D1 store): 표가 없으면 조용히 건너뛰고 정리는 그대로, 스냅샷이 실패해도 정리는 그대로, 정상이면 weekly 생성.
async function adminDashCron(sq) {
  const T = (m) => '[대시보드 cron D1] ' + m;
  const DAY = 864e5;
  const db = sq.db;
  const countSnap = (kind) => { try { return db.prepare('SELECT COUNT(*) c FROM admin_snapshot WHERE kind=?').get(kind).c; } catch (_) { return -1; } };
  const seedOldFeedback = (id) => db.prepare('INSERT INTO feedback (id,role,message,contact,created_at) VALUES (?,?,?,?,?)').run(id, '기타', 'old', null, Date.now() - 200 * DAY);
  const hasFb = (id) => !!db.prepare('SELECT 1 c FROM feedback WHERE id=?').get(id);
  const runDaily = async () => {
    const logO = console.log, errO = console.error, errs = [], logs = [];
    console.log = (...a) => logs.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    console.error = (...a) => errs.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    try {
      const waits = [];
      await worker.scheduled({ scheduledTime: Date.parse('2026-11-16T18:17:00Z'), cron: '17 * * * *' }, { DB: sq.D1, OTP_DAILY_BUDGET: '80' }, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    } finally { console.log = logO; console.error = errO; }
    return { errs, logs };
  };
  // (a) 표 없음
  db.exec('ALTER TABLE admin_snapshot RENAME TO admin_snapshot_hidden');
  seedOldFeedback('cron-fb-a');
  let out;
  try { out = await runDaily(); } finally { db.exec('ALTER TABLE admin_snapshot_hidden RENAME TO admin_snapshot'); }
  ok(out.errs.length === 0 && !hasFb('cron-fb-a') && out.logs.some(l => /admin snapshot/.test(l) && /not_ready/.test(l)) && countSnap('weekly') === 0,
    T('표가 없으면 일일 회차가 오류 로그 없이 정리를 마치고 스냅샷만 조용히 건너뜀' + (out.errs.length ? ' — ' + out.errs.join(' | ') : '')));
  // (b) 스냅샷 원자료 조회가 실패(admin_action_log를 치움 — 일일 정리는 이 표를 쓰지 않는다. 2026-12부터 정리가 seen_*를 쓰므로 바꿨다)
  //     — 정리는 이미 끝났고, 실패는 error 로그 한 줄
  db.exec('ALTER TABLE admin_action_log RENAME TO admin_action_log_hidden');
  seedOldFeedback('cron-fb-b');
  try { out = await runDaily(); } finally { db.exec('ALTER TABLE admin_action_log_hidden RENAME TO admin_action_log'); }
  ok(!hasFb('cron-fb-b') && out.errs.length === 1 && /admin snapshot error/.test(out.errs[0]) && countSnap('weekly') === 0,
    T('스냅샷 만들기가 실패해도 정리(180일 의견 삭제)는 끝나 있고 실패는 error 로그 한 줄'));
  // (c) 정상 — weekly 하나 생성, 같은 날 다시 돌면 더 만들지 않음
  out = await runDaily();
  const c1 = countSnap('weekly');
  out = await runDaily();
  ok(out.errs.length === 0 && c1 === 1 && countSnap('weekly') === 1, T('정상이면 일일 회차가 weekly 하나를 만들고, 같은 날 다시 돌아도 더 만들지 않는다'));
  const row = db.prepare("SELECT data FROM admin_snapshot WHERE kind='weekly'").get();
  let s = null; try { s = JSON.parse(row.data); } catch (_) {}
  ok(s && s.v === 1 && s.kind === 'weekly' && s.agency.otp_budget === 80, T('cron이 만든 weekly 스냅샷 data = v1 JSON(kind weekly, env 예산 반영)'));
}

// beta.55 묶음과 같이 ① 메모리 store ② 실제 D1 store + node:sqlite 어댑터에 같은 시나리오를 돌린다(새 store 인스턴스).
// 새 단언은 전부 수정 전 코드(git HEAD의 worker.js·schema.sql·wrangler.toml)에서 실패하는지 확인했다.
// ══════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════
// beta.61 — 담당자 인증 90일 고정(AGENCY_TOKEN_TTL_MS) + POST /api/agency/logout(멱등)
// 메모리 store와 실제 D1 store(node:sqlite 어댑터)에 같은 시나리오를 돌린다(새 store 인스턴스).
// 시간 이동은 Date.now만 잠시 바꿔 흉내 낸다(레이트리밋은 CF-Connecting-IP가 없으면 대상 밖이라 영향 없음).
// 새 단언은 수정 전 코드(git HEAD의 worker.js)에서 실패하는지 확인했다.
// ══════════════════════════════════════════════════════════════════════════
async function beta61Suite(label, store) {
  const T = (m) => '[beta.61 ' + label + '] ' + m;
  const DAY = 24 * 60 * 60 * 1000;
  const TTL = 90 * DAY;
  const env = {
    ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '1',
    searchRestaurants: async (_env, region, q) => {
      const kw = String(q || '').trim();
      return [...publicCatalog].map(([restaurant_id, name]) => ({ restaurant_id, name, address: '서울 광진구', status: '영업/정상' }))
        .filter(x => !kw || x.name.includes(kw));
    }
  };
  const P = label === '메모리' ? 'B61M-' : 'B61D-';
  const E = label === '메모리' ? 'm' : 'd';
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const realNow = Date.now;
  const at = async (offsetMs, fn) => { Date.now = () => realNow() + offsetMs; try { return await fn(); } finally { Date.now = realNow; } };
  const login = async (email) => {
    const r1 = await call(store, env, 'POST', '/api/agency/request-otp', { email });
    const r2 = await call(store, env, 'POST', '/api/agency/verify-otp', { email, otp: (await jsonOf(r1)).dev_otp });
    return (await jsonOf(r2)).token || '';
  };
  const H = (t) => ({ 'X-Agency-Token': t });
  const KCQ = '/api/agency/keychecks?institution=' + encodeURIComponent('서울특별시 광진구') + '&department=' + encodeURIComponent('세무과');
  const kcs = (t) => callH(store, env, 'GET', KCQ, undefined, H(t));
  const logout = (headers) => handle(new Request('http://localhost/api/agency/logout', { method: 'POST', headers: headers || {} }), env, store);
  const rowOf = async (t) => store.getAgencyToken(await sha256hex(t));
  const section = async (name, fn) => { try { await fn(); } catch (e) { ok(false, T(name + ' 구역이 예외로 중단됨: ' + ((e && e.message) || e))); } };
  // 제출(REQUIRE_AGENCY_AUTH=1)도 같은 토큰 수명을 따르는지 — 토큰을 쓰는 세 길(제출·keycheck·keychecks) 중 둘을 본다.
  const RS = vid(P + 'SUB');
  const kp = await genKeyPair();
  const spki = b64(await subtle.exportKey('spki', kp.publicKey));
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RS, restaurant_name: '시험식당' + RS, public_key: spki });
  let sidN = 0;
  const submit = (t) => callH(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 광진구', department: '세무과', restaurant_id: RS, restaurant_name: '시험식당' + RS, year_month: '2026-11', total_amount: 10000, member_count: 1, batch_hash: 'h61-' + label + '-' + (++sidN), submission_id: 'b61-submit-' + E + '-' + sidN },
    blob: { restaurant_id: RS, ciphertext: { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' } }
  }, H(t));

  await section('수명', async () => {
    const before = realNow();
    const tA = await login('b61-a-' + E + '@gwangjin.go.kr');
    const after = realNow();
    ok(!!tA, T('수명: 인증번호 확인으로 토큰 발급'));
    const row0 = await rowOf(tA);
    ok(!!row0 && row0.expires_at >= before + TTL && row0.expires_at <= after + TTL, T('수명: 토큰 만료 = 인증한 때 + 90일'));
    let r = await at(89 * DAY, () => kcs(tA));
    ok(r.status === 200, T('수명: 89일 뒤에도 keychecks 200'));
    r = await at(89 * DAY, () => submit(tA));
    ok(r.status === 200 && !!(await jsonOf(r)).summary_id, T('수명: 89일 뒤에도 제출 200(REQUIRE_AGENCY_AUTH=1)'));
    const row1 = await rowOf(tA);
    ok(!!row1 && row1.expires_at === row0.expires_at, T('수명: 쓰는 동안 만료가 늘지 않음(인증한 때부터 고정)'));
    r = await at(TTL + 60 * 1000, () => kcs(tA));
    ok(r.status === 401 && (await jsonOf(r)).error === 'agency_auth_required', T('수명: 90일이 지나면 keychecks 401 agency_auth_required'));
    r = await at(TTL + 60 * 1000, () => submit(tA));
    ok(r.status === 401 && (await jsonOf(r)).error === 'agency_auth_required', T('수명: 90일이 지나면 제출 401'));
    r = await at(TTL + 60 * 1000, () => callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 광진구', department: '세무과', restaurant_id: RS, fingerprint: 'AAAA-BBBB' }, H(tA)));
    ok(r.status === 401, T('수명: 90일이 지나면 keycheck(기록) 401'));
    // 일일 정리(cron)는 만료된 토큰만 지운다 — 89일째 정리에서는 남고, 90일 넘어 정리하면 사라진다.
    let cr = await store.cleanupTTL(realNow() + 89 * DAY);
    ok(!!(await rowOf(tA)) && !!cr && (!Array.isArray(cr.errors) || cr.errors.length === 0), T('cron: 89일째 일일 정리는 살아 있는 90일 토큰을 지우지 않음'));
    cr = await store.cleanupTTL(realNow() + TTL + 60 * 1000);
    ok(!(await rowOf(tA)), T('cron: 90일이 지난 뒤의 일일 정리는 그 토큰을 지움'));
  });

  await section('로그아웃', async () => {
    const emB = 'b61-b-' + E + '@gwangjin.go.kr';
    const tB = await login(emB);
    const tB2 = await at(2 * 60 * 1000, () => login(emB)); // 같은 이메일, 다른 PC(재요청 60초 간격 뒤)
    const tC = await login('b61-c-' + E + '@korea.kr');    // 다른 담당자
    ok(!!tB && !!tB2 && !!tC && tB !== tB2, T('로그아웃: 토큰 셋 발급(같은 이메일 둘·다른 담당자 하나)'));
    let r = await logout(H(tB));
    const jb = await jsonOf(r);
    ok(r.status === 200 && jb.ok === true && Object.keys(jb).join(',') === 'ok', T('로그아웃: 200 {ok:true}'));
    ok(!(await rowOf(tB)), T('로그아웃: 그 토큰 행이 지워짐'));
    r = await kcs(tB);
    ok(r.status === 401, T('로그아웃: 그 토큰으로는 keychecks 401'));
    r = await submit(tB);
    ok(r.status === 401, T('로그아웃: 그 토큰으로는 제출 401'));
    r = await kcs(tB2);
    ok(r.status === 200 && !!(await rowOf(tB2)), T('로그아웃: 같은 이메일로 다른 PC에서 받은 토큰은 그대로(200)'));
    r = await kcs(tC);
    ok(r.status === 200 && !!(await rowOf(tC)), T('로그아웃: 다른 담당자의 토큰은 그대로(200)'));
    r = await logout(H(tB));
    ok(r.status === 200 && (await jsonOf(r)).ok === true, T('로그아웃 멱등: 이미 로그아웃한 토큰도 200 {ok:true}'));
    r = await logout();
    ok(r.status === 200 && (await jsonOf(r)).ok === true, T('로그아웃 멱등: 머리(X-Agency-Token)가 없어도 200 {ok:true}'));
    r = await logout(H('unknown-token-' + 'x'.repeat(30)));
    ok(r.status === 200 && (await jsonOf(r)).ok === true && !!(await rowOf(tC)), T('로그아웃 멱등: 모르는 토큰도 200, 남의 토큰 무변경'));
    r = await logout(H('y'.repeat(5000)));
    ok(r.status === 200 && (await jsonOf(r)).ok === true, T('로그아웃 멱등: 지나치게 긴 토큰도 200(저장소를 건드리지 않음)'));
    // 만료됐지만 아직 정리 전인 토큰: 로그아웃하면 200이고 행도 지워진다.
    const tE = await login('b61-e-' + E + '@seoul.go.kr');
    r = await at(TTL + 60 * 1000, () => logout(H(tE)));
    ok(r.status === 200 && (await jsonOf(r)).ok === true && !(await rowOf(tE)), T('로그아웃 멱등: 만료된 토큰도 200, 남은 행은 지움'));
    // 머리 모양: 보안 머리·CORS가 새 길에도 붙고, 미리 묻기(OPTIONS)가 통과한다.
    r = await logout(H(tC + 'z'));
    ok(r.headers.get('X-Content-Type-Options') === 'nosniff' && /no-store/.test(r.headers.get('Cache-Control') || '') && r.headers.get('Access-Control-Allow-Origin') === '*',
      T('로그아웃: 응답에 보안 머리(nosniff·no-store)와 CORS 머리'));
    r = await handle(new Request('http://localhost/api/agency/logout', { method: 'OPTIONS', headers: { Origin: 'https://agency.bapjangbu.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'X-Agency-Token' } }), env, store);
    ok(r.status === 204 && /\bPOST\b/.test(r.headers.get('Access-Control-Allow-Methods') || '') && /X-Agency-Token/i.test(r.headers.get('Access-Control-Allow-Headers') || ''),
      T('로그아웃: 미리 묻기(OPTIONS) 204 — POST·X-Agency-Token 허용'));
    r = await handle(new Request('http://localhost/api/agency/logout', { method: 'GET', headers: H(tC) }), env, store);
    ok(r.status !== 200 && !!(await rowOf(tC)), T('로그아웃: GET으로는 지우지 않음'));
    // 레이트리밋: 새 길도 전역 한도(IP당 분당 60회) 안에 있다.
    const ip = label === '메모리' ? '203.0.113.61' : '203.0.113.62';
    let last = null;
    for (let i = 0; i < 61; i++) last = await logout({ 'CF-Connecting-IP': ip });
    ok(last && last.status === 429 && (await jsonOf(last)).error === 'rate_limited', T('로그아웃: 같은 IP 분당 60회를 넘으면 429 rate_limited'));
  });
}

async function beta60Suite(label, store, tw, D1) {
  const T = (m) => '[beta.60 ' + label + '] ' + m;
  const ADMH = { 'X-Admin-Token': 'b60-admin-token' };
  const searchCatalog = async (_env, region, q) => {
    const kw = String(q || '').trim();
    return [...publicCatalog].map(([restaurant_id, name]) => ({ restaurant_id, name, address: '서울 광진구', status: '영업/정상' }))
      .filter(x => !kw || x.name.includes(kw));
  };
  const env = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '0', ADMIN_TOKEN: 'b60-admin-token', searchRestaurants: searchCatalog };
  const envDown = { ...env, searchRestaurants: async () => { throw new Error('공공API HTTP 503'); } };
  const P = label === '메모리' ? 'B60M-' : 'B60D-';
  const DAY = 24 * 60 * 60 * 1000;
  const mk = async () => { const kp = await genKeyPair(); return { kp, spki: b64(await subtle.exportKey('spki', kp.publicKey)) }; };
  const nameOf = (rid) => '시험식당' + rid;
  const reg = async (rid, k, extra = {}) => call(store, env, 'POST', '/api/register-key', { restaurant_id: rid, restaurant_name: nameOf(rid), public_key: k.spki, ...extra });
  const tok = (rid, k) => getAuthToken(store, env, rid, k.kp.privateKey);
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const noErr = (c) => !!c && Array.isArray(c.errors) && c.errors.length === 0;
  const post = (path, body, e = env) => call(store, e, 'POST', path, body);
  const dereg = async (rid, k) => post('/api/deregister', { restaurant_id: rid, auth_token: await tok(rid, k) });
  const seg = async (rid, k, gen, seg_no, blob = 'QQ==') => post('/api/ledger-backup/seg', { restaurant_id: rid, auth_token: await tok(rid, k), gen, seg_no, blob, blob_hash: 'h' + seg_no });
  const head = async (rid, k, extra) => post('/api/ledger-backup', { restaurant_id: rid, auth_token: await tok(rid, k), blob: 'aGVhZA==', blob_hash: 'hh', ...extra });
  const row = async (rid) => (await store.getPublicKey(rid)) || null;
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));
  const INST = '서울특별시 광진구', DEPT = '세무과';
  let r, jb, cr;
  // 구역마다 따로 — 한 구역이 예외로 멈춰도(예: 수정 전 코드에서 키가 바뀌어 복호화 실패) 다음 구역은 돈다.
  const section = async (name, fn) => { try { await fn(); } catch (e) { ok(false, T(name + ' 구역이 예외로 중단됨: ' + ((e && e.message) || e))); } };

  // ── S-4: 휴지통 정리 cron은 삭제 시점에도 '30일 넘게 해제된 상태'인 가게만 지운다 ──
  await section('S-4', async () => {
    const R4 = vid(P + 'PURGE'), R4b = vid(P + 'PURGE2');
    const k4 = await mk(), k4b = await mk();
    await reg(R4, k4); await reg(R4b, k4b);
    await post('/api/ledger-backup', { restaurant_id: R4, auth_token: await tok(R4, k4), blob: 'cHVyZ2U=', blob_hash: 'hp' });
    await dereg(R4, k4); await dereg(R4b, k4b);
    tw.setDeregAt(R4, Date.now() - (31 * DAY)); tw.setDeregAt(R4b, Date.now() - (31 * DAY));
    tw.onAfterDeregSelect(() => tw.reactivateRaw(R4)); // 대상 조회 직후·삭제 직전에 사장님이 되살렸다
    cr = await store.cleanupTTL(Date.now());
    const r4row = await row(R4);
    ok(noErr(cr) && !!r4row && r4row.deregistered_at == null && tw.hasHead(R4), T('S-4: 조회 뒤·삭제 전에 되살아난 가게는 cron이 키·백업을 지우지 않음'));
    ok(!(await row(R4b)) && cr.purgedDeregistered === 1, T('S-4: 그대로 해제 상태인 가게는 같은 cron이 지움(지운 건수 1)'));

  });
  // ── S-6: 키 교체·인수 때 그 가게의 미사용 챌린지가 무효가 된다 ──
  await section('S-6', async () => {
    const R6 = vid(P + 'ROT');
    const k6 = await mk(), k6b = await mk();
    await reg(R6, k6);
    const t6a = await tok(R6, k6), t6b = await tok(R6, k6); // 옛 키로 토큰 두 개를 미리 받아 둔다
    r = await post('/api/register-key', { restaurant_id: R6, restaurant_name: nameOf(R6), public_key: k6b.spki, auth_token: t6a });
    ok(r.status === 200, T('S-6: 소유 증명으로 키 교체 200'));
    ok(tw.openChallenges(R6) === 0, T('S-6: 키 교체와 함께 그 가게의 미사용 챌린지가 지워짐'));
    r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + R6 + '&auth_token=' + encodeURIComponent(t6b || ''));
    ok(r.status === 401, T('S-6: 교체 전에 옛 키로 받아 둔 두 번째 토큰은 401'));
    const R6t = vid(P + 'ROTT');
    const k6t = await mk(), k6n = await mk();
    await reg(R6t, k6t);
    await dereg(R6t, k6t);
    const tOld = await tok(R6t, k6t); // 휴지통 상태에서도 챌린지는 나온다(30일 복구 경로)
    r = await reg(R6t, k6n);
    ok(r.status === 200, T('S-6: 다른 열쇠 인수 200'));
    r = await post('/api/deregister', { restaurant_id: R6t, auth_token: tOld });
    const r6trow = await row(R6t);
    ok(r.status === 401 && !!r6trow && r6trow.deregistered_at == null && r6trow.public_key === k6n.spki, T('S-6: 인수 전에 옛 키로 받아 둔 토큰으로 새 주인 가게를 해제할 수 없음(401)'));
    const R6r = vid(P + 'ROTR');
    const k6r = await mk(), k6x = await mk();
    await reg(R6r, k6r);
    const tRace = await tok(R6r, k6r);
    tw.setPublicKeyRaw(R6r, k6x.spki); // 발급과 키 교체가 엇갈린 경우(챌린지 행이 지워지기 전에 키가 바뀜)
    r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + R6r + '&auth_token=' + encodeURIComponent(tRace || ''));
    ok(r.status === 401, T('S-6: 토큰은 발급 당시 공개키에 묶임 — 키가 바뀐 뒤에는 401'));

  });
  // ── S-7: 늦게 도착한 인수는 그 사이 되살아난 가게를 덮어쓰지 못한다 ──
  await section('S-7', async () => {
    const R7 = vid(P + 'RACE');
    const k7 = await mk(), k7a = await mk(), k7c = await mk();
    await reg(R7, k7);
    await dereg(R7, k7);
    let release7; const gate7 = new Promise(res => { release7 = res; });
    const envGate = { ...env, searchRestaurants: async (...a) => { await gate7; return searchCatalog(...a); } };
    const pTake = post('/api/register-key', { restaurant_id: R7, restaurant_name: nameOf(R7), public_key: k7a.spki }, envGate);
    await sleep(30); // 인수 요청이 공공데이터 대조에서 기다리는 사이
    r = await reg(R7, k7, { auth_token: await tok(R7, k7) });
    ok(r.status === 200 && (await jsonOf(r)).reactivated === true, T('S-7: 그 사이 원래 주인이 같은 키로 되살림 200'));
    release7();
    r = await pTake;
    jb = await jsonOf(r);
    const r7row = await row(R7);
    ok(r.status === 409 && jb.error === 'takeover_conflict' && !!r7row && r7row.public_key === k7.spki && r7row.deregistered_at == null,
      T('S-7: 늦게 끝난 인수는 409 takeover_conflict, 키는 원래 주인 그대로'));
    await dereg(R7, k7);
    let releaseB; const gateB = new Promise(res => { releaseB = res; });
    const envGateB = { ...env, searchRestaurants: async (...a) => { await gateB; return searchCatalog(...a); } };
    const pA = post('/api/register-key', { restaurant_id: R7, restaurant_name: nameOf(R7), public_key: k7a.spki }, envGateB);
    const pC = post('/api/register-key', { restaurant_id: R7, restaurant_name: nameOf(R7), public_key: k7c.spki }, envGateB);
    await sleep(30); releaseB();
    const rs7 = await Promise.all([pA, pC]);
    const st7 = rs7.map(x => x.status).sort().join(',');
    const r7b = await row(R7);
    ok(st7 === '200,409' && !!r7b && (r7b.public_key === k7a.spki || r7b.public_key === k7c.spki), T('S-7: 두 인수가 겹치면 먼저 끝난 하나만 200, 나머지는 409(마지막 쓰기 승리 아님)'));

  });
  // ── S-8: 같은 공개키의 해제 가게 재활성은 소유 증명 필요(구버전 앱 호환: 예전 상태 그대로만) ──
  await section('S-8', async () => {
    const R8 = vid(P + 'REACT');
    const k8 = await mk();
    await reg(R8, k8, { district: '서울특별시 광진구' });
    await post('/api/contact', { restaurant_id: R8, auth_token: await tok(R8, k8), kakao_link: 'https://open.kakao.com/o/b60' });
    await dereg(R8, k8);
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: '남이바꾼상호', public_key: k8.spki });
    let r8 = await row(R8);
    ok(r.status === 401 && (await jsonOf(r)).error === 'auth_required' && r8.deregistered_at != null && r8.restaurant_name === nameOf(R8),
      T('S-8: 토큰 없이 공개키만으로 상호를 바꾸며 되살리기 401(상호·해제 상태 그대로)'));
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: nameOf(R8), public_key: k8.spki, auth_token: 'bm90LWEtdG9rZW4=' });
    ok(r.status === 401 && (await row(R8)).deregistered_at != null, T('S-8: 틀린 토큰을 실으면 호환 경로로 넘어가지 않고 401'));
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: '공공데이터에없는상호', public_key: k8.spki, auth_token: await tok(R8, k8) });
    ok(r.status === 400 && (await jsonOf(r)).error === 'store_not_found' && (await row(R8)).deregistered_at != null,
      T('S-8: 소유 증명이 있어도 상호를 바꾸면 실존 대조 — 공공데이터에 없으면 400 store_not_found'));
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: nameOf(R8), public_key: k8.spki });
    r8 = await row(R8);
    ok(r.status === 200 && (await jsonOf(r)).reactivated === true && r8.deregistered_at == null && r8.contact_kakao === 'https://open.kakao.com/o/b60',
      T('S-8(호환): beta.59 앱처럼 토큰 없이 같은 상호·같은 관할로 오면 예전 상태 그대로 되돌리기 200(연락처 보존)'));
    await dereg(R8, k8);
    seedStore(R8, '새상호식당');
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: '새상호식당', public_key: k8.spki, auth_token: await tok(R8, k8) });
    r8 = await row(R8);
    ok(r.status === 200 && (await jsonOf(r)).reactivated === true && r8.restaurant_name === '새상호식당' && Number(r8.verified) === 1,
      T('S-8: 소유 증명 + 공공데이터와 맞는 새 상호면 200(상호 갱신·verified=1)'));
    r = await callH(store, env, 'POST', '/api/admin/deregister', { restaurant_id: R8, confirm_id: R8, reason_code: 'squatting' }, ADMH);
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: '새상호식당', public_key: k8.spki });
    ok(r.status === 401 && (await row(R8)).deregistered_at != null, T('S-8: 운영자 휴지통 가게는 호환 경로도 없음 — 토큰 없으면 401'));
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: '새상호식당', public_key: k8.spki, auth_token: await tok(R8, k8) });
    ok(r.status === 200 && (await row(R8)).deregistered_at == null, T('S-8: 운영자 휴지통도 원래 열쇠의 소유 증명이면 되돌리기 200'));
    await dereg(R8, k8);
    r = await callRaw(store, { ...env, REACTIVATE_COMPAT: '0' }, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: '새상호식당', public_key: k8.spki });
    ok(r.status === 401 && (await row(R8)).deregistered_at != null, T('S-8: REACTIVATE_COMPAT="0"이면 토큰 없는 되돌리기는 모두 401'));
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R8, restaurant_name: '', public_key: k8.spki, auth_token: await tok(R8, k8) });
    r8 = await row(R8);
    ok(r.status === 200 && r8.deregistered_at == null && r8.restaurant_name === '새상호식당', T('S-8: 빈 상호로 되돌리면 상호를 바꾸지 않음(기존 상호 유지)'));

  });
  // ── S-5: 인수 시 옛 백업+옛 공개키를 보관 칸으로, 옛 열쇠 소유자는 30일 동안 읽기만 ──
  await section('S-5', async () => {
    const R5 = vid(P + 'ARC');
    const k5 = await mk(), k5n = await mk();
    await reg(R5, k5);
    await seg(R5, k5, 'arcgen-00001', 0, 'b2xkLXNlZy0w');
    await seg(R5, k5, 'arcgen-00001', 1, 'b2xkLXNlZy0x');
    await head(R5, k5, { blob: 'b2xkLWhlYWQ=', gen: 'arcgen-00001' });
    await dereg(R5, k5);
    r = await reg(R5, k5n);
    ok(r.status === 200 && tw.archiveCount(R5) === 1 && tw.archiveSegCount(R5) === 2 && !tw.hasHead(R5) && tw.segCount(R5) === 0,
      T('S-5: 다른 열쇠 인수 200 — 옛 머리·조각 2개가 보관 칸으로(산 표는 비움)'));
    // 새 주인의 업로드·삭제는 보관 칸에 닿지 않는다.
    await seg(R5, k5n, 'newgen-00001', 0, 'bmV3');
    r = await head(R5, k5n, { blob: 'bmV3LWhlYWQ=', gen: 'newgen-00001' });
    ok(r.status === 200 && tw.archiveSegCount(R5) === 2, T('S-5: 새 주인의 머리 업로드가 보관 칸 조각을 지우지 않음'));
    r = await post('/api/ledger-backup/delete', { restaurant_id: R5, auth_token: await tok(R5, k5n) });
    ok(r.status === 200 && tw.archiveCount(R5) === 1 && tw.archiveSegCount(R5) === 2, T('S-5: 새 주인의 서버 백업 삭제도 보관 칸에는 닿지 않음'));
    const arcTok = async (rid, k) => {
      const rr = await post('/api/ledger-archive/challenge', { restaurant_id: rid, public_key: k.spki });
      if (rr.status !== 200) return null;
      const { challenge_ct } = await jsonOf(rr);
      try { return decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, k.kp.privateKey, unb64(challenge_ct))); } catch (_) { return null; }
    };
    r = await post('/api/ledger-archive/challenge', { restaurant_id: R5, public_key: k5.spki });
    jb = await jsonOf(r);
    ok(r.status === 200 && typeof jb.challenge_ct === 'string' && jb.has_head === true && jb.keep_until > Date.now() + 29 * DAY && typeof jb.archived_at === 'number',
      T('S-5: 옛 공개키로 보관 칸 챌린지 200(challenge_ct·archived_at·keep_until≈해제+30일·has_head)'));
    const at1 = await arcTok(R5, k5);
    r = await post('/api/ledger-archive/get', { restaurant_id: R5, public_key: k5.spki, auth_token: at1 });
    jb = await jsonOf(r);
    ok(r.status === 200 && jb.blob === 'b2xkLWhlYWQ=' && jb.blob_hash === 'hh' && typeof jb.updated_at === 'number', T('S-5: 옛 개인키 소유 증명으로 옛 머리 get 200(/api/ledger-backup/get과 같은 모양)'));
    r = await post('/api/ledger-archive/get', { restaurant_id: R5, public_key: k5.spki, auth_token: at1 });
    ok(r.status === 401, T('S-5: 보관 칸 토큰도 1회용(재사용 401)'));
    r = await post('/api/ledger-archive/seg/list', { restaurant_id: R5, public_key: k5.spki, auth_token: await arcTok(R5, k5) });
    jb = await jsonOf(r);
    ok(r.status === 200 && (jb.segments || []).length === 2 && (jb.segments || []).every(x => x.gen === 'arcgen-00001' && typeof x.size === 'number' && !('blob' in x)),
      T('S-5: 보관 칸 seg/list 200(본문 없이 gen·seg_no·blob_hash·updated_at·size)'));
    r = await post('/api/ledger-archive/seg/get', { restaurant_id: R5, public_key: k5.spki, auth_token: await arcTok(R5, k5), gen: 'arcgen-00001', seg_nos: [1, 0] });
    jb = await jsonOf(r);
    ok(r.status === 200 && (jb.segments || []).map(x => x.seg_no + ':' + x.blob).join(',') === '0:b2xkLXNlZy0w,1:b2xkLXNlZy0x', T('S-5: 보관 칸 seg/get 200(번호 순)'));
    r = await post('/api/ledger-archive/seg/get', { restaurant_id: R5, public_key: k5.spki, auth_token: await arcTok(R5, k5), gen: 'arcgen-00001', seg_nos: [0, 1, 2, 3, 4, 5] });
    ok(r.status === 400, T('S-5: 보관 칸 seg/get도 한 번에 5개까지(6개 400)'));
    const at2 = await arcTok(R5, k5);
    r = await post('/api/ledger-backup/get', { restaurant_id: R5, auth_token: at2 });
    const r5b = await post('/api/deregister', { restaurant_id: R5, auth_token: at2 });
    ok(!!at2 && r.status === 401 && r5b.status === 401 && (await row(R5)).deregistered_at == null, T('S-5: 보관 칸 토큰은 일반 엔드포인트(백업 get·해제)에서 통하지 않음(401)'));
    for (const pth of ['/api/ledger-archive/delete', '/api/ledger-archive/seg', '/api/ledger-archive/put']) {
      r = await post(pth, { restaurant_id: R5, public_key: k5.spki, auth_token: await arcTok(R5, k5), gen: 'arcgen-00001', seg_no: 0, blob: 'eA==' });
      ok(r.status === 404, T('S-5: 쓰기·삭제 경로 없음 — ' + pth + ' 404'));
    }
    ok(tw.archiveCount(R5) === 1 && tw.archiveSegCount(R5) === 2, T('S-5: 어떤 호출로도 보관 칸이 바뀌지 않음'));
    r = await post('/api/ledger-archive/challenge', { restaurant_id: R5, public_key: k5n.spki });
    ok(r.status === 404, T('S-5: 새 주인 키로는 보관 칸이 없음(404)'));
    r = await post('/api/ledger-archive/challenge', { restaurant_id: R5 });
    ok(r.status === 400, T('S-5: public_key 없으면 400'));
    r = await post('/api/ledger-archive/get', { restaurant_id: R5, public_key: k5.spki });
    ok(r.status === 401, T('S-5: 토큰 없으면 401'));
    cr = await store.cleanupTTL(Date.now());
    ok(noErr(cr) && tw.archiveCount(R5) === 1, T('S-5: 30일 전에는 cron이 보관 칸을 남김'));
    cr = await store.cleanupTTL(Date.now() + 30 * DAY + 60 * 1000);
    ok(noErr(cr) && tw.archiveCount(R5) === 0 && tw.archiveSegCount(R5) === 0 && cr.archivesPurged >= 1, T('S-5: 옛 주인 해제 30일 뒤 cron이 보관 칸(머리·조각) 삭제'));
    r = await post('/api/ledger-archive/challenge', { restaurant_id: R5, public_key: k5.spki });
    ok(r.status === 404, T('S-5: 지운 뒤 보관 칸 챌린지 404'));
    // 백업이 하나도 없던 가게의 인수는 보관 칸 행을 만들지 않는다.
    const R5e = vid(P + 'ARCE');
    const k5e = await mk(), k5f = await mk();
    await reg(R5e, k5e); await dereg(R5e, k5e);
    r = await reg(R5e, k5f);
    ok(r.status === 200 && tw.archiveCount(R5e) === 0, T('S-5: 백업이 없던 가게의 인수는 보관 칸을 만들지 않음'));

  });
  // ── S-9: 같은 열쇠 두 세션의 동시 백업 — 마지막 머리의 조각이 사라지지 않는다 ──
  await section('S-9', async () => {
    const R9 = vid(P + 'CONC');
    const k9 = await mk();
    await reg(R9, k9);
    for (const g of ['sessA-00001', 'sessB-00001']) for (const n of [0, 1]) await seg(R9, k9, g, n);
    r = await head(R9, k9, { gen: 'sessA-00001' });
    const rB = await head(R9, k9, { gen: 'sessB-00001' });
    ok(r.status === 200 && rB.status === 200 && tw.headGen(R9) === 'sessB-00001' && tw.segGens(R9).includes('sessB-00001:2'),
      T('S-9: 두 세션이 번갈아 머리를 올려도 마지막 머리(B)의 조각 2개가 그대로'));
    ok(tw.segGens(R9).includes('sessA-00001:2'), T('S-9: 최근(15분 안)에 쓰인 다른 세대는 머리 교체가 지우지 않음'));
    tw.setSegsUpdatedAt(R9, 'sessA-00001', Date.now() - 20 * 60 * 1000);
    r = await head(R9, k9, { gen: 'sessB-00001' });
    ok(r.status === 200 && tw.segGens(R9) === 'sessB-00001:2', T('S-9: 15분 넘게 조용한 다른 세대는 머리 교체 때 지움'));
    await seg(R9, k9, 'sessC-00001', 0);
    r = await head(R9, k9, { gen: 'sessC-00001', seg_count: 2 });
    jb = await jsonOf(r);
    ok(r.status === 409 && jb.error === 'segments_missing' && tw.headGen(R9) === 'sessB-00001' && tw.segGens(R9).includes('sessB-00001:2'),
      T('S-9: seg_count만큼 조각이 없으면 409 segments_missing — 머리·기존 조각 그대로'));
    await seg(R9, k9, 'sessC-00001', 1);
    r = await head(R9, k9, { gen: 'sessC-00001', seg_count: 2 });
    ok(r.status === 200 && tw.headGen(R9) === 'sessC-00001', T('S-9: 조각이 모두 있으면 seg_count 머리 200'));
    let badSc = true;
    for (const bad of [{ seg_count: 2 }, { gen: 'sessC-00001', seg_count: 0 }, { gen: 'sessC-00001', seg_count: '2' }, { gen: 'sessC-00001', seg_count: 1001 }]) {
      const rr = await head(R9, k9, bad);
      if (!(rr.status === 400 && (await jsonOf(rr)).error === 'invalid_seg_count')) badSc = false;
    }
    ok(badSc, T('S-9: gen 없는 seg_count·0·문자열·1001은 400 invalid_seg_count'));

  });
  // ── S-10: 빈 상호 등록 거절 · 미확인/진단 가게의 작은 할당량 ──
  await section('S-10', async () => {
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: vid(P + 'NONAME'), restaurant_name: '', public_key: (await mk()).spki });
    const rBlank = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: vid(P + 'NONAME2'), restaurant_name: '   ', public_key: (await mk()).spki });
    ok(r.status === 400 && (await jsonOf(r)).error === 'store_name_required' && rBlank.status === 400 && !(await row(vid(P + 'NONAME'))),
      T('S-10: 빈 상호(공백뿐 포함) 최초 등록은 400 store_name_required'));
    const R10t = vid(P + 'NONAMET');
    const k10t = await mk();
    await reg(R10t, k10t); await dereg(R10t, k10t);
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: R10t, restaurant_name: '', public_key: (await mk()).spki });
    ok(r.status === 400 && (await jsonOf(r)).error === 'store_name_required' && (await row(R10t)).public_key === k10t.spki, T('S-10: 빈 상호로 다른 열쇠 인수도 400(키 그대로)'));
    const R10u = vid(P + 'UNV');
    const k10u = await mk();
    r = await callRaw(store, envDown, 'POST', '/api/register-key', { restaurant_id: R10u, restaurant_name: '미확인식당', public_key: k10u.spki });
    ok(r.status === 200 && Number((await row(R10u)).verified) === 0, T('S-10: 공공 API 장애 중 등록은 verified=0(가용성 우선 그대로)'));
    const big = 'x'.repeat(400000);
    for (let i = 0; i < 30; i++) await store.upsertLedgerSeg({ restaurant_id: R10u, gen: 'unvgen-00001', seg_no: i, blob: big, blob_hash: null, updated_at: Date.now() });
    r = await seg(R10u, k10u, 'unvgen-00001', 30, 'QQ==');
    jb = await jsonOf(r);
    ok(r.status === 400 && jb.error === 'backup_quota_exceeded' && jb.max_chars === 12000000, T('S-10: 미확인 가게는 조각 글자 합계 1,200만 자 초과 시 400 backup_quota_exceeded'));
    r = await seg(R10u, k10u, 'unvgen-00001', 0, 'QQ==');
    ok(r.status === 200, T('S-10: 한도 안에서 기존 조각을 작게 덮어쓰기는 200'));
    const R10r = vid(P + 'UNV2');
    const k10r = await mk();
    await callRaw(store, envDown, 'POST', '/api/register-key', { restaurant_id: R10r, restaurant_name: '미확인식당2', public_key: k10r.spki });
    for (let i = 0; i < 250; i++) await store.upsertLedgerSeg({ restaurant_id: R10r, gen: 'unvgen-00002', seg_no: i, blob: 'QQ==', blob_hash: null, updated_at: Date.now() });
    r = await seg(R10r, k10r, 'unvgen-00002', 250);
    jb = await jsonOf(r);
    ok(r.status === 400 && jb.error === 'too_many_segments' && jb.max === 250, T('S-10: 미확인 가게는 조각 250행 초과 시 400 too_many_segments(max 250)'));
    const R10v = vid(P + 'VER');
    const k10v = await mk();
    await reg(R10v, k10v);
    for (let i = 0; i < 30; i++) await store.upsertLedgerSeg({ restaurant_id: R10v, gen: 'vergen-00001', seg_no: i, blob: big, blob_hash: null, updated_at: Date.now() });
    r = await seg(R10v, k10v, 'vergen-00001', 30, 'QQ==');
    ok(Number((await row(R10v)).verified) === 1 && r.status === 200, T('S-10: 실존 확인 가게(verified=1)는 예전 한도 그대로(1,200만 자 넘어도 200)'));
    const RDg = '__diag_' + P + 'q';
    const kDg = await mk();
    await reg(RDg, kDg);
    const d0 = await seg(RDg, kDg, 'diaggen-0001', 0), d1 = await seg(RDg, kDg, 'diaggen-0001', 1), d2 = await seg(RDg, kDg, 'diaggen-0001', 2);
    ok(d0.status === 200 && d1.status === 200 && d2.status === 400 && (await jsonOf(d2)).max === 2, T('S-10: 진단용 id(__diag_)는 조각 2행까지'));
    r = await seg(RDg, kDg, 'diaggen-0001', 0, 'x'.repeat(20001));
    ok(r.status === 400 && (await jsonOf(r)).error === 'backup_quota_exceeded', T('S-10: 진단용 id는 조각 글자 합계 2만 자 초과 400'));
    r = await head(RDg, kDg, { blob: 'x'.repeat(20001) });
    const rDh = await head(RDg, kDg, { blob: 'aGk=' });
    ok(r.status === 400 && (await jsonOf(r)).error === 'backup_quota_exceeded' && rDh.status === 200, T('S-10: 진단용 id 머리는 2만 자까지(넘으면 400)'));

  });
  // ── S-11: 인증번호 하루 예산 — 발송 전 원자 예약, 확인된 실패만 환원, 저장소 오류면 보내지 않음 ──
  await section('S-11', async () => {
    const ymd = new Date();
    const budgetKey = 'otp_sent_' + ymd.getUTCFullYear() + '-' + String(ymd.getUTCMonth() + 1).padStart(2, '0') + '-' + String(ymd.getUTCDate()).padStart(2, '0');
    const envP = { ...env, AUTH_MODE: 'prod', RESEND_API_KEY: 'b60-resend', OTP_DAILY_BUDGET: '3' };
    const realFetch = globalThis.fetch;
    const resend = (status, rej) => { const calls = []; return { calls, fn: async (url, init) => { calls.push({ url }); await sleep(5); if (rej) throw new Error('network down'); return { ok: status >= 200 && status < 300, status }; } }; };
    tw.setCounter(budgetKey, 2);
    let st = resend(200);
    globalThis.fetch = st.fn;
    let rsO;
    try { rsO = await Promise.all([0, 1, 2, 3].map(i => post('/api/agency/request-otp', { email: 'b60-budget-' + i + '-' + label.length + '@gwangjin.go.kr' }, envP))); }
    finally { globalThis.fetch = realFetch; }
    const codesO = rsO.map(x => x.status).sort().join(',');
    ok(st.calls.length === 1 && codesO === '200,429,429,429' && tw.counter(budgetKey) === 3, T('S-11: 남은 예산 1통에 동시 4건 → 정확히 1통만 발송(나머지 429), 카운터 3'));
    tw.setCounter(budgetKey, 1);
    st = resend(500); globalThis.fetch = st.fn;
    try { r = await post('/api/agency/request-otp', { email: 'b60-fail-' + label.length + '@gwangjin.go.kr' }, envP); } finally { globalThis.fetch = realFetch; }
    ok(r.status === 500 && tw.counter(budgetKey) === 1, T('S-11: Resend가 HTTP 오류로 답하면(확실히 미발송) 예약을 되돌림'));
    st = resend(0, true); globalThis.fetch = st.fn;
    try { r = await post('/api/agency/request-otp', { email: 'b60-net-' + label.length + '@gwangjin.go.kr' }, envP); } finally { globalThis.fetch = realFetch; }
    ok(r.status === 500 && tw.counter(budgetKey) === 2, T('S-11: 네트워크 예외(발송 여부 불명)는 예약을 되돌리지 않음(보수적으로 셈)'));
    const restoreC = tw.failCounter();
    st = resend(200); globalThis.fetch = st.fn;
    try { r = await post('/api/agency/request-otp', { email: 'b60-store-' + label.length + '@gwangjin.go.kr' }, envP); } finally { globalThis.fetch = realFetch; if (typeof restoreC === 'function') restoreC(); }
    ok(!!restoreC && r.status === 500 && (await jsonOf(r)).error === 'email_send_failed' && st.calls.length === 0, T('S-11: 예산 저장소 오류면 보내지 않음(Resend 미호출, 500 email_send_failed)'));

  });
  // ── S-12: 다른 도메인이 지문 확인 기록을 덮어쓰지 못한다 ──
  await section('S-12', async () => {
    const agTok = async (email) => {
      const r1 = await post('/api/agency/request-otp', { email });
      const r2 = await post('/api/agency/verify-otp', { email, otp: (await jsonOf(r1)).dev_otp });
      return { 'X-Agency-Token': (await jsonOf(r2)).token };
    };
    const AGA = await agTok('kc60a-' + label.length + '@gwangjin.go.kr'), AGB = await agTok('kc60b-' + label.length + '@korea.kr'), AGC = await agTok('kc60c-' + label.length + '@seoul.go.kr');
    const R12 = vid(P + 'KC'), R12L = vid(P + 'KCL');
    const k12 = await mk(), k12b = await mk();
    await reg(R12, k12);
    const fpOf = async (spki) => { const h = hexOf(await subtle.digest('SHA-256', unb64(spki))).slice(0, 8).toUpperCase(); return h.slice(0, 4) + '-' + h.slice(4); };
    const kc = async (H, k, extra = {}) => callH(store, env, 'POST', '/api/agency/keycheck', { institution: INST, department: DEPT, restaurant_id: R12, fingerprint: await fpOf(k.spki), ...extra }, H);
    const kcList = async (H) => (((await jsonOf(await callH(store, env, 'GET', '/api/agency/keychecks?institution=' + encodeURIComponent(INST) + '&department=' + encodeURIComponent(DEPT), undefined, H))).keychecks) || []);
    r = await kc(AGA, k12);
    const rB12 = await kc(AGB, k12);
    ok(r.status === 200 && rB12.status === 200, T('S-12: 두 도메인이 같은 기관·부서·가게를 각각 확인 200'));
    ok((await kcList(AGA)).some(x => x.restaurant_id === R12) && (await kcList(AGB)).some(x => x.restaurant_id === R12),
      T('S-12: 다른 도메인의 확인이 원래 도메인의 기록을 덮어쓰지 않음(둘 다 자기 목록에 보임)'));
    await post('/api/register-key', { restaurant_id: R12, restaurant_name: nameOf(R12), public_key: k12b.spki, auth_token: await tok(R12, k12) });
    r = await kc(AGC, k12b);
    ok(r.status === 200, T('S-12: 이전 기록 비교(D-7)는 같은 도메인과만 — 처음 확인하는 도메인은 다른 도메인의 옛 지문 때문에 409가 나지 않음'));
    r = await kc(AGA, k12b);
    ok(r.status === 409 && (await jsonOf(r)).error === 'fingerprint_changed', T('S-12: 자기 도메인의 옛 지문과 다르면 여전히 409 fingerprint_changed'));
    tw.seedLegacyKeycheck({ institution: INST, department: DEPT, restaurant_id: R12L, fingerprint: 'AAAA-BBBB', checked_at: Date.now(), agency_domain: 'gwangjin.go.kr' });
    ok((await kcList(AGA)).some(x => x.restaurant_id === R12L) && !(await kcList(AGB)).some(x => x.restaurant_id === R12L),
      T('S-12: 옛 표의 같은 도메인 기록은 계속 인정(다른 도메인에는 안 보임)'));

  });
  // ── S-13: 승인·거절의 상태 변경과 암호문 삭제는 한 트랜잭션 · 이미 처리된 재시도도 남은 암호문을 지운다 ──
  await section('S-13', async () => {
    const R13 = vid(P + 'APP');
    const k13 = await mk();
    await reg(R13, k13);
    const sub13 = (sid) => post('/api/submit', { summary: { institution: INST, department: DEPT, restaurant_id: R13, restaurant_name: '시험', year_month: '2026-11', total_amount: 1, member_count: 1, batch_hash: 'h-' + sid, submission_id: sid }, blob: { restaurant_id: R13, ciphertext: { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' } } });
    const s13 = (await jsonOf(await sub13('b60-app-0001'))).summary_id;
    const restoreA = tw.failApproveBatch();
    const errLog = console.error; console.error = () => {};
    try { r = await post('/api/approve', { summary_id: s13, status: 'APPROVED', restaurant_id: R13, auth_token: await tok(R13, k13) }); }
    finally { console.error = errLog; if (typeof restoreA === 'function') restoreA(); }
    ok(!!restoreA && r.status === 500 && tw.summaryStatus(s13) === 'PENDING' && tw.hasBlob(s13), T('S-13: 삭제가 실패하면 상태 전이도 함께 취소(PENDING·암호문 그대로 — 재시도 가능)'));
    r = await post('/api/approve', { summary_id: s13, status: 'APPROVED', restaurant_id: R13, auth_token: await tok(R13, k13) });
    ok(r.status === 200 && tw.summaryStatus(s13) === 'APPROVED' && !tw.hasBlob(s13), T('S-13: 재시도는 200이고 암호문이 지워짐'));
    const s13b = (await jsonOf(await sub13('b60-app-0002'))).summary_id;
    await post('/api/approve', { summary_id: s13b, status: 'REJECTED', restaurant_id: R13, auth_token: await tok(R13, k13) });
    await store.insertBlob({ id: P + 'left-blob', summary_id: s13b, restaurant_id: R13, ciphertext: '{"encKey":"QQ==","iv":"QQ==","ct":"QQ=="}', delivered: 0, created_at: Date.now() });
    r = await post('/api/approve', { summary_id: s13b, status: 'REJECTED', restaurant_id: R13, auth_token: await tok(R13, k13) });
    ok(r.status === 409 && !tw.hasBlob(s13b), T('S-13: 이미 처리된 건의 재시도(409)도 남은 암호문을 지움'));
    const s13c = (await jsonOf(await sub13('b60-app-0003'))).summary_id;
    r = await post('/api/approve', { summary_id: s13c, status: 'APPROVED', restaurant_id: R13 });
    ok(r.status === 401 && tw.hasBlob(s13c), T('S-13: 인증 실패 요청은 암호문을 건드리지 않음'));

  });
  // ── S-14: 미수령 72시간 약속 — 매시 만료, 일일 정리는 하루 한 번 ──
  await section('S-14', async () => {
    const R14 = vid(P + 'HOUR'), R14d = vid(P + 'HOURD');
    const k14 = await mk(), k14d = await mk();
    await reg(R14, k14); await reg(R14d, k14d);
    const s14 = (await jsonOf(await post('/api/submit', { summary: { institution: INST, department: DEPT, restaurant_id: R14, restaurant_name: '시험', year_month: '2026-11', total_amount: 1, member_count: 1, batch_hash: 'h-hour', submission_id: 'b60-hour-0001' }, blob: { restaurant_id: R14, ciphertext: { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' } } }))).summary_id;
    tw.agePending(s14, Date.now() - (72 * 60 * 60 * 1000 + 60 * 1000)); // 72시간 1분 전 접수
    await dereg(R14d, k14d); tw.setDeregAt(R14d, Date.now() - 31 * DAY);
    if (label === '메모리') {
      const n = typeof store.expirePending === 'function' ? await store.expirePending(Date.now()) : -1;
      ok(n >= 1 && tw.summaryStatus(s14) === 'EXPIRED' && !tw.hasBlob(s14) && !!(await row(R14d)), T('S-14: expirePending은 72시간 지난 미수령만 만료·암호문 파기(휴지통은 건드리지 않음)'));
    } else {
      const runCron = async (iso) => {
        const waits = [];
        await worker.scheduled({ scheduledTime: Date.parse(iso), cron: '17 * * * *' }, { DB: D1 }, { waitUntil: (p) => waits.push(p) });
        await Promise.all(waits);
      };
      const logO = console.log; console.log = () => {};
      try { await runCron('2026-11-16T05:17:00Z'); } finally { console.log = logO; }
      ok(tw.summaryStatus(s14) === 'EXPIRED' && !tw.hasBlob(s14), T('S-14: 매시 cron(UTC 05:17)이 72시간 지난 미수령을 만료·암호문 파기'));
      ok(!!(await row(R14d)), T('S-14: 매시 cron은 일일 정리(30일 휴지통 비우기)를 하지 않음'));
      console.log = () => {};
      try { await runCron('2026-11-16T18:17:00Z'); } finally { console.log = logO; }
      ok(!(await row(R14d)), T('S-14: UTC 18시(KST 03:17) 회차는 예전 일일 정리 전체(휴지통 비우기 포함)'));
    }
    const fs = await import('node:fs');
    const toml = fs.readFileSync(new URL('../server/wrangler.toml', import.meta.url), 'utf8');
    const crons = ((toml.match(/^\s*crons\s*=\s*\[([^\]]*)\]/m) || [])[1] || '').split(',').map(x => x.trim().replace(/^"|"$/g, '')).filter(Boolean);
    ok(crons.length === 1 && crons[0] === '17 * * * *', T('S-14: wrangler.toml cron은 매시 17분 하나(무료 플랜 트리거 수 그대로)'));

  });
  // ── S-D2: 의견함 — 유선전화·공백/점 구분 전화·이메일 주소가 든 글 거절 ──
  await section('S-D2', async () => {
    let piiOk = true;
    for (const bad of ['02-123-4567로 전화 주세요', '010 1234 5678 연락처', '010.1234.5678', '+82 10-1234-5678', '031)123-4567', 'owner@example.org 로 회신', '0212345678 사무실']) {
      const rr = await post('/api/feedback', { role: '음식점', message: bad });
      if (!(rr.status === 400 && (await jsonOf(rr)).error === 'no_personal_info')) piiOk = false;
    }
    ok(piiOk, T('S-D2: 유선·공백/점 구분·국가번호 전화, 이메일이 든 의견은 400 no_personal_info'));
    r = await post('/api/feedback', { role: '기관', message: '문의드립니다', contact: 'owner@example.org' });
    ok(r.status === 400 && (await jsonOf(r)).error === 'no_personal_info', T('S-D2: 회신 연락처(contact)에 이메일도 400'));
    let fineOk = true;
    for (const good of ['2026-11-15에 백업이 안 돼요', '9,000원 단가로 30명', '관리번호 3040000-101-2017-00034 가게입니다', 'v1.0.0-beta.59 쓰는 중']) {
      const rr = await post('/api/feedback', { role: '기타', message: good });
      if (rr.status !== 200) fineOk = false;
    }
    ok(fineOk, T('S-D2: 날짜·금액·관리번호·버전 표기는 오탐 없이 200'));
  });
  // ── 검증 보완 V1: 인증번호 예약 — 발송 요청 전 예외는 환원, 요청 뒤 끊김은 환원하지 않음 ──
  await section('V1', async () => {
    const ymd = new Date();
    const budgetKey = 'otp_sent_' + ymd.getUTCFullYear() + '-' + String(ymd.getUTCMonth() + 1).padStart(2, '0') + '-' + String(ymd.getUTCDate()).padStart(2, '0');
    const envP = { ...env, AUTH_MODE: 'prod', RESEND_API_KEY: 'b60-resend', OTP_DAILY_BUDGET: '3' };
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls += 1; return { ok: true, status: 200 }; };
    tw.setCounter(budgetKey, 1);
    const origUpsert = store.upsertAgencyOtp;
    store.upsertAgencyOtp = async () => { throw new Error('D1_ERROR: agency_otp(주입된 고장)'); };
    const errLog = console.error; console.error = () => {};
    try { r = await post('/api/agency/request-otp', { email: 'v1-pre-' + label.length + '@gwangjin.go.kr' }, envP); }
    finally { store.upsertAgencyOtp = origUpsert; globalThis.fetch = realFetch; console.error = errLog; }
    ok(r.status === 500 && calls === 0 && tw.counter(budgetKey) === 1, T('V1: 발송 요청 전 예외(OTP 행 쓰기 실패)는 예약을 되돌림(Resend 미호출, 카운터 그대로)'));
    // Resend 요청이 나간 뒤 응답 전에 끊기면(발송 여부 불명) 되돌리지 않는다.
    globalThis.fetch = async () => { calls += 1; throw new Error('socket hang up'); };
    console.error = () => {};
    try { r = await post('/api/agency/request-otp', { email: 'v1-mid-' + label.length + '@gwangjin.go.kr' }, envP); }
    finally { globalThis.fetch = realFetch; console.error = errLog; }
    ok(r.status === 500 && calls === 1 && tw.counter(budgetKey) === 2, T('V1: 요청 뒤 응답 전 끊김은 예약을 되돌리지 않음(쓴 것으로 셈)'));
    globalThis.fetch = async () => { calls += 1; return { ok: true, status: 200 }; };
    try { r = await post('/api/agency/request-otp', { email: 'v1-ok-' + label.length + '@gwangjin.go.kr' }, envP); }
    finally { globalThis.fetch = realFetch; }
    ok(r.status === 200 && tw.counter(budgetKey) === 3, T('V1: 정상 발송은 예약 그대로(카운터 3)'));
  });
  // ── 검증 보완 V3: 상호를 바꿀 때 공공데이터 판정 불가면 기존 verified 유지 ──
  await section('V3', async () => {
    const R = vid(P + 'VKEEP');
    const k = await mk(), k2 = await mk();
    await reg(R, k);
    ok(Number((await row(R)).verified) === 1, T('V3: 준비 — 실존 확인 가게 verified=1'));
    await dereg(R, k);
    r = await callRaw(store, envDown, 'POST', '/api/register-key', { restaurant_id: R, restaurant_name: '느린날새상호', public_key: k.spki, auth_token: await tok(R, k) });
    let rw = await row(R);
    ok(r.status === 200 && rw.deregistered_at == null && rw.restaurant_name === '느린날새상호' && Number(rw.verified) === 1,
      T('V3: 같은 키 되돌리기 + 상호 변경 중 대조 시간 초과 → 200, verified=1 유지(미확인 할당량으로 떨어지지 않음)'));
    r = await callRaw(store, envDown, 'POST', '/api/register-key', { restaurant_id: R, restaurant_name: '느린날새상호2', public_key: k2.spki, auth_token: await tok(R, k) });
    rw = await row(R);
    ok(r.status === 200 && rw.public_key === k2.spki && rw.restaurant_name === '느린날새상호2' && Number(rw.verified) === 1,
      T('V3: 키 교체 + 상호 변경 중 대조 시간 초과 → 200, verified=1 유지'));
    const Ru = vid(P + 'VUNV');
    const ku = await mk(), ku2 = await mk();
    await callRaw(store, envDown, 'POST', '/api/register-key', { restaurant_id: Ru, restaurant_name: '미확인상호', public_key: ku.spki });
    seedStore(Ru, '확인된상호');
    r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: Ru, restaurant_name: '확인된상호', public_key: ku2.spki, auth_token: await tok(Ru, ku) });
    rw = await row(Ru);
    ok(r.status === 200 && Number(rw.verified) === 1, T('V3: 미확인(0) 가게가 키 교체 때 상호가 실제로 확인되면 1'));
    r = await callRaw(store, envDown, 'POST', '/api/register-key', { restaurant_id: Ru, restaurant_name: '또바꾼상호', public_key: ku.spki, auth_token: await tok(Ru, ku2) });
    ok(r.status === 200 && Number((await row(Ru)).verified) === 1, T('V3: (다시) 판정 불가 상호 변경은 1을 유지'));
  });
  // ── 검증 보완 V2: 일일 정리의 처리 완료 요약 삭제는 청크당 batch 하나(D1 질의 수) ──
  if (D1) await section('V2', async () => {
    const DAYS40 = Date.now() - 40 * DAY;
    // 앞 구역들이 남긴 정리 대상을 먼저 비워, 이번 실행의 질의 수를 이 시험의 행만으로 정한다.
    await store.cleanupTTL(Date.now());
    const N = 150; // 99개 청크 2개
    for (let i = 0; i < N; i++) {
      const id = 'v2-sum-' + label.length + '-' + i;
      await D1.prepare("INSERT INTO deposit_summary (id,institution,department,restaurant_id,year_month,total_amount,member_count,batch_hash,dedupe_key,status,created_at,processed_at) VALUES (?,?,?,?,?,?,?,?,?,'APPROVED',?,?)")
        .bind(id, INST, DEPT, vid(P + 'V2'), '2026-09', 1, 1, 'h', 'sid:' + id, DAYS40, DAYS40).run();
      if (i % 3 === 0) await D1.prepare('INSERT INTO encrypted_blob (id,summary_id,restaurant_id,ciphertext,created_at) VALUES (?,?,?,?,?)').bind('v2-blob-' + i, id, vid(P + 'V2'), '{}', DAYS40).run();
    }
    const origPrepare = D1.prepare, origBatch = D1.batch;
    let q = 0;
    const wrap = (st) => ({ ...st, bind: (...a) => wrap(st.bind(...a)), first: (...a) => { q++; return st.first(...a); }, all: () => { q++; return st.all(); }, run: () => { q++; return st.run(); } });
    D1.prepare = (sql) => wrap(origPrepare(sql));
    D1.batch = async (stmts) => { q++; return origBatch(stmts); };
    try { cr = await store.cleanupTTL(Date.now()); } finally { D1.prepare = origPrepare; D1.batch = origBatch; }
    const left = (await D1.prepare("SELECT COUNT(*) c FROM deposit_summary WHERE restaurant_id=?").bind(vid(P + 'V2')).first()).c;
    const leftB = (await D1.prepare("SELECT COUNT(*) c FROM encrypted_blob WHERE restaurant_id=?").bind(vid(P + 'V2')).first()).c;
    ok(noErr(cr) && cr.deletedSummaries === N && left === 0 && leftB === 0, T('V2: 처리 완료 30일 경과 요약 150건·암호문 삭제(동작 그대로)'));
    ok(q === 19 + 2, T('V2: 일일 정리 질의 수 = 고정 19(2026-12: +6 — 하루짜리 카운터 2·백업 합계 2·seen 1·확인 기록 1) + 청크 2(batch 하나씩) — 실제 ' + q));
  });
}

// ══════════════════════════════════════════════════════════════════════════
// 2026-12 보안 수정 묶음(서버) — 메모리·D1 양쪽. 번호는 점검 보고서의 번호(리포 밖).
//   (1) 가게 식별번호 형식  (2) 백업 저장 상한·새 가게 하루 상한  (3) 공개 지수·열쇠 전체 해시  (7) 수신함 채우기
//   (8) 지문 확인 기록 사람 단위  (12) 인증 메일 소문자·주소당 하루 5통  (13) 이름 칸 연락처 필터·seen_* 보관 기한
//   (14) inbox-count registered  (참고) 깨진 JSON 400·dev 모드는 로컬에서만·의견 하루 상한  (S) 카페·빵집 실존 확인
// ══════════════════════════════════════════════════════════════════════════
async function rsaSpkiWithExponent(e, bits = 2048) {
  const nodeCrypto = await import('node:crypto');
  const { publicKey } = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: e });
  return Buffer.from(publicKey.export({ type: 'spki', format: 'der' })).toString('base64');
}
async function sec12Suite(label, store, tw) {
  const T = (m) => '[보안 2026-12 ' + label + '] ' + m;
  const P = label === '메모리' ? 'S12M-' : 'S12D-';
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const catalogSearch = async (_env, region, q) => {
    const kw = String(q || '').trim();
    return [...publicCatalog].map(([restaurant_id, name]) => ({ restaurant_id, name, address: '서울 광진구', status: '영업/정상' }))
      .filter(x => !kw || x.name.includes(kw));
  };
  const env = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '1', ADMIN_TOKEN: 's12-admin', searchRestaurants: catalogSearch };
  const ADMH = { 'X-Admin-Token': 's12-admin' };
  const mk = async () => { const kp = await genKeyPair(); return { kp, spki: b64(await subtle.exportKey('spki', kp.publicKey)) }; };
  const reg = (rid, k, extra = {}, e = env) => call(store, e, 'POST', '/api/register-key', { restaurant_id: rid, restaurant_name: '보안식당' + rid.slice(-5), public_key: k.spki, district: '서울특별시 광진구', ...extra });
  // 수정 전 서버에서도 끝까지 돌게(그곳에서는 다른 열쇠가 저장돼 복호화가 실패할 수 있다) 예외를 '토큰 없음'으로 바꾼다.
  const tok = async (rid, k, e = env) => { try { return await getAuthToken(store, e, rid, k.kp.privateKey); } catch (_) { return 'no-token'; } };
  const cipher = { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' };
  const agencyTok = async (email, e = env) => {
    const r1 = await call(store, e, 'POST', '/api/agency/request-otp', { email });
    const otp = (await jsonOf(r1)).dev_otp;
    const r2 = await call(store, e, 'POST', '/api/agency/verify-otp', { email, otp });
    return (await jsonOf(r2)).token;
  };
  const submitAs = (token, rid, sid, extra = {}, e = env, consent) => callH(store, e, 'POST', '/api/submit', {
    summary: { institution: '광진구청', department: '재무과', restaurant_id: rid, restaurant_name: '보안식당', year_month: '2026-12', total_amount: 10000, member_count: 1, batch_hash: 'h-' + sid, submission_id: sid, ...extra },
    blob: { restaurant_id: rid, ciphertext: cipher }, ...(consent ? { consent } : {})
  }, token ? { 'X-Agency-Token': token } : {});
  let r, jb;

  // ── (1) 가게 식별번호 형식 ──
  const R1 = vid(P + 'ID1'), k1 = await mk();
  r = await reg(R1, k1);
  ok(r.status === 200, T('(1) 관리번호 모양 식별번호 등록 200'));
  const badIds = [R1 + ' ', ' ' + R1, R1 + '​', R1 + '\n', '가짜-아무거나', 'MGT-0001', R1.replace(/-/g, ''), R1.replace(/^9/, '９'), '__diag_', '__diag_a b', '__diag_' + 'x'.repeat(41)];
  const badRes = [];
  for (const id of badIds) {
    const rr = await call(store, env, 'POST', '/api/register-key', { restaurant_id: id, restaurant_name: '보안식당' + R1.slice(-5), public_key: (await mk()).spki });
    badRes.push(rr.status === 400 && (await jsonOf(rr)).error === 'invalid_restaurant_id' && !tw.hasKey(id));
  }
  ok(badRes.every(Boolean), T('(1) 공백·보이지 않는 문자·줄바꿈·비ASCII·다른 모양·빈 진단 id 등록은 400 invalid_restaurant_id(행 없음) — ' + badRes.map(x => x ? 'o' : 'X').join('')));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: 3040000101, restaurant_name: 'x', public_key: (await mk()).spki });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_restaurant_id', T('(1) 문자열이 아닌 식별번호(숫자) 400 invalid_restaurant_id'));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: '__diag_' + P + 'ok-1', restaurant_name: '진단', public_key: (await mk()).spki });
  ok(r.status === 200, T('(1) 진단용 __diag_ id는 그대로 200'));
  // 읽는 입구: '없는 가게'와 같은 답
  const NONE = vid(P + 'NONE');
  const pkNone = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + encodeURIComponent(NONE));
  const pkBad = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + encodeURIComponent(R1 + ' '));
  ok(pkBad.status === 404 && pkNone.status === 404 && JSON.stringify(await jsonOf(pkBad)) === JSON.stringify(await jsonOf(pkNone)), T('(1) public-key: 모양이 틀린 id = 없는 가게와 같은 404 본문'));
  const chNone = await call(store, env, 'POST', '/api/challenge', { restaurant_id: NONE });
  const chBad = await call(store, env, 'POST', '/api/challenge', { restaurant_id: R1 + ' ' });
  ok(chBad.status === 404 && chNone.status === 404 && JSON.stringify(await jsonOf(chBad)) === JSON.stringify(await jsonOf(chNone)), T('(1) challenge: 모양이 틀린 id = 없는 가게와 같은 404 본문'));
  r = await call(store, env, 'GET', '/api/registered?ids=' + encodeURIComponent([R1, R1 + '\u200b', NONE, 'MGT-0001'].join(',')));
  jb = await jsonOf(r);
  ok(r.status === 200 && JSON.stringify(jb) === JSON.stringify([R1]), T('(1) registered: 모양이 틀린 id는 등록 안 됨과 같다(활성 정상 id만)'));
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + encodeURIComponent(R1 + ' '));
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.count === 0 && jb.registered === false && Object.keys(jb).sort().join(',') === 'count,registered', T('(1) inbox-count: 모양이 틀린 id → {count:0, registered:false}'));
  r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + encodeURIComponent(R1 + ' ') + '&auth_token=x');
  ok(r.status === 401 && (await jsonOf(r)).error === 'auth_required', T('(1) inbox: 모양이 틀린 id → 401 auth_required(없는 가게와 같다)'));
  const t1 = await tok(R1, k1);
  const writes = [
    ['contact', '/api/contact', { restaurant_id: R1 + ' ', auth_token: t1, email: 'shop@example.org' }],
    ['백업 머리', '/api/ledger-backup', { restaurant_id: R1 + ' ', auth_token: t1, blob: 'QQ==' }],
    ['백업 조각', '/api/ledger-backup/seg', { restaurant_id: R1 + ' ', auth_token: t1, gen: 'gen-S12-0001', seg_no: 0, blob: 'QQ==' }]
  ];
  for (const [nm, pth, body] of writes) {
    r = await call(store, env, 'POST', pth, body);
    ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_restaurant_id', T('(1) ' + nm + ': 모양이 틀린 id 400 invalid_restaurant_id'));
  }
  const AG1 = await agencyTok('somu-s12' + label.length + '@gwangjin.go.kr');
  r = await submitAs(AG1, R1 + ' ', 's12-bad-0001');
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_restaurant_id', T('(1) submit: summary.restaurant_id 모양 틀림 400'));
  r = await callH(store, env, 'POST', '/api/submit', { summary: { institution: '광진구청', department: '재무과', restaurant_id: R1, restaurant_name: 'x', year_month: '2026-12', total_amount: 1, member_count: 1, batch_hash: 'h', submission_id: 's12-bad-0002' }, blob: { restaurant_id: R1 + '​', ciphertext: cipher } }, { 'X-Agency-Token': AG1 });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_restaurant_id', T('(1) submit: blob.restaurant_id 모양 틀림 400'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: R1 + ' ', fingerprint: 'AAAA-BBBB' }, { 'X-Agency-Token': AG1 });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_restaurant_id', T('(1) keycheck 쓰기: 모양 틀림 400'));
  r = await callH(store, env, 'POST', '/api/admin/deregister', { restaurant_id: 'NOPE-S12', confirm_id: 'NOPE-S12', reason_code: 'test' }, ADMH);
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_restaurant_id', T('(1) 운영자 해제: 모양이 틀리고 행도 없는 id 400 invalid_restaurant_id'));

  // ── (3) 공개 지수·모듈러스 ──
  const R3 = vid(P + 'EXP'), R3b = vid(P + 'EXPB');
  const e3 = await rsaSpkiWithExponent(3), e65539 = await rsaSpkiWithExponent(65539), eBig = await rsaSpkiWithExponent(4294967295 - 2);
  const kGood = await mk();
  const expRes = [];
  for (const spki of [e3, e65539, eBig]) {
    const rr = await call(store, env, 'POST', '/api/register-key', { restaurant_id: R3, restaurant_name: '지수식당', public_key: spki });
    expRes.push(rr.status === 400 && (await jsonOf(rr)).error === 'invalid_public_key');
  }
  ok(expRes.every(Boolean) && !tw.hasKey(R3), T('(3) 공개 지수가 65537이 아닌 열쇠(3·65539·큰 값)는 새 등록 400 invalid_public_key — ' + expRes.join(',')));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: R3, restaurant_name: '지수식당', public_key: kGood.spki });
  ok(r.status === 200, T('(3) 앱이 만드는 열쇠(2048비트·65537) 등록 200'));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: R3, restaurant_name: '지수식당', public_key: e3, auth_token: await tok(R3, kGood) });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_public_key', T('(3) 소유 증명이 있어도 열쇠 교체에 65537 아닌 열쇠는 400'));
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: R3, auth_token: await tok(R3, kGood) });
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: R3, restaurant_name: '지수식당', public_key: e65539 });
  ok(r.status === 400 && (await jsonOf(r)).error === 'invalid_public_key', T('(3) 해제된 가게 인수에도 65537 아닌 열쇠는 400'));
  // 이미 저장된 열쇠(규칙 이전 행)의 같은 열쇠 재등록은 그대로(새 검사는 새로 쓰는 값에만)
  await store.registerKey({ restaurant_id: R3b, restaurant_name: '옛열쇠식당', public_key: e3, registered_at: Date.now() - 86400000, district: '서울특별시 광진구', verified: 1 });
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: R3b, restaurant_name: '옛열쇠식당', public_key: e3, district: '서울특별시 광진구' });
  ok(r.status === 200, T('(3) 이미 저장된 열쇠의 같은 열쇠 재등록은 200(기존 행은 건드리지 않음)'));

  // ── (8)·(3) 지문 확인 기록: 사람 단위 · key_hash · registered_at ──
  const RK = vid(P + 'KC'), kK = await mk();
  r = await reg(RK, kK);
  const regAtK = tw.registeredAt(RK);
  const fpK = await (async () => { const h = hexOf(await subtle.digest('SHA-256', unb64(kK.spki))).slice(0, 8).toUpperCase(); return h.slice(0, 4) + '-' + h.slice(4); })();
  const khK = hexOf(await subtle.digest('SHA-256', unb64(kK.spki)));
  const A1 = await agencyTok('a1-s12' + label.length + '@korea.kr'), A2 = await agencyTok('a2-s12' + label.length + '@korea.kr'), C1 = await agencyTok('c1-s12' + label.length + '@seoul.go.kr');
  const H = (t) => ({ 'X-Agency-Token': t });
  const KCB = { institution: '행정안전부', department: '운영지원과' };
  const KCQ = '/api/agency/keychecks?institution=' + encodeURIComponent(KCB.institution) + '&department=' + encodeURIComponent(KCB.department);
  const kcOf = async (t, rid) => { const rr = await callH(store, env, 'GET', KCQ, undefined, H(t)); const j = await jsonOf(rr); return { status: rr.status, row: (j.keychecks || []).find(x => x.restaurant_id === rid), all: j.keychecks || [] }; };
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { ...KCB, restaurant_id: RK, fingerprint: fpK }, H(A1));
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.mine === true && jb.key_hash === khK && typeof jb.confirmed_at === 'number' && jb.fingerprint === fpK, T('(8) A1 확인 200 — 응답에 mine:true·key_hash(SPKI SHA-256 64자)·confirmed_at'));
  let v = await kcOf(A1, RK);
  ok(v.status === 200 && v.row && v.row.mine === true && v.row.key_hash === khK && v.row.confirmed_at === v.row.checked_at && v.row.registered_at === regAtK,
    T('(8) A1 조회: mine:true, key_hash, confirmed_at=checked_at, registered_at=그 가게 등록 시각'));
  v = await kcOf(A2, RK);
  ok(v.row && v.row.mine === false && v.row.key_hash === khK, T('(8) 같은 도메인 A2 조회: A1의 기록은 남의 기록(mine:false)'));
  v = await kcOf(C1, RK);
  ok(!v.row, T('(8) 다른 도메인 C1에게는 보이지 않음(도메인 결속 그대로)'));
  const a1At = (tw.personRows(RK).find(x => x.fingerprint === fpK) || {}).checked_at;
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { ...KCB, restaurant_id: RK, fingerprint: fpK }, H(A2));
  const rowsK = tw.personRows(RK);
  ok(r.status === 200 && rowsK.length === 2 && rowsK.some(x => Number(x.checked_at) === Number(a1At)), T('(8) A2가 확인하면 A2 자기 줄이 생기고 A1의 줄은 그대로(덮어쓰기 없음) — 행 ' + rowsK.length));
  v = await kcOf(A2, RK);
  ok(v.row && v.row.mine === true, T('(8) A2 조회: 이제 내 기록(mine:true)'));
  // 열쇠 교체 → registered_at이 확인 시각보다 뒤
  const kK2 = await mk();
  await new Promise(res => setTimeout(res, 5));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RK, restaurant_name: '보안식당' + RK.slice(-5), public_key: kK2.spki, auth_token: await tok(RK, kK) });
  const regAtK2 = tw.registeredAt(RK);
  v = await kcOf(A1, RK);
  ok(r.status === 200 && regAtK2 > regAtK && v.row && v.row.registered_at === regAtK2 && v.row.registered_at > v.row.confirmed_at && v.row.key_hash === khK,
    T('(3-1) 열쇠 교체 뒤: registered_at이 새로 쓰여 confirmed_at보다 뒤(담당자 웹이 "바뀜"으로 판정할 재료) — key_hash는 확인한 옛 열쇠'));
  const fpK2 = await (async () => { const h = hexOf(await subtle.digest('SHA-256', unb64(kK2.spki))).slice(0, 8).toUpperCase(); return h.slice(0, 4) + '-' + h.slice(4); })();
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { ...KCB, restaurant_id: RK, fingerprint: fpK2 }, H(A1));
  ok(r.status === 409 && (await jsonOf(r)).error === 'fingerprint_changed', T('(8) 바뀐 열쇠를 confirm_change 없이 확인하면 409 fingerprint_changed(예전과 같다)'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { ...KCB, restaurant_id: RK, fingerprint: fpK2, confirm_change: true }, H(A1));
  const rowsK2 = tw.personRows(RK);
  ok(r.status === 200 && rowsK2.length === 2 && rowsK2.filter(x => x.fingerprint === fpK2).length === 1 && rowsK2.filter(x => x.fingerprint === fpK).length === 1,
    T('(8) confirm_change로 고쳐 쓰는 것은 A1 자기 줄뿐 — A2의 옛 확인은 그대로'));
  // 지문 8글자가 같아도 열쇠가 바뀌었으면(등록 시각이 확인 뒤) '바뀜' — 예전 표의 기록(누가 남겼는지 모름)으로 재현
  const RS = vid(P + 'SAMEFP'), kS = await mk();
  await reg(RS, kS);
  const fpS = (await jsonOf(await callH(store, env, 'POST', '/api/agency/keycheck', { ...KCB, restaurant_id: RS, fingerprint: 'AAAA-AAAA' }, H(A1)))).current;
  await store.upsertKeycheck({ ...KCB, restaurant_id: RS, fingerprint: fpS, agency_domain: 'korea.kr', checked_at: tw.registeredAt(RS) - 60000 });
  const A3 = await agencyTok('a3-s12' + label.length + '@korea.kr');
  v = await kcOf(A3, RS);
  ok(v.row && v.row.mine === false && v.row.key_hash === null && v.row.fingerprint === fpS && v.row.registered_at > v.row.confirmed_at,
    T('(8) 예전 표의 기록은 남의 기록(mine:false·key_hash null)으로 읽히고 registered_at이 함께 실림'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { ...KCB, restaurant_id: RS, fingerprint: fpS }, H(A3));
  jb = await jsonOf(r);
  ok(r.status === 409 && jb.error === 'fingerprint_changed' && jb.current === fpS, T('(3-1) 지문 8글자가 같아도 확인 뒤에 열쇠가 등록됐으면 409 fingerprint_changed(confirm_change 필요)'));
  // registered_at: 같은 열쇠 되돌리기는 유지, 인수는 새로
  const RT = vid(P + 'REGAT'), kT = await mk(), kT2 = await mk();
  await reg(RT, kT);
  const regT0 = tw.registeredAt(RT);
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RT, auth_token: await tok(RT, kT) });
  r = await reg(RT, kT, { auth_token: await tok(RT, kT) });
  ok(r.status === 200 && (await jsonOf(r)).reactivated === true && tw.registeredAt(RT) === regT0, T('(3-1) 같은 열쇠 되돌리기: registered_at 그대로(헛경고 없음)'));
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RT, auth_token: await tok(RT, kT) });
  await new Promise(res => setTimeout(res, 5));
  r = await reg(RT, kT2);
  ok(r.status === 200 && tw.registeredAt(RT) > regT0, T('(3-1) 다른 열쇠 인수: registered_at 새로'));
  // (13) 확인 기록 이름 칸 연락처
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '행정안전부', department: '운영지원과 010-1234-5678', restaurant_id: RK, fingerprint: fpK2 }, H(A1));
  ok(r.status === 400 && (await jsonOf(r)).error === 'pii_in_field', T('(13) 확인 기록 부서 칸에 전화번호 400 pii_in_field'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '1388청소년상담센터', department: '제2별관 재무과', restaurant_id: RK, fingerprint: fpK2 }, H(A1));
  ok(r.status === 200, T('(13) 정상 이름(1388청소년상담센터·제2별관 재무과)은 200'));

  // ── (7) 수신함 채우기: (가게, 도메인) 10건 · 가게 60건 · 토큰 하루 200건 ──
  const R7 = vid(P + 'FILL'), k7 = await mk();
  await reg(R7, k7);
  const D7 = [];
  for (let i = 0; i < 7; i++) D7.push(await agencyTok('fill' + i + '-s12' + label.length + '@dom' + i + '-' + (label === '메모리' ? 'm' : 'd') + '.go.kr'));
  let okN = 0;
  for (let i = 0; i < 10; i++) if ((await submitAs(D7[0], R7, 's12-fill-0-' + String(i).padStart(3, '0'))).status === 200) okN++;
  r = await submitAs(D7[0], R7, 's12-fill-0-010');
  jb = await jsonOf(r);
  ok(okN === 10 && r.status === 429 && jb.error === 'too_many_pending' && jb.max === 10 && jb.scope === 'sender', T('(7) 같은 보낸 사람은 한 가게에 10건까지, 11번째 429 too_many_pending(max 10, scope sender — 보완 V1)'));
  r = await submitAs(D7[1], R7, 's12-fill-1-000');
  ok(r.status === 200, T('(7) 한 사람이 막혀도 다른 사람(다른 도메인)의 명단은 200'));
  r = await submitAs(D7[0], R7, 's12-fill-0-003');
  ok(r.status === 200 && (await jsonOf(r)).deduped === true, T('(7) 상한에 걸린 사람도 같은 접수번호 재시도는 멱등 200'));
  for (let d = 1; d < 6; d++) for (let i = (d === 1 ? 1 : 0); i < 10; i++) await submitAs(D7[d], R7, 's12-fill-' + d + '-' + String(i).padStart(3, '0'));
  r = await submitAs(D7[6], R7, 's12-fill-6-000');
  jb = await jsonOf(r);
  ok(tw.pendingCount(R7) === 60 && r.status === 429 && jb.error === 'too_many_pending' && jb.max === 60 && jb.scope === 'store', T('(7) 가게 전체 60건이 차면 새 도메인도 429 too_many_pending(max 60, scope store) — 대기 ' + tw.pendingCount(R7)));
  const envTok = { ...env, SUBMIT_DAILY_PER_TOKEN: '3' };
  const TK = await agencyTok('daily-s12' + label.length + '@gwangjin.go.kr', envTok);
  const R7b = [vid(P + 'TOK1'), vid(P + 'TOK2')];
  for (const rid of R7b) await reg(rid, await mk(), {}, envTok);
  const tr = [];
  for (let i = 0; i < 3; i++) tr.push((await submitAs(TK, R7b[i % 2], 's12-tok-' + i, {}, envTok)).status);
  r = await submitAs(TK, R7b[1], 's12-tok-3', {}, envTok);
  jb = await jsonOf(r);
  const rDup = await submitAs(TK, R7b[0], 's12-tok-0', {}, envTok);
  const TK2 = await agencyTok('daily-s12' + label.length + '@gwangjin.go.kr', envTok);
  const rNew = await submitAs(TK2, R7b[1], 's12-tok-4', {}, envTok);
  ok(tr.every(s => s === 200) && r.status === 429 && jb.error === 'submit_daily_limit' && jb.max === 3 && rDup.status === 200 && (await jsonOf(rDup)).deduped === true && rNew.status === 200,
    T('(7) 토큰 하나 하루 제출 상한(시험 3): 4번째 429 submit_daily_limit, 같은 접수번호 재시도는 200(세지 않음), 새 토큰은 따로 센다'));

  // ── (13) 명단 제출의 이름 칸 연락처 필터(NFKC) ──
  const R13 = vid(P + 'PII'), k13 = await mk();
  await reg(R13, k13);
  const AG13 = await agencyTok('pii-s12' + label.length + '@gwangjin.go.kr');
  const piiCases = [
    [{ department: '총무과 010.1234.5678' }, '부서 칸 휴대전화(점 구분)'],
    [{ institution: '담당 somu@gwangjin.go.kr' }, '기관 칸 이메일'],
    [{ restaurant_name: '０１０－１２３４－５６７８' }, '가게 이름 칸 전각 숫자 전화번호(NFKC)'],
    [{ department: '재무과 010_1234_5678' }, '밑줄 구분 휴대전화'],
    [{ department: '재무과 02-123-4567' }, '유선 전화']
  ];
  for (const [extra, nm] of piiCases) {
    r = await submitAs(AG13, R13, 's12-pii-' + nm.length + '-' + Object.keys(extra)[0], extra);
    ok(r.status === 400 && (await jsonOf(r)).error === 'pii_in_field', T('(13) ' + nm + ' → 400 pii_in_field'));
  }
  r = await submitAs(AG13, R13, 's12-pii-consent', {}, env, { institution: '광진구청', department: '재무과 010 1234 5678', year_month: '2026-12' });
  ok(r.status === 400 && (await jsonOf(r)).error === 'pii_in_field', T('(13) 동의 기록(consent) 부서 칸 전화번호 → 400 pii_in_field'));
  const goodNames = [['1388청소년상담복지센터', '제2별관 재무과'], ['3·1운동기념관', '시설관리팀'], ['서울특별시 120다산콜재단', '상담1팀'], ['광진구청', '2026년 지원과']];
  const goodRes = [];
  for (const [inst, dept] of goodNames) goodRes.push((await submitAs(AG13, R13, 's12-good-' + goodRes.length, { institution: inst, department: dept }, env, { institution: inst, department: dept, year_month: '2026-12' })).status);
  ok(goodRes.every(s => s === 200), T('(13) 정상 기관·부서 이름(1388…·제2별관·3·1운동…·120다산콜·2026년…)은 200 — ' + goodRes.join(',')));
  r = await call(store, env, 'POST', '/api/feedback', { role: '기타', message: '연락 주세요 ０１０－１２３４－５６７８' });
  ok(r.status === 400 && (await jsonOf(r)).error === 'no_personal_info', T('(13) 의견 보내기: 전각 숫자 전화번호도 NFKC 뒤 걸림(400 no_personal_info)'));

  // ── (2) 백업 저장 상한 ──
  const envCap = { ...env, BACKUP_STORE_MAX_CHARS: '5000', BACKUP_TOTAL_MAX_CHARS: String(tw.realBackupTotal() + 9000) };
  const RB = vid(P + 'CAPV'), kB = await mk();
  await reg(RB, kB, {}, envCap);
  const segB = async (rid, k, gen, n, len, e = envCap) => call(store, e, 'POST', '/api/ledger-backup/seg', { restaurant_id: rid, auth_token: await tok(rid, k, e), gen, seg_no: n, blob: 'S'.repeat(len), blob_hash: 'h' + n });
  const headB = async (rid, k, len, extra = {}, e = envCap) => call(store, e, 'POST', '/api/ledger-backup', { restaurant_id: rid, auth_token: await tok(rid, k, e), blob: 'H'.repeat(len), blob_hash: 'hh', ...extra });
  r = await segB(RB, kB, 'gen-CAPV-001', 0, 3000);
  const rOver = await segB(RB, kB, 'gen-CAPV-001', 1, 2500);
  jb = await jsonOf(rOver);
  ok(r.status === 200 && rOver.status === 400 && jb.error === 'backup_quota_exceeded' && jb.max_chars === 5000, T('(2) 실존 확인 가게에도 글자 수 상한(시험 5,000): 3,000 + 2,500 → 400 backup_quota_exceeded'));
  r = await headB(RB, kB, 2500, { gen: 'gen-CAPV-001' });
  ok(r.status === 400 && (await jsonOf(r)).error === 'backup_quota_exceeded', T('(2) 머리도 합계에 들어간다: 조각 3,000 + 머리 2,500 → 400'));
  r = await headB(RB, kB, 1500, { gen: 'gen-CAPV-001' });
  const rSeg2 = await segB(RB, kB, 'gen-CAPV-001', 1, 600);
  ok(r.status === 200 && rSeg2.status === 400 && (await jsonOf(rSeg2)).error === 'backup_quota_exceeded', T('(2) 머리 1,500 저장 뒤 조각 600 → 3,000+600+1,500 > 5,000 → 400(조각 검사에 머리 포함)'));
  r = await segB(RB, kB, 'gen-CAPV-001', 0, 3000);
  ok(r.status === 200, T('(2) 같은 조각을 같은 크기로 다시 올리는 것은 200'));
  // 전체 상한(시험: 지금 합계 + 6,000 — 가게당 상한은 넉넉히)
  const envTot = { ...env, BACKUP_TOTAL_MAX_CHARS: String(tw.realBackupTotal() + 6000) };
  const RB2 = vid(P + 'CAPT'), kB2 = await mk();
  await reg(RB2, kB2, {}, envTot);
  const totalBefore = tw.realBackupTotal();
  r = await segB(RB2, kB2, 'gen-CAPT-001', 0, 4000, envTot);
  const rFull = await segB(RB2, kB2, 'gen-CAPT-001', 1, 4000, envTot);
  jb = await jsonOf(rFull);
  ok(r.status === 200 && rFull.status === 507 && jb.error === 'backup_storage_full' && tw.segCount(RB2) === 1,
    T('(2) 서버 전체 합계가 상한을 넘기는 쓰기는 507 backup_storage_full(저장 안 됨) — 합계 ' + totalBefore + '→' + tw.realBackupTotal()));
  r = await segB(RB2, kB2, 'gen-CAPT-001', 0, 1000, envTot);
  const rFit = await segB(RB2, kB2, 'gen-CAPT-001', 1, 2500, envTot);
  ok(r.status === 200 && rFit.status === 200, T('(2) 줄이는 덮어쓰기(4,000→1,000)는 받고, 그만큼 자리가 생겨 새 조각 2,500도 200'));
  ok(tw.counter('backup_chars_total') === tw.realBackupTotal(), T('(2) 전체 합계 행 = 실제 합계(' + tw.counter('backup_chars_total') + ' = ' + tw.realBackupTotal() + ')'));
  r = await call(store, envTot, 'POST', '/api/ledger-backup/delete', { restaurant_id: RB2, auth_token: await tok(RB2, kB2, envTot) });
  ok(r.status === 200 && tw.counter('backup_chars_total') === tw.realBackupTotal(), T('(2) 백업 삭제가 합계에서 빠진다'));
  tw.setCounter('backup_chars_total', 1);
  const crB = await store.cleanupTTL(Date.now());
  ok(Array.isArray(crB.errors) && crB.errors.length === 0 && crB.backupTotal === tw.realBackupTotal() && tw.counter('backup_chars_total') === tw.realBackupTotal(),
    T('(2) 일일 정리 회차가 합계 행을 실제 값으로 다시 맞춘다(어긋난 1 → ' + tw.counter('backup_chars_total') + ')'));
  // 새 가게 하루 상한(C14): 새 행만 센다
  const envReg = { ...env, REGISTER_DAILY_MAX: '2' };
  tw.setCounter('reg_new_' + new Date().toISOString().slice(0, 10), 0);
  const RG = [vid(P + 'DAY1'), vid(P + 'DAY2'), vid(P + 'DAY3')], kG = [await mk(), await mk(), await mk()];
  const g1 = (await reg(RG[0], kG[0], {}, envReg)).status, g2 = (await reg(RG[1], kG[1], {}, envReg)).status;
  r = await reg(RG[2], kG[2], {}, envReg);
  jb = await jsonOf(r);
  const gSame = (await reg(RG[0], kG[0], {}, envReg)).status;
  const gDiag = (await call(store, envReg, 'POST', '/api/register-key', { restaurant_id: '__diag_' + P + 'day', restaurant_name: '진단', public_key: (await mk()).spki })).status;
  await call(store, envReg, 'POST', '/api/deregister', { restaurant_id: RG[1], auth_token: await tok(RG[1], kG[1], envReg) });
  const gTake = (await reg(RG[1], await mk(), {}, envReg)).status;
  ok(g1 === 200 && g2 === 200 && r.status === 429 && jb.error === 'register_daily_limit' && !tw.hasKey(RG[2]) && gSame === 200 && gDiag === 200 && gTake === 200,
    T('(2) 새 가게 하루 상한(시험 2): 3번째 새 가게 429 register_daily_limit, 같은 열쇠 재등록·진단 id·인수는 세지 않아 200'));

  // ── (12) 인증 메일: 소문자로 맞춘 해시 · 주소당 하루 5통 ──
  const em = 'Victim' + label.length + '@Seoul.go.kr';
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: em });
  const otp12 = (await jsonOf(r)).dev_otp;
  const rThr = await call(store, env, 'POST', '/api/agency/request-otp', { email: em.toLowerCase() });
  jb = await jsonOf(rThr);
  ok(r.status === 200 && rThr.status === 429 && jb.error === 'rate_limited' && jb.scope === 'email', T('(12) 대소문자만 바꾼 같은 주소는 같은 사람 — 60초 안 재요청 429 rate_limited(scope email)'));
  r = await call(store, env, 'POST', '/api/agency/verify-otp', { email: em.toUpperCase(), otp: otp12 });
  const tk12 = (await jsonOf(r)).token;
  const row12 = await store.getAgencyToken(await sha256hex(String(tk12)));
  ok(r.status === 200 && !!tk12 && row12 && row12.email_hash === await sha256hex(em.toLowerCase()) && row12.email_domain === 'seoul.go.kr',
    T('(12) 다른 대소문자로 인증해도 통과, 토큰 행의 이메일 해시 = 소문자 주소의 해시'));
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => { if (String(url).startsWith('https://api.resend.com/')) { sent.push(JSON.parse(init.body).to[0]); return new Response('{}', { status: 200 }); } return realFetch(url, init); };
  const envProd = { ...env, AUTH_MODE: 'prod', RESEND_API_KEY: 'test-resend', OTP_DAILY_BUDGET: '80' };
  const em5 = 'five' + label.length + '@korea.kr';
  const st5 = [];
  try {
    for (const v5 of [em5, em5.toUpperCase(), 'Five' + label.length + '@korea.kr', em5, em5, em5]) {
      st5.push((await call(store, envProd, 'POST', '/api/agency/request-otp', { email: v5 })).status);
      await store.deleteAgencyOtp(await sha256hex(em5)); // 60초 간격 스로틀만 치운다(하루 상한을 보려고)
    }
  } finally { globalThis.fetch = realFetch; }
  ok(st5.slice(0, 5).every(s => s === 200) && st5[5] === 429 && sent.length === 5 && sent[1] === em5.toUpperCase(),
    T('(12) 주소당 하루 5통(대소문자 섞어도 한 주소): 6번째 429, Resend 5통(보낸 주소는 적은 그대로) — ' + st5.join(',')));
  // AUTH_MODE dev는 로컬 주소에서만
  const devReq = (host) => handle(new Request('https://' + host + '/api/agency/request-otp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'dev' + host.length + label.length + '@gwangjin.go.kr' }) }), env, store);
  const logE = console.error; console.error = () => {};
  let rDevLive, jDevLive;
  try { rDevLive = await devReq('prepaid-relay.example.workers.dev'); jDevLive = await jsonOf(rDevLive); } finally { console.error = logE; }
  const rDevLocal = await devReq('127.0.0.1');
  ok(!('dev_otp' in jDevLive) && rDevLive.status === 500 && jDevLive.error === 'email_not_configured' && typeof (await jsonOf(rDevLocal)).dev_otp === 'string',
    T('(참고) AUTH_MODE="dev"는 요청 주소가 localhost·127.0.0.1일 때만 — 운영 주소에서는 prod처럼(인증번호 응답 없음)'));

  // ── (참고) 깨진 JSON 400 · 로그에 본문 없음 ──
  const errLog = [];
  console.error = (...a) => errLog.push(a.join(' '));
  const bodies = ['{"restaurant_id":"SECRET-BODY-TEXT"', 'null', '[1,2]', '"str"', '7'];
  const bj = [];
  try {
    for (const body of bodies) {
      const rr = await handle(new Request('http://localhost/api/register-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body }), env, store);
      bj.push(rr.status === 400 && JSON.stringify(await jsonOf(rr)) === '{"error":"invalid_json"}');
    }
  } finally { console.error = logE; }
  ok(bj.every(Boolean) && !errLog.some(l => l.includes('SECRET-BODY-TEXT')) && errLog.length === 0, T('(참고) 깨진 JSON·객체가 아닌 본문 → 400 {"error":"invalid_json"}, 오류 로그 없음 — ' + bj.join(',')));

  // ── (참고) 의견 보내기 하루 전체 상한 ──
  const envFb = { ...env, FEEDBACK_DAILY_MAX: '2' };
  tw.setCounter('feedback_day_' + new Date().toISOString().slice(0, 10), 0);
  const fb = [];
  for (let i = 0; i < 3; i++) fb.push(await call(store, envFb, 'POST', '/api/feedback', { role: '기타', message: '의견 ' + i }));
  jb = await jsonOf(fb[2]);
  ok(fb[0].status === 200 && fb[1].status === 200 && fb[2].status === 429 && jb.error === 'rate_limited' && jb.scope === 'daily', T('(참고) 의견 보내기 하루 상한(시험 2): 3번째 429 rate_limited(scope daily)'));

  // ── (14)·(S) inbox-count registered ──
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + R7);
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.count === 60 && jb.registered === true, T('(S) inbox-count: 활성 가게 {count, registered:true}'));
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + NONE);
  jb = await jsonOf(r);
  ok(jb.count === 0 && jb.registered === false, T('(S) inbox-count: 없는 가게 registered:false'));
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RT, auth_token: await tok(RT, kT2) });
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RT);
  jb = await jsonOf(r);
  ok(jb.registered === false, T('(S) inbox-count: 휴지통 가게 registered:false'));

  // ── (13) seen_* 보관 기한 · 하루짜리 카운터 정리 ──
  const day = 24 * 60 * 60 * 1000;
  ok(typeof tw.seenAt('dept', '광진구청\u0001재무과') === 'number', T('(13) 제출 때 seen_department에 마지막으로 본 시각이 적힘'));
  tw.setSeenAt('dept', '광진구청\u0001재무과', Date.now() - 401 * day);
  tw.setSeenAt('inst', '광진구청', Date.now() - 399 * day);
  tw.setCounter('subtok_2000-01-01_0123456789abcdef', 5);
  tw.setCounter('otpmail_2000-01-01_0123456789abcdef', 5);
  const todayKey = 'otpmail_' + new Date().toISOString().slice(0, 10) + '_fedcba9876543210';
  tw.setCounter(todayKey, 1);
  const crS = await store.cleanupTTL(Date.now());
  ok(Array.isArray(crS.errors) && crS.errors.length === 0 && !tw.seenHas('dept', '광진구청\u0001재무과') && tw.seenHas('inst', '광진구청'),
    T('(13) 일일 정리: 400일 넘게 보지 못한 seen_* 행만 삭제(399일은 남김)'));
  ok(tw.counter('subtok_2000-01-01_0123456789abcdef') === 0 && tw.counter('otpmail_2000-01-01_0123456789abcdef') === 0 && tw.counter(todayKey) === 1,
    T('(7)(12) 일일 정리: 지난 날의 토큰별·주소별 카운터는 지우고 오늘 것은 남김'));
  await callH(store, env, 'POST', '/api/agency/keycheck', { ...KCB, restaurant_id: RS, fingerprint: fpS, confirm_change: true }, H(A3));
  const rsBefore = tw.personRows(RS).length;
  tw.setPersonCheckedAt(RK, Date.now() - 401 * day);
  await store.cleanupTTL(Date.now());
  ok(rsBefore === 1 && tw.personRows(RK).length === 0 && tw.personRows(RS).length === 1, T('(8) 사람별 확인 기록은 확인한 날부터 400일 뒤 정리(다른 기록은 그대로)'));
}

// 카페·빵집 실존 확인(§12-10): 관리번호 가운데 번호로 조회서비스를 고른다. 공공데이터는 fetch 목(네트워크 없음).
async function cafeLookupSuite() {
  const T = (m) => '[카페·빵집 실존 확인] ' + m;
  const store = makeMemoryStore();
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const seen = [];
  const rows = new Map([
    ['3040000-101-2099-80001', '한밭식당'], ['3040000-104-2099-80002', '구의커피'], ['3040000-121-2099-80003', '구의제과'], ['3040000-104-2099-80005', '다른이름']
  ]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    seen.push(u.origin + u.pathname);
    const id = u.searchParams.get('cond[MNG_NO::EQ]');
    const items = rows.has(id) ? [{ MNG_NO: id, BPLC_NM: rows.get(id), SALS_STTS_NM: '영업/정상' }] : [];
    return new Response(JSON.stringify({ response: { header: { resultCode: '00' }, body: { items: { item: items } } } }), { status: 200 });
  };
  const env = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', PUBLIC_API_KEY: 'test-key', PUBLIC_API_BASE: 'https://stub.example/general_restaurants/info' };
  const mk = async () => { const kp = await genKeyPair(); return b64(await subtle.exportKey('spki', kp.publicKey)); };
  const regv = async (id, name, e = env) => {
    seen.length = 0;
    const rr = await callRaw(store, e, 'POST', '/api/register-key', { restaurant_id: id, restaurant_name: name, public_key: await mk() });
    const row = await store.getPublicKey(id);
    return { status: rr.status, error: (await jsonOf(rr)).error, verified: row ? row.verified : null, urls: seen.slice() };
  };
  try {
    let x = await regv('3040000-101-2099-80001', '한밭식당');
    ok(x.status === 200 && x.verified === 1 && x.urls.length === 1 && x.urls[0] === 'https://stub.example/general_restaurants/info', T('가운데 101 → 일반음식점(PUBLIC_API_BASE) 조회, verified=1'));
    x = await regv('3040000-104-2099-80002', '구의커피');
    ok(x.status === 200 && x.verified === 1 && x.urls[0] === 'https://apis.data.go.kr/1741000/rest_cafes/info', T('가운데 104 → 휴게음식점(rest_cafes) 조회, verified=1'));
    x = await regv('3040000-121-2099-80003', '구의제과');
    ok(x.status === 200 && x.verified === 1 && x.urls[0] === 'https://apis.data.go.kr/1741000/bakeries/info', T('가운데 121 → 제과점영업(bakeries) 조회, verified=1'));
    x = await regv('3040000-104-2099-80004', '없는카페');
    ok(x.status === 400 && x.error === 'store_not_found' && x.urls[0] === 'https://apis.data.go.kr/1741000/rest_cafes/info', T('104 번호가 휴게음식점 자료에 없으면 400 store_not_found'));
    x = await regv('3040000-104-2099-80005', '남의카페이름');
    ok(x.status === 400 && x.error === 'store_not_found', T('104 상호가 다르면 400 store_not_found'));
    x = await regv('3040000-999-2099-80006', '모르는업종');
    ok(x.status === 200 && x.verified === 0 && x.urls.length === 0, T('모르는 가운데 번호(999)는 조회하지 않고 판정 불가 → 등록 허용·verified=0(지금 원칙)'));
    const id7 = '3040000-104-2099-80007';
    rows.set(id7, '덮어쓴주소카페');
    x = await regv(id7, '덮어쓴주소카페', { ...env, PUBLIC_API_BASE_104: 'https://stub.example/cafes/info' });
    ok(x.status === 200 && x.urls[0] === 'https://stub.example/cafes/info', T('PUBLIC_API_BASE_104로 업종별 주소를 덮어쓸 수 있다(하니스·대체 주소)'));
    // 공공 API 403(활용신청 전) → 판정 불가 → 등록 허용·verified=0
    globalThis.fetch = async () => new Response('Forbidden', { status: 403 });
    x = await regv('3040000-121-2099-80008', '신청전빵집');
    ok(x.status === 200 && x.verified === 0, T('조회서비스가 403(활용신청 전)이면 판정 불가 → 등록 허용·verified=0'));
    // 이름 검색(/api/restaurants)은 일반음식점만 그대로
    const searched = [];
    globalThis.fetch = async (url) => { searched.push(new URL(String(url)).pathname); return new Response(JSON.stringify({ response: { header: { resultCode: '00' }, body: { items: { item: [] } } } }), { status: 200 }); };
    await callRaw(store, env, 'GET', '/api/restaurants?zip=05021');
    ok(searched.length >= 1 && searched.every(p => p === '/general_restaurants/info'), T('이름·우편번호 검색(/api/restaurants)은 일반음식점만 — 바뀌지 않음'));
  } finally { globalThis.fetch = realFetch; }
}

// 서비스 종료판(server/ended/worker.js, PROTOCOL §10) — 모든 경로·메서드에 410 + 정확한 본문·CORS, OPTIONS 204.
async function endedSuite() {
  const T = (m) => '[종료판] ' + m;
  const ended = (await import('../server/ended/worker.js')).default;
  const paths = ['/api/registered?ids=__diag_alive', '/api/inbox-count?restaurant_id=3040000-101-2017-00034', '/api/register-key', '/api/challenge', '/api/submit',
    '/api/ledger-backup', '/api/ledger-backup/seg', '/api/agency/request-otp', '/api/agency/keychecks', '/api/admin/dashboard', '/api/feedback', '/api/nope', '/', '/index.html'];
  const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'];
  const bad = [];
  let n = 0;
  for (const pth of paths) for (const m of methods) {
    const body = (m === 'POST' || m === 'PUT' || m === 'PATCH') ? (n % 2 ? '{"restaurant_id":"x"}' : '{broken') : undefined;
    const rr = await ended.fetch(new Request('https://prepaid-relay.example.workers.dev' + pth, { method: m, headers: { 'content-type': 'application/json', Origin: 'https://app.bapjangbu.com' }, body }), { ENDED_AT: '2027-06-30' });
    n++;
    const txt = m === 'HEAD' ? '' : await rr.text();
    const okBody = m === 'HEAD' || txt === '{"error":"service_ended","ended_at":"2027-06-30"}';
    const okHdr = rr.headers.get('content-type') === 'application/json; charset=utf-8' && rr.headers.get('access-control-allow-origin') === '*' && rr.headers.get('cache-control') === 'no-store';
    if (rr.status !== 410 || !okBody || !okHdr) bad.push(m + ' ' + pth + ' ' + rr.status);
  }
  ok(bad.length === 0, T(n + '개 경로·메서드 전부 410 + 본문 {"error":"service_ended","ended_at"} 정확 + Content-Type·ACAO *·no-store' + (bad.length ? ' — ' + bad.join(' | ') : '')));
  const op = await ended.fetch(new Request('https://prepaid-relay.example.workers.dev/api/submit', { method: 'OPTIONS', headers: { Origin: 'https://agency.bapjangbu.com', 'Access-Control-Request-Method': 'POST' } }), {});
  ok(op.status === 204 && op.headers.get('access-control-allow-origin') === '*' && op.headers.get('access-control-allow-methods') === 'GET, POST, OPTIONS'
    && op.headers.get('access-control-allow-headers') === 'Content-Type, X-Auth-Token, X-Agency-Token' && op.headers.get('access-control-max-age') === '86400' && (await op.text()) === '',
    T('OPTIONS → 204 + 계약의 CORS 머리글 4개'));
  const noVar = await ended.fetch(new Request('https://x.example/api/registered?ids=__diag_alive'), {});
  const tNo = await noVar.text();
  const badVar = await ended.fetch(new Request('https://x.example/api/registered'), { ENDED_AT: '2027/06/30' });
  const tBad = await badVar.text();
  const sp = await ended.fetch(new Request('https://x.example/api/registered'), { ENDED_AT: ' 2027-06-30 ' });
  ok(noVar.status === 410 && tNo === '{"error":"service_ended"}' && badVar.status === 410 && tBad === '{"error":"service_ended"}' && (await sp.text()) === '{"error":"service_ended","ended_at":"2027-06-30"}',
    T('ENDED_AT이 비었거나 날짜 꼴이 아니면 ended_at 없이 {"error":"service_ended"}만(날짜를 지어내지 않음, 보완 V1) — 앞뒤 공백은 다듬음'));
  const { kstDate } = await import('../server/ended/worker.js');
  ok(kstDate(Date.parse('2026-12-31T15:00:00Z')) === '2027-01-01' && kstDate(Date.parse('2026-12-31T14:59:59Z')) === '2026-12-31', T('한국 날짜 경계(UTC 15시 = KST 자정)'));
  const fsE = await import('node:fs');
  const toml = fsE.readFileSync(new URL('../server/ended/wrangler.ended.toml', import.meta.url), 'utf8');
  ok(/^name = "prepaid-relay"$/m.test(toml) && /^main = "worker.js"$/m.test(toml) && !/d1_databases/.test(toml) && /^crons = \[\]$/m.test(toml) && /wrangler deploy -c wrangler\.ended\.toml/.test(toml),
    T('ended/wrangler.ended.toml: 이름은 운영판과 같고(prepaid-relay), D1 바인딩 없음, cron 빈 목록, 머리 주석에 -c 사용법'));
  ok(!fsE.existsSync(new URL('../server/ended/wrangler.toml', import.meta.url)) && fsE.existsSync(new URL('../server/wrangler.toml', import.meta.url)),
    T('server/ended/에 wrangler.toml이 없다 — 그 폴더에서 그냥 wrangler deploy를 해도 종료판이 올라가지 않는다(보완 V1)'));
}

// 옛 클라이언트 호환(2026-12 보안 수정 서버): 지금 라이브의 음식점 앱(beta.65)·담당자 웹이 보내는 요청 모양 그대로가
// 예전과 같은 답(상태 코드·응답 키·값)을 받는가. 응답에 새 필드가 붙는 곳(inbox-count의 registered·확인 기록의 mine 등)은
// "예전 키가 전부 그대로 있고 뜻이 같다"로 본다. 같은 단언을 수정 전 서버에서 돌려도 통과해야 한다(예전 동작의 기록).
async function compat65Suite(label, store) {
  const T = (m) => '[옛 클라이언트 호환 ' + label + '] ' + m;
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const keys = (o) => Object.keys(o || {}).sort().join(',');
  const hasKeys = (o, ks) => ks.every(k => Object.prototype.hasOwnProperty.call(o || {}, k));
  const catalogSearch = async (_env, region, q) => {
    const kw = String(q || '').trim();
    return [...publicCatalog].map(([restaurant_id, name]) => ({ restaurant_id, name, address: '서울 광진구', status: '영업/정상' })).filter(x => !kw || x.name.includes(kw));
  };
  const env = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '1', searchRestaurants: catalogSearch };
  const RID = '3040000-101-2099-' + (label === '메모리' ? '70001' : '70002'); // 라이브와 같은 관리번호 모양
  const kp = await genKeyPair(), spki = b64(await subtle.exportKey('spki', kp.publicKey));
  const tokApp = () => getAuthToken(store, env, RID, kp.privateKey);
  let r, jb;
  // ── 음식점 앱(beta.65): 등록·재시도·연락처 ──
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID, restaurant_name: '호환식당', public_key: spki, district: '서울특별시 광진구' });
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'ok' && jb.ok === true, T('앱 등록 200 {ok:true}'));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID, restaurant_name: '호환식당', public_key: spki, district: '서울특별시 광진구' });
  ok(r.status === 200 && keys(await jsonOf(r)) === 'ok', T('앱 등록 재시도(같은 열쇠) 200 {ok:true}'));
  r = await call(store, env, 'POST', '/api/challenge', { restaurant_id: RID });
  ok(r.status === 200 && keys(await jsonOf(r)) === 'challenge_ct', T('챌린지 200 {challenge_ct}'));
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RID, auth_token: await tokApp(), kakao_link: '', email: 'shop-compat@example.org' });
  ok(r.status === 200 && keys(await jsonOf(r)) === 'ok', T('연락처 200 {ok:true}'));
  // ── 담당자 웹: 인증·가게 찾기·공개키·확인 기록·제출·로그아웃 ──
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: 'compat' + label.length + '@gwangjin.go.kr' });
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'dev_otp,ok', T('담당자 인증번호 요청 200 {ok, dev_otp}(dev)'));
  r = await call(store, env, 'POST', '/api/agency/verify-otp', { email: 'compat' + label.length + '@gwangjin.go.kr', otp: jb.dev_otp });
  jb = await jsonOf(r);
  const AT = jb.token;
  ok(r.status === 200 && keys(jb) === 'token' && typeof AT === 'string', T('담당자 인증 200 {token}'));
  const H = { 'X-Agency-Token': AT };
  r = await call(store, env, 'GET', '/api/restaurants?q=' + encodeURIComponent('호환식당'));
  jb = await jsonOf(r);
  ok(r.status === 200 && Array.isArray(jb) && jb.some(x => x.restaurant_id === RID), T('가게 이름 검색 200 [..]'));
  r = await call(store, env, 'GET', '/api/registered?ids=' + RID + ',3040000-101-2099-79999');
  ok(r.status === 200 && JSON.stringify(await jsonOf(r)) === JSON.stringify([RID]), T('registered 200 [등록된 id만]'));
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  jb = await jsonOf(r);
  const rl = (jb.restaurants || []).find(x => x.restaurant_id === RID);
  ok(r.status === 200 && keys(jb) === 'restaurants' && rl && keys(rl) === 'district,registered_at,restaurant_id,restaurant_name,verified', T('관할 목록 200 {restaurants:[{restaurant_id,restaurant_name,district,registered_at,verified}]}'));
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID);
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'contact,public_key,restaurant_id' && jb.public_key === spki && jb.contact.email === 'shop-compat@example.org', T('공개키 200 {restaurant_id, public_key, contact}'));
  const fp = (() => { return null; })();
  void fp;
  const KCQ = '/api/agency/keychecks?institution=' + encodeURIComponent('광진구청') + '&department=' + encodeURIComponent('재무과');
  r = await callH(store, env, 'GET', KCQ, undefined, H);
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'keychecks' && Array.isArray(jb.keychecks) && jb.keychecks.length === 0, T('확인 기록 조회(처음) 200 {keychecks:[]}'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: RID, fingerprint: '0000-0000' }, H);
  jb = await jsonOf(r);
  const cur = jb.current;
  ok(r.status === 409 && jb.error === 'fingerprint_mismatch' && /^[0-9A-F]{4}-[0-9A-F]{4}$/.test(cur || ''), T('지문이 틀리면 409 fingerprint_mismatch {current}'));
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '광진구청', department: '재무과', restaurant_id: RID, fingerprint: cur }, H);
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.ok === true && jb.fingerprint === cur, T('확인 기록 저장 200 {ok:true, fingerprint}'));
  r = await callH(store, env, 'GET', KCQ, undefined, H);
  jb = await jsonOf(r);
  const kc = (jb.keychecks || [])[0];
  ok(r.status === 200 && jb.keychecks.length === 1 && hasKeys(kc, ['restaurant_id', 'fingerprint', 'checked_at']) && kc.restaurant_id === RID && kc.fingerprint === cur && typeof kc.checked_at === 'number',
    T('확인 기록 조회 200 — 예전 세 칸(restaurant_id·fingerprint·checked_at) 그대로'));
  const items = [{ name: '김호환', dept: '재무과', amount: 90000 }];
  const pub = await subtle.importKey('spki', unb64(spki), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const blob = await encryptBlob(items, pub);
  const bh = await batchHash(items);
  const body = { summary: { institution: '광진구청', department: '재무과', restaurant_id: RID, restaurant_name: '호환식당', year_month: '2026-12', total_amount: 90000, member_count: 1, batch_hash: bh, submission_id: 'compat-sub-' + label.length + '-0001' }, blob: { restaurant_id: RID, ciphertext: blob }, consent: { institution: '광진구청', department: '재무과', year_month: '2026-12' } };
  r = await callH(store, env, 'POST', '/api/submit', body, H);
  jb = await jsonOf(r);
  const sid = jb.summary_id;
  ok(r.status === 200 && keys(jb) === 'summary_id', T('명단 제출 200 {summary_id}'));
  r = await callH(store, env, 'POST', '/api/submit', body, H);
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'deduped,status,summary_id' && jb.summary_id === sid && jb.deduped === true && jb.status === 'PENDING', T('같은 접수번호 재전송 200 {summary_id, deduped, status}'));
  r = await call(store, env, 'POST', '/api/submit', body);
  ok(r.status === 401 && (await jsonOf(r)).error === 'agency_auth_required', T('토큰 없는 제출 401 agency_auth_required'));
  // ── 음식점 앱: 새 명단 확인·수신함·승인 ──
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RID);
  jb = await jsonOf(r);
  ok(r.status === 200 && jb.count === 1, T('새 명단 개수 200 {count:1}(옛 앱은 count만 읽는다)'));
  r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + RID + '&auth_token=' + encodeURIComponent(await tokApp()));
  jb = await jsonOf(r);
  const it = Array.isArray(jb) ? jb[0] : null;
  ok(r.status === 200 && it && keys(it) === 'ciphertext,status,summary,summary_id' && keys(it.summary) === 'agency_domain,created_at,department,institution,member_count,restaurant_id,restaurant_name,total_amount,year_month'
    && it.summary.agency_domain === 'gwangjin.go.kr', T('수신함 200 — 항목·요약 키 그대로(agency_domain 포함)'));
  const dec = it ? await decryptBlob(it.ciphertext, kp.privateKey) : null;
  ok(!!dec && dec.items.length === 1 && dec.items[0].name === '김호환', T('수신함 암호문을 가게 열쇠로 풀면 명단 그대로'));
  r = await call(store, env, 'POST', '/api/approve', { summary_id: sid, status: 'APPROVED', restaurant_id: RID, auth_token: await tokApp() });
  ok(r.status === 200 && keys(await jsonOf(r)) === 'ok', T('승인 200 {ok:true}'));
  r = await call(store, env, 'POST', '/api/approve', { summary_id: sid, status: 'APPROVED', restaurant_id: RID, auth_token: await tokApp() });
  ok(r.status === 409 && (await jsonOf(r)).error === 'already_processed', T('재승인 409 already_processed(통보 재시도 경로)'));
  // ── 음식점 앱: 서버 백업(조각·머리·목록·받기·삭제) ──
  const gen = 'gCOMPAT' + label.length + '0001';
  for (const n of [0, 500]) {
    r = await call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RID, auth_token: await tokApp(), gen, seg_no: n, blob: 'Q'.repeat(57000), blob_hash: 'ph' + n });
    jb = await jsonOf(r);
    if (!(r.status === 200 && keys(jb) === 'ok,updated_at')) break;
  }
  ok(r.status === 200 && keys(jb) === 'ok,updated_at', T('백업 조각(장부 0·서명 500) 200 {ok, updated_at}'));
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RID, auth_token: await tokApp(), blob: 'HEADCOMPAT', blob_hash: 'hc', gen, seg_count: 1 });
  ok(r.status === 200 && keys(await jsonOf(r)) === 'ok', T('백업 머리(gen·seg_count) 200 {ok:true}'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/list', { restaurant_id: RID, auth_token: await tokApp() });
  jb = await jsonOf(r);
  ok(r.status === 200 && (jb.segments || []).length === 2 && keys(jb.segments[0]) === 'blob_hash,gen,seg_no,size,updated_at', T('조각 목록 200 {segments:[{gen,seg_no,blob_hash,updated_at,size}]}'));
  r = await call(store, env, 'POST', '/api/ledger-backup/seg/get', { restaurant_id: RID, auth_token: await tokApp(), gen, seg_nos: [0, 500] });
  jb = await jsonOf(r);
  ok(r.status === 200 && (jb.segments || []).length === 2 && jb.segments[0].blob.length === 57000, T('조각 받기 200'));
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RID, auth_token: await tokApp() });
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'blob,blob_hash,updated_at' && jb.blob === 'HEADCOMPAT', T('백업 머리 받기 200 {blob, blob_hash, updated_at}'));
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RID, auth_token: await tokApp() });
  ok(r.status === 200 && keys(await jsonOf(r)) === 'ok', T('백업 삭제 200 {ok:true}'));
  // ── 음식점 앱: 등록 해제·되돌리기(구버전 호환 경로) ──
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID, auth_token: await tokApp() });
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'backup_kept_until,ok', T('등록 해제 200 {ok, backup_kept_until}'));
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RID);
  ok(r.status === 200 && (await jsonOf(r)).count === 0, T('해제 뒤 새 명단 개수 200 {count:0}'));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID, restaurant_name: '호환식당', public_key: spki, district: '서울특별시 광진구' });
  jb = await jsonOf(r);
  ok(r.status === 200 && keys(jb) === 'ok,reactivated' && jb.reactivated === true, T('같은 열쇠·같은 상호 되돌리기(토큰 없음) 200 {ok, reactivated}'));
  r = await call(store, env, 'POST', '/api/feedback', { role: '음식점', message: '잘 쓰고 있어요' });
  ok(r.status === 200 && keys(await jsonOf(r)) === 'ok', T('의견 보내기 200 {ok:true}'));
  r = await callH(store, env, 'POST', '/api/agency/logout', undefined, H);
  ok(r.status === 200 && keys(await jsonOf(r)) === 'ok', T('담당자 로그아웃 200 {ok:true}'));
}

// ══════════════════════════════════════════════════════════════════════════
// 보완(V1, 2026-12-16): 적대 검증 지적 반영 — 메모리·D1 양쪽.
//   F-1 전체 백업 합계를 쓰기·지우기 배치 안에서 고치기(경합) · F-2 진단 id 하루 상한 · F-3 IP당 하루 새 가게 상한
//   F-4 수신함 상한(보낸 사람 10 · 조직 도메인 30 · 가게 60) · F-6 가게 이름 칸 = 등록 상호면 통과 · R-2 정규 DER · R-3 필터 표기
// ══════════════════════════════════════════════════════════════════════════
function derTlvH(tag, body, longLen) {
  const n = body.length;
  let len;
  if (longLen) len = [0x82, (n >> 8) & 0xff, n & 0xff];
  else if (n < 0x80) len = [n];
  else { const o = []; let x = n; while (x > 0) { o.unshift(x & 0xff); x = Math.floor(x / 256); } len = [0x80 | o.length, ...o]; }
  return [tag, ...len, ...body];
}
// n·e(바이트)로 SPKI를 만든다. opts: eZeros(e 앞 0 바이트 수), nExtraZero(n 앞 0 하나 더), eLongLen(e 길이를 긴 꼴로)
function spkiFrom(nBytes, eBytes, opts = {}) {
  let n = Array.from(nBytes); if (n[0] & 0x80) n = [0, ...n]; if (opts.nExtraZero) n = [0, ...n];
  let e = Array.from(eBytes); if (e[0] & 0x80) e = [0, ...e]; for (let i = 0; i < (opts.eZeros || 0); i++) e = [0, ...e];
  const key = derTlvH(0x30, [...derTlvH(0x02, n), ...derTlvH(0x02, e, opts.eLongLen)]);
  const algId = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  return Buffer.from(derTlvH(0x30, [...algId, ...derTlvH(0x03, [0, ...key])])).toString('base64');
}
async function secV1Suite(label, store, tw, W) {
  const T = (m) => '[보완 V1 ' + label + '] ' + m;
  const P = label === '메모리' ? 'V1M-' : 'V1D-';
  const jsonOf = async (resp) => { try { return await resp.json(); } catch (_) { return {}; } };
  const catalogSearch = async (_env, region, q) => {
    const kw = String(q || '').trim();
    return [...publicCatalog].map(([restaurant_id, name]) => ({ restaurant_id, name, address: '서울 광진구', status: '영업/정상' })).filter(x => !kw || x.name.includes(kw));
  };
  const env = { ALLOW_ORIGIN: '*', AUTH_MODE: 'dev', REQUIRE_AGENCY_AUTH: '1', searchRestaurants: catalogSearch };
  const mk = async () => { const kp = await genKeyPair(); return { kp, spki: b64(await subtle.exportKey('spki', kp.publicKey)) }; };
  const reg = (rid, k, extra = {}, e = env, hdr) => { seedStore(rid, extra.restaurant_name || ('보완식당' + rid.slice(-5)));
    return callH(store, e, 'POST', '/api/register-key', { restaurant_id: rid, restaurant_name: '보완식당' + rid.slice(-5), public_key: k.spki, district: '서울특별시 광진구', ...extra }, hdr); };
  const tok = async (rid, k, e = env) => { try { return await getAuthToken(store, e, rid, k.kp.privateKey); } catch (_) { return 'no-token'; } };
  const cipher = { encKey: 'QQ==', iv: 'QQ==', ct: 'QQ==' };
  const agencyTok = async (email, e = env) => {
    const otp = (await jsonOf(await call(store, e, 'POST', '/api/agency/request-otp', { email }))).dev_otp;
    return (await jsonOf(await call(store, e, 'POST', '/api/agency/verify-otp', { email, otp }))).token;
  };
  const submitAs = (token, rid, sid, extra = {}, e = env) => callH(store, e, 'POST', '/api/submit', {
    summary: { institution: '광진구청', department: '재무과', restaurant_id: rid, restaurant_name: '보완식당' + rid.slice(-5), year_month: '2026-12', total_amount: 10000, member_count: 1, batch_hash: 'h-' + sid, submission_id: sid, ...extra },
    blob: { restaurant_id: rid, ciphertext: cipher }
  }, token ? { 'X-Agency-Token': token } : {});
  let r, jb;

  // ── F-1 전체 합계 경합: 머리 교체가 지울 옛 세대를 읽은 뒤·쓰기 전에, 같은 가게가 그 옛 세대 조각을 다시 쓴다 ──
  const RR = vid(P + 'RACE'), kR = await mk();
  await reg(RR, kR);
  const segUp = async (gen, n, len) => call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RR, auth_token: await tok(RR, kR), gen, seg_no: n, blob: 'A'.repeat(len), blob_hash: 'h' });
  for (let n = 0; n < 4; n++) await segUp('gen0OLD00000', n, 30000);
  const gaps = [];
  const orig = store.segGenStats;
  try {
    for (let round = 1; round <= 3; round++) {
      const old = Date.now() - 16 * 60000;
      for (const gname of ['gen0OLD00000', ...[1, 2, 3].map(i => 'genR' + i + '0000000')]) tw.setSegsUpdatedAt(RR, gname, old);
      const g = 'genR' + round + '0000000';
      await segUp(g, 0, 1000);
      const tHead = await tok(RR, kR), tSeg = await tok(RR, kR);
      let injected = false;
      store.segGenStats = async (rid) => {
        const st = await orig.call(store, rid);
        if (!injected) { injected = true; await call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RR, auth_token: tSeg, gen: 'gen0OLD00000', seg_no: 0, blob: 'A'.repeat(30000), blob_hash: 'h' }); }
        return st;
      };
      r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RR, auth_token: tHead, blob: 'H'.repeat(1000), blob_hash: 'x', gen: g, seg_count: 1 });
      store.segGenStats = orig;
      gaps.push(r.status + ':' + (tw.realBackupTotal() - tw.counter('backup_chars_total')));
    }
  } finally { store.segGenStats = orig; }
  ok(gaps.every(x => x === '200:0'), T('F-1 경합(옛 세대 조각 재업로드가 머리 교체 사이에 끼어듦) 3회 — 합계 행 = 실제 합계(상태:차이) ' + gaps.join(' ')));
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RR, auth_token: await tok(RR, kR) });
  ok(r.status === 200 && tw.counter('backup_chars_total') === tw.realBackupTotal(), T('F-1 백업 삭제 뒤에도 합계 행 = 실제 합계'));
  // 인수(보관 칸으로 옮김)와 고아 비우기·일일 정리 삭제도 합계를 맞게 유지(정리 회차의 재계산 전 값으로 본다)
  const RA = vid(P + 'ARCH'), kA = await mk(), kA2 = await mk();
  await reg(RA, kA);
  await call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RA, auth_token: await tok(RA, kA), gen: 'genARCH0001', seg_no: 0, blob: 'B'.repeat(5000), blob_hash: 'h' });
  await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RA, auth_token: await tok(RA, kA), blob: 'H'.repeat(300), blob_hash: 'h', gen: 'genARCH0001', seg_count: 1 });
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RA, auth_token: await tok(RA, kA) });
  r = await reg(RA, kA2);
  ok(r.status === 200 && tw.archiveCount(RA) === 1 && tw.counter('backup_chars_total') === tw.realBackupTotal(), T('F-1 다른 열쇠 인수(옛 백업 → 보관 칸) 뒤 합계 = 실제(보관 칸도 합계에 든다)'));
  // 일일 정리의 삭제(보관 칸 30일)는 그 배치 안에서 뺀다 — 재계산 단계를 막고 본다
  tw.setCounter('backup_chars_total', tw.realBackupTotal());
  const crA = await store.cleanupTTL(Date.now() + 31 * 24 * 60 * 60 * 1000, { skipRecompute: true });
  ok(crA.archivesPurged >= 1 && crA.backupTotal === null && tw.counter('backup_chars_total') === tw.realBackupTotal(), T('F-1 일일 정리의 보관 칸 삭제가 같은 배치에서 합계를 뺀다(재계산 없이도 실제와 같음)'));

  // 휴지통 30일 비우기·고아 조각 정리도 같은 배치에서 뺀다(재계산 없이 본다)
  const RD = vid(P + 'DEREG'), kD = await mk(), RO = vid(P + 'ORPH'), kO = await mk();
  await reg(RD, kD); await reg(RO, kO);
  await call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RD, auth_token: await tok(RD, kD), gen: 'genDEREG001', seg_no: 0, blob: 'D'.repeat(4000), blob_hash: 'h' });
  await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RD, auth_token: await tok(RD, kD), blob: 'H'.repeat(200), blob_hash: 'h', gen: 'genDEREG001', seg_count: 1 });
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RD, auth_token: await tok(RD, kD) });
  tw.setDeregAt(RD, Date.now() - 31 * 24 * 60 * 60 * 1000);
  for (const [gname, n] of [['genORPHOLD1', 0], ['genORPHNEW1', 0]]) await call(store, env, 'POST', '/api/ledger-backup/seg', { restaurant_id: RO, auth_token: await tok(RO, kO), gen: gname, seg_no: n, blob: 'O'.repeat(3000), blob_hash: 'h' });
  tw.setSegsUpdatedAt(RO, 'genORPHOLD1', Date.now() - 15 * 24 * 60 * 60 * 1000);
  tw.setCounter('backup_chars_total', tw.realBackupTotal());
  const crD = await store.cleanupTTL(Date.now(), { skipRecompute: true });
  ok(crD.purgedDeregistered >= 1 && crD.orphanSegments >= 1 && crD.backupTotal === null && !tw.hasHead(RD) && tw.counter('backup_chars_total') === tw.realBackupTotal(),
    T('F-1 휴지통 30일 비우기·고아 조각 정리도 같은 배치에서 합계를 뺀다(재계산 없이 실제와 같음)'));

  // ── 챌린지 토큰 모양(계약, PROTOCOL §4.1): 일반·보관 칸 챌린지를 푼 값이 32바이트 표준 base64(44자, 끝 '=') ──
  const TOKEN_RE = /^[A-Za-z0-9+/]{43}=$/;
  const RT = vid(P + 'TOKSHAPE'), kT = await mk();
  await reg(RT, kT);
  const toks = [];
  for (let i = 0; i < 20; i++) toks.push(await tok(RT, kT));
  ok(toks.every(x => TOKEN_RE.test(x)), T('챌린지 토큰 20개 모두 /^[A-Za-z0-9+/]{43}=$/ — 1.0 앱이 돌려보내는 모양(계약)'));
  // 보관 칸 챌린지: 새 가게를 만들어 해제 → 다른 열쇠 인수로 옛 열쇠의 보관 칸을 만든 뒤 옛 열쇠로 챌린지를 받는다
  const RT2 = vid(P + 'TOKARC'), kT2 = await mk(), kT3 = await mk();
  await reg(RT2, kT2);
  await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RT2, auth_token: await tok(RT2, kT2), blob: 'H'.repeat(100), blob_hash: 'h' });
  await call(store, env, 'POST', '/api/deregister', { restaurant_id: RT2, auth_token: await tok(RT2, kT2) });
  await reg(RT2, kT3);
  const arcToks = [];
  for (let i = 0; i < 5; i++) {
    const rr = await call(store, env, 'POST', '/api/ledger-archive/challenge', { restaurant_id: RT2, public_key: kT2.spki });
    const j = await jsonOf(rr);
    arcToks.push(rr.status === 200 ? decU.decode(await subtle.decrypt({ name: 'RSA-OAEP' }, kT2.kp.privateKey, unb64(j.challenge_ct))) : 'status-' + rr.status);
  }
  ok(arcToks.every(x => TOKEN_RE.test(x)), T('보관 칸 챌린지 토큰 5개도 같은 모양 — ' + arcToks.map(x => x.length).join(',')));

  // ── F-2·F-3 등록 하루 상한 ──
  const envReg = { ...env, REGISTER_DIAG_DAILY_MAX: '2', REGISTER_IP_DAILY_MAX: '2', REGISTER_DAILY_MAX: '3' };
  const day = new Date().toISOString().slice(0, 10);
  tw.setCounter('reg_new_' + day, 0); tw.setCounter('reg_diag_' + day, 0);
  const dg = [];
  for (let i = 0; i < 3; i++) { const rr = await call(store, envReg, 'POST', '/api/register-key', { restaurant_id: '__diag_' + P + 'cap' + i, restaurant_name: '진단', public_key: (await mk()).spki }); dg.push(rr.status); if (i === 2) jb = await jsonOf(rr); }
  ok(dg[0] === 200 && dg[1] === 200 && dg[2] === 429 && jb.error === 'register_daily_limit' && jb.scope === 'all' && jb.max === 2, T('F-2 진단 id도 따로 하루 상한(시험 2): 3번째 429 register_daily_limit(scope all) — ' + dg.join(',')));
  const IP1 = { 'CF-Connecting-IP': '198.51.100.' + (label === '메모리' ? '71' : '72') }, IP2 = { 'CF-Connecting-IP': '198.51.100.' + (label === '메모리' ? '81' : '82') };
  const RG = [1, 2, 3, 4, 5].map(i => vid(P + 'IPREG' + i));
  const g1 = (await reg(RG[0], await mk(), {}, envReg, IP1)).status, g2 = (await reg(RG[1], await mk(), {}, envReg, IP1)).status;
  r = await reg(RG[2], await mk(), {}, envReg, IP1);
  jb = await jsonOf(r);
  ok(g1 === 200 && g2 === 200 && r.status === 429 && jb.error === 'register_daily_limit' && jb.scope === 'ip' && jb.max === 2 && !tw.hasKey(RG[2]),
    T('F-3 한 IP의 하루 새 가게 상한(시험 2): 3번째 429 register_daily_limit(scope ip) — 전체 예산은 쓰지 않음'));
  const g4 = (await reg(RG[3], await mk(), {}, envReg, IP2)).status;
  r = await reg(RG[4], await mk(), {}, envReg, IP2);
  jb = await jsonOf(r);
  ok(g4 === 200 && r.status === 429 && jb.scope === 'all' && jb.max === 3, T('F-3 다른 IP는 따로 세고, 전체 상한(시험 3)에 닿으면 scope all'));
  const ipNames = tw.counterNames().filter(n => n.startsWith('reg_ip_'));
  ok(ipNames.length >= 1 && ipNames.every(n => !n.includes('198.51.100') && /^reg_ip_\d{4}-\d{2}-\d{2}_[0-9a-f]{16}$/.test(n)), T('F-3 IP는 저장하지 않는다 — 카운터 이름은 날짜 + 해시 16자 ' + ipNames.slice(0, 2).join(',')));
  tw.setCounter('reg_ip_2000-01-01_0123456789abcdef', 1);
  await store.cleanupTTL(Date.now());
  ok(tw.counter('reg_ip_2000-01-01_0123456789abcdef') === 0 && tw.counterNames().some(n => n.startsWith('reg_ip_' + day)), T('F-3 일일 정리가 지난 날의 IP 카운터를 지우고 오늘 것은 남김'));

  // ── F-4 수신함 상한: 보낸 사람 10 · 조직 도메인 30 · 가게 60 ──
  const RQ = vid(P + 'INBOX'), kQ = await mk();
  await reg(RQ, kQ);
  const ten = [];
  for (let i = 0; i < 11; i++) ten.push(await agencyTok('dept' + i + '-v1' + label.length + '@gwangjin.go.kr'));
  const st11 = [];
  for (let i = 0; i < 11; i++) st11.push((await submitAs(ten[i], RQ, 'v1-gj-' + String(i).padStart(3, '0'))).status);
  ok(st11.every(s => s === 200), T('F-4 같은 구청(gwangjin.go.kr)의 서로 다른 과 담당자 11명이 같은 가게로 한 건씩 — 11번째도 200 — ' + st11.join(',')));
  const subs = [];
  for (let i = 0; i < 6; i++) subs.push(await agencyTok('x' + i + '-v1' + label.length + '@s' + i + '.evil' + (label === '메모리' ? 'm' : 'd') + '.or.kr'));
  let evilOk = 0;
  for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) { const rr = await submitAs(subs[i], RQ, 'v1-ev-' + i + '-' + k); if (rr.status === 200) evilOk++; else jb = await jsonOf(rr); }
  ok(evilOk === 30 && jb.error === 'too_many_pending' && jb.scope === 'domain' && jb.max === 30, T('F-4 하위 도메인 6개(s0~s5.evil…or.kr)는 한 조직 — 30건에서 429(scope domain) — 성공 ' + evilOk));
  r = await submitAs(ten[0], RQ, 'v1-gj-after');
  ok(r.status === 200, T('F-4 다른 조직이 30건을 채워도 구청 담당자는 계속 200(가게 전체 ' + tw.pendingCount(RQ) + '/60)'));
  ok(typeof W.orgDomainOf === 'function' && W.orgDomainOf('a.b.gwangjin.go.kr') === 'gwangjin.go.kr' && W.orgDomainOf('x.korea.kr') === 'korea.kr' && W.orgDomainOf('korea.kr') === 'korea.kr'
    && W.orgDomainOf('s1.evil.or.kr') === 'evil.or.kr' && W.orgDomainOf('snu.ac.kr') === 'snu.ac.kr' && W.orgDomainOf('mail.snu.ac.kr') === 'snu.ac.kr', T('F-4 조직 도메인 규칙(go·or·ac.kr은 끝 3라벨, korea.kr은 2라벨)'));

  // ── F-6 가게 이름 칸 = 등록 상호면 연락처 필터를 건너뜀 ──
  const RN = vid(P + 'NAME'), kN = await mk();
  const odd = '02-123-4567 김밥';
  await reg(RN, kN, { restaurant_name: odd });
  const AGN = await agencyTok('name-v1' + label.length + '@gwangjin.go.kr');
  r = await submitAs(AGN, RN, 'v1-name-1', { restaurant_name: '02-123-4567  김밥' });
  ok(r.status === 200, T('F-6 등록 상호가 연락처 꼴이어도 그 가게로 보낼 때 같은 상호면 200(정규화 비교)'));
  r = await submitAs(AGN, RN, 'v1-name-2', { restaurant_name: '010-1234-5678 김밥' });
  ok(r.status === 400 && (await jsonOf(r)).error === 'pii_in_field', T('F-6 등록 상호와 다르고 연락처 꼴이면 400 pii_in_field'));

  // ── R-2 정규 DER ──
  const nodeCrypto = await import('node:crypto');
  const { publicKey } = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const nB = Buffer.from(jwk.n, 'base64url'), eB = Buffer.from(jwk.e, 'base64url');
  const canon = spkiFrom(nB, eB);
  const variants = { e앞0: spkiFrom(nB, eB, { eZeros: 1 }), n앞0추가: spkiFrom(nB, eB, { nExtraZero: true }), e긴꼴길이: spkiFrom(nB, eB, { eLongLen: true }) };
  const vr = [];
  for (const [vi, [nm, spki]] of Object.entries(variants).entries()) {
    const rr = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid(P + 'DERV' + vi), restaurant_name: '정규식당', public_key: spki });
    vr.push(nm + ':' + rr.status + ':' + (await jsonOf(rr)).error);
  }
  ok(vr.every(x => x.endsWith(':400:invalid_public_key')), T('R-2 같은 열쇠의 비정규 DER(앞 0·긴 꼴 길이)은 새 등록 400 invalid_public_key — ' + vr.join(' ')));
  seedStore(vid(P + 'DERC'), '정규식당');
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid(P + 'DERC'), restaurant_name: '정규식당', public_key: canon });
  ok(r.status === 200, T('R-2 같은 열쇠의 정규 DER은 200'));
  let wcOk = 0;
  for (let i = 0; i < 8; i++) {
    const kp = await subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
    if (W.strictRsaPublicKey && W.strictRsaPublicKey(b64(await subtle.exportKey('spki', kp.publicKey)))) wcOk++;
  }
  ok(wcOk === 8, T('R-2 앱이 만드는 열쇠(WebCrypto RSA-OAEP 2048 spki) 8개 모두 엄격 검사 통과 — ' + wcOk));
}

// R-3 연락처 필터 표기(단위) + 기관·부서 이름 전수 오탐 검사(agency-index.json·agency-depts/*.json·agency-departments.json)
async function filterUnit(W) {
  const T = (m) => '[보완 V1 필터] ' + m;
  const h = W.hasPersonalContact;
  if (typeof h !== 'function') { ok(false, T('hasPersonalContact를 내보내지 않음')); return; }
  const bad = ['010–1234–5678', '010—1234—5678', '010ㅡ1234ㅡ5678', '010/1234/5678', '010 - 1234 - 5678', '0 1 0 1 2 3 4 5 6 7 8', '010 12345678', '02–123–4567', '010−1234−5678', 'abc(at)korea.kr', 'abc [at] korea.kr', 'abc (AT) korea.kr'];
  const miss = bad.filter(x => !h(x));
  ok(miss.length === 0, T('대시류·ㅡ·/·숫자 사이 공백·(at) 표기 ' + bad.length + '개 모두 연락처로 봄' + (miss.length ? ' — 놓침 ' + JSON.stringify(miss) : '')));
  const good = ['1388청소년상담복지센터', '제2별관 재무과', '3·1운동기념관', '서울특별시 120다산콜재단', '119안전센터', '1004치킨', '010 카페', '1588-1234 콜센터식당', '2026년 지원과', '도시재생/공원과', '제1 2 3 별관', '청사 2층 201호', '(at)카페', '광진구청 010팀', '5·18민주화운동기록관', '6/25참전기념관', '제3-1 회의실'];
  const fp = good.filter(h);
  ok(fp.length === 0, T('정상 이름 ' + good.length + '개 오탐 0' + (fp.length ? ' — ' + JSON.stringify(fp) : '')));
  const fs = await import('node:fs');
  const names = new Set();
  const walk = (o) => { if (typeof o === 'string') names.add(o); else if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') Object.values(o).forEach(walk); };
  walk(JSON.parse(fs.readFileSync(new URL('../agency-index.json', import.meta.url), 'utf8')));
  for (const f of fs.readdirSync(new URL('../agency-depts/', import.meta.url))) walk(JSON.parse(fs.readFileSync(new URL('../agency-depts/' + f, import.meta.url), 'utf8')));
  try { walk(JSON.parse(fs.readFileSync(new URL('../agency-departments.json', import.meta.url), 'utf8'))); } catch (_) { /* 없으면 건너뜀 */ }
  const hits = [...names].filter(h);
  ok(names.size > 2000 && hits.every(x => /:\/\//.test(x)), T('기관·부서 자료 전체 ' + names.size + '개 문자열 — 걸린 것은 이름이 아닌 웹 주소뿐(' + hits.length + '건: ' + hits.join(' | ') + ')'));
}

(async () => {
  const store = makeMemoryStore();
  const RID = vid('MGT-0001');
  const env = {
    ALLOW_ORIGIN: '*',
    AUTH_MODE: 'dev',
    REQUIRE_AGENCY_AUTH: '0',
    // 목 LOCALDATA: 실제 키/엔드포인트 대체. 카탈로그(publicCatalog)를 그대로 돌려주되
    // 이름 부분일치 필터만 적용한다(defaultSearch와 동일한 계약 — region은 선택).
    searchRestaurants: async (_env, region, q) => {
      const kw = String(q || '').trim();
      return [...publicCatalog].map(([restaurant_id, name]) =>
        ({ restaurant_id, name, address: '서울 강남구', status: '영업/정상' }))
        .filter(r => !kw || r.name.includes(kw));
    }
  };
  // 암호화 왕복이 필요 없는 시나리오용 더미 암호문. 2026-09부터 서버가 ciphertext를
  // 화이트리스트(alg?·encKey·iv·ct)로 검사하므로 **세 필수 키를 모두** 갖춰야 한다.
  const badCipher = { ct: 'x', encKey: 'y', iv: 'z' };

  // 1) 음식점 앱: 키페어 생성 → 공개키 등록
  const kp = await genKeyPair();
  const spki = b64(await subtle.exportKey('spki', kp.publicKey));
  let r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID, restaurant_name: '정식김밥', public_key: spki });
  ok(r.status === 200, '공개키 등록 200');

  // 2) 담당자 웹: 음식점 검색(지역 필수)
  r = await call(store, env, 'GET', '/api/restaurants?region=6110000&q=김밥');
  const found = await r.json();
  ok(Array.isArray(found) && found.length === 1 && found[0].restaurant_id === RID, '음식점 검색 프록시 결과');
  r = await call(store, env, 'GET', '/api/restaurants');
  ok(r.status === 400, '지역 누락 시 400(지역 필수)');
  // 우편번호 경로(2026-08 공공API 한글 조건 장애 우회, PROTOCOL §7.4): 5자리 숫자만 허용하고
  // 우편번호만으로도 검색이 성립해야 한다(상호 없이 후보 목록을 받는 흐름).
  r = await call(store, env, 'GET', '/api/restaurants?zip=05021');
  ok(r.status === 200, '우편번호만으로 검색 200');
  r = await call(store, env, 'GET', '/api/restaurants?zip=123');
  ok(r.status === 400, '우편번호 5자리가 아니면 400');

  // 3) 담당자 웹: 공개키 조회 → 명단 암호화 → 제출
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID);
  const pkj = await r.json();
  const pub = await subtle.importKey('spki', unb64(pkj.public_key), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const items = [
    { name: '김철수', dept: '세무과', amount: 90000 },
    { name: '김철수', dept: '세무과', amount: 90000 }, // 동명이인(접미사 누락)
    { name: '박영희', dept: '세무과', amount: 90000 }
  ];
  const blob = await encryptBlob(items, pub);
  const bh = await batchHash(items);
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 강남구', department: '세무과', restaurant_id: RID, restaurant_name: '정식김밥', year_month: '2026-07', total_amount: 270000, member_count: 3, batch_hash: bh },
    blob: { restaurant_id: RID, ciphertext: blob },
    consent: { institution: '서울특별시 강남구', department: '세무과', year_month: '2026-07' }
  });
  const sj = await r.json();
  ok(r.status === 200 && sj.summary_id, '제출 200 + summary_id');

  // 평문 PII 거부 가드
  r = await call(store, env, 'POST', '/api/submit', { summary: {}, blob: { ciphertext: { items: [{ name: '평문', amount: 1 }] } } });
  ok(r.status === 400, '평문 ciphertext 제출 거부(불변식)');

  // 4) 서버는 개인정보 평문 미저장 확인
  const dump = store._dump();
  const summaryHasNoNames = dump.summaries.every(s => !('items' in s) && !('name' in s) && typeof s.total_amount === 'number');
  ok(summaryHasNoNames, 'deposit_summary에 이름/개인금액 없음(총액·해시만)');
  const blobsAreCipher = dump.blobs.every(b => { const c = JSON.parse(b.ciphertext); return c.ct && c.encKey && !c.items; });
  ok(blobsAreCipher, 'encrypted_blob은 암호문만(평문 명단 없음)');

  // 5) 음식점 앱: 수신함 폴링 → 표시(이름 미열람)
  r = await inboxOf(store, env, RID, kp.privateKey);
  const inbox = await r.json();
  ok(inbox.length === 1 && inbox[0].summary.member_count === 3 && inbox[0].summary.total_amount === 270000, '수신함: 부서·총액·인원만 노출(이름 ❌)');

  // 6) 소유 증명 인증 전 구간: approve 무토큰 401 → 챌린지→복호화→approve 200 → 토큰 재사용 401
  r = await call(store, env, 'POST', '/api/approve', { summary_id: inbox[0].summary_id, status: 'APPROVED', restaurant_id: RID });
  ok(r.status === 401, 'approve: auth_token 없이 401(auth_required)');

  const authToken1 = await getAuthToken(store, env, RID, kp.privateKey);
  ok(typeof authToken1 === 'string' && authToken1.length > 0, '챌린지 발급 + 개인키 복호화로 auth_token 획득');
  r = await call(store, env, 'POST', '/api/approve', { summary_id: inbox[0].summary_id, status: 'APPROVED', restaurant_id: RID, auth_token: authToken1 });
  ok(r.status === 200, '개별 승인 200(소유 증명 통과)');

  r = await call(store, env, 'POST', '/api/approve', { summary_id: inbox[0].summary_id, status: 'APPROVED', restaurant_id: RID, auth_token: authToken1 });
  ok(r.status === 401, 'approve: 동일 auth_token 재사용 401(1회용 토큰)');

  // 복호화 + 무결성
  const plain = await decryptBlob(inbox[0].ciphertext, kp.privateKey);
  ok(plain.items.length === 3 && plain.items[0].name === '김철수', '음식점 앱 복호화 성공');
  const reHash = await batchHash(plain.items);
  ok(reHash === bh, 'batch_hash 재계산 일치(전송 변조 없음)');
  // 오라클 차단(§4.9): 수신함 요약에는 batch_hash가 실리지 않는다 — 서버가 가진 값을 되돌려주면
  // "이 명단이 맞나"를 서버에 물어볼 수 있는 확인 채널이 된다. 수신 측 검증은 blob 내부 값으로.
  ok(!('batch_hash' in inbox[0].summary), '수신함 요약에 batch_hash 없음(오라클 차단)');
  const changed = assignDuplicateSuffix(plain.items);
  ok(changed === 2 && plain.items[0].name === '김철수a' && plain.items[1].name === '김철수b', '동명이인 자동 보완(a/b)');

  // 변조 탐지: ct 1바이트 변경 → 복호화 실패 또는 해시 불일치
  let tamperCaught = false;
  try { const bad = { ...inbox[0].ciphertext, ct: inbox[0].ciphertext.ct.slice(0, -2) + (inbox[0].ciphertext.ct.slice(-2) === 'AA' ? 'BB' : 'AA') }; await decryptBlob(bad, kp.privateKey); } catch { tamperCaught = true; }
  ok(tamperCaught, '암호문 변조 시 복호화 실패(탐지)');

  // 승인 후 수신함 비워짐(PENDING 아님)
  r = await inboxOf(store, env, RID, kp.privateKey);
  ok((await r.json()).length === 0, '승인 후 수신함에서 제거');

  // 이미 처리된 summary를 '새' 유효 토큰으로 재승인 시도 → 인증은 통과하지만 상태 전이 가드에서 409
  const authToken1b = await getAuthToken(store, env, RID, kp.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: inbox[0].summary_id, status: 'APPROVED', restaurant_id: RID, auth_token: authToken1b });
  const rj409 = await r.json();
  ok(r.status === 409 && rj409.error === 'already_processed', 'approve: 이미 처리된 summary는 새 토큰으로도 409(상태 전이 가드)');

  // restaurant_id 불일치(다른 음식점이 남의 summary를 승인 시도) → 403
  const RIDX = vid('MGT-000X');
  const kpX = await genKeyPair();
  const spkiX = b64(await subtle.exportKey('spki', kpX.publicKey));
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDX, restaurant_name: '남의가게', public_key: spkiX });
  const authTokenX = await getAuthToken(store, env, RIDX, kpX.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: inbox[0].summary_id, status: 'APPROVED', restaurant_id: RIDX, auth_token: authTokenX });
  ok(r.status === 403, 'approve: summary의 restaurant_id와 불일치 시 403(auth_token은 소비되지 않음)');

  // 7) 담당자 등록 조회 + 음식점 등록 해제(선금 받기 중단, 인증 필요)
  r = await call(store, env, 'GET', '/api/registered?ids=' + RID + ',NOPE-999');
  ok((await r.json()).length === 1, '/api/registered: 등록된 것만 반환');
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID });
  ok(r.status === 401, 'deregister: auth_token 없이 401');
  const deregToken = await getAuthToken(store, env, RID, kp.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID, auth_token: deregToken });
  ok(r.status === 200, '등록 해제(선금 받기 중단) 200(소유 증명 통과)');
  ok((await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID)).status === 404, '해제 후 공개키 404(담당자 전송 불가)');
  r = await call(store, env, 'GET', '/api/registered?ids=' + RID);
  ok((await r.json()).length === 0, '해제 후 registered에서 제외');

  // 8) register-key 재등록 인증(감사 항목 1 갱신: 409 하드블록 → 소유 증명으로 대체)
  const RID3 = vid('MGT-0003');
  const kp3 = await genKeyPair();
  const spki3 = b64(await subtle.exportKey('spki', kp3.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID3, restaurant_name: '테스트', public_key: spki3 });
  ok(r.status === 200, 'register-key: 최초 등록 200(인증 불요)');

  const kp3b = await genKeyPair();
  const spki3b = b64(await subtle.exportKey('spki', kp3b.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID3, restaurant_name: '테스트', public_key: spki3b });
  ok(r.status === 401, 'register-key: 무인증 다른 키 재등록 401(auth_required)');

  const tok3 = await getAuthToken(store, env, RID3, kp3.privateKey);
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID3, restaurant_name: '테스트', public_key: spki3b, auth_token: tok3 });
  ok(r.status === 200, 'register-key: 기존 키 소유 증명 후 다른 키로 재등록 200');

  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID3, restaurant_name: '테스트', public_key: spki3b });
  ok(r.status === 200, 'register-key: 재등록(동일 키, 재시도) 200 멱등(인증 불요)');

  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID3 });
  ok(r.status === 401, 'register-key 테스트: deregister 무인증 401');
  const tok3d = await getAuthToken(store, env, RID3, kp3b.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID3, auth_token: tok3d });
  ok(r.status === 200, 'register-key 테스트: deregister 인증 후 200');

  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID3, restaurant_name: '테스트', public_key: spki3b });
  ok(r.status === 200 && (await r.json()).reactivated === true, 'register-key: deregister 후 같은 열쇠 재등록은 되돌리기 200(reactivated:true, §4.12)');
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('MGT-LEN'), restaurant_name: 'x', public_key: 'A'.repeat(8193) });
  ok(r.status === 400, 'register-key: public_key 길이 상한(8KB) 초과 400');

  // beta.55(E-5): /api/submit은 받는 가게가 활성 등록 상태여야 한다 — 아래 9)·10)·15)가 쓰는 가게를
  // 먼저 등록해 둔다(예전에는 등록되지 않은 id로도 접수됐다). 미등록·휴지통 거절은 §44에서 따로 검증한다.
  for (const [rid, nm] of [[vid('MGT-0004'), '금액검증식당'], [vid('MGT-0005'), '중복테스트'], [vid('MGT-0007'), '기관인증식당']]) {
    const kpX = await genKeyPair();
    await call(store, env, 'POST', '/api/register-key', { restaurant_id: rid, restaurant_name: nm, public_key: b64(await subtle.exportKey('spki', kpX.publicKey)) });
  }

  // 9) 금액/인원 검증(감사 항목 3): Number(v)|0 은 NaN·음수·32비트 랩어라운드를 조용히 통과시키던 버그
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0004'), total_amount: 'abc', member_count: 1, batch_hash: 'h-nan' }, blob: { ciphertext: badCipher } });
  ok(r.status === 400, 'submit: total_amount NaN 400');
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0004'), total_amount: -1, member_count: 1, batch_hash: 'h-neg' }, blob: { ciphertext: badCipher } });
  ok(r.status === 400, 'submit: total_amount 음수 400');
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0004'), total_amount: 2e13, member_count: 1, batch_hash: 'h-huge' }, blob: { ciphertext: badCipher } });
  ok(r.status === 400, 'submit: total_amount 상한(1e13) 초과 400');
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0004'), total_amount: 4294967301, member_count: 1, batch_hash: 'h-32wrap' }, blob: { ciphertext: badCipher } });
  const rj3 = await r.json();
  ok(r.status === 200 && !!rj3.summary_id, 'submit: 2^32 초과 금액도(1e13 이하면) 정상 처리(랩어라운드 없음)');
  const dump2 = store._dump();
  const stored32 = dump2.summaries.find(x => x.batch_hash === 'h-32wrap');
  ok(!!stored32 && stored32.total_amount === 4294967301, 'submit: 저장된 금액이 32비트 랩어라운드 없이 정확함(구 |0 버그면 5로 깨짐)');
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0004'), total_amount: 100, member_count: -1, batch_hash: 'h-cnt-neg' }, blob: { ciphertext: badCipher } });
  ok(r.status === 400, 'submit: member_count 음수 400');
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0004'), total_amount: 100, member_count: 200000, batch_hash: 'h-cnt-huge' }, blob: { ciphertext: badCipher } });
  ok(r.status === 400, 'submit: member_count 상한(100000) 초과 400');

  // 10) 중복 제출 방지(감사 항목 6): 동일 (restaurant_id,batch_hash) 재제출 시 기존 summary_id 반환(멱등)
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0005'), restaurant_name: '중복테스트', total_amount: 500, member_count: 2, batch_hash: 'h-dup' }, blob: { ciphertext: badCipher } });
  const rjA = await r.json();
  ok(r.status === 200 && !!rjA.summary_id, 'submit: 최초 제출 200');
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0005'), restaurant_name: '중복테스트', total_amount: 999, member_count: 9, batch_hash: 'h-dup' }, blob: { ciphertext: badCipher } });
  const rjB = await r.json();
  ok(r.status === 200 && rjB.summary_id === rjA.summary_id, 'submit: 동일 (restaurant_id,batch_hash) 재제출 시 기존 summary_id 반환(멱등)');
  const dump3 = store._dump();
  ok(dump3.summaries.filter(x => x.batch_hash === 'h-dup').length === 1, 'submit: 중복 제출로 새 summary 레코드가 생기지 않음');

  // 11) CORS 화이트리스트(감사 항목 7): 목록 안 Origin은 echo, 목록 밖/무 Origin은 헤더 생략(차단 아님)
  const envCors = { ...env, ALLOW_ORIGIN: 'https://a.example,https://b.example' };
  let rc = await handle(new Request('http://localhost/api/registered?ids=x', { method: 'GET', headers: { Origin: 'https://a.example' } }), envCors, store);
  ok(rc.headers.get('Access-Control-Allow-Origin') === 'https://a.example', 'CORS: 화이트리스트 Origin echo');
  rc = await handle(new Request('http://localhost/api/registered?ids=x', { method: 'GET', headers: { Origin: 'https://evil.example' } }), envCors, store);
  ok(rc.status === 200 && !rc.headers.get('Access-Control-Allow-Origin'), 'CORS: 화이트리스트 밖 Origin은 응답은 200이나 CORS 헤더 생략');
  rc = await handle(new Request('http://localhost/api/registered?ids=x', { method: 'GET' }), envCors, store);
  ok(rc.status === 200, 'CORS: Origin 헤더 없는 요청(curl/하니스/서버간)은 차단되지 않음');

  // 12) 최상위 에러 응답 일반화(감사 항목 4): 클라이언트에는 상세 노출 안 함
  // 2026-12: 깨진 JSON은 서버 고장이 아니라 요청 오류 — 400 {error:'invalid_json'}만(예전 500 internal).
  r = await handle(new Request('http://localhost/api/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{invalid json' }), env, store);
  const rjBad = await r.json();
  ok(r.status === 400 && rjBad.error === 'invalid_json' && Object.keys(rjBad).length === 1, '깨진 JSON 본문: 400 {error:"invalid_json"}만 반환(2026-12)');
  // 서버 안의 예외는 여전히 500 {error:'internal'}만(저장 고장을 주입)
  { const kIeP = await genKeyPair(), kIe = { kp: kIeP, spki: b64(await subtle.exportKey('spki', kIeP.publicKey)) }, RIE = vid('MGT-INTERNAL');
    await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIE, restaurant_name: '내부오류식당', public_key: kIe.spki });
    store._failNextBlobInsert(true);
    r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: RIE, restaurant_name: '내부오류식당', total_amount: 1, member_count: 1, batch_hash: 'h-internal' }, blob: { restaurant_id: RIE, ciphertext: badCipher } });
    const logE = console.error; console.error = () => {};
    let rjErr; try { rjErr = await r.json(); } finally { console.error = logE; }
    ok(r.status === 500 && rjErr.error === 'internal' && Object.keys(rjErr).length === 1, '최상위 오류 응답: {error:"internal"}만 반환(상세 미노출)'); }

  // 13) 암호화 원장 클라우드 백업(zero-knowledge) — 업로드/다운로드/무인증
  const RID6 = vid('MGT-0006');
  const kp6 = await genKeyPair();
  const spki6 = b64(await subtle.exportKey('spki', kp6.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID6, restaurant_name: '백업테스트', public_key: spki6 });
  ok(r.status === 200, 'ledger-backup: 사전 공개키 등록 200');

  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RID6, blob: 'ZmFrZS1jaXBoZXJ0ZXh0LWJhY2t1cA==', blob_hash: 'hash-1' });
  ok(r.status === 401, 'ledger-backup: 무인증 업로드 401');

  const tok6 = await getAuthToken(store, env, RID6, kp6.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RID6, auth_token: tok6, blob: 'ZmFrZS1jaXBoZXJ0ZXh0LWJhY2t1cA==', blob_hash: 'hash-1' });
  ok(r.status === 200, 'ledger-backup: 인증 후 업로드 200');

  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RID6 });
  ok(r.status === 401, 'ledger-backup: 무인증 다운로드 401');

  const tok6b = await getAuthToken(store, env, RID6, kp6.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RID6, auth_token: tok6b });
  const rj6 = await r.json();
  ok(r.status === 200 && rj6.blob === 'ZmFrZS1jaXBoZXJ0ZXh0LWJhY2t1cA==' && rj6.blob_hash === 'hash-1', 'ledger-backup: 인증 후 다운로드 원본 blob 그대로 수신');

  const dumpLedger = store._dump();
  ok([...dumpLedger.ledgerBackups.values()].every(b => b.blob !== 'plaintext'), 'ledger-backup: 서버 저장본은 클라이언트 암호문 그대로(서버는 내용을 알지 못함)');

  // 13b) deregister와 ledger_backup(§4.12): 해제는 즉시 삭제가 아니라 30일 휴지통이다.
  const RID6B = vid('MGT-0006B');
  const kp6B = await genKeyPair();
  const spki6B = b64(await subtle.exportKey('spki', kp6B.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID6B, restaurant_name: '백업삭제테스트', public_key: spki6B });
  ok(r.status === 200, 'ledger-backup 삭제: 사전 공개키 등록 200');
  let tok6B = await getAuthToken(store, env, RID6B, kp6B.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RID6B, auth_token: tok6B, blob: 'YmFja3VwLTE=', blob_hash: 'hb-1' });
  ok(r.status === 200, 'ledger-backup 삭제: 업로드 200');
  const tok6Bd = await getAuthToken(store, env, RID6B, kp6B.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID6B, auth_token: tok6Bd });
  ok(r.status === 200, 'ledger-backup 삭제: deregister 200');
  // 2026-09 변경(§4.12): 해제는 즉시 삭제가 아니라 **30일 휴지통**이다. 그래서 해제 뒤에도
  // 소유 증명(챌린지 발급)은 그대로 되고, 그 토큰으로 백업을 되찾을 수 있다 — 예전 구현은
  // 해제 순간 공개키·백업을 함께 지워 "일단 중단" 한 번으로 복구 경로가 닫혔다.
  r = await call(store, env, 'POST', '/api/challenge', { restaurant_id: RID6B });
  ok(r.status === 200, 'ledger-backup 휴지통: deregister 후에도 챌린지 발급 가능(소유 증명 유지 — 백업을 되찾을 수 있음)');
  ok(store._dump().ledgerBackups.has(RID6B), 'ledger-backup 휴지통: deregister 후에도 원장 백업은 30일간 보관됨');

  // POST /api/ledger-backup/delete: 무인증 401, 인증 후 200, 삭제 후 조회 404
  const RID6C = vid('MGT-0006C');
  const kp6C = await genKeyPair();
  const spki6C = b64(await subtle.exportKey('spki', kp6C.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID6C, restaurant_name: '백업삭제테스트2', public_key: spki6C });
  ok(r.status === 200, 'ledger-backup/delete: 사전 공개키 등록 200');
  const tok6C1 = await getAuthToken(store, env, RID6C, kp6C.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RID6C, auth_token: tok6C1, blob: 'YmFja3VwLTI=', blob_hash: 'hb-2' });
  ok(r.status === 200, 'ledger-backup/delete: 업로드 200');
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RID6C });
  ok(r.status === 401, 'ledger-backup/delete: 무인증 401');
  const tok6C2 = await getAuthToken(store, env, RID6C, kp6C.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RID6C, auth_token: tok6C2 });
  ok(r.status === 200, 'ledger-backup/delete: 인증 후 삭제 200');
  const tok6C3 = await getAuthToken(store, env, RID6C, kp6C.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RID6C, auth_token: tok6C3 });
  ok(r.status === 404, 'ledger-backup/delete: 삭제 후 조회 404');
  const tok6C4 = await getAuthToken(store, env, RID6C, kp6C.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup/delete', { restaurant_id: RID6C, auth_token: tok6C4 });
  ok(r.status === 404, 'ledger-backup/delete: 이미 없는 백업 재삭제 시도 404');

  // 14) 기관 OTP 인증(dev 플로우)
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: 'officer@example.com' });
  ok(r.status === 400, 'agency-otp: 비정부 도메인 400');

  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: 'officer@seoul.go.kr' });
  const rjOtp = await r.json();
  ok(r.status === 200 && rjOtp.ok === true && typeof rjOtp.dev_otp === 'string' && /^\d{6}$/.test(rjOtp.dev_otp), 'agency-otp: AUTH_MODE=dev에서 dev_otp(6자리) 포함 응답');

  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: 'officer@seoul.go.kr' });
  ok(r.status === 429, 'agency-otp: 이메일당 분당 1회 재요청 제한(429)');

  r = await call(store, env, 'POST', '/api/agency/verify-otp', { email: 'officer@seoul.go.kr', otp: '000000' });
  ok(r.status === 401, 'agency-otp: 오답 401(invalid_otp)');

  r = await call(store, env, 'POST', '/api/agency/verify-otp', { email: 'officer@seoul.go.kr', otp: rjOtp.dev_otp });
  const rjAgencyTok = await r.json();
  ok(r.status === 200 && typeof rjAgencyTok.token === 'string' && rjAgencyTok.token.length > 0, 'agency-otp: 정답 검증 → 24시간 기관 토큰 발급');

  r = await call(store, env, 'POST', '/api/agency/verify-otp', { email: 'officer@seoul.go.kr', otp: rjOtp.dev_otp });
  ok(r.status === 401, 'agency-otp: OTP는 1회용(검증 성공 후 삭제) — 재검증 401');

  // 14b) AUTH_MODE=pilot(감사 항목 1 — 베타 운영값): 어떤 응답에도 평문 OTP가 실려나가지 않고,
  // 이메일 발송 인프라가 아직 없음을 sent:false로 명시한다(미발송).
  const envPilot = { ...env, AUTH_MODE: 'pilot' };
  r = await call(store, envPilot, 'POST', '/api/agency/request-otp', { email: 'pilot-officer@seoul.go.kr' });
  const rjPilotOtp = await r.json();
  ok(r.status === 200 && rjPilotOtp.ok === true && rjPilotOtp.sent === false && !('dev_otp' in rjPilotOtp) && !('otp' in rjPilotOtp),
    'agency-otp: AUTH_MODE=pilot에서는 응답에 평문 OTP 필드가 전혀 없고(dev_otp/otp 모두 부재) sent:false(미발송)');

  // 14c) AUTH_MODE=prod: Resend REST API(env.RESEND_API_KEY secret)로 실제 발송.
  // globalThis.fetch를 이 블록 범위에서만 스텁하고 호출 직후 원래 fetch로 복원한다
  // (다른 테스트가 실 네트워크 fetch에 의존하지 않는지 위에서 확인함 — searchRestaurants는
  // 항상 env.searchRestaurants 목으로 주입되어 defaultSearch의 실 fetch 경로는 타지 않는다).
  const realFetch = globalThis.fetch;
  const makeFetchStub = (response) => ({
    calls: [],
    fn: async function (url, init) {
      this.calls.push({ url, init });
      if (response.reject) throw response.reject;
      return { ok: response.ok, status: response.status };
    }
  });
  const envProd = { ...env, AUTH_MODE: 'prod', RESEND_API_KEY: 'test-resend-key' };

  // 14c-1) 정상 발송(fetch 2xx): fetch 정확히 1회, URL·Authorization·from/to·6자리 본문 확인,
  // 응답은 sent:true이며 otp/dev_otp 없음.
  let stub = makeFetchStub({ ok: true, status: 200 });
  globalThis.fetch = stub.fn.bind(stub);
  try {
    r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: 'prod-officer@seoul.go.kr' });
  } finally { globalThis.fetch = realFetch; }
  const rjProdOtp = await r.json();
  ok(r.status === 200 && rjProdOtp.ok === true && rjProdOtp.sent === true && !('dev_otp' in rjProdOtp) && !('otp' in rjProdOtp),
    'agency-otp: AUTH_MODE=prod에서도 응답에 평문 OTP 필드 없음(+ sent:true, 실제 발송)');
  ok(stub.calls.length === 1, 'agency-otp: AUTH_MODE=prod → Resend fetch가 정확히 1회 호출됨');
  const sentCall = stub.calls[0] || {};
  ok(sentCall.url === 'https://api.resend.com/emails', 'agency-otp: Resend 호출 URL = https://api.resend.com/emails');
  ok(!!sentCall.init && !!sentCall.init.headers && sentCall.init.headers['Authorization'] === 'Bearer test-resend-key',
    'agency-otp: Resend 호출 Authorization 헤더 = Bearer RESEND_API_KEY');
  const sentBody = sentCall.init && sentCall.init.body ? JSON.parse(sentCall.init.body) : {};
  ok(sentBody.from === '밥장부 <noreply@bapjangbu.com>', 'agency-otp: Resend 발신자 = 밥장부 <noreply@bapjangbu.com>');
  ok(Array.isArray(sentBody.to) && sentBody.to[0] === 'prod-officer@seoul.go.kr', 'agency-otp: Resend 수신자 = 요청 이메일');
  ok(/\d{6}/.test(sentBody.text || '') && /\d{6}/.test(sentBody.html || ''),
    'agency-otp: Resend 요청 본문(text+html)에 6자리 인증번호 포함');

  // 14c-2) Resend가 비2xx 응답 → 500 email_send_failed, 평문 OTP는 어디에도 없음.
  stub = makeFetchStub({ ok: false, status: 500 });
  globalThis.fetch = stub.fn.bind(stub);
  try {
    r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: 'prod-officer-fail@seoul.go.kr' });
  } finally { globalThis.fetch = realFetch; }
  const rjProdFail = await r.json();
  ok(r.status === 500 && rjProdFail.error === 'email_send_failed' && !('dev_otp' in rjProdFail) && !('otp' in rjProdFail),
    'agency-otp: AUTH_MODE=prod + Resend 비2xx 응답 → 500 email_send_failed');

  // 14c-2b) Resend가 429(무료 플랜 하루/월 발송 한도 초과) → 429 email_quota_exceeded로 구분.
  //   담당자 입력 오류가 아니라 "오늘 한도 도달 — 다음 날 재시도" 안내를 띄우기 위한 코드다.
  stub = makeFetchStub({ ok: false, status: 429 });
  globalThis.fetch = stub.fn.bind(stub);
  try {
    r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: 'prod-officer-quota@seoul.go.kr' });
  } finally { globalThis.fetch = realFetch; }
  const rjProdQuota = await r.json();
  ok(r.status === 429 && rjProdQuota.error === 'email_quota_exceeded' && !('dev_otp' in rjProdQuota) && !('otp' in rjProdQuota),
    'agency-otp: AUTH_MODE=prod + Resend 429(발송 한도) → 429 email_quota_exceeded');

  // 14c-3) fetch 자체가 reject(네트워크 오류) → 500 email_send_failed.
  globalThis.fetch = async () => { throw new Error('network down'); };
  try {
    r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: 'prod-officer-fail2@seoul.go.kr' });
  } finally { globalThis.fetch = realFetch; }
  const rjProdFail2 = await r.json();
  ok(r.status === 500 && rjProdFail2.error === 'email_send_failed' && !('dev_otp' in rjProdFail2) && !('otp' in rjProdFail2),
    'agency-otp: AUTH_MODE=prod + fetch reject(네트워크 오류) → 500 email_send_failed');

  // 14c-4) RESEND_API_KEY 미설정 → 발송 시도 없이(fetch 미호출) 500 email_not_configured.
  stub = makeFetchStub({ ok: true, status: 200 });
  globalThis.fetch = stub.fn.bind(stub);
  const envProdNoKey = { ...env, AUTH_MODE: 'prod' };
  try {
    r = await call(store, envProdNoKey, 'POST', '/api/agency/request-otp', { email: 'prod-officer-nokey@seoul.go.kr' });
  } finally { globalThis.fetch = realFetch; }
  const rjProdNoKey = await r.json();
  ok(r.status === 500 && rjProdNoKey.error === 'email_not_configured' && stub.calls.length === 0,
    'agency-otp: AUTH_MODE=prod + RESEND_API_KEY 미설정 → fetch 미호출, 500 email_not_configured');

  // 14d) 발송 실패 시 60초 스로틀을 소모하지 않는다(재시도 블랙홀 방지):
  // 발송에 실패하면 방금 쓴 OTP 행을 되돌리므로 곧바로 재요청이 가능해야 한다(429가 아니어야 함).
  const RETRY_EMAIL = 'retry-officer@seoul.go.kr';
  const retryHash = await sha256hex(RETRY_EMAIL);
  stub = makeFetchStub({ ok: false, status: 500 });
  globalThis.fetch = stub.fn.bind(stub);
  try {
    r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: RETRY_EMAIL });
  } finally { globalThis.fetch = realFetch; }
  ok(r.status === 500 && (await r.json()).error === 'email_send_failed', 'agency-otp 재시도: 1차 발송 실패 500(email_send_failed)');
  ok(!store._dump().agencyOtps.has(retryHash), 'agency-otp 재시도: 발송 실패 시 방금 쓴 OTP 행이 삭제됨(스로틀 미소모)');
  // 즉시 재요청(같은 이메일) — 스로틀이 소모됐다면 429가 났을 것이다.
  stub = makeFetchStub({ ok: true, status: 200 });
  globalThis.fetch = stub.fn.bind(stub);
  try {
    r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: RETRY_EMAIL });
  } finally { globalThis.fetch = realFetch; }
  const rjRetry = await r.json();
  ok(r.status === 200 && rjRetry.sent === true, 'agency-otp 재시도: 발송 실패 직후 즉시 재요청 성공(429 rate_limited 아님)');
  // 반대 확인: 발송에 성공한 뒤에는 60초 스로틀이 정상 작동한다(행이 남아 있으므로).
  stub = makeFetchStub({ ok: true, status: 200 });
  globalThis.fetch = stub.fn.bind(stub);
  try {
    r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: RETRY_EMAIL });
  } finally { globalThis.fetch = realFetch; }
  ok(r.status === 429 && stub.calls.length === 0, 'agency-otp 재시도: 발송 성공 후 60초 내 재요청은 여전히 429(스로틀 유지)');

  // 14e) 이메일 형식 검증: 도메인 검사만으로는 통과하던 "@go.kr" 류를 400으로 거른다.
  for (const bad of ['@go.kr', 'no-at-sign.go.kr', 'a b@go.kr']) {
    r = await call(store, env, 'POST', '/api/agency/request-otp', { email: bad });
    const rjBad = await r.json();
    ok(r.status === 400 && rjBad.error === 'invalid_email', 'agency-otp: 형식 오류 이메일 400(invalid_email) — ' + JSON.stringify(bad));
  }

  // 14f) 허용 도메인 매트릭스(2026-08 확장): go.kr·korea.kr(공공기관) + or.kr(복지관·공단) +
  // ac.kr(학교). 라벨 경계를 정확히 잡으므로 부분 문자열 오매칭(evilgo.kr)·다른 TLD로 이어지는
  // 위장 도메인(go.kr.attacker.com)은 통과하지 못한다.
  for (const good of ['a@seoul.go.kr', 'a@korea.kr', 'a@sub.go.kr', 'a@welfare.or.kr', 'a@univ.ac.kr']) {
    r = await call(store, env, 'POST', '/api/agency/request-otp', { email: good });
    const rjGood = await r.json();
    ok(r.status === 200 && rjGood.ok === true && /^\d{6}$/.test(rjGood.dev_otp || ''),
      'agency-otp 도메인 허용: ' + good);
  }
  for (const bad of ['a@gmail.com', 'a@naver.com', 'a@evilgo.kr', 'a@go.kr.attacker.com', 'a@ac.kr.evil.com']) {
    r = await call(store, env, 'POST', '/api/agency/request-otp', { email: bad });
    const rjBad = await r.json();
    ok(r.status === 400 && rjBad.error === 'invalid_domain', 'agency-otp 도메인 거부(invalid_domain): ' + bad);
  }
  // 로컬파트가 빈 값은 도메인이 허용 목록이어도 형식 검증(invalid_email)에서 먼저 걸린다.
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: '@or.kr' });
  ok(r.status === 400 && (await r.json()).error === 'invalid_email', 'agency-otp 도메인 거부: 빈 로컬파트 "@or.kr" 400(invalid_email)');

  // 15) REQUIRE_AGENCY_AUTH=1일 때 /api/submit 게이트 + consent_log 이메일 해시 기록
  const envRequireAgency = { ...env, REQUIRE_AGENCY_AUTH: '1' };
  r = await call(store, envRequireAgency, 'POST', '/api/submit', {
    summary: { restaurant_id: vid('MGT-0007'), total_amount: 100, member_count: 1, batch_hash: 'h-agency-noauth' },
    blob: { ciphertext: badCipher }
  });
  ok(r.status === 401, 'submit: REQUIRE_AGENCY_AUTH=1 + 토큰 없음 → 401(agency_auth_required)');

  r = await callH(store, envRequireAgency, 'POST', '/api/submit', {
    summary: { restaurant_id: vid('MGT-0007'), total_amount: 100, member_count: 1, batch_hash: 'h-agency-badtoken' },
    blob: { ciphertext: badCipher }
  }, { 'X-Agency-Token': 'not-a-real-token' });
  ok(r.status === 401, 'submit: REQUIRE_AGENCY_AUTH=1 + 무효 토큰 → 401');

  r = await callH(store, envRequireAgency, 'POST', '/api/submit', {
    summary: { restaurant_id: vid('MGT-0007'), total_amount: 100, member_count: 1, batch_hash: 'h-agency-ok' },
    blob: { ciphertext: badCipher },
    consent: { institution: '서울특별시', department: '세무과', year_month: '2026-07' }
  }, { 'X-Agency-Token': rjAgencyTok.token });
  const rjAgencyOk = await r.json();
  ok(r.status === 200 && !!rjAgencyOk.summary_id, 'submit: REQUIRE_AGENCY_AUTH=1 + 유효 토큰 → 200 통과');

  // 15b) 저장소에 평문 이메일 부재(불변식 3): agency_otp·agency_token은 이메일의 SHA-256 해시(64자 hex)만
  // 보관한다. 위에서 여러 이메일로 request-otp/verify-otp를 돌린 뒤이므로 저장소 내부를 직접 검사한다.
  const dumpEmail = store._dump();
  const HEX64 = /^[0-9a-f]{64}$/;
  ok([...dumpEmail.agencyOtps.keys()].length > 0 && [...dumpEmail.agencyOtps.keys()].every(k => HEX64.test(k)),
    '이메일 해시화: agency_otp 키가 모두 64자 hex(평문 이메일 아님)');
  ok([...dumpEmail.agencyOtps.values()].every(o => HEX64.test(o.email_hash) && !JSON.stringify(o).includes('@')),
    '이메일 해시화: agency_otp 저장 값에 평문 이메일(@) 없음');
  ok([...dumpEmail.agencyTokens.values()].length > 0 && [...dumpEmail.agencyTokens.values()].every(t => HEX64.test(t.email_hash) && !JSON.stringify(t).includes('@')),
    '이메일 해시화: agency_token에도 이메일 해시만 저장(평문 없음)');

  const dumpConsent = store._dump();
  const expectedHash = await sha256hex('officer@seoul.go.kr');
  const consentRow = dumpConsent.consents.find(c => c.agency_email_hash === expectedHash);
  ok(!!consentRow, 'submit: consent_log에 기관 이메일의 SHA-256 해시가 기록됨');
  ok(dumpConsent.consents.every(c => !JSON.stringify(c).includes('officer@seoul.go.kr')), 'submit: consent_log 어디에도 평문 이메일 없음(해시만)');

  // REQUIRE_AGENCY_AUTH가 비활성(기본값)이면 여전히 토큰 없이 제출 가능(하위 호환)
  r = await call(store, env, 'POST', '/api/submit', { summary: { restaurant_id: vid('MGT-0007'), total_amount: 100, member_count: 1, batch_hash: 'h-agency-off' }, blob: { ciphertext: badCipher } });
  ok(r.status === 200, 'submit: REQUIRE_AGENCY_AUTH=0(기본값)이면 토큰 없이도 여전히 통과');

  // ── 15c) 인증 도메인 전달(F-04, PROTOCOL §4.11) ──
  // 기관명(institution)은 담당자 자칭이라 서버가 검증할 수 없다. 검증 가능한 것은 '어느 도메인
  // 메일로 OTP 인증을 통과했는가'뿐이므로, 그 도메인을 요약에 실어 음식점 앱까지 전달해
  // 사장님이 눈으로 대조하게 한다. 로컬파트(사람 식별부)는 어디에도 저장되지 않는다.
  const agencyTokenFor = async (email) => {
    const q = await call(store, env, 'POST', '/api/agency/request-otp', { email });
    const qj = await q.json();
    const v = await call(store, env, 'POST', '/api/agency/verify-otp', { email, otp: qj.dev_otp });
    return (await v.json()).token;
  };
  const EMAIL_GU = 'somu-alpha@gwangjin.go.kr';   // 구청 담당자(정상 케이스)
  const EMAIL_AC = 'kyomu-beta@univ.ac.kr';       // 대학 메일(허용 도메인 — 구청 명의 사칭 시도 케이스)
  const EMAIL_MIX = 'Somu-Gamma@GwangJin.GO.KR';  // 대소문자 혼용(정규화 확인)
  const tokGu = await agencyTokenFor(EMAIL_GU);
  const tokAc = await agencyTokenFor(EMAIL_AC);
  const tokMix = await agencyTokenFor(EMAIL_MIX);
  const dumpTok = store._dump();
  const tokRowGu = dumpTok.agencyTokens.get(await sha256hex(tokGu));
  const tokRowAc = dumpTok.agencyTokens.get(await sha256hex(tokAc));
  const tokRowMix = dumpTok.agencyTokens.get(await sha256hex(tokMix));
  ok(!!tokRowGu && tokRowGu.email_domain === 'gwangjin.go.kr' && !!tokRowAc && tokRowAc.email_domain === 'univ.ac.kr',
    '도메인 전달: verify-otp 성공 시 agency_token에 인증 이메일의 도메인이 저장됨');
  ok(!!tokRowMix && tokRowMix.email_domain === 'gwangjin.go.kr',
    '도메인 전달: 대소문자 혼용 이메일도 도메인은 소문자로 정규화되어 저장');
  ok([tokRowGu, tokRowAc, tokRowMix].every(t => {
    const s = JSON.stringify(t);
    return !s.includes('@') && !s.includes('somu-alpha') && !s.includes('kyomu-beta')
      && !s.toLowerCase().includes('somu-gamma');
  }), '도메인 전달: 토큰 행에 로컬파트(사람 식별부)·평문 이메일이 전혀 저장되지 않음(도메인만)');

  // 제출→수신함 전 구간(실제 RSA 암호문)으로 도메인이 앱까지 전달되는지 확인.
  const RID_DOM = vid('MGT-DOM1');
  const kpDom = await genKeyPair();
  const spkiDom = b64(await subtle.exportKey('spki', kpDom.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID_DOM, restaurant_name: '도메인식당', public_key: spkiDom });
  ok(r.status === 200, '도메인 전달: 테스트용 음식점 공개키 등록 200');
  const pubDom = await subtle.importKey('spki', unb64(spkiDom), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);

  const itemsDom = [{ name: '김서무', dept: '총무과', amount: 90000 }, { name: '이주사', dept: '총무과', amount: 60000 }];
  const bhDom = await batchHash(itemsDom);
  r = await callH(store, envRequireAgency, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 광진구', department: '총무과', restaurant_id: RID_DOM, restaurant_name: '도메인식당', year_month: '2026-08', total_amount: 150000, member_count: 2, batch_hash: bhDom },
    blob: { restaurant_id: RID_DOM, ciphertext: await encryptBlob(itemsDom, pubDom) }
  }, { 'X-Agency-Token': tokGu });
  const sjDom = await r.json();
  ok(r.status === 200 && !!sjDom.summary_id, '도메인 전달: 인증 토큰으로 제출 200');
  ok((store._dump().summaries.find(s => s.id === sjDom.summary_id) || {}).agency_domain === 'gwangjin.go.kr',
    '도메인 전달: deposit_summary.agency_domain에 토큰의 인증 도메인이 기록됨');

  // 다른 도메인 토큰으로 '같은 기관명'을 사칭해 제출 + body에 agency_domain 위조값까지 실어 보냄.
  // 서버는 body 값을 무시하고 토큰의 도메인만 기록해야 한다.
  const itemsDom2 = [{ name: '박대학', dept: '총무과', amount: 30000 }];
  const bhDom2 = await batchHash(itemsDom2);
  r = await callH(store, envRequireAgency, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 광진구', department: '총무과', agency_domain: 'gwangjin.go.kr', restaurant_id: RID_DOM, restaurant_name: '도메인식당', year_month: '2026-08', total_amount: 30000, member_count: 1, batch_hash: bhDom2 },
    blob: { restaurant_id: RID_DOM, ciphertext: await encryptBlob(itemsDom2, pubDom) }
  }, { 'X-Agency-Token': tokAc });
  const sjDom2 = await r.json();
  ok(r.status === 200 && (store._dump().summaries.find(s => s.id === sjDom2.summary_id) || {}).agency_domain === 'univ.ac.kr',
    '도메인 전달: 서로 다른 도메인 토큰의 제출이 각각 정확히 기록됨(body의 agency_domain 위조값은 무시)');

  // 하위호환: 마이그레이션 이전에 발급된 구버전 토큰(email_domain 없음)으로 제출해도 안전하게 통과하고
  // agency_domain은 null이어야 한다(앱이 "확인 불가"로 표시).
  const LEGACY_AGENCY_TOKEN = 'legacy-agency-token-without-domain';
  await store.createAgencyToken({
    token_hash: await sha256hex(LEGACY_AGENCY_TOKEN),
    email_hash: await sha256hex('old-officer@seoul.go.kr'),
    expires_at: Date.now() + 60 * 60 * 1000
  });
  const itemsDom3 = [{ name: '최구버전', dept: '총무과', amount: 10000 }];
  r = await callH(store, envRequireAgency, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 광진구', department: '총무과', restaurant_id: RID_DOM, restaurant_name: '도메인식당', year_month: '2026-08', total_amount: 10000, member_count: 1, batch_hash: await batchHash(itemsDom3) },
    blob: { restaurant_id: RID_DOM, ciphertext: await encryptBlob(itemsDom3, pubDom) }
  }, { 'X-Agency-Token': LEGACY_AGENCY_TOKEN });
  const sjDom3 = await r.json();
  ok(r.status === 200 && (store._dump().summaries.find(s => s.id === sjDom3.summary_id) || {}).agency_domain === null,
    '도메인 전달: 구버전 토큰(도메인 없음)으로 제출해도 200이며 agency_domain은 null(안전 처리)');
  ok((store._dump().summaries.find(s => s.batch_hash === 'h-agency-off') || {}).agency_domain === null,
    '도메인 전달: 토큰 없이(REQUIRE_AGENCY_AUTH=0) 제출된 건도 agency_domain은 null');

  // 수신함 응답에 도메인이 실려 음식점 앱까지 도달하는지 + null이 키째 사라지지 않는지 확인.
  r = await inboxOf(store, env, RID_DOM, kpDom.privateKey);
  const inboxDom = await r.json();
  const findDom = (id) => inboxDom.find(x => x.summary_id === id);
  ok(inboxDom.length === 3 && inboxDom.every(x => 'agency_domain' in x.summary),
    '도메인 전달: /api/inbox 응답 summary에 agency_domain 필드가 항상 존재(null이어도 키 유지)');
  ok((findDom(sjDom.summary_id) || {}).summary.agency_domain === 'gwangjin.go.kr'
    && (findDom(sjDom2.summary_id) || {}).summary.agency_domain === 'univ.ac.kr'
    && (findDom(sjDom3.summary_id) || {}).summary.agency_domain === null,
    '도메인 전달: 수신함이 각 건의 인증 도메인을 정확히 전달(구버전 건은 null)');
  ok(inboxDom.every(x => !('batch_hash' in x.summary)),
    '도메인 전달: summary 필드 추가 후에도 batch_hash는 여전히 응답에 없음(오라클 차단 유지)');
  // batch_hash canonical 불변(name|dept|amount): summary 필드 추가는 해시와 무관하다.
  const plainDom = await decryptBlob(findDom(sjDom.summary_id).ciphertext, kpDom.privateKey);
  ok(await batchHash(plainDom.items) === bhDom,
    '도메인 전달: 복호화 후 재계산한 batch_hash가 제출값과 일치(canonical "name|dept|amount" 불변)');

  // 회귀(불변식 3): 도메인 전달 도입 후에도 저장소 어디에도 평문 이메일·로컬파트가 없다.
  const dumpDom = store._dump();
  const domSerialized = JSON.stringify({
    tokens: [...dumpDom.agencyTokens.values()],
    otpKeys: [...dumpDom.agencyOtps.keys()], otps: [...dumpDom.agencyOtps.values()],
    summaries: dumpDom.summaries, consents: dumpDom.consents
  });
  ok(!domSerialized.includes('@') && !domSerialized.includes('somu-alpha') && !domSerialized.includes('kyomu-beta')
    && !domSerialized.toLowerCase().includes('somu-gamma') && !domSerialized.includes('old-officer'),
    '도메인 전달: agency_token·agency_otp·deposit_summary·consent_log 어디에도 평문 이메일·로컬파트 없음(도메인만)');

  // 16) 레이트 리밋 헤더 존재 시 429(베스트 에포트) — CF-Connecting-IP 없는 하니스 호출은 영향 없음 확인
  let limited = false;
  for (let i = 0; i < 65; i++) {
    const rr = await handle(new Request('http://localhost/api/registered?ids=rl-test', { method: 'GET', headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env, store);
    if (rr.status === 429) { limited = true; break; }
  }
  ok(limited, '레이트 리밋: CF-Connecting-IP 존재 시 분당 60회 초과하면 429');
  const rrNoHeader = await handle(new Request('http://localhost/api/registered?ids=rl-test2', { method: 'GET' }), env, store);
  ok(rrNoHeader.status === 200, '레이트 리밋: CF-Connecting-IP 헤더 없는 요청(하니스 등)은 영향 없음');

  // 16b) 연락처 크롤링 완화(감사 항목 3): /api/public-key는 더 낮은 한도(분당 20회)로 별도 제한.
  // 전역 한도(60)보다 훨씬 낮으므로 25회 이내에 429가 나와야 한다(같은 20회 카운터가 전역
  // 카운터와 별도임을 확인하기 위해 registered 엔드포인트에 쓰지 않은 새 IP를 사용).
  let pkLimited = false;
  for (let i = 0; i < 25; i++) {
    const rr = await handle(new Request('http://localhost/api/public-key?restaurant_id=RL-PK-TEST', { method: 'GET', headers: { 'CF-Connecting-IP': '203.0.113.50' } }), env, store);
    if (rr.status === 429) { pkLimited = true; break; }
  }
  ok(pkLimited, 'public-key: 연락처 크롤링 완화 — 강화된 레이트리밋(분당 20회) 초과 시 429');
  // 같은 IP라도 다른 엔드포인트(registered)는 public-key 전용 카운터의 영향을 받지 않는다.
  const rrOtherEndpoint = await handle(new Request('http://localhost/api/registered?ids=rl-pk-other', { method: 'GET', headers: { 'CF-Connecting-IP': '203.0.113.50' } }), env, store);
  ok(rrOtherEndpoint.status === 200, 'public-key: 강화된 레이트리밋은 public-key 엔드포인트 전용(다른 엔드포인트는 영향 없음)');

  // 17) 데이터 보존 최소화(PROTOCOL.md §6): 수령 즉시 파기 + 미수령 72시간 자동 파기.
  // 시각 주입은 전역 Date.now()를 몽키패치하지 않고, store에 저장된 created_at/processed_at을
  // 직접 되돌려 "시간이 흘렀다"를 시뮬레이션한다(cleanupTTL(now)가 이미 그렇듯 store는 순수
  // JS 객체이므로 이 방식이 자연스럽다).
  const RID7 = vid('MGT-0008');
  const kp7 = await genKeyPair();
  const spki7 = b64(await subtle.exportKey('spki', kp7.publicKey));
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID7, restaurant_name: '보존테스트', public_key: spki7 });

  // 17-a) 승인 즉시 blob 파기
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RID7, restaurant_name: '보존테스트', total_amount: 1000, member_count: 1, batch_hash: 'h-retain-approve' },
    blob: { restaurant_id: RID7, ciphertext: badCipher }
  });
  const sjApprove = await r.json();
  ok(r.status === 200 && !!sjApprove.summary_id, '보존 테스트: 제출 200');
  ok(store._dump().blobs.some(b => b.summary_id === sjApprove.summary_id), '보존 테스트: 승인 전에는 encrypted_blob 존재');
  const tok7 = await getAuthToken(store, env, RID7, kp7.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: sjApprove.summary_id, status: 'APPROVED', restaurant_id: RID7, auth_token: tok7 });
  ok(r.status === 200, '보존 테스트: 승인 200');
  const dumpAfterApprove = store._dump();
  ok(!dumpAfterApprove.blobs.some(b => b.summary_id === sjApprove.summary_id), '보존 테스트: 승인 즉시 encrypted_blob 삭제(inbox 재조회로도 ciphertext 접근 불가)');
  r = await inboxOf(store, env, RID7, kp7.privateKey);
  ok(!(await r.json()).some(x => x.summary_id === sjApprove.summary_id), '보존 테스트: 승인 후 inbox 재조회에서도 해당 건 노출 안 됨(PENDING 아님)');
  const summaryAfterApprove = dumpAfterApprove.summaries.find(s => s.id === sjApprove.summary_id);
  ok(!!summaryAfterApprove && summaryAfterApprove.status === 'APPROVED' && summaryAfterApprove.total_amount === 1000, '보존 테스트: 비식별 요약(총액·인원·해시) 행은 즉시 삭제되지 않고 유지');

  // 17-b) 거절 시에도 즉시 파기(승인과 동일 경로)
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RID7, restaurant_name: '보존테스트', total_amount: 500, member_count: 1, batch_hash: 'h-retain-reject' },
    blob: { restaurant_id: RID7, ciphertext: badCipher }
  });
  const sjReject = await r.json();
  const tok7b = await getAuthToken(store, env, RID7, kp7.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: sjReject.summary_id, status: 'REJECTED', restaurant_id: RID7, auth_token: tok7b });
  ok(r.status === 200, '보존 테스트: 거절 200');
  ok(!store._dump().blobs.some(b => b.summary_id === sjReject.summary_id), '보존 테스트: 거절 시에도 즉시 encrypted_blob 삭제');

  // 17-c) 승인 처리 실패 시(이미 처리된 건 재시도) blob은 삭제되지 않아야 함 — 이미 삭제된 상태이므로
  // "새로 지워지는 부작용"이 없는지를 확인(상태 전이 성공과 같은 순서로만 삭제되는 안전성 회귀 방지).
  const tok7c = await getAuthToken(store, env, RID7, kp7.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: sjReject.summary_id, status: 'APPROVED', restaurant_id: RID7, auth_token: tok7c });
  ok(r.status === 409, '보존 테스트: 이미 처리된 건 재승인 시도는 409(전이 실패 시 삭제 로직도 실행 안 됨)');

  // 17-d) 미수령 72시간 경과 → inbox 조회 시점에도 즉시 제외(이중 방어 1단계, cron 이전)
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RID7, restaurant_name: '보존테스트', total_amount: 700, member_count: 2, batch_hash: 'h-retain-expire' },
    blob: { restaurant_id: RID7, ciphertext: badCipher }
  });
  const sjExpire = await r.json();
  r = await inboxOf(store, env, RID7, kp7.privateKey);
  ok((await r.json()).some(x => x.summary_id === sjExpire.summary_id), '보존 테스트: 만료 전(정상 PENDING)에는 inbox에 노출');
  const summaryToAge = store._dump().summaries.find(s => s.id === sjExpire.summary_id);
  summaryToAge.created_at = Date.now() - (72 * 60 * 60 * 1000 + 60 * 1000); // 72시간 + 1분 전 제출로 시뮬레이션
  r = await inboxOf(store, env, RID7, kp7.privateKey);
  ok(!(await r.json()).some(x => x.summary_id === sjExpire.summary_id), '보존 테스트: 미수령 72시간 경과 항목은 cron 실행 전에도 inbox 쿼리 조건으로 제외(이중 방어)');

  // 17-e) TTL cron: 72시간 경과 PENDING → EXPIRED 전이 + blob 즉시 삭제(이중 방어 2단계)
  const cleanup1 = await store.cleanupTTL(Date.now());
  ok(cleanup1.expiredSummaries >= 1, '보존 테스트: TTL cron이 미수령 만료 항목을 처리(expiredSummaries>=1)');
  const dumpAfterExpireCron = store._dump();
  const expiredSummary = dumpAfterExpireCron.summaries.find(s => s.id === sjExpire.summary_id);
  ok(!!expiredSummary && expiredSummary.status === 'EXPIRED', '보존 테스트: 미수령 72시간 경과 항목이 EXPIRED로 전이됨');
  ok(!dumpAfterExpireCron.blobs.some(b => b.summary_id === sjExpire.summary_id), '보존 테스트: EXPIRED 전이 시 encrypted_blob 즉시 삭제');

  // EXPIRED 상태는 더 이상 승인/거절 대상이 아님(PENDING 전이 가드에 걸림)
  const tok7d = await getAuthToken(store, env, RID7, kp7.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: sjExpire.summary_id, status: 'APPROVED', restaurant_id: RID7, auth_token: tok7d });
  ok(r.status === 409, '보존 테스트: EXPIRED 상태는 승인/거절 시도 시 409(상태 전이 가드)');

  // 17-f) 비식별 요약(총액·인원·해시)도 처리 후 30일 지나면 TTL cron이 삭제(APPROVED/REJECTED/EXPIRED 공통)
  expiredSummary.processed_at = Date.now() - (30 * 24 * 60 * 60 * 1000 + 60 * 1000);
  const cleanup2 = await store.cleanupTTL(Date.now());
  ok(cleanup2.deletedSummaries >= 1, '보존 테스트: 30일 지난 EXPIRED 비식별 요약도 TTL cron에서 삭제 대상에 포함');
  ok(!store._dump().summaries.some(s => s.id === sjExpire.summary_id), '보존 테스트: 30일 경과 후 EXPIRED summary 행 자체도 제거됨(30일 보관 정책 그대로 적용)');

  // 18) 업무용 연락처(§4.5): 카톡 오픈채팅 링크·공식 접수 이메일(둘 다 선택, 소유 증명 필요)
  const RID9 = vid('MGT-0009');
  const kp9 = await genKeyPair();
  const spki9 = b64(await subtle.exportKey('spki', kp9.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID9, restaurant_name: '연락처테스트', public_key: spki9 });
  ok(r.status === 200, 'contact: 사전 공개키 등록 200');

  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RID9, kakao_link: 'https://open.kakao.com/o/abc123' });
  ok(r.status === 401, 'contact: auth_token 없이 401(auth_required)');

  const tok9 = await getAuthToken(store, env, RID9, kp9.privateKey);
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RID9, auth_token: tok9, kakao_link: 'https://notkakao.example/o/abc' });
  ok(r.status === 400, 'contact: open.kakao.com 아닌 카톡 링크 400(invalid_kakao_link)');

  const tok9b = await getAuthToken(store, env, RID9, kp9.privateKey);
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RID9, auth_token: tok9b, email: 'not-an-email' });
  ok(r.status === 400, 'contact: 형식 어긋난 이메일 400(invalid_email)');

  const tok9c = await getAuthToken(store, env, RID9, kp9.privateKey);
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RID9, auth_token: tok9c, kakao_link: 'https://open.kakao.com/o/abc123', email: 'owner@restaurant.example' });
  ok(r.status === 200, 'contact: 정상 등록(카톡+이메일) 200');

  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID9);
  const pk9 = await r.json();
  ok(pk9.contact && pk9.contact.kakao_link === 'https://open.kakao.com/o/abc123' && pk9.contact.email === 'owner@restaurant.example', 'contact: public-key 응답에 등록된 연락처 노출');

  // 미등록 음식점 연락처 등록은 auth_token 자체가 발급될 수 없어 401로 먼저 걸러짐(§4.1 전제).
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=MGT-NOPE-CONTACT');
  const pk9x = await r.json();
  ok(r.status === 404 && !('contact' in pk9x), 'contact: 미등록 restaurant_id의 public-key 조회는 여전히 404(연락처 필드 없음)');

  const tok9d = await getAuthToken(store, env, RID9, kp9.privateKey);
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RID9, auth_token: tok9d, kakao_link: '', email: '' });
  ok(r.status === 200, 'contact: 빈 문자열로 삭제 요청 200');
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID9);
  const pk9b = await r.json();
  ok(pk9b.contact.kakao_link === null && pk9b.contact.email === null, 'contact: 빈 문자열 제출 후 연락처가 null로 삭제됨');

  // 해제(30일 휴지통, §4.12) 중에는 연락처가 외부에 보이지 않지만(public-key 404), **같은 열쇠로
  // 되돌리면** 연락처도 그대로 살아난다 — 같은 기기·같은 사장님이기 때문이다.
  const tok9e = await getAuthToken(store, env, RID9, kp9.privateKey);
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RID9, auth_token: tok9e, kakao_link: 'https://open.kakao.com/o/xyz789' });
  ok(r.status === 200, 'contact: deregister 전 연락처 재등록 200');
  const tok9f = await getAuthToken(store, env, RID9, kp9.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID9, auth_token: tok9f });
  ok(r.status === 200, 'contact: deregister 200');
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID9);
  ok(r.status === 404, 'contact: 해제 중에는 연락처가 담당자에게 보이지 않음(public-key 404)');
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID9, restaurant_name: '연락처테스트', public_key: spki9 });
  const rj9re = await r.json();
  ok(r.status === 200 && rj9re.reactivated === true, 'contact: deregister 후 같은 열쇠 재등록은 되돌리기(reactivated:true)');
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID9);
  const pk9c = await r.json();
  ok(pk9c.contact.kakao_link === 'https://open.kakao.com/o/xyz789', 'contact: 같은 열쇠 되돌리기에서는 연락처가 보존됨');
  // 반대로 해제된 가게를 '다른 열쇠'가 선착순으로 인수하면(다음 주인) 옛 연락처는 물려받지 않는다.
  const tok9g = await getAuthToken(store, env, RID9, kp9.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RID9, auth_token: tok9g });
  ok(r.status === 200, 'contact: 인수 시나리오용 재해제 200');
  const kp9b = await genKeyPair();
  const spki9b = b64(await subtle.exportKey('spki', kp9b.publicKey));
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RID9, restaurant_name: '연락처테스트', public_key: spki9b });
  ok(r.status === 200 && !(await r.json()).reactivated, 'contact: 해제 후 다른 열쇠 등록은 선착순 신규 등록(되돌리기 아님)');
  r = await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RID9);
  const pk9d = await r.json();
  ok(pk9d.contact.kakao_link === null && pk9d.contact.email === null, 'contact: 다른 열쇠 인수 시 이전 연락처는 소멸(다음 주인이 물려받지 않음)');

  // 19) 비식별 집계 통계 + 관리자 통계 API + 피드백 수신
  // 현재 연월(UTC) — 서버의 stats_counter 월별 발송 키 및 admin this_month와 동일 규칙.
  const nowD = new Date();
  const curYM = nowD.getUTCFullYear() + '-' + String(nowD.getUTCMonth() + 1).padStart(2, '0');
  const envAdmin = { ...env, ADMIN_TOKEN: 'super-secret-admin-token' };

  // 19-a) 관리자 API 미설정 → 503
  r = await callH(store, env, 'GET', '/api/admin/stats', undefined, {});
  ok(r.status === 503 && (await r.json()).error === 'admin_not_configured', 'admin/stats: ADMIN_TOKEN 미설정 시 503(admin_not_configured)');

  // 19-b) 무토큰·오토큰 → 401
  r = await callH(store, envAdmin, 'GET', '/api/admin/stats', undefined, {});
  ok(r.status === 401 && (await r.json()).error === 'unauthorized', 'admin/stats: 토큰 없이 401(unauthorized)');
  r = await callH(store, envAdmin, 'GET', '/api/admin/stats', undefined, { 'X-Admin-Token': 'wrong-token' });
  ok(r.status === 401, 'admin/stats: 오토큰 401(상수시간 비교)');

  // 19-c) submit 성공 시 비식별 집계 증가(seen_institution·sends·members/amount)
  const RIDstat = vid('MGT-STATS-1');
  const kpStat = await genKeyPair();
  const spkiStat = b64(await subtle.exportKey('spki', kpStat.publicKey));
  const dumpS0 = store._dump();
  const registrationsBefore = dumpS0.counters.get('registrations') || 0;
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDstat, restaurant_name: '집계테스트', public_key: spkiStat });
  const dumpS1 = store._dump();
  ok(dumpS1.seenRestaurants.has(RIDstat), '집계: register-key 신규 등록 시 seen_restaurant에 공개ID 기록');
  ok((dumpS1.counters.get('registrations') || 0) === registrationsBefore + 1, '집계: 신규 등록 시 registrations 카운터 +1');

  const sendsBefore = dumpS1.counters.get('sends') || 0;
  const monthBefore = dumpS1.counters.get('sends_' + curYM) || 0;
  const membersBefore = dumpS1.counters.get('members_total') || 0;
  const amountBefore = dumpS1.counters.get('amount_total') || 0;
  const pubStat = await subtle.importKey('spki', unb64(spkiStat), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const blobStat = await encryptBlob([{ name: 'A', dept: '집계부서', amount: 1000 }], pubStat);
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { institution: '집계기관', department: '집계부서', restaurant_id: RIDstat, restaurant_name: '집계테스트', year_month: curYM, total_amount: 1000, member_count: 5, batch_hash: 'h-stats-1' },
    blob: { restaurant_id: RIDstat, ciphertext: blobStat }
  });
  ok(r.status === 200, '집계: 제출 200');
  const dumpS2 = store._dump();
  ok((dumpS2.counters.get('sends') || 0) === sendsBefore + 1, '집계: 제출 성공 시 sends 카운터 +1');
  ok((dumpS2.counters.get('sends_' + curYM) || 0) === monthBefore + 1, '집계: 제출 성공 시 sends_현재월 카운터 +1');
  ok(dumpS2.seenInstitutions.has('집계기관'), '집계: seen_institution에 기관명(비개인 조직정보) 기록');
  ok((dumpS2.counters.get('members_total') || 0) === membersBefore + 5, '집계: members_total += member_count(집계값만)');
  ok((dumpS2.counters.get('amount_total') || 0) === amountBefore + 1000, '집계: amount_total += total_amount(집계값만)');
  // 불변식: 집계 어디에도 직원명·개인별 금액이 없다(조직정보·집계 카운터만).
  ok(dumpS2.seenInstitutions.size >= 1 && ![...dumpS2.seenInstitutions].some(v => v === 'A'),
    '집계: seen_institution에 직원명이 섞이지 않음(기관명만)');

  // 19-d) 관리자 API 정상 200 + 구조·집계 반영
  r = await callH(store, envAdmin, 'GET', '/api/admin/stats', undefined, { 'X-Admin-Token': 'super-secret-admin-token' });
  const st = await r.json();
  ok(r.status === 200 && st.restaurants && typeof st.restaurants.current === 'number' && typeof st.restaurants.total === 'number'
    && typeof st.institutions_total === 'number' && typeof st.departments_total === 'number'
    && st.sends && typeof st.sends.total === 'number' && typeof st.sends.this_month === 'number'
    && typeof st.pending === 'number' && typeof st.members_total === 'number' && typeof st.amount_total === 'number'
    && Array.isArray(st.feedback), 'admin/stats: 정상 토큰 200 + 계약 구조 일치');
  ok(st.restaurants.total >= 1 && st.institutions_total >= 1 && st.sends.total >= 1 && st.sends.this_month >= 1,
    'admin/stats: seen_restaurant·seen_institution·sends(총·이번달) 집계 반영');
  // 개인정보 필드 부재 확인: 응답 어디에도 직원명·개인금액·이메일 평문이 없다.
  const stStr = JSON.stringify(st);
  ok(!stStr.includes('"name"') && !/officer@|@seoul\.go\.kr/.test(stStr), 'admin/stats: 응답에 개인 식별 필드(직원명·기관이메일) 없음');

  // 19-e) 피드백 저장 → admin stats에 노출(최신순)
  r = await call(store, env, 'POST', '/api/feedback', { role: '음식점', message: '수수료가 없어서 좋아요', contact: 'https://open.kakao.com/o/fb1' });
  ok(r.status === 200 && (await r.json()).ok === true, 'feedback: 정상 저장 200(ok:true)');
  r = await call(store, env, 'POST', '/api/feedback', { role: '기관', message: '엑셀 업로드가 편합니다' });
  ok(r.status === 200, 'feedback: contact 없이도 저장 200');
  // 두 피드백이 동일 ms에 저장될 수 있으므로 '수수료가…' 저장 시각을 명시적으로 과거로 되돌려
  // 최신순 정렬(더 최근인 '엑셀…'이 앞)을 결정적으로 검증한다(다른 테스트의 시각 주입과 동일 기법).
  store._dump().feedbacks.forEach(f => { if (f.message === '수수료가 없어서 좋아요') f.created_at -= 60 * 1000; });
  r = await callH(store, envAdmin, 'GET', '/api/admin/stats', undefined, { 'X-Admin-Token': 'super-secret-admin-token' });
  const st2 = await r.json();
  ok(st2.feedback.some(f => f.message === '수수료가 없어서 좋아요' && f.role === '음식점'), 'feedback: admin stats feedback 배열에 최근 피드백 노출');
  const idxNew = st2.feedback.findIndex(f => f.message === '엑셀 업로드가 편합니다');
  const idxOld = st2.feedback.findIndex(f => f.message === '수수료가 없어서 좋아요');
  ok(idxNew !== -1 && idxOld !== -1 && idxNew < idxOld, 'feedback: admin stats feedback는 최신순 정렬(더 최근 항목이 앞)');

  // 19-f) 피드백 검증: role 화이트리스트·message/contact 길이
  r = await call(store, env, 'POST', '/api/feedback', { role: '해커', message: 'x' });
  ok(r.status === 400 && (await r.json()).error === 'invalid_role', 'feedback: 화이트리스트 밖 role 400(invalid_role)');
  r = await call(store, env, 'POST', '/api/feedback', { role: '기관', message: '' });
  ok(r.status === 400, 'feedback: 빈 message 400');
  r = await call(store, env, 'POST', '/api/feedback', { role: '기관', message: 'a'.repeat(2001) });
  ok(r.status === 400, 'feedback: message 2000자 초과 400');
  r = await call(store, env, 'POST', '/api/feedback', { role: '기타', message: '정상', contact: 'a'.repeat(201) });
  ok(r.status === 400, 'feedback: contact 200자 초과 400');
  r = await call(store, env, 'POST', '/api/feedback', { role: '기타', message: '정상', contact: 'a'.repeat(200) });
  ok(r.status === 200, 'feedback: 경계값(message 1자·contact 200자) 정상 저장 200');

  // 20) 관할 지역(district) 등록 + 지역별 조회(registered-list) — §4.6
  // 공개 사업장 정보(관할지역)는 §0 zero-knowledge 불변식과 무관(공개값 — 평문 저장 허용).
  const mkKey = async () => { const kp = await genKeyPair(); return { kp, spki: b64(await subtle.exportKey('spki', kp.publicKey)) }; };
  const kA = await mkKey(), kB = await mkKey(), kC = await mkKey(), kD = await mkKey(), kE = await mkKey(), kL = await mkKey();

  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-A'), restaurant_name: '다라식당', public_key: kA.spki, district: '서울특별시 광진구' });
  ok(r.status === 200, 'registered-list: district 포함 등록 200');
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-B'), restaurant_name: '가나분식', public_key: kB.spki, district: '서울특별시 광진구' });
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-C'), restaurant_name: '나다김밥', public_key: kC.spki, district: '서울특별시 광진구' });
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-D'), restaurant_name: '성동식당', public_key: kD.spki, district: '서울특별시 성동구' });
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-E'), restaurant_name: '분당한정식', public_key: kE.spki, district: '경기도 성남시' });
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-L'), restaurant_name: '레거시광진', public_key: kL.spki }); // district 없음(레거시)

  // 연락처를 등록해도 registered-list 응답에는 노출되지 않아야 함(공개 정보만) — 강한 검증용.
  const tokB = await getAuthToken(store, env, vid('D-B'), kB.kp.privateKey);
  await call(store, env, 'POST', '/api/contact', { restaurant_id: vid('D-B'), auth_token: tokB, kakao_link: 'https://open.kakao.com/o/dbcontact', email: 'db@example.example' });

  // 20-a) sido+sigungu 조회 → 광진구 3곳만, 이름 가나다 정렬, 레거시 제외, 연락처 미포함
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  const rl = await r.json();
  ok(r.status === 200 && Array.isArray(rl.restaurants), 'registered-list: 200 + restaurants 배열');
  ok(rl.restaurants.length === 3, 'registered-list: sido+sigungu 매칭 3곳만(레거시 미포함)');
  ok(rl.restaurants.map(x => x.restaurant_name).join(',') === '가나분식,나다김밥,다라식당', 'registered-list: 이름 가나다 정렬');
  ok(rl.restaurants.every(x => x.district === '서울특별시 광진구'), 'registered-list: 반환 district가 조회 지역과 일치');
  ok(!rl.restaurants.some(x => x.restaurant_id === vid('D-L')), 'registered-list: district 없는 레거시 등록분은 미노출');
  ok(rl.restaurants.every(x => Object.keys(x).sort().join(',') === 'district,registered_at,restaurant_id,restaurant_name,verified'),
    'registered-list: 각 항목은 id·이름·district·registered_at·verified만(연락처 등 미포함 — 연락처 등록된 D-B도 노출 안 됨)');
  ok(rl.restaurants.every(x => typeof x.registered_at === 'number' && x.registered_at > 0),
    'registered-list: registered_at(등록 시각) 포함 — 담당자 웹 "신규 등록" 배지용');
  ok(rl.restaurants.every(x => x.verified === 1),
    'registered-list: 공공데이터 대조에 성공한 등록분은 verified=1');

  // 20-b) sigungu 없이 sido 전체 → 서울 4곳(광진3+성동1), 다른 시도(경기)·레거시 제외
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시'));
  const rlSido = await r.json();
  ok(rlSido.restaurants.length === 4, 'registered-list: sigungu 없이 sido 전체 조회(서울 광진3+성동1=4)');
  ok(rlSido.restaurants.some(x => x.restaurant_id === vid('D-D')) && !rlSido.restaurants.some(x => x.restaurant_id === vid('D-E')),
    'registered-list: 시도 전체는 다른 시군구 포함하되 다른 시도(경기)는 제외');

  // 20-c) sido 누락 400
  r = await call(store, env, 'GET', '/api/registered-list?sigungu=' + encodeURIComponent('광진구'));
  ok(r.status === 400 && (await r.json()).error === 'sido_required', 'registered-list: sido 누락 400(sido_required)');

  // 20-d) 같은 키 멱등 재등록으로 district 갱신(레거시 채우기)
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-L'), restaurant_name: '레거시광진', public_key: kL.spki, district: '서울특별시 광진구' });
  ok(r.status === 200, 'registered-list: 레거시 동일 키 재등록(district 포함) 200(멱등)');
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  ok((await r.json()).restaurants.some(x => x.restaurant_id === vid('D-L') && x.district === '서울특별시 광진구'),
    'registered-list: 동일 키 멱등 재등록으로 district가 채워져 목록에 노출됨');

  // 20-e) 소유증명(다른 키) 재등록 경로에서도 district 갱신(광진→성동 이동)
  const kA2 = await mkKey();
  const tokA = await getAuthToken(store, env, vid('D-A'), kA.kp.privateKey);
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-A'), restaurant_name: '다라식당', public_key: kA2.spki, auth_token: tokA, district: '서울특별시 성동구' });
  ok(r.status === 200, 'registered-list: 소유증명 후 다른 키 재등록(district 변경) 200');
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('성동구'));
  ok((await r.json()).restaurants.some(x => x.restaurant_id === vid('D-A') && x.district === '서울특별시 성동구'),
    'registered-list: 소유증명 재등록 경로에서도 district 갱신(성동구 목록에 노출)');
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  ok(!(await r.json()).restaurants.some(x => x.restaurant_id === vid('D-A')), 'registered-list: district 갱신 후 이전 시군구(광진구)에서는 제외');

  // 20-f) district 길이 상한(100자) 초과 400
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('D-LEN'), restaurant_name: 'x', public_key: kD.spki, district: '서'.repeat(101) });
  ok(r.status === 400, 'registered-list: district 길이 상한(100자) 초과 400');

  // 20-g) 레이트리밋: registered-list는 public-key와 동일한 강화 한도(분당 20)로 별도(독립 카운터) 제한
  let rlLimited = false;
  for (let i = 0; i < 25; i++) {
    const rr = await handle(new Request('http://localhost/api/registered-list?sido=' + encodeURIComponent('서울특별시'), { method: 'GET', headers: { 'CF-Connecting-IP': '203.0.113.77' } }), env, store);
    if (rr.status === 429) { rlLimited = true; break; }
  }
  ok(rlLimited, 'registered-list: 강화된 레이트리밋(분당 20회) 초과 시 429');
  const rlOther = await handle(new Request('http://localhost/api/registered?ids=rl-list-other', { method: 'GET', headers: { 'CF-Connecting-IP': '203.0.113.77' } }), env, store);
  ok(rlOther.status === 200, 'registered-list: 강화된 레이트리밋은 registered-list 전용(다른 엔드포인트 영향 없음)');

  // 20-h) 회귀(중대): 시군구명이 다른 시군구명의 '부분문자열'인 실제 충돌 3쌍에서 남의 관할이 섞이면 안 됨.
  // 과거 구현(district LIKE '%{시군구}%')은 아래 3쌍에서 상대 구의 음식점을 함께 반환했고, 담당자가
  // '다른 구의 음식점'에 직원 명단을 보낼 수 있는 경로였다 → 정규화 후 정확 일치로 고정(§4.6).
  const kJ = await mkKey(); // 관할 매칭 검증용(등록 id만 다르면 되므로 키는 공유)
  const jur = [
    [vid('J-BS-SEO'), '부산서구식당', '부산광역시 서구'], [vid('J-BS-GANGSEO'), '부산강서구식당', '부산광역시 강서구'],
    [vid('J-DG-SEO'), '대구서구식당', '대구광역시 서구'], [vid('J-DG-DALSEO'), '대구달서구식당', '대구광역시 달서구'],
    [vid('J-GG-YJ'), '양주시식당', '경기도 양주시'], [vid('J-GG-NYJ'), '남양주시식당', '경기도 남양주시'],
  ];
  for (const [id, name, district] of jur)
    await call(store, env, 'POST', '/api/register-key', { restaurant_id: id, restaurant_name: name, public_key: kJ.spki, district });

  const listDistrict = async (sido, sigungu) => {
    const qs = '/api/registered-list?sido=' + encodeURIComponent(sido) + (sigungu !== undefined ? '&sigungu=' + encodeURIComponent(sigungu) : '');
    const rr = await call(store, env, 'GET', qs);
    return { status: rr.status, ids: ((await rr.json()).restaurants || []).map(x => x.restaurant_id) };
  };
  const pairs = [
    ['부산광역시', '서구', vid('J-BS-SEO'), '강서구', vid('J-BS-GANGSEO')],
    ['대구광역시', '서구', vid('J-DG-SEO'), '달서구', vid('J-DG-DALSEO')],
    ['경기도', '양주시', vid('J-GG-YJ'), '남양주시', vid('J-GG-NYJ')],
  ];
  for (const [sido, shortName, shortId, longName, longId] of pairs) {
    const a = await listDistrict(sido, shortName);
    ok(a.ids.length === 1 && a.ids[0] === shortId,
      `registered-list: ${sido} ${shortName} 조회에 ${longName}(${longId}) 미포함 — 자기 관할 1곳만`);
    const bq = await listDistrict(sido, longName);
    ok(bq.ids.length === 1 && bq.ids[0] === longId,
      `registered-list: ${sido} ${longName} 조회에 ${shortName}(${shortId}) 미포함 — 자기 관할 1곳만`);
  }
  // 시도 전체 조회에서는 두 구가 모두(그리고 둘만) 나온다 — 정확 일치가 '누락'을 만들지 않음을 확인.
  const bsAll = await listDistrict('부산광역시');
  ok(bsAll.ids.length === 2 && bsAll.ids.includes(vid('J-BS-SEO')) && bsAll.ids.includes(vid('J-BS-GANGSEO')),
    'registered-list: 시도 전체 조회는 서구·강서구 둘 다 반환(정확 일치가 누락을 만들지 않음)');
  // 다른 시도의 같은 이름 시군구(대구 서구)는 부산 서구 조회에 섞이지 않는다(시도 경계).
  const bsSeo = await listDistrict('부산광역시', '서구');
  ok(!bsSeo.ids.includes(vid('J-DG-SEO')), 'registered-list: 동명 시군구(서구)라도 다른 시도(대구)는 제외');

  // 20-i) 공백 변형 관용: 저장 시 정규화(연속 공백·앞뒤 공백) + 조회 파라미터 정규화 + 레거시 행 관용.
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('J-WS'), restaurant_name: '공백변형식당', public_key: kJ.spki, district: '  부산광역시   서구  ' });
  ok(r.status === 200, 'registered-list: 공백 변형 district 등록 200');
  let ws = await listDistrict('부산광역시', '서구');
  ok(ws.ids.includes(vid('J-WS')), 'registered-list: 등록 시 공백 변형(앞뒤·연속)은 정규화되어 정확 일치로 조회됨');
  ok(store._dump().keys.get(vid('J-WS')).district === '부산광역시 서구', 'registered-list: 저장값 자체가 "{시도} {시군구}" 정규형으로 보관됨');
  ws = await listDistrict(' 부산광역시 ', ' 서구 ');
  ok(ws.ids.includes(vid('J-WS')) && ws.ids.includes(vid('J-BS-SEO')) && !ws.ids.includes(vid('J-BS-GANGSEO')),
    'registered-list: 조회 파라미터의 앞뒤 공백도 정규화(관용) — 단 강서구는 여전히 제외');
  // 레거시/외부 유입으로 정규형이 아닌 값이 이미 저장돼 있어도 조회에서 관용(D1은 SQL TRIM/REPLACE로 동등 처리).
  await store.setDistrict(vid('J-WS'), '부산광역시  서구');
  ws = await listDistrict('부산광역시', '서구');
  ok(ws.ids.includes(vid('J-WS')), 'registered-list: 정규형이 아닌 레거시 저장값(연속 공백)도 조회 시 관용');
  await store.setDistrict(vid('J-WS'), '부산광역시 강서구'); // 정리: 이후 카운트 테스트에 영향 없도록 다른 구로 이동
  ws = await listDistrict('부산광역시', '서구');
  ok(!ws.ids.includes(vid('J-WS')), 'registered-list: district 변경 후 이전 시군구 목록에서 제외(정확 일치)');

  // 20-j) 경계 고정: 시도명의 부분문자열·와일드카드로는 조회되지 않는다(LIKE 이스케이프 포함).
  const partial = await listDistrict('부산');
  ok(partial.status === 200 && partial.ids.length === 0, 'registered-list: 시도명 부분문자열("부산")은 매칭되지 않음(경계 고정)');
  const wild = await listDistrict('%');
  ok(wild.status === 200 && wild.ids.length === 0, 'registered-list: sido 와일드카드(%)는 리터럴로 처리 — 전체 목록 유출 없음');
  const wild2 = await listDistrict('부산광역시', '%');
  ok(wild2.status === 200 && wild2.ids.length === 0, 'registered-list: sigungu 와일드카드(%)도 리터럴 — 시도 전체 유출 없음');
  // district가 NULL(레거시)인 행은 어떤 조회에도 나오지 않는다(3쌍 회귀 데이터와 무관하게 재확인).
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: vid('J-NULL'), restaurant_name: '무관할식당', public_key: kJ.spki });
  const nullAll = await listDistrict('부산광역시');
  ok(!nullAll.ids.includes(vid('J-NULL')), 'registered-list: district NULL 행은 시도 전체 조회에서도 제외');

  // 21) 알림 배지·경량 폴링용 개수 조회(/api/inbox-count) — 응답은 {count} 뿐, inbox와 동일 필터
  const RIDC = vid('MGT-CNT1');
  const kCnt = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDC, restaurant_name: '카운트식당', public_key: kCnt.spki });
  ok(r.status === 200, 'inbox-count: 테스트용 음식점 공개키 등록 200');

  // 21-a) 신청 0건 → count 0 (미등록 id도 동일하게 0 — 등록 여부를 새로 노출하지 않음)
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDC);
  const cnt0 = await r.json();
  ok(r.status === 200 && cnt0.count === 0, 'inbox-count: 신청 0건이면 count 0');
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=MGT-NO-SUCH');
  ok(r.status === 200 && (await r.json()).count === 0, 'inbox-count: 미등록 음식점도 count 0(등록 여부 미노출)');

  // 21-b) 제출 후 → count 1, 응답에는 개수 외 아무 필드도 없음(요약 메타·암호문 미노출)
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDC, restaurant_name: '카운트식당', year_month: '2026-07', total_amount: 100000, member_count: 1, batch_hash: 'h-count-1' },
    blob: { restaurant_id: RIDC, ciphertext: badCipher }
  });
  const sjCnt = await r.json();
  ok(r.status === 200 && sjCnt.summary_id, 'inbox-count: 사전 제출 200');
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDC);
  const cnt1 = await r.json();
  ok(r.status === 200 && cnt1.count === 1, 'inbox-count: 제출 1건 후 count 1');
  ok(Object.keys(cnt1).sort().join(',') === 'count,registered' && cnt1.registered === true, 'inbox-count: 응답은 count·registered만(기관·부서·총액·암호문 등 미노출 — registered는 2026-12 추가)');
  r = await inboxOf(store, env, RIDC, kCnt.kp.privateKey);
  ok((await r.json()).length === cnt1.count, 'inbox-count: inbox 항목 수와 count 일치(동일 필터)');

  // 21-c) 승인(수령) 후 → count 0 (PENDING 아님)
  const tokCnt = await getAuthToken(store, env, RIDC, kCnt.kp.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: sjCnt.summary_id, status: 'APPROVED', restaurant_id: RIDC, auth_token: tokCnt });
  ok(r.status === 200, 'inbox-count: 승인 200');
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDC);
  ok((await r.json()).count === 0, 'inbox-count: 승인 후 count 0');

  // 21-d) restaurant_id 누락 → 400 (기존 /api/inbox와 동일 메시지)
  r = await call(store, env, 'GET', '/api/inbox-count');
  ok(r.status === 400 && (await r.json()).error === 'restaurant_id 필요', 'inbox-count: restaurant_id 누락 400');
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=');
  ok(r.status === 400, 'inbox-count: 빈 restaurant_id도 400');

  // 21-e) 72시간 경과 미수령 건은 세지 않음(inbox와 동일한 이중 방어 1단계)
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RIDC, restaurant_name: '카운트식당', total_amount: 700, member_count: 2, batch_hash: 'h-count-expire' },
    blob: { restaurant_id: RIDC, ciphertext: badCipher }
  });
  const sjCntExp = await r.json();
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDC);
  ok((await r.json()).count === 1, 'inbox-count: 만료 전 신규 제출은 count 1');
  const cntToAge = store._dump().summaries.find(s => s.id === sjCntExp.summary_id);
  cntToAge.created_at = Date.now() - (72 * 60 * 60 * 1000 + 60 * 1000); // 72시간 + 1분 전 제출로 시뮬레이션
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDC);
  ok((await r.json()).count === 0, 'inbox-count: 72시간 경과 미수령 건은 cron 이전에도 카운트 제외');

  // 22) 재제출 멱등 응답의 상태 명시(재전송 블랙홀 수정): 동일 (restaurant_id,batch_hash) 재제출은
  // 새 행을 만들 수 없으므로(UNIQUE), 응답의 deduped·status로 "이미 어떻게 처리됐는지"를 알려준다.
  const RIDD = vid('MGT-DEDUP');
  const kDup = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDD, restaurant_name: '재전송식당', public_key: kDup.spki });
  ok(r.status === 200, 'dedup: 테스트용 공개키 등록 200');
  const submitDup = (batch_hash) => call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RIDD, restaurant_name: '재전송식당', total_amount: 1000, member_count: 1, batch_hash },
    blob: { restaurant_id: RIDD, ciphertext: badCipher }
  });

  // 22-a) 신규 제출 응답은 기존 계약 그대로(summary_id만 — deduped/status 없음)
  r = await submitDup('h-dedup-pending');
  const dupNew = await r.json();
  ok(r.status === 200 && !!dupNew.summary_id && !('deduped' in dupNew) && !('status' in dupNew),
    'dedup: 신규 제출 응답은 기존 그대로 {summary_id}만(deduped·status 없음)');

  // 22-b) PENDING 상태에서 재제출 → deduped:true, status:'PENDING'
  r = await submitDup('h-dedup-pending');
  const dupPending = await r.json();
  ok(r.status === 200 && dupPending.summary_id === dupNew.summary_id && dupPending.deduped === true && dupPending.status === 'PENDING',
    'dedup: PENDING 재제출 → {deduped:true, status:"PENDING"}');

  // 22-c) 승인 후 재제출 → deduped:true, status:'APPROVED'
  r = await submitDup('h-dedup-approved');
  const dupAppSubmit = await r.json();
  const tokDupA = await getAuthToken(store, env, RIDD, kDup.kp.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: dupAppSubmit.summary_id, status: 'APPROVED', restaurant_id: RIDD, auth_token: tokDupA });
  ok(r.status === 200, 'dedup: 승인 200');
  r = await submitDup('h-dedup-approved');
  const dupApproved = await r.json();
  ok(r.status === 200 && dupApproved.summary_id === dupAppSubmit.summary_id && dupApproved.deduped === true && dupApproved.status === 'APPROVED',
    'dedup: 승인 후 재제출 → {deduped:true, status:"APPROVED"}(같은 명단이 다시 안 뜨는 이유를 응답으로 알림)');

  // 22-d) 거절 후 재제출 → deduped:true, status:'REJECTED'
  r = await submitDup('h-dedup-rejected');
  const dupRejSubmit = await r.json();
  const tokDupR = await getAuthToken(store, env, RIDD, kDup.kp.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: dupRejSubmit.summary_id, status: 'REJECTED', restaurant_id: RIDD, auth_token: tokDupR });
  ok(r.status === 200, 'dedup: 거절 200');
  r = await submitDup('h-dedup-rejected');
  const dupRejected = await r.json();
  ok(r.status === 200 && dupRejected.summary_id === dupRejSubmit.summary_id && dupRejected.deduped === true && dupRejected.status === 'REJECTED',
    'dedup: 거절 후 재제출 → {deduped:true, status:"REJECTED"}');
  ok(store._dump().summaries.filter(s => s.restaurant_id === RIDD).length === 3,
    'dedup: 3종 재제출로도 새 summary 행이 생기지 않음(총 3건 유지)');

  // 23) blob 없는 고아 summary는 inbox·inbox-count 양쪽에서 동일하게 제외(D1 JOIN 시맨틱 통일)
  const RIDO = vid('MGT-ORPHAN');
  const kOrp = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDO, restaurant_name: '고아테스트', public_key: kOrp.spki });
  r = await submitDup('h-orphan-keep'); // 다른 음식점(RIDD) 건 — RIDO 계산에 영향 없음 확인용
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RIDO, restaurant_name: '고아테스트', total_amount: 300, member_count: 1, batch_hash: 'h-orphan' },
    blob: { restaurant_id: RIDO, ciphertext: badCipher }
  });
  const sjOrphan = await r.json();
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDO);
  ok((await r.json()).count === 1, 'orphan: blob 있는 PENDING은 count 1');
  // blob만 사라진 상태(고아 summary)를 저장소에서 직접 만든다 — 부분 정리·수령 실패의 잔재 시뮬레이션.
  const dumpOrphan = store._dump();
  const oi = dumpOrphan.blobs.findIndex(b => b.summary_id === sjOrphan.summary_id);
  dumpOrphan.blobs.splice(oi, 1);
  r = await inboxOf(store, env, RIDO, kOrp.kp.privateKey);
  const inboxOrphan = await r.json();
  ok(inboxOrphan.length === 0, 'orphan: blob 없는 summary는 inbox에서 제외(ciphertext:null 항목도 반환하지 않음)');
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDO);
  const cntOrphan = await r.json();
  ok(cntOrphan.count === 0, 'orphan: inbox-count도 동일하게 제외(열 수 없는 알림 배지 방지)');
  ok(cntOrphan.count === inboxOrphan.length, 'orphan: inbox 항목 수와 inbox-count 완전 일치(필터 시맨틱 동일)');

  // 24) TTL cron 배치화(B10) 회귀: 100개 청크 경계를 넘는 105건도 행 단위 루프와 동일하게 처리된다.
  // beta.55(E-5): 가게별 미수령 상한(30)이 생겨 105건을 한 가게로 보낼 수 없다 → 4곳에 나눠 보낸다
  // (가게당 최대 27건). cron은 가게 구분 없이 전체를 배치로 처리하므로 검증 의미는 그대로다.
  // 2026-12: 같은 보낸 쪽은 가게당 대기 10건 → 11곳에 나눠 보낸다(가게당 최대 10건).
  const RIDBS = ['MGT-BATCH', 'MGT-BATCH-2', 'MGT-BATCH-3', 'MGT-BATCH-4', 'MGT-BATCH-5', 'MGT-BATCH-6', 'MGT-BATCH-7', 'MGT-BATCH-8', 'MGT-BATCH-9', 'MGT-BATCH-10', 'MGT-BATCH-11'].map(x => vid(x));
  for (const rid of RIDBS) {
    const kBat = await mkKey();
    await call(store, env, 'POST', '/api/register-key', { restaurant_id: rid, restaurant_name: '배치테스트', public_key: kBat.spki });
  }
  const batchIds = [];
  for (let i = 0; i < 105; i++) {
    const RIDB = RIDBS[i % RIDBS.length];
    const rb = await call(store, env, 'POST', '/api/submit', {
      summary: { restaurant_id: RIDB, restaurant_name: '배치테스트', total_amount: 100, member_count: 1, batch_hash: 'h-batch-' + i },
      blob: { restaurant_id: RIDB, ciphertext: badCipher }
    });
    batchIds.push((await rb.json()).summary_id);
  }
  ok(batchIds.length === 105 && batchIds.every(Boolean), 'cron 배치: 105건 제출 완료(청크 경계 100 초과)');
  // 105건 중 100건만 72시간 경과로 늙히고, 5건은 최신으로 남겨 "대상만 처리"되는지 확인.
  const dumpBatch = store._dump();
  const agedIds = batchIds.slice(0, 100), freshIds = batchIds.slice(100);
  dumpBatch.summaries.forEach(s => { if (agedIds.includes(s.id)) s.created_at = Date.now() - (72 * 60 * 60 * 1000 + 60 * 1000); });
  const cleanupBatch = await store.cleanupTTL(Date.now());
  ok(cleanupBatch.expiredSummaries >= 100, 'cron 배치: 만료 대상 100건 이상이 한 번의 cron으로 EXPIRED 처리(expiredSummaries>=100)');
  const dumpBatch2 = store._dump();
  ok(agedIds.every(id => { const s = dumpBatch2.summaries.find(x => x.id === id); return s && s.status === 'EXPIRED' && s.processed_at; }),
    'cron 배치: 늙힌 100건이 모두 EXPIRED + processed_at 기록(행 단위 루프와 동일 결과)');
  ok(!dumpBatch2.blobs.some(b => agedIds.includes(b.summary_id)), 'cron 배치: 만료된 100건의 encrypted_blob이 모두 삭제됨');
  ok(freshIds.every(id => { const s = dumpBatch2.summaries.find(x => x.id === id); return s && s.status === 'PENDING'; })
    && dumpBatch2.blobs.filter(b => freshIds.includes(b.summary_id)).length === freshIds.length,
    'cron 배치: 만료되지 않은 5건은 PENDING·blob 그대로 유지(대상만 처리)');
  // 30일 경과 요약 삭제도 배치 경로로 동일 동작
  dumpBatch2.summaries.forEach(s => { if (agedIds.includes(s.id)) s.processed_at = Date.now() - (30 * 24 * 60 * 60 * 1000 + 60 * 1000); });
  const cleanupBatch2 = await store.cleanupTTL(Date.now());
  ok(cleanupBatch2.deletedSummaries >= 100, 'cron 배치: 30일 경과 비식별 요약 100건 이상도 한 번에 삭제(deletedSummaries>=100)');
  ok(!store._dump().summaries.some(s => agedIds.includes(s.id)), 'cron 배치: 30일 경과 요약 행이 모두 제거됨');

  // 24b) feedback 보존기한(180일): cron이 경과분만 삭제하고 최근 것은 남긴다.
  await call(store, env, 'POST', '/api/feedback', { role: '직원', message: '보존기한 테스트(오래된 것)' });
  await call(store, env, 'POST', '/api/feedback', { role: '직원', message: '보존기한 테스트(최근 것)' });
  store._dump().feedbacks.forEach(f => { if (f.message === '보존기한 테스트(오래된 것)') f.created_at = Date.now() - (180 * 24 * 60 * 60 * 1000 + 60 * 1000); });
  await store.cleanupTTL(Date.now());
  const dumpFb = store._dump();
  ok(!dumpFb.feedbacks.some(f => f.message === '보존기한 테스트(오래된 것)'), 'feedback TTL: 180일 경과 피드백은 cron이 삭제');
  ok(dumpFb.feedbacks.some(f => f.message === '보존기한 테스트(최근 것)'), 'feedback TTL: 최근 피드백은 유지');

  // 25) blob items의 '선택 필드 org'는 batch_hash 계산·검증에 영향을 주지 않는다(PROTOCOL §3 canonical
  // = "name|dept|amount" 불변). 서버 관점 왕복(제출 → inbox 조회 → 복호화 → 재계산)으로 확인한다.
  const RIDORG = vid('MGT-ORG1');
  const kOrg = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDORG, restaurant_name: '소속식당', public_key: kOrg.spki });
  ok(r.status === 200, 'org: 테스트용 음식점 공개키 등록 200');

  const orgItems = [
    { name: '김철수', dept: '총무과', amount: 50000, org: '강남구청' },
    { name: '이영희', dept: '세무과', amount: 70000, org: '강남구보건소' },
  ];
  const bareItems = orgItems.map(({ name, dept, amount }) => ({ name, dept, amount }));
  const hOrg = await batchHash(orgItems);
  ok(hOrg === await batchHash(bareItems), 'org: canonical(name|dept|amount)은 org 유무와 무관하게 동일한 batch_hash');

  r = await call(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDORG, restaurant_name: '소속식당', year_month: '2026-07', total_amount: 120000, member_count: 2, batch_hash: hOrg },
    blob: { restaurant_id: RIDORG, ciphertext: await encryptBlob(orgItems, kOrg.kp.publicKey) }
  });
  const sjOrg = await r.json();
  ok(r.status === 200 && !!sjOrg.summary_id && !sjOrg.deduped, 'org: org 포함 명단 제출 200(신규)');

  r = await inboxOf(store, env, RIDORG, kOrg.kp.privateKey);
  const inboxOrg = await r.json();
  const gotOrg = inboxOrg.find(x => x.summary_id === sjOrg.summary_id);
  ok(!!gotOrg && !('batch_hash' in gotOrg.summary), 'org: inbox 요약에는 batch_hash가 없다(오라클 차단 — 검증은 blob 내부 값으로)');
  const plainOrg = await decryptBlob(gotOrg.ciphertext, kOrg.kp.privateKey);
  ok(plainOrg.items.length === 2 && plainOrg.items[0].org === '강남구청' && plainOrg.items[1].org === '강남구보건소',
    'org: 복호화 결과에 선택 필드 org가 그대로 보존됨(서버가 blob을 건드리지 않음)');
  ok(await batchHash(plainOrg.items) === hOrg,
    'org: 수신 측 재계산 해시가 일치(org는 canonical에 포함되지 않음 — 변조 오탐 없음)');
  // 서버는 org를 평문으로 알지 못한다(요약에도, 저장된 암호문에도 평문 org 없음).
  const dumpOrg = store._dump();
  const sRowOrg = dumpOrg.summaries.find(s => s.id === sjOrg.summary_id);
  ok(!!sRowOrg && !('org' in sRowOrg) && !('items' in sRowOrg), 'org: deposit_summary에 org·명단 평문 없음(§0 불변식)');
  ok(dumpOrg.blobs.filter(b => b.summary_id === sjOrg.summary_id).every(b => !b.ciphertext.includes('강남구청')),
    'org: encrypted_blob에도 평문 org 없음(암호문만 저장)');

  // 같은 명단을 org 값만 바꿔 재제출 → 동일 batch_hash라 멱등(deduped) — org가 해시에 섞이지 않는다는 서버 측 증거.
  const orgItems2 = orgItems.map(i => ({ ...i, org: '(소속 표기 변경)' + i.org }));
  ok(await batchHash(orgItems2) === hOrg, 'org: org 값만 달라진 동일 명단의 batch_hash 동일');
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDORG, restaurant_name: '소속식당', year_month: '2026-07', total_amount: 120000, member_count: 2, batch_hash: await batchHash(orgItems2) },
    blob: { restaurant_id: RIDORG, ciphertext: await encryptBlob(orgItems2, kOrg.kp.publicKey) }
  });
  const sjOrg2 = await r.json();
  ok(r.status === 200 && sjOrg2.deduped === true && sjOrg2.summary_id === sjOrg.summary_id,
    'org: org만 다른 재제출은 동일 (restaurant_id,batch_hash)로 멱등 처리(deduped:true)');
  ok(dumpOrg.summaries.filter(s => s.restaurant_id === RIDORG).length === 1, 'org: 재제출로 새 summary 행이 생기지 않음');

  // ══════════════════════════════════════════════════════════════════════════
  // 2026-08 보안 강화(OWASP/ASVS/STRIDE 점검 반영) 회귀
  // ══════════════════════════════════════════════════════════════════════════

  // 26) 열쇠 지문 확인 기록(§4.8) — 가게 선점 방어의 핵심.
  // 지문 = SHA-256(공개키 SPKI raw) → hex 소문자 → 앞 8자 → 대문자 4자씩 하이픈("ABCD-EF12").
  // 세 컴포넌트가 같은 규칙으로 계산해야 하므로 하니스도 서버와 독립적으로 계산해 대조한다.
  const fingerprintOf = async (spkiB64) => {
    const h = await subtle.digest('SHA-256', unb64(spkiB64));
    const s = Array.from(new Uint8Array(h)).map(v => v.toString(16).padStart(2, '0')).join('').slice(0, 8).toUpperCase();
    return s.slice(0, 4) + '-' + s.slice(4, 8);
  };
  const AGT = { 'X-Agency-Token': rjAgencyTok.token };
  const RIDK = vid('MGT-KEYCHECK-1');
  const kKc = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDK, restaurant_name: '지문식당', public_key: kKc.spki });
  ok(r.status === 200, 'keycheck: 테스트용 음식점 등록 200');
  const fpK = await fingerprintOf(kKc.spki);
  ok(/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(fpK), 'keycheck: 지문 형식 "ABCD-EF12"(대문자 hex 4-4)');

  // 26-a) 기관 토큰 없으면 401(저장·조회 양쪽)
  r = await call(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDK, fingerprint: fpK });
  ok(r.status === 401 && (await r.json()).error === 'agency_auth_required', 'keycheck: X-Agency-Token 없이 저장 401(agency_auth_required)');
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDK, fingerprint: fpK }, { 'X-Agency-Token': 'not-a-real-token' });
  ok(r.status === 401, 'keycheck: 무효 토큰으로 저장 401');
  r = await call(store, env, 'GET', '/api/agency/keychecks?institution=' + encodeURIComponent('서울특별시 강남구') + '&department=' + encodeURIComponent('총무과'));
  ok(r.status === 401, 'keycheck: X-Agency-Token 없이 조회 401');

  // 26-b) 정상 저장 200 + 서버가 재계산한 지문 반환
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDK, fingerprint: fpK }, AGT);
  const kcOk = await r.json();
  ok(r.status === 200 && kcOk.ok === true && kcOk.fingerprint === fpK, 'keycheck: 지문 일치 시 저장 200(서버 재계산 지문 반환)');

  // 26-c) 그 부서의 확인 목록 조회 — restaurant_id·fingerprint·checked_at만(인원·금액 등 금지)
  r = await callH(store, env, 'GET', '/api/agency/keychecks?institution=' + encodeURIComponent('서울특별시 강남구') + '&department=' + encodeURIComponent('총무과'), undefined, AGT);
  const kcList = await r.json();
  ok(r.status === 200 && Array.isArray(kcList.keychecks) && kcList.keychecks.length === 1
    && kcList.keychecks[0].restaurant_id === RIDK && kcList.keychecks[0].fingerprint === fpK
    && typeof kcList.keychecks[0].checked_at === 'number', 'keycheck: 확인 목록 조회 200(restaurant_id·fingerprint·checked_at)');
  ok(kcList.keychecks.every(x => Object.keys(x).sort().join(',') === 'checked_at,confirmed_at,fingerprint,key_hash,mine,registered_at,restaurant_id'),
    'keycheck: 응답 항목은 예전 3필드 + 2026-12의 mine·key_hash·confirmed_at·registered_at뿐(인원·금액·기관 이메일 등 다른 정보 없음)');

  // 26-d) 부서 격리: 같은 기관이라도 다른 부서는 '미확인'으로 남는다(부서별 독립 확인)
  r = await callH(store, env, 'GET', '/api/agency/keychecks?institution=' + encodeURIComponent('서울특별시 강남구') + '&department=' + encodeURIComponent('세무과'), undefined, AGT);
  const kcOther = await r.json();
  ok(r.status === 200 && kcOther.keychecks.length === 0, 'keycheck: 같은 기관 다른 부서(세무과)는 미확인 — 부서 격리');
  // 다른 기관도 마찬가지로 격리
  r = await callH(store, env, 'GET', '/api/agency/keychecks?institution=' + encodeURIComponent('부산광역시 서구') + '&department=' + encodeURIComponent('총무과'), undefined, AGT);
  ok((await r.json()).keychecks.length === 0, 'keycheck: 다른 기관도 확인 기록이 공유되지 않음');

  // 26-e) upsert: 같은 (기관,부서,음식점) 재확인은 행이 늘지 않고 갱신만 된다
  const kcBefore = (store._dump().keychecksPerson || store._dump().keychecksDom || store._dump().keychecks).size;
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDK, fingerprint: fpK.toLowerCase() }, AGT);
  ok(r.status === 200, 'keycheck: 소문자 지문도 정규화되어 저장 200');
  ok(kcBefore > 0 && (store._dump().keychecksPerson || store._dump().keychecksDom || store._dump().keychecks).size === kcBefore, 'keycheck: 같은 부서 재확인은 upsert(행 증가 없음)');

  // 26-f) 지문 불일치 409 + 서버가 계산한 current 지문 안내
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDK, fingerprint: 'AAAA-BBBB' }, AGT);
  const kcMis = await r.json();
  ok(r.status === 409 && kcMis.error === 'fingerprint_mismatch' && kcMis.current === fpK,
    'keycheck: 지문 불일치 409(fingerprint_mismatch + current)');
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDK, fingerprint: '지문아님' }, AGT);
  ok(r.status === 400 && (await r.json()).error === 'invalid_fingerprint', 'keycheck: 지문 형식 오류 400(invalid_fingerprint)');
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: vid('MGT-NO-SUCH-KC'), fingerprint: fpK }, AGT);
  ok(r.status === 404, 'keycheck: 미등록 음식점 404');
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '', department: '총무과', restaurant_id: RIDK, fingerprint: fpK }, AGT);
  ok(r.status === 400, 'keycheck: 기관·부서 누락 400');
  r = await callH(store, env, 'GET', '/api/agency/keychecks?institution=' + encodeURIComponent('서울특별시 강남구'), undefined, AGT);
  ok(r.status === 400, 'keycheck: 조회 시 부서 누락 400');

  // 26-g) 핵심 시나리오: 공개키가 바뀌면(가게 선점·기기 교체) 예전 지문은 더 이상 통하지 않는다
  const kKc2 = await mkKey();
  const tokKc = await getAuthToken(store, env, RIDK, kKc.kp.privateKey);
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDK, restaurant_name: '지문식당', public_key: kKc2.spki, auth_token: tokKc });
  ok(r.status === 200, 'keycheck: 소유 증명 후 키 교체 200');
  const fpK2 = await fingerprintOf(kKc2.spki);
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDK, fingerprint: fpK }, AGT);
  const kcAfter = await r.json();
  ok(r.status === 409 && kcAfter.current === fpK2, 'keycheck: 키 교체 후 예전 지문은 409(current는 새 지문 — 담당자가 재확인해야 함)');

  // 26-h) 보존: 열쇠 지문 확인 기록은 TTL cron 정리 대상이 아니다(장기 보관)
  const kcSizeBeforeCron = (store._dump().keychecksPerson || store._dump().keychecksDom || store._dump().keychecks).size;
  await store.cleanupTTL(Date.now());
  ok(kcSizeBeforeCron > 0 && (store._dump().keychecksPerson || store._dump().keychecksDom || store._dump().keychecks).size === kcSizeBeforeCron, 'keycheck: TTL cron이 확인 이력을 지우지 않음(장기 보관)');

  // 27) 가게 등록 강화(F-01) — 공공데이터 실존·상호 대조.
  // callRaw는 목 카탈로그에 자동 등재하지 않으므로 "공공데이터에 없는 가게" 상황을 만든다.
  const kFake = await mkKey();
  r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: vid('MGT-NOT-REAL-1'), restaurant_name: '유령식당', public_key: kFake.spki });
  ok(r.status === 400 && (await r.json()).error === 'store_not_found', 'register-key: 공공데이터에 없는 가게는 400(store_not_found)');
  ok(!store._dump().keys.has(vid('MGT-NOT-REAL-1')), 'register-key: 실존 확인 실패 시 공개키가 저장되지 않음');

  seedStore(vid('MGT-REAL-1'), '진짜식당');
  r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: vid('MGT-REAL-1'), restaurant_name: '남의가게이름', public_key: kFake.spki });
  ok(r.status === 400 && (await r.json()).error === 'store_not_found', 'register-key: id는 실존하나 상호가 다르면 400(선점 방어)');

  const kReal = await mkKey();
  r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: vid('MGT-REAL-1'), restaurant_name: ' 진짜식당 (본점) ', public_key: kReal.spki });
  ok(r.status === 400, 'register-key: 괄호 안 표기가 공공데이터와 다르면 여전히 400(정규화는 공백·괄호 문자만 제거)');
  seedStore(vid('MGT-REAL-2'), '진짜식당(본점)');
  const kReal2 = await mkKey();
  r = await callRaw(store, env, 'POST', '/api/register-key', { restaurant_id: vid('MGT-REAL-2'), restaurant_name: '진짜식당 (본점)', public_key: kReal2.spki });
  ok(r.status === 200, 'register-key: 공백·괄호 표기 차이는 정규화 후 일치로 통과 200');
  ok(store._dump().keys.get(vid('MGT-REAL-2')).verified === 1, 'register-key: 대조 성공 시 verified=1');

  // 공공 API 장애(조회 실패)에는 등록을 막지 않는다 — 가용성 우선, verified=0으로 표시만.
  const envApiDown = { ...env, searchRestaurants: async () => { throw new Error('공공API HTTP 503'); } };
  const kDown = await mkKey();
  r = await callRaw(store, envApiDown, 'POST', '/api/register-key', { restaurant_id: vid('MGT-APIDOWN-1'), restaurant_name: '장애중식당', public_key: kDown.spki, district: '서울특별시 광진구' });
  ok(r.status === 200, 'register-key: 공공API 장애 시에도 등록 200(가용성 우선 — 등록을 막지 않음)');
  ok(store._dump().keys.get(vid('MGT-APIDOWN-1')).verified === 0, 'register-key: 공공API 장애로 판정 불가면 verified=0');
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  ok((await r.json()).restaurants.some(x => x.restaurant_id === vid('MGT-APIDOWN-1') && x.verified === 0),
    'registered-list: 미확인 등록분은 verified=0으로 노출(담당자 웹이 배지로 구분)');

  // 재등록(다른 키, 소유 증명)은 실존 재대조를 하지 않는다 — 최초 등록에서만 검증(§4.10).
  const kDown2 = await mkKey();
  const tokDown = await getAuthToken(store, envApiDown, vid('MGT-APIDOWN-1'), kDown.kp.privateKey);
  r = await callRaw(store, envApiDown, 'POST', '/api/register-key', { restaurant_id: vid('MGT-APIDOWN-1'), restaurant_name: '장애중식당', public_key: kDown2.spki, auth_token: tokDown });
  ok(r.status === 200, 'register-key: 소유 증명 재등록은 공공API 조회 없이 200(최초 등록에서만 대조)');

  // 28) 수신함 인증(F-02/M-5)
  const RIDA = vid('MGT-INBOXAUTH-1');
  const kIa = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDA, restaurant_name: '수신함식당', public_key: kIa.spki });
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 강남구', department: '총무과', restaurant_id: RIDA, restaurant_name: '수신함식당', year_month: '2026-08', total_amount: 10000, member_count: 1, batch_hash: 'h-inboxauth' },
    blob: { restaurant_id: RIDA, ciphertext: badCipher }
  });
  ok(r.status === 200, 'inbox 인증: 사전 제출 200');
  r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + RIDA);
  ok(r.status === 401 && (await r.json()).error === 'auth_required', 'inbox: 무인증 조회 401(auth_required)');
  r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + RIDA + '&auth_token=bogus');
  ok(r.status === 401, 'inbox: 위조 auth_token 401');
  // 다른 음식점의 유효한 토큰으로는 남의 수신함을 열 수 없다.
  const tokOtherShop = await getAuthToken(store, env, RIDK, kKc2.kp.privateKey);
  r = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + RIDA + '&auth_token=' + encodeURIComponent(tokOtherShop));
  ok(r.status === 401, 'inbox: 다른 음식점의 유효 토큰으로도 401(가게별 챌린지 격리)');
  // 헤더(X-Auth-Token) 경로도 동작
  const tokIa1 = await getAuthToken(store, env, RIDA, kIa.kp.privateKey);
  r = await callH(store, env, 'GET', '/api/inbox?restaurant_id=' + RIDA, undefined, { 'X-Auth-Token': tokIa1 });
  const inboxIa = await r.json();
  ok(r.status === 200 && inboxIa.length === 1, 'inbox: X-Auth-Token 헤더 인증으로 200');
  ok(!('batch_hash' in inboxIa[0].summary), 'inbox: 요약에 batch_hash 없음(오라클 차단 — 재확인)');
  // 토큰은 1회용
  r = await callH(store, env, 'GET', '/api/inbox?restaurant_id=' + RIDA, undefined, { 'X-Auth-Token': tokIa1 });
  ok(r.status === 401, 'inbox: 동일 auth_token 재사용 401(1회용)');
  // inbox-count는 현행대로 무인증(개수만 — /api/inbox로 알 수 있는 값의 부분집합)
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDA);
  const cntIa = await r.json();
  ok(r.status === 200 && cntIa.count === 1 && Object.keys(cntIa).sort().join(',') === 'count,registered',
    'inbox-count: 인증 없이 200 유지(응답은 count·registered만 — 요약 메타 없음)');

  // 28z) 공공 API 대기 한도(2026-11-14 — 한 응답에 16~75초가 걸리던 날의 재현).
  //   실제 defaultSearch·fetchPublicRows 경로를 탄다(searchRestaurants 목을 뺀 env + fetch 스텁).
  {
    const envPub = { ...env, searchRestaurants: undefined, PUBLIC_API_KEY: 'test-public-key', PUBLIC_API_TIMEOUT_MS: '200' };
    const pubRow = (i, name) => ({ MNG_NO: 'PUB-' + i, BPLC_NM: name || ('가게' + i), ROAD_NM_ADDR: '서울특별시 광진구 테스트로 ' + i, SALS_STTS_NM: '영업/정상', ROAD_NM_ZIP: '05021' });
    const pubBody = rows => ({ ok: true, status: 200, json: async () => ({ response: { header: { resultCode: '0' }, body: { items: { item: rows } } } }) });
    // (a) 응답이 영영 오지 않음 → 한도(200ms) 직후 503 public_api_timeout, fetch에는 abort 신호가 전달됨
    let aborted = 0, t0 = Date.now();
    globalThis.fetch = (url, init) => new Promise((_, reject) => { if (init && init.signal) init.signal.addEventListener('abort', () => { aborted += 1; reject(new Error('aborted')); }); });
    try { r = await callRaw(store, envPub, 'GET', '/api/restaurants?zip=05021'); } finally { globalThis.fetch = realFetch; }
    let rjPub = await r.json(); let took = Date.now() - t0;
    ok(r.status === 503 && rjPub.error === 'public_api_timeout', '공공API 한도: 응답 없는 검색은 503 public_api_timeout(우리 서버 고장 500 internal과 구분) — ' + r.status + ' ' + JSON.stringify(rjPub));
    ok(took >= 150 && took < 2000 && aborted === 1, '공공API 한도: 한도(200ms) 직후에 끝나고 걸려 있던 요청을 끊음 — ' + took + 'ms, abort ' + aborted + '회');
    // (b) 한도는 검색 한 번 전체에 하나 — 페이지마다 120ms씩 걸리면 두 번째 장에서 한도에 닿는다(장마다 새 한도면 통과해 버림)
    let pages = 0; t0 = Date.now();
    globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
      pages += 1; const tm = setTimeout(() => resolve(pubBody(Array.from({ length: 100 }, (_, i) => pubRow(pages * 1000 + i)))), 120);
      if (init && init.signal) init.signal.addEventListener('abort', () => { clearTimeout(tm); reject(new Error('aborted')); });
    });
    try { r = await callRaw(store, envPub, 'GET', '/api/restaurants?zip=05021'); } finally { globalThis.fetch = realFetch; }
    rjPub = await r.json(); took = Date.now() - t0;
    ok(r.status === 503 && rjPub.error === 'public_api_timeout' && pages === 2 && took < 2000, '공공API 한도: 여러 장을 받아도 전체 한도는 하나(2번째 장에서 503) — ' + r.status + ', ' + pages + '장, ' + took + 'ms');
    // (c) 빠른 응답은 그대로 200 + 상호 필터
    globalThis.fetch = async () => pubBody([pubRow(1, '도쿄오므라이스 광진본점'), pubRow(2, '골목닭')]);
    try { r = await callRaw(store, envPub, 'GET', '/api/restaurants?zip=05021&q=' + encodeURIComponent('도쿄')); } finally { globalThis.fetch = realFetch; }
    rjPub = await r.json();
    ok(r.status === 200 && Array.isArray(rjPub) && rjPub.length === 1 && rjPub[0].name === '도쿄오므라이스 광진본점', '공공API 한도: 제때 온 응답은 200 + 상호 필터 그대로 — ' + JSON.stringify(rjPub).slice(0, 120));
    // (d) 한도와 무관한 공공 API 오류(HTTP 500)는 예전처럼 500 internal(코드 구분 유지)
    globalThis.fetch = async () => ({ ok: false, status: 500 });
    const errLog = console.error; console.error = () => {};
    try { r = await callRaw(store, envPub, 'GET', '/api/restaurants?zip=05021'); } finally { globalThis.fetch = realFetch; console.error = errLog; }
    rjPub = await r.json();
    ok(r.status === 500 && rjPub.error === 'internal', '공공API 한도: 시간 초과가 아닌 공공 API 오류는 500 internal 그대로 — ' + r.status);
    // (e) 가게 등록의 실존 대조가 응답 없음 → 한도 뒤 등록은 통과(가용성 우선, verified=0) — 예전엔 앱의 20초 제한이 먼저 끊어 등록이 실패했다
    const kpPub = await genKeyPair(); t0 = Date.now();
    globalThis.fetch = (url, init) => new Promise((_, reject) => { if (init && init.signal) init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
    try { r = await callRaw(store, envPub, 'POST', '/api/register-key', { restaurant_id: vid('PUB-SLOW-1'), restaurant_name: '느린날식당', public_key: b64(await subtle.exportKey('spki', kpPub.publicKey)) }); } finally { globalThis.fetch = realFetch; }
    took = Date.now() - t0;
    ok(r.status === 200 && took < 2000, '공공API 한도: 실존 대조가 응답 없어도 등록은 한도 뒤 통과(가용성 우선) — ' + r.status + ', ' + took + 'ms');
    // (f) beta.57 긴 한도 — 새 앱이 wait=long을 붙일 때만 더 기다린다(기본 200ms / 긴 한도 700ms, 공공 API는 400ms에 답함)
    const envLong = { ...envPub, PUBLIC_API_TIMEOUT_LONG_MS: '700' };
    const slow400 = (rows) => (url, init) => new Promise((resolve, reject) => {
      const tm = setTimeout(() => resolve(pubBody(rows)), 400);
      if (init && init.signal) init.signal.addEventListener('abort', () => { clearTimeout(tm); reject(new Error('aborted')); });
    });
    globalThis.fetch = slow400([pubRow(7, '서울김밥')]);
    try { r = await callRaw(store, envLong, 'GET', '/api/restaurants?q=' + encodeURIComponent('서울김밥')); } finally { globalThis.fetch = realFetch; }
    rjPub = await r.json();
    ok(r.status === 503 && rjPub.error === 'public_api_timeout', '긴 한도: wait 없는 호출(옛 앱·담당자 웹)은 400ms 응답을 기본 한도 200ms에서 끊음 — ' + r.status);
    globalThis.fetch = slow400([pubRow(7, '서울김밥')]);
    try { r = await callRaw(store, envLong, 'GET', '/api/restaurants?wait=long&q=' + encodeURIComponent('서울김밥')); } finally { globalThis.fetch = realFetch; }
    rjPub = await r.json();
    ok(r.status === 200 && Array.isArray(rjPub) && rjPub.length === 1 && rjPub[0].name === '서울김밥', '긴 한도: wait=long 이름 검색은 400ms 응답을 받아 200 — ' + r.status + ' ' + JSON.stringify(rjPub).slice(0, 80));
    globalThis.fetch = slow400([pubRow(8, '서울김밥 구의점')]);
    try { r = await callRaw(store, envLong, 'GET', '/api/restaurants?wait=long&zip=05021&q=' + encodeURIComponent('서울')); } finally { globalThis.fetch = realFetch; }
    rjPub = await r.json();
    ok(r.status === 200 && Array.isArray(rjPub) && rjPub.length === 1, '긴 한도: wait=long 우편번호 검색도 같은 긴 한도 — ' + r.status);
    t0 = Date.now();
    globalThis.fetch = (url, init) => new Promise((_, reject) => { if (init && init.signal) init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
    try { r = await callRaw(store, envLong, 'GET', '/api/restaurants?wait=long&zip=05021'); } finally { globalThis.fetch = realFetch; }
    rjPub = await r.json(); took = Date.now() - t0;
    ok(r.status === 503 && rjPub.error === 'public_api_timeout' && took >= 600 && took < 2500, '긴 한도: 끝내 답이 없으면 긴 한도(700ms) 직후 503 — ' + r.status + ', ' + took + 'ms');
    const kpLong = await genKeyPair(); t0 = Date.now();
    globalThis.fetch = (url, init) => new Promise((_, reject) => { if (init && init.signal) init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
    try { r = await callRaw(store, envLong, 'POST', '/api/register-key', { restaurant_id: vid('PUB-SLOW-2'), restaurant_name: '느린날식당2', public_key: b64(await subtle.exportKey('spki', kpLong.publicKey)) }); } finally { globalThis.fetch = realFetch; }
    took = Date.now() - t0;
    ok(r.status === 200 && took < 600, '긴 한도: 가게 등록의 실존 대조는 기본 한도 그대로(200ms 뒤 통과 — 앱의 20초 제한 안) — ' + r.status + ', ' + took + 'ms');
  }

  // 29) OTP 발송 남용 차단(F-03)
  const ymd = new Date();
  const otpKey = 'otp_sent_' + ymd.getUTCFullYear() + '-' + String(ymd.getUTCMonth() + 1).padStart(2, '0') + '-' + String(ymd.getUTCDate()).padStart(2, '0');
  // 29-a) 발송 성공 시 일일 카운터 +1
  const otpUsedBefore = store._dump().counters.get(otpKey) || 0;
  stub = makeFetchStub({ ok: true, status: 200 });
  globalThis.fetch = stub.fn.bind(stub);
  try { r = await call(store, envProd, 'POST', '/api/agency/request-otp', { email: 'budget-1@seoul.go.kr' }); }
  finally { globalThis.fetch = realFetch; }
  ok(r.status === 200 && (store._dump().counters.get(otpKey) || 0) === otpUsedBefore + 1,
    'otp 예산: 발송 성공 시 일일 카운터(otp_sent_YYYY-MM-DD) +1');
  // 29-b) 예산 초과 → Resend 호출 없이 429
  const envBudget0 = { ...envProd, OTP_DAILY_BUDGET: '0' };
  stub = makeFetchStub({ ok: true, status: 200 });
  globalThis.fetch = stub.fn.bind(stub);
  try { r = await call(store, envBudget0, 'POST', '/api/agency/request-otp', { email: 'budget-2@seoul.go.kr' }); }
  finally { globalThis.fetch = realFetch; }
  const rjBudget = await r.json();
  ok(r.status === 429 && rjBudget.error === 'email_quota_exceeded' && stub.calls.length === 0,
    'otp 예산: 일일 상한 초과 시 Resend 호출 없이 429(email_quota_exceeded)');
  ok(!store._dump().agencyOtps.has(await sha256hex('budget-2@seoul.go.kr')),
    'otp 예산: 예산 초과 요청은 OTP 행을 만들지 않음(60초 스로틀 미소모)');
  // 예산은 prod에서만 검사 — dev/pilot은 발송 자체가 없으므로 영향 없음
  r = await call(store, { ...env, OTP_DAILY_BUDGET: '0' }, 'POST', '/api/agency/request-otp', { email: 'budget-3@seoul.go.kr' });
  ok(r.status === 200, 'otp 예산: 발송하지 않는 모드(dev)는 예산과 무관하게 통과');

  // 29-c) IP당 시간당 5회 저한도(per-isolate 한계는 §6.3 — 없는 것보단 낫다)
  let otpIpLimited = false;
  for (let i = 0; i < 8; i++) {
    const rr = await handle(new Request('http://localhost/api/agency/request-otp', {
      method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.111' },
      body: JSON.stringify({ email: 'otp-ip-' + i + '@seoul.go.kr' })
    }), env, store);
    if (rr.status === 429 && (await rr.json()).error === 'rate_limited') { otpIpLimited = i >= 5; break; }
  }
  ok(otpIpLimited, 'otp: 같은 IP에서 시간당 5회 초과 요청은 429(rate_limited)');
  const otpIpOther = await handle(new Request('http://localhost/api/registered?ids=otp-ip-other', { method: 'GET', headers: { 'CF-Connecting-IP': '203.0.113.111' } }), env, store);
  ok(otpIpOther.status === 200, 'otp: OTP 전용 IP 한도는 다른 엔드포인트에 영향 없음(독립 카운터)');

  // 30) 응답 보안 헤더(H-5 서버 몫) — 모든 응답에 공통 적용, CORS 동작 불변
  const secHdr = await handle(new Request('http://localhost/api/registered?ids=sec-1', { method: 'GET', headers: { Origin: 'https://a.example' } }), { ...env, ALLOW_ORIGIN: 'https://a.example' }, store);
  ok(secHdr.headers.get('Cache-Control') === 'no-store', '보안 헤더: Cache-Control: no-store');
  ok(secHdr.headers.get('X-Content-Type-Options') === 'nosniff', '보안 헤더: X-Content-Type-Options: nosniff');
  ok(secHdr.headers.get('Referrer-Policy') === 'no-referrer', '보안 헤더: Referrer-Policy: no-referrer');
  ok(secHdr.headers.get('Strict-Transport-Security') === 'max-age=31536000; includeSubDomains', '보안 헤더: Strict-Transport-Security');
  ok(secHdr.headers.get('Access-Control-Allow-Origin') === 'https://a.example', '보안 헤더: CORS 동작 불변(화이트리스트 Origin echo 유지)');
  const secErr = await call(store, env, 'GET', '/api/inbox?restaurant_id=' + RIDA);
  ok(secErr.status === 401 && secErr.headers.get('Cache-Control') === 'no-store' && secErr.headers.get('X-Content-Type-Options') === 'nosniff',
    '보안 헤더: 오류 응답(401)에도 동일하게 적용');
  const secOpt = await handle(new Request('http://localhost/api/inbox', { method: 'OPTIONS', headers: { Origin: 'https://a.example' } }), { ...env, ALLOW_ORIGIN: 'https://a.example' }, store);
  ok(secOpt.status === 204 && secOpt.headers.get('X-Content-Type-Options') === 'nosniff'
    && secOpt.headers.get('Access-Control-Allow-Headers').includes('X-Auth-Token'),
    '보안 헤더: OPTIONS 프리플라이트에도 적용 + X-Auth-Token 허용 헤더 등재');

  // 31) /api/registered ids 상한(F-14): 100개 초과는 500이 아니라 400
  const ids100 = Array.from({ length: 100 }, (_, i) => 'ID-' + i).join(',');
  r = await call(store, env, 'GET', '/api/registered?ids=' + ids100);
  ok(r.status === 200 && Array.isArray(await r.json()), 'registered: 경계값 100개는 200');
  const ids101 = Array.from({ length: 101 }, (_, i) => 'ID-' + i).join(',');
  r = await call(store, env, 'GET', '/api/registered?ids=' + ids101);
  const rjIds = await r.json();
  ok(r.status === 400 && rjIds.error === 'too_many_ids' && rjIds.max === 100,
    'registered: 101개는 400(too_many_ids) — 과거엔 D1 바인딩 초과로 500이었음');

  // 32) 피드백 전화번호 차단(불변식 4 보호)
  r = await call(store, env, 'POST', '/api/feedback', { role: '음식점', message: '연락주세요 010-1234-5678' });
  ok(r.status === 400 && (await r.json()).error === 'no_personal_info', 'feedback: message에 전화번호가 있으면 400(no_personal_info)');
  r = await call(store, env, 'POST', '/api/feedback', { role: '기관', message: '문의드립니다', contact: '01012345678' });
  ok(r.status === 400 && (await r.json()).error === 'no_personal_info', 'feedback: contact에 하이픈 없는 전화번호도 400');
  r = await call(store, env, 'POST', '/api/feedback', { role: '직원', message: '011-222-3333로 연락 부탁' });
  ok(r.status === 400, 'feedback: 011 등 다른 통신사 번호도 차단');
  ok(!store._dump().feedbacks.some(f => /01[0-9]-?\d{3,4}-?\d{4}/.test(String(f.message) + String(f.contact || ''))),
    'feedback: 저장소 어디에도 전화번호 패턴이 남지 않음');
  r = await call(store, env, 'POST', '/api/feedback', { role: '기타', message: '2026-08-01에 써봤어요. 좋네요', contact: 'https://open.kakao.com/o/ok1' });
  ok(r.status === 200, 'feedback: 전화번호가 아닌 숫자(날짜 등)는 정상 저장 200(오탐 없음)');

  // 33) 이메일 해시 pepper(F-09/M-8): 설정 시 HMAC, 미설정 시 기존 SHA-256, 구 해시 조회 폴백
  const hmacHex = async (key, msg) => {
    const k = await subtle.importKey('raw', encU.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return Array.from(new Uint8Array(await subtle.sign('HMAC', k, encU.encode(msg)))).map(v => v.toString(16).padStart(2, '0')).join('');
  };
  const envPepper = { ...env, EMAIL_PEPPER: 'test-pepper-value' };
  const PEP_EMAIL = 'pepper-officer@seoul.go.kr';
  r = await call(store, envPepper, 'POST', '/api/agency/request-otp', { email: PEP_EMAIL });
  const rjPep = await r.json();
  ok(r.status === 200 && /^\d{6}$/.test(rjPep.dev_otp || ''), 'pepper: EMAIL_PEPPER 설정 상태에서도 OTP 발급 정상');
  const pepKey = await hmacHex('test-pepper-value', PEP_EMAIL);
  const pepLegacyKey = await sha256hex(PEP_EMAIL);
  ok(store._dump().agencyOtps.has(pepKey) && !store._dump().agencyOtps.has(pepLegacyKey),
    'pepper: 저장 키가 HMAC-SHA256(EMAIL_PEPPER, email)이며 구 SHA-256 키가 아님');
  r = await call(store, envPepper, 'POST', '/api/agency/verify-otp', { email: PEP_EMAIL, otp: rjPep.dev_otp });
  const rjPepTok = await r.json();
  ok(r.status === 200 && typeof rjPepTok.token === 'string', 'pepper: HMAC 키로 verify-otp 정상 통과');
  ok([...store._dump().agencyTokens.values()].some(t => t.email_hash === pepKey), 'pepper: agency_token에도 HMAC 해시로 저장');

  // 미설정(기본): 기존 SHA-256 그대로 — 배포 순서 안전(secret 등록 전에도 동작)
  const NOPEP_EMAIL = 'nopepper-officer@seoul.go.kr';
  r = await call(store, env, 'POST', '/api/agency/request-otp', { email: NOPEP_EMAIL });
  ok(r.status === 200 && store._dump().agencyOtps.has(await sha256hex(NOPEP_EMAIL)),
    'pepper: EMAIL_PEPPER 미설정이면 기존 SHA-256 키로 동작(구 동작 보존)');

  // 전환기 폴백: pepper 도입 전에 구 SHA-256 키로 저장된 행도 계속 검증된다
  const LEGACY_EMAIL = 'legacy-officer@seoul.go.kr';
  const legacyKey = await sha256hex(LEGACY_EMAIL);
  await store.upsertAgencyOtp({ email_hash: legacyKey, otp_hash: await sha256hex('654321'), expires_at: Date.now() + 60000, attempts: 0, created_at: Date.now() - 120000 });
  r = await call(store, envPepper, 'POST', '/api/agency/verify-otp', { email: LEGACY_EMAIL, otp: '654321' });
  ok(r.status === 200 && typeof (await r.json()).token === 'string',
    'pepper 폴백: pepper 도입 전 SHA-256 키로 저장된 OTP 행도 검증 성공');
  ok(!store._dump().agencyOtps.has(legacyKey), 'pepper 폴백: 검증 성공 시 구 키 행이 삭제됨(1회용 유지)');
  // 구 키 행이 남아 있으면 재요청 스로틀도 그 행을 인식한다(두 키로 갈라지지 않음)
  const legacyKey2 = await sha256hex('legacy2-officer@seoul.go.kr');
  await store.upsertAgencyOtp({ email_hash: legacyKey2, otp_hash: await sha256hex('111111'), expires_at: Date.now() + 60000, attempts: 0, created_at: Date.now() });
  r = await call(store, envPepper, 'POST', '/api/agency/request-otp', { email: 'legacy2-officer@seoul.go.kr' });
  ok(r.status === 429, 'pepper 폴백: 구 키 행도 60초 재요청 스로틀에 그대로 반영');

  // 34) 챌린지 상한·정리·레이트리밋
  const RIDCH = vid('MGT-CHAL-1');
  const kCh = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDCH, restaurant_name: '챌린지식당', public_key: kCh.spki });
  let chalStatuses = [];
  for (let i = 0; i < 6; i++) {
    const rr = await call(store, env, 'POST', '/api/challenge', { restaurant_id: RIDCH });
    chalStatuses.push(rr.status);
  }
  // beta.55(E-1): 상한에 차면 429로 거절하지 않고 가장 오래된 것을 지우고 발급한다(예전 기대값은 6번째 429).
  ok(chalStatuses.every(s => s === 200),
    'challenge: 소비되지 않은 챌린지가 5개 차도 6번째는 200(가장 오래된 것을 밀어내고 발급 — beta.55 E-1)');
  ok(store._dump().challenges.filter(c => c.restaurant_id === RIDCH).length === 5,
    'challenge: 행 수 상한은 그대로(미만료 5개 유지 — 저장 남용 방지)');
  // 만료분은 발급 직전에 정리되므로 다시 발급받을 수 있다
  store._dump().challenges.forEach(c => { if (c.restaurant_id === RIDCH) c.expires_at = Date.now() - 1000; });
  r = await call(store, env, 'POST', '/api/challenge', { restaurant_id: RIDCH });
  ok(r.status === 200, 'challenge: 만료분은 발급 전에 정리되어 다시 발급 가능');
  ok(store._dump().challenges.filter(c => c.restaurant_id === RIDCH).length === 1,
    'challenge: 만료된 5개가 지워지고 새 1개만 남음(저장 남용 방지)');
  // 정상 소비 흐름(발급 즉시 1회용 소비)은 8회를 반복해도 상한에 걸리지 않는다.
  let consumeOk = true;
  for (let i = 0; i < 8; i++) { if ((await inboxOf(store, env, RIDCH, kCh.kp.privateKey)).status !== 200) consumeOk = false; }
  ok(consumeOk, 'challenge: 발급→소비를 반복하는 정상 흐름은 상한에 걸리지 않음');
  // IP당 분당 20회 별도 레이트리밋(독립 카운터)
  let chLimited = false;
  for (let i = 0; i < 25; i++) {
    const rr = await handle(new Request('http://localhost/api/challenge', {
      method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.222' },
      body: JSON.stringify({ restaurant_id: RIDCH })
    }), env, store);
    if (rr.status === 429 && (await rr.json()).error === 'rate_limited') { chLimited = true; break; }
  }
  ok(chLimited, 'challenge: 강화된 레이트리밋(IP당 분당 20회) 초과 시 429');
  const chOther = await handle(new Request('http://localhost/api/registered?ids=ch-other', { method: 'GET', headers: { 'CF-Connecting-IP': '203.0.113.222' } }), env, store);
  ok(chOther.status === 200, 'challenge: 챌린지 전용 레이트리밋은 다른 엔드포인트에 영향 없음');

  // ══════════════════════════════════════════════════════════════════════════
  // 2026-09(beta.48) — 접수번호·원자 저장·ciphertext 화이트리스트·등록 해제 휴지통·권한 경계
  // ══════════════════════════════════════════════════════════════════════════

  // 35) 접수번호(submission_id)와 중복 판정(§4.7 개정)
  const RIDS = vid('MGT-SID-1');
  const kSid = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDS, restaurant_name: '접수번호식당', public_key: kSid.spki });
  ok(r.status === 200, 'submission_id: 테스트용 음식점 등록 200');
  const submitSid = (submission_id, batch_hash, year_month = '2026-09') => call(store, env, 'POST', '/api/submit', {
    summary: {
      institution: '서울특별시 광진구', department: '총무과', restaurant_id: RIDS, restaurant_name: '접수번호식당',
      year_month, total_amount: 50000, member_count: 1, batch_hash,
      ...(submission_id ? { submission_id } : {})
    },
    blob: { restaurant_id: RIDS, ciphertext: badCipher }
  });
  const sidRows = () => store._dump().summaries.filter(x => x.restaurant_id === RIDS);

  // 35-a) 같은 접수번호 재제출(담당자 웹의 [실패 재시도])은 멱등 — 행이 늘지 않는다.
  r = await submitSid('sub-11111111-aaaa', 'h-sid-same');
  const sidA = await r.json();
  ok(r.status === 200 && !!sidA.summary_id && !sidA.deduped, 'submission_id: 최초 제출 200(신규 — deduped 없음)');
  r = await submitSid('sub-11111111-aaaa', 'h-sid-same');
  const sidA2 = await r.json();
  ok(r.status === 200 && sidA2.deduped === true && sidA2.summary_id === sidA.summary_id && sidA2.status === 'PENDING',
    'submission_id: 같은 접수번호 재제출은 deduped(재시도로만 발생)');
  ok(sidRows().length === 1, 'submission_id: 같은 접수번호 재제출로 새 행이 생기지 않음');

  // 35-b) 새 접수번호면 **같은 내용·같은 달이어도 새 건**이다(별도 결제분 재전송 — beta.48 핵심 변경).
  r = await submitSid('sub-22222222-bbbb', 'h-sid-same');
  const sidB = await r.json();
  ok(r.status === 200 && !!sidB.summary_id && !sidB.deduped && sidB.summary_id !== sidA.summary_id,
    'submission_id: 새 접수번호는 같은 명단·같은 달이어도 새 건으로 접수(구현 전에는 조용히 삼켜졌다)');
  ok(sidRows().length === 2, 'submission_id: 새 접수번호 제출로 행이 2건');
  r = await inboxOf(store, env, RIDS, kSid.kp.privateKey);
  const inboxSid = await r.json();
  ok(inboxSid.length === 2 && inboxSid.every(x => x.status === 'PENDING'),
    'submission_id: 두 건 모두 PENDING으로 수신함에 노출(중복 여부는 음식점이 통장으로 판단)');

  // 35-c) 구버전 담당자 웹(접수번호 없음): 같은 달 같은 내용은 멱등, 달이 바뀌면 새 건.
  const RIDS2 = vid('MGT-SID-2');
  const kSid2 = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDS2, restaurant_name: '구버전식당', public_key: kSid2.spki });
  const submitLegacy = (batch_hash, year_month) => call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RIDS2, restaurant_name: '구버전식당', year_month, total_amount: 1000, member_count: 1, batch_hash },
    blob: { restaurant_id: RIDS2, ciphertext: badCipher }
  });
  r = await submitLegacy('h-legacy-same', '2026-09');
  const legA = await r.json();
  ok(r.status === 200 && !legA.deduped, '구버전 제출(접수번호 없음): 최초 200');
  r = await submitLegacy('h-legacy-same', '2026-09');
  const legB = await r.json();
  ok(legB.deduped === true && legB.summary_id === legA.summary_id,
    '구버전 제출: 같은 달 같은 내용은 여전히 멱등(deduped)');
  r = await submitLegacy('h-legacy-same', '2026-10');
  const legC = await r.json();
  ok(!legC.deduped && legC.summary_id !== legA.summary_id,
    '구버전 제출: 달이 바뀌면 같은 내용도 새 건(매달 같은 명단을 보내는 정상 운용을 막지 않음)');
  ok(store._dump().summaries.filter(x => x.restaurant_id === RIDS2).length === 2, '구버전 제출: 총 2건(같은 달 1 + 다음 달 1)');

  // 35-d) 접수번호 형식 검증 — 조용히 무시하면 "새 번호로 보냈다"고 믿은 재전송이 삼켜진다.
  for (const bad of ['short', 'has space', 'bad_id_with_underscore', 'x'.repeat(65)]) {
    r = await submitSid(bad, 'h-sid-bad');
    ok(r.status === 400 && (await r.json()).error === 'submission_id 형식 오류',
      'submission_id: 형식 오류 400 — ' + JSON.stringify(bad.length > 20 ? bad.slice(0, 12) + '…' : bad));
  }
  ok(sidRows().length === 2, 'submission_id: 형식 오류 제출은 어떤 행도 만들지 않음');

  // 36) 원자 저장(§4.7) — summary·blob·consent는 전부 저장되거나 전부 저장되지 않는다.
  const RIDAT = vid('MGT-ATOMIC-1');
  const kAt = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDAT, restaurant_name: '원자식당', public_key: kAt.spki });
  const atomicBody = {
    summary: { institution: '서울특별시 광진구', department: '회계과', restaurant_id: RIDAT, restaurant_name: '원자식당', year_month: '2026-09', total_amount: 7000, member_count: 1, batch_hash: 'h-atomic', submission_id: 'sub-atomic-0001' },
    blob: { restaurant_id: RIDAT, ciphertext: badCipher },
    consent: { institution: '서울특별시 광진구', department: '회계과', year_month: '2026-09' }
  };
  const d36a = store._dump();
  const [sBefore, bBefore, cBefore] = [d36a.summaries.length, d36a.blobs.length, d36a.consents.length];
  store._failNextBlobInsert();
  r = await call(store, env, 'POST', '/api/submit', atomicBody);
  ok(r.status === 500 && (await r.json()).error === 'internal', '원자 저장: 저장 고장 주입 시 500(internal)');
  const d36b = store._dump();
  ok(d36b.summaries.length === sBefore && d36b.blobs.length === bBefore && d36b.consents.length === cBefore,
    '원자 저장: 실패 시 summary·blob·consent 어느 것도 남지 않음(부분 저장 0건)');
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDAT);
  ok((await r.json()).count === 0, '원자 저장: 실패 후 수신함 0건(열 수 없는 유령 알림 없음)');
  // 같은 접수번호로 정상 재시도 → 막다른 길 없이 정상 접수된다.
  r = await call(store, env, 'POST', '/api/submit', atomicBody);
  const atOk = await r.json();
  ok(r.status === 200 && !!atOk.summary_id && !atOk.deduped, '원자 저장: 고장 뒤 같은 접수번호 재시도는 정상 신규 접수 200');
  const d36c = store._dump();
  ok(d36c.summaries.length === sBefore + 1 && d36c.blobs.length === bBefore + 1 && d36c.consents.length === cBefore + 1,
    '원자 저장: 재시도 성공 시 summary·blob·consent가 각각 1건씩 저장');
  r = await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + RIDAT);
  ok((await r.json()).count === 1, '원자 저장: 재시도 후 수신함 1건');

  // 36-b) 검증은 모두 '쓰기 앞'에서 끝난다 — consent 길이 초과가 400이면 요약·암호문도 남지 않는다.
  const d36d = store._dump();
  const [sBefore2, bBefore2] = [d36d.summaries.length, d36d.blobs.length];
  r = await call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RIDAT, restaurant_name: '원자식당', year_month: '2026-09', total_amount: 100, member_count: 1, batch_hash: 'h-atomic-consent', submission_id: 'sub-atomic-0002' },
    blob: { restaurant_id: RIDAT, ciphertext: badCipher },
    consent: { institution: '가'.repeat(201), department: '회계과', year_month: '2026-09' }
  });
  ok(r.status === 400, '검증 선행: consent 길이 초과는 400');
  const d36e = store._dump();
  ok(d36e.summaries.length === sBefore2 && d36e.blobs.length === bBefore2,
    '검증 선행: consent 검증 실패 시 summary·blob도 저장되지 않음(예전엔 요약만 남아 재전송이 dedupe로 막혔다)');

  // 37) 고아 요약 복구 — PENDING·72시간 이내·암호문 없음일 때만.
  const RIDR = vid('MGT-REPAIR-1');
  const kRep = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDR, restaurant_name: '복구식당', public_key: kRep.spki });
  const submitRep = (submission_id, batch_hash) => call(store, env, 'POST', '/api/submit', {
    summary: { institution: '서울특별시 광진구', department: '총무과', restaurant_id: RIDR, restaurant_name: '복구식당', year_month: '2026-09', total_amount: 3000, member_count: 1, batch_hash, submission_id },
    blob: { restaurant_id: RIDR, ciphertext: badCipher }
  });
  const countInbox = async (rid) => (await (await call(store, env, 'GET', '/api/inbox-count?restaurant_id=' + rid)).json()).count;
  const dropBlob = (summary_id) => { const d = store._dump(); const i = d.blobs.findIndex(b => b.summary_id === summary_id); if (i !== -1) d.blobs.splice(i, 1); };

  // 37-a) 살아 있는 고아(PENDING·72h 이내)는 같은 접수번호 재제출로 되살아난다.
  r = await submitRep('sub-repair-0001', 'h-repair-1');
  const repA = await r.json();
  dropBlob(repA.summary_id); // 예전 구현의 부분 저장 잔재를 그대로 재현
  ok(await countInbox(RIDR) === 0, '고아 복구: 복구 전에는 수신함 0건(요약만 있고 암호문이 없어 열 수 없다)');
  r = await submitRep('sub-repair-0001', 'h-repair-1');
  const repB = await r.json();
  ok(r.status === 200 && repB.deduped === true && repB.repaired === true && repB.status === 'PENDING' && repB.summary_id === repA.summary_id,
    '고아 복구: 같은 접수번호 재제출로 암호문 복구(repaired:true)');
  ok(await countInbox(RIDR) === 1, '고아 복구: 복구 후 수신함 1건(막다른 길 해소)');
  ok(store._dump().summaries.filter(x => x.restaurant_id === RIDR).length === 1, '고아 복구: 새 summary 행은 생기지 않음');

  // 37-b) 이미 처리된 건(APPROVED)에는 **절대** 암호문을 다시 만들지 않는다(보존 정책 §6).
  r = await submitRep('sub-repair-0002', 'h-repair-2');
  const repC = await r.json();
  const tokRep = await getAuthToken(store, env, RIDR, kRep.kp.privateKey);
  r = await call(store, env, 'POST', '/api/approve', { summary_id: repC.summary_id, status: 'APPROVED', restaurant_id: RIDR, auth_token: tokRep });
  ok(r.status === 200, '고아 복구: 승인 200(승인 즉시 암호문 파기)');
  r = await submitRep('sub-repair-0002', 'h-repair-2');
  const repD = await r.json();
  ok(r.status === 200 && repD.deduped === true && repD.status === 'APPROVED' && !('repaired' in repD),
    '고아 복구: APPROVED 건 재제출은 repaired 없이 상태만 알림');
  ok(!store._dump().blobs.some(b => b.summary_id === repC.summary_id),
    '고아 복구: 승인으로 파기된 암호문은 재제출로 되살아나지 않음(§6 보존 정책 우회 차단)');

  // 37-c) 72시간이 지난 PENDING 고아도 복구하지 않는다(이미 만료 대상).
  r = await submitRep('sub-repair-0003', 'h-repair-3');
  const repE = await r.json();
  dropBlob(repE.summary_id);
  store._dump().summaries.find(s => s.id === repE.summary_id).created_at = Date.now() - (72 * 60 * 60 * 1000 + 60 * 1000);
  r = await submitRep('sub-repair-0003', 'h-repair-3');
  const repF = await r.json();
  ok(r.status === 200 && repF.deduped === true && !('repaired' in repF),
    '고아 복구: 72시간 지난 고아는 복구하지 않음(repaired 없음)');
  ok(!store._dump().blobs.some(b => b.summary_id === repE.summary_id), '고아 복구: 72시간 지난 고아에는 암호문을 만들지 않음');
  // cron이 EXPIRED로 전이시킨 뒤에도 마찬가지다(상태 조건으로도 한 번 더 막힌다).
  await store.cleanupTTL(Date.now());
  ok((store._dump().summaries.find(s => s.id === repE.summary_id) || {}).status === 'EXPIRED', '고아 복구: cron이 해당 건을 EXPIRED로 전이');
  r = await submitRep('sub-repair-0003', 'h-repair-3');
  const repG = await r.json();
  ok(r.status === 200 && repG.deduped === true && repG.status === 'EXPIRED' && !('repaired' in repG),
    '고아 복구: EXPIRED 건 재제출도 repaired 없이 상태만 알림');
  ok(!store._dump().blobs.some(b => b.summary_id === repE.summary_id), '고아 복구: EXPIRED 건에도 암호문을 만들지 않음');

  // 38) ciphertext 화이트리스트 — 평문 필드가 끼어들 자리를 구조적으로 없앤다(§0 불변식).
  const RIDW = vid('MGT-WHITELIST-1');
  const kWl = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDW, restaurant_name: '화이트식당', public_key: kWl.spki });
  const submitCt = (ciphertext, sid) => call(store, env, 'POST', '/api/submit', {
    summary: { restaurant_id: RIDW, restaurant_name: '화이트식당', year_month: '2026-09', total_amount: 100, member_count: 1, batch_hash: 'h-wl-' + sid, submission_id: sid },
    blob: { restaurant_id: RIDW, ciphertext }
  });
  const CT4 = { alg: 'RSA-OAEP-2048+AES-256-GCM', encKey: 'QUFBQQ==', iv: 'QkJCQg==', ct: 'Q0NDQw==' };
  r = await submitCt({ ...CT4, phone: '010-1234-5678' }, 'sub-wl-00000001');
  ok(r.status === 400 && (await r.json()).error === 'ciphertext 형식 오류(허용되지 않은 필드)',
    '화이트리스트: 허용 밖 필드(phone)가 하나라도 있으면 400');
  ok(!store._dump().blobs.some(b => String(b.ciphertext).includes('010-1234-5678')),
    '화이트리스트: 거부된 요청의 평문 전화번호는 저장소 어디에도 없음(불변식 4)');
  r = await submitCt({ ...CT4, items: [{ name: '홍길동', amount: 1 }] }, 'sub-wl-00000002');
  ok(r.status === 400, '화이트리스트: 평문 명단(items)을 끼워 넣어도 400');
  r = await submitCt(CT4, 'sub-wl-00000003');
  ok(r.status === 200, '화이트리스트: 정상 4키(alg·encKey·iv·ct) 200');
  r = await submitCt({ encKey: CT4.encKey, iv: CT4.iv, ct: CT4.ct }, 'sub-wl-00000004');
  const wl3 = await r.json();
  ok(r.status === 200 && !!wl3.summary_id, '화이트리스트: alg 없는 3키도 200(alg는 선택)');
  const wlStored = JSON.parse(store._dump().blobs.find(b => b.summary_id === wl3.summary_id).ciphertext);
  ok(Object.keys(wlStored).sort().join(',') === 'ct,encKey,iv', '화이트리스트: 저장값은 허용 키만으로 재조립됨(alg 없는 3키)');
  r = await submitCt({ encKey: CT4.encKey, ct: CT4.ct }, 'sub-wl-00000005');
  ok(r.status === 400, '화이트리스트: iv 없는 blob은 400(필수 3키)');
  r = await submitCt({ encKey: CT4.encKey, iv: CT4.iv, ct: '' }, 'sub-wl-00000006');
  ok(r.status === 400, '화이트리스트: 빈 ct는 400');
  r = await submitCt({ encKey: CT4.encKey, iv: CT4.iv, ct: '평문이 그대로 들어온 경우' }, 'sub-wl-00000007');
  ok(r.status === 400, '화이트리스트: base64가 아닌 ct는 400(평문 유입 차단)');
  r = await submitCt({ ...CT4, alg: 'x'.repeat(65) }, 'sub-wl-00000008');
  ok(r.status === 400, '화이트리스트: alg 길이 상한(64) 초과 400');
  r = await submitCt('not-an-object', 'sub-wl-00000009');
  ok(r.status === 400, '화이트리스트: 객체가 아닌 ciphertext는 400');

  // 39) 관할(district) 변경 권한 경계(F5) — 공개키는 공개값이라 '같은 키 재등록'만으로 관할이
  //     바뀌면 남이 그 가게를 다른 구의 담당자 목록으로 옮길 수 있다(명단 오배송 경로).
  const RIDF5 = vid('MGT-F5-1');
  const kF5 = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDF5, restaurant_name: '권한식당', public_key: kF5.spki });
  ok(r.status === 200, 'district 권한: district 없이 최초 등록 200(레거시 상태 재현)');
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDF5, restaurant_name: '권한식당', public_key: kF5.spki, district: '서울특별시 광진구' });
  ok(r.status === 200 && store._dump().keys.get(RIDF5).district === '서울특별시 광진구',
    'district 권한: 저장값이 비어 있으면 무인증 갱신 허용(레거시 자기치유 경로 유지)');
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDF5, restaurant_name: '권한식당', public_key: kF5.spki, district: '서울특별시 성동구' });
  ok(r.status === 401 && (await r.json()).error === 'auth_required',
    'district 권한: 저장값이 있는데 다른 값으로 바꾸려면 소유 증명 필요(401 auth_required)');
  ok(store._dump().keys.get(RIDF5).district === '서울특별시 광진구', 'district 권한: 401 요청은 관할을 바꾸지 못함');
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDF5, restaurant_name: '권한식당', public_key: kF5.spki, district: '  서울특별시   광진구 ' });
  ok(r.status === 200, 'district 권한: 같은 값(공백 변형 포함) 재등록은 무인증 200(앱 재시도 경로 보존)');
  const tokF5 = await getAuthToken(store, env, RIDF5, kF5.kp.privateKey);
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDF5, restaurant_name: '권한식당', public_key: kF5.spki, district: '서울특별시 성동구', auth_token: tokF5 });
  ok(r.status === 200 && store._dump().keys.get(RIDF5).district === '서울특별시 성동구',
    'district 권한: 소유 증명 토큰이 있으면 같은 키 재등록으로도 관할 갱신 200');

  // 40) 열쇠 지문 확인 이력의 도메인 결속(F5) — 기관·부서명은 담당자 자칭이라, 남의 기관명을
  //     적어 조회하면 그 부서가 어느 음식점과 거래하는지·지문까지 읽어갈 수 있었다.
  const tokDomGu = await agencyTokenFor('keycheck-gu@gwangjin.go.kr');
  const tokDomAc = await agencyTokenFor('keycheck-ac@univ.ac.kr');
  const RIDKD = vid('MGT-KCDOM-1');
  const kKd = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDKD, restaurant_name: '도메인지문식당', public_key: kKd.spki });
  const fpKd = await fingerprintOf(kKd.spki);
  const KCQ = '/api/agency/keychecks?institution=' + encodeURIComponent('서울특별시 광진구') + '&department=' + encodeURIComponent('세무과');
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 광진구', department: '세무과', restaurant_id: RIDKD, fingerprint: fpKd }, { 'X-Agency-Token': tokDomGu });
  ok(r.status === 200, 'keycheck 도메인: 구청 도메인 토큰으로 확인 기록 저장 200');
  r = await callH(store, env, 'GET', KCQ, undefined, { 'X-Agency-Token': tokDomGu });
  ok(r.status === 200 && (await r.json()).keychecks.length === 1, 'keycheck 도메인: 같은 도메인 토큰으로는 자기 기록이 보임');
  r = await callH(store, env, 'GET', KCQ, undefined, { 'X-Agency-Token': tokDomAc });
  ok(r.status === 200 && (await r.json()).keychecks.length === 0,
    'keycheck 도메인: 같은 기관·부서명을 적어도 다른 도메인 토큰에는 보이지 않음(이력 유출 차단)');
  // 레거시 행(agency_domain 없음)은 어느 도메인의 것인지 알 수 없으므로 돌려주지 않는다.
  await store.upsertKeycheck({ institution: '서울특별시 광진구', department: '세무과', restaurant_id: vid('MGT-KC-LEGACY'), fingerprint: 'AAAA-BBBB', checked_at: Date.now() });
  r = await callH(store, env, 'GET', KCQ, undefined, { 'X-Agency-Token': tokDomGu });
  const kcDomList = await r.json();
  ok(kcDomList.keychecks.length === 1 && kcDomList.keychecks[0].restaurant_id === RIDKD,
    'keycheck 도메인: agency_domain 없는 레거시 행은 조회에서 제외(재확인 1회로 채워진다)');

  // 41) 등록 해제 = 30일 휴지통(§4.12) 종합 시나리오
  const RIDT = vid('MGT-TRASH-1');
  const kT = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDT, restaurant_name: '휴지통식당', public_key: kT.spki, district: '서울특별시 광진구' });
  ok(r.status === 200, '휴지통: 등록 200(관할 포함)');
  let tokT = await getAuthToken(store, env, RIDT, kT.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RIDT, auth_token: tokT, blob: 'dHJhc2gtYmFja3Vw', blob_hash: 'ht-1' });
  ok(r.status === 200, '휴지통: 해제 전 원장 백업 업로드 200');
  tokT = await getAuthToken(store, env, RIDT, kT.kp.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RIDT, auth_token: tokT });
  const deregJ = await r.json();
  ok(r.status === 200 && deregJ.ok === true && typeof deregJ.backup_kept_until === 'number'
    && deregJ.backup_kept_until - Date.now() > 29 * 24 * 60 * 60 * 1000,
    '휴지통: 해제 응답에 backup_kept_until(약 30일 뒤)이 실린다');
  ok((await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RIDT)).status === 404, '휴지통: 해제 후 public-key 404(담당자가 보낼 수 없음)');
  r = await call(store, env, 'GET', '/api/registered?ids=' + RIDT);
  ok((await r.json()).length === 0, '휴지통: 해제 후 /api/registered에서 제외');
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  ok(!(await r.json()).restaurants.some(x => x.restaurant_id === RIDT), '휴지통: 해제 후 관할 목록에서 제외');
  r = await callH(store, env, 'POST', '/api/agency/keycheck', { institution: '서울특별시 광진구', department: '세무과', restaurant_id: RIDT, fingerprint: await fingerprintOf(kT.spki) }, { 'X-Agency-Token': tokDomGu });
  ok(r.status === 404, '휴지통: 해제된 가게는 지문 확인 대상이 아님(404)');
  tokT = await getAuthToken(store, env, RIDT, kT.kp.privateKey);
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RIDT, auth_token: tokT, kakao_link: 'https://open.kakao.com/o/trash' });
  ok(r.status === 404, '휴지통: 해제 상태에서는 연락처 등록도 404');
  tokT = await getAuthToken(store, env, RIDT, kT.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RIDT, auth_token: tokT, blob: 'dHJhc2gtMg==', blob_hash: 'ht-2' });
  ok(r.status === 409 && (await r.json()).error === 'deregistered',
    '휴지통: 해제 상태에서 새 백업 저장은 409(30일 뒤 지워질 자리에 "백업해 뒀다"는 안심을 주지 않는다)');
  tokT = await getAuthToken(store, env, RIDT, kT.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RIDT, auth_token: tokT });
  const trashGet = await r.json();
  ok(r.status === 200 && trashGet.blob === 'dHJhc2gtYmFja3Vw', '휴지통: 해제 후에도 30일 안에는 백업을 되찾을 수 있다(복구 경로 유지)');

  // 41-b) 같은 열쇠로 되돌리기 → 목록 복귀 + 백업 유지 + 백업 저장 재개
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDT, restaurant_name: '휴지통식당', public_key: kT.spki, district: '서울특별시 광진구' });
  ok(r.status === 200 && (await r.json()).reactivated === true, '휴지통: 같은 열쇠 재등록은 되돌리기(reactivated:true)');
  ok((await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RIDT)).status === 200, '휴지통: 되돌린 뒤 public-key 200');
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('광진구'));
  ok((await r.json()).restaurants.some(x => x.restaurant_id === RIDT), '휴지통: 되돌린 뒤 관할 목록에 다시 노출');
  tokT = await getAuthToken(store, env, RIDT, kT.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RIDT, auth_token: tokT, blob: 'dHJhc2gtMw==', blob_hash: 'ht-3' });
  ok(r.status === 200, '휴지통: 되돌린 뒤에는 백업 저장도 다시 200');

  // 41-c) 해제된 가게를 '다른 열쇠'가 선착순 인수 → 새 열쇠로는 못 여는 옛 백업은 그 시점에 삭제
  tokT = await getAuthToken(store, env, RIDT, kT.kp.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RIDT, auth_token: tokT });
  ok(r.status === 200, '휴지통: 인수 시나리오용 재해제 200');
  const kT2 = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDT, restaurant_name: '휴지통식당', public_key: kT2.spki, district: '서울특별시 광진구' });
  const takeoverJ = await r.json();
  ok(r.status === 200 && !takeoverJ.reactivated, '휴지통: 다른 열쇠 등록은 선착순 신규 등록(되돌리기 아님)');
  // beta.55(E-2): 인수 시점에 옛 백업을 지우지 않는다(예전 기대값은 '삭제'). 새 주인에게는 없는 것으로 보이고
  // (get 404), 운영자 복구를 위해 30일 남았다가 cron이 지운다 — §45에서 상세 검증.
  ok(!store._dump().ledgerBackups.has(RIDT) && [...(store._dump().archives || new Map()).values()].some(a => a.restaurant_id === RIDT && a.blob === 'dHJhc2gtMw==' && a.public_key === kT.spki),
    '휴지통: 인수 시점에 옛 원장 백업을 지우지 않고 옛 공개키와 함께 보관 칸으로 옮긴다(beta.60 S-5 — 30일 뒤 cron 몫)');
  tokT = await getAuthToken(store, env, RIDT, kT2.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RIDT, auth_token: tokT });
  ok(r.status === 404, '휴지통: 인수 전 옛 백업은 새 주인의 get에 404(예전과 같은 응답 — 새 열쇠로는 못 여는 암호문)');
  ok(store._dump().keys.get(RIDT).public_key === kT2.spki && store._dump().keys.get(RIDT).deregistered_at == null,
    '휴지통: 인수 후 공개키가 교체되고 활성 상태로 복귀');

  // 41-d) 30일이 지나면 cron이 휴지통을 비운다(백업 먼저, 그다음 키 행).
  tokT = await getAuthToken(store, env, RIDT, kT2.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RIDT, auth_token: tokT, blob: 'dHJhc2gtNA==', blob_hash: 'ht-4' });
  ok(r.status === 200, '휴지통: 만료 시나리오용 백업 업로드 200');
  tokT = await getAuthToken(store, env, RIDT, kT2.kp.privateKey);
  r = await call(store, env, 'POST', '/api/deregister', { restaurant_id: RIDT, auth_token: tokT });
  ok(r.status === 200, '휴지통: 만료 시나리오용 해제 200');
  const cleanupTrash0 = await store.cleanupTTL(Date.now());
  ok(cleanupTrash0.purgedDeregistered === 0 && store._dump().keys.has(RIDT),
    '휴지통: 해제 직후 cron은 아무것도 지우지 않는다(30일 유예)');
  store._dump().keys.get(RIDT).deregistered_at = Date.now() - (30 * 24 * 60 * 60 * 1000 + 60 * 1000);
  const cleanupTrash = await store.cleanupTTL(Date.now());
  ok(cleanupTrash.purgedDeregistered >= 1, '휴지통: 30일 경과분은 cron이 정리(purgedDeregistered>=1)');
  ok(!store._dump().keys.has(RIDT) && !store._dump().ledgerBackups.has(RIDT),
    '휴지통: 30일 경과 후 공개키 행과 원장 백업이 함께 삭제됨');
  ok((await call(store, env, 'POST', '/api/challenge', { restaurant_id: RIDT })).status === 404,
    '휴지통: 완전 삭제 후에는 챌린지 발급도 404(되찾을 것이 남아 있지 않음)');

  // 42) cron 바인딩 상한(D1은 문장당 100개) — CLEANUP_CHUNK=99 회귀 방지.
  //     만료 전이 UPDATE는 processed_at 1개 + id N개를 함께 바인딩하므로 N=100이면 101개로 터진다.
  //     목 store는 '한 문장에 몇 개를 묶었는가'를 세어 상한을 넘으면 D1처럼 실패한다.
  const RIDBIG = vid('MGT-CHUNK-1');
  const kBig = await mkKey();
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDBIG, restaurant_name: '청크식당', public_key: kBig.spki });
  const agedAt = Date.now() - (72 * 60 * 60 * 1000 + 60 * 1000);
  for (let i = 0; i < 210; i++) {
    await store.insertSubmission({
      summary: { id: 'chunk-s-' + i, institution: '청크기관', department: '청크과', restaurant_id: RIDBIG, restaurant_name: '청크식당', year_month: '2026-09', total_amount: 0, member_count: 0, agency_domain: null, batch_hash: 'h-chunk-' + i, dedupe_key: 'sid:chunk-' + i, status: 'PENDING', created_at: agedAt },
      blob: { id: 'chunk-b-' + i, summary_id: 'chunk-s-' + i, restaurant_id: RIDBIG, ciphertext: JSON.stringify(badCipher), delivered: 0, created_at: agedAt },
      consent: null
    });
  }
  const cleanupBig = await store.cleanupTTL(Date.now());
  ok(cleanupBig.expiredSummaries >= 210, 'cron 상한: 만료 210건(청크 3개)도 예외 없이 한 번에 처리');
  ok(store._dump().maxBindsSeen <= 100,
    'cron 상한: 한 문장에 묶는 바인딩이 D1 상한 100 이내(CLEANUP_CHUNK=99 — 100으로 되돌리면 UPDATE가 101개로 터진다)');
  ok(!store._dump().blobs.some(b => String(b.summary_id).startsWith('chunk-s-')), 'cron 상한: 만료 210건의 암호문이 모두 삭제됨');

  // 43) 운영자 휴지통 처리(/api/admin/registry·deregister·actions, 2026-10)
  //     효과는 사장님 /api/deregister와 같은 30일 휴지통이고, 되돌리기·하드 삭제·키 지정 경로는 없다.
  const ADMH = { 'X-Admin-Token': 'super-secret-admin-token' };
  const RIDADM = vid('MGT-ADMIN-1');
  const kAdm = await mkKey();
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDADM, restaurant_name: '운영자시험식당', public_key: kAdm.spki, district: '서울특별시 성동구' });
  ok(r.status === 200, 'admin 휴지통: 시험 가게 등록 200');
  let tokAdm = await getAuthToken(store, env, RIDADM, kAdm.kp.privateKey);
  r = await call(store, env, 'POST', '/api/contact', { restaurant_id: RIDADM, auth_token: tokAdm, kakao_link: 'https://open.kakao.com/o/adminSecretLink', email: 'owner-secret@example.com' });
  ok(r.status === 200, 'admin 휴지통: 시험 가게 연락처 등록 200');
  tokAdm = await getAuthToken(store, env, RIDADM, kAdm.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup', { restaurant_id: RIDADM, auth_token: tokAdm, blob: 'YWRtaW4tYmFja3Vw', blob_hash: 'ha-1' });
  ok(r.status === 200, 'admin 휴지통: 시험 가게 원장 백업 200');
  await store.insertSubmission({
    summary: { id: 'adm-s-1', institution: '성동구', department: '총무과', restaurant_id: RIDADM, restaurant_name: '운영자시험식당', year_month: '2026-10', total_amount: 10000, member_count: 1, agency_domain: null, batch_hash: 'h-adm-1', dedupe_key: 'sid:adm-1', status: 'PENDING', created_at: Date.now() },
    blob: { id: 'adm-b-1', summary_id: 'adm-s-1', restaurant_id: RIDADM, ciphertext: JSON.stringify(badCipher), delivered: 0, created_at: Date.now() },
    consent: null
  });

  // 43-a) 인증
  r = await callH(store, env, 'GET', '/api/admin/registry', undefined, ADMH);
  ok(r.status === 503 && (await r.json()).error === 'admin_not_configured', 'admin registry: ADMIN_TOKEN 미설정 시 503');
  r = await callH(store, envAdmin, 'GET', '/api/admin/registry', undefined, {});
  ok(r.status === 401, 'admin registry: 토큰 없이 401');
  r = await callH(store, envAdmin, 'GET', '/api/admin/registry', undefined, { 'X-Admin-Token': 'wrong-token' });
  ok(r.status === 401, 'admin registry: 오토큰 401');
  const admDeregBody = { restaurant_id: RIDADM, confirm_id: RIDADM, reason_code: 'test' };
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', admDeregBody, {});
  ok(r.status === 401, 'admin deregister: 토큰 없이 401');
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', admDeregBody, { 'X-Admin-Token': 'wrong-token' });
  ok(r.status === 401, 'admin deregister: 오토큰 401');
  ok(store._dump().keys.get(RIDADM).deregistered_at == null, 'admin deregister: 인증 실패 시 상태 불변');
  r = await callH(store, envAdmin, 'GET', '/api/admin/actions', undefined, {});
  ok(r.status === 401, 'admin actions: 토큰 없이 401');

  // 43-b) 등록 가게 목록 — 공개 정보만
  r = await callH(store, envAdmin, 'GET', '/api/admin/registry', undefined, ADMH);
  const regText = await r.text();
  const regJ = JSON.parse(regText);
  const regRow = (regJ.restaurants || []).find(x => x.restaurant_id === RIDADM);
  ok(r.status === 200 && !!regRow, 'admin registry: 200 + 시험 가게 포함');
  ok(regRow && regRow.restaurant_name === '운영자시험식당' && regRow.district === '서울특별시 성동구'
    && typeof regRow.registered_at === 'number' && regRow.deregistered_at === null && regRow.has_contact === true
    && regRow.has_backup === true && regRow.pending === 1 && regRow.is_diag === false,
    'admin registry: 이름·관할·등록시각·상태·연락처 유무·백업 유무·미수령 수 필드');
  ok(regRow && Object.keys(regRow).sort().join(',') === 'deregistered_at,district,has_backup,has_contact,is_diag,pending,purge_after,registered_at,restaurant_id,restaurant_name,verified',
    'admin registry: 행 필드는 공개 정보 화이트리스트뿐(공개키·연락처 값 없음)');
  ok(!regText.includes('adminSecretLink') && !regText.includes('owner-secret@') && !regText.includes(kAdm.spki.slice(20, 60)) && !regText.includes('YWRtaW4tYmFja3Vw'),
    'admin registry: 응답 어디에도 연락처 값·공개키·백업 내용이 없음');
  await call(store, env, 'POST', '/api/register-key', { restaurant_id: '__diag_admin_1', restaurant_name: '진단', public_key: (await mkKey()).spki });
  r = await callH(store, envAdmin, 'GET', '/api/admin/registry', undefined, ADMH);
  const regJ2 = await r.json();
  ok(regJ2.restaurants.some(x => x.restaurant_id === '__diag_admin_1' && x.is_diag === true), 'admin registry: 진단용(__diag_) 행도 보이되 is_diag로 표시');

  // 43-c) 입력 검증
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, confirm_id: RIDADM + 'x', reason_code: 'test' }, ADMH);
  ok(r.status === 400 && (await r.json()).error === 'confirm_mismatch', 'admin deregister: 확인 id 불일치 400(confirm_mismatch)');
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, reason_code: 'test' }, ADMH);
  ok(r.status === 400 && (await r.json()).error === 'confirm_mismatch', 'admin deregister: 확인 id 누락 400');
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, confirm_id: RIDADM, reason_code: 'whatever' }, ADMH);
  ok(r.status === 400 && (await r.json()).error === 'invalid_reason', 'admin deregister: 사유 코드 화이트리스트 밖 400(invalid_reason)');
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, confirm_id: RIDADM, reason_code: 'test', memo: '가'.repeat(101) }, ADMH);
  ok(r.status === 400 && (await r.json()).error === 'invalid_memo', 'admin deregister: 메모 100자 초과 400(invalid_memo)');
  for (const bad of ['사장님 010-1234-5678 통화', '가게 02-123-4567 확인', '연락 0212345678', 'owner@example.com 요청']) {
    r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, confirm_id: RIDADM, reason_code: 'owner_request_verified', memo: bad }, ADMH);
    ok(r.status === 400 && (await r.json()).error === 'no_personal_info', 'admin deregister: 메모의 전화번호·이메일 모양 400(no_personal_info) — "' + bad + '"');
  }
  ok(store._dump().keys.get(RIDADM).deregistered_at == null && store._dump().adminActions.length === 0, 'admin deregister: 검증 실패는 상태·감사 기록 모두 불변');
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: vid('MGT-NOPE-404'), confirm_id: vid('MGT-NOPE-404'), reason_code: 'test' }, ADMH);
  ok(r.status === 404, 'admin deregister: 없는 가게 404');

  // 43-d) 성공 — 사장님 해제와 같은 휴지통 효과
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, confirm_id: RIDADM, reason_code: 'test', memo: '7월 시험 등록 정리 (관리번호 3040000-101-2017-00034 대조)' }, ADMH);
  const admJ = await r.json();
  ok(r.status === 200 && admJ.ok === true && !admJ.already_deregistered && typeof admJ.deregistered_at === 'number'
    && admJ.purge_after - admJ.deregistered_at === 30 * 24 * 60 * 60 * 1000, 'admin deregister: 200 + deregistered_at·purge_after(30일 뒤)');
  const admRow = store._dump().keys.get(RIDADM);
  ok(admRow.deregistered_at === admJ.deregistered_at, 'admin deregister: deregistered_at 기록');
  ok((await call(store, env, 'GET', '/api/public-key?restaurant_id=' + RIDADM)).status === 404, 'admin deregister: 이후 public-key 404');
  r = await call(store, env, 'GET', '/api/registered?ids=' + RIDADM);
  ok((await r.json()).length === 0, 'admin deregister: 이후 /api/registered에서 제외');
  r = await call(store, env, 'GET', '/api/registered-list?sido=' + encodeURIComponent('서울특별시') + '&sigungu=' + encodeURIComponent('성동구'));
  ok(!(await r.json()).restaurants.some(x => x.restaurant_id === RIDADM), 'admin deregister: 이후 관할 목록에서 제외');
  ok(admRow.contact_kakao && admRow.public_key === kAdm.spki && store._dump().ledgerBackups.has(RIDADM)
    && store._dump().summaries.some(s => s.id === 'adm-s-1' && s.status === 'PENDING'),
    'admin deregister: 행·공개키·연락처·원장 백업·미수령 신청은 지우지 않음(사장님 해제와 동일)');
  tokAdm = await getAuthToken(store, env, RIDADM, kAdm.kp.privateKey);
  r = await call(store, env, 'POST', '/api/ledger-backup/get', { restaurant_id: RIDADM, auth_token: tokAdm });
  ok(r.status === 200 && (await r.json()).blob === 'YWRtaW4tYmFja3Vw', 'admin deregister: 원래 열쇠는 30일 안에 백업을 되찾을 수 있음');
  const act = store._dump().adminActions;
  ok(act.length === 1 && act[0].action === 'deregister' && act[0].restaurant_id === RIDADM && act[0].reason_code === 'test'
    && typeof act[0].created_at === 'number' && typeof act[0].id === 'string'
    && Object.keys(act[0]).sort().join(',') === 'action,created_at,id,memo,reason_code,restaurant_id',
    'admin deregister: 감사 행 1건(id·action·restaurant_id·reason_code·memo·created_at — IP·이메일 없음)');

  // 43-e) 멱등 — 이미 휴지통이면 시각을 덮어쓰지 않고 감사 행도 늘지 않는다
  const firstAt = admRow.deregistered_at;
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, confirm_id: RIDADM, reason_code: 'closed' }, ADMH);
  const admJ2 = await r.json();
  ok(r.status === 200 && admJ2.already_deregistered === true && admJ2.deregistered_at === firstAt, 'admin deregister: 두 번째 호출은 200 already_deregistered(멱등)');
  ok(store._dump().keys.get(RIDADM).deregistered_at === firstAt && store._dump().adminActions.length === 1, 'admin deregister: 재호출이 30일 유예를 늘리지 않고 감사 행도 추가하지 않음');
  r = await callH(store, envAdmin, 'GET', '/api/admin/actions?limit=10', undefined, ADMH);
  const actJ = await r.json();
  ok(r.status === 200 && actJ.actions.length === 1 && actJ.actions[0].restaurant_id === RIDADM && actJ.actions[0].reason_code === 'test'
    && actJ.actions[0].memo.startsWith('7월 시험'), 'admin actions: 최근 감사 기록 조회 200');
  r = await callH(store, envAdmin, 'GET', '/api/admin/registry', undefined, ADMH);
  const regRow2 = (await r.json()).restaurants.find(x => x.restaurant_id === RIDADM);
  ok(regRow2 && regRow2.deregistered_at === firstAt && regRow2.purge_after === firstAt + 30 * 24 * 60 * 60 * 1000, 'admin registry: 휴지통 행은 deregistered_at·purge_after로 표시');

  // 43-f) 되돌리기·하드 삭제·키 지정 경로는 없다(운영 런북 §12 "하지 말 것")
  for (const [m, p] of [['POST', '/api/admin/reactivate'], ['POST', '/api/admin/undo'], ['POST', '/api/admin/restore'], ['POST', '/api/admin/delete'], ['POST', '/api/admin/purge'], ['POST', '/api/admin/set-key'], ['POST', '/api/admin/register-key'], ['GET', '/api/admin/deregister'], ['POST', '/api/admin/registry']]) {
    r = await callH(store, envAdmin, m, p, m === 'POST' ? { restaurant_id: RIDADM, confirm_id: RIDADM, public_key: (await mkKey()).spki } : undefined, ADMH);
    ok(r.status === 404, 'admin: ' + m + ' ' + p + ' 경로 없음(404)');
  }
  ok(store._dump().keys.get(RIDADM).deregistered_at === firstAt && store._dump().keys.get(RIDADM).public_key === kAdm.spki && store._dump().keys.has(RIDADM),
    'admin: 어떤 관리자 호출로도 재활성·삭제·키 교체가 일어나지 않음');
  // 재활성은 원래 열쇠를 가진 기기만(같은 공개키 register-key) — 사장님 경로는 그대로 동작
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDADM, restaurant_name: '운영자시험식당', public_key: kAdm.spki, district: '서울특별시 성동구' });
  ok(r.status === 401, 'admin 휴지통(beta.60 S-8): 토큰 없는 같은 키 재등록은 401 — 공개키만으로는 운영자 조치를 풀 수 없다');
  r = await call(store, env, 'POST', '/api/register-key', { restaurant_id: RIDADM, restaurant_name: '운영자시험식당', public_key: kAdm.spki, district: '서울특별시 성동구', auth_token: await getAuthToken(store, env, RIDADM, kAdm.kp.privateKey) });
  ok(r.status === 200 && (await r.json()).reactivated === true, 'admin 휴지통: 원래 열쇠의 같은 키 재등록(소유 증명)으로만 되돌아온다(reactivated:true)');

  // 43-g) 레이트 리밋: IP당 시간당 10회 + 전역 24시간 20건
  let admLimited = false;
  for (let i = 0; i < 12; i++) {
    const rr = await handle(new Request('http://localhost/api/admin/deregister', { method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.240', ...ADMH }, body: JSON.stringify({ restaurant_id: vid('MGT-NOPE-RL'), confirm_id: vid('MGT-NOPE-RL'), reason_code: 'test' }) }), envAdmin, store);
    if (i < 10 && rr.status !== 404) { admLimited = 'early'; break; }
    if (i >= 10 && rr.status === 429) admLimited = true;
  }
  ok(admLimited === true, 'admin deregister: 같은 IP 10회 초과 시 429(rate_limited)');
  const fakeAt = Date.now() - 60 * 1000;
  for (let i = 0; i < 20; i++) store._dump().adminActions.push({ id: 'fake-' + i, action: 'deregister', restaurant_id: 'MGT-FAKE-' + i, reason_code: 'test', memo: null, created_at: fakeAt });
  r = await callH(store, envAdmin, 'POST', '/api/admin/deregister', { restaurant_id: RIDADM, confirm_id: RIDADM, reason_code: 'closed' }, ADMH);
  ok(r.status === 429 && (await r.json()).error === 'admin_daily_limit', 'admin deregister: 전역 24시간 20건 상한 초과 시 429(admin_daily_limit)');
  ok(store._dump().keys.get(RIDADM).deregistered_at == null, 'admin deregister: 상한에 걸리면 상태 불변');
  store._dump().adminActions.splice(0, store._dump().adminActions.length, ...store._dump().adminActions.filter(a => !String(a.id).startsWith('fake-')));

  // beta.55 묶음: 메모리 store와 실제 D1 store(node:sqlite 어댑터)에 같은 시나리오를 돌린다(T4).
  // 한 실행이 예외로 멈춰도 다른 실행은 돌도록 감싼다(멈춤 자체는 실패 1건으로 센다).
  const runSuite = async (label, st, tw) => {
    try { await beta55Suite(label, st, tw); }
    catch (e) { ok(false, '[beta.55 ' + label + '] 묶음이 예외로 중단됨: ' + (e && e.message)); }
  };
  const memStore55 = makeMemoryStore();
  await runSuite('메모리', memStore55, memoryTweak(memStore55));
  const sq = await makeSqliteD1();
  if (!sq) {
    console.log('⚠️  node:sqlite를 쓸 수 없는 Node 버전(' + process.version + ') — D1 문장 실검증(T4)을 건너뜀(실패 아님)');
  } else {
    await runSuite('D1', makeD1Store(sq.D1), d1Tweak(sq.db, sq.hooks));
  }
  // beta.60 묶음(S-4~S-14·S-D2): 새 store 인스턴스로 메모리·D1 양쪽.
  const runSuite60 = async (label, st, tw, D1) => {
    try { await beta60Suite(label, st, tw, D1); }
    catch (e) { ok(false, '[beta.60 ' + label + '] 묶음이 예외로 중단됨: ' + (e && e.message)); }
  };
  const memStore60 = makeMemoryStore();
  await runSuite60('메모리', memStore60, memoryTweak(memStore60), null);
  const sq60 = await makeSqliteD1();
  if (sq60) await runSuite60('D1', makeD1Store(sq60.D1), d1Tweak(sq60.db, sq60.hooks), sq60.D1);
  // beta.61 묶음(담당자 인증 90일·로그아웃): 새 store 인스턴스로 메모리·D1 양쪽.
  const runSuite61 = async (label, st) => {
    try { await beta61Suite(label, st); }
    catch (e) { ok(false, '[beta.61 ' + label + '] 묶음이 예외로 중단됨: ' + (e && e.message)); }
  };
  await runSuite61('메모리', makeMemoryStore());
  const sq61 = await makeSqliteD1();
  if (sq61) await runSuite61('D1', makeD1Store(sq61.D1));
  // beta.62 묶음(서명 조각 500~999 — 서버 무변경 가정): 새 store 인스턴스로 메모리·D1 양쪽.
  const runSuite62 = async (label, st, tw) => {
    try { await beta62Suite(label, st, tw); }
    catch (e) { ok(false, '[beta.62 ' + label + '] 묶음이 예외로 중단됨: ' + (e && e.message)); }
  };
  const memStore62 = makeMemoryStore();
  await runSuite62('메모리', memStore62, memoryTweak(memStore62));
  const sq62 = await makeSqliteD1();
  if (sq62) await runSuite62('D1', makeD1Store(sq62.D1), d1Tweak(sq62.db, sq62.hooks));
  // 운영자 대시보드 묶음(admin_snapshot·/api/admin/dashboard·주간 스냅샷): 새 store 인스턴스로 메모리·D1 양쪽 + cron 진입점(D1).
  const runDash = async (label, fn) => { try { await fn(); } catch (e) { ok(false, '[대시보드 ' + label + '] 묶음이 예외로 중단됨: ' + (e && e.message)); } };
  await runDash('단위', async () => adminDashUnit());
  const memDash = makeMemoryStore();
  await runDash('메모리', () => adminDashSuite('메모리', memDash, {
    setSummary(id, f) { const x = memDash._dump().summaries.find(y => y.id === id); Object.assign(x, f); },
    setTakenOver(rid, ts) { memDash._dump().keys.get(rid).taken_over_at = ts; },
    dropSnapshotTable() { memDash._dropSnapshotTable(true); return () => memDash._dropSnapshotTable(false); },
    snapshotRows() { return [...memDash._dump().snapshots.values()].map(x => ({ ...x })); }
  }, null));
  const sqDash = await makeSqliteD1();
  if (sqDash) {
    const db = sqDash.db;
    await runDash('D1', () => adminDashSuite('D1', makeD1Store(sqDash.D1), {
      setSummary(id, f) { db.prepare('UPDATE deposit_summary SET status=?, created_at=?, processed_at=? WHERE id=?').run(f.status, f.created_at, f.processed_at, id); },
      setTakenOver(rid, ts) { db.prepare('UPDATE public_key_registry SET taken_over_at=? WHERE restaurant_id=?').run(ts, rid); },
      dropSnapshotTable() { db.exec('ALTER TABLE admin_snapshot RENAME TO admin_snapshot_hidden'); return () => db.exec('ALTER TABLE admin_snapshot_hidden RENAME TO admin_snapshot'); },
      snapshotRows() { return db.prepare('SELECT taken_at, kind, data FROM admin_snapshot').all().map(x => ({ ...x })); }
    }, sqDash.D1));
  }
  const sqCron = await makeSqliteD1();
  if (sqCron) await runDash('cron', () => adminDashCron(sqCron));
  // 2026-12 보안 수정 묶음(서버) + 1.0 서버 작업: 새 store 인스턴스로 메모리·D1 양쪽, 카페·빵집 실존 확인, 종료판, 옛 클라이언트 호환.
  const runSec = async (name, fn) => { try { await fn(); } catch (e) { ok(false, '[' + name + '] 묶음이 예외로 중단됨: ' + ((e && e.stack) || e)); } };
  const memSec = makeMemoryStore();
  await runSec('보안 2026-12 메모리', () => sec12Suite('메모리', memSec, memoryTweak(memSec)));
  const sqSec = await makeSqliteD1();
  if (sqSec) await runSec('보안 2026-12 D1', () => sec12Suite('D1', makeD1Store(sqSec.D1), d1Tweak(sqSec.db, sqSec.hooks)));
  await runSec('카페·빵집 실존 확인', () => cafeLookupSuite());
  await runSec('종료판', () => endedSuite());
  await runSec('옛 클라이언트 호환 메모리', () => compat65Suite('메모리', makeMemoryStore()));
  const sqCompat = await makeSqliteD1();
  if (sqCompat) await runSec('옛 클라이언트 호환 D1', () => compat65Suite('D1', makeD1Store(sqCompat.D1)));
  // 보완(V1): 적대 검증 지적 — 메모리·D1 양쪽 + 필터 단위 검사.
  const memV1 = makeMemoryStore();
  await runSec('보완 V1 메모리', () => secV1Suite('메모리', memV1, memoryTweak(memV1), WORKER));
  const sqV1 = await makeSqliteD1();
  if (sqV1) await runSec('보완 V1 D1', () => secV1Suite('D1', makeD1Store(sqV1.D1), d1Tweak(sqV1.db, sqV1.hooks), WORKER));
  await runSec('보완 V1 필터', () => filterUnit(WORKER));

  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
