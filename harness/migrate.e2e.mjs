// 실행: node harness/migrate.e2e.mjs        (APP_HTML=<경로>: 앱 화면(index.html)만 다른 사본으로 서빙 — 새 단언이 수정 전 코드에서 실패하는지 볼 때)
// 기기 옮기기(beta.63) — 현장: 새 태블릿에서 가게 등록을 시도했다가("다른 기기에서 이미 등록") 예전 태블릿에서 등록을 풀고 백업 파일로 되찾았더니,
//   서버 등록이 풀린 채 아무도 몰랐다. 계약:
//   A. 1/3 검색 결과에 '이미 등록된' 가게가 있으면 경고 카드 + 진한 버튼 하나([백업 파일로 되찾기] — 곧바로 파일 고르기), 입력 노드는 그대로.
//      그 가게를 고르면 진한 [다음]이 없고 글씨 링크 "백업 파일이 없어요 — 새로 등록해 볼게요"가 2/3로 간다. 등록 안 된 가게는 예전 그대로.
//   B. 실제 이사 리허설: 예전 기기(등록·직원·충전·사용·백업 암호·암호 건 백업 파일) → 새 기기(환영 → 시작 → 검색 → 경고 카드 → 되찾기).
//      새 기기는 같은 장부·같은 가게·같은 열쇠, '명단 받는 중', 서버 행 그대로, register-key·deregister 0회, 소유 증명 통과.
//   C. 예전 기기 전체 초기화 → [옮겼어요] → deregister 0회, 이 기기만 지워짐, 서버 행 그대로, 새 기기 '명단 받는 중' 유지.
//   D. 실수 길: 예전 기기 전체 초기화 → [아니요] → 서버 해제 → 새 기기에 '등록이 해제되어 있어요'(홈 배너·알약·설정 카드) → [다시 등록하기] → 같은 열쇠로 되살아남.
//   E. 확인 실패(500·429·배열 아님·끊김)는 '풀림'으로 읽지 않는다. relayRegisteredAt 없는 가게는 묻지 않는다.
//   F. [자동 등록 중단] 확인창의 새 경고 줄, 전체 초기화 선택창의 [취소]·Esc는 아무것도 바꾸지 않는다.
//   G. 예전 기기 오프라인 전체 초기화 → [아니요] → 오프라인 경고 확인 → 이 기기만 지워지고 deregister 0회.
//   모든 /api/** 요청은 하나의 메모리 중계 목(실서버 계약: 1회용 토큰·발급 당시 공개키에 묶임·해제 행도 챌린지 허용·/api/registered는 활성 id만)이 받는다.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { agreeTermsIfShown } from './lib/service-stage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// LF-1(L1, 2026-12-21): 환영 다음은 곧장 가게 이름이다. 예전 도우미 이름(chooseRegMode)은 그대로 두고 새 길로 돌게 했다 —
//   기기에서 시작(가게 이름 → 약관 → 비밀번호) → 완료 안내의 [공공기관 명단 받기 켜기] → 켜는 절차 1/3(#setupStoreName).
async function localSetupName(page, name = '데모식당') {
  await page.waitForSelector('#setupLocalName', { timeout: 15000 });
  await page.fill('#setupLocalName', name); await page.click('[data-a="setup-local-name-next"]');
  await page.waitForSelector('#setupTermsChk', { timeout: 8000 }); await page.check('#setupTermsChk'); await page.click('[data-a="setup-local-complete"]');
  await typePin4(page); await typePin4(page); await awaitUnlocked(page); await sleep(800);
}
async function chooseRegMode(page) { await localSetupName(page, '데모식당'); await page.locator('[data-a="enable-start"]').first().click(); await page.waitForSelector('#setupStoreName', { timeout: 15000 }); }
const APP_HTML = process.env.APP_HTML || '';
const srv = http.createServer((req, res) => {
  const p = req.url.split('?')[0]; const file = p === '/' ? '/index.html' : p;
  try {
    const body = (APP_HTML && file === '/index.html') ? readFileSync(APP_HTML) : readFileSync(ROOT + decodeURIComponent(file));
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8' });
    res.end(body);
  } catch (_) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + srv.address().port + '/';
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);

let pass = 0, fail = 0; const fails = [];
let SC = '';
const ok = (c, m) => { const t = `[${SC}] ${m}`; if (c) { pass++; console.log('✅ ' + t); } else { fail++; fails.push(t); console.log('❌ ' + t); } return !!c; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cors = { 'Access-Control-Allow-Origin': '*' };

// ── 가상 자료(실명 없음) ──
const RID = '3040000-101-2099-00077';          // 데모식당(이사하는 가게)
const RID_FREE = '3040000-101-2099-00078';     // 등록 안 된 이웃 가게
const SHOP = '데모식당', ADDR = '서울특별시 광진구 아차산로 100, 1층 (구의동)';
const PW = 'demo-move-2099';
const rows = [
  { restaurant_id: RID, name: SHOP, address: ADDR, status: '영업/정상', tel: '', zip: '05000' },
  { restaurant_id: RID_FREE, name: SHOP + ' 2호점', address: '서울특별시 광진구 아차산로 200 (구의동)', status: '영업/정상', tel: '', zip: '05001' }
];

// ══ 메모리 중계 목 — server/src/worker.js의 계약을 필요한 만큼 그대로 ══
function makeRelay() {
  const st = {
    reg: new Map(),          // rid → { pub, name, district, deregAt }
    tokens: new Map(),       // token → { rid, pk }  (발급 당시 공개키에 묶임, 1회용 — worker.js S-6)
    head: new Map(), segs: new Map(),
    log: [],                 // { dev, method, path, query, body, status }
    unexpected: [],          // 목이 모르는 경로
    authFail: [],            // 토큰 검증 실패(경로·기기)
    inboxAuthOk: [],         // 소유 증명이 통과한 /api/inbox (기기 이름)
    reactivations: []        // 해제 → 같은 열쇠 되살리기 { dev, withToken }
  };
  const GEN_RE = /^[A-Za-z0-9_-]{8,40}$/;
  const segsOf = rid => { if (!st.segs.has(rid)) st.segs.set(rid, new Map()); return st.segs.get(rid); };
  const consume = (rid, tok) => {
    if (!tok || !st.tokens.has(tok)) return false;
    const t = st.tokens.get(tok); st.tokens.delete(tok);
    const row = st.reg.get(rid);
    return t.rid === rid && !!row && row.pub === t.pk;
  };
  async function handle(route, dev) {
    const req = route.request(); const u = new URL(req.url()); const p = u.pathname; const method = req.method();
    let b = {}; try { b = JSON.parse(req.postData() || '{}'); } catch (e) { b = {}; }
    const entry = { dev, method, path: p, query: u.search, body: b, status: 0 };
    st.log.push(entry);
    const reply = (status, obj) => { entry.status = status; return route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(obj) }); };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...cors, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' } });
    if (p === '/api/restaurants') {
      const q = (u.searchParams.get('q') || '').replace(/\s/g, '');
      return reply(200, rows.filter(r => !q || r.name.replace(/\s/g, '').includes(q)));
    }
    if (p === '/api/registered') {
      const ids = (u.searchParams.get('ids') || '').split(',').map(s => s.trim()).filter(Boolean);
      if (ids.length > 100) return reply(400, { error: 'too_many_ids', max: 100 });
      return reply(200, ids.filter(id => { const r = st.reg.get(id); return !!r && r.deregAt == null; }));
    }
    if (p === '/api/inbox-count') return reply(200, { count: 0 });
    if (p === '/api/challenge') {
      const rid = String(b.restaurant_id || ''); const row = st.reg.get(rid);
      if (!row) return reply(404, { error: '등록된 공개키 없음' });        // 해제(휴지통) 행도 챌린지는 받는다
      const tok = crypto.randomBytes(32).toString('base64'); st.tokens.set(tok, { rid, pk: row.pub });
      const key = crypto.createPublicKey({ key: Buffer.from(row.pub, 'base64'), format: 'der', type: 'spki' });
      const ct = crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(tok, 'utf8'));
      return reply(200, { challenge_ct: ct.toString('base64') });
    }
    if (p === '/api/register-key') {
      // 하니스 손잡이: 특정 가게 등록을 늦추거나 실패시킨다(H — 등록 중 되돌림 경쟁).
      if (st.registerHook) { const h = st.registerHook(b); if (h) { if (h.delay) await sleep(h.delay); if (h.status) return reply(h.status, h.body || {}); } }
      const rid = String(b.restaurant_id || ''), pub = String(b.public_key || ''), name = String(b.restaurant_name || '').trim();
      if (!rid || !pub) return reply(400, { error: 'restaurant_id·public_key 필요' });
      try { crypto.createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' }); } catch (e) { return reply(400, { error: 'invalid_public_key' }); }
      const district = b.district ? String(b.district) : null;
      const ex = st.reg.get(rid);
      let authState = null; const ensureAuth = () => { if (authState === null) authState = consume(rid, b.auth_token); if (!authState) st.authFail.push({ dev, p }); return authState; };
      if (ex) {
        if (ex.pub === pub) {
          if (district && ex.district && ex.district !== district && !ensureAuth()) return reply(401, { error: 'auth_required' });
          if (ex.deregAt != null) {
            // beta.60(S-8): 되살리기는 소유 증명이 필요하다(호환 경로는 이 목에서 끈다 — 새 앱은 늘 토큰을 싣는다).
            if (!b.auth_token || !ensureAuth()) return reply(401, { error: 'auth_required' });
            ex.deregAt = null; if (name) ex.name = name; if (district) ex.district = district;
            st.reactivations.push({ dev, withToken: true });
            return reply(200, { ok: true, reactivated: true });
          }
          if (district) ex.district = district;
          return reply(200, { ok: true });
        }
        if (ex.deregAt != null) { if (!name) return reply(400, { error: 'store_name_required' }); st.reg.set(rid, { pub, name, district, deregAt: null }); st.head.delete(rid); st.segs.delete(rid); return reply(200, { ok: true }); }
        if (!ensureAuth()) return reply(401, { error: 'auth_required' });
        ex.pub = pub; if (name) ex.name = name; return reply(200, { ok: true });
      }
      if (!name) return reply(400, { error: 'store_name_required' });
      st.reg.set(rid, { pub, name, district, deregAt: null });
      return reply(200, { ok: true });
    }
    if (p === '/api/deregister') {
      const rid = String(b.restaurant_id || '');
      if (!consume(rid, b.auth_token)) { st.authFail.push({ dev, p }); return reply(401, { error: 'auth_required' }); }
      st.reg.get(rid).deregAt = Date.now();
      return reply(200, { ok: true, backup_kept_until: Date.now() + 30 * 86400000 });
    }
    if (p === '/api/inbox') {
      const rid = u.searchParams.get('restaurant_id') || '';
      const tok = u.searchParams.get('auth_token') || req.headers()['x-auth-token'] || '';
      if (!consume(rid, tok)) { st.authFail.push({ dev, p }); return reply(401, { error: 'auth_required' }); }
      st.inboxAuthOk.push(dev);
      return reply(200, []);
    }
    // 1.0(I4, N-2): 실서버(worker.js)처럼 — 해제(휴지통) 행의 연락처는 404, 새 서버 백업(머리·조각)은 소유 증명 뒤 409 deregistered.
    const activeRow = rid => { const r = st.reg.get(rid); return !!r && r.deregAt == null; };
    if (p === '/api/contact') {
      const rid = String(b.restaurant_id || '');
      if (!consume(rid, b.auth_token)) { st.authFail.push({ dev, p }); return reply(401, { error: 'auth_required' }); }
      if (!activeRow(rid)) return reply(404, { error: 'not_found' });
      return reply(200, { ok: true });
    }
    if (p.startsWith('/api/ledger-backup')) {
      const rid = String(b.restaurant_id || '');
      const auth = () => { const okk = consume(rid, b.auth_token); if (!okk) st.authFail.push({ dev, p }); return okk; };
      if (p === '/api/ledger-backup/seg/list') {
        if (!auth()) return reply(401, { error: 'auth_required' });
        const out = []; segsOf(rid).forEach((m, gen) => m.forEach((v, n) => out.push({ gen, seg_no: n, blob_hash: v.blob_hash, updated_at: v.updated_at, size: v.blob.length })));
        return reply(200, { segments: out });
      }
      if (p === '/api/ledger-backup/seg') {
        if (!GEN_RE.test(String(b.gen || '')) || !Number.isInteger(b.seg_no) || b.seg_no < 0 || b.seg_no > 999 || typeof b.blob !== 'string' || !b.blob || b.blob.length > 400000) return reply(400, { error: 'invalid' });
        if (!auth()) return reply(401, { error: 'auth_required' });
        if (!activeRow(rid)) return reply(409, { error: 'deregistered' });
        const m = segsOf(rid); if (!m.has(b.gen)) m.set(b.gen, new Map());
        const at = Date.now(); m.get(b.gen).set(b.seg_no, { blob: b.blob, blob_hash: b.blob_hash || null, updated_at: at });
        return reply(200, { ok: true, updated_at: at });
      }
      if (p === '/api/ledger-backup/seg/get') {
        if (!Array.isArray(b.seg_nos) || b.seg_nos.length < 1 || b.seg_nos.length > 5) return reply(400, { error: 'invalid_seg_nos' });
        if (!auth()) return reply(401, { error: 'auth_required' });
        const m = segsOf(rid).get(String(b.gen)) || new Map();
        return reply(200, { segments: b.seg_nos.filter(n => m.has(n)).map(n => ({ seg_no: n, blob: m.get(n).blob, blob_hash: m.get(n).blob_hash, updated_at: m.get(n).updated_at })) });
      }
      if (p === '/api/ledger-backup') {
        if (typeof b.blob !== 'string' || !b.blob || b.blob.length > 1000000) return reply(400, { error: 'blob 크기 초과(1MB)' });
        if (!auth()) return reply(401, { error: 'auth_required' });
        if (!activeRow(rid)) return reply(409, { error: 'deregistered' });
        if (b.gen && b.seg_count != null) { const m0 = segsOf(rid).get(b.gen) || new Map(); for (let n = 0; n < b.seg_count; n++) if (!m0.has(n)) return reply(409, { error: 'segments_missing' }); }
        st.head.set(rid, { blob: b.blob, blob_hash: b.blob_hash || '', updated_at: Date.now(), gen: b.gen || null });
        if (b.gen) { const m = segsOf(rid); [...m.keys()].filter(g => g !== b.gen).forEach(g => m.delete(g)); }
        return reply(200, { ok: true });
      }
      if (p === '/api/ledger-backup/get') {
        if (!auth()) return reply(401, { error: 'auth_required' });
        const h = st.head.get(rid); if (!h) return reply(404, { error: 'not_found' });
        return reply(200, { blob: h.blob, blob_hash: h.blob_hash, updated_at: h.updated_at });
      }
      if (p === '/api/ledger-backup/delete') {
        if (!auth()) return reply(401, { error: 'auth_required' });
        const had = st.head.delete(rid); st.segs.delete(rid);
        return had ? reply(200, { ok: true }) : reply(404, { error: 'not_found' });
      }
    }
    st.unexpected.push(`${dev} ${method} ${p}`);
    return reply(500, { error: 'harness: no mock' });
  }
  return { st, handle };
}
const relay = makeRelay();
const rowOf = () => { const r = relay.st.reg.get(RID); return r ? { pub: r.pub, deregAt: r.deregAt, name: r.name } : null; };
const calls = (dev, path, method) => relay.st.log.filter(e => e.dev === dev && e.path === path && (!method || e.method === method));

// ══ 기기(브라우저 컨텍스트) ══
const browser = await chromium.launch();
const allDevices = [];
async function newDevice(name, opts = {}) {
  const rel = opts.relay || relay;
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 412, height: 900 }, locale: 'ko-KR', acceptDownloads: true, serviceWorkers: 'block' });
  const d = { name, ctx, errors: [], consoleErrors: [], dialogs: [], prompts: 0, leaks: [], files: [], override: null, dismissRe: null };
  // 모든 요청을 한 곳에서 가른다: 로컬 정적 서버 → 통과, /api/** → 목(기기별 override가 먼저), 그 밖의 호스트 → 기록 후 끊음.
  await ctx.route(() => true, async route => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    let pth = ''; try { pth = new URL(url).pathname; } catch (e) {}
    if (pth.startsWith('/api/')) {
      if (d.override && (await d.override(route, pth))) return;
      return rel.handle(route, name);
    }
    d.leaks.push(url); return route.abort('blockedbyclient');
  });
  // 1.0(I4, F-1): 하루 규칙 손잡이(__inboxPassiveDueOverride)를 쓰지 않는다 — I2가 넣었던 그 손잡이가 D(같은 날 다시 연 기기가 풀림을 알아챔)의 회귀를 가리고 있었다.
  //   앱은 이제 열 때마다 한 번 등록 상태를 묻는다. 설정 진입의 1분 간격만 줄인다(설정에 들어가면 바로 새 명단을 묻게 — E의 '서버와 이야기했다' 확인용).
  await ctx.addInitScript(() => { window.__inboxIntentMinMs = 0; });
  // 토스트 기록(1.0 I4 — 등록이 풀린 가게에 "📩 … 명단 신청이 N건" 토스트가 뜨지 않는가를 보려고). 화면에 뜬 글자를 차례로 남긴다.
  await ctx.addInitScript(() => { window.__toastLog = []; const go = () => new MutationObserver(() => { const t = document.querySelector('.toast'); const x = t && t.innerText ? t.innerText.trim() : ''; if (x && window.__toastLog[window.__toastLog.length - 1] !== x) window.__toastLog.push(x); }).observe(document.documentElement, { subtree: true, childList: true, characterData: true }); if (document.documentElement) go(); else document.addEventListener('DOMContentLoaded', go); });
  const page = await ctx.newPage(); d.page = page; page.setDefaultTimeout(15000);
  if (opts.clock) await page.clock.install();
  page.on('pageerror', e => d.errors.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text()) && !(opts.allowConsole || []).some(re => re.test(m.text()))) d.consoleErrors.push(m.text().slice(0, 200)); });
  page.on('dialog', async dg => {
    d.dialogs.push({ type: dg.type(), message: dg.message() });
    if (dg.type() === 'prompt') { d.prompts++; return dg.dismiss().catch(() => {}); }
    if (dg.type() === 'confirm' && d.dismissRe && d.dismissRe.test(dg.message())) return dg.dismiss().catch(() => {});
    return dg.accept().catch(() => {});
  });
  page.on('download', async dl => { try { d.files.push({ name: dl.suggestedFilename(), text: readFileSync(await dl.path(), 'utf8') }); } catch (e) { d.files.push({ name: 'ERR', text: '' }); } });
  allDevices.push(d);
  return d;
}
const waitPinGuard = page => page.waitForFunction(() => { const H = window.__prepaidTestHooks; return !H || !H.lockState || !(H.lockState().pinKeyGuardLeft > 0); }, null, { timeout: 5000 }).catch(() => {});
async function typePin4(page) {
  await page.waitForSelector('[data-a="pin-key"]', { timeout: 20000 });
  await waitPinGuard(page);
  for (const k of '1234') { await page.locator(`[data-a="pin-key"][data-key="${k}"]`).click(); await sleep(120); }
  await page.waitForFunction(() => { const H = window.__prepaidTestHooks; return !H || !H.lockState || H.lockState().pinLen === 0; }, null, { timeout: 15000 }).catch(() => {});
  await sleep(250);
}
const awaitUnlocked = page => page.waitForFunction(() => { const H = window.__prepaidTestHooks; return !!H && H.lockState && H.lockState().locked === false; }, null, { timeout: 20000 });
async function unlock(page) {
  await page.waitForSelector('.cust-screen, [data-a="pin-key"]', { timeout: 20000 });
  if (await page.locator('[data-a="lock-to-pin"]').count()) { await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]'); }
  await typePin4(page); await awaitUnlocked(page);
  await sleep(300);
  if (await page.locator('[data-a="guide-dismiss"]').count()) await page.locator('[data-a="guide-dismiss"]').click();
}
async function reloadUnlock(d) { await d.page.reload({ waitUntil: 'load' }); await unlock(d.page); }
const readDb = page => page.evaluate(() => new Promise((resolve, reject) => {
  const r = indexedDB.open('prepaid-ledger-db');
  r.onerror = () => reject(r.error);
  r.onsuccess = () => {
    const db = r.result; const out = {};
    const names = ['employees', 'transactions', 'meta'].filter(n => db.objectStoreNames.contains(n));
    if (!names.length) return resolve({ employees: [], transactions: [], meta: {} });
    const t = db.transaction(names, 'readonly');
    names.forEach(n => { const q = t.objectStore(n).getAll(); q.onsuccess = () => { out[n] = q.result || []; }; });
    t.oncomplete = () => resolve({ employees: out.employees || [], transactions: out.transactions || [], meta: (out.meta || []).reduce((a, x) => (a[x.key] = x.value, a), {}) });
    t.onerror = () => reject(t.error);
  };
}));
const putMeta = (page, kv) => page.evaluate(kv2 => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const t = r.result.transaction('meta', 'readwrite'); Object.entries(kv2).forEach(([k, v]) => t.objectStore('meta').put({ key: k, value: v })); t.oncomplete = () => res(true); t.onerror = () => rej(t.error); }; }), kv);
// 지역 칸을 비운 채 [가게 찾기]/[검색]을 누르면 서버로 곧장 가지 않고 "지역 칸에 구·군을 적어 주세요" 안내 + 글씨 버튼이 뜬다.
//   이 하니스의 가게 찾기는 이름만으로 찾으므로, 그 글씨 버튼(예전 이름 검색 그대로)을 눌러 같은 검색을 잇는다.
async function searchNameOnly(page, kind = 'setup') {
  const old = `#dongBlock-${kind} .idx-block[data-state="need-region"] [data-a="idx-old"]`;
  await page.click(kind === 'setup' ? '[data-a="setup-store-search"]' : '[data-a="relay-search-stores"]');
  await page.waitForSelector(old, { timeout: 8000 });
  await page.click(old);
}
const pick = async (page, v) => { await page.locator(`.choice-modal [data-a="choice-pick"][data-val="${v}"]`).click(); await sleep(250); };
const choiceTitle = async page => (await page.locator('#choiceTitle').innerText().catch(() => '')).trim();
const homeTxt = async page => (await page.locator('.app').innerText().catch(() => '')).replace(/\s+/g, ' ');
const pillTxt = async page => (await page.locator('.pill').allInnerTexts().catch(() => [])).join(' | ');
async function goHome(page) { await page.locator('[data-a="screen"][data-screen="home"]').click(); await sleep(250); }
async function goSettings(page) { await page.locator('[data-a="screen"][data-screen="settings"]').click(); await page.waitForSelector('.fold-head'); }
async function openCard(page, key) { const h = page.locator(`.fold-head[data-card="${key}"]`); await h.waitFor({ timeout: 8000 }); if ((await h.getAttribute('aria-expanded')) === 'false') { await h.click(); await sleep(150); } }
// 이 기기에서 sinceIdx 뒤에 /api/registered?ids=<RID> 가 나갔고 답을 받을 때까지 기다린다.
async function waitRegCheck(d, sinceIdx, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const hit = relay.st.log.slice(sinceIdx).find(e => e.dev === d.name && e.path === '/api/registered' && e.query.includes(encodeURIComponent(RID)) && !e.query.includes(','));
    if (hit) { await sleep(700); return true; }
    if (d.overrideRegHits && d.overrideRegHits > (d._lastOverrideSeen || 0)) { d._lastOverrideSeen = d.overrideRegHits; await sleep(700); return true; }
    await sleep(100);
  }
  return false;
}
const waitFile = async (d, n, ms = 20000) => { const t0 = Date.now(); while (d.files.length < n && Date.now() - t0 < ms) await sleep(100); return d.files[n - 1]; };

async function setupWithSearch(d) {
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
  await page.click('[data-a="setup-welcome-start"]'); await chooseRegMode(page);
  await page.fill('#setupStoreName', SHOP); await searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); await sleep(600);
  await page.locator('[data-a="setup-store-pick"]').first().click();
  await page.waitForSelector('[data-a="setup-next"]'); await page.click('[data-a="setup-next"]');
  await page.waitForSelector('#agencySelectSetup', { timeout: 15000 });
  await page.locator('[data-a="agency-add-all"][data-ctx="setup"]').click().catch(() => {});
  await page.click('[data-a="setup-to-contact"]');
  await page.waitForSelector('#enableGoBtn'); await page.click('#enableGoBtn'); await page.waitForSelector('#enableGoBtn', { state: 'detached', timeout: 25000 }); await sleep(800);
  if (await page.locator('[data-a="guide-dismiss"]').count()) await page.locator('[data-a="guide-dismiss"]').click();
}
async function drawSig(page, sel) {
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + 30, b.y + b.height * 0.6); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.3, { steps: 6 });
  await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.7, { steps: 6 }); await page.mouse.up();
}
async function tapFullReset(d, choice) {
  const { page } = d;
  await goSettings(page);
  const det = page.locator('details', { hasText: '위험 작업' }).first();
  if (!(await det.evaluate(e => e.open))) await det.locator('summary').click();
  await page.locator('[data-a="full-reset"]').click();
  const got = await page.waitForSelector('.choice-modal', { timeout: 8000 }).then(() => true, () => false);
  const title = got ? await choiceTitle(page) : '';
  const text = got ? (await page.locator('.choice-modal').innerText().catch(() => '')).replace(/\s+/g, ' ') : '';
  if (got && choice === 'esc') { await page.keyboard.press('Escape'); await sleep(400); }
  else if (got && choice) await pick(page, choice);
  return { got, title, text };
}
async function waitWiped(page, ms = 30000) {
  return page.waitForSelector('#setupLocalName, [data-a="setup-welcome-start"]', { timeout: ms }).then(() => true, () => false);
}
// 새 기기(또는 지운 기기)에서 1/3 [직접 입력할게요] 화면의 되찾기 글씨로 파일을 연다(예전 restoreLinkHtml 길).
async function restoreFromFile(d, fileText, via) {
  const { page } = d;
  let btnSel = via === 'callout' ? '#setupRestoreSlot .setup-restore-callout [data-a="welcome-restore"]' : via === 'confirm' ? '.setup .btn-primary[data-a="welcome-restore"]' : '[data-a="welcome-restore"]';
  // 수정 전 앱(경고 카드 없음)에서도 리허설을 끝까지 가게 — 그 자리의 예전 작은 글씨 링크로 연다(카드 단언은 따로 실패로 남는다).
  if (via === 'callout' && !(await page.locator(btnSel).count())) btnSel = '#setupRestoreSlot [data-a="welcome-restore"]';
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.click(btnSel)]);
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(fileText, 'utf8') });
  await page.waitForSelector('#keyPass1', { timeout: 10000 });
  await page.fill('#keyPass1', PW); await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="go"]', { timeout: 20000 });
  const t1 = await choiceTitle(page);
  await pick(page, 'go');
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="ok"]', { timeout: 20000 });
  const doneText = (await page.locator('.choice-modal').innerText()).replace(/\s+/g, ' ');
  await pick(page, 'ok');
  // 새 비밀번호 4자리(두 번) — LF-1: 이미 비밀번호를 정한 기기(기기에서 시작 → 켜는 절차 안에서 되찾은 경우)는 이 기기 비밀번호를 그대로 둔다(되찾기가 기기 전용 값을 들여오지 않는다).
  await sleep(500);
  if (await page.locator('[data-a="pin-key"]').count()) { await typePin4(page); await typePin4(page); }
  await awaitUnlocked(page); await sleep(800);
  if (await page.locator('[data-a="guide-dismiss"]').count()) await page.locator('[data-a="guide-dismiss"]').click();
  // 1.0(I1): 약관 판은 기기 전용 값이라 새 기기(또는 지운 기기)에서 되찾으면 약관 동의 창이 한 번 뜬다(정상) — 동의하고 지나간다.
  await agreeTermsIfShown(page, 3000);
  return { t1, doneText };
}
async function toManualEntry(page) {   // LF-1: 예전 [직접 입력할게요] 화면 자리 — 지금은 가게 이름 화면(되찾기 글씨가 그 아래에 있다)
  await page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName', { timeout: 15000 });
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.waitForSelector('#setupLocalName', { timeout: 15000 });
}
// 1.0(I1): 새 기기는 되찾은 뒤 약관 동의 창에서 다시 동의한다 — 그때 termsAgreedAt이 새 시각으로 바뀐다(동의한 판 termsAgreedVer와 같은 저장, 계약 §5.2).
const META_SKIP_RESTORE = ['lastBackupAt', 'lastCloudBackupAt', 'cloudBackupState', 'inboxCountCache', 'myKeyBackedUpAt', 'termsAgreedAt'];
function balances(txs) {
  const m = {}; [...txs].sort((a, b) => a.createdAt - b.createdAt).forEach(t => { m[t.employeeId] = t.afterBalance; }); return m;
}
function diffRecs(A, B) {
  const out = []; const s = a => [...a].sort((x, y) => (x.id < y.id ? -1 : 1));
  const a = s(A), b = s(B); if (a.length !== b.length) out.push(`count ${a.length}→${b.length}`);
  for (let i = 0; i < Math.min(a.length, b.length); i++) for (const k of new Set([...Object.keys(a[i]), ...Object.keys(b[i])])) if (JSON.stringify(a[i][k]) !== JSON.stringify(b[i][k])) out.push(`${a[i].id}.${k}`);
  return out;
}

const ONLY = (process.env.ONLY || '').split(',').map(x => x.trim()).filter(Boolean);
async function scenario(name, fn) {
  if (ONLY.length && !ONLY.includes(name)) return;
  SC = name;
  try { await fn(); } catch (e) { ok(false, '시나리오가 도중에 멈춤 — ' + String(e && e.message || e).split('\n')[0].slice(0, 200) + (process.env.DBG ? ' @ ' + String(e.stack).split('\n').filter(l => /migrate.e2e/.test(l)).slice(0,4).join('|') : '')); }
}
// 암호 건 백업 파일을 앱 없이 푼다(backup-pass.e2e.mjs와 같은 방식) — 맞으면 안쪽 객체, 틀리면 null.
function openPassFile(text, pw) {
  let f; try { f = JSON.parse(text); } catch { return null; }
  if (!f || f.type !== 'prepaid-pass-backup') return null;
  try {
    const key = crypto.pbkdf2Sync(Buffer.from(pw, 'utf8'), Buffer.from(f.kdf.salt, 'base64'), f.kdf.it, 32, 'sha256');
    const ct = Buffer.from(f.ct, 'base64'); const dd = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(f.iv, 'base64'));
    dd.setAuthTag(ct.subarray(ct.length - 16));
    let pt = Buffer.concat([dd.update(ct.subarray(0, ct.length - 16)), dd.final()]);
    if (Number(f.z) === 1) pt = gunzipSync(pt);
    return JSON.parse(pt.toString('utf8'));
  } catch { return null; }
}
async function addEmployee(page) {
  await goSettings(page); await openCard(page, 'enroll-manual');
  await page.click('[data-a="add-employee"]');
  await page.fill('#empDept', '총무과'); await page.fill('#empName', '홍길동'); await page.fill('#empOpen', '30000');
  await page.click('[data-a="save-employee"]'); await sleep(700);
}
// 옮긴 기기의 끝 상태: 같은 가게·같은 열쇠·등록된 기기, '명단 받는 중', register-key·deregister 0회, 서버가 소유 증명을 받아 준다.
async function assertMovedDevice(d, label) {
  const page = d.page; await goHome(page); await sleep(800);
  const m = (await readDb(page)).meta;
  ok(m.restaurantId === RID && m.pubKey === oldPub && m.setupComplete === true && !!m.relayRegisteredAt, `${label}: 같은 가게·같은 열쇠(예전 기기 공개키)·setupComplete·relayRegisteredAt`);
  const pills = await pillTxt(page);
  ok(pills.includes('공공기관 명단 받는 중') && (await page.locator('.server-reg-gone').count()) === 0, `${label}: 홈 "명단 받는 중", 배너 없음 — ${JSON.stringify(pills)}`);
  ok(calls(d.name, '/api/register-key').length === 0 && calls(d.name, '/api/deregister').length === 0, `${label}: register-key·deregister를 보내지 않았다`);
  const row = rowOf();
  ok(!!row && row.deregAt == null && row.pub === oldPub, `${label}: 서버 행 그대로(활성·같은 공개키)`);
  await goSettings(page); await openCard(page, 'enroll-auto');
  const ia0 = relay.st.inboxAuthOk.length;
  await page.locator('[data-a="relay-inbox"]').click();
  for (let i = 0; i < 60 && !relay.st.inboxAuthOk.slice(ia0).includes(d.name); i++) await sleep(100);
  ok(relay.st.inboxAuthOk.slice(ia0).includes(d.name), `${label}: 서버가 이 기기의 소유 증명(챌린지 → 토큰)을 받아 준다`);
  await sleep(300); if (await page.locator('[data-a="close-modal"]').count()) await page.locator('[data-a="close-modal"]').first().click().catch(() => {});
}
let finalFileText = '';
let passFileText = '', oldSnap = null, oldPub = '', META_DEVICE_KEYS = [];
let OLD = null, NEW = null;

// ══════════ A. 1/3 화면 ══════════

await scenario('A', async () => {
  const d = await newDevice('A');
  const { page } = d;
  let regHits = 0;
  d.override = async (route, p) => {
    if (p !== '/api/registered') return false;
    regHits++; await sleep(900);   // 배지 응답을 늦춰 그 사이 입력이 이어지는지 본다
    const ids = (new URL(route.request().url()).searchParams.get('ids') || '').split(',');
    await route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(ids.filter(x => x === RID)) });
    return true;
  };
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"]'); await page.click('[data-a="setup-welcome-start"]'); await chooseRegMode(page);
  await page.fill('#setupStoreName', SHOP); await searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 });
  const nameNode = await page.evaluateHandle(() => document.getElementById('setupStoreName'));
  ok((await page.locator('.setup-restore-callout').count()) === 0, '등록 여부 답이 오기 전에는 경고 카드가 없다');
  await page.focus('#setupStoreName'); await page.evaluate(() => { const i = document.getElementById('setupStoreName'); i.setSelectionRange(i.value.length, i.value.length); });
  await page.keyboard.type(' 구의');   // 답을 기다리는 사이 이어서 친다
  const shown = await page.waitForSelector('#setupRestoreSlot .setup-restore-callout', { timeout: 8000 }).then(() => true, () => false);
  ok(shown, '결과에 "다른 기기에서 이미 등록됨" 가게가 있으면 #setupRestoreSlot에 경고 카드(.setup-restore-callout)가 뜬다');
  const cardTxt = shown ? (await page.locator('.setup-restore-callout').innerText()).replace(/\s+/g, ' ') : '';
  ok(cardTxt.includes('새로 등록하지 말고 되찾으세요') && cardTxt.includes('암호 건 백업 파일'), '경고 카드: "기기를 바꾸셨나요? 새로 등록하지 말고 되찾으세요" + 암호 건 백업 파일 — ' + JSON.stringify(cardTxt.slice(0, 120)));
  const prim = await page.$$eval('.setup-restore-callout .btn-primary', bs => bs.map(b => b.dataset.a + ':' + b.innerText.trim()));
  ok(prim.length === 1 && prim[0] === 'welcome-restore:백업 파일로 되찾기', '경고 카드의 진한 버튼은 [백업 파일로 되찾기] 하나 — ' + JSON.stringify(prim));
  ok((await page.locator('[data-a="welcome-restore"]').count()) === 1, '화면 전체에 되찾기 버튼은 하나(작은 글씨 링크와 겹치지 않음)');
  ok(await page.evaluate(n => n === document.getElementById('setupStoreName'), nameNode), '카드를 그릴 때 가게 이름 입력 노드는 그대로다(그 자리만 갈아끼움)');
  ok((await page.locator('#setupStoreName').inputValue()) === SHOP + ' 구의', '기다리는 사이 친 글자가 남아 있다 — ' + JSON.stringify(await page.locator('#setupStoreName').inputValue()));
  const fc = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.click('.setup-restore-callout [data-a="welcome-restore"]')]).then(() => true, () => false);
  ok(fc, '진한 [백업 파일로 되찾기]를 누르면 곧바로 파일 고르기가 열린다(확인창 없음)');
  ok(!d.dialogs.length, '되찾기 버튼은 기본 팝업을 띄우지 않는다');
  // 등록 안 된 가게: 예전 그대로
  await page.locator('[data-a="setup-store-pick"]').nth(1).click();
  await page.waitForSelector('[data-a="setup-next"]');
  // MF-2(방식 먼저 고르기): 방식은 이미 골랐으므로 확인 화면은 진한 [다음] 하나. 경고 카드·되찾기가 없는 것은 그대로.
  ok((await page.locator('.setup .btn-primary[data-a="setup-next"]').count()) === 1 && (await page.locator('.setup .btn-primary').count()) === 1 && (await page.locator('.setup-restore-callout').count()) === 0 && (await page.locator('[data-a="welcome-restore"]').count()) === 0,
    '등록 안 된 가게를 고른 확인 화면: 진한 [다음] 하나, 경고 카드·되찾기 없음(예전 그대로)');
  await page.click('[data-a="setup-store-again"]');
  await page.waitForSelector('#setupStoreName');
  if (!(await page.locator('[data-a="setup-store-pick"]').count())) { await page.fill('#setupStoreName', SHOP); await searchNameOnly(page); await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); }
  await page.waitForSelector('#setupRestoreSlot .setup-restore-callout', { timeout: 8000 }).catch(() => {});
  const dBefore = d.dialogs.length;
  await page.locator('[data-a="setup-store-pick"]').first().click();
  await page.waitForSelector('.setup-selected, [data-a="setup-next"]', { timeout: 8000 });
  // beta.63: 처음 설정에서는 "이미 등록됨"을 팝업으로 한 번 더 묻지 않는다 — 고른 다음 화면이 같은 사실과 [백업 파일로 되찾기]를 보여 준다(주소 확인 팝업 하나만).
  ok(d.dialogs.slice(dBefore).filter(x => x.type === 'confirm').length === 1 && !d.dialogs.slice(dBefore).some(x => /그래도 이 가게로 계속할까요/.test(x.message)),
    '이미 등록된 가게를 골라도 팝업은 주소 확인 하나뿐이다("이미 등록됨" 팝업을 겹쳐 내지 않는다) — ' + JSON.stringify(d.dialogs.slice(dBefore).map(x => x.message.slice(0, 24))));
  const confTxt = (await page.locator('.setup').innerText()).replace(/\s+/g, ' ');
  ok((await page.locator('.setup-restore-callout').count()) === 1 && (await page.locator('.setup-restore-callout [data-a="welcome-restore"]').count()) === 0 && (await page.locator('.setup .btn-primary[data-a="welcome-restore"]').count()) === 1,
    '이미 등록된 가게를 고른 확인 화면: 경고 카드(버튼 없음) + 버튼 줄의 진한 [백업 파일로 되찾기]');
  const rowBtns = await page.evaluate(() => { const b = document.querySelector('.setup .btn-primary[data-a="welcome-restore"]'); return b ? [...b.parentElement.querySelectorAll('button')].map(x => x.dataset.a) : []; });
  ok(rowBtns.join(',') === 'setup-store-again,welcome-restore', '진한 [백업 파일로 되찾기]는 [다시 고르기] 옆 같은 줄 — ' + JSON.stringify(rowBtns));
  ok(confTxt.includes('고른 가게는 다른 기기에서 이미 등록돼 있어요.'), '머리글: "고른 가게는 다른 기기에서 이미 등록돼 있어요."');
  ok((await page.locator('#setupStoreTel').count()) === 0, '이미 등록된 가게 확인 화면에는 전화번호 칸이 없다');
  const fcConf = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.click('.setup .btn-primary[data-a="welcome-restore"]')]).then(() => true, () => false);
  ok(fcConf, '확인 화면의 진한 [백업 파일로 되찾기]도 곧바로 파일 고르기를 연다');
  ok((await page.locator('.btn-primary[data-a="setup-next"]').count()) === 0, '그 화면에는 진한 [다음]이 없다');
  const link = page.locator('button.link-btn[data-a="setup-next"]');
  ok((await link.count()) === 1 && (await link.innerText()).trim() === '백업 파일이 없어요 — 새로 등록해 볼게요', '대신 글씨 링크 "백업 파일이 없어요 — 새로 등록해 볼게요" — ' + JSON.stringify(await link.innerText().catch(() => '')));
  ok(confTxt.includes('이미 등록되어 있어요') || confTxt.includes('이미 등록'), '확인 화면 문구가 그대로 새로 등록하면 막힌다고 말한다');
  ok((await page.locator('.btn-primary').count()) === 1, '확인 화면의 진한 버튼은 하나뿐');
  // (수정 전 앱에는 글씨 링크가 없다 — 진한 [다음]으로라도 이어 가 뒤 단언을 계속 본다)
  if (await link.count()) await link.click(); else await page.locator('[data-a="setup-next"]').first().click();
  const step2 = await page.waitForSelector('#agencySelectSetup', { timeout: 8000 }).then(() => true, () => false);
  ok(step2 && (await page.locator('.setup-step').innerText()).includes('2 / 3'), '글씨 링크로 2/3(부서)로 이어진다');
  ok(regHits >= 1 && calls('A', '/api/register-key').length === 0, '1/3·확인 화면에서는 서버 등록을 보내지 않는다');
  // [직접 입력할게요] 화면의 작은 링크는 그대로
  const d2 = await newDevice('A2');
  await d2.page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await toManualEntry(d2.page);
  ok((await d2.page.locator('.setup .link-btn[data-a="welcome-restore"]').count()) === 1 && (await d2.page.locator('.setup-restore-callout').count()) === 0, '[직접 입력할게요] 화면은 예전 작은 되찾기 링크 그대로(경고 카드 없음)');
  ok(d.errors.length === 0 && d2.errors.length === 0, '페이지 예외 없음' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close(); await d2.ctx.close();
});

// ══════════ B. 실제 이사 리허설 ══════════

OLD = await newDevice('old');
let rowBeforeMove = null;
await scenario('B', async () => {
  const { page } = OLD;
  await setupWithSearch(OLD);
  ok(calls('old', '/api/register-key', 'POST').length === 1 && !!rowOf() && rowOf().deregAt == null, '예전 기기: 처음 설정에서 가게를 한 번 등록했다(서버 행 활성)');
  const m0 = (await readDb(page)).meta;
  oldPub = m0.pubKey;
  ok(m0.restaurantId === RID && rowOf().pub === oldPub && !!m0.relayRegisteredAt, '예전 기기: restaurantId·relayRegisteredAt·서버 공개키가 맞다');
  // 직원 1명(첫 선금 30,000)
  await goSettings(page); await openCard(page, 'enroll-manual');
  await page.click('[data-a="add-employee"]');
  await page.fill('#empDept', '총무과'); await page.fill('#empName', '홍길동'); await page.fill('#empOpen', '30000');
  await page.click('[data-a="save-employee"]'); await sleep(700);
  const emp = (await readDb(page)).employees[0];
  // 충전 10,000
  await goSettings(page); await openCard(page, 'employees');
  const mh = page.locator('.mgr-head').first(); if (await mh.count()) { if ((await mh.locator('.mgr-toggle').innerText().catch(() => '')).includes('▶')) { await mh.click(); await sleep(150); } }
  const tog = page.locator(`[data-a="toggle-emp"][data-id="${emp.id}"]`); await tog.waitFor({ timeout: 8000 });
  if ((await tog.getAttribute('aria-expanded')) !== 'true') await tog.click();
  await page.locator(`[data-a="topup"][data-id="${emp.id}"]`).first().click();
  await page.waitForSelector('#topupAmount'); await page.fill('#topupAmount', '10000');
  await page.click('[data-a="save-topup"]'); await sleep(900);
  if (await page.locator('[data-a="close-modal"]').count()) await page.locator('[data-a="close-modal"]').first().click().catch(() => {});
  // 사용 9,000(서명)
  await goHome(page);
  for (let i = 0; i < 10; i++) { const c = page.locator('.group-head[aria-expanded="false"]'); if (!(await c.count())) break; await c.first().click(); await sleep(80); }
  await page.locator(`[data-a="use"][data-id="${emp.id}"]`).first().click();
  await page.waitForSelector('#useAmount'); await page.fill('#useAmount', '9000');
  await drawSig(page, '#signCanvas');
  await page.click('[data-a="save-use"]');
  await page.waitForSelector('.receipt-modal', { timeout: 10000 });
  await page.locator('.receipt-modal [data-a="receipt-close"]').click().catch(() => {}); await sleep(300);
  let db = await readDb(page);
  ok(db.transactions.map(t => t.type).sort().join(',') === 'open,topup,use' && balances(db.transactions)[emp.id] === 31000, '예전 기기: 직원 1·거래 3(선금·충전·사용), 잔액 31,000 — ' + db.transactions.map(t => t.type + t.amount).join(','));
  // 백업 암호를 정하고 암호 건 백업 파일을 만든다
  await goSettings(page); await openCard(page, 'ledger');
  await page.click('[data-a="backup-now"]');
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="save"]', { timeout: 30000 });
  await pick(page, 'save');
  await page.waitForSelector('#keyPass1', { timeout: 10000 });
  await page.fill('#keyPass1', PW); if (await page.locator('#keyPass2').count()) await page.fill('#keyPass2', PW);
  await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('.choice-modal #passWrite', { timeout: 20000 }); await pick(page, 'ok');
  const f = await waitFile(OLD, 1);
  await page.waitForSelector('.choice-modal', { timeout: 10000 }).catch(() => {}); if (await page.locator('.choice-modal [data-val="yes"]').count()) await pick(page, 'yes');
  let fobj = null; try { fobj = JSON.parse(f && f.text); } catch (e) {}
  ok(!!fobj && fobj.type === 'prepaid-pass-backup', '예전 기기: "암호 건 백업 파일"(prepaid-pass-backup)이 내려받아졌다 — ' + (f && f.name));
  passFileText = f ? f.text : '';
  oldSnap = await readDb(page);
  // 앱 스크립트의 지역 상수라 window에서 못 읽는다 — 서빙하는 index.html 원문에서 그대로 읽는다.
  { const src = readFileSync(APP_HTML || (ROOT + '/index.html'), 'utf8'); const mm = src.match(/const META_DEVICE_KEYS=\[([^\]]*)\]/); META_DEVICE_KEYS = mm ? [...mm[1].matchAll(/'([^']+)'/g)].map(x => x[1]) : []; }
  ok(META_DEVICE_KEYS.includes('pubKey') && META_DEVICE_KEYS.includes('privKeyWrapped'), '앱의 기기 전용 meta 키 목록을 읽었다 — ' + META_DEVICE_KEYS.length + '개');
  rowBeforeMove = rowOf();
  NEW = await newDevice('new');

  {
  const { page } = NEW;
  const logIdx0 = relay.st.log.length;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
  await page.click('[data-a="setup-welcome-start"]'); await chooseRegMode(page);
  await page.fill('#setupStoreName', SHOP); await searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 });
  const callout = await page.waitForSelector('#setupRestoreSlot .setup-restore-callout', { timeout: 8000 }).then(() => true, () => false);
  if (!callout) await page.waitForSelector('#setupRestoreSlot [data-a="welcome-restore"]', { timeout: 5000 }).catch(() => {});
  ok(callout, '새 기기: 검색 결과에 우리 가게가 "이미 등록됨"으로 나오고 경고 카드가 뜬다');
  const prevKey = (await readDb(page)).meta.pubKey;
  const r = await restoreFromFile(NEW, passFileText, 'callout');
  ok(r.t1 === '이 백업으로 되돌릴까요?', '새 기기: 되찾기 비교 창 — ' + JSON.stringify(r.t1));
  ok(r.doneText.includes('가게 열쇠도 함께 가져왔어요'), '새 기기: 결과 창이 "가게 열쇠도 함께 가져왔어요"라고 말한다 — ' + JSON.stringify(r.doneText.slice(0, 160)));
  await goHome(page); await sleep(600);
  await waitRegCheck(NEW, logIdx0);
  const nsnap = await readDb(page);
  const de = diffRecs(oldSnap.employees, nsnap.employees), dt = diffRecs(oldSnap.transactions, nsnap.transactions);
  ok(de.length === 0, '새 기기: 직원 기록이 예전 기기와 필드까지 같다' + (de.length ? ' — ' + de.slice(0, 5).join(', ') : ''));
  ok(dt.length === 0, '새 기기: 거래 기록(서명·해시 포함)이 예전 기기와 필드까지 같다' + (dt.length ? ' — ' + dt.slice(0, 5).join(', ') : ''));
  ok(JSON.stringify(balances(nsnap.transactions)) === JSON.stringify(balances(oldSnap.transactions)), '새 기기: 잔액이 같다 — ' + JSON.stringify(balances(nsnap.transactions)));
  const mdiff = [...new Set([...Object.keys(oldSnap.meta), ...Object.keys(nsnap.meta)])]
    .filter(k => !META_DEVICE_KEYS.includes(k) && JSON.stringify(oldSnap.meta[k]) !== JSON.stringify(nsnap.meta[k]));
  const unexpectedMeta = mdiff.filter(k => !META_SKIP_RESTORE.includes(k));
  ok(unexpectedMeta.length === 0, '새 기기: 기기 전용이 아닌 meta가 같다(되찾기가 일부러 새로 쓰는 시각 값 제외: ' + META_SKIP_RESTORE.join('·') + ')' + (unexpectedMeta.length ? ' — 다름: ' + unexpectedMeta.map(k => `${k}=${JSON.stringify(oldSnap.meta[k])}→${JSON.stringify(nsnap.meta[k])}`).join(', ').slice(0, 300) : ''));
  console.log('   ℹ️  되찾기로 달라진(허용) meta: ' + JSON.stringify(mdiff));
  ok(nsnap.meta.restaurantId === RID && nsnap.meta.relayStoreName === oldSnap.meta.relayStoreName, '새 기기: meta.restaurantId가 이 가게다');
  ok(!!nsnap.meta.pubKey && nsnap.meta.pubKey === oldPub && nsnap.meta.pubKey !== prevKey, '새 기기: 공개키 = 예전 기기의 공개키(처음 만든 자기 열쇠가 아님)');
  ok(nsnap.meta.setupComplete === true, '새 기기: 1/3 화면에서 되찾아도 setupComplete=true — ' + JSON.stringify(nsnap.meta.setupComplete));
  ok(!!nsnap.meta.relayRegisteredAt, '새 기기: relayRegisteredAt이 이어진다(등록된 기기로 안다)');
  const pills = await pillTxt(page);
  ok(pills.includes('공공기관 명단 받는 중') && !pills.includes('등록이 풀려'), '새 기기 홈: "공공기관 명단 받는 중" — ' + JSON.stringify(pills));
  ok((await page.locator('.server-reg-gone').count()) === 0, '새 기기 홈: "가게 등록이 해제되어 있어요" 배너 없음');
  ok((await homeTxt(page)).includes('31,000'), '새 기기 홈: 홍길동 잔액 31,000원이 보인다');
  const row = rowOf();
  ok(!!row && row.pub === rowBeforeMove.pub && row.deregAt == null, '서버: 등록 행 그대로(같은 공개키, 해제 안 됨)');
  ok(calls('new', '/api/register-key').length === 0, '새 기기: register-key를 보내지 않았다');
  ok(calls('new', '/api/deregister').length === 0 && calls('old', '/api/deregister').length === 0, '아무 기기도 deregister를 보내지 않았다');
  ok(calls('new', '/api/registered').some(e => e.query.includes(encodeURIComponent(RID)) && !e.query.includes(',')), '새 기기: 되찾은 뒤 /api/registered?ids=<가게>로 등록 상태를 확인했다');
  // 소유 증명: [온라인 자동 등록] → 챌린지 → /api/inbox(X-Auth-Token)
  await goSettings(page); await openCard(page, 'enroll-auto');
  const autoTxt = (await page.locator('.app').innerText()).replace(/\s+/g, ' ');
  ok(autoTxt.includes('공공기관 명단 받는 중') && (await page.locator('.server-reg-gone').count()) === 0, '새 기기 설정: 공공기관 명단 받기 카드가 "명단 받는 중"(배너 없음)');
  const ia0 = relay.st.inboxAuthOk.length;
  await page.locator('[data-a="relay-inbox"]').click();
  for (let i = 0; i < 50 && relay.st.inboxAuthOk.length === ia0; i++) await sleep(100);
  ok(relay.st.inboxAuthOk.slice(ia0).includes('new'), '새 기기: 소유 증명(챌린지 → 1회용 토큰)이 서버에서 통과한다 — 서버가 옮긴 기기를 이 가게로 받아들인다');
  await sleep(400);
  if (await page.locator('[data-a="close-modal"]').count()) await page.locator('[data-a="close-modal"]').first().click().catch(() => {});
  ok(relay.st.authFail.filter(x => x.dev === 'new').length === 0, '새 기기: 토큰 검증 실패 0건 — ' + JSON.stringify(relay.st.authFail.filter(x => x.dev === 'new')));
  ok(OLD.prompts === 0 && NEW.prompts === 0, '기본 prompt 창 0회');
  }
});

// ══════════ C. 예전 기기: 전체 초기화 → [옮겼어요] ══════════

await scenario('C', async () => {
  const { page } = OLD;
  const dereg0 = calls('old', '/api/deregister').length, files0 = OLD.files.length;
  const dlg0 = OLD.dialogs.length;
  const rowC = rowOf();
  const r = await tapFullReset(OLD, 'local');
  ok(r.got && r.title === '이 장부를 다른 기기로 옮기셨나요?', '등록된 가게의 전체 초기화는 먼저 "이 장부를 다른 기기로 옮기셨나요?"를 묻는다 — ' + JSON.stringify(r.title));
  ok((r.text || '').includes('암호 건 백업 파일로 되찾기를 마쳤다면'), '선택창: "암호 건 백업 파일로 되찾기를 마쳤다면" — ' + JSON.stringify((r.text || '').slice(0, 80)));
  const wiped = await waitWiped(page);
  ok(wiped, '[옮겼어요] → 확인 두 번 → 이 기기 장부가 지워지고 1/3(설정 처음)으로 돌아간다');
  const firstConfirm = OLD.dialogs.filter(x => x.type === 'confirm').slice(-2)[0];
  ok(!!firstConfirm && firstConfirm.message.includes('서버의 우리 가게 등록과 서버 백업은 그대로 둬요'), '첫 확인창이 "서버 등록·서버 백업은 그대로 둬요"라고 말한다');
  ok(OLD.files.length > files0, '지우기 전 최종 백업 파일이 내려받아졌다');
  ok(OLD.dialogs.filter(x => x.type === 'confirm').slice(-1)[0]?.message.includes('암호 건 최종 백업 파일(장부 + 가게 열쇠)'), '마지막 확인창: "암호 건 최종 백업 파일(장부 + 가게 열쇠)"');
  ok(OLD.dialogs.slice(dlg0).filter(x => x.type === 'confirm').length === 2, '[옮겼어요]의 기본 확인창은 첫 안내 + 최종 확인 하나(2개) — ' + JSON.stringify(OLD.dialogs.slice(dlg0).map(x => x.type + ':' + x.message.slice(0, 16))));
  // J. [옮겼어요]의 최종 백업은 가게 열쇠가 담긴 암호 건 파일이다
  const names = OLD.files.slice(files0).map(f => f.name);
  const fin = OLD.files.slice(files0).find(f => /^밥장부_최종백업_암호건_\d{4}-?\d{2}-?\d{2}\.json$/.test(f.name));
  ok(!!fin, 'J: 최종 백업 파일 이름이 밥장부_최종백업_암호건_<날짜>.json — ' + JSON.stringify(names));
  let fobj = null; try { fobj = JSON.parse(fin && fin.text); } catch (e) {}
  ok(!!fobj && fobj.type === 'prepaid-pass-backup', 'J: 그 파일은 type "prepaid-pass-backup"');
  const inner = fin ? openPassFile(fin.text, PW) : null;
  ok(!!inner && inner.core && inner.core.payload && inner.core.payload.employees.length === 1 && inner.core.payload.transactions.length === 3, 'J: 백업 암호로 Node에서 풀면 장부(직원 1·거래 3)가 들어 있다');
  let derived = '';
  try { derived = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.from(inner.key.pkcs8, 'base64'), format: 'der', type: 'pkcs8' })).export({ type: 'spki', format: 'der' }).toString('base64'); } catch (e) {}
  ok(!!inner && !!inner.key && inner.key.pubKey === rowC.pub && derived === rowC.pub, 'J: 가게 열쇠 쌍이 들어 있고, 공개키(개인키에서 다시 뽑은 값 포함) = 서버에 등록된 공개키');
  finalFileText = fin ? fin.text : '';
  ok(calls('old', '/api/deregister').length === dereg0, '[옮겼어요]: /api/deregister 0회');
  const m = (await readDb(page)).meta;
  ok(!m.restaurantId && !m.pinHash && (await readDb(page)).employees.length === 0, '예전 기기: restaurantId·비밀번호·직원이 지워졌다');
  const row = rowOf();
  ok(!!row && row.deregAt == null && row.pub === rowC.pub, '서버: 등록 행 그대로 활성');
  const idx = relay.st.log.length;
  await reloadUnlock(NEW); await goHome(NEW.page);
  await waitRegCheck(NEW, idx);
  const pills = await pillTxt(NEW.page);
  ok(pills.includes('공공기관 명단 받는 중') && (await NEW.page.locator('.server-reg-gone').count()) === 0, '새 기기(다시 열기): 여전히 "명단 받는 중", 배너 없음 — ' + JSON.stringify(pills));
});

// ══════════ F. [자동 등록 중단] 경고 줄 · 전체 초기화 [취소]·Esc ══════════

await scenario('F', async () => {
  const { page } = NEW;
  const before = await readDb(page); const rowF = rowOf(); const log0 = relay.st.log.length;
  await goSettings(page); await openCard(page, 'enroll-auto');
  // 1.0(I2, §3.7): [자동 등록 중단]은 기본 팝업(window.confirm)이 아니라 앱 안 창 — 진한 버튼은 [취소].
  const d0 = NEW.dialogs.length;
  await page.locator('[data-a="relay-stop"]').click();
  const stopGot = await page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
  const stopTxt = stopGot ? (await page.locator('.choice-modal').innerText()).replace(/\s+/g, ' ') : '';
  ok(stopGot && NEW.dialogs.slice(d0).length === 0 && stopTxt.includes('등록을 풀고 이 기기에서만 쓸까요?') && stopTxt.includes('새 기기로 옮기셨다면 누르지 마세요'), '[자동 등록 중단] 앱 안 창(기본 팝업 없음)에 "이 가게를 새 기기로 옮기셨다면 누르지 마세요" 줄이 있다 — ' + JSON.stringify(stopTxt.slice(0, 160)));
  if (stopGot) { await page.locator('.choice-modal .btn-primary').click(); await sleep(400); }
  const btnSub = (await page.locator('[data-a="relay-stop"]').innerText()).replace(/\s+/g, ' ');
  ok(btnSub.includes('새 기기로 옮긴 가게는 누르지 마세요'), '[자동 등록 중단] 버튼 설명에도 같은 경고 — ' + JSON.stringify(btnSub));
  // L3: 설정 맨 위 줄의 [방식 바꾸기]는 없어졌다 — 같은 창(relayStop 그대로)은 카드의 빨간 [자동 등록 중단]이 연다. [취소]면 아무것도 보내지 않는다.
  await page.locator('[data-a="relay-stop"]').click();
  const msGot = await page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
  const msTxt = msGot ? (await page.locator('.choice-modal').innerText()).replace(/\s+/g, ' ') : '';
  ok(msGot && msTxt.includes('등록을 풀고 이 기기에서만 쓸까요?') && msTxt.includes('새 기기로 옮기셨다면 누르지 마세요'), 'L3 카드의 [자동 등록 중단] 앱 안 창 — ' + JSON.stringify(msTxt.slice(0, 120)));
  if (msGot) { await page.locator('.choice-modal .btn-primary').click(); await sleep(400); }
  ok(relay.st.log.slice(log0).filter(e => e.dev === 'new' && (e.path === '/api/deregister' || e.path === '/api/challenge')).length === 0, '[취소]면 아무것도 보내지 않는다(챌린지·해제 0회)');
  // 전체 초기화 → [취소]. (선택창이 없는 수정 전 앱이면 이어지는 '모든 장부' 확인창을 [취소]해 새 기기를 지우지 않는다)
  NEW.dismissRe = /모든 장부/;
  const rc = await tapFullReset(NEW, 'cancel');
  ok(rc.got && rc.title === '이 장부를 다른 기기로 옮기셨나요?', '전체 초기화 선택창이 뜬다');
  ok((await page.locator('.choice-modal').count()) === 0, '[취소]: 선택창이 닫힌다');
  const btns = await page.$$eval('.choice-modal .btn-primary', b => b.length).catch(() => 0);
  ok(btns === 0, '[취소] 뒤 남은 진한 버튼 없음');
  // Esc
  const re = await tapFullReset(NEW, 'esc');
  NEW.dismissRe = null;
  ok(re.got && (await page.locator('.choice-modal').count()) === 0, 'Esc: 선택창이 닫힌다');
  await sleep(500);
  const after = await readDb(page);
  ok(diffRecs(before.employees, after.employees).length === 0 && diffRecs(before.transactions, after.transactions).length === 0 && after.meta.restaurantId === RID && !!after.meta.pinHash, '[취소]·Esc: 장부·등록·비밀번호 그대로');
  ok(relay.st.log.slice(log0).filter(e => e.dev === 'new' && (e.path === '/api/deregister' || e.path === '/api/challenge')).length === 0 && JSON.stringify(rowOf()) === JSON.stringify(rowF), '[취소]·Esc: 서버에 아무것도 보내지 않았고 행 그대로');
  ok(!NEW.dialogs.slice(d0).some(x => /모든 장부/.test(x.message)),   // I2: [자동 등록 중단]이 앱 안 창이 되어 그 앞 기본 팝업이 없다
     '[취소]·Esc 뒤에는 지우기 확인창이 이어서 뜨지 않는다');
  await goHome(page);
});

// ══════════ E. 확인 실패를 '풀림'으로 읽지 않는다 ══════════

await scenario('E', async () => {
  const { page } = NEW;
  // 일부러 "[]"(=풀림으로 잘못 읽힐 수 있는 본문)을 싣는다 — 상태 코드·형식을 보지 않는 구현은 여기서 배너를 띄운다.
  const variants = [
    { label: '500 + 본문 []', fn: r => r.fulfill({ status: 500, contentType: 'application/json', headers: cors, body: '[]' }) },
    { label: '429 + 본문 []', fn: r => r.fulfill({ status: 429, contentType: 'application/json', headers: cors, body: '[]' }) },
    { label: '200 + 배열 아님', fn: r => r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{"ids":[]}' }) },
    { label: '200 + JSON 아님', fn: r => r.fulfill({ status: 200, contentType: 'text/plain', headers: cors, body: 'oops' }) },
    { label: '요청 끊김', fn: r => r.abort('failed') }
  ];
  for (const v of variants) {
    NEW.overrideRegHits = 0; NEW._lastOverrideSeen = 0;
    NEW.override = async (route, p) => { if (p !== '/api/registered') return false; NEW.overrideRegHits++; await v.fn(route); return true; };
    await reloadUnlock(NEW); await goHome(page);
    const hit = await waitRegCheck(NEW, relay.st.log.length);
    const pills = await pillTxt(page);
    ok(hit && (await page.locator('.server-reg-gone').count()) === 0 && pills.includes('공공기관 명단 받는 중') && !pills.includes('등록이 풀려'),
      `${v.label}: 확인 요청은 나갔고(${hit}) 배너 없음·알약 "명단 받는 중" — ${JSON.stringify(pills)}`);
  }
  // 대조군: 같은 길에서 200 + [] 이면 배너가 뜬다(위 단언들이 공허하지 않음)
  NEW.overrideRegHits = 0; NEW._lastOverrideSeen = 0;
  NEW.override = async (route, p) => { if (p !== '/api/registered') return false; NEW.overrideRegHits++; await route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '[]' }); return true; };
  await reloadUnlock(NEW); await goHome(page);
  await waitRegCheck(NEW, relay.st.log.length);
  ok((await page.locator('.server-reg-gone').count()) === 1, '대조군 200 + [](내 가게 없음): 같은 길에서는 배너가 뜬다');
  NEW.override = null;
  // relayRegisteredAt 없는 가게(등록을 보낸 적 없는 기기)는 묻지 않는다
  const m = (await readDb(page)).meta; const keepAt = m.relayRegisteredAt;
  await putMeta(page, { relayRegisteredAt: null });
  const i0 = relay.st.log.length;
  // 1.0: 지나가는 순간의 새 명단 확인은 하루 한 번이라, 같은 날 다시 연 뒤 설정에 들어가(보러 들어간 순간 — 바로 묻는다) 서버와 이야기하게 한다.
  await reloadUnlock(NEW); await goHome(page); await goSettings(page); await sleep(2500);
  const regCalls = relay.st.log.slice(i0).filter(e => e.dev === 'new' && e.path === '/api/registered');
  const inboxCalls = relay.st.log.slice(i0).filter(e => e.dev === 'new' && e.path === '/api/inbox-count');
  ok(inboxCalls.length >= 1 && regCalls.length === 0, `relayRegisteredAt이 없으면 /api/registered를 묻지 않는다(inbox-count ${inboxCalls.length}회는 나감, registered ${regCalls.length}회)`);
  ok((await page.locator('.server-reg-gone').count()) === 0, 'relayRegisteredAt이 없으면 배너도 없다');
  await putMeta(page, { relayRegisteredAt: keepAt });
  // 직접 입력(등록 안 함) 가게: 어디서도 묻지 않는다
  const dd = await newDevice('direct');
  await dd.page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await toManualEntry(dd.page);
  await localSetupName(dd.page, '데모분식'); await sleep(1500);   // LF-1: 기기에서만 시작한 가게(서버에 등록한 적 없음)
  await reloadUnlock(dd); await sleep(1500);
  ok(calls('direct', '/api/registered').length === 0 && (await dd.page.locator('.server-reg-gone').count()) === 0, '기기에서만 시작한 가게(등록 안 함): /api/registered 0회, 배너 없음');
  await dd.ctx.close();
  await reloadUnlock(NEW); await goHome(page);
});

// ══════════ D. 실수 길: 예전 기기 [아니요] → 새 기기 '등록이 해제되어 있어요' → [다시 등록하기] ══════════

await scenario('D', async () => {
  // 예전 기기에 같은 파일을 다시 되찾아 '같은 열쇠를 가진 두 번째 기기'로 만든다(현장의 예전 태블릿).
  await OLD.page.reload({ waitUntil: 'load' });
  await toManualEntry(OLD.page);
  await restoreFromFile(OLD, passFileText, 'link');
  const om = (await readDb(OLD.page)).meta;
  ok(om.restaurantId === RID && om.pubKey === oldPub, '예전 기기: 같은 파일로 다시 되찾아 같은 가게·같은 열쇠');
  const pubD = rowOf().pub; const deregIdx = relay.st.log.length;
  const r = await tapFullReset(OLD, 'dereg');
  ok(r.got, '예전 기기: 선택창에서 [아니요]');
  const wiped = await waitWiped(OLD.page);
  ok(wiped && relay.st.log.slice(deregIdx).filter(e => e.dev === 'old' && e.path === '/api/deregister' && e.status === 200).length === 1, '[아니요]: /api/deregister 1회(소유 증명 통과) 후 지워진다');
  ok(rowOf().deregAt != null, '서버: 등록 행이 해제(휴지통)됐다 — 새 기기도 같은 열쇠라 함께 풀린 상태');
  // 새 기기: 다시 열면 알아챈다. (M) 이때 새 명단 개수가 0보다 크게 남아 있어도 진한 버튼은 [다시 등록하기] 하나여야 한다.
  NEW.inboxHits = 0;
  NEW.override = async (route, p) => { if (p !== '/api/inbox-count') return false; NEW.inboxHits++; await route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{"count":3}' }); return true; };
  const idx = relay.st.log.length;
  await reloadUnlock(NEW); await goHome(NEW.page);
  await waitRegCheck(NEW, idx);
  const page = NEW.page;

  const ban = page.locator('.server-reg-gone');
  ok((await ban.count()) === 1 && (await ban.innerText()).includes('가게 등록이 해제되어 있어요'), '새 기기 홈: "가게 등록이 해제되어 있어요" 배너');
  const bprim = await page.$$eval('.server-reg-gone .btn-primary', b => b.map(x => x.dataset.a + ':' + x.innerText.trim()));
  ok(bprim.length === 1 && bprim[0] === 'relay-reregister:다시 등록하기', '배너의 진한 버튼은 [다시 등록하기] 하나 — ' + JSON.stringify(bprim));
  const pills = await pillTxt(page);
  ok(pills.includes('공공기관 명단 받기: 등록이 해제되어 있어요') && !pills.includes('공공기관 명단 받는 중'), '알약: "공공기관 명단 받기: 등록이 해제되어 있어요" — ' + JSON.stringify(pills));
  await goSettings(page);
  const kick = (await page.locator('.fold-head[data-card="enroll-auto"]').innerText()).replace(/\s+/g, ' ');
  ok(kick.includes('등록이 해제되어 있어요'), '설정: 접힌 공공기관 명단 받기 카드 요약에 "등록이 해제되어 있어요" — ' + JSON.stringify(kick.slice(0, 120)));
  await openCard(page, 'enroll-auto');
  ok((await page.locator('.server-reg-gone').count()) === 1 && (await page.locator('.server-reg-gone [data-a="relay-reregister"]').count()) === 1, '설정: 공공기관 명단 받기 카드에도 같은 배너·[다시 등록하기]');
  { await sleep(1500); const inboxAsked = NEW.inboxHits > 0; const tlog = await page.evaluate(() => window.__toastLog || []);
    ok(inboxAsked && !tlog.some(t => /명단 신청이/.test(t)), 'N-1 등록이 풀린 가게는 설정에 들어가 새 명단(3건)을 확인해도(확인 ' + NEW.inboxHits + '번) "📩 … 명단 신청이 N건 와 있어요" 토스트를 띄우지 않는다 — ' + JSON.stringify(tlog)); }
  ok((await page.locator('.server-reg-gone').innerText()).replace(/\s+/g, ' ').includes('이렇게 될 수 있어요.'), '배너 문장이 "이렇게 될 수 있어요."로 끝난다');
  const cardPrim = await page.evaluate(() => { const h = document.querySelector('.fold-head[data-card="enroll-auto"]'); const c = h && h.closest('.settings-card'); return c ? [...c.querySelectorAll('.btn-primary')].map(b => b.dataset.a) : null; });
  const stale = await page.evaluate(() => (document.querySelector('[data-a="relay-inbox"]') || {}).innerText || '');
  SC = 'M';
  ok(Array.isArray(cardPrim) && cardPrim.length === 1 && cardPrim[0] === 'relay-reregister', '등록이 풀린 카드: 새 명단 개수(3)가 남아 있어도 진한 버튼은 [다시 등록하기] 하나 — ' + JSON.stringify(cardPrim) + ' / 수신함 버튼: ' + JSON.stringify(stale.replace(/\s+/g, ' ').slice(0, 40)));
  ok(await page.evaluate(() => (document.querySelector('[data-a="relay-inbox"]') || {}).className || '').then(c => !/btn-primary/.test(c)), '[새 명단 확인하기]는 진하지 않다');
  SC = 'D';
  // 1.0(I4, F-1): 풀림을 알아챈 기기는 같은 날 다시 열어도, 그때 등록 상태를 묻지 못해도(500) '등록이 해제되어 있어요'로 말한다(마지막으로 들은 답).
  NEW.override = async (route, p) => { if (p === '/api/registered') { await route.fulfill({ status: 500, contentType: 'application/json', headers: cors, body: '{"error":"internal"}' }); return true; } if (p !== '/api/inbox-count') return false; await route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{"count":3}' }); return true; };
  await reloadUnlock(NEW); await goHome(page); await sleep(1500);
  const pillsR = await pillTxt(page);
  ok((await page.locator('.server-reg-gone').count()) === 1 && pillsR.includes('공공기관 명단 받기: 등록이 해제되어 있어요') && !pillsR.includes('📩'), 'F-1 같은 날 다시 열고 확인이 실패해도 배너·알약이 "등록이 해제되어 있어요"(📩 칩 없음) — ' + JSON.stringify(pillsR));
  const cacheR = (await readDb(page)).meta.inboxCountCache;
  ok(!!cacheR && cacheR.gone === true && cacheR.rid === RID, 'F-1 마지막으로 들은 풀림은 inboxCountCache 안({gone:true,rid})에 남는다(새 meta 키 없음) — ' + JSON.stringify(cacheR));
  NEW.override = null;
  const rk0 = calls('new', '/api/register-key').length;
  await goHome(page);
  await page.locator('.server-reg-gone [data-a="relay-reregister"]').click();
  await page.waitForFunction(() => !document.querySelector('.server-reg-gone'), null, { timeout: 15000 }).catch(() => {});
  await sleep(800);
  const rk = calls('new', '/api/register-key').slice(rk0);
  ok(rk.length === 1 && rk[0].status === 200 && !!rk[0].body.auth_token && rk[0].body.public_key === oldPub, '[다시 등록하기]: register-key 1회 — 같은 공개키 + 소유 증명 토큰, 200');
  ok(relay.st.reactivations.some(x => x.dev === 'new' && x.withToken), '서버: 해제된 행을 같은 열쇠 + 유효한 토큰으로 되살렸다(reactivated)');
  const row = rowOf();
  ok(!!row && row.deregAt == null && row.pub === pubD && row.pub === oldPub, '서버: 등록 행이 다시 활성이고 공개키가 그대로');
  ok((await page.locator('.server-reg-gone').count()) === 0, '새 기기 홈: 배너가 사라졌다');
  { const c2 = (await readDb(page)).meta.inboxCountCache; ok(!c2 || !c2.gone, 'F-1 다시 등록하면 남겨 둔 풀림 표시도 지운다 — ' + JSON.stringify(c2)); }
  const pills2 = await pillTxt(page);
  ok(pills2.includes('공공기관 명단 받는 중') && !pills2.includes('등록이 풀려'), '알약이 "공공기관 명단 받는 중"으로 돌아왔다 — ' + JSON.stringify(pills2));
});

// ══════════ G. 예전 기기 오프라인 전체 초기화 → [아니요] → 오프라인 경고 확인 ══════════

await scenario('G', async () => {
  await OLD.page.reload({ waitUntil: 'load' });
  await toManualEntry(OLD.page);
  await restoreFromFile(OLD, passFileText, 'link');
  ok((await readDb(OLD.page)).meta.restaurantId === RID, '예전 기기: 다시 같은 가게로 되찾았다');
  const rowG = rowOf(); const dereg0 = relay.st.log.filter(e => e.path === '/api/deregister').length; const d0 = OLD.dialogs.length;
  await OLD.ctx.setOffline(true);
  const r = await tapFullReset(OLD, 'dereg');
  ok(r.got && r.title === '이 장부를 다른 기기로 옮기셨나요?', '오프라인에서도 먼저 선택창이 뜬다');
  const wiped = await waitWiped(OLD.page);
  const offDlg = OLD.dialogs.slice(d0).find(x => x.type === 'confirm' && /인터넷이 연결되어 있지 않아/.test(x.message));
  ok(!!offDlg, '[아니요] + 오프라인: 예전 오프라인 경고 확인창이 뜬다');
  ok(wiped && (await readDb(OLD.page)).employees.length === 0 && !(await readDb(OLD.page)).meta.restaurantId, '경고를 받아들이면 이 기기만 지워진다');
  await OLD.ctx.setOffline(false);
  ok(relay.st.log.filter(e => e.path === '/api/deregister').length === dereg0, '오프라인 초기화: /api/deregister 0회');
  ok(JSON.stringify(rowOf()) === JSON.stringify(rowG) && rowOf().deregAt == null, '서버: 등록 행 그대로 활성');
});

// ══════════ 전체 ══════════
// ══════════ J. 최종 백업 파일로 새 기기 되찾기 → 서버가 소유 증명을 받아 준다 ══════════
await scenario('J', async () => {
  ok(!!finalFileText, '시나리오 C에서 최종 백업 파일을 받았다');
  if (!finalFileText) return;
  const d = await newDevice('final');
  await d.page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await toManualEntry(d.page);
  await restoreFromFile(d, finalFileText, 'link');
  await assertMovedDevice(d, '최종 백업으로 되찾은 기기');
  await d.ctx.close();
});

// ══════════ H. 가게 [변경] 실패 중 확인이 겹쳐도 예전 가게를 '풀림'으로 남기지 않는다 ══════════
await scenario('H', async () => {
  const rH = makeRelay();
  // 503 실패에 대한 앱의 정상적인 오류 기록(register-key·relay pick store register)만 허용한다.
  const d = await newDevice('H', { relay: rH, clock: true, allowConsole: [/^register-key: /, /^relay pick store register/] });
  const { page } = d;
  await setupWithSearch(d);
  ok(!!rH.st.reg.get(RID) && rH.st.reg.get(RID).deregAt == null, '등록된 기기(이 시나리오 전용 중계 목)');
  let regFail = false;
  d.override = async (route, p) => { if (p !== '/api/registered' || !regFail) return false; await route.fulfill({ status: 500, contentType: 'application/json', headers: cors, body: '{"error":"x"}' }); return true; };
  // 11분이 지나는 동안 확인이 실패(와이파이 불안정) — 10분 창이 끝난 상태를 만든다
  regFail = true;
  await page.clock.fastForward('11:00'); await sleep(800);
  if (await page.locator('.cust-screen, .pin-screen').count()) await unlock(page);
  regFail = false;
  await goSettings(page); await openCard(page, 'enroll-auto');
  await page.click('[data-a="relay-find-store"]'); await page.waitForSelector('#storeName');
  await page.fill('#storeName', SHOP); await searchNameOnly(page, 'modal');
  await page.waitForSelector(`[data-a="relay-pick-store"][data-id="${RID_FREE}"]`);
  rH.st.registerHook = b => (String(b.restaurant_id) === RID_FREE ? { delay: 2500, status: 503, body: { error: 'register_failed' } } : null);
  const i0 = rH.st.log.length;
  await page.click(`[data-a="relay-pick-store"][data-id="${RID_FREE}"]`);
  await sleep(700);
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); });
  await sleep(4500);
  const during = rH.st.log.slice(i0).map(e => e.method + ' ' + e.path + (e.path === '/api/registered' ? e.query : '')).join(' · ');
  ok(rH.st.log.slice(i0).some(e => e.path === '/api/register-key' && e.status === 503), '[변경]: 새 가게 등록이 늦게 실패(503)했다 — ' + during.slice(0, 200));
  ok(!rH.st.log.slice(i0).some(e => e.path === '/api/registered' && e.query.includes(encodeURIComponent(RID_FREE)) && !e.query.includes(',')), '등록을 보내는 동안에는 바뀐 가게로 등록 상태를 묻지 않는다');
  ok((await readDb(page)).meta.restaurantId === RID, '실패 뒤 예전 가게로 되돌아갔다');
  await goHome(page); await sleep(500);
  let pills = await pillTxt(page);
  ok((await page.locator('.server-reg-gone').count()) === 0 && pills.includes('공공기관 명단 받는 중') && !pills.includes('등록이 풀려'), '되돌린 뒤 홈: 배너 없음, "공공기관 명단 받는 중" — ' + JSON.stringify(pills));
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await sleep(1500);
  pills = await pillTxt(page);
  ok((await page.locator('.server-reg-gone').count()) === 0 && pills.includes('공공기관 명단 받는 중'), '한 번 더 online 이벤트 뒤에도 그대로');
  rH.st.registerHook = null; d.override = null;
  await d.ctx.close();
});

// ══════════ H2. 등록이 풀린 가게가 [다른 가게 고르기]로 바꾸다 실패해도 '풀림' 표시를 지우지 않는다 (1.0 I4b, I4 적대 검증 F-B) ══════════
//   되돌림이 serverRegReset()으로 저장된 풀림(inboxCountCache.{gone,rid})까지 지워, 그날 다시 "명단 받는 중"으로 보였다.
//   되돌린 뒤 등록 상태를 다시 물어도 답을 못 받게(500) 막아 둔다 — 남는 표시는 오직 저장해 둔 서버의 답이어야 한다.
await scenario('H2', async () => {
  const rG = makeRelay();
  const d = await newDevice('H2', { relay: rG, clock: true, allowConsole: [/^register-key: /, /^relay pick store register/] });
  const { page } = d;
  await setupWithSearch(d);
  ok(!!rG.st.reg.get(RID) && rG.st.reg.get(RID).deregAt == null, 'H2 준비: 등록된 기기(이 시나리오 전용 중계 목)');
  rG.st.reg.get(RID).deregAt = Date.now();   // 다른 기기(같은 열쇠)가 등록을 풀었다
  await reloadUnlock(d); await goHome(page);
  { const t0 = Date.now(); while (Date.now() - t0 < 10000 && !(await page.locator('.server-reg-gone').count())) await sleep(150); }
  const c0 = (await readDb(page)).meta.inboxCountCache;
  ok((await page.locator('.server-reg-gone').count()) === 1 && !!c0 && c0.gone === true && c0.rid === RID, 'H2 준비: 다시 열면 풀림을 알아채고 저장한다 — ' + JSON.stringify(c0));
  let regFail = true;
  d.override = async (route, p) => { if (p !== '/api/registered' || !regFail) return false; await route.fulfill({ status: 500, contentType: 'application/json', headers: cors, body: '{"error":"x"}' }); return true; };
  await goSettings(page); await openCard(page, 'enroll-auto');
  await page.locator('.settings-card:has(.fold-head[data-card="enroll-auto"]) [data-a="relay-find-store"]').first().click(); await page.waitForSelector('#storeName');
  await page.fill('#storeName', SHOP); await searchNameOnly(page, 'modal');
  await page.waitForSelector(`[data-a="relay-pick-store"][data-id="${RID_FREE}"]`);
  rG.st.registerHook = b => (String(b.restaurant_id) === RID_FREE ? { delay: 1500, status: 503, body: { error: 'register_failed' } } : null);
  const i0 = rG.st.log.length;
  await page.click(`[data-a="relay-pick-store"][data-id="${RID_FREE}"]`);
  await sleep(3500);
  ok(rG.st.log.slice(i0).some(e => e.path === '/api/register-key' && e.status === 503) && (await readDb(page)).meta.restaurantId === RID, 'H2 다른 가게 등록이 실패(503)해 예전 가게로 되돌아갔다');
  const c1 = (await readDb(page)).meta.inboxCountCache;
  ok(!!c1 && c1.gone === true && c1.rid === RID, 'F-B 되돌린 뒤에도 저장해 둔 풀림({gone:true,rid})이 남는다 — ' + JSON.stringify(c1));
  await goHome(page); await sleep(400);
  const pills = await pillTxt(page);
  ok((await page.locator('.server-reg-gone').count()) === 1 && pills.includes('공공기관 명단 받기: 등록이 해제되어 있어요') && !pills.includes('공공기관 명단 받는 중'), 'F-B 되돌린 뒤 홈: 배너·알약 "등록이 해제되어 있어요"(명단 받는 중 아님) — ' + JSON.stringify(pills));
  // 같은 날 잠금을 다시 풀어도(확인은 계속 실패) 그대로
  await page.clock.fastForward('02:00'); await sleep(400);
  if (await page.locator('.cust-screen, .pin-screen').count()) await unlock(page);
  await goHome(page); await sleep(800);
  const pills2 = await pillTxt(page);
  ok((await page.locator('.server-reg-gone').count()) === 1 && pills2.includes('공공기관 명단 받기: 등록이 해제되어 있어요'), 'F-B 잠금을 다시 풀어도 "등록이 해제되어 있어요" — ' + JSON.stringify(pills2));
  // 되살리면 이 표시는 지워진다(다시 등록하기 — 같은 열쇠 + 소유 증명)
  regFail = false; rG.st.registerHook = null;
  await page.locator('.server-reg-gone [data-a="relay-reregister"]').click();
  await page.waitForFunction(() => !document.querySelector('.server-reg-gone'), null, { timeout: 15000 }).catch(() => {});
  await sleep(600);
  const c2 = (await readDb(page)).meta.inboxCountCache;
  ok((await page.locator('.server-reg-gone').count()) === 0 && (!c2 || !c2.gone), 'H2 [다시 등록하기] 뒤에는 풀림 표시가 지워진다 — ' + JSON.stringify(c2));
  d.override = null;
  await d.ctx.close();
});

// ══════════ I. 백업 암호가 없는 기기는 [옮겼어요]로 지우지 않는다 ══════════
await scenario('I', async () => {
  const rI = makeRelay();
  const d = await newDevice('I', { relay: rI });
  const { page } = d;
  await setupWithSearch(d);
  await addEmployee(page);
  const before = await readDb(page);
  ok(before.meta.restaurantId === RID && before.employees.length === 1 && !before.meta.backupPassKeep, '등록됨·직원 1명·백업 암호를 정한 적 없음');
  const d0 = d.dialogs.length, f0 = d.files.length, l0 = rI.st.log.length;
  const r = await tapFullReset(d, 'local');
  ok(r.got, '전체 초기화 선택창에서 [옮겼어요]');
  const t = await page.waitForFunction(() => /먼저 암호 건 백업 파일을 만들어 주세요/.test((document.querySelector('#choiceTitle') || {}).innerText || ''), null, { timeout: 8000 }).then(() => true, () => false);
  ok(t, '"먼저 암호 건 백업 파일을 만들어 주세요" 창이 뜬다');
  if (t) await pick(page, 'ok');
  await sleep(800);
  const after = await readDb(page);
  ok(diffRecs(before.employees, after.employees).length === 0 && diffRecs(before.transactions, after.transactions).length === 0, '창을 닫은 뒤 장부 그대로');
  ok(after.meta.restaurantId === RID && !!after.meta.pinHash && (await page.locator('#setupLocalName, [data-a="setup-welcome-start"]').count()) === 0, 'restaurantId·비밀번호 그대로, 설정 처음으로 가지 않았다');
  ok(rI.st.log.slice(l0).filter(e => e.path === '/api/deregister' || e.path === '/api/challenge').length === 0, '서버 호출 없음(deregister·challenge 0회)');
  ok(d.files.length === f0, '내려받은 파일 0개 — ' + d.files.slice(f0).map(f => f.name).join(','));
  ok(!d.dialogs.slice(d0).some(x => x.type === 'confirm'), '지우기 확인창(기본 confirm) 0회 — ' + JSON.stringify(d.dialogs.slice(d0).map(x => x.message.slice(0, 20))));
  await d.ctx.close();
});

// ══════════ K. 확인 화면의 진한 [백업 파일로 되찾기]에서 시작한 되찾기 ══════════
await scenario('K', async () => {
  const d = await newDevice('K');
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"]'); await page.click('[data-a="setup-welcome-start"]'); await chooseRegMode(page);
  await page.fill('#setupStoreName', SHOP); await searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]'); await page.waitForSelector('#setupRestoreSlot .setup-restore-callout', { timeout: 8000 }).catch(() => {});
  await page.locator('[data-a="setup-store-pick"]').first().click();
  await page.waitForSelector('.setup-selected');
  ok((await page.locator('.setup .btn-primary[data-a="welcome-restore"]').count()) === 1, '확인 화면에 진한 [백업 파일로 되찾기]');
  await restoreFromFile(d, passFileText, 'confirm');
  const nsnap = await readDb(page);
  ok(diffRecs(oldSnap.employees, nsnap.employees).length === 0 && diffRecs(oldSnap.transactions, nsnap.transactions).length === 0, '장부가 예전 기기와 같다');
  await assertMovedDevice(d, '확인 화면에서 되찾은 기기');
  await d.ctx.close();
});

// ══════════ L. 360×640 폰: 이미 등록된 가게 확인 화면이 한 화면에 들어온다 ══════════
await scenario('L', async () => {
  const d = await newDevice('L', { viewport: { width: 360, height: 640 } });
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"]'); await page.click('[data-a="setup-welcome-start"]'); await chooseRegMode(page);
  await page.fill('#setupStoreName', SHOP); await searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]'); await page.waitForSelector('#setupRestoreSlot .setup-restore-callout', { timeout: 8000 }).catch(() => {});
  await page.locator('[data-a="setup-store-pick"]').first().click();
  await page.waitForSelector('.setup-selected'); await sleep(500);
  const m = await page.evaluate(() => {
    const r = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) }; };
    return { ih: innerHeight, iw: innerWidth, sw: document.documentElement.scrollWidth, sy: scrollY,
      restore: r('.setup .btn-primary[data-a="welcome-restore"]'), again: r('[data-a="setup-store-again"]'), link: r('button.link-btn[data-a="setup-next"]'),
      prim: [...document.querySelectorAll('.btn-primary')].filter(e => e.getClientRects().length > 0).length };
  });
  const inside = b => !!b && b.top >= 0 && b.bottom <= m.ih && b.left >= 0 && b.right <= m.iw;
  ok(inside(m.restore), '진한 [백업 파일로 되찾기]가 첫 화면 안 — ' + JSON.stringify({ b: m.restore, ih: m.ih, sy: m.sy }));
  ok(inside(m.again), '[다시 고르기]가 첫 화면 안 — ' + JSON.stringify(m.again));
  ok(inside(m.link), '"백업 파일이 없어요 — 새로 등록해 볼게요"가 첫 화면 안 — ' + JSON.stringify(m.link));
  ok(m.sy === 0, '스크롤하지 않은 상태에서 잰 값 — scrollY ' + m.sy);
  ok(m.sw <= m.iw, '가로 넘침 없음 — ' + JSON.stringify({ sw: m.sw, iw: m.iw }));
  ok(m.prim === 1, '진한 버튼은 하나 — ' + m.prim);
  await d.ctx.close();
});

SC = '전체';
for (const d of allDevices) {
  ok(d.errors.length === 0, `${d.name}: 페이지 예외 없음` + (d.errors[0] ? ' — ' + d.errors.slice(0, 2).join(' / ') : ''));
  ok(d.prompts === 0, `${d.name}: 기본 prompt 0회`);
  ok(d.leaks.length === 0, `${d.name}: 목 밖 호스트로 나간 요청 0건` + (d.leaks[0] ? ' — ' + d.leaks.slice(0, 3).join(', ') : ''));
}
const allCons = allDevices.flatMap(d => d.consoleErrors.map(m => d.name + ': ' + m));
ok(allCons.length === 0, '예상 밖 console.error 0건' + (allCons.length ? ' — ' + allCons.slice(0, 4).join(' / ') : ''));
ok(relay.st.unexpected.length === 0, '목이 모르는 /api 경로 0건' + (relay.st.unexpected[0] ? ' — ' + relay.st.unexpected.slice(0, 4).join(', ') : ''));

for (const d of allDevices) await d.ctx.close().catch(() => {});
await browser.close();
srv.close();
if (fails.length) { console.log('\n실패 목록:'); fails.forEach(f => console.log('  - ' + f)); }
console.log(`\n${fail ? 'FAIL' : 'PASS'} ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
