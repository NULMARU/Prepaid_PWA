// 담당자 웹 1.0·보안 묶음(2026-12) — 약관 판 재확인 · 바닥글 · 서버 기능 종료 화면·예고 줄 · 열쇠 지문 확인 표시(mine)와
//   '열쇠가 바뀜' 판정(전체 해시·등록 시각·이 브라우저가 확인한 열쇠) · 옛 서버 응답 호환 · 새 오류 코드 문구 · 올리는 파일 크기 상한 ·
//   담당자 양식 CSV가 음식점 앱 [엑셀 명단(CSV) 불러오기] 형식인지(형식 대조까지) · CSP 스크립트 해시.
// 사용: node harness/agency-terms.e2e.mjs [agency-web/index.html]
// 외부 요청은 전부 막는다: 페이지·기관 목록·/api/**는 목으로만 받는다(라이브 중계 서버·app.bapjangbu.com에 가지 않음).
// 판정은 화면에 보이는 글(innerText)·상태(window.__S)로 한다(document.body.textContent를 쓰지 않는다).
import { chromium } from 'playwright';
import fs from 'fs';
import crypto from 'crypto';
import zlib from 'zlib';

const FILE = process.argv[2] || new URL('../agency-web/index.html', import.meta.url);
const RAW = fs.readFileSync(FILE, 'utf8');
const STAGE = JSON.parse(fs.readFileSync(new URL('./service-stage.json', import.meta.url), 'utf8'));
const TV = STAGE.termsVer;
const hook = s => s.replace('const S={', 'const S=window.__S={')
  .replace('function validateAndRenderCsv(){', 'window.__v=()=>validateAndRenderCsv();window.__sv=n=>setView(n);function validateAndRenderCsv(){');
const SRC = hook(RAW);
const withEnd = (notice, end) => SRC.replace(/const SERVER_END=\{notice:'[^']*',end:'[^']*'\};/, `const SERVER_END={notice:'${notice}',end:'${end}'};`);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const block = async (name, fn) => { try { await fn(); } catch (e) { fail++; console.log('FAIL', name, '(예외)', String(e.message).split('\n')[0]); } };

// 열쇠 두 벌(진짜 가게 · 다른 열쇠)
const mkKey = () => { const k = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }); const der = k.publicKey.export({ type: 'spki', format: 'der' }); return { spki: der.toString('base64'), kh: crypto.createHash('sha256').update(der).digest('hex') }; };
const K1 = mkKey(), K2 = mkKey();
const fpOf = kh => kh.slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1-');
const FP1 = fpOf(K1.kh);
// 같은 8글자에 다른 열쇠(실제 맞추기는 하지 않고, 서버 기록의 전체 해시만 뒷부분을 바꿔 흉내 낸다)
const KH_SAMEFP = K1.kh.slice(0, 63) + (K1.kh[63] === '0' ? '1' : '0');

const INDEX = { regions: [{ name: '서울특별시', agencies: [{ id: 'seoul', name: '서울특별시청' }, { id: 'gwangjin', name: '광진구청' }] }] };
const RID = '9999999-101-2099-00001'; // 형식만 맞는 가상 번호
const EMAIL = 'a@gwangjin.go.kr';
const DAY = 86400000;

const b = await chromium.launch();
let dialogs = 0;
// m: 목 서버 동작 — m[path] = (url, req) => {status, json} | null. m.calls에 부른 길을 모은다.
// o.init: 'fresh'(아무것도 없음) | 'agreed'(이 판에 동의 + 인증 + 기관·부서) | 함수(직접)
async function mkPage(m, o = {}) {
  const ctx = await b.newContext({ acceptDownloads: true }); const p = await ctx.newPage();
  p.on('dialog', d => { dialogs++; d.dismiss(); });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.errs = errs;
  const init = o.init || 'agreed';
  if (init !== 'fresh') {
    await p.addInitScript(([tv, email, kind, extra]) => {
      try {
        if (kind === 'agreed') localStorage.setItem('bapjangbu_terms_agreed', tv);
        localStorage.setItem('agency-token', JSON.stringify({ token: 'TOK', email, at: Date.now() }));
        localStorage.setItem('agency-selection', JSON.stringify({ sido: '서울특별시', id: 'gwangjin' }));
        localStorage.setItem('agency-department', '총무과');
        Object.entries(extra || {}).forEach(([k, v]) => localStorage.setItem(k, v));
      } catch (e) {}
    }, [TV, EMAIL, typeof init === 'string' ? init : 'agreed', o.ls || null]);
  }
  m.calls = [];
  await ctx.route('**/*', async r => {
    const req = r.request(), u = req.url();
    if (u === 'https://t.test/') return r.fulfill({ contentType: 'text/html', body: o.src || SRC, headers: o.headers || {} });
    if (u.endsWith('/agency-index.json')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify(INDEX) });
    if (u.includes('/storeidx/')) return r.fulfill({ status: 404, body: '' });
    const key = (u.match(/\/api\/[a-z\-\/]+/) || [''])[0];
    if (!key) return r.fulfill({ status: 404, body: '' });
    m.calls.push({ key, u, method: req.method(), body: req.postData() });
    if (m[key]) { const res = m[key](u, req); if (res) return r.fulfill({ status: res.status || 200, contentType: 'application/json', body: JSON.stringify(res.json == null ? {} : res.json) }); }
    if (key === '/api/registered-list') return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ restaurants: [{ restaurant_id: RID, restaurant_name: '진짜식당', district: '광진구', registered_at: Date.now() - 400 * DAY, verified: 1 }] }) });
    if (key === '/api/agency/keychecks') return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ keychecks: [] }) });
    if (key === '/api/public-key') return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ restaurant_id: RID, public_key: (m.pub || K1).spki, contact: null }) });
    if (key === '/api/agency/keycheck') return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, fingerprint: FP1 }) });
    if (key === '/api/submit') return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ summary_id: 's1' }) });
    if (key === '/api/agency/logout') return r.fulfill({ contentType: 'application/json', body: '{"ok":true}' });
    return r.fulfill({ status: 404, body: '' });
  });
  await p.goto('https://t.test/');
  await p.waitForTimeout(o.wait == null ? 500 : o.wait);
  return p;
}
const text = (p, sel) => p.$eval(sel, e => e.innerText).catch(() => '');
const shown = (p, sel) => p.$eval(sel, e => !e.classList.contains('hide') && !e.closest('.hide') && e.offsetParent !== null).catch(() => false);
const fontPx = (p, sel) => p.$eval(sel, e => parseFloat(getComputedStyle(e).fontSize)).catch(() => 0);
// 관할 목록의 가게를 체크해 2-1단계(열쇠 지문 확인)를 연다
async function pickStore(p) {
  await p.waitForSelector('#jurisList input[data-a="chk"]', { timeout: 4000 }).catch(() => {});
  await p.evaluate(() => { const c = document.querySelector('#jurisList input[data-a="chk"]'); if (c) { c.checked = true; c.dispatchEvent(new Event('change')); } });
  await p.waitForTimeout(700);
}
// 지금 단계: 열쇠 지문 확인이 끝나지 않았으면 2단계에 머문다(computeStep — 보내기 막힘), 끝났으면 3단계(명단 만들기)로.
const curStep = p => p.evaluate(() => { const c = document.querySelector('#stepper li.cur'); return c ? Number(c.getAttribute('data-n')) : 0; });

// ════ T1 약관 판 재확인 ════
await block('T1', async () => {
  // T1-1 처음 온 브라우저: '이용약관 동의' · 요약 세 줄 · 체크 문구 · 링크 · 회색 막힌 버튼 없음 · 체크 없이 누르면 창 안에 이유
  await block('sub', async () => {
    const m = {}; const p = await mkPage(m, { init: 'fresh' });
    const title = await text(p, '#termsTitle');
    const sum = await p.$$eval('#termsSummary li', ls => ls.map(l => l.innerText.replace(/\s+/g, ' ').trim())).catch(() => []);
    ok(title === '이용약관 동의', 'T1-1 처음 온 브라우저 제목 ' + JSON.stringify(title));
    ok(sum.length === 3 && sum[0] === '① 명단을 잠가서 음식점 기기로 전하기만 해요. 직원 본인 동의와 명단의 정확성은 보내는 기관의 책임이에요.'
      && sum[1] === '② 선금은 기관이 가게에 직접 보내요. 운영자는 돈을 받거나 정산하지 않아요.'
      && sum[2] === '③ 암호화된 서버 기능(명단 보내기)은 사정에 따라 멈출 수 있어요. 그때는 엑셀(CSV) 명단을 가게에 직접 전해 주세요.', 'T1-2 요약 세 줄 ' + JSON.stringify(sum));
    const gate = await text(p, '#modalRoot .modal');
    ok(/\[필수\] 위 내용과 이용약관에 동의합니다/.test(gate) && /개인정보처리방침/.test(gate) && !/직접 전달/.test(gate) && !/시범 운영/.test(gate), 'T1-3 체크 문구·방침 확인 줄·"직접 전달" 없음·"시범 운영" 없음 ' + gate.slice(0, 200));
    const links = await p.$$eval('#modalRoot a', as => as.map(a => a.getAttribute('href')));
    ok(links.some(h => /\/docs\/terms\.html$/.test(h)) && links.some(h => /\/docs\/privacy\.html$/.test(h)), 'T1-4 약관·방침 링크 ' + JSON.stringify(links));
    ok(!(await p.$eval('#termsOk', e => e.disabled)), 'T1-5 [동의하고 시작]은 회색으로 막지 않는다');
    ok((await fontPx(p, '#termsSummary li')) >= 15 && (await fontPx(p, '.terms-check')) >= 15, 'T1-6 요약·체크 글씨 15px 이상');
    await p.click('#termsOk');
    ok(await shown(p, '#termsNeed') && !!(await p.$('#modalRoot .modal')) && (await p.evaluate(() => localStorage.getItem('bapjangbu_terms_agreed'))) === null, 'T1-7 체크 없이 누르면 창 안에 이유, 저장 없음');
    ok((await fontPx(p, '#termsNeed')) >= 15, 'T1-8 이유 줄 15px 이상');
    await p.check('#termsAgree'); await p.click('#termsOk'); await p.waitForTimeout(100);
    ok(!(await p.$('#modalRoot .modal')) && (await p.evaluate(() => localStorage.getItem('bapjangbu_terms_agreed'))) === TV, 'T1-9 동의하면 판 번호를 남긴다 ' + (await p.evaluate(() => localStorage.getItem('bapjangbu_terms_agreed'))));
    await p.reload(); await p.waitForTimeout(300);
    ok(!(await p.$('#modalRoot .modal')), 'T1-10 같은 판이면 다시 묻지 않는다');
    await p.context().close();
  });
  // T1-11 예전(1.0 전) 값 = 동의 시각 숫자 → '이용약관이 바뀌었어요' 한 번 + 인증(90일)·단가·부서는 그대로
  await block('sub', async () => {
    const m = {}; const p = await mkPage(m, { init: 'old', ls: { bapjangbu_terms_agreed: String(Date.now() - 30 * DAY), 'agency-unit-price': '8000' } });
    const title = await text(p, '#termsTitle');
    const gate = await text(p, '#modalRoot .modal');
    const changedLink = await p.$$eval('#modalRoot a', as => as.map(a => a.getAttribute('href')).filter(h => /changes/.test(h || '')));
    ok(title === '이용약관이 바뀌었어요' && new RegExp('판 ' + TV).test(gate) && changedLink.length === 0, 'T1-11 예전 동의는 한 번 다시 묻는다(제목·판 — 바뀐 점 링크는 없다, 2026-12-17) ' + JSON.stringify({ title, changedLink }));
    const authedBefore = await p.evaluate(() => window.__S.authed);
    await p.check('#termsAgree'); await p.click('#termsOk'); await p.waitForTimeout(300);
    const st = await p.evaluate(() => ({ authed: window.__S.authed, tok: localStorage.getItem('agency-token'), unit: localStorage.getItem('agency-unit-price'), dept: localStorage.getItem('agency-department'), v: localStorage.getItem('bapjangbu_terms_agreed') }));
    ok(!authedBefore && st.authed && /TOK/.test(st.tok || '') && st.unit === '8000' && st.dept === '총무과' && st.v === TV, 'T1-12 동의 뒤 저장된 인증(90일)을 이어 쓰고 다른 저장 값은 그대로 ' + JSON.stringify(st));
    await p.context().close();
  });
  // T1-13 다른 판('2026-07')에 동의했던 브라우저도 한 번 다시
  await block('sub', async () => {
    const m = {}; const p = await mkPage(m, { init: 'old', ls: { bapjangbu_terms_agreed: '2026-07' } });
    ok((await text(p, '#termsTitle')) === '이용약관이 바뀌었어요', 'T1-13 다른 판 → 다시 묻는다');
    await p.context().close();
  });
});

// ════ T2 바닥글 · 전송 동의 창의 판 표기 ════
await block('T2', async () => {
  const m = {}; const p = await mkPage(m);
  const stage = await text(p, '#footStage'), stop = await text(p, '#footStop'), foot = await text(p, 'footer');
  ok(stage === '개인이 무료로 운영하는 서비스입니다(시범 운영 중).', 'T2-1 바닥글 맨 앞 줄 ' + JSON.stringify(stage));
  ok(stop === '명단 보내기는 서버를 거쳐요. 서버 기능이 멈추면 음식점에 엑셀(CSV) 명단을 직접 전해 주세요(음식점 앱의 [손님 등록] > [엑셀 명단(CSV) 불러오기]).', 'T2-2 서버가 멈출 때 한 줄 ' + JSON.stringify(stop));
  ok(!/제\d+조/.test(foot) && !/널마루/.test(foot) && /밥장부 운영자/.test(foot), 'T2-3 조 번호·옛 운영자 표기 없음, "밥장부 운영자" ' + foot.slice(-120));
  ok(!/직접 전달/.test(foot), 'T2-4 바닥글에 "직접 전달" 대안 없음');
  ok((await fontPx(p, '#footStage')) >= 15 && (await fontPx(p, '#footStop')) >= 15, 'T2-5 바닥글 두 줄 15px 이상');
  // "시범 운영"은 바닥글에만(화면에 보이는 글 기준)
  const outside = await p.evaluate(() => { const f = document.querySelector('footer'); const all = document.body.innerText; return all.replace(f.innerText, ''); });
  ok(!/시범 운영/.test(outside), 'T2-6 "시범 운영"은 바닥글 밖에 없음');
  // 전송 동의 창: 판 표기 · 직접 전달 설명
  await p.evaluate(([rid, fp, kh]) => {
    const S = window.__S; S.restaurants = [{ name: '진짜식당', restaurant_id: rid }];
    S.fps = new Map([[rid, fp]]); S.khs = new Map([[rid, kh]]); S.keychecks = new Map([[rid, { fingerprint: fp, key_hash: kh, mine: true, checked_at: 1 }]]);
    document.getElementById('csvCard').classList.remove('hide'); window.__v(); window.__sv(3);
  }, [RID, FP1, K1.kh]);
  await p.setInputFiles('#csv', { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿음식점명,소속기관,부서명,직원명,급량개수,선금금액\n진짜식당,광진구청,총무과,홍길동,,9000\n') });
  await p.waitForTimeout(300);
  await p.click('.mode-card[data-mode="direct"]'); await p.click('#submitBtn'); await p.waitForTimeout(100);
  const cons = await text(p, '#consentBody');
  ok(cons.includes('이용약관(판 ' + TV + ')') && !/시행 2026-07-06/.test(cons), 'T2-7 전송 동의 창: 이용약관(판 ' + TV + ') ' + cons.slice(-160));
  ok(/명단은 서버를 거치지 않아요\(음식점 열쇠만 서버에서 받아요\)/.test(cons), 'T2-8 직접 전달 설명: 열쇠는 서버에서 받는다 ' + cons.slice(0, 400));
  await p.context().close();
});

// ════ T3 서버 기능 종료(410 service_ended) · 종료일 상수 · 예고 줄 ════
const ENDED = on => `밥장부의 명단 보내기 기능이 ${on}에 끝났어요. 명단은 음식점에 엑셀(CSV) 파일로 직접 전해 주세요 — 음식점 앱의 [손님 등록] > [엑셀 명단(CSV) 불러오기]로 올릴 수 있어요.`;
await block('T3', async () => {
  // T3-1 서버가 410 + service_ended → 종료 카드, 단계 화면 숨김, 그 뒤로 서버를 부르지 않음
  await block('sub', async () => {
    const m = { '/api/registered-list': () => ({ status: 410, json: { error: 'service_ended', ended_at: '2027-03-31' } }) };
    const p = await mkPage(m, { wait: 800 });
    const card = await text(p, '#endedCard');
    ok(await shown(p, '#endedCard') && card.includes(ENDED('2027년 3월 31일')), 'T3-1 410 service_ended → 종료 안내 ' + JSON.stringify(card));
    ok(!(await shown(p, '#stepper')) && !(await shown(p, '#view-1')) && !(await shown(p, '#view-2')) && !(await shown(p, '#view-3')), 'T3-2 단계 화면 숨김');
    ok((await fontPx(p, '#endedCard p')) >= 15, 'T3-3 종료 안내 글씨 15px 이상');
    const n0 = m.calls.length;
    await p.evaluate(() => document.getElementById('logoutBtn').click()); await p.waitForTimeout(200);
    ok(m.calls.length === n0 && !(await shown(p, '#view-1')), 'T3-4 종료 뒤에는 서버를 부르지 않고(로그아웃 포함) 단계 화면도 다시 열리지 않음 ' + JSON.stringify(m.calls.slice(n0).map(c => c.key)));
    await p.context().close();
  });
  // T3-5 410이라도 본문이 다르면 일반 오류(종료 아님)
  await block('sub', async () => {
    const m = { '/api/registered-list': () => ({ status: 410, json: { error: 'gone' } }) };
    const p = await mkPage(m, { wait: 800 });
    ok(!(await shown(p, '#endedCard')) && /불러오지 못했어요/.test(await text(p, '#jurisList')), 'T3-5 410 + 다른 본문 → 종료 아님 ' + (await text(p, '#jurisList')));
    await p.context().close();
  });
  // T3-6 날짜가 없거나 이상한 ended_at → 날짜 없이 안내
  await block('sub', async () => {
    const m = { '/api/agency/keychecks': () => ({ status: 410, json: { error: 'service_ended', ended_at: 'x' } }) };
    const p = await mkPage(m, { wait: 800 });
    ok((await text(p, '#endedCard')).includes('밥장부의 명단 보내기 기능이 끝났어요. 명단은 음식점에'), 'T3-6 이상한 날짜 → 날짜 없이 ' + (await text(p, '#endedCard')));
    await p.context().close();
  });
  // T3-6b 종료판이 ended_at을 아예 빼고 주는 경우({"error":"service_ended"}만) → 날짜 없는 자연스러운 문장
  await block('sub', async () => {
    const m = { '/api/registered-list': () => ({ status: 410, json: { error: 'service_ended' } }) };
    const p = await mkPage(m, { wait: 800 });
    const t = await text(p, '#endedCard p');
    ok(await shown(p, '#endedCard') && t === '밥장부의 명단 보내기 기능이 끝났어요. 명단은 음식점에 엑셀(CSV) 파일로 직접 전해 주세요 — 음식점 앱의 [손님 등록] > [엑셀 명단(CSV) 불러오기]로 올릴 수 있어요.' && !/undefined|null|에 끝났어요/.test(t), 'T3-6b ended_at 없음 → 날짜 없는 문장 ' + JSON.stringify(t));
    await p.context().close();
  });
  // T3-7 화면 상수 종료일이 지났으면 서버를 한 번도 부르지 않고 종료 안내(약관 창도 띄우지 않음)
  await block('sub', async () => {
    const m = {}; const p = await mkPage(m, { src: withEnd('2020-01-01', '2020-02-01'), init: 'old', ls: { bapjangbu_terms_agreed: '1' } });
    ok(await shown(p, '#endedCard') && (await text(p, '#endedCard')).includes(ENDED('2020년 2월 1일')) && m.calls.length === 0 && !(await p.$('#modalRoot .modal')), 'T3-7 종료일 상수 → 서버 호출 0 ' + JSON.stringify(m.calls.map(c => c.key)));
    await p.context().close();
  });
  // T3-8 예고 기간: 단계 표시 위에 한 줄(15px 이상), 종료 카드 없음 · 예고 전·값 없음 → 줄 없음
  await block('sub', async () => {
    const m = {}; const p = await mkPage(m, { src: withEnd('2020-01-01', '2099-12-31') });
    ok(await shown(p, '#endNotice') && (await text(p, '#endNotice')) === '12월 31일부터 명단 보내기 기능이 멈춰요.' && !(await shown(p, '#endedCard')) && await shown(p, '#stepper'), 'T3-8 예고 줄 ' + (await text(p, '#endNotice')));
    ok((await fontPx(p, '#endNotice')) >= 15, 'T3-9 예고 줄 15px 이상');
    await p.context().close();
    const q = await mkPage({}, { src: withEnd('2099-01-01', '2099-12-31') });
    const r = await mkPage({});
    ok(!(await shown(q, '#endNotice')) && !(await shown(r, '#endNotice')), 'T3-10 예고 전·값 없음 → 줄 없음');
    await q.context().close(); await r.context().close();
  });
  // T3-11 보내는 도중 410 service_ended → 종료 안내, 다시 시도하지 않음
  await block('sub', async () => {
    const m = { '/api/submit': () => ({ status: 410, json: { error: 'service_ended', ended_at: '2027-03-31' } }) };
    const p = await mkPage(m);
    await p.evaluate(([rid, fp, kh]) => { const S = window.__S; S.restaurants = [{ name: '진짜식당', restaurant_id: rid }]; S.fps = new Map([[rid, fp]]); S.khs = new Map([[rid, kh]]); S.keychecks = new Map([[rid, { fingerprint: fp, key_hash: kh, mine: true, checked_at: 1 }]]); document.getElementById('csvCard').classList.remove('hide'); window.__v(); window.__sv(3); }, [RID, FP1, K1.kh]);
    await p.setInputFiles('#csv', { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿음식점명,소속기관,부서명,직원명,급량개수,선금금액\n진짜식당,광진구청,총무과,홍길동,,9000\n') });
    await p.waitForTimeout(300);
    await p.click('.mode-card[data-mode="relay"]'); await p.click('#submitBtn'); await p.check('#agree'); await p.click('#okC'); await p.waitForTimeout(1200);
    ok(await shown(p, '#endedCard') && m.calls.filter(c => c.key === '/api/submit').length === 1, 'T3-11 보내는 중 410 → 종료 안내·재시도 없음 ' + m.calls.filter(c => c.key === '/api/submit').length);
    await p.context().close();
  });
});

// ════ T4 열쇠 지문 확인 표시(mine) · 열쇠 바뀜 판정 · 이 브라우저의 기억 · 옛 서버 호환 ════
const kc = (row) => ({ '/api/agency/keychecks': () => ({ json: { keychecks: [Object.assign({ restaurant_id: RID, fingerprint: FP1, checked_at: Date.now() - 10 * DAY }, row)] } }) });
const status = p => p.evaluate(() => { const S = window.__S; return { pend: S.restaurants.length ? (document.querySelectorAll('#keycheckList .kc-card').length) : -1, ok: (document.getElementById('keycheckList').innerText.match(/✅ 확인 완료/g) || []).length, danger: document.querySelectorAll('#keycheckList .kc-danger').length, other: document.querySelectorAll('#keycheckList .kc-other').length }; });
await block('T4', async () => {
  // T4-1 내가 확인한 줄(mine:true, 같은 전체 해시) → ✅ 확인 완료
  await block('sub', async () => {
    const m = kc({ mine: true, key_hash: K1.kh, confirmed_at: Date.now() - 10 * DAY, registered_at: Date.now() - 400 * DAY }); const p = await mkPage(m); await pickStore(p);
    const s = await status(p);
    ok(s.ok === 1 && s.danger === 0 && s.other === 0 && (await curStep(p)) === 3, 'T4-1 mine:true → 확인 완료(다음 단계로) ' + JSON.stringify(s));
    await p.context().close();
  });
  // T4-2 다른 담당자의 줄(mine:false) → "다른 담당자가 확인했어요 — 이 PC에서도 한 번 확인해 주세요", 보내기 막힘 → 체크하면 내 줄로 저장
  await block('sub', async () => {
    const m = kc({ mine: false, key_hash: K1.kh, confirmed_at: Date.now() - 10 * DAY, registered_at: Date.now() - 400 * DAY }); const p = await mkPage(m); await pickStore(p);
    const s = await status(p), t = await text(p, '#keycheckList');
    ok(s.other === 1 && s.ok === 0 && (await curStep(p)) === 2 && t.includes('다른 담당자가 확인했어요 — 이 PC에서도 한 번 확인해 주세요'), 'T4-2 mine:false → 다른 담당자 표시 ' + JSON.stringify(s) + ' ' + t.slice(0, 120));
    ok((await fontPx(p, '.kc-other-note')) >= 15, 'T4-3 안내 글씨 15px 이상');
    await p.evaluate(() => { const c = document.querySelector('#keycheckList input[data-a="kc"]'); c.checked = true; c.dispatchEvent(new Event('change')); }); await p.waitForTimeout(300);
    const post = m.calls.filter(c => c.key === '/api/agency/keycheck').map(c => JSON.parse(c.body || '{}'));
    const seen = await p.evaluate(() => localStorage.getItem('agency-keyseen-v1'));
    ok(post.length === 1 && !post[0].confirm_change && (await status(p)).ok === 1, 'T4-4 체크하면 내 확인으로 저장(confirm_change 없이) ' + JSON.stringify(post));
    ok(!!seen && JSON.parse(seen)[RID] && JSON.parse(seen)[RID].h === K1.kh && Object.keys(JSON.parse(seen)[RID]).sort().join() === 'at,h' && !/@/.test(seen), 'T4-5 이 브라우저가 확인한 열쇠 해시를 기억(가게 번호와 해시뿐) ' + seen);
    await p.context().close();
  });
  // T4-6 옛 서버 응답(mine·key_hash·confirmed_at 없음) → 지금처럼 지문 8글자로: 같으면 확인 완료, 다르면 빨간 카드
  await block('sub', async () => {
    const p = await mkPage(kc({})); await pickStore(p);
    const s = await status(p);
    const q = await mkPage(kc({ fingerprint: 'ABCD-EF12' })); await pickStore(q);
    const s2 = await status(q);
    ok(s.ok === 1 && s.other === 0 && s2.danger === 1, 'T4-6 옛 서버 응답 호환 ' + JSON.stringify({ s, s2 }));
    await p.context().close(); await q.context().close();
  });
  // T4-7 8글자는 같고 전체 해시가 다르다(같은 글자의 다른 열쇠) → 빨간 카드 + "글자가 같아 보여도" 안내
  await block('sub', async () => {
    const p = await mkPage(kc({ mine: true, key_hash: KH_SAMEFP, confirmed_at: Date.now() - 10 * DAY, registered_at: Date.now() - 400 * DAY })); await pickStore(p);
    const s = await status(p), t = await text(p, '#keycheckList');
    ok(s.danger === 1 && s.ok === 0 && /지문 글자가 같아 보여도/.test(t), 'T4-7 전체 해시가 다르면 바뀜 ' + JSON.stringify(s) + ' ' + t.slice(0, 160));
    await p.context().close();
  });
  // T4-8 확인한 뒤 가게가 열쇠를 새로 등록(registered_at > confirmed_at) → 바뀜 / 그 전 등록 → 그대로
  await block('sub', async () => {
    const p = await mkPage(kc({ mine: true, key_hash: K1.kh, confirmed_at: Date.now() - 10 * DAY, registered_at: Date.now() - 2 * DAY })); await pickStore(p);
    const q = await mkPage(kc({ mine: true, key_hash: K1.kh, confirmed_at: Date.now() - 2 * DAY, registered_at: Date.now() - 10 * DAY })); await pickStore(q);
    const s = await status(p), s2 = await status(q);
    ok(s.danger === 1 && s2.ok === 1 && s2.danger === 0, 'T4-8 등록 시각 판정 ' + JSON.stringify({ s, s2 }));
    // key_changed_at을 주는 서버(등록 시각 대신)도 같은 뜻으로
    const r = await mkPage(kc({ mine: true, key_hash: K1.kh, confirmed_at: Date.now() - 10 * DAY, registered_at: Date.now() - 400 * DAY, key_changed_at: Date.now() - DAY })); await pickStore(r);
    ok((await status(r)).danger === 1, 'T4-9 key_changed_at도 같은 뜻');
    await p.context().close(); await q.context().close(); await r.context().close();
  });
  // T4-10 서버는 '확인됨'이라고 하지만 이 브라우저가 전에 확인한 열쇠와 다르다 → 빨간 카드, 보내기 막힘
  await block('sub', async () => {
    const ls = { 'agency-keyseen-v1': JSON.stringify({ [RID]: { h: K2.kh, at: Date.now() - 5 * DAY } }) };
    const p = await mkPage(kc({ mine: true, key_hash: K1.kh, confirmed_at: Date.now() - DAY }), { ls }); await pickStore(p);
    const s = await status(p), t = await text(p, '#keycheckList');
    ok(s.danger === 1 && s.ok === 0 && (await curStep(p)) === 2 && t.includes(fpOf(K2.kh)), 'T4-10 이 브라우저가 기억한 열쇠와 다르면 바뀜(예전 지문 표시) ' + JSON.stringify(s) + ' ' + t.slice(0, 160));
    await p.context().close();
  });
  // T4-11 확인 기록 조회가 404 → 확인 절차를 건너뛰지 않는다(다시 시도 카드, 보내지 않음)
  await block('sub', async () => {
    const m = { '/api/agency/keychecks': () => ({ status: 404, json: {} }) }; const p = await mkPage(m); await pickStore(p);
    const t = await text(p, '#keycheckList');
    ok(await shown(p, '#keycheckCard') && (await curStep(p)) === 2 && /확인 기록을 불러오지 못했어요/.test(t) && !!(await p.$('#keycheckList [data-a="kc-reload"]')), 'T4-11 404는 실패로(확인 생략 없음) ' + t.slice(0, 100));
    await p.context().close();
  });
  // T4-12 보내는 순간에 받은 열쇠의 전체 해시로 다시 맞춘다 — 확인 뒤 다른 열쇠로 바뀌었으면 보내지 않음
  await block('sub', async () => {
    const m = kc({ mine: true, key_hash: K1.kh, confirmed_at: Date.now() - DAY }); const p = await mkPage(m); await pickStore(p);
    m.pub = K2; // 그 사이 가게 열쇠가 바뀜
    await p.evaluate(() => { document.getElementById('csvCard').classList.remove('hide'); window.__v(); window.__sv(3); });
    await p.setInputFiles('#csv', { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿음식점명,소속기관,부서명,직원명,급량개수,선금금액\n진짜식당,광진구청,총무과,홍길동,,9000\n') });
    await p.waitForTimeout(300);
    await p.click('.mode-card[data-mode="relay"]').catch(() => {}); await p.click('#submitBtn').catch(() => {}); await p.check('#agree').catch(() => {}); await p.click('#okC').catch(() => {}); await p.waitForTimeout(1500);
    ok(m.calls.filter(c => c.key === '/api/submit').length === 0 && /열쇠 지문이 확인한 값과 달라요/.test(await text(p, '#sendResult')), 'T4-12 보낼 때 열쇠가 바뀌었으면 보내지 않음 ' + (await text(p, '#sendResult')).slice(0, 120));
    await p.context().close();
  });
});

// ════ T5 새 오류 코드 문구 ════
await block('T5', async () => {
  const sendWith = async (submitRes) => {
    const m = { '/api/submit': () => submitRes }; const p = await mkPage(m);
    await p.evaluate(([rid, fp, kh]) => { const S = window.__S; S.restaurants = [{ name: '진짜식당', restaurant_id: rid }]; S.fps = new Map([[rid, fp]]); S.khs = new Map([[rid, kh]]); S.keychecks = new Map([[rid, { fingerprint: fp, key_hash: kh, mine: true, checked_at: 1 }]]); document.getElementById('csvCard').classList.remove('hide'); window.__v(); window.__sv(3); }, [RID, FP1, K1.kh]);
    await p.setInputFiles('#csv', { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿음식점명,소속기관,부서명,직원명,급량개수,선금금액\n진짜식당,광진구청,총무과,홍길동,,9000\n') });
    await p.waitForTimeout(300);
    await p.click('.mode-card[data-mode="relay"]'); await p.click('#submitBtn'); await p.check('#agree'); await p.click('#okC'); await p.waitForTimeout(1500);
    const r = { text: await text(p, '#sendResult'), n: m.calls.filter(c => c.key === '/api/submit').length };
    await p.context().close(); return r;
  };
  let r = await sendWith({ status: 400, json: { error: 'pii_in_field' } });
  ok(/전화번호나 이메일처럼 보이는 글자가 있어/.test(r.text) && !/pii_in_field/.test(r.text), 'T5-1 pii_in_field ' + r.text.slice(0, 160));
  r = await sendWith({ status: 429, json: { error: 'submit_daily_limit' } });
  ok(/오늘 이 인증으로 보낼 수 있는 명단 수를 넘었어요/.test(r.text) && r.n === 1, 'T5-2 submit_daily_limit — 다시 시도하지 않음 ' + JSON.stringify(r).slice(0, 200));
  // 받지 않은 명단 상한(429 too_many_pending)의 scope 세 가지 + scope 없는 옛 서버 — 다시 시도하지 않고, 할 일을 scope별로 말한다
  const pend = async (json) => sendWith({ status: 429, json: Object.assign({ error: 'too_many_pending' }, json) });
  r = await pend({ max: 10, scope: 'sender' });
  ok(r.n === 1 && r.text.includes('이 음식점에 보내신 명단 중 아직 받지 않은 것이 10건이에요. 음식점에 전화해 앱에서 먼저 받아 달라고 하신 뒤 다시 보내 주세요.') && !/too_many_pending|scope/.test(r.text), 'T5-7 scope sender ' + JSON.stringify(r).slice(0, 260));
  r = await pend({ max: 30, scope: 'domain' });
  ok(r.n === 1 && r.text.includes('우리 기관에서 이 음식점에 보낸 명단 중 아직 받지 않은 것이 30건이라 더 보낼 수 없어요.') && /음식점이 앱에서 받아야 풀려요/.test(r.text), 'T5-8 scope domain ' + r.text.slice(0, 260));
  r = await pend({ max: 60, scope: 'store' });
  ok(r.n === 1 && r.text.includes('이 음식점에 아직 받지 않은 명단이 많아 더 보낼 수 없어요.') && /음식점이 앱에서 받아야 풀려요/.test(r.text) && !/60건/.test(r.text), 'T5-9 scope store ' + r.text.slice(0, 260));
  r = await pend({});
  ok(r.n === 1 && r.text.includes('이 음식점에 아직 받지 않은 명단이 많이 쌓여 있어 더 보낼 수 없어요.'), 'T5-10 scope·max 없는 옛 서버 ' + r.text.slice(0, 200));
  ok(/실패한 1건 다시 보내기/.test(r.text), 'T5-11 [다시 보내기] 버튼은 그대로 ' + r.text.slice(-120));
  r = await sendWith({ status: 400, json: { error: 'invalid_restaurant_id' } });
  ok(/등록번호가 올바르지 않아/.test(r.text), 'T5-3 invalid_restaurant_id ' + r.text.slice(0, 160));
  // 확인 기록 쓰기의 pii_in_field(기관·부서 칸)
  await block('sub', async () => {
    const m = { '/api/agency/keycheck': () => ({ status: 400, json: { error: 'pii_in_field' } }) }; const p = await mkPage(m); await pickStore(p);
    await p.evaluate(() => { const c = document.querySelector('#keycheckList input[data-a="kc"]'); if (c) { c.checked = true; c.dispatchEvent(new Event('change')); } }); await p.waitForTimeout(300);
    ok(/전화번호나 이메일처럼 보이는 글자/.test(await text(p, '#keycheckList')), 'T5-4 확인 기록의 pii_in_field 문구');
    await p.context().close();
  });
  // 이메일당 하루 상한(같은 rate_limited·scope:email, 기다릴 시간 1시간 넘음)
  await block('sub', async () => {
    const m = { '/api/agency/request-otp': () => ({ status: 429, json: { error: 'rate_limited', scope: 'email', retry_after_s: 50000 } }) };
    const p = await mkPage(m, { init: 'fresh' }); await p.check('#termsAgree'); await p.click('#termsOk');
    await p.fill('#email', EMAIL); await p.click('#authBtn'); await p.waitForTimeout(300);
    ok(/오늘은 더 보낼 수 없어요/.test(await text(p, '#authMsg')), 'T5-5 이메일 하루 상한 문구 ' + (await text(p, '#authMsg')));
    await p.context().close();
  });
  // 서버에 닿지 못함: 와이파이만 탓하지 않는 문구
  await block('sub', async () => {
    const m = {}; const p = await mkPage(m, { wait: 100 });
    await p.route('**/api/registered-list**', r => r.abort('failed'));
    await p.evaluate(() => { const S = window.__S; }); await p.reload(); await p.waitForTimeout(800);
    ok((await text(p, '#jurisList')).includes('서버에 연결하지 못했어요. 인터넷 연결을 확인하고, 연결돼 있는데도 계속되면 잠시 뒤 다시 해 주세요.'), 'T5-6 끊김 문구 ' + (await text(p, '#jurisList')));
    await p.context().close();
  });
});

// ════ T6 올리는 파일 크기 상한(1MB · 풀린 20MB) ════
// 최소 zip(.xlsx 모양): 항목마다 지역 머리 + 압축 자료, 끝에 중앙 목록·끝 표시
function zip(entries) {
  const loc = [], cen = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), data = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(e.deflate ? 8 : 0, 8);
    h.writeUInt32LE(0, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(e.data.length, 22); h.writeUInt16LE(name.length, 26);
    loc.push(h, name, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(e.deflate ? 8 : 0, 10);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(e.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    cen.push(c, name); off += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(cen), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...loc, cd, end]);
}
await block('T6', async () => {
  const p = await mkPage({});
  await p.evaluate(() => { document.getElementById('csvCard').classList.remove('hide'); window.__v(); window.__sv(3); });
  // 1MB 넘는 파일
  await p.setInputFiles('#csv', { name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.alloc(1024 * 1024 + 10, 0x41) });
  await p.waitForTimeout(300);
  ok((await text(p, '#csvResult')).includes('파일이 너무 커요(1MB까지 올릴 수 있어요)'), 'T6-1 1MB 넘는 파일 ' + (await text(p, '#csvResult')).slice(0, 120));
  // 풀면 커지는 엑셀(25MB 시트가 수십 KB로 압축)
  const sheet = Buffer.concat([Buffer.from('<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'), Buffer.alloc(25 * 1024 * 1024, 0x20), Buffer.from('</sheetData></worksheet>')]);
  const bomb = zip([{ name: 'xl/worksheets/sheet1.xml', data: sheet, deflate: true }]);
  const t0 = Date.now();
  await p.setInputFiles('#csv', { name: 'bomb.xlsx', mimeType: 'application/octet-stream', buffer: bomb });
  await p.waitForTimeout(1500);
  ok(bomb.length < 1024 * 1024 && (await text(p, '#csvResult')).includes('엑셀 파일 안의 내용이 너무 커요(풀었을 때 20MB까지)'), 'T6-2 풀린 크기 20MB 상한 ' + JSON.stringify({ zipKB: Math.round(bomb.length / 1024), ms: Date.now() - t0 }) + ' ' + (await text(p, '#csvResult')).slice(0, 120));
  // 작은 정상 엑셀은 그대로 읽힌다(풀린 크기 합계 계산이 정상 파일을 막지 않음)
  const okSheet = Buffer.from('<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    '<row r="1"><c r="A1" t="inlineStr"><is><t>음식점명</t></is></c><c r="B1" t="inlineStr"><is><t>소속기관</t></is></c><c r="C1" t="inlineStr"><is><t>부서명</t></is></c><c r="D1" t="inlineStr"><is><t>직원명</t></is></c><c r="E1" t="inlineStr"><is><t>급량개수</t></is></c><c r="F1" t="inlineStr"><is><t>선금금액</t></is></c></row>' +
    '<row r="2"><c r="A2" t="inlineStr"><is><t>진짜식당</t></is></c><c r="B2" t="inlineStr"><is><t>광진구청</t></is></c><c r="C2" t="inlineStr"><is><t>총무과</t></is></c><c r="D2" t="inlineStr"><is><t>홍길동</t></is></c><c r="F2"><v>9000</v></c></row>' +
    '</sheetData></worksheet>');
  await p.evaluate(() => { const b = document.querySelector('#csvResult button[data-csv="clear"]'); if (b) b.click(); });
  await p.setInputFiles('#csv', { name: 'ok.xlsx', mimeType: 'application/octet-stream', buffer: zip([{ name: 'xl/worksheets/sheet1.xml', data: okSheet, deflate: true }]) });
  await p.waitForTimeout(500);
  const st = await p.evaluate(() => ({ rows: (window.__S.rawRows || []).length, errs: window.__S.fileErrors }));
  ok(st.rows === 1 && !(st.errs || []).length, 'T6-3 정상 엑셀은 그대로 ' + JSON.stringify(st));
  await p.context().close();
});

// ════ T7 담당자 양식 CSV → 음식점 앱 [엑셀 명단(CSV) 불러오기] 형식 대조(형식까지만) ════
// 앱(index.html onCsvFile)의 제목 줄 규칙을 그대로 옮겨 대조한다. 앱 쪽 규칙 글자가 바뀌면 이 검사가 먼저 알려 준다.
await block('T7', async () => {
  const APP = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const rules = ["cols.some(h=>/이름|성명|직원명/.test(h))&&cols.some(h=>/금액|선입금|입금/.test(h))", "headers.findIndex(h=>/소속|회사/.test(h)&&!/부서/.test(h))", "headers.findIndex(h=>/부서/.test(h))", "headers.findIndex(h=>/금액|선입금|입금/.test(h))"];
  ok(rules.every(r => APP.includes(r)), 'T7-1 앱의 CSV 제목 줄 규칙이 이 검사와 같다(앱이 바뀌면 여기를 함께 고칠 것)');
  const p = await mkPage({});
  await p.evaluate(([rid]) => { const S = window.__S; S.restaurants = [{ name: '진짜식당', restaurant_id: rid }]; }, [RID]);
  await p.evaluate(() => { document.getElementById('csvCard').classList.remove('hide'); window.__sv(3); });
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 4000 }), p.click('#csvTemplateCsvLink')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8').replace(/^﻿/, '');
  const lines = csv.split(/\r?\n/).filter(l => l.trim());
  const parse = l => l.split(',').map(s => s.trim());
  const headers = parse(lines[0]).map(h => h.replace(/\s/g, ''));
  const hdrOk = headers.some(h => /이름|성명|직원명/.test(h)) && headers.some(h => /금액|선입금|입금/.test(h));
  const oi = headers.findIndex(h => /소속|회사/.test(h) && !/부서/.test(h)), di = headers.findIndex(h => /부서/.test(h)), ni = headers.findIndex(h => /이름|성명|직원명/.test(h)), ai = headers.findIndex(h => /금액|선입금|입금/.test(h));
  ok(hdrOk && headers[oi] === '소속기관' && headers[di] === '부서명' && headers[ni] === '직원명' && headers[ai] === '선금금액', 'T7-2 양식 CSV 제목 줄을 앱이 소속·부서·이름·금액으로 읽는다 ' + JSON.stringify({ headers, oi, di, ni, ai }));
  const row = parse(lines[1]); row[ni] = '홍길동'; row[ai] = '9000';
  ok(row[0] === '진짜식당' && row[oi] === '광진구청' && row[di] === '총무과' && /^\d+$/.test(row[ai]), 'T7-3 미리 채운 줄 + 이름·금액을 채우면 앱이 읽는 모양 ' + JSON.stringify(row));
  // 참고(실패로 세지 않음): 급량개수만 적고 선금금액을 비운 줄은 앱이 금액 오류로 본다 — 음식점에 직접 줄 때는 선금금액 칸을 채워야 한다.
  console.log('  참고: 앱은 급량개수 칸을 읽지 않는다(선금금액만). 음식점에 CSV를 직접 줄 때는 선금금액 칸이 차 있어야 한다.');
  await p.context().close();
});

// ════ T8 고정 문구 · 정적 계약 ════
await block('T8', async () => {
  const get = n => (RAW.match(new RegExp(`\\bconst ${n}\\s*=\\s*'([^']*)'`)) || [])[1];
  ok(get('TERMS_VER') === STAGE.termsVer && get('SERVICE_STAGE') === STAGE.serviceStage && get('SERVICE_OPERATOR_LINE') === STAGE.serviceOperatorLine && get('SERVER_MAY_STOP_NOTE') === STAGE.serverMayStopNote && get('OPERATOR_NAME') === STAGE.operatorName, 'T8-1 상수가 service-stage.json과 같음');
  const se = RAW.match(/const SERVER_END=\{notice:'([^']*)',end:'([^']*)'\};/);
  ok(!!se && se[1] === STAGE.serverEnd.notice && se[2] === STAGE.serverEnd.end, 'T8-2 SERVER_END가 service-stage.json과 같음');
  // 완료 창·완료 상자의 "음식점에 전화로 알려 주세요"는 남긴다(앱의 새 명단 확인이 하루 한 번이 된 뒤에도 필요한 일)
  ok((RAW.match(/남은 일: 음식점에 전화로 알려 주세요/g) || []).length >= 2, 'T8-3 "음식점에 전화로 알려 주세요" 문구 유지');
  // 화면 글(주석 제외)에 '서버가 멈추면 직접 전달' 류 대안이 없다 — 직접 전달도 서버에서 가게 열쇠를 받아야 한다
  const noComments = RAW.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\/[^'"`\n]*$/gm, '');
  ok(!/서버가 멈추면[^'"\n]{0,20}직접 전달|급할 때는[^'"\n]{0,10}직접 전달/.test(noComments), 'T8-4 "서버가 멈추면 직접 전달" 류 문장 없음');
  ok(!/kcUnsupported/.test(RAW), 'T8-5 지문 확인을 건너뛰는 옛 서버 경로(kcUnsupported) 없음');
  ok(!/이용약관 제\d+조/.test(RAW) && !/·\s*널마루/.test(RAW), 'T8-6 조 번호·옛 운영자 표기 없음');
});

// ════ T9 CSP: _headers의 script-src에 'unsafe-inline' 없이 인라인 스크립트 해시 — 실제 머리글을 걸고 화면이 산다 ════
await block('T9', async () => {
  const HDR = fs.readFileSync(new URL('../agency-web/_headers', import.meta.url), 'utf8');
  const csp = ((HDR.match(/Content-Security-Policy:\s*(.+)/) || [])[1] || '').trim();
  const scriptSrc = (csp.split(';').map(s => s.trim()).find(s => s.startsWith('script-src')) || '');
  const hashes = [...RAW.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => "'sha256-" + crypto.createHash('sha256').update(m[1], 'utf8').digest('base64') + "'");
  const missing = hashes.filter(h => !scriptSrc.includes(h));
  ok(!!scriptSrc && !/'unsafe-inline'/.test(scriptSrc) && missing.length === 0, "T9-1 script-src에 'unsafe-inline' 없고 인라인 스크립트 " + hashes.length + '개 해시가 모두 있음' + (missing.length ? ' — 고칠 값: ' + hashes.join(' ') : ''));
  const p0 = await b.newContext(); const p = await p0.newPage();
  const viol = []; await p.exposeFunction('__cspv', v => viol.push(v));
  await p.addInitScript(() => document.addEventListener('securitypolicyviolation', e => window.__cspv && window.__cspv(e.violatedDirective + ' ' + e.blockedURI)));
  await p0.route('**/*', r => { const u = r.request().url();
    if (u === 'https://t.test/') return r.fulfill({ contentType: 'text/html', body: RAW, headers: { 'Content-Security-Policy': csp.replace(/https:\/\/app\.bapjangbu\.com/, 'https://app.bapjangbu.com') } });
    if (u.endsWith('/agency-index.json')) return r.fulfill({ contentType: 'application/json', body: JSON.stringify(INDEX) });
    return r.fulfill({ status: 404, body: '' }); });
  await p.goto('https://t.test/'); await p.waitForTimeout(400);
  const alive = await p.evaluate(() => ({ gate: !!document.querySelector('#termsTitle'), foot: document.getElementById('footStage').innerText }));
  ok(alive.gate && viol.filter(v => /script/.test(v)).length === 0, 'T9-2 CSP를 건 채로 스크립트가 돈다(약관 창이 그려짐, 스크립트 위반 0) ' + JSON.stringify({ alive, viol }));
  await p0.close();
});

// ════ T10 베타 표시(BL): 머리글·탭 제목·바닥글 © 줄의 이름 뒤 꼬리표 — BRAND_STAGE가 비면 노드째 사라진다 ════
await block('T10', async () => {
  const get = n => (RAW.match(new RegExp(`\\bconst ${n}\\s*=\\s*'([^']*)'`)) || [])[1];
  const TAG = STAGE.brandTag || '';
  ok(get('BRAND_STAGE') === TAG, 'T10-1 BRAND_STAGE가 service-stage.json brandTag와 같음 ' + JSON.stringify(get('BRAND_STAGE')));
  const look = p => p.evaluate(() => { const h = document.querySelector('.topbar h1'), f = document.getElementById('footCopy'); const ht = h.querySelectorAll('.brand-tag'); return {
    h1: h.innerText.trim(), h1Html: h.innerHTML, foot: f.innerText.trim(), footHtml: f.innerHTML, n: document.querySelectorAll('.brand-tag').length, title: document.title,
    tfs: ht[0] ? parseFloat(getComputedStyle(ht[0]).fontSize) : 0, hfs: parseFloat(getComputedStyle(h).fontSize), ffs: f.querySelector('.brand-tag') ? parseFloat(getComputedStyle(f.querySelector('.brand-tag')).fontSize) : 0 }; });
  { const m = {}; const p = await mkPage(m, { init: 'fresh' }); await p.goto('https://t.test/'); await sleep(300); const g = await look(p);
    ok(g.n === (TAG ? 2 : 0) && g.h1 === `밥장부${TAG} — 공공기관 담당자(서무) 업로드` && g.title === `밥장부${TAG ? ' ' + TAG : ''} — 공공기관 담당자(서무) 업로드`, 'T10-2 머리글·탭 제목에 꼬리표 ' + JSON.stringify({ h1: g.h1, title: g.title, n: g.n }));
    ok(g.foot === `© 2026 밥장부(선입금대장)${TAG} · 밥장부 운영자. All rights reserved.`, 'T10-3 바닥글 © 줄의 이름 뒤 꼬리표 ' + JSON.stringify(g.foot));
    ok(!TAG || (g.tfs >= 13 && g.tfs < g.hfs && g.ffs >= 13), 'T10-4 꼬리표는 이름보다 작고 13px 밑으로 줄지 않음 ' + JSON.stringify({ tfs: g.tfs, hfs: g.hfs, ffs: g.ffs }));
    ok(p.errs.length === 0, 'T10-5 스크립트 오류 0 ' + p.errs.join(' | '));
    await p.context().close(); }
  { const m = {}; const src = SRC.replace(/const BRAND_STAGE='[^']*';/, "const BRAND_STAGE='';"); const p = await mkPage(m, { init: 'fresh', src }); await p.goto('https://t.test/'); await sleep(300); const g = await look(p);
    ok(src !== SRC || !TAG, 'T10-6 (준비) 빈 값 사본을 만들었음');
    ok(g.n === 0 && g.h1Html === '<span id="brandHead">밥장부</span> — 공공기관 담당자(서무) 업로드' && g.footHtml === '© 2026 밥장부(선입금대장) · 밥장부 운영자. All rights reserved.' && g.title === '밥장부 — 공공기관 담당자(서무) 업로드',
      'T10-7 BRAND_STAGE를 비우면 꼬리표 노드 0, 빈 괄호·빈 칸 없음 ' + JSON.stringify({ h1Html: g.h1Html, footHtml: g.footHtml, title: g.title, n: g.n }));
    await p.context().close(); }
});

await b.close();
console.log(`agency-terms: ${pass} pass, ${fail} fail` + (dialogs ? ` (기본 팝업 ${dialogs}회)` : ''));
process.exit(fail ? 1 : 0);
