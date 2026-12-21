// 실행: node harness/inbox-check.e2e.mjs            (부분: ONLY=P,I,G  · 앱 사본: APP_HTML=<index.html>)
// 새 명단 확인 = 하루 한 번(계약서 v1.0-contract.md §12-5 (a)~(e), 개정 R5) — 무엇을 지키는 검사인가:
//   (a) 지나가는 순간의 자동 확인(앱 열기·잠금 해제·다른 앱에서 돌아옴·인터넷 재연결)은 하루 한 번 — 한국 날짜가 바뀌거나 24시간이 넘었을 때만
//   (b) 보러 들어간 순간(설정 진입·홈 칩 "공공기관 명단 받는 중" 누름)은 바로 묻는다 — 같은 1분 안 중복만 생략. 칩을 누르면 토스트로 결과를 말한다
//   (c) 설정 [자동 등록] 카드에 "마지막 확인: 오늘 HH:MM"과 "새 명단은 하루 한 번 저절로 확인해요…" 안내
//   (d) /api/inbox-count 답에 registered가 있으면 /api/registered를 따로 부르지 않고, 없으면 하루 한 번
//   (e) 마지막 확인 시각을 기기에 남긴다(inboxCountCache = {n, at}) — 다시 열어도 하루 한 번 규칙이 이어진다
//   (정적) 담당자 웹 완료 창의 "남은 일: 음식점에 전화로 알려 주세요" 문구가 그대로 있다(하루 한 번의 전제)
//   (I4 — I2 적대 검증 F-2·F-4·F-5)
//   F2 칩을 누르면: 자동 확인이 실패한 직후라면 다시 묻고 "확인하지 못했어요"를 말한다("방금 확인했어요 — 없어요" 아님), 자동 확인이 도는 중이면 그 답을 기다려 말한다(요청 1번)
//   F4 그날 첫 확인이 429면 '확인함'으로 적지 않는다 — 그날 안에 다시 물어 📩를 띄운다(30분 쉰 뒤)
//   F5 서버가 500·끊김·429를 주는 날, 잠금 해제 10번(20초 간격)의 자동 확인 요청 수가 beta.65(live-beta65)보다 많지 않다
// 시나리오: P 같은 날 잠금 해제 여러 번 → 날짜가 바뀜 → 재시작 · I 보러 들어간 순간(설정 진입·칩) · G 답에 registered가 있을 때 · F2·F4·F5 실패한 날 · S 정적
// 시간: 가짜 시계(page.clock)를 한국 시각 오전 10:00에서 흐르게 두고 setSystemTime으로 옮긴다(20분씩 — 지금 앱의 15초 간격이면 매번 묻게 되는 값).
//   계약서의 시험용 손잡이(__inboxIntentMinMs·__inboxPassiveDueOverride)는 쓰지 않는다 — 실제 상수(1분·하루)를 시계로 검사한다.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';

const APP_HTML = process.env.APP_HTML || '';
// 같은 출처에서 앱만 바꿔 끼우는 정적 서버(F5가 같은 고정 자료·같은 조작으로 beta.65와 견준다 — IndexedDB는 출처에 묶인다).
const appPath = { v: APP_HTML || join(F.ROOT, 'index.html') };
const srv = http.createServer((req, res) => {
  const pth = req.url.split('?')[0]; const file = pth === '/' ? '/index.html' : pth;
  try {
    const body = file === '/index.html' ? readFileSync(appPath.v) : readFileSync(F.ROOT + decodeURIComponent(file));
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (_) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + srv.address().port + '/';
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('inbox-check.e2e — 새 명단 확인 하루 한 번');
const { ok, now: okNow } = R;
const browser = await chromium.launch();
const NOW = Date.now();
const today = F.kstDate(NOW), tomorrow = F.kstDate(NOW + F.DAY);
const T0 = F.kstAt(today, '10:00');
const MIN = 60000;
const fx = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: Math.min(NOW, T0) - 2 * F.DAY });
R.sc = '고정 자료'; okNow(!!fx.meta.restaurantId, '등록 가게 고정 자료');
const relays = [], devices = [];
async function dev(name, relayOpts = {}) {
  const relay = makeRelay({ rows: F.ROWS }); relay.importState(fx.relayState); Object.assign(relay.st, relayOpts); relays.push(relay);
  const d = await F.newDevice(browser, base, name, { relay, storageState: fx.state, clockAt: T0 }); d.relay = relay; devices.push(d);
  d.clockNow = T0; d.move = async ms => { d.clockNow += ms; await d.page.clock.setSystemTime(d.clockNow); };
  d.jump = async at => { d.clockNow = at; await d.page.clock.setSystemTime(at); };
  return d;
}
const cnt = (d, path, since = 0) => d.relay.st.log.slice(since).filter(e => e.dev === d.name && e.path === path).length;
const mark = d => d.relay.st.log.length;
async function cycleUnlock(d) { await F.lockNow(d.page); await F.unlock(d.page); await F.sleep(700); }
async function passiveEvents(d) { await d.page.evaluate(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); }); await F.sleep(700); }

// ══ P: 같은 날 여러 번 → 다음 날 → 재시작 ══
await R.scenario('P', async () => {
  const d = await dev('P');
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.sleep(2000);
  const bootCalls = cnt(d, '/api/inbox-count');
  okNow(bootCalls === 1, `앱을 열 때 새 명단 확인 1번(그날 처음) — ${bootCalls}번`);
  await F.unlock(page); await F.sleep(700);
  for (let i = 0; i < 5; i++) { await d.move(20 * MIN); await cycleUnlock(d); await passiveEvents(d); }
  const sameDay = cnt(d, '/api/inbox-count');
  ok(sameDay === 1, `(a) 같은 날 잠금 해제 6번·다른 앱에서 돌아옴·재연결(20분 간격, 10:00~11:40)에도 자동 확인은 1번 — ${sameDay}번`);
  const regSameDay = cnt(d, '/api/registered');
  ok(regSameDay <= 1, `(d) 답에 registered가 없으면 /api/registered는 하루 한 번까지 — ${regSameDay}번`);
  const m = (await F.readDb(page)).meta;
  const c = m.inboxCountCache;
  ok(!!c && typeof c === 'object' && typeof c.n === 'number' && typeof c.at === 'number' && Math.abs(c.at - T0) < 10 * MIN, `(e) inboxCountCache = {n, at}(마지막 확인 시각을 기기에) — ${JSON.stringify(c)}`);
  // 재시작(같은 날) → 묻지 않는다
  const i1 = mark(d); await d.move(10 * MIN);
  await page.reload({ waitUntil: 'load' }); await F.sleep(1500); await F.unlock(page); await F.sleep(800);
  ok(cnt(d, '/api/inbox-count', i1) === 0, `(e) 같은 날 앱을 다시 열어도(재시작) 자동 확인을 하지 않는다 — ${cnt(d, '/api/inbox-count', i1)}번`);
  // 다음 날 09:00(23시간 뒤 — 24시간은 안 됐지만 한국 날짜가 바뀜) → 1번
  const i2 = mark(d); await d.jump(F.kstAt(tomorrow, '09:00'));
  await cycleUnlock(d);
  okNow(cnt(d, '/api/inbox-count', i2) === 1, `(a) 한국 날짜가 바뀐 뒤 첫 잠금 해제에 1번(24시간이 안 돼도) — ${cnt(d, '/api/inbox-count', i2)}번`);
  for (let i = 0; i < 3; i++) { await d.move(20 * MIN); await cycleUnlock(d); }
  ok(cnt(d, '/api/inbox-count', i2) === 1, `(a) 그날 그 뒤 잠금 해제 3번에는 더 묻지 않는다 — 합계 ${cnt(d, '/api/inbox-count', i2)}번`);
  ok(cnt(d, '/api/registered', i2) <= 1, `(d) 다음 날도 /api/registered는 하루 한 번까지 — ${cnt(d, '/api/registered', i2)}번`);
  // 실패하면 그날 안에 다시 시도(재시도 2번까지)
  okNow(d.errors.length === 0, '페이지 예외 없음' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

// ══ I: 보러 들어간 순간은 바로(1분 안 중복만 생략) ══
await R.scenario('I', async () => {
  const d = await dev('I');
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.sleep(1500); await F.unlock(page); await F.sleep(800);
  const i0 = mark(d);
  await d.move(30 * 1000); await F.goSettings(page); await F.sleep(800);
  ok(cnt(d, '/api/inbox-count', i0) === 0, `(b) 마지막 확인 30초 뒤 설정 진입 → 1분 안이라 생략 — ${cnt(d, '/api/inbox-count', i0)}번`);
  const i1 = mark(d);
  await d.move(61 * 1000); await F.goHome(page); await F.goSettings(page); await F.sleep(800);
  okNow(cnt(d, '/api/inbox-count', i1) === 1, `(b) 1분이 넘은 뒤 설정 진입 → 바로 묻는다 — ${cnt(d, '/api/inbox-count', i1)}번`);
  const i2 = mark(d);
  await d.move(30 * 1000); await F.goHome(page); await F.goSettings(page); await F.sleep(800);
  ok(cnt(d, '/api/inbox-count', i2) === 0, `(b) 그 뒤 30초 만의 설정 진입은 생략(지금 앱의 15초 간격이면 묻는다) — ${cnt(d, '/api/inbox-count', i2)}번`);
  const i3 = mark(d);
  await d.move(2 * 3600000); await F.goHome(page); await F.goSettings(page); await F.sleep(800);
  okNow(cnt(d, '/api/inbox-count', i3) === 1, `(b) 같은 날이라도 설정 진입은 1분이 넘으면 매번 묻는다(하루 규칙과 별개) — ${cnt(d, '/api/inbox-count', i3)}번`);
  // (c) 카드 문구
  await F.openCard(page, 'enroll-auto');
  const card = await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(/마지막 확인: 오늘 \d{1,2}:\d{2}/.test(card), `(c) [자동 등록] 카드에 "마지막 확인: 오늘 HH:MM" — ${JSON.stringify(card.slice(0, 160))}`);
  ok(card.includes('새 명단은 하루 한 번 저절로 확인해요. 담당자가 보냈다고 하면 여기나 홈의 표시를 눌러 바로 확인하세요.'), '(c) 카드 본문 "새 명단은 하루 한 번 저절로 확인해요…"');
  // 홈 칩 누름 → 조회 + 토스트
  await F.goHome(page);
  const chip = page.locator('.pill', { hasText: '공공기관 명단 받는 중' }).first();
  const i4 = mark(d); await d.move(61 * 1000);
  await chip.click().catch(() => {});
  const t1 = await F.waitToast(page, /새 명단/, 4000);
  ok(cnt(d, '/api/inbox-count', i4) === 1, `(b) 홈 칩 "공공기관 명단 받는 중"을 누르면 바로 묻는다 — ${cnt(d, '/api/inbox-count', i4)}번`);
  ok(t1.includes('새 명단이 없어요 — 방금 확인했어요'), `(b) 0건이면 토스트 "새 명단이 없어요 — 방금 확인했어요" — ${JSON.stringify(t1)}`);
  d.relay.st.inboxCount = 3;
  const i5 = mark(d); await d.move(61 * 1000);
  await page.locator('.pill', { hasText: '공공기관 명단 받는 중' }).first().click().catch(() => {});
  const t2 = await F.waitToast(page, /새 명단/, 4000);
  ok(cnt(d, '/api/inbox-count', i5) === 1 && t2.includes('새 명단 3건이 있어요'), `(b) 3건이면 토스트 "새 명단 3건이 있어요" — ${JSON.stringify(t2)}`);
  await F.sleep(400);
  ok((await F.pillTxt(page)).some(p => p.includes('📩') && p.includes('3건')), '(b) 칩을 눌러 확인한 결과가 곧바로 📩 새 명단 신청 3건 칩으로 보인다');
  await d.ctx.close();
});

// ══ G: 답에 registered가 있으면 /api/registered를 따로 부르지 않는다 ══
await R.scenario('G', async () => {
  const d = await dev('G', { inboxRegisteredField: true });
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.sleep(1500); await F.unlock(page); await F.sleep(800);
  await d.move(61 * 1000); await F.goSettings(page); await F.sleep(800);
  await d.jump(F.kstAt(tomorrow, '09:00')); await cycleUnlock(d);
  okNow(cnt(d, '/api/inbox-count') >= 2, `준비: 이틀에 걸쳐 새 명단 확인이 있었다 — ${cnt(d, '/api/inbox-count')}번`);
  ok(cnt(d, '/api/registered') === 0, `(d) 답에 registered가 있으면 /api/registered 0회 — ${cnt(d, '/api/registered')}번`);
  // 서버가 registered:false를 말하면 '풀림'을 안다(따로 묻지 않고도)
  d.relay.st.reg.get(F.RID).deregAt = Date.now();
  await d.move(61 * 1000); await F.goHome(page); await F.goSettings(page); await F.sleep(1200); await F.goHome(page); await F.sleep(400);
  ok((await page.locator('.server-reg-gone').count()) >= 1 && cnt(d, '/api/registered') === 0, '(d) inbox-count 답의 registered:false로 "가게 등록이 해제되어 있어요"를 띄운다(/api/registered 없이)');
  await d.ctx.close();
});

const fulfill = (route, status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
// d.override가 받은 요청은 목의 기록(relay.st.log)에 남지 않는다 — 기기 쪽 기록(d.api)으로 센다.
const cntA = (d, path, since = 0) => d.api.slice(since).filter(e => e.path === path).length;
const markA = d => d.api.length;
const tapChip = page => page.locator('[data-a="inbox-check-now"]').first().click().catch(() => {});

// ══ F2: 확인하지 못했거나 답을 기다리는 중에는 "방금 확인했어요 — 없어요"라고 말하지 않는다 ══
await R.scenario('F2', async () => {
  const d = await dev('F2'); d.relay.st.inboxCount = 3;
  let fail = true;
  d.override = async (route, p) => { if (p === '/api/inbox-count' && fail) { await fulfill(route, 500, { error: 'internal' }); return true; } return false; };
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.sleep(1500); await F.unlock(page); await F.sleep(500);
  await page.clock.runFor(20000); await F.sleep(500);   // 앱을 열 때의 확인과 다시 해 보기(5초·15초)가 모두 500으로 끝나게
  await F.goHome(page);
  const c0 = cntA(d, '/api/inbox-count');
  okNow(c0 >= 1, `준비: 앱을 열 때 자동 확인이 500으로 실패 — ${c0}번`);
  const i1 = markA(d); await tapChip(page);
  const t1 = await F.waitToast(page, /새 명단/, 4000);
  ok(cntA(d, '/api/inbox-count', i1) === 1, `F-2 자동 확인이 실패한 1분 안에 칩을 누르면 다시 묻는다 — ${cntA(d, '/api/inbox-count', i1)}번`);
  ok(t1.includes('확인하지 못했어요') && !t1.includes('새 명단이 없어요') && !t1.includes('방금 확인했어요'), `F-2 묻다가 실패하면 "새 명단을 확인하지 못했어요"(없다고 말하지 않음) — ${JSON.stringify(t1)}`);
  fail = false;
  const i2 = markA(d); await F.sleep(300); await tapChip(page);
  const t2 = await F.waitToast(page, /3건/, 4000);
  ok(cntA(d, '/api/inbox-count', i2) === 1 && !t2.includes('방금 확인했어요') && t2.includes('새 명단 3건이 있어요'), `F-2 실패 직후 1분 안에 다시 눌러도 "방금 확인했어요"가 아니라 다시 묻고 받은 답을 말한다 — ${JSON.stringify(t2)}`);
  const i3 = markA(d); await page.clock.runFor(20 * 1000); await tapChip(page);   // (d.move는 시계를 처음 기준으로 옮겨 여기서는 뒤로 간다 — 그러면 앱은 안전하게 다시 묻는다)
  const t3 = await F.waitToast(page, /방금 확인했어요/, 4000);
  ok(cntA(d, '/api/inbox-count', i3) === 0 && t3.includes('방금 확인했어요 — 새 명단 3건이 있어요'), `대조: 답을 받은 1분 안에 다시 누르면 묻지 않고 "방금 확인했어요 — 새 명단 3건이 있어요" — ${JSON.stringify(t3)}`);
  await d.ctx.close();
  // 답이 늦는 날: 자동 확인이 도는 중에 누르면 그 답을 기다려 말하고, 요청은 하나뿐
  const e = await dev('F2-slow'); e.relay.st.inboxCount = 3;
  e.override = async (route, p) => { if (p === '/api/inbox-count') { await F.sleep(4000); await fulfill(route, 200, { count: 3 }); return true; } return false; };
  await e.page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.sleep(600); await F.unlock(e.page); await F.goHome(e.page);
  await tapChip(e.page);
  const w1 = await F.waitToast(e.page, /확인/, 1500);
  ok(w1.includes('확인하는 중') && !w1.includes('방금 확인했어요'), `F-2 자동 확인이 도는 중에 누르면 "확인하는 중이에요"(없다고 말하지 않음) — ${JSON.stringify(w1)}`);
  const w2 = await F.waitToast(e.page, /3건/, 8000);
  ok(w2.includes('새 명단 3건이 있어요') && cntA(e, '/api/inbox-count') === 1, `F-2 그 답을 기다려 "새 명단 3건이 있어요" — 요청 ${cntA(e, '/api/inbox-count')}번, ${JSON.stringify(w2)}`);
  await e.ctx.close();
});

// ══ F4: 그날 첫 확인이 429면 '확인함'으로 적지 않는다 ══
await R.scenario('F4', async () => {
  const d = await dev('F4'); d.relay.st.inboxCount = 2; let first = true;
  d.override = async (route, p) => { if (p === '/api/inbox-count' && first) { first = false; await fulfill(route, 429, { error: 'rate_limited' }); return true; } return false; };
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.sleep(1500); await F.unlock(page); await F.sleep(800);
  const c1 = (await F.readDb(page)).meta.inboxCountCache;
  ok(cntA(d, '/api/inbox-count') === 1 && (!c1 || (c1.at || 0) < T0 - 12 * 3600000), `F-4 429 답은 마지막 확인 시각(inboxCountCache.at)을 오늘로 바꾸지 않는다 — ${JSON.stringify(c1)}`);
  const i0 = markA(d);
  await d.move(10 * MIN); await cycleUnlock(d);
  ok(cntA(d, '/api/inbox-count', i0) === 0, `F-4·F-5 실패 뒤 30분 안의 잠금 해제는 다시 묻지 않는다(과하게 묻지 않기) — ${cntA(d, '/api/inbox-count', i0)}번`);
  for (let k = 0; k < 4; k++) { await d.move(20 * MIN); await cycleUnlock(d); }
  await F.goHome(page); await F.sleep(400);
  const n = cntA(d, '/api/inbox-count', i0);
  ok(n === 1, `F-4 그날 안에 한 번 더 묻는다(30분 뒤 첫 잠금 해제) — 그 뒤 ${n}번`);
  ok((await F.pillTxt(page)).some(t => t.includes('📩') && t.includes('2건')), 'F-4 그래서 그날 📩 새 명단 신청 2건이 뜬다');
  await d.ctx.close();
});

// ══ F5: 서버가 아픈 날 자동 확인 요청 수가 beta.65보다 많지 않다(같은 고정 자료·같은 조작) ══
await R.scenario('F5', async () => {
  let b65; try { b65 = F.baselineHtml(); } catch (e) { okNow(false, '비교 기준 앱(live-beta65)을 꺼내지 못함 — ' + String(e.message).slice(0, 100)); return; }
  const modes = {
    '500': route => fulfill(route, 500, { error: 'internal' }),
    '끊김': route => route.abort('failed'),
    '429': route => fulfill(route, 429, { error: 'rate_limited' })
  };
  for (const [label, fn] of Object.entries(modes)) {
    const got = {};
    for (const app of ['b65', 'cur']) {
      appPath.v = app === 'b65' ? b65 : (APP_HTML || join(F.ROOT, 'index.html'));
      const d = await dev(`F5-${label}-${app}`);
      d.override = async (route, p) => { if (p === '/api/inbox-count') { await fn(route); return true; } return false; };
      const { page } = d;
      await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.sleep(1500); await F.unlock(page); await F.sleep(500);
      for (let k = 0; k < 10; k++) { await F.lockNow(page); await F.sleep(200); await F.unlock(page); await F.sleep(300); await page.clock.runFor(20000); await F.sleep(200); }
      got[app] = cntA(d, '/api/inbox-count');
      await d.ctx.close();
    }
    appPath.v = APP_HTML || join(F.ROOT, 'index.html');
    ok(got.cur <= got.b65, `F-5 ${label}인 날: 부팅 + 잠금 해제 10번(20초 간격)의 새 명단 확인 요청 — 1.0 ${got.cur}번 ≤ beta.65 ${got.b65}번`);
  }
});

// ══ S: 정적 — 담당자 웹 완료 창 문구 ══
await R.scenario('S', async () => {
  const aw = readFileSync(join(F.ROOT, 'agency-web/index.html'), 'utf8');
  okNow(aw.includes('남은 일: 음식점에 전화로 알려 주세요.') && aw.includes('사장님이 3일 안에 앱에서 받아야 장부에 들어가요.'), '담당자 웹 완료 창의 "남은 일: 음식점에 전화로 알려 주세요. … 3일 안에 앱에서 받아야" 문구가 그대로 있다');
});

R.sc = '전체';
for (const d of devices) okNow(d.errors.length === 0 && d.leaks.length === 0, `${d.name}: 페이지 예외·목 밖 요청 없음` + (d.errors[0] ? ' — ' + d.errors[0] : ''));
const unexpected = relays.flatMap(r => r.st.unexpected);
okNow(unexpected.length === 0, '목이 모르는 /api 경로 0건' + (unexpected[0] ? ' — ' + unexpected.slice(0, 3).join(', ') : ''));
await browser.close(); srv.close();
F.assertNoAsk(R, 0, '방금 만든 장부라 주 1회 창이 뜰 일이 없다');
process.exit(R.finish());
