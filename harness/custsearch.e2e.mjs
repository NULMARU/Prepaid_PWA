// 실행: node harness/custsearch.e2e.mjs
// 손님 셀프 조회 검색(beta.63) — 현장 보고(2026-11-30): 사람이 많은 가게가 이름 앞에 번호를 붙여 적는다("42길준포").
// '길'로는 안 나오고 '4'로만 나왔다. 계약:
//   ① 번호·기호·띄어쓰기 뒤의 이름 첫 글자는 "앞에서부터"로 본다 — '길'·'ㄱㅈㅍ'이 42길준포를 찾는다
//   ② 초성이 아닌 글자를 두 글자 이상 치면 이름 가운데도 찾는다('준포') — 한 글자·초성·숫자만으로는 가운데를 찾지 않는다
//   ③ 순위: 정확히 같음 → 앞에서부터 → 가운데. 번호 '1'이 20건을 넘겨도 "1번"은 맨 위에 있다. '42'는 142를 끌고 오지 않는다
//   ④ 한글을 치는 도중(ㅎ·호·홍·홍ㄱ·홍기·홍길…)에도 결과가 끊기지 않는다 — "없어요"가 깜빡이지 않는다(실제 조합 입력으로 확인)
//   ⑤ 번호를 안 쓰는 가게: 한 글자·초성 검색 결과는 예전(앞글자 일치)과 **똑같고**, 두 글자 이상은 예전 결과를 모두 담는다
//   ⑥ 동명이인(·N) 묶음·20건 상한·잔액 비표시·입력 노드 유지·기본 팝업 0·콘솔 오류 0은 그대로
//   ⑦ 안내 문구: 치기 전(찾는 법), 한 글자 0건("두 글자를 넣어 보세요"), 두 글자 0건("들어간 이름이 없어요")
import { chromium } from 'playwright';
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TERMS_VER } from './lib/service-stage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP = process.env.APP_HTML || 'index.html';   // 수정 전 코드로 돌려 볼 때: APP_HTML=<옛 파일 경로(리포 기준)>
const srv = http.createServer((req, res) => {
  const p = req.url.split('?')[0]; const file = p === '/' ? '/' + APP : p;
  try {
    const body = readFileSync(ROOT + decodeURIComponent(file));
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8' });
    res.end(body);
  } catch (_) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => srv.listen(0, r));
const base = 'http://127.0.0.1:' + srv.address().port + '/';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('✅ ' + m); } else { fail++; console.log('❌ ' + m); } };
const J = JSON.stringify;

// ── 자료 ────────────────────────────────────────────────────────────────
const P = (name, dept = '개인', org = '', amount = 30000) => ({ name, dept, org, amount });
// 번호를 붙이는 가게(서울김밥형). 번호는 수기 대장의 개인 번호다.
const NUMBERED = [
  P('42길준포'), P('4김하나'), P('40박둘'), P('41최셋'), P('43정넷'), P('420한사공'), P('142홍길동'),
  P('1이일'), ...Array.from({ length: 10 }, (_, i) => P(`1${i}가${'나다라마바사아자차카'[i]}`)), ...Array.from({ length: 14 }, (_, i) => P(`1${String(i).padStart(2, '0')}백${'가나다라마바사아자차카타파하'[i]}`)),
  P('7 홍길순'), P('8-홍길자'), P('9번홍길만'), P('(55)길동무'),
  P('12김영수', '주방'), P('37김영수', '주방'), P('김영수', '홀'), P('김영수·2', '홀'), P('영수진', '홀'), P('박영수2', '홀'),
  P('Alex Kim', '홀'), P('나은', '홀'), P('나은'.normalize('NFD'), '홀'), P('과천댁', '홀'), P('과천집', '홀'), P('가나다', '홀'), P('달구지', '홀'), P('달구벌', '홀'),
];
// 번호를 안 쓰는 가게(만계옥형 — 공공기관·회사·개인이 섞임).
const PLAIN = [
  ...['김민수', '김민서', '김영', '김영수', '박영수', '이영수', '영업맨', '홍룬영', '홍길동', '홍길순', '한지민', '강호동', '감우성', '원빈', '의정부', '최수영', '수영', '정수', '남궁민수', '황보영']
    .map(n => ({ name: n, dept: '재무과', org: '광진구청', orgKind: 'public', amount: 50000 })),
  ...['김민수', '이수민', '박서준', '서준희', '준희', '조영', '영조'].map(n => ({ name: n, dept: '영업팀', org: '주식회사 밥', amount: 20000 })),
  { name: '박 서연', dept: '개인', org: '', amount: 10000 }, { name: '김민수', dept: '개인', org: '', amount: 10000 }, { name: 'Alex', dept: '개인', org: '', amount: 10000 }, { name: 'alec', dept: '개인', org: '', amount: 10000 },
];

async function seed(page, people, shop) {
  const pinHash = crypto.createHash('sha256').update('1234').digest('hex');
  await page.evaluate(({ people, pinHash, t, shop, tv }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('prepaid-ledger-db');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['employees', 'transactions', 'meta'], 'readwrite');
      const es = tx.objectStore('employees'), ts = tx.objectStore('transactions'), ms = tx.objectStore('meta');
      people.forEach((e, i) => {
        const id = 'c-emp-' + i;
        es.put({ id, org: e.org || '', orgKind: e.orgKind || '', dept: e.dept, name: e.name, note: '', isDeleted: false, phone: '', phoneConsent: false, yearMonth: '', createdAt: t, updatedAt: t });
        ts.put({ id: 'c-tx-' + i, employeeId: id, type: 'open', amount: e.amount, beforeBalance: 0, afterBalance: e.amount, reason: '초기 선입금 등록', note: '', targetTransactionId: null, signatureData: '', signatureHash: '', txHash: '', prevHash: '', createdAt: t + i });
      });
      [['setupComplete', true], ['termsAgreedAt', t], ['termsAgreedVer', tv], ['storeRegisterPending', false], ['pinHash', pinHash], ['shopName', shop], ['shopAddr', '서울특별시 광진구 구의동 123-45'], ['departments', ['재무과']]]
        .forEach(([key, value]) => ms.put({ key, value }));
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
  }), { people, pinHash, t: Date.now() - 86400000, shop, tv: TERMS_VER });
}

const browser = await chromium.launch();
async function openStore(people, shop, viewport = { width: 412, height: 900 }) {
  const ctx = await browser.newContext({ viewport, locale: 'ko-KR' });
  await ctx.route('**/api/**', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }));
  const page = await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|status of 500/.test(m.text())) errors.push('console: ' + m.text().slice(0, 200)); });
  page.on('dialog', d => { dialogs.push(d.type() + ': ' + d.message().slice(0, 80)); d.dismiss().catch(() => {}); });
  await page.goto(base + "?e2e=1", { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
  await seed(page, people, shop);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#custSearchInput', { timeout: 15000 });   // 비밀번호가 있는 가게는 손님 화면으로 연다
  // 결과 읽기 — 1명이면 앱이 곧바로 확인 카드로 넘어간다(기존 계약). 그때는 카드의 이름을 결과로 읽는다.
  const back = async () => {
    if (await page.locator('#custSearchInput').count() === 0) {
      await page.locator('[data-a="cust-cancel"], [data-a="cust-back"]').first().click();
      await page.waitForSelector('#custSearchInput');
    }
  };
  const find = async q => {
    await back();
    await page.locator('#custSearchInput').fill(q);
    await page.waitForTimeout(120);
    if (await page.locator('.cust-ask').count()) return { card: true, names: (await page.locator('.cust-card .cust-name').allInnerTexts()).map(t => t.trim()), hint: '', more: false };
    const names = (await page.locator('.cust-row-name').allInnerTexts()).map(t => t.trim());
    const hint = (await page.locator('#custResults .cust-hint').allInnerTexts()).join(' ').replace(/\s+/g, ' ').trim();
    return { card: false, names, hint, more: hint.includes('이름을 더 입력해 주세요') };
  };
  return { ctx, page, errors, dialogs, find, back };
}

// ═══ 가: 번호를 붙이는 가게 ═══════════════════════════════════════════════
{
  const S = await openStore(NUMBERED, '번호 붙이는 김밥');
  const { page, find, back } = S;

  // ⑦ 치기 전 안내·입력 칸
  const pre = (await page.locator('#custResults').innerText()).replace(/\s+/g, ' ');
  ok(pre.includes('이름을 두 글자 넣어 보세요') && pre.includes('홍길, 길동') && pre.includes('번호나 초성(ㅎㄱㄷ)으로도 찾아요') && pre.includes('잔액은 본인 확인 뒤에만 보여요'), '치기 전: 입력 칸 아래에 찾는 법 세 줄 — ' + J(pre));
  ok(!pre.includes('없어요'), '치기 전: "없어요" 문구는 없다');
  const ph = await page.locator('#custSearchInput').getAttribute('placeholder');
  ok(ph === '이름 또는 번호를 입력하세요', '입력 칸 글씨: "이름 또는 번호를 입력하세요" — ' + J(ph));
  const phFit = await page.evaluate(() => { const i = document.querySelector('#custSearchInput'); const c = document.createElement('canvas').getContext('2d'); const cs = getComputedStyle(i); c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; return { text: c.measureText(i.placeholder).width, room: i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) }; });
  ok(phFit.text <= phFit.room, `입력 칸 글씨가 412px 폰에서 잘리지 않는다 (${Math.round(phFit.text)} ≤ ${Math.round(phFit.room)})`);

  // ① 현장 사례 — 42길준포
  let r = await find('길');
  ok(r.names.includes('42길준포'), "'길' → 42길준포가 나온다(번호 뒤 이름 첫 글자) — " + J(r.names));
  ok(r.names.includes('(55)길동무') && !r.names.some(n => /홍길/.test(n)), "'길' 한 글자: 기호 뒤 이름은 나오고, 가운데 글자(홍길○)는 나오지 않는다 — " + J(r.names));
  r = await find('길준');
  ok(r.card && J(r.names) === J(['42길준포']), "'길준' → 한 명이라 본인 확인 카드(42길준포) — " + J(r));
  r = await find('ㄱㅈㅍ');
  ok(r.card && J(r.names) === J(['42길준포']), "'ㄱㅈㅍ' 초성 → 42길준포 — " + J(r));
  r = await find('준포');
  ok(r.card && J(r.names) === J(['42길준포']), "'준포'(가운데 두 글자) → 42길준포 — " + J(r));
  r = await find('42길');
  ok(r.card && J(r.names) === J(['42길준포']), "'42길'(번호+이름) → 42길준포 — " + J(r));
  r = await find('준');
  ok(!r.card && r.names.length === 0 && r.hint.includes("'준'(으)로 시작하는 이름이 없어요.") && r.hint.includes('이름 두 글자를 넣어 보세요') && r.hint.includes('홍길, 길동') && r.hint.includes('사장님께 말씀해 주세요'),
    "'준' 한 글자(가운데) → 0건 + \"이름 두 글자를 넣어 보세요\" — " + J(r));
  r = await find('ㅈㅍ');
  ok(!r.card && r.names.length === 0 && r.hint.includes("'ㅈㅍ'(으)로 시작하는 이름이 없어요.") && r.hint.includes('초성은 이름 첫 글자부터 넣어요') && r.hint.includes('홍길동 → ㅎㄱㄷ') && !r.hint.includes('두 글자를 넣어'),
    "'ㅈㅍ'(가운데 초성) → 0건 + \"초성은 이름 첫 글자부터\" — " + J(r));
  r = await find('99');
  ok(!r.card && r.names.length === 0 && r.hint.includes("'99'(으)로 시작하는 이름이 없어요.") && r.hint.includes('이름 두 글자를 넣어 보세요'), "'99'(없는 번호) → 0건 + 이름으로 찾으라는 안내 — " + J(r));
  r = await find('포준');
  ok(!r.card && r.names.length === 0 && r.hint.includes("'포준'이(가) 들어간 이름이 없어요.") && r.hint.includes('글자를 다시 확인해 보세요') && r.hint.includes('번호나 초성으로도 찾아요') && r.hint.includes('사장님께 말씀해 주세요') && !r.hint.includes('두 글자를 넣어'),
    "'포준'(없는 두 글자) → \"들어간 이름이 없어요\" 안내 — " + J(r));

  // ③ 번호 — 순위와 경계
  r = await find('4');
  ok(r.names[0] === '4김하나', "'4' → 맨 위는 번호가 정확히 4인 사람 — " + J(r.names));
  ok(['40박둘', '41최셋', '42길준포', '43정넷', '420한사공'].every(n => r.names.includes(n)) && !r.names.includes('142홍길동') && r.names.length === 6, "'4' → 4·40~43·420만(142는 아님) — " + J(r.names));
  r = await find('42');
  ok(J(r.names) === J(['42길준포', '420한사공']), "'42' → 42번이 위, 420번이 아래, 142번은 없다 — " + J(r.names));
  r = await find('142');
  ok(r.card && J(r.names) === J(['142홍길동']), "'142' → 142홍길동 — " + J(r));
  r = await find('1');
  ok(r.names.length === 20 && r.more && r.names[0] === '1이일', "'1' → 25명이 맞아도 20건만 + \"이름을 더 입력해 주세요\", 맨 위는 1번 — " + J(r.names.slice(0, 3)) + ' … ' + r.names.length);
  r = await find('10');
  ok(r.names[0] === '10가나' && r.names.length === 11 && r.names.slice(1).every(n => /^10\d/.test(n)), "'10' → 10번이 맨 위, 그 아래 100~109 — " + J(r.names));
  r = await find('2');
  ok(J(r.names) === J(['박영수2']) && r.card, "'2' → 이름 뒤 번호(박영수2)만. 42·12·동명이인 표시(·2)는 걸리지 않는다 — " + J(r));
  r = await find('55');
  ok(r.card && J(r.names) === J(['(55)길동무']), "'55' → 괄호 번호도 찾는다 — " + J(r));

  r = await find('42홍');
  ok(!r.card && r.names.length === 0, "'42홍' → 142홍길동을 끌고 오지 않는다(번호의 가운데에서 시작하지 않는다) — " + J(r));
  // 숫자 바로 뒤의 '번'은 번호의 일부다 — '번'·'ㅂ' 한 글자에 "N번이름" 손님이 뜨지 않는다
  r = await find('번');
  ok(!r.card && r.names.length === 0, "'번' → 9번홍길만이 나오지 않는다 — " + J(r));
  r = await find('ㅂ');
  ok(!r.names.includes('9번홍길만') && r.names.includes('박영수2'), "'ㅂ' → 박영수2는 나오고 9번홍길만은 나오지 않는다 — " + J(r.names));
  // 한 타만 쳤을 때는 한 명이어도 확인 카드로 넘어가지 않는다(명단에 없는 손님의 첫 글자에 남의 카드가 뜨지 않게)
  r = await find('a');
  ok(!r.card && J(r.names) === J(['Alex Kim']) && await page.locator('.cust-row[data-a="cust-pick"]').count() === 1, "'a' 한 타 → 한 명이어도 한 줄짜리 목록(누르면 카드) — " + J(r));
  await page.locator('.cust-row[data-a="cust-pick"]').click(); await page.waitForTimeout(150);
  ok((await page.locator('.cust-card .cust-name').allInnerTexts()).join('') === 'Alex Kim', '그 한 줄을 누르면 본인 확인 카드');
  r = await find('al');
  ok(r.card && J(r.names) === J(['Alex Kim']), "'al' 두 타 → 한 명이면 곧바로 확인 카드 — " + J(r));
  // 풀어쓴 한글(NFD)로 저장된 같은 이름은 한 묶음이다(똑같아 보이는 두 줄이 나오지 않는다)
  r = await find('나은');
  ok(r.names.length === 1 && r.names[0].includes('동명이인 2명') && await page.locator('.cust-row[data-a="cust-pick"]').count() === 0, "'나은'(보통 한글 + 풀어쓴 한글) → 동명이인 한 줄 — " + J(r.names));
  // 자판이 합쳐 준 겹자음·전각 숫자
  const unit = await page.evaluate(() => { const R = window.__prepaidTestHooks.custNameRank; return [R('김수진', 'ㄳㅈ'), R('박서준', 'ㅄㅈ'), R('42길준포', '４２'), R('142길순', '42길'), R('1번김철수', 'ㅂㄱ'), R('홍 길동', '길'), R('홍 길동', '길동'), R('9번제', '제'), R('괘씸이', '과')]; });
  ok(J(unit) === J([1, 1, 0, -1, -1, -1, 2, 0, 1]), '겹자음(ㄳ→ㄱㅅ)·전각 숫자·번호 가운데·띄어 쓴 한글 이름·"9번제"·ㅘ→ㅙ 순위 — ' + J(unit));

  // ① 기호·띄어쓰기·'번' 뒤의 이름
  r = await find('홍');
  ok(J([...r.names].sort()) === J(['142홍길동', '7 홍길순', '8-홍길자', '9번홍길만'].sort()), "'홍' → 번호 뒤(띄어쓰기·기호·'번' 포함)의 홍씨 네 명 — " + J(r.names));
  r = await find('홍길만');
  ok(r.card && J(r.names) === J(['9번홍길만']), "'홍길만' → 9번홍길만 — " + J(r));
  r = await find('8홍');
  ok(r.card && J(r.names) === J(['8-홍길자']), "'8홍' → 기호를 건너뛰고 8-홍길자 — " + J(r));
  r = await find('7 홍 길');
  ok(r.card && J(r.names) === J(['7 홍길순']), "'7 홍 길'(띄어 쓴 검색어) → 7 홍길순 — " + J(r));

  // ② 순위 — 앞에서부터 맞은 이름이 가운데가 맞은 이름보다 위
  r = await find('영수');
  ok(r.names[0] === '영수진' && r.names.includes('12김영수') && r.names.includes('37김영수') && r.names.includes('박영수2') && r.names.some(n => n.includes('김영수 (동명이인 2명)')) && r.names.length === 5,
    "'영수' → 영수진(앞에서부터)이 맨 위, 그 아래 가운데가 맞은 네 줄 — " + J(r.names));
  // ⑥ 동명이인 — 번호로 가른 두 사람은 따로 고를 수 있고, 앱이 붙인 ·2 묶음은 한 줄(고를 수 없음)
  r = await find('김영수');
  ok(r.names.length === 3 && r.names.includes('12김영수') && r.names.includes('37김영수') && r.names.some(n => n.includes('김영수 (동명이인 2명)')), "'김영수' → 12김영수·37김영수(따로) + 동명이인 묶음 한 줄 — " + J(r.names));
  ok(await page.locator('.cust-row.dup').count() === 1 && await page.locator('.cust-row[data-a="cust-pick"]').count() === 2, '번호로 가른 두 사람은 누를 수 있고, 묶음 줄은 누를 수 없다');
  r = await find('37');
  ok(r.card && J(r.names) === J(['37김영수']), "'37' → 37김영수 한 명(확인 카드) — " + J(r));
  r = await find('12');
  ok(J(r.names) === J(['12가라', '12김영수']), "'12' → 번호가 12인 두 사람(소속이 다름) — " + J(r.names));
  r = await find('ㄱㅇㅅ');
  ok(r.names.length === 3, "'ㄱㅇㅅ' → 김영수 세 줄(번호 뒤 이름의 초성도 앞에서부터) — " + J(r.names));

  // 영문·대소문자
  r = await find('kim');
  ok(r.card && J(r.names) === J(['Alex Kim']), "'kim'(소문자, 띄어쓰기 뒤 낱말) → Alex Kim — " + J(r));
  r = await find('ALEX');
  ok(r.card && J(r.names) === J(['Alex Kim']), "'ALEX'(대문자) → Alex Kim — " + J(r));

  // 잔액 비표시·이스케이프
  await find('1');
  ok(!/\d{1,3},\d{3}원/.test(await page.locator('#custResults').innerText()), '결과 줄에는 잔액이 보이지 않는다');
  r = await find('<b>x</b>');
  ok(await page.locator('#custResults b:not(.cust-hint > b), #custResults script, #custResults img').count() === 0 || (await page.locator('#custResults').innerText()).includes('<b>x</b>'), '검색어는 글자 그대로 보인다(HTML로 풀리지 않는다)');
  r = await find('-');
  ok(!r.card && r.names.length === 0, "기호만 친 검색어('-')는 아무도 내놓지 않는다 — " + J(r));

  // ④ 한글을 치는 도중 — 실제 조합 입력(Chromium IME)으로 한 타씩 지나가며 본다
  await back();
  await page.locator('#custSearchInput').fill('');
  await page.locator('#custSearchInput').click();
  await page.evaluate(() => { document.querySelector('#custSearchInput').__probe = 'alive'; });
  const cdp = await S.ctx.newCDPSession(page);
  const stepsOf = async (steps, target) => {
    const seen = [];
    for (const st of steps) {
      await cdp.send('Input.imeSetComposition', { text: st.comp, selectionStart: st.comp.length, selectionEnd: st.comp.length });
      await page.waitForTimeout(60);
      seen.push(await page.evaluate(([t]) => {
        const i = document.querySelector('#custSearchInput');
        const names = [...document.querySelectorAll('.cust-row-name')].map(e => e.textContent.trim());
        const box = document.querySelector('#custResults'), card = document.querySelector('.cust-card .cust-name');
        return { value: i ? i.value : null, same: !!i && i.__probe === 'alive', focused: !!i && document.activeElement === i, has: names.some(n => n.includes(t)), n: names.length, none: !!box && box.innerText.includes('없어요'), card: card ? card.textContent.trim() : '' };
      }, [target]));
      if (st.commit) { await cdp.send('Input.insertText', { text: st.comp }); await page.waitForTimeout(60); }
    }
    return seen;
  };
  // "길준" — 두벌식 순서: ㄱ 기 길 | 길ㅈ 길주 길준
  let seen = await stepsOf([{ comp: 'ㄱ' }, { comp: '기' }, { comp: '길', commit: true }, { comp: 'ㅈ' }, { comp: '주' }, { comp: '준' }], '42길준포');
  ok(seen.map(s => s.value).join('|') === 'ㄱ|기|길|길ㅈ|길주|길준', '조합 입력이 실제로 한 타씩 들어갔다 — ' + seen.map(s => s.value).join('|'));
  ok(seen.every(s => s.has), "'길준'을 치는 여섯 타 내내 42길준포가 결과에 있다 — " + J(seen.map(s => s.has)));
  ok(seen.every(s => !s.none), "'길준'을 치는 동안 \"없어요\"가 한 번도 뜨지 않는다 — " + J(seen.map(s => s.none)));
  ok(seen.every(s => s.same && s.focused), '치는 동안 입력 칸이 바뀌지 않고 초점이 남아 있다(폰 키보드가 닫히지 않는다)');
  ok(seen[seen.length - 1].n === 1 && !seen[seen.length - 1].card, '조합 중에는 한 명이 남아도 확인 카드로 넘어가지 않는다(기존 계약)');
  await cdp.send('Input.insertText', { text: '준' }); await page.waitForTimeout(150);
  ok((await page.locator('.cust-card .cust-name').allInnerTexts()).join('') === '42길준포', '글자가 확정되는 순간 한 명이면 본인 확인 카드로 넘어간다(기존 계약) — 42길준포');
  await back();
  // "홍길순" — ㅎ 호 홍 | 홍ㄱ 홍기 홍길 | 홍길ㅅ 홍길수 홍길순 : 홍길○가 네 명이라 끝까지 목록에 머문다
  await page.locator('#custSearchInput').fill(''); await page.locator('#custSearchInput').click();
  await page.evaluate(() => { document.querySelector('#custSearchInput').__probe = 'alive'; });
  seen = await stepsOf([{ comp: 'ㅎ' }, { comp: '호' }, { comp: '홍', commit: true }, { comp: 'ㄱ' }, { comp: '기' }, { comp: '길', commit: true }, { comp: 'ㅅ' }, { comp: '수' }, { comp: '순' }], '홍길순');
  ok(seen.map(s => s.value).join('|') === 'ㅎ|호|홍|홍ㄱ|홍기|홍길|홍길ㅅ|홍길수|홍길순', "'홍길순' 아홉 타가 그대로 들어갔다 — " + seen.map(s => s.value).join('|'));
  ok(seen.every(s => s.has && !s.none && s.same && s.focused && !s.card), "'홍길순'을 치는 아홉 타 내내 7 홍길순이 결과에 있고 \"없어요\"·화면 바뀜이 없다 — " + seen.map(s => s.value + (s.has ? '○' : '✕')).join(' '));
  ok(seen.every((s, i) => i === 0 || s.n <= seen[i - 1].n) && seen[5].n === 4 && seen[8].n === 1, "결과 수가 줄기만 한다(…4→1), 늘었다 줄었다 하지 않는다 — " + J(seen.map(s => s.n)));
  // 가운데 두 글자 "준포" — ㅈ 주 준 | 준ㅍ 준포 : 처음에는 없다가 두 글자가 되면 나오고, 다시 사라지지 않는다
  await back(); await page.locator('#custSearchInput').fill(''); await page.locator('#custSearchInput').click();
  seen = await stepsOf([{ comp: 'ㅈ' }, { comp: '주' }, { comp: '준', commit: true }, { comp: 'ㅍ' }, { comp: '포' }], '42길준포');
  ok(J(seen.map(s => s.has)) === J([false, false, false, false, true]), "'준포': 두 글자가 다 됐을 때 42길준포가 나온다 — " + J(seen.map(s => s.has)));
  // 받침이 다음 글자로 넘어가는 이름 — "가나다"(간→가나), "달구지"(닭→달구), 겹모음 "과천댁"(고→과)
  for (const [target, steps] of [
    ['가나다', [{ comp: 'ㄱ' }, { comp: '가' }, { comp: '간' }, { comp: '가', commit: true }, { comp: '나' }, { comp: '낟' }, { comp: '나', commit: true }, { comp: '다' }]],
    ['달구지', [{ comp: 'ㄷ' }, { comp: '다' }, { comp: '달' }, { comp: '닭' }, { comp: '달', commit: true }, { comp: '구' }, { comp: '궂' }, { comp: '구', commit: true }, { comp: '지' }]],
    ['과천댁', [{ comp: 'ㄱ' }, { comp: '고' }, { comp: '과' }, { comp: '괓' }, { comp: '과', commit: true }, { comp: '처' }, { comp: '천' }]],
  ]) {
    await S.back(); await page.locator('#custSearchInput').fill(''); await page.locator('#custSearchInput').click();
    seen = await stepsOf(steps, target);
    ok(seen.every(s => s.has && !s.none && !s.card), `'${target}'를 치는 내내(받침 넘어가기·겹모음 포함) 그 이름이 결과에 있다 — ` + seen.map(s => s.value + (s.has ? '○' : '✕')).join(' '));
  }

  ok(S.errors.length === 0, '번호 가게: 페이지·콘솔 오류 0 — ' + J(S.errors.slice(0, 3)));
  ok(S.dialogs.length === 0, '번호 가게: 기본 팝업 0 — ' + J(S.dialogs));
  await S.ctx.close();
}

// ═══ 나: 번호를 안 쓰는 가게 — 예전 규칙(앞글자 일치)과의 비교 ════════════════
{
  const S = await openStore(PLAIN, '번호 없는 닭갈비');
  const { page, find } = S;
  // 예전 매처(beta.62의 nameStartsWith)를 그대로 옮겨 적고, 앱의 줄 만들기(custRows)와 같은 방식으로 줄을 센다.
  const cmp = await page.evaluate(() => {
    const CHO = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
    const toCho = s => { let o = ''; for (const ch of s) { const c = ch.charCodeAt(0); o += (c >= 0xAC00 && c <= 0xD7A3) ? CHO[Math.floor((c - 0xAC00) / 588)] : ch; } return o; };
    const oldStarts = (name, kw) => { const q = String(kw).trim().replace(/\s+/g, ''); if (!q) return true; const nk = String(name).trim().replace(/\s+/g, ''); return /^[ㄱ-ㅎ]+$/.test(q) ? toCho(nk).startsWith(q) : nk.startsWith(q); };
    const H = window.__prepaidTestHooks, active = H.custActive(), custRows = (_a, q) => H.custRowsOf(q);
    const key = r => r.dup ? 'dup|' + r.label + '|' + r.name : r.id;
    const oldRows = q => { const out = [], seen = new Set(); const groups = new Map();
      active.forEach(e => { const k = e.dupKey; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); });
      active.forEach(e => { const k = e.dupKey, list = groups.get(k); if (list.length >= 2) { if (seen.has(k) || !list.some(v => oldStarts(v.name, q))) return; seen.add(k); out.push('dup|' + e.label + '|' + JSON.parse(k)[1]); return; } if (oldStarts(e.name, q)) out.push(e.id); });
      return out; };
    // 영문 이름은 비교에서 뺀다 — 대소문자를 가리지 않게 된 것은 뜻한 변화다(아래에서 따로 본다).
    const names = [...new Set(active.map(e => e.name))].filter(n => !/[a-z]/i.test(n));
    const one = new Set(), multi = new Set();
    names.forEach(n0 => { const n = n0.replace(/\s+/g, ''); const cs = [...n]; cs.forEach(c => one.add(c)); for (let i = 0; i < cs.length; i++) for (let j = i + 2; j <= cs.length; j++) multi.add(cs.slice(i, j).join('')); const ch = [...toCho(n)]; for (let i = 0; i < ch.length; i++) for (let j = i + 1; j <= ch.length; j++) one.add(ch.slice(i, j).join('')); });
    CHO.forEach(c => one.add(c));
    let sameBad = [], supBad = [], orderBad = [], extra = 0;
    // 초성만 친 검색어: 줄·순서까지 예전과 똑같다.
    // 한글 한 글자: 예전 줄이 같은 순서로 다 있고, 더 나온 줄은 "그 글자를 치는 도중일 수 있는 이름"뿐이다
    //   (호 → 홍○○, 우 → 원○). 그 줄들은 그 글자의 초성('ㅎ')을 쳤을 때 예전에도 보이던 줄 안에 있다 — 새로 드러나는 이름이 없다.
    let grow = 0;
    for (const q of one) { const o = oldRows(q), n = custRows(active, q).map(key);
      if (/^[ㄱ-ㅎ]+$/.test(q)) { if (JSON.stringify(o) !== JSON.stringify(n)) sameBad.push([q, o.length, n.length]); continue; }
      const cho = oldRows(toCho(q));
      if (JSON.stringify(n.filter(k => o.includes(k))) !== JSON.stringify(o) || !n.every(k => cho.includes(k))) sameBad.push([q, o.length, n.length]);
      grow += n.length - o.length; }
    for (const q of multi) { const o = oldRows(q), rows = custRows(active, q), n = rows.map(key);
      if (!o.every(k => n.includes(k))) supBad.push(q);
      const head = rows.filter(r => r.rank <= 1).map(key);   // 앞에서부터 맞은 줄 = 예전 결과와 같은 사람들
      if (JSON.stringify([...head].sort()) !== JSON.stringify([...o].sort())) orderBad.push([q, o.length, head.length]);
      const notExact = rows.filter(r => r.rank === 1).map(key); if (JSON.stringify(notExact) !== JSON.stringify(o.filter(k => notExact.includes(k)))) orderBad.push([q, 'order']);
      if (rows.some((r, i) => i > 0 && r.rank < rows[i - 1].rank)) orderBad.push([q, 'rank']);
      extra += n.length - o.length; }
    return { one: one.size, multi: multi.size, sameBad, supBad, orderBad, extra, grow };
  });
  ok(cmp.one > 60 && cmp.sameBad.length === 0, `번호 없는 가게: 한 글자·초성 검색어 ${cmp.one}가지 — 초성은 예전과 줄·순서까지 같고, 한 글자는 예전 줄이 그대로 + 치는 도중일 수 있는 이름(호→홍○○)만 더 나온다(초성으로 이미 보이던 범위 안, ${cmp.grow}줄) — ` + J(cmp.sameBad.slice(0, 5)));
  ok(cmp.multi > 50 && cmp.supBad.length === 0, `번호 없는 가게: 두 글자 이상 검색어 ${cmp.multi}가지 — 예전에 나오던 줄은 지금도 모두 나온다 — ` + J(cmp.supBad.slice(0, 5)));
  ok(cmp.orderBad.length === 0, '번호 없는 가게: 예전에 나오던 줄이 위(같은 순서), 새로 찾은 가운데 줄은 그 아래 — ' + J(cmp.orderBad.slice(0, 5)));
  ok(cmp.extra > 0, `번호 없는 가게: 두 글자 이상에서 새로 더 찾아진 줄이 있다(가운데 검색, 합계 ${cmp.extra}줄)`);

  // 번호를 안 쓰는 가게에는 "번호"라는 말이 없다
  const pre2 = (await page.locator('#custResults').innerText()).replace(/\s+/g, ' ');
  const ph2 = await page.locator('#custSearchInput').getAttribute('placeholder');
  ok(ph2 === '이름을 입력하세요 (초성도 돼요)' && pre2.includes('이름을 두 글자 넣어 보세요') && pre2.includes('초성(ㅎㄱㄷ)으로도 찾아요') && !pre2.includes('번호'), '번호 없는 가게: 입력 칸·안내에 "번호"가 없다 — ' + J([ph2, pre2]));
  let r0 = await find('포준');
  ok(r0.hint.includes('초성으로도 찾아요') && !r0.hint.includes('번호'), '번호 없는 가게: 0건 안내에도 "번호"가 없다 — ' + J(r0.hint));
  r0 = await find('서');
  ok(!r0.names.includes('박 서연') && r0.names.includes('서준희'), "'서' 한 글자 → 띄어 쓴 '박 서연'은 나오지 않는다(예전과 같다) — " + J(r0.names));
  r0 = await find('서연');
  ok(r0.card && J(r0.names) === J(['박 서연']), "'서연' 두 글자 → 박 서연 — " + J(r0));
  // 화면으로도 몇 가지 — 기존 계약 그대로
  let r = await find('호');
  ok(J([...r.names].sort()) === J(['홍길동', '홍길순', '홍룬영', '황보영']), "'호'(받침·겹모음을 치기 전) → 홍길동·홍길순·홍룬영·황보영이 이미 보인다. 강호동(가운데 글자)·한지민은 아니다 — " + J(r.names));
  r = await find('영');
  ok(J(r.names) === J(['영업맨', '영조']) || J([...r.names].sort()) === J(['영업맨', '영조']), "'영' 한 글자 → 영으로 시작하는 이름만(김영수·홍룬영·조영·황보영 없음) — " + J(r.names));
  r = await find('ㅇㅇ');
  ok(J([...r.names].sort()) === J(['영업맨', '이영수']), "'ㅇㅇ' → 초성이 앞에서부터 맞는 영업맨·이영수만(김영수·홍룬영 없음) — " + J(r.names));
  r = await find('김영');
  ok(r.names[0] === '김영' && r.names.includes('김영수') && r.names.length === 2, "'김영' → 이름이 정확히 '김영'인 분이 맨 위, 그 아래 김영수 — " + J(r.names));
  r = await find('영수');
  ok(J([...r.names].sort()) === J(['김영수', '박영수', '이영수']), "'영수' → 김영수·박영수·이영수(가운데 두 글자) — " + J(r.names));
  r = await find('수영');
  ok(r.names[0] === '수영' && r.names.includes('최수영') && r.names.length === 2, "'수영' → 수영(정확히 같음)이 위, 최수영이 아래 — " + J(r.names));
  r = await find('민수');
  ok(r.names.length === 4 && r.names.filter(n => n === '김민수').length === 3 && r.names.includes('남궁민수'), "'민수' → 소속이 다른 김민수 세 명 + 남궁민수(각각 소속과 함께) — " + J(r.names));
  const labels = await page.locator('.cust-row-label').allInnerTexts();
  ok(new Set(labels.map(t => t.trim())).size >= 3, '같은 이름은 소속·부서 줄로 구분된다 — ' + J(labels));
  r = await find('alex');
  ok(r.card && J(r.names) === J(['Alex']), "'alex'(소문자) → Alex(대소문자 무시), alec는 아님 — " + J(r));
  r = await find('홍길동');
  ok(r.card && J(r.names) === J(['홍길동']), "'홍길동' → 한 명이면 곧바로 본인 확인 카드(기존 계약) — " + J(r));
  ok(await page.locator('[data-a="cust-confirm"]').count() === 1 && await page.locator('[data-a="cust-cancel"]').count() === 1, '본인 확인 카드에 [네, 맞아요]·[아니요]');

  ok(S.errors.length === 0, '번호 없는 가게: 페이지·콘솔 오류 0 — ' + J(S.errors.slice(0, 3)));
  ok(S.dialogs.length === 0, '번호 없는 가게: 기본 팝업 0 — ' + J(S.dialogs));
  await S.ctx.close();
}

// ═══ 다: 화면 크기 — 안내 세 줄이 화면을 밀지 않는다 ═══════════════════════
for (const [w, h] of [[360, 640], [390, 844], [1024, 768], [1280, 800]]) {
  const S = await openStore(NUMBERED, '번호 붙이는 김밥', { width: w, height: h });
  const { page } = S;
  const m = async () => page.evaluate(() => { const b = el => el.getBoundingClientRect(); const hint = document.querySelector('#custResults .cust-hint'), foot = document.querySelector('.cust-foot'), inp = document.querySelector('#custSearchInput');
    const lines = Math.round(b(hint).height / parseFloat(getComputedStyle(hint).lineHeight));
    return { sw: document.documentElement.scrollWidth, iw: innerWidth, sh: document.documentElement.scrollHeight, ih: innerHeight, hintBottom: b(hint).bottom, footTop: b(foot).top, footBottom: b(foot).bottom, lines, inpTop: b(inp).top }; });
  let g = await m();
  ok(g.sw <= g.iw && g.hintBottom <= g.footTop + 0.5 && g.footBottom <= g.ih + 0.5, `${w}×${h} 치기 전: 가로 넘침 없음 · 안내가 [사장님용 잠금 해제]와 겹치지 않음 · 한 화면 안 — ` + J(g));
  ok(g.lines <= (w <= 360 ? 4 : 3), `${w}×${h} 치기 전 안내는 ${w <= 360 ? '네' : '세'} 줄 이하 (${g.lines}줄)`);
  for (const q of ['준', '포준']) {
    await page.locator('#custSearchInput').fill(q); await page.waitForTimeout(120);
    g = await m();
    ok(g.sw <= g.iw && g.hintBottom <= g.footTop + 0.5 && g.footBottom <= g.ih + 0.5 && g.lines <= (w <= 390 ? 4 : 3), `${w}×${h} '${q}' 0건 안내: 가로 넘침 없음 · 한 화면 안 · ${g.lines}줄 — ` + J({ hb: Math.round(g.hintBottom), ft: Math.round(g.footTop) }));
  }
  ok(S.errors.length === 0 && S.dialogs.length === 0, `${w}×${h}: 오류·팝업 0`);
  await S.ctx.close();
}

await browser.close(); srv.close();
console.log(`\n${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
