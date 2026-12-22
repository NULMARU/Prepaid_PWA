// 실행: node harness/settings.e2e.mjs      (부분: ONLY=local,on  · 앱 사본: APP_HTML=<index.html>  · 비교 기준: BASELINE_TAG=live-beta68 또는 BASELINE_HTML=<경로>)
// LF-3(L3, 2026-12-22 — 계약서 .claude/reviews/local-first-2026-12/LF-contract.md §5·§6) — 설정 화면 네 묶음과 새 용어를 고정하는 검사:
//   local   : 상태 줄·묶음 머리글 네 개와 순서·카드 제목·카드 순서·카드별 진한 버튼 수·머리글:카드 제목 = 100:85·[백업 파일로 되찾기]가 창 없이 곧장 파일 고르기(여러 파일)
//             · 담당자 파일·QR 자리(🔒 한 줄뿐)·[서버 백업] 카드·가게 연락처 카드가 없다·mode-switch를 강제로 불러도 아무 일 없음
//   on      : [서버 백업] 카드(끄기/켜기·지우기·되찾기, 진한 버튼 없음)·담당자 파일·QR이 [공공기관 명단 받기]로 옮겨 옴·[새 명단 확인하기]·가게 연락처가 ③에 있다
//             · 상태 줄 "새 명단 ○건 + [확인하기]" · [서버 백업에서 되찾기]가 옛 [되찾기] > [서버에서 되찾기]와 같은 요청을 보낸다(옛 앱과 나란히)
//   terms·gone : 서버 백업 카드는 보이되 terms에는 되찾기 버튼 대신 한 줄 / blocked : 보관 칸 후보가 있을 때만 카드(설명 + [서버 백업에서 되찾기]만)
//   pending·ended : 카드·연락처 없음, ended는 ③ 묶음 설명이 종료 안내 한 문장
// 새 단언은 수정 전 앱(APP_HTML=801b8ce의 index.html)에서 실패해야 한다 — 실패 건수는 보고서에 적는다.
import { chromium } from 'playwright';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';
import { lf3Map } from './lib/lf3-terms.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('settings.e2e — 설정 네 묶음·서버 백업 카드·용어(L3)');
const { ok } = R;
const browser = await chromium.launch();
const NOW = Date.now();
const relays = [], devices = [];
const newRelay = st => { const r = makeRelay({ rows: F.ROWS }); if (st) r.importState(st); relays.push(r); return r; };
async function dev(name, opts = {}) {
  const relay = opts.relay || newRelay(); const d = await F.newDevice(browser, opts.base || base, name, { relay, ...opts }); d.relay = relay; devices.push(d); return d;
}
const GROUPS = ['손님과 선금', '백업 파일', '공공기관 명단 받기 · 서버 백업 (선택)', '가게 기본설정'];
const DESC3 = { local: '켜지 않으면 장부는 이 기기 밖으로 나가지 않아요.', other: '공공기관이 보낸 명단을 받고, 장부를 서버에도 암호화해 보관해요.' };
const ENDED_SENTENCE = '서버 기능이 끝났어요 — 장부는 이 기기에서 그대로 써요';
// 설정 화면의 구조 — 위에서 아래로 묶음 머리글·카드(data-card)·상태 줄의 순서와 글자
async function layout(page) {
  return page.evaluate(() => {
    const app = document.querySelector('#app'); const items = [];
    const walk = el => {
      for (const c of el.children) {
        if (c.matches('.card.mode-row')) items.push({ t: 'row', text: c.innerText.replace(/\s+/g, ' ').trim() });
        else if (c.matches('.setting-group-head')) items.push({ t: 'head', title: c.querySelector('.section-title').innerText.trim(), desc: c.querySelector('.section-kicker').innerText.trim(), fs: parseFloat(getComputedStyle(c.querySelector('.section-title')).fontSize) });
        else if (c.matches('.settings-card') && c.querySelector('.fold-head[data-card]')) { const h = c.querySelector('.fold-head'); items.push({ t: 'card', key: h.dataset.card, title: h.querySelector('.section-title').innerText.trim(), sum: h.querySelector('.section-kicker').innerText.replace(/\s+/g, ' ').trim(), fs: parseFloat(getComputedStyle(h.querySelector('.section-title')).fontSize), open: h.getAttribute('aria-expanded') === 'true' }); }
        else walk(c);
      }
    };
    walk(app); return items;
  });
}
const keysOf = L => L.filter(x => x.t === 'card').map(x => x.key);
const headsOf = L => L.filter(x => x.t === 'head');
const before = (L, a, b) => { const ia = L.findIndex(x => (x.key || x.title) === a), ib = L.findIndex(x => (x.key || x.title) === b); return ia >= 0 && ib >= 0 && ia < ib; };
async function openAll(page) {
  await F.goSettings(page);
  for (let i = 0; i < 3; i++) for (const k of await page.evaluate(() => [...document.querySelectorAll('.fold-head[data-card]')].filter(h => h.getAttribute('aria-expanded') === 'false').map(h => h.dataset.card))) { await F.openCard(page, k); }
}
const cardEl = (page, key) => page.locator(`.fold-head[data-card="${key}"]`).locator('xpath=..');
const prims = async (page, key) => cardEl(page, key).locator('.btn-primary').evaluateAll(a => a.map(b => b.dataset.a || b.id || b.innerText.trim()));
const cardText = (page, key) => cardEl(page, key).innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
async function forceAction(page, a) { await page.evaluate(x => { const b = document.createElement('button'); b.dataset.a = x; b.style.cssText = 'position:fixed;left:0;top:0'; document.querySelector('#app').appendChild(b); b.click(); setTimeout(() => b.remove(), 50); }, a); }
const snapDb = async page => JSON.stringify(await F.readDb(page));
// 등록 가게 하나 — 기기에서 시작 → 켜기 → 약관·백업 시드. inbox: 서버에 대기 중인 새 명단 수.
async function onDevice(name, { inbox = 0, relayState = null, backup = false } = {}) {
  const relay = newRelay(relayState); relay.st.inboxCount = inbox;
  const d = await dev(name, { relay, clockAt: NOW - 2 * F.DAY });
  await F.setupThenEnable(d.page, base, {});
  await F.dismissGuide(d.page);
  await F.putMeta(d.page, F.v1Seed()); await F.reloadUnlock(d.page);
  if (backup) { await F.addEmployee(d.page); await F.backupNowFile(d, F.PW); }
  return d;
}

// ══ local ══
await R.scenario('local', async () => {
  const d = await dev('local', { relay: newRelay() }); const { page } = d;
  await F.finishLocalByName(page, base, F.SHOP); await F.dismissGuide(page);
  await F.putMeta(page, F.v1Seed()); await F.reloadUnlock(page);
  await openAll(page);
  const L = await layout(page);
  ok(L[0] && L[0].t === 'row' && L[0].text === '이 기기에서만 쓰는 중 장부는 이 기기 한 대에만 있어요. 다른 기기와 함께 쓸 수 없어요.', `§5-0 local 상태 줄 "이 기기에서만 쓰는 중 / 장부는 이 기기 한 대에만…" — ${JSON.stringify(L[0])}`);
  ok(headsOf(L).map(h => h.title).join('|') === GROUPS.join('|'), `§5 묶음 머리글 네 개와 순서 — ${JSON.stringify(headsOf(L).map(h => h.title))}`);
  const hd = headsOf(L); ok(hd[0].desc === '손님과 선금을 장부에 올리고 고쳐요' && hd[1].desc === '장부를 파일로 남기고, 그 파일로 되찾아요' && hd[2].desc === DESC3.local, `§5 묶음 설명(③은 local 문장) — ${JSON.stringify(hd.map(h => h.desc))}`);
  const keys = keysOf(L);
  ok(keys.join('|').startsWith('enroll-manual|employees|depts|ledger|enroll-auto|basic|pin') && keys[keys.length - 1] === 'info' && !keys.includes('cloud') && !keys.includes('contact'), `§5 카드 순서 손님 등록 → 손님 목록 → 부서 목록 → 백업 파일 → 공공기관 명단 받기 → 기본설정 → 비밀번호 → … → 앱 정보, [서버 백업]·[가게 연락처] 없음 — ${JSON.stringify(keys)}`);
  ok(before(L, '손님과 선금', 'enroll-manual') && before(L, 'depts', '백업 파일') && before(L, 'ledger', '공공기관 명단 받기 · 서버 백업 (선택)') && before(L, '공공기관 명단 받기 · 서버 백업 (선택)', 'enroll-auto') && before(L, 'enroll-auto', '가게 기본설정') && before(L, '가게 기본설정', 'basic'), '§5 머리글이 자기 카드 바로 위(손님 등록 / 백업 파일 카드 / 공공기관 명단 받기 카드 / 가게 정보)에 선다');
  const T = k => (L.find(x => x.key === k) || {}).title;
  ok(T('enroll-manual') === '손님 등록' && T('employees') === '손님 목록 관리' && T('depts') === '부서 목록 관리' && T('ledger') === '백업 파일 만들기 · 되찾기' && T('enroll-auto') === '공공기관 명단 받기', `§6 카드 제목 — ${JSON.stringify(L.filter(x => x.t === 'card').map(x => x.title))}`);
  const ratios = L.filter(x => x.t === 'card' && ['enroll-manual', 'ledger', 'enroll-auto', 'basic'].includes(x.key)).map(x => x.fs / hd[0].fs);
  ok(hd.every(h => h.fs === hd[0].fs) && ratios.every(r => Math.abs(r - 0.85) < 0.02), `§5 카드 제목 = 머리글의 85%(머리글 ${hd[0].fs}px) — ${JSON.stringify(ratios.map(r => +r.toFixed(3)))}`);
  // 카드별 진한 버튼
  ok(JSON.stringify(await prims(page, 'ledger')) === '["backup-now"]', `§5 [백업 파일 만들기]는 백업 카드의 진한 버튼 하나 — ${JSON.stringify(await prims(page, 'ledger'))}`);
  ok(JSON.stringify(await prims(page, 'enroll-auto')) === '["enable-start"]', `§5 local 카드의 진한 버튼은 [공공기관 명단 받기 켜기] 하나 — ${JSON.stringify(await prims(page, 'enroll-auto'))}`);
  const led = await cardText(page, 'ledger');
  ok(led.includes('백업 파일 만들기') && led.includes('백업 파일로 되찾기') && led.includes('백업 암호') && led.includes('장부 검사') && !/서버 백업 (끄기|켜기|지우기)|서버 자동 백업|가게를 등록하면 서버에도|장부 지키기|지금 백업하기|내 보관/.test(led), `§5 백업 카드 글자 — 서버 스위치·지우기·"가게를 등록하면 서버에도…"·옛 낱말이 없다 — ${JSON.stringify(led.slice(0, 400))}`);
  ok((await page.locator('.fold-head[data-card="ledger"]').locator('xpath=..').locator('[data-a="guard-restore"]').innerText()).trim() === '백업 파일로 되찾기' && (await page.locator('[data-a="guard-restore"]').count()) === 1, '§6 [되찾기] → [백업 파일로 되찾기](guard-restore) 하나');
  // [백업 파일로 되찾기] → 창 없이 곧장 파일 고르기(여러 파일)
  const c0 = d.dialogs.length;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 6000 }).catch(() => null), page.locator('[data-a="guard-restore"]').click()]);
  ok(!!chooser && chooser.isMultiple() === true && (await page.locator('.choice-modal').count()) === 0 && d.dialogs.length === c0, `§5 [백업 파일로 되찾기] → "어디에서 되찾을까요?" 창 없이 곧장 파일 고르기(여러 파일 허용) — chooser ${!!chooser} multiple ${chooser && chooser.isMultiple()}`);
  // 담당자 파일·QR — 손님 등록에는 없고, 공공기관 명단 받기 카드에 🔒 한 줄뿐
  const man = await cardText(page, 'enroll-manual'), auto = await cardText(page, 'enroll-auto');
  ok(!man.includes('공공기관 담당자에게 전달받기') && (await cardEl(page, 'enroll-manual').locator('[data-a="direct-transfer-open"], [data-a="qr-scan-open"]').count()) === 0, '§5 [손님 등록]에는 "공공기관 담당자에게 전달받기"(파일·QR)가 없다');
  ok(auto.includes('공공기관 담당자에게 전달받기') && auto.includes('🔒 담당자가 보낸 파일은 우리 가게 번호로 잠겨 있어요 — 가게를 등록하면 열 수 있어요') && (await cardEl(page, 'enroll-auto').locator('[data-a="direct-transfer-open"], [data-a="qr-scan-open"], [data-a="go-register-store"]').count()) === 0, '§5 local: 담당자 파일·QR 자리는 🔒 한 줄뿐(버튼 없음 — 카드의 켜기 버튼 하나로 충분)');
  ok(man.includes('엑셀 명단(CSV) 불러오기') && man.includes('한 명씩 등록') && man.includes('빠른 등록'), '§5 [손님 등록] 안: 엑셀 명단(CSV)·한 명씩·빠른 등록');
  ok((await page.locator('.fold-head[data-card="contact"]').count()) === 0, '§5 local에는 [가게 연락처] 카드가 없다(켜는 절차 3/3이 받는다)');
  // mode-switch를 강제로 불러도 아무 일 없음
  const db0 = await snapDb(page), i0 = d.api.length, dl0 = d.dialogs.length;
  await forceAction(page, 'mode-switch'); await F.sleep(500);
  ok((await page.locator('.mode-row [data-a="mode-switch"]').count()) === 0 && (await page.locator('.choice-modal, .modal').count()) === 0 && !(await page.locator('#setupStoreName').count()) && (await snapDb(page)) === db0 && d.api.length === i0 && d.dialogs.length === dl0, '§5 [방식 바꾸기] 버튼이 없고 mode-switch를 강제로 불러도 아무 일 없음(창·절차·저장·요청 0)');
  const H = await page.evaluate(() => window.__prepaidTestHooks.clickActionKeys());
  ok(!H.includes('mode-switch') && H.includes('guard-restore') && H.includes('cloud-restore'), '§5 mode-switch 동작은 없고 cloud-restore 하나가 새로 생겼다');
  const LA = await page.evaluate(() => window.__prepaidTestHooks.lockAllowed());
  ok(!LA.includes('cloud-restore') && !LA.includes('guard-restore') && !LA.includes('mode-switch'), '§1 잠금 중 허용 목록(LOCK_ALLOWED)에 새 동작이 없다');
  ok(d.api.length === 0, 'local 설정 구경: 서버 요청 0');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, 'local 페이지 예외·콘솔 오류 0');
  await d.ctx.close();
});

// ══ on ══
let ON = null;
await R.scenario('on', async () => {
  const d = await onDevice('on', { inbox: 2, backup: true }); const { page } = d;
  await F.goSettings(page);
  const R0 = await page.locator('.card.mode-row').innerText().then(s => s.replace(/\s+/g, ' ').trim());
  ok(R0 === '공공기관 명단 받는 중 새 명단 2건 확인하기', `§5-0 on 상태 줄 "공공기관 명단 받는 중 / 새 명단 2건 / [확인하기]" — ${JSON.stringify(R0)}`);
  await openAll(page);
  const L = await layout(page); const keys = keysOf(L);
  ok(keys.join('|').startsWith('enroll-manual|employees|depts|ledger|enroll-auto|cloud|contact|basic|pin') && keys[keys.length - 1] === 'info', `§5 on 카드 순서: … 백업 파일 → 공공기관 명단 받기 → 서버 백업 → 가게 연락처 → 가게 정보 … — ${JSON.stringify(keys)}`);
  ok((headsOf(L)[2] || {}).desc === DESC3.other, `§5 ③ 묶음 설명(on) — ${JSON.stringify((headsOf(L)[2] || {}).desc)}`);
  const cl = L.find(x => x.key === 'cloud');
  ok(cl && cl.title === '서버 백업' && /^서버 백업 \(매주\): /.test(cl.sum), `§5 [서버 백업] 카드 제목·접힌 요약 = 서버 줄 — ${JSON.stringify(cl)}`);
  ok((await prims(page, 'cloud')).length === 0 && (await prims(page, 'ledger')).join() === 'backup-now' && (await prims(page, 'contact')).join() === 'contact-save', `§5 카드별 진한 버튼: 서버 백업 0·백업 파일 1·가게 연락처 1(저장) — ${JSON.stringify([await prims(page, 'cloud'), await prims(page, 'ledger'), await prims(page, 'contact')])}`);
  const cloud = await cardText(page, 'cloud');
  ok(cloud.includes('서버 백업 끄기') && cloud.includes('서버 백업 지우기') && cloud.includes('서버 백업에서 되찾기') && cloud.includes('일주일에 한 번 자동으로 올라가요'), `§5 서버 백업 카드 안: 끄기·지우기·되찾기 — ${JSON.stringify(cloud)}`);
  ok((await cardEl(page, 'cloud').locator('[data-a="toggle-auto-cloud"]').count()) === 1 && (await cardEl(page, 'cloud').locator('[data-a="cloud-backup-delete"]').count()) === 1 && (await cardEl(page, 'cloud').locator('[data-a="cloud-restore"]').count()) === 1, '§5 서버 백업 카드의 동작: toggle-auto-cloud·cloud-backup-delete·cloud-restore(기존 둘 + 새 하나)');
  const led = await cardText(page, 'ledger');
  ok(!/서버 백업 (끄기|켜기|지우기)|서버 백업에서 되찾기/.test(led) && led.includes('서버 백업 (매주)'), '§5 백업 파일 카드에는 서버 스위치·지우기·서버 되찾기가 없고, 서버 줄은 상태 상자에 보여 주기만');
  const auto = await cardText(page, 'enroll-auto');
  ok(auto.includes('새 명단 확인하기') && !auto.includes('온라인 자동 등록') && (await cardEl(page, 'enroll-auto').locator('[data-a="direct-transfer-open"]').count()) === 1 && (await cardEl(page, 'enroll-auto').locator('[data-a="qr-scan-open"]').count()) === 1, '§5·§6 on: [새 명단 확인하기]·담당자 파일 열기·QR이 [공공기관 명단 받기] 카드에 있다');
  ok((await cardEl(page, 'enroll-manual').locator('[data-a="direct-transfer-open"], [data-a="qr-scan-open"]').count()) === 0, '§5 [손님 등록]에는 파일·QR이 없다(옮겼다)');
  const stop = cardEl(page, 'enroll-auto').locator('[data-a="relay-stop"]');
  ok((await stop.count()) === 1 && (await stop.innerText()).includes('자동 등록 중단 (가게 등록 해제)') && /btn-danger/.test(await stop.getAttribute('class')), '§1 빨간 [자동 등록 중단 (가게 등록 해제)] 글자·자리 그대로');
  ok((await cardEl(page, 'enroll-auto').locator('.fp, #keyFp').count()) >= 1 && (await cardText(page, 'enroll-auto')).includes('관할 지역'), '§5 열쇠 지문·관할 지역은 그대로');
  // 새 명단이 늘면 상태 줄도 같이 바뀐다(설정 화면에 있는 채로)
  d.relay.st.inboxCount = 3;
  await page.evaluate(() => { window.__inboxIntentMinMs = 0; });
  await F.goHome(page); await F.sleep(300); await page.locator('[data-a="inbox-check-now"]').first().click().catch(() => {}); await F.sleep(1200);
  await F.goSettings(page);
  const R1 = await page.locator('.card.mode-row').innerText().then(s => s.replace(/\s+/g, ' ').trim());
  ok(R1.includes('새 명단 3건'), `§5-0 새 명단 수가 바뀌면 상태 줄도 같이 바뀐다(2→3) — ${JSON.stringify(R1)}`);
  // 서버 백업 끄기 → 켜기
  await F.openCard(page, 'cloud');
  await page.locator('[data-a="toggle-auto-cloud"]').click(); await page.waitForSelector('.choice-modal');
  ok((await F.choiceTitle(page)) === '서버 백업을 끌까요?', `§6 끄기 확인 창 "서버 백업을 끌까요?" — ${JSON.stringify(await F.choiceTitle(page))}`);
  await F.pickText(page, '서버 백업 끄기'); await F.sleep(500);
  const off = await cardText(page, 'cloud');
  ok((await F.readDb(page)).meta.autoCloudBackup === false && off.includes('서버 백업 켜기') && off.includes('꺼져 있어요'), `§6 끈 뒤 [서버 백업 켜기] — ${JSON.stringify(off.slice(0, 200))}`);
  await page.locator('[data-a="toggle-auto-cloud"]').click(); await F.sleep(500);
  ok((await F.readDb(page)).meta.autoCloudBackup === true && (await cardText(page, 'cloud')).includes('서버 백업 끄기'), '§6 켠 뒤 [서버 백업 끄기]');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `on 페이지 예외·콘솔 오류 0 — ${[...d.errors, ...d.consoleErrors][0] || ''}`);
  ON = { state: await d.ctx.storageState({ indexedDB: true }), relayState: d.relay.exportState() };
  await d.ctx.close();
});
// on 상태 줄: 새 명단이 없을 때
await R.scenario('on0', async () => {
  const d = await onDevice('on0', { inbox: 0 }); const { page } = d;
  await F.goSettings(page);
  const R0 = await page.locator('.card.mode-row').innerText().then(s => s.replace(/\s+/g, ' ').trim());
  ok(R0 === '공공기관 명단 받는 중 새 명단이 오면 여기에 보여요.' && (await page.locator('.card.mode-row button').count()) === 0, `§5-0 on(새 명단 없음) "공공기관 명단 받는 중 / 새 명단이 오면 여기에 보여요." 버튼 없음 — ${JSON.stringify(R0)}`);
  await F.openCard(page, 'enroll-auto');
  const idle = cardEl(page, 'enroll-auto').locator('[data-a="relay-inbox"]');
  ok((await idle.count()) === 1 && /btn-idle/.test(await idle.getAttribute('class')) && (await idle.innerText()).includes('새 명단 확인하기'), '§5 0건이면 [새 명단 확인하기]는 흐리되(btn-idle) 눌린다(지금 규칙)');
  await d.ctx.close();
});

// ══ [서버 백업에서 되찾기] = 옛 [되찾기] > [서버에서 되찾기] ══
await R.scenario('cloud-restore', async () => {
  const tag = process.env.BASELINE_TAG || 'live-beta68';
  let baseHtml = '';
  try { baseHtml = process.env.BASELINE_HTML || F.baselineHtml(tag); } catch (e) { ok(false, `비교 기준 앱을 꺼내지 못함(git show ${tag}:index.html) — ` + String(e.message).slice(0, 100)); return; }
  const B = await F.startStatic(baseHtml);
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
  async function run(label, b, isNew) {
    const relay = newRelay(); const d = await dev('cr-' + label, { base: b, relay, clockAt: NOW - 2 * F.DAY }); const { page } = d;
    if (isNew) { await F.pickStoreBySearch(page, b, F.SHOP, 0, F.SHOP); await F.finishRegBranch(page); } else await baselineRegister(page, b, F.SHOP);
    await F.dismissGuide(page); await F.putMeta(page, F.v1Seed(isNew ? {} : { termsAgreedVer: F.termsVerOfFile(baseHtml) })); await F.reloadUnlock(page);
    await F.addEmployee(page); await F.backupNowFile(d, F.PW); await F.sleep(500);
    const i0 = d.api.length; const out = { label };
    await F.goSettings(page);
    if (isNew) { await F.openCard(page, 'cloud'); await page.locator('[data-a="cloud-restore"]').click(); }
    else { await F.openCard(page, 'ledger'); await page.locator('[data-a="guard-restore"]').click(); await page.waitForSelector('.choice-modal [data-val="cloud"]'); await F.pickVal(page, 'cloud'); }
    await page.waitForSelector('.choice-modal [data-a="choice-pick"]', { timeout: 30000 }); await F.sleep(300);
    out.title = await F.choiceTitle(page); out.text = await F.choiceText(page);
    out.btns = (await page.locator('.choice-modal [data-a="choice-pick"]').allInnerTexts()).map(x => x.trim());
    out.prim = await page.locator('.choice-modal .btn-primary').allInnerTexts().then(a => a.map(x => x.trim()));
    out.api = d.api.slice(i0).map(e => e.method + ' ' + e.path);
    await F.pickText(page, '취소'); await F.sleep(300);
    out.metaAfter = JSON.stringify(Object.fromEntries(Object.entries((await F.readDb(page)).meta).filter(([k]) => !/^(chainTip|txCount|cloudBackupState|lastInboxCheckAt|inboxCountCache)$/.test(k) && !/At$/.test(k))));
    await d.ctx.close(); return out;
  }
  const old = await run('base', B.base, false);
  const cur = await run('now', base, true);
  B.srv.close();
  ok(old.api.length > 0 && JSON.stringify(cur.api) === JSON.stringify(old.api), `§5 [서버 백업에서 되찾기]가 옛 [되찾기] > [서버에서 되찾기]와 같은 /api 요청을 같은 순서로 보낸다 — 지금 ${JSON.stringify(cur.api)} / ${tag} ${JSON.stringify(old.api)}`);
  // 비교 창의 "백업 시각: YYYY-MM-DD HH:MM"은 두 앱이 백업을 만든 순간이다 — 두 번의 실행이 걸린 시간이 달라 분이 넘어가면 글이 한 글자 달라진다(간헐 실패의 원인). 시·분은 가리고 비교한다(날짜·건수·문장은 그대로 비교).
  const hm = s => String(s).replace(/\b\d{2}:\d{2}\b/g, 'HH:MM');
  const curT = hm(cur.text), oldT = hm(lf3Map(old.text));
  ok(/HH:MM/.test(curT) && /HH:MM/.test(oldT), `§5 비교 창에 백업 시각(시:분)이 보인다 — ${curT.slice(0, 80)}`);
  ok(cur.title === lf3Map(old.title) && curT === oldT && cur.btns.join('|') === old.btns.join('|') && cur.prim.join('|') === old.prim.join('|'), `§5 다음에 나오는 비교 창(제목·글·버튼·진한 쪽)이 같다(시:분은 가리고) — ${JSON.stringify([cur.title, cur.btns, cur.prim])} / ${JSON.stringify([old.title, old.btns, old.prim])}${curT === oldT ? '' : ' · 글 지금: ' + curT.slice(0, 260) + ' / 옛: ' + oldT.slice(0, 260)}`);
  ok(!/어디에서 되찾을까요/.test(cur.text), '§5 중간 "어디에서 되찾을까요?" 창을 거치지 않는다');
});

// ══ terms · gone ══
await R.scenario('terms-gone', async () => {
  if (!ON) { ok(false, '준비: on 시나리오의 고정 자료가 없다'); return; }
  // terms
  const rt = newRelay(ON.relayState); const dt = await dev('terms', { relay: rt, storageState: ON.state });
  await dt.page.goto(base + '?e2e=1'); await F.putMeta(dt.page, { termsAgreedVer: '2026-01', termsLaterVer: F.TERMS_VER });
  await dt.page.reload(); await F.unlock(dt.page); await F.sleep(1200); await openAll(dt.page);
  let L = await layout(dt.page); let keys = keysOf(L);
  ok(keys.join('|').includes('enroll-auto|cloud|contact|basic'), `§5 terms: [서버 백업]·[가게 연락처] 카드가 ③에 보인다 — ${JSON.stringify(keys)}`);
  let c = await cardText(dt.page, 'cloud');
  ok(c.includes('멈춤 — 약관 동의 전') && c.includes('약관에 동의하면 서버에서도 되찾을 수 있어요.') && (await cardEl(dt.page, 'cloud').locator('[data-a="cloud-restore"]').count()) === 0 && c.includes('서버 백업 끄기') && c.includes('서버 백업 지우기'), `§5 terms: 서버 줄 "멈춤 — 약관 동의 전", 되찾기 버튼 대신 한 줄(지금 [되찾기]의 이유 줄과 같다), 끄기·지우기는 그대로 — ${JSON.stringify(c)}`);
  const authLine = await cardText(dt.page, 'enroll-auto');
  ok(authLine.includes('약관 확인하고 동의하기') && (await cardEl(dt.page, 'enroll-auto').locator('[data-a="direct-transfer-open"]').count()) === 1, '§5 terms: 공공기관 명단 받기 카드에 약관 버튼·담당자 파일 열기(옮겨 옴)');
  ok((await prims(dt.page, 'enroll-auto')).join() === 'terms-open' && (await prims(dt.page, 'cloud')).length === 0, '§5 terms: 진한 버튼은 카드마다 하나 이하');
  await dt.ctx.close();
  // gone
  const rg = newRelay(ON.relayState); rg.st.reg.get(F.RID).deregAt = Date.now();
  const dg = await dev('gone', { relay: rg, storageState: ON.state });
  await dg.page.goto(base + '?e2e=1'); await F.unlock(dg.page); await F.sleep(2500); await openAll(dg.page);
  L = await layout(dg.page); keys = keysOf(L);
  c = await cardText(dg.page, 'cloud');
  ok(keys.join('|').includes('enroll-auto|cloud|contact|basic') && c.includes('멈춤 — 등록이 해제됨') && (await cardEl(dg.page, 'cloud').locator('[data-a="cloud-restore"]').count()) === 1, `§5 gone: [서버 백업] 카드 — "멈춤 — 등록이 해제됨" + [서버 백업에서 되찾기](지금도 되던 길) — ${JSON.stringify(c)}`);
  await dg.ctx.close();
});

// ══ blocked ══
await R.scenario('blocked', async () => {
  const OTHER_PUB = 'other-key';
  for (const archive of [false, true]) {
    const d = await dev('blocked-' + archive, { relay: newRelay() }); const { page } = d;
    await F.finishLocalByName(page, base, F.SHOP); await F.dismissGuide(page);
    const meta = F.v1Seed({ storeRegisterPending: false, storeRegisterBlocked: { id: F.RID, name: F.SHOP, addr: F.ADDR, at: NOW } });
    if (archive) meta.cloudBackupState = { lastOkAt: NOW - F.DAY, lastTryAt: NOW - F.DAY };
    await F.putMeta(page, meta); await F.reloadUnlock(page); await openAll(page);
    const L = await layout(page); const keys = keysOf(L);
    const R0 = L[0] && L[0].text;
    ok(R0 === '공공기관 명단 받기 다른 기기에 등록된 가게예요 — 아래 [공공기관 명단 받기]를 확인해 주세요.', `§5-0 blocked 상태 줄 — ${JSON.stringify(R0)}`);
    if (!archive) {
      ok(!keys.includes('cloud') && !keys.includes('contact'), `§5 blocked(예전에 서버 백업을 올린 적 없음): [서버 백업] 카드 없음 — ${JSON.stringify(keys)}`);
    } else {
      const c = await cardText(page, 'cloud');
      ok(keys.join('|').includes('enroll-auto|cloud|basic') && !keys.includes('contact'), `§5 blocked(보관 칸 후보 있음): [서버 백업] 카드가 ③에 있다 — ${JSON.stringify(keys)}`);
      ok((await cardEl(page, 'cloud').locator('[data-a="cloud-restore"]').count()) === 1 && (await cardEl(page, 'cloud').locator('[data-a="toggle-auto-cloud"], [data-a="cloud-backup-delete"]').count()) === 0 && (await prims(page, 'cloud')).length === 0, `§5 blocked: 설명 한 줄 + [서버 백업에서 되찾기]만(스위치·지우기·진한 버튼 없음) — ${JSON.stringify(c)}`);
    }
    ok((await prims(page, 'enroll-auto')).join() === 'retry-blocked-register', `§5 blocked 카드의 진한 버튼은 [다시 등록해 보기] 하나 — ${JSON.stringify(await prims(page, 'enroll-auto'))}`);
    ok((await cardText(page, 'enroll-auto')).includes('🔒 담당자가 보낸 파일은 우리 가게 번호로 잠겨 있어요') && (await cardEl(page, 'enroll-auto').locator('[data-a="direct-transfer-open"]').count()) === 0, '§5 blocked: 담당자 파일·QR 자리는 🔒 한 줄');
    await d.ctx.close();
  }
});

// ══ pending ══
await R.scenario('pending', async () => {
  const d = await dev('pending', { relay: newRelay() }); const { page } = d;
  await F.finishLocalByName(page, base, F.SHOP); await F.dismissGuide(page);
  await F.putMeta(page, F.v1Seed({ storeRegisterPending: true })); await F.reloadUnlock(page); await openAll(page);
  const L = await layout(page); const keys = keysOf(L);
  ok(L[0].text === '공공기관 명단 받기 아직 가게 등록 전이에요 — 아래 [공공기관 명단 받기]에서 한 번만 등록해요.', `§5-0 pending 상태 줄 — ${JSON.stringify(L[0].text)}`);
  ok(!keys.includes('cloud') && !keys.includes('contact') && (headsOf(L)[2] || {}).desc === DESC3.other, `§5 pending: [서버 백업]·[가게 연락처] 카드 없음, ③ 묶음 설명은 local 문장이 아니다 — ${JSON.stringify(keys)}`);
  ok((await prims(page, 'enroll-auto')).join() === 'relay-find-store' && (await cardText(page, 'enroll-auto')).includes('🔒 담당자가 보낸 파일은 우리 가게 번호로 잠겨 있어요'), '§5 pending: 카드의 진한 버튼은 [우리 가게 등록 (처음 한 번)] 하나, 담당자 파일 자리는 🔒 한 줄');
  ok(!(await cardText(page, 'ledger')).includes('가게를 등록하면 서버에도 자동 보관돼요'), '§5 pending: 백업 파일 카드에서 "가게를 등록하면 서버에도 자동 보관돼요" 줄이 빠졌다');
  await d.ctx.close();
});

// ══ ended ══
await R.scenario('ended', async () => {
  const end = F.kstDate(NOW - F.DAY);
  const d = await dev('ended', { init: `window.__serverEnd={notice:'',end:'${end}'};` }); const { page } = d;
  await F.finishLocalByName(page, base, F.SHOP);
  await F.dismissGuide(page); await F.putMeta(page, F.v1Seed()); await F.reloadUnlock(page); await openAll(page);
  const L = await layout(page); const keys = keysOf(L); const h3 = headsOf(L)[2] || {};
  ok(L[0].text === '이 기기에서만 쓰는 중 서버 기능이 끝났어요.', `§5-0 ended 상태 줄 — ${JSON.stringify(L[0].text)}`);
  ok(h3.title === GROUPS[2] && h3.desc === ENDED_SENTENCE && !h3.desc.includes('암호화해 보관해요') && !h3.desc.includes('켜지 않으면'), `§5 ended: ③ 묶음 설명은 약속 문장 대신 종료 안내 한 문장(serverStateText('ended').pill) — ${JSON.stringify(h3.desc)}`);
  ok(!keys.includes('cloud') && !keys.includes('contact'), `§5 ended: [서버 백업]·[가게 연락처] 카드 없음 — ${JSON.stringify(keys)}`);
  const auto = await cardText(page, 'enroll-auto');
  ok(auto.includes('서버 기능(명단 받기·서버 백업)이 끝났어요') && auto.includes('[손님 등록] > [엑셀 명단(CSV) 불러오기]') && auto.includes('백업 파일로 가기') && !/공공기관 명단 받기 켜기|담당자 파일|🔒/.test(auto), `§5 ended: 공공기관 명단 받기 카드는 종료 안내(손님 등록의 CSV로)뿐 — ${JSON.stringify(auto.slice(0, 260))}`);
  ok(d.api.length === 0, 'ended 설정 구경: 서버 요청 0');
  await d.ctx.close();
});

for (const d of devices) {
  const bad = [...d.errors, ...d.consoleErrors].filter(x => !/service_ended|410/.test(x));
  R.sc = '전체'; ok(bad.length === 0, `${d.name}: 페이지 예외·콘솔 오류 0 — ${bad[0] || ''}`, { v1: false });
}
await browser.close(); srv.close();
process.exit(R.finish());
