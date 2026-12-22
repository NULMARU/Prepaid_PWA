// 실행: node harness/backup-window.e2e.mjs   (부분: ONLY=base,win · 앱 사본: APP_HTML=<index.html> · 비교 기준: BASELINE_TAG=live-beta68 또는 BASELINE_HTML=<경로>)
// LF-2(L2, 2026-12-21 — 계약서 .claude/reviews/local-first-2026-12/LF-contract.md §4) — 무엇을 지키는 검사인가:
//   base     §4.0 backupNag의 새 값(toldAt·every·laterUntil·sharePrimaryAt)이 앱을 다시 열어도 남고, 이상한 값은 버려진다 / 첫 기록 창이 toldAt을 적는다
//   win      §4.1 주 1회 창이 뜨는 때·안 뜨는 때(새 기록 없음·[나중에] 하루·Esc 하루·잠금으로 닫힘 한 시간·같은 실행에서 하루 뒤 다시) + 90초 뒤 자동 잠금(다른 선택 창은 지금처럼 안 잠김)
//   guard    §4.1 손님 인계 중·임시 저장 대기·약관 창·첫 기록 창 직후 하루에는 안 뜸(못 띄웠으면 laterUntil을 적지 않는다)
//   primary  §4.2 진한 버튼 규칙 — 첫 창부터 30일 전까지는 [이 기기에 두기], 그 뒤 한 달에 한 번만 [카톡·메일로 보내기] / 옛 how:'share' 값 호환 / 보내기가 진한 창의 안내 한 줄
//   flow     §4.2·4.4·4.5 [이 기기에 두기]·[카톡·메일로 보내기] 뒤 shareAt(이어 적기)·확인 창 안내 한 줄·공유 못 하는 기기의 확인 질문·서버 없는 가게의 카드 문구(경고 아님·"안전" 없음·30일 뒤 경고)
//   newdev   §4.4 새 기기에서 파일로 되찾은 직후 ownBackupWhere = {share, 파일 시각}
//   every    §4.3 알림 주기(매주/매달) — 8일째 창·배너 없음, 31일째 있음 / 매달→매주 때 ✕ 미루기가 새 주기로 줄어듦
//   on       등록해 쓰는 가게(on): 서버 백업 정상이면 창 없음·카드에 백업 알림 줄 없음 / 실패·꺼짐이면 창(보내기가 진한 버튼, sharePrimaryAt 안 적음) / 매달이어도 서버 실패 경고는 7일
//   compare  등록 가게를 직전 라이브 앱(BASELINE_TAG)과 나란히: 서버 백업이 정상인 동안 창 없음·/api 요청 목록·순서·홈 글자·[지금 백업하기] 고르기 창의 진한 버튼(보내기)·상태 상자 글자가 같다
//   multi    §4.5 여러 파일 되찾기 — 가장 최근 파일 고르기·이름은 글자 그대로(esc)·잠금 화면 길은 하나·미래 시각 무시·안전 사본 이름에 시분
// 시간은 가짜 시계(page.clock — 고정 자료를 만든 "지금"에서 흐름)를 옮겨 만든다. 날짜를 타지 않는다.
import { chromium } from 'playwright';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';
import { lf3Map, lf3MapJson } from './lib/lf3-terms.mjs';
import { agreeTermsIfShown } from './lib/service-stage.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('backup-window.e2e — 주 1회 백업 창·알림 주기·기기 백업 문구·여러 파일 되찾기');
const { ok, now: okNow } = R;
const browser = await chromium.launch();
const NOW = Date.now(), DAY = F.DAY, HOUR = 3600000;
const T0 = NOW;
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

const WIN = F.ASK_TITLE;
const L = {
  latest: '가장 최근 파일 하나만 있으면 돼요. 예전 파일은 지워도 됩니다.',
  shareLine: '대화방의 파일은 오래되면 받을 수 없을 수 있어요 — 백업할 때마다 새로 보내 주세요.',
  extra: '이번에는 기기 밖에도 한 부 보내 두세요 — 태블릿이 고장 나면 이 기기에 둔 파일도 함께 사라져요.',
  devHead: '백업 파일이 이 기기에 있어요',
  warnNone: '⚠ 기기 밖에 둔 백업 파일이 없어요',
  warnOld: '⚠ 기기 밖에 둔 백업 파일이 한 달이 넘었어요',
  warnSub: '태블릿이 고장 나면 이 기기에 둔 파일도 함께 사라져요. [백업 파일 만들기]에서 [카톡·메일로 보내기]를 해 주세요.'
};
// 기기에서 보내기(공유 시트)가 되는 기기·안 되는 기기를 같게 만든다 — 헤드리스 크로미움의 navigator.share는 기대할 수 없다.
const NOSHARE = 'try{Object.defineProperty(Navigator.prototype,"share",{value:undefined,configurable:true});Object.defineProperty(Navigator.prototype,"canShare",{value:undefined,configurable:true})}catch(e){}';
const YESSHARE = 'try{Object.defineProperty(Navigator.prototype,"canShare",{value:function(){return true},configurable:true});Object.defineProperty(Navigator.prototype,"share",{value:function(){window.__shared=(window.__shared||0)+1;return Promise.resolve()},configurable:true})}catch(e){}';

const relays = []; const devices = [];
const newRelay = (st) => { const r = makeRelay({ rows: F.ROWS }); if (st) r.importState(st); relays.push(r); return r; };
async function dev(name, opts = {}) {
  const relay = opts.relay || newRelay(); const d = await F.newDevice(browser, opts.base || base, name, { relay, init: NOSHARE, ...opts });
  d.relay = relay; devices.push(d); return d;
}
const nowOf = page => page.evaluate(() => Date.now());
const nag = async page => (await F.readDb(page)).meta.backupNag || {};
// backupNag를 읽어 고쳐 다시 적는다(값을 지우려면 delete). 앱은 다시 열어야 읽는다.
async function setNag(page, fn) { const g = { ...(await nag(page)) }; fn(g); await F.putMeta(page, { backupNag: g }); }
const winOpen = F.askOpen;
const waitWin = (page, ms = 6000) => page.waitForFunction(t => { const e = document.querySelector('.choice-modal #choiceTitle'); return !!e && e.innerText.includes(t); }, WIN, { timeout: ms }).then(() => true, () => false);
// 한참 기다려도 창이 없는 것을 보인다(안 뜸 단언) — 판정은 잠금을 푼 뒤 비동기로 서므로 잠깐 둔다.
const noWin = async (page, ms = 1500) => { await F.sleep(ms); return !(await winOpen(page)); };
async function winInfo(page) {
  return page.evaluate(() => {
    const m = document.querySelector('.choice-modal'); if (!m) return null;
    return { title: (m.querySelector('#choiceTitle') || {}).innerText || '', lines: [...m.querySelectorAll('.choice-line')].map(e => e.innerText.replace(/\s+/g, ' ').trim()), btns: [...m.querySelectorAll('[data-a="choice-pick"]')].map(b => ({ val: b.dataset.val, label: b.innerText.replace(/\s+/g, ' ').trim(), prim: /btn-primary/.test(b.className) })) };
  });
}
const primOf = info => (info && info.btns.filter(b => b.prim).map(b => b.val)) || [];
const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;
async function lockUnlock(page, opts = {}) { await F.lockNow(page); await F.sleep(200); await F.unlock(page, { keepAsk: true, ...opts }); }
// [백업] 흐름 한 번: 창(또는 카드)에서 save|share를 누른 뒤 나오는 암호·적어 두기·확인 창을 끝까지. 돌려주는 것: 마지막으로 본 확인 창의 글자.
async function finishFlow(d, how, { pw = F.PW, answer = 'yes' } = {}) {
  const { page } = d; let last = '';
  for (let i = 0; i < 80; i++) {
    await F.sleep(200);
    if (await page.locator('#keyPass1').count()) { await page.fill('#keyPass1', pw); if (await page.locator('#keyPass2').count()) await page.fill('#keyPass2', pw); await page.click('[data-a="pass-ok"]'); continue; }
    if (await page.locator('.choice-modal #passWrite').count()) { await F.pickVal(page, 'ok'); continue; }
    const m = page.locator('.choice-modal');
    if (await m.count()) {
      const t = (await F.choiceText(page)); last = t;
      if (/파일이 이 기기에 있나요|카톡·메일로 잘 보냈나요|이 기기에서는 바로 보내기가 안 돼요/.test(t)) { await F.pickVal(page, answer); break; }
      if (/파일이 준비됐어요/.test(t)) { await F.pickVal(page, 'send'); continue; }
    }
  }
  await F.sleep(500);
  return last;
}

// ── 고정 자료: 이 기기에서만 쓰는 가게(직원 1·기록 1건, 첫 기록 창은 이미 본 것으로) — 첫 기록 시각 ≈ T0 ──
async function buildLocalFixture(clockAt, name = F.SHOP) {
  const d = await F.newDevice(browser, base, 'lfix', { clockAt, relay: newRelay(), init: NOSHARE });
  await F.finishLocalByName(d.page, base, name);
  await F.dismissGuide(d.page);
  await F.putMeta(d.page, F.v1Seed()); await F.reloadUnlock(d.page);
  await F.addEmployee(d.page);
  await F.sleep(500);
  const db = await F.readDb(d.page);
  const out = { state: await d.ctx.storageState({ indexedDB: true }), empId: db.employees[0].id, txs: db.transactions.length, errs: [...d.errors, ...d.consoleErrors] };
  await d.ctx.close();
  return out;
}
const LFX = await buildLocalFixture(T0);
okNow(LFX.txs >= 1 && !LFX.errs.length, `준비: 이 기기에서만 쓰는 가게(기록 ${LFX.txs}건) 고정 자료 — 오류 ${JSON.stringify(LFX.errs)}`);
async function localDev(name, at, opts = {}) {
  const d = await dev(name, { storageState: LFX.state, clockAt: at, ...opts });
  await d.page.goto(base + '?e2e=1'); return d;
}

// ══ base: §4.0 ══
await R.scenario('base', async () => {
  const d = await localDev('base', T0 + DAY); const { page } = d;
  await F.unlock(page, { keepAsk: true });
  const n = await nowOf(page);
  const good = { told: true, toldAt: n - 2 * DAY, every: 30, laterUntil: n + HOUR, sharePrimaryAt: n - 5 * DAY };
  await F.putMeta(page, { backupNag: good }); await F.reloadUnlock(page, { keepAsk: true });
  const got = await page.evaluate(() => window.__prepaidTestHooks.v1Meta().backupNag);
  ok(JSON.stringify(got) === JSON.stringify(good), `§4.0 toldAt·every·laterUntil·sharePrimaryAt이 앱을 다시 열어도 남는다 — ${JSON.stringify(got)}`);
  const n2 = await nowOf(page);
  await F.putMeta(page, { backupNag: { told: true, toldAt: -5, every: 14, laterUntil: n2 + 40 * DAY, sharePrimaryAt: 'x', junk: 1 } }); await F.reloadUnlock(page, { keepAsk: true });
  const bad = await page.evaluate(() => window.__prepaidTestHooks.v1Meta().backupNag);
  ok(JSON.stringify(bad) === JSON.stringify({ told: true }), `§4.0 이상한 값(every 14·32일 넘는 laterUntil·음수·글자·모르는 칸)은 버려진다 — ${JSON.stringify(bad)}`);
  await F.putMeta(page, { backupNag: { told: true, laterUntil: n2 + 31 * DAY, every: 7 } }); await F.reloadUnlock(page, { keepAsk: true });
  const edge = await page.evaluate(() => window.__prepaidTestHooks.v1Meta().backupNag);
  ok(edge.laterUntil === n2 + 31 * DAY && edge.every === 7, `§4.0 31일 뒤 laterUntil·every 7은 남는다 — ${JSON.stringify(edge)}`);
  await d.ctx.close();
  // 첫 기록 창이 toldAt을 적는다
  const e = await dev('base-first', { clockAt: T0 }); const p2 = e.page;
  await F.finishLocalByName(p2, base, F.SHOP); await F.dismissGuide(p2);
  await F.putMeta(p2, { termsAgreedVer: F.TERMS_VER }); await F.reloadUnlock(p2, { keepAsk: true });
  await F.addEmployee(p2);
  const shown = await p2.waitForFunction(() => { const t = document.querySelector('.choice-modal #choiceTitle'); return !!t && t.innerText.includes('첫 기록을 적었어요'); }, null, { timeout: 5000 }).then(() => true, () => false);
  const n3 = await nowOf(p2);
  const b = await nag(p2);
  ok(shown && b.told === true && near(b.toldAt, n3, 10 * 60000), `§4.0 첫 기록 창이 뜨면 told:true와 함께 toldAt(지금)을 적는다 — ${JSON.stringify(b)}`);
  if (shown) await F.pickText(p2, '나중에 할게요');
  await e.ctx.close();
});

// ══ win: §4.1 ══
await R.scenario('win', async () => {
  const at = T0 + 8 * DAY;
  const d = await localDev('win', at); const { page } = d;
  await F.unlock(page, { keepAsk: true });
  ok(await waitWin(page), '§4.1 첫 기록에서 8일, 백업 한 번도 없음 + 잠금을 풀면 창이 뜬다');
  const info = await winInfo(page); const txN = (await F.readDb(page)).transactions.length;
  ok(info && info.title === WIN, `§4.2 제목 "${WIN}" — ${JSON.stringify(info && info.title)}`);
  ok(info && info.lines[0] === `아직 백업 파일이 없어요 · 기록 ${txN}건`, `§4.2 줄: 한 번도 없으면 "아직 백업 파일이 없어요 · 기록 ○건" — ${JSON.stringify(info && info.lines)}`);
  ok(info && info.btns.map(b => b.val).join('|') === 'save|share|later' && info.btns.map(b => b.label).join('|') === '이 기기에 두기|카톡·메일로 보내기|나중에', `§4.2 버튼 [이 기기에 두기]·[카톡·메일로 보내기]·[나중에] — ${JSON.stringify(info && info.btns)}`);
  ok(JSON.stringify(primOf(info)) === '["save"]', `§4.2 첫 창의 진한 버튼은 하나, [이 기기에 두기] — ${JSON.stringify(primOf(info))}`);
  ok(info && !info.lines.some(l => l.includes('이번에는 기기 밖에도')), '§4.2 평소 창에는 "이번에는 기기 밖에도 한 부" 줄이 없다');
  const n1 = await nowOf(page); const g1 = await nag(page);
  ok(near(g1.laterUntil, n1 + HOUR, 3 * 60000) && g1.sharePrimaryAt === undefined, `§4.1 띄우는 순간 laterUntil=지금+1시간을 먼저 적는다(sharePrimaryAt은 안 적음) — ${JSON.stringify(g1)}`);
  // Esc = [나중에] (하루)
  await page.keyboard.press('Escape'); await F.sleep(500);
  const n2 = await nowOf(page); const g2 = await nag(page);
  ok(!(await winOpen(page)) && near(g2.laterUntil, n2 + DAY, 3 * 60000), `§4.1 Esc는 [나중에]와 같다 — laterUntil ≈ 지금+1일 — ${JSON.stringify(g2)}`);
  await lockUnlock(page);
  ok(await noWin(page), '§4.1 [나중에] 직후(하루 안) 잠금을 다시 풀어도 창이 없다');
  // 같은 실행에서 하루가 지나면 다시 뜬다 — 새로 고침 없이
  await page.clock.setSystemTime(at + 25 * HOUR);
  await lockUnlock(page);
  ok(await waitWin(page), '§4.1 같은 실행(새로 고침 없음)에서 하루가 지나면 창이 다시 뜬다');
  await F.pickVal(page, 'later'); await F.sleep(300);
  const n3 = await nowOf(page); const g3 = await nag(page);
  ok(near(g3.laterUntil, n3 + DAY, 3 * 60000), `§4.1 [나중에] → laterUntil ≈ 지금+1일 — ${JSON.stringify(g3)}`);
  const lastAt = (await F.readDb(page)).meta.lastBackupAt;
  ok(!lastAt, `§4.2 "나중에"는 lastBackupAt을 건드리지 않는다 — ${lastAt}`);
  // 잠금으로 닫히면 먼저 적어 둔 한 시간 그대로
  await page.clock.setSystemTime(at + 51 * HOUR);
  await lockUnlock(page);
  ok(await waitWin(page), '준비: 이틀 뒤 창이 다시 뜬다');
  const shownAt = await nowOf(page);
  await page.clock.runFor(95000); await F.sleep(700);
  ok(await F.isLocked(page) && (await page.locator('.choice-modal').count()) === 0, '§4.1 창이 떠 있어도 90초 뒤에는 자동으로 잠기고 창이 닫힌다');
  const g4 = await nag(page);
  ok(near(g4.laterUntil, shownAt + HOUR, 3 * 60000), `§4.1 잠금이 닫으면 먼저 적어 둔 한 시간 그대로(하루로 늘지 않는다) — ${JSON.stringify(g4)} / 뜬 때 ${shownAt}`);
  await F.unlock(page, { keepAsk: true });
  ok(await noWin(page), '§4.1 잠금으로 닫힌 뒤 한 시간 안에는 다시 안 뜬다');
  await page.clock.setSystemTime(shownAt + 95000 + 61 * 60000);
  await lockUnlock(page);
  ok(await waitWin(page), '§4.1 한 시간이 지나면 다시 뜬다');
  await F.pickVal(page, 'later'); await F.sleep(300);
  // 다른 선택 창은 지금처럼 자동 잠금을 막는다
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="backup-now"]').first().click();
  const other = await page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
  await page.clock.runFor(95000); await F.sleep(500);
  ok(other && !(await F.isLocked(page)) && (await page.locator('.choice-modal').count()) === 1, '§4.1 [지금 백업하기]의 고르기 창 같은 다른 선택 창은 90초가 지나도 잠기지 않는다(지금 동작 그대로)');
  await page.keyboard.press('Escape'); await F.sleep(300);
  okNow(d.errors.length === 0 && d.consoleErrors.length === 0, 'win: 페이지 예외·콘솔 오류 0' + (d.consoleErrors[0] ? ' — ' + d.consoleErrors[0] : ''));
  await d.ctx.close();
});

// ══ guard: 못 띄우는 때 ══
await R.scenario('guard', async () => {
  const at = T0 + 8 * DAY;
  // (a) 손님 인계 중
  const a = await localDev('guard-handoff', at); const pa = a.page;
  await pa.waitForSelector('#custSearchInput', { timeout: 15000 });
  await pa.fill('#custSearchInput', '홍길동'); await pa.waitForSelector('[data-a="cust-confirm"]'); await pa.click('[data-a="cust-confirm"]');
  await pa.waitForSelector('.cust-sig #signCanvas'); await pa.fill('#custAmountInput', '3000'); await F.drawSig(pa, '.cust-sig #signCanvas');
  await pa.click('[data-a="cust-sign-submit"]'); await pa.waitForSelector('.pin-screen [data-a="pin-key"]'); await F.sleep(600);
  await F.typePin4(pa);
  const usage = await pa.waitForSelector('#useAmount', { timeout: 8000 }).then(() => true, () => false);
  ok(usage && await noWin(pa, 1800), '§4.1 손님 인계로 잠금을 푼 갈래에는 창이 안 뜬다(사용 등록 창이 열린다)');
  ok((await nag(pa)).laterUntil === undefined, '§4.1 못 띄웠으면 laterUntil을 적지 않는다(인계)');
  await pa.locator('[data-a="close-modal"]').first().click().catch(() => {}); await F.sleep(300);
  await a.ctx.close();
  // (b) 임시 저장 대기
  const b = await localDev('guard-hold', at); const pb = b.page;
  await F.unlock(pb, { keepAsk: true });
  ok(await waitWin(pb), '준비: 임시 저장 대기가 없으면 창이 뜬다');
  await F.pickVal(pb, 'later');
  const n = await nowOf(pb);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const day = new Date(n + 9 * HOUR).toISOString().slice(0, 10);
  await F.putMeta(pb, { holdEnabled: true, holdQueue: [{ id: 'pn-w1', employeeId: LFX.empId, amount: 1000, sig: png, at: n, day }], backupNag: { told: true } });
  await F.reloadUnlock(pb, { keepAsk: true });
  ok(await noWin(pb, 2200) && (await F.readDb(pb)).meta.holdQueue.length === 1, '§4.1 확인 기다리는 임시 저장이 있으면 창이 안 뜬다(사장님은 그 확인을 하러 푼 것이다)');
  ok((await nag(pb)).laterUntil === undefined, '§4.1 못 띄웠으면 laterUntil을 적지 않는다(임시 저장)');
  await F.putMeta(pb, { holdQueue: [] }); await F.reloadUnlock(pb, { keepAsk: true });
  ok(await waitWin(pb), '§4.1 임시 저장이 없어지면 다시 뜬다');
  await b.ctx.close();
  // (c) 약관 창
  const c = await localDev('guard-terms', at); const pc = c.page;
  await F.unlock(pc, { keepAsk: true });
  await F.putMeta(pc, { termsAgreedVer: '1999-old', backupNag: { told: true } }); await F.reloadUnlock(pc, { keepAsk: true });
  const terms = await pc.waitForSelector('.modal', { timeout: 5000 }).then(() => true, () => false);
  ok(terms && !(await winOpen(pc)) && await noWin(pc, 1500), '§4.1 약관 다시 동의 창이 떠 있으면 백업 창은 안 뜬다');
  ok((await nag(pc)).laterUntil === undefined, '§4.1 못 띄웠으면 laterUntil을 적지 않는다(약관 창)');
  await c.ctx.close();
  // (d) 첫 기록 창을 본 지 하루 안
  const e = await localDev('guard-told', at); const pe = e.page;
  await F.unlock(pe, { keepAsk: true }); await F.pickVal(pe, 'later').catch(() => {});
  const n4 = await nowOf(pe);
  await F.putMeta(pe, { backupNag: { told: true, toldAt: n4 - 3 * HOUR } }); await F.reloadUnlock(pe, { keepAsk: true });
  ok(await noWin(pe, 1800), '§4.1 첫 기록 창을 본 지 3시간이면 창이 안 뜬다');
  const n5 = await nowOf(pe);
  await F.putMeta(pe, { backupNag: { told: true, toldAt: n5 - 2 * DAY } }); await F.reloadUnlock(pe, { keepAsk: true });
  ok(await waitWin(pe), '§4.1 이틀이 지났으면 뜬다(toldAt이 없는 예전 가게는 위 준비 단계에서 이미 통과)');
  // (d2) 3차: toldAt이 미래 값이면 창이 영영 안 뜨던 것 — 하루 넘는 미래는 normMeta가 버리고, 하루 안 미래는 막지 않는다
  await F.putMeta(pe, { backupNag: { told: true, toldAt: n5 + 40 * DAY, sharePrimaryAt: n5 + 40 * DAY } }); await F.reloadUnlock(pe, { keepAsk: true });
  const fut = await pe.evaluate(() => window.__prepaidTestHooks.v1Meta().backupNag);
  ok(fut.toldAt === undefined && fut.sharePrimaryAt === undefined && await waitWin(pe), `§4.0(3차) 미래(40일 뒤) toldAt·sharePrimaryAt은 버려지고 창이 뜬다 — ${JSON.stringify(fut)}`);
  await F.pickVal(pe, 'later');
  await F.putMeta(pe, { backupNag: { told: true, toldAt: n5 + 2 * HOUR } }); await F.reloadUnlock(pe, { keepAsk: true });
  ok(await waitWin(pe), '§4.1(3차) 지금보다 2시간 앞선 toldAt(시계가 앞섰다 돌아온 기기)이어도 창이 막히지 않는다');
  await e.ctx.close();
});

// ══ primary: §4.2 진한 버튼 규칙 ══
await R.scenario('primary', async () => {
  // P1~P3: 첫 기록(≈T0)에서 31일 — 보낸 적 없으니 기준은 첫 기록 시각
  const at = T0 + 31 * DAY;
  const d = await localDev('primary', at); const { page } = d;
  await F.unlock(page, { keepAsk: true });
  ok(await waitWin(page), '준비: 31일째 창이 뜬다');
  let info = await winInfo(page); const n = await nowOf(page);
  ok(JSON.stringify(primOf(info)) === '["share"]' && info.btns[0].val === 'share', `§4.2 첫 기록에서 30일이 지난 창은 [카톡·메일로 보내기]가 진한 버튼(위) — ${JSON.stringify(info.btns)}`);
  ok(info.lines.some(l => l === L.extra), `§4.2 보내기가 진한 창에는 안내 한 줄 "${L.extra}" — ${JSON.stringify(info.lines)}`);
  const g = await nag(page);
  ok(near(g.sharePrimaryAt, n, 3 * 60000), `§4.2 보내기를 진한 버튼으로 두면 sharePrimaryAt=지금을 적는다(한 달에 한 번) — ${JSON.stringify(g)}`);
  await F.pickVal(page, 'later');
  await page.clock.setSystemTime(at + 25 * HOUR); await lockUnlock(page);
  ok(await waitWin(page), '준비: 하루 뒤 창이 다시 뜬다');
  info = await winInfo(page);
  ok(JSON.stringify(primOf(info)) === '["save"]' && info.btns[0].val === 'save' && !info.lines.some(l => l.includes('이번에는 기기 밖에도')), `§4.2 그 달의 다음 창은 다시 [이 기기에 두기](안내 줄 없음) — ${JSON.stringify(info.btns)}`);
  // [지금 백업하기] 고르기 창도 같은 규칙: 한 달에 한 번만 보내기(sharePrimaryAt이 있으니 지금은 두기)
  await F.pickVal(page, 'later');
  await F.goSettings(page); await F.openCard(page, 'ledger'); await page.locator('[data-a="backup-now"]').first().click();
  await page.waitForSelector('.choice-modal [data-val="save"]');
  const bn = await winInfo(page);
  ok(bn.btns.map(b => b.val).slice(0, 2).join('|') === 'save|share' && JSON.stringify(primOf(bn)) === '["save"]' && bn.btns[0].label.startsWith('이 기기에 두기'), `§4.2 [지금 백업하기]의 고르기 창도 같은 규칙(두기가 진한 버튼·글자 [이 기기에 두기]) — ${JSON.stringify(bn.btns)}`);
  ok(!bn.lines.some(l => l.includes('이번에는 기기 밖에도')), '§4.2 고르기 창에는 안내 한 줄을 더하지 않는다');
  await page.keyboard.press('Escape'); await F.sleep(200);
  // 한 달이 더 지나 sharePrimaryAt도 30일이 넘으면 다시 보내기
  await page.clock.setSystemTime(at + 25 * HOUR + 31 * DAY); await lockUnlock(page);
  ok(await waitWin(page), '준비: 한 달 뒤 창');
  info = await winInfo(page);
  ok(JSON.stringify(primOf(info)) === '["share"]', `§4.2 sharePrimaryAt이 30일 지나면 다시 한 번 보내기가 진한 버튼 — ${JSON.stringify(info.btns)}`);
  await F.pickVal(page, 'later');
  await d.ctx.close();

  // 옛 값 호환·기준 시각 — 40일째, 백업 기록(lastBackupAt)은 첫 기록보다 앞(그래서 새 기록이 있는 셈)
  const at2 = T0 + 40 * DAY;
  async function variant(label, meta, want) {
    const e = await localDev('primary-' + label, at2); const p = e.page;
    await F.unlock(p, { keepAsk: true });
    await F.pickVal(p, 'later').catch(() => {});
    const n0 = await nowOf(p);
    const mm = typeof meta === 'function' ? meta(n0) : meta;
    await F.putMeta(p, { backupNag: { told: true }, ...mm });
    await F.reloadUnlock(p, { keepAsk: true });
    const up = await waitWin(p, 8000); const inf = up ? await winInfo(p) : null;
    ok(up && JSON.stringify(primOf(inf)) === JSON.stringify([want]), `§4.2 ${label}: 진한 버튼 = ${want} — ${JSON.stringify(inf && inf.btns)}`);
    await e.ctx.close();
  }
  await variant('옛 값 how:share(at 29일 전)', n => ({ lastBackupAt: T0 - HOUR, ownBackupWhere: { how: 'share', at: n - 29 * DAY } }), 'save');
  await variant('옛 값 how:share(at 31일 전)', n => ({ lastBackupAt: T0 - HOUR, ownBackupWhere: { how: 'share', at: n - 31 * DAY } }), 'share');
  await variant('shareAt 29일 전(how:save)', n => ({ lastBackupAt: T0 - HOUR, ownBackupWhere: { how: 'save', at: T0 - HOUR, shareAt: n - 29 * DAY } }), 'save');
  await variant('shareAt 31일 전(how:save)', n => ({ lastBackupAt: T0 - HOUR, ownBackupWhere: { how: 'save', at: T0 - HOUR, shareAt: n - 31 * DAY } }), 'share');
  await variant('보낸 적 없음(how:save, 첫 기록 40일 전)', () => ({ lastBackupAt: T0 - HOUR, ownBackupWhere: { how: 'save', at: T0 - HOUR } }), 'share');
});

// ══ flow: 버튼을 누른 뒤 ══
let saveFile = '';
await R.scenario('flow', async () => {
  const at = T0 + 8 * DAY;
  const d = await localDev('flow', at); const { page } = d;
  await F.unlock(page, { keepAsk: true });
  ok(await waitWin(page), '준비: 창');
  await F.pickVal(page, 'save');
  const n0 = d.files.length;
  const last = await finishFlow(d, 'save');
  ok(last.includes(L.latest), `§4.5 [이 기기에 두기] 뒤 확인 창에 안내 한 줄 "${L.latest}" — ${JSON.stringify(last.slice(0, 200))}`);
  const f = d.files[n0]; saveFile = f ? f.text : '';
  ok(!!f && /^밥장부백업_/.test(f.name), `백업 파일이 내려왔다 — ${f && f.name}`);
  let m = (await F.readDb(page)).meta;
  ok(m.ownBackupWhere && m.ownBackupWhere.how === 'save' && m.ownBackupWhere.shareAt === undefined && m.lastBackupAt > 0, `§4.4 [이 기기에 두기] → shareAt 그대로(없음) — ${JSON.stringify(m.ownBackupWhere)}`);
  ok((m.backupNag || {}).laterUntil === undefined, `§4.2 백업을 마치면 laterUntil을 지운다 — ${JSON.stringify(m.backupNag)}`);
  // 카드 문구(서버 없는 가게)
  const card = async () => { await F.goSettings(page); await F.openCard(page, 'ledger'); return page.locator('#guardState').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => ''); };
  let box = await card();
  ok(box.includes(L.devHead) && !box.includes('⚠') && !/안전/.test(box), `§4.4 서버 없는 가게: 기기에 둔 파일은 경고가 아니다 — 제목 "${L.devHead}", "안전" 글자 없음 — ${JSON.stringify(box)}`);
  ok(/백업 파일 .*\(이 기기\)/.test(box) && box.includes('기기 밖으로 보낸 것 아직 없음'), `§4.4 줄 "백업 파일: ○ (이 기기)"·"기기 밖으로 보낸 것: 아직 없음" — ${JSON.stringify(box)}`);
  const sum = await F.cardSummary(page, 'ledger');
  ok(!/안전/.test(sum) && sum.includes('이 기기'), `§4.4 접힌 요약에도 "안전"이 없다 — ${JSON.stringify(sum)}`);
  ok((await page.locator('.guard-banner').count()) === 0, '§4.4 홈 알림 줄을 띄우지 않는다');
  // 29일째까지는 경고가 아니다(첫 기록 ≈ T0, 백업 ≈ T0+8일), 31일째부터 경고
  await page.clock.setSystemTime(T0 + 29 * DAY); await F.reloadUnlock(page, { keepAsk: true });
  box = await card();
  ok(box.includes(L.devHead) && !box.includes('⚠'), `§4.4 첫 기록에서 29일째까지는 경고가 아니다 — ${JSON.stringify(box)}`);
  await page.clock.setSystemTime(T0 + 31 * DAY); await F.reloadUnlock(page, { keepAsk: true });
  box = await card();
  ok(box.includes(L.warnNone) && box.includes(L.warnSub) && !/안전/.test(box), `§4.4 보낸 적 없으면 첫 기록에서 30일 뒤 경고 "${L.warnNone}" + 안내 — ${JSON.stringify(box)}`);
  ok((await page.locator('.guard-banner').count()) === 0 && !(await winOpen(page)), '§4.4 그 경고에도 홈 알림 줄은 없다(카드가 말한다)');
  // 공유를 못 하는 기기 — [카톡·메일로 보내기] → 내려받기 → 확인 질문
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="backup-now"]').first().click(); await page.waitForSelector('.choice-modal [data-val="share"]');
  await F.pickVal(page, 'share');
  const last2 = await finishFlow(d, 'share', { answer: 'yes' });
  ok(last2.includes('카톡·메일에 붙여 보내셨나요?') && last2.includes(L.shareLine), `§4.4 공유 못 하는 기기: 확인 창이 "파일을 카톡·메일에 붙여 보내셨나요?"를 묻고 안내 한 줄을 더한다 — ${JSON.stringify(last2.slice(0, 260))}`);
  m = (await F.readDb(page)).meta;
  ok(m.ownBackupWhere.how === 'save' && m.ownBackupWhere.shareAt === undefined, `§4.4 [파일은 보여요(아직 안 보냈어요)] → 보냈다고 올리지 않는다 — ${JSON.stringify(m.ownBackupWhere)}`);
  await page.clock.setSystemTime(T0 + 32 * DAY);
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="backup-now"]').first().click(); await page.waitForSelector('.choice-modal [data-val="share"]');
  await F.pickVal(page, 'share');
  await finishFlow(d, 'share', { answer: 'sent' });
  m = (await F.readDb(page)).meta; const n2 = await nowOf(page);
  ok(m.ownBackupWhere.how === 'share' && near(m.ownBackupWhere.shareAt, n2, 5 * 60000), `§4.4 [네, 보냈어요] → shareAt=지금(how share) — ${JSON.stringify(m.ownBackupWhere)}`);
  box = await card();
  ok(!box.includes('⚠'), `§4.4 보낸 뒤에는 경고가 없다 — ${JSON.stringify(box)}`);
  // [이 기기에 두기]는 shareAt을 이어 적는다
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="backup-now"]').first().click(); await page.waitForSelector('.choice-modal [data-val="save"]');
  const shAt = m.ownBackupWhere.shareAt;
  await F.pickVal(page, 'save'); await finishFlow(d, 'save');
  m = (await F.readDb(page)).meta;
  ok(m.ownBackupWhere.how === 'save' && m.ownBackupWhere.shareAt === shAt, `§4.4 그 뒤 [이 기기에 두기]는 shareAt을 그대로 이어 적는다 — ${JSON.stringify(m.ownBackupWhere)} (이전 ${shAt})`);
  box = await card();
  ok(box.includes(L.devHead) && /기기 밖으로 보낸 것 (오늘|\d+일 전)/.test(box), `§4.4 줄 "기기 밖으로 보낸 것: ○일 전" — ${JSON.stringify(box)}`);
  await page.clock.setSystemTime(T0 + 32 * DAY + 31 * DAY); await F.reloadUnlock(page, { keepAsk: true });
  box = await card();
  ok(box.includes(L.warnOld), `§4.4 보낸 지 30일이 넘으면 "${L.warnOld}" — ${JSON.stringify(box)}`);
  okNow(d.errors.length === 0 && d.consoleErrors.length === 0, 'flow: 페이지 예외·콘솔 오류 0' + (d.consoleErrors[0] ? ' — ' + d.consoleErrors[0] : ''));
  await d.ctx.close();

  // 공유가 되는 기기: 보내기 → 공유 창 → [네, 보냈어요] — 확인 창에 안내 한 줄, shareAt
  const e = await dev('flow-share', { storageState: LFX.state, clockAt: at, init: YESSHARE }); const pe = e.page;
  await pe.goto(base + '?e2e=1'); await F.unlock(pe, { keepAsk: true });
  ok(await waitWin(pe), '준비: 공유 되는 기기에서도 창');
  await F.pickVal(pe, 'share');
  const last3 = await finishFlow(e, 'share', { answer: 'yes' });
  const mm = (await F.readDb(pe)).meta; const shared = await pe.evaluate(() => window.__shared || 0);
  ok(shared === 1 && last3.includes(L.shareLine), `§4.5 [카톡·메일로 보내기] 뒤 확인 창에 안내 한 줄 "${L.shareLine}" — 공유 ${shared}회 ${JSON.stringify(last3.slice(0, 160))}`);
  ok(mm.ownBackupWhere && mm.ownBackupWhere.how === 'share' && mm.ownBackupWhere.shareAt === mm.ownBackupWhere.at, `§4.4 보냈다고 답하면 shareAt=그때 — ${JSON.stringify(mm.ownBackupWhere)}`);
  await e.ctx.close();
});

// ══ newdev: §4.4 새 기기에서 파일로 되찾은 직후 ══
await R.scenario('newdev', async () => {
  okNow(!!saveFile, '준비: flow에서 받은 백업 파일(암호 건)');
  if (!saveFile) return;
  const d = await dev('newdev', { clockAt: T0 + 9 * DAY, init: NOSHARE });
  await F.restoreOnFreshDevice(d, base, saveFile, F.PW);
  await F.sleep(800);
  await agreeTermsIfShown(d.page, 2000);   // 새 기기 되찾기 뒤 약관 창이 한 번 뜨는 것이 정상
  const m = (await F.readDb(d.page)).meta; const f = JSON.parse(saveFile);
  const ow = m.ownBackupWhere || {};
  ok(ow.how === 'share' && num(ow.at) === num(f.exportedAt) && ow.shareAt === ow.at, `§4.4 새 기기에서 파일로 되찾은 직후 ownBackupWhere = {share, 파일 시각, shareAt 같은 시각} — ${JSON.stringify(ow)} / 파일 ${f.exportedAt}`);
  await F.goSettings(d.page); await F.openCard(d.page, 'ledger');
  const box = await d.page.locator('#guardState').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
  ok(!box.includes(L.warnNone) && !box.includes(L.warnOld), `§4.4 되찾자마자 "기기 밖 사본 없음" 경고가 서지 않는다 — ${JSON.stringify(box)}`);
  await d.ctx.close();
});

// ══ every: §4.3 알림 주기 ══
await R.scenario('every', async () => {
  const d = await localDev('every', T0 + 8 * DAY); const { page } = d;
  await F.unlock(page, { keepAsk: true });
  ok(await waitWin(page), '준비: 8일째 창');
  await F.pickVal(page, 'later');
  await F.goSettings(page); await F.openCard(page, 'ledger');
  const row = page.locator('#guardEvery');
  const btns = await page.locator('#guardEvery [data-a="backup-every"]').evaluateAll(a => a.map(b => ({ v: b.dataset.val, t: b.innerText.trim(), p: b.getAttribute('aria-pressed') })));
  ok((await row.count()) === 1 && (await row.innerText()).includes('백업 알림') && JSON.stringify(btns) === JSON.stringify([{ v: '7', t: '매주', p: 'true' }, { v: '30', t: '매달', p: 'false' }]), `§4.3 카드의 "백업 알림 [매주] [매달]" 줄 — 지금 고른 쪽이 눌린 모양 — ${JSON.stringify(btns)}`);
  const prim = await page.locator('.fold-head[data-card="ledger"]').locator('xpath=..').locator('.btn-primary').count();
  ok(prim === 1, `§4.3 카드의 진한 버튼은 여전히 하나 — ${prim}`);
  await page.locator('#guardEvery [data-a="backup-every"][data-val="30"]').click(); await F.sleep(400);
  ok((await nag(page)).every === 30 && (await page.locator('#guardEvery [data-val="30"]').getAttribute('aria-pressed')) === 'true', `§4.3 [매달] → backupNag.every=30·눌린 모양이 옮겨 감 — ${JSON.stringify(await nag(page))}`);
  await setNag(page, g => { delete g.laterUntil; });
  await F.reloadUnlock(page, { keepAsk: true });
  ok(await noWin(page, 1800), '§4.3 매달: 8일째에는 창이 없다');
  await F.goHome(page);
  ok(!(await page.locator('.guard-banner').count()), '§4.3 매달: 8일째에는 홈 알림 줄도 없다');
  await page.clock.setSystemTime(T0 + 31 * DAY); await F.reloadUnlock(page, { keepAsk: true });
  ok(await waitWin(page), '§4.3 매달: 31일째에는 창이 뜬다');
  await F.pickVal(page, 'later'); await F.goHome(page);
  ok((await page.locator('.guard-banner').count()) === 1, '§4.3 매달: 31일째에는 홈 알림 줄이 있다');
  // ✕ 미루기 길이 = 주기
  await page.locator('.guard-banner .banner-x').click(); await F.sleep(400);
  const n = await nowOf(page); const g = await nag(page);
  ok(near(g.snoozeUntil, n + 30 * DAY, 6 * HOUR), `§4.3 매달: ✕로 미루면 30일 — ${JSON.stringify(g)}`);
  await F.reloadUnlock(page, { keepAsk: true }); await F.goHome(page);
  ok((await page.locator('.guard-banner').count()) === 0, '§4.3 매달로 미룬 ✕가 앱을 다시 열어도 듣는다(고정 32일 한도 안)');
  // 매달 → 매주 전환 — 예전 ✕(30일)가 새 주기보다 길게 가리지 않는다
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('#guardEvery [data-a="backup-every"][data-val="7"]').click(); await F.sleep(400);
  const n2 = await nowOf(page); const g2 = await nag(page);
  ok(g2.every === 7 && near(g2.snoozeUntil, n2 + 7 * DAY, 6 * HOUR), `§4.3 매달→매주: 예전 ✕ 미루기는 새 주기(7일) 안으로 줄어든다 — ${JSON.stringify(g2)}`);
  okNow(d.errors.length === 0 && d.consoleErrors.length === 0, 'every: 페이지 예외·콘솔 오류 0' + (d.consoleErrors[0] ? ' — ' + d.consoleErrors[0] : ''));
  await d.ctx.close();
});

// ══ on: 등록해 쓰는 가게 ══
const ONFX = await F.buildRegisteredFixture(browser, base, makeRelay, { clockAt: NOW - 9 * DAY });
await R.scenario('on', async () => {
  // 서버 백업 정상: 창 없음·백업 알림 줄 없음
  const okRelay = newRelay(ONFX.relayState);
  const e = await dev('on-ok', { relay: okRelay, storageState: ONFX.state }); const pe = e.page;
  await pe.goto(base + '?e2e=1'); await F.unlock(pe, { keepAsk: true }); await F.sleep(4000);
  ok(!(await winOpen(pe)), '§8 등록 가게(on): 서버 백업이 정상이면(잠금 해제 때 자동 백업 성공) 창이 안 뜬다');
  ok((await nag(pe)).laterUntil === undefined, '§8 등록 가게(on): 서버가 정상이면 laterUntil도 적지 않는다');
  await F.goSettings(pe); await F.openCard(pe, 'ledger');
  ok((await pe.locator('#guardEvery').count()) === 0, '§4.3 서버 백업이 잘 도는 등록 가게의 카드에는 "백업 알림" 줄이 없다');
  await e.ctx.close();
  // 서버 백업 실패: 창(보내기가 진한 버튼)·sharePrimaryAt 안 적음
  const badRelay = newRelay(ONFX.relayState); badRelay.st.mode = 'abort';
  const f = await dev('on-fail', { relay: badRelay, storageState: ONFX.state }); const pf = f.page;
  await pf.goto(base + '?e2e=1'); await F.unlock(pf, { keepAsk: true });
  const up = await waitWin(pf, 12000); const info = up ? await winInfo(pf) : null;
  ok(up, '§8 등록 가게(on): 서버 백업이 실패(8일 넘게)하면 잠금을 풀 때 창이 뜬다');
  ok(info && JSON.stringify(primOf(info)) === '["share"]' && info.btns[0].val === 'share', `§4.2 on 가게는 늘 [카톡·메일로 보내기]가 진한 버튼 — ${JSON.stringify(info && info.btns)}`);
  ok(info && !info.lines.some(l => l.includes('이번에는')) && info.lines.some(l => /서버 백업이 \d+일째 안 되고 있어요/.test(l)), `§4.2(3차) on 가게의 창에는 "이번에는…" 줄 대신 홈 알림 줄의 머리 문장(서버 백업이 왜 안 되는지) — ${JSON.stringify(info && info.lines)}`);
  ok((await nag(pf)).sharePrimaryAt === undefined, '§4.2 on 가게는 sharePrimaryAt을 적지 않는다(한 달에 한 번 규칙이 아니라 늘 보내기)');
  await F.pickVal(pf, 'later');
  await F.goSettings(pf); await F.openCard(pf, 'ledger');
  ok((await pf.locator('#guardEvery').count()) === 1, '§4.3 서버 백업이 실패한 등록 가게의 카드에는 "백업 알림" 줄이 있다');
  // 매달이어도 서버 실패 경고는 7일 그대로
  await pf.locator('#guardEvery [data-val="30"]').click(); await F.sleep(300);
  await setNag(pf, g => { delete g.laterUntil; });
  await F.reloadUnlock(pf, { keepAsk: true });
  ok(await waitWin(pf, 12000), '§4.3 매달이어도 서버 백업 실패 경고(창)는 7일 기준 그대로 뜬다');
  await F.pickVal(pf, 'later');
  await F.goHome(pf);
  ok((await pf.locator('.guard-banner').innerText().catch(() => '')).includes('서버 백업이'), '§4.3 매달이어도 서버 실패 홈 알림 줄은 그대로');
  await f.ctx.close();
  // 서버 자동 백업 꺼짐
  const offRelay = newRelay(ONFX.relayState);
  const g = await dev('on-off', { relay: offRelay, storageState: ONFX.state }); const pg = g.page;
  await pg.goto(base + '?e2e=1'); await pg.waitForSelector('.cust-screen, [data-a="pin-key"]');
  await F.putMeta(pg, { autoCloudBackup: false });
  await F.reloadUnlock(pg, { keepAsk: true });
  const up2 = await waitWin(pg, 8000);
  ok(up2, '§8 등록 가게(on): 서버 자동 백업이 꺼져 있고 오래됐으면 창이 뜬다');
  await g.ctx.close();
});

// ══ busy(3차 F1): 서버 백업이 느리게 실패하는 사이 사장님이 뭔가 하면 창이 끼어들지 않는다 ══
await R.scenario('busy', async () => {
  const slowFail = async (route, p) => { if (!p.startsWith('/api/ledger-backup')) return false; await F.sleep(5000); await route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }).catch(() => {}); return true; };
  async function start(name) {
    const d = await dev(name, { relay: newRelay(ONFX.relayState), storageState: ONFX.state }); d.override = slowFail;
    await d.page.goto(base + '?e2e=1'); await F.unlock(d.page, { keepAsk: true }); return d;
  }
  // (a) 검색 칸에 이름을 치는 중
  const a = await start('busy-type'); const pa = a.page;
  await F.sleep(1200);
  await pa.locator('#searchInput').click(); await pa.keyboard.type('홍길');
  await F.sleep(7500);
  const g = await nag(pa); const val = await pa.locator('#searchInput').inputValue().catch(() => null);
  ok(!(await winOpen(pa)) && g.laterUntil === undefined && g.sharePrimaryAt === undefined && val === '홍길', `§4.1(3차) 느리게 실패하는 사이 검색 칸에 입력하면 창이 안 뜨고 아무것도 적지 않고 입력 값이 그대로 — 입력 ${JSON.stringify(val)} / ${JSON.stringify(g)}`);
  await a.ctx.close();
  // (b) 대조군: 건드리지 않으면 실패 뒤 창이 뜬다 + 초점은 거둔다
  const b = await start('busy-idle'); const pb = b.page;
  ok(await waitWin(pb, 15000), '§4.1(3차) 대조군: 건드리지 않으면 실패가 기록된 뒤 창이 뜬다');
  ok(await pb.evaluate(() => { const t = document.activeElement && document.activeElement.tagName; return t !== 'INPUT' && t !== 'TEXTAREA'; }), '§4.1(3차) 창이 뜰 때 초점이 입력 칸에 남지 않는다');
  await b.ctx.close();
  // (c) 그 사이 손님 카드를 눌러 사용 등록 창을 연 경우
  const c = await start('busy-card'); const pc = c.page;
  await F.sleep(1200);
  await F.expandHomeGroups(pc);
  await pc.locator(`[data-a="use"][data-id="${ONFX.empId}"]`).first().click();
  const usage = await pc.waitForSelector('#useAmount', { timeout: 8000 }).then(() => true, () => false);
  await F.sleep(7500);
  ok(usage && (await pc.locator('#useAmount').count()) === 1 && !(await winOpen(pc)) && (await nag(pc)).laterUntil === undefined, '§4.1(3차) 그 사이 손님 카드를 눌러 사용 등록 창을 연 경우에도 창이 덮지 않는다(저장 변화 없음)');
  await c.ctx.close();
});

// ══ compare: 직전 라이브 앱과 나란히(등록 가게, 서버 백업 정상) ══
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
await R.scenario('compare', async () => {
  const tag = process.env.BASELINE_TAG || 'live-beta68';
  let baseHtml = '';
  try { baseHtml = process.env.BASELINE_HTML || F.baselineHtml(tag); } catch (e) { okNow(false, `비교 기준 앱을 꺼내지 못함(git show ${tag}:index.html) — ` + String(e.message).slice(0, 100)); return; }
  const B = await F.startStatic(baseHtml);
  async function run(label, b, isNew) {
    const relay = newRelay();
    const d = await dev('cmp-' + label, { base: b, relay, clockAt: T0 }); const { page } = d;
    if (isNew) { await F.pickStoreBySearch(page, b, F.SHOP, 0, F.SHOP); await F.finishRegBranch(page); } else await baselineRegister(page, b, F.SHOP);
    await F.dismissGuide(page);
    await F.putMeta(page, F.v1Seed(isNew ? {} : { termsAgreedVer: F.termsVerOfFile(baseHtml) })); await F.reloadUnlock(page);
    await F.addEmployee(page);
    const empId = (await F.readDb(page)).employees[0].id;
    await F.backupNowFile(d, F.PW);         // 서버 + 암호 건 내 보관 파일(이 기기에 저장)
    await F.doTopup(page, empId, '10000');
    const i0 = d.api.length;
    const out = { label };
    // 8일 뒤(서버 백업 정상: 잠금을 풀 때 자동 서버 백업이 돈다)
    await page.clock.setSystemTime(T0 + 8 * DAY);
    await F.reloadUnlock(page, { keepAsk: true }); await F.sleep(3500);
    out.winOpen = await winOpen(page);
    out.api = d.api.slice(i0).map(e => e.method + ' ' + e.path);
    await F.goHome(page); await F.sleep(300);
    out.home = await F.appText(page);
    out.banners = await page.locator('.banner').allInnerTexts().then(a => a.map(s => s.replace(/\s+/g, ' ')));
    await F.goSettings(page); await F.openCard(page, 'ledger');
    out.box = await page.locator('#guardState').innerText().then(s => s.replace(/\s+/g, ' ')).catch(() => '');
    out.summary = await F.cardSummary(page, 'ledger');
    out.hasEveryRow = (await page.locator('#guardEvery').count()) > 0;
    out.gs = await page.evaluate(() => { const g = window.__prepaidTestHooks.guardStatus(); return { level: g.level, head: g.head, sub: g.sub, why: g.why, rows: g.rows, summary: g.summary, banner: g.banner, deviceNote: g.deviceNote, note: g.note, snoozable: g.snoozable }; });
    // [지금 백업하기] 고르기 창의 진한 버튼
    await page.locator('[data-a="backup-now"]').first().click(); await page.waitForSelector('.choice-modal [data-val="share"]', { timeout: 40000 });
    const bi = await winInfo(page);
    out.pick = { prim: primOf(bi), order: bi.btns.map(x => x.val) };
    await page.keyboard.press('Escape'); await F.sleep(200);
    // 손님 화면 글자
    await F.lockNow(page); await F.sleep(300);
    out.cust = await F.appText(page);
    out.dbKeys = Object.keys((await F.readDb(page)).meta).sort();
    await d.ctx.close();
    return out;
  }
  const old = await run('base', B.base, false);
  const cur = await run('now', base, true);
  B.srv.close();
  ok(!cur.winOpen && !old.winOpen, `§8 서버 백업이 정상인 등록 가게: 잠금을 풀어도 새 창 없음(새 앱 ${cur.winOpen} / ${tag} ${old.winOpen})`);
  okNow(JSON.stringify(cur.api) === JSON.stringify(old.api), `§8 잠금 해제 뒤 /api 요청 목록·순서가 ${tag}와 같다 — 지금 ${JSON.stringify(cur.api)} / 기준 ${JSON.stringify(old.api)}`);
  okNow(cur.home === old.home && JSON.stringify(cur.banners) === JSON.stringify(old.banners), `§8 홈 글자·홈 알림 줄이 같다 — ${JSON.stringify([cur.banners, old.banners])}`);
  okNow(cur.cust === old.cust, '§8 손님 화면 글자가 같다');
  // L3: 달라도 되는 것은 §6 낱말 치환뿐 — 옛 글자를 표(lib/lf3-terms.mjs)로 바꾼 뒤 정확히 같은지 본다(서버 줄 이름 '서버 자동 백업'→'서버 백업', '내 보관 백업'→'백업 파일' 등)
  okNow(JSON.stringify(cur.gs) === JSON.stringify(lf3MapJson(old.gs)) && cur.box === lf3Map(old.box) && cur.summary === lf3Map(old.summary), `§8 백업 파일 카드 상태 상자(제목·줄·요약·판정)가 같다 — 옛 글자는 §6 낱말 치환표를 거친 뒤 비교 — ${JSON.stringify([cur.box, lf3Map(old.box)])}`);
  ok(JSON.stringify(cur.pick.prim) === '["share"]' && JSON.stringify(old.pick.prim) === '["share"]' && cur.pick.order.join() === old.pick.order.join(), `§8 [지금 백업하기] 고르기 창: 진한 버튼 = 보내기, 순서 같음 — ${JSON.stringify([cur.pick, old.pick])}`);
  okNow(!cur.hasEveryRow, '§4.3 서버 백업이 정상인 등록 가게의 카드에는 "백업 알림" 줄이 없다');
  const added = cur.dbKeys.filter(k => !old.dbKeys.includes(k)), removed = old.dbKeys.filter(k => !cur.dbKeys.includes(k));
  okNow(JSON.stringify(added) === JSON.stringify(['autoCloudBackup']) && removed.length === 0, `§1 새 최상위 meta 키는 없다(켜는 절차의 autoCloudBackup 하나만 L1에서 생김) — 더함 ${JSON.stringify(added)} / 뺌 ${JSON.stringify(removed)}`);
});

// ══ multi: §4.5 ══
await R.scenario('multi', async () => {
  const d = await localDev('multi', T0 + DAY); const { page } = d;
  await F.unlock(page, { keepAsk: true });
  const files = [];
  // 서로 다른 시각의 암호 건 파일 세 개(내용도 다르게 — 기록이 늘어 간다)
  for (let i = 0; i < 3; i++) {
    await page.clock.setSystemTime(T0 + (2 + i) * DAY);
    if (i > 0) await F.doTopup(page, LFX.empId, String(1000 * (i + 1)));
    const n0 = d.files.length;
    const b = await F.backupNowFile(d, F.PW);
    files.push(b.file);
    okNow(!!b.file && d.files.length === n0 + 1, `준비: 백업 파일 ${i + 1}`);
  }
  const hdr = f => JSON.parse(f.text).exportedAt;
  const [fa, fb, fc] = files;
  ok(hdr(fa) < hdr(fb) && hdr(fb) < hdr(fc), `준비: 세 파일의 시각이 차례로 늘어난다 — ${files.map(hdr).join(' < ')}`);
  const cur = JSON.parse(fc.text);
  // 하루 넘게 미래인 시각의 가짜 최신 파일
  const fut = JSON.stringify({ ...cur, exportedAt: T0 + 20 * DAY });
  const bufOf = (name, text) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text, 'utf8') });
  const NAME = '최신<b>굵게</b>.json';
  const multiSeen = [];
  const open = async (set, { pass = true } = {}) => {
    await F.goSettings(page); await F.openCard(page, 'ledger');
    // L3: [백업 파일로 되찾기]는 "어디에서 되찾을까요?" 창 없이 곧장 파일 고르기
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.locator('[data-a="guard-restore"]').click()]);
    multiSeen.push(chooser.isMultiple());
    await chooser.setFiles(set);
    if (pass && await page.waitForSelector('#keyPass1', { timeout: 8000 }).then(() => true, () => false)) { await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]'); }
    await page.waitForSelector('.choice-modal [data-val="cancel"]', { timeout: 20000 });
  };
  // 입력창이 여러 파일을 받는다
  await open([bufOf('가.json', fb.text), bufOf(NAME, fc.text), bufOf('나.json', fa.text)]);
  let ct = await F.choiceText(page); const html = await page.locator('.choice-modal').innerHTML();
  ok(ct.includes('고른 3개 중 가장 최근 파일: ' + NAME), `§4.5 비교 창 첫 줄 "고른 ○개 중 가장 최근 파일: 이름 (시각)" — 순서와 상관없이 최신 — ${JSON.stringify(ct.slice(0, 200))}`);
  ok(html.includes('&lt;b&gt;굵게&lt;/b&gt;') && !(await page.locator('.choice-modal b', { hasText: /^굵게$/ }).count()), '§4.5 파일 이름은 글자 그대로(esc) — <b>가 굵은 글씨로 해석되지 않는다');
  const firstLine = (await page.locator('.choice-modal .choice-line').first().innerText()).replace(/\s+/g, ' ');
  ok(firstLine.startsWith('고른 3개 중 가장 최근 파일'), `§4.5 그 줄이 비교 창의 첫 줄 — ${JSON.stringify(firstLine)}`);
  await F.pickVal(page, 'cancel'); await F.sleep(300);
  // 미래 시각 파일은 무시
  await open([bufOf('가.json', fb.text), bufOf('미래.json', fut), bufOf('나.json', fa.text)]);
  ct = await F.choiceText(page);
  ok(ct.includes('고른 3개 중 가장 최근 파일: 가.json') && !ct.includes('고른 3개 중 가장 최근 파일: 미래.json'), `§4.5 하루 넘게 미래인 시각의 파일은 믿지 않는다 — ${JSON.stringify(ct.slice(0, 160))}`);
  await F.pickVal(page, 'cancel'); await F.sleep(300);
  // 하나만 고르면 줄이 없다
  await open([bufOf('하나.json', fb.text)]);
  ct = await F.choiceText(page);
  ok(!ct.includes('고른 ') && ct.includes('백업 시각'), `§4.5 파일 하나만 고르면 예전과 같다(첫 줄 없음) — ${JSON.stringify(ct.slice(0, 120))}`);
  await F.pickVal(page, 'cancel'); await F.sleep(300);
  // 안전 사본 이름에 시분
  await open([bufOf('가.json', fb.text), bufOf('나.json', fa.text)]);
  const nf = d.files.length;
  await F.pickVal(page, 'go');
  await page.waitForSelector('.choice-modal [data-val="ok"]', { timeout: 30000 }).catch(() => {});
  const snapName = (d.files[nf] || {}).name || '';
  ok(/^밥장부_되돌리기전_(사본|잠긴사본)_\d{4}-\d{2}-\d{2}_\d{4}\.json$/.test(snapName), `§4.5 안전 사본 파일 이름에 시분 — ${JSON.stringify(snapName)}`);
  if (await page.locator('.choice-modal [data-val="ok"]').count()) await F.pickVal(page, 'ok');
  await F.sleep(400);
  // 잠금 화면(복구) 길은 파일 하나 — 여러 개가 와도 첫 파일만
  await F.lockNow(page);
  await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]');
  await page.locator('[data-a="pin-forgot"]').click(); await page.waitForSelector('[data-a="pin-forgot-restore"]', { timeout: 8000 });
  await page.locator('[data-a="pin-forgot-restore"]').click(); await page.waitForSelector('#keyPass1');
  await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('.choice-modal [data-val="pick"]', { timeout: 20000 });
  const [ch2] = await Promise.all([page.waitForEvent('filechooser', { timeout: 15000 }), F.pickVal(page, 'pick')]);
  ok(ch2.isMultiple() === false && multiSeen.length >= 1 && multiSeen.every(x => x === true), `§4.5(3차) 파일 고르기 창: 설정의 되찾기는 여러 파일(multiple), 잠금 화면 복구 길은 한 파일만 — 설정 ${JSON.stringify(multiSeen)} / 복구 ${ch2.isMultiple()}`);
  await ch2.setFiles([bufOf('복구-먼저.json', fa.text)]);
  await page.waitForSelector('.choice-modal [data-val="cancel"], .choice-modal [data-val="go"], #keyPass1', { timeout: 25000 });
  if (await page.locator('#keyPass1').count()) { await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]'); await page.waitForSelector('.choice-modal [data-val="cancel"], .choice-modal [data-val="go"]', { timeout: 25000 }); }
  ct = await F.choiceText(page);
  ok(!ct.includes('고른 ') && !ct.includes('가장 최근 파일'), `§4.5 잠금 화면(복구) 길은 지금처럼 파일 하나 — 새 문장 없음 — ${JSON.stringify(ct.slice(0, 160))}`);
  ok(ct.includes(`→ 백업 ${LFX.txs}건`), `§4.5 복구 길은 고른 파일(기록 ${LFX.txs}건짜리 가장 오래된 것)을 연다 — ${JSON.stringify(ct.slice(0, 160))}`);
  await F.pickVal(page, 'cancel').catch(() => {});
  okNow(d.errors.length === 0, 'multi: 페이지 예외 0' + (d.errors[0] ? ' — ' + d.errors[0] : ''));
  await d.ctx.close();
});

// ══ multi2: L6 — 여러 파일을 고를 때 이 기기에서 열 수 있는 파일(암호 건·암호 없는 장부)을 먼저 ══
//   잠긴 파일(되돌리기 전 안전 사본 등)이 시각이 더 새것이어도 먼저 뽑히지 않는다. 그런 파일이 하나도 없을 때만 잠긴 파일 가운데 가장 최근 것.
//   잠긴 파일은 겉(type·exportedAt)만 같은 모양으로 만든다 — 고르는 쪽은 겉만 읽는다. 건너뛴 것이 있으면 비교 창 첫 줄에 알린다.
await R.scenario('multi2', async () => {
  const bufOf = (name, text) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text, 'utf8') });
  const mk = d0 => d0.page;
  const d = await localDev('multi2', T0 + DAY); const { page } = d;
  await F.unlock(page, { keepAsk: true });
  await page.clock.setSystemTime(T0 + 2 * DAY);
  const b = await F.backupNowFile(d, F.PW);
  const pass = b.file.text;
  okNow(!!b.file, '준비: 암호 건 백업 파일');
  const locked = (at, tag) => JSON.stringify({ type: 'prepaid-locked-backup', exportedAt: at, tag });
  const NAME = '안전<b>굵게</b>.json';
  // ① 새 기기: [암호 건 파일(옛 시각) + 잠긴 파일(새 시각)] → 암호 칸이 나오고 되찾기가 끝까지 간다
  const fresh = await dev('multi2-fresh', { clockAt: T0 + 5 * DAY, relay: newRelay() }); const fp = fresh.page;
  await fp.goto(base + '?e2e=1', { waitUntil: 'load' });
  await fp.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName', { timeout: 15000 });
  if (await fp.locator('[data-a="setup-welcome-start"]').count()) await fp.click('[data-a="setup-welcome-start"]');
  await fp.waitForSelector('#setupLocalName');
  const [ch] = await Promise.all([fp.waitForEvent('filechooser', { timeout: 8000 }), fp.click('[data-a="welcome-restore"]')]);
  await ch.setFiles([bufOf(NAME, locked(T0 + 4 * DAY, 'L')), bufOf('암호건.json', pass)]);
  const askedPass = await fp.waitForSelector('#keyPass1', { timeout: 8000 }).then(() => true, () => false);
  ok(askedPass, '§L6 ① 새 기기: 암호 건 파일(옛 시각)과 잠긴 파일(새 시각)을 함께 고르면 백업 암호 칸이 나온다(잠긴 파일이 뽑히지 않는다)');
  if (askedPass) { await fp.fill('#keyPass1', F.PW); await fp.click('[data-a="pass-ok"]'); }
  const gotCompare = await fp.waitForSelector('.choice-modal [data-val="go"]', { timeout: 20000 }).then(() => true, () => false);
  let ct = gotCompare ? await F.choiceText(fp) : '';
  const html1 = gotCompare ? await fp.locator('.choice-modal').innerHTML() : '';
  ok(gotCompare && ct.includes('고른 2개 중 가장 최근 파일: 암호건.json') && ct.includes('잠긴 안전 사본 1개는 빼고 골랐어요.'), `§L6 ① 비교 창 첫 줄에 고른 파일과 "잠긴 안전 사본 1개는 빼고 골랐어요." — ${JSON.stringify(ct.slice(0, 170))}`);
  if (gotCompare) { await F.pickVal(fp, 'go'); ok(await fp.waitForSelector('.choice-modal [data-val="ok"]', { timeout: 20000 }).then(() => true, () => false), '§L6 ① 되찾기가 끝까지 간다([이 백업으로 되돌리기] 뒤 완료 창)'); }
  await page.clock.setSystemTime(T0 + 6 * DAY); // 잠긴 파일의 시각(T0+3·4일)이 '하루 넘게 미래'로 버려지지 않게
  // ② 같은 기기: [안전 사본 + 암호 건 파일] → 암호 건 파일이 뽑히고 첫 줄에 건너뛴 사실. 이름의 태그는 글자 그대로
  const open = async set => {
    await F.goSettings(page); await F.openCard(page, 'ledger');
    const [c] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.locator('[data-a="guard-restore"]').click()]);
    await c.setFiles(set);
    if (await page.waitForSelector('#keyPass1', { timeout: 8000 }).then(() => true, () => false)) { await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]'); }
    await page.waitForSelector('.choice-modal [data-val="cancel"], .choice-modal [data-val="go"]', { timeout: 20000 });
  };
  await open([bufOf(NAME, locked(T0 + 4 * DAY, 'L')), bufOf('<i>암호건</i>.json', pass)]);
  ct = await F.choiceText(page); const html2 = await page.locator('.choice-modal').innerHTML();
  ok(ct.includes('고른 2개 중 가장 최근 파일: <i>암호건</i>.json') && ct.includes('잠긴 안전 사본 1개는 빼고 골랐어요.'), `§L6 ② 같은 기기: 암호 건 파일이 뽑히고 첫 줄에 건너뛴 사실 — ${JSON.stringify(ct.slice(0, 170))}`);
  ok(html2.includes('&lt;i&gt;암호건&lt;/i&gt;') && !(await page.locator('.choice-modal i').count()), '§L6 ④ 파일 이름의 태그는 글자 그대로');
  const fl = (await page.locator('.choice-modal .choice-line').first().innerText()).replace(/\s+/g, ' ');
  ok(fl.startsWith('고른 2개 중 가장 최근 파일'), `§L6 ② 그 줄이 비교 창의 첫 줄 — ${JSON.stringify(fl)}`);
  await F.pickVal(page, 'cancel').catch(() => {}); await F.sleep(300);
  // ③ 잠긴 파일만 여러 개 → 그 가운데 가장 최근 것(지금과 같다), 건너뛴 말 없음
  // 고른 뒤에 한 번 더 읽는 파일이 뽑힌 파일이다 — 읽은 파일 이름을 기록해 마지막 것을 본다(형식이 틀린 잠긴 파일은 안내 창으로 끝난다)
  await page.evaluate(() => { window.__reads = []; const o = File.prototype.text; File.prototype.text = function () { window.__reads.push(this.name); return o.call(this); }; });
  await F.goSettings(page); await F.openCard(page, 'ledger');
  const [c3] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.locator('[data-a="guard-restore"]').click()]);
  await c3.setFiles([bufOf('옛.json', locked(T0 + 3 * DAY, 'old')), bufOf(NAME, locked(T0 + 4 * DAY, 'new'))]);
  await page.waitForSelector('.choice-modal', { timeout: 8000 }).catch(() => {}); await F.sleep(300);
  const reads = await page.evaluate(() => window.__reads);
  ok(reads.length === 3 && reads[2] === NAME, `§L6 ③ 잠긴 파일만 여러 개면 그 가운데 가장 최근 것을 연다(지금과 같다) — 읽은 순서 ${JSON.stringify(reads)}`);
  okNow(d.errors.length === 0 && fresh.errors.length === 0, 'multi2: 페이지 예외 0');
  await d.ctx.close(); await fresh.ctx.close();
});

R.sc = '전체';
for (const d of devices) okNow(d.errors.length === 0, `${d.name}: 페이지 예외 없음` + (d.errors[0] ? ' — ' + d.errors[0] : ''));
okNow(devices.every(d => d.leaks.length === 0), '목 밖 호스트로 나간 요청 0건');
const unexpected = relays.flatMap(r => r.st.unexpected);
okNow(unexpected.length === 0, '목이 모르는 /api 경로 0건' + (unexpected[0] ? ' — ' + unexpected.slice(0, 3).join(', ') : ''));
await browser.close(); srv.close();
F.assertNoAsk(R, 0, '방금 만든 장부라 주 1회 창이 뜰 일이 없다');
process.exit(R.finish());
