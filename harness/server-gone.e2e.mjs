// 실행: node harness/server-gone.e2e.mjs            (부분: ONLY=A,D  · 앱 사본: APP_HTML=<index.html 경로>)
// 서버가 사라지거나 끝났을 때(계약서 v1.0-contract.md §9.1-1, §2.2·§2.4·§3.9·§4) — 무엇을 지키는 검사인가:
//   ① 사용·충전·증표·손님 조회·백업 파일 만들기·파일 되찾기가 서버와 상관없이 1초 안
//   ② 콘솔 오류·기본 팝업 0
//   ③ 410 service_ended를 한 번 받은 뒤, 그리고 앱 판 상수 종료일이 지난 뒤에는 서버 호출 0(배경·버튼 모두, 재시작 뒤에도)
//   ④ 칩·[자동 등록] 카드 요약·장부 지키기가 ended 문장 하나로만 말하고, 📩·서버 경고·"자동 백업 켜기"가 없다.
//      종료 뒤 배너("서버 백업이 끝났어요")는 내 보관 백업 한 번으로 풀린다
//   ⑤ 끊김·무응답·CORS 없는 404에서는 상태가 on 그대로(칩 "공공기관 명단 받는 중")이되, 실패 문구는 와이파이만 탓하지 않는다:
//      연결 확인(같은 출처 HEAD)도 실패하면 "와이파이(인터넷)가 켜져 있는지" + "서버 쪽 사정", 연결 확인이 성공하면 server_unreachable 문구
//   ⑥ 서버 백업이 실패 중이어도 내 보관 백업을 만들면 홈 배너가 사라진다
//   ⑦ 잘못 나간 410 뒤 7일이 지나 재확인(GET /api/registered?ids=__diag_alive)이 200 배열이면 종료가 풀린다
//   ⑧ 410이라도 본문이 service_ended가 아니면 종료로 보지 않는다
// 시나리오: A 끊김(연결 확인 성공) · A2 끊김(와이파이도 끊김) · B 무응답 · C CORS 없는 404 · D 410 종료 · E 410 다른 본문
//           F 앱 판 상수 종료(window.__serverEnd) · G 종료 예고 · H 잘못된 410 되돌리기 · R 파일 되찾기(서버 없이)
// 고정 자료: 실제 UI로 만든 등록 가게(검색 → 등록 → 직원 1명 → [지금 백업하기]로 서버 백업 + 암호 건 내 보관 파일 → 그 뒤 충전 1건).
//   만드는 시각은 "지금 − 10일"(가짜 시계) — 날짜를 타지 않는다. termsAgreedVer는 harness/service-stage.json의 termsVer.
// 결과의 "새 동작 단언"은 1.0 구현 전 앱에서 실패가 정상이고, "지금도 지켜야 할 단언"은 지금 앱에서도 통과해야 한다(실패면 하니스 결함 또는 회귀).
import { chromium } from 'playwright';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('server-gone.e2e — 서버가 사라지거나 끝났을 때');
const { ok, now: okNow } = R;
const browser = await chromium.launch();

// 계약서 문장(그대로)
const T = {
  ended: '서버 기능이 끝났어요 — 장부는 이 기기에서 그대로 써요',
  on: '공공기관 명단 받는 중',
  wifi: '와이파이(인터넷)가 켜져 있는지',
  serverSide: '서버 쪽 사정',
  unreach: '인터넷은 연결돼 있는데 밥장부 서버가 답하지 않아요',
  endedBanner: '서버 백업이 끝났어요 — 백업 파일을 지금 하나 남겨 두세요',
  noticeTail: '부터 암호화된 서버 기능(명단 받기·서버 백업)이 멈춰요',
  noticeSub: '장부는 이 기기에 그대로 남아요. 여기를 눌러 지금 백업 파일을 하나 남겨 두세요.',
  oldWifiTail: '인터넷을 연결하고'
};
const ONE_SEC = 1000;
// 백업 파일 만들기는 암호 잠금(PBKDF2 60만 회)만으로 1초를 넘는 기기가 있다(이 맥 약 1.7초) — 서버와 무관한 값이다.
//   그래서 "정상 서버 날의 같은 작업"을 먼저 재고, 서버가 사라진 날이 그보다 크게 늘지 않는지(×1.3 + 0.3초, 최소 1초)로 본다.
let baseFileMs = 0; const fileLimit = () => Math.max(ONE_SEC, Math.round(baseFileMs * 1.3 + 300));
const NOW = Date.now();
const fx = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: NOW - 10 * F.DAY });
R.sc = '고정 자료';
okNow(!!fx.passFile && !!fx.meta.restaurantId && !!fx.meta.lastCloudBackupAt && fx.meta.termsAgreedVer === F.TERMS_VER && fx.problems.length === 0,
  `등록 가게 고정 자료: 가게 번호·서버 백업·암호 건 파일·termsAgreedVer(${F.TERMS_VER}) — 문제 ${JSON.stringify(fx.problems.slice(0, 2))}`);

const all = [];
async function device(name, { mode = 'normal', relayOpts = {}, ...opts } = {}) {
  const relay = makeRelay({ rows: F.ROWS, ...relayOpts }); relay.importState(fx.relayState); relay.st.mode = mode;
  const d = await F.newDevice(browser, base, name, { relay, storageState: fx.state, ...opts });
  d.relay = relay; all.push(d); return d;
}
const apiCalls = d => d.relay.st.log.filter(e => e.dev === d.name);
const guardBox = page => page.locator('#guardState').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const homeBanners = page => page.locator('.banner').allInnerTexts().then(a => a.map(s => s.replace(/\s+/g, ' '))).catch(() => []);
const serverPills = pills => pills.filter(p => !/^오프라인/.test(p));
async function ledgerOps(d, label) {
  const { page } = d;
  const tTop = await F.doTopup(page, fx.empId, '5000').catch(() => -1);
  ok(tTop >= 0 && tTop <= ONE_SEC, `${label} ① 충전 저장 1초 안 — ${tTop}ms`, { v1: false });
  const tUse = await F.doUse(page, fx.empId, '3000').catch(() => -1);
  ok(tUse >= 0 && tUse <= ONE_SEC, `${label} ① 사용 등록 → 증표 1초 안 — ${tUse}ms`, { v1: false });
  const tCust = await F.custLookupMs(page).catch(() => -1);
  ok(tCust >= 0 && tCust <= ONE_SEC, `${label} ① 손님 조회(이름 → 결과) 1초 안 — ${tCust}ms`, { v1: false });
  await F.unlock(page);
}
// 앱이 서버 실패를 일부러 적는 줄(지금 코드의 console.error 라벨). 서버가 답하지 않는 날에는 정상 기록으로 보고 따로 센다.
//   ⚠️ 계약서 ②는 "콘솔 오류 0"이다 — 이 줄들까지 0이어야 한다면 구현에서 console.warn으로 낮춰야 한다(보고서 '모호한 곳').
const SERVER_FAIL_LOG = /^(silent cloud backup|relay backup|relay inbox|register-key|relay pick store|relay contact|relay deregister)/;
// 사장님이 금액을 직접 넣은 사용 등록의 확인창(beta.43 — 일부러 남긴 기본 confirm). 서버와 무관한 지금 UX라 ②에서 뺀다.
const USE_CONFIRM = /^▶ 사용 금액/;
function noProblems(d, label, { ended = false } = {}) {
  okNow(d.errors.length === 0, `${label} ② 페이지 예외 0` + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  const unexpected = d.consoleErrors.filter(m => !SERVER_FAIL_LOG.test(m));
  okNow(unexpected.length === 0, `${label} ② 예상 밖 콘솔 오류 0(서버 실패 기록 줄 제외)` + (unexpected[0] ? ' — ' + unexpected.slice(0, 2).join(' / ') : ''));
  if (ended) { const sf = d.consoleErrors.filter(m => SERVER_FAIL_LOG.test(m)); ok(sf.length === 0, `${label} ② 종료 뒤에는 서버 실패 기록 줄도 0(서버를 부르지 않으므로)` + (sf[0] ? ' — ' + sf.slice(0, 2).join(' / ') : '')); }
  const dl = d.dialogs.filter(x => !(x.type === 'confirm' && USE_CONFIRM.test(x.message)));
  okNow(dl.length === 0, `${label} ② 기본 팝업 0(사용 등록 금액 확인창 제외)` + (dl[0] ? ' — ' + dl.map(x => x.type + ':' + x.message.slice(0, 30)).join(' / ') : ''));
  okNow(d.leaks.length === 0, `${label} 목 밖 호스트로 나간 요청 0` + (d.leaks[0] ? ' — ' + d.leaks[0] : ''));
}

// ══ A·A2·B·C: 서버가 답하지 않는 날 — 상태는 on 그대로, 실패 문구는 정직하게 ══
async function unreachableScenario(tag, mode, { probeFail = false, init = '', expectUnreach = true } = {}) {
  const d = await device(tag, { mode, probeFail, init });
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.unlock(page); await F.sleep(2500);
  await F.goHome(page);
  const pills = serverPills(await F.pillTxt(page));
  okNow(pills.includes(T.on), `⑤ 칩은 "${T.on}" 그대로(서버가 답하지 않는 것만으로 상태를 바꾸지 않는다) — ${JSON.stringify(pills)}`);
  const db0 = await F.readDb(page);
  ok(!db0.meta.serverEnded, '⑤ 종료 표지(serverEnded)를 남기지 않는다', { v1: false });
  // ⑥ 고정 자료의 서버 백업은 10일 전 — 잠금 해제 때 자동 백업이 실패해 '서버 백업이 N일째' 배너가 선다(지금 규칙)
  const banners0 = await homeBanners(page);
  const failBanner = banners0.find(b => /서버 백업이 \d+일째/.test(b));
  if (mode === 'abort' && !probeFail) okNow(!!failBanner, `⑥ 준비: 서버 백업 실패 배너가 서 있다 — ${JSON.stringify(banners0).slice(0, 160)}`);
  if (failBanner) ok(!failBanner.includes(T.oldWifiTail) && !failBanner.includes('인터넷(와이파이)을 연결한 뒤'), `§2.4-3 실패 배너 아래 줄에 와이파이 고정 문장이 없다 — ${JSON.stringify(failBanner)}`);
  // 사장님이 누른 작업의 실패 — [지금 백업하기]
  const p0 = d.probe.length;
  const b = await F.backupNowFile(d, F.PW);
  const shown = b.serverText + ' | ' + (await guardBox(page));
  ok(d.probe.slice(p0).some(x => x.startsWith('/manifest.json')), `§3.9 연결 확인: 실패 뒤 같은 출처 HEAD ./manifest.json을 한 번 — ${JSON.stringify(d.probe.slice(p0))}`);
  if (expectUnreach) ok(shown.includes(T.unreach), `⑤ 연결 확인이 성공하면 server_unreachable 문구("${T.unreach}") — ${JSON.stringify(shown.slice(0, 220))}`);
  else ok(shown.includes(T.wifi) && shown.includes(T.serverSide), `⑤ 연결 확인도 실패하면 "${T.wifi}" + "${T.serverSide}"가 함께 — ${JSON.stringify(shown.slice(0, 220))}`);
  ok(!shown.includes(T.oldWifiTail), `§3.9 "인터넷을 연결하고 [지금 백업하기]…" 고정 꼬리가 없다 — ${JSON.stringify(shown.slice(0, 160))}`);
  okNow(!!b.file && b.ms <= fileLimit(), `① 서버 실패와 상관없이 백업 파일이 만들어진다 — 저장 누름 → 파일 ${b.ms}ms (한도 ${fileLimit()}ms = 정상 서버 날의 같은 작업 ${baseFileMs}ms 기준)`);
  // ⑥ 실패 중이라도 내 보관 백업이 마지막 서버 성공보다 새것이면 홈 배너를 띄우지 않는다
  //   1.0(I4, F-3): 단 그 파일이 이 기기 안에만 있으면(방금 [이 기기에 저장]) "지켜지고 있다"고 말하지 않고 배너도 그대로다 — 카톡·메일로 보낸 파일일 때만 풀린다.
  if (mode === 'abort' && !probeFail) {
    await F.goHome(page); await F.sleep(300);
    const bannersD = await homeBanners(page);
    ok(bannersD.some(x => /서버 백업이 \d+일째/.test(x)), `F-3 [이 기기에 저장]만 한 파일로는 서버 실패 배너가 풀리지 않는다 — ${JSON.stringify(bannersD).slice(0, 160)}`);
    const boxD = await (async () => { await F.goSettings(page); await F.openCard(page, 'ledger'); return guardBox(page); })();
    ok(!boxD.includes('장부는 파일로 지켜지고 있어요'), `F-3 상자도 "장부는 파일로 지켜지고 있어요"라고 말하지 않는다(파일이 이 기기 안에만 있다) — ${JSON.stringify(boxD.slice(0, 200))}`);
    // 같은 파일을 카톡·메일로 보낸 것으로 바꿔(마지막 내 보관 백업의 방법만) 다시 연다 → §2.4-2
    const mm = (await F.readDb(page)).meta;
    await F.putMeta(page, { ownBackupWhere: { how: 'share', at: mm.lastBackupAt } });
    await page.reload({ waitUntil: 'load' }); await F.unlock(page); await F.sleep(2000);
    await F.goHome(page); await F.sleep(300);
    const banners1 = await homeBanners(page);
    ok(!banners1.some(x => /서버 백업이/.test(x)), `⑥ 내 보관 백업(카톡·메일로 보냄)을 만든 뒤 홈의 서버 실패 배너가 사라진다 — ${JSON.stringify(banners1).slice(0, 160)}`);
    const box = await (async () => { await F.goSettings(page); await F.openCard(page, 'ledger'); return guardBox(page); })();
    ok(/백업 파일은 \d+일 전이에요 — 장부는 파일로 지켜지고 있어요\./.test(box) || box.includes('장부는 파일로 지켜지고 있어요'), `⑥ 상자 안에 "백업 파일은 {n}일 전이에요 — 장부는 파일로 지켜지고 있어요." — ${JSON.stringify(box.slice(0, 200))}`);
  }
  await F.goHome(page);
  okNow(serverPills(await F.pillTxt(page)).includes(T.on), '⑤ 실패한 작업 뒤에도 칩은 on 그대로');
  await ledgerOps(d, '');
  noProblems(d, '');
  await d.ctx.close();
}
await R.scenario('기준', async () => {
  const d = await device('기준', { mode: 'normal' });
  await d.page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.unlock(d.page); await F.sleep(2500);
  const b = await F.backupNowFile(d, F.PW);
  baseFileMs = b.ms;
  okNow(!!b.file, `정상 서버 날 [지금 백업하기] → 백업 파일 ${b.ms}ms (서버가 사라진 날의 비교 기준)`);
  noProblems(d, '');
  await d.ctx.close();
});
await R.scenario('A', () => unreachableScenario('A', 'abort', { expectUnreach: true }));
await R.scenario('A2', () => unreachableScenario('A2', 'abort', { probeFail: true, expectUnreach: false }));
await R.scenario('B', () => unreachableScenario('B', 'hang', { init: 'window.__relayTimeoutMs=1500;', expectUnreach: true }));
await R.scenario('C', () => unreachableScenario('C', '404nocors', { expectUnreach: true }));

// ══ 종료 상태의 공통 단언 ④ ══
async function assertEndedScreens(d, label, { endedBannerExpected = true } = {}) {
  const { page } = d;
  await F.goHome(page); await F.sleep(300);
  const pills = serverPills(await F.pillTxt(page));
  ok(pills.length === 1 && pills[0] === T.ended, `${label} ④ 홈 칩은 "${T.ended}" 하나 — ${JSON.stringify(pills)}`);
  ok(!pills.some(p => p.includes('📩')) && (await page.locator('[data-a="relay-inbox"]').count()) === 0, `${label} ④ 📩 칩이 없다`);
  const pc = await page.locator('.pill', { hasText: T.ended }).first().getAttribute('class').catch(() => '');
  ok(/pill-muted/.test(pc || '') && !/alert/.test(pc || ''), `${label} ④ 종료 칩은 pill-muted(경고색 아님) — ${pc}`);
  const banners = await homeBanners(page);
  ok(!banners.some(x => /서버 백업이 \d+일째|서버 백업이 안 됐어요/.test(x)), `${label} ④ 서버 실패·멈춤 배너 없음 — ${JSON.stringify(banners).slice(0, 160)}`);   // I2: 새 동작(§2.4-1 — on에서만 실패를 센다). 상수 종료(F)는 지금 앱에서 실패가 맞다
  const hadEndedBanner = banners.some(x => x.includes(T.endedBanner));
  if (endedBannerExpected) ok(hadEndedBanner, `${label} ④ 등록 가게·종료 뒤 내 보관 백업 없음 → "${T.endedBanner}" 배너 — ${JSON.stringify(banners).slice(0, 160)}`);
  d.hadEndedBanner = hadEndedBanner;
  await F.goSettings(page);
  const sumAuto = await F.cardSummary(page, 'enroll-auto');
  ok(sumAuto === T.ended || sumAuto.includes(T.ended), `${label} ④ [자동 등록] 카드 요약 = 같은 문장 — ${JSON.stringify(sumAuto)}`);
  await F.openCard(page, 'enroll-auto');
  const forbidden = ['relay-inbox', 'relay-stop', 'relay-find-store', 'relay-reregister'];
  const left = []; for (const a of forbidden) if (await page.locator(`[data-a="${a}"]`).count()) left.push(a);
  ok(left.length === 0, `${label} §3.5 종료 카드에는 등록·중단·[온라인 자동 등록]이 없다 — 남은 것 ${JSON.stringify(left)}`);
  ok((await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="go-guard"]').count()) === 1, `${label} §3.5 종료 카드의 [백업 파일로 가기](go-guard)`, { v1: false });
  const sumGuard = await F.cardSummary(page, 'ledger');
  await F.openCard(page, 'ledger');
  const box = await guardBox(page);
  const ledgerTxt = await page.locator('.fold-head[data-card="ledger"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(sumGuard.includes('서버 기능 끝남') || sumGuard.includes(T.endedBanner), `${label} ④ 장부 지키기 접힌 요약이 종료를 말한다("서버 기능 끝남" 또는 종료 제목) — ${JSON.stringify(sumGuard)}`);
  ok(!/서버 (자동 )?백업 (켜기|끄기)/.test(ledgerTxt) && !ledgerTxt.includes('서버 백업 지우기') && (await page.locator('.fold-head[data-card="cloud"]').count()) === 0, `${label} ④ "서버 백업 켜기/끄기"·"서버 백업 지우기" 글씨가 없고 [서버 백업] 카드(cloud) 자체가 없다(L3)`);
  { const g3 = await page.locator('.setting-group-head').allInnerTexts().then(a => a.map(x => x.replace(/\s+/g, ' ').trim())); const h3 = g3.find(x => x.startsWith('공공기관 명단 받기 · 서버 백업 (선택)')) || ''; ok(h3.includes(T.ended) && !h3.includes('암호화해 보관해요') && !h3.includes('켜지 않으면'), `${label} L3 ③ 묶음 설명: 종료에서는 "암호화해 보관해요" 약속 대신 종료 안내 한 문장("${T.ended}")을 쓴다 — ${JSON.stringify(h3)}`) }
  ok(!box.includes('서버 백업 (매주)') && !/서버 백업이 \d+일째/.test(box), `${label} ④ 상자에 서버 줄·서버 실패 경고가 없다 — ${JSON.stringify(box.slice(0, 160))}`);
  ok(ledgerTxt.includes('서버 기능이 끝나 장부를 지키는 방법은 백업 파일 하나예요'), `${label} §2.4-7 종료 guard-note 문장`);
}
// 종료 뒤 서버 호출 0 — 배경(online·visibility·잠금 해제·설정 진입)과 버튼([지금 백업하기]·남아 있으면 [온라인 자동 등록]), 재시작까지
async function assertNoCallsAfter(d, label, sinceIdx) {
  const { page } = d;
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); });
  await F.sleep(1200);
  await F.lockNow(page); await F.unlock(page); await F.sleep(800);
  await F.goSettings(page); await F.goHome(page); await F.goSettings(page); await F.sleep(600);
  await F.openCard(page, 'enroll-auto');
  if (await page.locator('[data-a="relay-inbox"]').count()) { await page.locator('[data-a="relay-inbox"]').first().click().catch(() => {}); await F.sleep(1500); await page.locator('[data-a="close-modal"]').first().click().catch(() => {}); }
  const b = await F.backupNowFile(d, F.PW).catch(() => null);
  okNow(!!(b && b.file), `${label} 종료 뒤에도 [지금 백업하기]로 백업 파일이 만들어진다`);
  await F.reloadUnlock(page); await F.sleep(2500);
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await F.sleep(1000);
  const after = apiCalls(d).slice(sinceIdx);
  ok(after.length === 0, `${label} ③ 종료 뒤 서버 호출 0(배경·버튼·재시작 모두) — ${after.length}건: ${after.slice(0, 6).map(e => e.method + ' ' + e.path).join(', ')}`);
  return b;
}

// ══ D: CORS 붙은 410 service_ended ══
await R.scenario('D', async () => {
  const d = await device('D', { mode: 'normal', relayOpts: { endedAt: '2027-03-01' } });
  const { page } = d;
  d.relay.st.inboxCount = 2;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.unlock(page); await F.sleep(2500);
  okNow((await F.pillTxt(page)).some(p => p.includes('📩')), '준비: 정상 서버에서 📩 새 명단 2건 칩이 보인다');
  d.relay.st.mode = 'ended';
  // I2(§12-5): 같은 날 다시 열면 새 명단을 다시 묻지 않는다(하루 한 번) — "다음 날 다시 연" 기기로 만든다(마지막 확인 시각만 하루 전으로).
  await F.putMeta(page, { inboxCountCache: { n: 2, at: Date.now() - 2 * F.DAY } });
  const i410 = apiCalls(d).length;
  await page.reload({ waitUntil: 'load' }); await F.sleep(2500);
  const first410 = apiCalls(d).slice(i410).findIndex(e => e.status === 410);
  okNow(first410 >= 0 && apiCalls(d).slice(i410).every(e => e.status === 410 || e.status === 204), `준비: 다시 열 때 서버가 410 service_ended를 줬다(OPTIONS 204 포함 종료판 계약) — ${apiCalls(d).slice(i410, i410 + 4).map(e => e.method + ' ' + e.path + ' ' + e.status).join(', ')}`);
  if (await F.isLocked(page)) await F.unlock(page);
  await F.sleep(1500);
  const m = (await F.readDb(page)).meta;
  ok(!!m.serverEnded && m.serverEnded.on === '2027-03-01' && typeof m.serverEnded.at === 'number' && typeof m.serverEnded.checkedAt === 'number', `§4.3 markServerEnded: meta.serverEnded {at, on:ended_at, checkedAt} — ${JSON.stringify(m.serverEnded)}`);
  ok(m.inboxCountCache == null, `§4.3 종료를 안 순간 inboxCountCache를 비운다 — ${JSON.stringify(m.inboxCountCache)}`);
  ok(!!m.restaurantId && !!m.pubKey && !!m.cloudBackupState, '§4.3 가게 번호·가게 열쇠·서버 백업 상태는 지우지 않는다', { v1: false });
  const since = apiCalls(d).length;
  await assertEndedScreens(d, '');
  await assertNoCallsAfter(d, '', since);
  await F.goHome(page); await F.sleep(300);
  ok(d.hadEndedBanner && !(await homeBanners(page)).some(x => x.includes(T.endedBanner)), `④ 종료 배너가 섰다가, 내 보관 백업을 한 번 하면 "${T.endedBanner}" 배너가 풀린다`);
  await ledgerOps(d, '종료 뒤');
  noProblems(d, '', { ended: true });
  await d.ctx.close();
});

// ══ D2: 410 service_ended 본문에 ended_at이 없다(서버 보완 — 종료판에 날짜를 안 넣은 경우) ══
//   종료로 보는 것은 같고, 종료 화면은 날짜 없이 "끝났어요"라고만 한다(이 기기가 처음 안 날을 끝난 날처럼 말하지 않는다).
await R.scenario('D2', async () => {
  const d = await device('D2', { mode: 'ended', relayOpts: { endedAt: null } });
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); if (await F.isLocked(page)) await F.unlock(page); await F.sleep(2000);
  const m = (await F.readDb(page)).meta;
  ok(!!m.serverEnded && m.serverEnded.noDay === true && /^\d{4}-\d{2}-\d{2}$/.test(m.serverEnded.on), `D2 ended_at 없는 410도 종료 표지를 세운다(noDay) — ${JSON.stringify(m.serverEnded)}`);
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  const card = await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(card.includes('암호화된 서버 기능(명단 받기·서버 백업)이 끝났어요') && !/\d{4}년 \d{1,2}월 \d{1,2}일에 암호화된/.test(card), `D2 종료 카드는 날짜 없이 "…이 끝났어요" — ${card.slice(card.indexOf('암호화') - 20, card.indexOf('암호화') + 60)}`);
  await F.goHome(page);
  ok(serverPills(await F.pillTxt(page)).includes(T.ended), 'D2 홈 칩은 종료 문장 그대로');
  noProblems(d, 'D2', { ended: true });
  await d.ctx.close();
});

// ══ E: 410이지만 본문이 다르다 → 종료로 보지 않는다 ⑧ ══
await R.scenario('E', async () => {
  const d = await device('E', { mode: 'ended-bad' });
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.unlock(page); await F.sleep(2500);
  okNow(apiCalls(d).some(e => e.status === 410), '준비: 서버가 410 + {"error":"gone"}을 줬다');
  const m = (await F.readDb(page)).meta;
  okNow(!m.serverEnded, `⑧ 본문이 service_ended가 아니면 serverEnded를 남기지 않는다 — ${JSON.stringify(m.serverEnded)}`);
  okNow(serverPills(await F.pillTxt(page)).includes(T.on), '⑧ 칩은 on 그대로("공공기관 명단 받는 중")');
  // I2(§12-5): 같은 날 다시 열면 새 명단을 다시 묻지 않는다(하루 한 번) — 다음 날 다시 연 기기로 만든다.
  await F.putMeta(page, { inboxCountCache: { n: 0, at: Date.now() - 2 * F.DAY } });
  const i0 = apiCalls(d).length; await F.reloadUnlock(page); await F.sleep(2000);
  okNow(apiCalls(d).slice(i0).length > 0, '⑧ (다음 날) 다시 열면 서버를 계속 묻는다(종료처럼 멈추지 않음)');
  noProblems(d, '');
  await d.ctx.close();
});

// ══ F: 앱 판 상수 종료일이 지남(시험용 window.__serverEnd) ══
await R.scenario('F', async () => {
  const end = F.kstDate(NOW - F.DAY);
  const d = await device('F', { mode: 'normal', init: `window.__serverEnd={notice:'',end:'${end}'};` });
  const { page } = d;
  d.relay.st.inboxCount = 2;   // 불렀다면 📩가 보이게 — 상수 종료면 부르지도, 보이지도 않아야 한다
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.unlock(page); await F.sleep(2500);
  const boot = apiCalls(d);
  ok(boot.length === 0, `③ 상수 종료일(${end})이 지났으면 부팅·잠금 해제에서 서버 호출 0 — ${boot.slice(0, 5).map(e => e.method + ' ' + e.path).join(', ')}`);
  await assertEndedScreens(d, '');
  await assertNoCallsAfter(d, '', 0);
  await F.goHome(page);
  ok(d.hadEndedBanner && !(await homeBanners(page)).some(x => x.includes(T.endedBanner)), `④ 종료 배너가 섰다가 내 보관 백업 한 번으로 풀린다`);
  noProblems(d, '', { ended: true });
  await d.ctx.close();
});

// ══ G: 종료 예고 기간 ══
await R.scenario('G', async () => {
  const notice = F.kstDate(NOW - F.DAY), end = F.kstDate(NOW + 20 * F.DAY);
  const [, mm, dd] = end.split('-').map(Number);
  const head = `${mm}월 ${dd}일${T.noticeTail}`;
  const d = await device('G', { mode: 'normal', init: `window.__serverEnd={notice:'${notice}',end:'${end}'};` });
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.unlock(page); await F.sleep(2500);
  await F.goHome(page);
  const banners = await homeBanners(page);
  const nb = banners.find(x => x.includes(head));
  ok(!!nb, `§2.2 예고 배너 "${head}" — ${JSON.stringify(banners).slice(0, 200)}`);
  ok(!!nb && nb.includes(T.noticeSub), `§2.2 예고 배너 아래 줄 "${T.noticeSub}"`);
  const nbEl = page.locator('.banner', { hasText: head }).first();
  ok((await nbEl.getAttribute('data-a').catch(() => '')) === 'backup-now', '§2.2 예고 배너를 누르면 [지금 백업하기](data-a="backup-now")');
  okNow(serverPills(await F.pillTxt(page)).includes(T.on), '예고 기간에는 상태 on 그대로(칩 "명단 받는 중")');
  okNow(apiCalls(d).length > 0, '예고 기간에는 서버 기능이 그대로 돈다(호출 있음)');
  const x = nbEl.locator('.banner-x');
  if (await x.count()) { await x.click(); await F.sleep(300); }
  ok(!!nb && !(await homeBanners(page)).some(b => b.includes(head)), '§2.2 ✕를 누르면 이번 실행 동안 숨는다');
  await F.reloadUnlock(page); await F.goHome(page); await F.sleep(300);
  ok((await homeBanners(page)).some(b => b.includes(head)), '§2.2 다시 열면 예고 배너가 다시 선다(7일 미루기를 쓰지 않음 — §2.4-5a 예외)');
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  const card = await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(card.includes(T.noticeTail), `§3.5 [자동 등록] 카드 맨 위에 예고 한 줄 — ${JSON.stringify(card.slice(0, 160))}`);
  noProblems(d, '');
  await d.ctx.close();
});

// ══ H: 잘못 나간 410 → 7일 뒤 재확인이 200 배열이면 종료가 풀린다 ⑦ ══
await R.scenario('H', async () => {
  const T0 = NOW;
  const d = await device('H', { mode: 'ended', clockAt: T0 });
  const { page } = d;
  await page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.unlock(page); await F.sleep(2500);
  const prepared = !!(await F.readDb(page)).meta.serverEnded;
  ok(prepared, '준비: 410을 받고 serverEnded가 남았다');
  d.relay.st.mode = 'normal';
  const i1 = apiCalls(d).length;
  await F.reloadUnlock(page); await F.sleep(2500);
  ok(apiCalls(d).slice(i1).length === 0 && !!(await F.readDb(page)).meta.serverEnded, '⑦ 7일이 지나기 전에는 다시 묻지 않고 종료 그대로 — ' + apiCalls(d).slice(i1).map(e => e.path).join(','));
  await page.clock.setSystemTime(T0 + 8 * F.DAY);
  const i2 = apiCalls(d).length;
  await F.reloadUnlock(page); await F.sleep(3000);
  const probe = apiCalls(d).slice(i2).find(e => e.path === '/api/registered' && decodeURIComponent(e.query).includes('__diag_alive'));
  ok(!!probe, `⑦ 8일 뒤 부팅·잠금 해제 때 GET /api/registered?ids=__diag_alive를 한 번 — ${apiCalls(d).slice(i2).map(e => e.method + ' ' + e.path + e.query).join(', ').slice(0, 200)}`);
  const m = (await F.readDb(page)).meta;
  ok(prepared && !m.serverEnded, `⑦ 재확인이 200 배열이면 serverEnded를 지운다 — ${JSON.stringify(m.serverEnded)}`);
  await F.goHome(page); await F.sleep(500);
  ok(prepared && serverPills(await F.pillTxt(page)).includes(T.on), '⑦ 종료가 풀리면 칩이 "공공기관 명단 받는 중"으로 돌아온다');
  noProblems(d, '');
  await d.ctx.close();
});

// ══ R: 서버 없이 파일 되찾기 1초 안 ① ══
await R.scenario('R', async () => {
  const relay = makeRelay({ rows: F.ROWS }); relay.st.mode = 'abort';
  const d = await F.newDevice(browser, base, 'R', { relay }); d.relay = relay; all.push(d);
  const ms = await F.restoreOnFreshDevice(d, base, fx.passFile, F.PW).catch(e => { console.log('   restore 오류: ' + String(e.message).slice(0, 120)); return -1; });
  okNow(ms >= 0 && ms <= ONE_SEC, `① 서버가 사라진 날 새 기기에서 파일 되찾기(비교 창 [되돌리기] → 결과 창) 1초 안 — ${ms}ms`);
  const db = await F.readDb(d.page).catch(() => ({ employees: [] }));
  okNow(db.employees.length === 1, '되찾은 장부에 직원 1명');
  noProblems(d, '');
  await d.ctx.close();
});

R.sc = '전체';
const unexpected = all.flatMap(d => d.relay ? d.relay.st.unexpected : []);
okNow(unexpected.length === 0, '목이 모르는 /api 경로 0건' + (unexpected[0] ? ' — ' + unexpected.slice(0, 4).join(', ') : ''));
await browser.close(); srv.close();
F.assertNoAsk(R, 8, '고정 자료는 서버 백업이 10일 전인 등록 가게 — 서버가 끊김·무응답·404 등으로 실패하는 시나리오가 잠금을 풀 때마다 "서버 백업이 10일째 안 되고 있어요" 창이 뜨는 것이 맞다(8번). 종료판·정상 서버 시나리오는 0');
process.exit(R.finish());
