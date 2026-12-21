// 실행: node harness/devmove.e2e.mjs        (부분: ONLY=gap,tap,move-local,move-reg · 앱 사본: APP_HTML=<index.html> — 새 단언이 수정 전 앱에서 실패하는지 볼 때)
// LF-4(L4, 2026-12-22 — 계약서 .claude/reviews/local-first-2026-12/LF-contract.md §7) — "한 대에서만": 갈라진 장부 경고 + [다른 기기로 옮기기].
//   gap     §7.1 되찾기 비교 창의 "이 기기에만 있는 기록 ○건이 사라져요." — 두 기기가 따로 적은 뒤 서로의 파일 / 조상 파일 / 자손 파일(경고 없음) / 빈 기기 /
//           id 없는 거래가 든 옛 파일(검사를 통째로 건너뜀 — 거짓 경고 없음) / 손님만 다른 경우(한 줄만, 진한 버튼 그대로) / 서버 백업 길 / 잠금 화면 복구 길(건수 줄만)
//   tap     L2 창 보강: 주 1회 백업 창은 뜬 뒤 0.5초 동안 버튼 탭을 받지 않는다(다른 선택 창은 그대로)
//   move    §7.2 [다른 기기로 옮기기] — 등록하지 않은 가게(move-local)·등록 가게(move-reg) 각각:
//           얼린 뒤 만든 파일에 직전 기록이 다 있음(저장이 한창인 채로 시작해도) / 옮기는 중 모든 기록 동작을 강제로 불러도 저장 바이트 변화 0 /
//           화면 막이(체크 칸 되돌림·창 안 열림) / [백업 파일 만들기]를 눌러도 서버 백업 요청 0 / 손님 화면에 요청 입구 없음 / 되찾기 버튼 막힘 /
//           [옮겼어요] → 등록 해제 요청 0·새 기기 정상(소유 증명 통과) / [옮기기 취소] → 다시 기록 / 새로 고침·비밀번호 다시 정하기 뒤에도 옮기는 중 유지 /
//           백업 파일·서버 백업에 deviceMove 없음 / 이상한 모양의 deviceMove 값은 버려짐 / 옮기는 중 주 1회 창 없음 / 잠금 화면 허용 목록 불변
// 모든 /api/**는 계약을 강제하는 목(harness/lib/mock-relay.mjs)이 받는다. 판정에 document.body.textContent를 쓰지 않는다.
import { chromium } from 'playwright';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';

const APP_HTML = process.env.APP_HTML || '';
const { base, srv } = await F.startStatic(APP_HTML);
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('devmove.e2e — 갈라진 장부 경고 · [다른 기기로 옮기기]');
const { ok } = R;
const okNow = R.now;
const browser = await chromium.launch();
const sleep = F.sleep, DAY = F.DAY, HOUR = 3600000;
const sleepMs = sleep;
const NOSHARE = 'try{Object.defineProperty(Navigator.prototype,"share",{value:undefined,configurable:true});Object.defineProperty(Navigator.prototype,"canShare",{value:undefined,configurable:true})}catch(e){}';

const relays = []; const devices = [];
const newRelay = (st) => { const r = makeRelay({ rows: F.ROWS }); if (st) r.importState(st); relays.push(r); return r; };
async function dev(name, opts = {}) {
  const relay = opts.relay || newRelay(opts.relayState); const d = await F.newDevice(browser, opts.base || base, name, { relay, init: NOSHARE, ...opts });
  d.relay = relay; devices.push(d); return d;
}
const winInfo = page => page.evaluate(() => {
  const m = document.querySelector('.choice-modal'); if (!m) return null;
  return { title: (m.querySelector('#choiceTitle') || {}).innerText || '', text: m.innerText.replace(/\s+/g, ' '), lines: [...m.querySelectorAll('.choice-line')].map(e => e.innerText.replace(/\s+/g, ' ').trim()), btns: [...m.querySelectorAll('[data-a="choice-pick"]')].map(b => ({ val: b.dataset.val, label: b.innerText.replace(/\s+/g, ' ').trim(), prim: /btn-primary/.test(b.className) })) };
});
const primOf = info => (info && info.btns.filter(b => b.prim).map(b => b.val)) || [];
const bufOf = (name, text) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text, 'utf8') });
const metaOf = async page => (await F.readDb(page)).meta;
// 저장소 바이트 비교용 — 직원·거래·meta(기기 전용 시각 값 포함)를 키 순서대로 문자열로
const snap = async page => { const db = await F.readDb(page); const sortObj = o => Array.isArray(o) ? o.map(sortObj) : (o && typeof o === 'object') ? Object.fromEntries(Object.keys(o).sort().map(k => [k, sortObj(o[k])])) : o; return JSON.stringify(sortObj(db)); };
const coreOf = (fileText, pw = F.PW) => { const f = F.openPassFile(fileText, pw); return f && f.core; };
const toastNow = F.toastText;

// ══ 고정 자료 ══
// 등록하지 않은 가게(이 기기에서만 쓰기) — 직원 1명(홍길동 3만 원 개설) · 백업 암호를 정해 파일을 한 번 만든 상태(암호는 기기가 기억한다)
async function buildLocal(name = '데모식당') {
  const d = await dev('fixture-local', {});
  await F.finishLocalByName(d.page, base, name); await F.dismissGuide(d.page);
  await F.putMeta(d.page, F.v1Seed()); await F.reloadUnlock(d.page);
  await F.addEmployee(d.page);
  const b = await F.backupNowFile(d, F.PW);
  const db = await F.readDb(d.page);
  const out = { state: await d.ctx.storageState({ indexedDB: true }), empId: db.employees[0].id, txs: db.transactions.length, file: b.file ? b.file.text : '', errs: [...d.errors, ...d.consoleErrors] };
  await d.ctx.close(); return out;
}
const LOC = await buildLocal();
okNow(LOC.txs >= 1 && !!LOC.file && !LOC.errs.length, `준비: 등록하지 않은 가게(기록 ${LOC.txs}건·백업 파일 있음) — 오류 ${JSON.stringify(LOC.errs)}`);
// 등록 가게(서버 백업 한 번 올라간 상태) — 직원 1명
const REG = await F.buildRegisteredFixture(browser, base, makeRelay, { afterBackupTopup: false });
okNow(!!REG.passFile && !REG.problems.length, `준비: 등록 가게(서버 백업·암호 건 파일 있음) — 오류 ${JSON.stringify(REG.problems)}`);
async function open(state, name, extra = {}) {
  const d = await dev(name, { storageState: state, ...extra }); await d.page.goto(base + '?e2e=1'); await F.unlock(d.page); return d;
}
const localDev = name => open(LOC.state, name);
const regDev = (name, relayState) => open(REG.state, name, { relayState: relayState || REG.relayState });

// 설정의 [백업 파일로 되찾기] → 파일 고르기 → (암호) → 비교 창. 돌려주는 것: { info(비교 창), pass }
async function compareFromFile(d, fileText, { pw = F.PW, name = 'f.json' } = {}) {
  const { page } = d;
  await F.goSettings(page); await F.openCard(page, 'ledger');
  const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 15000 }), page.locator('[data-a="guard-restore"]').click()]);
  await ch.setFiles([bufOf(name, fileText)]);
  await page.waitForSelector('#keyPass1, .choice-modal [data-val="go"], .choice-modal [data-val="cancel"]', { timeout: 25000 });
  if (await page.locator('#keyPass1').count()) { await page.fill('#keyPass1', pw); await page.click('[data-a="pass-ok"]'); await page.waitForSelector('.choice-modal [data-val="go"], .choice-modal [data-val="cancel"]', { timeout: 25000 }); }
  return winInfo(page);
}
const finishRestore = async (page, val) => { await F.pickVal(page, val); await sleep(400); };

// ══ gap: §7.1 ══
await R.scenario('gap', async () => {
  const A = await localDev('gapA'), B = await localDev('gapB');
  await F.doTopup(A.page, LOC.empId, '10000'); await F.doTopup(B.page, LOC.empId, '20000');
  const fa = (await F.backupNowFile(A, F.PW)).file.text, fb = (await F.backupNowFile(B, F.PW)).file.text;
  const nA = (await F.readDb(A.page)).transactions.length, nB = (await F.readDb(B.page)).transactions.length;
  ok(nA === LOC.txs + 1 && nB === LOC.txs + 1, `준비: 두 기기가 같은 백업에서 따로 한 건씩 적었다(${LOC.txs}건 → A ${nA} · B ${nB})`);

  // ① 두 기기가 따로 적은 장부 — 서로의 파일
  let i = await compareFromFile(A, fb);
  ok(!!i && i.text.includes('이 기기에만 있는 기록 1건이 사라져요.'), `§7.1 따로 적은 장부: "이 기기에만 있는 기록 1건이 사라져요." — ${JSON.stringify(i && i.text.slice(0, 260))}`);
  ok(!!i && i.text.includes('두 기기에서 따로 적은 장부로 보여요 — 합칠 수 없어요.'), '§7.1 따로 적은 장부: "두 기기에서 따로 적은 장부로 보여요 — 합칠 수 없어요."');
  ok(JSON.stringify(primOf(i)) === '["cancel"]', `§7.1 거래 건수가 같아도 진한 버튼이 [취소] — ${JSON.stringify(primOf(i))}`);
  ok(!!i && /이 기기에만 있는 기록 1건이 사라져요\./.test(i.lines.join('|')) && i.btns.some(b => b.val === 'go' && !b.prim), '§7.1 [그래도 되돌리기]는 진한 버튼이 아니다');
  const before = await snap(A.page);
  await finishRestore(A.page, 'cancel');
  ok((await snap(A.page)) === before, '§7.1 [취소] → 저장소 그대로');
  i = await compareFromFile(B, fa);
  ok(!!i && i.text.includes('이 기기에만 있는 기록 1건이 사라져요.') && JSON.stringify(primOf(i)) === '["cancel"]', '§7.1 반대 방향(B가 A의 파일)도 같다');
  await finishRestore(B.page, 'cancel');

  // ② 조상 파일(이 기기가 더 많음) — 줄 있음, "따로 적은" 줄은 없음
  i = await compareFromFile(A, LOC.file);
  ok(!!i && i.text.includes('백업이 지금보다 거래가 1건 적어요') && !i.text.includes('이 기기에만 있는 기록') && !i.text.includes('두 기기에서 따로 적은 장부') && JSON.stringify(primOf(i)) === '["cancel"]', `§7.1(보완 B) 조상 파일: "거래가 N건 적어요" 줄 하나만(같은 말 새 줄 없음), 진한 버튼 [취소] — ${JSON.stringify(i && i.text.slice(0, 260))}`);
  await finishRestore(A.page, 'cancel');

  // ③ 자손 파일(파일이 더 많음) — 경고 없음, 진한 버튼 그대로
  const C = await localDev('gapC');
  i = await compareFromFile(C, fa);
  ok(!!i && !i.text.includes('이 기기에만 있는') && JSON.stringify(primOf(i)) === '["go"]', `§7.1 자손 파일: 경고 줄 없음·진한 버튼 [이 백업으로 되돌리기] — ${JSON.stringify(i && i.text.slice(0, 200))} ${JSON.stringify(primOf(i))}`);
  await finishRestore(C.page, 'cancel');
  // 같은 파일 그대로(같은 장부) — 경고 없음
  i = await compareFromFile(A, fa);
  ok(!!i && !i.text.includes('이 기기에만 있는') && JSON.stringify(primOf(i)) === '["go"]', '§7.1 같은 장부의 파일: 경고 없음');
  await finishRestore(A.page, 'cancel');

  // ③b 갈라졌는데 건수는 지금이 더 많다(파일에만 있는 거래도 있다) — 두 줄 다 선다
  const D2 = await localDev('gapD');
  await F.doTopup(D2.page, LOC.empId, '1000'); await F.doTopup(D2.page, LOC.empId, '2000');
  i = await compareFromFile(D2, fb);
  ok(!!i && i.text.includes('백업이 지금보다 거래가 1건 적어요') && i.text.includes('이 기기에만 있는 기록 2건이 사라져요.') && i.text.includes('두 기기에서 따로 적은 장부로 보여요') && JSON.stringify(primOf(i)) === '["cancel"]', `§7.1(보완 B) 갈라졌고 건수도 적은 파일: 두 줄 다 — ${JSON.stringify(i && i.text.slice(0, 300))}`);
  await finishRestore(D2.page, 'cancel'); await D2.ctx.close();
  // ④ id 없는 거래가 든 옛 파일 — 검사를 통째로 건너뛴다(거짓 경고 없음)
  const core = coreOf(fb);
  const noId = JSON.parse(JSON.stringify(core)); noId.payload.transactions.forEach((t, k) => { if (k === 0) delete t.id; });
  i = await compareFromFile(A, JSON.stringify(noId));
  ok(!!i && !i.text.includes('이 기기에만 있는 기록'), `§7.1 id 없는 거래가 하나라도 있는 옛 파일은 검사를 건너뛴다(거짓 경고 없음) — ${JSON.stringify(i && i.text.slice(0, 240))}`);
  await finishRestore(A.page, 'cancel');
  // 같은 파일에서 id를 전부 남기면(수정 전 전제) 경고가 선다는 것도 확인 — 위 ①과 같은 일
  const allId = JSON.parse(JSON.stringify(core));
  i = await compareFromFile(A, JSON.stringify(allId));
  ok(!!i && i.text.includes('이 기기에만 있는 기록 1건이 사라져요.'), '§7.1 같은 파일에서 id가 모두 있으면 경고가 선다(건너뜀은 id 없는 경우만)');
  await finishRestore(A.page, 'cancel');

  // ⑤ 손님만 다른 경우(거래 없이 등록한 손님) — 한 줄만, 진한 버튼 그대로
  const G = await localDev('gapG');
  await F.addEmployee(G.page, { dept: '총무과', name: '김철수', open: '0' });
  const gdb = await F.readDb(G.page);
  ok(gdb.employees.length === 2 && gdb.transactions.length === LOC.txs, `준비: 거래 없이 등록한 손님 한 명(${gdb.employees.length}명·거래 ${gdb.transactions.length}건)`);
  i = await compareFromFile(G, LOC.file);
  ok(!!i && i.text.includes('이 기기에만 있는 손님 1명이 사라져요.') && !i.text.includes('이 기기에만 있는 기록') && JSON.stringify(primOf(i)) === '["go"]', `§7.1 손님만 다른 경우: 한 줄만, 진한 버튼은 그대로(돈 기록은 안 사라진다) — ${JSON.stringify(i && i.text.slice(0, 240))} ${JSON.stringify(primOf(i))}`);
  await finishRestore(G.page, 'cancel');

  // ⑥ 빈 기기 — 줄이 없다(처음 설정 화면의 되찾기)
  const E = await dev('gapE', {});
  await E.page.goto(base + '?e2e=1', { waitUntil: 'load' });
  await E.page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName', { timeout: 15000 });
  if (await E.page.locator('[data-a="setup-welcome-start"]').count()) await E.page.click('[data-a="setup-welcome-start"]');
  await E.page.waitForSelector('#setupLocalName', { timeout: 15000 });
  const [ch] = await Promise.all([E.page.waitForEvent('filechooser', { timeout: 8000 }), E.page.click('[data-a="welcome-restore"]')]);
  await ch.setFiles([bufOf('b.json', fb)]);
  await E.page.waitForSelector('#keyPass1', { timeout: 15000 }); await E.page.fill('#keyPass1', F.PW); await E.page.click('[data-a="pass-ok"]');
  await E.page.waitForSelector('.choice-modal [data-val="go"]', { timeout: 25000 });
  i = await winInfo(E.page);
  ok(!!i && !i.text.includes('이 기기에만 있는') && JSON.stringify(primOf(i)) === '["go"]', `§7.1 빈 기기에서는 아무 줄도 없다 — ${JSON.stringify(i && i.text.slice(0, 200))}`);
  await F.pickVal(E.page, 'cancel');

  // ⑦ 잠금 화면 복구 길 — 건수 줄만(새 문장 "두 기기에서 따로"·손님 줄은 더하지 않는다)
  await F.lockNow(A.page);
  await A.page.locator('[data-a="lock-to-pin"]').click(); await A.page.waitForSelector('[data-a="pin-key"]');
  await A.page.locator('[data-a="pin-forgot"]').click(); await A.page.waitForSelector('[data-a="pin-forgot-restore"]', { timeout: 8000 });
  await A.page.locator('[data-a="pin-forgot-restore"]').click(); await A.page.waitForSelector('#keyPass1');
  await A.page.fill('#keyPass1', F.PW); await A.page.click('[data-a="pass-ok"]');
  await A.page.waitForSelector('.choice-modal [data-val="pick"]', { timeout: 20000 });
  const [ch2] = await Promise.all([A.page.waitForEvent('filechooser', { timeout: 15000 }), F.pickVal(A.page, 'pick')]);
  await ch2.setFiles([bufOf('복구.json', fb)]);
  await A.page.waitForSelector('.choice-modal [data-val="cancel"], .choice-modal [data-val="go"], #keyPass1', { timeout: 25000 });
  if (await A.page.locator('#keyPass1').count()) { await A.page.fill('#keyPass1', F.PW); await A.page.click('[data-a="pass-ok"]'); await A.page.waitForSelector('.choice-modal [data-val="cancel"], .choice-modal [data-val="go"]', { timeout: 25000 }); }
  i = await winInfo(A.page);
  ok(!!i && i.text.includes('이 기기에만 있는 기록 1건이 사라져요.') && !i.text.includes('두 기기에서 따로 적은 장부') && !i.text.includes('손님'), `§7.1 잠금 화면 복구 길: 건수 줄만 — 새 설명 문장 없음 — ${JSON.stringify(i && i.text.slice(0, 260))}`);
  ok(JSON.stringify(primOf(i)) === '["cancel"]', '§7.1 복구 길에서도 진한 버튼은 [취소](기록이 사라지는 되찾기)');
  await F.pickVal(A.page, 'cancel').catch(() => {});
  for (const d of [A, B, C, G, E]) await d.ctx.close();
});

// ── 서버 백업 길 ──
await R.scenario('gap-server', async () => {
  const d = await regDev('gapS'); const { page } = d;
  const empId = REG.empId;
  await F.doTopup(page, empId, '10000');   // 서버 백업 뒤 이 기기에서만 적은 한 건
  await F.goSettings(page); await F.openCard(page, 'cloud');
  await page.locator('[data-a="cloud-restore"]').click();
  await page.waitForSelector('.choice-modal [data-val="go"], .choice-modal [data-val="cancel"]', { timeout: 30000 });
  const i = await winInfo(page);
  ok(!!i && i.text.includes('백업이 지금보다 거래가 1건 적어요') && !i.text.includes('이 기기에만 있는 기록') && JSON.stringify(primOf(i)) === '["cancel"]', `§7.1 서버 백업에서 되찾을 때도 같은 규칙(순수한 조상이면 "거래가 적어요" 한 줄)·진한 버튼 [취소] — ${JSON.stringify(i && i.text.slice(0, 240))}`);
  await F.pickVal(page, 'cancel'); await sleep(300);
  await d.ctx.close();
});

// ══ tap: L2 창 보강 — 주 1회 백업 창 0.5초 ══
await R.scenario('tap', async () => {
  const T0 = Date.now(); const at = T0 + 8 * DAY;
  const d = await dev('tap', { storageState: LOC.state, clockAt: at }); const { page } = d;
  await page.goto(base + '?e2e=1');
  await F.putMeta(page, { backupNag: { told: true }, lastBackupAt: null, ownBackupWhere: undefined });
  // 새 기록(백업 뒤)이 있고 오래된 가게 — 잠금을 풀면 창이 뜬다. 뜨는 순간(≤5ms 간격으로 지켜본다)에 탭 두 번: 곧바로, 300ms 뒤.
  const WINT = F.ASK_TITLE;
  await page.reload({ waitUntil: 'load' });
  await page.evaluate(t => { window.__tapRes = null; const iv = setInterval(() => { const e = document.querySelector('.choice-modal #choiceTitle'); if (e && e.innerText.includes(t)) { clearInterval(iv); const t0 = Date.now(); const b = () => document.querySelector('.choice-modal [data-a="choice-pick"][data-val="later"]'); b() && b().click(); const o1 = !!document.querySelector('.choice-modal #choiceTitle'); setTimeout(() => { b() && b().click(); window.__tapRes = { o1, o2: !!document.querySelector('.choice-modal #choiceTitle'), el: Date.now() - t0 }; }, 300); } }, 5); }, WINT);
  await F.unlock(page, { keepAsk: true });
  await page.waitForFunction(() => !!window.__tapRes, null, { timeout: 15000 });
  const r = await page.evaluate(() => window.__tapRes);
  ok(r.o1 && r.o2, `L2 보강: 뜬 직후 0.5초 안의 탭(0ms·300ms)은 버튼을 누르지 않는다 — 창이 그대로 ${JSON.stringify(r)}`);
  const nagBefore = (await F.readDb(page)).meta.backupNag || {};
  await sleep(700);
  await page.locator('.choice-modal [data-val="later"]').click(); await sleep(400);
  ok(!(await F.askOpen(page)), 'L2 보강: 0.5초가 지난 뒤의 탭은 정상으로 들어간다([나중에] → 창이 닫힌다)');
  const nagAfter = (await F.readDb(page)).meta.backupNag || {};
  ok(nagAfter.laterUntil > nagBefore.laterUntil, `L2 보강: 창의 때·기본 버튼·문구는 그대로 — [나중에]가 하루로 적힌다 ${JSON.stringify([nagBefore.laterUntil, nagAfter.laterUntil])}`);
  // 다른 선택 창은 그대로 — 뜨자마자 눌러도 닫힌다
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="devmove-start"]').click().catch(() => {});
  const other = await page.waitForSelector('.choice-modal', { timeout: 5000 }).then(() => true, () => false);
  if (other) {
    const closed = await page.evaluate(() => { const b = document.querySelector('.choice-modal [data-a="choice-pick"][data-val="cancel"]'); if (!b) return null; b.click(); return !document.querySelector('.choice-modal'); });
    ok(closed === true, `L2 보강: 다른 선택 창(옮기기 설명 창)은 뜨자마자 눌러도 그대로 닫힌다 — ${closed}`);
  } else ok(false, '준비: [다른 기기로 옮기기] 설명 창이 뜬다');
  okNow(d.errors.length === 0 && d.consoleErrors.length === 0, 'tap: 페이지 예외·콘솔 오류 0' + (d.consoleErrors[0] ? ' — ' + d.consoleErrors[0] : ''));
  await d.ctx.close();
});


// ══ move: §7.2 — 등록하지 않은 가게(local)·등록 가게(reg) 각각 ══
const callF = (page, name, ...args) => Promise.race([new Promise(r => setTimeout(() => r({ ok: false, err: 'timeout(창이 떠서 답을 기다리는 함수?)' }), 20000)), page.evaluate(async ([n, a]) => { try { const r = await window.__prepaidTestHooks.devMoveForce.call(n, ...a); return { ok: true, r: r === undefined ? null : (typeof r === 'object' ? JSON.stringify(r) : r) }; } catch (e) { return { ok: false, err: String((e && e.message) || e) }; } }, [name, args])]);
// 창을 띄우는 함수(holdReturn·holdNewCode)는 답을 기다리지 않고 시작한다 — 창에 답한 뒤 끝을 기다린다.
const startF = (page, name, ...args) => page.evaluate(([n, a]) => { window.__forced = (async () => { try { await window.__prepaidTestHooks.devMoveForce.call(n, ...a); return 'done'; } catch (e) { return 'err:' + String((e && e.message) || e); } })(); return true; }, [name, args]);
const endF = page => page.evaluate(() => window.__forced);
const dbPut = (page, store, obj) => page.evaluate(([st, o]) => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const t = r.result.transaction(st, 'readwrite'); t.objectStore(st).put(o); t.oncomplete = () => res(true); t.onerror = () => rej(t.error); }; }), [store, obj]);
const memOf = page => page.evaluate(() => { const H = window.__prepaidTestHooks; return { tx: [...H.txOrder()].sort(), emp: H.custActive().map(e => e.id).sort() }; });
async function memMatchesDb(page) { const m = await memOf(page), db = await F.readDb(page); return JSON.stringify(m.tx) === JSON.stringify(db.transactions.map(t => t.id).sort()) && JSON.stringify(m.emp) === JSON.stringify(db.employees.filter(e => !e.isDeleted).map(e => e.id).sort()); }
async function sealSetup(page, pubKey) {
  await page.evaluate(async pk => {
    const b2u = s => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
    const u2b = b => { const u = new Uint8Array(b); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); };
    const pub = await crypto.subtle.importKey('spki', b2u(pk).buffer, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    window.__pnSeal = async items => {
      const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(JSON.stringify({ v: 1, items })));
      const raw = await crypto.subtle.exportKey('raw', aes);
      return { alg: 'RSA-OAEP-2048+AES-256-GCM', encKey: u2b(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, raw)), iv: u2b(iv), ct: u2b(ct) };
    };
    window.__pnHash = async items => { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(items.map(i => i.name + '|' + i.dept + '|' + Number(i.amount)).sort().join('\n'))); return Array.from(new Uint8Array(d)).map(x => x.toString(16).padStart(2, '0')).join(''); };
  }, pubKey);
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const lastFile = d => d.files[d.files.length - 1];

// 옮기는 중이 아닌 기기에 기록 재료를 마련한다(옮기기 전에): 손님 셋·사용 기록·숨긴 손님·전화번호·임시 저장·(등록 가게) 직접 전달 명단.
async function prep(d, reg) {
  const { page } = d; const ids = { main: reg ? REG.empId : LOC.empId };
  await F.addEmployee(page, { dept: '총무과', name: '김철수', open: '10000' });
  await F.addEmployee(page, { dept: '총무과', name: '박영희', open: '0' });
  let db = await F.readDb(page);
  ids.kim = db.employees.find(e => e.name === '김철수').id; ids.park = db.employees.find(e => e.name === '박영희').id;
  await F.doUse(page, ids.main, '3000');
  db = await F.readDb(page); ids.useTx = db.transactions.find(t => t.type === 'use').id;
  const t0 = Date.now();
  await dbPut(page, 'employees', { id: 'emp-hidden-1', org: '', orgKind: '', dept: '총무과', name: '숨김손님', note: '', isDeleted: true, phone: '', phoneConsent: false, yearMonth: '', createdAt: t0, updatedAt: t0 });
  ids.hidden = 'emp-hidden-1';
  await F.reloadUnlock(page);
  const sp = await callF(page, 'setPhone', ids.kim, '01012345678'); await callF(page, 'setPhoneConsent', ids.kim, true);
  ok(sp.ok, `${reg ? 'reg' : 'local'} 준비: 전화번호·문자 동의 한 명 — ${JSON.stringify(sp)}`);
  // 임시 저장 켜기(번호 주기) + 큐 한 건
  await page.evaluate(() => window.__prepaidTestHooks.hold.setFeature(true));
  await startF(page, 'holdEnable');
  await page.waitForSelector('.choice-modal [data-val="x"], .choice-modal [data-val="codes"]', { timeout: 8000 });
  await F.pickVal(page, 'x'); await endF(page);
  const day = new Date(Date.now() + 9 * HOUR).toISOString().slice(0, 10);
  await F.putMeta(page, { holdQueue: [{ id: 'pn-m1', employeeId: ids.main, amount: 1000, sig: PNG, at: Date.now(), day }] });
  await F.reloadUnlock(page);
  if (reg) {
    const meta = (await F.readDb(page)).meta;
    await sealSetup(page, meta.pubKey);
    const items = [{ name: '한여름', dept: '복지과', amount: 18000 }];
    const json = await page.evaluate(async ({ its, rid, shop }) => JSON.stringify({ v: 1, type: 'direct-transfer', transfer_id: 'tid-mv-1', restaurant_id: rid, restaurant_name: shop, institution: '광진구청', department: '복지과', year_month: '2026-12',
      summary: { total_amount: 18000, member_count: 1, batch_hash: await window.__pnHash(its) }, ciphertext: await window.__pnSeal(its) }), { its: items, rid: F.RID, shop: F.SHOP });
    const before = (await F.readDb(page)).transactions.map(t => t.id);
    await F.goSettings(page); await F.openCard(page, 'enroll-auto');
    await page.locator('#directTransferFile').setInputFiles(bufOf('mv.json', json));
    await sleep(2500);
    const after = await F.readDb(page);
    const nw = after.transactions.filter(t => !before.includes(t.id));
    ids.batchAt = nw.length ? Math.min(...nw.map(t => t.createdAt)) : 0;
    ids.sealedJson = json;
    ok(nw.length >= 1, `reg 준비: 직접 전달 명단 한 건이 장부에 들어갔다(거래 ${nw.length}건)`);
  }
  return ids;
}

const FORCED = (ids, reg) => [
  // [이름, 인자, 앞준비(창 상태)]
  ['saveTopup', [], { modal: { type: 'topup', id: ids.main }, fill: { '#topupAmount': '5000' } }],
  ['saveAdjust', [], { modal: { type: 'adjust', id: ids.main }, fill: { '#adjustBalance': '77000', '#adjustReason': '시험 조정' } }],
  ['saveEmployee', [], { modal: { type: 'employee', mode: 'add' }, fill: { '#empDept': '총무과', '#empName': '새손님', '#empOpen': '4000' } }],
  ['saveRenameGroup', [], { modal: { type: 'rename-group', label: '총무과' }, fill: { '#renameOrg': '', '#renameDept': '재무과' } }],
  ['executeCsvImport', [], { modal: { type: 'csv', rows: [{ org: '', dept: '시설과', name: '윤가람', amount: 12000, mode: 'new' }] } }],
  ['deleteEmployeeSoft', [ids.kim]], ['deleteEmployeeHard', [ids.park]], ['voidUsage', [ids.useTx]],
  ['restoreEmployee', [ids.hidden]], ['setPhone', [ids.kim, '01099998888']], ['setPhoneConsent', [ids.kim, false]], ['editEmployeePhone', [ids.kim]], ['clearEmployeePhone', [ids.kim]],
  ['undoBatch', [ids.batchAt || 1]], ['relayApprove', ['sid-x'], { modal: { type: 'inbox', items: [{ summary_id: 'sid-x', summary: { institution: '광진구청', department: '복지과', restaurant_id: F.RID, restaurant_name: F.SHOP, year_month: '2026-12', total_amount: 1, member_count: 1, batch_hash: 'x' }, ciphertext: { alg: 'x', encKey: 'x', iv: 'x', ct: 'x' }, status: 'PENDING' }] } }],
  ['holdConfirm', [['pn-m1']]], ['holdFillMissing', []],
  ['holdLockedWrite', [{ holdQueue: [] }]], ['holdDisable', []]
];


const SNAP_SKIP = new Set(['inboxCountCache', 'cloudBackupState']);   // 이 기기에서 저절로 바뀔 수 있는 기기 전용 값(기록과 무관)
const snapStrict = async page => { const db = await F.readDb(page); const meta = Object.fromEntries(Object.entries(db.meta).filter(([k]) => !SNAP_SKIP.has(k))); const sortObj = o => Array.isArray(o) ? o.map(sortObj) : (o && typeof o === 'object') ? Object.fromEntries(Object.keys(o).sort().map(k => [k, sortObj(o[k])])) : o; return JSON.stringify(sortObj({ ...db, meta })); };
const REASON = '옮기는 중이라 적을 수 없어요 — 홈 맨 위에서 [옮기기 취소]를 누르면 다시 쓸 수 있어요.';
const RESTORE_REASON = '옮기는 중에는 되찾을 수 없어요 — 먼저 [옮기기 취소]를 눌러 주세요.';
const BAR_TEXT = '다른 기기로 옮기는 중이에요 — 이 기기에서는 새 기록을 적을 수 없어요. (가게 정보·부서 목록을 고쳐도 새 기기에는 가지 않아요.)';
const clickA = (page, a, attrs = {}) => page.evaluate(([a2, at]) => { const b = document.createElement('button'); b.dataset.a = a2; Object.entries(at).forEach(([k, v]) => { b.dataset[k] = v; }); document.body.appendChild(b); b.click(); b.remove(); }, [a, attrs]);
const barOf = page => page.evaluate(() => { const b = document.querySelector('#devMoveBar'); if (!b) return null; return { text: b.innerText.replace(/\s+/g, ' ').trim(), btns: [...b.querySelectorAll('button')].map(x => x.innerText.trim()), first: b.parentElement && b.parentElement.firstElementChild === b, prims: b.querySelectorAll('.btn-primary').length }; });

// F.doTopup은 첫 묶음만 펼친다 — 등록 가게는 묶음이 여럿이라 모두 펼친 뒤 충전한다.
async function topupAll(page, empId, amount) {
  await F.goSettings(page); await F.openCard(page, 'employees');
  for (let g = 0; g < 8; g++) { const closed = page.locator('.mgr-head:has(.mgr-toggle:text("▶"))'); if (!(await closed.count())) break; await closed.first().click(); await sleep(150); }
  const tog = page.locator(`[data-a="toggle-emp"][data-id="${empId}"]`); await tog.waitFor({ timeout: 8000 });
  if ((await tog.getAttribute('aria-expanded')) !== 'true') await tog.click();
  await page.locator(`[data-a="topup"][data-id="${empId}"]`).first().click();
  await page.waitForSelector('#topupAmount'); await page.fill('#topupAmount', amount);
  await page.click('[data-a="save-topup"]'); await page.waitForFunction(() => !document.querySelector('#topupAmount'), null, { timeout: 8000 }).catch(() => {}); await sleep(500);
}
async function pickDeliver(d, how = 'save') {   // 보내기 창에서 [이 기기에 두기] → 파일 → 확인 창
  const { page } = d; const n0 = d.files.length;
  await page.waitForSelector('.choice-modal [data-val="save"]', { timeout: 60000 });
  await F.pickVal(page, how);
  const f = await F.waitFile(d, n0 + 1);
  await page.waitForSelector('.choice-modal [data-val="yes"], .choice-modal [data-val="sent"]', { timeout: 8000 }).catch(() => {});
  if (await page.locator('.choice-modal [data-val="yes"]').count()) await F.pickVal(page, 'yes');
  await sleep(500);
  return f;
}

async function moveSuite(kind) {
  const reg = kind === 'reg'; const K = kind;
  const d = reg ? await regDev('mv-' + K) : await localDev('mv-' + K); const { page } = d;
  const ids = await prep(d, reg);
  if (reg) { const m = (await F.readDb(page)).meta; await sealSetup(page, m.pubKey); const its = [{ name: '서다온', dept: '보건과', amount: 9000 }]; ids.sealedJson2 = await page.evaluate(async ({ its, rid, shop }) => JSON.stringify({ v: 1, type: 'direct-transfer', transfer_id: 'tid-mv-2', restaurant_id: rid, restaurant_name: shop, institution: '광진구청', department: '보건과', year_month: '2026-12', summary: { total_amount: 9000, member_count: 1, batch_hash: await window.__pnHash(its) }, ciphertext: await window.__pnSeal(its) }), { its, rid: F.RID, shop: F.SHOP }); }
  const dbPre = await F.readDb(page);
  ok(!dbPre.meta.deviceMove, `${K} 준비: 아직 옮기는 중이 아니다`);

  // ── 1. 저장이 한창인 채로 시작해도 파일과 장부가 같다 ──
  // 설명 창이 떠 있는 동안 충전 저장이 한창인 채로(해시가 3.5초 걸리게) [시작]을 누른다 — 얼리기는 그 저장이 끝나기를 기다렸다가 잠금을 잡고 얼린다.
  await F.goSettings(page);
  await startF(page, 'devMoveStart');
  await page.waitForSelector('.choice-modal [data-val="go"]', { timeout: 15000 });
  const expl0 = await winInfo(page);
  await page.evaluate(id => window.__prepaidTestHooks.devMoveForce.setModal({ type: 'topup', id }), ids.main);
  await page.fill('#topupAmount', '4000');
  await page.evaluate(() => { const o = crypto.subtle.digest.bind(crypto.subtle); crypto.subtle.digest = async function (...a) { if (window.__slowOnce) { window.__slowOnce = false; await new Promise(r => setTimeout(r, 3500)); } return o(...a); }; window.__slowOnce = true; window.__saveP = window.__prepaidTestHooks.devMoveForce.call('saveTopup'); setTimeout(() => document.querySelector('.choice-modal [data-val=\"go\"]').click(), 200); });
  const apiBeforeMove = d.api.length;
  const expl = expl0;
  ok(!!expl && expl.title === '다른 기기로 옮길까요?' && expl.lines.join(' | ') === '① 이 기기에서 백업 파일을 만들어 보내요 | ② 새 기기에서 [백업 파일로 되찾기] | ③ 새 기기에 장부가 보이면 이 기기를 지워요 | 옮기는 동안 이 기기에서는 새 기록을 적을 수 없어요.' && expl.btns.map(b => b.label).join('|') === '시작|취소' && JSON.stringify(primOf(expl)) === '["go"]',
    `${K} §7.2 설명 창 글자·버튼([시작] 진한·[취소]) — ${JSON.stringify(expl)}`);
  const f1 = await pickDeliver(d, 'save'); await endF(page);
  const dbMv = await F.readDb(page);
  const inner1 = F.openPassFile(f1.text, F.PW);
  const idsDb = dbMv.transactions.map(t => t.id).sort(), idsFile = inner1 ? inner1.core.payload.transactions.map(t => t.id).sort() : [];
  const topupTx = dbMv.transactions.find(t => t.type === 'topup' && t.amount === 4000);
  ok(!!topupTx && dbMv.transactions.length === dbPre.transactions.length + 1, `${K} §7.2 한창이던 저장(충전 4,000원)이 끝난 뒤에 얼렸다 — 장부 ${dbPre.transactions.length}건 → ${dbMv.transactions.length}건`);
  ok(!!inner1 && JSON.stringify(idsDb) === JSON.stringify(idsFile), `${K} §7.2 얼린 뒤 만든 파일의 거래 = 장부의 거래(저장이 한창인 채로 시작해도) — 파일 ${idsFile.length}건·장부 ${idsDb.length}건`);
  ok(!!dbMv.meta.deviceMove && Number.isFinite(dbMv.meta.deviceMove.at) && dbMv.meta.deviceMove.at >= (topupTx ? topupTx.createdAt : Infinity) && Object.keys(dbMv.meta.deviceMove).join() === 'at', `${K} §7.2 deviceMove={at}이 적혔다(한창이던 저장의 시각 이후) — ${JSON.stringify(dbMv.meta.deviceMove)}`);
  ok(!!inner1 && !('deviceMove' in inner1.core.payload.meta), `${K} §7.2 백업 파일 meta에 deviceMove가 없다`);
  const hasKey = !!(inner1 && inner1.key && inner1.key.pubKey && inner1.key.pkcs8);
  console.log(`ℹ️ ${K} 옮기기 파일에 가게 열쇠가 ${hasKey ? '들어 있다' : '없다'}`);
  if (reg) ok(hasKey, `${K} §7.2 등록 가게의 옮기기 파일에는 가게 열쇠가 든다`);
  else okNow(true, `${K} §9 확인: 등록하지 않은 가게의 [옮기기] 파일 — 열쇠 ${hasKey ? '있음' : '없음'}`);
  ok(JSON.stringify(Object.keys(await page.evaluate(() => window.__prepaidTestHooks.backupCoreMetaKeys())).length >= 0) && !(await page.evaluate(() => window.__prepaidTestHooks.backupCoreMetaKeys())).includes('deviceMove'), `${K} §7.2 백업 만들기에서 deviceMove 키가 빠진다(backupCoreMetaKeys)`);
  ok(await memMatchesDb(page), `${K} 화면(메모리)과 저장이 같다`);
  const at1 = dbMv.meta.deviceMove.at;

  // ── 2. 옮기는 중인 기기의 줄 ──
  await F.goHome(page);
  let bar = await barOf(page);
  ok(!!bar && bar.text.startsWith(BAR_TEXT) && bar.btns.join('|') === '옮겼어요 — 이 기기 지우기|백업 파일 다시 보내기|옮기기 취소' && bar.prims === 0 && bar.first, `${K} §7.2 홈 맨 위 닫을 수 없는 줄·세 버튼(진한 버튼 없음) — ${JSON.stringify(bar)}`);
  await F.goSettings(page);
  bar = await barOf(page);
  ok(!!bar && bar.text.startsWith(BAR_TEXT) && bar.first && (await page.locator('#devMoveBar .banner-x, #devMoveBar [data-a="dismiss-guard-banner"]').count()) === 0, `${K} §7.2 설정 맨 위에도 같은 줄(닫기 ✕ 없음)`);
  ok((await page.locator('[data-a="devmove-start"]').count()) === 0, `${K} §7.2 옮기는 중에는 카드의 [다른 기기로 옮기기]가 없다`);
  for (const [vw, vh] of [[360, 640], [390, 664], [412, 732], [768, 1024], [1024, 768]]) {
    await page.setViewportSize({ width: vw, height: vh }); await sleep(250);
    for (const scr of ['settings', 'home']) {
      if (scr === 'home') await F.goHome(page); else await F.goSettings(page);
      const g = await page.evaluate(() => { const b = document.querySelector('#devMoveBar'); if (!b) return null; const r = b.getBoundingClientRect(); return { sw: document.documentElement.scrollWidth, iw: innerWidth, left: r.left, right: r.right, btns: [...b.querySelectorAll('button')].map(x => { const q = x.getBoundingClientRect(); return { h: q.height, l: q.left, r: q.right, clip: x.scrollWidth > x.clientWidth + 1 }; }) }; });
      ok(!!g && g.sw <= g.iw && g.left >= -1 && g.right <= g.iw + 1 && g.btns.every(x => x.h >= 44 && x.l >= -1 && x.r <= g.iw + 1 && !x.clip), `${K} §7.2 ${vw}×${vh} ${scr}: 옮기는 중 줄이 화면 안·가로 넘침 0·버튼 ≥44px·글자 안 잘림 — ${JSON.stringify(g && { sw: g.sw, iw: g.iw, h: g.btns.map(x => Math.round(x.h)) })}`);
    }
  }
  await page.setViewportSize({ width: 412, height: 900 });

  // ── 3. 모든 기록 동작을 강제로 불러도 저장은 그대로 ──
  const s0 = await snapStrict(page); let diff = [];
  for (const [name, args, pre] of FORCED(ids, reg)) {
    if (name === 'undoBatch' && !reg) { /* 등록하지 않은 가게엔 명단이 없다 — 그래도 불러 본다 */ }
    if (pre && pre.modal) { await page.evaluate(m => window.__prepaidTestHooks.devMoveForce.setModal(m), pre.modal); for (const [sel, v] of Object.entries(pre.fill || {})) { if (await page.locator(sel).count()) await page.fill(sel, v); } }
    let r;
    if (name === 'voidUsage') { await startF(page, name, ...args); await page.waitForSelector('#textDlgInput', { timeout: 8000 }).then(async () => { await page.fill('#textDlgInput', '잘못 눌렀어요'); await page.locator('[data-a="text-ok"]').click(); }, () => {}); r = await endF(page); await sleep(300); }
    else r = await callF(page, name, ...args);
    const s1 = await snapStrict(page);
    const same = s1 === s0; if (!same) diff.push(name);
    ok(same, `${K} §7.2 강제 호출 ${name} → 저장 바이트 변화 0 ${same ? '' : '(바뀜!) '}${JSON.stringify(r).slice(0, 90)}`);
    if (pre && pre.modal) await page.evaluate(() => window.__prepaidTestHooks.devMoveForce.setModal(null));
    if (!same) break;
  }
  // 창을 띄우는 함수 둘: 답을 한 뒤에 막힌다
  for (const [name, args] of [['holdReturn', ['pn-m1']], ['holdNewCode', [ids.kim]]]) {
    await startF(page, name, ...args);
    await page.waitForSelector('.choice-modal [data-val="go"]', { timeout: 8000 }).then(() => F.pickVal(page, 'go'), () => {});
    const r = await endF(page); await sleep(300);
    const same = (await snapStrict(page)) === s0; if (!same) diff.push(name);
    ok(same, `${K} §7.2 강제 호출 ${name}(창에 [네]) → 저장 바이트 변화 0 (${r})`);
  }
  if (reg) {
    const i0 = (await F.readDb(page)).transactions.length;
    const r = await callF(page, 'processDirectTransfer', JSON.parse(ids.sealedJson2)); await sleep(300);
    const same = (await snapStrict(page)) === s0; if (!same) diff.push('processDirectTransfer');
    ok(same && (await F.readDb(page)).transactions.length === i0, `${K} §7.2 강제 호출 processDirectTransfer(새 명단) → 저장 바이트 변화 0 ${JSON.stringify(r).slice(0, 80)}`);
  }
  ok(diff.length === 0 && await memMatchesDb(page), `${K} §7.2 강제 호출 뒤 화면(메모리)과 저장이 어긋나지 않는다${diff.length ? ' — 바뀐 것: ' + diff.join(',') : ''}`);
  // repo.apply(막이 ②) — 기록이 든 변경은 거절, 가게 정보 같은 meta는 통과
  const rej = async c => page.evaluate(async c2 => { try { await window.__prepaidTestHooks.devMoveForce.apply(c2); return 'passed'; } catch (e) { return String((e && e.message) || e); } }, c);
  for (const [label, c] of [['직원', { employees: [{ id: 'emp-x', name: 'x', dept: '총무과', isDeleted: false }] }], ['거래', { transactions: [{ id: 'tx-x', employeeId: ids.main, type: 'topup', amount: 1, createdAt: Date.now() }] }], ['손님 삭제', { deleteEmployees: [ids.park] }], ['임시 저장 대기', { meta: { holdQueue: [] } }], ['준 번호', { meta: { holdCodesUsed: ['1111'] } }]]) {
    const r = await rej(c); const same = (await snapStrict(page)) === s0;
    ok(r === 'device_moving' && same, `${K} §7.2 막이 ② repo.apply가 ${label}이 든 변경을 거절 — ${r}`);
  }
  const rMeta = await rej({ meta: { shopName: '옮기는 중에도 고칠 수 있는 이름' } });
  ok(rMeta === 'passed' && (await F.readDb(page)).meta.shopName === '옮기는 중에도 고칠 수 있는 이름', `${K} §7.2 가게 정보(meta)는 옮기는 중에도 고칠 수 있다(새 기기에는 가지 않는다) — ${rMeta}`);
  const s0b = await snapStrict(page);

  // ── 4. 화면에서 먼저 막기 ──
  await F.goHome(page);
  await page.locator('[data-a="home-add-employee"]').click(); await sleep(250);
  let t = await F.toastText(page);
  ok((await page.locator('#empName').count()) === 0 && t === REASON, `${K} §7.2 홈 [한 명씩 등록]: 창이 안 열리고 이유를 말한다 — ${JSON.stringify(t)}`);
  await F.expandHomeGroups(page);
  await page.locator(`[data-a="use"][data-id="${ids.main}"]`).first().click(); await sleep(250);
  ok((await page.locator('#useAmount').count()) === 0 && (await F.toastText(page)) === REASON, `${K} §7.2 홈 사용 등록: 창이 안 열린다`);
  await F.goSettings(page); await F.openCard(page, 'employees');
  for (let g = 0; g < 8; g++) { const closed = page.locator('.mgr-head:has(.mgr-toggle:text("▶"))'); if (!(await closed.count())) break; await closed.first().click(); await sleep(150); }
  const tog2 = page.locator(`[data-a="toggle-emp"][data-id="${ids.kim}"]`); if ((await tog2.getAttribute('aria-expanded')) !== 'true') await tog2.click(); await sleep(200);
  const chk = page.locator(`[data-a="emp-phone-consent"][data-id="${ids.kim}"]`);
  const c0 = await chk.isChecked(); await chk.click({ force: true }).catch(() => {}); await sleep(300);
  const c1 = await page.locator(`[data-a="emp-phone-consent"][data-id="${ids.kim}"]`).isChecked();
  const dbc = (await F.readDb(page)).employees.find(e => e.id === ids.kim);
  ok(c0 === true && c1 === true && dbc.phoneConsent === true && (await F.toastText(page)) === REASON, `${K} §7.2 문자 동의 체크 칸: 눌러도 체크가 그대로 돌아오고 저장도 그대로(체크만 바뀌는 일 없음) — ${c0}→${c1}`);
  await page.locator(`[data-a="topup"][data-id="${ids.kim}"]`).first().click(); await sleep(250);
  ok((await page.locator('#topupAmount').count()) === 0, `${K} §7.2 [충전] 창이 안 열린다`);
  await F.openCard(page, 'enroll-manual');
  await page.fill('#quickAddDept', '총무과').catch(() => {}); await page.fill('#quickAddName', '빠른손님').catch(() => {}); await page.fill('#quickAddOpen', '2000').catch(() => {});
  await page.locator('[data-a="quick-add-employee"]').click(); await sleep(400);
  ok((await snapStrict(page)) === s0b, `${K} §7.2 빠른 등록 버튼을 눌러도 저장이 그대로`);
  await page.locator('#csvFile').setInputFiles(bufOf('a.csv', '소속,부서,이름,금액\r\n,시설과,윤나래,13000\r\n')); await sleep(500);
  ok((await page.locator('[data-a="exec-csv"]').count()) === 0 && (await snapStrict(page)) === s0b, `${K} §7.2 CSV 파일을 넣어도 미리보기 창이 안 열린다`);
  if (reg) { await page.locator('#directTransferFile').setInputFiles(bufOf('b.json', ids.sealedJson2)); await sleep(800); ok((await snapStrict(page)) === s0b, `${K} §7.2 직접 전달 파일을 넣어도 저장이 그대로`); }

  // ── 5. [백업 파일 만들기] — 서버 요청 0 ──
  const headBefore = reg ? JSON.stringify([...d.relay.st.head.entries()].map(([k, v]) => [k, v.updated_at])) : '';
  const a0 = d.api.length;
  await F.goSettings(page); await F.openCard(page, 'ledger');
  const nF = d.files.length;
  await page.locator('[data-a="backup-now"]').first().click();
  await page.waitForSelector('.choice-modal [data-val="save"]', { timeout: 40000 });
  const bi = await winInfo(page);
  ok(!!bi && bi.text.includes('다른 기기로 옮기는 중이라 서버에는 올리지 않아요. 파일로 남겨 주세요.') && !bi.text.includes('서버에 백업했어요'), `${K} §7.2 [백업 파일 만들기]: 서버에 올리지 않는다고 말한다 — ${JSON.stringify(bi && bi.text.slice(0, 160))}`);
  await F.pickVal(page, 'save'); await F.waitFile(d, nF + 1);
  await page.waitForSelector('.choice-modal [data-val="yes"]', { timeout: 8000 }).catch(() => {}); if (await page.locator('.choice-modal [data-val="yes"]').count()) await F.pickVal(page, 'yes');
  const srvCalls = d.api.slice(a0).filter(x => /\/api\/(ledger-backup|challenge)/.test(x.path));
  ok(srvCalls.length === 0, `${K} §7.2 [백업 파일 만들기]를 눌러도 서버 백업 요청 0 — ${JSON.stringify(srvCalls.map(x => x.path))}`);
  const forced = await page.evaluate(async () => { const H = window.__prepaidTestHooks.devMoveForce; const out = {}; try { await H.call('cloudBackupRun', {}); out.run = 'passed'; } catch (e) { out.run = String(e && e.message || e); } out.silent = await H.call('relayBackupSilent'); out.auto = await H.call('maybeAutoCloudBackup'); return out; });
  ok(forced.run !== 'passed' && forced.silent === false && forced.auto === false && d.api.slice(a0).filter(x => /\/api\/(ledger-backup|challenge)/.test(x.path)).length === 0, `${K} §7.2 cloudBackupRun·relayBackupSilent를 강제로 불러도 서버로 아무것도 안 나간다 — ${JSON.stringify(forced)}`);
  if (reg) ok(JSON.stringify([...d.relay.st.head.entries()].map(([k, v]) => [k, v.updated_at])) === headBefore, `${K} §7.2 서버 쪽 백업 머리가 그대로`);
  ok((await F.readDb(page)).meta.cloudBackupState == null || !(await F.readDb(page)).meta.cloudBackupState.failSince, `${K} §7.2 막아서 실패로 기록하지 않았다(cloudBackupState.failSince 없음)`);

  // ── 6. 손님 화면 ──
  await F.lockNow(page);
  await page.fill('#custSearchInput', '김철수'); await page.waitForSelector('[data-a="cust-confirm"], [data-a="cust-pick"]', { timeout: 8000 });
  if (await page.locator('[data-a="cust-pick"]').count()) await page.locator('[data-a="cust-pick"]').first().click().catch(() => {});
  await page.waitForSelector('[data-a="cust-confirm"]', { timeout: 8000 }); await page.click('[data-a="cust-confirm"]'); await sleep(500);
  const cust = await page.evaluate(() => ({ text: document.querySelector('.cust-screen').innerText.replace(/\s+/g, ' '), sub: !!document.querySelector('[data-a="cust-sign-submit"]'), canvas: !!document.querySelector('#signCanvas'), hold: !!document.querySelector('[data-a="cust-hold-start"]'), req: !!document.querySelector('[data-a="cust-request"]'), call: !!document.querySelector('[data-a="cust-call-owner"]'), bal: !!document.querySelector('.cust-bal'), note: (document.querySelector('#custMoveNote') || {}).innerText || '' }));
  ok(!cust.sub && !cust.canvas && !cust.hold && !cust.req && !cust.call && cust.note === '지금은 기록할 수 없어요 — 사장님께 말씀해 주세요' && cust.bal, `${K} §7.2 손님 화면: [사장님 확인 받기]·서명판·임시 저장 입구 없음, 한 줄 안내, 잔액 조회는 그대로 — ${JSON.stringify(cust).slice(0, 230)}`);
  const sc0 = await snapStrict(page);
  for (const a of ['cust-sign-submit', 'cust-hold-start', 'cust-request', 'hold-key']) await clickA(page, a, a === 'hold-key' ? { key: '1' } : {});
  await sleep(300);
  const lk = await page.evaluate(() => window.__prepaidTestHooks.lockState());
  ok((await snapStrict(page)) === sc0 && !lk.pendingCustomerId, `${K} §7.2 손님 화면에서 요청·임시 저장 동작을 강제로 불러도 저장·요청 변화 0`);
  const hw = await callF(page, 'holdLockedWrite', { holdQueue: [{ id: 'pn-forced', employeeId: ids.main, amount: 1, sig: PNG, at: Date.now(), day: '2026-12-22' }] });
  ok((await snapStrict(page)) === sc0, `${K} §7.2 잠금 화면의 임시 저장 쓰기(holdLockedWrite)를 강제로 불러도 저장이 그대로 — ${JSON.stringify(hw)}`);
  // 손님이 사장님을 불러도(인계) 사용 창은 열리지 않는다 — 이 화면엔 [사장님 부르기]가 없으니 강제로
  await clickA(page, 'cust-call-owner'); await page.waitForSelector('[data-a="pin-key"]', { timeout: 8000 }); await sleep(600);
  await F.typePin4(page); await F.awaitUnlocked(page); await sleep(500);
  ok((await page.locator('#useAmount').count()) === 0 && (await snapStrict(page)) === sc0, `${K} §7.2 인계로 잠금을 풀어도 사용 창이 안 열린다`);
  // 잠금 허용 목록 불변(옛 판과 같은 목록)
  const baseHtml = (await import('node:fs')).readFileSync(F.baselineHtml('61d12d2'), 'utf8');
  const baseAllowed = (baseHtml.match(/const LOCK_ALLOWED=new Set\(\[([\s\S]*?)\]\);/) || [])[1];
  const baseList = baseAllowed ? [...baseAllowed.replace(/\/\/[^\n]*/g, '').matchAll(/'([a-z-]+)'/g)].map(m => m[1]).sort() : [];
  const nowList = (await page.evaluate(() => window.__prepaidTestHooks.lockAllowed())).slice().sort();
  ok(baseList.length > 20 && JSON.stringify(baseList) === JSON.stringify(nowList) && !nowList.some(a => a.startsWith('devmove')), `${K} §1 잠금 화면 허용 목록(LOCK_ALLOWED)이 L3 끝(61d12d2)과 같다 — ${baseList.length}개`);

  // ── 7. 되찾기 버튼 막힘 ──
  await F.goSettings(page); await F.openCard(page, 'ledger'); const s0c = await snapStrict(page);
  const fc = page.waitForEvent('filechooser', { timeout: 1500 }).catch(() => null);
  await page.locator('[data-a="guard-restore"]').click(); const fch = await fc;
  ok(!fch && (await F.toastText(page)) === RESTORE_REASON, `${K} §7.2 설정 [백업 파일로 되찾기]: 파일 창이 안 열리고 이유를 말한다`);
  await page.locator('#restoreFile').setInputFiles(bufOf('r.json', LOC.file)); await sleep(700);
  { const nm = await page.locator('.choice-modal, #keyPass1').count(), tt = await F.toastText(page), sm = (await snapStrict(page)) === s0c; ok(nm === 0 && tt === RESTORE_REASON && sm, `${K} §7.2 숨은 파일 칸으로 밀어 넣어도 되찾기가 안 시작된다 — 창 ${nm}·글 ${JSON.stringify(tt)}·저장 같음 ${sm}`); }
  if (reg) {
    const g0 = d.api.length; await F.openCard(page, 'cloud');
    await page.locator('[data-a="cloud-restore"]').click(); await sleep(500);
    ok((await F.toastText(page)) === RESTORE_REASON && d.api.slice(g0).filter(x => /ledger-backup/.test(x.path)).length === 0 && (await page.locator('.choice-modal').count()) === 0, `${K} §7.2 [서버 백업에서 되찾기]: 막히고 서버 요청도 없다`);
    await clickA(page, 'cloud-backup-restore'); await sleep(400);
    ok((await page.locator('.choice-modal').count()) === 0 && d.api.slice(g0).filter(x => /ledger-backup/.test(x.path)).length === 0, `${K} §7.2 cloud-backup-restore 동작도 막힌다`);
  }

  // ── 8. 주 1회 백업 창·알림은 쉰다 ──
  const ready = await page.evaluate(() => window.__prepaidTestHooks.askState().ready);
  await F.lockNow(page); await F.unlock(page, { keepAsk: true }); await sleep(1500);
  ok(ready === false && !(await F.askOpen(page)) && (await page.locator('.guard-banner').count()) === 0, `${K} §7.2 옮기는 중에는 주 1회 백업 창·백업 알림 줄이 쉰다(ready=${ready})`);

  // ── 9. 새로 고침·비밀번호 다시 정하기 뒤에도 유지 ──
  await F.reloadUnlock(page);
  bar = await barOf(page);
  ok(!!bar && (await F.readDb(page)).meta.deviceMove.at === at1, `${K} §7.2 새로 고침 뒤에도 옮기는 중(같은 시각) — ${bar && bar.text.slice(0, 30)}`);
  await F.lockNow(page); await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]');
  await page.locator('[data-a="pin-forgot"]').click(); await page.waitForSelector('[data-a="pin-recover-pass"]', { timeout: 8000 });
  await page.locator('[data-a="pin-recover-pass"]').click(); await page.waitForSelector('#keyPass1', { timeout: 8000 });
  await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('[data-a="pin-key"]', { timeout: 20000 }); await sleep(700);
  await F.typePin4(page); await F.typePin4(page); await F.awaitUnlocked(page); await sleep(600);
  const dbR = await F.readDb(page);
  ok(!!dbR.meta.deviceMove && dbR.meta.deviceMove.at === at1 && !!(await barOf(page)), `${K} §7.2 비밀번호를 다시 정한 뒤에도 옮기는 중이다(기기가 말없이 풀리지 않는다) — ${JSON.stringify(dbR.meta.deviceMove)}`);

  // ── 10. [백업 파일 다시 보내기] ──
  await F.goHome(page);
  await page.locator('#devMoveBar [data-a="devmove-resend"]').click();
  const f2 = await pickDeliver(d, 'save'); const in2 = F.openPassFile(f2.text, F.PW);
  ok(!!in2 && JSON.stringify(in2.core.payload.transactions.map(t => t.id).sort()) === JSON.stringify((await F.readDb(page)).transactions.map(t => t.id).sort()) && (await F.readDb(page)).meta.deviceMove.at === at1, `${K} §7.2 [백업 파일 다시 보내기]: 새 파일에 장부 전체, 옮기는 중 그대로`);

  // ── 11. [옮기기 취소] ──
  await page.locator('#devMoveBar [data-a="devmove-cancel"]').click(); await page.waitForSelector('.choice-modal #choiceTitle');
  let ci = await winInfo(page);
  ok(!!ci && ci.title === '옮기기를 취소할까요?' && ci.lines.join(' ') === '새 기기에서 이미 되찾았다면 취소하지 마세요. 두 기기에서 따로 적으면 장부가 갈라져요.' && ci.btns.map(b => b.label).join('|') === '취소하고 이 기기에서 계속 쓰기|그대로 두기' && JSON.stringify(primOf(ci)) === '["keep"]', `${K} §7.2 취소 확인 창 — 진한 버튼 [그대로 두기] — ${JSON.stringify(ci)}`);
  await page.keyboard.press('Escape'); await sleep(400);
  ok(!!(await F.readDb(page)).meta.deviceMove, `${K} §7.2 창이 null로 닫히면(Esc) 아무것도 하지 않는다`);
  await page.locator('#devMoveBar [data-a="devmove-cancel"]').click(); await page.waitForSelector('.choice-modal #choiceTitle'); await F.pickVal(page, 'keep'); await sleep(300);
  ok(!!(await F.readDb(page)).meta.deviceMove, `${K} §7.2 [그대로 두기] → 그대로 옮기는 중`);
  await page.locator('#devMoveBar [data-a="devmove-cancel"]').click(); await page.waitForSelector('.choice-modal #choiceTitle'); await F.pickVal(page, 'cancel'); await sleep(500);
  const dbC = await F.readDb(page);
  ok(!dbC.meta.deviceMove && !(await barOf(page)), `${K} §7.2 [취소하고 이 기기에서 계속 쓰기] → deviceMove가 지워지고 줄이 사라진다`);
  const nBefore = dbC.transactions.length; await topupAll(page, ids.main, '1000'); const nAfter = (await F.readDb(page)).transactions.length;
  ok(nAfter === nBefore + 1 && await memMatchesDb(page), `${K} §7.2 취소하면 다시 기록된다(충전 한 건 — ${nBefore}→${nAfter})`);

  // ── 12. 다시 옮기기 → 새 기기에서 되찾기 → [옮겼어요] ──
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="devmove-start"]').click(); await page.waitForSelector('.choice-modal [data-val="go"]'); await F.pickVal(page, 'go');
  const f3 = await pickDeliver(d, 'save');
  const preWipe = await F.readDb(page); const txIdsPre = preWipe.transactions.map(t => t.id).sort();
  const NR = reg ? d.relay : newRelay();
  const N = await dev('mv-new-' + K, { relay: NR });
  const nApi0 = reg ? NR.st.log.length : 0;
  await F.restoreOnFreshDevice(N, base, f3.text, F.PW);
  const dbN = await F.readDb(N.page);
  ok(JSON.stringify(dbN.transactions.map(t => t.id).sort()) === JSON.stringify(txIdsPre) && !dbN.meta.deviceMove && !!dbN.meta.setupComplete, `${K} §7.2 새 기기에서 되찾기: 거래 ${dbN.transactions.length}건이 같고 deviceMove는 따라가지 않는다`);
  if (reg) ok(dbN.meta.restaurantId === F.RID && dbN.meta.pubKey === preWipe.meta.pubKey, `${K} §7.2 새 기기가 같은 가게·같은 열쇠를 쓴다`);
  // 예전 기기에서 [옮겼어요]
  await F.goHome(page);
  const dereg0 = d.relay.calls(d.name, '/api/deregister').length; const nF2 = d.files.length;
  await page.locator('#devMoveBar [data-a="devmove-finish"]').click();
  await page.waitForFunction(() => !document.querySelector('#devMoveBar') && !!document.querySelector('[data-a="setup-welcome-start"], #setupLocalName'), null, { timeout: 60000 }).catch(() => {});
  await sleep(800);
  const dbW = await F.readDb(page); const fin = d.files.slice(nF2).find(x => /최종백업_암호건/.test(x.name));
  ok(dbW.employees.length === 0 && dbW.transactions.length === 0 && !dbW.meta.deviceMove, `${K} §7.2 [옮겼어요]: 이 기기의 장부가 지워졌다`);
  const finIn = fin && F.openPassFile(fin.text, F.PW);
  ok(!!finIn && finIn.core.payload.transactions.length === txIdsPre.length && !!(finIn.key && finIn.key.pkcs8), `${K} §7.2 [옮겼어요]의 최종 백업은 암호 건 파일이고 가게 열쇠가 든다(등록 여부와 무관) — ${fin && fin.name}`);
  ok(d.relay.calls(d.name, '/api/deregister').length === dereg0, `${K} §7.2 [옮겼어요]는 등록 해제를 부르지 않는다(deregister 요청 0)`);
  const dlg = d.dialogs.map(x => x.type).join(',');
  ok(d.dialogs.filter(x => x.type === 'confirm').length >= 2, `${K} §7.2 확인은 두 번(confirm ${d.dialogs.filter(x => x.type === 'confirm').length}번)`);
  if (reg) {
    ok(NR.st.reg.get(F.RID) && NR.st.reg.get(F.RID).deregAt == null, `${K} §7.2 서버의 가게 등록은 그대로 살아 있다`);
    await F.putMeta(N.page, F.v1Seed()); await F.reloadUnlock(N.page);   // 새 기기는 약관 동의를 한 번 한다(기기 전용 값)
    const h0 = NR.st.head.get(F.RID) ? NR.st.head.get(F.RID).updated_at : 0;
    await N.page.evaluate(() => window.__prepaidTestHooks.relayBackupSilent()); await sleep(800);
    const h1 = NR.st.head.get(F.RID) ? NR.st.head.get(F.RID).updated_at : 0;
    ok(h1 > h0 && NR.st.authFail.length === 0, `${K} §7.2 새 기기 정상 — 소유 증명을 통과해 서버 백업이 올라간다(머리 ${h0}→${h1}, 증명 실패 ${NR.st.authFail.length})`);
    ok(await N.page.evaluate(() => window.__prepaidTestHooks.serverState()) === 'on', `${K} §7.2 새 기기는 '명단 받는 중'(on)`);
  } else ok(NR.st.log.filter(e => e.path !== '/api/restaurants').length === 0, `${K} §7.2 등록하지 않은 가게: 서버 요청 0`);
  okNow(d.errors.length === 0 && d.consoleErrors.length === 0, `${K} move: 페이지 예외·콘솔 오류 0` + (d.consoleErrors[0] ? ' — ' + d.consoleErrors[0] : ''));
  okNow(N.errors.length === 0, `${K} 새 기기 페이지 예외 0`);
  await d.ctx.close(); await N.ctx.close();
}
await R.scenario('move-local', () => moveSuite('local'));
await R.scenario('move-reg', () => moveSuite('reg'));

// ── 얼리기 실패·이상한 값 ──
await R.scenario('move-edge', async () => {
  // 파일을 못 만들면 deviceMove를 되돌리고 멈춘다
  const d = await localDev('edge-fail'); const { page } = d;
  await page.evaluate(() => { const o = crypto.subtle.encrypt.bind(crypto.subtle); crypto.subtle.encrypt = async function (alg, ...rest) { if (window.__failEnc && alg && alg.name === 'AES-GCM') throw new Error('forced encrypt failure'); return o(alg, ...rest); }; window.__failEnc = true; });
  const s0nm = await (async () => { const x = JSON.parse(await snapStrict(page)); delete x.meta.deviceMove; return JSON.stringify(x); })();
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="devmove-start"]').click(); await page.waitForSelector('.choice-modal [data-val="go"]'); await F.pickVal(page, 'go');
  await page.waitForFunction(() => /만들지 못해 옮기기를 시작하지 않았어요/.test((document.querySelector('.toast') || {}).innerText || ''), null, { timeout: 30000 }).catch(() => {});
  const t = await F.toastText(page);
  const sNoMove = async () => { const x = JSON.parse(await snapStrict(page)); delete x.meta.deviceMove; return JSON.stringify(x); };
  ok(/백업 파일을 만들지 못해 옮기기를 시작하지 않았어요. 장부는 그대로예요./.test(t) && !(await F.readDb(page)).meta.deviceMove && (await sNoMove()) === s0nm && !(await barOf(page)), `§7.2 파일을 못 만들면 deviceMove를 되돌리고 멈춘다 — ${JSON.stringify(t)}`);
  await page.evaluate(() => { window.__failEnc = false; });
  const n0 = (await F.readDb(page)).transactions.length; await F.doTopup(page, LOC.empId, '1000');
  ok((await F.readDb(page)).transactions.length === n0 + 1, '§7.2 되돌린 뒤 평소처럼 기록된다');
  // 이상한 모양의 deviceMove는 버려진다 — 기기가 얼지 않는다 / 올바른 모양은 얼린다
  const shapes = [['글자', 'x'], ['배열', [1]], ['숫자 하나', 5], ['at가 글자', { at: 'a' }], ['at가 음수', { at: -1 }], ['at가 0', { at: 0 }], ['at 없음', {}], ['null', null]];
  for (const [label, v] of shapes) {
    await F.putMeta(page, { deviceMove: v }); await F.reloadUnlock(page);
    const on = await page.evaluate(() => window.__prepaidTestHooks.devMoveForce.on());
    ok(on === false && !(await barOf(page)), `§7.2 이상한 deviceMove(${label})는 버려진다 — 기기가 얼지 않는다`);
  }
  await F.putMeta(page, { deviceMove: { at: 1234567890123, extra: 'zz' } }); await F.reloadUnlock(page);
  ok((await page.evaluate(() => window.__prepaidTestHooks.devMoveForce.on())) === true && !!(await barOf(page)), '§7.2 올바른 모양({at: 수})이면 얼어 있다(모르는 칸은 무시)');
  await F.putMeta(page, { deviceMove: null }); await F.reloadUnlock(page);
  // 서버 백업·다른 파일에서 들여온 deviceMove는 받지 않는다: 백업 파일 meta에 deviceMove를 심어도 되찾은 뒤 얼지 않는다
  const core = coreOf(LOC.file); core.payload.meta.deviceMove = { at: Date.now() };
  const plain = JSON.stringify(core);
  const i = await compareFromFile(d, plain);
  await F.pickVal(page, 'go'); await page.waitForSelector('.choice-modal [data-val="ok"]', { timeout: 30000 }).catch(() => {}); if (await page.locator('.choice-modal [data-val="ok"]').count()) await F.pickVal(page, 'ok');
  await sleep(500);
  ok(!(await F.readDb(page)).meta.deviceMove, `§7.2 파일 meta에 심은 deviceMove는 되찾을 때 들어오지 않는다(기기 전용) — ${i ? '비교 창 열림' : ''}`);
  { const ce = d.consoleErrors.filter(x => !/forced encrypt failure/.test(x)); okNow(d.errors.length === 0 && ce.length === 0, 'move-edge: 페이지 예외·콘솔 오류 0(일부러 낸 암호화 실패 한 건은 빼고)' + (ce[0] ? ' — ' + ce[0] : '')); }
  await d.ctx.close();
  // 등록 가게: 가게 열쇠를 열 수 없으면(열쇠 없는 파일) 멈춘다
  const e = await regDev('edge-nokey'); const pe = e.page;
  await F.putMeta(pe, { privKeyWrapped: 'broken-key-value' }); await F.reloadUnlock(pe);
  await F.goSettings(pe); await F.openCard(pe, 'ledger');
  await pe.locator('[data-a="devmove-start"]').click(); await pe.waitForSelector('.choice-modal [data-val="go"]'); await F.pickVal(pe, 'go');
  await pe.waitForFunction(() => /만들지 못해 옮기기를 시작하지 않았어요/.test((document.querySelector('.toast') || {}).innerText || ''), null, { timeout: 40000 }).catch(() => {});
  ok(/시작하지 않았어요/.test(await F.toastText(pe)) && !(await F.readDb(pe)).meta.deviceMove, '§7.2 등록 가게는 열쇠가 든 파일을 못 만들면 멈춘다(deviceMove 없음)');
  await e.ctx.close();
});



// ══ 보완 A: 옮기는 중에는 서버 쪽 상태를 바꾸는 동작을 막는다 ══
const BIGN = Number(process.env.BIGN) || 5000;
const SRV_REASON = '옮기는 중에는 할 수 없어요 — 새 기기의 가게 등록·서버 백업까지 바뀌어요. 먼저 [옮기기 취소]를 눌러 주세요.';
const FIVE = /\/api\/(deregister|ledger-backup\/delete|approve|register-key|contact)$/;
const postsFive = (d, i0) => d.api.slice(i0).filter(x => x.method === 'POST' && FIVE.test(x.path)).map(x => x.path);
async function startMoveUi(d) {   // 설정 > 백업 카드의 [다른 기기로 옮기기] → [시작] → 보내기 창에서 [이 기기에 두기]
  const { page } = d;
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.locator('[data-a="devmove-start"]').click(); await page.waitForSelector('.choice-modal [data-val="go"]'); await F.pickVal(page, 'go');
  return pickDeliver(d, 'save');
}
const SRV_ACTIONS = [['relay-stop', {}], ['cloud-backup-delete', {}], ['relay-reject', { sid: 'sid-x' }], ['enable-start', {}], ['enable-go', {}], ['relay-find-store', {}], ['go-register-store', {}], ['guide-start-agency', {}], ['relay-reregister', {}], ['relay-send-district', {}], ['relay-pick-store', { id: F.RID, name: F.SHOP, addr: F.ADDR }], ['retry-blocked-register', {}], ['contact-save', {}], ['contact-clear', {}]];
const KEEP_KEYS = ['restaurantId', 'relayRegisteredAt', 'relayStoreName', 'storeAddr', 'contactEmail', 'contactKakaoLink', 'storeRegisterPending', 'storeRegisterBlocked', 'autoCloudBackup', 'lastCloudBackupAt'];
const keepOf = async page => { const m = (await F.readDb(page)).meta; return JSON.stringify(KEEP_KEYS.map(k => m[k] === undefined ? null : m[k])); };

await R.scenario('srv-reg', async () => {
  const d = await regDev('srv-reg'); const { page } = d;
  await startMoveUi(d);
  const k0 = await keepOf(page); const s0 = await snapStrict(page); const i0 = d.api.length;
  await page.evaluate(() => window.__prepaidTestHooks.devMoveForce.setModal({ type: 'inbox', items: [{ summary_id: 'sid-x', summary: { institution: '광진구청', department: '복지과', restaurant_id: 'x', restaurant_name: 'x', year_month: '2026-12', total_amount: 1, member_count: 1, batch_hash: 'x' }, ciphertext: { alg: 'x', encKey: 'x', iv: 'x', ct: 'x' }, status: 'PENDING' }] }));
  for (const [a, at] of SRV_ACTIONS) {
    await clickA(page, a, at); await sleep(250);
    const t = await F.toastText(page);
    ok(t === SRV_REASON && (await page.locator('.choice-modal').count()) === 0, `srv-reg [${a}]: 이유를 말하고 창이 안 뜬다 — ${JSON.stringify(t.slice(0, 40))}`);
    await page.evaluate(() => { const t = document.querySelector('.toast'); if (t) t.remove(); });
  }
  const a1 = d.api.slice(i0);
  ok(postsFive(d, i0).length === 0, `srv-reg 14개 동작을 눌러도 deregister·ledger-backup/delete·approve·register-key·contact POST 0건 — ${JSON.stringify(postsFive(d, i0))}`);
  ok((await keepOf(page)) === k0 && (await snapStrict(page)) === s0 && !(await page.locator('#setupStoreName').count()), 'srv-reg 눌러도 등록·연락처 저장 값·열린 화면 변화 없음');
  // 강제로 함수를 불러도(화면 막이를 거치지 않고) 같다
  const calls = [['relayDeleteCloudBackup', []], ['relayReject', ['sid-x']], ['relayRegister', []], ['relayPickStore', [F.RID, F.SHOP, F.ADDR]], ['relayContactSave', [{ email: 'a@bb.kr' }]], ['relayContactClear', []], ['finishStoreRegistration', []], ['finishEnable', []], ['enableStart', []]];
  for (const [n, args] of calls) {
    const r = await callF(page, n, ...args); await sleep(150);
    const t = await F.toastText(page);
    ok(t === SRV_REASON, `srv-reg 강제 호출 ${n}: 이유를 말한다 — ${JSON.stringify(t.slice(0, 30))} ${JSON.stringify(r).slice(0, 60)}`);
    await page.evaluate(() => { const t = document.querySelector('.toast'); if (t) t.remove(); });
  }
  ok(postsFive(d, i0).length === 0 && (await keepOf(page)) === k0 && (await snapStrict(page)) === s0, 'srv-reg 강제 호출 뒤에도 다섯 경로 POST 0건·저장 값 변화 없음');
  // 읽기는 그대로: 새 명단 수 확인은 나간다
  const rd = await page.evaluate(() => window.__prepaidTestHooks.refreshInboxCount ? window.__prepaidTestHooks.refreshInboxCount(true) : null).catch(() => null);
  await sleep(500);
  ok(d.api.slice(i0).some(x => /inbox-count/.test(x.path)), 'srv-reg 새 명단 수 확인(읽기)은 옮기는 중에도 나간다');
  // 취소 뒤에는 예전처럼 듣는다(창이 뜨는 것까지)
  await page.evaluate(() => window.__prepaidTestHooks.devMoveForce.setModal(null));
  await F.goHome(page);
  await page.locator('#devMoveBar [data-a="devmove-cancel"]').click(); await page.waitForSelector('.choice-modal #choiceTitle'); await F.pickVal(page, 'cancel'); await sleep(500);
  await F.goSettings(page); await F.openCard(page, 'cloud');
  await page.locator('[data-a="cloud-backup-delete"]').click(); await page.waitForSelector('.choice-modal #choiceTitle', { timeout: 8000 });
  ok((await F.choiceTitle(page)) === '서버에 보관된 백업을 지울까요?', 'srv-reg 취소 뒤 [서버 백업 지우기]가 다시 듣는다(확인 창)'); await F.pickVal(page, 'keep'); await sleep(300);
  await F.openCard(page, 'enroll-auto');
  await page.locator('[data-a="relay-stop"]').click(); await page.waitForSelector('.choice-modal #choiceTitle', { timeout: 8000 });
  ok((await F.choiceTitle(page)) === '등록을 풀고 이 기기에서만 쓸까요?', 'srv-reg 취소 뒤 빨간 [자동 등록 중단]이 다시 듣는다(확인 창)'); await F.pickVal(page, 'cancel'); await sleep(300);
  ok(postsFive(d, i0).length === 0, 'srv-reg 확인 창에서 물러나면 POST 0건');
  await d.ctx.close();
});
await R.scenario('srv-local', async () => {
  const d = await localDev('srv-local'); const { page } = d;
  await startMoveUi(d);
  const s0 = await snapStrict(page); const i0 = d.api.length;
  for (const a of ['enable-start', 'relay-find-store', 'go-register-store', 'guide-start-agency']) {
    await clickA(page, a); await sleep(250);
    ok((await F.toastText(page)) === SRV_REASON && !(await page.locator('#setupStoreName').count()), `srv-local [${a}]: 켜는 절차를 열지 않고 이유를 말한다`);
    await page.evaluate(() => { const t = document.querySelector('.toast'); if (t) t.remove(); });
  }
  await callF(page, 'enableStart'); await sleep(200);
  ok(!(await page.locator('#setupStoreName').count()) && d.api.slice(i0).filter(x => /register-key/.test(x.path)).length === 0 && (await snapStrict(page)) === s0, 'srv-local 강제 enableStart도 안 열리고 register-key 0건·저장 값 그대로');
  await d.ctx.close();
});
// 옮기는 중이 아닌 가게: 같은 동작의 요청·창 서명을 JSON으로 남긴다(SIG: 줄) — 현재 앱과 a1d44a8을 각각 돌려 바깥에서 비교한다.
await R.scenario('nomove-sig', async () => {
  const sig = { reg: [], local: [] };
  const d = await regDev('sig-reg'); const { page } = d;
  await F.goSettings(page); await F.openCard(page, 'cloud'); await F.openCard(page, 'enroll-auto');
  const snapApi = i0 => d.api.slice(i0).filter(x => !/inbox-count|\/api\/registered/.test(x.path)).map(x => x.method + ' ' + x.path);
  let i0 = d.api.length;
  const step = async (label, fn) => { const j = d.api.length; await fn(); await sleep(700); const t = await F.toastText(page); const w = await F.choiceTitle(page); sig.reg.push({ label, api: snapApi(j), toast: t.slice(0, 50), win: w }); if (await page.locator('.choice-modal').count()) { await page.keyboard.press('Escape'); await sleep(250); } await page.evaluate(() => { const x = document.querySelector('.toast'); if (x) x.remove(); }); };
  await step('cloud-backup-delete→창', () => page.locator('[data-a="cloud-backup-delete"]').click());
  await step('relay-stop→창', () => page.locator('[data-a="relay-stop"]').click());
  await step('relay-reregister', () => clickA(page, 'relay-reregister'));
  await step('relay-send-district', () => clickA(page, 'relay-send-district'));
  await step('contact-save(이메일)', async () => { await F.openCard(page, 'contact').catch(() => {}); if (await page.locator('#contactEmail').count()) await page.fill('#contactEmail', 'shop@example.kr'); await clickA(page, 'contact-save'); });
  await step('contact-clear', () => clickA(page, 'contact-clear'));
  await step('relay-find-store', () => clickA(page, 'relay-find-store'));
  await d.ctx.close();
  const e = await localDev('sig-local'); const pg = e.page; const j0 = e.api.length;
  await F.goSettings(pg); await F.openCard(pg, 'enroll-auto');
  await clickA(pg, 'enable-start'); await sleep(700);
  sig.local.push({ label: 'enable-start', api: e.api.slice(j0).map(x => x.method + ' ' + x.path), open: !!(await pg.locator('#setupStoreName').count()), toast: (await F.toastText(pg)).slice(0, 50) });
  await e.ctx.close();
  console.log('SIG:' + JSON.stringify(sig));
  ok(true, 'nomove-sig: 옮기는 중이 아닌 가게의 동작 서명을 남겼다');
});

// ══ 보완 C: 잠금을 못 얻으면 다른 말 ══
await R.scenario('lockbusy', async () => {
  const d = await localDev('lockbusy'); const { page } = d;
  await F.goSettings(page); await F.openCard(page, 'ledger');
  await page.evaluate(() => { window.__lockP = window.__prepaidTestHooks.devMoveForce.call('holdLockFor', 16000); });
  await page.locator('[data-a="devmove-start"]').click(); await page.waitForSelector('.choice-modal [data-val="go"]'); await F.pickVal(page, 'go');
  await page.waitForFunction(() => /지금은 옮기기를 시작하지 못했어요/.test((document.querySelector('.toast') || {}).innerText || ''), null, { timeout: 40000 }).catch(() => {});
  const t = await F.toastText(page);
  ok(t === '지금은 옮기기를 시작하지 못했어요 — 잠시 뒤 다시 눌러 주세요. 장부는 그대로예요.' && !(await F.readDb(page)).meta.deviceMove, `보완 C: 잠금을 못 얻으면 새 문장·deviceMove 없음 — ${JSON.stringify(t)}`);
  await d.ctx.close();
});

// ══ 6(a) 옮기는 중인 기기에서 비밀번호 분실 복구의 파일 되찾기 ══
await R.scenario('recover-moving', async () => {
  const d = await localDev('recover'); const { page } = d;
  await F.doTopup(page, LOC.empId, '2000');   // 파일(LOC.file)에 없는 기록 하나
  await startMoveUi(d);
  const at1 = (await F.readDb(page)).meta.deviceMove.at; const nTx = (await F.readDb(page)).transactions.length;
  await page.evaluate(() => { window.__prepaidTestHooks.TIMERS.recoveryGate = 300; });
  await F.lockNow(page); await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]');
  await page.locator('[data-a="pin-forgot"]').click(); await page.waitForSelector('[data-a="pin-forgot-restore"]', { timeout: 8000 });
  await page.locator('[data-a="pin-forgot-restore"]').click(); await page.waitForSelector('#keyPass1');
  await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('.choice-modal [data-val="pick"]', { timeout: 20000 });
  const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 15000 }), F.pickVal(page, 'pick')]);
  await ch.setFiles([bufOf('복구.json', LOC.file)]);
  await page.waitForSelector('.choice-modal [data-val="cancel"], .choice-modal [data-val="go"], #keyPass1', { timeout: 25000 });
  if (await page.locator('#keyPass1').count()) { await page.fill('#keyPass1', F.PW); await page.click('[data-a="pass-ok"]'); await page.waitForSelector('.choice-modal [data-val="cancel"], .choice-modal [data-val="go"]', { timeout: 25000 }); }
  const i = await winInfo(page);
  console.log('ℹ️ 6(a) 복구 길 비교 창: ' + JSON.stringify(i && i.text.slice(0, 260)) + ' 진한 ' + JSON.stringify(primOf(i)));
  await F.pickVal(page, 'go');
  await page.waitForSelector('.choice-modal [data-val="ok"]', { timeout: 40000 }); await F.pickVal(page, 'ok');
  await sleep(600);
  await F.typePin4(page); await F.typePin4(page); await F.awaitUnlocked(page); await sleep(600);
  const db = await F.readDb(page);
  console.log(`ℹ️ 6(a) 복구 뒤: 거래 ${nTx}건 → ${db.transactions.length}건, deviceMove ${JSON.stringify(db.meta.deviceMove)}`);
  ok(!!db.meta.deviceMove && db.meta.deviceMove.at === at1 && !!(await barOf(page)), `6(a) 복구 길 되찾기 뒤에도 deviceMove가 남는다(같은 시각)`);
  const sB = await snapStrict(page);
  await page.locator('[data-a="home-add-employee"]').click(); await sleep(250);
  ok((await F.toastText(page)) === REASON && (await snapStrict(page)) === sB, '6(a) 복구 길 되찾기 뒤에도 기록이 막힌다');
  ok(JSON.stringify(primOf(i)) === '["cancel"]' && db.transactions.length < nTx, `6(a) 복구 비교 창의 진한 버튼 [취소](기록이 사라지는 되찾기) — 실제로 거래 ${nTx}→${db.transactions.length}`);
  await d.ctx.close();
});

// ══ 6(b) 등록 안 한 가게를 옮긴 새 기기에서 [공공기관 명단 받기 켜기] ══
await R.scenario('newdev-enable', async () => {
  const d = await localDev('nd-old'); const f = await startMoveUi(d);
  const NR = newRelay();
  const N = await dev('nd-new', { relay: NR });
  await F.restoreOnFreshDevice(N, base, f.text, F.PW);
  await F.putMeta(N.page, F.v1Seed()); await F.reloadUnlock(N.page);
  await F.goSettings(N.page); await F.openCard(N.page, 'enroll-auto');
  await F.startEnableFlow(N.page);
  await N.page.fill('#setupStoreName', F.SHOP); await F.searchNameOnly(N.page);
  await N.page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 15000 }); await sleep(400);
  await N.page.locator('[data-a="setup-store-pick"]').first().click();
  await N.page.waitForSelector('[data-a="setup-next"]', { timeout: 10000 });
  await F.finishRegBranch(N.page, { cloud: true });
  await sleep(2500);
  const upNow = NR.st.log.filter(e => /\/api\/ledger-backup/.test(e.path) && e.method === 'POST').length;
  await F.dismissGuide(N.page); await F.lockNow(N.page); await F.unlock(N.page); await sleep(4000);   // 켠 뒤 잠금을 한 번 풀면 첫 서버 백업이 올라간다
  console.log(`ℹ️ 6(b) 켠 직후 서버 백업 POST ${upNow}번 → 잠금 한 번 풀고 난 뒤 ${NR.st.log.filter(e => /\/api\/ledger-backup/.test(e.path) && e.method === 'POST').length}번`);
  const reg = NR.st.log.filter(e => e.path === '/api/register-key');
  const up = NR.st.log.filter(e => /\/api\/ledger-backup/.test(e.path) && e.method === 'POST');
  const m = (await F.readDb(N.page)).meta;
  ok(reg.length >= 1 && reg.every(e => e.status === 200) && !!NR.st.reg.get(F.RID), `6(b) 새 기기에서 켜기: register-key ${reg.map(e => e.status).join(',')} · 서버에 등록됨`);
  ok(NR.st.authFail.length === 0 && up.length >= 1 && up.every(e => e.status === 200) && !!NR.st.head.get(F.RID), `6(b) 서버 백업 첫 업로드 ${up.length}번 정상·소유 증명 실패 ${NR.st.authFail.length}`);
  ok(m.restaurantId === F.RID && !m.deviceMove && (await N.page.evaluate(() => window.__prepaidTestHooks.serverState())) === 'on', '6(b) 새 기기는 등록돼 명단 받는 중(on)');
  await d.ctx.close(); await N.ctx.close();
});

// ══ 6(c) 거래 5,000건 장부에서 되찾기 비교 창이 뜨는 시간 ══
await R.scenario('big5000', async () => {
  const d = await dev('big', {}); const { page } = d;
  await F.finishLocalByName(page, base, '큰식당'); await F.dismissGuide(page);
  await F.putMeta(page, F.v1Seed()); await F.reloadUnlock(page);
  // 검증된 장부를 가장 빠르게: 앱의 저장 함수(saveTopup)를 쪽지 없이 N번 불러 해시 사슬이 이어진 거래 N건을 만든다(CSV 5,000줄 미리보기는 너무 느려서 쓰지 않았다 — 아래 ℹ️ 참고)
  await page.evaluate(() => { window.__prepaidTestHooks.TIMERS.autoLock = 3600000; window.__prepaidTestHooks.TIMERS.modalIdleCap = 3600000; });
  await F.addEmployee(page, { dept: '총무과', name: '큰손님', open: '1000' });
  const emp0 = (await F.readDb(page)).employees[0].id;
  const t0 = Date.now();
  await page.evaluate(async ([id, n]) => { const H = window.__prepaidTestHooks.devMoveForce; for (let k = 0; k < n; k++) { H.setModal({ type: 'topup', id }); const el = document.getElementById('topupAmount'); el.value = String(100 + (k % 50)); await H.call('saveTopup'); } }, [emp0, BIGN - 1]);
  const tImp = Date.now() - t0;
  const nTx = (await F.readDb(page)).transactions.length;
  console.log(`ℹ️ 6(c) 앱 저장 함수로 거래 ${BIGN - 1}건 쌓기 ${(tImp / 1000).toFixed(1)}초 · 장부 거래 ${nTx}건 · (CSV 5,000줄 미리보기는 6분을 넘겨 쓰지 않았다)`);
  await page.evaluate(() => window.__prepaidTestHooks.devMoveForce.setModal(null));
  const b = await F.backupNowFile(d, F.PW);
  ok(nTx >= BIGN && !!b.file, `6(c) 준비: 거래 ${nTx}건 장부 + 백업 파일(${Math.round((b.file ? b.file.text.length : 0) / 1024)}KB)`);
  await page.evaluate(id => window.__prepaidTestHooks.devMoveForce.setModal({ type: 'topup', id }), emp0);
  await page.fill('#topupAmount', '700'); await callF(page, 'saveTopup'); await sleep(1500);
  const nTx2 = (await F.readDb(page)).transactions.length;
  await F.goSettings(page); await F.openCard(page, 'ledger');
  const tt = Date.now();
  const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 15000 }), page.locator('[data-a="guard-restore"]').click()]);
  await ch.setFiles([bufOf('big.json', b.file.text)]);
  await page.waitForSelector('#keyPass1', { timeout: 60000 }); await page.fill('#keyPass1', F.PW);
  const tp = Date.now(); await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('.choice-modal [data-val="go"], .choice-modal [data-val="cancel"]', { timeout: 120000 });
  const secs = (Date.now() - tp) / 1000;
  const i = await winInfo(page);
  console.log(`ℹ️ 6(c) 거래 ${nTx2}건 장부(이 기기에만 1건 더): 암호를 넣은 뒤 비교 창까지 ${secs.toFixed(1)}초`);
  ok(!!i && secs < 5, `6(c) 거래 ${nTx2}건에서 비교 창이 ${secs.toFixed(1)}초 만에 뜬다(<5초)`);
  ok(!!i && (i.text.includes('백업이 지금보다 거래가 1건 적어요')) && JSON.stringify(primOf(i)) === '["cancel"]', '6(c) 순수 조상 파일이라 "거래가 1건 적어요" 줄·[취소]');
  await F.pickVal(page, 'cancel'); await d.ctx.close();
});

R.sc = '전체';
for (const d of devices) okNow(d.errors.length === 0, `${d.name}: 페이지 예외 없음` + (d.errors[0] ? ' — ' + d.errors[0] : ''));
okNow(devices.every(d => d.leaks.length === 0), '목 밖 호스트로 나간 요청 0건');
const unexpected = relays.flatMap(r => r.st.unexpected);
okNow(unexpected.length === 0, '목이 모르는 /api 경로 0건' + (unexpected[0] ? ' — ' + unexpected.slice(0, 3).join(', ') : ''));
await browser.close(); srv.close();
process.exit(R.finish());
