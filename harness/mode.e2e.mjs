// 실행: node harness/mode.e2e.mjs            (부분: ONLY=a,b,g  · 앱 사본: APP_HTML=<index.html>  · 비교 기준: BASELINE_TAG=live-beta65 또는 BASELINE_HTML=<경로>)
// 처음 설정의 방식 고르기·설정에서 바꾸기·백업 알림(계약서 v1.0-contract.md §3.1~§3.8·§2.4, 개정 R1·R2·R3, §9.1-2 (a)~(i)) — 무엇을 지키는 검사인가:
//   (a) 검색으로 고른 가게 → [등록 없이 이 기기에서만 쓰기]: 고른 뒤 서버 호출 0, 저장 meta에 storeRegisterPending:false·termsAgreedVer,
//       다시 열어도 등록 배너 없음, 완료 화면·칩·[자동 등록] 카드·장부 지키기 문구가 '이 기기에서만 쓰는 가게'
//   (b) [우리 가게 등록하고 쓰기]: beta.65(라이브 태그 앱)와 저장 meta 키·값, /api 요청 순서가 같다(같은 하니스 안에서 두 앱을 차례로 돌려 비교)
//   (c) 직접 입력 × 두 갈래  (d) 다른 기기에 이미 등록된 가게 + '등록 없이' 글씨  (e) 서버 기능 종료 상태의 확인 화면(C-4)
//   (f) 설정에서 바꾸기: 등록 → local([자동 등록 중단]은 앱 안 창, window.confirm 0회), gone·blocked·pending → local, local → 등록(검색 칸 미리 채움)
//   (g) 백업 알림: 등록 안 한 가게의 첫 기록 직후 창 한 번 / 첫 기록 직후 홈 배너 없음, 7일 뒤 "아직 백업이 한 번도 없어요" /
//       ✕ = 7일 미루기(재시작해도 6일째 없음·8일째 다시) / 백업하면 사라짐 / 백업 뒤 새 기록 + 8일 → 배너 / 등록 가게는 서버 백업 성공이면 없음·실패면 있음 / CSV 여러 건도 창 한 번
//   (h) '등록 없이' 가게의 백업 파일을 새 기기에서 되찾으면 local 유지  (i) 360×640·1024×768에서 두 갈래·[완료]가 첫 화면 안
// 시간은 가짜 시계(page.clock — 고정 자료를 만든 "지금"에서 흐름)를 옮겨 만든다. 날짜를 타지 않는다.
// 지금 앱(새 갈래 없음)에서는 '등록 없이'를 옛 길(직접 입력 → 등록 갈래 → 홈 배너 "받지 않아요")로 대신 만들어 뒤 단언을 계속 본다(그 사실을 실패로 남김).
import { chromium } from 'playwright';
import crypto from 'node:crypto';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';
import { agreeTermsIfShown } from './lib/service-stage.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('mode.e2e — 방식 고르기·설정에서 바꾸기·백업 알림');
const { ok, now: okNow } = R;
const browser = await chromium.launch();
const NOW = Date.now();

const T = {
  q: F.STAGE.modeQuestion,
  btnReg: '우리 가게 등록하고 쓰기',
  btnRegSub: '네 — 공공기관이 보낸 명단을 앱으로 받고, 장부를 매주 암호화해 서버에도 보관해요.',
  btnLocal: '등록 없이 이 기기에서만 쓰기',
  btnLocalSub: '아니요 — 회사·개인 손님 선금을 직접 적어요. 장부는 이 기기에만 있어 백업 파일을 꼭 남겨야 해요.',
  canChange: '어느 쪽을 골라도 나중에 설정에서 바꿀 수 있어요.',
  oldHeader: '고른 가게는 약관 동의 뒤 자동으로 등록돼요.',
  // C-2 버튼 1 설명(H §4-3): §3.1 문장("와이파이가 될 때 … 등록을 마무리해요")은 목록에 없는 가게(카페·빵집 등)에게 이룰 수 없는 약속이라
  //   §12-10 (가) 문장을 쓰되, 카페·빵집 목록이 같은 시험판에 들어가므로(R8) 괄호 '(일반음식점)'은 뺐다 — I3이 정한 한 문장만 받는다.
  manualSub: '네 — 가게 찾기에 나오는 가게만 등록할 수 있어요. 목록에 없던 가게라면 \'등록 없이\'를 골라 주세요.',
  oldManualBox: '직접 입력한 가게는 공공기관 담당자(서무)가 찾을 수 있게',
  takenLocal: '등록 없이 이 기기에서만 쓸게요 (명단은 받지 않아요)',
  endedLine: '서버 기능이 끝나 우리 가게 등록은 할 수 없어요. 장부는 이 기기에서 그대로 써요.',
  endedPrimary: '이 기기에서만 쓰기',
  endedSearch: '서버 기능이 끝나 이름만으로 찾기는 쓸 수 없어요.',
  localFinalBody: '장부(직원 이름·금액·서명·전화번호)는 이 기기 밖으로 나가지 않아요. 운영자도 볼 수 없어요.',
  localFinalWarn: '그래서 이 기기가 고장 나거나 없어지면 장부도 함께 사라져요.',
  localDoneTitle: '완료 — 이 기기에서만 쓰는 가게예요',
  localDoneBox: '장부를 지키는 방법은 백업 파일 하나예요.',
  localDoneLine: '나중에 공공기관 명단도 받으려면 설정 > 자동 등록에서 우리 가게를 등록하면 돼요.',
  localDoneManualLine: '우리 가게 등록(공공기관 명단 받기)은 가게 찾기에 나오는 가게만 할 수 있어요. 나중에 설정 > 자동 등록에서 우리 가게를 찾아볼 수 있어요.',
  pillLocal: '이 기기에서만 쓰는 가게',
  sumLocal: '이 기기에서만 쓰는 가게예요 — 공공기관 명단을 받으려면 여기서 등록해요',
  guardLocalNote: '장부는 이 기기에만 있어요 — 백업 파일이 유일한 보관 수단이에요.',
  pillPending: '공공기관 명단 받기: 등록 안 됨',
  neverBtn: '등록 없이 이 기기에서만 쓸게요 (이 안내 그만 보기)',
  neverToast: '이 기기에서만 쓰는 가게로 정했어요. 필요해지면 설정 > 자동 등록에서 등록할 수 있어요.',
  stopTitle: '등록을 풀고 이 기기에서만 쓸까요?',
  stopLine1: '장부(직원·잔액·기록)는 그대로예요.',
  stopLine2: '공공기관 명단을 더는 받지 않고, 서버에 보관된 암호화된 백업은 30일 뒤 지워져요.',
  stopLineMove: '이 가게를 새 기기로 옮기셨다면 누르지 마세요',
  goneTitle: '등록 없이 이 기기에서만 쓸까요?',
  regToast: '우리 가게를 등록했어요. 이제 [지금 백업하기]를 한 번 더 해 주세요',
  firstTitle: '첫 기록을 적었어요 — 백업 파일을 하나 만들어 둘까요?',
  firstLine1: '이 장부는 이 기기 안에만 있어요.',
  noneHead: '아직 백업이 한 번도 없어요',
  noneBannerSub: '여기를 눌러 백업 파일을 남겨 주세요.'
};
const MANUAL_ADDR = '서울특별시 광진구 구의동 123-45';
const relays = [];
const newRelay = (st) => { const r = makeRelay({ rows: F.ROWS }); if (st) r.importState(st); relays.push(r); return r; };
const devices = [];
async function dev(name, opts = {}) { const relay = opts.relay || newRelay(); const d = await F.newDevice(browser, opts.base || base, name, { relay, ...opts }); d.relay = relay; devices.push(d); return d; }
const homeBanners = page => page.locator('.banner').allInnerTexts().then(a => a.map(s => s.replace(/\s+/g, ' '))).catch(() => []);
const guardBox = page => page.locator('#guardState').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const ledgerCardText = page => page.locator('.fold-head[data-card="ledger"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const autoCardText = page => page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
const serverPills = pills => pills.filter(p => !/^오프라인/.test(p));
async function guardInfo(page) { await F.goSettings(page); const sum = await F.cardSummary(page, 'ledger'); await F.openCard(page, 'ledger'); return { sum, box: await guardBox(page), card: await ledgerCardText(page) }; }

// '등록 없이' 갈래로 끝낸다. 새 갈래가 없으면 실패로 남기고 옛 길로 같은 저장 상태를 만든다.
async function goLocal(d, label) {
  const used = await F.finishLocalBranch(d.page);
  ok(used, `${label} [등록 없이 이 기기에서만 쓰기](setup-local) → 마지막 화면 → [완료](setup-local-complete)로 끝낼 수 있다`);
  if (!used) await localFallback(d);
  return used;
}
// 지금 앱용 대체 길: 등록을 일부러 실패시켜(503) 등록 대기로 만든 뒤 홈 배너 "받지 않아요"(storeRegisterPending=false).
//   검색으로 고른 가게도 가게 번호 없이 '등록 안 함'과 같은 저장 상태가 된다(1.0이면 이 길을 쓰지 않는다).
async function localFallback(d) {
  if (!(await d.page.locator('[data-a="setup-next"]').count())) return false;
  d.relay.st.registerHook = () => ({ status: 503, body: { error: 'register_failed' } });
  await F.legacyLocalFallback(d.page);
  d.relay.st.registerHook = null;
  return true;
}
async function addFirstRecord(page) { await F.addEmployee(page); await F.sleep(400); }
async function firstRecordModal(page, ms = 2500) {
  const got = await page.waitForFunction(t => { const e = document.querySelector('.choice-modal #choiceTitle'); return !!e && e.innerText.includes(t); }, T.firstTitle, { timeout: ms }).then(() => true, () => false);
  return got;
}

// ══ (a) 검색으로 고른 가게 → '등록 없이' ══
let localFile = '';
await R.scenario('a', async () => {
  const d = await dev('a');
  const { page } = d;
  await F.pickStoreBySearch(page, base, F.SHOP, 1);
  const conf = (await page.locator('.setup').innerText()).replace(/\s+/g, ' ');
  ok(conf.includes(T.q), `§3.1 확인 화면에 방식 질문 "${T.q}"`);
  ok(!conf.includes(T.oldHeader), `§3.1 머리글에서 "${T.oldHeader}"를 뺐다`);
  const mc = page.locator('.mode-choice');
  ok((await mc.count()) === 1, '§3.1 두 갈래 묶음 .mode-choice');
  const b1 = page.locator('.mode-choice [data-a="setup-next"]'), b2 = page.locator('.mode-choice [data-a="setup-local"]');
  const b1t = (await b1.innerText().catch(() => '')).replace(/\s+/g, ' '), b2t = (await b2.innerText().catch(() => '')).replace(/\s+/g, ' ');
  ok(b1t.includes(T.btnReg) && b1t.includes(T.btnRegSub) && !b1t.includes(T.manualSub), `§3.1 버튼 1(setup-next): "${T.btnReg}" + 설명(직접 입력용 문장 아님) — ${JSON.stringify(b1t)}`);
  ok(b2t.includes(T.btnLocal) && b2t.includes(T.btnLocalSub), `§3.1 버튼 2(setup-local): "${T.btnLocal}" + 설명 — ${JSON.stringify(b2t)}`);
  ok((await page.locator('.mode-choice .btn-primary').count()) === 0 && (await page.locator('.setup .btn-primary').count()) === 0, '§3.1 확인 화면에 진한 버튼이 없다(둘 다 되돌릴 수 있음)');
  ok(conf.includes(T.canChange), `§3.1 작은 글씨 "${T.canChange}"`);
  okNow((await page.locator('[data-a="setup-store-again"]').count()) === 1, '§3.1 글씨 [다른 가게 다시 고르기](setup-store-again)는 그대로');
  const i0 = d.api.length;
  // I3(§3.11 ②·설계 원칙 ①): 번호가 빈 가게는 전화번호 칸을 글씨로 접고, 펴서 적은 번호는 화면이 다시 그려져도(온라인 신호) 남아 '등록 없이'로 저장된다
  const telLink = page.locator('[data-a="setup-tel-open"]');
  ok((await telLink.count()) === 1 && (await page.locator('#setupStoreTel').count()) === 0 && (await telLink.innerText()).trim() === '가게 전화번호 적기 (선택)', '§3.11 ② 전화번호가 빈 가게는 칸을 글씨 [가게 전화번호 적기 (선택)]로 접는다');
  if (await telLink.count()) await telLink.click();
  await page.waitForSelector('#setupStoreTel', { timeout: 5000 }).catch(() => {});
  await page.fill('#setupStoreTel', '02-555-0101').catch(() => {});
  await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); window.dispatchEvent(new Event('online')); }); await F.sleep(300);
  ok((await page.locator('#setupStoreTel').inputValue().catch(() => '')) === '02-555-0101', '설계 원칙 ① 확인 화면이 다시 그려져도 적던 전화번호가 그대로 남는다');
  const v1 = await F.finishLocalBranch(page).catch(() => false);
  ok(v1, '§3.2 setup-local → 마지막 화면 → setup-local-complete → 비밀번호');
  if (!v1) await localFallback(d);
  // 마지막 화면 문구는 finishLocalBranch가 지나간 뒤라 따로 본다(i) 시나리오에서 — 여기서는 저장·호출만
  await F.sleep(1500);
  const after = d.apiSince(i0);
  ok(after.length === 0, `(a) 가게를 고른 뒤 서버 호출 0 — ${after.map(e => e.method + ' ' + e.path).join(', ')}`);
  const m = (await F.readDb(page)).meta;
  ok(m.storeRegisterPending === false && m.termsAgreedVer === F.TERMS_VER && !m.restaurantId && m.setupComplete === true, `(a) 저장 meta: storeRegisterPending:false · termsAgreedVer:${F.TERMS_VER} · 가게 번호 없음 — ${JSON.stringify({ p: m.storeRegisterPending, v: m.termsAgreedVer, rid: m.restaurantId })}`);
  ok(!m.contactEmail, '(a) 연락처는 저장하지 않는다', { v1: false });
  ok(m.shopName === F.SHOP + ' 2호점' || (m.shopName || '').startsWith(F.SHOP), `(a) 고른 가게 이름 저장 — ${JSON.stringify(m.shopName)}`, { v1: false });
  ok(m.shopTel === '02-555-0101' && Array.isArray(m.departments), `(a) '등록 없이'도 가게 전화(적은 값)·부서 목록(새 설치는 빈 목록)을 같은 저장에 — ${JSON.stringify({ tel: m.shopTel, deps: m.departments })}`);
  if (v1) {
    const guide = await F.appText(page);
    ok(guide.includes(T.localDoneTitle), `§3.4 완료 화면 제목 "${T.localDoneTitle}" — ${JSON.stringify(guide.slice(0, 140))}`);
    ok(guide.includes(T.localDoneBox) && guide.includes(T.localDoneLine), '§3.4 완료 화면: 백업 상자 + "나중에 공공기관 명단도 받으려면…" 글씨 줄');
    const prim = await page.locator('.btn-primary').allInnerTexts();
    ok(prim.length === 1 && prim[0].includes('한 명씩 등록'), `§3.4 완료 화면의 진한 버튼은 [한 명씩 등록] 하나 — ${JSON.stringify(prim)}`);
  }
  await F.dismissGuide(page);
  await F.reloadUnlock(page); await F.goHome(page); await F.sleep(400);
  ok((await page.locator('.banner[data-a="go-register-store"]').count()) === 0, '(a) 다시 열어도 등록 안내 배너가 없다', { v1: false });
  const pills = serverPills(await F.pillTxt(page));
  ok(pills.length === 1 && pills[0] === T.pillLocal, `§2.2 홈 칩 "${T.pillLocal}" — ${JSON.stringify(pills)}`);
  const pc = await page.locator('.pill', { hasText: T.pillLocal }).first().getAttribute('class').catch(() => '');
  ok(/pill-muted/.test(pc || ''), `§2.2 칩은 pill-muted — ${pc}`);
  await F.goSettings(page);
  const sumA = await F.cardSummary(page, 'enroll-auto');
  ok(sumA === T.sumLocal, `§2.2 [자동 등록] 카드 요약 "${T.sumLocal}" — ${JSON.stringify(sumA)}`);
  const autoTitle = await page.locator('.fold-head[data-card="enroll-auto"] .section-title').innerText().catch(() => '');
  ok(!autoTitle.includes('등록 필요'), `§2.2 local에서는 카드 제목 배지 "⚠️ 등록 필요"가 없다 — ${JSON.stringify(autoTitle)}`);
  await F.openCard(page, 'enroll-auto');
  const card = await autoCardText(page);
  ok(card.includes('지금은 우리 가게를 등록하지 않고 이 기기에서만 장부를 써요.'), '§3.5 local 카드 본문');
  const rf = page.locator('[data-a="relay-find-store"]');
  ok((await rf.count()) === 1 && (await rf.innerText()).includes(T.btnReg) && !((await rf.getAttribute('class')) || '').includes('btn-primary'), `§3.5 local 카드의 [${T.btnReg}](relay-find-store, 진한 버튼 아님)`);
  const g = await guardInfo(page);
  ok(!g.box.includes('서버 자동 백업') && (await page.locator('.guard-unreg').count()) === 0, `§2.4-8·9 local 장부 지키기: 서버 줄·등록 권유 줄 없음 — ${JSON.stringify(g.box.slice(0, 140))}`);
  ok(g.card.includes(T.guardLocalNote), `§2.4-7 local guard-note "${T.guardLocalNote}"`);
  ok(/이 기기에서만 쓰는 가게/.test(g.sum) || /⚠/.test(g.sum), `§2.4-10 접힌 요약 "내 보관 … · 이 기기에서만 쓰는 가게"(경고면 제목) — ${JSON.stringify(g.sum)}`);
  ok(d.api.length === i0, `(a) 설정을 끝내고 다시 열기·설정 화면까지 서버 호출 0 — ${d.apiSince(i0).map(e => e.path).join(', ')}`);
  okNow(d.errors.length === 0 && d.dialogs.filter(x => x.type !== 'confirm').length === 0, '(a) 페이지 예외·alert/prompt 0' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

// ══ (b) 등록 갈래 = beta.65와 같은 저장·같은 요청 순서 ══
await R.scenario('b', async () => {
  let baseHtml = '';
  try { baseHtml = F.baselineHtml(); } catch (e) { okNow(false, '비교 기준 앱을 꺼내지 못함(git show live-beta65:index.html) — ' + String(e.message).slice(0, 100)); return; }
  const B = await F.startStatic(baseHtml);
  async function run(name, b) {
    const d = await dev(name, { base: b });
    await F.pickStoreBySearch(d.page, b, F.SHOP, 0);
    const i0 = d.api.length;
    await F.finishRegBranch(d.page); await F.dismissGuide(d.page); await F.sleep(3000);
    const seq = d.apiSince(i0).map(e => e.method + ' ' + e.path);
    const meta = (await F.readDb(d.page)).meta;
    await d.ctx.close();
    return { seq, meta };
  }
  const old = await run('b-beta65', B.base);
  const cur = await run('b-now', base);
  B.srv.close();
  const posts = s => s.filter(x => x.startsWith('POST'));
  const gets = s => [...new Set(s.filter(x => x.startsWith('GET')))].sort();
  okNow(JSON.stringify(posts(cur.seq)) === JSON.stringify(posts(old.seq)), `(b) POST 요청 순서가 beta.65와 같다 — 지금 ${JSON.stringify(posts(cur.seq))} / beta.65 ${JSON.stringify(posts(old.seq))}`);
  okNow(JSON.stringify(gets(cur.seq)) === JSON.stringify(gets(old.seq)), `(b) GET 경로 종류가 beta.65와 같다 — 지금 ${JSON.stringify(gets(cur.seq))} / beta.65 ${JSON.stringify(gets(old.seq))}`);
  const NEW_KEYS = ['termsAgreedVer', 'termsLaterVer', 'backupNag', 'serverEnded'];
  const kOld = Object.keys(old.meta).sort(), kCur = Object.keys(cur.meta).filter(k => !NEW_KEYS.includes(k)).sort();
  okNow(JSON.stringify(kOld) === JSON.stringify(kCur), `(b) 저장 meta 키가 beta.65와 같다(새 키 ${NEW_KEYS.join('·')} 제외) — 더함 ${JSON.stringify(kCur.filter(k => !kOld.includes(k)))} / 뺌 ${JSON.stringify(kOld.filter(k => !kCur.includes(k)))}`);
  const SAME = ['setupComplete', 'shopName', 'shopAddr', 'shopTel', 'orgName', 'departments', 'restaurantId', 'relayStoreName', 'storeAddr', 'storeRegisterPending', 'storeRegisterBlocked', 'welcomeSeen', 'relayServer', 'autoCloudBackup'];
  const diffV = SAME.filter(k => JSON.stringify(old.meta[k]) !== JSON.stringify(cur.meta[k]));
  okNow(diffV.length === 0, `(b) 정해진 값(가게·부서·등록 상태)이 beta.65와 같다 — 다름 ${diffV.map(k => `${k}:${JSON.stringify(old.meta[k])}→${JSON.stringify(cur.meta[k])}`).join(', ')}`);
  // I2(§12-5 e): inboxCountCache는 숫자 → {n, at}로 모양이 넓어졌다(계약 — 새 키 아님). 건수만 같은지 본다.
  const icN = v => (v && typeof v === 'object') ? v.n : v;
  const typeDiff = kOld.filter(k => !SAME.includes(k) && (k === 'inboxCountCache' ? typeof icN(old.meta[k]) !== typeof icN(cur.meta[k]) : typeof old.meta[k] !== typeof cur.meta[k]));
  okNow(typeDiff.length === 0, `(b) 나머지(시각·열쇠) 값의 형태가 beta.65와 같다 — 다름 ${typeDiff.join(', ')}`);
  ok(cur.meta.termsAgreedVer === F.TERMS_VER, `(b) 등록 갈래도 termsAgreedVer:${F.TERMS_VER}를 함께 저장 — ${JSON.stringify(cur.meta.termsAgreedVer)}`);
});

// ══ (c) 직접 입력 × 두 갈래 ══
await R.scenario('c', async () => {
  // c-1: 직접 입력 → 확인 화면 C-2
  const d = await dev('c-local');
  await F.pickStoreManual(d.page, base, '직접식당', MANUAL_ADDR);
  const conf = (await d.page.locator('.setup').innerText()).replace(/\s+/g, ' ');
  const b1t = (await d.page.locator('.mode-choice [data-a="setup-next"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
  ok(b1t.includes(T.btnReg) && b1t.includes(T.manualSub) && !b1t.includes(T.btnRegSub), `§3.1·§12-10 C-2 버튼 1 아래 줄이 직접 입력용 문장(등록을 마무리하겠다는 약속 없음) — ${JSON.stringify(b1t)}`);
  ok(!/와이파이가 될 때|등록을 마무리해요/.test(conf), '§12-10 C-2에 "와이파이가 될 때 … 등록을 마무리해요" 약속이 없다');
  ok(!conf.includes(T.oldManualBox), '§3.1 C-2 예전 노란 안내 상자("직접 입력한 가게는 공공기관 담당자(서무)가 찾을 수 있게…")를 지웠다');
  ok((await d.page.locator('.mode-choice [data-a="setup-local"]').count()) === 1, '§3.1 C-2에도 [등록 없이 이 기기에서만 쓰기]');
  const i0 = d.api.length;
  await goLocal(d, 'c-1');
  const gm = await F.appText(d.page);
  ok(gm.includes(T.localDoneManualLine) && !gm.includes(T.localDoneLine), `(I4 — I3 남은 위험) 직접 입력 가게의 완료 화면은 "…등록하면 돼요"(이룰 수 없을 수 있는 약속) 대신 사실만 말한다 — ${JSON.stringify(gm.slice(0, 260))}`);
  await F.dismissGuide(d.page); await F.sleep(1000);
  const m = (await F.readDb(d.page)).meta;
  ok(m.storeRegisterPending === false && m.termsAgreedVer === F.TERMS_VER, `(c) 직접 입력 + 등록 없이: storeRegisterPending:false·termsAgreedVer — ${JSON.stringify({ p: m.storeRegisterPending, v: m.termsAgreedVer })}`);
  okNow(d.apiSince(i0).length === 0, `(c) 직접 입력 + 등록 없이: 서버 호출 0 — ${d.apiSince(i0).map(e => e.path).join(',')}`);
  await F.goHome(d.page);
  ok(serverPills(await F.pillTxt(d.page)).includes(T.pillLocal), `(c) 칩 "${T.pillLocal}"`);
  await d.ctx.close();
  // c-2: 직접 입력 → 등록 갈래 = pending(지금 동작 그대로)
  const e = await dev('c-reg');
  await F.pickStoreManual(e.page, base, '직접식당', MANUAL_ADDR);
  await F.finishRegBranch(e.page, { skipContact: true }); await F.dismissGuide(e.page); await F.sleep(800);
  const m2 = (await F.readDb(e.page)).meta;
  okNow(m2.storeRegisterPending === true && !m2.restaurantId, `(c) 직접 입력 + 등록 갈래: 등록 대기(pending) — ${JSON.stringify({ p: m2.storeRegisterPending })}`);
  ok(m2.termsAgreedVer === F.TERMS_VER, '(c) 직접 입력 + 등록 갈래도 termsAgreedVer 저장');
  await F.goHome(e.page);
  okNow(serverPills(await F.pillTxt(e.page)).includes(T.pillPending), `(c) 칩 "${T.pillPending}"(그대로)`);
  const nb = e.page.locator('[data-a="store-register-never"]');
  ok((await nb.count()) === 1 && (await nb.innerText()).trim() === T.neverBtn, `§3.6 등록 배너 글씨 "${T.neverBtn}" — ${JSON.stringify(await nb.innerText().catch(() => ''))}`);
  await e.ctx.close();
});

// ══ (d) 다른 기기에 이미 등록된 가게 + '등록 없이' 글씨 ══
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
  ok((await lk.count()) === 1 && lkt === T.takenLocal, `§3.1 C-3 아래 글씨 "${T.takenLocal}"(setup-local) — ${JSON.stringify(lkt)}`);
  const i0 = d.api.length;
  if (await lk.count()) {
    await F.finishLocalBranch(d.page); await F.dismissGuide(d.page); await F.sleep(800);
    const m = (await F.readDb(d.page)).meta;
    ok(m.storeRegisterPending === false && !m.restaurantId && !m.storeRegisterBlocked, `(d) 이미 등록된 가게 + 등록 없이: local, 막힘 표지 없음 — ${JSON.stringify({ p: m.storeRegisterPending, b: m.storeRegisterBlocked })}`);
    ok(d.apiSince(i0).filter(e => e.path === '/api/register-key').length === 0, '(d) register-key를 보내지 않는다');
  }
  await d.ctx.close();
});

// ══ (e) 서버 기능 종료 상태의 확인 화면 C-4 ══
await R.scenario('e', async () => {
  const end = F.kstDate(NOW - F.DAY);
  const d = await dev('e', { init: `window.__serverEnd={notice:'',end:'${end}'};` });
  await F.toStoreSearch(d.page, base);
  await d.page.fill('#setupStoreName', F.SHOP);
  await d.page.click('[data-a="setup-store-search"]'); await F.sleep(600);
  const old = d.page.locator('#dongBlock-setup [data-a="idx-old"]');
  if (await old.count()) { await old.first().click(); await F.sleep(1200); }
  const t = await F.appText(d.page);
  ok(t.includes(T.endedSearch), `§3.9 종료 뒤 이름만으로 찾기 → "${T.endedSearch}" — ${JSON.stringify(t.slice(0, 200))}`);
  ok(d.api.length === 0, `(e) 종료 상태 처음 설정: 서버 호출 0 — ${d.api.map(e => e.path).join(',')}`);
  await F.pickStoreManual(d.page, base, '종료식당', MANUAL_ADDR);
  const conf = (await d.page.locator('.setup').innerText()).replace(/\s+/g, ' ');
  ok(!conf.includes(T.q) && (await d.page.locator('.mode-choice [data-a="setup-next"], .setup [data-a="setup-next"]').count()) === 0, '§3.1 C-4 질문·[등록하고 쓰기] 없음');
  ok(conf.includes(T.endedLine), `§3.1 C-4 줄 "${T.endedLine}"`);
  const prim = d.page.locator('.setup .btn-primary');
  ok((await prim.count()) === 1 && (await prim.getAttribute('data-a')) === 'setup-local' && (await prim.innerText()).trim() === T.endedPrimary, `§3.1 C-4 진한 버튼 [${T.endedPrimary}](setup-local) 하나`);
  okNow((await d.page.locator('[data-a="setup-store-again"]').count()) === 1, '§3.1 C-4 글씨 [다른 가게 다시 고르기]');
  if ((await prim.count()) === 1) {
    await F.finishLocalBranch(d.page); await F.sleep(600);
    const g = await F.appText(d.page);
    ok(g.includes(T.localDoneTitle) && !g.includes(T.localDoneLine), '§3.4 ended 완료 화면: "완료 — 이 기기에서만 쓰는 가게예요", 등록 글씨 없음');
  }
  ok(d.api.length === 0, '(e) 끝까지 서버 호출 0');
  await d.ctx.close();
});

// ══ (f) 설정에서 바꾸기 ══
const NOWFX = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: NOW - 3 * F.DAY });
await R.scenario('f-stop', async () => {
  const relay = newRelay(NOWFX.relayState); relay.st.inboxCount = 2;
  const d = await dev('f-stop', { relay, storageState: NOWFX.state });
  await d.page.goto(base + "?e2e=1"); await F.unlock(d.page); await F.sleep(1500);
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  const card = await autoCardText(d.page);
  ok(card.includes('명단 받기는 서버를 거쳐요. 서버 기능이 멈추면 명단은 담당자에게 엑셀(CSV) 파일로 받아'), '§3.5 on 카드에 "명단 받기는 서버를 거쳐요…" 줄');
  ok(card.includes('이 기기에서만 쓰는 가게로 바뀌어요'), '§3.5 [자동 등록 중단] 아래 줄에 "… 이 기기에서만 쓰는 가게로 바뀌어요"');
  const c0 = d.dialogs.length;
  await d.page.locator('[data-a="relay-stop"]').click();
  const got = await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
  ok(d.dialogs.slice(c0).filter(x => x.type === 'confirm').length === 0, `§3.7 [자동 등록 중단]은 window.confirm을 쓰지 않는다 — ${d.dialogs.slice(c0).map(x => x.type).join(',')}`);
  ok(got && (await F.choiceTitle(d.page)) === T.stopTitle, `§3.7 앱 안 창 제목 "${T.stopTitle}" — ${JSON.stringify(await F.choiceTitle(d.page))}`);
  const ct = await F.choiceText(d.page);
  ok(ct.includes(T.stopLine1) && ct.includes(T.stopLine2) && ct.includes(T.stopLineMove), '§3.7 줄: 장부 그대로 · 30일 뒤 지워짐 · 새 기기로 옮겼으면 누르지 마세요');
  ok(/아직 받지 않은 명단 2건은 받을 수 없게 돼요/.test(ct), `§3.7 대기 명단이 있으면 "아직 받지 않은 명단 2건은 받을 수 없게 돼요." — ${JSON.stringify(ct.slice(0, 200))}`);
  const prim = await d.page.locator('.choice-modal .btn-primary').innerText().catch(() => '');
  ok(prim.trim() === '취소', `§3.7 진한 버튼은 [취소](위험 쪽 기본은 취소) — ${JSON.stringify(prim)}`);
  if (got) {
    const i0 = d.relay.st.log.length;
    const did = await F.pickText(d.page, '등록 풀기');
    await F.sleep(2500);
    const m = (await F.readDb(d.page)).meta;
    ok(did && d.relay.st.log.slice(i0).some(e => e.path === '/api/deregister' && e.status === 200), '§3.7 [등록 풀기] → 서버 해제(deregister 200)');
    ok(m.storeRegisterPending === false && !m.restaurantId, `§3.7 해제 뒤 상태 local — ${JSON.stringify({ p: m.storeRegisterPending, rid: m.restaurantId })}`);
    await F.goHome(d.page);
    ok(serverPills(await F.pillTxt(d.page)).includes(T.pillLocal), `§3.7 해제 뒤 홈 칩 "${T.pillLocal}"`);
  }
  await d.ctx.close();
});
await R.scenario('f-gone', async () => {
  const relay = newRelay(NOWFX.relayState);
  relay.st.reg.get(F.RID).deregAt = Date.now();   // 다른 기기가 서버 등록을 풀었다
  const d = await dev('f-gone', { relay, storageState: NOWFX.state });
  await d.page.goto(base + "?e2e=1"); await F.unlock(d.page); await F.sleep(2500);
  await F.goHome(d.page);
  okNow((await d.page.locator('.server-reg-gone').count()) >= 1, '준비: 서버가 "없음"이라 답해 "가게 등록이 해제되어 있어요" 배너');
  const gl = d.page.locator('[data-a="relay-go-local"]');
  ok((await gl.count()) >= 1 && (await gl.first().innerText()).includes('등록 없이 이 기기에서만 쓸게요'), '§2.2·§3.5 gone 배너·카드에 글씨 [등록 없이 이 기기에서만 쓸게요](relay-go-local)');
  if (await gl.count()) {
    const pub0 = (await F.readDb(d.page)).meta.pubKey;
    const i0 = d.relay.st.log.length;
    await gl.first().click();
    await d.page.waitForSelector('.choice-modal', { timeout: 5000 }).catch(() => {});
    ok((await F.choiceTitle(d.page)) === T.goneTitle, `§3.7 gone → local 창 제목 "${T.goneTitle}"`);
    await F.pickText(d.page, '이 기기에서만 쓰기'); await F.sleep(800);
    const m = (await F.readDb(d.page)).meta;
    ok(!m.restaurantId && !m.relayStoreName && !m.storeAddr && !m.relayRegisteredAt && m.storeRegisterPending === false && m.pubKey === pub0, `§3.7 gone → local: 등록 표시만 지움(열쇠 그대로) — ${JSON.stringify({ rid: m.restaurantId, p: m.storeRegisterPending, key: m.pubKey === pub0 })}`);
    ok(d.relay.st.log.slice(i0).length === 0, '§3.7 gone → local은 서버 호출 없이');
    await F.goHome(d.page);
    ok(serverPills(await F.pillTxt(d.page)).includes(T.pillLocal) && (await d.page.locator('.server-reg-gone').count()) === 0, '§3.7 바꾼 뒤 칩 local, 해제 배너 없음');
  }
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
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  const bl = d.page.locator('[data-a="blocked-go-local"]');
  ok((await bl.count()) === 1, '§3.5 blocked 카드에 글씨 [등록 없이 이 기기에서만 쓸게요](blocked-go-local)');
  if (await bl.count()) {
    await bl.click(); await F.sleep(600);
    const m = (await F.readDb(d.page)).meta;
    ok(m.storeRegisterPending === false && !m.storeRegisterBlocked, '§3.7 blocked → local: storeRegisterPending:false·막힘 표지 비움(확인창 없이)');
    ok((await F.waitToast(d.page, /이 기기에서만 쓰는 가게로 정했어요/)).includes(T.neverToast), `§3.6 토스트 "${T.neverToast}"`);
  }
  await d.ctx.close();
});
await R.scenario('f-pending', async () => {
  const d = await dev('f-pending');
  await F.pickStoreManual(d.page, base, '대기식당', MANUAL_ADDR);
  await F.finishRegBranch(d.page, { skipContact: true }); await F.dismissGuide(d.page); await F.sleep(600);
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  const nv = d.page.locator('.fold-head[data-card="enroll-auto"]').locator('xpath=..').locator('[data-a="store-register-never"]');
  ok((await nv.count()) === 1 && (await nv.innerText()).includes('등록 없이 이 기기에서만 쓸게요'), '§3.5 pending 카드에도 글씨 [등록 없이 이 기기에서만 쓸게요](store-register-never)');
  await F.goHome(d.page);
  const hb = d.page.locator('.banner [data-a="store-register-never"]');
  if (await hb.count()) {
    await hb.click(); await F.sleep(500);
    const t = await F.waitToast(d.page, /정했어요|등록할 수 있어요/);
    ok(t.includes(T.neverToast), `§3.6 누른 뒤 토스트 "${T.neverToast}" — ${JSON.stringify(t)}`);
    const m = (await F.readDb(d.page)).meta;
    okNow(m.storeRegisterPending === false, '§3.7 pending → local: storeRegisterPending:false(확인창 없이)');
    ok(serverPills(await F.pillTxt(d.page)).includes(T.pillLocal), `§3.7 pending → local 뒤 칩 "${T.pillLocal}"`);
  } else okNow(false, '준비: 홈 등록 배너의 store-register-never가 있어야 함');
  await d.ctx.close();
});
await R.scenario('f-toReg', async () => {
  const d = await dev('f-toReg');
  await F.pickStoreBySearch(d.page, base, F.SHOP, 0);
  await goLocal(d, 'f-toReg'); await F.dismissGuide(d.page);
  await F.goSettings(d.page); await F.openCard(d.page, 'enroll-auto');
  const rf = d.page.locator('[data-a="relay-find-store"]');
  okNow((await rf.count()) === 1, '준비: local 카드에 relay-find-store');
  await rf.click(); await d.page.waitForSelector('#storeName');
  const nm = await d.page.locator('#storeName').inputValue(), rg = await d.page.locator('#storeRegion').inputValue().catch(() => '');
  ok(nm === F.SHOP, `§3.7 local → 등록: 가게 찾기 창의 가게 이름 칸 = shopName — ${JSON.stringify(nm)}`);
  ok(/광진구\s*구의동/.test(rg), `§3.7 local → 등록: 지역 칸 = shopAddr에서 뽑은 "구·군 + 동" — ${JSON.stringify(rg)}`);
  await d.page.fill('#storeRegion', ''); await d.page.fill('#storeName', F.SHOP);
  await F.searchNameOnly(d.page, 'modal');
  await d.page.waitForSelector(`[data-a="relay-pick-store"][data-id="${F.RID}"]`, { timeout: 10000 });
  await d.page.click(`[data-a="relay-pick-store"][data-id="${F.RID}"]`);
  const t = await F.waitToast(d.page, /등록했어요/, 10000);
  ok(t.includes(T.regToast), `§3.7 등록 성공 토스트 "${T.regToast}…" — ${JSON.stringify(t)}`);
  const m = (await F.readDb(d.page)).meta;
  okNow(m.restaurantId === F.RID, '§3.7 local → 등록: 가게 번호 저장');
  await d.ctx.close();
});

// ══ (g) 백업 알림(R2·R3) ══
await R.scenario('g-first', async () => {
  const T0 = NOW;
  const d = await dev('g', { clockAt: T0 });
  const { page } = d;
  await F.pickStoreBySearch(page, base, F.SHOP, 1);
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
  await F.pickStoreBySearch(page, base, F.SHOP, 1);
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
  await F.pickStoreBySearch(d.page, base, F.SHOP, 1);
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

// ══ (i) 폰 세로·태블릿 가로에서 두 갈래·[완료]가 첫 화면 안 ══
for (const vp of [{ width: 360, height: 640 }, { width: 1024, height: 768 }]) {
  await R.scenario(`i-${vp.width}`, async () => {
    const d = await dev(`i-${vp.width}`, { viewport: vp });
    await F.pickStoreBySearch(d.page, base, F.SHOP, 1);
    await d.page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(200);
    const r = await d.page.evaluate(() => { const b = s => { const e = document.querySelector(s); if (!e) return null; const x = e.getBoundingClientRect(); return { top: x.top, bottom: x.bottom, left: x.left, right: x.right }; }; return { ih: innerHeight, iw: innerWidth, sw: document.documentElement.scrollWidth, b1: b('.mode-choice [data-a="setup-next"]'), b2: b('.mode-choice [data-a="setup-local"]') }; });
    const inside = b => !!b && b.top >= 0 && b.bottom <= r.ih && b.left >= 0 && b.right <= r.iw;
    ok(inside(r.b1) && inside(r.b2), `§3.11 ${vp.width}×${vp.height}: 두 갈래 버튼의 아래 끝이 첫 화면 안 — ${JSON.stringify({ b1: r.b1, b2: r.b2, ih: r.ih })}`);
    okNow(r.sw <= r.iw, `§3.11 ${vp.width}: 가로 넘침 없음`);
    if (vp.width >= 1024 && r.b1 && r.b2) ok(Math.abs(r.b1.top - r.b2.top) < 4, '§3.11 가로 1024 이상에서는 두 갈래가 나란히');
    if (vp.width < 1024 && r.b1 && r.b2) ok(r.b2.top >= r.b1.bottom - 1, '§3.11 폰에서는 위아래로 쌓는다');
    if (await d.page.locator('[data-a="setup-local"]').count()) {
      await d.page.locator('[data-a="setup-local"]').first().click();
      await d.page.waitForSelector('[data-a="setup-local-complete"]', { timeout: 5000 }).catch(() => {});
      const txt = await F.appText(d.page);
      ok(txt.includes('마지막 단계') && txt.includes('약관 동의') && txt.includes(T.localFinalBody) && txt.includes(T.localFinalWarn), '§3.2 마지막 화면: "마지막 단계"·"약관 동의"·본문·경고 상자');
      ok(!/인터넷을 전혀 쓰지 않아요|서버와 아무 연락도 하지 않아요|운영자는 우리 가게가 쓰는지 몰라요/.test(txt), '§3.2 쓰지 말 문장이 없다');
      ok((await d.page.locator('.setup [data-a="setup-contact-skip"], #setupContactEmail').count()) === 0, '§3.2 마지막 화면에 연락처 칸 없음');
      await d.page.evaluate(() => window.scrollTo(0, 0)); await F.sleep(150);
      const c = await d.page.evaluate(() => { const e = document.querySelector('[data-a="setup-local-complete"]'); if (!e) return null; const x = e.getBoundingClientRect(); return { bottom: x.bottom, ih: innerHeight }; });
      ok(!!c && c.bottom <= c.ih, `§3.11 ${vp.width}: '등록 없이' 마지막 화면의 [완료]가 첫 화면 안 — ${JSON.stringify(c)}`);
    } else ok(false, `§3.11 ${vp.width}: '등록 없이' 마지막 화면을 열 수 없다(setup-local 없음)`);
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
