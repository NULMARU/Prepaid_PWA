// 운영자 대시보드(docs/admin.html) — 목 중계 서버로 화면 계약을 검사한다(계약서 .claude/reviews/admin-dash-contract.md 2절 + 2차 계약 B).
// 사용: node harness/admin-dash.e2e.mjs [검사할 admin.html 경로] [캡처 폴더]
//   로컬 정적 서버(127.0.0.1)가 /docs/admin.html·/index.html을 주고, 중계 서버(**/api/**)·api.github.com·storeidx/meta.json은 목으로 받는다.
//   그 밖의 외부 요청은 전부 막는다. 라이브 서버에는 아무 것도 보내지 않는다.
//   첫 화면 = 지금 볼 것 → 카드 5장 → 가게별 사용 현황 → 관리 버튼. 세부는 세부창(#v=…)에서.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN = path.resolve(process.argv[2] || path.join(ROOT, 'docs/admin.html'));
const SHOTS = process.argv[3] || '';
const RELAY = 'https://prepaid-relay.sulsul-plus.workers.dev';
const TOKEN = 'tok-admin-123';
const DAY = 86400000, KST = 9 * 3600000;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };

// ── 형식(화면과 같은 규칙으로 기대값을 만든다) ──
const pad = x => (x < 10 ? '0' : '') + x;
const k = ms => { const d = new Date(ms + KST); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
const fmtKst = ms => { const t = k(ms); return `${t.y}-${pad(t.m)}-${pad(t.d)} ${pad(t.h)}:${pad(t.mi)}`; };
const fmtDay = ms => { const t = k(ms); return `${t.y}-${pad(t.m)}-${pad(t.d)}`; };
const mmdd = ms => { const t = k(ms); return `${pad(t.m)}-${pad(t.d)}`; };

// ── 정적 서버 ──
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/docs/admin.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(ADMIN)); }
  if (u.pathname === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(ROOT, 'index.html'))); }
  res.writeHead(404); res.end('');
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
const PAGE = `${ORIGIN}/docs/admin.html?e2e=1`;
const APP_VERSION = /APP_VERSION='([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'))[1];
const APP_SHORT = (/(beta\.\d+)/.exec(APP_VERSION) || [APP_VERSION])[0];

// ── 목 자료 ──
const NOW = Date.now();
const T0 = NOW - 2 * 3600000;
function snap(takenAt, o = {}) {
  const s = {
    v: 1, taken_at: takenAt, kind: 'manual',
    stores: { active: 12, verified: 10, unverified: 2, trashed: 3, new7: 1, new30: 4, with_backup: 9, with_sigs: 5,
      backup_fresh: 7, backup_stale: 2, backup_old: 1, no_backup: 2,
      by_region: [{ name: '서울특별시 광진구', count: 6 }, { name: '서울특별시 성동구', count: 4 }, { name: '부산광역시 중구', count: 2 }] },
    stale: [],
    rosters: { d7: { submitted: 6, approved: 4, rejected: 1, expired: 0, pending: 1, headcount: 57, amount: 1234000 },
      d30: { submitted: 21, approved: 17, rejected: 2, expired: 1, pending: 1, headcount: 203, amount: 4567000 },
      pending_now: 2, pending_over48h: 0, approve_median_h: 5.24, institutions30: 3, departments30: 8 },
    totals: { restaurants: { current: 12, total: 15 } },
    agency: { tokens_active: 14, domains_active: 3, otp_today: 4, otp_7d: 31, otp_max_day_7d: 9, otp_month: 77, otp_budget: 80 },
    storage: { db_bytes: 120000000, db_limit_bytes: 500000000,
      rows: { registry: 15, summaries: 44, blobs: 2, backups: 9, backup_segs: 31, sig_segs: 12, archives: 1, tokens: 14, consent: 60, feedback: 5, snapshots: 2 },
      backup_chars: 3456789, sig_chars: 987654 },
    feedback: { d7: 0, total: 5 }, admin_actions30: 2, diag_rows: 1
  };
  for (const [kk, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && s[kk] && typeof s[kk] === 'object') s[kk] = { ...s[kk], ...v };
    else s[kk] = v;
  }
  return s;
}
function hist(nPts, lastAt) {
  const h = [];
  for (let i = nPts - 1; i >= 0; i--) {
    const at = lastAt - i * 7 * DAY;
    h.push({ taken_at: at, kind: i === 0 ? 'manual' : 'weekly', stores_active: 3 + (nPts - i), stores_verified: 2 + (nPts - i), with_backup: 2 + (nPts - i),
      with_sigs: 1, submitted7: 2 + (i % 3), headcount7: 20 + i * 3, amount7: 100000 * (i + 1), otp_7d: 10 + i, db_bytes: null });
  }
  return h;
}
// 가게별 주간 자료(store_series, 계약 A.2). 점: 주간 nW개(마지막 주간 = T0-2일) + 끝에 지금 갱신(T0).
//   지금 갱신이 마지막 주간과 3.5일 안이라, 화면의 "최근 8주"는 마지막 주간을 빼고 W(nW-8)..W(nW-2) + 지금 갱신을 쓴다.
const STORES = [
  { id: 'S01', name: '만계옥닭갈비', district: '서울특별시 광진구', reg: 200, kind: 'grow', pending: 1 },
  { id: 'S02', name: '육회바른연어 구의역점', district: '서울특별시 광진구', reg: 200, kind: 'stop', stop: 20 },
  { id: 'S03', name: '하늘김밥', district: '서울특별시 성동구', reg: 200, kind: 'stop', stop: 12 },
  { id: 'S04', name: '나무그늘식당', district: '서울특별시 성동구', reg: 3, kind: 'none' },
  { id: 'S05', name: '가람국수', district: '부산광역시 중구', reg: 20, kind: 'grow' },
  { id: 'S06', name: '그대로분식', district: '서울특별시 광진구', reg: 200, kind: 'flat' },
  { id: 'S07', name: '가온한식뷔페', district: '서울특별시 광진구', reg: 200, kind: 'grow' },
  { id: 'S08', name: '어제등록 백반', district: '서울특별시 광진구', reg: 1, kind: 'one' },
  { id: 'S09', name: '나래돈까스', district: '서울특별시 성동구', reg: 200, kind: 'grow' },
  { id: 'S10', name: '다솜칼국수', district: '서울특별시 성동구', reg: 200, kind: 'grow' },
  { id: 'S11', name: '마루순대국', district: '부산광역시 중구', reg: 200, kind: 'grow' },
  { id: 'S12', name: '바다횟집', district: null, reg: 200, kind: 'grow' }
];
function series(nW = 9, stores = STORES, withManual = true) {
  const points = [];
  const wLast = T0 - 2 * DAY;
  for (let i = 0; i < nW; i++) points.push({ taken_at: wLast - (nW - 1 - i) * 7 * DAY, kind: 'weekly' });
  if (withManual) points.push({ taken_at: T0, kind: 'manual' });
  return {
    points,
    stores: stores.map(st => ({ id: st.id, name: st.name, district: st.district, registered_at: T0 - st.reg * DAY, verified: st.id === 'S04' ? 0 : 1,
      s: points.map((p, i) => {
        const t = p.taken_at;
        if (T0 - st.reg * DAY > t) return null;
        const last = i === points.length - 1;
        const base = { sub7: i % 3, appr7: Math.min(i % 3, 1), pending: last ? (st.pending || 0) : 0 };
        if (st.kind === 'none') return { ...base, backup_at: null, ledger_chars: 0, sig_chars: 0 };
        if (st.kind === 'one') return { ...base, backup_at: T0 - DAY / 2, ledger_chars: 4096, sig_chars: 1024 };
        if (st.kind === 'flat') return { ...base, backup_at: t - DAY, ledger_chars: 20480, sig_chars: 0 };
        if (st.kind === 'stop') {
          const stopAt = T0 - st.stop * DAY;
          const b = Math.min(t - DAY, stopAt);
          const j = points.findIndex(q => q.taken_at - DAY >= stopAt);   // 멈춘 뒤로는 크기가 그대로
          const ii = j < 0 || i < j ? i : j;
          return { ...base, backup_at: b, ledger_chars: 10000 + ii * 1536, sig_chars: 512 };
        }
        return { ...base, backup_at: t - DAY, ledger_chars: 10000 + i * 1536, sig_chars: 512 };
      }) }))
  };
}
const ghRun = (conclusion, hoursAgo, ev = 'push', status = 'completed') => ({ status, conclusion, created_at: new Date(NOW - hoursAgo * 3600000).toISOString(),
  event: ev, display_title: '배포 ' + hoursAgo, html_url: 'https://github.com/NULMARU/Prepaid_PWA/actions/runs/' + hoursAgo });

const M = {
  dash: 'ok', refresh: 'ok', snapshot: snap(T0), history: hist(1, T0), ss: series(), due: T0 + 7 * DAY, nextSnap: null,
  gh: 'ok', runs: [ghRun('success', 5), ghRun('success', 30, 'schedule')], idxBuilt: fmtDay(NOW - 2 * DAY), app: true, relay: 'ok',
  posts: 0, statsFail: false, token: TOKEN
};
const STATS = { restaurants: { current: 7, total: 9 }, institutions_total: 3, departments_total: 5, sends: { total: 40, this_month: 6 }, pending: 2,
  members_total: 321, amount_total: 2890000, feedback: [{ created_at: '2026-11-28 01:02:03', role: '음식점', message: '좋아요' }] };
const REGISTRY = [{ restaurant_id: '3040000-101-2020-00001', restaurant_name: '만계옥닭갈비', district: '서울특별시 광진구', registered_at: NOW - 40 * DAY,
  verified: 1, pending: 0, has_backup: true, has_contact: false, deregistered_at: null }];

// ═══ 19. 보안 정책(CSP) — 2026-12 보안 점검 16번 ═══
//   대시보드는 앱과 같은 주소라, 들어간 적 없는 스크립트가 돌지 못하게 meta CSP로 자기 스크립트·스타일 한 덩어리씩만 허용한다.
//   스크립트나 스타일을 고치고 해시를 안 바꾸면 화면이 통째로 안 그려진다 — 그때 이 검사가 새 값을 알려 준다.
{
  const html = fs.readFileSync(ADMIN, 'utf8');
  const metaM = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
  ok(!!metaM, '19 meta CSP가 있음');
  const dirs = {};
  for (const part of (metaM ? metaM[1] : '').split(';')) { const w = part.trim().split(/\s+/); if (w[0]) dirs[w[0]] = w.slice(1); }
  const hashOf = s => "'sha256-" + crypto.createHash('sha256').update(s, 'utf8').digest('base64') + "'";
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => hashOf(m[1]));
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m => hashOf(m[1]));
  const metaAt = metaM ? metaM.index : Infinity;
  ok(metaAt < html.indexOf('<style>') && metaAt < html.indexOf('<script'), '19 meta CSP가 스타일·스크립트보다 앞에 있음(뒤에 있으면 앞의 것은 정책 밖)');
  ok(JSON.stringify(dirs['default-src']) === JSON.stringify(["'none'"]), "19 default-src 'none' " + JSON.stringify(dirs['default-src']));
  ok(scripts.length === 1 && JSON.stringify(dirs['script-src']) === JSON.stringify(scripts),
    '19 script-src = 스크립트 한 덩어리의 해시만' + (JSON.stringify(dirs['script-src']) === JSON.stringify(scripts) ? '' : ` — CSP 해시가 낡음, 새 값: ${scripts.join(' ')} (지금: ${JSON.stringify(dirs['script-src'])})`));
  ok(styles.length === 1 && JSON.stringify(dirs['style-src']) === JSON.stringify(styles),
    '19 style-src = 스타일 한 덩어리의 해시만' + (JSON.stringify(dirs['style-src']) === JSON.stringify(styles) ? '' : ` — CSP 해시가 낡음, 새 값: ${styles.join(' ')} (지금: ${JSON.stringify(dirs['style-src'])})`));
  ok(!/unsafe-inline|unsafe-eval|unsafe-hashes|\*/.test(metaM ? metaM[1] : '*'), "19 'unsafe-…'·와일드카드 없음");
  ok(JSON.stringify([...(dirs['connect-src'] || [])].sort()) === JSON.stringify(["'self'", 'https://api.github.com', RELAY].sort()),
    '19 connect-src = 같은 주소·중계 서버·GitHub 공개 API만 ' + JSON.stringify(dirs['connect-src']));
  ok(JSON.stringify(dirs['form-action']) === JSON.stringify(["'none'"]) && JSON.stringify(dirs['base-uri']) === JSON.stringify(["'none'"]) && JSON.stringify(dirs['object-src']) === JSON.stringify(["'none'"]),
    "19 form-action·base-uri·object-src 'none'");
  // 해시 정책 아래에서는 인라인 이벤트(on…=)·style 속성이 막힌다 — 남아 있으면 그 부분이 조용히 안 듣는다
  const body = html.replace(/<script>[\s\S]*?<\/script>/g, '').replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  ok(!/\sstyle\s*=/.test(body) && !/\son[a-z]+\s*=/i.test(body) && !/javascript:/i.test(body), '19 마크업에 style 속성·on… 속성·javascript: 없음');
  // 해시가 낡았으면 스크립트가 아예 돌지 않아 아래 화면 검사가 전부 시간 초과로 오래 걸린다 — 여기서 새 값을 알려 주고 멈춘다.
  if (JSON.stringify(dirs['script-src']) !== JSON.stringify(scripts) || JSON.stringify(dirs['style-src']) !== JSON.stringify(styles)) {
    console.log('CSP 해시가 낡아 대시보드가 그려지지 않습니다 — docs/admin.html의 meta CSP를 위 "새 값"으로 바꾼 뒤 다시 돌리세요.');
    console.log(`admin-dash: ${pass} pass, ${fail} fail (나머지 건너뜀)`);
    process.exit(1);
  }
}

// ── 브라우저 ──
const browser = await chromium.launch();
const ctx = await browser.newContext({ timezoneId: 'America/Los_Angeles', locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
// 보안 정책(CSP) 위반을 모은다 — 막힌 스크립트·스타일·요청이 하나라도 있으면 실패(2026-12 보안 점검 16번).
//   페이지의 securitypolicyviolation 이벤트와 브라우저가 콘솔에 남기는 "Content Security Policy" 줄을 둘 다 본다.
await ctx.addInitScript(() => {
  document.addEventListener('securitypolicyviolation', e => console.error('CSP-VIOLATION ' + e.effectiveDirective + ' ' + (e.blockedURI || 'inline') + ' line ' + e.lineNumber));
});
const p = await ctx.newPage();
const cspViol = []; p.on('console', m => { const t = m.text(); if (/CSP-VIOLATION|Content Security Policy/.test(t)) cspViol.push(t.slice(0, 200)); });
let dialogs = 0; p.on('dialog', d => { dialogs++; d.dismiss().catch(() => {}); });
const pageErrs = []; p.on('pageerror', e => pageErrs.push(e.message));
const reqs = []; p.on('request', r => reqs.push({ url: r.url(), headers: r.headers(), method: r.method() }));

const json = (r, status, body) => r.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
await ctx.route('**/*', async r => {
  const req = r.request();
  const u = new URL(req.url());
  if (u.origin === ORIGIN) {
    if (u.pathname.endsWith('/storeidx/meta.json')) {
      if (!M.idxBuilt) return r.fulfill({ status: 404, body: '' });
      return json(r, 200, { v: 1, built: M.idxBuilt, total: 123456, regions: {} });
    }
    if (u.pathname === '/index.html' && !M.app) return r.fulfill({ status: 404, body: '' });
    return r.continue();
  }
  if (u.origin === RELAY) {
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST' } });
    if (u.pathname === '/api/registered') {
      if (M.relay === 'abort') return r.abort('failed');
      return json(r, 200, { registered: [] });
    }
    const tok = req.headers()['x-admin-token'];
    if (u.pathname.startsWith('/api/admin/') && tok !== M.token) return json(r, 401, { error: 'unauthorized' });
    if (u.pathname === '/api/admin/stats') return M.statsFail ? json(r, 500, { error: 'internal' }) : json(r, 200, STATS);
    if (u.pathname === '/api/admin/registry') return json(r, 200, { restaurants: REGISTRY });
    if (u.pathname === '/api/admin/actions') return json(r, 200, { actions: [] });
    const body = refreshed => {
      const b = { snapshot: M.snapshot, history: M.history, weekly_due_at: M.due, server_time: Date.now(), refreshed };
      if (M.ss) b.store_series = M.ss;
      return b;
    };
    if (u.pathname === '/api/admin/dashboard' && req.method() === 'GET') {
      if (M.dash === '503') return json(r, 503, { error: 'dashboard_not_ready' });
      if (M.dash === '404') return json(r, 404, { error: 'not_found' });
      return json(r, 200, body(false));
    }
    if (u.pathname === '/api/admin/dashboard/refresh' && req.method() === 'POST') {
      M.posts++;
      if (M.refresh === '500') return json(r, 500, { error: 'internal' });
      if (M.refresh === 'abort') return r.abort('failed');
      if (M.refresh === '503') return json(r, 503, { error: 'dashboard_not_ready' });
      if (M.refresh === '404') return json(r, 404, { error: 'not_found' });
      if (M.refresh === '429') return json(r, 429, { error: 'rate_limited' });
      if (M.refresh === 'same') return json(r, 200, body(false));   // 30초 안 연타 — 서버가 방금 것을 그대로 준다
      if (M.nextSnap) { M.snapshot = M.nextSnap; M.history = [...M.history.slice(0, -1), { ...M.history[M.history.length - 1], taken_at: M.nextSnap.taken_at, stores_active: M.nextSnap.stores.active }]; M.nextSnap = null; }
      return json(r, 200, body(true));
    }
    return json(r, 404, { error: 'not_found' });
  }
  if (u.hostname === 'api.github.com') {
    if (M.gh === 'fail') return json(r, 500, { message: 'boom' });
    if (M.gh === 'ratelimit') return json(r, 403, { message: 'API rate limit exceeded' });
    return json(r, 200, { total_count: M.runs.length, workflow_runs: M.runs });
  }
  return r.abort('blockedbyclient');
});

const wait = async (fn, arg, ms = 4000) => { try { await p.waitForFunction(fn, arg, { timeout: ms }); return true; } catch { return false; } };
const txt = async sel => { try { return await p.$eval(sel, e => e.innerText); } catch { return null; } };
const kText = async key => txt(`[data-k="${key}"]`);
const visible = async sel => { try { return await p.$eval(sel, e => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)); } catch { return false; } };
const sysDone = () => wait(() => { const e = document.querySelector('[data-card="system"] .big'); return !!e && !/확인 중/.test(e.innerText); }, null, 8000);
const dashReady = () => wait(() => /자료 기준|서버를 먼저/.test((document.getElementById('dash') || {}).innerText || ''), null, 6000);
const reloadDash = async () => { await p.reload(); await dashReady(); await sysDone(); };
const dvOpen = () => visible('#dvOverlay.open');
const openCard = async view => { await p.click(`[data-card="${view}"]`); return wait(() => document.getElementById('dvOverlay').classList.contains('open'), null, 3000); };
const closeDv = async () => { await p.keyboard.press('Escape'); return wait(() => !document.getElementById('dvOverlay').classList.contains('open'), null, 3000); };
const adminReqs = from => reqs.slice(from).filter(r => r.url.startsWith(RELAY + '/api/admin/') && r.method !== 'OPTIONS').map(r => r.method + ' ' + new URL(r.url).pathname);
const wks = id => p.$$eval(`#stBody [data-store="${id}"] .wk i`, is => is.map(i => i.getAttribute('data-wk'))).catch(() => []);
async function step(name, fn) { try { await fn(); } catch (e) { fail++; console.log('FAIL', name, '— 예외:', e.message.split('\n')[0]); } }

// ═══ 0. 로그인 화면 — 비밀번호 관리자용 사용자 이름 칸·비밀번호를 잊었어요 ═══
await p.goto(PAGE);
await step('로그인 화면', async () => {
  const u = await p.$eval('input[autocomplete="username"]', e => ({ v: e.value, ro: e.readOnly, form: !!e.closest('form') && e.closest('form').contains(document.getElementById('pw')),
    before: !!(e.compareDocumentPosition(document.getElementById('pw')) & Node.DOCUMENT_POSITION_FOLLOWING), r: e.getBoundingClientRect() })).catch(() => null);
  ok(!!u && u.v === '밥장부 운영자' && u.ro && u.form && u.before, 'B4 비밀번호 칸 앞 같은 폼에 사용자 이름 칸(값 "밥장부 운영자", 읽기 전용) ' + JSON.stringify(u));
  ok(!!u && (u.r.right <= 0 || u.r.left >= 1280 || u.r.width <= 1), 'B4 사용자 이름 칸은 화면 밖');
  ok((await p.$eval('#pw', e => e.getAttribute('autocomplete')).catch(() => '')) === 'current-password', 'B4 비밀번호 칸 autocomplete=current-password');
  const sum = await p.$eval('#login details summary', e => e.innerText).catch(() => '');
  ok(sum === '비밀번호를 잊었어요', 'B4 "비밀번호를 잊었어요" 접힘 ' + sum);
  await p.click('#login details summary').catch(() => {});
  const det = (await txt('#login details')) || '';
  ok(/서버에만 있어 다시 볼 수 없어요/.test(det) && /예전 것은 바로 못 쓰게 돼요/.test(det) && /cd server && npx wrangler secret put ADMIN_TOKEN/.test(det), 'B4 비밀번호 재설정 안내·명령 ' + det);
});

// ═══ 1. 로그인 → 머리·첫 화면 ═══
const reqLogin = reqs.length;
await step('로그인', async () => {
  await p.fill('#pw', TOKEN);
  await p.click('#loginBtn');
  ok(await wait(() => /자료 기준 \d/.test((document.getElementById('asOf') || {}).innerText || ''), null, 6000), '1 로그인 뒤 자료 기준 시각 표시');
  await sysDone();
});
await step('처음 열 때 운영자 요청 수', async () => {
  await p.waitForTimeout(300);
  const adm = adminReqs(reqLogin);
  ok(adm.length === 2 && adm.includes('GET /api/admin/stats') && adm.includes('GET /api/admin/dashboard'),
    'B3 처음 열 때 운영자 요청 2회(stats·dashboard — registry·actions는 창을 열 때) ' + JSON.stringify(adm));
  const st = await p.evaluate(() => ({ last: Number(sessionStorage.getItem('bapjangbu_admin_last')) }));
  ok(st.last > 0 && Math.abs(Date.now() - st.last) < 60000, 'B4 로그인하면 마지막 조작 시각을 sessionStorage에 남김');
});
await step('머리', async () => {
  const want = `자료 기준 ${fmtKst(T0)} · 매주 자동으로 새로 만들어요(다음 ${mmdd(T0 + 7 * DAY)}쯤)`;
  ok((await txt('#asOf')) === want, `1 머리 문구(한국 시간) — 기대 "${want}" / 실제 "${await txt('#asOf')}"`);
  const prim = await p.$$eval('#dash .btn:not(.btn-ghost)', bs => bs.filter(b => b.offsetWidth).map(b => b.textContent.trim()));
  ok(prim.length === 1 && prim[0] === '지금 갱신', '1 진한 버튼은 [지금 갱신] 하나 ' + JSON.stringify(prim));
  ok(await visible('#logoutBtn'), '1 [로그아웃] 있음');
  ok(/장부 내용\(직원·거래\)은 서버가 볼 수 없어요/.test((await txt('.foot-note')) || ''), '1 맨 아래 안내 한 줄');
});
await step('첫 화면 구성', async () => {
  const cards = await p.$$eval('#dash [data-card]', cs => cs.filter(c => c.offsetWidth).map(c => c.getAttribute('data-card') + ':' + c.tagName));
  ok(JSON.stringify(cards) === JSON.stringify(['stores:BUTTON', 'rosters:BUTTON', 'mail:BUTTON', 'storage:BUTTON', 'system:BUTTON']), 'B1 카드 5장(카드 전체가 버튼, 순서) ' + JSON.stringify(cards));
  ok(await visible('#stBody .st-list'), 'B1 가게별 사용 현황 표');
  const mg = await p.$$eval('#secMgmt button', bs => bs.filter(b => b.offsetWidth).map(b => b.textContent.trim()));
  ok(mg.length === 3 && /^등록 가게 관리 \(12\)$/.test(mg[0]) && /^의견 \(1\)$/.test(mg[1]) && mg[2] === '조치 기록', 'B1 관리 버튼 3개 ' + JSON.stringify(mg));
  const dash = (await txt('#dash')) || '';
  for (const w of ['누적 합계', '지역 상위', '표별 행 수', '서버 백업 글자 수', '서버 백업 상태', '승인까지 걸린 시간', '최근 의견', '운영자 조치 기록', '인증된 담당자 브라우저'])
    ok(!dash.includes(w), `B1 첫 화면에 "${w}" 없음(세부창으로)`);
  const vis = await p.$$eval('#dash [data-k]', es => es.filter(e => e.offsetWidth).map(e => e.getAttribute('data-k')).filter(x => !/^card\./.test(x)));
  ok(vis.length === 0, 'B1 첫 화면에 세부 숫자(②~⑥ 본문) 없음 ' + JSON.stringify(vis.slice(0, 5)));
  ok(!(await dvOpen()), 'B1 처음에는 세부창 닫힘');
  ok(!(await p.$('#howto')) || !(await visible('#howto')), 'B1 howto 문단 없음');
});
await step('카드 숫자', async () => {
  const want = {
    'card.stores': '12곳', 'card.stores.sub': '8일 안에 백업 7곳 · 멈춤 3곳 · 백업 없음 2곳',
    'card.rosters': '6건', 'card.rosters.sub': '대기 2건',
    'card.mail': '4통', 'card.mail.sub': '하루 한도 80통 · 7일 최대 9통',
    'card.storage': '24%', 'card.storage.sub': '120 MB / 500 MB',
    'card.system': '정상', 'card.system.sub': `앱 ${APP_SHORT} · 색인 ${M.idxBuilt.slice(5)}`
  };
  for (const [key, v] of Object.entries(want)) ok((await kText(key)) === v, `B1 ${key} = "${v}" (실제 "${await kText(key)}")`);
  const sts = await p.$$eval('#cards [data-card] .st', s => s.map(x => x.className.replace('st ', '') + ':' + x.innerText));
  ok(sts.length === 5 && sts.every(s => /:(좋음|주의|위험|모름|주의 \d+곳)$/.test(s)), 'B1 카드마다 상태 표시(글자 포함) ' + JSON.stringify(sts));
  ok(sts[2] === 'good:좋음' && sts[3] === 'good:좋음' && sts[4] === 'good:좋음', 'B1 인증 메일·저장 공간·시스템 좋음 ' + JSON.stringify(sts));
  const shape = await p.$$eval('#cards .st', s => s.map(x => getComputedStyle(x, '::before').content !== 'none'));
  ok(shape.every(Boolean), 'B1 상태는 색만이 아니라 표식 모양도');
});

// ═══ 2. 카드 → 세부창 ═══
await step('가게 세부창', async () => {
  ok(await openCard('stores'), 'B2 [가게] 카드 → 세부창');
  ok((await p.$eval('#dvBox', e => e.getAttribute('role') + '/' + e.getAttribute('aria-modal')).catch(() => '')) === 'dialog/true', 'B2 role=dialog aria-modal=true');
  ok((await txt('#dvTitle')) === '가게', 'B2 제목 "가게"');
  ok(new URL(p.url()).hash === '#v=stores', 'B2 주소 #v=stores ' + new URL(p.url()).hash);
  ok(await p.evaluate(() => document.activeElement && document.activeElement.id === 'dvTitle'), 'B2 열면 초점은 제목');
  ok(await p.evaluate(() => getComputedStyle(document.documentElement).overflow === 'hidden' || getComputedStyle(document.body).overflow === 'hidden'), 'B2 뒤 화면 스크롤 잠금');
  const want = { 'stores.active': '12곳', 'stores.verified': '10', 'stores.unverified': '2', 'stores.trashed': '3', 'stores.new7': '1곳', 'stores.new30': '4곳',
    'stores.with_sigs': '5곳', 'stores.backup_fresh': '7곳', 'stores.backup_stale': '2곳', 'stores.backup_old': '1곳', 'stores.no_backup': '2곳' };
  for (const [key, v] of Object.entries(want)) ok((await kText(key)) === v, `B2 ${key} = "${v}" (실제 "${await kText(key)}")`);
  ok(!/지역 상위/.test((await txt('#dvBox')) || ''), 'B2 가게 세부창에 지역 상위 없음(핵심만)');
  ok((await p.$$('#dvBox .chart')).length === 1, 'B2 가게 주별 추이 차트');
  ok(await closeDv(), 'B2 Esc로 닫힘');
  ok(await p.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-card') === 'stores'), 'B2 닫으면 초점이 연 카드로');
  ok(new URL(p.url()).hash === '', 'B2 닫으면 #v= 걷힘');
  ok(await p.evaluate(() => getComputedStyle(document.documentElement).overflow !== 'hidden'), 'B2 닫으면 스크롤 잠금 풀림');
});
await step('명단 세부창', async () => {
  ok(await openCard('rosters'), 'B2 [명단] 카드 → 세부창');
  const want = { 'rosters.d7.submitted': '6건', 'rosters.d7.approved': '4건', 'rosters.d7.rejected': '1건', 'rosters.d7.expired': '0건', 'rosters.d7.pending': '1건',
    'rosters.d7.headcount': '57명', 'rosters.d7.amount': '1,234,000원', 'rosters.d30.submitted': '21건', 'rosters.d30.headcount': '203명', 'rosters.d30.amount': '4,567,000원',
    'rosters.pending_now': '2건', 'rosters.pending_over48h': '0건', 'rosters.approve_median_h': '5.2시간',
    'rosters.totals': '누적: 전송 40건 · 인원 321명 · 금액 2,890,000원' };
  for (const [key, v] of Object.entries(want)) ok((await kText(key)) === v, `B2 ${key} = "${v}" (실제 "${await kText(key)}")`);
  // 바깥 누르기로 닫힘
  await p.mouse.click(5, 450);
  ok(await wait(() => !document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B2 바깥 누르기로 닫힘');
});
await step('인증 메일 세부창', async () => {
  ok(await openCard('mail'), 'B2 [인증 메일] 카드 → 세부창');
  const want = { 'agency.tokens_active': '14개', 'agency.domains_active': '3곳', 'agency.otp_today': '4 / 80통', 'agency.otp_max_day_7d': '9 / 80통', 'agency.otp_7d': '31통', 'agency.otp_month': '77통' };
  for (const [key, v] of Object.entries(want)) ok((await kText(key)) === v, `B2 ${key} = "${v}" (실제 "${await kText(key)}")`);
  // [닫기] 버튼
  await p.click('#dvClose');
  ok(await wait(() => !document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B2 [닫기]로 닫힘');
});
await step('저장 공간 세부창', async () => {
  ok(await openCard('storage'), 'B2 [저장 공간] 카드 → 세부창');
  ok((await kText('storage.db_bytes')) === '120.0MB / 500.0MB', 'B2 DB 막대 ' + (await kText('storage.db_bytes')));
  ok(/24%/.test((await txt('#dvBox')) || ''), 'B2 DB 한도 대비 24%');
  ok(await p.$eval('[data-k="storage.rows.registry"]', e => !!e.closest('details')).catch(() => false), 'B2 표별 행 수는 <details> 안');
  ok(await p.$eval('[data-k="storage.rows.registry"]', e => e.closest('details').open === false).catch(() => false), 'B2 표별 행 수는 처음에 접혀 있음');
  await p.click('#dvBox details summary');
  ok((await kText('storage.rows.registry')) === '15' && (await kText('storage.rows.sig_segs')) === '12', 'B2 펼치면 표별 행 수');
  await closeDv();
});
await step('시스템 세부창', async () => {
  ok(await openCard('system'), 'B2 [시스템] 카드 → 세부창');
  ok((await txt('[data-sys="app"] .v')) === APP_VERSION, 'B2 라이브 앱 버전 = ' + APP_VERSION + ' / ' + (await txt('[data-sys="app"] .v')));
  ok(/123,456곳/.test((await txt('[data-sys="idx"] .v')) || '') && /2일 전/.test((await txt('[data-sys="idx"] .v')) || ''), 'B2 가게 색인 기준일·가게 수 ' + (await txt('[data-sys="idx"] .v')));
  ok(/ms|초/.test((await txt('[data-sys="relay"] .v')) || ''), 'B2 중계 서버 응답 시간');
  const runs = (await txt('[data-sys="runs"] .v')) || '';
  ok(/성공/.test(runs) && /가게 색인 주간 갱신/.test(runs), 'B2 최근 배포 목록 ' + runs);
  // 뒤로 가기로 닫힘
  await p.goBack();
  ok(await wait(() => !document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B2 브라우저 뒤로 가기로 닫힘');
  ok(new URL(p.url()).hash === '' && /admin\.html/.test(p.url()), 'B2 뒤로 가기 뒤에도 대시보드 그대로 ' + p.url());
  ok(await visible('#dash'), 'B2 뒤로 가기는 페이지를 떠나지 않음');
});
await step('해시 복원', async () => {
  await p.goto(PAGE + '#v=rosters');
  await dashReady();
  ok(await wait(() => document.getElementById('dvOverlay').classList.contains('open') && (document.querySelector('[data-k="rosters.d7.submitted"]') || {}).innerText === '6건', null, 5000),
    'B2 새로 고쳐도 #v=rosters 창이 다시 열림');
  ok(await closeDv(), 'B2 복원된 창도 Esc로 닫힘');
  ok(new URL(p.url()).hash === '' && /admin\.html/.test(p.url()), 'B2 복원된 창을 닫으면 주소만 정리(페이지 유지) ' + p.url());
  await sysDone();
});

// ═══ 3. 가게별 사용 현황 ═══
await step('가게 표', async () => {
  const ids = await p.$$eval('#stBody .st-row', rs => rs.map(r => r.getAttribute('data-store')));
  ok(ids.length === 10, 'B1 가게 표 최대 10줄 ' + ids.length);
  ok(ids[0] === 'S02' && ids[1] === 'S03', 'B1 백업이 멈춘 가게 먼저(오래된 순) ' + JSON.stringify(ids.slice(0, 3)));
  const rest = await p.$$eval('#stBody .st-row', rs => rs.slice(2).map(r => r.querySelector('.nm b').innerText));
  const sorted = [...rest].sort((a, b) => a.localeCompare(b, 'ko'));
  ok(JSON.stringify(rest) === JSON.stringify(sorted), 'B1 나머지는 상호 가나다 ' + JSON.stringify(rest));
  const all = await p.$$eval('#stBody .st-row', rs => rs.every(r => r.tagName === 'BUTTON'));
  ok(all, 'B1 줄은 버튼(누르면 세부창)');
  ok(JSON.stringify(await wks('S01')) === JSON.stringify(Array(8).fill('on')), 'B1 8주 — 계속 백업 = 채운 표시 8 ' + JSON.stringify(await wks('S01')));
  ok(JSON.stringify(await wks('S02')) === JSON.stringify([...Array(6).fill('on'), 'off', 'off']), 'B1 8주 — 20일 멈춤 = 채움 6·빈 2 ' + JSON.stringify(await wks('S02')));
  ok(JSON.stringify(await wks('S03')) === JSON.stringify([...Array(7).fill('on'), 'off']), 'B1 8주 — 12일 멈춤 = 채움 7·빈 1 ' + JSON.stringify(await wks('S03')));
  ok(JSON.stringify(await wks('S05')) === JSON.stringify([...Array(5).fill('gap'), 'on', 'on', 'on']), 'B1 8주 — 등록 전 주는 자리만 ' + JSON.stringify(await wks('S05')));
  ok(JSON.stringify(await wks('S04')) === JSON.stringify([...Array(7).fill('gap'), 'no']), 'B1 8주 — 백업 없음은 "–" ' + JSON.stringify(await wks('S04')));
  const lab = await p.$eval('#stBody [data-store="S02"] .wk', e => e.getAttribute('role') + '|' + e.getAttribute('aria-label')).catch(() => '');
  ok(lab === 'img|최근 8주 중 6주 백업 올라옴, 2주 멈춤', 'B1 8주 표시 화면낭독기용 글 ' + lab);
  const lab4 = await p.$eval('#stBody [data-store="S04"] .wk', e => e.getAttribute('aria-label')).catch(() => '');
  ok(lab4 === '최근 8주 중 0주 백업 올라옴, 1주 백업 없음, 7주 자료 없음', 'B1 8주 글 — 없음·자료 없음 ' + lab4);
  const noTxt = await p.$eval('#stBody [data-store="S04"] .wk i[data-wk="no"]', e => getComputedStyle(e, '::before').content).catch(() => '');
  ok(/–/.test(noTxt), 'B1 백업 없음 표시는 글자 "–"');
  const shape = await p.$eval('#stBody [data-store="S02"] .wk', w => { const on = w.querySelector('[data-wk="on"]'), off = w.querySelector('[data-wk="off"]'); const a = getComputedStyle(on), b = getComputedStyle(off); return a.backgroundColor !== b.backgroundColor && parseFloat(b.borderTopWidth) >= 1.5; }).catch(() => false);
  ok(shape, 'B1 채움/빈 표시는 모양이 다름(빈 = 테두리만)');
  const r2 = (await txt('#stBody [data-store="S02"] .lb')) || '';
  ok(r2.includes(fmtDay(T0 - 20 * DAY)) && /\d+일 전/.test(r2), 'B1 마지막 서버 백업 날짜와 n일 전 ' + r2);
  ok(/아직 없음/.test((await txt('#stBody [data-store="S04"] .lb')) || ''), 'B1 백업 없는 가게는 "아직 없음"');
  const r1 = (await txt('#stBody [data-store="S01"] .rs')) || '';
  ok(/0건/.test(r1) && /대기 1/.test(r1), 'B1 지난 7일 명단 건수와 대기 ' + r1);
  const r3 = (await txt('#stBody [data-store="S07"] .rs')) || '';
  ok(/0건/.test(r3) && !/대기/.test(r3), 'B1 대기가 없으면 "대기" 없음 ' + r3);
  ok(/서버는 장부 내용을 볼 수 없어요\. 가게가 앱을 쓰는지는 서버 백업이 올라오는지와 그 크기로 가늠해요\./.test((await txt('#stBody')) || ''), 'B1 표 아래 안내 한 줄');
  ok((await txt('#stAll')) === '가게 전체 보기 (12곳)', 'B1 [가게 전체 보기 (12곳)] ' + (await txt('#stAll')));
});
await step('가게 전체 보기', async () => {
  await p.click('#stAll');
  ok(await wait(() => document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B1 전체 보기 → 세부창');
  ok(new URL(p.url()).hash === '#v=store-list', 'B1 #v=store-list');
  ok((await p.$$('#dvBox .st-row')).length === 12, 'B1 전체 목록 12곳');
  await p.fill('#stFilter', '부산');
  ok(await wait(() => document.querySelectorAll('#dvBox .st-row').length === 2, null, 2000), 'B1 관할로 거르기(부산 2곳) ' + (await p.$$('#dvBox .st-row')).length);
  ok(await p.evaluate(() => document.activeElement && document.activeElement.id === 'stFilter'), 'B1 거르는 동안 입력칸 유지');
  await p.fill('#stFilter', '김밥');
  ok(await wait(() => document.querySelectorAll('#dvBox .st-row').length === 1, null, 2000), 'B1 상호로 거르기(김밥 1곳)');
  await p.fill('#stFilter', '없는가게');
  ok(/맞는 가게가 없어요/.test((await txt('#dvBox')) || ''), 'B1 거른 결과 없음 문구');
  await p.fill('#stFilter', '어제등록');
  await p.click('#dvBox .st-row');
  ok(await wait(() => location.hash === '#v=' + encodeURIComponent('store:S08'), null, 3000), 'B2 전체 목록 줄 → 가게 세부창 ' + new URL(p.url()).hash);
  ok(/추이는 다음 주부터 보여요/.test((await txt('#dvBox')) || ''), 'B2 백업 점이 1개면 "추이는 다음 주부터 보여요"');
  ok((await p.$$('#dvBox .chart path.ln')).length === 0, 'B2 점 1개면 선 없음');
  await p.goBack();
  ok(await wait(() => location.hash === '#v=store-list' && document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B2 뒤로 가기 → 가게 전체 창으로');
  await p.goBack();
  ok(await wait(() => !document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B2 한 번 더 뒤로 가기 → 닫힘');
});
await step('가게 세부창', async () => {
  await p.click('#stBody [data-store="S01"]');
  ok(await wait(() => document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B2 가게 줄 → 가게 세부창');
  ok(new URL(p.url()).hash === '#v=' + encodeURIComponent('store:S01'), 'B2 #v=store:S01 ' + new URL(p.url()).hash);
  ok((await txt('#dvTitle')) === '만계옥닭갈비', 'B2 머리 = 상호');
  const head = (await txt('#dvBox .sd-head')) || '';
  ok(/S01/.test(head) && /서울특별시 광진구/.test(head) && head.includes('등록 ' + fmtDay(T0 - 200 * DAY)) && /실존 확인됨/.test(head), 'B2 관리번호·관할·등록일·확인됨 ' + head);
  ok((await kText('sd.last')) === fmtDay(T0 - DAY), 'B2 요약: 마지막 서버 백업 ' + (await kText('sd.last')));
  ok((await kText('sd.size')) === '23.8 KB', 'B2 요약: 백업 크기 (10000+9×1536+512)/1024 = 23.8 KB ' + (await kText('sd.size')));
  ok((await kText('sd.rosters')) === '접수 0건', 'B2 요약: 지난 7일 명단 ' + (await kText('sd.rosters')));
  const rows = await p.$$eval('#sdWeeks tbody tr', trs => trs.map(tr => Array.from(tr.cells).map(c => c.innerText.replace(/\s+/g, ' ').trim())));
  ok(rows.length === 10, 'B2 주별 표 10줄(점 10개) ' + rows.length);
  ok(rows[0][0] === fmtDay(T0) + ' (지금 갱신)' && rows[1][0] === fmtDay(T0 - 2 * DAY), 'B2 최근 것이 위 ' + rows.slice(0, 2).map(r => r[0]));
  ok(/^올라옴/.test(rows[0][1]) && rows[0][1].includes(mmdd(T0 - DAY)), 'B2 서버 백업 올라옴 + 날짜 ' + rows[0][1]);
  ok(rows[0][2] === '23.8 KB (+1.5 KB)', 'B2 백업 크기와 앞 주보다 늘어난 양 ' + rows[0][2]);
  ok(/\(/.test(rows[8][2]) && !/\(/.test(rows[9][2]), 'B2 가장 오래된 줄에는 늘어난 양 없음 ' + rows[9][2]);
  ok(rows[0][3] === '접수 0 · 승인 0', 'B2 명단 접수·승인 ' + rows[0][3]);
  ok((await p.$$('#dvBox .chart path.ln')).length === 1, 'B2 백업 크기 선 차트 하나');
  ok(/크기가 늘면 그 주에 장부 기록이 있었다는 뜻이에요\. 거래 건수와 금액은 서버가 볼 수 없어요\./.test((await txt('#dvBox')) || ''), 'B2 가게 세부창 안내');
  await closeDv();
  ok(await p.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-store') === 'S01'), 'B2 닫으면 초점이 연 줄로');
  // "그대로"
  await p.click('#stAll');
  await p.fill('#stFilter', '그대로');
  await p.click('#dvBox .st-row');
  await wait(() => location.hash.includes('S06'), null, 3000);
  const rows6 = await p.$$eval('#sdWeeks tbody tr', trs => trs.map(tr => tr.cells[2].innerText.trim()));
  ok(rows6.length >= 2 && rows6.slice(0, -1).every(x => x === '20 KB (그대로)'), 'B2 크기가 같으면 "그대로" ' + JSON.stringify(rows6.slice(0, 3)));
  // 멈춘 가게
  await p.goBack(); await p.goBack();
  await wait(() => !document.getElementById('dvOverlay').classList.contains('open'), null, 3000);
  await p.click('#stBody [data-store="S02"]');
  await wait(() => location.hash.includes('S02'), null, 3000);
  const rows2 = await p.$$eval('#sdWeeks tbody tr', trs => trs.map(tr => tr.cells[1].getAttribute('data-wk') + ':' + tr.cells[1].innerText.trim()));
  ok(/^off:멈춤/.test(rows2[0]) && rows2[0].includes(mmdd(T0 - 20 * DAY)), 'B2 멈춘 주는 "멈춤 + 마지막 날짜" ' + rows2[0]);
  ok(/8일 넘게 멈춤/.test((await txt('#dvBox .tiles')) || ''), 'B2 요약에 멈춤 표시');
  await closeDv();
  // 백업 없는 가게
  await p.click('#stAll'); await p.fill('#stFilter', '나무그늘'); await p.click('#dvBox .st-row');
  await wait(() => location.hash.includes('S04'), null, 3000);
  ok((await kText('sd.last')) === '아직 없음' && (await kText('sd.size')) === '–', 'B2 백업 없는 가게 요약 "아직 없음"·"–"');
  ok(/실존 미확인/.test((await txt('#dvBox .sd-head')) || ''), 'B2 미확인 가게 표시');
  const rows4 = await p.$$eval('#sdWeeks tbody tr', trs => trs.map(tr => tr.cells[1].innerText.trim() + '|' + tr.cells[2].innerText.trim()));
  ok(rows4.length === 2 && rows4.every(r => r === '없음|–'), 'B2 백업 없는 주 "없음·–" ' + JSON.stringify(rows4));
  await p.goBack(); await p.goBack();
  await wait(() => !document.getElementById('dvOverlay').classList.contains('open'), null, 3000);
});

// ═══ 4. 관리 버튼 — 창을 열 때만 요청 ═══
await step('관리 창 요청 수', async () => {
  let mark = reqs.length;
  await p.click('#mgRegistry');
  ok(await wait(() => /만계옥닭갈비/.test((document.getElementById('regBody') || {}).innerText || ''), null, 4000), 'B1 [등록 가게 관리] → 등록 가게 표');
  ok(new URL(p.url()).hash === '#v=registry', 'B2 #v=registry');
  ok(JSON.stringify(adminReqs(mark)) === JSON.stringify(['GET /api/admin/registry']), 'B3 registry는 창을 처음 열 때 1회 ' + JSON.stringify(adminReqs(mark)));
  // 휴지통 확인 창은 세부창 위에
  await p.click('#regBody button[data-idx="0"]');
  ok(await visible('#trashOverlay.open'), '휴지통 확인 창 열림');
  const z = await p.evaluate(() => [Number(getComputedStyle(document.getElementById('trashOverlay')).zIndex), Number(getComputedStyle(document.getElementById('dvOverlay')).zIndex)]);
  ok(z[0] > z[1], 'B2 휴지통 확인 창은 세부창 위 ' + JSON.stringify(z));
  const topEl = await p.evaluate(() => { const r = document.getElementById('trashReason').getBoundingClientRect(); const e = document.elementFromPoint(r.left + 5, r.top + 5); return e && e.id; });
  ok(topEl === 'trashReason', 'B2 휴지통 창이 실제로 맨 위에 보임 ' + topEl);
  await p.keyboard.press('Escape');
  ok(!(await visible('#trashOverlay.open')) && await dvOpen(), 'Esc는 휴지통 창만 닫고 세부창은 그대로');
  await closeDv();
  mark = reqs.length;
  await p.click('#mgRegistry');
  await p.waitForTimeout(300);
  ok(adminReqs(mark).length === 0 && /만계옥닭갈비/.test((await txt('#regBody')) || ''), 'B3 다시 열면 기억한 목록(요청 0) ' + JSON.stringify(adminReqs(mark)));
  await closeDv();
  mark = reqs.length;
  await p.click('#mgActions');
  ok(await wait(() => /아직 조치 기록이 없어요/.test((document.getElementById('actBody') || {}).innerText || ''), null, 4000), 'B1 [조치 기록] → 조치 기록 표');
  ok(JSON.stringify(adminReqs(mark)) === JSON.stringify(['GET /api/admin/actions']), 'B3 actions는 창을 처음 열 때 1회 ' + JSON.stringify(adminReqs(mark)));
  await closeDv();
  mark = reqs.length;
  await p.click('#mgFeedback');
  ok(await wait(() => /좋아요/.test((document.getElementById('fbBody') || {}).innerText || ''), null, 3000), 'B1 [의견] → 의견 표');
  ok(adminReqs(mark).length === 0, 'B3 의견은 추가 요청 없음(로그인 때 받은 stats)');
  await closeDv();
});

// ═══ 5. [지금 갱신] ═══
await step('지금 갱신', async () => {
  const T1 = T0 + 3600000;
  M.nextSnap = snap(T1, { stores: { active: 13 } });
  const before = M.posts;
  const reqMark = reqs.length;
  await p.click('#refreshBtn');
  ok(await wait(t => (document.getElementById('asOf').innerText || '').includes(t), fmtKst(T1), 5000), '3 갱신 뒤 기준 시각이 바뀜');
  ok(M.posts === before + 1, '3 POST /api/admin/dashboard/refresh 1회 ' + (M.posts - before));
  ok((await kText('card.stores')) === '13곳', '3 카드 숫자가 새 스냅샷으로 바뀜');
  ok(/새 자료를 만들었어요/.test((await txt('#refreshInfo')) || ''), '3 갱신 완료 안내');
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  const admR = adminReqs(reqMark);
  ok(admR.length === 1 && admR[0] === 'POST /api/admin/dashboard/refresh', 'B3 [지금 갱신]은 운영자 요청 POST refresh 1회만 ' + JSON.stringify(admR));
  M.refresh = 'same';
  await p.click('#refreshBtn');
  ok(await wait(() => /방금 만든 자료예요\(30초 안에는 다시 만들지 않아요\)/.test(document.getElementById('refreshInfo').innerText), null, 5000), '3 refreshed:false 안내 ' + (await txt('#refreshInfo')));
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  M.refresh = '429';
  await p.click('#refreshBtn');
  ok(await wait(() => /잠시 뒤\(1분\) 다시 눌러 주세요/.test(document.getElementById('refreshErr').innerText), null, 5000), '4 429 문구 ' + (await txt('#refreshErr')));
  ok((await kText('card.stores')) === '13곳' && !(await visible('#notReady')), '4 429여도 그려진 자료 유지');
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  M.refresh = '500';
  await p.click('#refreshBtn');
  ok(await wait(() => !document.getElementById('refreshErr').classList.contains('hide') && /500/.test(document.getElementById('refreshErr').innerText), null, 5000), '4 500이면 실패 상자가 뜸');
  const e = (await txt('#refreshErr')) || '';
  ok(/갱신하지 못했어요/.test(e) && /500/.test(e) && new RegExp(fmtKst(T1) + ' 자료 그대로').test(e), '4 실패 이유·지금 화면 기준 ' + e);
  await p.waitForTimeout(3500);
  ok(await visible('#refreshErr'), '4 실패 문구는 3.5초 뒤에도 남음(토스트 아님)');
  ok((await kText('card.stores')) === '13곳', '4 실패해도 숫자는 그대로');
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  M.refresh = 'abort';
  await p.click('#refreshBtn');
  ok(await wait(() => /연결 끊김|인터넷/.test(document.getElementById('refreshErr').innerText), null, 5000), '4 끊김이면 연결 문구 ' + (await txt('#refreshErr')));
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  M.refresh = 'ok';
  await p.click('#refreshBtn');
  ok(await wait(() => document.getElementById('refreshErr').classList.contains('hide'), null, 5000), '4 다시 성공하면 실패 상자 사라짐');
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  // 세부창을 연 채로 갱신해도 창 안 숫자가 새 자료로 바뀐다
  M.nextSnap = snap(T1 + 60000, { stores: { active: 14 } });
  await openCard('stores');
  await p.click('#refreshBtn', { force: true }).catch(() => {});
  await p.evaluate(() => document.getElementById('refreshBtn').click());
  ok(await wait(() => (document.querySelector('[data-k="stores.active"]') || {}).innerText === '14곳', null, 5000), '3 세부창이 열린 채 갱신되면 창 안 숫자도 바뀜');
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  await closeDv();
});

// ═══ 6. 지금 볼 것 — 조건별 있음/없음 ═══
await step('주의 목록 있음', async () => {
  M.snapshot = snap(T0, {
    stale: [{ id: 'S02', name: '육회바른연어 구의역점', last_backup_at: Date.parse('2026-11-12T03:00:00Z') },
      { id: '3040000-101-2020-00022', name: '<img src=x onerror="window.__xss=1">', last_backup_at: null }],
    rosters: { pending_over48h: 3 }, agency: { otp_max_day_7d: 60, otp_budget: 80 },
    storage: { db_bytes: 400000000, db_limit_bytes: 500000000, backup_total_chars: 240000000, backup_total_max_chars: 300000000 },
    feedback: { d7: 2, total: 7 }
  });
  M.idxBuilt = fmtDay(NOW - 15 * DAY);
  M.runs = [ghRun(null, 1, 'push', 'in_progress'), ghRun('failure', 3), ghRun('success', 30, 'schedule')];
  M.app = false;
  await reloadDash();
  const keys = await p.$$eval('#attBody [data-att]', ls => ls.map(l => l.getAttribute('data-att')));
  for (const kk of ['stale', 'pending48', 'otp', 'db', 'idx', 'deploy', 'app', 'feedback']) ok(keys.includes(kk), `5 주의 항목 ${kk} 있음 ${JSON.stringify(keys)}`);
  const t = async kk => (await txt(`#attBody [data-att="${kk}"]`)) || '';
  ok(/육회바른연어 구의역점 — 마지막 백업 2026-11-12/.test(await t('stale')) && /등록 후 서버 백업 없음/.test(await t('stale')), '5 멈춘 가게 이름·마지막 날짜 ' + await t('stale'));
  ok(/<img src=x/.test(await t('stale')) && !(await p.evaluate(() => window.__xss)), '5 가게 이름은 글자로만(XSS 없음)');
  ok(/3건/.test(await t('pending48')) && /72시간/.test(await t('pending48')), '5 48시간 대기 ' + await t('pending48'));
  ok(/75%/.test(await t('otp')), '5 인증 메일 75% ' + await t('otp'));
  ok(/80%/.test(await t('db')), '5 DB 80% ' + await t('db'));
  ok(keys.includes('backuptotal') && /서버 백업 저장 공간 80%/.test(await t('backuptotal')) && /240,000,000자 \/ 300,000,000자/.test(await t('backuptotal')),
    '20 서버 백업 전체 글자 수 70% 이상이면 지금 볼 것에 한 줄(2026-12 서버 필드) ' + await t('backuptotal'));
  ok((await txt('#attBody [data-att="backuptotal"] .st')) === (await txt('#attBody [data-att="db"] .st')) && !!(await txt('#attBody [data-att="db"] .st')), '20 80%는 DB 80%와 같은 단계 표식');
  ok(/15일 묵었어요/.test(await t('idx')), '5 가게 색인 15일 ' + await t('idx'));
  ok(/배포가 실패/.test(await t('deploy')), '5 최근 배포 실패');
  ok(/앱 버전을 읽지 못했어요/.test(await t('app')), '5 라이브 앱 버전');
  const shape = await p.$$eval('#attBody [data-att]', ls => ls.every(l => l.querySelector('.st') && l.querySelector('.what') && l.querySelector('.why') && l.querySelector('.next')));
  ok(shape, '5 각 줄 = 표식 + 무엇이·왜·다음 행동');
  ok(!(await p.$('#attBody .att-none')), '5 챙길 것이 있으면 "없어요" 문구 없음');
  // 카드 상태도 함께
  ok(/주의/.test((await kText('card.stores.st')) || '') && /주의/.test((await kText('card.rosters.st')) || '') && (await kText('card.rosters.sub')) === '대기 2건 · 48시간 넘음 3건', 'B1 가게·명단 카드 주의 + 48시간 보조 ' + (await kText('card.rosters.sub')));
  ok((await kText('card.mail.st')) === '주의' && (await kText('card.storage.st')) === '주의', 'B1 인증 메일 75%·DB 80% 카드 주의');
  ok(/^확인 필요 3건$/.test((await kText('card.system')) || '') && (await kText('card.system.st')) === '위험', 'B1 시스템 카드 "확인 필요 n건" ' + (await kText('card.system')));
  // 가게 이름 줄을 누르면 가게 세부창
  const btn = await p.$('#attBody [data-att="stale"] button[data-store="S02"]');
  ok(!!btn, 'B1 주의 목록의 가게 이름은 버튼');
  ok(!(await p.$('#attBody [data-att="stale"] button[data-store="3040000-101-2020-00022"]')), 'B1 가게별 자료에 없는 가게는 글자만');
  if (btn) {
    await btn.click();
    ok(await wait(() => location.hash.includes('S02') && document.getElementById('dvOverlay').classList.contains('open'), null, 3000), 'B1 주의 목록 가게 → 가게 세부창');
    await closeDv();
  }
});
await step('주의 목록 없음', async () => {
  M.snapshot = snap(T0, { agency: { otp_max_day_7d: 55, otp_budget: 80 }, storage: { backup_total_chars: 209999999, backup_total_max_chars: 300000000 } });   // 68.75%·69.99% — 70% 미만
  M.idxBuilt = fmtDay(NOW - 10 * DAY);   // 10일은 아직 괜찮다(10일 초과부터)
  M.runs = [ghRun('success', 1), ghRun('failure', 3)];   // 실패 뒤 성공했으면 알리지 않는다
  M.app = true;
  await reloadDash();
  const keys = await p.$$eval('#attBody [data-att]', ls => ls.map(l => l.getAttribute('data-att')));
  ok(keys.length === 0, '5 조건이 없으면 주의 항목 0 ' + JSON.stringify(keys));
  ok((await txt('#attBody .att-none')) === '지금 챙길 것이 없어요', '5 "지금 챙길 것이 없어요"');
  ok((await kText('card.system')) === '정상', 'B1 시스템 카드 "정상"');
});

// ═══ 7. 추이 — 점 0·1·12개 (가게 세부창의 주별 추이) ═══
await step('추이', async () => {
  M.history = [];
  await reloadDash();
  await openCard('stores');
  ok((await p.$eval('#dvBox .chart', c => c.getAttribute('data-points')).catch(() => '')) === '0', '7 점 0개');
  ok(/아직 추이가 없어요/.test((await txt('#dvBox')) || ''), '7 점 0개 문구');
  ok((await p.$$('#dvBox .chart path.ln')).length === 0, '7 점 0개면 선 없음');
  await closeDv();
  M.history = hist(1, T0);
  await reloadDash();
  await openCard('stores');
  ok(/추이는 다음 주부터 보여요/.test((await txt('#dvBox')) || ''), '7 점 1개 — 다음 주 안내');
  ok((await p.$$('#dvBox .chart path.ln')).length === 0, '7 점 1개면 선 대신 값');
  ok(/등록 가게 4곳/.test((await txt('#dvBox .chart .one')) || '') && /서버 백업 있는 가게 3곳/.test((await txt('#dvBox .chart .one')) || ''), '7 점 1개 — 값 표시 ' + (await txt('#dvBox .chart .one')));
  await closeDv();
  M.history = hist(12, T0);
  await reloadDash();
  await openCard('stores');
  const d = await p.$eval('#dvBox path.ln[data-series="stores_active"]', e => e.getAttribute('d')).catch(() => '');
  ok((d.match(/[ML]/g) || []).length === 12, '7 점 12개 — 선의 꼭짓점 12 ' + (d.match(/[ML]/g) || []).length);
  ok((await p.$$('#dvBox .chart details tbody tr')).length === 12, '7 점 12개 — 표로 보기 12줄');
  ok((await p.$$eval('#dvBox .legend span', s => s.map(x => x.textContent))).join('|') === '등록 가게|서버 백업 있는 가게', '7 두 선이면 범례');
  ok((await p.$$('#dvBox .chart svg[aria-label]')).length >= 1 && (await p.$$('#dvBox .chart svg title')).length >= 1, '7 차트 aria-label·title');
  const box = await p.$eval('#dvBox .chart svg', e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5, w: r.width }; });
  ok(box.w > 400, '7 세부창 안 차트가 창 폭에 맞음 ' + box.w);
  await p.mouse.move(box.x, box.y);
  ok(await wait(() => { const t = document.querySelector('#dvBox .chart .tip'); return t && !t.classList.contains('hide') && /곳/.test(t.innerText); }, null, 2000), '7 호버 툴팁');
  await p.mouse.move(0, 0);
  await closeDv();
});

// ═══ 7b. 값이 없으면(null) 0이 아니라 "–" ═══
await step('null 값', async () => {
  M.snapshot = snap(T0, { rosters: { approve_median_h: null }, storage: { db_bytes: null }, agency: { otp_budget: null, otp_max_day_7d: 999 } });
  await reloadDash();
  ok((await kText('card.storage')) === '–' && (await kText('card.storage.sub')) === '서버가 크기를 알려 주지 않았어요', 'B1 DB 크기를 모르면 카드 "–"·"서버가 크기를 알려 주지 않았어요"');
  ok((await kText('card.mail.sub')) === '하루 한도 – · 7일 최대 999통', 'B1 한도가 없으면 "–" ' + (await kText('card.mail.sub')));
  await openCard('rosters');
  ok((await kText('rosters.approve_median_h')) === '–', '7b 중앙값 null → "–" ' + (await kText('rosters.approve_median_h')));
  await closeDv();
  await openCard('storage');
  ok(/서버가 크기를 알려 주지 않았어요/.test((await kText('storage.db_bytes')) || ''), '7b DB 크기 null 문구');
  await closeDv();
  await openCard('mail');
  ok((await kText('agency.otp_today')) === '4통', '7b 한도 null이면 "/ 한도" 없이 ' + (await kText('agency.otp_today')));
  ok(/오전 9시부터/.test((await txt('#dvBox')) || ''), '7b 인증 메일 "오늘" 풀이');
  await closeDv();
  ok(!(await p.$('#attBody [data-att="otp"]')) && !(await p.$('#attBody [data-att="db"]')), '7b 값이 없으면 비율 주의 항목도 없음');
});

// ═══ 7c. store_series가 없는 서버(1차 형식) ═══
await step('store_series 없음', async () => {
  M.snapshot = snap(T0); M.ss = null;
  const errs = pageErrs.length;
  await reloadDash();
  ok((await kText('st.none')) === '가게별 자료는 서버를 새로 배포하면 보여요', 'B1 store_series 없으면 한 줄 ' + (await kText('st.none')));
  ok((await kText('card.stores')) === '12곳', 'B1 카드는 그대로');
  await p.goto(PAGE + '#v=' + encodeURIComponent('store:S01'));
  await dashReady();
  ok(await wait(() => /서버를 새로 배포하면 보여요/.test((document.getElementById('dvBox') || {}).innerText || ''), null, 4000), 'B2 가게 세부창 주소로 와도 안내 한 줄');
  await closeDv();
  ok(pageErrs.length === errs, 'B1 store_series 없어도 페이지 오류 0 ' + JSON.stringify(pageErrs.slice(errs)));
  // 26주 상한
  M.ss = series(30);
  await reloadDash();
  await p.click('#stBody [data-store="S01"]');
  await wait(() => location.hash.includes('S01'), null, 3000);
  ok((await p.$$('#sdWeeks tbody tr')).length === 26, 'B2 주별 표 최대 26주 ' + (await p.$$('#sdWeeks tbody tr')).length);
  await closeDv();
  M.ss = series();
  await reloadDash();
});

// ═══ 8. 가로 넘침·높이·캡처 ═══
await step('가로 넘침', async () => {
  M.snapshot = snap(T0, { stale: [{ id: 'S02', name: '육회바른연어 구의역점', last_backup_at: T0 - 20 * DAY }, { id: 'S03', name: '하늘김밥', last_backup_at: T0 - 12 * DAY }],
    rosters: { pending_over48h: 1 } });
  M.history = hist(10, T0);
  M.ss = series(9, [...STORES.slice(0, 11), { id: 'S12', name: '아주아주긴가게이름이들어가는경우를시험하는음식점본점지점', district: '경상남도 창원시 마산합포구', reg: 200, kind: 'grow' }]);
  M.runs = [ghRun('success', 2), ghRun('success', 30, 'schedule')];
  await reloadDash();
  for (const w of [360, 768, 1280]) {
    await p.setViewportSize({ width: w, height: 900 });
    await p.waitForTimeout(400);
    const o = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    ok(o.sw <= o.iw, `8 ${w}폭 첫 화면 가로 넘침 0 (${o.sw}/${o.iw})`);
    await p.click('#stBody [data-store="S01"]');
    await wait(() => document.getElementById('dvOverlay').classList.contains('open'), null, 3000);
    await p.waitForTimeout(250);
    const o2 = await p.evaluate(() => { const ov = document.getElementById('dvOverlay'); const b = document.getElementById('dvBox'); return { sw: ov.scrollWidth, cw: ov.clientWidth, bw: b.getBoundingClientRect().width, iw: window.innerWidth, inner: Math.max(...Array.from(b.querySelectorAll('*')).map(e => e.getBoundingClientRect().right)) }; });
    ok(o2.sw <= o2.cw && o2.inner <= o2.iw + 0.5, `8 ${w}폭 가게 세부창 가로 넘침 0 ${JSON.stringify(o2)}`);
    if (w === 360) ok(o2.bw >= 358, 'B2 폰 폭에서 세부창은 화면 전체 ' + o2.bw);
    if (w === 1280) ok(o2.bw <= 880, 'B2 PC에서 세부창은 최대 880px ' + o2.bw);
    await closeDv();
  }
  await p.setViewportSize({ width: 1280, height: 900 });
  await p.waitForTimeout(300);
  const h = await p.evaluate(() => document.documentElement.scrollHeight);
  ok(h <= 1350, 'B1 1280폭 첫 화면 높이 ≤ 한 화면 반(1350px) ' + h);
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await p.screenshot({ path: path.join(SHOTS, 'first-1280.png'), fullPage: true });
    await p.click('#stBody [data-store="S02"]');
    await wait(() => document.getElementById('dvOverlay').classList.contains('open'), null, 3000); await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(SHOTS, 'store-1280.png') });
    await p.emulateMedia({ colorScheme: 'dark' }); await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(SHOTS, 'store-1280-dark.png') });
    await closeDv();
    await p.screenshot({ path: path.join(SHOTS, 'first-1280-dark.png'), fullPage: true });
    await p.emulateMedia({ colorScheme: 'light' });
    await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(SHOTS, 'first-390.png'), fullPage: true });
    await p.click('#stBody [data-store="S01"]');
    await wait(() => document.getElementById('dvOverlay').classList.contains('open'), null, 3000); await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(SHOTS, 'store-390.png') });
    await p.evaluate(() => { document.getElementById('dvOverlay').scrollTop = 600; }); await p.waitForTimeout(200);
    await p.screenshot({ path: path.join(SHOTS, 'store-390-scrolled.png') });
    await closeDv();
    await p.setViewportSize({ width: 1280, height: 900 });
  }
});

// ═══ 9. 다크 모드 글자 대비 ═══
async function contrast(sels, label) {
  for (const scheme of ['dark', 'light']) {
    await p.emulateMedia({ colorScheme: scheme });
    await p.waitForTimeout(200);
    const res = await p.evaluate(sels => {
      const parse = s => { const m = /rgba?\(([^)]+)\)/.exec(s || ''); if (!m) return null; const a = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: a[0], g: a[1], b: a[2], a: a.length > 3 ? a[3] : 1 }; };
      const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
      const bgOf = e => { for (let x = e; x; x = x.parentElement) { const c = parse(getComputedStyle(x).backgroundColor); if (c && c.a > 0.5) return c; } return { r: 255, g: 255, b: 255 }; };
      const out = [];
      for (const s of sels) {
        const e = document.querySelector(s); if (!e) { out.push({ s, miss: true }); continue; }
        const cs = getComputedStyle(e);
        const fg = parse(e instanceof SVGElement ? cs.fill : cs.color);
        const bg = bgOf(e);
        if (!fg) { out.push({ s, miss: true }); continue; }
        const L1 = lum(fg), L2 = lum(bg);
        out.push({ s, ratio: (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05) });
      }
      return out;
    }, sels);
    for (const r of res) {
      if (r.miss) { ok(false, `9 ${label} ${scheme} ${r.s} 요소 없음`); continue; }
      ok(r.ratio >= 4.5, `9 ${label} ${scheme} ${r.s} 대비 ${r.ratio.toFixed(2)} ≥ 4.5`);
    }
  }
  await p.emulateMedia({ colorScheme: 'light' });
}
await step('대비', async () => {
  M.snapshot = snap(T0, { stale: [{ id: 'S02', name: '육회바른연어 구의역점', last_backup_at: T0 - 20 * DAY }], agency: { otp_max_day_7d: 75, otp_budget: 80 } });
  M.ss = series();
  await reloadDash();
  await contrast(['body', '#asOf', 'h1', '.sec-card h2', '.foot-note', '#refreshBtn', '#logoutBtn', '.ocard .lbl', '.ocard .big', '.ocard .sub', '.ocard .more',
    '.st.good', '.st.warn', '.st.crit', '.att .what', '.att .why', '.att .next', '.linkbtn', '.st-row .nm b', '.st-row .nm small', '.st-row .lb', '.st-row .lb.stop', '.st-row .rs small',
    '.st-head span', '.explain', '#secMgmt .btn'], '첫 화면');
  await openCard('rosters');
  await contrast(['#dvTitle', '#dvClose', '.tile .lbl', '.tile .val', '.tile .sub', '.mini td', '.mini thead th', '.c-title', '.chart text.ax'], '세부창');
  await closeDv();
  await p.click('#stBody [data-store="S01"]');
  await wait(() => document.getElementById('dvOverlay').classList.contains('open'), null, 3000);
  await contrast(['.sd-head', '.wtable td', '.wtable td small', '.st.good'], '가게 세부창');
  await closeDv();
});

// ═══ 10. 외부 확인 실패에도 페이지 오류 0 ═══
await step('외부 실패', async () => {
  M.gh = 'fail'; M.idxBuilt = null; M.app = false; M.relay = 'abort';
  await reloadDash();
  ok(/확인 필요 3건/.test((await kText('card.system')) || '') && (await kText('card.system.sub')) === '앱 – · 색인 –', 'B1 시스템 카드 — 확인 못 함 ' + (await kText('card.system')) + ' / ' + (await kText('card.system.sub')));
  await openCard('system');
  ok(/확인하지 못했어요/.test((await txt('[data-sys="app"] .v')) || ''), '10 앱 버전 실패 문구');
  ok(/확인하지 못했어요/.test((await txt('[data-sys="idx"] .v')) || ''), '10 가게 색인 실패 문구');
  ok(/확인하지 못했어요/.test((await txt('[data-sys="runs"] .v')) || ''), '10 배포 목록 실패 문구');
  ok(/응답하지 않았어요/.test((await txt('[data-sys="relay"] .v')) || ''), '10 중계 서버 실패 문구');
  await closeDv();
  ok(!!(await p.$('#attBody [data-att="relay"]')), '10 중계 서버 무응답은 지금 볼 것에도');
  M.gh = 'ratelimit';
  await reloadDash();
  await openCard('system');
  ok(/확인하지 못했어요/.test((await txt('[data-sys="runs"] .v')) || ''), '10 GitHub 한도 초과(403)도 "확인하지 못했어요"');
  await closeDv();
  M.gh = 'ok'; M.idxBuilt = fmtDay(NOW - 2 * DAY); M.app = true; M.relay = 'ok';
});

// ═══ 11. 서버가 아직 대시보드를 모를 때(503·404) — 기존 기능 유지 ═══
for (const mode of ['503', '404']) {
  await step('서버 준비 전 ' + mode, async () => {
    M.dash = mode; M.refresh = mode === '503' ? '503' : '404';
    await reloadDash();
    ok(await visible('#notReady') && /서버를 먼저 배포해야 보여요/.test((await txt('#notReady')) || ''), `11 ${mode} 안내 한 줄`);
    const cards = await p.$$eval('#dash [data-card]', cs => cs.filter(c => c.offsetWidth).map(c => c.getAttribute('data-card')));
    ok(JSON.stringify(cards) === '["system"]', `11 ${mode} 서버 자료 카드는 숨기고 시스템 카드만 ` + JSON.stringify(cards));
    ok(!(await visible('#secStoreTable')), `11 ${mode} 가게별 표 숨김`);
    ok((await kText('card.system')) === '정상', `11 ${mode} 시스템은 그대로`);
    await p.click('#mgRegistry');
    ok(await wait(() => /만계옥닭갈비/.test((document.getElementById('regBody') || {}).innerText || ''), null, 4000), `11 ${mode} 등록 가게 관리 그대로`);
    await p.click('#regBody button[data-idx="0"]');
    ok(await visible('#trashOverlay.open'), `11 ${mode} 휴지통 창 열림`);
    await p.click('#trashCancel');
    ok(!(await visible('#trashOverlay.open')), `11 ${mode} 휴지통 창 닫힘`);
    await closeDv();
    await p.click('#mgFeedback');
    ok(await wait(() => /좋아요/.test((document.getElementById('fbBody') || {}).innerText || ''), null, 3000), `11 ${mode} 의견 그대로`);
    await closeDv();
    await p.click('#refreshBtn');
    await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
    ok(!(await visible('#refreshErr')) && await visible('#notReady'), `11 ${mode} [지금 갱신]도 실패 상자 대신 준비 전 안내`);
  });
}

// ═══ 12. 서버가 대시보드를 모를 때 [지금 갱신]은 누적 합계를 다시 부르고, 실패하면 화면에 남긴다 ═══
await step('누적 합계 실패', async () => {
  M.dash = '503'; M.refresh = '503';
  await reloadDash();
  M.statsFail = true;
  await p.click('#refreshBtn');
  ok(await wait(() => !document.getElementById('statsErr').classList.contains('hide'), null, 5000), '12 누적 합계 실패 문구가 화면에(기본 팝업 아님)');
  M.statsFail = false;
  await wait(() => !document.getElementById('refreshBtn').disabled, null, 5000);
  M.dash = 'ok'; M.refresh = 'ok';
  await reloadDash();
});

// ═══ 13. 토큰·저장소 ═══
await step('토큰 출처', async () => {
  const withTok = reqs.filter(r => r.headers['x-admin-token'] != null);
  ok(withTok.length > 0 && withTok.every(r => r.url.startsWith(RELAY + '/api/admin/')), '13 운영자 토큰은 중계 서버 /api/admin/ 으로만 ' + [...new Set(withTok.map(r => new URL(r.url).origin))]);
  const gh = reqs.filter(r => r.url.startsWith('https://api.github.com/'));
  ok(gh.length > 0 && gh.every(r => !r.headers['x-admin-token'] && !r.headers['authorization'] && !(r.headers['referer'] || '').length), '13 GitHub 요청에는 토큰·Authorization·Referer 없음');
  const same = reqs.filter(r => r.url.startsWith(ORIGIN) && /index\.html|meta\.json/.test(r.url));
  ok(same.length > 0 && same.every(r => !r.headers['x-admin-token']), '13 같은 출처 파일 요청에 토큰 없음');
  const rel = reqs.filter(r => r.url.startsWith(RELAY + '/api/registered'));
  ok(rel.length > 0 && rel.every(r => !r.headers['x-admin-token']), '13 응답 시간 확인 요청에 토큰 없음');
  ok(reqs.every(r => !r.url.includes(TOKEN)), '13 토큰이 어떤 주소에도 안 실림');
});
await step('저장소', async () => {
  const st = await p.evaluate(() => ({ ls: Object.keys(localStorage).map(kk => kk + '=' + localStorage.getItem(kk)), ss: sessionStorage.getItem('bapjangbu_admin_token') }));
  ok(st.ls.length === 0, '14 localStorage 비어 있음(스냅샷·토큰 저장 안 함) ' + JSON.stringify(st.ls));
  ok(st.ss === TOKEN, '14 토큰은 sessionStorage에만');
});

// ═══ 14. 비밀번호가 바뀐 경우(로그인된 화면에서 401) ═══
await step('비밀번호 바뀜', async () => {
  await openCard('stores');
  M.token = 'tok-new-456';
  await p.evaluate(() => document.getElementById('refreshBtn').click());
  ok(await wait(() => getComputedStyle(document.getElementById('login')).display !== 'none' && /비밀번호가 바뀌었어요\. 새 비밀번호로 다시 들어와 주세요\./.test(document.getElementById('loginMsg').innerText), null, 5000),
    'B4 운영자 요청 401 → 로그인 화면 + "비밀번호가 바뀌었어요" ' + (await txt('#loginMsg')));
  ok(!(await p.evaluate(() => sessionStorage.getItem('bapjangbu_admin_token'))), 'B4 401이면 저장된 토큰을 지움');
  ok(!(await dvOpen()) && new URL(p.url()).hash === '', 'B4 401이면 세부창도 닫힘');
  // 저장된 (옛) 토큰으로 새로 열어도 같은 안내
  await p.evaluate(t => { sessionStorage.setItem('bapjangbu_admin_token', t); sessionStorage.setItem('bapjangbu_admin_last', String(Date.now())); }, TOKEN);
  await p.reload();
  ok(await wait(() => /비밀번호가 바뀌었어요/.test(document.getElementById('loginMsg').innerText), null, 5000), 'B4 저장된 옛 토큰으로 열면 "비밀번호가 바뀌었어요" ' + (await txt('#loginMsg')));
  ok(!(await p.evaluate(() => sessionStorage.getItem('bapjangbu_admin_token'))), 'B4 옛 토큰을 지움');
  M.token = TOKEN;
});

// ═══ 15. 30분 자동 로그아웃 ═══
const login = async () => { await p.fill('#pw', TOKEN); await p.click('#loginBtn'); await wait(() => /자료 기준 \d/.test(document.getElementById('asOf').innerText), null, 6000); await sysDone(); };
await step('자동 로그아웃(타이머)', async () => {
  await login();
  await openCard('stores');
  await p.evaluate(() => { window.__adminIdleMs = 1500; });
  await p.mouse.move(640, 10);
  await p.waitForTimeout(3200);
  ok(await wait(() => getComputedStyle(document.getElementById('login')).display !== 'none', null, 2000), 'B4 조작이 없으면 자동 로그아웃(시험용 1.5초)');
  ok(/30분 동안 쓰지 않아 로그아웃했어요/.test((await txt('#loginMsg')) || ''), 'B4 자동 로그아웃 문구 ' + (await txt('#loginMsg')));
  ok(!(await p.evaluate(() => sessionStorage.getItem('bapjangbu_admin_token'))), 'B4 자동 로그아웃하면 토큰 지움');
  ok(!(await dvOpen()), 'B4 자동 로그아웃하면 세부창도 닫힘');
  await p.evaluate(() => { window.__adminIdleMs = 0; });
});
await step('자동 로그아웃(조작하면 연장)', async () => {
  await login();
  await p.evaluate(() => { window.__adminIdleMs = 2000; });
  for (let i = 0; i < 5; i++) { await p.waitForTimeout(700); await p.keyboard.press('Shift'); }
  ok(await visible('#dash'), 'B4 키를 누르는 동안은 로그인 유지(3.5초 > 2초)');
  for (let i = 0; i < 4; i++) { await p.waitForTimeout(700); await p.mouse.wheel(0, 50); }
  ok(await visible('#dash'), 'B4 스크롤하는 동안도 로그인 유지');
  await p.evaluate(() => { window.__adminIdleMs = 0; });
});
await step('자동 로그아웃(탭 복원)', async () => {
  // 크롬 "이어서 열기"는 sessionStorage를 되살린다 — 마지막 조작 시각으로 판정
  await p.evaluate(() => sessionStorage.setItem('bapjangbu_admin_last', String(Date.now() - 31 * 60000)));
  await p.reload();
  ok(await wait(() => /30분 동안 쓰지 않아 로그아웃했어요/.test(document.getElementById('loginMsg').innerText), null, 4000), 'B4 마지막 조작이 30분보다 오래됐으면 열 때 로그아웃 ' + (await txt('#loginMsg')));
  ok(!(await p.evaluate(() => sessionStorage.getItem('bapjangbu_admin_token'))) && !(await visible('#dash')), 'B4 토큰 지우고 로그인 화면');
  await login();
  await p.evaluate(() => sessionStorage.removeItem('bapjangbu_admin_last'));
  const mark = reqs.length;
  await p.reload();
  ok(await wait(() => /30분 동안 쓰지 않아 로그아웃했어요/.test(document.getElementById('loginMsg').innerText), null, 4000), 'B4 마지막 조작 시각이 없으면 열 때 로그아웃');
  ok(adminReqs(mark).length === 0, 'B4 그때는 서버에 토큰을 보내지 않음 ' + JSON.stringify(adminReqs(mark)));
  await login();
  await p.reload();
  ok(await wait(() => /자료 기준 \d/.test(document.getElementById('asOf').innerText), null, 6000) && await visible('#dash'), 'B4 30분 안이면 새로 고쳐도 로그인 유지');
  await sysDone();
});
await step('자동 로그아웃(숨겼다 돌아옴)', async () => {
  // 탭이 숨겨져 타이머가 멈췄다 돌아온 경우 — 타이머를 기다리지 않고 돌아오는 순간 판정
  await p.evaluate(() => { window.__adminIdleMs = 120000; });
  await p.waitForTimeout(500);
  // 한도를 줄이고 같은 동기 실행 안에서 visibilitychange를 보낸 뒤 바로 본다 — 타이머가 끼어들 틈이 없다
  const out = await p.evaluate(() => {
    window.__adminIdleMs = 300;
    document.dispatchEvent(new Event('visibilitychange'));
    return getComputedStyle(document.getElementById('login')).display !== 'none' && /30분 동안 쓰지 않아/.test(document.getElementById('loginMsg').innerText);
  });
  ok(out, 'B4 돌아왔을 때(visibilitychange) 바로 판정해 로그아웃');
  await p.evaluate(() => { window.__adminIdleMs = 0; });
});

// ═══ 16. 며칠 묵은 자료의 머리 문구 · 폰 가게 표 5줄 (오케스트레이터 보강) ═══
await step('묵은 자료 머리·폰 5줄', async () => {
  const keep = M.snapshot.taken_at;
  M.snapshot.taken_at = Date.now() - 6 * DAY - 3600000;
  await p.reload();
  await login();   // 앞 묶음이 자동 로그아웃으로 끝났다
  const h = await txt('#asOf');
  ok(/\(6일 전\) · 지금 값은 \[지금 갱신\]을 눌러 보세요/.test(h), '17 자료가 하루 넘게 묵었으면 머리에 "n일 전"과 [지금 갱신] 안내 — ' + h);
  ok(!/매주 자동으로 새로 만들어요/.test(h), '17 묵은 자료 머리에는 평소 문구를 겹쳐 쓰지 않음');
  M.snapshot.taken_at = keep;
  await p.setViewportSize({ width: 390, height: 800 });
  await p.reload();
  await wait(() => /자료 기준 \d/.test(document.getElementById('asOf').innerText), null, 6000); await sysDone();
  const n = await p.$$eval('#stBody .st-row', rs => rs.filter(r => r.offsetWidth).length);
  ok(n === 5, '18 폰(390폭)에서는 가게 표 5줄 ' + n);
  ok((await txt('#stAll')) === '가게 전체 보기 (12곳)', '18 폰에서도 [가게 전체 보기 (12곳)]');
  await p.setViewportSize({ width: 1280, height: 900 });
});

ok(dialogs === 0, '15 기기 기본 팝업 0회 ' + dialogs);
ok(pageErrs.length === 0, '16 페이지 오류 0 ' + JSON.stringify(pageErrs.slice(0, 3)));

// ═══ 19. 보안 정책(CSP) — 실제로 돌려 본 결과(정적 검사는 맨 앞 19번) ═══
{
  ok(cspViol.length === 0, '19 실제로 돌려 본 내내 CSP 위반 0건 ' + JSON.stringify(cspViol.slice(0, 3)));
  // 운영자 토큰이 나가는 곳은 중계 서버뿐(CSP가 막지 않는 같은 주소 요청에도 싣지 않음 — 위 4번과 같은 계약을 전체 기록으로 다시 본다)
  const leaked = reqs.filter(r => r.headers['x-admin-token'] && !r.url.startsWith(RELAY + '/')).map(r => r.url);
  ok(leaked.length === 0, '19 운영자 토큰은 중계 서버 요청에만 ' + JSON.stringify(leaked.slice(0, 3)));
}

await browser.close();
srv.close();
console.log(`admin-dash: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
