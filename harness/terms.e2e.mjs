// 실행: node harness/terms.e2e.mjs            (부분: ONLY=box,later,handoff  · 앱 사본: APP_HTML=<index.html>)
// 동의 상자와 약관 다시 동의 창(계약서 v1.0-contract.md §3.3·§6, 개정 R4·R11, §9.1-3) — 무엇을 지키는 검사인가:
//   box     처음 설정 3/3·'등록 없이' 마지막 화면의 동의 상자: 핵심 요약 ①~④(③ = SERVER_MAY_STOP_NOTE), "[필수] 위 내용과 이용약관에 동의합니다",
//           방침은 "확인" 문장(동의 아님), 설정을 마치면 termsAgreedVer(= harness/service-stage.json termsVer) 저장
//   later   판이 다른 등록 가게: 손님 화면에서는 창 없음 → 사장님 잠금 해제 뒤 창(막지 않음) → [나중에 할게요] → termsLaterVer 저장·토스트·
//           장부 작업 정상·서버 호출 0·칩 "약관 동의 전 — …"(terms-open) → 다시 열어도·잠금을 다시 풀어도 창이 저절로 뜨지 않음(R4) →
//           설정 카드의 [약관 확인하고 동의하기]·서버가 필요한 버튼(가게 연락처 저장)은 창을 연다 → 칩 → 동의 → 두 값 저장 + 서버 호출 재개
//   newver  [나중에]를 누른 판보다 새 판이 오면(termsLaterVer가 옛 판) 다시 한 번 뜬다
//   handoff 손님 인계 흐름(손님 요청 → 사장님 확인 → 사용 등록 → 증표) 중에는 창이 끼어들지 않고, 흐름이 끝난 뒤 사장님 잠금 해제 때 뜬다
//   restore 새 기기에서 백업 파일로 되찾은 뒤 창이 한 번 뜬다(termsAgreedVer는 기기 전용이라 파일에 실리지 않는다)
//   ancient 동의 이력이 아예 없는 옛 자료도 막지 않는 창(제목 "이용약관 동의", [나중에 할게요] 있음)
//   local   등록하지 않은 가게: 칩 없음, 설정 [앱 정보] 맨 위 "이용약관이 바뀌었어요" 한 줄, 창 본문은 '그 밖' 문장, 동의해도 서버 호출 0
//   back    (I4b, F-A·N-1) 저절로 뜬 창에서 뒤로 가기 = [나중에 할게요](termsLaterVer·토스트·칩), 그 뒤 홈의 종료 안내, 칩으로 연 창은 그냥 닫힘,
//           [동의하고 계속] 두 번 누름은 저장·/api/inbox-count 한 번
//   autolock (I4, B-2) 창이 떠 있어도 90초 자동 잠금(손님 화면)이 돈다. 답 없이 잠기면 '나중에'로 치지 않는다 — 다음 잠금 해제 때 같은 창이 다시 보이고,
//           [나중에 할게요] 뒤로는 저절로 뜨지 않는다. Esc는 [나중에 할게요]와 같다.
//   (later 안 · I4 B-1) 지금 쓰는 가게(beta.65 장부처럼 동의한 판이 다름)가 창을 [나중에]로 넘기면 장부 자료(직원·거래)는 바이트까지 그대로이고
//           사용 등록·충전·백업 파일 만들기·손님 셀프 조회가 모두 된다.
// 판을 바꾸는 시험용 손잡이는 계약서에 없다 — 고정 자료의 termsAgreedVer·termsLaterVer를 옛 판('2000-01')으로 심어 "판이 바뀐 기기"를 만든다.
import { chromium } from 'playwright';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('terms.e2e — 동의 상자와 약관 다시 동의 창');
const { ok, now: okNow } = R;
const browser = await chromium.launch();
const NOW = Date.now();
const OLD_VER = '2000-01';
const T = {
  chip: '약관 동의 전 — 명단 받기·서버 백업이 멈춰 있어요',
  titleChanged: '이용약관이 바뀌었어요', titleFirst: '이용약관 동의',
  bodyReg: '바뀐 약관에 동의해야 암호화된 서버 기능(명단 받기·서버 백업)을 계속 쓸 수 있어요. 동의하기 전에도 이 기기의 장부는 그대로 쓸 수 있어요.',
  bodyOther: '바뀐 약관을 확인하고 동의해 주세요. 동의하기 전에도 장부는 그대로 쓸 수 있어요.',
  detail: '바뀐 점 자세히',
  laterToast: '알겠어요. 동의하기 전까지 명단 받기·서버 백업은 멈춰 있어요 — 홈 위쪽 표시를 누르면 다시 볼 수 있어요.',
  agreeToastReg: '동의해 주셔서 감사합니다. 명단 받기·서버 백업을 다시 이어가요.',
  agreeChk: '[필수] 위 내용과 이용약관에 동의합니다',
  viewTerms: '이용약관 보기',
  cardBody: '바뀐 이용약관에 동의하기 전이라 명단 받기·서버 백업이 멈춰 있어요. 장부는 그대로 쓸 수 있어요.',
  cardBtn: '약관 확인하고 동의하기',
  guardRow: '멈춤 — 약관 동의 전',
  guardSum: '서버 백업 멈춤(약관 동의 전)',
  backupTerms: '바뀐 약관에 동의하기 전이라 서버에는 올리지 않았어요. 파일로 남겨 두세요.',
  infoLine: '이용약관이 바뀌었어요'
};
const relays = [], devices = [];
const fx = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: NOW - 2 * F.DAY });
R.sc = '고정 자료';
okNow(!!fx.meta.restaurantId && fx.meta.termsAgreedVer === F.TERMS_VER && !!fx.passFile, `등록 가게 고정 자료(termsAgreedVer ${F.TERMS_VER}·암호 건 파일)`);
async function dev(name, opts = {}) {
  const relay = makeRelay({ rows: F.ROWS }); if (opts.relayState !== null) relay.importState(opts.relayState || fx.relayState); relays.push(relay);
  const ss = opts.storageState === null ? undefined : (opts.storageState || fx.state);
  const d = await F.newDevice(browser, base, name, { ...opts, relay, storageState: ss }); d.relay = relay; devices.push(d); return d;
}
const apiOf = d => d.relay.st.log.filter(e => e.dev === d.name);
const termsWin = page => page.locator('.modal:has([data-a="terms-agree"])');
const termsOpen = async page => (await termsWin(page).count()) > 0;
const waitTerms = (page, ms = 3000) => page.waitForSelector('.modal [data-a="terms-agree"]', { timeout: ms }).then(() => true, () => false);
// 판이 다른 기기로 만든다(문 앞 — 앱이 읽기 전)
async function bootWithMeta(d, kv) { await d.page.goto(base + "?e2e=1", { waitUntil: 'load' }); await F.putMeta(d.page, kv); await d.page.reload({ waitUntil: 'load' }); await F.sleep(600); }
async function agreeInWindow(page) {
  const chk = termsWin(page).locator('input[type="checkbox"]').first(); if (await chk.count()) await chk.check();
  await termsWin(page).locator('[data-a="terms-agree"]').click(); await F.sleep(600);
}
// 잠금 해제 — 창이 뜨면 그대로 둔다(guide-dismiss만 처리)
async function unlockRaw(page) {
  await page.waitForSelector('.cust-screen, [data-a="pin-key"]', { timeout: 20000 });
  if (await page.locator('[data-a="lock-to-pin"]').count()) { await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]'); }
  await F.typePin4(page); await F.awaitUnlocked(page); await F.sleep(500);
}
// withServer: 서버 기능 이야기를 하는 자리(다시 동의 창의 등록 가게)만 ③ "서버 기능이 멈출 수 있어요"를 둔다. 그 밖(처음 설정·이 기기에서만 쓰는 가게 등)은 세 줄 ①②③(번호는 이어 붙임) — L7, 사용자 실기기 점검 2026-12-22.
function boxChecks(txt, label, withServer = false) {
  if (withServer) {
    ok(['①', '②', '③', '④'].every(c => txt.includes(c)) && !txt.includes('⑤'), `${label} 핵심 요약 ①~④ 네 줄`);
    ok(txt.includes(F.STAGE.serverMayStopNote), `${label} 요약 ③ = SERVER_MAY_STOP_NOTE("${F.STAGE.serverMayStopNote.slice(0, 24)}…")`);
    ok(/④ 장부 기록은 세무·법적 증빙을 보증하지 않아요/.test(txt), `${label} 요약 ④가 증빙 줄`);
  } else {
    ok(['①', '②', '③'].every(c => txt.includes(c)) && !txt.includes('④') && !txt.includes('⑤'), `${label} 핵심 요약 ①~③ 세 줄(번호 이어 붙임)`);
    ok(!txt.includes(F.STAGE.serverMayStopNote) && !txt.includes('사정에 따라 멈출 수 있어요') && !txt.includes('암호화된 서버 기능'), `${label} 서버 기능 안내(③ 멈출 수 있어요)가 없다`);
    ok(/③ 장부 기록은 세무·법적 증빙을 보증하지 않아요/.test(txt), `${label} 요약 ③이 증빙 줄(④였던 것이 올라옴)`);
  }
  // 2026-12-17(사용자 결정): ④의 둘째 문장은 "손해를 책임지지 않아요"라고 하지 않고, 법률 용어 없이 '백업'이라는 행동으로 잇는다.
  ok(txt.includes('장부 기록은 세무·법적 증빙을 보증하지 않아요.') && txt.includes('무료로 드리는 도구라, 백업을 하지 않아 잃은 장부는 운영자가 되찾아 드리거나 물어 드릴 수 없어요.'), `${label} 요약 ④ = 증빙 비보증 + "백업을 하지 않아 잃은 장부는 … 물어 드릴 수 없어요"`);
  ok(!/중대한 과실|고의/.test(txt) && !txt.includes('손해를 책임지지 않아요'), `${label} 요약에 법률 용어(고의·중대한 과실)와 "손해를 책임지지 않아요"가 없다`);
  ok(txt.includes(T.agreeChk), `${label} 체크 문구 "${T.agreeChk}"`);
  ok(txt.includes(T.viewTerms), `${label} [이용약관 보기] 링크`, { v1: false });
  ok(/개인정보 처리는\s*\[?개인정보처리방침\]?에서 확인해 주세요/.test(txt) && !/개인정보처리방침[^.]{0,20}동의합니다/.test(txt), `${label} 방침은 "확인" 문장이고 '동의'를 받지 않는다`);
  ok(F.STAGE.bannedWords.every(w => !txt.includes(w)), `${label} 금지 낱말(${F.STAGE.bannedWords.join('·')}) 없음`, { v1: false });
}

// ══ box: 처음 설정의 동의 상자 ══
await R.scenario('box', async () => {
  const d = await dev('box', { storageState: null, relayState: null });
  // LF-1(L1): 동의 상자는 처음 설정의 마지막 단계(가게 이름 다음) 한 곳에만 있다 — 켜는 절차 3/3에는 없다(이미 동의).
  await d.page.goto(base + '?e2e=1', { waitUntil: 'load' }); await d.page.waitForSelector('[data-a="setup-welcome-start"]'); await d.page.click('[data-a="setup-welcome-start"]');
  await d.page.waitForSelector('#setupLocalName'); await d.page.fill('#setupLocalName', F.SHOP); await d.page.click('[data-a="setup-local-name-next"]');
  await d.page.waitForSelector('#setupTermsChk');
  const txt = (await d.page.locator('.setup').innerText()).replace(/\s+/g, ' ');
  boxChecks(txt, '마지막 단계', false);
  // 2026-12-17(사용자 지시): 처음 설정 내내 이름과 꼬리표가 함께 보인다(단계 표시 줄) — 예전에는 환영 화면을 지나면 홈에 가서야 보였다.
  const stepTxt = (await d.page.locator('.setup-step').first().innerText()).replace(/\s+/g, ' ');
  ok(stepTxt.includes('밥장부') && stepTxt.includes(F.STAGE.brandTag) && stepTxt.includes('마지막 단계') && await d.page.locator('.setup-step .brand-tag').count() === 1, `마지막 단계 줄에 이름과 꼬리표 — "${stepTxt}"`);
  await d.page.check('#setupTermsChk'); await d.page.click('[data-a="setup-local-complete"]');
  await d.page.waitForSelector('[data-a="pin-key"]');
  const pinLook = await d.page.evaluate(() => ({ ta: getComputedStyle(document.querySelector('.pin-key')).touchAction, brand: (document.querySelector('.pin-brand') || {}).textContent || '', sig: (() => { const c = document.createElement('canvas'); c.className = 'signature'; document.body.appendChild(c); const v = getComputedStyle(c).touchAction; c.remove(); return v; })() }));
  ok(pinLook.ta === 'manipulation' && pinLook.sig === 'none', `숫자 판은 빠르게 눌러도 확대되지 않는다(touch-action: manipulation), 서명판은 그대로 none — ${JSON.stringify(pinLook)}`);
  ok(pinLook.brand.includes('밥장부') && pinLook.brand.includes(F.STAGE.brandTag), `비밀번호 설정 화면에 이름과 꼬리표 — "${pinLook.brand}"`);
  await F.typePin4(d.page); await F.typePin4(d.page); await F.awaitUnlocked(d.page); await F.sleep(800);
  const m = (await F.readDb(d.page)).meta;
  ok(m.termsAgreedVer === F.TERMS_VER && typeof m.termsAgreedAt === 'number', `설정 완료 때 termsAgreedVer:${F.TERMS_VER}·termsAgreedAt를 함께 저장 — ${JSON.stringify(m.termsAgreedVer)}`);
  ok(!(await termsOpen(d.page)), '방금 동의한 기기에는 다시 동의 창이 없다', { v1: false });
  await d.ctx.close();
  // 체크하지 않고 [완료]를 누르면 넘어가지 않는다 — 가게 이름 → 마지막 화면
  const e = await dev('box-local', { storageState: null, relayState: null });
  await e.page.goto(base + '?e2e=1', { waitUntil: 'load' }); await e.page.waitForSelector('[data-a="setup-welcome-start"]'); await e.page.click('[data-a="setup-welcome-start"]');
  await e.page.waitForSelector('#setupLocalName');
  await e.page.fill('#setupLocalName', F.SHOP); await e.page.click('[data-a="setup-local-name-next"]');
  await e.page.waitForSelector('[data-a="setup-local-complete"]', { timeout: 5000 }).catch(() => {});
  boxChecks((await e.page.locator('.setup').innerText()).replace(/\s+/g, ' '), "마지막 화면(다시)", false);
  const c0 = e.dialogs.length;
  await e.page.click('[data-a="setup-local-complete"]'); await F.sleep(400);
  ok((await e.page.locator('[data-a="pin-key"]').count()) === 0 && e.dialogs.length === c0, "마지막 화면: 체크하지 않고 [완료]를 누르면 넘어가지 않고 기본 팝업도 없다(이유 줄)");
  await e.ctx.close();
});

// ══ later: 판이 다른 등록 가게 ══
await R.scenario('later', async () => {
  const d = await dev('later');
  const { page } = d;
  await bootWithMeta(d, { termsAgreedVer: OLD_VER });
  const i0 = apiOf(d).length;
  const db0 = await F.readDb(page);
  okNow((await page.locator('.cust-screen').count()) === 1, '준비: 앱을 열면 손님 화면(잠금)');
  ok(!(await termsOpen(page)), '§6 손님 화면에서는 다시 동의 창이 없다', { v1: false });
  await unlockRaw(page);
  const shown = await waitTerms(page);
  ok(shown, '§6 사장님이 잠금을 풀면 다시 동의 창이 뜬다');
  if (shown) {
    const w = (await termsWin(page).innerText()).replace(/\s+/g, ' ');
    ok(w.includes(T.titleChanged), `§6 제목 "${T.titleChanged}"(동의 이력 있음)`);
    ok(w.includes(T.bodyReg), '§6 본문(등록 가게) 문장');
    ok(!w.includes(T.detail) && !/바뀐 점 보기/.test(w), `§6 [${T.detail}] 링크는 없다(2026-12-17 — 약관 쪽의 바뀐 점 표를 없앴다)`);
    boxChecks(w, '다시 동의 창(등록 가게)', true);
    ok((await termsWin(page).locator('[data-a="terms-later"]').count()) === 1 && /나중에 할게요/.test(await termsWin(page).locator('[data-a="terms-later"]').innerText()), '§6 [나중에 할게요](terms-later) — 막는 창이 아니다');
    const ag = termsWin(page).locator('[data-a="terms-agree"]');
    ok(/동의하고 계속/.test(await ag.innerText()) && /btn-primary/.test((await ag.getAttribute('class')) || ''), '§6 [동의하고 계속](terms-agree, 진한 버튼)');
    await termsWin(page).locator('[data-a="terms-later"]').click().catch(() => {}); await F.sleep(400);
  }
  const m1 = (await F.readDb(page)).meta;
  ok(m1.termsLaterVer === F.TERMS_VER && m1.termsAgreedVer === OLD_VER, `R4 [나중에] → termsLaterVer:${F.TERMS_VER} 저장(동의 판은 그대로) — ${JSON.stringify({ later: m1.termsLaterVer, agreed: m1.termsAgreedVer })}`);
  ok((await F.waitToast(page, /알겠어요/)).includes(T.laterToast), `§6 [나중에] 직후 토스트 "${T.laterToast.slice(0, 30)}…"`);
  const db1 = await F.readDb(page);
  ok(JSON.stringify(db1.employees) === JSON.stringify(db0.employees) && JSON.stringify(db1.transactions) === JSON.stringify(db0.transactions) && db0.transactions.length > 0,
    `B-1 창이 뜨고 [나중에]를 눌러도 장부 자료(직원 ${db0.employees.length}·거래 ${db0.transactions.length})는 바이트까지 그대로`);
  ok((await page.locator('.modal').count()) === 0 && (await page.locator('[data-a="screen"][data-screen="home"]').count()) === 1, 'B-1 [나중에] 뒤 홈을 막는 창이 없다');
  const tu = await F.doUse(page, fx.empId, '3000').catch(() => -1);
  ok(tu >= 0 && tu <= 1500, `B-1 동의 전에도 사용 등록(서명) → 증표 — ${tu}ms`);
  // 장부는 그대로 — 충전·백업 파일
  const tt = await F.doTopup(page, fx.empId, '4000').catch(() => -1);
  okNow(tt >= 0 && tt <= 1000, `§6 동의 전에도 충전 저장 — ${tt}ms`);
  await F.goHome(page);
  const pill = page.locator('.pill', { hasText: T.chip });
  ok((await pill.count()) === 1 && (await pill.getAttribute('data-a')) === 'terms-open' && /pill-alert-soft/.test((await pill.getAttribute('class')) || ''), `§2.2 홈 칩 "${T.chip}"(terms-open, pill-alert-soft, 닫기 없음)`);
  await F.goSettings(page);
  const sumA = await F.cardSummary(page, 'enroll-auto');
  ok(sumA === T.chip, `§2.2 [공공기관 명단 받기] 카드 요약 = "${T.chip}" — ${JSON.stringify(sumA)}`);
  const sumG = await F.cardSummary(page, 'ledger');
  ok(sumG.includes(T.guardSum) || /⚠/.test(sumG), `§2.4-10 백업 파일 카드 접힌 요약 "${T.guardSum} · 백업 파일 …" — ${JSON.stringify(sumG)}`);
  await F.openCard(page, 'ledger');
  const box = await page.locator('#guardState').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(box.includes(T.guardRow) && !/서버 백업이 \d+일째/.test(box), `§2.4-9 서버 줄 "${T.guardRow}", 서버 실패 경고 없음 — ${JSON.stringify(box.slice(0, 140))}`);
  const b = await F.backupNowFile(d, F.PW);
  ok(b.serverText.includes(T.backupTerms), `§3.8 [백업 파일 만들기]: "${T.backupTerms}" — ${JSON.stringify(b.serverText.slice(0, 160))}`);
  okNow(!!b.file, '§6 동의 전에도 백업 파일은 만들어진다');
  const cl = await F.custLookupMs(page).catch(() => -1);
  ok(cl >= 0 && cl <= 1500, `B-1 동의 전에도 손님 셀프 조회(손님 화면에서 이름 찾기) — ${cl}ms`);
  const db2 = await F.readDb(page);
  ok(db2.transactions.filter(t => t.type === 'use').length === db0.transactions.filter(t => t.type === 'use').length + 1 && db2.transactions.length === db0.transactions.length + 2, `B-1 동의 전 사용 1건·충전 1건이 그대로 저장됐다(거래 ${db0.transactions.length} → ${db2.transactions.length})`);
  // R4: 다시 열어도·잠금을 다시 풀어도 저절로 뜨지 않는다
  await page.reload({ waitUntil: 'load' }); await unlockRaw(page);
  ok(shown && !(await waitTerms(page, 1500)), 'R4 (창이 한 번 떴던 기기가) 앱을 다시 열어도 창이 저절로 뜨지 않는다');
  await F.lockNow(page); await unlockRaw(page);
  ok(shown && !(await waitTerms(page, 1500)), 'R4 잠금을 다시 풀어도 창이 저절로 뜨지 않는다');
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); }); await F.sleep(1500);
  const during = apiOf(d).slice(i0);
  ok(during.length === 0, `§2.1 동의 전(terms)에는 서버 호출 0(부팅·잠금 해제·백업·online 모두) — ${during.slice(0, 5).map(e => e.method + ' ' + e.path).join(', ')}`);
  // 설정 카드의 [약관 확인하고 동의하기]
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  const card = await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(card.includes(T.cardBody), '§3.5 terms 카드 본문');
  const cb = page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="terms-open"]');
  ok((await cb.count()) === 1 && (await cb.innerText()).includes(T.cardBtn) && /btn-primary/.test((await cb.getAttribute('class')) || ''), `§3.5 진한 버튼 [${T.cardBtn}](terms-open)`);
  okNow((await page.locator('[data-a="relay-stop"]').count()) === 1, '§3.5 terms 카드에도 [자동 등록 중단](동의 없이도 해제할 권리)');
  ok((await page.locator('.mode-row [data-a="mode-switch"]').count()) === 0 && (await page.locator('.mode-row').count()) === 1, 'L3 terms: 설정 맨 위 줄에 [방식 바꾸기]는 없다(해제는 카드의 [자동 등록 중단] 하나)');
  if (await cb.count()) { await cb.click(); ok(await waitTerms(page, 2000), '§6 카드의 [약관 확인하고 동의하기]가 창을 연다'); await termsWin(page).locator('[data-a="terms-later"]').click().catch(() => {}); await F.sleep(300); }
  // 서버가 필요한 버튼(가게 연락처 저장) → 창
  await F.openCard(page, 'contact');
  if (await page.locator('#contactEmail').count()) await page.fill('#contactEmail', 'shop@example.com');
  const i1 = apiOf(d).length;
  if (await page.locator('[data-a="contact-save"]').count()) {
    await page.locator('[data-a="contact-save"]').click();
    ok(await waitTerms(page, 2500), '§6 서버가 필요한 버튼([가게 연락처 저장])을 누르면 창이 열린다');
    ok(apiOf(d).slice(i1).length === 0, '§6 그때 서버를 부르지 않는다');
    await termsWin(page).locator('[data-a="terms-later"]').click().catch(() => {}); await F.sleep(300);
  } else ok(false, '§6 가게 연락처 카드의 contact-save를 찾지 못함');
  // 칩 → 창 → 동의
  await F.goHome(page);
  const pill2 = page.locator('[data-a="terms-open"]').first();
  if (await pill2.count()) await pill2.click();
  const opened = await waitTerms(page, 2500);
  ok(opened, '§6 홈 칩을 누르면 창이 열린다');
  const i2 = apiOf(d).length;
  if (opened) await agreeInWindow(page);
  const m2 = (await F.readDb(page)).meta;
  ok(m2.termsAgreedVer === F.TERMS_VER && m2.termsAgreedAt > fx.meta.termsAgreedAt, `§6 동의 → termsAgreedVer·termsAgreedAt 한 번에 갱신 — ${JSON.stringify({ v: m2.termsAgreedVer })}`);
  ok((await F.waitToast(page, /동의해 주셔서/)).includes(T.agreeToastReg), `§6 동의 토스트(등록 가게) "${T.agreeToastReg}"`);
  await F.sleep(2500);
  ok(apiOf(d).slice(i2).some(e => e.path === '/api/inbox-count'), `§6 동의 뒤 서버 호출이 이어진다(새 명단 확인 등) — ${apiOf(d).slice(i2).map(e => e.path).join(', ')}`);
  await F.goHome(page);
  ok(opened && (await F.pillTxt(page)).includes('공공기관 명단 받는 중'), '§6 동의 뒤 칩이 on으로 돌아온다');
  okNow(d.errors.length === 0, '페이지 예외 없음' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

// ══ newver: [나중에]를 누른 판보다 새 판 → 다시 한 번 ══
await R.scenario('newver', async () => {
  const d = await dev('newver');
  await bootWithMeta(d, { termsAgreedVer: OLD_VER, termsLaterVer: OLD_VER });
  await unlockRaw(d.page);
  ok(await waitTerms(d.page), `§6 termsLaterVer(${OLD_VER})가 지금 판(${F.TERMS_VER})과 다르면 다시 한 번 뜬다`);
  await d.ctx.close();
  const e = await dev('newver-same');
  await bootWithMeta(e, { termsAgreedVer: OLD_VER, termsLaterVer: F.TERMS_VER });
  await unlockRaw(e.page);
  ok(!(await waitTerms(e.page, 1500)) && (await F.pillTxt(e.page)).includes(T.chip), `R4 termsLaterVer가 지금 판이면 창 없이 칩 "${T.chip}"만`);
  await e.ctx.close();
});

// ══ handoff: 손님 인계 흐름 중에는 끼어들지 않는다 ══
await R.scenario('handoff', async () => {
  const d = await dev('handoff');
  const { page } = d;
  await bootWithMeta(d, { termsAgreedVer: OLD_VER });
  await page.waitForSelector('#custSearchInput');
  await page.fill('#custSearchInput', '홍길동');
  await page.waitForSelector('[data-a="cust-confirm"]'); await page.click('[data-a="cust-confirm"]');
  await page.waitForSelector('.cust-sig #signCanvas'); await page.fill('#custAmountInput', '3000');
  await F.drawSig(page, '.cust-sig #signCanvas');
  await page.click('[data-a="cust-sign-submit"]'); await page.waitForSelector('.pin-screen [data-a="pin-key"]');
  await F.sleep(600);
  await F.typePin4(page);
  await page.waitForSelector('#useAmount', { timeout: 8000 });
  ok(!(await termsOpen(page)), '§6 사장님 확인 직후 사용 등록 창 위에 다시 동의 창이 끼어들지 않는다', { v1: false });
  await page.click('[data-a="save-use"]');
  await page.waitForSelector('.receipt-modal', { timeout: 10000 });
  ok(!(await termsOpen(page)), '§6 증표 화면에도 끼어들지 않는다', { v1: false });
  await page.locator('.receipt-modal [data-a="receipt-close"]').click().catch(() => {}); await F.sleep(800);
  okNow(((await F.readDb(page)).transactions.filter(t => t.type === 'use').length) === 1, '손님 요청 사용 1건이 저장됐다');
  if (await page.locator('.cust-screen').count()) { await unlockRaw(page); }
  ok(await waitTerms(page, 3000), '§6 인계 흐름이 끝난 뒤 사장님이 잠금을 풀면 창이 뜬다');
  await d.ctx.close();
});

// ══ restore: 새 기기에서 되찾은 뒤 창이 한 번 ══
await R.scenario('restore', async () => {
  const d = await dev('restore', { storageState: null });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName');
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.waitForSelector('#setupLocalName');   // LF-1: 새 기기의 첫 화면 = 가게 이름(되찾기 글씨가 그 아래)
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.click('[data-a="welcome-restore"]')]);
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(fx.passFile, 'utf8') });
  await page.waitForSelector('#keyPass1', { timeout: 8000 }); await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="go"]', { timeout: 20000 }); await F.pickVal(page, 'go');
  await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="ok"]', { timeout: 20000 }); await F.pickVal(page, 'ok');
  await F.typePin4(page); await F.typePin4(page); await F.awaitUnlocked(page); await F.sleep(800);
  await F.dismissGuide(page);
  const m = (await F.readDb(page)).meta;
  okNow(m.restaurantId === F.RID, '준비: 등록 가게의 파일로 되찾았다');
  ok(m.termsAgreedVer == null, `§5.1 termsAgreedVer는 백업 파일에 실리지 않는다(기기 전용) — ${JSON.stringify(m.termsAgreedVer)}`, { v1: false });
  let shown = await waitTerms(page, 3000);
  if (!shown && await page.locator('.cust-screen, [data-a="pin-key"]').count()) { await unlockRaw(page); shown = await waitTerms(page, 3000); }
  ok(shown, '§5.3 새 기기에서 되찾은 뒤 다시 동의 창이 한 번 뜬다');
  if (shown) {
    await termsWin(page).locator('[data-a="terms-later"]').click().catch(() => {}); await F.sleep(300);
    await F.lockNow(page); await unlockRaw(page);
    ok(!(await waitTerms(page, 1500)), '§5.3 [나중에] 뒤 잠금을 다시 풀어도 다시 뜨지 않는다(한 번)');
  }
  await d.ctx.close();
});

// ══ ancient: 동의 이력이 없는 옛 자료도 막지 않는 창 ══
await R.scenario('ancient', async () => {
  const d = await dev('ancient');
  await bootWithMeta(d, { termsAgreedVer: undefined, termsAgreedAt: undefined });
  await unlockRaw(d.page);
  const shown = await waitTerms(d.page);
  okNow(shown, '§6 동의 이력 없는 옛 자료: 잠금 해제 뒤 약관 창이 뜬다');
  if (shown) {
    const w = (await termsWin(d.page).innerText()).replace(/\s+/g, ' ');
    ok(w.includes(T.titleFirst) && !w.includes(T.titleChanged), `§6 제목 "${T.titleFirst}"(이력 없음)`);
    ok((await termsWin(d.page).locator('[data-a="terms-later"]').count()) === 1, '§6 막지 않는다 — [나중에 할게요]가 있다');
  }
  await d.ctx.close();
});

// ══ local: 등록하지 않은 가게 ══
await R.scenario('local', async () => {
  const d = await dev('local-setup', { storageState: null, relayState: null });
  await F.finishLocalByName(d.page, base, '약관식당');
  await F.dismissGuide(d.page);
  await F.putMeta(d.page, { termsAgreedVer: OLD_VER, backupNag: { told: true } });
  await d.page.reload({ waitUntil: 'load' }); await unlockRaw(d.page);
  const shown = await waitTerms(d.page);
  ok(shown, '§6 등록하지 않은 가게도 판이 바뀌면 창이 한 번');
  if (shown) {
    const w = (await termsWin(d.page).innerText()).replace(/\s+/g, ' ');
    ok(w.includes(T.bodyOther) && !w.includes(T.bodyReg), "§6 본문은 '그 밖' 문장(서버 기능 말 없음)");
    boxChecks(w, '다시 동의 창(이 기기에서만 쓰는 가게)', false);
    await termsWin(d.page).locator('[data-a="terms-later"]').click().catch(() => {}); await F.sleep(400);
    ok(!(await F.toastText(d.page)).includes('명단 받기·서버 백업은 멈춰'), '§6 등록하지 않은 가게에는 "멈춰 있어요" 토스트를 띄우지 않는다');
  }
  await F.goHome(d.page);
  ok(!(await F.pillTxt(d.page)).some(p => p.includes(T.chip)), '§6 등록하지 않은 가게에는 terms 칩이 없다', { v1: false });
  await F.goSettings(d.page);
  const sumInfo = await F.cardSummary(d.page, 'info');
  await F.openCard(d.page, 'info');
  const info = await d.page.locator('.fold-head[data-card="info"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(info.includes(T.infoLine) && (await d.page.locator('.fold-head[data-card="info"]').locator('xpath=..').locator('[data-a="terms-open"]').count()) === 1, `§6 설정 [앱 정보] 맨 위 "${T.infoLine} — [확인하고 동의하기]"(terms-open) — 요약 ${JSON.stringify(sumInfo)}`);
  const ib = d.page.locator('.fold-head[data-card="info"]').locator('xpath=..').locator('[data-a="terms-open"]');
  if (await ib.count()) {
    await ib.click();
    const o2 = await waitTerms(d.page, 2500);
    ok(o2, '§6 [앱 정보]의 [확인하고 동의하기]가 창을 연다');
    if (o2) await agreeInWindow(d.page);
    const ml = (await F.readDb(d.page)).meta;
    ok(ml.termsAgreedVer === F.TERMS_VER && (await F.waitToast(d.page, /동의해 주셔서/)).includes('동의해 주셔서 감사합니다.') && !(await F.toastText(d.page)).includes('명단 받기'), `§6 등록하지 않은 가게의 동의: 판 저장 + 토스트 "동의해 주셔서 감사합니다."(서버 이야기 없음) — ${JSON.stringify(ml.termsAgreedVer)}`);
    await F.goSettings(d.page); await F.openCard(d.page, 'info');
    ok(!(await d.page.locator('.info-terms-line').count()), '§6 동의한 뒤에는 [앱 정보]의 "이용약관이 바뀌었어요" 줄이 없다');
  }
  okNow(d.api.length === 0, `등록하지 않은 가게: 서버 호출 0(창·[나중에]·동의 모두) — ${d.api.map(e => e.path).join(',')}`);
  await d.ctx.close();
});

// ══ autolock: 창이 떠 있어도 90초 자동 잠금 · 답 없이 잠기면 다음 잠금 해제에 같은 창 · Esc = [나중에] (I4, B-2) ══
await R.scenario('autolock', async () => {
  const d = await dev('autolock', { clockAt: NOW });
  const { page } = d;
  await bootWithMeta(d, { termsAgreedVer: OLD_VER });
  await unlockRaw(page);
  ok(await waitTerms(page), '준비: 잠금을 풀면 다시 동의 창');
  await termsWin(page).locator('input[type="checkbox"]').first().check().catch(() => {});
  await page.clock.runFor(95000); await F.sleep(600);
  ok((await page.locator('.cust-screen').count()) === 1 && !(await termsOpen(page)), 'B-2 창이 떠 있는 채 90초가 지나면 손님 화면으로 잠긴다(창은 답 없이 닫힘)');
  const m1 = (await F.readDb(page)).meta;
  ok(m1.termsLaterVer == null && m1.termsAgreedVer === OLD_VER, `B-2 자동 잠금은 '나중에'로 치지 않는다(termsLaterVer 저장 없음) — ${JSON.stringify({ later: m1.termsLaterVer })}`);
  await unlockRaw(page);
  const again = await waitTerms(page);
  ok(again, 'B-2 다음 잠금 해제 때 같은 창이 다시 보인다(아직 답하지 않았으므로)');
  if (again) {
    const chk = await termsWin(page).locator('input[type="checkbox"]').first().isChecked().catch(() => true);
    ok(!chk, 'B-2 다시 보인 창의 동의 칸은 비어 있다(잠기기 전 체크를 동의로 쓰지 않는다)');
    await page.keyboard.press('Escape'); await F.sleep(500);
  }
  const m2 = (await F.readDb(page)).meta;
  ok(!(await termsOpen(page)) && m2.termsLaterVer === F.TERMS_VER, `§6 Esc는 [나중에 할게요]와 같다 — termsLaterVer:${JSON.stringify(m2.termsLaterVer)}`);
  await F.goHome(page);
  ok((await F.pillTxt(page)).includes(T.chip), `§6 Esc 뒤 홈 칩 "${T.chip}"`);
  await page.clock.runFor(95000); await F.sleep(600);
  ok((await page.locator('.cust-screen').count()) === 1, 'B-2 [나중에] 뒤에도 90초 자동 잠금');
  await unlockRaw(page);
  ok(!(await waitTerms(page, 1500)), 'R4 [나중에] 뒤 잠금을 풀어도 창이 저절로 뜨지 않는다');
  // 칩으로 연 창을 둔 채 90초 → 잠김 → 다시 풀어도 저절로 뜨지 않는다(이미 '나중에'를 고른 판)
  await page.locator('[data-a="terms-open"]').first().click();
  ok(await waitTerms(page, 2000), '칩을 누르면 창이 열린다');
  await page.clock.runFor(95000); await F.sleep(600);
  ok((await page.locator('.cust-screen').count()) === 1, 'B-2 칩으로 연 창을 둔 채로도 90초 자동 잠금');
  await unlockRaw(page);
  ok(!(await waitTerms(page, 1500)), 'R4 그 뒤 잠금을 풀어도 창이 저절로 뜨지 않는다');
  okNow(d.errors.length === 0, '페이지 예외 없음' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

// ══ back: 안드로이드 [뒤로](popstate)는 저절로 뜬 창에서 [나중에 할게요]와 같다 · 손수 연 창은 그냥 닫힘 · [동의하고 계속] 두 번 누름은 한 번 (I4b — I4 적대 검증 F-A·N-1) ══
await R.scenario('back', async () => {
  const d = await dev('back', { clockAt: NOW });
  const { page } = d;
  await bootWithMeta(d, { termsAgreedVer: OLD_VER });
  await page.evaluate(() => { window.__toastLog = []; new MutationObserver(() => { const t = document.querySelector('.toast'); const x = t && t.innerText ? t.innerText.replace(/\s+/g, ' ').trim() : ''; if (x && window.__toastLog[window.__toastLog.length - 1] !== x) window.__toastLog.push(x); }).observe(document.documentElement, { subtree: true, childList: true, characterData: true }); });
  await unlockRaw(page);
  ok(await waitTerms(page), '준비: 잠금을 풀면 다시 동의 창이 저절로 뜬다');
  const i0 = apiOf(d).length;
  await termsWin(page).locator('input[type="checkbox"]').first().check().catch(() => {});
  await page.goBack().catch(() => {}); await F.sleep(700);
  const m1 = (await F.readDb(page)).meta;
  ok(!(await termsOpen(page)), `F-A 저절로 뜬 창에서 뒤로 가기 → 창이 닫히고 다시 뜨지 않는다`);
  ok(m1.termsLaterVer === F.TERMS_VER && m1.termsAgreedVer === OLD_VER, `F-A 뒤로 가기 = [나중에 할게요](termsLaterVer 저장, 동의는 아님) — ${JSON.stringify({ later: m1.termsLaterVer, agreed: m1.termsAgreedVer })}`);
  const tl1 = await page.evaluate(() => window.__toastLog.slice());
  ok(tl1.includes(T.laterToast), 'F-A 뒤로 가기에도 [나중에]와 같은 토스트 — ' + JSON.stringify(tl1));
  ok((await F.pillTxt(page)).includes(T.chip), `F-A 뒤로 가기 뒤 홈 칩 "${T.chip}"`);
  // 그다음 뒤로 가기는 홈의 "한 번 더 누르면 종료" 안내 — 앱을 빠져나갈 수 있다
  await page.goBack().catch(() => {}); await F.sleep(500);
  const tl2 = await page.evaluate(() => window.__toastLog.slice());
  ok(!(await termsOpen(page)) && tl2.includes('한 번 더 누르면 종료합니다'), 'F-A 창이 닫힌 뒤 홈에서 뒤로 가기 → "한 번 더 누르면 종료합니다"(창이 다시 뜨지 않음) — ' + JSON.stringify(tl2.slice(-2)));
  await page.evaluate(() => { window.__prepaidBackTest && window.__prepaidBackTest.disarm(); });
  // 칩으로 손수 연 창: 뒤로 가기는 그냥 닫는다(토스트를 다시 내지 않음, 저절로 다시 뜨지 않음)
  await page.evaluate(() => { window.__toastLog = []; });
  await page.locator('[data-a="terms-open"]').first().click();
  ok(await waitTerms(page, 2000), '칩을 누르면 창이 열린다');
  await page.goBack().catch(() => {}); await F.sleep(700);
  const tl3 = await page.evaluate(() => window.__toastLog.slice());
  ok(!(await termsOpen(page)) && !tl3.includes(T.laterToast), '손수 연 창: 뒤로 가기는 그냥 닫는다(나중에 토스트 없음) — ' + JSON.stringify(tl3));
  okNow(apiOf(d).length === i0, `뒤로 가기·칩까지 서버 호출 0 — ${apiOf(d).slice(i0).map(e => e.path).join(',')}`);
  // N-1: [동의하고 계속]을 빨리 두 번 → 저장·서버 호출은 한 번
  await page.locator('[data-a="terms-open"]').first().click(); await waitTerms(page, 2000);
  await termsWin(page).locator('input[type="checkbox"]').first().check();
  const i1 = apiOf(d).length;
  await termsWin(page).locator('[data-a="terms-agree"]').evaluate(b => { b.click(); b.click(); });
  await F.sleep(2500);
  const after = apiOf(d).slice(i1).map(e => e.method + ' ' + e.path);
  const inboxN = after.filter(x => x === 'GET /api/inbox-count').length;
  ok(inboxN === 1, `N-1 [동의하고 계속] 두 번 누름 → /api/inbox-count 한 번 — ${after.join(', ')}`);
  const m2 = (await F.readDb(page)).meta;
  ok(m2.termsAgreedVer === F.TERMS_VER && !(await termsOpen(page)), `N-1 동의는 저장되고 창은 닫힌다 — ${m2.termsAgreedVer}`);
  okNow(d.errors.length === 0, '페이지 예외 없음' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

R.sc = '전체';
for (const d of devices) okNow(d.errors.length === 0 && d.leaks.length === 0, `${d.name}: 페이지 예외·목 밖 요청 없음` + (d.errors[0] ? ' — ' + d.errors[0] : ''));
const unexpected = relays.flatMap(r => r.st.unexpected);
okNow(unexpected.length === 0, '목이 모르는 /api 경로 0건' + (unexpected[0] ? ' — ' + unexpected.slice(0, 3).join(', ') : ''));
await browser.close(); srv.close();
F.assertNoAsk(R, 0, '방금 만든 장부라 주 1회 창이 뜰 일이 없다');
process.exit(R.finish());
