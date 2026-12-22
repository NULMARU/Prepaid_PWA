// 1.0 하니스 공용 도구 — 정적 서버·결과 집계·기기(브라우저 컨텍스트)·화면 조작·고정 자료 만들기.
//   server-gone.e2e.mjs · mode.e2e.mjs · terms.e2e.mjs · inbox-check.e2e.mjs가 함께 쓴다(기존 하니스는 이 파일을 쓰지 않는다).
//   ⚠️ 약관 판(termsVer)·고정 문구는 harness/service-stage.json 한 곳에서 읽는다 — 글자로 박지 않는다.
//   ⚠️ harness/lib/service-stage.mjs(다른 작업자가 만들 수 있는 이름)와 겹치지 않게 이 파일은 v1-fixtures.mjs다.
import http from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STAGE = JSON.parse(readFileSync(join(ROOT, 'harness/service-stage.json'), 'utf8'));
export const TERMS_VER = STAGE.termsVer;
export const DAY = 86400000;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const kstDate = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
// 한국 시각 'YYYY-MM-DD HH:mm' → epoch ms
export const kstAt = (dateStr, hhmm = '10:00') => Date.parse(`${dateStr}T${hhmm}:00+09:00`);

// ── 정적 서버 (APP_HTML=<경로>면 index.html만 그 사본으로) ──
export async function startStatic(appHtml) {
  const srv = http.createServer((req, res) => {
    const p = req.url.split('?')[0]; const file = p === '/' ? '/index.html' : p;
    try {
      const body = (appHtml && file === '/index.html') ? readFileSync(appHtml) : readFileSync(ROOT + decodeURIComponent(file));
      res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (_) { res.writeHead(404); res.end('nf'); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, base: 'http://127.0.0.1:' + srv.address().port + '/' };
}
// 비교 기준 앱(beta.65 라이브 태그)의 index.html을 스크래치로 꺼낸다 — git은 읽기만(show).
// 앱 파일(경로)의 약관 판 — 판이 다른 비교 기준 앱에는 그 앱의 판에 동의한 장부를 줘야 약관 창이 화면을 막지 않는다(L7, 판 2026-12c).
export const termsVerOfFile = f => (String(readFileSync(f, 'utf8')).match(/const TERMS_VER='([^']*)'/) || [])[1];
export function baselineHtml(tag = process.env.BASELINE_TAG || 'live-beta65') {
  if (process.env.BASELINE_HTML) return process.env.BASELINE_HTML;
  const dir = join(tmpdir(), 'bapjangbu-v1-baseline'); mkdirSync(dir, { recursive: true });
  const out = join(dir, `index.${tag}.html`);
  if (!existsSync(out)) writeFileSync(out, execFileSync('git', ['-C', ROOT, 'show', `${tag}:index.html`], { maxBuffer: 64 << 20 }));
  return out;
}

// ── 결과 집계 ──
//   단언마다 이름을 붙이고, v1:true(1.0 새 동작이 있어야 통과) / v1:false(지금 앱에서도 지켜져야 함)를 표시한다.
//   지금 앱(HEAD 사본)에서 v1:false 단언이 실패하면 하니스 결함(또는 실제 회귀)이다 — 끝에 따로 센다.
export function makeReporter(title) {
  const R = { pass: 0, fail: 0, fails: [], sc: '', cat: { v1: { p: 0, f: 0 }, now: { p: 0, f: 0 } }, nowFails: [] };
  R.ok = (cond, name, opt = {}) => {
    const v1 = opt.v1 !== false; const t = `[${R.sc}] ${name}`;
    const c = R.cat[v1 ? 'v1' : 'now'];
    if (cond) { R.pass++; c.p++; console.log('✅ ' + t); } else { R.fail++; c.f++; R.fails.push((v1 ? '' : '[지금도] ') + t); if (!v1) R.nowFails.push(t); console.log('❌ ' + t); }
    return !!cond;
  };
  R.now = (cond, name) => R.ok(cond, name, { v1: false });
  const ONLY = (process.env.ONLY || '').split(',').map(x => x.trim()).filter(Boolean);
  R.scenario = async (name, fn) => {
    if (ONLY.length && !ONLY.includes(name)) return;
    R.sc = name; console.log(`\n── ${name} ──`);
    try { await fn(); } catch (e) { R.ok(false, '시나리오가 도중에 멈춤(그 뒤 단언은 돌지 못함) — ' + String(e && e.message || e).split('\n')[0].slice(0, 220)); }
  };
  R.finish = () => {
    console.log(`\n${title}`);
    if (R.fails.length) { console.log('실패 목록:'); R.fails.forEach(f => console.log('  - ' + f)); }
    console.log(`새 동작 단언: 통과 ${R.cat.v1.p} / 실패 ${R.cat.v1.f} · 지금도 지켜야 할 단언: 통과 ${R.cat.now.p} / 실패 ${R.cat.now.f}`);
    console.log(`통과 ${R.pass} / 실패 ${R.fail}`);
    return R.fail ? 1 : 0;
  };
  return R;
}

// ── 기기(브라우저 컨텍스트) ──
//   opts: relay(목), viewport, clockAt(ms — 그 시각에서 흐르는 가짜 시계), storageState(복제할 고정 자료), init(문자열 — 앱보다 먼저 도는 스크립트),
//         probeFail(같은 출처 HEAD 연결 확인도 끊음 — 와이파이 자체가 끊긴 날), allowConsole(정규식 배열)
export async function newDevice(browser, base, name, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 412, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul', acceptDownloads: true, serviceWorkers: 'block', storageState: opts.storageState || undefined });
  const d = { name, ctx, errors: [], consoleErrors: [], dialogs: [], leaks: [], files: [], api: [], override: null, probe: [] };
  if (opts.init) await ctx.addInitScript(opts.init);
  await ctx.route(() => true, async route => {
    const req = route.request(); const url = req.url();
    if (url.startsWith(base)) {
      const pth = new URL(url).pathname;
      if (req.method() === 'HEAD') { d.probe.push(pth + (opts.probeFail ? ' (끊음)' : '')); if (opts.probeFail) return route.abort('internetdisconnected'); }
      return route.continue();
    }
    let pth = ''; try { pth = new URL(url).pathname; } catch (e) {}
    if (pth.startsWith('/api/')) {
      d.api.push({ method: req.method(), path: pth, query: new URL(url).search, at: Date.now() });
      if (d.override && (await d.override(route, pth))) return;
      if (opts.relay) return opts.relay.handle(route, name);
      return route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"harness: no relay"}' });
    }
    d.leaks.push(url); return route.abort('blockedbyclient');
  });
  const page = await ctx.newPage(); d.page = page; page.setDefaultTimeout(12000);
  if (opts.clockAt) await page.clock.install({ time: opts.clockAt });
  page.on('pageerror', e => d.errors.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text()) && !(opts.allowConsole || []).some(re => re.test(m.text()))) d.consoleErrors.push(m.text().slice(0, 200)); });
  page.on('dialog', async dg => { d.dialogs.push({ type: dg.type(), message: dg.message() }); if (dg.type() === 'prompt') return dg.dismiss().catch(() => {}); return dg.accept().catch(() => {}); });
  page.on('download', async dl => { try { d.files.push({ name: dl.suggestedFilename(), text: readFileSync(await dl.path(), 'utf8'), at: Date.now() }); } catch (e) { d.files.push({ name: 'ERR', text: '', at: Date.now() }); } });
  d.apiSince = i => d.api.slice(i);
  return d;
}

// ── 잠금·화면 ──
const lockStateFn = () => { const H = window.__prepaidTestHooks; return H && H.lockState ? H.lockState() : null; };
export async function typePin4(page) {
  await page.waitForSelector('[data-a="pin-key"]', { timeout: 20000 });
  await page.waitForFunction(() => { const H = window.__prepaidTestHooks; return !H || !H.lockState || !(H.lockState().pinKeyGuardLeft > 0); }, null, { timeout: 5000 }).catch(() => {});
  for (const k of '1234') { await page.locator(`[data-a="pin-key"][data-key="${k}"]`).click(); await sleep(110); }
  await page.waitForFunction(() => { const H = window.__prepaidTestHooks; return !H || !H.lockState || H.lockState().pinLen === 0; }, null, { timeout: 15000 }).catch(() => {});
  await sleep(250);
}
export const awaitUnlocked = page => page.waitForFunction(() => { const H = window.__prepaidTestHooks; return !!H && H.lockState && H.lockState().locked === false; }, null, { timeout: 20000 });
// LF-2(L2): 잠금을 풀면 주 1회 백업 창이 뜰 수 있다(백업이 오래된 가게). 그 창을 단언하지 않는 검사는 창이 화면을 덮어 다음 클릭을 막지 않게 [나중에]로 치운다.
//   창을 보려는 검사만 unlock(page, { keepAsk: true })로 둔다. 창은 판정이 서야 뜨므로(서버 백업이 실패한 가게는 실패가 기록된 뒤) due를 두 번 본다.
export const ASK_TITLE = '백업 파일을 만들 때가 됐어요';
export const askDue = page => page.evaluate(() => { const H = window.__prepaidTestHooks; try { const n = (H && H.v1Meta && H.v1Meta().backupNag) || {}; if (n.laterUntil && n.laterUntil > Date.now()) return false; return !!(H && H.guardStatus && H.guardStatus().ask && H.guardStatus().ask.due); } catch (e) { return false; } }).catch(() => false);
export const askOpen = page => page.evaluate(t => { const e = document.querySelector('.choice-modal #choiceTitle'); return !!e && e.innerText.includes(t); }, ASK_TITLE).catch(() => false);
// 치운 횟수 — 창이 뜨면 안 되는 하니스(방금 만든 장부)는 끝에 assertNoAsk(R)로 0건을 단언한다. 창이 뜨는 것이 맞는 검사는 allowed로 횟수와 이유를 명시한다.
export const askStats = { n: 0, texts: [] };
export function assertNoAsk(R, allowed = 0, why = '') {
  const okc = askStats.n === allowed;
  R.ok(okc, `[unlock이 말없이 치운 주 1회 백업 창] ${allowed}건이어야 한다${why ? ' (' + why + ')' : ''} — ${askStats.n}건 ${okc ? '' : JSON.stringify(askStats.texts.slice(0, 4))}`, { v1: false });
}
export async function dismissBackupAsk(page) {
  // 잠금을 풀 때 도는 조용한 서버 백업이 끝나야(실패 기록까지) 창이 설지 정해진다 — 느리게 실패하는 서버(응답 없음 등)에서도 창이 나중에 덮치지 않게 끝나기를 잠깐 기다린다(옛 앱은 이 훅이 없어 건너뛴다).
  for (let i = 0; i < 60; i++) { const busy = await page.evaluate(() => { const H = window.__prepaidTestHooks; return !!(H && H.askState && (H.askState().silent || H.askState().cloudRunning)); }).catch(() => false); if (!busy) break; await sleep(250); }
  let due = await askDue(page); if (!due) { await sleep(450); due = await askDue(page); }
  if (!due && !(await askOpen(page))) return false;
  const got = await page.waitForFunction(t => { const e = document.querySelector('.choice-modal #choiceTitle'); return !!e && e.innerText.includes(t); }, ASK_TITLE, { timeout: 3500 }).then(() => true, () => false);
  if (!got) return false;
  askStats.n++; askStats.texts.push(await page.locator('.choice-modal').innerText().then(t => t.replace(/\s+/g, ' ').slice(0, 90)).catch(() => ''));
  await page.locator('.choice-modal [data-a="choice-pick"][data-val="later"]').click(); await sleep(250); return true;
}
export async function unlock(page, opts = {}) {
  await page.waitForSelector('.cust-screen, [data-a="pin-key"]', { timeout: 20000 });
  if (await page.locator('[data-a="lock-to-pin"]').count()) { await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]'); }
  await typePin4(page); await awaitUnlocked(page); await sleep(300);
  if (await page.locator('[data-a="guide-dismiss"]').count()) await page.locator('[data-a="guide-dismiss"]').click();
  if (!opts.keepAsk) await dismissBackupAsk(page);
}
export const isLocked = page => page.evaluate(lockStateFn).then(s => !!(s && s.locked)).catch(() => false);
export async function lockNow(page) {
  await goHome(page);
  await page.locator('[data-a="hand-to-customer"]').first().click(); await page.waitForSelector('.cust-screen', { timeout: 8000 });
}
export async function reloadUnlock(page, opts = {}) { await page.reload({ waitUntil: 'load' }); await unlock(page, opts); }
export async function goHome(page) { const t = page.locator('[data-a="screen"][data-screen="home"]'); if (await t.count()) { await t.click(); await sleep(250); } }
export async function goSettings(page) { await page.locator('[data-a="screen"][data-screen="settings"]').click(); await page.waitForSelector('.fold-head'); await sleep(150); }
export async function openCard(page, key) { const h = page.locator(`.fold-head[data-card="${key}"]`); await h.waitFor({ timeout: 8000 }); if ((await h.getAttribute('aria-expanded')) === 'false') { await h.click(); await sleep(150); } }
export const cardSummary = (page, key) => page.locator(`.fold-head[data-card="${key}"] .section-kicker`).innerText().then(s => s.replace(/\s+/g, ' ').trim()).catch(() => '');
export const appText = page => page.evaluate(() => { const a = document.querySelector('#app'); return a ? a.innerText.replace(/\s+/g, ' ') : ''; }).catch(() => '');
export const pillTxt = page => page.locator('.pill').allInnerTexts().then(a => a.map(s => s.replace(/\s+/g, ' ').trim())).catch(() => []);
export const choiceTitle = page => page.locator('.choice-modal #choiceTitle').innerText().then(s => s.trim()).catch(() => '');
export const choiceText = page => page.locator('.choice-modal').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
export async function pickVal(page, v) { await page.locator(`.choice-modal [data-a="choice-pick"][data-val="${v}"]`).click(); await sleep(250); }
// 계약서에 data-val이 없는 창 — 버튼 글자로 고른다(보고서 표에 남김).
export async function pickText(page, text) { const b = page.locator('.choice-modal [data-a="choice-pick"]', { hasText: text }).first(); if (!(await b.count())) return false; await b.click(); await sleep(250); return true; }
export const toastText = page => page.locator('.toast').innerText().then(s => s.replace(/\s+/g, ' ').trim()).catch(() => '');
export async function waitToast(page, re, ms = 6000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = await toastText(page); if (re.test(t)) return t; await sleep(100); } return await toastText(page); }
export const waitFile = async (d, n, ms = 20000) => { const t0 = Date.now(); while (d.files.length < n && Date.now() - t0 < ms) await sleep(80); return d.files[n - 1]; };
export const scrollFit = page => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));

// ── IndexedDB ──
export const readDb = page => page.evaluate(() => new Promise((resolve, reject) => {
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
export const putMeta = (page, kv) => page.evaluate(kv2 => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const t = r.result.transaction('meta', 'readwrite'); Object.entries(kv2).forEach(([k, v]) => { if (v === undefined) t.objectStore('meta').delete(k); else t.objectStore('meta').put({ key: k, value: v }); }); t.oncomplete = () => res(true); t.onerror = () => rej(t.error); }; }), kv);
// 1.0 고정 자료 시드 — 이미 동의한 판(+ 첫 기록 알림을 이미 한 기기). 다른 시나리오의 창이 화면을 덮지 않게.
export const v1Seed = (extra = {}) => ({ termsAgreedVer: TERMS_VER, backupNag: { told: true }, ...extra });

// ── 처음 설정 ──
export async function searchNameOnly(page, kind = 'setup') {
  const old = `#dongBlock-${kind} .idx-block[data-state="need-region"] [data-a="idx-old"]`;
  await page.click(kind === 'setup' ? '[data-a="setup-store-search"]' : '[data-a="relay-search-stores"]');
  await page.waitForSelector(old, { timeout: 8000 });
  await page.click(old);
}
// LF-1(L1, 2026-12-21): 처음 설정은 **한 길**(환영 → 가게 이름 → 약관 → 비밀번호 → 완료)이다. 공공기관 명단 받기는 설정을 마친 뒤 [공공기관 명단 받기 켜기](enable-start)로 거치는 절차(1/3·2/3·3/3 → [켜기]).
//   예전 도우미 이름(toStoreSearch·pickStoreBySearch·finishRegBranch)은 그대로 두고 **새 길로 돌게** 했다 — 등록 가게가 필요한 검사는 모두 "기기에서 시작 → 켜기"로 만든다.
// '이 기기에서만 쓰기'로 처음부터 끝까지 — 가게 이름 → 마지막 화면(약관) → 비밀번호 두 번. 끝나면 완료 안내(guide) 화면이다.
export async function finishLocalByName(page, base, name) {
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName', { timeout: 15000 });
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.waitForSelector('#setupLocalName', { timeout: 15000 });
  await page.fill('#setupLocalName', name);
  await page.click('[data-a="setup-local-name-next"]');
  await page.waitForSelector('[data-a="setup-local-complete"]', { timeout: 8000 });
  await page.check('#setupTermsChk');
  await page.click('[data-a="setup-local-complete"]');
  await typePin4(page); await typePin4(page);
  await awaitUnlocked(page); await sleep(800);
  return true;
}
// 완료 안내(또는 설정 카드)의 [공공기관 명단 받기 켜기] → 켜는 절차 1/3(가게 찾기).
export async function startEnableFlow(page) {
  await page.locator('[data-a="enable-start"]').first().click();
  await page.waitForSelector('#setupStoreName', { timeout: 10000 });
}
// 새 설치 → 기기에서 시작(가게 이름 = name) → 켜는 절차 1/3. 예전에는 첫 화면이 곧 1/3이었다.
export async function toStoreSearch(page, base, name = SHOP) {
  await finishLocalByName(page, base, name);
  await startEnableFlow(page);
}
// 검색으로 가게를 골라 확인 화면(C-1)까지. idx: 결과 몇 번째. name: 기기에서 시작할 때 적는 가게 이름(기본 = 시험판식당).
export async function pickStoreBySearch(page, base, shop, idx = 0, name = SHOP) {
  await toStoreSearch(page, base, name);
  await page.fill('#setupStoreName', shop); await searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); await sleep(500);
  await page.locator('[data-a="setup-store-pick"]').nth(idx).click();
  await page.waitForSelector('.setup-selected, [data-a="setup-next"]', { timeout: 10000 });
  await sleep(300);
}
// 켜는 절차: [다음] → 2/3 → 3/3 → [켜기](체크 cloud: true면 켠 채·false면 끄고). 끝나면 완료 안내(성공) 또는 홈(실패)이다. 비밀번호는 이미 설정을 마칠 때 정했다.
export async function finishRegBranch(page, { cloud = true } = {}) {
  await page.locator('[data-a="setup-next"]').first().click();
  await page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 });
  await page.locator('[data-a="agency-add-all"][data-ctx="setup"]').click().catch(() => {});
  await page.click('[data-a="setup-to-contact"]');
  await page.waitForSelector('#enableGoBtn', { timeout: 8000 });
  if (!cloud) await page.uncheck('#enableCloudChk');
  await page.click('#enableGoBtn');
  await page.waitForSelector('#enableGoBtn', { state: 'detached', timeout: 25000 });
  await sleep(800);
}
// "기기에서 시작 → 켜기" 한 번에: 등록 가게를 만든다. 등록 가게가 필요한 검사는 이 도우미 하나로.
export async function setupThenEnable(page, base, { shop = SHOP, name = SHOP, idx = 0, cloud = true } = {}) {
  await pickStoreBySearch(page, base, shop, idx, name);
  await finishRegBranch(page, { cloud });
}
export async function dismissGuide(page) { if (await page.locator('[data-a="guide-dismiss"]').count()) { await page.locator('[data-a="guide-dismiss"]').click(); await sleep(200); } }

// ── 장부 작업 ──
export async function addEmployee(page, { dept = '총무과', name = '홍길동', open = '30000' } = {}) {
  await goSettings(page); await openCard(page, 'enroll-manual');
  await page.click('[data-a="add-employee"]');
  await page.fill('#empDept', dept); await page.fill('#empName', name); await page.fill('#empOpen', open);
  const t0 = Date.now(); await page.click('[data-a="save-employee"]');
  await page.waitForFunction(() => !document.querySelector('#empName'), null, { timeout: 8000 }).catch(() => {});
  return Date.now() - t0;
}
export async function expandHomeGroups(page) { for (let i = 0; i < 10; i++) { const c = page.locator('.group-head[aria-expanded="false"]'); if (!(await c.count())) break; await c.first().click(); await sleep(80); } }
export async function drawSig(page, sel) {
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + 30, b.y + b.height * 0.6); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.3, { steps: 6 });
  await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.7, { steps: 6 }); await page.mouse.up();
}
// 사용 등록(서명) → 증표가 뜰 때까지 걸린 시간(ms)
export async function doUse(page, empId, amount = '9000') {
  await goHome(page); await expandHomeGroups(page);
  await page.locator(`[data-a="use"][data-id="${empId}"]`).first().click();
  await page.waitForSelector('#useAmount'); await page.fill('#useAmount', amount);
  await drawSig(page, '#signCanvas');
  const t0 = Date.now(); await page.click('[data-a="save-use"]');
  await page.waitForSelector('.receipt-modal', { timeout: 10000 });
  const ms = Date.now() - t0;
  await page.locator('.receipt-modal [data-a="receipt-close"]').click().catch(() => {}); await sleep(300);
  return ms;
}
export async function doTopup(page, empId, amount = '10000') {
  await goSettings(page); await openCard(page, 'employees');
  const mh = page.locator('.mgr-head').first(); if (await mh.count()) { if ((await mh.locator('.mgr-toggle').innerText().catch(() => '')).includes('▶')) { await mh.click(); await sleep(150); } }
  const tog = page.locator(`[data-a="toggle-emp"][data-id="${empId}"]`); await tog.waitFor({ timeout: 8000 });
  if ((await tog.getAttribute('aria-expanded')) !== 'true') await tog.click();
  await page.locator(`[data-a="topup"][data-id="${empId}"]`).first().click();
  await page.waitForSelector('#topupAmount'); await page.fill('#topupAmount', amount);
  const before = (await readDb(page)).transactions.length;
  const t0 = Date.now(); await page.click('[data-a="save-topup"]');
  await page.waitForFunction(n => new Promise(res => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const q = r.result.transaction('transactions').objectStore('transactions').count(); q.onsuccess = () => res(q.result > n); }; }), before, { timeout: 8000, polling: 50 });
  const ms = Date.now() - t0;
  await sleep(300); if (await page.locator('[data-a="close-modal"]').count()) await page.locator('[data-a="close-modal"]').first().click().catch(() => {});
  return ms;
}
// 손님 셀프 조회: 잠금(손님 화면) → 이름 입력 → 결과에 그 이름이 보일 때까지(ms)
export async function custLookupMs(page, name = '홍길동') {
  await lockNow(page);
  await page.waitForSelector('#custSearchInput');
  const t0 = Date.now(); await page.fill('#custSearchInput', name);
  await page.waitForFunction(n => { const a = document.querySelector('.cust-screen'); return !!a && a.innerText.includes(n) && (!!document.querySelector('[data-a="cust-confirm"]') || !!document.querySelector('[data-a="cust-pick"]')); }, name, { timeout: 8000, polling: 30 });
  return Date.now() - t0;
}
// [지금 백업하기] — 서버 단계가 있으면 지나가고, 내 보관 선택창에서 [이 기기에 저장] → 파일. 처음이면 암호를 정한다.
//   돌려주는 것: { ms(선택창에서 '저장'을 누른 뒤 파일까지), file, serverText(파일 단계 전 창·토스트 글) }
export async function backupNowFile(d, pw = 'demo-v1-pass-2099') {
  const { page } = d;
  await goSettings(page); await openCard(page, 'ledger');
  const n0 = d.files.length;
  await page.locator('[data-a="backup-now"]').first().click();
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="save"]', { timeout: 40000 });
  const serverText = (await choiceText(page)) + ' | ' + (await toastText(page));
  const t0 = Date.now(); await pickVal(page, 'save');
  const passAsk = await page.waitForSelector('#keyPass1, .choice-modal #passWrite', { timeout: 1500 }).then(() => true, () => false);
  if (passAsk && await page.locator('#keyPass1').count()) {
    await page.fill('#keyPass1', pw); if (await page.locator('#keyPass2').count()) await page.fill('#keyPass2', pw);
    await page.click('[data-a="pass-ok"]');
    await page.waitForSelector('.choice-modal #passWrite', { timeout: 20000 }); await pickVal(page, 'ok');
  }
  const file = await waitFile(d, n0 + 1);
  const ms = Date.now() - t0;
  await page.waitForSelector('.choice-modal', { timeout: 8000 }).catch(() => {});
  if (await page.locator('.choice-modal [data-val="yes"]').count()) await pickVal(page, 'yes');
  return { ms, file, serverText };
}
export function openPassFile(text, pw) {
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
// 처음 설정 화면에서 백업 파일로 되찾기(1/3 [직접 입력할게요] 화면의 되찾기 글씨) → 비교 창 → 결과 창 → 새 비밀번호.
//   돌려주는 것: 비교 창에서 [되돌리기]를 누른 뒤 결과 창까지 걸린 시간(ms)
export async function restoreOnFreshDevice(d, base, fileText, pw = 'demo-v1-pass-2099') {
  const { page } = d;
  // LF-1: 새 기기의 첫 화면은 가게 이름 — 되찾기 글씨는 그 아래에 있다.
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName', { timeout: 15000 });
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.waitForSelector('#setupLocalName, #setupStoreName, [data-a="setup-mode-reg"]', { timeout: 15000 });
  // 옛 판 앱(live-beta68 이하 — 가게 이름 화면이 첫 화면이 아니다)으로도 같은 일을 한다: 방식 고르기 → 1/3 → [직접 입력할게요] 화면의 되찾기 글씨.
  if (!(await page.locator('#setupLocalName').count())) {
    if (await page.locator('[data-a="setup-mode-reg"]').count()) await page.click('[data-a="setup-mode-reg"]');
    await page.waitForSelector('#setupStoreName', { timeout: 15000 });
    if (await page.locator('[data-a="setup-manual-toggle"]').count()) { await page.click('[data-a="setup-manual-toggle"]'); await page.waitForSelector('#setupManualName'); }
  }
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.click('[data-a="welcome-restore"]')]);
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(fileText, 'utf8') });
  if (await page.waitForSelector('#keyPass1', { timeout: 8000 }).then(() => true, () => false)) { await page.fill('#keyPass1', pw); await page.click('[data-a="pass-ok"]'); }
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="go"]', { timeout: 20000 });
  const t0 = Date.now(); await pickVal(page, 'go');
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="ok"]', { timeout: 20000 });
  const ms = Date.now() - t0;
  await pickVal(page, 'ok');
  await typePin4(page); await typePin4(page); await awaitUnlocked(page); await sleep(800);
  await dismissGuide(page);
  return ms;
}

// ── 가상 가게(실명 없음) ──
export const RID = '3040000-101-2099-00091';
export const RID2 = '3040000-101-2099-00092';
export const SHOP = '시험판식당';
export const ADDR = '서울특별시 광진구 아차산로 300, 1층 (구의동)';
export const ROWS = [
  { restaurant_id: RID, name: SHOP, address: ADDR, status: '영업/정상', tel: '', zip: '05000' },
  { restaurant_id: RID2, name: SHOP + ' 2호점', address: '서울특별시 광진구 아차산로 400 (구의동)', status: '영업/정상', tel: '', zip: '05001' }
];
export const PW = 'demo-v1-pass-2099';

// 등록 가게 + 서버 백업 이력 고정 자료를 만든다(실제 UI로). 시계는 clockAt에서 흐른다.
//   단계: 검색으로 고름 → 등록 갈래 → v1 시드(termsAgreedVer·backupNag) → 직원 1명 → [지금 백업하기](서버 + 암호 건 내 보관 파일)
//         → (afterBackupTopup이면) 백업 뒤 충전 1건 = '새 기록'.
//   돌려주는 것: { state(storageState — indexedDB 포함), relayState, passFile, empId, meta }
export async function buildRegisteredFixture(browser, base, makeRelay, { clockAt, afterBackupTopup = true, extraSeed = {} } = {}) {
  const relay = makeRelay({ rows: ROWS });
  const d = await newDevice(browser, base, 'fixture', { relay, clockAt });
  const { page } = d;
  await pickStoreBySearch(page, base, SHOP, 0);
  await finishRegBranch(page);
  await dismissGuide(page);
  await putMeta(page, v1Seed(extraSeed)); await reloadUnlock(page);
  await addEmployee(page);
  const empId = (await readDb(page)).employees[0].id;
  const b = await backupNowFile(d, PW);
  if (afterBackupTopup) await doTopup(page, empId, '10000');
  await sleep(500);
  const meta = (await readDb(page)).meta;
  const state = await d.ctx.storageState({ indexedDB: true });
  const out = { state, relayState: relay.exportState(), passFile: b.file ? b.file.text : '', empId, meta, problems: [...d.errors, ...d.consoleErrors] };
  await d.ctx.close();
  return out;
}
