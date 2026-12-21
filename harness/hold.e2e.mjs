// 실행: node harness/hold.e2e.mjs        (부분: ONLY=S,OFF,ON,CUST  · 앱 사본: APP_HTML=<index.html 경로>)
// 1.0(PN) 확인 번호 · 임시 저장 — 무엇을 지키는 검사인가(계약서 .claude/reviews/release-2026-12/PN-contract.md §4):
//   ① 켜지 않은 가게(지금 모든 가게)는 손님 화면·홈·설정이 수정 전 앱과 같다(설정은 새 카드 한 장만 더). HOLD_FEATURE=false면 카드까지 없다.
//   ② 켜기: 활성 손님 전원에게 4자리·서로 다름·쉬운 번호 아님. 새 등록 다섯 길(한 명씩·빠른 등록·CSV·명단 승인·직접 전달) 모두 번호가 붙는다.
//      지운 손님의 번호는 다시 주지 않는다(난수 순서를 고정해 일부러 충돌을 만든다).
//   ③ 손님 흐름: 맞는 번호 → 큐 1건·거래 0건·직원/거래 바이트 동일 → 완료 화면 → "확인 기다리는 금액". 틀린 번호 5번 → 그날 막힘, 날짜가 바뀌면 풀림.
//      잔액 − 대기 합 초과 거절. 상한 3·30. 판에서 [뒤로] → 서명 그림 그대로. 번호가 화면 글자·DOM 어디에도 없음.
//   ④ 잠금 경계: 허용 액션 목록이 정확히 기대값, 판을 연 채 전 액션 스윕 → 거래·직원 바이트 그대로, 바뀐 meta는 holdQueue·holdFails뿐.
//   ⑤ 사장님: 배너·목록·[그대로 확인] → 거래 1건(서명·해시·note·잔액 전후), 장부 검사·증표 검사 통과. 어제 요청 → occurredAt·실사용일.
//      [모두 그대로 확인] 3건 → 사슬 연속. 잔액 모자람 → 확인 버튼 없음. [돌려보내기] → 큐만 줄고 거래 0.
//   ⑥ 백업 왕복: 암호 건 파일 → 새 기기 되찾기 → 번호·큐·holdCodesUsed 같음, holdFails는 안 따라감. 서버 백업 머리에 큐가 실리고 되찾아짐.
//      옛 판(live-beta65) 앱이 이 파일을 되찾아도 깨지지 않는다(모르는 키는 버린다).
//   덧붙임: A 서버 새 오류 코드의 한글 문구(register_daily_limit) · C 담당자 양식 6열 CSV(급량개수만 있고 금액이 빈 줄의 이유).
// 고정 자료는 실제 UI로 만든다(F.buildRegisteredFixture — 등록 가게·서버 백업·암호 건 파일). 모든 /api/**는 계약을 강제하는 목(lib/mock-relay.mjs).
// 손님 예시 이름은 가상 값이다.
import { chromium } from 'playwright';
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { makeRelay } from './lib/mock-relay.mjs';
import * as F from './lib/v1-fixtures.mjs';
import { lf3Map } from './lib/lf3-terms.mjs';

const APP_HTML = process.env.APP_HTML || '';
const OLD_HTML = process.env.OLD_HTML || (F.ROOT + '/.claude/snapshots/2026-12-15-AP-done/files/index.html');
const B65_HTML = F.baselineHtml('live-beta65');
// 한 출처(같은 저장소)에서 새 앱(/), 수정 전 앱(/old/), 옛 판(/b65/)을 함께 띄운다 — 같은 장부를 두 앱이 그리는 모습을 바이트로 비교하려고.
const srv = http.createServer((req, res) => {
  let p = req.url.split('?')[0]; let pick = APP_HTML;
  if (p.startsWith('/old/')) { p = p.slice(4); pick = OLD_HTML; } else if (p.startsWith('/b65/')) { p = p.slice(4); pick = B65_HTML; }
  const file = p === '/' ? '/index.html' : p;
  try {
    const body = (pick && file === '/index.html') ? readFileSync(pick) : readFileSync(F.ROOT + decodeURIComponent(file));
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch (_) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + srv.address().port + '/';
const baseOld = base + 'old/', base65 = base + 'b65/';
if (APP_HTML) console.log('ℹ️  APP_HTML=' + APP_HTML);
const R = F.makeReporter('hold.e2e — 확인 번호 · 임시 저장');
const { ok } = R;
const browser = await chromium.launch();
const sleep = F.sleep;
const SHOT = process.env.SHOT_DIR || '';

// ── 고정 자료: 등록 가게 + 손님 셋(홍길동 40,000 · 김영희 30,000 · 이철수 20,000) ──
const fx = await F.buildRegisteredFixture(browser, base, makeRelay, {});
const all = [];
async function device(name, { state = fx.state, relayState = fx.relayState, viewport, init } = {}) {
  const relay = makeRelay({ rows: F.ROWS }); if (relayState) relay.importState(relayState);
  const d = await F.newDevice(browser, base, name, { relay, storageState: state || undefined, viewport, init });
  d.relay = relay; all.push(d); return d;
}
let st0 = null, ids = {};
await R.scenario('S', async () => {
  const d = await device('S');
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  await F.addEmployee(page, { dept: '총무과', name: '김영희', open: '30000' });
  await F.addEmployee(page, { dept: '민원과', name: '이철수', open: '20000' });
  const db = await F.readDb(page);
  db.employees.forEach(e => { ids[e.name] = e.id; });
  ok(db.employees.length === 3 && ['홍길동', '김영희', '이철수'].every(n => ids[n]), `고정 자료: 손님 셋 — ${JSON.stringify(db.employees.map(e => e.name))}`, { v1: false });
  ok(!('holdEnabled' in db.meta) && !('holdQueue' in db.meta) && !('holdCodesUsed' in db.meta) && !('holdFails' in db.meta) && db.employees.every(e => !('code' in e)),
    '켜지 않은 가게: 새 meta 키 넷·직원 code가 저장소에 하나도 없다(기본값을 밀어 넣지 않는다)');
  st0 = await d.ctx.storageState({ indexedDB: true });
  await d.ctx.close();
});

// ── 도우미 ──
const H = (page, fn, arg) => page.evaluate(fn, arg);
async function setHold(page, v) { await H(page, v2 => window.__prepaidTestHooks.hold.setFeature(v2), v); await sleep(150); }
async function setRand(page, list) { await H(page, l => window.__prepaidTestHooks.hold.setRand(l), list); }
async function toCompose(page, name) {
  if (!(await page.locator('.cust-screen').count())) await F.lockNow(page);
  await page.waitForSelector('#custSearchInput', { timeout: 8000 });
  await page.fill('#custSearchInput', name);
  await page.waitForSelector('[data-a="cust-confirm"], [data-a="cust-pick"]', { timeout: 8000 });
  if (!(await page.locator('[data-a="cust-confirm"]').count())) { await page.locator('[data-a="cust-pick"]').first().click(); await page.waitForSelector('[data-a="cust-confirm"]'); }
  await page.locator('[data-a="cust-confirm"]').click();
  await page.waitForSelector('.cust-compose #signCanvas', { timeout: 8000 }); await sleep(200);
}
const sigData = page => H(page, () => { const c = document.querySelector('#signCanvas'); return c ? c.toDataURL() : ''; });
async function drawSig(page) { await F.drawSig(page, '.cust-sig #signCanvas'); await sleep(100); }
async function typeCode(page, code) { for (const k of String(code)) { await page.locator(`#holdPad [data-a="hold-key"][data-key="${k}"]`).click(); await sleep(60); } await sleep(350); }
async function holdOnce(page, name, amount, code) {
  await toCompose(page, name); await page.fill('#custAmountInput', String(amount)); await drawSig(page);
  await page.locator('[data-a="cust-hold-start"]').click(); await page.waitForSelector('#holdPad', { timeout: 5000 });
  await typeCode(page, code);
}
const holdState = page => H(page, () => window.__prepaidTestHooks.hold.state());
const appText = page => H(page, () => { const a = document.querySelector('#app'); return a ? a.innerText : ''; });
const appHtml = page => H(page, () => { const a = document.querySelector('#app'); return a ? a.innerHTML : ''; });
const metaMinus = (m, keys) => { const o = {}; Object.keys(m).sort().forEach(k => { if (!keys.includes(k)) o[k] = m[k]; }); return JSON.stringify(o); };
const easyNode = c => /^(\d)\1{3}$/.test(c) || '0123456789'.includes(c) || '9876543210'.includes(c) || ['1004', '2580'].includes(c);
const codeIn = (s, c) => new RegExp('(?<![0-9])' + c + '(?![0-9])').test(s);
async function shot(page, name) { if (SHOT) await page.screenshot({ path: `${SHOT}/${name}.png` }).catch(() => {}); }
async function enableViaUi(page, rand) {
  if (rand) await setRand(page, rand);
  await F.goSettings(page); await F.openCard(page, 'hold');
  await page.locator('[data-a="hold-enable"]').click();
  await page.waitForSelector('.choice-modal', { timeout: 8000 });
}

// ══ OFF: 켜지 않은 가게 = 수정 전 앱과 같은 화면 ══
// 같은 출처·같은 장부를 수정 전 앱(/old/)과 새 앱(/)이 그린 #app을 비교한다(손님 요청 화면·상세·홈·설정).
// 약관 판이 다른 수정 전 앱은 새 판에 동의한 장부를 열면 '이용약관이 바뀌었어요' 창부터 띄운다(화면 비교가 창에 막힌다, 2026-12-19 판 2026-12b).
//   이 비교가 보는 것은 임시 저장이 꺼진 화면이므로, 각 앱에게 그 앱의 약관 판에 동의한 장부를 준다.
const OLD_TV = (readFileSync(OLD_HTML, 'utf8').match(/const TERMS_VER='([^']*)'/) || [])[1] || F.TERMS_VER;
async function snapScreens(page, b, { feature } = {}) {
  await page.goto(b + '?e2e=1', { waitUntil: 'load' });
  await F.putMeta(page, { termsAgreedVer: b === baseOld ? OLD_TV : F.TERMS_VER });
  await page.goto(b + '?e2e=1', { waitUntil: 'load' });
  if (feature !== undefined) { await page.waitForFunction(() => !!(window.__prepaidTestHooks && window.__prepaidTestHooks.hold) || !!window.__prepaidTestHooks, null, { timeout: 8000 }); if (await H(page, () => !!window.__prepaidTestHooks.hold)) await setHold(page, feature); }
  await F.unlock(page); await sleep(1500);
  const out = {};
  await F.goHome(page); await sleep(500); out.home = await appHtml(page);
  await F.goSettings(page); for (const k of ['employees', 'basic', 'pin']) await F.openCard(page, k).catch(() => {});
  await sleep(300);
  // L3: 설정 화면의 묶음·카드 배치가 바뀌었다(수정 전 앱과 통째로 비교할 수 없다) — 임시 저장이 꺼진 가게에서 "그대로여야 하는 것"은 이 세 카드(손님 목록·가게 정보·비밀번호)의 펼친 모습이다.
  out.settings = await H(page, () => [...document.querySelectorAll('.settings-card')].filter(c => { const h = c.querySelector('.fold-head[data-card]'); return h && ['employees', 'basic', 'pin'].includes(h.dataset.card); }).map(c => c.outerHTML).join('\n'));
  out.hasHoldCard = await page.locator('.fold-head[data-card="hold"]').count();
  await toCompose(page, '홍길동'); out.compose = await appHtml(page);
  await page.locator('[data-a="cust-history"]').click(); await page.waitForSelector('.cust-detail'); out.self = await appHtml(page);
  return out;
}
// 앱 판 표기(설정 [앱 정보]의 'v1.0.0-beta.NN')는 판을 올릴 때마다 달라지므로 비교에서 뺀다 — 이 단언이 보는 것은 '임시 저장이 꺼진 화면이 수정 전과 같은가'다.
// BL(베타 표시): 이름 뒤 꼬리표(<span class="brand-tag">…</span>)와 앱 정보의 '앱 이름' 줄도 판 표기처럼 비교에서 뺀다(수정 전 앱에는 없다 — 화면 구조 비교가 목적).
const verless = h => String(h).replace(/v\d+\.\d+\.\d+(?:-beta\.\d+)?/g, 'v[판]').replace(/<span class="brand-tag">[^<]*<\/span>/g, '').replace(/<div class="meta info-name">[^<]*<\/div>/g, '')
  // MF-4(방식 먼저 고르기, 2026-12-19 시험 구현): 설정 맨 위 "쓰는 방식" 줄은 임시 저장과 무관하게 새로 생긴 카드다 — 비교에서 뗀다(그 밖은 바이트까지 같아야 한다).
  .replace(/<div class="card mode-row">.*?<div class="mode-row-desc">[^<]*<\/div><\/div>(?:<button[^>]*data-a="mode-switch"[^>]*>[^<]*<\/button>)?<\/div>/g, '');
const sameHtml = (a, b) => verless(a) === verless(b);
const firstDiff = (a0, b0) => { const a = verless(a0), b = verless(b0); let i = 0; while (i < a.length && a[i] === b[i]) i++; return `@${i}: …${a.slice(Math.max(0, i - 60), i + 60)}… ≠ …${b.slice(Math.max(0, i - 60), i + 60)}…`; };
await R.scenario('OFF', async () => {
  const d = await device('OFF', { state: st0 });
  const { page } = d;
  const oldS = await snapScreens(page, baseOld);
  const newS = await snapScreens(page, base);
  for (const k of ['compose', 'self', 'home', 'settings']) { const o = k === 'settings' ? lf3Map(oldS[k]) : oldS[k]; ok(sameHtml(o, newS[k]), `① 켜지 않은 가게 — ${k === 'settings' ? '설정의 손님 목록·가게 정보·비밀번호 카드(펼친 모습, §6 낱말 치환만 거침)' : k + ' 화면'}가 수정 전 앱과 바이트까지 같다${sameHtml(o, newS[k]) ? '' : ' — ' + firstDiff(o, newS[k])}`); }
  ok(newS.hasHoldCard === 1 && oldS.hasHoldCard === 0, `① 설정에는 [바쁠 때 임시 저장] 카드 한 장만 더 있다(켜는 자리) — 새 ${newS.hasHoldCard} · 예전 ${oldS.hasHoldCard}`);
  const db = await F.readDb(page);
  ok(!('holdEnabled' in db.meta) && !('holdQueue' in db.meta) && db.employees.every(e => !('code' in e)), '① 화면을 둘러봐도 새 저장 값이 생기지 않는다');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ ON: 켜기 · 번호 · 새 등록 다섯 길 ══
let st1 = null, codes = {};
await R.scenario('ON', async () => {
  const d = await device('ON', { state: st0 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const before = await F.readDb(page);
  // 쉬운 번호(1234·0000)와 같은 번호를 먼저 내놓게 해, 뽑기가 그것을 건너뛰는지 본다.
  await enableViaUi(page, [1234, 0, 7316, 7316, 8429, 6053]);
  const t = await F.choiceText(page);
  ok(t.includes('임시 저장을 켰어요') && t.includes('3명'), `② 켜면 "손님 3명에게 확인 번호를 드렸어요" — ${t.slice(0, 160)}`);
  await shot(page, 'on-dialog-412');
  await F.pickVal(page, 'codes'); await page.waitForSelector('.hold-codes-modal');
  const rows = await page.locator('.hold-codes tbody tr').allInnerTexts();
  await shot(page, 'codes-modal-412');
  const db = await F.readDb(page);
  db.employees.forEach(e => { codes[e.name] = e.code; });
  const cs = db.employees.map(e => e.code);
  ok(cs.every(c => /^\d{4}$/.test(c)) && new Set(cs).size === 3, `② 전원 4자리·서로 다름 — ${JSON.stringify(cs)}`);
  ok(JSON.stringify(cs.slice().sort()) === JSON.stringify(['6053', '7316', '8429']), `② 쉬운 번호(1234·0000)와 이미 준 번호는 건너뛴다 — ${JSON.stringify(cs)}`);
  ok(!(await Promise.all(cs.map(c => H(page, x => window.__prepaidTestHooks.hold.easy(x), c)))).some(Boolean) && !cs.some(easyNode), '② 쉬운 번호 없음(같은 숫자 4개·차례 4자리·흔한 번호)');
  ok(db.meta.holdEnabled === true && Array.isArray(db.meta.holdCodesUsed) && db.meta.holdCodesUsed.length === 3, `② meta.holdEnabled·holdCodesUsed(3) — ${JSON.stringify([db.meta.holdEnabled, db.meta.holdCodesUsed])}`);
  ok(JSON.stringify(db.transactions) === JSON.stringify(before.transactions), '② 켜도 거래는 한 바이트도 바뀌지 않는다');
  ok(rows.length === 3 && rows.every(r => /\d{4}/.test(r)), `② [확인 번호 한꺼번에 보기] 표 — ${JSON.stringify(rows)}`);
  await page.locator('.hold-codes-modal [data-a="close-modal"]').click(); await sleep(200);
  const sum = await F.cardSummary(page, 'hold');
  ok(sum.includes('켜져 있어요'), `② 카드 요약 "켜져 있어요" — ${sum}`);
  st1 = await d.ctx.storageState({ indexedDB: true });
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ REG: 켠 뒤 새 등록 다섯 길 모두 번호 · 지운 손님 번호는 다시 주지 않는다 ══
// 명단 승인·직접 전달은 이 가게의 공개키로 실제 암호문을 만들어 넣는다(담당자 웹과 같은 모양).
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
const delEmpRecord = (page, id) => page.evaluate(id2 => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const t = r.result.transaction('employees', 'readwrite'); t.objectStore('employees').delete(id2); t.oncomplete = () => res(true); t.onerror = () => rej(t.error); }; }), id);
await R.scenario('REG', async () => {
  const d = await device('REG', { state: st1 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const used0 = (await F.readDb(page)).meta.holdCodesUsed;
  const codeOf = async (name) => { const e = (await F.readDb(page)).employees.find(x => x.name === name); return e ? e.code : undefined; };
  const okCode = (c, used) => typeof c === 'string' && /^\d{4}$/.test(c) && !easyNode(c) && !used.includes(c);
  // ① 한 명씩 — 번호 없이(초기 선입금 0) 올린 손님에게도 번호가 붙는다. 이 손님은 곧 지운다(기록 0건 → 완전 삭제와 같은 상태).
  await setRand(page, [5182]);
  await F.addEmployee(page, { dept: '총무과', name: '지울손님', open: '' });
  const gone = (await F.readDb(page)).employees.find(e => e.name === '지울손님');
  ok(gone && gone.code === '5182', `② 한 명씩 등록 → 번호 — ${gone && gone.code}`);
  ok((await F.readDb(page)).meta.holdCodesUsed.includes('5182'), '② 준 번호는 holdCodesUsed에 남는다');
  await delEmpRecord(page, gone.id); await F.reloadUnlock(page);
  // 지운 손님 번호(5182)를 두 번, 쉬운 번호(1111)를 한 번 먼저 내놓게 한다 → 그다음 것(5309)이 나와야 한다.
  await setRand(page, [5182, 5182, 1111, 5309]);
  await F.addEmployee(page, { dept: '총무과', name: '박하늘', open: '10000' });
  ok((await codeOf('박하늘')) === '5309', `② 지운 손님의 번호(5182)는 다시 주지 않는다 — 박하늘 ${await codeOf('박하늘')}`);
  // ② 빠른 등록
  await F.goSettings(page); await F.openCard(page, 'enroll-manual');
  await page.fill('#quickAddDept', '총무과'); await page.fill('#quickAddName', '최바다'); await page.fill('#quickAddOpen', '15000');
  await page.locator('[data-a="quick-add-employee"]').click(); await sleep(800);
  let c = await codeOf('최바다'); ok(okCode(c, used0), `② 빠른 등록 → 번호 — ${c}`);
  // ③ CSV
  const csv = ['소속,부서,이름,금액', ',시설과,윤가람,12000', ',시설과,윤나래,13000'].join('\r\n') + '\r\n';
  await page.locator('#csvFile').setInputFiles({ name: 'pn.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await page.waitForSelector('[data-a="exec-csv"]', { timeout: 8000 }); await page.locator('[data-a="exec-csv"]').click(); await sleep(1200);
  const c1 = await codeOf('윤가람'), c2 = await codeOf('윤나래');
  ok(okCode(c1, used0) && okCode(c2, used0) && c1 !== c2, `② CSV → 두 줄 모두 번호(서로 다름) — ${c1}, ${c2}`);
  // ④ 명단 승인(서버 경유) · ⑤ 직접 전달 — 같은 가게 공개키로 암호문을 만든다
  const meta = (await F.readDb(page)).meta;
  await sealSetup(page, meta.pubKey);
  const itemsA = [{ name: '한여름', dept: '세무과', amount: 21000 }];
  const sumA = await page.evaluate(async its => ({ total_amount: 21000, member_count: 1, batch_hash: await window.__pnHash(its) }), itemsA);
  const ctA = await page.evaluate(its => window.__pnSeal(its), itemsA);
  let approved = 0;
  d.override = async (route, p) => {
    const J = (b, s) => route.fulfill({ status: s || 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(b) });
    if (p === '/api/inbox') { await J([{ summary_id: 'sid-pn-1', summary: { institution: '광진구청', department: '세무과', restaurant_id: F.RID, restaurant_name: F.SHOP, year_month: '2026-12', ...sumA }, ciphertext: ctA, status: 'PENDING' }]); return true; }
    if (p === '/api/approve') { approved++; await J({ ok: true }); return true; }
    return false;
  };
  await F.goSettings(page); await F.openCard(page, 'enroll-auto');
  await page.locator('[data-a="relay-inbox"]').click();
  await page.waitForSelector('[data-a="relay-approve"]', { timeout: 10000 });
  await page.locator('[data-a="relay-approve"]').click(); await sleep(2000);
  c = await codeOf('한여름'); ok(okCode(c, used0), `② 명단 승인 → 번호 — ${c} (승인 통보 ${approved})`);
  d.override = null;
  if (await page.locator('[data-a="close-modal"]').count()) await page.locator('[data-a="close-modal"]').first().click().catch(() => {});
  const itemsB = [{ name: '서다온', dept: '복지과', amount: 18000 }];
  const json = await page.evaluate(async ({ its, rid, shop }) => JSON.stringify({ v: 1, type: 'direct-transfer', transfer_id: 'tid-pn-1', restaurant_id: rid, restaurant_name: shop, institution: '광진구청', department: '복지과', year_month: '2026-12',
    summary: { total_amount: 18000, member_count: 1, batch_hash: await window.__pnHash(its) }, ciphertext: await window.__pnSeal(its) }), { its: itemsB, rid: F.RID, shop: F.SHOP });
  await F.goSettings(page); await F.openCard(page, 'enroll-manual');
  await page.locator('#directTransferFile').setInputFiles({ name: 'pn.json', mimeType: 'application/json', buffer: Buffer.from(json, 'utf8') });
  await sleep(2000);
  c = await codeOf('서다온'); ok(okCode(c, used0), `② 직접 전달 → 번호 — ${c}`);
  const db = await F.readDb(page);
  const act = db.employees.filter(e => !e.isDeleted);
  ok(act.every(e => /^\d{4}$/.test(e.code)) && new Set(act.map(e => e.code)).size === act.length, `② 활성 손님 전원 번호·서로 다름(${act.length}명)`);
  ok(db.meta.holdCodesUsed.includes('5182') && act.every(e => db.meta.holdCodesUsed.includes(e.code)), '② holdCodesUsed = 지금까지 준 번호 전부(지운 손님 것 포함)');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ CUST: 손님 흐름 ══
let st2 = null;
await R.scenario('CUST', async () => {
  const d = await device('CUST', { state: st1, viewport: { width: 412, height: 900 } });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const before = await F.readDb(page);
  await toCompose(page, '홍길동');
  ok(await page.locator('.cust-req-actions.hold3 [data-a="cust-hold-start"]').count() === 1, '③ compose에 [확인 번호로 임시 저장] — 진한 [사장님 확인 받기] 아래 줄');
  ok(await page.locator('.cust-compose .btn-primary').count() === 1, '③ 진한 버튼은 화면에 하나');
  await page.fill('#custAmountInput', '9000'); await drawSig(page);
  const sig0 = await sigData(page);
  await page.locator('[data-a="cust-hold-start"]').click(); await page.waitForSelector('#holdPad', { timeout: 5000 });
  await shot(page, 'pad-412');
  const padTxt = await page.locator('#holdPad').innerText();
  ok(padTxt.includes('홍길동님 확인 번호') && padTxt.includes('9,000원'), `③ 판 제목 "○○○님 확인 번호"·금액 크게 — ${padTxt.replace(/\s+/g, ' ').slice(0, 80)}`);
  ok(await page.locator('#holdPad input').count() === 0, '③ 판에는 입력 칸이 없다(기기 키보드를 띄우지 않는다)');
  ok(await page.locator('.cust-compose #signCanvas').count() === 1, '③ 판 뒤에 캔버스가 그대로 있다(노드를 갈아 끼우지 않는다)');
  await page.locator('[data-a="hold-pad-back"]').click(); await sleep(200);
  ok(await page.locator('#holdPad').count() === 0 && (await sigData(page)) === sig0 && (await page.inputValue('#custAmountInput')) === '9000', '③ [뒤로] → 서명 그림·금액 그대로');
  // 틀린 번호 한 번
  await page.locator('[data-a="cust-hold-start"]').click(); await page.waitForSelector('#holdPad');
  const wrong = codes['홍길동'] === '9999' ? '9998' : String((Number(codes['홍길동']) + 1) % 10000).padStart(4, '0');
  await typeCode(page, wrong);
  ok((await page.locator('#holdPadMsg').innerText()).includes('번호가 맞지 않아요 (남은 횟수 4번)'), `③ 틀리면 판 안에 "번호가 맞지 않아요 (남은 횟수 4번)" — ${await page.locator('#holdPadMsg').innerText()}`);
  let db = await F.readDb(page);
  ok(db.meta.holdFails && db.meta.holdFails.n && db.meta.holdFails.n[ids['홍길동']] === 1 && !(db.meta.holdQueue || []).length, '③ 틀린 횟수만 남고 큐는 그대로');
  // 맞는 번호
  await typeCode(page, codes['홍길동']);
  await page.waitForSelector('.cust-held', { timeout: 5000 });
  await shot(page, 'held-412');
  const heldTxt = await page.locator('.cust-held').innerText();
  ok(heldTxt.includes('임시 저장했어요') && heldTxt.includes('홍길동님') && heldTxt.includes('9,000원') && heldTxt.includes('사장님이 확인하면 장부에 들어가요'), `③ 완료 화면 — ${heldTxt.replace(/\s+/g, ' ')}`);
  db = await F.readDb(page);
  const q = db.meta.holdQueue || [];
  ok(q.length === 1 && q[0].employeeId === ids['홍길동'] && q[0].amount === 9000 && /^data:image\/png;base64,/.test(q[0].sig) && q[0].day && q[0].at > 0, `③ 큐 1건 {employeeId, amount, sig(PNG), at, day} — ${JSON.stringify(q.map(x => ({ ...x, sig: x.sig.length })))}`);
  ok(JSON.stringify(db.transactions) === JSON.stringify(before.transactions), '③ 거래 0건 — 거래 저장소 바이트 그대로(사슬·chainTip도)');
  ok(JSON.stringify(db.employees) === JSON.stringify(before.employees), '③ 직원 저장소 바이트 그대로');
  ok(metaMinus(db.meta, ['holdQueue', 'holdFails']) === metaMinus(before.meta, ['holdQueue', 'holdFails']), '③ 바뀐 meta는 holdQueue·holdFails뿐');
  // 큐의 서명은 1비트 PNG 320px(사장님 확인 받기와 같은 축소)
  const png = Buffer.from(q[0].sig.split(',')[1], 'base64');
  ok(png.readUInt32BE(16) <= 320 && png[24] === 1, `③ 서명은 1비트 PNG·폭 320 이하 — 폭 ${png.readUInt32BE(16)} 비트 ${png[24]}`);
  // 10초 뒤 처음으로
  await sleep(10600);
  ok((await holdState(page)).custStage === 'search' && await page.locator('#custSearchInput').count() === 1, '③ 완료 화면은 10초 뒤 처음 화면으로');
  // 다시 들어오면 "확인 기다리는 금액"
  await toCompose(page, '홍길동');
  const errTxt = await page.locator('#custAmtErr').innerText();
  const balTxt = await page.locator('#custAmtBal').innerText();
  ok(errTxt === '확인 기다리는 금액 9,000원 (1건)' && balTxt === '잔액 40,000원이 남아있어요', `③ 잔액은 장부 그대로, 확인 기다리는 금액은 따로 한 줄 — "${balTxt}" / "${errTxt}"`);
  await shot(page, 'compose-pend-412');
  // 잔액 − 대기 합 초과 거절(40,000 − 9,000 = 31,000)
  await page.fill('#custAmountInput', '35000'); await drawSig(page);
  await page.locator('[data-a="cust-hold-start"]').click(); await sleep(300);
  ok(await page.locator('#holdPad').count() === 0 && (await page.locator('#custSignErr').innerText()).includes('기다리는 금액 빼고 31,000원까지 돼요'), `③ 잔액 − 확인 기다리는 금액 초과는 판을 열지 않는다 — ${await page.locator('#custSignErr').innerText()}`);
  await page.locator('[data-a="cust-history"]').click(); await page.waitForSelector('.cust-detail');
  ok((await page.locator('.cust-hold-pend').innerText()) === '확인 기다리는 금액 9,000원 (1건)' && (await page.locator('.cust-bal').innerText()).includes('40,000원'), '③ 상세 화면도 잔액 아래 따로 한 줄');
  // 번호가 손님 화면 글자·DOM 어디에도 없다(검색 결과·확인 카드·compose·상세·판·완료 화면)
  const leak = [];
  const look = async tag => { const t = await appText(page), h = await H(page, () => document.documentElement.outerHTML); for (const [n, c2] of Object.entries(codes)) if (codeIn(t, c2) || codeIn(h, c2)) leak.push(`${tag}:${n}`); };
  await look('상세');
  await page.locator('[data-a="cust-back"]').click(); await page.fill('#custSearchInput', '김'); await sleep(300); await look('검색');
  await page.fill('#custSearchInput', '김영희'); await page.waitForSelector('[data-a="cust-confirm"]'); await look('확인 카드');
  await page.locator('[data-a="cust-confirm"]').click(); await page.waitForSelector('#signCanvas'); await look('compose');
  await page.fill('#custAmountInput', '1000'); await drawSig(page); await page.locator('[data-a="cust-hold-start"]').click(); await page.waitForSelector('#holdPad'); await look('판');
  await typeCode(page, codes['김영희'].slice(0, 2)); await look('판(두 자리)');
  ok(leak.length === 0, `③ 확인 번호가 손님 화면 글자·DOM(속성·data-*)에 없다 — ${JSON.stringify(leak)}`);
  // 5번 틀리면 그날 막힘
  await page.locator('[data-a="hold-key"][data-key="clear"]').click();
  const wrongK = codes['김영희'] === '1357' ? '2468' : (codes['김영희'][0] === '9' ? '8' : '9') + codes['김영희'].slice(1);
  for (let i = 0; i < 5; i++) { if (!(await page.locator('#holdPad').count())) break; await typeCode(page, wrongK); }
  ok(await page.locator('#holdPad').count() === 0, '③ 5번 틀리면 판이 닫힌다');
  const title = await page.locator('.cust-sign-title').innerText();
  ok(title.includes('오늘은 임시 저장을 쓸 수 없어요') && title.includes('[사장님 확인 받기]') && await page.locator('[data-a="cust-hold-start"]').count() === 0, `③ 그날은 버튼 자리 대신 이유 한 줄 — ${title.replace(/\n/g, ' / ')}`);
  ok((await H(page, () => window.__prepaidTestHooks.lockState().signPadEmpty)) === false, '③ 막혀도 그린 서명은 그대로([사장님 확인 받기]로 이어 갈 수 있다)');
  ok(await page.locator('.cust-compose button[disabled]').count() === 0, '③ 회색(disabled) 버튼 없음');
  await shot(page, 'compose-blocked-412');
  db = await F.readDb(page);
  ok(db.meta.holdFails.n[ids['김영희']] === 5 && (db.meta.holdQueue || []).length === 1, `③ 틀린 횟수 5 · 큐 그대로 — ${JSON.stringify(db.meta.holdFails)}`);
  // 날짜가 바뀌면 풀린다(어제 날짜로 적힌 횟수)
  const y = new Date(Date.now() - 86400000); const yd = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  await F.putMeta(page, { holdFails: { day: yd, n: db.meta.holdFails.n } });
  await page.reload({ waitUntil: 'load' }); await page.waitForSelector('.cust-screen');
  await toCompose(page, '김영희');
  ok(await page.locator('[data-a="cust-hold-start"]').count() === 1, '③ 날짜가 바뀌면 다시 쓸 수 있다');
  // 상한: 손님당 3건, 가게 30건(큐를 직접 채워 본다 — 화면 판정만)
  await page.locator('[data-a="cust-back"]').click();
  const it = q[0];
  const mk = (n, emp) => Array.from({ length: n }, (_, i) => ({ ...it, id: 'pn-cap-' + emp + i, employeeId: emp, amount: 100 }));
  await F.putMeta(page, { holdQueue: mk(3, ids['이철수']) });
  await page.reload({ waitUntil: 'load' }); await page.waitForSelector('.cust-screen'); await toCompose(page, '이철수');
  ok((await page.locator('.cust-sign-title').innerText()).includes('확인 기다리는 사용이 3건이라 안 돼요') && await page.locator('[data-a="cust-hold-start"]').count() === 0, '③ 손님당 3건이면 더 못 한다(이유 한 줄)');
  await page.locator('[data-a="cust-back"]').click();
  await F.putMeta(page, { holdQueue: [...mk(2, ids['이철수']), ...Array.from({ length: 28 }, (_, i) => ({ ...it, id: 'pn-cap-s' + i, employeeId: ids['홍길동'], amount: 1 }))] });
  await page.reload({ waitUntil: 'load' }); await page.waitForSelector('.cust-screen'); await toCompose(page, '이철수');
  ok((await page.locator('.cust-sign-title').innerText()).includes('지금은 임시 저장이 가득 찼어요') && await page.locator('[data-a="cust-hold-start"]').count() === 0, '③ 가게 전체 30건이면 더 못 한다(이유 한 줄)');
  await page.locator('[data-a="cust-back"]').click();
  await F.putMeta(page, { holdQueue: q, holdFails: undefined });
  st2 = await d.ctx.storageState({ indexedDB: true });
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});
// ══ LOCK: 잠금 경계 — 허용 액션 목록 · 판을 연 채 전 액션 스윕 ══
await R.scenario('LOCK', async () => {
  const d = await device('LOCK', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const allowed = (await H(page, () => window.__prepaidTestHooks.lockAllowed())).slice().sort();
  const expected = ['pin-key', 'pin-reset', 'pin-forgot', 'pin-forgot-cancel', 'pin-forgot-restore', 'pin-recover-pass', 'pin-newpin-cancel', 'lock-to-pin', 'pin-to-cust', 'cust-pick', 'cust-confirm', 'cust-cancel', 'cust-clear', 'cust-back', 'cust-call-owner', 'cust-request', 'cust-history', 'cust-amt-quick', 'cust-sign-clear', 'cust-sign-submit', 'pass-ok', 'pass-cancel', 'pass-toggle', 'choice-pick', 'cust-hold-start', 'hold-key', 'hold-pad-back'].sort();
  ok(JSON.stringify(allowed) === JSON.stringify(expected), `④ 잠금 허용 목록 = 예전 목록 + 임시 저장 셋(cust-hold-start·hold-key·hold-pad-back) — ${JSON.stringify(allowed.filter(a => !expected.includes(a)))} / 빠짐 ${JSON.stringify(expected.filter(a => !allowed.includes(a)))}`);
  const owner = (await H(page, () => window.__prepaidTestHooks.clickActionKeys())).filter(k => /^hold-/.test(k) && !['hold-key', 'hold-pad-back'].includes(k));
  ok(owner.length >= 9 && owner.every(k => !allowed.includes(k)), `④ 사장님 쪽 임시 저장 액션(${owner.join('·')})은 잠금 허용 목록 밖`);
  await toCompose(page, '김영희'); await page.fill('#custAmountInput', '1000'); await drawSig(page);
  await page.locator('[data-a="cust-hold-start"]').click(); await page.waitForSelector('#holdPad');
  await typeCode(page, '12');
  const before = await F.readDb(page);
  const n = await page.evaluate(() => {
    const keys = window.__prepaidTestHooks.clickActionKeys();
    keys.forEach(k => { const b = document.createElement('button'); Object.assign(b.dataset, { a: k, id: 'cx-3', sid: 'sid', key: '1', screen: 'settings', dept: 'X', ctx: 'settings', tab: 'employee', amount: '9000', g: 'g', idx: '0' }); document.body.appendChild(b); b.dispatchEvent(new MouseEvent('click', { bubbles: true })); b.remove(); });
    return keys.length;
  });
  await sleep(1500);
  const after = await F.readDb(page);
  ok(n >= 60, `④ 전 액션 스윕(${n}개)`);
  ok(JSON.stringify(after.transactions) === JSON.stringify(before.transactions) && JSON.stringify(after.employees) === JSON.stringify(before.employees), '④ 판을 연 채 모든 액션을 눌러도 거래·직원 바이트 그대로');
  ok(metaMinus(after.meta, ['holdQueue', 'holdFails']) === metaMinus(before.meta, ['holdQueue', 'holdFails']), '④ 바뀔 수 있는 meta는 holdQueue·holdFails뿐');
  ok((await H(page, () => window.__prepaidTestHooks.lockState().locked)) === true && await page.locator('.modal-back').count() === 0 && await page.locator('.nav').count() === 0, '④ 스윕 뒤에도 잠금 유지·사장님 화면·창 없음');
  // holdLockedWrite는 두 키 밖을 거절한다 — 구조 확인(앱 안 함수 본문)
  ok(d.errors.length === 0, `페이지 예외 0 — ${JSON.stringify(d.errors.slice(0, 2))}`);
  await d.ctx.close();
});

// ══ OWNER: 사장님 — 배너·목록·[그대로 확인]·[모두 그대로 확인]·잔액 모자람·[돌려보내기] ══
await R.scenario('OWNER', async () => {
  const d = await device('OWNER', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const tr = await F.waitToast(page, /임시 저장한 사용/, 2500);
  ok(!tr, `⑤ V2(R-2): 앱을 다시 열 때 이미 있던 건은 "새로" 토스트로 다시 알리지 않는다(배너가 말한다) — ${JSON.stringify(tr)}`);
  // 이번 실행에서 손님이 하나 더 임시 저장 → 잠금을 풀면 토스트 한 번
  await holdOnce(page, '이철수', 1000, codes['이철수']); await page.waitForSelector('.cust-held');
  await page.locator('[data-a="cust-back"]').click(); await F.unlock(page);
  const t0 = await F.waitToast(page, /임시 저장한 사용/);
  ok(t0.includes('손님이 임시 저장한 사용이 1건 새로 있어요'), `⑤ 이번 실행에서 새로 생긴 건은 잠금을 풀 때 토스트로 한 번 — ${t0}`);
  await F.goHome(page);
  const ban = await page.locator('.hold-banner').innerText().catch(() => '');
  ok(ban.trim() === '확인 기다리는 사용 2건 · 합계 10,000원 — 눌러서 확인' && await page.locator('.hold-banner .banner-x').count() === 0, `⑤ 홈 맨 위 배너(닫기 없음) — ${ban}`);
  ok(await H(page, () => { const b = document.querySelector('.stack > .banner'); return !!b && b.classList.contains('hold-banner'); }), '⑤ 배너가 홈 맨 위');
  const db0 = await F.readDb(page); const it0 = db0.meta.holdQueue[0];
  await page.locator('.hold-banner').click(); await page.waitForSelector('.hold-modal');
  await shot(page, 'owner-list-412');
  const item = await page.locator('.hold-item').first().innerText();
  ok(item.includes('홍길동') && item.includes('9,000원') && item.includes('확인 뒤 잔액 40,000원 → 31,000원') && await page.locator('.hold-item').first().locator('.hold-item-sig img').count() === 1, `⑤ 목록: 이름·금액·요청 시각·서명 그림·확인 뒤 잔액 — ${item.replace(/\s+/g, ' ')}`);
  ok(await page.locator('.hold-modal input').count() === 0, '⑤ 금액 고치기 없음(입력 칸 없음)');
  await page.locator('[data-a="hold-confirm"]').first().click(); await sleep(1200);
  let db = await F.readDb(page);
  const tx = db.transactions.find(t => !db0.transactions.some(x => x.id === t.id));
  const sh = crypto.createHash('sha256').update(it0.sig).digest('hex');
  ok(!!tx && tx.type === 'use' && tx.amount === 9000 && tx.employeeId === ids['홍길동'] && tx.beforeBalance === 40000 && tx.afterBalance === 31000 && tx.signatureData === it0.sig && tx.signatureHash === sh && tx.reason === '서명 확인' && tx.hv === 2,
    `⑤ [그대로 확인] → 사용 거래 1건(서명·해시·사유·잔액 전후 — 사용 등록과 같은 모양) — ${JSON.stringify(tx && { ...tx, signatureData: tx.signatureData.length })}`);
  ok(!!tx && /^임시 저장 \d+\/\d+ \d\d:\d\d · 확인 번호로 본인 확인$/.test(tx.note) && !tx.occurredAt, `⑤ note "임시 저장 M/D HH:MM · 확인 번호로 본인 확인"(오늘 요청은 실사용일 없음) — ${tx && tx.note}`);
  ok((db.meta.holdQueue || []).length === 1 && db.transactions.length === db0.transactions.length + 1 && db.meta.txCount === db.transactions.length, '⑤ 큐에서 빠지고 거래 1건 · 꼬리 앵커(txCount)도 따라옴');
  const chk = await H(page, async () => { const H2 = window.__prepaidTestHooks; const c = await H2.verifyChain(); const ids2 = H2.custActive().map(e => e.id); const v = []; for (const i of ids2) v.push(await H2.verifyBalanceFor(i)); return { ok: c.ok, broken: c.broken.length, v }; });
  ok(chk.ok && chk.broken === 0 && chk.v.every(x => x.integrityOk && x.crossOk), `⑤ 장부 검사 통과 · 증표 검사(잔액 3중 검증) 경고 0 — ${JSON.stringify(chk)}`);
  ok(await page.locator('.receipt-modal').count() === 0 && (await F.toastText(page)).includes('1건을 장부에 넣었어요'), `⑤ 증표 화면 직행 없음 · 토스트 "1건을 장부에 넣었어요" — ${await F.toastText(page)}`);
  await page.locator('[data-a="hold-confirm"]').first().click(); await sleep(1000);
  ok(await page.locator('.hold-banner').count() === 0, '⑤ 다 확인하면 배너가 사라진다');
  // 어제 요청 1건 + 오늘 3건(같은 손님) + 잔액 모자라는 1건
  const y = new Date(Date.now() - 86400000); const yd = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  const tdN = new Date(); const td = `${tdN.getFullYear()}-${String(tdN.getMonth() + 1).padStart(2, '0')}-${String(tdN.getDate()).padStart(2, '0')}`;
  const base0 = Date.now() - 3600000;
  const q2 = [{ id: 'pn-y', employeeId: ids['김영희'], amount: 5000, sig: it0.sig, at: y.getTime(), day: yd },
    { id: 'pn-a', employeeId: ids['이철수'], amount: 1000, sig: it0.sig, at: base0 + 1000, day: td },
    { id: 'pn-b', employeeId: ids['이철수'], amount: 2000, sig: it0.sig, at: base0 + 2000, day: td },
    { id: 'pn-c', employeeId: ids['이철수'], amount: 3000, sig: it0.sig, at: base0 + 3000, day: td },
    { id: 'pn-big', employeeId: ids['김영희'], amount: 999000, sig: it0.sig, at: base0 + 4000, day: td }];
  await F.putMeta(page, { holdQueue: q2 }); await F.reloadUnlock(page); await F.goHome(page);
  await page.locator('.hold-banner').click(); await page.waitForSelector('.hold-modal');
  const big = await page.locator('.hold-item[data-hid="pn-big"]').innerText();
  ok(big.includes('잔액이 모자라요(잔액 30,000원)') && await page.locator('.hold-item[data-hid="pn-big"] [data-a="hold-confirm"]').count() === 0 && await page.locator('.hold-item[data-hid="pn-big"] [data-a="hold-return"]').count() === 1,
    `⑤ 잔액이 모자라게 된 건 — [그대로 확인] 없이 이유 한 줄 + [돌려보내기] — ${big.replace(/\s+/g, ' ')}`);
  { const tc = await page.locator('.hold-item[data-hid="pn-c"]').innerText();
    ok(tc.includes('확인 뒤 잔액 19,000원 → 16,000원') && tc.includes('이 손님의 확인 기다리는 합계 6,000원 (3건)'), `⑤ V2(R-1): 각 건은 지금 잔액 기준 단독 + 같은 손님 합계 한 줄 — ${tc.replace(/\s+/g, ' ')}`); }
  const allBtn = await page.locator('[data-a="hold-confirm-all"]').innerText();
  ok(allBtn.includes('모두 그대로 확인 (4건)'), `⑤ 2건 이상이면 맨 위 [모두 그대로 확인] — ${allBtn}`);
  const dbB = await F.readDb(page);
  await page.locator('[data-a="hold-confirm-all"]').click(); await sleep(1800);
  db = await F.readDb(page);
  const nt = db.transactions.filter(t => !dbB.transactions.some(x => x.id === t.id)).sort((a, b) => a.createdAt - b.createdAt);
  ok(nt.length === 4 && JSON.stringify(nt.map(t => t.amount)) === JSON.stringify([5000, 1000, 2000, 3000]), `⑤ [모두 그대로 확인] — 거래 4건, 요청 순서대로 — ${JSON.stringify(nt.map(t => t.amount))}`);
  const tipBefore = await H(page, txs => window.__prepaidTestHooks.chainTip ? null : null);
  ok(nt.every((t, i) => i === 0 || t.prevHash === nt[i - 1].txHash) && nt.every((t, i) => i === 0 || t.createdAt > nt[i - 1].createdAt), '⑤ 사슬이 이어진다(prevHash = 앞 거래 txHash, 시각 오름차순)');
  const ty = nt[0]; const noon = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 12).getTime();
  ok(ty.occurredAt === noon && ty.note.includes(`실사용일 ${yd}`) && ty.createdAt > Date.now() - 60000, `⑤ 어제 요청을 오늘 확인 → occurredAt=어제 정오 · note "실사용일 ${yd}" · createdAt은 확인한 때 — ${JSON.stringify({ occ: ty.occurredAt, note: ty.note })}`);
  ok(JSON.stringify((db.meta.holdQueue || []).map(x => x.id)) === '["pn-big"]', '⑤ 잔액이 모자란 건은 큐에 남는다');
  const chk2 = await H(page, async () => { const H2 = window.__prepaidTestHooks; const c = await H2.verifyChain(); const v = []; for (const e of H2.custActive()) v.push(await H2.verifyBalanceFor(e.id)); return { ok: c.ok, v }; });
  ok(chk2.ok && chk2.v.every(x => x.integrityOk && x.crossOk), `⑤ 장부 검사 통과(4건 확인 뒤) — ${JSON.stringify(chk2)}`);
  // V2(F-5): 목록 창 글씨 15px 이상·버튼 44px 이상
  const fs = await H(page, () => { const out = []; document.querySelectorAll('.hold-modal *').forEach(el => { if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return; out.push([el.className || el.tagName, parseFloat(getComputedStyle(el).fontSize)]); }); const btn = [...document.querySelectorAll('.hold-modal button')].map(b => [b.innerText.trim(), Math.round(b.getBoundingClientRect().height)]); return { small: out.filter(x => x[1] < 15), btn: btn.filter(x => x[1] < 44) }; });
  ok(fs.small.length === 0 && fs.btn.length === 0, `⑤ V2(F-5): 목록 창 글씨 15px 이상·버튼 44px 이상 — ${JSON.stringify(fs)}`);
  // [돌려보내기]
  await page.locator('.hold-item[data-hid="pn-big"] [data-a="hold-return"]').click();
  await page.waitForSelector('.choice-modal');
  const ct = await F.choiceText(page);
  ok(ct.includes('이 임시 저장을 지워요. 장부에는 아무것도 남지 않아요'), `⑤ [돌려보내기]는 앱 안 확인창 — ${ct.slice(0, 120)}`);
  await F.pickVal(page, 'go'); await sleep(600);
  const db3 = await F.readDb(page);
  ok(!(db3.meta.holdQueue || []).length && JSON.stringify(db3.transactions) === JSON.stringify(db.transactions), '⑤ [돌려보내기] → 큐만 줄고 거래 0');
  // V2(F-5): 30건이어도 창 머리의 [닫기]가 스크롤 없이 보이고 닫힌다
  const it30 = Array.from({ length: 30 }, (_, i) => ({ id: 'pn-30-' + i, employeeId: ids['김영희'], amount: 100, sig: it0.sig, at: Date.now() - 100000 + i, day: td }));
  await F.putMeta(page, { holdQueue: it30 }); await F.reloadUnlock(page); await F.goHome(page);
  await page.locator('.hold-banner').click(); await page.waitForSelector('.hold-modal');
  await H(page, () => { const m = document.querySelector('.hold-modal'); m.scrollTop = m.scrollHeight; }); await sleep(200);
  const top = await H(page, () => { const b = document.querySelector('.hold-close-top').getBoundingClientRect(); return { top: b.top, bottom: b.bottom, vh: innerHeight }; });
  ok(top.top >= 0 && top.bottom <= top.vh, `⑤ V2(F-5): 30건 맨 아래까지 내려도 머리의 [닫기]가 화면 안 — ${JSON.stringify(top)}`);
  await page.locator('.hold-close-top').click(); await sleep(200);
  ok(await page.locator('.hold-modal').count() === 0, '⑤ 머리의 [닫기]로 닫힌다');
  await F.putMeta(page, { holdQueue: [] });
  ok(d.dialogs.length === 0, `기본 팝업 0 — ${JSON.stringify(d.dialogs.slice(0, 2))}`);
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ SET: 사장님 [관리 ▸] 안의 번호 · [새 번호 받기] · 그만 쓰기 ══
await R.scenario('SET', async () => {
  const d = await device('SET', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const t = new Date(); const td = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  await F.putMeta(page, { holdFails: { day: td, n: { [ids['김영희']]: 5 } } }); await F.reloadUnlock(page);
  await F.goSettings(page); await F.openCard(page, 'employees');
  for (const h of await page.locator('.mgr-head').all()) { if ((await h.locator('.mgr-toggle').innerText()).includes('▶')) { await h.click(); await sleep(120); } }
  const tog = page.locator(`[data-a="toggle-emp"][data-id="${ids['김영희']}"]`); await tog.click(); await sleep(200);
  const row = page.locator('.emp-mgr.open .hold-code-row');
  ok((await row.innerText()).includes('●●●●') && !(await row.innerText()).includes(codes['김영희']), '③ [관리 ▸] 안: 확인 번호 ●●●●(가린 채)');
  await row.locator('[data-a="hold-reveal"]').click(); await sleep(200);
  ok((await page.locator('.emp-mgr.open .hold-code-row').innerText()).includes(codes['김영희']), '③ [보기] → 숫자가 보인다');
  await shot(page, 'emp-code-412');
  await page.locator('.emp-mgr.open [data-a="hold-newcode"]').click(); await page.waitForSelector('.choice-modal');
  ok((await F.choiceText(page)).includes('예전 번호는 못 쓰게 돼요'), '③ [새 번호 받기]는 앱 안 확인창 — "예전 번호는 못 쓰게 돼요"');
  await setRand(page, [Number(codes['이철수']), 4407]);
  await F.pickVal(page, 'go'); await sleep(700);
  const db = await F.readDb(page);
  const kim = db.employees.find(e => e.id === ids['김영희']);
  ok(kim.code === '4407' && db.meta.holdCodesUsed.includes(codes['김영희']) && db.meta.holdCodesUsed.includes('4407'), `③ 새 번호(남의 번호는 건너뜀) · 예전 번호는 holdCodesUsed에 남는다 — ${kim.code}`);
  ok(!(db.meta.holdFails && db.meta.holdFails.n && db.meta.holdFails.n[ids['김영희']]), '③ [새 번호 받기]를 하면 그날의 막힘도 풀린다');
  // 그만 쓰기 — 확인 기다리는 건이 있으면 끄지 않는다
  await F.openCard(page, 'hold'); await page.locator('[data-a="hold-disable"]').click(); await page.waitForSelector('.choice-modal');
  ok((await F.choiceText(page)).includes('먼저 1건을 확인해 주세요'), '③ 확인 기다리는 건이 남아 있으면 "먼저 N건을 확인해 주세요"(끄지 않음)');
  await F.pickVal(page, 'x');
  ok((await F.readDb(page)).meta.holdEnabled === true, '③ 그대로 켜져 있다');
  await F.putMeta(page, { holdQueue: [] }); await F.reloadUnlock(page);
  await F.goSettings(page); await F.openCard(page, 'hold'); await page.locator('[data-a="hold-disable"]').click(); await sleep(600);
  const db2 = await F.readDb(page);
  ok(db2.meta.holdEnabled === false && db2.employees.filter(e => !e.isDeleted).every(e => /^\d{4}$/.test(e.code)), '③ 끄면 holdEnabled=false · 번호는 그대로(다시 켜면 그대로 쓴다)');
  await F.lockNow(page); await toCompose(page, '홍길동');
  ok(await page.locator('[data-a="cust-hold-start"]').count() === 0, '③ 끄면 손님 화면에 임시 저장 버튼이 없다');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ FEAT0: HOLD_FEATURE=false — 켠 가게라도 화면 변화 0(수정 전 앱과 같다) ══
await R.scenario('FEAT0', async () => {
  const d = await device('FEAT0', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' });
  const q1 = (await F.readDb(page)).meta.holdQueue;
  await F.putMeta(page, { holdQueue: [] });
  const oldS = await snapScreens(page, baseOld);
  const newS = await snapScreens(page, base, { feature: false });
  for (const k of ['compose', 'self', 'home', 'settings']) { const o = k === 'settings' ? lf3Map(oldS[k]) : oldS[k]; ok(sameHtml(o, newS[k]), `① HOLD_FEATURE=false — ${k === 'settings' ? '설정의 손님 목록·가게 정보·비밀번호 카드(§6 낱말 치환만 거침)' : k + ' 화면'}가 수정 전 앱과 바이트까지 같다(켠 가게·대기 0건)${sameHtml(o, newS[k]) ? '' : ' — ' + firstDiff(o, newS[k])}`); }
  ok(newS.hasHoldCard === 0, '① HOLD_FEATURE=false — 설정에 카드도 없다');
  // V2(F-2): 스위치는 '새로 만들기'만 끈다 — 이미 큐에 있는 건은 배너·목록·확인이 그대로
  await F.putMeta(page, { holdQueue: q1 });
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await setHold(page, false); await F.unlock(page); await F.goHome(page);
  ok(await page.locator('.hold-banner').count() === 1, '① V2(F-2): 스위치가 꺼져도 큐가 있으면 사장님 배너가 있다');
  await page.locator('.hold-banner').click(); await page.waitForSelector('.hold-modal');
  const n0 = (await F.readDb(page)).transactions.length;
  await page.locator('[data-a="hold-confirm"]').first().click(); await sleep(1000);
  const dbF = await F.readDb(page);
  ok(dbF.transactions.length === n0 + 1 && !(dbF.meta.holdQueue || []).length, '① V2(F-2): 스위치가 꺼져도 [그대로 확인]으로 장부에 넣을 수 있다');
  await F.lockNow(page); await toCompose(page, '김영희');
  ok(await page.locator('[data-a="cust-hold-start"]').count() === 0, '① V2(F-2): 스위치가 꺼지면 손님 쪽 [확인 번호로 임시 저장]은 없다');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ BACKUP: 암호 건 파일 왕복 · 서버 백업 머리 · 옛 판(live-beta65)이 이 파일을 되찾아도 깨지지 않음 ══
await R.scenario('BACKUP', async () => {
  const d = await device('BACKUP', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const t = new Date(); const td = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  await F.putMeta(page, { holdFails: { day: td, n: { [ids['이철수']]: 2 } } }); await F.reloadUnlock(page);
  const src = await F.readDb(page);
  const b = await F.backupNowFile(d, F.PW);
  const inner = b.file && F.openPassFile(b.file.text, F.PW);
  const pm = inner && inner.core && inner.core.payload.meta;
  ok(!!pm && pm.holdEnabled === true && Array.isArray(pm.holdQueue) && pm.holdQueue.length === 1 && Array.isArray(pm.holdCodesUsed) && !('holdFails' in pm), `⑥ 암호 건 파일에 holdEnabled·holdQueue(서명 포함)·holdCodesUsed가 실리고 holdFails는 빠진다 — ${pm && JSON.stringify(Object.keys(pm).filter(k => /^hold/.test(k)))}`);
  ok(!!inner && inner.core.payload.employees.every(e => /^\d{4}$/.test(e.code)), '⑥ 파일의 직원에 번호(code)');
  // 서버 백업 머리: 이 기기에서 큐를 비운 뒤 [되찾기 → 서버에서] → 큐가 돌아온다
  const head = d.relay.st.head.get(F.RID);
  ok(!!head, '⑥ 서버 백업 머리가 올라갔다(목)');
  await F.putMeta(page, { holdQueue: [] }); await F.reloadUnlock(page);
  await F.goSettings(page); await F.openCard(page, 'cloud');
  await page.locator('[data-a="cloud-restore"]').click();
  await page.waitForSelector('.choice-modal [data-val="go"]', { timeout: 20000 });
  const cmp = await F.choiceText(page);
  ok(cmp.includes('확인 기다리는 사용: 지금 0건 → 백업 1건'), `⑥ 되찾기 비교 창: 거래 건수와 따로 "확인 기다리는 사용" 한 줄 — ${cmp.slice(0, 260)}`);
  await shot(page, 'restore-compare-412');
  await F.pickVal(page, 'go'); await page.waitForSelector('.choice-modal [data-val="ok"]', { timeout: 20000 }); await F.pickVal(page, 'ok');
  const back = await F.readDb(page);
  ok(JSON.stringify(back.meta.holdQueue) === JSON.stringify(src.meta.holdQueue), '⑥ 서버 백업에서 되찾으면 큐(서명 포함)가 그대로 돌아온다');
  ok(back.meta.holdFails && back.meta.holdFails.n[ids['이철수']] === 2, '⑥ 같은 기기의 holdFails(기기 전용)는 되찾기 뒤에도 이 기기 값 그대로');
  // V2(F-3): 지금 큐에 백업에 없는 건이 있으면(= 되찾으면 사라진다) 거래가 줄 때와 같은 위험 — 진한 버튼 = [취소]
  await F.putMeta(page, { holdQueue: [...back.meta.holdQueue, { ...back.meta.holdQueue[0], id: 'pn-extra', amount: 700, at: Date.now() }] }); await F.reloadUnlock(page);
  await F.goSettings(page); await F.openCard(page, 'cloud');
  await page.locator('[data-a="cloud-restore"]').click();
  await page.waitForSelector('.choice-modal [data-val="go"]', { timeout: 20000 });
  const cmp2 = await F.choiceText(page), prim2 = await page.$$eval('.choice-modal [data-a="choice-pick"].btn-primary', bs => bs.map(x => x.dataset.val));
  ok(cmp2.includes('확인 기다리는 사용이 사라지는 백업이에요') && cmp2.includes('확인 기다리는 사용 1건이 사라져요(되찾는 백업에는 1건)') && JSON.stringify(prim2) === '["cancel"]',
    `⑥ V2(F-3): 확인 기다리는 사용이 사라지는 되찾기 — 경고 제목·"N건이 사라져요"·진한 버튼 [취소] — ${cmp2.slice(0, 200)} ${JSON.stringify(prim2)}`);
  await shot(page, 'restore-hold-lost-412');
  await F.pickVal(page, 'cancel'); await sleep(300);
  ok((await F.readDb(page)).meta.holdQueue.length === 2, '⑥ [취소] → 큐 그대로');
  // 새 기기에서 암호 건 파일로 되찾기
  const n = await device('BACKUP-new', { state: null, relayState: d.relay.exportState() });
  await F.restoreOnFreshDevice(n, base, b.file.text, F.PW);
  const nd = await F.readDb(n.page);
  const codesOf = x => JSON.stringify(x.employees.map(e => [e.id, e.code]).sort());
  ok(codesOf(nd) === codesOf(src) && JSON.stringify(nd.meta.holdQueue) === JSON.stringify(src.meta.holdQueue) && JSON.stringify(nd.meta.holdCodesUsed) === JSON.stringify(src.meta.holdCodesUsed) && nd.meta.holdEnabled === true,
    '⑥ 새 기기 되찾기 → 번호·큐·holdCodesUsed·holdEnabled 같음');
  ok(!('holdFails' in nd.meta), '⑥ holdFails는 새 기기로 따라가지 않는다');
  await F.putMeta(n.page, F.v1Seed()); await F.reloadUnlock(n.page);
  await F.lockNow(n.page); await toCompose(n.page, '홍길동');
  ok((await n.page.locator('#custAmtErr').innerText()) === '확인 기다리는 금액 9,000원 (1건)' && await n.page.locator('[data-a="cust-hold-start"]').count() === 1, '⑥ 새 기기 손님 화면에서도 확인 기다리는 금액·임시 저장 버튼');
  // 옛 판(live-beta65) 앱이 이 파일을 되찾는다 — 모르는 meta 키는 버리고 직원의 code는 무시한다
  const o = await device('BACKUP-b65', { state: null, relayState: d.relay.exportState() });
  let restored = true;
  try { await F.restoreOnFreshDevice(o, base65, b.file.text, F.PW); } catch (e) { restored = false; console.log('   (b65 되찾기 오류) ' + String(e.message).split('\n')[0]); }
  const od = await F.readDb(o.page);
  ok(restored && od.employees.length === src.employees.length && od.transactions.length === src.transactions.length, `⑥ 옛 판(live-beta65) 앱도 이 파일을 되찾는다 — 직원 ${od.employees.length}·거래 ${od.transactions.length}`, { v1: false });
  ok(!Object.keys(od.meta).some(k => /^hold/.test(k)) && od.employees.every(e => !('code' in e)), '⑥ 옛 판은 임시 저장 키·직원 code를 버린다(장부는 그대로)', { v1: false });
  ok(o.errors.length === 0, `⑥ 옛 판 페이지 예외 0 — ${JSON.stringify(o.errors.slice(0, 2))}`, { v1: false });
  ok(d.errors.length === 0 && d.consoleErrors.length === 0 && n.errors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors, ...n.errors].slice(0, 2))}`);
  await d.ctx.close(); await n.ctx.close(); await o.ctx.close();
});

// ══ V2-DBL: 임시 저장 뒤 같은 손님이 잔액을 또 쓰는 길(F-1) ══
async function openEmpRow(page, id) {
  await F.goSettings(page); await F.openCard(page, 'employees');
  for (const h of await page.locator('.mgr-head').all()) { if ((await h.locator('.mgr-toggle').innerText()).includes('▶')) { await h.click(); await sleep(120); } }
  const tog = page.locator(`[data-a="toggle-emp"][data-id="${id}"]`); if ((await tog.getAttribute('aria-expanded')) !== 'true') { await tog.click(); await sleep(150); }
}
await R.scenario('V2-DBL', async () => {
  const d = await device('DBL', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  const db0 = await F.readDb(page);
  // ① 손님 [사장님 확인 받기]도 잔액 − 확인 기다리는 금액(40,000 − 9,000)
  await toCompose(page, '홍길동'); await page.fill('#custAmountInput', '40000'); await drawSig(page);
  await sleep(150);
  ok((await page.locator('#custAmtErr').innerText()) === '기다리는 금액 빼고 31,000원까지 돼요.', `① 금액을 치는 동안 같은 사유가 금액 칸 위에 — ${await page.locator('#custAmtErr').innerText()}`);
  await page.locator('[data-a="cust-sign-submit"]').click(); await sleep(300);
  ok((await page.locator('#custSignErr').innerText()) === '기다리는 금액 빼고 31,000원까지 돼요.' && await page.locator('[data-a="pin-key"]').count() === 0, `① [사장님 확인 받기]도 잔액 − 확인 기다리는 금액을 넘으면 넘어가지 않는다 — ${await page.locator('#custSignErr').innerText()}`);
  // 31,000원은 넘어간다 → 사장님 사용 등록 창에 한 줄
  await page.fill('#custAmountInput', '31000'); await sleep(100);
  await page.locator('[data-a="cust-sign-submit"]').click(); await page.waitForSelector('[data-a="pin-key"]');
  await F.typePin4(page); await page.waitForSelector('#useAmount', { timeout: 15000 }); await sleep(200);
  const line = await page.locator('#useHoldLine').innerText().catch(() => '');
  ok(line === '확인 기다리는 금액 9,000원(1건) — 지금 쓸 수 있는 금액 31,000원', `② 사용 등록 창(손님 요청): 잔액 줄 아래 "확인 기다리는 금액 N원(M건) — 지금 쓸 수 있는 금액 K원" — ${line}`);
  await shot(page, 'use-modal-hold-412');
  // 사장님이 35,000원으로 고쳐 저장 → 창 안 사유로 막힌다(서명 다시 받기보다 먼저)
  await page.fill('#useAmount', '35000'); await page.locator('[data-a="save-use"]').click(); await sleep(400);
  const blk = await page.locator('#useHoldLine').innerText();
  ok(blk.includes('먼저 확인 기다리는 사용을 확인하거나 돌려보내 주세요') && await page.locator('#useHoldLine [data-a="hold-open"]').count() === 1 && (await F.readDb(page)).transactions.length === db0.transactions.length, `② K원을 넘는 저장은 창 안 사유 + [확인 기다리는 사용 보기]로 막는다(거래 0) — ${blk.replace(/\s+/g, ' ')}`);
  await page.fill('#useAmount', '31000'); await page.locator('[data-a="save-use"]').click();
  await page.waitForSelector('.receipt-modal', { timeout: 10000 });
  ok((await F.readDb(page)).transactions.length === db0.transactions.length + 1, '② K원 이하면 평소대로 저장된다');
  await page.locator('.receipt-modal [data-a="receipt-close"]').click().catch(() => {}); await sleep(400);
  if (await F.isLocked(page)) await F.unlock(page);
  // 사장님 직접 [사용](요청 없음): 같은 줄·같은 막음. 지금 잔액 9,000 − 대기 9,000 = 0
  await F.goHome(page); await F.expandHomeGroups(page);
  await page.locator(`[data-a="use"][data-id="${ids['홍길동']}"]`).first().click(); await page.waitForSelector('#useAmount');
  ok((await page.locator('#useHoldLine').innerText()) === '확인 기다리는 금액 9,000원(1건) — 지금 쓸 수 있는 금액 0원', `② 사용 등록 창(직접): 같은 줄 — ${await page.locator('#useHoldLine').innerText()}`);
  await page.fill('#useAmount', '1000'); await F.drawSig(page, '#signCanvas'); await page.locator('[data-a="save-use"]').click(); await sleep(400);
  ok((await page.locator('#useHoldLine').innerText()).includes('먼저 확인 기다리는 사용을') && (await H(page, () => window.__prepaidTestHooks.lockState().signPadEmpty)) === false, '② 직접 사용도 막히고, 그린 서명은 그대로(창을 다시 그리지 않는다)');
  await page.locator('#useHoldLine [data-a="hold-open"]').click(); await page.waitForSelector('.hold-modal');
  ok(await page.locator('.hold-item').count() === 1, '② [확인 기다리는 사용 보기] → 목록 창');
  await page.locator('.hold-modal [data-a="close-modal"]').first().click(); await sleep(200);
  // 대기 0건인 손님은 줄이 없다(변화 0)
  await page.locator(`[data-a="use"][data-id="${ids['김영희']}"]`).first().click(); await page.waitForSelector('#useAmount');
  ok(await page.locator('#useHoldLine').count() === 0, '② 확인 기다리는 건이 없는 손님의 사용 등록 창은 예전 그대로(줄 없음)');
  await page.locator('[data-a="close-modal"]').first().click(); await sleep(200);
  // 잔액 조정으로 잔액이 대기 합보다 작아지는 것은 막지 않는다 → 목록의 "잔액이 모자라요"가 답
  await openEmpRow(page, ids['홍길동']);
  await page.locator(`[data-a="adjust"][data-id="${ids['홍길동']}"]`).first().click(); await page.waitForSelector('#adjustBalance');
  await page.fill('#adjustBalance', '5000'); await page.fill('#adjustReason', '장부 정정'); await page.locator('[data-a="save-adjust"]').click(); await sleep(800);
  ok((await F.readDb(page)).transactions.some(t => t.type === 'adjust' && t.afterBalance === 5000), '② 잔액 조정은 막지 않는다');
  await F.goHome(page); await page.locator('.hold-banner').click(); await page.waitForSelector('.hold-modal');
  ok((await page.locator('.hold-item').first().innerText()).includes('잔액이 모자라요(잔액 5,000원)'), '② 조정 뒤 목록 창이 "잔액이 모자라요"로 답한다');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ V2-FAIL: 가게 전체 하루 틀린 횟수 상한·사장님 알림(F-4) ══
await R.scenario('V2-FAIL', async () => {
  const d = await device('FAIL', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' });
  const t = new Date(); const td = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  await F.putMeta(page, { holdFails: { day: td, n: { [ids['홍길동']]: 3, [ids['김영희']]: 2 }, all: 19 } });
  await F.reloadUnlock(page);
  await F.goSettings(page); await F.openCard(page, 'hold');
  const fl = await page.locator('.hold-fail-line').innerText().catch(() => '');
  ok(fl.includes('오늘 확인 번호를 틀린 손님: 홍길동(3번), 김영희(2번)'), `④ 설정 카드: 오늘 번호를 틀린 손님 한 줄 — ${fl}`);
  await F.lockNow(page); await toCompose(page, '이철수'); await page.fill('#custAmountInput', '1000'); await drawSig(page);
  await page.locator('[data-a="cust-hold-start"]').click(); await page.waitForSelector('#holdPad');
  const wrong = codes['이철수'] === '9876' ? '9875' : (codes['이철수'][0] === '9' ? '8' : '9') + codes['이철수'].slice(1);
  await typeCode(page, wrong);
  ok(await page.locator('#holdPad').count() === 0 && (await page.locator('.cust-sign-title').innerText()).includes('오늘은 임시 저장을 쓸 수 없어요') && await page.locator('[data-a="cust-hold-start"]').count() === 0, '④ 가게 전체 20번째 틀림 → 판이 닫히고 그 손님도 막힘');
  const db = await F.readDb(page);
  ok(db.meta.holdFails.all === 20 && db.meta.holdFails.n[ids['이철수']] === 1, `④ holdFails에 가게 합계(all)를 함께 둔다(새 meta 키 없음) — ${JSON.stringify(db.meta.holdFails)}`);
  await page.locator('[data-a="cust-back"]').click(); await toCompose(page, '김영희');
  ok((await page.locator('.cust-sign-title').innerText()).includes('오늘은 임시 저장을 쓸 수 없어요') && await page.locator('[data-a="cust-hold-start"]').count() === 0, '④ 그날은 다른 손님(틀린 적 없는 손님 포함)도 임시 저장 버튼 자리에 이유');
  await page.locator('[data-a="cust-back"]').click(); await F.unlock(page); await F.goHome(page);
  const bb = await page.locator('.hold-block-banner').innerText().catch(() => '');
  ok(bb.includes('오늘 확인 번호가 20번 틀려 손님 임시 저장을 모두 막았어요') && await page.locator('.hold-block-banner .banner-x').count() === 0, `④ 홈 배너 한 줄(닫기 없음) — ${bb.replace(/\s+/g, ' ')}`);
  await shot(page, 'home-block-412');
  const y = new Date(Date.now() - 86400000); const yd = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  await F.putMeta(page, { holdFails: { ...db.meta.holdFails, day: yd } }); await F.reloadUnlock(page); await F.goHome(page);
  ok(await page.locator('.hold-block-banner').count() === 0, '④ 날짜가 바뀌면 배너가 사라진다');
  await F.lockNow(page); await toCompose(page, '김영희');
  ok(await page.locator('[data-a="cust-hold-start"]').count() === 1, '④ 날짜가 바뀌면 다시 쓸 수 있다');
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ V2-SMALL: 번호 없는 손님 사유·[번호 주기] · 삭제 막기 · 판이 열린 동안 뒤 버튼 · 시계가 과거일 때 note ══
await R.scenario('V2-SMALL', async () => {
  const d = await device('SMALL', { state: st2 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' });
  // 옛 판이 손님 레코드를 다시 써 번호가 빠진 경우를 흉내 낸다(번호는 9천 개 넘게 남아 있다)
  await page.evaluate(id => new Promise(res => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const t = r.result.transaction('employees', 'readwrite'); const st = t.objectStore('employees'); const g = st.get(id); g.onsuccess = () => { const e = g.result; delete e.code; st.put(e); }; t.oncomplete = () => res(true); }; }), ids['이철수']);
  await F.reloadUnlock(page);
  await F.goSettings(page); await F.openCard(page, 'hold');
  const ct = await page.locator('.fold-head[data-card="hold"]').locator('xpath=..').innerText();
  ok(ct.includes('확인 번호가 없는 손님 1명') && !ct.includes('남은 번호가 없어요') && await page.locator('[data-a="hold-fill"]').count() === 1, `⑥ 번호가 남아 있으면 "남은 번호가 없어요"라고 하지 않고 [번호 주기] — ${ct.replace(/\s+/g, ' ').slice(0, 200)}`);
  await page.locator('[data-a="hold-fill"]').click(); await sleep(700);
  const lee = (await F.readDb(page)).employees.find(e => e.id === ids['이철수']);
  ok(/^\d{4}$/.test(lee.code) && !Object.values(codes).includes(lee.code), `⑥ [번호 주기] → 번호(새 번호) — ${lee.code}`);
  // 확인 기다리는 건이 있는 손님은 지우지 않는다
  await openEmpRow(page, ids['홍길동']);
  await page.locator(`[data-a="delete-emp"][data-id="${ids['홍길동']}"]`).first().click(); await page.waitForSelector('.choice-modal');
  ok((await F.choiceText(page)).includes('먼저 확인 기다리는 사용 1건(9,000원)을 확인하거나 돌려보내 주세요'), `⑥ 손님 삭제: 확인 기다리는 건이 있으면 지우지 않는다 — ${(await F.choiceText(page)).slice(0, 100)}`);
  await F.pickVal(page, 'x'); await sleep(200);
  ok(await page.locator('.modal-back').count() === 0 && !(await F.readDb(page)).employees.find(e => e.id === ids['홍길동']).isDeleted, '⑥ 삭제 창은 열리지 않고 손님은 그대로');
  // 판이 열린 동안 뒤의 [지우고 다시]·[처음으로]는 듣지 않는다
  await F.lockNow(page); await toCompose(page, '김영희'); await page.fill('#custAmountInput', '1000'); await drawSig(page);
  await page.locator('[data-a="cust-hold-start"]').click(); await page.waitForSelector('#holdPad');
  await H(page, () => { for (const a of ['cust-sign-clear', 'cust-back', 'cust-sign-submit', 'cust-amt-quick', 'cust-history', 'cust-call-owner']) { const b = document.querySelector(`.cust-compose [data-a="${a}"]`); if (b) b.dispatchEvent(new MouseEvent('click', { bubbles: true })); } });
  await sleep(300);
  const st3 = await holdState(page);
  ok(st3.padOpen && st3.custStage === 'compose' && (await H(page, () => window.__prepaidTestHooks.lockState().signPadEmpty)) === false, `⑥ 판이 열려 있으면 뒤의 compose 버튼은 듣지 않는다(판의 [뒤로]로만) — ${JSON.stringify(st3)}`);
  await page.locator('[data-a="hold-pad-back"]').click();
  // 기기 시계가 요청 시각보다 과거(요청일 = 내일)인 채 확인 → note에 실사용일, occurredAt은 미래로 두지 않는다
  await page.locator('[data-a="cust-back"]').click(); await F.unlock(page);
  const tm = new Date(Date.now() + 86400000); const tmd = `${tm.getFullYear()}-${String(tm.getMonth() + 1).padStart(2, '0')}-${String(tm.getDate()).padStart(2, '0')}`;
  const q = (await F.readDb(page)).meta.holdQueue;
  await F.putMeta(page, { holdQueue: [{ ...q[0], id: 'pn-future', at: tm.getTime(), day: tmd }] }); await F.reloadUnlock(page); await F.goHome(page);
  const n0 = (await F.readDb(page)).transactions.length;
  await page.locator('.hold-banner').click(); await page.waitForSelector('.hold-modal'); await page.locator('[data-a="hold-confirm"]').click(); await sleep(900);
  const db = await F.readDb(page); const tx = db.transactions.find(t => t.note && t.note.includes('임시 저장') && db.transactions.length === n0 + 1);
  ok(!!tx && tx.note.includes(`실사용일 ${tmd}`) && !tx.occurredAt, `⑥ 요청일이 오늘과 다르면(뒤라도) note에 실사용일, occurredAt은 미래로 두지 않는다 — ${tx && tx.note} / ${tx && tx.occurredAt}`);
  ok(d.errors.length === 0 && d.consoleErrors.length === 0, `콘솔 오류·페이지 예외 0 — ${JSON.stringify([...d.errors, ...d.consoleErrors].slice(0, 2))}`);
  await d.ctx.close();
});

// ══ X-CSV6: 담당자 양식 6열 CSV(덧붙임 C) ══
await R.scenario('X-CSV6', async () => {
  const d = await device('CSV6', { state: st0 });
  const { page } = d;
  await page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(page);
  await F.goSettings(page); await F.openCard(page, 'enroll-manual');
  const csv = ['음식점명,소속기관,부서명,직원명,급량개수,선금금액', `${F.SHOP},광진구청,재무과,정하늘,10,90000`, `${F.SHOP},광진구청,재무과,강바람,5,`].join('\r\n') + '\r\n';
  await page.locator('#csvFile').setInputFiles({ name: 'agency6.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await page.waitForSelector('.modal [data-a="pick-csv"]', { timeout: 8000 });
  const pv = (await page.locator('.modal').innerText()).replace(/\s+/g, ' ');
  ok(pv.includes('선금금액 칸이 비어 있어요 — 급량개수만으로는 금액을 알 수 없어요. 담당자에게 금액을 채워 달라고 하세요'), `C 급량개수만 있고 금액이 빈 줄은 "금액 오류" 대신 그 이유를 말한다 — ${pv.slice(pv.indexOf('행 '), pv.indexOf('행 ') + 260)}`);
  ok(pv.includes('정하늘') && pv.includes('90,000원') && pv.includes('광진구청'), 'C 금액이 채워진 6열 줄은 그대로 읽힌다(소속기관→소속)', { v1: false });
  await page.locator('.modal [data-a="close-modal"]').click(); await sleep(200);
  // 담당자가 금액을 채워 다시 보낸 파일 — 6열 그대로 들어간다(서버가 멈춘 뒤 유일한 길)
  const csv2 = ['음식점명,소속기관,부서명,직원명,급량개수,선금금액', `${F.SHOP},광진구청,재무과,정하늘,10,90000`, `${F.SHOP},광진구청,재무과,강바람,5,45000`].join('\r\n') + '\r\n';
  await page.locator('#csvFile').setInputFiles({ name: 'agency6b.csv', mimeType: 'text/csv', buffer: Buffer.from(csv2, 'utf8') });
  await page.waitForSelector('[data-a="exec-csv"]', { timeout: 8000 });
  await page.locator('[data-a="exec-csv"]').click(); await sleep(1200);
  const db = await F.readDb(page);
  const e = db.employees.find(x => x.name === '정하늘'), e2 = db.employees.find(x => x.name === '강바람');
  const amt = x => x && (db.transactions.find(t => t.employeeId === x.id) || {}).amount;
  ok(!!e && e.org === '광진구청' && e.dept === '재무과' && amt(e) === 90000 && !!e2 && amt(e2) === 45000, `C 양식 6열(소속기관→소속·부서명→부서·직원명→이름·선금금액→금액, 음식점명·급량개수는 쓰지 않음)로 저장 — ${JSON.stringify(e && { org: e.org, dept: e.dept, a: amt(e), b: amt(e2) })}`, { v1: false });
  await d.ctx.close();
});

// ══ X-ERR: 서버 새 오류 코드의 한글 문구(덧붙임 A) ══
await R.scenario('X-ERR', async () => {
  // A-1 register_daily_limit — 처음 설정의 등록이 막힌 날
  const relay = makeRelay({ rows: F.ROWS });
  relay.st.registerHook = () => ({ status: 429, body: { error: 'register_daily_limit', scope: 'ip' } });
  const d = await F.newDevice(browser, base, 'ERR', { relay }); d.relay = relay; all.push(d);
  const { page } = d;
  await F.pickStoreBySearch(page, base, F.SHOP, 0);
  await page.locator('[data-a="setup-next"]').first().click();
  await page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 }); await page.click('[data-a="setup-to-contact"]');
  await page.waitForSelector('#enableGoBtn'); await page.click('#enableGoBtn');   // LF-1: 처음 설정은 이미 끝났다(약관·비밀번호) — 켜는 절차의 [켜기]
  let seen = '';
  for (let i = 0; i < 80 && !seen; i++) { if (await page.locator('.choice-modal').count()) seen = await F.choiceText(page); else if (await page.locator('[data-a="pin-key"]').count() && !(await H(page, () => window.__prepaidTestHooks.lockState().pinLen))) { await F.typePin4(page); } await sleep(150); }
  ok(seen.includes('오늘은 가게 등록을 할 수 없어요') && seen.includes('내일 오전 9시가 지나면 다시 해 주세요') && !/와이파이|인터넷 연결/.test(seen), `A register_daily_limit → 창에 이유 + 다음 행동(와이파이 탓 없음) — ${seen.slice(0, 200)}`);
  if (await page.locator('.choice-modal').count()) await F.pickVal(page, 'ok');
  for (let i = 0; i < 3; i++) { if (await page.locator('[data-a="pin-key"]').count()) await F.typePin4(page); await sleep(200); }
  await F.dismissGuide(page); await F.goHome(page);
  const bans = (await page.locator('.banner').allInnerTexts()).join(' | ');
  ok(bans.includes('오늘은 새 가게 등록이 많아 잠시 막혔어요'), `A 홈 등록 배너도 이번 실행 동안 같은 이유를 말한다 — ${bans.slice(0, 200)}`);
  await d.ctx.close();
  // A-2 backup_storage_full — 서버 백업 실패 사유
  const e2 = await device('ERR2', { state: st0 });
  e2.override = async (route, p) => { if (p.startsWith('/api/ledger-backup') && p !== '/api/ledger-backup/seg/list') { await route.fulfill({ status: 507, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ error: 'backup_storage_full' }) }); return true; } return false; };
  await e2.page.goto(base + '?e2e=1', { waitUntil: 'load' }); await F.unlock(e2.page);
  await F.goSettings(e2.page); await F.openCard(e2.page, 'ledger');
  await e2.page.locator('[data-a="backup-now"]').first().click();
  await e2.page.waitForSelector('.choice-modal', { timeout: 40000 });
  const ct = await F.choiceText(e2.page);
  ok(ct.includes('서버 저장 공간이 가득 찼어요') && ct.includes('장부는 이 기기에 그대로예요'), `A backup_storage_full(507) → "서버 저장 공간이 가득 찼어요 … 내 보관 백업" — ${ct.slice(0, 200)}`);
  await e2.ctx.close();
});
// @@MORE@@
for (const d of all) await d.ctx.close().catch(() => {});
await browser.close(); srv.close();
F.assertNoAsk(R, 0, '방금 만든 장부라 주 1회 창이 뜰 일이 없다');
process.exit(R.finish());
