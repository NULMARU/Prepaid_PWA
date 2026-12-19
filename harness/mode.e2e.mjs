// 실행: node harness/mode.e2e.mjs            (부분: ONLY=a,b,g  · 앱 사본: APP_HTML=<index.html>  · 비교 기준: BASELINE_TAG=live-beta67 또는 BASELINE_HTML=<경로>)
// MF(방식 먼저 고르기 — 2026-12-19 시험 구현, 계약서 .claude/reviews/mode-first-2026-12/MF-contract.md) — 무엇을 지키는 검사인가:
//   (a) 새 설치 → MF-1 [이 기기에서만 쓰기] → 가게 이름(MF-3) → 마지막 화면 → 비밀번호: 처음부터 홈까지 /api·/storeidx 요청 0,
//       저장 meta에 storeRegisterPending:false·termsAgreedVer, 주소·전화 빈 값, 이름 칸 입력 보존(다시 그리기·토스트·한글 조합), [이전]은 온 길로,
//       완료 안내·칩·설정 맨 위 "쓰는 방식" 줄·[자동 등록] 카드가 '이 기기에서만 쓰기'
//   (b) MF-1 [공공기관 명단 받기] → 1/3 → [다음] → 2/3 → 3/3: live-beta67 앱의 등록 갈래와 저장 meta 키·값, /api 요청 순서가 같다
//   (c) 직접 입력 가게(C-2): 한 줄 안내 + 진한 [다음] + 글씨 "이 기기에서만 쓰기로 시작할게요" × 두 갈래  (d) 다른 기기에 이미 등록된 가게(C-3)의 글씨
//   (e) 서버 기능 종료: MF-1을 건너뛰고 곧장 가게 이름 화면([이전] 없음), 서버 호출 0 / 도중에 종료된 등록 갈래의 확인 화면(C-4)은 그대로
//   (f) 설정 맨 위 "쓰는 방식" 줄 7상태와 [방식 바꾸기]: on·terms → 앱 안 창([취소]·Esc·뒤로 가기 = 요청 0·저장 불변 / [등록 풀기] = 해제 1회(relayStop 그대로, 카드의 [자동 등록 중단]도 그대로)·장부 그대로 /
//       다시 공공기관 명단 받기 = 같은 열쇠로 되살아남), gone·blocked·pending → 이 기기에서만, local → 가게 찾기(장부 바이트 동일), ended = 버튼 없음, 잠금 중 무동작
//   (g) 백업 알림(그대로 — '이 기기에서만' 가게를 가게 이름 갈래로 만든다)  (h) 그 가게의 백업 파일을 새 기기에서 되찾으면 local 유지
//   (i) 360×640·390×844·1024×768에서 MF-1의 두 버튼과 아래 한 줄, 가게 이름의 [다음], 마지막 화면 [완료], 확인 화면의 [다음]이 첫 화면 안
// 시간은 가짜 시계(page.clock — 고정 자료를 만든 "지금"에서 흐름)를 옮겨 만든다. 날짜를 타지 않는다.
import { chromium } from 'playwright';
import crypto from 'node:crypto';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';
import { agreeTermsIfShown } from './lib/service-stage.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('mode.e2e — 방식 먼저 고르기·설정 맨 위 [방식 바꾸기]·백업 알림');
const { ok, now: okNow } = R;
const browser = await chromium.launch();
const NOW = Date.now();

const T = {
  q: F.STAGE.modeQuestion,
  btnReg: '공공기관 명단 받기',
  btnRegSub: '구청 등 공공기관이 보낸 명단을 앱으로 받아요. 장부는 서버에도 암호화해 보관해요.',
  btnLocal: '이 기기에서만 쓰기',
  btnLocalSub: '손님 선금을 직접 적어요. 장부가 이 기기에만 있어 주기적으로 백업 파일을 꼭 남겨야 해요.',
  tagReg: '(서버 백업 포함)', tagLocal: '(백업은 직접)',
  canChange: '나중에 설정에서 바꿀 수 있어요.',
  restore: '예전 장부가 있어요 — 백업 파일로 되찾기',
  nameTitle: '가게 이름',
  nameLead: '장부에 쓸 우리 가게 이름을 적어 주세요.',
  nameEmpty: '가게 이름을 입력하세요.',
  modeBack: '방식 다시 고르기',
  manualLine: '가게 찾기에 나오는 가게만 명단을 받을 수 있어요. 목록에 없는 가게라면 아래 글씨를 눌러 주세요.',
  manualLocal: '이 기기에서만 쓰기로 시작할게요',
  takenLocal: '이 기기에서만 쓸게요 (명단은 받지 않아요)',
  endedLine: '서버 기능이 끝나 우리 가게 등록은 할 수 없어요. 장부는 이 기기에서 그대로 써요.',
  endedPrimary: '이 기기에서만 쓰기',
  localFinalBody: '장부(직원 이름·금액·서명·전화번호)는 이 기기 밖으로 나가지 않아요. 운영자도 볼 수 없어요.',
  localFinalWarn: '그래서 이 기기가 고장 나거나 없어지면 장부도 함께 사라져요.',
  localDoneTitle: '완료 — 이 기기에서만 쓰는 가게예요',
  localDoneBox: '장부를 지키는 방법은 백업 파일 하나예요.',
  localDoneLine: '나중에 공공기관 명단도 받으려면 설정 맨 위 [방식 바꾸기]를 누르면 돼요.',
  localDoneManualLine: '우리 가게 등록(공공기관 명단 받기)은 가게 찾기에 나오는 가게만 할 수 있어요. 나중에 설정 맨 위 [방식 바꾸기]에서 우리 가게를 찾아볼 수 있어요.',
  pillLocal: '이 기기에서만 쓰는 가게',
  sumLocal: '이 기기에서만 쓰는 가게예요 — 공공기관 명단을 받으려면 여기서 바꿔요',
  localCardBtn: '공공기관 명단 받기로 바꾸기',
  guardLocalNote: '장부는 이 기기에만 있어요 — 백업 파일이 유일한 보관 수단이에요.',
  pillPending: '공공기관 명단 받기: 등록 안 됨',
  neverBtn: '이 기기에서만 쓸게요 (이 안내 그만 보기)',
  neverToast: '이 기기에서만 쓰는 가게로 정했어요. 필요해지면 설정 맨 위 [방식 바꾸기]로 바꿀 수 있어요.',
  // MF-4(2026-12-19 밤 개정): on·terms의 [방식 바꾸기]는 지금의 relayStop()을 **그대로** 부른다 — 창 글자도 그대로(이용약관이 [자동 등록 중단]을 적고 있다).
  stopTitle: '등록을 풀고 이 기기에서만 쓸까요?',
  stopLines: ['장부(직원·잔액·기록)는 그대로예요.', '공공기관 명단을 더는 받지 않고, 서버에 보관된 암호화된 백업은 30일 뒤 지워져요.', '앞으로는 [지금 백업하기]로 백업 파일을 직접 남겨 주세요.', '⚠️ 이 가게를 새 기기로 옮기셨다면 누르지 마세요 — 새 기기의 등록까지 풀려요.'],
  stopBtnLabel: '등록 풀기',
  toRegTitle: '공공기관 명단 받기로 바꿀까요?',
  toRegLines: ['우리 가게를 찾아 등록하면 공공기관 명단을 앱으로 받고, 장부를 서버에도 암호화해 보관해요.', '장부는 그대로예요.'],
  goneTitle: '이 기기에서만 쓰기로 바꿀까요?',
  goneLink: '이 기기에서만 쓸게요',
  regToast: '우리 가게를 등록했어요. 이제 [지금 백업하기]를 한 번 더 해 주세요',
  firstTitle: '첫 기록을 적었어요 — 백업 파일을 하나 만들어 둘까요?',
  firstLine1: '이 장부는 이 기기 안에만 있어요.',
  noneHead: '아직 백업이 한 번도 없어요',
  noneBannerSub: '여기를 눌러 백업 파일을 남겨 주세요.',
  row: {
    on: ['공공기관 명단 받기', '명단을 앱으로 받고, 장부를 서버에도 보관해요.'],
    terms: ['공공기관 명단 받기', '약관 동의 전 — 명단 받기·서버 백업이 멈춰 있어요.'],
    gone: ['공공기관 명단 받기', '가게 등록이 해제되어 있어요 — 아래 [자동 등록]에서 다시 등록해요.'],
    blocked: ['공공기관 명단 받기', '다른 기기에 등록된 가게예요 — 아래 [자동 등록]을 확인해 주세요.'],
    pending: ['공공기관 명단 받기', '아직 가게 등록 전이에요 — 아래 [자동 등록]에서 한 번만 등록해요.'],
    local: ['이 기기에서만 쓰기', '장부가 이 기기에만 있어요 — 주기적으로 백업 파일을 꼭 남겨 주세요.'],
    ended: ['이 기기에서만 쓰기', '서버 기능이 끝났어요.']
  }
};
const MANUAL_ADDR = '서울특별시 광진구 구의동 123-45';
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
async function guardInfo(page) { await F.goSettings(page); const sum = await F.cardSummary(page, 'ledger'); await F.openCard(page, 'ledger'); return { sum, box: await guardBox(page), card: await ledgerCardText(page) }; }
// 설정 맨 위 "쓰는 방식" 줄 — 위치(설정 내용의 첫 카드인가)·글자·버튼
async function modeRow(page) {
  return page.evaluate(() => {
    const r = document.querySelector('.card.mode-row'); if (!r) return null;
    const q = s => { const e = r.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : ''; };
    const head = [...document.querySelectorAll('.section-title')].find(e => e.innerText.includes('선금대장 등록'));
    const first = head ? !!(r.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING) : false;
    const btn = r.querySelector('[data-a="mode-switch"]');
    const tg = r.querySelector('.mode-row-name .mode-tag');
    return { label: q('.mode-row-label'), name: q('.mode-row-name'), tag: tg ? tg.innerText.trim() : null, tagSmaller: tg ? parseFloat(getComputedStyle(tg).fontSize) < parseFloat(getComputedStyle(r.querySelector('.mode-row-name')).fontSize) : false, desc: q('.mode-row-desc'), btn: btn ? btn.innerText.trim() : null, beforeEnroll: first, fold: !!r.closest('.settings-card') || !!r.querySelector('.fold-head') };
  });
}
async function checkRow(page, st, label) {
  await F.goSettings(page);
  const r = await modeRow(page);
  const want = T.row[st];
  const tag = want[0] === T.btnReg ? T.tagReg : T.tagLocal;
  ok(!!r && r.tag === tag && r.tagSmaller, `MF-4 ${label}: 방식 이름 뒤 꼬리표 "${tag}"(이름보다 작은 글씨) — ${JSON.stringify(r && { tag: r.tag, smaller: r.tagSmaller })}`);
  ok(!!r && r.label === '쓰는 방식' && r.name === want[0] + ' ' + tag && r.desc === want[1], `MF-4 ${label}: 맨 위 줄 "쓰는 방식 / ${want[0]} / ${want[1]}" — ${JSON.stringify(r)}`);
  ok(!!r && r.beforeEnroll && !r.fold, `MF-4 ${label}: 줄은 「선금대장 등록」 머리 위, 접히지 않는 카드`);
  if (st === 'ended') ok(!!r && r.btn === null, `MF-4 ${label}: 종료 상태에는 [방식 바꾸기]가 없다`);
  else ok(!!r && r.btn === '방식 바꾸기', `MF-4 ${label}: 오른쪽 [방식 바꾸기](mode-switch)`);
  return r;
}
// V F2: pending·blocked의 [방식 바꾸기] 확인 창 — [취소]·Esc는 아무 일도 없고, [이 기기에서만 쓰기]로 local
const F2 = { title: '이 기기에서만 쓰기로 바꿀까요?', lines: ['가게 등록을 하지 않고 이 기기에서만 써요 — 공공기관 명단은 받지 않아요.', '장부는 그대로예요. 나중에 [방식 바꾸기]로 되돌릴 수 있어요.'] };
async function checkF2Dialog(d, st) {
  const { page } = d;
  for (const how of ['cancel', 'esc']) {
    const db0 = await snapDb(page), i0 = d.api.length;
    await tapModeSwitch(page);
    const got = await page.waitForSelector('.choice-modal', { timeout: 4000 }).then(() => true, () => false);
    if (how === 'cancel') {
      const ct = await F.choiceText(page);
      const btns = (await page.locator('.choice-modal [data-a="choice-pick"]').allInnerTexts()).map(x => x.trim());
      ok(got && (await F.choiceTitle(page)) === F2.title && F2.lines.every(l => ct.includes(l)), `V F2 ${st} [방식 바꾸기] → 확인 창 "${F2.title}" + 줄 둘 — ${JSON.stringify(ct.slice(0, 200))}`);
      ok(btns.join('|') === '이 기기에서만 쓰기|취소' && (await page.locator('.choice-modal .btn-primary').count()) === 0, `V F2 ${st} 창 버튼 [이 기기에서만 쓰기]·[취소](둘 다 진하지 않음 — gone 창과 같은 꼴) — ${JSON.stringify(btns)}`);
      if (got) await F.pickText(page, '취소');
    } else if (got) { await page.keyboard.press('Escape'); }
    await F.sleep(400);
    ok(got && (await page.locator('.choice-modal').count()) === 0 && (await snapDb(page)) === db0 && d.api.length === i0, `V F2 ${st} ${how === 'cancel' ? '[취소]' : 'Esc'} = 저장·요청 그대로`);
  }
  await tapModeSwitch(page); await page.waitForSelector('.choice-modal', { timeout: 4000 }).catch(() => {});
  await F.pickText(page, '이 기기에서만 쓰기'); await F.sleep(600);
}
async function tapModeSwitch(page) { await F.goSettings(page); await page.locator('.mode-row [data-a="mode-switch"]').click(); await F.sleep(300); }
const snapDb = async page => JSON.stringify(await F.readDb(page));
// 화면에 없는 동작을 강제로 누른다(V F1 재현 — 설정을 마친 뒤 처음 설정 동작). 누른 뒤 단추는 지운다.
async function forceAction(page, a) { await page.evaluate(x => { const b = document.createElement('button'); b.dataset.a = x; b.style.cssText = 'position:fixed;left:0;top:0'; document.querySelector('#app').appendChild(b); b.click(); setTimeout(() => b.remove(), 0); }, a); await F.sleep(500); }
// V F1: 설정을 마친 뒤 setup-local-name-next·setup-local-complete를 강제로 불러도 저장·화면이 그대로인가
async function checkSetupDoneInert(d, label) {
  const { page } = d; await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 8000 }).catch(() => {});
  const db0 = await snapDb(page), i0 = d.api.length;
  await forceAction(page, 'setup-local-name-next'); await forceAction(page, 'setup-local-complete'); await F.sleep(500);
  const t = await F.toastText(page);
  ok((await snapDb(page)) === db0 && d.api.length === i0 && (await page.locator('[data-a="guide-dismiss"]').count()) === 0 && !/초기 설정 완료|가게 이름을 입력/.test(t),
    `V F1 ${label}: 설정을 마친 뒤 setup-local-name-next·setup-local-complete를 강제로 눌러도 저장·요청·완료 안내·토스트가 없다 — 토스트 ${JSON.stringify(t)}`);
}

// '이 기기에서만 쓰기' 갈래(MF-1 → 가게 이름 → 마지막 화면)로 끝낸다.
async function goLocal(d, label, name = F.SHOP) {
  const used = await F.finishLocalByName(d.page, base, name);
  ok(used, `${label} MF-1 [이 기기에서만 쓰기] → 가게 이름 → 마지막 화면 → [완료]로 끝낼 수 있다`);
  return used;
}
async function addFirstRecord(page) { await F.addEmployee(page); await F.sleep(400); }
async function firstRecordModal(page, ms = 2500) {
  const got = await page.waitForFunction(t => { const e = document.querySelector('.choice-modal #choiceTitle'); return !!e && e.innerText.includes(t); }, T.firstTitle, { timeout: ms }).then(() => true, () => false);
  return got;
}
async function toModeScreen(page) {
  await page.goto(base + '?e2e=1', { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"], [data-a="setup-mode-reg"], #setupStoreName, #setupLocalName', { timeout: 15000 });
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.waitForSelector('[data-a="setup-mode-reg"], #setupStoreName, #setupLocalName', { timeout: 15000 });
}

// ══ (a) 새 설치 → 이 기기에서만 쓰기(가게 이름 갈래) ══
let localFile = '';
await R.scenario('a', async () => {
  const d = await dev('a');
  const { page } = d;
  await toModeScreen(page);
  // MF-1 화면
  const mt = await setupText(page);
  const h1 = await page.locator('.setup h1').innerText().catch(() => '');
  ok(h1.trim() === T.q, `MF-1 제목 "${T.q}" — ${JSON.stringify(h1)}`);
  ok(!/\d\s*\/\s*3/.test(mt), `MF-1 머리에 단계 숫자가 없다 — ${JSON.stringify(mt.slice(0, 80))}`);
  const bR = page.locator('[data-a="setup-mode-reg"]'), bL = page.locator('[data-a="setup-mode-local"]');
  const bRt = (await bR.innerText().catch(() => '')).replace(/\s+/g, ' '), bLt = (await bL.innerText().catch(() => '')).replace(/\s+/g, ' ');
  ok(bRt.includes(T.btnReg + ' ' + T.tagReg) && bRt.includes(T.btnRegSub), `MF-1 버튼 1(setup-mode-reg) "${T.btnReg} ${T.tagReg}" + 설명 — ${JSON.stringify(bRt)}`);
  const tagInfo = await page.evaluate(() => [...document.querySelectorAll('.mode-first .action-btn')].map(b => { const st = b.querySelector('strong'), t = b.querySelector('strong .mode-tag'); return t ? { tag: t.innerText.trim(), smaller: parseFloat(getComputedStyle(t).fontSize) < parseFloat(getComputedStyle(st).fontSize) } : null; }));
  ok(JSON.stringify(tagInfo.map(x => x && x.tag)) === JSON.stringify([T.tagReg, T.tagLocal]) && tagInfo.every(x => x && x.smaller), `MF-1 두 버튼 제목 뒤 꼬리표(이름보다 작은 글씨 .mode-tag) — ${JSON.stringify(tagInfo)}`);
  ok(bLt.includes(T.btnLocal + ' ' + T.tagLocal) && bLt.includes(T.btnLocalSub), `MF-1 버튼 2(setup-mode-local) "${T.btnLocal} ${T.tagLocal}" + 설명 — ${JSON.stringify(bLt)}`);
  ok(/btn-secondary/.test(await bR.getAttribute('class').catch(() => '')) && /btn-secondary/.test(await bL.getAttribute('class').catch(() => '')) && (await page.locator('.setup .btn-primary').count()) === 0, 'MF-1 두 버튼 모두 btn-secondary, 진한 버튼 없음');
  ok(mt.includes(T.canChange), `MF-1 아래 한 줄 "${T.canChange}"`);
  const rl = page.locator('.setup [data-a="welcome-restore"]');
  ok((await rl.count()) === 1 && (await rl.innerText()).trim() === T.restore, `MF-1 되찾기 글씨 "${T.restore}"`);
  ok(!/등록 없이|오프라인|서버 연결|해지/.test(mt), 'MF-1에 "등록 없이"·"오프라인"·"서버 연결/해지"라는 말이 없다');
  // MF-3 가게 이름 화면
  await bL.click(); await page.waitForSelector('#setupLocalName', { timeout: 8000 }).catch(() => {});
  const nt = await setupText(page);
  ok((await page.locator('.setup h1').innerText().catch(() => '')).trim() === T.nameTitle && nt.includes(T.nameLead), `MF-3 제목 "${T.nameTitle}" + "${T.nameLead}"`);
  ok((await page.locator('.setup input').count()) === 1 && (await page.locator('#setupStoreName, #setupStoreRegion, #setupManualAddr, #setupStoreTel').count()) === 0, 'MF-3 입력은 가게 이름 하나(가게 찾기·주소·전화 칸 없음)');
  const nx = page.locator('.setup .btn-primary');
  ok((await nx.count()) === 1 && (await nx.getAttribute('data-a')) === 'setup-local-name-next' && (await nx.innerText()).trim() === '다음', 'MF-3 진한 [다음](setup-local-name-next) 하나');
  ok((await page.locator('.setup [data-a="setup-mode-back"]').count()) === 1, 'MF-3 [이전](setup-mode-back)');
  await nx.click(); await F.sleep(200);
  ok((await F.toastText(page)).includes(T.nameEmpty) && (await page.locator('#setupLocalName').count()) === 1, `MF-3 빈 이름 → 토스트 "${T.nameEmpty}", 화면 그대로`);
  // 입력 보존 — 다시 그리기(온라인·오프라인 신호)·토스트에도 입력 노드·값·초점이 남는다(설계 원칙 ①)
  await page.locator('#setupLocalName').click();
  await page.keyboard.type('맛나');
  await page.evaluate(() => { document.querySelector('#setupLocalName').__probe = 'alive'; });
  await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); }); await F.sleep(300);
  const kept = await page.evaluate(() => { const i = document.querySelector('#setupLocalName'); return { v: i && i.value, f: !!i && document.activeElement === i, s: i && i.selectionStart }; });
  ok(kept.v === '맛나' && kept.f && kept.s === 2, `B6 온라인·오프라인 신호로 다시 그려져도 값·초점·커서가 남는다 — ${JSON.stringify(kept)}`);
  // 한글 조합 입력 — 실제 IME로 한 타씩
  const cdp = await d.ctx.newCDPSession(page);
  const seen = [];
  for (const st of [{ c: 'ㅅ' }, { c: '시' }, { c: '식', commit: true }, { c: 'ㄷ' }, { c: '다' }, { c: '당', commit: true }]) {
    await cdp.send('Input.imeSetComposition', { text: st.c, selectionStart: st.c.length, selectionEnd: st.c.length }); await F.sleep(50);
    seen.push(await page.evaluate(() => { const i = document.querySelector('#setupLocalName'); return { v: i && i.value, f: !!i && document.activeElement === i }; }));
    if (st.commit) { await cdp.send('Input.insertText', { text: st.c }); await F.sleep(50); }
  }
  ok(seen.map(s => s.v).join('|') === '맛나ㅅ|맛나시|맛나식|맛나식ㄷ|맛나식다|맛나식당' && seen.every(s => s.f), `B6 한글 조합 입력이 한 타씩 들어가고 초점이 남는다 — ${seen.map(s => s.v).join('|')}`);
  const nodeSame = await page.evaluate(() => { const i = document.querySelector('#setupLocalName'); return !!i && i.__probe === 'alive'; });
  ok(nodeSame, 'B6 치는 동안 입력 칸 노드가 바뀌지 않는다(폰 키보드가 닫히지 않는다)');
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); }); await F.sleep(200);
  ok((await page.locator('#setupLocalName').inputValue()) === '맛나식당', 'B6 다시 그린 뒤에도 "맛나식당"');
  // [이전] → MF-1 → 다시 '이 기기에서만' → 이름이 남아 있다
  await page.locator('[data-a="setup-mode-back"]').click(); await page.waitForSelector('[data-a="setup-mode-local"]', { timeout: 5000 }).catch(() => {});
  ok((await page.locator('[data-a="setup-mode-local"]').count()) === 1, 'MF-3 [이전] → MF-1');
  await page.locator('[data-a="setup-mode-local"]').click(); await page.waitForSelector('#setupLocalName');
  ok((await page.locator('#setupLocalName').inputValue()) === '맛나식당', 'MF-1을 다녀와도 적어 둔 가게 이름이 남는다(state)');
  await page.fill('#setupLocalName', F.SHOP);
  await page.locator('[data-a="setup-local-name-next"]').click(); await page.waitForSelector('[data-a="setup-local-complete"]', { timeout: 5000 }).catch(() => {});
  const ft = await setupText(page);
  ok(ft.includes('마지막 단계') && ft.includes('약관 동의') && ft.includes(T.localFinalBody) && ft.includes(T.localFinalWarn), 'MF-3 마지막 화면 그대로(마지막 단계·약관 동의·본문·경고 상자)');
  // [이전]은 온 길(가게 이름 화면)로
  await page.locator('[data-a="setup-back2"]').click(); await page.waitForSelector('#setupLocalName', { timeout: 5000 }).catch(() => {});
  ok((await page.locator('#setupLocalName').count()) === 1 && (await page.locator('#setupLocalName').inputValue()) === F.SHOP, '마지막 화면 [이전] → 가게 이름 화면(이름 그대로)');
  await page.locator('[data-a="setup-local-name-next"]').click(); await page.waitForSelector('#setupTermsChk');
  await page.check('#setupTermsChk'); await page.click('[data-a="setup-local-complete"]');
  await F.typePin4(page); await F.typePin4(page); await F.awaitUnlocked(page); await F.sleep(800);
  const guide = await F.appText(page);
  ok(guide.includes(T.localDoneTitle) && guide.includes(T.localDoneBox) && guide.includes(T.localDoneLine), `MF-3 완료 안내: 제목·백업 상자·"${T.localDoneLine}" — ${JSON.stringify(guide.slice(0, 300))}`);
  const prim = await page.locator('.btn-primary').allInnerTexts();
  ok(prim.length === 1 && prim[0].includes('한 명씩 등록'), `완료 화면의 진한 버튼은 [한 명씩 등록] 하나 — ${JSON.stringify(prim)}`);
  await F.dismissGuide(page);
  await F.sleep(1000);
  await checkSetupDoneInert(d, 'local(같은 실행 — 메모리에 가게 이름이 남아 있다)');
  ok(d.api.length === 0 && d.idx.length === 0, `B1 처음부터 홈까지 /api·/storeidx 요청 0 — api ${d.api.map(e => e.path).join(',')} · idx ${d.idx.length}`);
  const m = (await F.readDb(page)).meta;
  ok(m.storeRegisterPending === false && m.termsAgreedVer === F.TERMS_VER && !m.restaurantId && m.setupComplete === true, `B1 저장 meta: storeRegisterPending:false · termsAgreedVer — ${JSON.stringify({ p: m.storeRegisterPending, v: m.termsAgreedVer, rid: m.restaurantId })}`);
  ok(m.shopName === F.SHOP && m.shopAddr === '' && m.shopTel === '' && !m.contactEmail, `MF-3 가게 이름 저장, 주소·전화 빈 값 — ${JSON.stringify({ n: m.shopName, a: m.shopAddr, t: m.shopTel })}`);
  await F.reloadUnlock(page); await F.goHome(page); await F.sleep(400);
  ok((await page.locator('.banner[data-a="go-register-store"]').count()) === 0, '(a) 다시 열어도 등록 안내 배너가 없다');
  const pills = serverPills(await F.pillTxt(page));
  ok(pills.length === 1 && pills[0] === T.pillLocal, `홈 칩 "${T.pillLocal}"(그대로) — ${JSON.stringify(pills)}`);
  await checkRow(page, 'local', 'local');
  const sumA = await F.cardSummary(page, 'enroll-auto');
  ok(sumA === T.sumLocal, `[자동 등록] 카드 요약 "${T.sumLocal}" — ${JSON.stringify(sumA)}`);
  await F.openCard(page, 'enroll-auto');
  const lb = page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="relay-find-store"]');
  ok((await lb.count()) === 1 && (await lb.innerText()).includes(T.localCardBtn) && !/서버 백업 포함|백업은 직접/.test(await lb.innerText()) && !((await lb.getAttribute('class')) || '').includes('btn-primary'), `local 카드의 [${T.localCardBtn}](relay-find-store — 확인 창 없이 가게 찾기로, 진한 버튼 아님)`);
  const g = await guardInfo(page);
  ok(!g.box.includes('서버 자동 백업') && (await page.locator('.guard-unreg').count()) === 0, `local 장부 지키기: 서버 줄·등록 권유 줄 없음 — ${JSON.stringify(g.box.slice(0, 140))}`);
  ok(g.card.includes(T.guardLocalNote), `local guard-note "${T.guardLocalNote}"`);
  ok(d.api.length === 0 && d.idx.length === 0, `(a) 다시 열기·설정 화면까지 서버·색인 요청 0 — ${d.api.map(e => e.path).join(', ')}`);
  okNow(d.errors.length === 0 && d.dialogs.length === 0, '(a) 페이지 예외·기본 팝업 0' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

// ══ (b) 공공기관 명단 받기 갈래 = live-beta67과 같은 저장·같은 요청 순서 ══
await R.scenario('b', async () => {
  let baseHtml = '';
  const tag = process.env.BASELINE_TAG || 'live-beta67';
  try { baseHtml = process.env.BASELINE_HTML || F.baselineHtml(tag); } catch (e) { okNow(false, `비교 기준 앱을 꺼내지 못함(git show ${tag}:index.html) — ` + String(e.message).slice(0, 100)); return; }
  const B = await F.startStatic(baseHtml);
  async function run(name, b, isNew) {
    const d = await dev(name, { base: b });
    await F.toStoreSearch(d.page, b);
    if (isNew) {
      const back = await d.page.locator('.setup [data-a="setup-mode-back"]').innerText().catch(() => '');
      ok(back.trim() === T.modeBack, `MF-2 1/3 화면 맨 아래 글씨 "${T.modeBack}"(setup-mode-back)`);
      ok((await d.page.locator('.setup-step').innerText().catch(() => '')).includes('1 / 3'), 'MF-2 1/3 단계 표시 그대로');
    }
    await d.page.fill('#setupStoreName', F.SHOP); await F.searchNameOnly(d.page);
    await d.page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); await F.sleep(500);
    await d.page.locator('[data-a="setup-store-pick"]').nth(0).click();
    await d.page.waitForSelector('.setup-selected', { timeout: 10000 }); await F.sleep(300);
    if (isNew) {
      const conf = await setupText(d.page);
      const prim = d.page.locator('.setup .btn-primary');
      ok((await prim.count()) === 1 && (await prim.getAttribute('data-a')) === 'setup-next' && (await prim.innerText()).trim() === '다음', 'MF-2 C-1 확인 화면: 진한 [다음](setup-next) 하나');
      const w = await prim.evaluate(e => { const r = e.getBoundingClientRect(), p = e.parentElement.getBoundingClientRect(); return { w: r.width, pw: p.width }; }).catch(() => ({}));
      ok(w.w && Math.abs(w.w - w.pw) < 2, `MF-2 [다음]은 가로 전체 — ${JSON.stringify(w)}`);
      ok(!conf.includes('어떻게 쓰실') && !conf.includes('암호화된 서버 백업을 쓰고') && (await d.page.locator('.setup [data-a="setup-local"]').count()) === 0, 'MF-2 C-1 확인 화면에 방식 질문·두 갈래가 없다');
      ok((await d.page.locator('[data-a="setup-store-again"]').count()) === 1, 'MF-2 글씨 [다른 가게 다시 고르기] 그대로');
    }
    const i0 = d.api.length;
    await F.finishRegBranch(d.page); await F.dismissGuide(d.page); await F.sleep(3000);
    const seq = d.apiSince(i0).map(e => e.method + ' ' + e.path);
    const all = d.api.map(e => e.method + ' ' + e.path);
    const meta = (await F.readDb(d.page)).meta;
    await d.ctx.close();
    return { seq, all, meta };
  }
  const old = await run('b-base', B.base, false);
  const cur = await run('b-now', base, true);
  B.srv.close();
  okNow(JSON.stringify(cur.seq) === JSON.stringify(old.seq), `B2 고른 뒤 /api 요청 순서가 ${tag}와 같다 — 지금 ${JSON.stringify(cur.seq)} / 기준 ${JSON.stringify(old.seq)}`);
  okNow(JSON.stringify(cur.all) === JSON.stringify(old.all), `B2 처음부터의 /api 요청 순서도 같다 — 지금 ${cur.all.length}건 / 기준 ${old.all.length}건`);
  const kOld = Object.keys(old.meta).sort(), kCur = Object.keys(cur.meta).sort();
  okNow(JSON.stringify(kOld) === JSON.stringify(kCur), `B2 저장 meta 키가 ${tag}와 같다 — 더함 ${JSON.stringify(kCur.filter(k => !kOld.includes(k)))} / 뺌 ${JSON.stringify(kOld.filter(k => !kCur.includes(k)))}`);
  const SAME = ['setupComplete', 'shopName', 'shopAddr', 'shopTel', 'orgName', 'departments', 'restaurantId', 'relayStoreName', 'storeAddr', 'storeRegisterPending', 'storeRegisterBlocked', 'welcomeSeen', 'relayServer', 'autoCloudBackup', 'termsAgreedVer', 'contactEmail', 'contactKakaoLink'];
  const diffV = SAME.filter(k => JSON.stringify(old.meta[k]) !== JSON.stringify(cur.meta[k]));
  okNow(diffV.length === 0, `B2 정해진 값(가게·부서·등록 상태·약관 판)이 같다 — 다름 ${diffV.map(k => `${k}:${JSON.stringify(old.meta[k])}→${JSON.stringify(cur.meta[k])}`).join(', ')}`);
  const icN = v => (v && typeof v === 'object') ? v.n : v;
  const typeDiff = kOld.filter(k => !SAME.includes(k) && (k === 'inboxCountCache' ? typeof icN(old.meta[k]) !== typeof icN(cur.meta[k]) : typeof old.meta[k] !== typeof cur.meta[k]));
  okNow(typeDiff.length === 0, `B2 나머지(시각·열쇠) 값의 형태가 같다 — 다름 ${typeDiff.join(', ')}`);
});

// ══ (c) 직접 입력(C-2) × 두 갈래 ══
await R.scenario('c', async () => {
  const d = await dev('c-local');
  await F.pickStoreManual(d.page, base, '직접식당', MANUAL_ADDR);
  const conf = await setupText(d.page);
  ok(conf.includes(T.manualLine), `MF-2 C-2 [다음] 위 한 줄 "${T.manualLine}"`);
  const prim = d.page.locator('.setup .btn-primary');
  ok((await prim.count()) === 1 && (await prim.getAttribute('data-a')) === 'setup-next' && (await prim.innerText()).trim() === '다음', 'MF-2 C-2 진한 [다음] 하나');
  const lk = d.page.locator('.setup [data-a="setup-local"]');
  ok((await lk.count()) === 1 && (await lk.innerText()).trim() === T.manualLocal && /link-btn/.test(await lk.getAttribute('class')), `MF-2 C-2 아래 글씨 "${T.manualLocal}"(setup-local)`);
  const order = await d.page.evaluate(() => { const a = document.querySelector('.setup-manual-note'), b = document.querySelector('.setup .btn-primary[data-a="setup-next"]'), c = document.querySelector('.setup [data-a="setup-local"]'); return !!(a && b && c) && !!(a.compareDocumentPosition(b) & 4) && !!(b.compareDocumentPosition(c) & 4); });
  ok(order, 'MF-2 C-2 순서: 한 줄 → [다음] → 글씨');
  ok(!/어떻게 쓰실|등록 없이/.test(conf), 'MF-2 C-2에 방식 질문·"등록 없이"가 없다');
  const i0 = d.api.length;
  await lk.click(); await d.page.waitForSelector('[data-a="setup-local-complete"]', { timeout: 5000 }).catch(() => {});
  // 마지막 화면 [이전] → 온 길(확인 화면)
  await d.page.locator('[data-a="setup-back2"]').click(); await d.page.waitForSelector('.setup-selected', { timeout: 5000 }).catch(() => {});
  ok((await d.page.locator('.setup-selected').count()) === 1 && (await d.page.locator('.setup [data-a="setup-local"]').count()) === 1, 'MF-3 C-2에서 온 마지막 화면의 [이전] → 가게 확인 화면');
  await d.page.locator('.setup [data-a="setup-local"]').click(); await d.page.waitForSelector('#setupTermsChk');
  await d.page.check('#setupTermsChk'); await d.page.click('[data-a="setup-local-complete"]');
  await F.typePin4(d.page); await F.typePin4(d.page); await F.awaitUnlocked(d.page); await F.sleep(800);
  const gm = await F.appText(d.page);
  ok(gm.includes(T.localDoneManualLine) && !gm.includes(T.localDoneLine), `직접 입력 가게의 완료 화면 줄 "${T.localDoneManualLine}" — ${JSON.stringify(gm.slice(0, 260))}`);
  await F.dismissGuide(d.page); await F.sleep(1000);
  const m = (await F.readDb(d.page)).meta;
  ok(m.storeRegisterPending === false && m.termsAgreedVer === F.TERMS_VER && m.shopAddr === MANUAL_ADDR, `(c) 직접 입력 + 이 기기에서만: storeRegisterPending:false·termsAgreedVer·주소는 적은 값 — ${JSON.stringify({ p: m.storeRegisterPending, v: m.termsAgreedVer, a: m.shopAddr })}`);
  okNow(d.apiSince(i0).length === 0, `(c) 직접 입력 + 이 기기에서만: 서버 호출 0 — ${d.apiSince(i0).map(e => e.path).join(',')}`);
  await F.goHome(d.page);
  ok(serverPills(await F.pillTxt(d.page)).includes(T.pillLocal), `(c) 칩 "${T.pillLocal}"`);
  await d.ctx.close();
  // c-2: 직접 입력 → [다음] = 등록 대기 pending(지금 동작 그대로)
  const e = await dev('c-reg');
  await F.pickStoreManual(e.page, base, '직접식당', MANUAL_ADDR);
  await F.finishRegBranch(e.page, { skipContact: true }); await F.dismissGuide(e.page); await F.sleep(800);
  const m2 = (await F.readDb(e.page)).meta;
  okNow(m2.storeRegisterPending === true && !m2.restaurantId, `(c) 직접 입력 + [다음]: 등록 대기(pending) — ${JSON.stringify({ p: m2.storeRegisterPending })}`);
  ok(m2.termsAgreedVer === F.TERMS_VER, '(c) 직접 입력 + [다음]도 termsAgreedVer 저장');
  await F.goHome(e.page);
  okNow(serverPills(await F.pillTxt(e.page)).includes(T.pillPending), `(c) 칩 "${T.pillPending}"(그대로)`);
  const nb = e.page.locator('[data-a="store-register-never"]');
  ok((await nb.count()) === 1 && (await nb.innerText()).trim() === T.neverBtn, `MF-4 홈 등록 배너 글씨 "${T.neverBtn}" — ${JSON.stringify(await nb.innerText().catch(() => ''))}`);
  if (await nb.count()) {
    await nb.first().click(); await F.sleep(600);
    ok((await e.page.locator('.choice-modal').count()) === 0 && (await F.readDb(e.page)).meta.storeRegisterPending === false, 'V F2 홈 배너의 글씨 "이 기기에서만 쓸게요"는 확인 창 없이 곧장 local(글씨가 방향을 말한다)');
  }
  await e.ctx.close();
});

// ══ (d) 다른 기기에 이미 등록된 가게(C-3) ══
function otherPub() { const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); return publicKey.export({ type: 'spki', format: 'der' }).toString('base64'); }
const OTHER_PUB = otherPub();
await R.scenario('d', async () => {
  const relay = newRelay(); relay.st.reg.set(F.RID, { pub: OTHER_PUB, name: F.SHOP, district: null, deregAt: null });
  const d = await dev('d', { relay });
  await F.pickStoreBySearch(d.page, base, F.SHOP, 0);
  okNow((await d.page.locator('.setup .btn-primary[data-a="welcome-restore"]').count()) === 1, '(d) C-3: 되찾기 구조 그대로(진한 [백업 파일로 되찾기])');
  okNow((await d.page.locator('button.link-btn[data-a="setup-next"]').count()) === 1, '(d) C-3: 글씨 "백업 파일이 없어요 — 새로 등록해 볼게요" 그대로');
  const lk = d.page.locator('[data-a="setup-local"]');
  const lkt = (await lk.innerText().catch(() => '')).trim();
  ok((await lk.count()) === 1 && lkt === T.takenLocal, `MF-2 C-3 아래 글씨 "${T.takenLocal}"(setup-local) — ${JSON.stringify(lkt)}`);
  const i0 = d.api.length;
  if (await lk.count()) {
    await F.finishLocalBranch(d.page); await F.dismissGuide(d.page); await F.sleep(800);
    const m = (await F.readDb(d.page)).meta;
    ok(m.storeRegisterPending === false && !m.restaurantId && !m.storeRegisterBlocked, `(d) 이미 등록된 가게 + 이 기기에서만: local, 막힘 표지 없음 — ${JSON.stringify({ p: m.storeRegisterPending, b: m.storeRegisterBlocked })}`);
    ok(d.apiSince(i0).filter(e => e.path === '/api/register-key').length === 0, '(d) register-key를 보내지 않는다');
  }
  await d.ctx.close();
});

// ══ (e) 서버 기능 종료 ══
await R.scenario('e', async () => {
  const end = F.kstDate(NOW - F.DAY);
  const d = await dev('e', { init: `window.__serverEnd={notice:'',end:'${end}'};` });
  await toModeScreen(d.page);
  ok((await d.page.locator('[data-a="setup-mode-reg"], [data-a="setup-mode-local"]').count()) === 0 && (await d.page.locator('#setupLocalName').count()) === 1, 'MF-1 종료 상태: 방식 고르기를 건너뛰고 곧장 가게 이름 화면');
  const t = await setupText(d.page);
  ok(t.includes(T.endedLine), `MF-3 종료 상태: 위에 "${T.endedLine}"`);
  ok((await d.page.locator('.setup [data-a="setup-mode-back"]').count()) === 0, 'MF-3 종료 상태: [이전] 없음');
  await d.page.fill('#setupLocalName', '종료식당'); await d.page.click('[data-a="setup-local-name-next"]');
  await d.page.waitForSelector('#setupTermsChk'); await d.page.check('#setupTermsChk'); await d.page.click('[data-a="setup-local-complete"]');
  await F.typePin4(d.page); await F.typePin4(d.page); await F.awaitUnlocked(d.page); await F.sleep(600);
  const g = await F.appText(d.page);
  ok(g.includes(T.localDoneTitle) && !g.includes(T.localDoneLine), 'ended 완료 화면: "완료 — 이 기기에서만 쓰는 가게예요", [방식 바꾸기] 줄 없음');
  await F.dismissGuide(d.page);
  await checkSetupDoneInert(d, 'ended');
  await checkRow(d.page, 'ended', 'ended');
  ok(d.api.length === 0 && d.idx.length === 0, `(e) 종료 상태 처음 설정·설정 화면까지 서버·색인 요청 0 — ${d.api.map(e => e.path).join(',')}`);
  await d.ctx.close();
  // e2: 등록 갈래를 고른 뒤에 종료된 경우 — 확인 화면 C-4는 그대로
  const e = await dev('e2');
  await F.toStoreSearch(e.page, base);
  await e.page.evaluate(x => { window.__serverEnd = { notice: '', end: x }; }, end);
  await e.page.click('[data-a="setup-manual-toggle"]'); await e.page.waitForSelector('#setupManualName');
  await e.page.fill('#setupManualName', '종료식당'); await e.page.fill('#setupManualAddr', MANUAL_ADDR); await e.page.click('[data-a="setup-manual-save"]');
  await e.page.waitForSelector('.setup-selected', { timeout: 8000 }).catch(() => {});
  const conf = await setupText(e.page);
  ok(conf.includes(T.endedLine) && (await e.page.locator('.setup [data-a="setup-next"]').count()) === 0, 'C-4(그대로) 종료 줄, [다음] 없음');
  const prim = e.page.locator('.setup .btn-primary');
  ok((await prim.count()) === 1 && (await prim.getAttribute('data-a')) === 'setup-local' && (await prim.innerText()).trim() === T.endedPrimary, `C-4(그대로) 진한 버튼 [${T.endedPrimary}](setup-local) 하나`);
  ok((await e.page.locator('.setup [data-a="setup-mode-back"]').count()) === 0, '종료 상태에서는 [방식 다시 고르기]도 없다(확인 화면)');
  await e.ctx.close();
});

// ══ (f) 설정 맨 위 "쓰는 방식" 줄과 [방식 바꾸기] ══
const NOWFX = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: NOW - 3 * F.DAY });
await R.scenario('f-on', async () => {
  const relay = newRelay(NOWFX.relayState); relay.st.inboxCount = 2;
  const d = await dev('f-on', { relay, storageState: NOWFX.state });
  await d.page.goto(base + "?e2e=1"); await F.unlock(d.page); await F.sleep(1500);
  await checkRow(d.page, 'on', 'on');
  await F.openCard(d.page, 'enroll-auto');
  const card = await autoCardText(d.page);
  const sb = d.page.locator('[data-a="relay-stop"]');
  ok((await sb.count()) === 1 && /btn-danger/.test(await sb.getAttribute('class')) && (await sb.innerText()).includes('자동 등록 중단 (가게 등록 해제)'), 'MF-4 on 카드의 빨간 [자동 등록 중단 (가게 등록 해제)]은 글자·자리 그대로(약관 해지 조항)');
  // 카드의 [자동 등록 중단]과 맨 위 줄의 [방식 바꾸기]가 같은 창을 연다
  await sb.click(); const viaCard = await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
  const cardTitle = await F.choiceTitle(d.page); if (viaCard) await F.pickText(d.page, '취소'); await F.sleep(300);
  ok(card.includes('명단 받기는 서버를 거쳐요. 서버 기능이 멈추면 명단은 담당자에게 엑셀(CSV) 파일로 받아'), 'on 카드의 그 밖의 줄은 그대로');
  // [방식 바꾸기] → 창 → [취소]·Esc·바깥 누름·뒤로 가기 = 요청 0·저장 불변
  const db0 = await snapDb(d.page);
  for (const how of ['cancel', 'esc', 'outside', 'back']) {
    const i0 = d.api.length, c0 = d.dialogs.length;
    await tapModeSwitch(d.page);
    const got = await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
    if (how === 'cancel') {
      ok(got && (await F.choiceTitle(d.page)) === T.stopTitle && cardTitle === T.stopTitle, `MF-4 on [방식 바꾸기] → 카드의 [자동 등록 중단]과 같은 앱 안 창 "${T.stopTitle}"(relayStop 그대로) — ${JSON.stringify([await F.choiceTitle(d.page), cardTitle])}`);
      const ct = await F.choiceText(d.page);
      ok(T.stopLines.every(l => ct.includes(l)), `MF-4 창 줄(relayStop 그대로) — ${JSON.stringify(ct.slice(0, 300))}`);
      ok(/아직 받지 않은 명단 2건은 받을 수 없게 돼요/.test(ct), 'MF-4 기다리는 명단 N건 줄(지금처럼)');
      const btns = await d.page.locator('.choice-modal [data-a="choice-pick"]').allInnerTexts();
      const primT = await d.page.locator('.choice-modal .btn-primary').innerText().catch(() => '');
      ok(btns.map(s => s.trim()).join('|') === '등록 풀기|취소' && primT.trim() === '취소', `MF-4 버튼 [등록 풀기]·[취소](그대로), 진한 쪽 = 취소 — ${JSON.stringify(btns)}`);
      ok(d.dialogs.length === c0, 'MF-4 기본 팝업(window.confirm) 0');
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
  await tapModeSwitch(d.page); await d.page.waitForSelector('.choice-modal');
  await F.pickText(d.page, T.stopBtnLabel); await F.sleep(2500);
  const after = await F.readDb(d.page);
  const dereg = d.relay.st.log.slice(i1).filter(e => e.path === '/api/deregister');
  ok(dereg.length === 1 && dereg[0].status === 200, `B4 [방식 바꾸기] → [등록 풀기] → 해제(deregister) 1회 — ${dereg.length}`);
  ok(JSON.stringify(after.employees) === JSON.stringify(before.employees) && JSON.stringify(after.transactions) === JSON.stringify(before.transactions), 'B4 [등록 풀기] 뒤 직원·거래 레코드 바이트 동일');
  ok(after.meta.storeRegisterPending === false && !after.meta.restaurantId && after.meta.pubKey === before.meta.pubKey, 'B4 해제 뒤 local, 열쇠 그대로');
  await checkRow(d.page, 'local', 'on→local');
  // 다시 공공기관 명단 받기 → 같은 열쇠로 되살아남
  const i2 = d.relay.st.log.length;
  await tapModeSwitch(d.page); await d.page.waitForSelector('.choice-modal');
  ok((await F.choiceTitle(d.page)) === T.toRegTitle, `MF-4 local [방식 바꾸기] → "${T.toRegTitle}"(문장 속에는 꼬리표 없음)`);
  const ct2 = await F.choiceText(d.page);
  ok(T.toRegLines.every(l => ct2.includes(l)), 'MF-4 local 창 줄 두 개');
  const primT2 = await d.page.locator('.choice-modal .btn-primary').innerText().catch(() => '');
  ok(primT2.trim() === '가게 찾기', 'MF-4 local 창의 진한 버튼 [가게 찾기]');
  await F.pickText(d.page, '가게 찾기'); await d.page.waitForSelector('#storeName', { timeout: 8000 }).catch(() => {});
  ok((await d.page.locator('#storeName').inputValue().catch(() => '')) === before.meta.shopName, 'MF-4 [가게 찾기] → 가게 찾기 창(가게 이름 미리 채움 — 지금의 relay-find-store)');
  await d.page.fill('#storeRegion', ''); await d.page.fill('#storeName', F.SHOP);
  await F.searchNameOnly(d.page, 'modal');
  await d.page.waitForSelector(`[data-a="relay-pick-store"][data-id="${F.RID}"]`, { timeout: 10000 });
  await d.page.click(`[data-a="relay-pick-store"][data-id="${F.RID}"]`);
  await F.waitToast(d.page, /등록했어요/, 10000); await F.sleep(800);
  const re = await F.readDb(d.page);
  const rr = d.relay.st.reg.get(F.RID);
  ok(re.meta.restaurantId === F.RID && re.meta.pubKey === before.meta.pubKey && rr && !rr.deregAt, `B4 다시 공공기관 명단 받기 = 같은 열쇠로 되살아남 — ${JSON.stringify({ rid: re.meta.restaurantId, same: re.meta.pubKey === before.meta.pubKey, dereg: rr && rr.deregAt })}`);
  ok(d.relay.st.log.slice(i2).filter(e => e.path === '/api/register-key').length === 1, 'B4 등록 요청 1회');
  ok(JSON.stringify(re.employees) === JSON.stringify(before.employees) && JSON.stringify(re.transactions) === JSON.stringify(before.transactions), 'B4 다시 등록 뒤에도 직원·거래 레코드 바이트 동일');
  await checkRow(d.page, 'on', 'local→on');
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
  await F.openCard(d.page, 'enroll-auto');
  ok((await d.page.locator('[data-a="relay-stop"]').count()) === 1, 'MF-4 terms 카드의 [자동 등록 중단]은 그대로(동의 없이도 해제할 권리)');
  await tapModeSwitch(d.page);
  ok((await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false)) && (await F.choiceTitle(d.page)) === T.stopTitle, `MF-4 terms [방식 바꾸기] → "${T.stopTitle}"(지금의 relayStop)`);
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
  ok((await gl.count()) >= 1 && (await gl.first().innerText()).trim() === T.goneLink, `MF-4 등록 풀림 배너 글씨 "${T.goneLink}"`);
  await checkRow(d.page, 'gone', 'gone');
  const pub0 = (await F.readDb(d.page)).meta.pubKey;
  const i0 = d.relay.st.log.length;
  await tapModeSwitch(d.page); await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).catch(() => {});
  ok((await F.choiceTitle(d.page)) === T.goneTitle, `MF-4 gone [방식 바꾸기] → 지금의 relay-go-local 창 "${T.goneTitle}"`);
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
  const link = d.page.locator('button.link-btn[data-a="setup-next"]');
  if (await link.count()) await link.click(); else await d.page.locator('[data-a="setup-next"]').first().click();
  await d.page.waitForSelector('[data-a="setup-to-contact"]'); await d.page.click('[data-a="setup-to-contact"]');
  await d.page.waitForSelector('#setupTermsChk'); await d.page.check('#setupTermsChk'); await d.page.click('[data-a="setup-contact-skip"]');
  await F.typePin4(d.page); await F.typePin4(d.page); await F.awaitUnlocked(d.page); await F.sleep(1500);
  await F.dismissGuide(d.page);
  const m0 = (await F.readDb(d.page)).meta;
  okNow(!!m0.storeRegisterBlocked, `준비: 다른 기기에 등록된 가게 → 막힘 표지(storeRegisterBlocked) — ${JSON.stringify(m0.storeRegisterBlocked)}`);
  await checkRow(d.page, 'blocked', 'blocked');
  await F.openCard(d.page, 'enroll-auto');
  const bgl = d.page.locator('[data-a="blocked-go-local"]');
  ok((await bgl.count()) === 1 && (await bgl.innerText()).trim() === T.goneLink && (await d.page.locator('[data-a="retry-blocked-register"]').count()) === 1, 'MF-4 blocked 카드: 글씨는 자리 그대로 문구만 "이 기기에서만 쓸게요", 그 밖(다시 등록해 보기 등)도 그대로');
  await checkF2Dialog(d, 'blocked');
  const m = (await F.readDb(d.page)).meta;
  ok(m.storeRegisterPending === false && !m.storeRegisterBlocked, 'MF-4 blocked [방식 바꾸기] → 확인 창 [이 기기에서만 쓰기] → 지금의 blocked-go-local(local)');
  ok((await F.waitToast(d.page, /이 기기에서만 쓰는 가게로 정했어요/)).includes(T.neverToast), `토스트 "${T.neverToast}"`);
  await checkRow(d.page, 'local', 'blocked→local');
  // 카드 글씨는 창 없이 곧장 — 막힘 상태를 되돌려 놓고 본다
  await F.putMeta(d.page, { storeRegisterBlocked: m0.storeRegisterBlocked, storeRegisterPending: true }); await F.reloadUnlock(d.page);
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  const bgl2 = d.page.locator('[data-a="blocked-go-local"]');
  okNow((await bgl2.count()) === 1, '준비: 다시 blocked 카드');
  if (await bgl2.count()) { await bgl2.click(); await F.sleep(600); }
  const m2 = (await F.readDb(d.page)).meta;
  ok((await d.page.locator('.choice-modal').count()) === 0 && m2.storeRegisterPending === false && !m2.storeRegisterBlocked, 'V F2 blocked 카드의 글씨 "이 기기에서만 쓸게요"는 확인 창 없이 곧장 local');
  await d.ctx.close();
});
await R.scenario('f-pending', async () => {
  const d = await dev('f-pending');
  await F.pickStoreManual(d.page, base, '대기식당', MANUAL_ADDR);
  await F.finishRegBranch(d.page, { skipContact: true }); await F.dismissGuide(d.page); await F.sleep(600);
  await checkRow(d.page, 'pending', 'pending');
  await F.openCard(d.page, 'enroll-auto');
  const card = d.page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..');
  const nv = card.locator('[data-a="store-register-never"]');
  ok((await nv.count()) === 1 && (await nv.innerText()).trim() === T.goneLink && (await card.locator('[data-a="relay-find-store"]').innerText().catch(() => '')).includes('우리 가게 등록 (처음 한 번)'), 'MF-4 pending 카드: 글씨는 자리 그대로 문구만 "이 기기에서만 쓸게요", [우리 가게 등록 (처음 한 번)]도 그대로');
  // 카드 글씨는 창 없이 곧장
  await nv.click(); await F.sleep(600);
  ok((await d.page.locator('.choice-modal').count()) === 0 && (await F.readDb(d.page)).meta.storeRegisterPending === false, 'V F2 pending 카드의 글씨 "이 기기에서만 쓸게요"는 확인 창 없이 곧장 local');
  // 다시 pending으로 되돌려 맨 위 줄 [방식 바꾸기] → 확인 창
  await F.putMeta(d.page, { storeRegisterPending: true }); await F.reloadUnlock(d.page);
  await checkRow(d.page, 'pending', 'pending(다시)');
  await checkF2Dialog(d, 'pending');
  const t = await F.waitToast(d.page, /정했어요/);
  ok(t.includes(T.neverToast), `MF-4 pending [방식 바꾸기] → 확인 창 → 지금의 store-register-never, 토스트 "${T.neverToast}" — ${JSON.stringify(t)}`);
  okNow((await F.readDb(d.page)).meta.storeRegisterPending === false, 'pending → local: storeRegisterPending:false');
  await checkRow(d.page, 'local', 'pending→local');
  await d.ctx.close();
});
await R.scenario('f-toReg', async () => {
  const d = await dev('f-toReg');
  await goLocal(d, 'f-toReg'); await F.dismissGuide(d.page);
  await F.addEmployee(d.page); await F.sleep(300);
  if (await d.page.locator('.choice-modal').count()) await F.pickText(d.page, '나중에 할게요');
  const before = await F.readDb(d.page);
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  const cb = d.page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="relay-find-store"]');
  okNow((await cb.count()) === 1, '준비: local 카드의 [공공기관 명단 받기로 바꾸기](relay-find-store)');
  await cb.click(); await d.page.waitForSelector('#storeName', { timeout: 5000 }).catch(() => {});
  ok((await d.page.locator('.choice-modal').count()) === 0 && (await d.page.locator('#storeName').count()) === 1, 'MF-4 local 카드의 [공공기관 명단 받기로 바꾸기]는 확인 창 없이 곧장 가게 찾기 창(버튼 이름이 이미 방향을 말한다 — 창은 맨 위 줄 [방식 바꾸기]에만)');
  const nm = await d.page.locator('#storeName').inputValue(), rg = await d.page.locator('#storeRegion').inputValue().catch(() => '');
  ok(nm === F.SHOP && rg === '', `local → 등록: 가게 이름 칸 = shopName, 지역 칸은 빈 값(가게 이름 갈래는 주소가 없다) — ${JSON.stringify({ nm, rg })}`);
  await d.page.fill('#storeName', F.SHOP);
  await F.searchNameOnly(d.page, 'modal');
  await d.page.waitForSelector(`[data-a="relay-pick-store"][data-id="${F.RID}"]`, { timeout: 10000 });
  await d.page.click(`[data-a="relay-pick-store"][data-id="${F.RID}"]`);
  const t = await F.waitToast(d.page, /등록했어요/, 10000);
  ok(t.includes(T.regToast), `등록 성공 토스트 "${T.regToast}…" — ${JSON.stringify(t)}`);
  await F.sleep(800);
  const after = await F.readDb(d.page);
  okNow(after.meta.restaurantId === F.RID, 'local → 등록: 가게 번호 저장');
  ok(d.relay.st.log.filter(e => e.path === '/api/register-key').length === 1, 'B3 등록 1회');
  ok(JSON.stringify(after.employees) === JSON.stringify(before.employees) && JSON.stringify(after.transactions) === JSON.stringify(before.transactions), 'B3 직원·거래 레코드 바이트 동일');
  await checkRow(d.page, 'on', 'local→on');
  await d.ctx.close();
});

// ══ (j) 약관 동의 체크는 갈래가 바뀔 때 풀린다(V 참고 5), 같은 갈래 왕복은 유지 ══
await R.scenario('j', async () => {
  const d = await dev('j');
  const { page } = d;
  const chk = () => page.locator('#setupTermsChk').isChecked().catch(() => null);
  await toModeScreen(page);
  await page.click('[data-a="setup-mode-local"]'); await page.waitForSelector('#setupLocalName');
  await page.fill('#setupLocalName', F.SHOP); await page.click('[data-a="setup-local-name-next"]'); await page.waitForSelector('#setupTermsChk');
  await page.check('#setupTermsChk');
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('#setupLocalName');
  await page.click('[data-a="setup-local-name-next"]'); await page.waitForSelector('#setupTermsChk');
  ok((await chk()) === true, '4 같은 갈래(이 기기에서만) 안의 [이전]/[다음] 왕복은 동의 체크를 유지한다');
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('#setupLocalName');
  await page.click('[data-a="setup-mode-back"]'); await page.waitForSelector('[data-a="setup-mode-local"]');
  await page.click('[data-a="setup-mode-local"]'); await page.waitForSelector('#setupLocalName');
  await page.click('[data-a="setup-local-name-next"]'); await page.waitForSelector('#setupTermsChk');
  ok((await chk()) === false, '4 방식 다시 고르기(setup-mode-back)를 지나면 동의 체크가 풀린다');
  await page.check('#setupTermsChk');
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('#setupLocalName');
  await page.click('[data-a="setup-mode-back"]'); await page.waitForSelector('[data-a="setup-mode-reg"]');
  await page.click('[data-a="setup-mode-reg"]'); await page.waitForSelector('#setupStoreName');
  await page.click('[data-a="setup-manual-toggle"]'); await page.waitForSelector('#setupManualName');
  await page.fill('#setupManualName', '체크식당'); await page.fill('#setupManualAddr', MANUAL_ADDR); await page.click('[data-a="setup-manual-save"]');
  await page.waitForSelector('.setup-selected');
  await page.click('.setup [data-a="setup-next"]'); await page.waitForSelector('[data-a="setup-to-contact"]'); await page.click('[data-a="setup-to-contact"]'); await page.waitForSelector('#setupTermsChk');
  ok((await chk()) === false, '4 이 기기에서만 → 공공기관 명단 받기로 갈래를 바꾸면 3/3의 동의 체크는 비어 있다');
  await page.check('#setupTermsChk');
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('[data-a="setup-to-contact"]'); await page.click('[data-a="setup-to-contact"]'); await page.waitForSelector('#setupTermsChk');
  ok((await chk()) === true, '4 같은 갈래(명단 받기) 안의 3/3 ↔ 2/3 왕복은 동의 체크를 유지한다');
  // 3/3 → 2/3 → 확인 화면 → "이 기기에서만 쓰기로 시작할게요" → 마지막 화면: 갈래가 바뀌었으니 비어 있다
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('[data-a="setup-back"]'); await page.click('[data-a="setup-back"]'); await page.waitForSelector('.setup-selected');
  await page.click('.setup [data-a="setup-local"]'); await page.waitForSelector('[data-a="setup-local-complete"]');
  ok((await chk()) === false, '4 명단 받기 확인 화면 → 이 기기에서만(setup-local)으로 바꾸면 동의 체크가 풀린다');
  await page.check('#setupTermsChk');
  await page.click('[data-a="setup-back2"]'); await page.waitForSelector('.setup-selected');
  await page.click('.setup [data-a="setup-next"]'); await page.waitForSelector('[data-a="setup-to-contact"]'); await page.click('[data-a="setup-to-contact"]'); await page.waitForSelector('#setupTermsChk');
  ok((await chk()) === false, '4 이 기기에서만 마지막 화면 → [이전] → 확인 화면 → 명단 받기로 돌아가면 동의 체크가 풀린다');
  ok(d.dialogs.filter(x => x.type !== 'confirm').length === 0 && d.errors.length === 0, '(j) 기본 팝업·페이지 예외 0');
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
    ok(prim.includes('지금 백업하기'), `§2.4-4a 진한 버튼 [지금 백업하기] — ${JSON.stringify(prim)}`);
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
    await toModeScreen(page); await page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(200);
    const b1 = await box('[data-a="setup-mode-reg"]'), b2 = await box('[data-a="setup-mode-local"]'), nt = await box('.mode-first .mode-note');
    ok(inside(b1) && inside(b2) && inside(nt), `MF-1 ${vp.width}×${vp.height}: 두 버튼과 아래 한 줄이 스크롤 없이 첫 화면 안 — ${JSON.stringify({ b1, b2, nt })}`);
    okNow(!!b1 && b1.sw <= b1.iw, `MF-1 ${vp.width}: 가로 넘침 없음`);
    await page.click('[data-a="setup-mode-local"]'); await page.waitForSelector('#setupLocalName');
    await page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(150);
    ok(inside(await box('[data-a="setup-local-name-next"]')), `MF-3 ${vp.width}: 가게 이름의 [다음]이 첫 화면 안`);
    await page.fill('#setupLocalName', F.SHOP); await page.click('[data-a="setup-local-name-next"]'); await page.waitForSelector('[data-a="setup-local-complete"]');
    await page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(150);
    const c = await box('[data-a="setup-local-complete"]');
    ok(!!c && c.bottom <= c.ih, `MF-3 ${vp.width}: 마지막 화면의 [완료]가 첫 화면 안 — ${JSON.stringify(c)}`);
    // 확인 화면(C-1)의 [다음]
    await F.pickStoreBySearch(page, base, F.SHOP, 1);
    await page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(150);
    ok(inside(await box('.setup .btn-primary[data-a="setup-next"]')), `MF-2 ${vp.width}: 확인 화면의 [다음]이 첫 화면 안`);
    await d.ctx.close();
  });
}

R.sc = '전체';
for (const d of devices) okNow(d.errors.length === 0, `${d.name}: 페이지 예외 없음` + (d.errors[0] ? ' — ' + d.errors[0] : ''));
okNow(devices.every(d => d.leaks.length === 0), '목 밖 호스트로 나간 요청 0건');
const unexpected = relays.flatMap(r => r.st.unexpected);
okNow(unexpected.length === 0, '목이 모르는 /api 경로 0건' + (unexpected[0] ? ' — ' + unexpected.slice(0, 3).join(', ') : ''));
await browser.close(); srv.close();
process.exit(R.finish());
