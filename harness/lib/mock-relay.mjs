// 계약을 강제하는 메모리 중계 목 — 1.0 하니스(server-gone·mode·terms·inbox-check)가 함께 쓴다.
//   본은 harness/migrate.e2e.mjs의 makeRelay()(beta.63)이다. 그 파일은 고치지 않고 여기로 복사해 넓혔다.
//   지키는 실서버 계약(server/src/worker.js·PROTOCOL.md):
//     · 챌린지 토큰은 1회용이고 발급 당시 공개키에 묶인다(S-6). 해제(휴지통) 행도 챌린지는 받는다.
//     · /api/registered 는 그 목에서 등록에 성공한(활성) 가게만 돌려준다 — 늘 []를 주던 목이 beta.63에서 '풀림' 오판을 냈다.
//     · 같은 열쇠 되살리기는 토큰이 필요하다(호환 경로 꺼짐).
//   1.0에서 넓힌 것(계약서 v1.0-contract.md §4.2·§12-5):
//     · mode 'ended'      — 종료판 워커: OPTIONS → 204 + 정해진 CORS 머리글, 그 밖 모든 /api/* → 410 + CORS + no-store +
//                           본문 {"error":"service_ended","ended_at":"YYYY-MM-DD"} (그 밖의 필드 없음).
//     · mode 'ended-bad'  — 410이지만 본문이 다르다({"error":"gone"}) — 앱은 종료로 보면 안 된다(§4.2 해석).
//     · mode 'abort'      — 이름 풀기 실패(route.abort('namenotresolved')) — 서버가 사라진 날.
//     · mode 'hang'       — 답하지 않는다(st.hangMs 뒤 끊음) — 앱의 시한 훅(__relayTimeoutMs)을 짧게 두고 쓴다.
//     · mode '404nocors'  — CORS 머리글 없는 404 — 브라우저가 상태를 숨겨 앱에는 '연결 실패'(TypeError)로만 보인다.
//                           ⚠️ Playwright의 route.fulfill은 CORS 검사를 거치지 않는다(2026-12-12 확인: 머리글 없는 404를 fulfill하면
//                           페이지가 status 404를 그대로 읽는다). 그래서 브라우저가 실제로 보는 모습(연결 실패)을 route.abort('failed')로 만든다.
//     · /api/inbox-count  — st.inboxCount 건수, st.inboxRegisteredField=true면 답에 registered:true|false를 덧붙인다(§12-5 (d)).
//   1.0(I4, I2 적대 검증 N-2)에서 실서버(worker.js)에 맞춘 것:
//     · /api/inbox-count는 등록 여부와 무관하게 센다 — 실서버 store.inboxCount는 deposit_summary의 PENDING만 보고, /api/deregister는 대기 명단을 지우지 않는다.
//       그래서 해제(휴지통) 행이어도 건수를 준다(목이 모르는 가게 번호는 0).
//     · 해제 행의 서버 백업(머리 /api/ledger-backup·조각 /api/ledger-backup/seg)은 소유 증명 뒤 409 {"error":"deregistered"} — 실서버는 휴지통 가게의 새 백업을 받지 않는다.
//     · 해제 행의 /api/contact는 404 {"error":"not_found"} — 실서버와 같다.
//   모든 요청은 st.log에 남는다({dev, method, path, query, body, status, mode, at}). 목이 모르는 경로는 st.unexpected.
import crypto from 'node:crypto';

export const CORS = { 'Access-Control-Allow-Origin': '*' };
export const ENDED_PREFLIGHT_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Auth-Token, X-Agency-Token',
  'Access-Control-Max-Age': '86400'
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function makeRelay(opts = {}) {
  const st = {
    mode: opts.mode || 'normal',
    endedAt: opts.endedAt === null ? '' : (opts.endedAt || '2027-03-01'), // null = 본문에 ended_at을 싣지 않는 종료판(서버 보완 — ENDED_AT이 없을 때)
    hangMs: opts.hangMs || 6000,
    rows: opts.rows || [],
    inboxCount: 0,
    inboxRegisteredField: false,
    reg: new Map(),          // rid → { pub, name, district, deregAt }
    tokens: new Map(),       // token → { rid, pk }
    head: new Map(), segs: new Map(),
    log: [], unexpected: [], authFail: [], inboxAuthOk: [], reactivations: [],
    registerHook: null
  };
  const GEN_RE = /^[A-Za-z0-9_-]{8,40}$/;
  const segsOf = rid => { if (!st.segs.has(rid)) st.segs.set(rid, new Map()); return st.segs.get(rid); };
  const consume = (rid, tok) => {
    if (!tok || !st.tokens.has(tok)) return false;
    const t = st.tokens.get(tok); st.tokens.delete(tok);
    const row = st.reg.get(rid);
    return t.rid === rid && !!row && row.pub === t.pk;
  };
  const isActive = rid => { const r = st.reg.get(rid); return !!r && r.deregAt == null; };

  async function handle(route, dev) {
    const req = route.request(); const u = new URL(req.url()); const p = u.pathname; const method = req.method();
    let b = {}; try { b = JSON.parse(req.postData() || '{}'); } catch (e) { b = {}; }
    const entry = { dev, method, path: p, query: u.search, body: b, status: 0, mode: st.mode, at: Date.now() };
    st.log.push(entry);
    const reply = (status, obj, extra) => { entry.status = status; return route.fulfill({ status, contentType: 'application/json', headers: { ...CORS, ...(extra || {}) }, body: JSON.stringify(obj) }).catch(() => {}); };

    // ── 서버가 사라지거나 끝난 날 ──
    if (st.mode === 'abort') { entry.status = -1; return route.abort('namenotresolved').catch(() => {}); }
    if (st.mode === 'hang') { entry.status = -2; await sleep(st.hangMs); return route.abort('timedout').catch(() => {}); }
    if (st.mode === '404nocors') { entry.status = -3; return route.abort('failed').catch(() => {}); }
    if (st.mode === 'ended' || st.mode === 'ended-bad') {
      if (method === 'OPTIONS') { entry.status = 204; return route.fulfill({ status: 204, headers: ENDED_PREFLIGHT_HEADERS, body: '' }).catch(() => {}); }
      entry.status = 410;
      const body = st.mode === 'ended' ? (st.endedAt ? { error: 'service_ended', ended_at: st.endedAt } : { error: 'service_ended' }) : { error: 'gone' };
      return route.fulfill({ status: 410, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) }).catch(() => {});
    }

    // ── 평소(실서버 계약) ──
    if (method === 'OPTIONS') { entry.status = 204; return route.fulfill({ status: 204, headers: { ...CORS, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' } }).catch(() => {}); }
    if (p === '/api/restaurants') {
      const q = (u.searchParams.get('q') || '').replace(/\s/g, '');
      return reply(200, st.rows.filter(r => !q || r.name.replace(/\s/g, '').includes(q)));
    }
    if (p === '/api/registered') {
      const ids = (u.searchParams.get('ids') || '').split(',').map(s => s.trim()).filter(Boolean);
      if (ids.length > 100) return reply(400, { error: 'too_many_ids', max: 100 });
      return reply(200, ids.filter(isActive));
    }
    if (p === '/api/inbox-count') {
      const rid = u.searchParams.get('restaurant_id') || '';
      const out = { count: st.reg.has(rid) ? st.inboxCount : 0 };
      if (st.inboxRegisteredField) out.registered = isActive(rid);
      return reply(200, out);
    }
    if (p === '/api/challenge') {
      const rid = String(b.restaurant_id || ''); const row = st.reg.get(rid);
      if (!row) return reply(404, { error: '등록된 공개키 없음' });
      const tok = crypto.randomBytes(32).toString('base64'); st.tokens.set(tok, { rid, pk: row.pub });
      const key = crypto.createPublicKey({ key: Buffer.from(row.pub, 'base64'), format: 'der', type: 'spki' });
      const ct = crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(tok, 'utf8'));
      return reply(200, { challenge_ct: ct.toString('base64') });
    }
    if (p === '/api/register-key') {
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
    if (p === '/api/contact') {
      const rid = String(b.restaurant_id || '');
      if (!consume(rid, b.auth_token)) { st.authFail.push({ dev, p }); return reply(401, { error: 'auth_required' }); }
      if (!isActive(rid)) return reply(404, { error: 'not_found' });
      return reply(200, { ok: true });
    }
    if (p.startsWith('/api/ledger-backup') || p.startsWith('/api/ledger-archive')) {
      const rid = String(b.restaurant_id || '');
      const auth = () => { const okk = consume(rid, b.auth_token); if (!okk) st.authFail.push({ dev, p }); return okk; };
      if (p.startsWith('/api/ledger-archive')) { if (!auth()) return reply(401, { error: 'auth_required' }); return reply(404, { error: 'not_found' }); }
      if (p === '/api/ledger-backup/seg/list') {
        if (!auth()) return reply(401, { error: 'auth_required' });
        const out = []; segsOf(rid).forEach((m, gen) => m.forEach((v, n) => out.push({ gen, seg_no: n, blob_hash: v.blob_hash, updated_at: v.updated_at, size: v.blob.length })));
        return reply(200, { segments: out });
      }
      if (p === '/api/ledger-backup/seg') {
        if (!GEN_RE.test(String(b.gen || '')) || !Number.isInteger(b.seg_no) || b.seg_no < 0 || b.seg_no > 999 || typeof b.blob !== 'string' || !b.blob || b.blob.length > 400000) return reply(400, { error: 'invalid' });
        if (!auth()) return reply(401, { error: 'auth_required' });
        if (!isActive(rid)) return reply(409, { error: 'deregistered' });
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
        if (!isActive(rid)) return reply(409, { error: 'deregistered' });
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
  // 서버 상태를 다른 목으로 옮긴다(고정 자료를 복제한 새 기기가 같은 서버를 보게).
  function exportState() { return { reg: new Map([...st.reg].map(([k, v]) => [k, { ...v }])), head: new Map(st.head), segs: new Map([...st.segs].map(([k, m]) => [k, new Map([...m].map(([g, mm]) => [g, new Map(mm)]))])) }; }
  function importState(s) { st.reg = new Map([...s.reg].map(([k, v]) => [k, { ...v }])); st.head = new Map(s.head); st.segs = new Map([...s.segs].map(([k, m]) => [k, new Map([...m].map(([g, mm]) => [g, new Map(mm)]))])); }
  const calls = (dev, path, method) => st.log.filter(e => (!dev || e.dev === dev) && (!path || e.path === path) && (!method || e.method === method));
  return { st, handle, calls, exportState, importState };
}
