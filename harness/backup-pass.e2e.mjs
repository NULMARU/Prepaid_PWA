// 실행: node harness/backup-pass.e2e.mjs
// 백업 암호를 기기가 기억한다(beta.59, 사용자 결정 2026-11-15) — 계약:
//   ① 처음 백업할 때 한 번만 정한다(두 번 입력) → "종이에 적어 주세요" 창이 암호를 크게 보여 준다
//   ② 그 뒤 [지금 백업하기]는 암호를 묻지 않는다 — 그래도 파일은 같은 암호로 잠겨 있다(Node에서 직접 풀어 확인)
//   ③ 기억한 암호·검증자는 백업 파일에 실리지 않는다
//   ④ "암호 없이 파일 만들기" 길은 남아 있다(선택창 아래 글씨 → 확인 창, 진한 버튼은 [취소])
//   ⑤ [백업 암호]로 바꾸면 새 암호를 다시 적게 하고, 다음 백업은 새 암호로 잠긴다
//   ⑥ 예전 버전에서 암호만 정해 둔 기기(기억 없음)는 한 번만 넣으면 그 뒤로 묻지 않는다(틀리면 창 안에 사유)
//   ⑦ 새 기기에서 암호 건 파일로 되찾으면 그 암호가 그 기기의 백업 암호가 된다(다음 백업에서 묻지 않음)
//   ⑧ 장부 지키기 카드와 백업 확인 창에 "종이에 적어 보관" 안내가 보인다
//   ⑨ (보안 2026-12) 새로 정할 때·바꿀 때만 쉽게 맞힐 수 있는 암호를 거절한다(숫자만이면 10자 이상·전화번호·날짜·되풀이·차례·흔한 암호·가게 이름) —
//      사유는 입력하는 동안 회색 안내로, [저장]을 누르면 창 안에 빨갛게 남고 파일·검증자는 만들지 않는다
//   ⑩ 예전에 정한 약한 암호(날짜 8자리)는 그대로 넣으면 되고, 그 암호로 만든 파일도 새 기기에서 그대로 열린다
//   ⑪ 반복 횟수(kdf.it)가 10만~200만 밖인 파일은 암호를 묻기 전에 "이 백업 파일은 읽을 수 없어요"로 거절한다
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pbkdf2Sync, createDecipheriv, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { agreeTermsIfShown } from './lib/service-stage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srv = http.createServer((req, res) => {
  const p = req.url.split('?')[0]; const file = p === '/' ? '/index.html' : p;
  try {
    // E2E_APP_HTML=<사본 경로>면 index.html 대신 그 사본을 내준다(수정 전 앱으로 새 단언의 실패를 볼 때).
    const body = readFileSync(file === '/index.html' && process.env.E2E_APP_HTML ? process.env.E2E_APP_HTML : ROOT + decodeURIComponent(file));
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8' });
    res.end(body);
  } catch (_) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => srv.listen(0, r));
const base = 'http://127.0.0.1:' + srv.address().port + '/';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('✅ ' + m); } else { fail++; console.log('❌ ' + m); } };
const PW1 = '8492750361', PW2 = 'bapjang-2027';   // PW1: 숫자만이지만 10자 — 새 규칙에서도 통과한다
const OLD_WEAK = '20261115';                       // 예전 앱에서 정할 수 있던 약한 암호(날짜) — 여는 길은 그대로여야 한다

// 암호 건 백업 파일을 앱 없이 푼다 — 맞으면 안쪽 객체, 틀리면 null.
function openPassFile(text, pw) {
  let f; try { f = JSON.parse(text); } catch { return null; }
  if (!f || f.type !== 'prepaid-pass-backup') return null;
  try {
    const key = pbkdf2Sync(Buffer.from(pw, 'utf8'), Buffer.from(f.kdf.salt, 'base64'), f.kdf.it, 32, 'sha256');
    const ct = Buffer.from(f.ct, 'base64'); const d = createDecipheriv('aes-256-gcm', key, Buffer.from(f.iv, 'base64'));
    d.setAuthTag(ct.subarray(ct.length - 16));
    let pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    if (Number(f.z) === 1) pt = gunzipSync(pt);
    return JSON.parse(pt.toString('utf8'));
  } catch { return null; }
}

const browser = await chromium.launch();
async function newDevice() {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, locale: 'ko-KR', acceptDownloads: true });
  await ctx.route('**/api/**', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }));
  const page = await ctx.newPage();
  const errors = [], dialogs = [], files = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 160)));
  page.on('dialog', d => { dialogs.push(d.type() + ': ' + d.message().slice(0, 80)); d.accept().catch(() => {}); });
  page.on('download', async d => { try { files.push({ name: d.suggestedFilename(), text: readFileSync(await d.path(), 'utf8') }); } catch (e) { files.push({ name: 'ERR', text: '' }); } });
  const pin = async () => { for (const k of '1234') { await page.locator(`[data-a="pin-key"][data-key="${k}"]`).click(); await page.waitForTimeout(300); } };
  const meta = keys => page.evaluate(ks => new Promise(res => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const out = {}; r.result.transaction('meta').objectStore('meta').openCursor().onsuccess = e => { const c = e.target.result; if (c) { if (ks.includes(c.value.key)) out[c.value.key] = c.value.value; c.continue(); } else res(out); }; }; }), keys);
  const waitFile = async n => { const t0 = Date.now(); while (files.length < n && Date.now() - t0 < 20000) await page.waitForTimeout(100); return files[n - 1]; };
  const choiceText = async () => (await page.locator('.choice-modal').innerText().catch(() => '')).replace(/\s+/g, ' ');
  const pick = async v => { await page.locator(`.choice-modal [data-a="choice-pick"][data-val="${v}"]`).click(); await page.waitForTimeout(250); };
  const goGuard = async () => {
    await page.locator('[data-a="screen"][data-screen="settings"]').click(); await page.waitForSelector('.fold-head');
    const h = page.locator('.fold-head[data-card="ledger"]'); if ((await h.getAttribute('aria-expanded')) === 'false') await h.click();
    await page.waitForSelector('[data-a="backup-now"]');
  };
  return { ctx, page, errors, dialogs, files, pin, meta, waitFile, choiceText, pick, goGuard };
}
async function setupDirect(d) {
  const { page, pin } = d;
  await page.goto(base + "?e2e=1"); await page.waitForSelector('[data-a="setup-welcome-start"]');
  await page.click('[data-a="setup-welcome-start"]'); await __modeReg(page);
  await page.click('[data-a="setup-manual-toggle"]');
  await page.fill('#setupManualName', '암호기억식당'); await page.fill('#setupManualAddr', '서울특별시 광진구 구의동 123-45');
  await page.click('[data-a="setup-manual-save"]'); await page.click('[data-a="setup-next"]');
  await page.waitForSelector('[data-a="setup-to-contact"]'); await page.click('[data-a="setup-to-contact"]');
  await page.waitForSelector('#setupTermsChk'); await page.check('#setupTermsChk'); await page.click('[data-a="setup-contact-skip"]');
  await page.waitForSelector('[data-a="pin-key"]'); await pin(); await page.waitForTimeout(400); await pin();
  await page.waitForFunction(() => !document.querySelector('.pin-screen'), null, { timeout: 20000 }); await page.waitForTimeout(1000);
  if (await page.locator('[data-a="guide-dismiss"]').count()) await page.locator('[data-a="guide-dismiss"]').click();
  await page.locator('[data-a="screen"][data-screen="settings"]').click(); await page.waitForSelector('.fold-head');
  await page.locator('.fold-head[data-card="enroll-manual"]').click(); await page.waitForSelector('[data-a="add-employee"]'); await page.click('[data-a="add-employee"]');
  await page.fill('#empDept', '총무과'); await page.fill('#empName', '홍길동'); await page.fill('#empOpen', '30000'); await page.click('[data-a="save-employee"]'); await page.waitForTimeout(500);
  // 1.0(I2, §2.4-4a): 서버 사본이 없는 가게(직접 입력 = 등록 대기)의 첫 기록 직후 백업 알림 창이 한 번 뜬다 — 이 하니스는 [지금 백업하기] 흐름을 따로 보므로 [나중에 할게요]로 닫는다.
  if (await page.waitForSelector('.choice-modal [data-a="choice-pick"][data-val="later"]', { timeout: 3000 }).then(() => true, () => false)) { await page.click('.choice-modal [data-a="choice-pick"][data-val="later"]'); await page.waitForTimeout(300); }
}

// ═══ 기기 A: 처음 정하기 → 기억 → 다시 묻지 않기 → 암호 없이 → 바꾸기 → 예전 기기(기억 없음) ═══
// BP_SKIP_A=1이면 기기 A·B를 건너뛴다(수정 전 앱에서 ⑩⑪만 따로 볼 때 — A의 ⑨가 먼저 무너지면 뒤가 이어지지 않는다).
const SKIP_A = !!process.env.BP_SKIP_A;
let A = null;
if (!SKIP_A) {
A = await newDevice();
await setupDirect(A);
{
  const { page, files, meta, waitFile, choiceText, pick, goGuard } = A;
  await goGuard();
  ok((await page.locator('#guardPassNote').count()) === 0, '카드: 암호를 정하기 전에는 "종이에 적어 보관" 줄이 없다');
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal');
  ok(!(await choiceText()).includes('암호 없이 파일 만들기'), '처음: 선택창에 "암호 없이 파일 만들기" 글씨가 없다(암호 창 안의 체크로 고른다 — 예전과 같음)');
  await pick('save'); await page.waitForSelector('#keyPass1');
  let help = (await page.locator('.pass-modal').innerText()).replace(/\s+/g, ' ');
  ok((await page.locator('#keyPass2').count()) === 1 && help.includes('종이에 꼭 적어 두세요') && help.includes('새 태블릿에서 되찾을 때 필요해요') && help.includes('평소에는 다시 묻지 않아요'),
    '처음: 암호 정하기 창(두 번 입력)에 "종이에 꼭 적어 두세요 · 새 태블릿에서 되찾을 때 필요 · 평소에는 다시 묻지 않아요" — ' + JSON.stringify(help.slice(0, 150)));
  // ⑨ 새로 정할 때: 쉽게 맞힐 수 있는 암호는 거절(사유는 창 안에), 파일·검증자는 만들지 않는다.
  ok(help.includes('8자 이상(숫자만이면 10자 이상)') && help.includes('전화번호·생일·화면 여는 숫자는 안 돼요') && !help.includes('숫자만도 돼요'), '⑨ 정하기 창: 칸이 비어 있을 때 규칙 한 줄 "8자 이상(숫자만이면 10자 이상) · 전화번호·생일·화면 여는 숫자는 안 돼요"(예전 "숫자만도 돼요"는 없음) — ' + JSON.stringify(help.slice(0, 160)));
  const WEAK = [['20261115', '날짜'], ['01012345678', '전화번호'], ['1234567890', '차례로'], ['135792468', '숫자만 쓰려면 10자 이상'], ['password1', '많은 사람이 쓰는 암호'], ['암호기억식당2026', '가게 이름'], ['zzzzzzzzz', '되풀이'],
    // V2(R-9): 사유 순서(되풀이가 날짜보다 먼저)·숫자에 글자 한두 개만 붙인 꼴도 숫자 부분에 같은 규칙
    ['1111111111', '되풀이'], ['01012345678a', '전화번호'], ['20261115!', '날짜'], ['19800101ab', '날짜']];
  for (const [w, why] of WEAK) {
    await page.fill('#keyPass1', w); await page.fill('#keyPass2', '');
    const hint1 = await page.locator('#keyPassHint').innerText({ timeout: 3000 }).catch(() => ''), cls1 = await page.locator('#keyPassHint').getAttribute('class', { timeout: 3000 }).catch(() => '');
    await page.fill('#keyPass2', w); await page.click('[data-a="pass-ok"]'); await page.waitForTimeout(200);
    const hint2 = await page.locator('#keyPassHint').innerText({ timeout: 3000 }).catch(() => ''), cls2 = await page.locator('#keyPassHint').getAttribute('class', { timeout: 3000 }).catch(() => '');
    ok(hint1.includes(why) && !/\bbad\b/.test(cls1) && hint2.includes(why) && /\bbad\b/.test(cls2) && (await page.locator('#keyPass1').count()) === 1,
      `⑨ "${w}" → 입력 중 회색 안내, [저장] 뒤 창 안 빨간 사유("${why}"), 창은 그대로 — ` + JSON.stringify([hint1.slice(0, 50), hint2.slice(0, 50)]));
  }
  // V2(R-9): 날짜·전화 판정을 좁혔다 — 아무 숫자 10자리·지역번호 꼴·영문+숫자는 거절하지 않는다(예전 앱은 아래 숫자 둘을 '날짜'·'전화번호'로 거절했다).
  for (const w of ['3504199827', '0212345678', 'kim2026wow']) {
    await page.fill('#keyPass1', w); await page.fill('#keyPass2', '');
    const h = await page.locator('#keyPassHint').innerText({ timeout: 3000 }).catch(() => '');
    ok(!/날짜|전화번호|되풀이|차례로|많은 사람/.test(h), `⑨ "${w}"는 거절 사유 없이 받는다(오탐 줄임) — ${JSON.stringify(h.slice(0, 60))}`);
  }
  ok(files.length === 0 && !(await meta(['backupPassCheck'])).backupPassCheck, '⑨ 거절된 암호로는 파일도 검증자도 만들지 않는다');
  { const hs = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#keyPassHint')).fontSize)); ok(hs >= 15, '⑨ 사유 글씨 15px 이상 — ' + hs); }
  await page.fill('#keyPass1', PW1); await page.fill('#keyPass2', PW1); await page.click('[data-a="pass-ok"]');
  const wrote = await page.waitForSelector('.choice-modal #passWrite', { timeout: 20000 }).then(() => true, () => false);
  let t = await choiceText();
  ok(wrote && (await page.locator('#passWrite').innerText()).trim() === PW1 && t.includes('종이에 적어 주세요') && t.includes('새 태블릿에서 장부를 되찾을 때 이 암호가 꼭 필요해요') && t.includes('아무도(운영자도)'),
    '처음: 정한 직후 "백업 암호를 종이에 적어 주세요" 창이 암호를 그대로 크게 보여 준다');
  ok((await page.locator('.choice-modal [data-a="choice-pick"]').count()) === 1 && (await page.locator('.choice-modal .btn-primary').innerText()).includes('종이에 적어 두었어요'), '처음: 그 창의 버튼은 [종이에 적어 두었어요] 하나');
  ok(files.length === 0, '처음: 적어 두었다고 누르기 전에는 파일을 만들지 않는다');
  await pick('ok');
  const f1 = await waitFile(1);
  await page.waitForSelector('.choice-modal');
  t = await choiceText();
  ok(t.includes('파일이 저장됐나요') && t.includes('이 파일은 백업 암호로 열려요') && t.includes('암호를 적어 둔 종이를 잘 보관해 주세요'), '처음: "파일이 저장됐나요?" 창에 "백업 암호로 열려요 · 적어 둔 종이 보관" 한 줄');
  await pick('yes');
  const in1 = f1 && openPassFile(f1.text, PW1);
  ok(!!in1 && in1.core && Array.isArray(in1.core.payload.employees) && in1.core.payload.employees.length === 1, '처음: 내려받은 파일은 정한 암호로 열린다(직원 1명)');
  const m1 = await meta(['backupPassCheck', 'backupPassKeep']);
  ok(!!(m1.backupPassCheck && m1.backupPassCheck.hash) && typeof m1.backupPassKeep === 'string' && m1.backupPassKeep.length > 20 && !m1.backupPassKeep.includes(PW1), '처음: 기기에 검증자와 "기억한 암호(잠근 사본)"가 남는다 — 평문은 저장하지 않음');
  ok(!!f1 && !f1.text.includes('backupPassKeep') && !!in1 && !JSON.stringify(in1).includes('backupPassKeep') && !JSON.stringify(in1).includes('backupPassCheck'), '처음: 백업 파일 안팎에 기억한 암호·검증자가 실리지 않는다');
  ok((await page.locator('#guardPassNote').count()) === 1 && (await page.locator('#guardPassNote').innerText()).includes('백업 암호는 종이에 적어 보관하세요'), '카드: 암호를 정한 뒤에는 "백업 암호는 종이에 적어 보관하세요" 줄이 늘 보인다');
  const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  ok(fit.sw <= fit.iw, '카드: 가로 넘침 없음(412폭) — ' + JSON.stringify(fit));

  // ② 두 번째부터는 묻지 않는다
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal');
  ok((await choiceText()).includes('암호 없이 파일 만들기'), '두 번째: 선택창 아래에 "암호 없이 파일 만들기" 글씨가 있다(암호 창이 뜨지 않으므로 그 길을 여기에 둠)');
  ok((await page.locator('.choice-modal .choice-actions [data-a="choice-pick"]').count()) === 3 && (await page.locator('.choice-modal .btn-primary').count()) === 1, '두 번째: 버튼은 여전히 세 갈래, 진한 버튼 하나');
  await pick('save');
  const f2 = await waitFile(2);
  ok((await page.locator('#keyPass1').count()) === 0 && !!f2, '두 번째: 암호 창이 뜨지 않고 곧바로 파일이 만들어진다');
  await page.waitForSelector('.choice-modal'); await pick('yes');
  ok(!!f2 && !!openPassFile(f2.text, PW1) && !openPassFile(f2.text, 'wrong-pass-1'), '두 번째: 그 파일도 같은 암호로 잠겨 있다(다른 암호로는 안 열림)');

  // ④ 암호 없이
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal'); await pick('plain');
  t = await choiceText();
  ok(t.includes('암호 없이 만들까요') && t.includes('파일을 연 사람 누구나') && t.includes('가게 열쇠는 들어가지 않아요') && (await page.locator('.choice-modal .btn-primary').innerText()).includes('취소'),
    '암호 없이: 확인 창이 위험을 말하고 진한 버튼은 [취소]');
  await pick('none'); await page.waitForTimeout(300);
  ok(files.length === 2, '암호 없이: [취소]면 파일을 만들지 않는다');
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal'); await pick('plain'); await pick('save');
  const f3 = await waitFile(3);
  await page.waitForSelector('.choice-modal');
  ok(!(await choiceText()).includes('백업 암호로 열려요'), '암호 없이: 확인 창에 "백업 암호로 열려요" 줄이 없다');
  await pick('yes');
  let plainObj = null; try { plainObj = JSON.parse(f3.text); } catch {}
  ok(!!plainObj && plainObj.schemaVersion === 3 && plainObj.type !== 'prepaid-pass-backup' && !f3.text.includes('backupPassKeep') && !f3.text.includes('backupPassCheck'), '암호 없이: 평문 백업(예전 형식)이 만들어지고 기억한 암호·검증자는 없다');

  // ⑤ 바꾸기
  await page.click('[data-a="backup-pass"]'); await page.waitForSelector('#keyPass1');
  help = (await page.locator('.pass-modal').innerText()).replace(/\s+/g, ' ');
  ok(help.includes('새 암호도 종이에 꼭 적어 두세요') && help.includes('예전에 만든 백업 파일은 예전 암호로 열려요'), '바꾸기: 창에 "새 암호도 종이에 꼭 적어 두세요 · 예전 파일은 예전 암호"');
  ok(help.includes('숫자만이면 10자 이상'), '⑨ 바꾸기 창에도 규칙 한 줄 "숫자만이면 10자 이상"');
  await page.fill('#keyPass1', '19991231'); await page.fill('#keyPass2', '19991231'); await page.click('[data-a="pass-ok"]'); await page.waitForTimeout(200);
  ok((await page.locator('#keyPassHint').innerText()).includes('날짜') && (await page.locator('#keyPass1').count()) === 1 && (await page.locator('#passWrite').count()) === 0, '⑨ 바꾸기에서도 약한 암호(날짜)는 거절되고 적어 두기 창으로 넘어가지 않는다');
  await page.fill('#keyPass1', PW2); await page.fill('#keyPass2', PW2); await page.click('[data-a="pass-ok"]');
  await page.waitForSelector('.choice-modal #passWrite', { timeout: 20000 });
  t = await choiceText();
  ok((await page.locator('#passWrite').innerText()).trim() === PW2 && t.includes('새 백업 암호를 종이에 적어 주세요') && t.includes('예전에 만든 백업 파일은 예전 암호로 열려요'), '바꾸기: 새 암호를 다시 크게 보여 주고 적게 한다');
  await pick('ok');
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal'); await pick('save');
  const f4 = await waitFile(4);
  ok((await page.locator('#keyPass1').count()) === 0 && !!f4 && !!openPassFile(f4.text, PW2) && !openPassFile(f4.text, PW1), '바꾸기: 다음 백업은 묻지 않고 새 암호로 잠긴다(예전 암호로는 안 열림)');
  await page.waitForSelector('.choice-modal'); await pick('yes');

  // ⑥ 예전 버전에서 암호만 정해 둔 기기(기억 없음) — 한 번만 넣으면 된다
  await page.evaluate(() => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const tx = r.result.transaction('meta', 'readwrite'); tx.objectStore('meta').delete('backupPassKeep'); tx.oncomplete = () => res(true); tx.onerror = () => rej(tx.error); }; }));
  await page.reload(); await page.waitForSelector('.cust-screen, [data-a="pin-key"]');
  if (await page.locator('[data-a="lock-to-pin"]').count()) { await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]'); }
  await A.pin(); await page.waitForFunction(() => !document.querySelector('.pin-screen') && !document.querySelector('.cust-screen'), null, { timeout: 15000 });
  await goGuard();
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal');
  ok(!(await choiceText()).includes('암호 없이 파일 만들기'), '예전 기기: 아직 기억한 암호가 없으면 선택창은 예전 그대로다');
  await pick('save'); await page.waitForSelector('#keyPass1');
  help = (await page.locator('.pass-modal').innerText()).replace(/\s+/g, ' ');
  ok((await page.locator('#keyPass2').count()) === 0 && help.includes('이번 한 번만') && help.includes('다음부터는 묻지 않아요'), '예전 기기: 암호 창(한 번 입력)이 "이번 한 번만 넣으면 다음부터는 묻지 않아요"라고 말한다');
  await page.fill('#keyPass1', 'not-the-pass'); await page.click('[data-a="pass-ok"]');
  await page.waitForFunction(() => /암호가 맞지 않아요/.test((document.querySelector('#keyPassHint') || {}).textContent || ''), null, { timeout: 20000 }).catch(() => {});
  ok((await page.locator('#keyPassHint').innerText()).includes('암호가 맞지 않아요') && files.length === 4 && !(await meta(['backupPassKeep'])).backupPassKeep, '예전 기기: 틀린 암호는 창 안에 사유가 남고, 기억하지도 파일을 만들지도 않는다');
  await page.fill('#keyPass1', PW2); await page.click('[data-a="pass-ok"]');
  const f5 = await waitFile(5);
  ok(!!f5 && !!openPassFile(f5.text, PW2) && (await page.locator('#passWrite').count()) === 0, '예전 기기: 맞는 암호를 한 번 넣으면 파일이 만들어진다(이미 정한 암호라 적어 두기 창은 다시 띄우지 않음)');
  await page.waitForSelector('.choice-modal'); await pick('yes');
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal'); await pick('save');
  const f6 = await waitFile(6);
  ok((await page.locator('#keyPass1').count()) === 0 && !!f6 && !!openPassFile(f6.text, PW2), '예전 기기: 그다음 백업부터는 묻지 않는다');
  await page.waitForSelector('.choice-modal'); await pick('yes');
  ok(A.errors.length === 0 && A.dialogs.length === 0, '기기 A: 페이지 예외·기본 팝업 없음' + (A.errors[0] ? ' — ' + A.errors[0] : '') + (A.dialogs[0] ? ' — ' + A.dialogs[0] : ''));
}

// ═══ 기기 B: 새 태블릿에서 암호 건 파일로 되찾으면 그 암호를 기억한다 ═══
{
  const passFileText = A.files[5].text;
  const B = await newDevice(); const { page, meta, waitFile, pick, goGuard } = B;
  await page.goto(base + "?e2e=1"); await page.waitForSelector('[data-a="setup-welcome-start"]');
  await page.click('[data-a="setup-welcome-start"]'); await __modeReg(page); await page.click('[data-a="setup-manual-toggle"]'); await page.waitForSelector('#setupManualName');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.click('[data-a="welcome-restore"]')]);
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(passFileText, 'utf8') });
  await page.waitForSelector('#keyPass1', { timeout: 10000 });
  await page.fill('#keyPass1', PW2); await page.click('[data-a="pass-ok"]');
  // 되찾기 확인(비교 창 → 결과 창)을 끝까지 따라간다 — 창마다 진한 버튼이 "계속"이다(줄어드는 복원이 아니므로).
  for (let i = 0; i < 6; i++) {
    const got = await page.waitForSelector('.choice-modal, [data-a="pin-key"]', { timeout: 20000 }).then(() => true, () => false);
    if (!got || !(await page.locator('.choice-modal').count())) break;
    await page.locator('.choice-modal .btn-primary').first().click(); await page.waitForTimeout(500);
  }
  await page.waitForSelector('[data-a="pin-key"]', { timeout: 20000 });
  await B.pin(); await page.waitForTimeout(400); await B.pin();
  await page.waitForFunction(() => !document.querySelector('.pin-screen') && !document.querySelector('.cust-screen'), null, { timeout: 20000 });
  await page.waitForTimeout(800);
  if (await page.locator('[data-a="guide-dismiss"]').count()) await page.locator('[data-a="guide-dismiss"]').click();
  // 1.0(I1): 약관 판은 기기 전용 값이라 새 기기에서 되찾으면 약관 동의 창이 한 번 뜬다(정상) — 동의하고 지나간다.
  await agreeTermsIfShown(page, 3000);
  const mb = await meta(['backupPassCheck', 'backupPassKeep', 'shopName']);
  ok(mb.shopName === '암호기억식당' && !!(mb.backupPassCheck && mb.backupPassCheck.hash) && typeof mb.backupPassKeep === 'string' && mb.backupPassKeep.length > 20, '새 기기: 되찾으면 파일을 연 암호가 이 기기의 백업 암호로 기억된다 — ' + JSON.stringify({ shop: mb.shopName, keep: !!mb.backupPassKeep }));
  await goGuard();
  ok((await page.locator('#guardPassNote').count()) === 1, '새 기기: 카드에 "백업 암호는 종이에 적어 보관하세요" 줄이 보인다');
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal'); await pick('save');
  const fb = await waitFile(1);
  ok((await page.locator('#keyPass1').count()) === 0 && !!fb && !!openPassFile(fb.text, PW2), '새 기기: 다음 백업은 암호를 묻지 않고 같은 암호로 잠긴다');
  ok(B.errors.length === 0, '기기 B: 페이지 예외 없음' + (B.errors[0] ? ' — ' + B.errors[0] : ''));
  await B.ctx.close();
}
}
// ═══ 기기 C: 예전 앱에서 약한 암호(날짜 8자리)를 정해 둔 가게 — 넣는 길은 그대로(⑩) ═══
let weakFileText = '';
{
  const C = await newDevice(); const { page, meta, waitFile, pick, goGuard } = C;
  await setupDirect(C);
  const salt = randomBytes(16);
  const v = { v: 1, it: 600000, salt: salt.toString('base64'), hash: pbkdf2Sync(Buffer.from(OLD_WEAK, 'utf8'), salt, 600000, 32, 'sha256').toString('hex') };
  await page.evaluate(vv => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const tx = r.result.transaction('meta', 'readwrite'); tx.objectStore('meta').put({ key: 'backupPassCheck', value: vv }); tx.objectStore('meta').delete('backupPassKeep'); tx.oncomplete = () => res(true); tx.onerror = () => rej(tx.error); }; }), v);
  await page.reload(); await page.waitForSelector('.cust-screen, [data-a="pin-key"]');
  if (await page.locator('[data-a="lock-to-pin"]').count()) { await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]'); }
  await C.pin(); await page.waitForFunction(() => !document.querySelector('.pin-screen') && !document.querySelector('.cust-screen'), null, { timeout: 15000 });
  await goGuard();
  await page.click('[data-a="backup-now"]'); await page.waitForSelector('.choice-modal'); await pick('save'); await page.waitForSelector('#keyPass1');
  await page.fill('#keyPass1', OLD_WEAK); await page.click('[data-a="pass-ok"]');
  const fc = await waitFile(1);
  ok(!!fc && !!openPassFile(fc.text, OLD_WEAK), '⑩ 예전에 정한 약한 암호(날짜)도 그대로 넣으면 백업 파일이 만들어진다(새 규칙은 새로 정할 때만)');
  await page.waitForSelector('.choice-modal'); await pick('yes');
  ok(typeof (await meta(['backupPassKeep'])).backupPassKeep === 'string', '⑩ 그 암호를 기억해 다음부터 묻지 않는다');
  weakFileText = fc ? fc.text : '';
  ok(C.errors.length === 0 && C.dialogs.length === 0, '기기 C: 페이지 예외·기본 팝업 없음' + (C.errors[0] ? ' — ' + C.errors[0] : ''));
  await C.ctx.close();
}
// 새 기기에서 그 파일을 연다 — 약한 예전 암호로도 열린다(bopen은 검사하지 않는다).
async function restoreOnFresh(fileText, pw) {
  const D = await newDevice(); const { page } = D;
  await page.goto(base + "?e2e=1"); await page.waitForSelector('[data-a="setup-welcome-start"]');
  await page.click('[data-a="setup-welcome-start"]'); await __modeReg(page); await page.click('[data-a="setup-manual-toggle"]'); await page.waitForSelector('#setupManualName');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), page.click('[data-a="welcome-restore"]')]);
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(fileText, 'utf8') });
  const first = await page.waitForSelector('#keyPass1, .choice-modal', { timeout: 10000 }).then(() => true, () => false);
  return { D, page, first };
}
{
  const { D, page } = await restoreOnFresh(weakFileText, OLD_WEAK);
  const asked = await page.locator('#keyPass1').count();
  if (asked) { await page.fill('#keyPass1', OLD_WEAK); await page.click('[data-a="pass-ok"]'); }
  for (let i = 0; i < 6; i++) {
    const got = await page.waitForSelector('.choice-modal, [data-a="pin-key"]', { timeout: 20000 }).then(() => true, () => false);
    if (!got || !(await page.locator('.choice-modal').count())) break;
    await page.locator('.choice-modal .btn-primary').first().click(); await page.waitForTimeout(500);
  }
  const reachedPin = await page.waitForSelector('[data-a="pin-key"]', { timeout: 20000 }).then(() => true, () => false);
  ok(asked === 1 && reachedPin && (await page.locator('#keyPassHint').count()) === 0, '⑩ 약한 예전 암호로 만든 파일도 새 기기에서 그 암호로 열린다(되찾기는 거절하지 않음)');
  await D.ctx.close();
}
// ═══ ⑪ 반복 횟수가 터무니없는 파일 — 암호를 묻기 전에 거절, 멈추지 않는다 ═══
for (const it of [50000000, 99999]) {
  const f = JSON.parse(weakFileText); f.kdf.it = it;
  const t0 = Date.now();
  const { D, page } = await restoreOnFresh(JSON.stringify(f), OLD_WEAK);
  const title = await page.locator('.choice-modal #choiceTitle').innerText().catch(() => '');
  const body = (await page.locator('.choice-modal').innerText().catch(() => '')).replace(/\s+/g, ' ');
  ok(title.includes('이 백업 파일은 읽을 수 없어요') && body.includes('다른 백업 파일을 골라 주세요') && (await page.locator('#keyPass1').count()) === 0 && Date.now() - t0 < 15000,
    `⑪ kdf.it=${it} → 암호 창 없이 "이 백업 파일은 읽을 수 없어요"(${Date.now() - t0}ms) — ` + JSON.stringify(title));
  await page.locator('.choice-modal .btn-primary').first().click().catch(() => {}); await page.waitForTimeout(300);
  const left = await page.evaluate(() => new Promise(res => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const q = r.result.transaction('employees').objectStore('employees').count(); q.onsuccess = () => res(q.result); }; r.onerror = () => res(-1); }));
  ok(left === 0 && D.errors.length === 0, `⑪ kdf.it=${it}: 장부에 아무것도 들어오지 않고 페이지 예외 없음`);
  await D.ctx.close();
}
if (A) await A.ctx.close();
await browser.close();
srv.close();
console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);

// MF-1(방식 먼저 고르기, 2026-12-19 시험 구현): 환영 다음이 방식 고르기 화면이면 [공공기관 명단 받기]를 눌러 1/3로(그 화면이 없는 옛 앱은 그대로 1/3).
async function __modeReg(p) { await p.waitForSelector('[data-a="setup-mode-reg"], #setupStoreName', { timeout: 15000 }); if (await p.locator('[data-a="setup-mode-reg"]').count()) await p.locator('[data-a="setup-mode-reg"]').click(); await p.waitForSelector('#setupStoreName', { timeout: 15000 }); }
