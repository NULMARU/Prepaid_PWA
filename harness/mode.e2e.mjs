// 실행: node harness/mode.e2e.mjs            (부분: ONLY=a,b,g  · 앱 사본: APP_HTML=<index.html>  · 비교 기준: BASELINE_TAG=live-beta68 또는 BASELINE_HTML=<경로>)
// LF-1(L1, 2026-12-21 — 계약서 .claude/reviews/local-first-2026-12/LF-contract.md §3) — 무엇을 지키는 검사인가:
//   (a) 새 설치: 환영 다음 첫 화면이 곧 가게 이름(방식 고르기 없음) → 마지막 단계(약관) → 비밀번호 → 완료. 요청 0·콘솔 오류 0, 이름 칸 입력 보존, 되찾기 글씨는 이름 화면 아래, [이전] 없음,
//       완료 화면: 한 대 문장 + 진한 [한 명씩 등록] + 보조 [공공기관 명단 받기 켜기] + "나중에 설정에서도 켤 수 있어요."
//   (b) 켜는 절차 3장: [직접 입력할게요] 없음·[그만두기]·머리글 "공공기관 명단 받기 켜기 · n / 3"·그만두면 저장·요청 불변 / 2/3은 지금 저장된 부서에서 시작 / 3/3은 약관 상자 대신 서버 백업 체크(처음 켜짐)·진한 버튼 [켜기] 하나
//   (c) [켜기]: 켠 뒤 저장 meta(필드 단위)·/api 요청 순서를 직전 라이브 앱(BASELINE_TAG)의 "명단 받기 갈래로 처음 설정"과 비교 — 달라도 되는 것은 아래 ALLOWED_DIFF에 이유와 함께 적은 것뿐
//       사장님이 적은 가게 이름은 덮어쓰지 않음·setupComplete/termsAgreedAt/termsAgreedVer 불변·등록 완료 화면 "공공기관 명단 받기를 켰어요"
//   (e) 서버 백업 체크 켬/끔 → autoCloudBackup 명시 저장과 ledger-backup 요청 유무([켜기] 앞에는 한 건도 없다)
//   (d) 다른 기기에 이미 등록된 가게(C-3): 되찾기 안내가 주 행동·"이 기기에서만" 글씨 없음 / (e2) 서버 종료: 이름 화면 곧장·완료 화면에 켜기 없음 / 실패·막힘은 처음 설정과 같은 상태
//   (g) 설정을 마친 7상태에서 setup-*·enable-* 동작을 강제로 불러도 저장·요청 변화 0 / (h) 잠금 중 enable-start 무동작·잠기면 절차가 끝남
//   (r) 진입점 5곳(relay-find-store·go-register-store·guide-start-agency·mode-switch·카드 버튼)이 local에서 전부 켜는 절차로
//   (f) 설정 맨 위 "쓰는 방식" 줄 7상태와 [방식 바꾸기](L3 전까지 그대로) / (g2) 백업 알림 / (h2) 되찾기 / (i) 폰·태블릿 한 화면
// 시간은 가짜 시계(page.clock — 고정 자료를 만든 "지금"에서 흐름)를 옮겨 만든다. 날짜를 타지 않는다.
import { chromium } from 'playwright';
import crypto from 'node:crypto';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';
import { agreeTermsIfShown } from './lib/service-stage.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('mode.e2e — 처음 설정 한 길·[공공기관 명단 받기 켜기]·설정 맨 위 줄·백업 알림');
const { ok, now: okNow } = R;
const browser = await chromium.launch();
const NOW = Date.now();

const T = {
  restore: '예전 장부가 있어요 — 백업 파일로 되찾기',
  nameTitle: '가게 이름',
  nameLead: '장부에 쓸 우리 가게 이름을 적어 주세요.',
  nameEmpty: '가게 이름을 입력하세요.',
  endedLine: '서버 기능이 끝나 우리 가게 등록은 할 수 없어요. 장부는 이 기기에서 그대로 써요.',
  localFinalBody: '장부(직원 이름·금액·서명·전화번호)는 이 기기 밖으로 나가지 않아요. 운영자도 볼 수 없어요.',
  localFinalWarn: '그래서 이 기기가 고장 나거나 없어지면 장부도 함께 사라져요.',
  localDoneTitle: '완료 — 이 기기에서만 쓰는 가게예요',
  localDoneBox: '장부를 지키는 방법은 백업 파일 하나예요.',
  oneDevice: '장부는 이 기기 한 대에만 있어요. 다른 기기와 함께 쓸 수 없어요.',
  enableBtn: '공공기관 명단 받기 켜기',
  enableBtnSub: '구청 등 공공기관이 보낸 명단을 앱으로 받아요 — 우리 가게를 찾아 등록해요',
  localDoneLine: '나중에 설정에서도 켤 수 있어요.',
  enableTitle: '공공기관 명단 받기 켜기',
  cloudLine: '장부를 서버에도 암호화해 보관해요 (권장)',
  cloudSub: '일주일에 한 번 자동으로 올라가요. 암호화돼 운영자도 볼 수 없어요. 꺼도 명단은 받을 수 있어요.',
  enabledTitle: '공공기관 명단 받기를 켰어요',
  emailLater: '접수 이메일은 설정에서 나중에 적을 수 있어요.',
  pillLocal: '이 기기에서만 쓰는 가게',
  sumLocal: '이 기기에서만 쓰는 가게예요 — 공공기관 명단을 받으려면 여기서 켜요',
  guardLocalNote: '장부는 이 기기에만 있어요 — 백업 파일이 유일한 보관 수단이에요.',
  pillPending: '공공기관 명단 받기: 등록 안 됨',
  neverBtn: '이 기기에서만 쓸게요 (이 안내 그만 보기)',
  neverToast: '이 기기에서만 쓰는 가게로 정했어요. 필요해지면 설정 > 공공기관 명단 받기에서 켤 수 있어요.',
  stopTitle: '등록을 풀고 이 기기에서만 쓸까요?',
  stopLines: ['장부(직원·잔액·기록)는 그대로예요.', '공공기관 명단을 더는 받지 않고, 서버에 보관된 암호화된 백업은 30일 뒤 지워져요.'],
  stopBtnLabel: '등록 풀기',
  goneTitle: '이 기기에서만 쓰기로 바꿀까요?',
  goneLink: '이 기기에서만 쓸게요',
  firstTitle: '첫 기록을 적었어요 — 백업 파일을 하나 만들어 둘까요?',
  firstLine1: '이 장부는 이 기기 안에만 있어요.',
  noneHead: '아직 백업이 한 번도 없어요',
  noneBannerSub: '여기를 눌러 백업 파일을 남겨 주세요.',
  // LF-3(L3, §5-0): 설정 맨 위 상태 줄 — 라벨("쓰는 방식")·꼬리표·[방식 바꾸기]는 없다. on은 새 명단이 있을 때만 "새 명단 ○건 + [확인하기]".
  row: {
    on: ['공공기관 명단 받는 중', '새 명단이 오면 여기에 보여요.'],
    onInbox: n => ['공공기관 명단 받는 중', `새 명단 ${n}건`],
    terms: ['공공기관 명단 받기', '약관 동의 전 — 명단 받기·서버 백업이 멈춰 있어요.'],
    gone: ['공공기관 명단 받기', '가게 등록이 해제되어 있어요 — 아래 [공공기관 명단 받기]에서 다시 등록해요.'],
    blocked: ['공공기관 명단 받기', '다른 기기에 등록된 가게예요 — 아래 [공공기관 명단 받기]를 확인해 주세요.'],
    pending: ['공공기관 명단 받기', '아직 가게 등록 전이에요 — 아래 [공공기관 명단 받기]에서 한 번만 등록해요.'],
    local: ['이 기기에서만 쓰는 중', '장부는 이 기기 한 대에만 있어요. 다른 기기와 함께 쓸 수 없어요.'],
    ended: ['이 기기에서만 쓰는 중', '서버 기능이 끝났어요.']
  }
};
const relays = [];
const newRelay = (st) => { const r = makeRelay({ rows: F.ROWS }); if (st) r.importState(st); relays.push(r); return r; };
const devices = [];
async function dev(name, opts = {}) {
  const relay = opts.relay || newRelay(); const d = await F.newDevice(browser, opts.base || base, name, { relay, ...opts }); d.relay = relay; devices.push(d);
  d.idx = []; d.page.on('request', rq => { const u = rq.url(); if (/\/storeidx\//.test(u)) d.idx.push(u); });
  return d;
}
const homeBanners = page => page.locator('.banner').allInnerTexts().then(a => a.map(s => s.replace(/\s+/g, ' '))).catch(() => []);
const guardBox = page => page.locator('#guardState').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const ledgerCardText = page => page.locator('.fold-head[data-card="ledger"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const autoCardText = page => page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const serverPills = pills => pills.filter(p => !/^오프라인/.test(p));
const setupText = page => page.locator('.setup').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const snapDb = async page => JSON.stringify(await F.readDb(page));
async function guardInfo(page) { await F.goSettings(page); const sum = await F.cardSummary(page, 'ledger'); await F.openCard(page, 'ledger'); return { sum, box: await guardBox(page), card: await ledgerCardText(page) }; }
// 설정 맨 위 상태 줄(.card.mode-row) — 위치(첫 묶음 머리글 위인가)·글자·버튼. L3: 라벨·꼬리표·[방식 바꾸기]는 없다.
async function modeRow(page) {
  return page.evaluate(() => {
    const r = document.querySelector('.card.mode-row'); if (!r) return null;
    const q = s => { const e = r.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : ''; };
    const head = [...document.querySelectorAll('.setting-group-head .section-title')].find(e => e.innerText.includes('손님과 선금'));
    const first = head ? !!(r.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING) : false;
    const btns = [...r.querySelectorAll('button')].map(b => ({ a: b.dataset.a, t: b.innerText.trim(), prim: /btn-primary/.test(b.className) }));
    return { label: q('.mode-row-label'), name: q('.mode-row-name'), tag: !!r.querySelector('.mode-tag'), desc: q('.mode-row-desc'), btns, ms: r.querySelectorAll('[data-a="mode-switch"]').length, beforeEnroll: first, fold: !!r.closest('.fold'), text: r.innerText.replace(/\s+/g, ' ').trim() };
  });
}
async function checkRow(page, st, label, { inbox = 0 } = {}) {
  await F.goSettings(page);
  const r = await modeRow(page);
  const want = (st === 'on' && inbox > 0) ? T.row.onInbox(inbox) : T.row[st];
  ok(!!r && r.name === want[0] && r.desc === want[1], `${label}: 맨 위 상태 줄 "${want[0]} / ${want[1]}" — ${JSON.stringify(r && { name: r.name, desc: r.desc })}`);
  ok(!!r && r.label === '' && !r.tag && !/쓰는 방식|서버 백업 포함|백업은 직접/.test(r.text), `${label}: "쓰는 방식" 라벨·방식 꼬리표가 없다 — ${JSON.stringify(r && r.text)}`);
  ok(!!r && r.beforeEnroll && !r.fold, `${label}: 줄은 첫 묶음 「손님과 선금」 머리 위, 접히지 않는 카드`);
  ok(!!r && r.ms === 0 && !/방식 바꾸기/.test(r.text), `${label}: [방식 바꾸기](mode-switch)가 없다`);
  if (st === 'on' && inbox > 0) ok(!!r && r.btns.length === 1 && r.btns[0].a === 'relay-inbox' && r.btns[0].t === '확인하기' && !r.btns[0].prim, `${label}: 새 명단이 있으면 [확인하기](relay-inbox, 진하지 않음) 하나 — ${JSON.stringify(r && r.btns)}`);
  else ok(!!r && r.btns.length === 0, `${label}: 줄 안에 버튼이 없다 — ${JSON.stringify(r && r.btns)}`);
  return r;
}
// 상태 줄이 없앤 입구 대신 — 카드에 있는 버튼 그대로: on·terms는 빨간 [자동 등록 중단], pending·blocked는 글씨 [이 기기에서만 쓸게요], gone은 홈 배너의 글씨.
async function tapStop(page) { await F.goSettings(page); await F.openCard(page, 'enroll-auto'); await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="relay-stop"]').click(); await F.sleep(300); }
async function tapGoLocalLink(page, a) { await F.goSettings(page); await F.openCard(page, 'enroll-auto'); await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator(`[data-a="${a}"]`).click(); await F.sleep(500); }
// pending·blocked: 글씨 "이 기기에서만 쓸게요"는 창 없이 곧장(글자가 방향을 말한다). 맨 위 줄에서 확인 창을 띄우던 길은 없어졌다.
async function checkGoLocalLink(d, st) {
  const { page } = d; const i0 = d.api.length, c0 = d.dialogs.length;
  await tapGoLocalLink(page, st === 'blocked' ? 'blocked-go-local' : 'store-register-never');
  const t = await F.toastText(page);
  ok((await page.locator('.choice-modal').count()) === 0 && d.dialogs.length === c0 && t.includes(T.neverToast) && d.api.length === i0, `L3 ${st} 글씨 [이 기기에서만 쓸게요] → 창 없이 곧장, 토스트 "${T.neverToast}", 서버 요청 0 — ${JSON.stringify(t)}`);
}
// 화면에 없는 동작을 강제로 누른다(V F1 재현 — 설정을 마친 뒤 처음 설정·켜는 절차 동작). 누른 뒤 단추는 지운다. onClick을 거치므로 문(wrapper)까지 본다.
async function forceAction(page, a) { await page.evaluate(x => { const b = document.createElement('button'); b.dataset.a = x; b.style.cssText = 'position:fixed;left:0;top:0'; document.querySelector('#app').appendChild(b); b.click(); setTimeout(() => b.remove(), 50); }, a); }
// (g) 설정을 마친 뒤: setup-*·enable-* 동작을 하나도 빠짐없이 강제로 불러도(enableFlow가 꺼져 있을 때) 저장·요청·화면이 그대로다. local이 아니면 enable-start도.
async function checkSetupDoneInert(d, label, { skipStart = false } = {}) {
  const { page } = d; await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 8000 }).catch(() => {});
  const keys = (await page.evaluate(() => window.__prepaidTestHooks.clickActionKeys())).filter(k => /^(setup|enable)-/.test(k) && !(skipStart && k === 'enable-start'));
  const db0 = await snapDb(page), i0 = d.api.length, sc0 = await page.evaluate(() => document.querySelector('#app').innerHTML.length), dl0 = d.dialogs.length;
  for (const k of keys) { await forceAction(page, k); await F.sleep(40); }
  await F.sleep(500);
  const t = await F.toastText(page);
  const shown = await page.evaluate(() => ({ flow: !!document.querySelector('#setupStoreName, #enableGoBtn, [data-a="enable-quit"]'), name: !!document.querySelector('#setupLocalName'), choice: !!document.querySelector('.choice-modal'), modal: !!document.querySelector('.modal') }));
  ok(keys.length >= 15, `${label}: 강제로 부른 동작이 ${keys.length}개(setup-*·enable-* 전부)`);
  ok((await snapDb(page)) === db0 && d.api.length === i0 && !shown.flow && !shown.name && !shown.choice && !shown.modal && !t && d.dialogs.length === dl0,
    `V F1/(g) ${label}: setup-*·enable-* ${keys.length}개를 강제로 눌러도 저장·요청·화면·토스트·기본 팝업이 그대로다 — 토스트 ${JSON.stringify(t)} ${JSON.stringify(shown)}`);
}

// 기기에서 시작(가게 이름 → 약관 → 비밀번호). 끝나면 완료 안내 화면.
async function goLocal(d, label, name = F.SHOP) {
  const used = await F.finishLocalByName(d.page, base, name);
  ok(used, `${label} 가게 이름 → 마지막 화면 → [완료]로 끝낼 수 있다`);
  return used;
}
async function addFirstRecord(page) { await F.addEmployee(page); await F.sleep(400); }
async function firstRecordModal(page, ms = 2500) {
  const got = await page.waitForFunction(t => { const e = document.querySelector('.choice-modal #choiceTitle'); return !!e && e.innerText.includes(t); }, T.firstTitle, { timeout: ms }).then(() => true, () => false);
  return got;
}
async function toFirstScreen(page) {
  await page.goto(base + '?e2e=1', { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName', { timeout: 15000 });
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.waitForSelector('#setupLocalName', { timeout: 15000 });
}
// 직전 라이브 앱(BASELINE_TAG)에서 "명단 받기 갈래로 처음 설정": 환영 → (방식 고르기: [공공기관 명단 받기]) → 가게 찾기 → 고르기 → 2/3 → 3/3 → 동의 → 완료 → 비밀번호.
async function baselineRegister(page, b, shop) {
  await page.goto(b + '?e2e=1', { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"], [data-a="setup-mode-reg"], #setupStoreName', { timeout: 15000 });
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.waitForSelector('[data-a="setup-mode-reg"], #setupStoreName', { timeout: 15000 });
  if (await page.locator('[data-a="setup-mode-reg"]').count()) await page.click('[data-a="setup-mode-reg"]');
  await page.waitForSelector('#setupStoreName');
  await page.fill('#setupStoreName', shop); await F.searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); await F.sleep(500);
  await page.locator('[data-a="setup-store-pick"]').nth(0).click();
  await page.waitForSelector('.setup-selected, [data-a="setup-next"]', { timeout: 10000 }); await F.sleep(300);
  await page.locator('[data-a="setup-next"]').first().click();
  await page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 });
  await page.locator('[data-a="agency-add-all"][data-ctx="setup"]').click().catch(() => {});
  await page.click('[data-a="setup-to-contact"]');
  await page.waitForSelector('#setupTermsChk'); await page.check('#setupTermsChk');
  await page.click('[data-a="setup-complete"]');
  await F.typePin4(page); await F.typePin4(page); await F.awaitUnlocked(page); await F.sleep(800);
}
const guideBtns = page => page.locator('.section-actions .action-btn').evaluateAll(a => a.map(b => ({ a: b.dataset.a, cls: b.className, t: b.innerText.replace(/\s+/g, ' ').trim() })));

// ══ (a) 새 설치 → 한 길(가게 이름 → 약관 → 비밀번호 → 완료) ══
let localFile = '';
await R.scenario('a', async () => {
  const d = await dev('a');
  const { page } = d;
  await toFirstScreen(page);
  const mt = await setupText(page);
  ok((await page.locator('.setup h1').innerText().catch(() => '')).trim() === T.nameTitle && mt.includes(T.nameLead), `LF-1 환영 다음 첫 화면은 곧 "${T.nameTitle}" — ${JSON.stringify(mt.slice(0, 80))}`);
  ok((await page.locator('[data-a="setup-mode-reg"], [data-a="setup-mode-local"], [data-a="setup-mode-back"]').count()) === 0 && !/어떻게 쓰실/.test(mt), 'LF-1 방식 고르기 화면·동작이 없다("어떻게 쓰실 건가요?" 없음)');
  ok((await page.locator('.setup input').count()) === 1 && (await page.locator('#setupStoreName, #setupStoreRegion, #setupManualAddr, #setupStoreTel').count()) === 0, 'LF-1 입력은 가게 이름 하나(가게 찾기·주소·전화 칸 없음)');
  const nx = page.locator('.setup .btn-primary');
  ok((await nx.count()) === 1 && (await nx.getAttribute('data-a')) === 'setup-local-name-next' && (await nx.innerText()).trim() === '다음', 'LF-1 진한 [다음] 하나');
  ok((await page.locator('.setup .setup-actions button').count()) === 1, 'LF-1 가게 이름 화면에는 [이전]이 없다(버튼은 [다음] 하나)');
  const rl = page.locator('.setup [data-a="welcome-restore"]');
  ok((await rl.count()) === 1 && (await rl.innerText()).trim() === T.restore, `LF-1 되찾기 글씨 "${T.restore}"가 가게 이름 화면 아래에 있다`);
  const below = await page.evaluate(() => { const i = document.querySelector('#setupLocalName'), r = document.querySelector('.setup [data-a="welcome-restore"]'); return !!i && !!r && i.getBoundingClientRect().bottom < r.getBoundingClientRect().top; });
  ok(below, 'LF-1 되찾기 글씨는 입력 칸 아래');
  await nx.click(); await F.sleep(200);
  ok((await F.toastText(page)).includes(T.nameEmpty) && (await page.locator('#setupLocalName').count()) === 1, `빈 이름 → 토스트 "${T.nameEmpty}", 화면 그대로`);
  // 입력 보존 — 다시 그리기(온라인·오프라인 신호)·토스트에도 입력 노드·값·초점이 남는다(설계 원칙 ①)
  await page.locator('#setupLocalName').click();
  await page.keyboard.type('맛나');
  await page.evaluate(() => { document.querySelector('#setupLocalName').__probe = 'alive'; });
  await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); }); await F.sleep(300);
  const kept = await page.evaluate(() => { const i = document.querySelector('#setupLocalName'); return { v: i && i.value, f: !!i && document.activeElement === i, s: i && i.selectionStart }; });
  ok(kept.v === '맛나' && kept.f && kept.s === 2, `B6 온라인·오프라인 신호로 다시 그려져도 값·초점·커서가 남는다 — ${JSON.stringify(kept)}`);
  const cdp = await d.ctx.newCDPSession(page);
  const seen = [];
  for (const st of [{ c: 'ㅅ' }, { c: '시' }, { c: '식', commit: true }, { c: 'ㄷ' }, { c: '다' }, { c: '당', commit: true }]) {
    await cdp.send('Input.imeSetComposition', { text: st.c, selectionStart: st.c.length, selectionEnd: st.c.length }); await F.sleep(50);
    seen.push(await page.evaluate(() => { const i = document.querySelector('#setupLocalName'); return { v: i && i.value, f: !!i && document.activeElement === i }; }));
    if (st.commit) { await cdp.send('Input.insertText', { text: st.c }); await F.sleep(50); }
  }
  ok(seen.map(s => s.v).join('|') === '맛나ㅅ|맛나시|맛나식|맛나식ㄷ|맛나식다|맛나식당' && seen.every(s => s.f), `B6 한글 조합 입력이 한 타씩 들어가고 초점이 남는다 — ${seen.map(s => s.v).join('|')}`);
  ok(await page.evaluate(() => { const i = document.querySelector('#setupLocalName'); return !!i && i.__probe === 'alive'; }), 'B6 치는 동안 입력 칸 노드가 바뀌지 않는다(폰 키보드가 닫히지 않는다)');
  await page.fill('#setupLocalName', F.SHOP);
  await page.locator('[data-a="setup-local-name-next"]').click(); await page.waitForSelector('[data-a="setup-local-complete"]', { timeout: 5000 }).catch(() => {});
  const ft = await setupText(page);
  ok(ft.includes('마지막 단계') && ft.includes('약관 동의') && ft.includes(T.localFinalBody) && ft.includes(T.localFinalWarn), 'LF-1 마지막 화면 그대로(마지막 단계·약관 동의·본문·경고 상자)');
  await page.locator('[data-a="setup-back2"]').click(); await page.waitForSelector('#setupLocalName', { timeout: 5000 }).catch(() => {});
  ok((await page.locator('#setupLocalName').count()) === 1 && (await page.locator('#setupLocalName').inputValue()) === F.SHOP, '마지막 화면 [이전] → 가게 이름 화면(이름 그대로)');
  await page.locator('[data-a="setup-local-name-next"]').click(); await page.waitForSelector('#setupTermsChk');
  await page.check('#setupTermsChk');
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('#setupLocalName'); await page.click('[data-a="setup-local-name-next"]'); await page.waitForSelector('#setupTermsChk');
  ok(await page.locator('#setupTermsChk').isChecked(), '같은 길 안의 [이전]/[다음] 왕복은 동의 체크를 유지한다');
  await page.click('[data-a="setup-local-complete"]');
  await F.typePin4(page); await F.typePin4(page); await F.awaitUnlocked(page); await F.sleep(800);
  const guide = await F.appText(page);
  ok(guide.includes(T.localDoneTitle) && guide.includes(T.oneDevice) && guide.includes(T.localDoneBox) && guide.includes(T.localDoneLine), `LF-1 완료 안내: 제목·한 대 문장·백업 상자·"${T.localDoneLine}" — ${JSON.stringify(guide.slice(0, 340))}`);
  const gb = await guideBtns(page);
  ok(gb.length === 2 && gb[0].a === 'guide-add-employee' && /btn-primary/.test(gb[0].cls) && gb[1].a === 'enable-start' && /btn-secondary/.test(gb[1].cls) && !/btn-primary/.test(gb[1].cls) && gb[1].t.includes(T.enableBtn) && gb[1].t.includes(T.enableBtnSub), `LF-1 완료 화면 버튼 둘: 진한 [한 명씩 등록] + 보조 [${T.enableBtn}](enable-start) + 설명 — ${JSON.stringify(gb)}`);
  ok((await page.locator('.btn-primary').count()) === 1, '완료 화면의 진한 버튼은 하나');
  ok(!guide.includes('[방식 바꾸기]'), '완료 화면에 [방식 바꾸기] 말이 없다');
  // 같은 실행에서 강제 호출(메모리에 가게 이름이 남아 있어도 — 설정을 마친 뒤 처음 설정 동작은 무동작)
  await checkSetupDoneInert(d, 'local(완료 안내 화면에서)', { skipStart: true });
  await F.dismissGuide(page);
  await F.sleep(1000);
  await checkSetupDoneInert(d, 'local(홈에서)', { skipStart: true });
  ok(d.api.length === 0 && d.idx.length === 0, `B1 처음부터 홈까지 /api·/storeidx 요청 0 — api ${d.api.map(e => e.path).join(',')} · idx ${d.idx.length}`);
  const m = (await F.readDb(page)).meta;
  ok(m.storeRegisterPending === false && m.termsAgreedVer === F.TERMS_VER && !m.restaurantId && m.setupComplete === true, `B1 저장 meta: storeRegisterPending:false · termsAgreedVer — ${JSON.stringify({ p: m.storeRegisterPending, v: m.termsAgreedVer, rid: m.restaurantId })}`);
  ok(m.shopName === F.SHOP && m.shopAddr === '' && m.shopTel === '' && !m.contactEmail && m.autoCloudBackup === undefined, `가게 이름 저장, 주소·전화 빈 값, autoCloudBackup은 아직 적지 않음 — ${JSON.stringify({ n: m.shopName, a: m.shopAddr, t: m.shopTel, c: m.autoCloudBackup })}`);
  await F.reloadUnlock(page); await F.goHome(page); await F.sleep(400);
  ok((await page.locator('.banner[data-a="go-register-store"]').count()) === 0, '(a) 다시 열어도 등록 안내 배너가 없다');
  const pills = serverPills(await F.pillTxt(page));
  ok(pills.length === 1 && pills[0] === T.pillLocal, `홈 칩 "${T.pillLocal}"(그대로) — ${JSON.stringify(pills)}`);
  await checkRow(page, 'local', 'local');
  ok((await F.cardSummary(page, 'enroll-auto')) === T.sumLocal, `[공공기관 명단 받기] 카드 요약 "${T.sumLocal}"`);
  await F.openCard(page, 'enroll-auto');
  const lb = page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="enable-start"]');
  ok((await lb.count()) === 1 && (await lb.innerText()).includes(T.enableBtn) && ((await lb.getAttribute('class')) || '').includes('btn-primary'), `local 카드의 [${T.enableBtn}](enable-start, 이 카드의 진한 버튼 하나 — L3)`);
  const g = await guardInfo(page);
  ok(!g.box.includes('서버 자동 백업') && !g.box.includes('서버 백업 (매주)') && (await page.locator('.guard-unreg').count()) === 0, 'local 백업 파일 카드에는 서버 줄·"가게를 등록하면 서버에도…" 줄이 없다');
  ok(g.card.includes(T.guardLocalNote), `local guard-note "${T.guardLocalNote}"`);
  ok(d.api.length === 0 && d.idx.length === 0, `(a) 다시 열기·설정 화면까지 서버·색인 요청 0 — ${d.api.map(e => e.path).join(', ')}`);
  okNow(d.errors.length === 0 && d.dialogs.length === 0, '(a) 페이지 예외·기본 팝업 0' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

// ══ (b) 켜는 절차 — 화면 3장 · 그만두기 · 입력 보존 · 저장 값 ══
await R.scenario('b', async () => {
  const d = await dev('b');
  const { page } = d;
  await goLocal(d, 'b', '맛나식당');
  await F.putMeta(page, { departments: ['특별과', '총무과'] }); await F.reloadUnlock(page);
  const before = await F.readDb(page);
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  const i0 = d.api.length;
  await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="enable-start"]').click();
  await page.waitForSelector('#setupStoreName', { timeout: 8000 }).catch(() => {});
  const t1 = await setupText(page);
  ok((await page.locator('.setup-step').innerText().catch(() => '')).trim() === T.enableTitle + ' · 1 / 3', `켜는 절차 머리글 "${T.enableTitle} · 1 / 3" — ${JSON.stringify(await page.locator('.setup-step').innerText().catch(() => ''))}`);
  ok((await page.locator('.app .nav, [data-a="screen"]').count()) === 0, '켜는 절차는 전체 화면(탭 없음)');
  ok((await page.locator('#setupStoreName').inputValue()) === '맛나식당', '1/3 가게 이름 칸은 사장님이 적어 둔 가게 이름으로 미리 채워진다');
  ok((await page.locator('[data-a="setup-manual-toggle"], #setupManualName').count()) === 0 && !t1.includes('직접 입력'), '1/3에 [직접 입력할게요]가 없다');
  ok((await page.locator('.setup [data-a="setup-mode-back"], .setup [data-a="setup-local"]').count()) === 0, '1/3에 [방식 다시 고르기]·"이 기기에서만" 글씨가 없다');
  const qb = page.locator('.setup [data-a="enable-quit"]');
  ok((await qb.count()) === 1 && (await qb.innerText()).trim() === '그만두기' && !((await qb.getAttribute('class')) || '').includes('btn-primary'), '1/3 왼쪽 아래 [그만두기](진하지 않음)');
  const lr = await page.evaluate(() => { const b = document.querySelector('[data-a="enable-quit"]'); const r = b.getBoundingClientRect(); return { left: r.left, w: innerWidth }; });
  ok(lr.left < lr.w / 2, `[그만두기]는 화면 왼쪽 — ${JSON.stringify(lr)}`);
  // 검색: 실패해도 직접 입력으로 안내하지 않는다(거짓 안내 금지)
  d.relay.st.mode = 'abort';
  await page.fill('#setupStoreName', '없는식당'); await page.fill('#setupStoreRegion', '');
  await page.click('[data-a="setup-store-search"]'); await F.sleep(800);
  await page.fill('#setupStoreRegion', '광진구 구의동'); await page.click('[data-a="setup-store-search"]'); await F.sleep(1500);
  d.relay.st.mode = 'normal';
  const tf = await setupText(page);
  ok(!tf.includes('직접 입력') && (await page.locator('[data-a="setup-manual-toggle"]').count()) === 0, `검색이 안 되는 날에도 "직접 입력" 안내·버튼이 없다 — ${JSON.stringify(tf.slice(0, 240))}`);
  // [그만두기] → 들어온 화면(설정)으로, 저장·요청 불변
  const db0 = await snapDb(page);
  await qb.click(); await F.sleep(500);
  ok((await page.locator('#setupStoreName').count()) === 0 && (await page.locator('.fold-head[data-card="enroll-auto"]').count()) === 1, '[그만두기] → 들어온 화면(설정)');
  ok((await snapDb(page)) === db0 && JSON.stringify((await F.readDb(page)).meta.departments) === JSON.stringify(before.meta.departments), '그만두면 저장이 그대로다');
  ok(d.apiSince(i0).filter(e => /register-key|ledger-backup/.test(e.path)).length === 0, '그만두기까지 register-key·ledger-backup 요청 0');
  // 완료 안내에서 들어와 그만두면 완료 안내로
  await F.lockNow(page); await F.unlock(page); // 다시 잠금 풀기(절차·화면 상태가 깨끗한지)
  await page.evaluate(() => { window.__t = 1; });
  await page.evaluate(() => document.querySelector('#app').innerHTML.length);
  // 1/3 → 가게 고르기 → 확인 → 2/3
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="enable-start"]').click(); await page.waitForSelector('#setupStoreName');
  await page.fill('#setupStoreName', F.SHOP); await F.searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); await F.sleep(400);
  await page.locator('[data-a="setup-store-pick"]').nth(0).click();
  await page.waitForSelector('.setup-selected', { timeout: 8000 });
  const conf = await setupText(page);
  const prim = page.locator('.setup .btn-primary');
  ok((await prim.count()) === 1 && (await prim.getAttribute('data-a')) === 'setup-next' && (await prim.innerText()).trim() === '다음', '확인 화면: 진한 [다음](setup-next) 하나');
  ok(!conf.includes('이 기기에서만') && (await page.locator('.setup [data-a="setup-local"]').count()) === 0 && (await page.locator('[data-a="setup-store-again"]').count()) === 1, '확인 화면에 "이 기기에서만" 글씨가 없고 [다른 가게 다시 고르기]는 있다');
  const dbSel = await snapDb(page);
  ok(dbSel === db0, '가게를 골라 확인 화면까지 가도 저장은 그대로(켜기 전에는 아무것도 쓰지 않는다)');
  await page.locator('[data-a="setup-next"]').first().click(); await page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 });
  const t2 = await setupText(page);
  ok((await page.locator('.setup-step').innerText()).trim() === T.enableTitle + ' · 2 / 3', '2/3 머리글');
  const tags = await page.locator('.dept-tag').allInnerTexts();
  ok(tags.map(s => s.replace(/×/g, '').trim()).join('|') === '특별과|총무과', `2/3은 지금 저장된 부서 목록에서 시작한다 — ${JSON.stringify(tags)}`);
  await page.click('[data-a="setup-to-contact"]'); await page.waitForSelector('#enableGoBtn');
  const t3 = await setupText(page);
  ok((await page.locator('.setup-step').innerText()).trim() === T.enableTitle + ' · 3 / 3', '3/3 머리글');
  ok((await page.locator('#setupTermsChk, .terms-card').count()) === 0 && !t3.includes('이용약관에 동의'), '3/3에 약관 동의 상자가 없다(이미 동의)');
  ok(t3.includes(F.STAGE.serverMayStopNote) && (await page.locator('.enable-stop-note').count()) === 1, `3/3에 서버 기능 안내 한 줄(SERVER_MAY_STOP_NOTE 그대로) — 서버 기능을 쓰기 시작하는 자리(L7)`);
  const cb = page.locator('#enableCloudChk');
  ok((await cb.count()) === 1 && (await cb.isChecked()) && t3.includes(T.cloudLine) && t3.includes(T.cloudSub), `3/3 체크 줄 "${T.cloudLine}"은 처음 켜져 있고 설명 한 줄이 있다 — ${JSON.stringify(t3.slice(0, 300))}`);
  const pb = page.locator('.setup .btn-primary');
  ok((await pb.count()) === 1 && (await pb.getAttribute('data-a')) === 'enable-go' && (await pb.innerText()).trim() === '켜기', '3/3 진한 버튼은 [켜기] 하나');
  ok((await page.locator('.setup [data-a="setup-back2"]').count()) === 1, '3/3 [이전]');
  // 입력 보존: 이메일을 치고 다시 그려도 남는다
  await page.fill('#setupContactEmail', 'order@demo.example');
  await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); }); await F.sleep(300);
  ok((await page.locator('#setupContactEmail').inputValue()) === 'order@demo.example', '3/3 이메일 칸은 다시 그려도 남는다');
  await page.uncheck('#enableCloudChk');
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('[data-a="setup-to-contact"]'); await page.click('[data-a="setup-to-contact"]'); await page.waitForSelector('#enableGoBtn');
  ok(!(await page.locator('#enableCloudChk').isChecked()) && (await page.locator('#setupContactEmail').inputValue()) === 'order@demo.example', '2/3을 다녀와도 체크·이메일 값이 남는다');
  ok(d.apiSince(i0).filter(e => /register-key|ledger-backup/.test(e.path)).length === 0, '[켜기] 앞에는 register-key·ledger-backup 요청이 한 건도 없다');
  await d.ctx.close();
});

// ══ (c) [켜기] 결과 = 직전 라이브 앱의 "명단 받기 갈래" 결과와 같은가 ══
const ALLOWED_DIFF = {
  autoCloudBackup: '새 앱은 켜기 화면의 체크를 명시 저장한다(true) — 예전 앱은 적지 않았다(undefined = 켜짐)',
  contactEmail: '값은 같게 두고 본다(둘 다 빈 값)', // 비교에서는 같아야 한다
};
await R.scenario('c', async () => {
  let baseHtml = '';
  const tag = process.env.BASELINE_TAG || 'live-beta68';
  try { baseHtml = process.env.BASELINE_HTML || F.baselineHtml(tag); } catch (e) { okNow(false, `비교 기준 앱을 꺼내지 못함(git show ${tag}:index.html) — ` + String(e.message).slice(0, 100)); return; }
  const B = await F.startStatic(baseHtml);
  async function run(name, b, isNew) {
    const d = await dev(name, { base: b });
    const i0 = d.api.length;
    if (isNew) { await F.pickStoreBySearch(d.page, b, F.SHOP, 0, F.SHOP); await F.finishRegBranch(d.page); }
    else await baselineRegister(d.page, b, F.SHOP);
    await F.dismissGuide(d.page); await F.sleep(3000);
    const all = d.api.map(e => e.method + ' ' + e.path);
    const meta = (await F.readDb(d.page)).meta;
    const gm = await d.page.evaluate(() => document.title);
    await d.ctx.close();
    return { all, meta, i0 };
  }
  const old = await run('c-base', B.base, false);
  const cur = await run('c-now', base, true);
  B.srv.close();
  okNow(JSON.stringify(cur.all) === JSON.stringify(old.all), `(c) 처음부터의 /api 요청 순서가 ${tag}의 "명단 받기로 처음 설정"과 같다 — 지금 ${JSON.stringify(cur.all)} / 기준 ${JSON.stringify(old.all)}`);
  const kOld = Object.keys(old.meta).sort(), kCur = Object.keys(cur.meta).sort();
  const added = kCur.filter(k => !kOld.includes(k)), removed = kOld.filter(k => !kCur.includes(k));
  okNow(JSON.stringify(added) === JSON.stringify(['autoCloudBackup']) && removed.length === 0, `(c) 저장 meta 키: 더한 것은 autoCloudBackup 하나뿐(허용: ${ALLOWED_DIFF.autoCloudBackup}) — 더함 ${JSON.stringify(added)} / 뺌 ${JSON.stringify(removed)}`);
  const SAME = ['setupComplete', 'shopName', 'shopAddr', 'shopTel', 'orgName', 'departments', 'restaurantId', 'relayStoreName', 'storeAddr', 'storeRegisterPending', 'storeRegisterBlocked', 'welcomeSeen', 'relayServer', 'termsAgreedVer', 'contactEmail', 'contactKakaoLink'];
  // 약관 판이 다른 기준 앱은 자기 판(TERMS_VER)을 저장한다 — 각 앱은 자기 판에 동의한 값을 쓰는 것이 같은 일이다(L7, 판 2026-12c).
  const baseTV = F.termsVerOfFile(baseHtml);
  okNow(old.meta.termsAgreedVer === baseTV && cur.meta.termsAgreedVer === F.TERMS_VER, `(c) 약관 동의 판: 기준 앱은 자기 판(${baseTV}), 지금 앱은 지금 판(${F.TERMS_VER})을 저장한다 — ${old.meta.termsAgreedVer} / ${cur.meta.termsAgreedVer}`);
  const diffV = SAME.filter(k => k !== 'termsAgreedVer').filter(k => JSON.stringify(old.meta[k]) !== JSON.stringify(cur.meta[k]));
  okNow(diffV.length === 0, `(c) 정해진 값(가게·부서·등록 상태·약관 판·연락처)이 같다 — 다름 ${diffV.map(k => `${k}:${JSON.stringify(old.meta[k])}→${JSON.stringify(cur.meta[k])}`).join(', ')}`);
  okNow(cur.meta.autoCloudBackup === true, '(c) 새 앱은 서버 백업 체크(켜짐)를 autoCloudBackup:true로 명시 저장한다');
  const common = kOld.filter(k => !SAME.includes(k) && kCur.includes(k));
  const typeDiff = common.filter(k => (k === 'inboxCountCache' ? typeof ((old.meta[k] && old.meta[k].n) ?? old.meta[k]) !== typeof ((cur.meta[k] && cur.meta[k].n) ?? cur.meta[k]) : typeof old.meta[k] !== typeof cur.meta[k]));
  okNow(typeDiff.length === 0, `(c) 나머지(시각·열쇠) 값의 형태가 같다 — 다름 ${typeDiff.join(', ')}`);
  // 시간 값 두 개는 같은 일을 한 순서대로 — 약관 동의 시각은 처음 설정 때(켜기에서 다시 쓰지 않는다)
  okNow(!!cur.meta.termsAgreedAt && !!cur.meta.relayRegisteredAt, '(c) termsAgreedAt·relayRegisteredAt 있음');
});

// ══ (c2) [켜기] 저장: 사장님이 적은 이름 지킴·약관 불변·완료 화면 ══
await R.scenario('c2', async () => {
  const d = await dev('c2');
  const { page } = d;
  await goLocal(d, 'c2', '맛나식당');
  const m0 = (await F.readDb(page)).meta;
  await F.dismissGuide(page);
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="enable-start"]').click(); await page.waitForSelector('#setupStoreName');
  await page.fill('#setupStoreName', F.SHOP); await F.searchNameOnly(page);
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); await F.sleep(400);
  await page.locator('[data-a="setup-store-pick"]').nth(0).click(); await page.waitForSelector('.setup-selected');
  await page.locator('[data-a="setup-next"]').first().click(); await page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 });
  await page.click('[data-a="setup-to-contact"]'); await page.waitForSelector('#enableGoBtn');
  const iK = d.api.length;
  await page.click('#enableGoBtn');
  await page.waitForSelector('#enableGoBtn', { state: 'detached', timeout: 20000 }); await F.sleep(800);
  const m = (await F.readDb(page)).meta;
  ok(m.shopName === '맛나식당' && m.relayStoreName === F.SHOP && m.restaurantId === F.RID, `사장님이 적은 가게 이름은 덮어쓰지 않는다(shopName 그대로, 공식 이름은 relayStoreName) — ${JSON.stringify({ n: m.shopName, r: m.relayStoreName })}`);
  ok(m.shopAddr === F.ADDR && m.storeAddr === F.ADDR, `shopAddr가 비어 있었으므로 공식 주소로 채운다 — ${JSON.stringify({ a: m.shopAddr, s: m.storeAddr })}`);
  ok(m.setupComplete === true && m.termsAgreedAt === m0.termsAgreedAt && m.termsAgreedVer === m0.termsAgreedVer, 'setupComplete·termsAgreedAt·termsAgreedVer는 다시 쓰지 않는다(값 그대로)');
  ok(m.autoCloudBackup === true && m.storeRegisterPending === false && !!m.relayRegisteredAt, `autoCloudBackup:true 명시 저장·등록 성공 — ${JSON.stringify({ c: m.autoCloudBackup, p: m.storeRegisterPending })}`);
  const gt = await F.appText(page);
  ok(gt.includes(T.enabledTitle) && gt.includes(T.emailLater) && gt.includes('지금 꼭 할 일'), `등록 완료 화면: 제목 "${T.enabledTitle}"·접수 이메일 한 줄·"지금 꼭 할 일" 상자 — ${JSON.stringify(gt.slice(0, 260))}`);
  const gb = await guideBtns(page);
  ok(gb.length === 2 && gb[0].a === 'guide-add-employee' && gb[1].a === 'guide-start-agency' && gb[1].t.includes('공공기관에서 보낸 명단 받기'), `등록 완료 화면 버튼([한 명씩 등록]·[공공기관에서 보낸 명단 받기]) — ${JSON.stringify(gb)}`);
  ok(d.apiSince(iK).filter(e => e.path === '/api/register-key').length === 1, '[켜기] 뒤 register-key 1회');
  // 강제 호출: 켠 뒤에도(on 상태) 처음 설정·켜는 절차 동작은 무동작
  await F.dismissGuide(page);
  await checkSetupDoneInert(d, 'on(켠 직후)');
  okNow(d.errors.length === 0 && d.consoleErrors.length === 0, '(c2) 페이지 예외·콘솔 오류 0' + (d.consoleErrors[0] ? ' — ' + d.consoleErrors[0] : ''));
  await d.ctx.close();
  // 이메일을 적고 켜면 이메일 줄이 없고 연락처가 서버로 간다
  const e = await dev('c2-email');
  await F.pickStoreBySearch(e.page, base, F.SHOP, 0, F.SHOP);
  await e.page.locator('[data-a="setup-next"]').first().click(); await e.page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 }); await e.page.click('[data-a="setup-to-contact"]');
  await e.page.waitForSelector('#enableGoBtn'); await e.page.fill('#setupContactEmail', 'order@demo.example'); await e.page.click('#enableGoBtn');
  await e.page.waitForSelector('#enableGoBtn', { state: 'detached', timeout: 20000 }); await F.sleep(1200);
  const me = (await F.readDb(e.page)).meta; const ge = await F.appText(e.page);
  ok(me.contactEmail === 'order@demo.example' && !ge.includes(T.emailLater) && e.api.some(x => x.path === '/api/contact'), `접수 이메일을 적고 켜면 저장·서버 등록·완료 화면에 이메일 줄 없음 — ${JSON.stringify(me.contactEmail)}`);
  await e.ctx.close();
});

// ══ (e) 서버 백업 체크 켬/끔 → autoCloudBackup과 ledger-backup 요청 ══
await R.scenario('e-cloud', async () => {
  for (const cloud of [true, false]) {
    const d = await dev('e-cloud-' + cloud);
    const { page } = d;
    await F.setupThenEnable(page, base, { cloud });
    const mk = (await F.readDb(page)).meta;
    ok(mk.autoCloudBackup === cloud && !!mk.restaurantId, `(e) 체크 ${cloud ? '켬' : '끔'} → autoCloudBackup:${cloud} 명시 저장 — ${JSON.stringify(mk.autoCloudBackup)}`);
    ok(d.api.filter(e => /ledger-backup/.test(e.path)).length === 0, `(e) 체크 ${cloud ? '켬' : '끔'}: [켜기]까지 ledger-backup 요청 0`);
    await F.dismissGuide(page);
    await F.putMeta(page, v1SeedBackup()); await F.reloadUnlock(page);
    await F.addEmployee(page); await F.sleep(500);
    await F.lockNow(page); await F.unlock(page); await F.sleep(4500);
    const lb = d.api.filter(e => /ledger-backup/.test(e.path)).length;
    if (cloud) ok(lb > 0, `(e) 켠 가게: 기록을 적고 잠금을 풀면 서버 백업 요청이 나간다 — ${lb}건`);
    else ok(lb === 0, `(e) 끈 가게: 기록을 적고 잠금을 풀어도 ledger-backup 요청 0 — ${lb}건`);
    await d.ctx.close();
  }
});
function v1SeedBackup() { return F.v1Seed(); }

// ══ (d) 다른 기기에 이미 등록된 가게(C-3) · 켜기 실패·막힘 ══
function otherPub() { const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); return publicKey.export({ type: 'spki', format: 'der' }).toString('base64'); }
const OTHER_PUB = otherPub();
await R.scenario('d', async () => {
  const relay = newRelay(); relay.st.reg.set(F.RID, { pub: OTHER_PUB, name: F.SHOP, district: null, deregAt: null });
  const d = await dev('d', { relay, allowConsole: [/register/i] });
  await F.pickStoreBySearch(d.page, base, F.SHOP, 0);
  okNow((await d.page.locator('.setup .btn-primary[data-a="welcome-restore"]').count()) === 1, '(d) C-3: 되찾기 구조 그대로(진한 [백업 파일로 되찾기])');
  okNow((await d.page.locator('button.link-btn[data-a="setup-next"]').count()) === 1, '(d) C-3: 글씨 "백업 파일이 없어요 — 새로 등록해 볼게요" 그대로');
  ok((await d.page.locator('[data-a="setup-local"]').count()) === 0 && !(await setupText(d.page)).includes('이 기기에서만 쓸게요'), '(d) C-3: "이 기기에서만 쓸게요" 글씨가 없다(이미 이 기기에서 쓰는 중이다)');
  ok((await d.page.locator('[data-a="enable-quit"], [data-a="setup-store-again"]').count()) >= 1, '(d) C-3: 나가는 길([다시 고르기]) 있음');
  // 새로 등록해 본다 → 401 → 막힘(blocked), 절차는 끝나고 홈으로
  await d.page.locator('button.link-btn[data-a="setup-next"]').click(); await d.page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 });
  await d.page.click('[data-a="setup-to-contact"]'); await d.page.waitForSelector('#enableGoBtn'); await d.page.click('#enableGoBtn');
  await d.page.waitForSelector('#enableGoBtn', { state: 'detached', timeout: 20000 }); await F.sleep(1200);
  const m = (await F.readDb(d.page)).meta;
  ok(!!m.storeRegisterBlocked && !m.restaurantId && m.autoCloudBackup === true, `(d) 막힘(401): storeRegisterBlocked 표지·등록 없음·autoCloudBackup 값은 적혀 있다 — ${JSON.stringify({ b: m.storeRegisterBlocked && m.storeRegisterBlocked.id, c: m.autoCloudBackup })}`);
  ok((await d.page.locator('#enableGoBtn, .setup').count()) === 0 && (await d.page.locator('[data-a="screen"][data-screen="settings"]').count()) === 1, '(d) 막힘 뒤 절차를 나가 홈으로(탭이 보인다)');
  okNow(d.api.filter(e => /ledger-backup\/seg|ledger-backup$/.test(e.path) && e.method === 'POST').length === 0, '(d) 막힘이면 서버 백업 요청 0');
  await d.ctx.close();
  // 오프라인·서버 끊김: 등록 대기(pending)로 끝나고 홈, 장부는 그대로
  const r2 = newRelay(); const e = await dev('d-abort', { relay: r2, allowConsole: [/register|Failed|net::/i] });
  await F.pickStoreBySearch(e.page, base, F.SHOP, 0);
  r2.st.mode = 'abort';
  await F.finishRegBranch(e.page);
  const m2 = (await F.readDb(e.page)).meta;
  ok(m2.storeRegisterPending === true && !m2.restaurantId && m2.autoCloudBackup === true, `(d) 서버가 끊긴 날: 등록 대기(pending)·등록 없음 — ${JSON.stringify({ p: m2.storeRegisterPending })}`);
  ok((await e.page.locator('[data-a="screen"][data-screen="settings"]').count()) === 1, '(d) 끊긴 뒤 절차를 나가 홈으로');
  await e.ctx.close();
});

// ══ (e2) 서버 기능 종료 ══
await R.scenario('e', async () => {
  const end = F.kstDate(NOW - F.DAY);
  const d = await dev('e', { init: `window.__serverEnd={notice:'',end:'${end}'};` });
  await toFirstScreen(d.page);
  ok((await d.page.locator('#setupLocalName').count()) === 1, '종료 상태: 곧장 가게 이름 화면');
  const t = await setupText(d.page);
  ok(t.includes(T.endedLine), `종료 상태: 위에 "${T.endedLine}"`);
  ok((await d.page.locator('.setup .setup-actions button').count()) === 1, '종료 상태: [이전] 없음');
  ok((await d.page.locator('.setup [data-a="welcome-restore"]').count()) === 1, '종료 상태: 되찾기 글씨는 그대로');
  await d.page.fill('#setupLocalName', '종료식당'); await d.page.click('[data-a="setup-local-name-next"]');
  await d.page.waitForSelector('#setupTermsChk'); await d.page.check('#setupTermsChk'); await d.page.click('[data-a="setup-local-complete"]');
  await F.typePin4(d.page); await F.typePin4(d.page); await F.awaitUnlocked(d.page); await F.sleep(600);
  const g = await F.appText(d.page);
  ok(g.includes(T.localDoneTitle) && !g.includes(T.localDoneLine) && !g.includes(T.enableBtn) && (await d.page.locator('[data-a="enable-start"]').count()) === 0, 'ended 완료 화면: "완료 — 이 기기에서만 쓰는 가게예요", [공공기관 명단 받기 켜기]·"나중에 설정에서도" 줄 없음');
  ok(g.includes(T.oneDevice), 'ended 완료 화면에도 한 대 문장');
  await F.dismissGuide(d.page);
  await checkSetupDoneInert(d, 'ended');
  await checkRow(d.page, 'ended', 'ended');
  ok(d.api.length === 0 && d.idx.length === 0, `종료 상태 처음 설정·설정 화면까지 서버·색인 요청 0 — ${d.api.map(e => e.path).join(',')}`);
  await d.ctx.close();
});

// ══ (r) 진입점 5곳 → local에서는 전부 켜는 절차 ══
await R.scenario('r', async () => {
  const d = await dev('r');
  const { page } = d;
  await goLocal(d, 'r');
  const flowOpen = async (label) => { await page.waitForSelector('#setupStoreName', { timeout: 4000 }).catch(() => {}); const o = (await page.locator('#setupStoreName').count()) === 1 && (await page.locator('#storeName').count()) === 0; return o; };
  const quit = async () => { await page.locator('[data-a="enable-quit"]').click(); await F.sleep(300); };
  // 완료 화면 두 버튼
  await page.locator('[data-a="enable-start"]').click(); ok(await flowOpen(), '완료 화면의 [공공기관 명단 받기 켜기] → 켜는 절차');
  await quit();
  ok((await page.locator('[data-a="guide-dismiss"]').count()) === 1, '완료 화면에서 들어와 그만두면 완료 화면으로 돌아온다');
  await F.dismissGuide(page);
  // 설정 카드 버튼
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="enable-start"]').click(); ok(await flowOpen(), '설정 [자동 등록] 카드의 [공공기관 명단 받기 켜기] → 켜는 절차');
  await quit();
  ok((await page.locator('.fold-head[data-card="enroll-auto"]').count()) === 1, '설정에서 들어와 그만두면 설정으로');
  // L3: 맨 위 줄에는 [방식 바꾸기]가 없다 — mode-switch를 강제로 불러도 아무 일이 없다(절차·창·요청·저장 0)
  { const db0 = await snapDb(page), i0 = d.api.length; await forceAction(page, 'mode-switch'); await F.sleep(400);
    ok(!(await flowOpen()) && (await page.locator('.choice-modal').count()) === 0 && (await page.locator('.mode-row [data-a="mode-switch"]').count()) === 0 && (await snapDb(page)) === db0 && d.api.length === i0, 'L3 맨 위 줄에 [방식 바꾸기]가 없고, mode-switch를 강제로 불러도 아무 일 없음(절차·창·요청·저장 0)'); }
  // 나머지 세 동작을 강제로(화면에 단추가 없는 자리에서도 같은 곳으로)
  for (const a of ['relay-find-store', 'go-register-store', 'guide-start-agency']) {
    await forceAction(page, a); ok(await flowOpen(), `local에서 ${a} → 켜는 절차(설정의 가게 찾기 창이 아니다)`);
    await quit(); await F.goSettings(page);
  }
  // 약관 판이 다르면 켜는 절차 대신 약관 창
  await F.putMeta(page, { termsAgreedVer: '2026-01', termsLaterVer: F.TERMS_VER }); await F.reloadUnlock(page); await F.goSettings(page); await F.sleep(300);
  await forceAction(page, 'enable-start'); await F.sleep(400);
  ok((await page.locator('#setupStoreName').count()) === 0 && (await page.locator('.modal').count()) >= 1, '약관 판이 다르면 enable-start는 약관 창을 연다(절차는 열리지 않는다)');
  await d.ctx.close();
  ok(d.consoleErrors.length === 0, '(r) 콘솔 오류 0' + (d.consoleErrors[0] ? ' — ' + d.consoleErrors[0] : ''));
});

// ══ (h) 잠금: enable-start 무동작·잠기면 절차가 끝남 ══
await R.scenario('h-lock', async () => {
  const d = await dev('h-lock');
  const { page } = d;
  await goLocal(d, 'h-lock'); await F.dismissGuide(page);
  await F.lockNow(page);
  const db0 = await snapDb(page), i0 = d.api.length;
  await forceAction(page, 'enable-start'); await forceAction(page, 'enable-go'); await F.sleep(500);
  ok((await page.locator('#setupStoreName').count()) === 0 && (await snapDb(page)) === db0 && d.api.length === i0, '(h) 잠금 중 enable-start·enable-go 강제 호출 = 무동작(화면·저장·요청 0)');
  const H = await page.evaluate(() => window.__prepaidTestHooks.lockAllowed());
  ok(!H.some(k => /^enable-|^setup-/.test(k)), '(h) 잠금 허용 목록에 enable-*·setup-* 없음');
  await F.unlock(page);
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  await page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="enable-start"]').click(); await page.waitForSelector('#setupStoreName');
  await page.fill('#setupStoreName', '적는 중');
  await forceAction(page, 'hand-to-customer'); await page.waitForSelector('.cust-screen', { timeout: 8000 });
  ok((await page.locator('#setupStoreName, #enableGoBtn').count()) === 0, '(h) 절차 도중 손님 화면으로 잠기면 절차 화면이 사라진다');
  await F.unlock(page); await F.sleep(500);
  ok((await page.locator('#setupStoreName, #enableGoBtn').count()) === 0, '(h) 절차 도중 잠기면 절차가 끝난다(풀어도 돌아오지 않는다)');
  await d.ctx.close();
});

// ══ (f) 설정 맨 위 "쓰는 방식" 줄과 [방식 바꾸기] ══
const NOWFX = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: NOW - 3 * F.DAY });
await R.scenario('f-on', async () => {
  const relay = newRelay(NOWFX.relayState); relay.st.inboxCount = 2;
  const d = await dev('f-on', { relay, storageState: NOWFX.state });
  await d.page.goto(base + "?e2e=1"); await F.unlock(d.page); await F.sleep(1500);
  await checkRow(d.page, 'on', 'on', { inbox: 2 });
  // L3: 상태 줄의 [확인하기]는 카드의 [새 명단 확인하기]와 같은 동작(relay-inbox) — 같은 창이 열린다
  { await d.page.locator('.mode-row [data-a="relay-inbox"]').click(); const viaRow = await d.page.waitForSelector('.modal, .choice-modal', { timeout: 6000 }).then(() => true, () => false);
    const t1 = viaRow ? await d.page.locator('.modal, .choice-modal').first().innerText().then(x => x.replace(/\s+/g, ' ').slice(0, 60)) : '';
    if (viaRow) { await d.page.keyboard.press('Escape'); await F.sleep(300); if (await d.page.locator('.modal [data-a="close-modal"]').count()) await d.page.locator('.modal [data-a="close-modal"]').first().click().catch(() => {}); await F.sleep(300); }
    await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
    await d.page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="relay-inbox"]').first().click(); const viaCard = await d.page.waitForSelector('.modal, .choice-modal', { timeout: 6000 }).then(() => true, () => false);
    const t2 = viaCard ? await d.page.locator('.modal, .choice-modal').first().innerText().then(x => x.replace(/\s+/g, ' ').slice(0, 60)) : '';
    ok(viaRow && viaCard && t1 === t2, `L3 상태 줄의 [확인하기] = 카드의 [새 명단 확인하기](relay-inbox) — 같은 창 ${JSON.stringify([t1, t2])}`);
    if (viaCard) { await d.page.keyboard.press('Escape'); await F.sleep(300); if (await d.page.locator('.modal [data-a="close-modal"]').count()) await d.page.locator('.modal [data-a="close-modal"]').first().click().catch(() => {}); await F.sleep(300); } }
  await checkSetupDoneInert(d, 'on');
  await F.openCard(d.page, 'enroll-auto');
  const card = await autoCardText(d.page);
  const sb = d.page.locator('[data-a="relay-stop"]');
  ok((await sb.count()) === 1 && /btn-danger/.test(await sb.getAttribute('class')) && (await sb.innerText()).includes('자동 등록 중단 (가게 등록 해제)'), 'LF-1 on 카드의 빨간 [자동 등록 중단 (가게 등록 해제)]은 글자·자리 그대로(약관 해지 조항)');
  // 빨간 [자동 등록 중단 (가게 등록 해제)] → 지금의 relayStop 창(약관 해지 조항이 가리키는 길)
  await sb.click(); const viaCard = await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
  const cardTitle = await F.choiceTitle(d.page); if (viaCard) await F.pickText(d.page, '취소'); await F.sleep(300);
  ok(card.includes('명단 받기는 서버를 거쳐요. 서버 기능이 멈추면 명단은 담당자에게 엑셀(CSV) 파일로 받아'), 'on 카드의 그 밖의 줄은 그대로');
  // [자동 등록 중단] → 창 → [취소]·Esc·바깥 누름·뒤로 가기 = 요청 0·저장 불변
  const db0 = await snapDb(d.page);
  for (const how of ['cancel', 'esc', 'outside', 'back']) {
    const i0 = d.api.length, c0 = d.dialogs.length;
    await tapStop(d.page);
    const got = await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
    if (how === 'cancel') {
      ok(got && (await F.choiceTitle(d.page)) === T.stopTitle && cardTitle === T.stopTitle, `LF-1 on [자동 등록 중단] → 앱 안 창 "${T.stopTitle}"(relayStop 그대로) — ${JSON.stringify([await F.choiceTitle(d.page), cardTitle])}`);
      const ct = await F.choiceText(d.page);
      ok(T.stopLines.every(l => ct.includes(l)), `LF-1 창 줄(relayStop 그대로) — ${JSON.stringify(ct.slice(0, 300))}`);
      ok(/아직 받지 않은 명단 2건은 받을 수 없게 돼요/.test(ct), 'LF-1 기다리는 명단 N건 줄(지금처럼)');
      const btns = await d.page.locator('.choice-modal [data-a="choice-pick"]').allInnerTexts();
      const primT = await d.page.locator('.choice-modal .btn-primary').innerText().catch(() => '');
      ok(btns.map(s => s.trim()).join('|') === '등록 풀기|취소' && primT.trim() === '취소', `LF-1 버튼 [등록 풀기]·[취소](그대로), 진한 쪽 = 취소 — ${JSON.stringify(btns)}`);
      ok(d.dialogs.length === c0, 'LF-1 기본 팝업(window.confirm) 0');
      await F.pickText(d.page, '취소');
    } else if (how === 'esc') { await d.page.keyboard.press('Escape'); await F.sleep(300); }
    else if (how === 'outside') { await d.page.mouse.click(5, 5); await F.sleep(300); if (await d.page.locator('.choice-modal').count()) await d.page.keyboard.press('Escape'); await F.sleep(200); }
    else { await d.page.goBack().catch(() => {}); await F.sleep(600); if (await d.page.locator('.choice-modal').count()) { console.log('ℹ️  뒤로 가기 뒤에도 창이 남아 있다(지금 askChoice와 같은 동작) — 취소로 닫는다'); await F.pickText(d.page, '취소'); } }
    await F.sleep(500);
    ok(d.apiSince(i0).filter(e => e.method === 'POST').length === 0 && (await snapDb(d.page)) === db0, `B4 ${how} = 서버 쓰기 요청 0·저장 불변 — ${d.apiSince(i0).map(e => e.method + ' ' + e.path).join(',')}`);
  }
  // [등록 풀기] → 해제 1회, 장부 그대로
  const before = await F.readDb(d.page);
  const i1 = d.relay.st.log.length;
  await tapStop(d.page); await d.page.waitForSelector('.choice-modal');
  await F.pickText(d.page, T.stopBtnLabel); await F.sleep(2500);
  const after = await F.readDb(d.page);
  const dereg = d.relay.st.log.slice(i1).filter(e => e.path === '/api/deregister');
  ok(dereg.length === 1 && dereg[0].status === 200, `B4 [자동 등록 중단] → [등록 풀기] → 해제(deregister) 1회 — ${dereg.length}`);
  ok(JSON.stringify(after.employees) === JSON.stringify(before.employees) && JSON.stringify(after.transactions) === JSON.stringify(before.transactions), 'B4 [등록 풀기] 뒤 직원·거래 레코드 바이트 동일');
  ok(after.meta.storeRegisterPending === false && !after.meta.restaurantId && after.meta.pubKey === before.meta.pubKey, 'B4 해제 뒤 local, 열쇠 그대로');
  await checkRow(d.page, 'local', 'on→local');
  // 다시 공공기관 명단 받기 → 켜는 절차(L1: 확인 창 없이 곧장) → 같은 열쇠로 되살아남
  const i2 = d.relay.st.log.length;
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto'); await d.page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="enable-start"]').click(); await F.sleep(300);
  ok((await d.page.locator('.choice-modal').count()) === 0 && (await d.page.locator('#setupStoreName').count()) === 1, 'LF-1 local 카드의 [공공기관 명단 받기 켜기] → 확인 창 없이 곧장 켜는 절차');
  ok((await d.page.locator('#setupStoreName').inputValue().catch(() => '')) === before.meta.shopName, 'LF-1 켜는 절차 1/3의 가게 이름 칸 = shopName(미리 채움)');
  ok((await d.page.locator('#setupStoreRegion').inputValue()) === '광진구 구의동', 'LF-1 지역 칸은 저장된 주소에서 미리 채워진다(예: 광진구 구의동)');
  await d.page.fill('#setupStoreRegion', '');
  await d.page.fill('#setupStoreName', F.SHOP);
  await F.searchNameOnly(d.page);
  await d.page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 10000 }); await F.sleep(400);
  await d.page.locator('[data-a="setup-store-pick"]').nth(0).click();
  await d.page.waitForSelector('.setup-selected', { timeout: 8000 });
  await F.finishRegBranch(d.page); await F.dismissGuide(d.page); await F.sleep(800);
  const re = await F.readDb(d.page);
  const rr = d.relay.st.reg.get(F.RID);
  ok(re.meta.restaurantId === F.RID && re.meta.pubKey === before.meta.pubKey && rr && !rr.deregAt, `B4 다시 공공기관 명단 받기 = 같은 열쇠로 되살아남 — ${JSON.stringify({ rid: re.meta.restaurantId, same: re.meta.pubKey === before.meta.pubKey })}`);
  ok(d.relay.st.log.slice(i2).filter(e => e.path === '/api/register-key').length === 1, 'B4 등록 요청 1회');
  ok(JSON.stringify(re.employees) === JSON.stringify(before.employees) && JSON.stringify(re.transactions) === JSON.stringify(before.transactions), 'B4 다시 등록 뒤에도 직원·거래 레코드 바이트 동일');
  await checkRow(d.page, 'on', 'local→on', { inbox: 2 });
  // 잠금 중 무동작
  const H = await d.page.evaluate(() => window.__prepaidTestHooks.lockAllowed());
  ok(!H.includes('mode-switch') && !H.some(k => /^setup-mode|setup-local-name/.test(k)), 'MF §1 잠금 중 허용 목록에 mode-switch·setup-mode-* 없음');
  await F.lockNow(d.page);
  const i3 = d.api.length, db3 = await snapDb(d.page);
  await d.page.evaluate(() => { const b = document.createElement('button'); b.dataset.a = 'mode-switch'; b.id = '__ms'; document.querySelector('#app').appendChild(b); b.click(); }); await F.sleep(600);
  ok((await d.page.locator('.choice-modal').count()) === 0 && d.apiSince(i3).length === 0 && (await snapDb(d.page)) === db3, 'C-4 잠금 중 mode-switch = 무동작(창·요청·저장 0)');
  await d.ctx.close();
});
await R.scenario('f-terms', async () => {
  const relay = newRelay(NOWFX.relayState);
  const d = await dev('f-terms', { relay, storageState: NOWFX.state });
  await d.page.goto(base + "?e2e=1"); await F.putMeta(d.page, { termsAgreedVer: '2026-01', termsLaterVer: F.TERMS_VER });
  await d.page.reload(); await F.unlock(d.page); await F.sleep(1200);
  await checkRow(d.page, 'terms', 'terms');
  await checkSetupDoneInert(d, 'terms');
  await F.openCard(d.page, 'enroll-auto');
  ok((await d.page.locator('[data-a="relay-stop"]').count()) === 1, 'LF-1 terms 카드의 [자동 등록 중단]은 그대로(동의 없이도 해제할 권리)');
  await tapStop(d.page);
  ok((await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false)) && (await F.choiceTitle(d.page)) === T.stopTitle, `LF-1 terms [자동 등록 중단] → "${T.stopTitle}"(지금의 relayStop)`);
  await F.pickText(d.page, '취소');
  await d.ctx.close();
});
await R.scenario('f-gone', async () => {
  const relay = newRelay(NOWFX.relayState);
  relay.st.reg.get(F.RID).deregAt = Date.now();   // 다른 기기가 서버 등록을 풀었다
  const d = await dev('f-gone', { relay, storageState: NOWFX.state });
  await d.page.goto(base + "?e2e=1"); await F.unlock(d.page); await F.sleep(2500);
  await F.goHome(d.page);
  okNow((await d.page.locator('.server-reg-gone').count()) >= 1, '준비: 서버가 "없음"이라 답해 "가게 등록이 해제되어 있어요" 배너');
  const gl = d.page.locator('.server-reg-gone [data-a="relay-go-local"]');
  ok((await gl.count()) >= 1 && (await gl.first().innerText()).trim() === T.goneLink, `LF-1 등록 풀림 배너 글씨 "${T.goneLink}"`);
  await checkRow(d.page, 'gone', 'gone');
  await checkSetupDoneInert(d, 'gone');
  const pub0 = (await F.readDb(d.page)).meta.pubKey;
  const i0 = d.relay.st.log.length;
  await F.goHome(d.page); await d.page.locator('.server-reg-gone [data-a="relay-go-local"]').first().click(); await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).catch(() => {});
  ok((await F.choiceTitle(d.page)) === T.goneTitle, `LF-1 gone 홈 배너의 글씨 → 지금의 relay-go-local 창 "${T.goneTitle}"`);
  await F.pickText(d.page, '이 기기에서만 쓰기'); await F.sleep(800);
  const m = (await F.readDb(d.page)).meta;
  ok(!m.restaurantId && !m.relayRegisteredAt && m.storeRegisterPending === false && m.pubKey === pub0, `gone → local: 등록 표시만 지움(열쇠 그대로) — ${JSON.stringify({ rid: m.restaurantId, p: m.storeRegisterPending })}`);
  ok(d.relay.st.log.slice(i0).length === 0, 'gone → local은 서버 호출 없이');
  await checkRow(d.page, 'local', 'gone→local');
  await d.ctx.close();
});
await R.scenario('f-blocked', async () => {
  const relay = newRelay(); relay.st.reg.set(F.RID, { pub: OTHER_PUB, name: F.SHOP, district: null, deregAt: null });
  const d = await dev('f-blocked', { relay, allowConsole: [/register/i] });
  await F.pickStoreBySearch(d.page, base, F.SHOP, 0);
  await d.page.locator('button.link-btn[data-a="setup-next"]').click(); await d.page.waitForSelector('[data-a="setup-to-contact"]');
  await d.page.click('[data-a="setup-to-contact"]'); await d.page.waitForSelector('#enableGoBtn'); await d.page.click('#enableGoBtn');
  await d.page.waitForSelector('#enableGoBtn', { state: 'detached', timeout: 20000 }); await F.sleep(1500);
  const m0 = (await F.readDb(d.page)).meta;
  okNow(!!m0.storeRegisterBlocked, `준비: 다른 기기에 등록된 가게 → 막힘 표지(storeRegisterBlocked) — ${JSON.stringify(m0.storeRegisterBlocked)}`);
  await checkRow(d.page, 'blocked', 'blocked');
  await checkSetupDoneInert(d, 'blocked');
  await F.openCard(d.page, 'enroll-auto');
  const bgl = d.page.locator('[data-a="blocked-go-local"]');
  ok((await bgl.count()) === 1 && (await bgl.innerText()).trim() === T.goneLink && (await d.page.locator('[data-a="retry-blocked-register"]').count()) === 1, 'blocked 카드: 글씨 "이 기기에서만 쓸게요"·[다시 등록해 보기] 그대로');
  await checkGoLocalLink(d, 'blocked');
  const m = (await F.readDb(d.page)).meta;
  ok(m.storeRegisterPending === false && !m.storeRegisterBlocked, 'blocked 글씨 [이 기기에서만 쓸게요] → 지금의 blocked-go-local(local)');
  await checkRow(d.page, 'local', 'blocked→local');
  await d.ctx.close();
});
await R.scenario('f-pending', async () => {
  const d = await dev('f-pending');
  await goLocal(d, 'f-pending'); await F.dismissGuide(d.page);
  await F.putMeta(d.page, { storeRegisterPending: true }); await F.reloadUnlock(d.page);
  await checkRow(d.page, 'pending', 'pending');
  await checkSetupDoneInert(d, 'pending');
  await F.goHome(d.page);
  const nb = d.page.locator('[data-a="store-register-never"]');
  ok((await nb.count()) === 1 && (await nb.innerText()).trim() === T.neverBtn, `홈 등록 배너 글씨 "${T.neverBtn}" 그대로`);
  await F.openCard(d.page, 'enroll-auto').catch(async () => { await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto'); });
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  const card = d.page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..');
  const nv = card.locator('[data-a="store-register-never"]');
  ok((await nv.count()) === 1 && (await nv.innerText()).trim() === T.goneLink && (await card.locator('[data-a="relay-find-store"]').innerText().catch(() => '')).includes('우리 가게 등록 (처음 한 번)'), 'pending 카드: 글씨 "이 기기에서만 쓸게요"·[우리 가게 등록 (처음 한 번)] 그대로');
  // pending의 등록 버튼은 설정의 가게 찾기 창(지금 그대로 — L1은 local만 켜는 절차로 보낸다)
  await card.locator('[data-a="relay-find-store"]').click(); await d.page.waitForSelector('#storeName', { timeout: 5000 }).catch(() => {});
  ok((await d.page.locator('#storeName').count()) === 1 && (await d.page.locator('#setupStoreName').count()) === 0, 'pending의 [우리 가게 등록]은 지금처럼 가게 찾기 창(켜는 절차가 아니다)');
  await d.page.keyboard.press('Escape'); await F.sleep(300); if (await d.page.locator('.modal [data-a="close-modal"]').count()) await d.page.locator('.modal [data-a="close-modal"]').first().click().catch(() => {});
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  await checkGoLocalLink(d, 'pending');
  const t = await F.waitToast(d.page, /정했어요/);
  ok(t.includes(T.neverToast), `pending 글씨 [이 기기에서만 쓸게요] → 지금의 store-register-never, 토스트 "${T.neverToast}" — ${JSON.stringify(t)}`);
  okNow((await F.readDb(d.page)).meta.storeRegisterPending === false, 'pending → local: storeRegisterPending:false');
  await checkRow(d.page, 'local', 'pending→local');
  await d.ctx.close();
});

// ══ (g) 백업 알림(R2·R3) ══
await R.scenario('g-first', async () => {
  const T0 = NOW;
  const d = await dev('g', { clockAt: T0 });
  const { page } = d;
  await goLocal(d, 'g'); await F.dismissGuide(page);
  await addFirstRecord(page);
  const got = await firstRecordModal(page);
  ok(got, `§2.4-4a 등록 안 한 가게의 첫 기록 저장 직후 창 "${T.firstTitle}"`);
  if (got) {
    const ct = await F.choiceText(page);
    ok(ct.includes(T.firstLine1) && ct.includes('그 뒤로는 일주일에 한 번이면 돼요.'), '§2.4-4a 창 줄 두 개');
    const prim = await page.locator('.choice-modal .btn-primary').innerText().catch(() => '');
    ok(prim.includes('백업 파일 만들기'), `§2.4-4a 진한 버튼 [백업 파일 만들기] — ${JSON.stringify(prim)}`);
    await F.pickText(page, '나중에 할게요');
  }
  const m1 = (await F.readDb(page)).meta;
  ok(!!(m1.backupNag && m1.backupNag.told === true), `§2.4-4a 어느 쪽을 눌러도 backupNag.told=true — ${JSON.stringify(m1.backupNag)}`);
  await F.addEmployee(page, { name: '강감찬', open: '20000' });
  ok(got && !(await firstRecordModal(page, 1500)), '§2.4-4a (첫 기록 창이 뜬 뒤) 두 번째 기록에는 창이 없다');
  await F.reloadUnlock(page);
  ok(got && !(await firstRecordModal(page, 1200)), '§2.4-4a 다시 열어도 창이 없다');
  // 첫 기록 직후: 홈 배너 없음, 상자 제목은 '아직 백업이 한 번도 없어요'
  await F.goHome(page); await F.sleep(300);
  ok(!(await homeBanners(page)).some(b => b.includes(T.noneHead) || b.includes('백업')), `§2.4-4 첫 기록 직후에는 백업 홈 배너 없음 — ${JSON.stringify(await homeBanners(page))}`);
  const g0 = await guardInfo(page);
  ok(g0.box.includes('⚠ ' + T.noneHead), `§2.4-4 상자 제목 "⚠ ${T.noneHead}" — ${JSON.stringify(g0.box.slice(0, 120))}`);
  // 8일 뒤 → 배너
  await page.clock.setSystemTime(T0 + 8 * F.DAY); await F.reloadUnlock(page); await F.goHome(page); await F.sleep(400);
  let bn = await homeBanners(page);
  const nb = bn.find(b => b.includes(T.noneHead));
  ok(!!nb && nb.includes(T.noneBannerSub), `§2.4-4 첫 기록 7일 뒤 홈 배너 "${T.noneHead}" + "${T.noneBannerSub}" — ${JSON.stringify(bn)}`);
  // ✕ → 7일 미루기
  const x = page.locator('.guard-banner .banner-x');
  const hadBanner = !!nb;
  if (await x.count()) { await x.click(); await F.sleep(400); }
  const m2 = (await F.readDb(page)).meta;
  const snz = m2.backupNag && m2.backupNag.snoozeUntil;
  ok(typeof snz === 'number' && Math.abs(snz - (T0 + 15 * F.DAY)) < 2 * 3600000, `§2.4-5a ✕ → backupNag.snoozeUntil ≈ 지금+7일 — ${snz ? new Date(snz).toISOString() : snz}`);
  await F.reloadUnlock(page); await F.goHome(page);
  ok(hadBanner && !(await homeBanners(page)).some(b => b.includes(T.noneHead)), '§2.4-5a 배너가 섰다가 ✕ 뒤 다시 열어도 없음(이번 실행만이 아님)');
  await page.clock.setSystemTime(T0 + 14 * F.DAY); await F.reloadUnlock(page); await F.goHome(page);
  ok(hadBanner && !(await homeBanners(page)).some(b => b.includes(T.noneHead)), '§2.4-5a ✕ 뒤 6일째에도 배너 없음');
  const g1 = await guardInfo(page);
  okNow(g1.box.includes('⚠'), '§2.4-5a 미루는 동안에도 장부 지키기 상자는 경고 그대로');
  await page.clock.setSystemTime(T0 + 16 * F.DAY); await F.reloadUnlock(page); await F.goHome(page);
  ok((await homeBanners(page)).some(b => b.includes(T.noneHead)), '§2.4-5a ✕ 뒤 8일째에는 배너가 다시');
  // 백업하면 사라짐
  const b = await F.backupNowFile(d, F.PW);
  okNow(!!b.file, '백업 파일을 만들었다');
  localFile = b.file ? b.file.text : '';
  await F.goHome(page); await F.sleep(300);
  ok(!(await homeBanners(page)).some(x2 => /백업/.test(x2)), '§2.4-5a 백업하면 배너가 사라진다', { v1: false });
  const m3 = (await F.readDb(page)).meta;
  ok(typeof snz === 'number' && !(m3.backupNag && m3.backupNag.snoozeUntil), `§2.4-5a 미뤘던 snoozeUntil을 백업하면 비운다 — ${JSON.stringify(m3.backupNag)}`);
  // 백업 뒤 새 기록 + 8일 → 배너(등록 안 한 가게, 30일이 아니라 7일 기준)
  const emp = (await F.readDb(page)).employees[0];
  await F.doTopup(page, emp.id, '5000');
  await page.clock.setSystemTime(T0 + 16 * F.DAY + 8 * F.DAY + 3600000); await F.reloadUnlock(page); await F.goHome(page); await F.sleep(300);
  bn = await homeBanners(page);
  ok(bn.some(x2 => /백업/.test(x2)), `§2.4-5 백업 뒤 새 기록 + 8일 → 홈 배너(local, 7일 기준) — ${JSON.stringify(bn)}`);
  await d.ctx.close();
});
// ══ g-adjust (I4 — I2 적대 검증 N-4): 0원으로 등록한 직원을 [잔액 조정]해 생긴 첫 기록에도 첫 기록 창이 한 번 ══
await R.scenario('g-adjust', async () => {
  const d = await dev('g-adj', { clockAt: NOW });
  const { page } = d;
  await goLocal(d, 'g-adjust'); await F.dismissGuide(page);
  const ia = d.api.length;
  await F.addEmployee(page, { name: '홍길동', open: '0' }); await F.sleep(400);
  const db0 = await F.readDb(page);
  okNow(db0.employees.length === 1 && db0.transactions.length === 0 && !(await firstRecordModal(page, 1200)), `준비: 0원 직원 등록은 거래가 없고 첫 기록 창도 없다 — 거래 ${db0.transactions.length}건`);
  const empId = db0.employees[0].id;
  await F.goSettings(page); await F.openCard(page, 'employees');
  const mh = page.locator('.mgr-head').first(); if (await mh.count()) { if ((await mh.locator('.mgr-toggle').innerText().catch(() => '')).includes('▶')) { await mh.click(); await F.sleep(150); } }
  const tog = page.locator(`[data-a="toggle-emp"][data-id="${empId}"]`); await tog.waitFor({ timeout: 8000 });
  if ((await tog.getAttribute('aria-expanded')) !== 'true') await tog.click();
  await page.locator(`[data-a="adjust"][data-id="${empId}"]`).first().click();
  await page.waitForSelector('#adjustBalance'); await page.fill('#adjustBalance', '5000'); await page.fill('#adjustReason', '장부 옮겨 적기');
  await page.click('[data-a="save-adjust"]'); await F.sleep(500);
  if (await page.locator('.modal [data-a="close-modal"]').count() && !(await page.locator('.choice-modal').count())) await page.locator('.modal [data-a="close-modal"]').first().click().catch(() => {});
  const got = await firstRecordModal(page, 3000);
  const db1 = await F.readDb(page);
  okNow(db1.transactions.length === 1, `준비: [잔액 조정]이 첫 거래가 됐다 — 거래 ${db1.transactions.length}건(${db1.transactions.map(t => t.type).join(',')})`);
  ok(got, 'N-4 [잔액 조정]으로 생긴 첫 기록에도 "첫 기록을 적었어요 — …" 창이 한 번 뜬다');
  if (got) await F.pickText(page, '나중에 할게요');
  const m1 = (await F.readDb(page)).meta;
  ok(!!(m1.backupNag && m1.backupNag.told === true), `N-4 그 뒤 backupNag.told=true — ${JSON.stringify(m1.backupNag)}`);
  okNow(d.api.length === ia && d.errors.length === 0, `설정을 마친 뒤 서버 호출 0·페이지 예외 0 — ${d.apiSince(ia).map(e => e.path).join(',')}${d.errors[0] ? ' / ' + d.errors[0] : ''}`);
  await d.ctx.close();
});

await R.scenario('g-csv', async () => {
  const d = await dev('g-csv');
  await goLocal(d, 'g-csv'); await F.dismissGuide(d.page);
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-manual');
  const csv = '﻿' + ['소속,부서,이름,금액', '데모상사,총무팀,가손님,10000', '데모상사,총무팀,나손님,20000', '데모상사,영업팀,다손님,30000'].join('\r\n') + '\r\n';
  await d.page.locator('#csvFile').setInputFiles({ name: 'three.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await d.page.waitForSelector('[data-a="exec-csv"]', { timeout: 8000 });
  await d.page.click('[data-a="exec-csv"]'); await F.sleep(1500);
  const n = await d.page.evaluate(t => [...document.querySelectorAll('.choice-modal #choiceTitle')].filter(e => e.innerText.includes(t)).length, T.firstTitle);
  ok(n === 1, `§2.4-4a CSV로 여러 건이 한 번에 저장돼도 창은 한 번 — ${n}개`);
  if (n) await F.pickText(d.page, '나중에 할게요');
  await F.sleep(800);
  ok(n === 1 && !(await firstRecordModal(d.page, 1000)), '§2.4-4a 닫은 뒤 다시 뜨지 않는다');
  okNow((await F.readDb(d.page)).employees.length === 3, 'CSV 세 명이 들어갔다');
  await d.ctx.close();
});
await R.scenario('g-reg', async () => {
  // 등록 가게(on): 첫 기록 창 없음(고정 자료가 아닌 실제 처음 설정 — told 없음)
  const d = await dev('g-reg');
  await F.pickStoreBySearch(d.page, base, F.SHOP, 0);
  await F.finishRegBranch(d.page); await F.dismissGuide(d.page);
  await addFirstRecord(d.page);
  ok(!(await firstRecordModal(d.page, 1500)), '§2.4-4a 등록 가게(on)는 첫 기록 창이 없다', { v1: false });
  await d.ctx.close();
  // 등록 가게: 서버 자동 백업이 7일 안에 성공 → 8일 된 내 보관 백업에도 배너 없음 / 서버 백업 8일째 실패 → 배너
  const FX = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: NOW - 9 * F.DAY });
  const okRelay = newRelay(FX.relayState);
  const e = await dev('g-reg-ok', { relay: okRelay, storageState: FX.state });
  await e.page.goto(base + "?e2e=1"); await F.unlock(e.page); await F.sleep(4000);
  await F.goHome(e.page);
  okNow(!!(await F.readDb(e.page)).meta.lastCloudBackupAt && (await F.readDb(e.page)).meta.lastCloudBackupAt > NOW - F.DAY, '준비: 잠금 해제 때 서버 자동 백업이 성공했다');
  ok(!(await homeBanners(e.page)).some(b => /백업/.test(b)), `§2.4-5 등록 가게: 서버 백업이 7일 안에 성공하면 내 보관 백업이 9일 됐어도 홈 배너 없음 — ${JSON.stringify(await homeBanners(e.page))}`, { v1: false });
  await e.ctx.close();
  const badRelay = newRelay(FX.relayState); badRelay.st.mode = 'abort';
  const f = await dev('g-reg-fail', { relay: badRelay, storageState: FX.state });
  await f.page.goto(base + "?e2e=1"); await F.unlock(f.page); await F.sleep(3000);
  await F.goHome(f.page);
  ok((await homeBanners(f.page)).some(b => /서버 백업이 \d+일째/.test(b)), `§2.4-5 등록 가게: 서버 백업이 8일 넘게 실패하면 홈 배너 — ${JSON.stringify(await homeBanners(f.page))}`, { v1: false });
  await f.ctx.close();
});

// ══ (h) '등록 없이' 가게의 백업 파일을 새 기기에서 되찾으면 local 유지 ══
await R.scenario('h', async () => {
  okNow(!!localFile, '준비: (g)에서 등록 없이 쓰는 가게의 백업 파일을 받았다');
  if (!localFile) return;
  const d = await dev('h');
  await F.restoreOnFreshDevice(d, base, localFile, F.PW);
  await F.sleep(800);
  await agreeTermsIfShown(d.page, 2000);   // 새 기기 되찾기 뒤 약관 창이 한 번 뜨는 것이 정상(§5.3)
  const m = (await F.readDb(d.page)).meta;
  okNow(m.storeRegisterPending === false && !m.restaurantId, `(h) 되찾은 기기도 storeRegisterPending:false — ${JSON.stringify({ p: m.storeRegisterPending })}`);
  await F.goHome(d.page);
  ok(serverPills(await F.pillTxt(d.page)).includes(T.pillLocal), `(h) 되찾은 기기의 칩 "${T.pillLocal}"`);
  ok(d.api.filter(e => e.path === '/api/register-key').length === 0, '(h) 되찾은 뒤 register-key를 보내지 않는다', { v1: false });
  await d.ctx.close();
});

// ══ (i) 360×640·390×844·1024×768에서 첫 화면 안 ══
for (const vp of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 1024, height: 768 }]) {
  await R.scenario(`i-${vp.width}`, async () => {
    const d = await dev(`i-${vp.width}`, { viewport: vp });
    const { page } = d;
    const box = s => page.evaluate(sel => { const e = document.querySelector(sel); if (!e) return null; const x = e.getBoundingClientRect(); return { top: x.top, bottom: x.bottom, left: x.left, right: x.right, ih: innerHeight, iw: innerWidth, sw: document.documentElement.scrollWidth }; }, s);
    const inside = b => !!b && b.top >= 0 && b.bottom <= b.ih && b.left >= 0 && b.right <= b.iw;
    await toFirstScreen(page); await page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(200);
    const nx = await box('[data-a="setup-local-name-next"]'), rs = await box('.setup [data-a="welcome-restore"]');
    ok(inside(nx) && inside(rs), `${vp.width}×${vp.height}: 가게 이름의 [다음]과 되찾기 글씨가 스크롤 없이 첫 화면 안 — ${JSON.stringify({ nx, rs })}`);
    okNow(!!nx && nx.sw <= nx.iw, `${vp.width}: 가로 넘침 없음`);
    await page.fill('#setupLocalName', F.SHOP); await page.click('[data-a="setup-local-name-next"]'); await page.waitForSelector('[data-a="setup-local-complete"]');
    await page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(150);
    const c = await box('[data-a="setup-local-complete"]');
    ok(!!c && c.bottom <= c.ih, `${vp.width}: 마지막 화면의 [완료]가 첫 화면 안 — ${JSON.stringify(c)}`);
    await d.ctx.close();
  });
}

R.sc = '전체';
for (const d of devices) okNow(d.errors.length === 0, `${d.name}: 페이지 예외 없음` + (d.errors[0] ? ' — ' + d.errors[0] : ''));
okNow(devices.every(d => d.leaks.length === 0), '목 밖 호스트로 나간 요청 0건');
const unexpected = relays.flatMap(r => r.st.unexpected);
okNow(unexpected.length === 0, '목이 모르는 /api 경로 0건' + (unexpected[0] ? ' — ' + unexpected.slice(0, 3).join(', ') : ''));
await browser.close(); srv.close();
F.assertNoAsk(R, 5, 'g-first가 시계를 +8·+14·+16·+24일로 옮겨 백업 없는 장부를 다시 여는 4번(첫 기록 8일째 / 14·16일째 / 백업 뒤 새 기록 24일째) + g-reg의 9일 전 고정 자료·서버 500 1번 — 모두 창이 뜨는 것이 맞는 장부다');
process.exit(R.finish());
