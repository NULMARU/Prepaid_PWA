#!/usr/bin/env node
// 폰 반응형 회귀 테스트 — 좁은 화면에서 "화면 밖으로 밀려나는 것"과 "이름/금액이 잘리는 것"을 막는다.
//   · 뷰포트: 360(갤럭시 소형) / 390(아이폰) / 412(안드로이드 대형) / 768(태블릿)
//   · 시나리오: 짧은 이름 · 아주 긴 이름 · 7자리 금액 · 긴 "소속 부서" 라벨
//   · 온보딩은 IndexedDB 직접 시드로 우회한다(PIN 1234만 입력).
// 실행: node harness/responsive.e2e.mjs
'use strict';

import fs from 'fs';
import fsp from 'fs/promises';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { TERMS_VER } from './lib/service-stage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml'
};

let chromium, devices;
try {
  ({ chromium, devices } = await import('playwright'));
} catch (err) {
  console.error('Playwright is required. Install it or run with NODE_PATH pointing to a Playwright installation.');
  console.error(err.message);
  process.exit(1);
}

function findChrome() {
  return [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean).find(p => fs.existsSync(p));
}

function startServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const name = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      const file = path.resolve(root, '.' + name);
      if (!file.startsWith(root)) { res.writeHead(403); res.end('Forbidden'); return; }
      // APP_HTML=<경로>: index.html만 다른 사본으로(새 단언이 수정 전 앱에서 실패하는지 볼 때 — I3)
      const data = (process.env.APP_HTML && name === '/index.html') ? await fsp.readFile(process.env.APP_HTML) : await fsp.readFile(file);
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404); res.end('Not found'); }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    // 보안(2026-12): 시험용 훅은 localhost 그리고 ?e2e=1일 때만 — 하니스 주소에 늘 ?e2e=1.
    server, url: `http://127.0.0.1:${server.address().port}/index.html?e2e=1`
  })));
}

const failures = [];
let checks = 0;
function check(cond, message) {
  checks += 1;
  if (!cond) failures.push(message);
}

// 시드 데이터: 짧은 이름 / 아주 긴 이름 / 7자리 금액 / 긴 "소속 부서" 라벨을 한 화면에 모두 올린다.
const LONG_NAME = '김수한무거북이와두루미';
// orgKind:'public' = 자동 등록(승인·직접 전달)으로 들어온 공공기관 직원 → 홈 그룹 헤더가 "기관명 부서명" 결합 라벨로 나온다(beta.15).
// 그래서 공공기관 헤더는 앱에서 가장 긴 제목이 된다 — 일부러 최악의 실제 사례(광역시명이 붙은 기관명 + 긴 과 이름)를 심는다.
const LONG_ORG = '서울특별시 강남구청';
const LONG_DEPT = '어르신복지과';
const LONG_PUBLIC_TITLE = `${LONG_ORG} ${LONG_DEPT}`;
// beta.25: 긴 이름 직원에게는 거래를 **5건** 심는다(등록 1 + 충전 4).
//   상세(최근 내역) 화면은 "최근 5건"을 보여주는 화면이다 — 1건짜리 시드로 재면 그 화면이 가장 길어지는
//   실제 상태를 통째로 못 본다. beta.24의 결함(버튼 3개가 전부 접힘 아래)이 정확히 그 사각지대에 있었다.
//   합계는 그대로 1,234,567원이다(등록 1,234,563 + 1원 충전 4번) — 다른 금액 단언은 하나도 흔들리지 않는다.
const TOPUPS = 4;
const SEED_EMPLOYEES = [
  { id: 'r-emp-1', org: '', orgKind: '', dept: '총무부', name: '김민수', amount: 9000, topups: 0 },
  { id: 'r-emp-2', org: LONG_ORG, orgKind: 'public', dept: LONG_DEPT, name: LONG_NAME, amount: 1234567, topups: TOPUPS },
  { id: 'r-emp-3', org: '한빛물산', orgKind: '', dept: '총무부', name: '이서연', amount: 1000000, topups: 0 }
];

async function seed(page, employees = SEED_EMPLOYEES) {
  const pinHash = crypto.createHash('sha256').update('1234').digest('hex');
  await page.evaluate(({ emps, pinHash, t, longDept, tv }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('prepaid-ledger-db');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['employees', 'transactions', 'meta'], 'readwrite');
      const es = tx.objectStore('employees'), ts = tx.objectStore('transactions'), ms = tx.objectStore('meta');
      emps.forEach((e, i) => {
        es.put({ id: e.id, org: e.org, orgKind: e.orgKind, dept: e.dept, name: e.name, note: '', isDeleted: false, phone: '', phoneConsent: false, yearMonth: '', createdAt: t, updatedAt: t });
        // txHash 없이 넣는다(레거시 취급) — 잔액 계산에는 영향이 없고 해시체인 검증도 건너뛴다.
        const n = e.topups || 0, open = e.amount - n;
        ts.put({ id: 'r-tx-' + i, employeeId: e.id, type: 'open', amount: open, beforeBalance: 0, afterBalance: open, reason: '초기 선입금 등록', note: '', targetTransactionId: null, signatureData: '', signatureHash: '', txHash: '', prevHash: '', createdAt: t });
        for (let k = 0; k < n; k += 1) {
          ts.put({ id: `r-tx-${i}-t${k}`, employeeId: e.id, type: 'topup', amount: 1, beforeBalance: open + k, afterBalance: open + k + 1, reason: '추가 선입금', note: '', targetTransactionId: null, signatureData: '', signatureHash: '', txHash: '', prevHash: '', createdAt: t + k + 1 });
        }
      });
      ms.put({ key: 'setupComplete', value: true });
      ms.put({ key: 'termsAgreedAt', value: t });
      ms.put({ key: 'termsAgreedVer', value: tv });
      ms.put({ key: 'storeRegisterPending', value: false });
      ms.put({ key: 'pinHash', value: pinHash });
      ms.put({ key: 'shopName', value: '반응형 테스트 식당' });
      ms.put({ key: 'shopAddr', value: '서울특별시 광진구 구의동 123-45' });
      ms.put({ key: 'departments', value: ['총무부', longDept] });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
  }), { emps: employees, pinHash, t: Date.now(), longDept: LONG_DEPT, tv: TERMS_VER });
}

// beta.18: 잠금 화면의 기본값은 손님 화면 — PIN 패드는 [사장님용 잠금 해제]를 눌러야 나온다.
async function unlock(page) {
  await page.waitForSelector('.cust-screen, [data-a="pin-key"]', { timeout: 8000 });
  if (await page.locator('[data-a="lock-to-pin"]').count()) {
    await page.locator('[data-a="lock-to-pin"]').click();
    await page.waitForSelector('[data-a="pin-key"]');
  }
  for (const key of ['1', '2', '3', '4']) await page.locator(`[data-a="pin-key"][data-key="${key}"]`).click();
  await page.waitForSelector('[data-a="quick-find-emp"]', { timeout: 8000 });
}

// 홈 그룹은 기본 접힘(아코디언, beta.14) — 기하 검증은 "펼친 상태"에서 해야 의미가 있다.
async function expandHomeGroups(page) {
  for (let guard = 0; guard < 40; guard += 1) {
    const collapsed = page.locator('.group-head[aria-expanded="false"]');
    if (await collapsed.count() === 0) return;
    await collapsed.first().click();
    await page.waitForTimeout(60);
  }
  throw new Error('failed to expand every home group header');
}

async function noHorizontalOverflow(page, label, w) {
  const m = await page.evaluate(() => ({
    docScroll: document.documentElement.scrollWidth,
    docClient: document.documentElement.clientWidth,
    bodyScroll: document.body.scrollWidth
  }));
  check(m.docScroll <= m.docClient + 1, `${w}px ${label}: 문서 가로 스크롤 발생 (scrollWidth ${m.docScroll} > clientWidth ${m.docClient})`);
  check(m.bodyScroll <= m.docClient + 1, `${w}px ${label}: body 가로 스크롤 발생 (${m.bodyScroll} > ${m.docClient})`);
}

// ── 온보딩 1/3 "우리 가게 찾기" (beta.26) ─────────────────────────────────────────
//   신규 설치가 **가장 먼저** 만나는 화면이다. 여기서 막히면 그 뒤 모든 화면은 존재하지 않는 것과 같다.
//   계약: 검색창 두 칸 · [가게 찾기] · [직접 입력할게요](탈출구)가 **초기 뷰포트**(스크롤 0) 안에 있고,
//         검색 결과 첫 줄과 고른 뒤의 [다음]도 마찬가지다. 손가락 표적은 전부 44px 이상.
const STORE_MOCK = [
  { restaurant_id: 'rid-a', name: '하네스김밥 본점', address: '서울특별시 광진구 아차산로 399, 1층 (구의동)', tel: '02-111-2222' },
  { restaurant_id: 'rid-b', name: '하네스김밥 2호점', address: '서울특별시 광진구 능동로 120 (화양동)', tel: '02-333-4444' }
];
async function checkOnboardingStep1(page, label) {
  // beta.27: 1/3 앞에 환영 화면(0단계)이 한 장 붙었다 — 그 화면도 [시작하기]까지 스크롤 없이 들어와야 한다
  //   (여기서 막히면 1/3에는 닿지도 못한다). 지나면 곧바로 1/3이고, 다시 뜨지 않는다.
  await page.waitForSelector('[data-a="setup-welcome-start"], #setupStoreName', { timeout: 8000 });
  if (await page.locator('[data-a="setup-welcome-start"]').count()) {
    await noHorizontalOverflow(page, '온보딩 0(환영)', label);
    const wm = await page.evaluate(() => {
      window.scrollTo(0, 0);
      const b = document.querySelector('[data-a="setup-welcome-start"]').getBoundingClientRect();
      return { vh: window.innerHeight, scrollY: window.scrollY, top: b.top, bottom: b.bottom, height: b.height, steps: document.querySelectorAll('.setup-step').length };
    });
    check(wm.scrollY === 0, `${label} 환영 화면: 검사는 초기 뷰포트(스크롤 0)에서 이뤄져야 한다`);
    check(wm.steps === 0, `${label} 환영 화면: 단계 번호(1/3·2/3·3/3)를 달지 않는다 — 이 화면은 세는 단계가 아니다`);
    check(wm.bottom <= wm.vh + 1, `${label} 환영 화면: [시작하기]가 스크롤 없이 보이지 않는다 (아래로 ${Math.max(0, Math.round(wm.bottom - wm.vh))}px 벗어남 / vh ${wm.vh})`);
    check(wm.height >= 44, `${label} 환영 화면: [시작하기] 터치 타겟이 44px 미만 (${Math.round(wm.height)}px)`);
    await page.locator('[data-a="setup-welcome-start"]').click();
  }
  // LF-1(L1, 2026-12-21): 환영 다음은 곧장 가게 이름(되찾기 글씨 포함) → 마지막 단계 → 비밀번호 → 완료 화면(버튼 둘) → [공공기관 명단 받기 켜기] → 켜는 절차 1/3.
  await page.waitForSelector('#setupLocalName', { timeout: 8000 });
  await noHorizontalOverflow(page, '온보딩 가게 이름', label);
  const inView = async (sels, tag) => {
    const mm = await page.evaluate(ss => {
      window.scrollTo(0, 0);
      const box = s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
      const o = { vh: innerHeight, cw: document.documentElement.clientWidth, sy: window.scrollY, sw: document.documentElement.scrollWidth };
      ss.forEach(([k, q]) => { o[k] = box(q); });
      return o;
    }, sels);
    check(mm.sy === 0, `${label} ${tag}: 검사는 초기 뷰포트(스크롤 0)에서 이뤄져야 한다`);
    check(mm.sw <= mm.cw + 1, `${label} ${tag}: 가로 넘침 없음 (scrollWidth ${mm.sw} / 폭 ${mm.cw})`);
    sels.forEach(([k, q]) => { const r = mm[k]; check(!!r, `${label} ${tag}: ${k}(${q})이 있어야 한다`); if (r) check(r.top >= -1 && r.bottom <= mm.vh + 1 && r.left >= -1 && r.right <= mm.cw + 1, `${label} ${tag}: ${k}이(가) 스크롤 없이 첫 화면 안 — ${JSON.stringify(r)} / vh ${mm.vh}`); });
    return mm;
  };
  const nm1 = await inView([['이름 칸', '#setupLocalName'], ['[다음]', '[data-a="setup-local-name-next"]'], ['되찾기 글씨', '.setup [data-a="welcome-restore"]']], '가게 이름');
    check((await page.locator('[data-a="setup-mode-reg"], [data-a="setup-mode-local"]').count()) === 0, `${label} 가게 이름: 방식 고르기 버튼이 없다`);
  check(!/\d\s*\/\s*3/.test((await page.locator('.setup-step').first().innerText().catch(() => ''))), `${label} 가게 이름: 단계 숫자(1/3)를 달지 않는다`);
  await page.fill('#setupLocalName', '하네스식당'); await page.click('[data-a="setup-local-name-next"]');
  await page.waitForSelector('#setupTermsChk', { timeout: 8000 });
  await noHorizontalOverflow(page, '온보딩 마지막 단계', label);
  await page.check('#setupTermsChk'); await page.click('[data-a="setup-local-complete"]');
  await page.waitForSelector('[data-a="pin-key"]', { timeout: 8000 });
  for (let rep = 0; rep < 2; rep++) { for (const k of '1234') { await page.locator(`[data-a="pin-key"][data-key="${k}"]`).click(); await page.waitForTimeout(200); } await page.waitForTimeout(300); }
  await page.waitForSelector('[data-a="enable-start"]', { timeout: 15000 });
  await noHorizontalOverflow(page, '온보딩 완료 화면(기기에서만)', label);
  await inView([['[한 명씩 등록]', '[data-a="guide-add-employee"]'], ['[공공기관 명단 받기 켜기]', '[data-a="enable-start"]']], '완료 화면(기기에서만)');
  check((await page.locator('.btn-primary').count()) === 1 && (await page.locator('[data-a="enable-start"].btn-primary').count()) === 0, `${label} 완료 화면(기기에서만): 진한 버튼은 [한 명씩 등록] 하나, [공공기관 명단 받기 켜기]는 보조`);
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 8000 }).catch(() => {});   // 설정 완료 토스트가 화면 아래를 덮은 채 재지 않는다
  await page.locator('[data-a="enable-start"]').click();
  await page.waitForSelector('#setupStoreName', { timeout: 8000 });
  await noHorizontalOverflow(page, '온보딩 1/3(검색)', label);
  const measure = () => page.evaluate(() => {
    window.scrollTo(0, 0);
    const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; };
    const q = s => document.querySelector(s);
    return {
      vh: window.innerHeight, scrollY: window.scrollY, clientW: document.documentElement.clientWidth,
      step: (q('.setup-step') || {}).textContent || '',
      name: box(q('#setupStoreName')), region: box(q('#setupStoreRegion')),
      search: box(q('[data-a="setup-store-search"]')), manual: box(q('[data-a="enable-quit"]')),
      firstResult: box(q('[data-a="setup-store-pick"]')),
      tel: box(q('#setupStoreTel')), next: box(q('[data-a="setup-next"]'))
    };
  });
  const pre = await measure();
  const vis = (m, r) => Boolean(r) && r.top >= -1 && r.bottom <= m.vh + 1;
  const inside = (m, r) => Boolean(r) && r.left >= -1 && r.right <= m.clientW + 1;
  check(pre.scrollY === 0, `${label} 온보딩 1/3: 검사는 초기 뷰포트(스크롤 0)에서 이뤄져야 한다`);
  check(pre.step.includes('1 / 3') && pre.step.includes('공공기관 명단 받기 켜기'), `${label} 온보딩 1/3: 머리글이 "공공기관 명단 받기 켜기 · 1 / 3"이어야 한다 (got "${pre.step.trim()}")`);
  [['가게 이름 칸', pre.name], ['지역 칸', pre.region], ['[가게 찾기]', pre.search], ['[그만두기]', pre.manual]].forEach(([nm, r]) => {
    check(Boolean(r), `${label} 온보딩 1/3: ${nm}이(가) 렌더되지 않았다`);
    check(vis(pre, r), `${label} 온보딩 1/3: ${nm}이(가) 스크롤 없이 보이지 않는다 (아래로 ${r ? Math.max(0, Math.round(r.bottom - pre.vh)) : '?'}px 벗어남 / vh ${pre.vh})`);
    check(inside(pre, r), `${label} 온보딩 1/3: ${nm}이(가) 화면 밖으로 나갔다`);
    check(Boolean(r) && r.height >= 44, `${label} 온보딩 1/3: ${nm} 터치 타겟이 44px 미만 (${r ? Math.round(r.height) : '?'}px)`);
  });

  // 지역 칸을 비운 채 [가게 찾기] → 서버로 곧장 가지 않고 결과 자리에 "지역 칸에 구·군을 적어 주세요" 안내 + 글씨 버튼.
  //   계약: 그 상태에서도 가로 넘침 0, 안내 묶음과 글씨 버튼이 화면 폭 안(가로 스크롤 없이)이고 초기 뷰포트(스크롤 0) 안에서 보이며,
  //   글씨 버튼은 다른 요소에 가려지지 않고 누를 자리가 40px 이상(색인 [공공데이터에서 다시 찾기]와 같은 기준).
  await page.locator('#setupStoreName').fill('하네스김밥');
  const NR = '#dongBlock-setup .idx-block[data-state="need-region"]';
  await page.locator('[data-a="setup-store-search"]').click();
  await page.waitForSelector(NR + ' [data-a="idx-old"]', { timeout: 8000 });
  await noHorizontalOverflow(page, '온보딩 1/3(지역 안내)', label);
  const nr = await page.evaluate(sel => {
    window.scrollTo(0, 0);
    const vh = window.innerHeight, cw = document.documentElement.clientWidth;
    const b = document.querySelector(sel), btn = b.querySelector('[data-a="idx-old"]');
    const over = [b, ...b.querySelectorAll('*')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > cw + 1 || r.left < -1 || e.scrollWidth > e.clientWidth + 1); }).map(e => e.className || e.tagName);
    const bb = b.getBoundingClientRect(), r = btn.getBoundingClientRect();
    const cy = r.top + r.height / 2, hit = (cy >= 0 && cy <= vh) ? document.elementFromPoint(r.left + r.width / 2, cy) : null;
    return { vh, cw, scrollY: window.scrollY, over, block: { top: bb.top, bottom: bb.bottom, left: bb.left, right: bb.right }, btn: { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }, own: !!hit && (hit === btn || btn.contains(hit)) };
  }, NR);
  check(nr.scrollY === 0, `${label} 온보딩 1/3(지역 안내): 검사는 초기 뷰포트(스크롤 0)에서 이뤄져야 한다`);
  check(nr.over.length === 0, `${label} 온보딩 1/3(지역 안내): 안내 묶음 안에서 화면 폭을 넘는 요소가 있다 (${JSON.stringify(nr.over)})`);
  [['안내 묶음', nr.block], ['[이름만으로 찾기] 글씨 버튼', nr.btn]].forEach(([nm, r]) => {
    check(r.left >= -1 && r.right <= nr.cw + 1, `${label} 온보딩 1/3(지역 안내): ${nm}이(가) 화면 밖으로 나갔다 (${Math.round(r.left)}~${Math.round(r.right)} / 폭 ${nr.cw})`);
    check(r.top >= -1 && r.bottom <= nr.vh + 1, `${label} 온보딩 1/3(지역 안내): ${nm}이(가) 스크롤 없이 보이지 않는다 (아래로 ${Math.max(0, Math.round(r.bottom - nr.vh))}px 벗어남 / vh ${nr.vh})`);
  });
  check(nr.own, `${label} 온보딩 1/3(지역 안내): [이름만으로 찾기] 글씨 버튼이 다른 요소에 가려졌다(가운데 점이 자기 자신이 아님)`);
  check(nr.btn.height >= 40, `${label} 온보딩 1/3(지역 안내): [이름만으로 찾기] 누를 자리가 40px 미만 (${Math.round(nr.btn.height)}px)`);

  // 검색 결과 — 첫 줄의 [이 가게] 버튼이 접힘 아래로 밀리면 고를 수가 없다. (안내의 글씨 버튼 = 예전 이름 검색)
  await page.locator(NR + ' [data-a="idx-old"]').click();
  await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 8000 });
  await noHorizontalOverflow(page, '온보딩 1/3(결과)', label);
  const found = await measure();
  check(vis(found, found.firstResult), `${label} 온보딩 1/3: 검색 결과 첫 줄의 [이 가게]가 스크롤 없이 보이지 않는다 (아래로 ${found.firstResult ? Math.max(0, Math.round(found.firstResult.bottom - found.vh)) : '?'}px 벗어남 / vh ${found.vh})`);
  check(inside(found, found.firstResult), `${label} 온보딩 1/3: 검색 결과 첫 줄이 화면 밖으로 나갔다`);
  check(Boolean(found.firstResult) && found.firstResult.height >= 44, `${label} 온보딩 1/3: [이 가게] 터치 타겟이 44px 미만 (${found.firstResult ? Math.round(found.firstResult.height) : '?'}px)`);
  check((await page.locator('[data-a="setup-manual-toggle"]').count()) === 0, `${label} 온보딩 1/3: 결과가 있어도 [직접 입력할게요]는 없다(직접 입력한 가게는 명단을 못 받는다)`);

  // 고른 뒤 확인 화면 — 전화가 자동으로 채워지고 [다음]까지 한 화면에 들어와야 한다.
  if (page.listenerCount('dialog') === 0) page.once('dialog', d => d.accept());
  await page.locator('[data-a="setup-store-pick"]').first().click();
  await page.waitForSelector('[data-a="setup-next"]', { timeout: 8000 });
  await noHorizontalOverflow(page, '온보딩 1/3(선택 확인)', label);
  const picked = await measure();
  check((await page.locator('#setupStoreTel').inputValue()) === '02-111-2222', `${label} 온보딩 1/3: 고른 가게의 전화번호가 자동으로 채워져야 한다`);
  [['전화번호 칸', picked.tel], ['[다음]', picked.next]].forEach(([nm, r]) => {
    check(vis(picked, r), `${label} 온보딩 1/3: ${nm}이(가) 스크롤 없이 보이지 않는다 (아래로 ${r ? Math.max(0, Math.round(r.bottom - picked.vh)) : '?'}px 벗어남 / vh ${picked.vh})`);
    check(inside(picked, r), `${label} 온보딩 1/3: ${nm}이(가) 화면 밖으로 나갔다`);
    check(Boolean(r) && r.height >= 44, `${label} 온보딩 1/3: ${nm} 터치 타겟이 44px 미만 (${r ? Math.round(r.height) : '?'}px)`);
  });
  // 켜는 절차 3/3(서버 백업 체크 줄·[켜기]) — 한 화면·가로 넘침 0. 그 뒤 [이전]·[다시 고르기]·[그만두기]로 나온다(저장한 것이 없다 — 이어지는 시드 검사에 영향 없음).
  await page.locator('[data-a="setup-next"]').click();
  await page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 15000 });
  await page.locator('[data-a="setup-to-contact"]').click();
  await page.waitForSelector('#enableGoBtn', { timeout: 8000 });
  await noHorizontalOverflow(page, '켜는 절차 3/3(서버 백업 체크)', label);
  const m3 = await page.evaluate(() => {
    window.scrollTo(0, 0);
    const box = s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
    return { vh: innerHeight, cw: document.documentElement.clientWidth, sy: window.scrollY, chk: box('.enable-cloud-card'), go: box('#enableGoBtn'), back: box('.setup-actions [data-a="setup-back2"]'), email: box('#setupContactEmail'), step: (document.querySelector('.setup-step') || {}).textContent || '' };
  });
  check(m3.step.includes('3 / 3') && m3.step.includes('공공기관 명단 받기 켜기'), `${label} 켜는 절차 3/3: 머리글 — "${m3.step.trim()}"`);
  [['체크 줄 카드', m3.chk], ['[켜기]', m3.go], ['[이전]', m3.back], ['이메일 칸', m3.email]].forEach(([nm, r]) => {
    check(!!r && r.top >= -1 && r.bottom <= m3.vh + 1 && r.left >= -1 && r.right <= m3.cw + 1, `${label} 켜는 절차 3/3: ${nm}이(가) 스크롤 없이 첫 화면 안 — ${JSON.stringify(r)} / vh ${m3.vh}`);
  });
  check(!!m3.go && m3.go.height >= 44 && !!m3.chk && m3.chk.height >= 44, `${label} 켜는 절차 3/3: [켜기]·체크 줄 터치 타겟 44px 이상`);
  await page.locator('[data-a="setup-back2"]').click(); await page.waitForSelector('[data-a="setup-to-contact"]');
  await page.locator('[data-a="setup-back"]').click(); await page.waitForSelector('.setup-selected');
  await page.locator('[data-a="setup-store-again"]').click(); await page.waitForSelector('[data-a="enable-quit"]');
  await page.locator('[data-a="enable-quit"]').click(); await page.waitForSelector('[data-a="enable-start"]');
}

// ── 통합 요청 화면이 "폰 세로 한 화면"에 들어오는가 (beta.23 HIGH-1의 못) ──────────────
// 관대함 봉인: scrollIntoView 뒤에 재지 않는다. **초기 뷰포트**(scrollY=0)에서 잰다.
//   대상은 셋이다 — 금액 입력칸 / 서명판 **전체**(윗변·아랫변 모두) / 버튼 3개 전부.
//   하나라도 접힌 곳(fold) 아래에 있으면 실패다. 실측 근거: beta.22 iPhone 13에서 서명판은
//   180px 중 107px만 보였고 [사장님 확인 받기]는 화면 밖 174px 아래였다.
async function fitsInFirstViewport(page, tag) {
  const m = await page.evaluate(() => {
    window.scrollTo(0, 0);
    const box = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
    return {
      scrollY: window.scrollY, vh: window.innerHeight,
      input: box(document.querySelector('#custAmountInput')),
      canvas: box(document.querySelector('.cust-sig #signCanvas')),
      buttons: [...document.querySelectorAll('.cust-actions button')].map(b => ({ text: b.innerText.trim(), ...box(b) })),
      links: [...document.querySelectorAll('.cust-links button')].map(b => ({ text: b.innerText.replace(/\n/g, ' ').trim(), ...box(b) }))
    };
  });
  const vis = r => r.top >= -1 && r.bottom <= m.vh + 1;
  check(m.scrollY === 0, `${tag} 통합 요청 화면: 검사는 초기 뷰포트(스크롤 0)에서 이뤄져야 한다`);
  check(vis(m.input), `${tag} 통합 요청 화면: 금액 입력칸이 스크롤 없이 보이지 않는다 (${Math.round(m.input.top)}~${Math.round(m.input.bottom)} / vh ${m.vh})`);
  check(vis(m.canvas), `${tag} 통합 요청 화면: 서명판이 스크롤 없이 **전부** 보이지 않는다 (${Math.round(m.canvas.top)}~${Math.round(m.canvas.bottom)} / vh ${m.vh}, 잘린 높이 ${Math.max(0, Math.round(m.canvas.bottom - m.vh))}px)`);
  check(m.buttons.length === 3, `${tag} 통합 요청 화면: 버튼이 3개여야 한다 (${m.buttons.length}개)`);
  m.buttons.forEach(b => {
    check(vis(b), `${tag} 통합 요청 화면: 버튼 "${b.text}"이(가) 스크롤 없이 보이지 않는다 (아래로 ${Math.max(0, Math.round(b.bottom - m.vh))}px 벗어남 / vh ${m.vh})`);
    check(b.height >= 48, `${tag} 통합 요청 화면: 버튼 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
  });
  // beta.24: 보조 링크 두 개([최근 사용 내역 보기] · [금액을 모르겠어요/사장님 부르기])도 같은 계약을 진다.
  //   이 둘은 "조회만 하러 온 손님"과 "금액을 정할 수 없는 손님"이 갈 수 있는 유일한 길이다 —
  //   접힌 곳 아래로 밀려나면 그 손님들에게는 없는 것과 같다(작은 링크라도 48px 표적을 지킨다).
  check(m.links.length === 2, `${tag} 통합 요청 화면: 보조 링크는 2개여야 한다 (${m.links.length}개)`);
  m.links.forEach(b => {
    check(vis(b), `${tag} 통합 요청 화면: 보조 링크 "${b.text}"이(가) 스크롤 없이 보이지 않는다 (아래로 ${Math.max(0, Math.round(b.bottom - m.vh))}px 벗어남 / vh ${m.vh})`);
    check(b.height >= 48, `${tag} 통합 요청 화면: 보조 링크 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
  });
  // beta.25(L4): 여유(slack)까지 계약이다. "간신히 들어온다"는 상태는 오류 한 줄·글꼴 한 단계에 곧바로 깨진다.
  const slack = Math.round(m.vh - Math.max(m.canvas.bottom, ...m.buttons.map(b => b.bottom), ...m.links.map(b => b.bottom)));
  check(slack >= 30, `${tag} 통합 요청 화면: 마지막 요소 아래 여유가 ${slack}px뿐이다(30px 이상이어야 한다 — 오류 한 줄이면 곧바로 접힌다)`);
  return { ...m, slack };
}

// ── 상세(최근 내역) 화면도 같은 계약을 진다 (beta.25) ──────────────────────────
//   beta.24 실측: 거래 5건 손님 기준 360×640·390×664에서 [사용 요청 계속하기]·[사장님 부르기]·[처음으로]
//   **셋 다** 초기 뷰포트 밖이었다(412×732에서도 둘이 밖). 초안을 들고 잠깐 내역을 보러 온 손님에게
//   작성 화면으로 돌아갈 길이 통째로 보이지 않았다 — 그런데 이 계약이 compose에만 걸려 있어 못 봤다.
//   → 목록(.cust-txs)은 잘려도 된다(내부 스크롤로 닿는다). **버튼 줄은 언제나 화면 안**이다.
async function detailFitsInFirstViewport(page, tag) {
  const m = await page.evaluate(() => {
    window.scrollTo(0, 0);
    const box = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
    const txs = document.querySelector('.cust-txs');
    return {
      scrollY: window.scrollY, vh: window.innerHeight, docH: document.documentElement.scrollHeight,
      bal: box(document.querySelector('.cust-bal')),
      txCount: document.querySelectorAll('.cust-tx').length,
      txsScrollable: txs ? getComputedStyle(txs).overflowY : '',
      txsClipped: txs ? txs.scrollHeight > txs.clientHeight + 1 : false,
      note: document.querySelector('.cust-draft-note') ? box(document.querySelector('.cust-draft-note')) : null,
      noteLines: document.querySelector('.cust-draft-note') ? Math.round(document.querySelector('.cust-draft-note').getBoundingClientRect().height) : 0,
      buttons: [...document.querySelectorAll('.cust-actions button')].map(b => ({ text: b.innerText.trim(), ...box(b) }))
    };
  });
  const vis = r => r.top >= -1 && r.bottom <= m.vh + 1;
  check(m.scrollY === 0, `${tag} 상세 화면: 검사는 초기 뷰포트(스크롤 0)에서 이뤄져야 한다`);
  check(m.txCount === 5, `${tag} 상세 화면: 최근 5건 시드에서는 5건이 렌더되어야 한다 (${m.txCount}건)`);
  check(vis(m.bal), `${tag} 상세 화면: 잔액이 스크롤 없이 보이지 않는다 (${Math.round(m.bal.top)}~${Math.round(m.bal.bottom)} / vh ${m.vh})`);
  check(m.buttons.length === 3, `${tag} 상세 화면: 버튼이 3개여야 한다 (${m.buttons.length}개)`);
  m.buttons.forEach(b => {
    check(vis(b), `${tag} 상세 화면: 버튼 "${b.text}"이(가) 스크롤 없이 보이지 않는다 (아래로 ${Math.max(0, Math.round(b.bottom - m.vh))}px 벗어남 / vh ${m.vh})`);
    check(b.height >= 48, `${tag} 상세 화면: 버튼 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
  });
  // 초안 안내는 **한 줄**이다 — 두 줄이 되면 그 자체가 버튼을 밀어내는 원가가 된다(beta.24의 실제 원인).
  if (m.note) {
    check(vis(m.note), `${tag} 상세 화면: 초안 안내가 스크롤 없이 보이지 않는다`);
    check(m.noteLines <= 34, `${tag} 상세 화면: 초안 안내는 한 줄이어야 한다 (높이 ${m.noteLines}px)`);
  }
  // 목록이 잘릴 때는 반드시 목록 **자체가** 스크롤 영역이어야 한다(화면 전체가 스크롤되면 버튼이 접힘 아래로 간다).
  if (m.txsClipped) check(m.txsScrollable === 'auto' || m.txsScrollable === 'scroll', `${tag} 상세 화면: 최근 내역이 잘렸는데 목록이 스크롤 영역이 아니다 (overflow-y: ${m.txsScrollable})`);
  return m;
}

// ⚠️ 높이는 더 이상 780 고정이 아니다(beta.23) — 780px는 어떤 실기기의 가시영역보다도 넉넉해서
//   "폰에서 버튼이 화면 밖에 있다"는 결함을 통째로 가려 준다. 실제 브라우저 가시높이로 잰다.
//   360×640(작은 안드로이드) · 390×664(iPhone 13 Safari) · 412×732(Pixel 7 Chrome) · 768×1024(태블릿).
const VIEWPORTS = [
  { w: 360, h: 640 },
  { w: 390, h: 664 },
  { w: 412, h: 732 },
  { w: 768, h: 1024 }
];
async function runViewport(context, url, w, h) {
  const page = await context.newPage();
  await page.setViewportSize({ width: w, height: h });
  page.on('dialog', d => d.accept());
  // 가게 검색만 목 데이터를 내려준다(catch-all `**/api/**`보다 나중에 등록해 우선순위를 얻는다).
  await context.route('**/api/restaurants**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(STORE_MOCK) }));
  await page.goto(url, { waitUntil: 'load' });
  // 신규 설치가 처음 만나는 화면(온보딩 1/3)을 시드 전에 먼저 검증한다.
  await checkOnboardingStep1(page, `${w}px`);
  await seed(page);
  await page.reload({ waitUntil: 'load' });
  await unlock(page);

  // ── 홈: 가로 스크롤 없음 (접힌 기본 상태) ──
  await noHorizontalOverflow(page, '홈(그룹 접힘)', w);

  // ── 그룹 헤더(아코디언): 손가락 터치 타겟 + 화면 안쪽 ──
  const clientW = await page.evaluate(() => document.documentElement.clientWidth);

  // ── beta.49: 미등록 홈의 등록 상태 칩(닫기 없이 상시) ──
  //   좁은 폰에서 최악은 **오프라인 칩과 동시에** 뜨는 순간이다 — 가로로 밀리지 않고 줄바꿈돼야 한다.
  //   (시드는 등록하지 않은 가게(storeRegisterPending:false)라 1.0(I2)부터 '이 기기에서만 쓰는 가게' 칩이 기본으로 떠 있다.)
  {
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.waitForTimeout(180);
    const pills = await page.evaluate(() => {
      const row = document.querySelector('.pill-row');
      if (!row) return null;
      return {
        rowScroll: row.scrollWidth, rowClient: row.clientWidth,
        items: [...row.children].map(el => { const r = el.getBoundingClientRect(); return { text: el.innerText.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })
      };
    });
    check(Boolean(pills), `${w}px 홈(미등록·오프라인): 상태 칩 줄(.pill-row)이 있어야 한다`);
    if (pills) {
      check(pills.items.length === 2, `${w}px 홈(미등록·오프라인): 오프라인 칩과 '이 기기에서만 쓰는 가게' 칩이 함께 떠야 한다 (${pills.items.length}개)`);
      check(pills.items.some(p => p.text.includes('이 기기에서만 쓰는 가게')),
        `${w}px 홈(미등록·오프라인): '이 기기에서만 쓰는 가게' 칩 문구가 보여야 한다 (${JSON.stringify(pills.items.map(p => p.text))})`);
      pills.items.forEach((p, i) => {
        check(p.left >= -1 && p.right <= clientW + 1,
          `${w}px 홈(미등록·오프라인): 상태 칩 ${i + 1}이 화면 밖으로 나갔다 (${Math.round(p.left)}~${Math.round(p.right)} / ${clientW})`);
      });
      check(pills.rowScroll <= pills.rowClient + 1, `${w}px 홈(미등록·오프라인): 칩 줄이 가로로 잘렸다 (${pills.rowScroll} > ${pills.rowClient})`);
      if (pills.items.length === 2) {
        const [a, b] = pills.items;
        check(a.right <= b.left + 1 || b.top >= a.bottom - 1, `${w}px 홈(미등록·오프라인): 칩이 겹쳤다(줄바꿈되지 않음)`);
      }
    }
    await noHorizontalOverflow(page, '홈(미등록·오프라인 칩)', w);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(180);
  }

  // ── 홈 상단바 2행 구조(beta.17 → beta.29 개편) ──
  //   1행: 검색창 전폭(폰에서도 300px 이상, 지울 것이 있으면 ✕가 옆에 붙음) / 2행: 소속 필터
  //   beta.55(C11, 사용자 결정 §1-11): 음성 검색(🎤)은 없앴다 — 2행은 소속 필터 하나, 상단 버튼은 44px 이상(C13).
  //   상단바는 sticky를 유지하고, [장부 저장] 상시 버튼은 폐지 → [손님 목록 관리] 바로가기가 자리를 잇는다.
  const readBar = () => page.evaluate(() => {
    const top = document.querySelector('.top');
    const rows = [...document.querySelectorAll('.home-filters .filter-row')];
    const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const search = document.querySelector('#searchInput');
    const select = document.querySelector('#deptFilterSelect');
    const mic = document.querySelector('[data-a="voice-search"]');
    const goEmp = document.querySelector('.top .tool [data-a="go-employees"]');
    const clear = document.querySelector('.filter-row [data-a="reset-filter"]');
    return {
      sticky: getComputedStyle(top).position,
      rows: rows.length,
      row1: rows[0] ? [...rows[0].children].map(c => c.id || c.dataset.a || c.tagName) : [],
      row2: rows[1] ? [...rows[1].children].map(c => c.id || c.dataset.a || c.tagName) : [],
      search: search ? box(search) : null,
      select: select ? box(select) : null,
      mic: mic ? box(mic) : null,
      goEmp: goEmp ? { ...box(goEmp), text: goEmp.innerText.trim() } : null,
      clear: clear ? box(clear) : null,
      saveBtnCount: document.querySelectorAll('[data-a="monthly-backup-now"]').length,
      topReset: document.querySelectorAll('.top .tool [data-a="reset-filter"]').length,
      firstOption: select ? select.options[0].textContent.trim() : ''
    };
  });
  const bar = await readBar();
  check(bar.sticky === 'sticky', `${w}px 상단바: .top은 sticky를 유지해야 한다 (got ${bar.sticky})`);
  check(bar.rows === 2, `${w}px 상단바: 홈 필터는 2행(검색창 / 소속 필터)이어야 한다 (${bar.rows}행)`);
  check(bar.row1.join(',') === 'searchInput', `${w}px 상단바: 지울 것이 없으면 첫 행에는 검색창만 있어야 한다 ${JSON.stringify(bar.row1)}`);
  check(bar.row2.join(',') === 'deptFilterSelect', `${w}px 상단바: 둘째 행은 소속 필터 하나여야 한다(음성 검색 제거, beta.55) ${JSON.stringify(bar.row2)}`);
  check(bar.mic === null, `${w}px 상단바: 음성 검색 버튼은 없어야 한다(beta.55 C11)`);
  check(Boolean(bar.search) && bar.search.width >= 300, `${w}px 상단바: 검색창이 전폭(300px 이상)이어야 한다 (${bar.search && Math.round(bar.search.width)}px)`);
  check(Boolean(bar.select) && bar.search.bottom <= bar.select.top + 1, `${w}px 상단바: 소속 필터는 검색창 아래(둘째 행)로 내려가야 한다`);
  check(bar.firstOption === '전체 소속', `${w}px 상단바: 필터 첫 옵션은 '전체 소속'이어야 한다 (got "${bar.firstOption}")`);
  check(bar.saveBtnCount === 0, `${w}px 상단바: [장부 저장] 상시 버튼은 폐지되었어야 한다(beta.29 — 30일 리마인더 배너로 대체)`);
  check(bar.topReset === 0, `${w}px 상단바: [검색 초기화]는 상단바를 떠나 검색창 옆 ✕가 되었어야 한다(beta.29)`);
  check(bar.clear === null, `${w}px 상단바: 지울 것이 없으면 ✕(검색 초기화)는 렌더되지 않아야 한다`);
  [['검색창', bar.search], ['소속 필터', bar.select], ['손님 목록 관리', bar.goEmp]].forEach(([label, b]) => {
    check(Boolean(b), `${w}px 상단바: ${label}이(가) 렌더되지 않았다`);
    if (b) check(b.right <= clientW + 1 && b.left >= -1, `${w}px 상단바: ${label}이(가) 화면 밖으로 나갔다 (${Math.round(b.left)}~${Math.round(b.right)} / ${clientW})`);
  });
  check(Boolean(bar.goEmp) && bar.goEmp.text.includes('손님 목록 관리'), `${w}px 상단바: 홈에는 [손님 목록 관리] 바로가기가 있어야 한다 (got "${bar.goEmp && bar.goEmp.text}")`);
  check(Boolean(bar.goEmp) && bar.goEmp.height >= 44, `${w}px 상단바: [손님 목록 관리] 버튼 터치 타겟이 44px 미만이다 (${bar.goEmp && Math.round(bar.goEmp.height)}px — beta.55 C13)`);
  check(await page.locator('.banner [data-a="monthly-backup-now"]').count() === 0, `${w}px 홈: 월말 백업 배너는 더 이상 렌더되지 않아야 한다`);
  // 검색어를 넣으면 ✕가 검색창 옆(같은 행)에 나타나고, 검색창과 함께 화면 안에 들어와야 한다.
  await page.locator('#searchInput').fill('직');
  await page.locator('#searchInput').dispatchEvent('input');
  await page.waitForTimeout(250);
  const barQ = await readBar();
  check(barQ.row1.join(',') === 'searchInput,reset-filter', `${w}px 상단바: 검색 중 첫 행은 검색창+✕여야 한다 ${JSON.stringify(barQ.row1)}`);
  check(Boolean(barQ.clear) && barQ.clear.height >= 44, `${w}px 상단바: ✕(검색 초기화) 터치 타겟이 너무 작다 (${barQ.clear && Math.round(barQ.clear.height)}px)`);
  check(Boolean(barQ.clear) && barQ.clear.right <= clientW + 1, `${w}px 상단바: ✕(검색 초기화)가 화면 밖으로 나갔다`);
  check(Boolean(barQ.search) && barQ.search.width >= 220, `${w}px 상단바: ✕가 붙어도 검색창이 충분히 넓어야 한다 (${barQ.search && Math.round(barQ.search.width)}px)`);
  await page.locator('.filter-row [data-a="reset-filter"]').click();
  await page.waitForTimeout(150);

  // beta.65: 홈 빠른 버튼 줄은 셋(직원 찾기 · 이력 보기 · 한 명씩 등록) — 좁은 폰에서도 한 줄 높이로, 글자가 두 줄로 꺾이거나 버튼 밖으로 넘치지 않는다.
  //   (처음에는 폭을 똑같이 셋으로 나눠 360px에서 "한 명씩 등 / 록"으로 꺾였다 — 화면을 직접 보고 고침.)
  const quickRow = await page.evaluate(() => [...document.querySelectorAll('.quick-actions .quick-action')].map(b => {
    const r = b.getBoundingClientRect(), cs = getComputedStyle(b), rg = document.createRange(); rg.selectNodeContents(b);
    return { a: b.dataset.a, text: b.innerText.replace(/\s+/g, ' ').trim(), height: r.height, left: r.left, right: r.right,
      slack: b.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - rg.getBoundingClientRect().width, lineEm: rg.getBoundingClientRect().height / parseFloat(cs.fontSize) };
  }));
  check(quickRow.map(q => q.a).join(',') === 'quick-find-emp,quick-history,home-add-employee', `${w}px 홈: 빠른 버튼은 직원 찾기 · 이력 보기 · 한 명씩 등록 순서 ${JSON.stringify(quickRow.map(q => q.a))}`);
  check(quickRow.length === 3 && quickRow[2].text.includes('한 명씩 등록'), `${w}px 홈: 셋째 빠른 버튼 이름은 "한 명씩 등록" ${JSON.stringify(quickRow.map(q => q.text))}`);
  quickRow.forEach(q => {
    check(q.height >= 44 && q.height <= 50, `${w}px 홈: 빠른 버튼 "${q.text}"은 한 줄 높이(44~50px)여야 한다 (${Math.round(q.height)}px)`);
    check(q.lineEm < 1.9 && q.slack >= 0, `${w}px 홈: 빠른 버튼 "${q.text}"의 글자가 버튼 안에 한 줄로 들어가야 한다 (글자 높이 ${q.lineEm.toFixed(2)}줄분 · 여유 ${Math.round(q.slack)}px)`);
    check(q.left >= -1 && q.right <= clientW + 1, `${w}px 홈: 빠른 버튼 "${q.text}"이 화면 밖으로 나갔다`);
  });
  check(new Set(quickRow.map(q => Math.round(q.height))).size === 1, `${w}px 홈: 빠른 버튼 세 개의 높이가 같아야 한다 ${JSON.stringify(quickRow.map(q => Math.round(q.height)))}`);

  const heads = await page.evaluate(() => [...document.querySelectorAll('.group-head')].map(h => {
    const r = h.getBoundingClientRect();
    return { text: h.innerText.replace(/\n/g, ' ').trim(), height: r.height, left: r.left, right: r.right };
  }));
  check(heads.length === 3, `${w}px 홈: 그룹 헤더 3개(${LONG_PUBLIC_TITLE} / 총무부 / 한빛물산)가 렌더되어야 한다 (${heads.length}개)`);
  check(heads.some(h => h.text.startsWith('▶') && /손님 \d+명/.test(h.text)), `${w}px 홈: 접힌 그룹 헤더에 ▶와 인원수가 보여야 한다 ${JSON.stringify(heads.map(h => h.text))}`);
  heads.forEach(h => {
    if (w <= 640) check(h.height >= 48, `${w}px 홈: 그룹 헤더 터치 타겟이 48px 미만 (${Math.round(h.height)}px · "${h.text}")`);
    check(h.right <= clientW + 1 && h.left >= -1, `${w}px 홈: 그룹 헤더가 화면 밖으로 나갔다 ("${h.text}")`);
  });
  // 공공기관 그룹 헤더는 "기관명 부서명" 결합, 회사 그룹은 회사명만 — 좁은 화면에서도 문구가 그대로여야 한다(축약·생략 금지).
  const headTitles = (await page.locator('.group-title').allInnerTexts()).map(t => t.trim());
  check(headTitles.includes(LONG_PUBLIC_TITLE), `${w}px 홈: 공공기관 그룹 헤더는 "기관명 부서명" 결합 라벨이어야 한다 ${JSON.stringify(headTitles)}`);
  check(headTitles.includes('한빛물산'), `${w}px 홈: 회사 그룹 헤더는 회사명만이어야 한다 ${JSON.stringify(headTitles)}`);
  // 정렬(beta.16): ① 공공기관 ② 그 외 전부 한 블록으로 제목 가나다('총무부' < '한빛물산'). 헤더 순서 자체가 계약이다.
  check(headTitles.join('|') === [LONG_PUBLIC_TITLE, '총무부', '한빛물산'].join('|'),
    `${w}px 홈: 그룹 순서는 공공기관 먼저, 그다음 나머지 전부 제목 가나다여야 한다 ${JSON.stringify(headTitles)}`);
  // 긴 결합 제목이 좁은 화면에서 잘리거나 밖으로 밀리지 않아야 한다(줄바꿈은 허용, 생략표는 불가).
  const longHead = await page.evaluate(({ title }) => {
    const el = [...document.querySelectorAll('.group-title')].find(t => t.textContent.trim() === title);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1, left: r.left, right: r.right, text: el.textContent.trim() };
  }, { title: LONG_PUBLIC_TITLE });
  check(Boolean(longHead), `${w}px 홈: 긴 결합 제목 헤더("${LONG_PUBLIC_TITLE}")를 찾지 못했다 ${JSON.stringify(headTitles)}`);
  if (longHead) {
    check(!longHead.clipped, `${w}px 홈: 긴 결합 제목이 잘렸다 ("${longHead.text}")`);
    check(longHead.right <= clientW + 1 && longHead.left >= -1, `${w}px 홈: 긴 결합 제목이 화면 밖으로 나갔다 ("${longHead.text}")`);
  }

  // ── 펼친 뒤에도 가로로 밀리지 않아야 한다(기하 단언은 전부 펼친 상태에서) ──
  await expandHomeGroups(page);
  await noHorizontalOverflow(page, '홈(그룹 펼침)', w);
  const cardCount = await page.locator('.card.employee').count();
  check(cardCount === 3, `${w}px 홈: 그룹을 모두 펼치면 직원 카드 3장이 보여야 한다 (${cardCount}장)`);
  const subs = (await page.locator('.group-sub').allInnerTexts()).map(t => t.trim());
  check(subs.includes('총무부'), `${w}px 홈: 회사 그룹을 펼치면 부서 소제목이 보여야 한다 ${JSON.stringify(subs)}`);

  // ── 직원 이름/부서가 잘리지 않아야 한다(금액도 축약 금지 — 전액 표기) ──
  const clipped = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('.card.employee').forEach(card => {
      ['.name', '.dept', '.bal'].forEach(sel => {
        const el = card.querySelector(sel);
        if (!el) return;
        if (el.scrollWidth > el.clientWidth + 1) out.push(sel + ' → ' + el.textContent.trim());
      });
    });
    return out;
  });
  check(clipped.length === 0, `${w}px 홈: 직원 카드에서 잘린 텍스트 ${JSON.stringify(clipped)}`);

  const balTexts = await page.locator('.card.employee .bal').allInnerTexts();
  check(balTexts.some(t => t.includes('1,234,567원')), `${w}px 홈: 7자리 잔액이 전액(1,234,567원)으로 표기되어야 한다 — 축약 금지`);
  const longCard = page.locator('.card.employee', { hasText: LONG_NAME }).first();
  check((await longCard.innerText()).includes(LONG_PUBLIC_TITLE), `${w}px 홈: 소속+부서 결합 라벨이 그대로 보여야 한다`);

  // ── 카드 행 구성: 폰(≤640)은 2행, 태블릿(768)은 1행 ──
  const rows = await page.evaluate(({ name }) => {
    const card = [...document.querySelectorAll('.card.employee')].find(c => c.innerText.includes(name));
    if (!card) return null;
    const av = card.querySelector('.emp-avatar').getBoundingClientRect();
    const use = card.querySelector('[data-a="use"]').getBoundingClientRect();
    return { avTop: av.top, avBottom: av.bottom, useTop: use.top, useRight: use.right, cardRight: card.getBoundingClientRect().right };
  }, { name: LONG_NAME });
  check(Boolean(rows), `${w}px: 긴 이름 직원 카드를 찾지 못했다`);
  if (rows) {
    if (w <= 640) check(rows.useTop >= rows.avBottom - 1, `${w}px: 폰에서는 [사용] 버튼이 두 번째 줄로 내려가야 한다 (useTop ${rows.useTop} < avatarBottom ${rows.avBottom})`);
    else check(rows.useTop < rows.avBottom, `${w}px: 태블릿에서는 카드가 1행을 유지해야 한다 (2행 규칙이 적용되면 안 됨)`);
    check(rows.useRight <= rows.cardRight + 1, `${w}px: [사용] 버튼이 카드 밖으로 나갔다`);
  }

  // ── beta.27: 🧾 버튼에 "증표" 글자 라벨 ────────────────────────────────────────
  //   아이콘 하나만으로는 무엇인지 알 수 없다는 것이 현장 피드백이었다. 라벨을 붙이되
  //   ① 카드 밖으로 나가지 않고 ② 손가락 표적(44px)을 유지하고 ③ [사용] 버튼과 같은 줄에 남아야 한다
  //   (라벨 때문에 카드가 3행이 되면 폰 2행 계약이 깨진다).
  const rcpt = await page.evaluate(({ name }) => {
    const card = [...document.querySelectorAll('.card.employee')].find(c => c.innerText.includes(name));
    if (!card) return null;
    const btn = card.querySelector('[data-a="receipt"]');
    if (!btn) return null;
    const lbl = btn.querySelector('.rcpt-label');
    const r = btn.getBoundingClientRect(), u = card.querySelector('[data-a="use"]').getBoundingClientRect();
    return {
      label: lbl ? lbl.textContent.trim() : null,
      w: r.width, h: r.height, right: r.right, top: r.top, bottom: r.bottom,
      cardRight: card.getBoundingClientRect().right,
      sameRowAsUse: Math.abs(r.top - u.top) <= 12,
      clipped: btn.scrollWidth > btn.clientWidth + 1 || btn.scrollHeight > btn.clientHeight + 1
    };
  }, { name: LONG_NAME });
  check(Boolean(rcpt), `${w}px 홈: 직원 카드의 🧾 버튼을 찾지 못했다`);
  if (rcpt) {
    check(rcpt.label === '증표', `${w}px 홈: 🧾 버튼에 "증표" 글자 라벨이 있어야 한다 (got ${JSON.stringify(rcpt.label)})`);
    check(!rcpt.clipped, `${w}px 홈: 🧾 버튼 안에서 라벨이 잘렸다 (${Math.round(rcpt.w)}×${Math.round(rcpt.h)})`);
    check(rcpt.h >= 44, `${w}px 홈: 🧾 버튼 터치 타겟이 44px 미만 (${Math.round(rcpt.h)}px)`);
    check(rcpt.right <= rcpt.cardRight + 1, `${w}px 홈: 🧾 버튼이 카드 밖으로 나갔다`);
    check(rcpt.sameRowAsUse, `${w}px 홈: 🧾 버튼과 [사용] 버튼은 같은 줄에 있어야 한다(라벨이 카드를 3행으로 만들면 안 된다)`);
  }

  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-${w}.png`) }).catch(() => {});

  // ── 하단 내비게이션이 화면 안에 있어야 한다 ──
  const nav = await page.locator('.nav').boundingBox();
  check(Boolean(nav) && nav.x >= -1 && nav.x + nav.width <= w + 1, `${w}px: 하단 내비게이션이 화면 밖으로 나갔다 (${nav && (nav.x + nav.width)} > ${w})`);

  // ── 검색 결과 1건 확대 카드(beta.17): 그룹 헤더 없이 한 장만, 긴 이름도 잘리지 않고 화면 안에 ──
  await page.locator('#searchInput').fill('김수한무');
  await page.waitForTimeout(200);
  await noHorizontalOverflow(page, '홈(확대 카드)', w);
  const solo = await page.evaluate(() => {
    const c = document.querySelector('.card.employee.solo');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    const px = sel => parseFloat(getComputedStyle(c.querySelector(sel)).fontSize);
    const clip = sel => { const el = c.querySelector(sel); return el.scrollWidth > el.clientWidth + 1; };
    const use = c.querySelector('[data-a="use"]').getBoundingClientRect();
    return {
      left: r.left, right: r.right,
      nameFont: px('.name'), balFont: px('.bal'),
      clipped: ['.name', '.dept', '.bal'].filter(clip),
      useRight: use.right, useHeight: use.height,
      cards: document.querySelectorAll('.card.employee').length,
      heads: document.querySelectorAll('.group-head').length,
      summaries: document.querySelectorAll('.card.summary').length
    };
  });
  check(Boolean(solo), `${w}px 홈: 검색 결과가 1명이면 확대 카드(.card.employee.solo)가 떠야 한다`);
  if (solo) {
    check(solo.cards === 1 && solo.heads === 0, `${w}px 홈: 확대 카드는 그룹 헤더 없이 한 장만이어야 한다 (카드 ${solo.cards}장 / 헤더 ${solo.heads}개)`);
    check(solo.summaries === 0, `${w}px 홈: 손님에게 보여주는 확대 카드 화면에는 매출 요약(오늘 사용·전체 잔액)이 남으면 안 된다`);
    check(solo.nameFont >= 24 && solo.balFont >= 30, `${w}px 홈: 확대 카드의 이름·잔액이 실제로 커야 한다 (이름 ${solo.nameFont}px / 잔액 ${solo.balFont}px)`);
    check(solo.clipped.length === 0, `${w}px 홈: 확대 카드에서 잘린 텍스트 ${JSON.stringify(solo.clipped)}`);
    check(solo.left >= -1 && solo.right <= clientW + 1, `${w}px 홈: 확대 카드가 화면 밖으로 나갔다`);
    check(solo.useRight <= clientW + 1, `${w}px 홈: 확대 카드의 [사용] 버튼이 화면 밖으로 나갔다`);
    check(solo.useHeight >= 56, `${w}px 홈: 확대 카드의 [사용] 버튼이 커져야 한다 (${Math.round(solo.useHeight)}px)`);
  }

  // ── 사용 등록 모달: 모든 액션 버튼이 화면 안에 있어야 한다(저장 버튼 미노출 회귀 방지) ──
  await page.locator(`[data-a="use"][data-id="r-emp-2"]`).click();
  await page.waitForSelector('#useAmount');
  await noHorizontalOverflow(page, '사용 등록 모달', w);
  // 모달이 열릴 때 커서가 놓이는 곳은 **금액 칸**이어야 한다.
  //   (beta.44에서 빠른 금액 버튼 자체를 없앴지만 이 계약은 남긴다 — 첫 포커스가 버튼이면 Enter 한 번이
  //    곧 저장·덮어쓰기가 되는 사고 경로는 새 버튼이 생기는 순간 되살아난다.) 그리고 커서가 놓인 칸은
  //   어느 폭에서도 화면 안에 있어야 한다 — 보이지 않는 칸에 커서가 있으면 사장님은 무엇을 고치는지 모른다.
  const focusBox = await page.evaluate(() => {
    const ae = document.activeElement;
    if (!ae) return null;
    const r = ae.getBoundingClientRect();
    return { id: ae.id || '', a: (ae.dataset && ae.dataset.a) || '', left: r.left, right: r.right, width: r.width };
  });
  check(Boolean(focusBox) && focusBox.id === 'useAmount', `${w}px 모달: 첫 포커스는 금액 칸이어야 한다 (id="${focusBox && focusBox.id}" data-a="${focusBox && focusBox.a}")`);
  check(Boolean(focusBox) && focusBox.left >= -1 && focusBox.right <= clientW + 1, `${w}px 모달: 포커스된 금액 칸이 화면 밖이다 (${focusBox && Math.round(focusBox.left)}~${focusBox && Math.round(focusBox.right)} / ${clientW})`);
  // beta.44: 빠른 금액 3버튼은 이 모달에서 사라졌다(손님이 서명한 금액을 오탭 한 번으로 덮어쓰는 경로).
  const quick = await page.evaluate(() => document.querySelectorAll('[data-a="fill-use"]').length);
  check(quick === 0, `${w}px 모달: 사용 등록 모달에는 빠른 금액 버튼이 없어야 한다 (${quick}개)`);
  check(!(await page.locator('.modal').innerText()).includes('빠른 금액'), `${w}px 모달: '빠른 금액' 라벨도 남아 있으면 안 된다`);
  // beta.55(A3): 비고·날짜 2열에서 날짜 칸이 자기 칸(그리고 모달 안쪽)을 넘지 않는다 — 크로미움 날짜 칸의 기본 최소 폭(약 154px) 때문에 360px에서 14px 넘쳤다.
  const dateBox = await page.evaluate(() => { const d = document.querySelector('#useDate'); const f = d && d.closest('.field'); const m = document.querySelector('.modal'); if (!d || !f || !m) return null; const dr = d.getBoundingClientRect(), fr = f.getBoundingClientRect(), mr = m.getBoundingClientRect(); return { dr: dr.right, fr: fr.right, inner: mr.right - parseFloat(getComputedStyle(m).paddingRight) }; });
  check(Boolean(dateBox) && dateBox.dr <= dateBox.fr + 1 && dateBox.dr <= dateBox.inner + 1, `${w}px 모달: 날짜 칸이 자기 칸·모달 안쪽을 넘친다 (날짜 오른쪽 ${dateBox && Math.round(dateBox.dr)} / 칸 ${dateBox && Math.round(dateBox.fr)} / 모달 안쪽 ${dateBox && Math.round(dateBox.inner)})`);
  const btns = await page.evaluate(() => [...document.querySelectorAll('.modal-actions button')].map(b => {
    const r = b.getBoundingClientRect();
    return { text: b.innerText.trim(), left: r.left, right: r.right, top: r.top, width: r.width };
  }));
  check(btns.length >= 3, `${w}px 모달: 액션 버튼이 모두 렌더되어야 한다 (${btns.length}개)`);
  check(btns.some(b => b.text === '저장'), `${w}px 모달: [저장] 버튼이 있어야 한다 (beta.44: '서명 후 저장' → '저장')`);
  // 폰(≤640)은 세로 쌓기(column-reverse)라 주 동작 [저장]이 맨 위에 와야 한다. 태블릿은 한 줄 유지.
  const saveBtn = btns.find(b => b.text === '저장');
  const otherBtns = btns.filter(b => b !== saveBtn);
  if (saveBtn && otherBtns.length) {
    if (w <= 640) check(otherBtns.every(b => saveBtn.top <= b.top + 1), `${w}px 모달: [저장]이 다른 버튼보다 위에 있어야 한다 (엄지 근처)`);
    else check(otherBtns.every(b => Math.abs(saveBtn.top - b.top) <= 2), `${w}px 모달: 태블릿에서는 액션 버튼이 한 줄(같은 높이)을 유지해야 한다`);
  }
  const client = await page.evaluate(() => document.documentElement.clientWidth);
  btns.forEach(b => {
    check(b.right <= client + 1, `${w}px 모달: "${b.text}" 버튼 오른쪽 끝(${Math.round(b.right)})이 화면(${client}) 밖이다`);
    check(b.left >= -1, `${w}px 모달: "${b.text}" 버튼 왼쪽 끝이 화면 밖이다`);
    check(b.width > 40, `${w}px 모달: "${b.text}" 버튼이 사실상 보이지 않는 폭(${Math.round(b.width)})이다`);
  });
  await page.locator('.modal-actions [data-a="close-modal"]').click();
  await page.waitForTimeout(80);
  await page.locator('#searchInput').fill('');
  await page.waitForTimeout(120);

  // ── 설정·이력 화면도 가로로 밀리면 안 된다 ──
  await page.locator('[data-a="screen"][data-screen="settings"]').click();
  await page.waitForSelector('.fold-head[data-card="enroll-manual"]');
  await noHorizontalOverflow(page, '설정(접힘)', w);
  // beta.29: 등록·직원 목록 카드도 접힘 — 접힌 헤더의 터치 타겟과 화면 안쪽을 확인한 뒤 펼쳐서 기하를 잰다.
  const foldHeads = await page.evaluate(() => [...document.querySelectorAll('.fold-head')].map(h => {
    const r = h.getBoundingClientRect();
    return { card: h.dataset.card, height: r.height, left: r.left, right: r.right };
  }));
  foldHeads.forEach(h => {
    check(h.height >= 44, `${w}px 설정: 접힘 카드 헤더(${h.card}) 터치 타겟이 너무 작다 (${Math.round(h.height)}px)`);
    check(h.right <= clientW + 1 && h.left >= -1, `${w}px 설정: 접힘 카드 헤더(${h.card})가 화면 밖으로 나갔다`);
  });
  for (const key of ['enroll-auto', 'enroll-manual', 'employees']) {
    const head = page.locator(`.fold-head[data-card="${key}"]`);
    if ((await head.getAttribute('aria-expanded')) === 'false') { await head.click(); await page.waitForTimeout(100); }
  }
  await page.waitForSelector('[data-a="quick-add-employee"]');
  await noHorizontalOverflow(page, '설정(펼침)', w);
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-settings-enroll-${w}.png`), fullPage: true }).catch(() => {});
  // 홈 하단에서 옮겨온 요약(활성 직원 수 · 잔액 합계)이 [손님 목록 관리] 카드 안에서 밀리지 않아야 한다.
  const mgr = await page.evaluate(() => {
    const el = document.querySelector('.mgr-summary');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { text: el.innerText.replace(/\n/g, ' ').trim(), left: r.left, right: r.right, scroll: el.scrollWidth, client: el.clientWidth };
  });
  check(Boolean(mgr), `${w}px 설정: 손님 목록 관리 카드 상단 요약(.mgr-summary)이 있어야 한다`);
  if (mgr) {
    check(mgr.text.includes('손님') && mgr.text.includes('잔액 합계'), `${w}px 설정: 요약 문구가 "손님 N명 · 잔액 합계 X원"이어야 한다 ("${mgr.text}")`);
    check(mgr.right <= clientW + 1 && mgr.left >= -1, `${w}px 설정: 요약이 화면 밖으로 나갔다`);
    check(mgr.scroll <= mgr.client + 1, `${w}px 설정: 요약 텍스트가 잘렸다 (${mgr.scroll} > ${mgr.client})`);
  }
  // ── beta.53: 손님 목록 관리의 직원 행은 기본 한 줄(이름·잔액·[관리 ▸]) ──
  //   개인 손님 20명이 행마다 전화 칸·버튼 4개를 펼쳐 목록이 끝없이 길어지던 현장 보고. 한 줄 행은 화면 안에 들어오고,
  //   잔액은 전액(금전 원장 — 축약 금지)이 보이며, 높이는 72px 이하(20명이면 폰 두어 화면), 터치 타겟은 44px 이상이어야 한다.
  //   가장 긴 이름(LONG_NAME)·7자리 잔액(1,234,567원)이 시드에 있다 — 이름은 말줄임될 수 있지만 잔액·토글은 잘리면 안 된다.
  const empLineMeasure = () => page.evaluate(() => [...document.querySelectorAll('.emp-line-wrap')].map(wrap => {
    const line = wrap.querySelector('.emp-line'), bal = wrap.querySelector('.emp-line-bal'), tog = wrap.querySelector('.emp-line-tog'), rs = wrap.querySelector('[data-a="restore-emp"]');
    const r = wrap.getBoundingClientRect(), lr = line.getBoundingClientRect(), br = bal.getBoundingClientRect(), tr = tog.getBoundingClientRect();
    const rr = rs ? rs.getBoundingClientRect() : null;
    const hb = wrap.querySelector('.hidden-badge'), hr = hb ? hb.getBoundingClientRect() : null;
    return { badge: hr ? { left: hr.left, right: hr.right, width: hr.width, inLine: hr.left >= lr.left - 1 && hr.right <= br.left + 1 } : null, id: line.dataset.id, height: r.height, lineHeight: lr.height, left: r.left, right: r.right, balText: bal.innerText.trim(), balClipped: bal.scrollWidth > bal.clientWidth + 1, balRight: br.right, togRight: tr.right, togLeft: tr.left, togText: tog.innerText.trim(), restore: rr ? { right: rr.right, height: rr.height, width: rr.width } : null };
  }));
  for (let guard = 0; guard < 10; guard += 1) {
    const closed = page.locator('.mgr-head', { hasText: '▶' });
    if (!(await closed.count())) break;
    await closed.first().click();
    await page.waitForTimeout(80);
  }
  const empLines = await empLineMeasure();
  check(empLines.length === SEED_EMPLOYEES.length, `${w}px 설정: 활성 직원마다 한 줄 행이 있어야 한다 (${empLines.length}/${SEED_EMPLOYEES.length})`);
  check(await page.locator('.mgr-body .phone-row').count() === 0, `${w}px 설정: 펼치기 전 한 줄 행에는 전화 칸이 없어야 한다`);
  await noHorizontalOverflow(page, '설정(직원 한 줄 행)', w);
  empLines.forEach(l => {
    check(l.height <= 72, `${w}px 설정: 직원 한 줄 행(${l.id})이 너무 높다 (${Math.round(l.height)}px > 72px)`);
    check(l.lineHeight >= 44, `${w}px 설정: 직원 한 줄 행(${l.id}) 터치 타겟이 너무 작다 (${Math.round(l.lineHeight)}px)`);
    check(l.right <= clientW + 1 && l.left >= -1, `${w}px 설정: 직원 한 줄 행(${l.id})이 화면 밖으로 나갔다`);
    check(!l.balClipped && /^-?[\d,]+원$/.test(l.balText), `${w}px 설정: 한 줄 행 잔액이 전액 보여야 한다 (${l.id} "${l.balText}")`);
    check(l.togRight <= l.right + 1 && l.togText === '관리 ▸', `${w}px 설정: 한 줄 행의 [관리 ▸]가 행 안에 보여야 한다 (${l.id} "${l.togText}")`);
  });
  // 가장 긴 이름의 직원을 펼쳐도(전화 칸·버튼 4개) 가로로 밀리지 않고, 펼친 줄도 [접기 ▾]로 바뀐다.
  await page.locator('[data-a="toggle-emp"][data-id="r-emp-2"]').click();
  await page.waitForTimeout(100);
  await noHorizontalOverflow(page, '설정(직원 행 펼침)', w);
  const openBtns = await page.evaluate(() => [...document.querySelectorAll('.emp-mgr.open .emp-detail button')].map(b => { const r = b.getBoundingClientRect(); return { a: b.dataset.a, right: r.right, left: r.left, height: r.height }; }));
  check(openBtns.length >= 5, `${w}px 설정: 펼친 직원 행에 전화·수정·충전·조정·삭제 버튼이 있어야 한다 (${openBtns.length}개)`);
  openBtns.forEach(b => {
    check(b.right <= clientW + 1 && b.left >= -1, `${w}px 설정: 펼친 행의 [${b.a}] 버튼이 화면 밖이다`);
    check(b.height >= 44, `${w}px 설정: 펼친 행의 [${b.a}] 버튼 터치 타겟이 작다 (${Math.round(b.height)}px)`);
  });
  check((await empLineMeasure()).find(l => l.id === 'r-emp-2').togText === '접기 ▾', `${w}px 설정: 펼친 행의 토글은 [접기 ▾]여야 한다`);
  await page.locator('[data-a="toggle-emp"][data-id="r-emp-2"]').click();
  await page.waitForTimeout(80);
  // 숨김 직원 한 줄 행 — [복원]이 펼치지 않아도 한 줄 안에 보이고, 긴 이름·7자리 잔액과 함께여도 화면 안에 들어온다.
  await page.evaluate(({ t, name }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('prepaid-ledger-db');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction(['employees', 'transactions'], 'readwrite');
      tx.objectStore('employees').put({ id: 'r-emp-h', org: '개인', orgKind: '', dept: '', name, note: '', isDeleted: true, phone: '', phoneConsent: false, yearMonth: '', createdAt: t, updatedAt: t });
      tx.objectStore('transactions').put({ id: 'r-tx-h', employeeId: 'r-emp-h', type: 'open', amount: 1234567, beforeBalance: 0, afterBalance: 1234567, reason: '초기 선입금 등록', note: '', targetTransactionId: null, signatureData: '', signatureHash: '', txHash: '', prevHash: '', createdAt: t });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
  }), { t: Date.now(), name: LONG_NAME + '숨김' });
  await page.reload({ waitUntil: 'load' });
  await unlock(page);
  await page.locator('[data-a="screen"][data-screen="settings"]').click();
  {
    const head = page.locator('.fold-head[data-card="employees"]');
    if ((await head.getAttribute('aria-expanded')) === 'false') { await head.click(); await page.waitForTimeout(100); }
  }
  if (!(await page.locator('[data-a="toggle-emp"][data-id="r-emp-h"]').count())) await page.locator('.mgr-head', { hasText: '삭제한 직원' }).click();
  await page.waitForTimeout(100);
  await noHorizontalOverflow(page, '설정(숨김 직원 한 줄 행)', w);
  {
    const h = (await empLineMeasure()).find(l => l.id === 'r-emp-h');
    check(Boolean(h && h.restore), `${w}px 설정: 숨김 직원 한 줄 행에 [복원]이 바로 보여야 한다`);
    if (h && h.restore) {
      check(h.restore.right <= clientW + 1 && h.restore.height >= 44 && h.restore.width > 40, `${w}px 설정: 숨김 직원 [복원]이 화면 안의 44px 이상 버튼이어야 한다 (${JSON.stringify(h.restore)})`);
      check(Boolean(h.badge) && h.badge.inLine && h.badge.width > 20, `${w}px 설정: 숨김 직원 한 줄 행의 [숨김] 배지가 잘리지 않고 보여야 한다 (${JSON.stringify(h.badge)})`);
      check(h.height <= 72 && !h.balClipped && h.togRight <= h.restore.right, `${w}px 설정: 숨김 직원 한 줄 행이 72px 안에서 잔액을 다 보여야 한다 (${Math.round(h.height)}px "${h.balText}")`);
    }
  }
  // 다음 절은 이 숨김 직원이 없는 데이터를 전제로 한다 — 지우고 진행한다(다음 절이 다시 reload한다).
  await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('prepaid-ledger-db');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction(['employees', 'transactions'], 'readwrite');
      tx.objectStore('employees').delete('r-emp-h');
      tx.objectStore('transactions').delete('r-tx-h');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.locator('[data-a="screen"][data-screen="history"]').click();
  await page.waitForTimeout(120);
  await noHorizontalOverflow(page, '이력', w);

  // ── 제목이 겹치는 그룹(공공기관 결합 라벨 vs 레거시 합성 부서명이 글자까지 똑같은 경우)은 종류 꼬리표가 붙어
  //    제목이 더 길어진다. 좁은 화면에서 그 최악 길이의 제목이 화면 밖으로 밀리거나 잘리지 않아야 한다.
  await page.evaluate(({ t, dupDept }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('prepaid-ledger-db');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['employees', 'transactions'], 'readwrite');
      tx.objectStore('employees').put({ id: 'r-emp-4', org: '', orgKind: '', dept: dupDept, name: '박지훈', note: '', isDeleted: false, phone: '', phoneConsent: false, yearMonth: '', createdAt: t, updatedAt: t });
      tx.objectStore('transactions').put({ id: 'r-tx-9', employeeId: 'r-emp-4', type: 'open', amount: 9000, beforeBalance: 0, afterBalance: 9000, reason: '초기 선입금 등록', note: '', targetTransactionId: null, signatureData: '', signatureHash: '', txHash: '', prevHash: '', createdAt: t });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
  }), { t: Date.now(), dupDept: LONG_PUBLIC_TITLE });
  await page.reload({ waitUntil: 'load' });
  await unlock(page);
  await noHorizontalOverflow(page, '홈(제목 구분자)', w);
  const dupTitles = (await page.locator('.group-title').allInnerTexts()).map(t => t.trim());
  check(dupTitles.includes(`${LONG_PUBLIC_TITLE} (공공기관)`), `${w}px 홈: 제목이 겹치는 공공기관 그룹은 "제목 (공공기관)"이어야 한다 ${JSON.stringify(dupTitles)}`);
  check(dupTitles.includes(`${LONG_PUBLIC_TITLE} (소속 없음)`), `${w}px 홈: 제목이 겹치는 무소속 그룹은 "제목 (소속 없음)"이어야 한다 ${JSON.stringify(dupTitles)}`);
  check(new Set(dupTitles).size === dupTitles.length, `${w}px 홈: 그룹 제목이 서로 같으면 구분할 수 없다 ${JSON.stringify(dupTitles)}`);
  const dupHeads = await page.evaluate(() => [...document.querySelectorAll('.group-head')].map(h => {
    const r = h.getBoundingClientRect(), t = h.querySelector('.group-title');
    return { text: t ? t.textContent.trim() : '', left: r.left, right: r.right, clipped: t ? (t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1) : false };
  }));
  dupHeads.forEach(h => {
    check(h.right <= clientW + 1 && h.left >= -1, `${w}px 홈: 구분자가 붙은 그룹 헤더가 화면 밖으로 나갔다 ("${h.text}")`);
    check(!h.clipped, `${w}px 홈: 구분자가 붙은 그룹 제목이 잘렸다 ("${h.text}")`);
  });


  // ── 손님 화면(beta.18): 검색창·결과 행·확인 카드·최근 5건·버튼이 4개 뷰포트에서 온전해야 한다 ──
  //    손님이 직접 만지는 유일한 화면이라 터치 타겟(48px+)과 비잘림이 특히 중요하다.
  await page.locator('[data-a="hand-to-customer"]').click();
  await page.waitForSelector('.cust-screen');
  await noHorizontalOverflow(page, '손님 화면(검색)', w);
  const custSearch = await page.evaluate(() => {
    const i = document.querySelector('#custSearchInput');
    const owner = document.querySelector('[data-a="lock-to-pin"]');
    if (!i) return null;
    const r = i.getBoundingClientRect(), o = owner.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width, height: r.height, ownerTop: o.top, ownerHeight: o.height, rows: document.querySelectorAll('.cust-row').length };
  });
  check(Boolean(custSearch), `${w}px 손님 화면: 검색창(#custSearchInput)이 렌더되어야 한다`);
  if (custSearch) {
    check(custSearch.rows === 0, `${w}px 손님 화면: 이름을 입력하기 전에는 아무도 보이면 안 된다 (${custSearch.rows}행)`);
    check(custSearch.height >= 48, `${w}px 손님 화면: 검색창 터치 타겟이 작다 (${Math.round(custSearch.height)}px)`);
    check(custSearch.width >= 280, `${w}px 손님 화면: 검색창이 충분히 넓어야 한다 (${Math.round(custSearch.width)}px)`);
    check(custSearch.left >= -1 && custSearch.right <= clientW + 1, `${w}px 손님 화면: 검색창이 화면 밖으로 나갔다`);
  }
  // 결과 행 — 긴 "기관명 부서명" 라벨 + 긴 이름이 함께 있어도 잘리거나 밀리면 안 된다.
  await page.locator('#custSearchInput').fill('김');
  await page.waitForTimeout(200);
  await noHorizontalOverflow(page, '손님 화면(결과)', w);
  const custRows = await page.evaluate(() => [...document.querySelectorAll('.cust-row')].map(el => {
    const r = el.getBoundingClientRect();
    const clip = sel => { const t = el.querySelector(sel); return t ? (t.scrollWidth > t.clientWidth + 1) : false; };
    return { text: el.innerText.replace(/\n/g, ' ').trim(), height: r.height, left: r.left, right: r.right, clipped: ['.cust-row-label', '.cust-row-name'].filter(clip) };
  }));
  check(custRows.length === 2, `${w}px 손님 화면: '김' 검색은 2명(김민수·긴 이름)을 내놓아야 한다 (${custRows.length}행)`);
  custRows.forEach(r => {
    check(r.height >= 48, `${w}px 손님 화면: 결과 행 터치 타겟이 48px 미만 (${Math.round(r.height)}px · "${r.text}")`);
    check(r.left >= -1 && r.right <= clientW + 1, `${w}px 손님 화면: 결과 행이 화면 밖으로 나갔다 ("${r.text}")`);
    check(r.clipped.length === 0, `${w}px 손님 화면: 결과 행에서 잘린 텍스트 ${JSON.stringify(r.clipped)} ("${r.text}")`);
  });
  check(!/\d{1,3},\d{3}원/.test(custRows.map(r => r.text).join(' ')), `${w}px 손님 화면: 결과 행에는 잔액이 절대 보이면 안 된다`);

  // 확인 카드 — [네, 맞아요]/[아니요] 두 버튼 모두 큰 터치 타겟이어야 한다.
  await page.locator('#custSearchInput').fill('김수한무');
  await page.waitForSelector('.cust-ask');
  await noHorizontalOverflow(page, '손님 화면(확인 카드)', w);
  const custConfirm = await page.evaluate(() => {
    const card = document.querySelector('.cust-card'), r = card.getBoundingClientRect();
    const name = card.querySelector('.cust-name');
    return {
      left: r.left, right: r.right,
      nameClipped: name.scrollWidth > name.clientWidth + 1,
      buttons: [...card.querySelectorAll('.cust-actions button')].map(b => { const q = b.getBoundingClientRect(); return { text: b.innerText.trim(), height: q.height, left: q.left, right: q.right }; })
    };
  });
  check(custConfirm.left >= -1 && custConfirm.right <= clientW + 1, `${w}px 손님 화면: 확인 카드가 화면 밖으로 나갔다`);
  check(!custConfirm.nameClipped, `${w}px 손님 화면: 확인 카드의 이름이 잘렸다`);
  check(custConfirm.buttons.length === 2, `${w}px 손님 화면: 확인 카드에는 [네, 맞아요]/[아니요] 두 버튼이 있어야 한다 (${custConfirm.buttons.length}개)`);
  custConfirm.buttons.forEach(b => {
    check(b.height >= 48, `${w}px 손님 화면: 확인 버튼 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
    check(b.left >= -1 && b.right <= clientW + 1, `${w}px 손님 화면: 확인 버튼 "${b.text}"이(가) 화면 밖이다`);
  });

  // beta.24: [네, 맞아요]는 **요청 작성 화면**으로 곧장 간다 — 그 전에 확인 카드 다음이 무엇인지부터 못 박는다.
  await page.locator('[data-a="cust-confirm"]').click();
  await page.waitForSelector('#custAmountInput');
  await noHorizontalOverflow(page, '손님 화면(본인 확인 직후)', w);
  const straightToCompose = await page.evaluate(() => ({
    hasAmount: !!document.querySelector('#custAmountInput'),
    hasCanvas: !!document.querySelector('.cust-sig #signCanvas'),
    hasBalScreen: !!document.querySelector('.cust-bal'),
    links: [...document.querySelectorAll('.cust-links button')].map(b => { const r = b.getBoundingClientRect(); return { text: b.innerText.replace(/\n/g, ' ').trim(), height: r.height, left: r.left, right: r.right, clipped: b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1 }; })
  }));
  check(straightToCompose.hasAmount && straightToCompose.hasCanvas, `${w}px 손님 화면: [네, 맞아요] 직후 곧바로 금액칸+서명판이 떠야 한다(중간 잔액 화면 경유 금지)`);
  check(!straightToCompose.hasBalScreen, `${w}px 손님 화면: 본인 확인 직후 화면은 잔액 화면이 아니어야 한다`);
  check(straightToCompose.links.length === 2, `${w}px 손님 요청 화면: 보조 링크 2개(최근 내역·사장님 부르기)가 있어야 한다 (${straightToCompose.links.length}개)`);
  straightToCompose.links.forEach(b => {
    check(b.height >= 48, `${w}px 손님 요청 화면: 보조 링크 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
    check(b.left >= -1 && b.right <= clientW + 1, `${w}px 손님 요청 화면: 보조 링크 "${b.text}"이(가) 화면 밖이다`);
    check(!b.clipped, `${w}px 손님 요청 화면: 보조 링크 "${b.text}" 라벨이 잘렸다`);
  });

  // 상세 화면(선택) — 7자리 잔액 전액 표기 + 최근 거래 슬림 행(서명 이미지 없음) + 세 버튼.
  //   beta.24부터 이 화면은 [최근 사용 내역 보기]로만 열린다(필수 단계가 아니다).
  //   beta.25: **초안(금액)을 든 채로** 들어간다 — 그것이 실제 왕복 경로이고, beta.24에서 버튼 3개가
  //   전부 접힘 아래로 사라졌던 바로 그 상태다(거래 5건 + 초안 안내 한 줄이 함께 있는 최악 높이).
  await page.locator('#custAmountInput').fill('12000');
  await page.waitForTimeout(120);
  await page.locator('[data-a="cust-history"]').click();
  await page.waitForSelector('.cust-bal');
  await noHorizontalOverflow(page, '손님 화면(최근 내역)', w);
  const custSelf = await page.evaluate(() => {
    const card = document.querySelector('.cust-card');
    const bal = card.querySelector('.cust-bal');
    const br = bal.getBoundingClientRect();
    return {
      balText: bal.textContent.trim(), balFont: parseFloat(getComputedStyle(bal).fontSize),
      balClipped: bal.scrollWidth > bal.clientWidth + 1, balLeft: br.left, balRight: br.right,
      imgs: card.querySelectorAll('img').length,
      txs: [...card.querySelectorAll('.cust-tx')].map(t => { const r = t.getBoundingClientRect(); return { left: r.left, right: r.right, clipped: t.scrollWidth > t.clientWidth + 1 }; }),
      buttons: [...card.querySelectorAll('.cust-actions button')].map(b => { const q = b.getBoundingClientRect(); return { text: b.innerText.trim(), height: q.height, left: q.left, right: q.right }; })
    };
  });
  check(custSelf.balText.includes('1,234,567원'), `${w}px 손님 화면: 7자리 잔액이 전액으로 표기되어야 한다 (got "${custSelf.balText}")`);
  check(!custSelf.balClipped, `${w}px 손님 화면: 잔액이 잘렸다 ("${custSelf.balText}")`);
  check(custSelf.balLeft >= -1 && custSelf.balRight <= clientW + 1, `${w}px 손님 화면: 잔액이 화면 밖으로 나갔다`);
  check(custSelf.balFont >= 30, `${w}px 손님 화면: 잔액 글자가 충분히 커야 한다 (${custSelf.balFont}px)`);
  check(custSelf.imgs === 0, `${w}px 손님 화면: 손님 화면에는 서명 이미지가 절대 없어야 한다 (${custSelf.imgs}장)`);
  check(custSelf.txs.length >= 1 && custSelf.txs.length <= 5, `${w}px 손님 화면: 최근 거래는 1~5건이어야 한다 (${custSelf.txs.length}건)`);
  custSelf.txs.forEach((t, i) => {
    check(t.left >= -1 && t.right <= clientW + 1, `${w}px 손님 화면: 최근 거래 ${i + 1}행이 화면 밖으로 나갔다`);
    check(!t.clipped, `${w}px 손님 화면: 최근 거래 ${i + 1}행이 잘렸다`);
  });
  // beta.24: 상세 화면의 갈림길 셋 — [사용 요청 계속하기](작성하던 요청으로 복귀) · [사장님 부르기](A) · [처음으로].
  check(custSelf.buttons.length === 3, `${w}px 손님 화면: 상세 화면에는 [사용 요청 계속하기]/[사장님 부르기]/[처음으로] 세 버튼이 있어야 한다 (${custSelf.buttons.length}개)`);
  check(custSelf.buttons[0] && custSelf.buttons[0].text === '사용 요청 계속하기', `${w}px 손님 화면: 첫 버튼은 [사용 요청 계속하기]여야 한다 (got "${custSelf.buttons[0] && custSelf.buttons[0].text}")`);
  // 왕복 보존 계약을 손님에게 알리는 한 줄이 이 화면에 있어야 한다(없으면 서명한 줄 알고 제출한다).
  const draftNote = await page.evaluate(() => {
    const el = document.querySelector('.cust-draft-note');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { text: el.innerText.replace(/\n/g, ' ').trim(), left: r.left, right: r.right, clipped: el.scrollWidth > el.clientWidth + 1 };
  });
  check(Boolean(draftNote) && draftNote.text.includes('서명만 다시'), `${w}px 손님 화면: 상세 화면은 "돌아가면 서명만 다시"를 알려야 한다 (got ${JSON.stringify(draftNote && draftNote.text)})`);
  check(Boolean(draftNote) && draftNote.text.includes('금액은 그대로'), `${w}px 손님 화면: 초안을 들고 들어왔으면 "금액은 그대로"라고 말해야 한다 (got ${JSON.stringify(draftNote && draftNote.text)})`);
  if (draftNote) {
    check(draftNote.left >= -1 && draftNote.right <= clientW + 1, `${w}px 손님 화면: 보존 계약 안내가 화면 밖으로 나갔다`);
    check(!draftNote.clipped, `${w}px 손님 화면: 보존 계약 안내가 잘렸다`);
  }
  // ── beta.25 HIGH-1 회귀: 상세 화면도 **스크롤 없이** 버튼 줄까지 보여야 한다 ──────────
  await detailFitsInFirstViewport(page, `${w}px`);
  custSelf.buttons.forEach(b => {
    check(b.height >= 48, `${w}px 손님 화면: 버튼 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
    check(b.left >= -1 && b.right <= clientW + 1, `${w}px 손님 화면: 버튼 "${b.text}"이(가) 화면 밖이다`);
  });
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-customer-${w}.png`) }).catch(() => {});

  // ── 요청 작성 화면(beta.22): 금액 입력 **+** 서명이 한 화면 ────────────────────
  //    손님이 직접 숫자를 치고 손가락으로 서명하는, 이 앱에서 손님 손이 가장 오래 머무는 화면이다.
  //    7자리 잔액(1,234,567원)을 가진 시드로 들어오므로 큰 숫자가 잘리기 가장 쉬운 조건이기도 하다.
  //    beta.22에서 두 화면이 하나가 되면서 세로가 길어졌다 — 좁은 폰에서 무엇 하나 잘리거나
  //    화면 밖으로 밀려나지 않는지, 그리고 가로 스크롤이 절대 생기지 않는지가 이 절의 핵심이다.
  // [사용 요청 계속하기]로 요청 작성 화면에 되돌아온다(왕복의 반대 방향).
  await page.locator('[data-a="cust-request"]').click();
  await page.waitForSelector('#custAmountInput');
  await page.waitForSelector('.cust-sig #signCanvas');
  // 왕복 보존 계약 — 상세 화면이 약속한 대로 금액이 그대로 돌아와야 한다. 확인한 뒤 비우고 아래 검사를 이어간다.
  check((await page.locator('#custAmountInput').inputValue()) === '12000', `${w}px 손님 요청 화면: 상세 화면을 다녀와도 적어 둔 금액은 그대로여야 한다`);
  await page.locator('#custAmountInput').fill('');
  await page.waitForTimeout(150);
  await noHorizontalOverflow(page, '손님 요청 화면', w);
  const amtView = await page.evaluate(() => {
    const bal = document.querySelector('.cust-req-bal'), input = document.querySelector('#custAmountInput');
    const br = bal.getBoundingClientRect(), ir = input.getBoundingClientRect();
    return {
      balFont: parseFloat(getComputedStyle(bal).fontSize), balLeft: br.left, balRight: br.right,
      inputHeight: ir.height, inputLeft: ir.left, inputRight: ir.right, inputWidth: ir.width,
      inputFont: parseFloat(getComputedStyle(input).fontSize),
      balText: bal.innerText.trim(),
      balClipped: bal.scrollWidth > bal.clientWidth + 1,
      quick: [...document.querySelectorAll('.cust-req-quick button')].map(b => { const r = b.getBoundingClientRect(); return { text: b.innerText.trim(), height: r.height, left: r.left, right: r.right, clipped: b.scrollWidth > b.clientWidth + 1 }; }),
      actions: [...document.querySelectorAll('.cust-actions button')].map(b => { const r = b.getBoundingClientRect(); return { text: b.innerText.trim(), height: r.height, left: r.left, right: r.right }; })
    };
  });
  // beta.44: 금액 안내는 '잔액 N원이 남아있어요' 한 줄이고, 그것이 이 화면에서 가장 큰 글자다.
  check(amtView.balText === '잔액 1,234,567원이 남아있어요', `${w}px 손님 금액 화면: 잔액 한 줄이 그대로 보여야 한다 (got "${amtView.balText.replace(/\n/g, ' ')}")`);
  check(amtView.balFont >= 20, `${w}px 손님 금액 화면: 잔액 글자가 충분히 커야 한다 (${amtView.balFont}px)`);
  check(amtView.balFont >= amtView.inputFont, `${w}px 손님 금액 화면: 잔액 줄이 입력 글자보다 작으면 안 된다 (${amtView.balFont} vs ${amtView.inputFont})`);
  check(amtView.balLeft >= -1 && amtView.balRight <= clientW + 1, `${w}px 손님 금액 화면: 잔액 줄이 화면 밖으로 나갔다`);
  check(amtView.inputHeight >= 48, `${w}px 손님 금액 화면: 입력창 터치 타겟이 작다 (${Math.round(amtView.inputHeight)}px)`);
  check(amtView.inputWidth >= 240, `${w}px 손님 금액 화면: 입력창이 충분히 넓어야 한다 (${Math.round(amtView.inputWidth)}px)`);
  check(amtView.inputLeft >= -1 && amtView.inputRight <= clientW + 1, `${w}px 손님 금액 화면: 입력창이 화면 밖으로 나갔다`);
  check(!amtView.balClipped, `${w}px 손님 금액 화면: 잔액 안내가 잘렸다`);
  check(amtView.quick.length === 3, `${w}px 손님 금액 화면: 빠른 금액 3개가 있어야 한다 (${amtView.quick.length}개)`);
  amtView.quick.forEach(b => {
    check(b.height >= 48, `${w}px 손님 금액 화면: 빠른 금액 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
    check(b.left >= -1 && b.right <= clientW + 1, `${w}px 손님 금액 화면: 빠른 금액 "${b.text}"이(가) 화면 밖이다`);
    check(!b.clipped, `${w}px 손님 금액 화면: 빠른 금액 "${b.text}" 라벨이 잘렸다`);
  });
  // 버튼은 이제 셋이다 — 통합 화면의 끝은 [사장님 확인 받기]·[지우고 다시]·[처음으로]다(beta.24: [뒤로]는 사라졌다).
  check(amtView.actions.length === 3, `${w}px 손님 요청 화면: [사장님 확인 받기]/[지우고 다시]/[처음으로] 세 버튼이어야 한다 (${amtView.actions.length}개)`);
  check(amtView.actions[2] && amtView.actions[2].text === '처음으로', `${w}px 손님 요청 화면: 마지막 버튼은 [처음으로]여야 한다 (got "${amtView.actions[2] && amtView.actions[2].text}")`);
  check(amtView.actions[0] && amtView.actions[0].text === '사장님 확인 받기', `${w}px 손님 요청 화면: 첫 버튼은 [사장님 확인 받기]여야 한다 (got "${amtView.actions[0] && amtView.actions[0].text}")`);
  amtView.actions.forEach(b => {
    check(b.height >= 48, `${w}px 손님 요청 화면: 버튼 "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
    check(b.left >= -1 && b.right <= clientW + 1, `${w}px 손님 요청 화면: 버튼 "${b.text}"이(가) 화면 밖이다`);
  });

  // ── 캔버스도 같은 화면 안에 있다 — 금액 칸 아래, 버튼 위 ────────────────────
  //    캔버스가 충분히 크고(어르신이 손가락으로 이름을 쓴다) 화면 밖으로 나가지 않아야 한다.
  const signView = await page.evaluate(() => {
    const box = document.querySelector('.cust-sig'), canvas = document.querySelector('#signCanvas');
    const br = box.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
    const amt = document.querySelector('.cust-req-bal'), input = document.querySelector('#custAmountInput');
    const title = document.querySelector('.cust-sign-title');
    const submit = document.querySelector('[data-a="cust-sign-submit"]');
    return {
      boxLeft: br.left, boxRight: br.right,
      canvasW: cr.width, canvasH: cr.height, canvasLeft: cr.left, canvasRight: cr.right, canvasTop: cr.top, canvasBottom: cr.bottom,
      backingW: canvas.width, backingH: canvas.height,
      amtText: amt.textContent.trim(), amtClipped: amt.scrollWidth > amt.clientWidth + 1,
      inputBottom: input.getBoundingClientRect().bottom,
      titleText: title ? title.innerText.trim() : '', titleClipped: title ? title.scrollWidth > title.clientWidth + 1 : false,
      submitTop: submit.getBoundingClientRect().top,
      actions: [...document.querySelectorAll('.cust-actions button')].map(b => { const r = b.getBoundingClientRect(); return { text: b.innerText.trim(), height: r.height, left: r.left, right: r.right, clipped: b.scrollWidth > b.clientWidth + 1 }; })
    };
  });
  check(signView.amtText === '잔액 1,234,567원이 남아있어요', `${w}px 손님 요청 화면: 잔액 한 줄이 서명판 위에 그대로 있어야 한다 (got "${signView.amtText}")`);
  check(!signView.amtClipped, `${w}px 손님 요청 화면: 잔액 줄이 잘렸다`);
  // beta.44: 서명 안내는 "서명하고 다음에 무엇을 누르는지"까지 말한다 — 손님이 서명만 하고 멈추던 자리다.
  check(signView.titleText.replace(/\s+/g, ' ') === '여기에 서명하시고, 사장님 확인받기를 클릭해주세요', `${w}px 손님 요청 화면: 서명 안내 문구가 달라졌다 (got "${signView.titleText}")`);
  check(!signView.titleClipped, `${w}px 손님 요청 화면: 서명 안내 문구가 잘렸다`);
  // 배치 순서 — 금액 칸 → 캔버스 → 버튼. 이 순서가 뒤집히면 손님이 서명부터 하고 금액을 못 찾는다.
  check(signView.inputBottom <= signView.canvasTop + 1, `${w}px 손님 요청 화면: 서명 캔버스는 금액 칸 아래에 와야 한다 (input ${Math.round(signView.inputBottom)} / canvas ${Math.round(signView.canvasTop)})`);
  check(signView.canvasBottom <= signView.submitTop + 1, `${w}px 손님 요청 화면: [사장님 확인 받기]는 캔버스 아래에 와야 한다`);
  // beta.23: 서명판 높이는 뷰포트 비례(clamp(120px,20dvh,170px), 태블릿 220px)다 — 최소 보장선은 120px.
  check(signView.canvasH >= 120, `${w}px 손님 요청 화면: 서명 캔버스가 너무 낮다 (${Math.round(signView.canvasH)}px)`);
  if (w >= 768) check(signView.canvasH >= 200, `${w}px(태블릿) 손님 요청 화면: 태블릿에서는 서명판이 더 커야 한다 (${Math.round(signView.canvasH)}px)`);
  check(signView.canvasW >= 240, `${w}px 손님 요청 화면: 서명 캔버스가 너무 좁다 (${Math.round(signView.canvasW)}px)`);
  check(signView.canvasLeft >= -1 && signView.canvasRight <= clientW + 1, `${w}px 손님 요청 화면: 서명 캔버스가 화면 밖으로 나갔다`);
  check(signView.boxLeft >= -1 && signView.boxRight <= clientW + 1, `${w}px 손님 요청 화면: 서명 상자가 화면 밖으로 나갔다`);
  // 캔버스 백킹 스토어가 CSS 크기 × DPR로 맞춰져야 흐릿하지 않고, 좌표도 어긋나지 않는다(initSignPad 계약).
  check(Math.abs(signView.backingW - signView.canvasW * 2) <= 2, `${w}px 손님 요청 화면: 캔버스 해상도가 화면 크기와 어긋났다 (backing ${signView.backingW} vs css ${Math.round(signView.canvasW)}×2)`);
  check(Math.abs(signView.backingH - signView.canvasH * 2) <= 2, `${w}px 손님 요청 화면: 캔버스 세로 해상도가 어긋났다 (backing ${signView.backingH} vs css ${Math.round(signView.canvasH)}×2)`);
  signView.actions.forEach(b => {
    check(!b.clipped, `${w}px 손님 요청 화면: 버튼 "${b.text}" 라벨이 잘렸다`);
  });
  // ── beta.23 최우선 회귀: **스크롤 없이** 한 화면에 다 들어와야 한다 ─────────────────
  //   beta.22의 이 자리는 scrollIntoView로 버튼을 끌어올린 **뒤에** 재는 관대한 검사였다.
  //   그래서 "iPhone 13에서 [사장님 확인 받기]가 화면 밖 174px 아래"인 상태가 그대로 통과했다.
  //   어르신 손님은 화면을 밀어 버튼을 찾지 않는다 — 보이지 않으면 그 자리에서 멈춘다.
  //   → 기준을 초기 뷰포트(scrollY=0)로 되돌린다. 금액 칸 · 서명판 **전체** · 버튼 **셋 다**가 대상이다.
  const fitClean = await fitsInFirstViewport(page, `${w}px`);
  // ── beta.25(L4): **오류가 떠 있는 상태**에서도 같은 계약이다 ─────────────────────────
  //   beta.24에서는 오류 한 줄이 나타날 때만 자리를 차지해(23px) 화면 전체가 아래로 밀렸다.
  //   여유가 6~15px까지 떨어졌고 둘 다 뜨면 -7px, 즉 [사장님 확인 받기]가 접힘 아래로 사라졌다 —
  //   손님이 "잔액보다 많아요"를 읽는 바로 그 순간에 고칠 버튼이 없어지는 셈이다.
  //   → 오류 줄은 항상 자리를 잡고 있어야 하고(배치 이동 0), 그 상태에서도 전부 화면 안이어야 한다.
  const submitTop = () => page.evaluate(() => Math.round(document.querySelector('[data-a="cust-sign-submit"]').getBoundingClientRect().top));
  const cleanTop = await submitTop();
  await page.locator('#custAmountInput').fill('99999999');
  await page.waitForTimeout(150);
  check((await page.locator('#custAmtErr').innerText()).includes('잔액보다 많아요'), `${w}px 손님 요청 화면: 잔액 초과는 금액 칸 바로 위에서 말해야 한다`);
  await fitsInFirstViewport(page, `${w}px(잔액 초과 오류)`);
  check(Math.abs((await submitTop()) - cleanTop) <= 1, `${w}px 손님 요청 화면: 잔액 초과 오류가 떴다고 [사장님 확인 받기]가 움직이면 안 된다 (${cleanTop} → ${await submitTop()})`);
  // ── beta.48(사용자 지시): 잔액 초과로 버튼이 막히면 **버튼 바로 위에서도** 말한다 ────────────
  //   현장 보고: 위쪽 작은 한 줄뿐이라, 시선과 손가락이 [사장님 확인 받기]에 가 있는 손님에게는
  //   "눌러도 아무 일이 없는 버튼"으로 보였다. 두 줄이 동시에 차는 이 상태에서도 접힘 계약과
  //   "오류가 떴다고 버튼이 움직이지 않는다" 계약은 그대로 지켜져야 한다(= 오류 문구는 한 줄에 들어온다).
  await page.locator('[data-a="cust-sign-submit"]').click();
  await page.waitForTimeout(180);
  const overErr = await page.evaluate(() => ({
    top: document.querySelector('#custAmtErr').innerText.trim(),
    bottom: document.querySelector('#custSignErr').innerText.trim(),
    inputErr: document.querySelector('#custAmountInput').classList.contains('err'),
    fontPx: Math.round(parseFloat(getComputedStyle(document.querySelector('#custSignErr')).fontSize))
  }));
  check(overErr.bottom.includes('잔액보다 많아요'), `${w}px 손님 요청 화면: 잔액 초과로 막히면 버튼 바로 위 오류 줄에도 같은 문구가 떠야 한다 (got ${JSON.stringify(overErr.bottom)})`);
  check(overErr.bottom === overErr.top, `${w}px 손님 요청 화면: 위·아래 오류 문구는 같아야 한다 (${JSON.stringify(overErr.top)} vs ${JSON.stringify(overErr.bottom)})`);
  check(/1,234,567원/.test(overErr.bottom), `${w}px 손님 요청 화면: 잔액 초과 안내는 "얼마까지 되는지"(잔액)를 함께 말해야 한다 (got ${JSON.stringify(overErr.bottom)})`);
  check(overErr.inputErr, `${w}px 손님 요청 화면: 잔액 초과면 금액 입력칸 테두리도 danger 색이어야 한다`);
  check(overErr.fontPx >= 15, `${w}px 손님 요청 화면: 오류 글자는 15px 이상이어야 한다 (got ${overErr.fontPx}px)`);
  await fitsInFirstViewport(page, `${w}px(잔액 초과 제출)`);
  check(Math.abs((await submitTop()) - cleanTop) <= 1, `${w}px 손님 요청 화면: 오류가 두 줄 모두 떠도 [사장님 확인 받기]는 움직이면 안 된다 (${cleanTop} → ${await submitTop()})`);
  await page.locator('#custAmountInput').fill('9000');
  await page.waitForTimeout(120);
  // 금액을 고치면 두 줄과 빨간 테두리가 **그 자리에서** 함께 걷힌다(부분 갱신 — 전체 render 금지 구간).
  const fixed = await page.evaluate(() => ({
    top: document.querySelector('#custAmtErr').innerText.trim(),
    bottom: document.querySelector('#custSignErr').innerText.trim(),
    inputErr: document.querySelector('#custAmountInput').classList.contains('err')
  }));
  check(fixed.top === '' && fixed.bottom === '' && !fixed.inputErr,
    `${w}px 손님 요청 화면: 금액을 고치면 두 오류 줄과 빨간 테두리가 함께 사라져야 한다 (${JSON.stringify(fixed)})`);
  await page.locator('[data-a="cust-sign-submit"]').click();
  await page.waitForTimeout(180);
  check((await page.locator('#custSignErr').innerText()).includes('서명'), `${w}px 손님 요청 화면: 서명 누락은 캔버스 바로 아래에서 말해야 한다`);
  await fitsInFirstViewport(page, `${w}px(서명 누락 오류)`);
  check(Math.abs((await submitTop()) - cleanTop) <= 1, `${w}px 손님 요청 화면: 서명 누락 오류가 떴다고 버튼이 움직이면 안 된다 (${cleanTop} → ${await submitTop()})`);
  check(fitClean.slack >= 30, `${w}px 손님 요청 화면: 오류 없는 상태의 여유가 ${fitClean.slack}px뿐이다`);
  await page.locator('#custAmountInput').fill('');
  await page.waitForTimeout(150);
  // 아래로 끝까지 내려도 가로 스크롤은 여전히 0이어야 한다(세로만 허용).
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(80);
  await noHorizontalOverflow(page, '손님 요청 화면(하단까지 스크롤)', w);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(80);

  // ── beta.22 최우선 회귀: **금액을 치는 동안 서명이 지워지면 안 된다** ─────────────
  //    먼저 서명을 그려 두고 그 위에서 한 글자씩 친다. 캔버스 노드 동일성·획 생존·포커스 유실 0을 함께 본다.
  //    (beta.20의 입력 노드 유실 규칙은 그대로다 — 빠른 금액 탭도 값만 대입하고 표시 조각만 갈아끼운다.)
  const sigDraw = await page.locator('.cust-sig #signCanvas').boundingBox();
  await page.mouse.move(sigDraw.x + 25, sigDraw.y + sigDraw.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(sigDraw.x + sigDraw.width * 0.5, sigDraw.y + sigDraw.height * 0.3, { steps: 6 });
  await page.mouse.move(sigDraw.x + sigDraw.width * 0.8, sigDraw.y + sigDraw.height * 0.7, { steps: 6 });
  await page.mouse.up();
  await page.evaluate(() => {
    window.__amtBlurs = 0;
    document.addEventListener('focusout', e => { if (e.target && e.target.id === 'custAmountInput') window.__amtBlurs += 1; }, true);
    document.querySelector('#custAmountInput').__bapProbe = 'alive';
    document.querySelector('#signCanvas').__bapStroke = 'alive';
  });
  check((await page.evaluate(() => window.__prepaidTestHooks.lockState().signPadEmpty)) === false, `${w}px 손님 요청 화면: 사전 서명이 실제로 그려져야 이후 회귀 검증이 성립한다`);
  if (w <= 640) await page.locator('#custAmountInput').tap(); else await page.locator('#custAmountInput').click();
  for (const [i, ch] of [...'12000'].entries()) {
    await page.keyboard.type(ch, { delay: 30 });
    await page.waitForTimeout(50);
    const s = await page.evaluate(() => {
      const el = document.querySelector('#custAmountInput'), c = document.querySelector('#signCanvas');
      return {
        same: !!el && el.__bapProbe === 'alive', value: el ? el.value : null, focused: !!el && document.activeElement === el,
        blurs: window.__amtBlurs, canvasSame: !!c && c.__bapStroke === 'alive',
        empty: window.__prepaidTestHooks.lockState().signPadEmpty
      };
    });
    check(s.same, `${w}px 손님 금액 입력: ${i + 1}번째 글자에서 입력 노드가 교체됐다(폰 숫자 키보드가 닫힌다)`);
    check(s.focused, `${w}px 손님 금액 입력: ${i + 1}번째 글자 뒤 포커스가 입력창에서 벗어났다`);
    check(s.value === '12000'.slice(0, i + 1), `${w}px 손님 금액 입력: ${i + 1}번째 글자가 입력창에 남아야 한다 (got ${JSON.stringify(s.value)})`);
    check(s.canvasSame, `${w}px 손님 금액 입력: ${i + 1}번째 글자에서 서명 캔버스 노드가 교체됐다(그린 서명이 사라진다)`);
    check(s.empty === false, `${w}px 손님 금액 입력: ${i + 1}번째 글자에서 그려 둔 서명 획이 지워졌다`);
  }
  const typedState = await page.evaluate(() => ({
    blurs: window.__amtBlurs,
    value: document.querySelector('#custAmountInput').value,
    bal: document.querySelector('.cust-req-bal').textContent.trim()
  }));
  check(typedState.blurs === 0, `${w}px 손님 금액 입력: 타이핑 중 포커스를 ${typedState.blurs}번 잃었다(0이어야 한다)`);
  check(typedState.value === '12000', `${w}px 손님 금액 입력: 친 글자가 입력칸에 그대로 남아야 한다 (got "${typedState.value}")`);
  // beta.44(사용자 확정): 잔액 줄은 **현재 잔액 고정**이다 — 금액을 쳐도 줄어들지 않는다.
  check(typedState.bal === '잔액 1,234,567원이 남아있어요', `${w}px 손님 금액 입력: 잔액 줄은 현재 잔액에 고정돼야 한다 (got "${typedState.bal}")`);
  if (w <= 640) await page.locator('[data-a="cust-amt-quick"][data-amount="18000"]').tap(); else await page.locator('[data-a="cust-amt-quick"][data-amount="18000"]').click();
  await page.waitForTimeout(100);
  const quickState = await page.evaluate(() => {
    const el = document.querySelector('#custAmountInput'), c = document.querySelector('#signCanvas');
    return {
      same: !!el && el.__bapProbe === 'alive', value: el ? el.value : null,
      bal: document.querySelector('.cust-req-bal').textContent.trim(),
      canvasSame: !!c && c.__bapStroke === 'alive', empty: window.__prepaidTestHooks.lockState().signPadEmpty
    };
  });
  check(quickState.same, `${w}px 손님 요청 화면: 빠른 금액 탭이 입력 노드를 갈아치웠다`);
  check(quickState.value === '18000', `${w}px 손님 요청 화면: 빠른 금액이 입력창에 반영돼야 한다 (got ${JSON.stringify(quickState.value)})`);
  check(quickState.bal === '잔액 1,234,567원이 남아있어요', `${w}px 손님 요청 화면: 빠른 금액 탭도 잔액 줄을 흔들면 안 된다 (got "${quickState.bal}")`);
  check(quickState.canvasSame && quickState.empty === false, `${w}px 손님 요청 화면: 빠른 금액 탭이 그려 둔 서명을 지웠다`);
  // 통합 화면은 세로로 길다 — 그럼에도 가로 스크롤은 절대 생기지 않아야 한다(세로 스크롤은 허용).
  await noHorizontalOverflow(page, '손님 요청 화면(입력 후)', w);
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-cust-compose-${w}.png`) }).catch(() => {});

  // 요청을 실제로 넘겨 "사장님 확인" 화면의 요청 블록(금액·서명 썸네일) 기하까지 본다.
  const sigBox = await page.locator('.cust-sig #signCanvas').boundingBox();
  await page.mouse.move(sigBox.x + 25, sigBox.y + sigBox.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(sigBox.x + sigBox.width * 0.5, sigBox.y + sigBox.height * 0.3, { steps: 6 });
  await page.mouse.move(sigBox.x + sigBox.width * 0.8, sigBox.y + sigBox.height * 0.7, { steps: 6 });
  await page.mouse.up();
  await page.locator('[data-a="cust-sign-submit"]').click();
  await page.waitForSelector('.pin-req-amt');
  await noHorizontalOverflow(page, '사장님 확인 화면(요청)', w);
  const reqBlock = await page.evaluate(() => {
    const amt = document.querySelector('.pin-req-amt'), label = document.querySelector('.pin-req-label');
    const img = document.querySelector('.pin-req-sign img'), title = document.querySelector('.pin-title');
    const ar = amt.getBoundingClientRect(), ir = img ? img.getBoundingClientRect() : null;
    return {
      amtText: amt.textContent.trim(), amtFont: parseFloat(getComputedStyle(amt).fontSize),
      titleFont: parseFloat(getComputedStyle(title).fontSize),
      amtClipped: amt.scrollWidth > amt.clientWidth + 1, amtLeft: ar.left, amtRight: ar.right,
      labelText: label.textContent.trim(),
      imgLeft: ir ? ir.left : 0, imgRight: ir ? ir.right : 0, imgH: ir ? ir.height : 0,
      hasImg: !!img, padKeys: document.querySelectorAll('.pin-key').length
    };
  });
  check(reqBlock.amtText === '18,000원', `${w}px 사장님 확인 화면: 손님이 넣은 금액이 보여야 한다 (got "${reqBlock.amtText}")`);
  check(reqBlock.labelText.includes('손님이 입력한 금액'), `${w}px 사장님 확인 화면: 금액의 출처가 적혀 있어야 한다 (got "${reqBlock.labelText}")`);
  check(reqBlock.amtFont > reqBlock.titleFont, `${w}px 사장님 확인 화면: 금액이 제목보다 커야 한다 (${reqBlock.amtFont}px vs ${reqBlock.titleFont}px)`);
  check(!reqBlock.amtClipped, `${w}px 사장님 확인 화면: 금액이 잘렸다`);
  check(reqBlock.amtLeft >= -1 && reqBlock.amtRight <= clientW + 1, `${w}px 사장님 확인 화면: 금액이 화면 밖으로 나갔다`);
  check(reqBlock.hasImg && reqBlock.imgH >= 40, `${w}px 사장님 확인 화면: 서명 썸네일이 보여야 한다 (${Math.round(reqBlock.imgH)}px)`);
  check(reqBlock.imgLeft >= -1 && reqBlock.imgRight <= clientW + 1, `${w}px 사장님 확인 화면: 서명 썸네일이 화면 밖으로 나갔다`);
  check(reqBlock.padKeys === 12, `${w}px 사장님 확인 화면: 요청 블록이 생겨도 숫자판 12키가 그대로 있어야 한다 (${reqBlock.padKeys}개)`);
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-cust-request-pin-${w}.png`) }).catch(() => {});

  // ── 손님 요청으로 열린 사용 등록 모달 — beta.44 버튼 배치(사용자 지시) ────────
  //    PIN을 풀면 금액·서명이 채워진 모달이 열린다. 폰에서 사장님이 하는 일은 사실상 [저장] 하나이므로
  //    저장이 **서명 그림 바로 아래 첫 버튼**이어야 한다. [서명 다시 받기]는 예외 경로라 그 아래,
  //    [취소]가 맨 아래다. DOM 순서(취소·서명 다시 받기·저장)를 CSS column-reverse가 뒤집는 구조라
  //    여기서 재는 것은 **실제 화면 좌표**다 — 순서가 뒤집히는 사고는 CSS 한 줄로 일어난다.
  // beta.55(C3): "사장님 확인" 진입 직후 0.5초는 숫자판을 받지 않는다 — 지난 뒤에 누른다.
  await page.waitForFunction(() => !(window.__prepaidTestHooks.lockState().pinKeyGuardLeft > 0), null, { timeout: 5000 }).catch(() => {});
  for (const key of ['1', '2', '3', '4']) await page.locator(`[data-a="pin-key"][data-key="${key}"]`).click();
  await page.waitForSelector('#useAmount', { timeout: 8000 });
  await noHorizontalOverflow(page, '손님 요청 사용 모달', w);
  const preModal = await page.evaluate(() => {
    const sig = document.querySelector('.sig-pre');
    return {
      sigBottom: sig ? sig.getBoundingClientRect().bottom : null,
      quick: document.querySelectorAll('[data-a="fill-use"]').length,
      inForm: !!document.querySelector('.modal .form [data-a="use-resign"]'),
      btns: [...document.querySelectorAll('.modal-actions button')].map(b => {
        const r = b.getBoundingClientRect();
        return { a: (b.dataset && b.dataset.a) || '', text: b.innerText.trim(), top: r.top, height: r.height, left: r.left, right: r.right };
      })
    };
  });
  const preSave = preModal.btns.find(b => b.a === 'save-use');
  const preResign = preModal.btns.find(b => b.a === 'use-resign');
  const preCancel = preModal.btns.find(b => b.a === 'close-modal');
  check(preModal.quick === 0, `${w}px 손님 요청 사용 모달: 빠른 금액 버튼이 없어야 한다 (${preModal.quick}개)`);
  check(preModal.sigBottom !== null, `${w}px 손님 요청 사용 모달: 손님이 미리 한 서명이 보여야 한다`);
  check(!preModal.inForm, `${w}px 손님 요청 사용 모달: [서명 다시 받기]는 서명칸이 아니라 버튼 묶음에 있어야 한다`);
  check(Boolean(preSave && preResign && preCancel), `${w}px 손님 요청 사용 모달: [저장]·[서명 다시 받기]·[취소] 세 버튼이 있어야 한다 (${JSON.stringify(preModal.btns.map(b => b.text))})`);
  if (preSave && preResign && preCancel) {
    check(preSave.text === '저장', `${w}px 손님 요청 사용 모달: 저장 버튼의 말은 [저장]이어야 한다 (got "${preSave.text}")`);
    if (w <= 640) {
      check(preSave.top < preResign.top, `${w}px 손님 요청 사용 모달: [저장]이 [서명 다시 받기]보다 위에 있어야 한다`);
      check(preResign.top < preCancel.top, `${w}px 손님 요청 사용 모달: [서명 다시 받기]가 [취소]보다 위에 있어야 한다`);
      check(preSave.top >= preModal.sigBottom - 1, `${w}px 손님 요청 사용 모달: [저장]은 서명 그림 아래에 와야 한다`);
    } else {
      check([preResign, preCancel].every(b => Math.abs(preSave.top - b.top) <= 2), `${w}px 손님 요청 사용 모달: 태블릿에서는 버튼이 한 줄(같은 높이)을 유지해야 한다`);
    }
    [preSave, preResign, preCancel].forEach(b => {
      check(b.height >= 44, `${w}px 손님 요청 사용 모달: "${b.text}" 터치 타겟이 작다 (${Math.round(b.height)}px)`);
      check(b.left >= -1 && b.right <= clientW + 1, `${w}px 손님 요청 사용 모달: "${b.text}" 버튼이 화면 밖이다`);
    });
  }
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-usage-prefilled-${w}.png`) }).catch(() => {});
  // 저장하지 않고 닫는다 — 이 절은 기하만 본다(원장을 건드리면 뒤 검사의 잔액 전제가 흔들린다).
  await page.locator('.modal-actions [data-a="close-modal"]').click();
  await page.waitForTimeout(150);

  // A단계 인계 화면 검증으로 되돌아간다([손님 셀프 조회]로 다시 손님 화면).
  await page.locator('[data-a="hand-to-customer"]').click();
  await page.waitForSelector('#custSearchInput');
  await page.locator('#custSearchInput').fill('김수한무');
  await page.waitForSelector('.cust-ask');
  await page.locator('[data-a="cust-confirm"]').click();
  await page.waitForSelector('#custAmountInput');

  // ── "사장님 확인" 인계 화면(beta.19): [사장님 부르기]는 곧바로 PIN 화면으로 넘어간다 ──
  //    beta.24: 이 A단계 인계는 이제 **요청 작성 화면의 보조 링크**에서 출발한다 — 금액을 넣을 수 없는
  //    손님(단체 식사·잔액 초과·사장님이 금액을 정하는 자리)의 탈출구가 여기서도 살아 있는지 함께 본다.
  //    긴 이름·긴 부서명(LONG_DEPT)이 그대로 실리는 화면이라 잘림·화면 밖 이탈이 특히 위험하다.
  await page.locator('[data-a="cust-call-owner"]').click();
  await page.waitForSelector('.pin-screen [data-a="pin-key"]');
  await noHorizontalOverflow(page, '사장님 확인 화면', w);
  const handoff = await page.evaluate(() => {
    const title = document.querySelector('.pin-title'), sub = document.querySelector('.pin-sub');
    const t = title.getBoundingClientRect(), s = sub.getBoundingClientRect();
    const foot = document.querySelector('.cust-foot button'), f = foot ? foot.getBoundingClientRect() : null;
    const pad = [...document.querySelectorAll('.pin-key')].map(b => { const r = b.getBoundingClientRect(); return { height: r.height, left: r.left, right: r.right }; });
    return {
      title: title.innerText.trim(),
      subText: sub.innerText.replace(/\n/g, ' ').trim(),
      subLeft: s.left, subRight: s.right, subClipped: sub.scrollWidth > sub.clientWidth + 1,
      titleLeft: t.left, titleRight: t.right, titleClipped: title.scrollWidth > title.clientWidth + 1,
      footText: foot ? foot.innerText.trim() : '', footHeight: f ? f.height : 0, footLeft: f ? f.left : 0, footRight: f ? f.right : 0,
      pad
    };
  });
  check(handoff.title === '사장님 확인', `${w}px 사장님 확인 화면: 제목이 "사장님 확인"이어야 한다 (got "${handoff.title}")`);
  check(!handoff.titleClipped && handoff.titleLeft >= -1 && handoff.titleRight <= clientW + 1, `${w}px 사장님 확인 화면: 제목이 잘리거나 화면 밖으로 나갔다`);
  check(handoff.subText.includes('김수한무'), `${w}px 사장님 확인 화면: 인계 대상 이름이 보여야 한다 (got "${handoff.subText}")`);
  check(handoff.subText.includes('비밀번호'), `${w}px 사장님 확인 화면: 사장님에게 비밀번호 입력을 안내해야 한다 (got "${handoff.subText}")`);
  check(!handoff.subClipped, `${w}px 사장님 확인 화면: 대상 표시가 잘렸다 ("${handoff.subText}")`);
  check(handoff.subLeft >= -1 && handoff.subRight <= clientW + 1, `${w}px 사장님 확인 화면: 대상 표시가 화면 밖으로 나갔다`);
  check(handoff.footText === '처음으로', `${w}px 사장님 확인 화면: 되돌아가기 버튼은 [처음으로]여야 한다 (got "${handoff.footText}")`);
  check(handoff.footHeight >= 30 && handoff.footLeft >= -1 && handoff.footRight <= clientW + 1, `${w}px 사장님 확인 화면: [처음으로] 버튼이 화면 밖이거나 너무 작다 (${Math.round(handoff.footHeight)}px)`);
  check(handoff.pad.length === 12, `${w}px 사장님 확인 화면: 숫자판 12키가 모두 있어야 한다 (${handoff.pad.length}개)`);
  handoff.pad.forEach((k, i) => {
    check(k.height >= 44, `${w}px 사장님 확인 화면: 숫자키 ${i + 1} 터치 타겟이 작다 (${Math.round(k.height)}px)`);
    check(k.left >= -1 && k.right <= clientW + 1, `${w}px 사장님 확인 화면: 숫자키 ${i + 1}이(가) 화면 밖이다`);
  });
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-handoff-pin-${w}.png`) }).catch(() => {});

  // ── owner 맥락 PIN 화면: [사장님용 잠금 해제]로 사장님이 스스로 여는 화면 ──
  //    handoff 화면과 같은 마크업이지만 제목·소제목·되돌아가기 라벨이 다르다(라벨이 6글자로 더 길다).
  //    beta.19에서 이 화면은 120초 유휴 복귀를 가지므로, 손님이 오탭해도 결국 여기로 되돌아온다 —
  //    즉 실사용에서 실제로 노출되는 화면이라 4뷰포트 레이아웃 검증을 유지한다.
  await page.locator('[data-a="pin-to-cust"]').click();
  await page.waitForSelector('#custSearchInput');
  await page.locator('[data-a="lock-to-pin"]').click();
  await page.waitForSelector('.pin-screen [data-a="pin-key"]');
  await noHorizontalOverflow(page, 'owner PIN 화면', w);
  const ownerPin = await page.evaluate(() => {
    const title = document.querySelector('.pin-title'), sub = document.querySelector('.pin-sub');
    const t = title.getBoundingClientRect(), s = sub.getBoundingClientRect();
    const foot = document.querySelector('.cust-foot button'), f = foot ? foot.getBoundingClientRect() : null;
    const dots = [...document.querySelectorAll('.pin-dot')].map(d => { const r = d.getBoundingClientRect(); return { left: r.left, right: r.right, filled: d.classList.contains('filled') }; });
    const pad = [...document.querySelectorAll('.pin-key')].map(b => { const r = b.getBoundingClientRect(); return { height: r.height, left: r.left, right: r.right }; });
    return {
      title: title.innerText.trim(), titleClipped: title.scrollWidth > title.clientWidth + 1,
      titleLeft: t.left, titleRight: t.right,
      subText: sub.innerText.replace(/\n/g, ' ').trim(), subClipped: sub.scrollWidth > sub.clientWidth + 1,
      subLeft: s.left, subRight: s.right,
      footText: foot ? foot.innerText.trim() : '',
      footClipped: foot ? (foot.scrollWidth > foot.clientWidth + 1 || foot.scrollHeight > foot.clientHeight + 1) : false,
      footHeight: f ? f.height : 0, footLeft: f ? f.left : 0, footRight: f ? f.right : 0,
      dots, pad
    };
  });
  check(ownerPin.title === '비밀번호 입력', `${w}px owner PIN 화면: 제목이 "비밀번호 입력"이어야 한다 (got "${ownerPin.title}")`);
  check(!ownerPin.titleClipped && ownerPin.titleLeft >= -1 && ownerPin.titleRight <= clientW + 1, `${w}px owner PIN 화면: 제목이 잘리거나 화면 밖으로 나갔다`);
  check(ownerPin.subText === '비밀번호를 입력하세요', `${w}px owner PIN 화면: 소제목은 손님 이름 없는 일반 안내여야 한다 (got "${ownerPin.subText}")`);
  check(!ownerPin.subClipped && ownerPin.subLeft >= -1 && ownerPin.subRight <= clientW + 1, `${w}px owner PIN 화면: 소제목이 잘리거나 화면 밖으로 나갔다`);
  check(ownerPin.footText === '손님 화면으로', `${w}px owner PIN 화면: 되돌아가기 버튼은 [손님 화면으로]여야 한다 (got "${ownerPin.footText}")`);
  check(!ownerPin.footClipped, `${w}px owner PIN 화면: [손님 화면으로] 라벨이 잘렸다 (좁은 화면에서 가장 먼저 깨지는 6글자 라벨)`);
  check(ownerPin.footHeight >= 30 && ownerPin.footLeft >= -1 && ownerPin.footRight <= clientW + 1, `${w}px owner PIN 화면: [손님 화면으로] 버튼이 화면 밖이거나 너무 작다 (${Math.round(ownerPin.footHeight)}px)`);
  check(ownerPin.dots.length === 4, `${w}px owner PIN 화면: 입력 점 4개가 있어야 한다 (${ownerPin.dots.length}개)`);
  check(ownerPin.dots.every(d => !d.filled), `${w}px owner PIN 화면: 새로 연 화면의 입력 점은 하나도 차 있으면 안 된다`);
  ownerPin.dots.forEach((d, i) => {
    check(d.left >= -1 && d.right <= clientW + 1, `${w}px owner PIN 화면: 입력 점 ${i + 1}이(가) 화면 밖이다`);
  });
  check(ownerPin.pad.length === 12, `${w}px owner PIN 화면: 숫자판 12키가 모두 있어야 한다 (${ownerPin.pad.length}개)`);
  ownerPin.pad.forEach((k, i) => {
    check(k.height >= 44, `${w}px owner PIN 화면: 숫자키 ${i + 1} 터치 타겟이 작다 (${Math.round(k.height)}px)`);
    check(k.left >= -1 && k.right <= clientW + 1, `${w}px owner PIN 화면: 숫자키 ${i + 1}이(가) 화면 밖이다`);
  });
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-owner-pin-${w}.png`) }).catch(() => {});

  // ── PIN 분실 복구 화면(beta.18): 60초 활성화 게이트 안내와 파괴 버튼이 4개 뷰포트에서 온전해야 한다 ──
  //    잠금 화면에서 도달 가능한 유일한 파괴 경로라, 안내 문구가 잘리거나 버튼이 화면 밖으로 나가면 안 된다.
  // beta.60: 이 시드 기기는 백업 암호를 정한 적이 없다 → [전부 지우고 새로 시작] 하나 + 이유 한 줄. ①②③ 화면은 runRecoveryProfile이 잰다.
  await noHorizontalOverflow(page, 'PIN 화면', w);
  await page.locator('[data-a="pin-forgot"]').click();
  await page.waitForSelector('.pin-recovery [data-a="pin-reset"]');
  await noHorizontalOverflow(page, 'PIN 복구 화면', w);
  const recovery = await page.evaluate(() => {
    const gate = document.querySelector('.pin-screen .rec-gate');
    const g = gate ? gate.getBoundingClientRect() : null;
    return {
      gateText: gate ? gate.innerText.replace(/\n/g, ' ').trim() : '',
      gateLeft: g ? g.left : 0, gateRight: g ? g.right : 0,
      gateClipped: gate ? gate.scrollHeight > gate.clientHeight + 1 : false,
      buttons: [...document.querySelectorAll('.pin-screen .action-btn')].map(b => {
        const r = b.getBoundingClientRect();
        return { text: b.innerText.replace(/\n/g, ' ').trim().slice(0, 24), height: r.height, left: r.left, right: r.right, disabled: b.disabled };
      })
    };
  });
  check(recovery.gateText.includes('잘못 누름 방지'), `${w}px PIN 복구 화면: 60초 활성화 게이트 안내가 보여야 한다 (got "${recovery.gateText}")`);
  check(!recovery.gateClipped, `${w}px PIN 복구 화면: 게이트 안내 문구가 잘렸다 ("${recovery.gateText}")`);
  check(recovery.gateLeft >= -1 && recovery.gateRight <= clientW + 1, `${w}px PIN 복구 화면: 게이트 안내가 화면 밖으로 나갔다`);
  check(recovery.buttons.length === 1, `${w}px PIN 복구 화면(백업 암호 없음): [전부 지우고 새로 시작] 하나만 있어야 한다 (${recovery.buttons.length}개)`);
  recovery.buttons.forEach(b => {
    check(b.disabled === true, `${w}px PIN 복구 화면: 게이트가 도는 동안 "${b.text}" 버튼은 비활성이어야 한다`);
    check(b.height >= 48, `${w}px PIN 복구 화면: "${b.text}" 터치 타겟이 48px 미만 (${Math.round(b.height)}px)`);
    check(b.left >= -1 && b.right <= clientW + 1, `${w}px PIN 복구 화면: "${b.text}" 버튼이 화면 밖이다`);
  });
  await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-pin-recovery-${w}.png`) }).catch(() => {});

  await page.close();
}

// ══════════════════════════════════════════════════════════════════════════
// 손님 검색 타이핑 회귀 (beta.20) — "폰에서 입력이 안 된다"의 재발 방지
//
// 원인이었던 것: 한 글자마다 render()가 #app.innerHTML을 통째로 갈아치웠다. 데스크톱에서는 티가 안 났지만
//   폰에서는 (a) 포커스된 입력 노드가 DOM에서 사라지며 소프트키보드 연결이 끊기고,
//   (b) 한글 IME가 음절을 확정할 때 compositionend → compositionstart → input 이 **한 키에서** 흐르는데
//       앱이 compositionend 안에서 노드를 교체하면 그 키의 나머지 이벤트가 떨어져 나간 옛 노드로 들어가
//       화면의 입력창에는 그 글자가 영영 안 찍혔다.
// 그래서 여기서는 "글자마다 결과가 갱신되는가"만 보지 않는다. **입력 노드가 살아남는가**를 못 박는다.
//   · 노드 동일성: 자바스크립트 expando(HTML에서 복원되지 않는 표식)로 확인한다.
//   · 포커스 유실: document 캡처 focusout 카운터로 확인한다(폰에서 곧 키보드가 닫히는 신호).
const TYPING_EMPLOYEES = [
  { id: 't-emp-1', org: '광진구청', orgKind: 'public', dept: '세무과', name: '김민수', amount: 30500 },
  { id: 't-emp-2', org: '광진구청', orgKind: 'public', dept: '세무과', name: '김민수아', amount: 12000 },
  { id: 't-emp-3', org: '광진구청', orgKind: 'public', dept: '세무과', name: '김민정', amount: 8000 },
  { id: 't-emp-4', org: '한빛물산', orgKind: '', dept: '총무부', name: '이서연', amount: 5000 }
];

// 입력창 노드에 표식을 심고 focusout을 세기 시작한다. 이후 어떤 검사에서도 이 표식이 사라지면 = 노드가 교체된 것.
async function markTypingProbe(page) {
  await page.evaluate(() => {
    window.__typingBlurs = 0;
    document.addEventListener('focusout', e => { if (e.target && e.target.id === 'custSearchInput') window.__typingBlurs += 1; }, true);
    const el = document.querySelector('#custSearchInput');
    el.__bapProbe = 'alive';
  });
}

async function typingState(page) {
  return await page.evaluate(() => {
    const el = document.querySelector('#custSearchInput');
    const results = document.querySelector('#custResults');
    return {
      exists: !!el,
      sameNode: !!el && el.__bapProbe === 'alive',
      value: el ? el.value : null,
      focused: !!el && document.activeElement === el,
      blurs: window.__typingBlurs,
      rows: document.querySelectorAll('.cust-row').length,
      hint: results ? results.innerText.replace(/\n/g, ' ').trim() : '',
      stage: document.querySelector('.cust-ask') ? 'confirm' : (document.querySelector('.cust-bal') ? 'self' : 'search')
    };
  });
}

// 안드로이드 한글 IME 키 시퀀스를 그대로 흉내낸다.
//   브라우저는 "키가 눌린 시점의 포커스 요소"를 편집 컨텍스트로 고정하고, 음절이 확정되는 키에서는
//   compositionend → compositionstart → compositionupdate → input 을 한 흐름으로 내보낸다.
//   앱이 그 사이에 노드를 갈아치우면 나머지 이벤트는 화면에 없는 노드로 들어간다(= 글자 유실).
async function imeTypeHangul(page, steps) {
  return await page.evaluate((steps) => {
    const trace = [];
    for (const s of steps) {
      const target = document.activeElement;
      if (s.end) target.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: s.end }));
      if (s.start) target.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      target.value = s.value;
      target.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: s.data }));
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: s.data }));
      const live = document.querySelector('#custSearchInput');
      trace.push({
        key: s.data,
        expected: s.value,
        targetStillLive: target === live,
        onScreen: live ? live.value : null,
        sameNode: !!live && live.__bapProbe === 'alive',
        focused: !!live && document.activeElement === live,
        rows: document.querySelectorAll('.cust-row').length,
        stage: document.querySelector('.cust-ask') ? 'confirm' : 'search'
      });
    }
    return trace;
  }, steps);
}

// 서명 캔버스에 획을 하나 긋는다. 터치 프로파일(iPhone 13 등)에서는 브라우저가 마우스 이벤트를 내주지
//   않으므로 실제 손가락과 같은 TouchEvent를 직접 만들어 쏜다(캔버스가 듣는 것도 touchstart/touchmove/touchend다).
async function drawSignature(page, touch) {
  const box = await page.locator('.cust-sig #signCanvas').boundingBox();
  if (!touch) {
    await page.mouse.move(box.x + 20, box.y + box.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3, { steps: 6 });
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.7, { steps: 6 });
    await page.mouse.up();
    return;
  }
  await page.evaluate(pts => {
    const c = document.querySelector('#signCanvas');
    const mk = (type, x, y) => {
      const t = new Touch({ identifier: 1, target: c, clientX: x, clientY: y });
      const list = type === 'touchend' ? [] : [t];
      return new TouchEvent(type, { bubbles: true, cancelable: true, touches: list, targetTouches: list, changedTouches: [t] });
    };
    c.dispatchEvent(mk('touchstart', pts[0][0], pts[0][1]));
    for (let i = 1; i < pts.length; i += 1) c.dispatchEvent(mk('touchmove', pts[i][0], pts[i][1]));
    c.dispatchEvent(mk('touchend', pts[pts.length - 1][0], pts[pts.length - 1][1]));
  }, [
    [box.x + 20, box.y + box.height * 0.6],
    [box.x + box.width * 0.35, box.y + box.height * 0.4],
    [box.x + box.width * 0.5, box.y + box.height * 0.3],
    [box.x + box.width * 0.8, box.y + box.height * 0.7]
  ]);
}

// 실제 디바이스 프로파일(터치·모바일 UA·모바일 뷰포트)로 손님 화면 타이핑을 통째로 검증한다.
async function runTypingProfile(browser, url, label, contextOpts) {
  const context = await browser.newContext(contextOpts);
  await context.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[]' }));
  await context.route('**/api/restaurants**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(STORE_MOCK) }));
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') pageErrors.push(m.text()); });
  try {
    await page.goto(url, { waitUntil: 'load' });
    // 실기기 프로파일에서도 온보딩 1/3이 한 화면에 들어와야 한다(데스크톱 포함 — 여기서 막히면 시작조차 못 한다).
    await checkOnboardingStep1(page, label);
    await seed(page, TYPING_EMPLOYEES);
    await page.reload({ waitUntil: 'load' });
    // 잠금 화면의 기본값이 손님 화면이다 — PIN을 풀지 않고 그대로 검증한다(손님이 실제로 만나는 화면).
    await page.waitForSelector('#custSearchInput', { timeout: 8000 });

    const touch = Boolean(contextOpts.hasTouch);
    const tapInput = async () => {
      if (touch) await page.locator('#custSearchInput').tap();
      else await page.locator('#custSearchInput').click();
    };

    // ── 질의 전: 0건 문구가 아니라 안내 문구여야 한다 ──
    const before = await page.evaluate(() => {
      const r = document.querySelector('#custResults');
      return { has: !!r, html: r ? r.innerHTML : '', text: r ? r.innerText.replace(/\n/g, ' ').trim() : '', clear: document.querySelectorAll('.cust-clear').length };
    });
    // 결과 영역(#custResults)은 부분 갱신의 착지점이다 — 없으면 타이핑마다 전체 render로 되돌아간 것이다.
    check(before.has, `${label} 손님 화면: 결과 영역 #custResults가 있어야 한다(부분 갱신의 착지점 — 없으면 글자마다 전체 재렌더로 되돌아간 것)`);
    check(before.text.includes('두 글자') && before.text.includes('초성(ㅎㄱㄷ)으로도 찾아요') && before.text.includes('본인 확인 뒤에만'), `${label} 손님 화면: 질의 전 안내가 찾는 법(두 글자·번호·초성)을 알려 줘야 한다 (got "${before.text}")`);
    check(!before.text.includes('없어요'), `${label} 손님 화면: 질의 전에는 0건 문구를 절대 띄우면 안 된다 (got "${before.text}")`);
    check(before.clear === 0, `${label} 손님 화면: 질의 전에는 ✕ 지우기 버튼이 없어야 한다`);

    // ── (1) 탭 → 포커스 ──
    await tapInput();
    await markTypingProbe(page);
    let st = await typingState(page);
    check(st.focused, `${label} 손님 화면: 검색창을 탭하면 포커스가 잡혀야 한다 (activeElement=${st.value === null ? 'none' : 'other'})`);

    // ── (2) 조합 없는 한 글자씩 타이핑(초성 'ㄱㅁ' 포함) — 글자마다 입력값·포커스·노드가 유지돼야 한다 ──
    for (const [i, ch] of [...'ㄱㅁ'].entries()) {
      await page.keyboard.type(ch, { delay: 40 });
      await page.waitForTimeout(60);
      st = await typingState(page);
      const want = 'ㄱㅁ'.slice(0, i + 1);
      check(st.value === want, `${label} 초성 입력: ${i + 1}번째 글자 뒤 입력값이 "${want}"여야 한다 (got ${JSON.stringify(st.value)})`);
      check(st.sameNode, `${label} 초성 입력: 타이핑 중 입력창 노드가 교체됐다(폰에서 소프트키보드가 닫히는 원인) — ${i + 1}번째 글자`);
      check(st.focused, `${label} 초성 입력: ${i + 1}번째 글자 뒤 포커스가 검색창에서 벗어났다`);
      check(st.blurs === 0, `${label} 초성 입력: 타이핑 중 검색창이 ${st.blurs}번 포커스를 잃었다(0이어야 한다)`);
    }
    check(st.rows === 3, `${label} 초성 입력: 'ㄱㅁ'는 3명(김민수·김민수아·김민정)을 내놓아야 한다 (${st.rows}행)`);
    check(await page.locator('.cust-clear').count() === 1, `${label} 초성 입력: 글자가 있으면 ✕ 지우기 버튼이 나와야 한다`);

    // ── (3) ✕ 지우기도 입력창 노드를 죽이면 안 된다(폰에서 키보드가 닫힌다) ──
    if (touch) await page.locator('.cust-clear').tap(); else await page.locator('.cust-clear').click();
    await page.waitForTimeout(80);
    st = await typingState(page);
    check(st.value === '', `${label} ✕ 지우기: 검색어가 비워져야 한다 (got ${JSON.stringify(st.value)})`);
    check(st.sameNode, `${label} ✕ 지우기: 입력창 노드가 교체됐다(폰 키보드가 닫힌다)`);
    check(st.focused, `${label} ✕ 지우기: 지운 뒤에도 포커스는 검색창에 남아야 한다`);
    check(st.rows === 0 && st.hint.includes('두 글자') && st.hint.includes('초성(ㅎㄱㄷ)으로도 찾아요'), `${label} ✕ 지우기: 질의 전 안내로 되돌아가야 한다 (got "${st.hint}")`);
    check(await page.locator('.cust-clear').count() === 0, `${label} ✕ 지우기: 검색어가 비면 ✕ 버튼도 사라져야 한다`);

    // ── (4) 한글 조합(IME) '김민수' — 음절 확정 키에서 글자가 유실되면 안 된다 ──
    //   ✕ 버튼을 탭하면 그 순간 focusout이 한 번 나는 게 정상이다(포커스는 곧바로 되돌아온다) — 여기서 0으로 되돌린다.
    await page.evaluate(() => { window.__typingBlurs = 0; });
    const trace = await imeTypeHangul(page, [
      { end: null, start: true, data: 'ㄱ', value: 'ㄱ' },
      { end: null, start: false, data: '기', value: '기' },
      { end: null, start: false, data: '김', value: '김' },
      { end: '김', start: true, data: 'ㅁ', value: '김ㅁ' },   // ← 확정 + 다음 음절 시작이 한 키에서
      { end: null, start: false, data: '미', value: '김미' },
      { end: null, start: false, data: '민', value: '김민' },
      { end: '민', start: true, data: 'ㅅ', value: '김민ㅅ' },
      { end: null, start: false, data: '수', value: '김민수' }
    ]);
    trace.forEach(t => {
      check(t.targetStillLive, `${label} 한글 조합: '${t.key}' 키를 처리하는 도중 입력창 노드가 교체됐다 — 이 키의 나머지 이벤트가 화면 밖 노드로 들어간다`);
      check(t.sameNode, `${label} 한글 조합: '${t.key}' 입력 뒤 입력창 노드가 교체됐다(조합·키보드가 끊긴다)`);
      check(t.onScreen === t.expected, `${label} 한글 조합: '${t.key}' 입력 뒤 화면의 검색창이 "${t.expected}"여야 한다 (got ${JSON.stringify(t.onScreen)})`);
      check(t.focused, `${label} 한글 조합: '${t.key}' 입력 뒤 포커스가 검색창에서 벗어났다`);
      check(t.stage === 'search', `${label} 한글 조합: 조합 중에는 확인 카드로 넘어가면 안 된다 ('${t.key}')`);
    });
    st = await typingState(page);
    check(st.blurs === 0, `${label} 한글 조합: 타이핑 내내 포커스 유실이 0이어야 한다 (got ${st.blurs})`);
    check(st.rows === 2, `${label} 한글 조합: '김민수'는 2명(김민수·김민수아)을 내놓아야 한다 (${st.rows}행)`);

    // ── (5) 조합이 끝나면(compositionend) 기존 계약대로 1명 → 확인 카드 ──
    await page.evaluate(() => {
      const el = document.querySelector('#custSearchInput');
      el.value = '김민정';
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '정' }));
    });
    await page.waitForSelector('.cust-ask', { timeout: 4000 });
    check(await page.locator('.cust-ask').count() === 1, `${label} 조합 종료: 결과가 1명이면 확인 카드로 넘어가야 한다(기존 계약)`);
    check((await page.locator('.cust-name').innerText()).includes('김민정'), `${label} 조합 종료: 확인 카드에 찾은 사람이 나와야 한다`);
    await page.locator('[data-a="cust-cancel"]').click();
    await page.waitForSelector('#custSearchInput');
    await markTypingProbe(page);

    // ── (6) 결과 없음 안내 — 손님이 친 글자를 되돌려 주고 초성 팁을 함께 준다 ──
    await tapInput();
    for (const ch of [...'홍길동']) { await page.keyboard.type(ch, { delay: 30 }); await page.waitForTimeout(40); }
    const none = await typingState(page);
    check(none.rows === 0, `${label} 결과 없음: '홍길동'은 0건이어야 한다 (${none.rows}행)`);
    check(none.hint.includes("'홍길동'이(가) 들어간 이름이 없어요."), `${label} 결과 없음: 손님이 친 이름을 그대로 되돌려 줘야 한다 (got "${none.hint}")`);
    check(none.hint.includes('사장님께 말씀해 주세요'), `${label} 결과 없음: 사장님께 말씀해 달라는 안내가 있어야 한다 (got "${none.hint}")`);
    check(none.hint.includes('초성으로도 찾아요'), `${label} 결과 없음: 번호·초성 검색 팁을 한 줄 병기해야 한다 (got "${none.hint}")`);
    // ── beta.23(LOW-6): 검색은 **앞글자 일치**다. 0건 안내가 그 규칙을 말하지 않으면 손님은 "등록이 안 됐다"고
    //   오해한 채 돌아선다 — 실제로는 '홍길동'을 '길동'으로 친 경우가 대부분이다. 규칙 + 예시를 그 자리에서 준다.
    check(none.hint.includes('글자를 다시 확인'), `${label} 결과 없음: 두 글자 이상을 쳤으면 "글자를 다시 확인"하라고 말해야 한다(beta.63) (got "${none.hint}")`);
    check(!none.hint.includes('앞글자부터') && !none.hint.includes('뒷부분'), `${label} 결과 없음: 예전 접두 규칙 문구가 남아 있으면 안 된다(beta.63 — 두 글자부터 가운데도 찾는다) (got "${none.hint}")`);
    check(!none.hint.includes('두 글자를 넣어'), `${label} 결과 없음: 세 글자를 친 손님에게 "두 글자를 넣어 보세요"라고 하면 안 된다 (got "${none.hint}")`);
    const ph = await page.locator('#custSearchInput').getAttribute('placeholder');
    check(ph === '이름을 입력하세요 (초성도 돼요)' || ph === '이름 또는 번호를 입력하세요', `${label} 검색창: placeholder는 번호를 쓰는 가게에서만 "번호"를 말한다 (got "${ph}")`);
    check(!String(ph).includes('앞글자부터'), `${label} 검색창: placeholder에 예전 접두 문구가 남아 있으면 안 된다 (got "${ph}")`);
    check(none.sameNode && none.focused && none.blurs === 0, `${label} 결과 없음: 0건이어도 입력창 노드·포커스는 그대로여야 한다`);

    // ── (7) 결과 없음 문구의 이스케이프 — 손님이 친 글자는 절대 HTML로 해석되지 않는다 ──
    await page.locator('#custSearchInput').fill('<img src=x onerror=alert(1)>&');
    await page.waitForTimeout(80);
    const escaped = await page.evaluate(() => {
      const r = document.querySelector('#custResults') || document.querySelector('.cust-body');
      if (!r) return { text: '', injected: -1, html: '' };
      return { text: r.innerText.replace(/\n/g, ' ').trim(), injected: r.querySelectorAll('img, script').length, html: r.innerHTML };
    });
    check(escaped.injected === 0, `${label} 결과 없음: 입력값이 HTML로 주입되면 안 된다`);
    check(escaped.text.includes('<img src=x onerror=alert(1)>&'), `${label} 결과 없음: 입력값이 글자 그대로 보여야 한다 (got "${escaped.text}")`);
    check(escaped.html.includes('&amp;') && escaped.html.includes('&lt;img'), `${label} 결과 없음: 입력값은 esc()를 거쳐야 한다`);

    // ── (8) 통합 요청 화면(beta.22): 실제 디바이스 프로파일에서도 금액 타이핑이 서명을 지우면 안 된다 ──
    //   4뷰포트 검증(runViewport)과 같은 회귀를 **터치·모바일 UA·모바일 뷰포트**에서 한 번 더 못 박는다.
    //   이 화면은 손님 손이 가장 오래 머무는 자리이고, 여기서 서명이 사라지면 손님은 처음부터 다시 써야 한다.
    await page.locator('#custSearchInput').fill('이서연');
    await page.waitForSelector('.cust-ask', { timeout: 4000 });
    await page.locator('[data-a="cust-confirm"]').click();
    await page.waitForSelector('#custAmountInput');
    await page.waitForSelector('.cust-sig #signCanvas');
    // beta.24: 실기기 프로파일에서도 [네, 맞아요] 다음이 곧바로 금액 칸이어야 한다(중간 잔액 화면 없음).
    check(await page.locator('.cust-bal').count() === 0, `${label} 손님 화면: [네, 맞아요] 직후에 잔액 화면이 끼어들면 안 된다`);
    check(await page.locator('#custAmountInput').count() === 1 && await page.locator('.cust-sig #signCanvas').count() === 1,
      `${label} 통합 요청 화면: 금액 칸과 서명 캔버스가 한 화면에 함께 있어야 한다`);
    await drawSignature(page, touch);
    await page.evaluate(() => {
      window.__composeBlurs = 0;
      document.addEventListener('focusout', e => { if (e.target && e.target.id === 'custAmountInput') window.__composeBlurs += 1; }, true);
      document.querySelector('#custAmountInput').__bapProbe = 'alive';
      document.querySelector('#signCanvas').__bapStroke = 'alive';
    });
    check((await page.evaluate(() => window.__prepaidTestHooks.lockState().signPadEmpty)) === false, `${label} 통합 요청 화면: 사전 서명이 실제로 그려져야 회귀 검증이 성립한다`);
    if (touch) await page.locator('#custAmountInput').tap(); else await page.locator('#custAmountInput').click();
    for (const [i, ch] of [...'12345'].entries()) {
      await page.keyboard.type(ch, { delay: 30 });
      await page.waitForTimeout(50);
      const s = await page.evaluate(() => {
        const el = document.querySelector('#custAmountInput'), c = document.querySelector('#signCanvas');
        return {
          same: !!el && el.__bapProbe === 'alive', value: el ? el.value : null, focused: !!el && document.activeElement === el,
          blurs: window.__composeBlurs, canvasSame: !!c && c.__bapStroke === 'alive',
          empty: window.__prepaidTestHooks.lockState().signPadEmpty
        };
      });
      check(s.same, `${label} 통합 요청 화면: ${i + 1}번째 글자에서 금액 입력 노드가 교체됐다`);
      check(s.focused && s.blurs === 0, `${label} 통합 요청 화면: ${i + 1}번째 글자에서 포커스를 잃었다 (blurs=${s.blurs})`);
      check(s.value === '12345'.slice(0, i + 1), `${label} 통합 요청 화면: ${i + 1}번째 글자가 입력창에 남아야 한다 (got ${JSON.stringify(s.value)})`);
      check(s.canvasSame, `${label} 통합 요청 화면: ${i + 1}번째 글자에서 서명 캔버스 노드가 교체됐다`);
      check(s.empty === false, `${label} 통합 요청 화면: ${i + 1}번째 글자에서 그려 둔 서명이 지워졌다`);
    }
    // [지우고 다시]는 서명만 지운다 — 금액은 그대로여야 한다.
    if (touch) await page.locator('[data-a="cust-sign-clear"]').tap(); else await page.locator('[data-a="cust-sign-clear"]').click();
    await page.waitForTimeout(100);
    const cleared = await page.evaluate(() => ({
      value: document.querySelector('#custAmountInput').value,
      empty: window.__prepaidTestHooks.lockState().signPadEmpty,
      canvasSame: !!document.querySelector('#signCanvas') && document.querySelector('#signCanvas').__bapStroke === 'alive'
    }));
    check(cleared.empty === true, `${label} 통합 요청 화면: [지우고 다시]가 서명을 실제로 지워야 한다`);
    check(cleared.value === '12345', `${label} 통합 요청 화면: [지우고 다시]는 금액을 건드리면 안 된다 (got ${JSON.stringify(cleared.value)})`);
    check(cleared.canvasSame, `${label} 통합 요청 화면: [지우고 다시]가 캔버스 노드를 갈아치우면 안 된다`);

    // ── beta.23 HIGH-1: **실기기 가시영역**에서 스크롤 없이 한 화면 ────────────────────
    //   devices['iPhone 13'].viewport(390×664)는 그 기기 Safari의 실제 가시높이다 — 780 고정 뷰포트가
    //   가려 주던 결함이 여기서 드러난다. 데스크톱(≥768px)은 폰 압축 규칙 대상이 아니라 제외한다.
    const vp = page.viewportSize();
    if (vp && vp.width <= 767) await fitsInFirstViewport(page, label);

    // ── beta.23 MEDIUM-3: 화면 회전 — 획을 보존한 채 백킹 스토어를 다시 잡아야 한다 ──────
    //   예전 initSignPad는 백킹 스토어를 최초 1회만 잡았다. 회전하면
    //     (a) 넓어진 CSS 폭의 오른쪽 12%가 아예 기록되지 않고(손님이 그어도 아무것도 안 남는다)
    //     (b) 이미 그린 획은 새 크기에 눌려 압축돼 보인다.
    //   둘 다 **아무 안내 없이** 일어난다 — 손님은 자기가 남긴 서명이 왜곡된 줄 모른다.
    if (vp) {
      await drawSignature(page, touch);
      await page.waitForTimeout(80);
      const rot0 = await page.evaluate(() => {
        const st = window.__prepaidTestHooks.lockState(); const c = document.querySelector('#signCanvas');
        c.__bapRot = 'alive';
        return { empty: st.signPadEmpty, strokes: st.signPadStrokes };
      });
      check(rot0.empty === false && rot0.strokes >= 1, `${label} 회전: 회전 전에 서명이 실제로 그려져 있어야 검증이 성립한다 (strokes=${rot0.strokes})`);
      await page.setViewportSize({ width: vp.height, height: vp.width });
      await page.waitForTimeout(450);
      const rot1 = await page.evaluate(() => {
        const st = window.__prepaidTestHooks.lockState(); const c = document.querySelector('#signCanvas');
        const r = c.getBoundingClientRect(), ratio = Math.max(window.devicePixelRatio || 1, 1);
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let ink = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] < 100 && d[i + 1] < 100 && d[i + 2] < 100) ink += 1;
        return { empty: st.signPadEmpty, strokes: st.signPadStrokes, sameNode: c.__bapRot === 'alive', ink,
          backW: c.width, backH: c.height, cssW: r.width, cssH: r.height, ratio };
      });
      check(rot1.sameNode, `${label} 회전: 캔버스 노드가 교체되면 안 된다(3중 보호 계약 — 노드가 바뀌면 획도 사라진다)`);
      check(rot1.empty === false && rot1.strokes === rot0.strokes && rot1.ink > 0,
        `${label} 회전: 그려 둔 서명이 보존돼야 한다 (empty=${rot1.empty} strokes=${rot0.strokes}→${rot1.strokes} ink=${rot1.ink})`);
      check(Math.abs(rot1.backW - rot1.cssW * rot1.ratio) <= 2,
        `${label} 회전: 백킹 스토어 가로가 새 CSS 폭×DPR로 다시 잡혀야 한다 (backing ${rot1.backW} vs ${Math.round(rot1.cssW * rot1.ratio)})`);
      check(Math.abs(rot1.backH - rot1.cssH * rot1.ratio) <= 2,
        `${label} 회전: 백킹 스토어 세로가 새 CSS 높이×DPR로 다시 잡혀야 한다 (backing ${rot1.backH} vs ${Math.round(rot1.cssH * rot1.ratio)})`);
      // 넓어진 폭의 **오른쪽 끝까지** 실제로 기록되는가 — 회전 전 백킹 스토어를 그대로 쓰면 여기서 잉크가 끊긴다.
      await page.locator('[data-a="cust-sign-clear"]').click();
      await page.waitForTimeout(80);
      const edge = await page.evaluate(() => {
        const c = document.querySelector('#signCanvas'), r = c.getBoundingClientRect();
        const mk = (t, x, y) => new MouseEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1 });
        const y = r.top + r.height / 2;
        c.dispatchEvent(mk('mousedown', r.left + 20, y));
        for (let x = 20; x <= r.width - 20; x += 8) c.dispatchEvent(mk('mousemove', r.left + x, y));
        c.dispatchEvent(mk('mousemove', r.left + r.width - 20, y));// 끝점을 정확히 찍는다(측정 오차 제거)
        c.dispatchEvent(mk('mouseup', r.left + r.width - 20, y));
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let last = -1;
        for (let x = c.width - 1; x >= 0; x -= 1) { let hit = false;
          for (let yy = 0; yy < c.height; yy += 1) { const o = (yy * c.width + x) * 4; if (d[o] < 100 && d[o + 1] < 100 && d[o + 2] < 100) { hit = true; break; } }
          if (hit) { last = x; break; } }
        const ratio = Math.max(window.devicePixelRatio || 1, 1);
        return { last, expect: Math.round((r.width - 20) * ratio), backW: c.width };
      });
      check(edge.last > 0 && Math.abs(edge.last - edge.expect) <= 12,
        `${label} 회전: 회전 뒤 서명판 오른쪽 끝까지 기록돼야 한다 (잉크 끝 ${edge.last} / 기대 ${edge.expect} / 백킹 폭 ${edge.backW})`);
      await page.setViewportSize(vp);
      await page.waitForTimeout(450);
      await page.locator('[data-a="cust-sign-clear"]').click();
      await page.waitForTimeout(80);
    }

    // ── beta.23 LOW-7: 서명을 하면 "서명을 해주세요." 오류 문구가 그 자리에서 사라져야 한다 ──
    //   남아 있으면 손님은 자기가 뭘 잘못한 줄 알고 [지우고 다시]를 눌러 처음부터 다시 쓴다.
    await page.locator('#custAmountInput').fill('1000');
    await page.waitForTimeout(80);
    await page.locator('[data-a="cust-sign-submit"]').click();
    await page.waitForTimeout(150);
    const signErrBefore = (await page.locator('#custSignErr').innerText()).trim();
    check(signErrBefore.includes('서명'), `${label} 무서명 제출: 서명을 요구하는 안내가 나와야 한다 (got "${signErrBefore}")`);
    await drawSignature(page, touch);
    await page.waitForTimeout(150);
    const signErrAfter = (await page.locator('#custSignErr').innerText()).trim();
    check(signErrAfter === '', `${label} 서명 후: "${signErrBefore}" 문구가 즉시 사라져야 한다 (got "${signErrAfter}")`);

    check(pageErrors.length === 0, `${label} 손님 화면 타이핑: 콘솔/페이지 오류가 없어야 한다 (${JSON.stringify(pageErrors.slice(0, 3))})`);
  } finally {
    await page.close();
    await context.close();
  }
}

// ── beta.55(C2, 사용자 결정 §1-6): 태블릿 가로·세로 — 손님 요청 화면·사장님 확인·사용 등록 창·증표가 스크롤 없이 ──
//   현장 캡처: 1024×768 가로 태블릿에서 [사장님 확인 받기]가 화면 밖이었다. 가로에서는 두 칸(왼쪽 금액·오른쪽 서명)이다.
//   세로 태블릿(768×1024·800×1280)은 예전 한 줄 배치 그대로다. 회전(가로↔세로)으로 배치가 바뀌어도 캔버스 노드와 획은 그대로여야 한다.
// ── beta.61: [이력] > [월별] — 폰 4폭 + 태블릿 6종에서 가로 넘침 0 ─────────────────────────────
//   가장 긴 줄을 심는다: 7자리 금액(1,234,567원), 공공기관 결합 라벨 + 아주 긴 부서명, 긴 이름의 오래 안 온 손님.
//   표는 고정 열이라 소속·부서 칸이 줄바꿈되고 금액 칸은 한 줄이어야 한다(금액이 칸 밖으로 넘치면 실패).
const MONTH_LONG_DEPT = '어르신복지과 노인일자리지원팀 공공형사업담당';
async function runMonthProfile(browser, url, w, h) {
  const tag = `월별 ${w}×${h}`;
  const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
  await context.route('**/api/**', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { errors.push('native dialog: ' + d.type()); d.dismiss().catch(() => {}); });
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
    await seed(page);
    await page.evaluate(({ t, longOrg, longDept, longName }) => new Promise((resolve, reject) => {
      const req = indexedDB.open('prepaid-ledger-db');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const tx = req.result.transaction(['employees', 'transactions'], 'readwrite');
        const es = tx.objectStore('employees'), ts = tx.objectStore('transactions');
        const base = { note: '', isDeleted: false, phone: '', phoneConsent: false, yearMonth: '', createdAt: t - 200 * 86400000, updatedAt: t };
        es.put({ ...base, id: 'r-m-1', org: longOrg, orgKind: 'public', dept: longDept, name: longName });
        es.put({ ...base, id: 'r-m-2', org: '개인', orgKind: '', dept: '', name: longName + '둘' });
        const row = (id, employeeId, type, amount, extra) => ts.put({ id, employeeId, type, amount, beforeBalance: 0, afterBalance: 0, reason: '', note: '', targetTransactionId: null, signatureData: '', signatureHash: '', txHash: '', prevHash: '', createdAt: t + 50, ...extra });
        row('r-m-tx1', 'r-m-1', 'open', 9876543, {});
        row('r-m-tx2', 'r-m-1', 'use', 1234567, { createdAt: t + 60 });
        row('r-m-tx3', 'r-m-1', 'adjust', -1234567, { createdAt: t + 70 });
        row('r-m-tx4', 'r-m-2', 'open', 7654321, { createdAt: t + 80, occurredAt: t - 90 * 86400000 });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      };
    }), { t: Date.now(), longOrg: LONG_ORG, longDept: MONTH_LONG_DEPT, longName: LONG_NAME });
    await page.reload({ waitUntil: 'load' });
    await unlock(page);
    await page.locator('[data-a="screen"][data-screen="history"]').click();
    await page.locator('[data-a="history-tab"][data-tab="month"]').click();
    await page.waitForSelector('#monthCard', { timeout: 8000 });
    await noHorizontalOverflow(page, `${tag} 이번 달`, w);
    const m = await page.evaluate(() => {
      const cw = document.documentElement.clientWidth;
      const over = [];
      document.querySelectorAll('#monthNav, #monthNav *, #monthCard, #monthCard *, #monthRemain, #monthRemain *, #monthIdle, #monthIdle *').forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        if (r.right > cw + 1 || r.left < -1) over.push((el.id || el.className || el.tagName) + ' → ' + el.innerText.slice(0, 30));
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline') over.push('clip ' + (el.id || el.className || el.tagName) + ' → ' + el.innerText.slice(0, 30));
      });
      const btns = [...document.querySelectorAll('[data-a="month-prev"], [data-a="history-tab"]')].map(b => { const r = b.getBoundingClientRect(); return { a: b.dataset.a, h: r.height, w: r.width }; });
      // 큰 숫자(쓴 금액·들어온 선금)는 한 줄 — 7자리 금액의 '원'이 아랫줄로 떨어지면 숫자를 잘못 읽는다.
      const bigWrap = [...document.querySelectorAll('#monthCard .month-v')].filter(el => el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).fontSize) * 1.8).map(el => el.innerText);
      return { over, btns, bigWrap, idle: !!document.getElementById('monthIdle'), rows: document.querySelectorAll('#monthTable tbody tr').length };
    });
    check(m.over.length === 0, `${tag}: 월별 화면 요소가 화면 밖으로 나가거나 잘렸다 ${JSON.stringify(m.over.slice(0, 5))}`);
    check(m.bigWrap.length === 0, `${tag}: 이 달 요약의 큰 금액이 두 줄로 꺾였다 ${JSON.stringify(m.bigWrap)}`);
    check(m.btns.length >= 4 && m.btns.every(b => b.h >= 44 && b.w >= 44), `${tag}: 탭·◀ 버튼은 44px 이상이어야 한다 ${JSON.stringify(m.btns)}`);
    check(m.idle && m.rows >= 2, `${tag}: 시드가 표(2줄 이상)와 오래 안 온 손님을 그려야 잴 수 있다 (rows ${m.rows}, idle ${m.idle})`);
    // 빈 달(지난달)도 넘침 0
    await page.locator('[data-a="month-prev"]').click();
    await page.waitForTimeout(120);
    await noHorizontalOverflow(page, `${tag} 지난달`, w);
    check(errors.length === 0, `${tag}: 페이지 오류·기본 팝업 ${JSON.stringify(errors.slice(0, 3))}`);
  } finally { await context.close(); }
}

// ── beta.61(구역 D): "부서를 옮긴 분인가요?" 창 — 폰 4폭 + 태블릿 6종 × 후보 1명·12명 ─────────────────────────────
//   계약: 창이 화면 안 · 창 자체는 스크롤 없음(목록만 스크롤) · [이대로 받기](진한 버튼 하나)·[취소]가 스크롤 없이 보이고 ≥44px ·
//         줄마다 두 칸(≥44px, 글자 안 잘림) · 가로 넘침 0 · 12명이면 목록 끝까지 내려 마지막 줄을 고를 수 있고 고른 뒤 목록이 맨 위로 튀지 않는다.
//   가장 긴 줄을 심는다: 긴 이름 + 긴 옛 부서 + 긴 새 부서 + 7자리 잔액. 옛 부서는 사람마다 달라 "비슷한 부서" 갈림길이 먼저 뜨지 않는다.
const MOVE_NEW_DEPT = '어르신복지과 노인일자리지원팀';
async function runMoveProfile(browser, url, w, h, n) {
  const tag = `부서 이동 창(${n}명) ${w}×${h}`;
  const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
  await context.route('**/api/**', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { errors.push('native dialog: ' + d.type()); d.dismiss().catch(() => {}); });
  const ORG = '서울특별시 강남구청';
  const people = Array.from({ length: n }, (_, i) => ({ id: `r-mv-${i}`, org: ORG, orgKind: 'public', dept: `건강증진과 지역보건${i + 1}팀`, name: i === 0 ? LONG_NAME : `${LONG_NAME.slice(0, 4)}${i}`, amount: 1234567 + i, topups: 0 }));
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
    await seed(page, people);
    await page.reload({ waitUntil: 'load' });
    await unlock(page);
    await page.locator('[data-a="screen"][data-screen="settings"]').click();
    const csv = ['소속,부서,이름,금액', ...people.map(p => `${ORG},${MOVE_NEW_DEPT},${p.name},9000`)].join('\r\n') + '\r\n';
    await page.locator('#csvFile').setInputFiles({ name: 'move.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿' + csv, 'utf8') });
    await page.waitForSelector('.move-modal', { timeout: 10000 });
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `move-${n}-${w}x${h}.png`) }).catch(() => {});
    await noHorizontalOverflow(page, `${tag}`, w);
    const m = await page.evaluate(() => {
      const modal = document.querySelector('.move-modal');
      const list = modal.querySelector('.move-list');
      const r = el => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height, sw: el.scrollWidth, cw: el.clientWidth, text: el.innerText.trim() }; };
      return {
        vh: innerHeight, vw: document.documentElement.clientWidth, modal: r(modal), msh: modal.scrollHeight, mch: modal.clientHeight,
        list: { ...r(list), sh: list.scrollHeight, ch: list.clientHeight },
        rows: modal.querySelectorAll('.move-row').length,
        primary: [...modal.querySelectorAll('.btn-primary')].map(r),
        actions: [...modal.querySelectorAll('.choice-actions [data-a="choice-pick"]')].map(r),
        opts: [...modal.querySelectorAll('[data-a="move-pick"]')].map(r),
        qs: [...modal.querySelectorAll('.move-q')].map(r)
      };
    });
    check(m.rows === n, `${tag}: 줄 ${n}개가 그려져야 한다 (got ${m.rows})`);
    check(m.modal.top >= -1 && m.modal.bottom <= m.vh + 1 && m.modal.left >= -1 && m.modal.right <= m.vw + 1, `${tag}: 창이 화면 밖으로 나갔다 (${Math.round(m.modal.top)}~${Math.round(m.modal.bottom)} / vh ${m.vh})`);
    check(m.msh <= m.mch + 1, `${tag}: 창 전체가 스크롤된다 — 목록만 스크롤해야 한다 (scrollHeight ${m.msh} > ${m.mch})`);
    check(m.modal.sw <= m.modal.cw + 1, `${tag}: 창 안 가로 넘침 (${m.modal.sw} > ${m.modal.cw})`);
    check(m.primary.length === 1 && m.primary[0].text === '이대로 받기', `${tag}: 진한 버튼은 [이대로 받기] 하나 (${JSON.stringify(m.primary.map(b => b.text))})`);
    check(m.actions.length === 2 && m.actions.every(b => b.bottom <= m.vh + 1 && b.top >= -1 && b.height >= 44), `${tag}: [이대로 받기]·[취소]가 스크롤 없이 보이고 44px 이상 (${JSON.stringify(m.actions.map(b => [b.text, Math.round(b.top), Math.round(b.bottom), Math.round(b.height)]))})`);
    check(m.opts.length === 2 * n && m.opts.every(b => b.height >= 44 && b.sw <= b.cw + 1 && b.right <= m.vw + 1), `${tag}: 줄마다 두 칸(44px 이상·글자 안 잘림·화면 안)`);
    check(m.qs.every(q => q.sw <= q.cw + 1 && q.right <= m.vw + 1), `${tag}: 물음 문장이 잘리거나 화면 밖으로 나갔다`);
    if (n === 1) check(m.list.sh <= m.list.ch + 1, `${tag}: 한 명이면 목록도 스크롤 없이 다 보여야 한다 (${m.list.sh} > ${m.list.ch})`);
    // 12명: 목록 끝까지 내려 마지막 줄을 고른다 → 그 줄만 바뀌고 목록은 그 자리에 있다(전체 render로 맨 위로 튀지 않음).
    const last = n - 1;
    await page.evaluate(() => { const l = document.querySelector('.move-list'); l.scrollTop = l.scrollHeight; });
    await page.waitForTimeout(80);
    const before = await page.evaluate(() => document.querySelector('.move-list').scrollTop);
    await page.locator(`.move-row[data-i="${last}"] [data-a="move-pick"][data-val="move"]`).click();
    await page.waitForTimeout(120);
    const after = await page.evaluate(i => ({ top: document.querySelector('.move-list').scrollTop, on: document.querySelector(`.move-row[data-i="${i}"] [data-val="move"]`).getAttribute('aria-checked'), lb: document.querySelector(`.move-row[data-i="${i}"]`).getBoundingClientRect().bottom, listB: document.querySelector('.move-list').getBoundingClientRect().bottom }), last);
    check(after.on === 'true', `${tag}: 마지막 줄의 '옮기기'를 고를 수 있어야 한다`);
    check(after.lb <= after.listB + 1, `${tag}: 목록 끝까지 내리면 마지막 줄이 목록 안에 다 보여야 한다`);
    if (n > 1 && m.list.sh > m.list.ch + 1) check(Math.abs(after.top - before) <= 1 && before > 0, `${tag}: 고른 뒤 목록 스크롤이 그대로여야 한다 (${before} → ${after.top})`);
    await page.locator('.move-modal [data-a="choice-pick"][data-val="cancel"]').click();
    await page.waitForTimeout(150);
    check(await page.locator('.move-modal').count() === 0, `${tag}: [취소]로 창이 닫혀야 한다`);
    check(errors.length === 0, `${tag}: 페이지 오류·기본 팝업 ${JSON.stringify(errors.slice(0, 3))}`);
  } finally { await context.close(); }
}

const TABLET_PROFILES = [
  { w: 1024, h: 768 }, { w: 1280, h: 800 }, { w: 1180, h: 820 }, { w: 960, h: 600 },
  { w: 800, h: 1280 }, { w: 768, h: 1024 }
];
async function runTabletProfile(browser, url, w, h) {
  const tag = `${w}×${h}`;
  const landscape = w > h;
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: false, hasTouch: true });
  await context.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[]' }));
  const page = await context.newPage();
  page.on('dialog', d => d.accept());
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(url, { waitUntil: 'load' });
    await seed(page);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#custSearchInput');
    await page.locator('#custSearchInput').fill('김수');
    await page.waitForSelector('[data-a="cust-confirm"]');
    await page.locator('[data-a="cust-confirm"]').click();
    await page.waitForSelector('.cust-sig #signCanvas');
    await page.waitForTimeout(250);
    await noHorizontalOverflow(page, `태블릿 ${tag} 손님 요청 화면`, w);
    await fitsInFirstViewport(page, `태블릿 ${tag}`);
    const lay = await page.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      const inp = r('#custAmountInput'), cv = r('.cust-sig #signCanvas'), sub = r('[data-a="cust-sign-submit"]');
      return { inpRight: inp.right, inpBottom: inp.bottom, cvLeft: cv.left, cvTop: cv.top, cvBottom: cv.bottom, cvH: cv.height, cvW: cv.width, subTop: sub.top };
    });
    if (landscape) {
      check(lay.cvLeft >= lay.inpRight - 1, `태블릿 ${tag} 가로: 서명판은 금액 칸 오른쪽 칸에 와야 한다 (금액 칸 오른쪽 ${Math.round(lay.inpRight)} / 서명판 왼쪽 ${Math.round(lay.cvLeft)})`);
      check(lay.cvH >= 150, `태블릿 ${tag} 가로: 서명판 높이가 너무 낮다 (${Math.round(lay.cvH)}px)`);
    } else {
      check(lay.inpBottom <= lay.cvTop + 1, `태블릿 ${tag} 세로: 서명판은 금액 칸 아래에 와야 한다`);
      check(lay.cvH >= 200, `태블릿 ${tag} 세로: 서명판은 태블릿 크기(200px 이상)여야 한다 (${Math.round(lay.cvH)}px)`);
    }
    check(lay.cvW >= 300, `태블릿 ${tag}: 서명판 폭이 너무 좁다 (${Math.round(lay.cvW)}px)`);
    check(lay.cvBottom <= lay.subTop + 1, `태블릿 ${tag}: [사장님 확인 받기]는 서명판 아래에 와야 한다`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-tablet-compose-${w}x${h}.png`) }).catch(() => {});
    // 회전 — 가로↔세로로 배치가 바뀌어도 캔버스 노드·획이 그대로이고 백킹 스토어가 새 크기로 다시 잡힌다.
    await drawSignature(page, false);
    await page.waitForTimeout(80);
    const r0 = await page.evaluate(() => { const c = document.querySelector('#signCanvas'); c.__bapRot = 'alive'; return window.__prepaidTestHooks.lockState().signPadStrokes; });
    await page.setViewportSize({ width: h, height: w });
    await page.waitForTimeout(450);
    const r1 = await page.evaluate(() => { const c = document.querySelector('#signCanvas'); const r = c.getBoundingClientRect(); const st = window.__prepaidTestHooks.lockState(); return { same: c.__bapRot === 'alive', strokes: st.signPadStrokes, empty: st.signPadEmpty, backW: c.width, backH: c.height, cssW: r.width, cssH: r.height }; });
    check(r1.same && !r1.empty && r1.strokes === r0 && r0 >= 1, `태블릿 ${tag} 회전: 캔버스 노드와 그려 둔 서명이 그대로여야 한다 (same=${r1.same} strokes ${r0}→${r1.strokes})`);
    check(Math.abs(r1.backW - r1.cssW * 2) <= 2 && Math.abs(r1.backH - r1.cssH * 2) <= 2, `태블릿 ${tag} 회전: 백킹 스토어가 새 CSS 크기×DPR로 다시 잡혀야 한다 (${r1.backW}×${r1.backH} vs ${Math.round(r1.cssW * 2)}×${Math.round(r1.cssH * 2)})`);
    await fitsInFirstViewport(page, `태블릿 ${tag}→회전 ${h}×${w}`);
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(450);
    // 사장님 확인 화면 — 요청 금액·서명·숫자판 12키·[처음으로]·남은 초가 스크롤 없이
    await page.locator('#custAmountInput').fill('18000');
    await page.locator('[data-a="cust-sign-submit"]').click();
    await page.waitForSelector('.pin-req-amt');
    await page.waitForTimeout(200);
    await noHorizontalOverflow(page, `태블릿 ${tag} 사장님 확인 화면`, w);
    const pin = await page.evaluate(() => {
      window.scrollTo(0, 0);
      const b = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      return { vh: innerHeight, vw: document.documentElement.clientWidth, keys: [...document.querySelectorAll('.pin-key')].map(b), amt: b(document.querySelector('.pin-req-amt')),
        sign: b(document.querySelector('.pin-req-sign img')), back: b(document.querySelector('[data-a="pin-to-cust"]')), left: document.querySelector('.pin-ho-left') ? b(document.querySelector('.pin-ho-left')) : null };
    });
    const inV = r => r && r.top >= -1 && r.bottom <= pin.vh + 1 && r.left >= -1 && r.right <= pin.vw + 1;
    check(pin.keys.length === 12 && pin.keys.every(inV), `태블릿 ${tag} 사장님 확인 화면: 숫자판 12키가 스크롤 없이 보여야 한다 (마지막 키 아래 ${Math.round(Math.max(...pin.keys.map(k => k.bottom)))} / vh ${pin.vh})`);
    check(inV(pin.amt) && inV(pin.sign), `태블릿 ${tag} 사장님 확인 화면: 손님 금액과 서명이 스크롤 없이 보여야 한다`);
    check(inV(pin.back) && inV(pin.left), `태블릿 ${tag} 사장님 확인 화면: [처음으로]와 남은 초가 스크롤 없이 보여야 한다 (${pin.back && Math.round(pin.back.bottom)} / vh ${pin.vh})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-tablet-pin-${w}x${h}.png`) }).catch(() => {});
    await page.waitForFunction(() => !(window.__prepaidTestHooks.lockState().pinKeyGuardLeft > 0), null, { timeout: 5000 }).catch(() => {});
    for (const key of ['1', '2', '3', '4']) await page.locator(`[data-a="pin-key"][data-key="${key}"]`).click();
    await page.waitForSelector('#useAmount', { timeout: 15000 });
    await page.waitForTimeout(200);
    await noHorizontalOverflow(page, `태블릿 ${tag} 사용 등록 창`, w);
    const mod = await page.evaluate(() => { const s = document.querySelector('[data-a="save-use"]').getBoundingClientRect(); const sg = document.querySelector('.sig-pre').getBoundingClientRect(); const a = document.activeElement;
      return { vh: innerHeight, save: { top: s.top, bottom: s.bottom }, sig: { top: sg.top, bottom: sg.bottom }, active: a ? (a.dataset.a || a.id || a.tagName) : '' }; });
    check(mod.save.top >= -1 && mod.save.bottom <= mod.vh + 1, `태블릿 ${tag} 사용 등록 창: [저장]이 스크롤 없이 보여야 한다 (${Math.round(mod.save.bottom)} / vh ${mod.vh})`);
    check(mod.sig.top >= -1 && mod.sig.bottom <= mod.vh + 1, `태블릿 ${tag} 사용 등록 창: 손님 서명이 스크롤 없이 보여야 한다`);
    check(mod.active === 'save-use', `태블릿 ${tag} 사용 등록 창: 손님 요청에서 열리면 첫 초점은 [저장]이다 (got ${mod.active})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-tablet-modal-${w}x${h}.png`) }).catch(() => {});
    await page.locator('[data-a="save-use"]').click();
    await page.waitForSelector('.receipt-modal .namecard', { timeout: 10000 });
    await page.waitForTimeout(200);
    await noHorizontalOverflow(page, `태블릿 ${tag} 증표`, w);
    const rc = await page.evaluate(() => { const c = document.querySelector('.namecard').getBoundingClientRect(); const b = (document.querySelector('.receipt-modal [data-a="receipt-close"]') || document.querySelector('.receipt-modal [data-a="close-modal"]')).getBoundingClientRect();
      return { vh: innerHeight, vw: document.documentElement.clientWidth, card: { top: c.top, bottom: c.bottom, left: c.left, right: c.right }, btn: { top: b.top, bottom: b.bottom } }; });
    check(rc.card.left >= -1 && rc.card.right <= rc.vw + 1 && rc.card.top >= -1 && rc.card.bottom <= rc.vh + 1, `태블릿 ${tag} 증표: 카드가 화면 안에 다 보여야 한다`);
    check(rc.btn.top >= -1 && rc.btn.bottom <= rc.vh + 1, `태블릿 ${tag} 증표: [닫고 손님 화면으로]가 스크롤 없이 보여야 한다 (${Math.round(rc.btn.bottom)} / vh ${rc.vh})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-tablet-receipt-${w}x${h}.png`) }).catch(() => {});
    check(errors.length === 0, `태블릿 ${tag}: 페이지 오류가 없어야 한다 (${JSON.stringify(errors.slice(0, 3))})`);
  } finally {
    await page.close();
    await context.close();
  }
}

// ── 1.0(PN): 확인 번호 · 임시 저장 — 새 화면 넷(compose + 보조 버튼, 번호 판, 완료 화면, 사장님 목록 창) × 폰 4폭 + 태블릿 6종 ──
//   계약: 스크롤 없이 한 화면(compose는 기존 fits 계약 그대로 — 버튼이 넷이 돼도 금액 칸·서명판 전체·버튼·링크·여유 30px),
//         가로 넘침 0, 버튼 48px 이상·글자 안 잘림. 가장 긴 이름(LONG_NAME)·확인 기다리는 금액 한 줄이 떠 있는 상태로 잰다.
const HOLD_CODE = '4821';
async function seedHold(page) {
  await page.evaluate(code => new Promise((resolve, reject) => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 80; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 80); g.strokeStyle = '#000'; g.lineWidth = 3; g.beginPath(); g.moveTo(20, 60); g.lineTo(160, 20); g.lineTo(300, 60); g.stroke();
    const sig = c.toDataURL('image/png'); const t = Date.now(); const d = new Date(t); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const req = indexedDB.open('prepaid-ledger-db');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result; const tx = db.transaction(['employees', 'meta'], 'readwrite'); const es = tx.objectStore('employees'), ms = tx.objectStore('meta');
      const codes = { 'r-emp-1': '7306', 'r-emp-2': code, 'r-emp-3': '5913' };
      const g2 = es.getAll(); g2.onsuccess = () => { (g2.result || []).forEach(e => es.put({ ...e, code: codes[e.id] })); };
      ms.put({ key: 'holdEnabled', value: true });
      ms.put({ key: 'holdCodesUsed', value: Object.values(codes) });
      ms.put({ key: 'holdQueue', value: [{ id: 'rq-1', employeeId: 'r-emp-2', amount: 123450, sig, at: t - 60000, day }] });
      tx.oncomplete = () => resolve(true); tx.onerror = () => reject(tx.error);
    };
  }), HOLD_CODE);
}
async function runHoldProfile(browser, url, w, h) {
  const tag = `임시 저장 ${w}×${h}`;
  const phone = w <= 640;
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: phone, hasTouch: true });
  await context.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[]' }));
  const page = await context.newPage();
  page.on('dialog', d => d.accept());
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const vis = (r, vh, vw) => r && r.top >= -1 && r.bottom <= vh + 1 && r.left >= -1 && r.right <= vw + 1;
  const fitText = sel => page.evaluate(s => [...document.querySelectorAll(s)].map(b => ({ t: b.innerText.replace(/\n/g, ' '), ok: b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1 })), sel);
  try {
    await page.goto(url, { waitUntil: 'load' });
    await seed(page); await seedHold(page);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#custSearchInput');
    await page.locator('#custSearchInput').fill('김수');
    await page.waitForSelector('[data-a="cust-confirm"]');
    await page.locator('[data-a="cust-confirm"]').click();
    await page.waitForSelector('.cust-sig #signCanvas');
    await page.waitForTimeout(250);
    // ① compose + 보조 버튼(확인 기다리는 금액 한 줄이 떠 있는 상태)
    check((await page.locator('#custAmtErr').innerText()) === '확인 기다리는 금액 123,450원 (1건)', `${tag} compose: 확인 기다리는 금액 한 줄이 오류 자리에 (got ${JSON.stringify(await page.locator('#custAmtErr').innerText())})`);
    await noHorizontalOverflow(page, `${tag} compose`, w);
    const m = await page.evaluate(() => {
      window.scrollTo(0, 0);
      const box = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
      return { vh: innerHeight, vw: document.documentElement.clientWidth, input: box(document.querySelector('#custAmountInput')), canvas: box(document.querySelector('.cust-sig #signCanvas')),
        buttons: [...document.querySelectorAll('.cust-actions button')].map(b => ({ t: b.innerText.replace(/\n/g, ' '), ...box(b) })), links: [...document.querySelectorAll('.cust-links button')].map(box) };
    });
    check(m.buttons.length === 4 && m.buttons[1].t === '확인 번호로 임시 저장', `${tag} compose: 버튼 넷([사장님 확인 받기] 다음이 [확인 번호로 임시 저장]) — ${JSON.stringify(m.buttons.map(b => b.t))}`);
    check(vis(m.input, m.vh, m.vw) && vis(m.canvas, m.vh, m.vw), `${tag} compose: 금액 칸·서명판 전체가 스크롤 없이 (서명판 ${Math.round(m.canvas.bottom)} / vh ${m.vh})`);
    m.buttons.concat(m.links).forEach(b => check(vis(b, m.vh, m.vw) && b.height >= 48, `${tag} compose: 버튼 "${b.t || '링크'}" 스크롤 없이·48px 이상 (${Math.round(b.bottom)} / vh ${m.vh}, 높이 ${Math.round(b.height)})`));
    const slack = Math.round(m.vh - Math.max(m.canvas.bottom, ...m.buttons.map(b => b.bottom), ...m.links.map(b => b.bottom)));
    if (phone || h >= w) check(slack >= 30, `${tag} compose: 마지막 요소 아래 여유가 ${slack}px뿐이다(30px 이상)`);
    check(m.canvas.height >= 120, `${tag} compose: 서명판 높이는 줄이지 않는다 (${Math.round(m.canvas.height)}px)`);
    (await fitText('.cust-req-actions button')).forEach(b => check(b.ok, `${tag} compose: 버튼 글자가 잘리지 않는다 — "${b.t}"`));
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-hold-compose-${w}x${h}.png`) }).catch(() => {});
    // ② 번호 판
    await page.locator('#custAmountInput').fill('1000');
    await drawSignature(page, false);
    await page.locator('[data-a="cust-hold-start"]').click();
    await page.waitForSelector('#holdPad');
    await page.waitForTimeout(150);
    await noHorizontalOverflow(page, `${tag} 번호 판`, w);
    const p = await page.evaluate(() => { const b = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
      return { vh: innerHeight, vw: document.documentElement.clientWidth, keys: [...document.querySelectorAll('#holdPad .pin-key')].map(b), title: b(document.querySelector('.hold-pad-title')), amt: b(document.querySelector('.hold-pad-amt')), back: b(document.querySelector('[data-a="hold-pad-back"]')), padScroll: document.querySelector('#holdPad').scrollHeight <= document.querySelector('#holdPad').clientHeight + 1 }; });
    check(p.keys.length === 12 && p.keys.every(k => vis(k, p.vh, p.vw) && k.height >= 48), `${tag} 번호 판: 숫자판 12키가 스크롤 없이·48px 이상 (마지막 ${Math.round(Math.max(...p.keys.map(k => k.bottom)))} / vh ${p.vh})`);
    check(vis(p.title, p.vh, p.vw) && vis(p.amt, p.vh, p.vw) && vis(p.back, p.vh, p.vw) && p.back.height >= 48 && p.padScroll, `${tag} 번호 판: 제목·금액·[뒤로]가 스크롤 없이 (뒤로 ${Math.round(p.back.bottom)} / vh ${p.vh})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-hold-pad-${w}x${h}.png`) }).catch(() => {});
    // ③ 완료 화면
    for (const k of HOLD_CODE) { await page.locator(`#holdPad [data-a="hold-key"][data-key="${k}"]`).click(); await page.waitForTimeout(40); }
    await page.waitForSelector('.cust-held', { timeout: 6000 });
    await noHorizontalOverflow(page, `${tag} 완료 화면`, w);
    const dn = await page.evaluate(() => { const b = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
      return { vh: innerHeight, vw: document.documentElement.clientWidth, card: b(document.querySelector('.cust-held')), btn: b(document.querySelector('.cust-held [data-a="cust-back"]')) }; });
    check(vis(dn.card, dn.vh, dn.vw) && vis(dn.btn, dn.vh, dn.vw) && dn.btn.height >= 48, `${tag} 완료 화면: 카드·[처음으로]가 스크롤 없이 (${Math.round(dn.card.bottom)} / vh ${dn.vh})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-hold-done-${w}x${h}.png`) }).catch(() => {});
    // ④' V2(F-1): 사장님 사용 등록 창(손님 요청) — 확인 기다리는 금액 한 줄이 들어와도 손님 서명·[저장]이 스크롤 없이
    await page.locator('[data-a="cust-back"]').click();
    await page.locator('#custSearchInput').fill('김수');
    await page.waitForSelector('[data-a="cust-confirm"]'); await page.locator('[data-a="cust-confirm"]').click();
    await page.waitForSelector('.cust-sig #signCanvas'); await page.waitForTimeout(200);
    await page.locator('#custAmountInput').fill('1000'); await drawSignature(page, false);
    await page.locator('[data-a="cust-sign-submit"]').click();
    await page.waitForSelector('[data-a="pin-key"]');
    await page.waitForFunction(() => !(window.__prepaidTestHooks.lockState().pinKeyGuardLeft > 0), null, { timeout: 5000 }).catch(() => {});
    for (const key of ['1', '2', '3', '4']) { await page.locator(`[data-a="pin-key"][data-key="${key}"]`).click(); await page.waitForTimeout(60); }
    await page.waitForSelector('#useAmount', { timeout: 15000 }); await page.waitForTimeout(200);
    await noHorizontalOverflow(page, `${tag} 사용 등록 창(확인 기다리는 금액)`, w);
    const um = await page.evaluate(() => { const b = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
      const modal = document.querySelector('.modal'); return { vh: innerHeight, vw: document.documentElement.clientWidth, line: b(document.querySelector('#useHoldLine')), save: b(document.querySelector('[data-a="save-use"]')), sig: b(document.querySelector('.sig-pre')), fs: parseFloat(getComputedStyle(document.querySelector('#useHoldLine')).fontSize), txt: document.querySelector('#useHoldLine').innerText }; });
    check(um.txt.startsWith('확인 기다리는 금액 124,450원(2건) — 지금 쓸 수 있는 금액'), `${tag} 사용 등록 창: 확인 기다리는 금액 한 줄 (${JSON.stringify(um.txt)})`);
    check(um.fs >= 15 && vis(um.line, um.vh, um.vw), `${tag} 사용 등록 창: 그 줄은 15px 이상·화면 안`);
    check(vis(um.save, um.vh, um.vw) && um.save.height >= 44 && vis(um.sig, um.vh, um.vw), `${tag} 사용 등록 창: [저장]·손님 서명이 스크롤 없이 (저장 ${Math.round(um.save.bottom)} / vh ${um.vh})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-hold-use-${w}x${h}.png`) }).catch(() => {});
    await page.locator('.modal [data-a="close-modal"]').first().click();
    // ④ 사장님 목록 창(2건 — 가장 긴 이름)
    await page.waitForSelector('.hold-banner', { timeout: 10000 });
    await page.waitForTimeout(300);
    await noHorizontalOverflow(page, `${tag} 홈(배너)`, w);
    (await fitText('.hold-banner strong')).forEach(b => check(b.ok, `${tag} 홈 배너 글자가 잘리지 않는다 — "${b.t}"`));
    await page.locator('.hold-banner').click();
    await page.waitForSelector('.hold-modal');
    await page.waitForTimeout(200);
    await noHorizontalOverflow(page, `${tag} 목록 창`, w);
    const ls = await page.evaluate(() => { const b = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
      const modal = document.querySelector('.hold-modal'); const first = document.querySelector('.hold-item');
      return { vh: innerHeight, vw: document.documentElement.clientWidth, modal: b(modal), all: b(document.querySelector('[data-a="hold-confirm-all"]')), ok: b(first.querySelector('[data-a="hold-confirm"]')), ret: b(first.querySelector('[data-a="hold-return"]')),
        amt: b(first.querySelector('.hold-item-amt')), name: b(first.querySelector('.hold-item-name')), itemRight: b(first).right, n: document.querySelectorAll('.hold-item').length }; });
    check(ls.n === 2 && vis(ls.modal, ls.vh, ls.vw), `${tag} 목록 창: 2건·창이 화면 안 (${Math.round(ls.modal.bottom)} / vh ${ls.vh})`);
    check(vis(ls.all, ls.vh, ls.vw) && ls.all.height >= 48 && vis(ls.ok, ls.vh, ls.vw) && ls.ok.height >= 48 && vis(ls.ret, ls.vh, ls.vw), `${tag} 목록 창: [모두 그대로 확인]·첫 건의 [그대로 확인]·[돌려보내기]가 스크롤 없이 (그대로 확인 ${Math.round(ls.ok.bottom)} / vh ${ls.vh})`);
    check(ls.amt.right <= ls.itemRight + 1 && ls.name.right <= ls.amt.left + 1, `${tag} 목록 창: 긴 이름과 금액이 겹치지 않는다`);
    // V2(F-5): 머리의 [닫기]는 맨 위에(44px 이상), 글씨는 전부 15px 이상
    const hd = await page.evaluate(() => { const b = document.querySelector('.hold-close-top').getBoundingClientRect(); const small = []; document.querySelectorAll('.hold-modal *').forEach(el => { if ([...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(el).fontSize) < 15) small.push(el.className || el.tagName); }); return { top: b.top, bottom: b.bottom, h: b.height, vh: innerHeight, small }; });
    check(hd.top >= 0 && hd.bottom <= hd.vh && hd.h >= 44, `${tag} 목록 창: 머리의 [닫기]가 화면 안·44px 이상 (${Math.round(hd.top)}~${Math.round(hd.bottom)})`);
    check(hd.small.length === 0, `${tag} 목록 창: 15px 미만 글씨 없음 (${JSON.stringify(hd.small)})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-hold-list-${w}x${h}.png`) }).catch(() => {});
    check(errors.length === 0, `${tag}: 페이지 오류가 없어야 한다 (${JSON.stringify(errors.slice(0, 3))})`);
  } finally {
    await page.close();
    await context.close();
  }
}

// ── beta.55(A2): 장부 지키기 카드·선택창·백업 암호 창·되찾기 확인창 — 폰 세로 예산과 태블릿 가로 ─────────────────
//   계약: ① 카드 안 가로 넘침 0, 진한 버튼 하나(≥48px), 작은 버튼 셋은 한 줄·각 ≥44px·글자 안 잘림, 글씨 링크 ≥40px
//         ② [지금 백업하기] 선택창·백업 암호 창·되찾기 확인창은 **스크롤 없이** 진한 버튼까지 화면 안(창 안 스크롤 없음)
//   중계 서버는 전부 500(서버 백업 실패 경로 = 상태 상자가 가장 긴 경고 문구일 때를 잰다).
const GUARD_PROFILES = [{ w: 360, h: 640 }, { w: 390, h: 844 }, { w: 768, h: 1024 }, { w: 1024, h: 768 }];
async function runGuardProfile(browser, url, w, h) {
  const tag = `백업 파일 카드 ${w}×${h}`;
  const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
  await context.route('**/api/**', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { errors.push('native dialog: ' + d.type()); d.dismiss().catch(() => {}); });
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
    await seed(page);
    await page.evaluate(() => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const t = r.result.transaction('meta', 'readwrite'); const m = t.objectStore('meta'); const now = Date.now();
      m.put({ key: 'restaurantId', value: 'rid-guard' }); m.put({ key: 'relayStoreName', value: '반응형 테스트 식당' }); m.put({ key: 'relayRegisteredAt', value: now }); m.put({ key: 'districtSyncedAt', value: now }); m.put({ key: 'myKeyBackedUpAt', value: now });
      t.oncomplete = () => res(true); t.onerror = () => rej(t.error); }; r.onerror = () => rej(r.error); }));
    await page.reload({ waitUntil: 'load' });
    await unlock(page);
    await page.waitForFunction(() => { const H = window.__prepaidTestHooks; return H && H.cloudState && H.cloudState().failSince > 0; }, null, { timeout: 15000 }).catch(() => {});
    await page.locator('[data-a="screen"][data-screen="settings"]').click();
    const head = page.locator('.fold-head[data-card="ledger"]');
    await head.click();
    await page.waitForSelector('#guardState');
    await head.scrollIntoViewIfNeeded();
    await noHorizontalOverflow(page, `${tag} 카드`, w);
    const m = await page.evaluate(() => {
      const card = document.querySelector('.card.settings-card:has(.fold-head[data-card="ledger"])');
      const r = el => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height, sw: el.scrollWidth, cw: el.clientWidth, text: el.innerText.trim() }; };
      return { vw: document.documentElement.clientWidth, card: r(card), primary: [...card.querySelectorAll('.btn-primary')].map(r), three: [...card.querySelectorAll('.guard-three button')].map(r), links: [...card.querySelectorAll('.guard-links .link-btn')].map(r), warn: !!card.querySelector('#guardState.warn') };
    });
    check(m.card.right <= m.vw + 1 && m.card.left >= -1, `${tag}: 카드가 화면 밖으로 나갔다`);
    check(m.warn, `${tag}: 서버 실패 경고 상태(가장 긴 상자)에서 재야 한다`);
    check(m.primary.length === 1 && m.primary[0].height >= 48 && m.primary[0].text === '백업 파일 만들기', `${tag}: 진한 버튼은 [백업 파일 만들기] 하나(≥48px)여야 한다 (${JSON.stringify(m.primary.map(b => [b.text, Math.round(b.height)]))})`);
    check(m.three.length === 3 && new Set(m.three.map(b => Math.round(b.top))).size === 1, `${tag}: [백업 파일로 되찾기][백업 암호][장부 검사]는 한 줄이어야 한다`);
    m.three.forEach(b => {
      check(b.height >= 44, `${tag}: 작은 버튼 "${b.text}" 터치 타겟이 44px 미만 (${Math.round(b.height)}px)`);
      check(b.sw <= b.cw + 1, `${tag}: 작은 버튼 "${b.text}" 글자가 잘렸다`);
      check(b.right <= m.vw + 1, `${tag}: 작은 버튼 "${b.text}"이(가) 화면 밖`);
    });
    // LF-4(L4): 서버 스위치·지우기 글씨 링크는 여전히 이 카드에 없고, 맨 아래에 [다른 기기로 옮기기] 글씨 버튼 하나가 있다(터치 ≥40px·카드 안).
    check(m.links.length === 1 && m.links[0].text === '다른 기기로 옮기기' && m.links[0].height >= 40 && m.links[0].right <= m.vw + 1 && m.links[0].left >= -1, `${tag}: L4 — 글씨 링크는 [다른 기기로 옮기기] 하나뿐(서버 스위치·지우기는 서버 백업 카드로) (${JSON.stringify(m.links.map(l => [l.text, Math.round(l.height)]))})`);
    // LF-3(L3): [서버 백업] 카드 — 글씨 링크 둘(끄기·지우기, ≥40px)·[서버 백업에서 되찾기](≥44px)가 화면 안, 진한 버튼 없음, 가로 넘침 0
    {
      const ch = page.locator('.fold-head[data-card="cloud"]'); check((await ch.count()) === 1, `${tag}: 등록 가게에는 [서버 백업] 카드가 있다`);
      if (await ch.count()) {
        await ch.click(); await page.waitForTimeout(200); await ch.scrollIntoViewIfNeeded();
        await noHorizontalOverflow(page, `${tag} 서버 백업 카드`, w);
        const cm = await page.evaluate(() => { const card = document.querySelector('.card.settings-card:has(.fold-head[data-card="cloud"])'); const r = el => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, height: b.height, sw: el.scrollWidth, cw: el.clientWidth, text: el.innerText.trim() }; };
          return { vw: document.documentElement.clientWidth, card: r(card), primary: card.querySelectorAll('.btn-primary').length, links: [...card.querySelectorAll('.guard-links .link-btn')].map(r), restore: [...card.querySelectorAll('[data-a="cloud-restore"]')].map(r) }; });
        check(cm.card.right <= cm.vw + 1 && cm.card.left >= -1 && cm.card.sw <= cm.card.cw + 1, `${tag}: [서버 백업] 카드가 화면 밖으로 나가거나 가로로 넘쳤다`);
        check(cm.primary === 0, `${tag}: [서버 백업] 카드에는 진한 버튼이 없다 (${cm.primary}개)`);
        check(cm.links.length === 2 && cm.links.every(l => l.height >= 40 && l.right <= cm.vw + 1), `${tag}: [서버 백업] 카드의 글씨 링크 2개(끄기·지우기, ≥40px, 화면 안)`);
        check(cm.restore.length === 1 && cm.restore[0].height >= 44 && cm.restore[0].right <= cm.vw + 1 && cm.restore[0].sw <= cm.restore[0].cw + 1, `${tag}: [서버 백업에서 되찾기]는 44px 이상·글자가 잘리지 않고 화면 안 (${JSON.stringify(cm.restore.map(b => [Math.round(b.height), b.sw, b.cw]))})`);
      }
    }
    // 창 하나를 잰다: 창이 화면 안에 있고, 창 안 스크롤 없이 진한 버튼까지 보인다.
    const dialogFits = async (sel, label) => {
      const d = await page.evaluate(sel => {
        const modal = document.querySelector(sel);
        if (!modal) return null;
        const b = modal.getBoundingClientRect();
        const prim = modal.querySelector('.btn-primary');
        const p = prim ? prim.getBoundingClientRect() : null;
        return { vh: innerHeight, vw: document.documentElement.clientWidth, top: b.top, bottom: b.bottom, left: b.left, right: b.right, sh: modal.scrollHeight, ch: modal.clientHeight, prim: p && { top: p.top, bottom: p.bottom, height: p.height } };
      }, sel);
      check(Boolean(d), `${tag} ${label}: 창이 떠야 한다`);
      if (!d) return;
      check(d.top >= -1 && d.bottom <= d.vh + 1 && d.left >= -1 && d.right <= d.vw + 1, `${tag} ${label}: 창이 화면 밖으로 나갔다 (${Math.round(d.top)}~${Math.round(d.bottom)} / vh ${d.vh})`);
      check(d.sh <= d.ch + 1, `${tag} ${label}: 창 안을 스크롤해야 다 보인다 (scrollHeight ${d.sh} > ${d.ch})`);
      check(Boolean(d.prim) && d.prim.bottom <= d.vh + 1 && d.prim.height >= 44, `${tag} ${label}: 진한 버튼이 스크롤 없이 보이고 ≥44px여야 한다`);
    };
    await page.locator('.settings-card [data-a="backup-now"]').click();
    await page.waitForSelector('#choiceTitle', { timeout: 20000 });
    await dialogFits('.choice-modal', '선택창(서버 실패 + 백업 파일 3갈래)');
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `guard-choice-${w}x${h}.png`) }).catch(() => {});
    await page.locator('.choice-modal [data-a="choice-pick"][data-val="save"]').click();
    await page.waitForSelector('#keyPass2', { timeout: 8000 });
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await dialogFits('.pass-modal', '백업 암호 정하기 창');
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `guard-pass-${w}x${h}.png`) }).catch(() => {});
    // 보안(2026-12): 쉽게 맞힐 수 있는 암호를 거절하면 창 안에 사유가 남는다 — 가장 긴 사유(자판 차례)가 보일 때도 창이 접히지 않는다.
    await page.fill('#keyPass1', '1234567890'); await page.fill('#keyPass2', '1234567890');
    await page.locator('[data-a="pass-ok"]').click(); await page.waitForTimeout(200);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    check((await page.locator('#keyPassHint.bad').innerText().catch(() => '')).includes('차례로'), `${tag} 백업 암호 정하기 창: 거절 사유가 창 안에 남는다`);
    await dialogFits('.pass-modal', '백업 암호 정하기 창(거절 사유가 보일 때)');
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `guard-pass-weak-${w}x${h}.png`) }).catch(() => {});
    await page.locator('[data-a="pass-cancel"]').click();
    await page.waitForTimeout(200);
    // 되찾기 확인창(백업이 지금보다 적다 → 진한 버튼이 [취소])
    const fewer = JSON.stringify({ schemaVersion: 3, appName: '선입금대장', appVersion: 'x', exportedAt: Date.now() - 86400000 * 3, payload: { employees: [{ id: 'r-emp-1', org: '', orgKind: '', dept: '총무부', name: '김민수', note: '', isDeleted: false, phone: '', phoneConsent: false, yearMonth: '', createdAt: Date.now(), updatedAt: Date.now() }], transactions: [], meta: { setupComplete: true, shopName: '반응형 테스트 식당', departments: [] } } });
    await page.locator('#restoreFile').setInputFiles({ name: 'fewer.json', mimeType: 'application/json', buffer: Buffer.from(fewer, 'utf8') });
    await page.waitForSelector('.choice-modal [data-val="cancel"].btn-primary', { timeout: 15000 });
    await dialogFits('.choice-modal', '되찾기 확인창(거래가 적은 백업)');
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `guard-restore-${w}x${h}.png`) }).catch(() => {});
    await page.locator('.choice-modal [data-a="choice-pick"][data-val="cancel"]').click();
    check(errors.length === 0, `${tag}: 페이지 오류·기본 팝업이 없어야 한다 (${JSON.stringify(errors.slice(0, 3))})`);
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

// ── beta.60: [비밀번호를 잊으셨나요?] 복구 화면 — 백업 암호가 있는 기기(①②③ + 게이트 안내)와 없는 기기(③ + 이유 한 줄) ──────────
//   계약(폰 4폭 + 태블릿 6종): 가로 넘침 0 · 버튼 전부와 [돌아가기]가 **스크롤 없이** 화면 안 · 각 버튼 48px 이상·글자 안 잘림 ·
//   안내(소제목·게이트) 안 잘림 · ①을 누르면 뜨는 백업 암호 창의 입력 칸과 [확인]도 스크롤 없이 화면 안.
async function runRecoveryProfile(browser, url, w, h) {
  const tag = `복구 화면 ${w}×${h}`;
  const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
  await context.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[]' }));
  const page = await context.newPage();
  page.on('dialog', d => d.dismiss());
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const salt = crypto.randomBytes(16);
  const passCheck = { v: 1, it: 600000, salt: salt.toString('base64'), hash: crypto.pbkdf2Sync('resp-pass-60', salt, 600000, 32, 'sha256').toString('hex') };
  const measure = () => page.evaluate(() => {
    window.scrollTo(0, 0);
    const b = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
    const clip = el => !!el && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    const sub = document.querySelector('#pinRecoverySub'), gate = document.querySelector('.rec-gate');
    return { vh: innerHeight, vw: document.documentElement.clientWidth, scrollY: window.scrollY,
      buttons: [...document.querySelectorAll('.pin-recovery .action-btn')].map(x => ({ a: x.dataset.a, text: x.innerText.replace(/\n/g, ' ').trim().slice(0, 30), clipped: [...x.querySelectorAll('strong,span')].some(clip), ...b(x) })),
      back: b(document.querySelector('[data-a="pin-forgot-cancel"]')), sub: sub ? { ...b(sub), clipped: clip(sub) } : null, gate: gate ? { ...b(gate), clipped: clip(gate) } : null };
  });
  const inV = (m, r) => r && r.top >= -1 && r.bottom <= m.vh + 1 && r.left >= -1 && r.right <= m.vw + 1;
  const verify = (m, label, n) => {
    check(m.scrollY === 0, `${tag} ${label}: 초기 뷰포트(스크롤 0)에서 재야 한다`);
    check(m.buttons.length === n, `${tag} ${label}: 버튼 ${n}개여야 한다 (${m.buttons.length}개)`);
    m.buttons.forEach(x => {
      check(inV(m, x), `${tag} ${label}: "${x.text}"이(가) 스크롤 없이 보이지 않는다 (${Math.round(x.top)}~${Math.round(x.bottom)} / vh ${m.vh})`);
      check(x.height >= 48, `${tag} ${label}: "${x.text}" 터치 타겟이 48px 미만 (${Math.round(x.height)}px)`);
      check(!x.clipped, `${tag} ${label}: "${x.text}" 글자가 잘렸다`);
    });
    check(inV(m, m.back), `${tag} ${label}: [돌아가기]가 스크롤 없이 보이지 않는다 (${Math.round(m.back.bottom)} / vh ${m.vh})`);
    check(m.sub && inV(m, m.sub) && !m.sub.clipped, `${tag} ${label}: 안내 한 줄이 잘리거나 화면 밖이다`);
  };
  try {
    await page.goto(url, { waitUntil: 'load' });
    await seed(page);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.cust-screen');
    // (가) 백업 암호 없음 — ③ + 이유 한 줄
    await page.locator('[data-a="lock-to-pin"]').click();
    await page.locator('[data-a="pin-forgot"]').click();
    await page.waitForSelector('.pin-recovery');
    await page.waitForTimeout(150);
    await noHorizontalOverflow(page, `${tag} 백업 암호 없음`, w);
    verify(await measure(), '백업 암호 없음', 1);
    // (나) 백업 암호 있음 — ①②③ + 게이트 안내(가장 긴 상태)
    await page.evaluate(check2 => new Promise((resolve, reject) => {
      const req = indexedDB.open('prepaid-ledger-db');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { const t = req.result.transaction(['meta'], 'readwrite'); t.objectStore('meta').put({ key: 'backupPassCheck', value: check2 }); t.oncomplete = () => resolve(true); t.onerror = () => reject(t.error); };
    }), passCheck);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.cust-screen');
    await page.locator('[data-a="lock-to-pin"]').click();
    await page.locator('[data-a="pin-forgot"]').click();
    await page.waitForSelector('[data-a="pin-recover-pass"]');
    await page.waitForTimeout(150);
    await noHorizontalOverflow(page, `${tag} 백업 암호 있음`, w);
    const m = await measure();
    verify(m, '백업 암호 있음', 3);
    check(JSON.stringify(m.buttons.map(x => x.a)) === JSON.stringify(['pin-recover-pass', 'pin-forgot-restore', 'pin-reset']), `${tag}: ①②③ 순서 (${JSON.stringify(m.buttons.map(x => x.a))})`);
    check(m.gate && inV(m, m.gate) && !m.gate.clipped, `${tag}: 60초 게이트 안내가 잘리거나 화면 밖이다`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-recovery-${w}x${h}.png`) }).catch(() => {});
    // ① → 백업 암호 창: 입력 칸·[확인]·[취소]가 스크롤 없이
    await page.locator('[data-a="pin-recover-pass"]').click();
    await page.waitForSelector('#keyPass1');
    await page.waitForTimeout(150);
    await noHorizontalOverflow(page, `${tag} 백업 암호 창`, w);
    const dlg = await page.evaluate(() => { const b = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      const md = document.querySelector('.pass-modal');
      return { vh: innerHeight, vw: document.documentElement.clientWidth, input: b(document.querySelector('#keyPass1')), ok: b(document.querySelector('[data-a="pass-ok"]')), cancel: b(document.querySelector('[data-a="pass-cancel"]')), inner: md ? md.scrollHeight > md.clientHeight + 1 : true }; });
    check(inV(dlg, dlg.input) && inV(dlg, dlg.ok) && inV(dlg, dlg.cancel) && !dlg.inner, `${tag} 백업 암호 창: 입력 칸과 [확인]·[취소]가 스크롤 없이 보여야 한다 (확인 ${Math.round(dlg.ok.bottom)} / vh ${dlg.vh})`);
    await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-recovery-pass-${w}x${h}.png`) }).catch(() => {});
    check(errors.length === 0, `${tag}: 페이지 오류가 없어야 한다 (${JSON.stringify(errors.slice(0, 3))})`);
  } finally {
    await page.close();
    await context.close();
  }
}

// ── beta.60(A3b): 환영 화면의 "홈 화면에 추가" 안내 — 폰 4폭 + 태블릿 가로·세로 ─────────────────────────────
//   설치되지 않은 폰·태블릿에서는 인사 아래에 설치 안내 상자가 붙는다. 계약: 진한 버튼(있으면)과 작은 글씨 탈출구가
//   **초기 뷰포트(스크롤 0)** 안에 있고 44px 이상, 가로 넘침 0. 기기 종류(UA)마다 상자 길이가 달라 셋을 모두 잰다.
const INSTALL_UAS = {
  'android-chrome': 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  'ios-safari': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'inapp': 'Mozilla/5.0 (Linux; Android 14; SM-S918N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0 Mobile Safari/537.36;KAKAOTALK 2411020 (INAPP)',
  'tablet-android': 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'tablet-ipad': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
};
async function runInstallWelcomeProfile(browser, url, w, h, kind) {
  const tag = `설치 안내(${kind}) ${w}×${h}`;
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: w <= 640, hasTouch: true, userAgent: INSTALL_UAS[kind] });
  if (kind === 'tablet-ipad') await context.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5, configurable: true }); });
  await context.route('**/api/**', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }));
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('.setup-welcome', { timeout: 15000 });
    // 안드로이드 크롬은 설치 창이 오면 진한 버튼이 [홈 화면에 추가]로 바뀌고 탈출구가 하나 더 생긴다 — 더 긴 쪽을 잰다.
    if (kind === 'android-chrome' || kind === 'tablet-android') await page.evaluate(() => { const e = new Event('beforeinstallprompt', { cancelable: true }); e.prompt = () => Promise.resolve(); e.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(e); });
    await page.waitForTimeout(150);
    check(await page.locator('#installBox').count() === 1, `${tag}: 설치 안내 상자가 있어야 한다`);
    await noHorizontalOverflow(page, `환영(설치 안내 ${kind})`, w);
    const m = await page.evaluate(() => {
      window.scrollTo(0, 0);
      const els = [...document.querySelectorAll('.setup-welcome .btn-primary, .install-skip .link-btn, .install-url .btn')];
      return { vh: window.innerHeight, cw: document.documentElement.clientWidth, list: els.map(el => { const r = el.getBoundingClientRect(); return { t: (el.innerText || '').trim(), b: r.bottom, h: r.height, r: r.right }; }) };
    });
    check(m.list.length > 0, `${tag}: 누를 것(진한 버튼 또는 탈출구)이 하나 이상`);
    for (const e of m.list) {
      check(e.b <= m.vh + 1, `${tag}: "${e.t}"가 스크롤 없이 보이지 않는다 (아래로 ${Math.max(0, Math.round(e.b - m.vh))}px / vh ${m.vh})`);
      check(e.h >= 44, `${tag}: "${e.t}" 터치 타겟이 44px 미만 (${Math.round(e.h)}px)`);
      check(e.r <= m.cw + 1, `${tag}: "${e.t}"가 오른쪽으로 넘친다`);
    }
  } finally {
    await context.close();
  }
}

// ── beta.60b: 가게 찾기 1/3 — 찾기가 오래 걸려 진행 표시 + [그만두기]가 들어와도 [가게 찾기]·[직접 입력할게요]가 가려지지 않는다 ──
//   계약: 두 칸(가게 이름·지역)만 있고, [가게 찾기]·[직접 입력할게요]·[그만두기]가 초기 뷰포트(스크롤 0) 안에 있으며
//   서로 겹치지 않고(가운데 점에서 elementFromPoint가 자기 자신), 터치 표적 44px 이상. 하니스만 15초를 0.6초로 줄인다.
async function runStoreStopProfile(browser, url, w, h) {
  const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
  const cors = { 'Access-Control-Allow-Origin': '*' };
  await context.addInitScript(() => { window.__storeStopAfterMs = 600; });
  await context.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '[]' }));
  const held = [];
  await context.route('**/api/restaurants**', route => { held.push(route); });   // 응답하지 않는다 — 찾기가 끝나지 않는 날
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('[data-a="setup-welcome-start"], #setupStoreName', { timeout: 8000 });
    if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.locator('[data-a="setup-welcome-start"]').click();
    await __modeReg(page);
    await page.locator('#setupStoreName').fill('하네스김밥');
    await page.locator('#setupStoreRegion').fill('광진구 구의동');
    await page.locator('[data-a="setup-store-search"]').click();
    await page.waitForSelector('[data-a="store-search-stop"]', { timeout: 6000 });
    await noHorizontalOverflow(page, '온보딩 1/3(그만두기)', `${w}px`);
    const m = await page.evaluate(() => {
      window.scrollTo(0, 0);
      const vh = window.innerHeight, cw = document.documentElement.clientWidth;
      const one = sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const hit = (cy >= 0 && cy <= vh) ? document.elementFromPoint(cx, cy) : null;
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, own: !!hit && (hit === el || el.contains(hit)) }; };
      return { vh, cw, scrollY: window.scrollY, fields: [...document.querySelectorAll('.setup .form input')].map(e => e.id),
        search: one('[data-a="setup-store-search"]'), manual: one('[data-a="enable-quit"]'), stop: one('[data-a="store-search-stop"]'), busy: one('.store-search-busy') };
    });
    check(m.scrollY === 0, `${w}×${h} 가게 찾기(그만두기): 검사는 초기 뷰포트(스크롤 0)에서 이뤄져야 한다`);
    check(JSON.stringify(m.fields) === JSON.stringify(['setupStoreName', 'setupStoreRegion']), `${w}×${h} 가게 찾기: 입력 칸은 가게 이름·지역 두 개뿐이어야 한다 (got ${JSON.stringify(m.fields)})`);
    [['[가게 찾기]', m.search], ['[그만두기](절차)', m.manual], ['[그만두기](찾기)', m.stop], ['진행 표시', m.busy]].forEach(([nm, r]) => {
      check(Boolean(r), `${w}×${h} 가게 찾기(그만두기): ${nm}이(가) 렌더되지 않았다`);
      check(Boolean(r) && r.top >= -1 && r.bottom <= m.vh + 1, `${w}×${h} 가게 찾기(그만두기): ${nm}이(가) 스크롤 없이 보이지 않는다 (아래로 ${r ? Math.max(0, Math.round(r.bottom - m.vh)) : '?'}px / vh ${m.vh})`);
      check(Boolean(r) && r.left >= -1 && r.right <= m.cw + 1, `${w}×${h} 가게 찾기(그만두기): ${nm}이(가) 화면 밖으로 나갔다`);
      if (nm !== '진행 표시') {
        check(Boolean(r) && r.own, `${w}×${h} 가게 찾기(그만두기): ${nm}이(가) 다른 요소에 가려졌다(가운데 점이 자기 자신이 아님)`);
        check(Boolean(r) && r.height >= 44, `${w}×${h} 가게 찾기(그만두기): ${nm} 터치 타겟이 44px 미만 (${r ? Math.round(r.height) : '?'}px)`);
      }
    });
    if (m.search && m.stop && m.manual) check(m.search.bottom <= m.stop.top + 1 && m.stop.bottom <= m.manual.top + 1, `${w}×${h} 가게 찾기(그만두기): [가게 찾기] → [그만두기] → [직접 입력할게요] 순서로 겹치지 않아야 한다`);
    if (w === 360) await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `responsive-store-stop-${w}.png`) }).catch(() => {});
  } finally { held.forEach(r => r.abort().catch(() => {})); await context.close(); }
}

// ── 1.0(I2, §9.3): 서버 기능 상태 7가지(on·terms·gone·pending·blocked·local·ended)의 홈 칩·설정 [자동 등록] 카드 — 6폭에서 가로 넘침 0 ──
//   칩 글자는 앱의 serverStateText 한 곳에서 나온다. 칩 줄이 가로로 밀리지 않고, 칩마다 화면 안, 카드가 화면 안, 카드 안 진한 버튼은 하나 이하.
//   STATE_SHOTS_DIR=<폴더>면 360×640·1024×768의 홈·설정 캡처를 남긴다.
const STATE_PROFILES = [{ w: 360, h: 640 }, { w: 390, h: 844 }, { w: 412, h: 915 }, { w: 768, h: 1024 }, { w: 1024, h: 768 }, { w: 1280, h: 800 }];
const STATE_PILLS = {
  on: '공공기관 명단 받는 중', terms: '약관 동의 전 — 명단 받기·서버 백업이 멈춰 있어요', gone: '공공기관 명단 받기: 등록이 해제되어 있어요',
  pending: '공공기관 명단 받기: 등록 안 됨', blocked: '공공기관 명단 받기: 다른 기기에 등록됨', local: '이 기기에서만 쓰는 가게', ended: '서버 기능이 끝났어요 — 장부는 이 기기에서 그대로 써요'
};
// 1.0(I4, §6·§3.11): 다시 동의 창 — 처음 뜬 화면(스크롤 없이)에서 버튼 줄([동의하고 계속]·[나중에 할게요])이 화면 안, 누르는 곳 44px 이상,
//   진한 버튼은 하나, 창·문서 가로 넘침 0, 창 안을 맨 아래까지 내려도 동의 체크 칸이 붙은 버튼 줄에 가리지 않는다. 끝나면 [나중에 할게요]로 닫는다.
async function checkTermsWindow(page, w, h, shotDir) {
  const tag = `다시 동의 창 ${w}×${h}`;
  const shown = await page.waitForSelector('.terms-modal [data-a="terms-agree"]', { timeout: 4000 }).then(() => true, () => false);
  check(shown, `${tag}: terms 상태에서 잠금을 풀면 창이 뜬다`);
  if (!shown) return;
  await page.waitForTimeout(250);
  const m = await page.evaluate(() => {
    const md = document.querySelector('.terms-modal'), r = md.getBoundingClientRect();
    const b = s => { const el = md.querySelector(s); if (!el) return null; const x = el.getBoundingClientRect(); return { top: x.top, bottom: x.bottom, left: x.left, right: x.right, h: x.height, cls: el.className }; };
    return { vw: document.documentElement.clientWidth, vh: innerHeight, top: r.top, bottom: r.bottom, left: r.left, right: r.right, scrollTop: md.scrollTop, sw: md.scrollWidth, cw: md.clientWidth,
      agree: b('[data-a="terms-agree"]'), later: b('[data-a="terms-later"]'), primary: md.querySelectorAll('.btn-primary').length, title: (md.querySelector('h2') || {}).innerText || '' };
  });
  check(m.top >= -1 && m.bottom <= m.vh + 1 && m.left >= -1 && m.right <= m.vw + 1, `${tag}: 창이 화면 안 (${Math.round(m.top)}~${Math.round(m.bottom)} / ${m.vh})`);
  check(m.scrollTop === 0 && /이용약관/.test(m.title), `${tag}: 처음 뜬 모습은 맨 위(제목 "${m.title}")`);
  for (const [k, lab] of [['agree', '동의하고 계속'], ['later', '나중에 할게요']]) {
    const x = m[k];
    check(!!x && x.top >= m.top - 1 && x.bottom <= Math.min(m.bottom, m.vh) + 1, `${tag}: 처음 뜬 화면에서 [${lab}]이 보인다 (${x ? Math.round(x.top) + '~' + Math.round(x.bottom) : '없음'} / ${Math.round(m.bottom)})`);
    check(!!x && x.h >= 44, `${tag}: [${lab}] 높이 44px 이상 (${x ? Math.round(x.h) : 0})`);
  }
  check(m.primary === 1 && /btn-primary/.test((m.agree || {}).cls || ''), `${tag}: 진한 버튼은 [동의하고 계속] 하나 (${m.primary}개)`);
  check(m.sw <= m.cw + 1, `${tag}: 창 안 가로 넘침 0 (${m.sw} > ${m.cw})`);
  await noHorizontalOverflow(page, tag, w);
  if (shotDir) await page.screenshot({ path: path.join(shotDir, `terms-window-${w}x${h}-top.png`), fullPage: false });
  const cover = await page.evaluate(() => { const md = document.querySelector('.terms-modal'); md.scrollTop = md.scrollHeight; const c = document.querySelector('#termsChk'), act = md.querySelector('.terms-actions'); const r = c.getBoundingClientRect(), a = act.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { chkBottom: r.bottom, actTop: a.top, actBottom: a.bottom, vh: innerHeight, hitIsChk: hit === c || (hit && hit.closest && hit.closest('.terms-row') !== null), scrolled: md.scrollTop }; });
  await page.waitForTimeout(150);
  check(cover.hitIsChk && cover.chkBottom <= cover.actTop + 1, `${tag}: 맨 아래까지 내려도 동의 체크 칸이 버튼 줄에 가리지 않는다 (체크 아래 ${Math.round(cover.chkBottom)} / 버튼 줄 위 ${Math.round(cover.actTop)})`);
  check(cover.actBottom <= cover.vh + 1, `${tag}: 내린 뒤에도 버튼 줄이 화면 안 (${Math.round(cover.actBottom)} / ${cover.vh})`);
  if (shotDir) await page.screenshot({ path: path.join(shotDir, `terms-window-${w}x${h}-bottom.png`), fullPage: false });
  await page.locator('.terms-modal [data-a="terms-later"]').click();
  await page.waitForSelector('.terms-modal', { state: 'detached', timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(300);
}
async function runStateProfile(browser, url, w, h) {
  const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
  let regIds = ['rid-state'];
  await context.route('**/api/**', route => {
    const p = new URL(route.request().url()).pathname;
    const [status, body] = p === '/api/inbox-count' ? [200, { count: 2 }] : p === '/api/registered' ? [200, regIds] : [500, { error: 'internal' }];
    return route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
  });
  // 1.0(I4, F-1): 하루 규칙 손잡이(__inboxPassiveDueOverride)를 쓰지 않는다 — 앱은 열 때마다 한 번 등록 상태를 묻고(gone을 알아챔), 상태마다 새명단 확인 기록(inboxCountCache)을 비워 둔다.
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { errors.push('native dialog: ' + d.type()); d.dismiss().catch(() => {}); });
  const shotDir = process.env.STATE_SHOTS_DIR || '';
  const wantShot = shotDir && ((w === 360 && h === 640) || (w === 1024 && h === 768));
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
    await seed(page);
    for (const st of Object.keys(STATE_PILLS)) {
      const tag = `상태 ${st} ${w}×${h}`;
      const now = Date.now();
      const reg = ['on', 'terms', 'gone', 'ended'].includes(st);
      regIds = st === 'gone' ? [] : ['rid-state'];
      const meta = {
        restaurantId: reg ? 'rid-state' : null, relayStoreName: reg ? '반응형 테스트 식당 구의역점' : null, relayRegisteredAt: reg ? now - 86400000 : null, districtSyncedAt: reg ? now : null,
        myKeyBackedUpAt: reg ? now : null, storeRegisterPending: st === 'pending' || st === 'blocked', termsAgreedVer: st === 'terms' ? '2000-01' : TERMS_VER,
        storeRegisterBlocked: st === 'blocked' ? { id: 'rid-blocked', name: '반응형 테스트 식당 구의역점', addr: '', at: now } : null,
        serverEnded: st === 'ended' ? { at: now - 3600000, on: new Date(now + 9 * 3600000).toISOString().slice(0, 10), checkedAt: now } : null,
        inboxCountCache: null, backupNag: { told: true }
      };
      await page.evaluate(m => new Promise((res, rej) => { const r = indexedDB.open('prepaid-ledger-db'); r.onsuccess = () => { const t = r.result.transaction('meta', 'readwrite'); const ms = t.objectStore('meta'); Object.entries(m).forEach(([k, v]) => { if (v === null) ms.delete(k); else ms.put({ key: k, value: v }); }); t.oncomplete = () => res(true); t.onerror = () => rej(t.error); }; r.onerror = () => rej(r.error); }), meta);
      await page.reload({ waitUntil: 'load' });
      await unlock(page);
      await page.waitForTimeout(st === 'gone' ? 1800 : 900);
      if (st === 'gone') await page.waitForSelector('.server-reg-gone', { timeout: 8000 }).catch(() => {});
      // 1.0(I4, §6·§3.11): terms 상태는 잠금을 풀면 다시 동의 창이 저절로 한 번 뜬다 — 창의 fits를 재고 [나중에 할게요]로 닫은 뒤 홈·설정을 본다.
      if (st === 'terms') await checkTermsWindow(page, w, h, wantShot ? shotDir : '');
      const blocking = await page.locator('.modal').count();
      check(!blocking, `${tag}: 다시 동의 창을 [나중에 할게요]로 닫으면 홈을 막는 창이 없다`);
      if (!blocking) { const home = page.locator('[data-a="screen"][data-screen="home"]'); if (await home.count()) { await home.click(); await page.waitForTimeout(200); } }
      await page.evaluate(() => window.scrollTo(0, 0));
      const pills = await page.evaluate(() => { const row = document.querySelector('.pill-row'); if (!row) return null; return { rowScroll: row.scrollWidth, rowClient: row.clientWidth, vw: document.documentElement.clientWidth, items: [...row.children].map(el => { const r = el.getBoundingClientRect(); return { text: el.innerText.trim(), cls: el.className, left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: r.height }; }) }; });
      check(!!pills, `${tag}: 홈 상태 칩 줄이 있어야 한다`);
      if (pills) {
        check(pills.items.some(p => p.text === STATE_PILLS[st]), `${tag}: 홈 칩 "${STATE_PILLS[st]}" (${JSON.stringify(pills.items.map(p => p.text))})`);
        check(pills.rowScroll <= pills.rowClient + 1, `${tag}: 칩 줄이 가로로 잘렸다 (${pills.rowScroll} > ${pills.rowClient})`);
        pills.items.forEach((p, i) => check(p.left >= -1 && p.right <= pills.vw + 1, `${tag}: 칩 ${i + 1}("${p.text.slice(0, 12)}")이 화면 밖 (${Math.round(p.left)}~${Math.round(p.right)} / ${pills.vw})`));
        for (let i = 1; i < pills.items.length; i++) { const a = pills.items[i - 1], b = pills.items[i]; check(a.right <= b.left + 1 || b.top >= a.bottom - 1, `${tag}: 칩 ${i}·${i + 1}이 겹쳤다`); }
        const tap = pills.items.find(p => /pill-tap/.test(p.cls));
        if (tap) check(tap.h >= 36, `${tag}: 누르는 칩 높이 36px 이상 (${Math.round(tap.h)}px)`);
      }
      await noHorizontalOverflow(page, `${tag} 홈`, w);
      if (wantShot) await page.screenshot({ path: path.join(shotDir, `state-${st}-${w}x${h}-home.png`), fullPage: false });
      if (blocking) continue;
      await page.locator('[data-a="screen"][data-screen="settings"]').click();
      const headEl = page.locator('.fold-head[data-card="enroll-auto"]');
      await headEl.waitFor({ timeout: 8000 });
      // LF-3(L3, §5-0): 설정 맨 위 상태 줄 — 화면 폭 안, 가로 넘침 없음, 이름은 한 줄, 첫 묶음 머리(「손님과 선금」)보다 위, [방식 바꾸기]는 없다. 버튼이 있다면(on에 새 명단이 있을 때뿐) 44px 이상·한 줄·화면 안.
      const mr = await page.evaluate(() => { window.scrollTo(0, 0); const r = document.querySelector('.card.mode-row'); if (!r) return null; const b = r.getBoundingClientRect(), nm = r.querySelector('.mode-row-name'), btn = r.querySelector('button'), bb = btn && btn.getBoundingClientRect(); const head = [...document.querySelectorAll('.setting-group-head .section-title')].find(e => e.innerText.includes('손님과 선금')); const lh = parseFloat(getComputedStyle(nm).lineHeight) || 22; return { vw: document.documentElement.clientWidth, left: b.left, right: b.right, sw: r.scrollWidth, cw: r.clientWidth, nameLines: Math.round(nm.getBoundingClientRect().height / lh), btn: bb ? { h: bb.height, left: bb.left, right: bb.right, wrap: Math.round(bb.height) > 60 } : null, ms: r.querySelectorAll('[data-a="mode-switch"]').length, tag: !!r.querySelector('.mode-tag') || /쓰는 방식/.test(r.innerText), above: !!head && b.bottom <= head.getBoundingClientRect().top + 1 }; });
      check(!!mr, `${tag}: 설정 맨 위 상태 줄(.card.mode-row)이 있어야 한다`);
      if (mr) {
        check(mr.left >= -1 && mr.right <= mr.vw + 1 && mr.sw <= mr.cw + 1, `${tag}: 상태 줄이 화면 밖으로 나가거나 가로로 넘쳤다 (${Math.round(mr.left)}~${Math.round(mr.right)} / ${mr.vw})`);
        check(mr.above && !mr.tag && mr.ms === 0, `${tag}: 상태 줄은 「손님과 선금」 머리 위, "쓰는 방식" 라벨·꼬리표·[방식 바꾸기] 없음`);
        check(mr.nameLines === 1, `${tag}: 상태 줄의 이름은 한 줄이어야 한다 (${mr.nameLines}줄)`);
        if (mr.btn) check(mr.btn.h >= 44 && !mr.btn.wrap && mr.btn.right <= mr.vw + 1, `${tag}: 상태 줄의 [확인하기]는 44px 이상·한 줄·화면 안 (${JSON.stringify(mr.btn)})`);
      }
      // 묶음 머리글 네 개 — 화면 안·가로 넘침 없음
      const gh = await page.evaluate(() => [...document.querySelectorAll('.setting-group-head')].map(e => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, sw: e.scrollWidth, cw: e.clientWidth, vw: document.documentElement.clientWidth, t: e.innerText.split('\n')[0] }; }));
      check(gh.length === 4 && gh.every(g => g.left >= -1 && g.right <= g.vw + 1 && g.sw <= g.cw + 1), `${tag}: 설정 묶음 머리글 네 개가 화면 안에 들어온다 (${gh.length}개)`);
      // [서버 백업] 카드 — on·terms·gone에만 있다(blocked는 서버 백업을 올린 적 있을 때만이라 이 시험 자료에는 없다)
      { const hasCloud = await page.locator('.fold-head[data-card="cloud"]').count(), want = ['on', 'terms', 'gone'].includes(st);
        check((hasCloud === 1) === want && hasCloud <= 1, `${tag}: [서버 백업] 카드는 ${want ? '있어야' : '없어야'} 한다 (${hasCloud}개)`);
        if (hasCloud) { const ch = page.locator('.fold-head[data-card="cloud"]'); if ((await ch.getAttribute('aria-expanded')) === 'false') await ch.click(); await page.waitForTimeout(200); await ch.scrollIntoViewIfNeeded(); await noHorizontalOverflow(page, `${tag} 설정 [서버 백업] 카드`, w);
          const cm = await page.evaluate(() => { const card = document.querySelector('.card.settings-card:has(.fold-head[data-card="cloud"])'); const b = card.getBoundingClientRect(); return { vw: document.documentElement.clientWidth, left: b.left, right: b.right, sw: card.scrollWidth, cw: card.clientWidth, primary: card.querySelectorAll('.btn-primary').length, btns: [...card.querySelectorAll('button:not(.fold-head)')].map(x => { const r = x.getBoundingClientRect(); return { right: r.right, h: r.height }; }) }; });
          check(cm.left >= -1 && cm.right <= cm.vw + 1 && cm.sw <= cm.cw + 1 && cm.primary === 0 && cm.btns.every(x => x.right <= cm.vw + 1 && x.h >= 36), `${tag}: [서버 백업] 카드가 화면 안·가로 넘침 없음·진한 버튼 0·버튼 높이 36px 이상 (${JSON.stringify(cm)})`); } }
      if ((await headEl.getAttribute('aria-expanded')) === 'false') await headEl.click();
      await page.waitForTimeout(250);
      await headEl.scrollIntoViewIfNeeded();
      await noHorizontalOverflow(page, `${tag} 설정 [공공기관 명단 받기] 카드`, w);
      const c = await page.evaluate(() => { const card = document.querySelector('.card.settings-card:has(.fold-head[data-card="enroll-auto"])'); if (!card) return null; const b = card.getBoundingClientRect(); return { vw: document.documentElement.clientWidth, left: b.left, right: b.right, sw: card.scrollWidth, cw: card.clientWidth, primary: card.querySelectorAll('.btn-primary').length }; });
      check(!!c, `${tag}: 설정 [공공기관 명단 받기] 카드가 있어야 한다`);
      if (c) {
        check(c.left >= -1 && c.right <= c.vw + 1 && c.sw <= c.cw + 1, `${tag}: [공공기관 명단 받기] 카드가 화면 밖으로 나가거나 가로로 넘쳤다 (${Math.round(c.left)}~${Math.round(c.right)} / ${c.vw}, ${c.sw}>${c.cw})`);
        check(c.primary <= 1, `${tag}: [공공기관 명단 받기] 카드 안 진한 버튼은 하나 이하 (${c.primary}개)`);
      }
      if (wantShot) await page.screenshot({ path: path.join(shotDir, `state-${st}-${w}x${h}-settings.png`), fullPage: false });
    }
    check(errors.length === 0, `상태 7가지 ${w}×${h}: 페이지 오류·기본 팝업 0 (${JSON.stringify(errors.slice(0, 2))})`);
  } finally { await context.close(); }
}

// ── LF-1(L1, 2026-12-21) — 처음 설정 한 길과 [공공기관 명단 받기 켜기] 절차의 화면이 6폭(폰 4 + 태블릿)에서 접히지 않는가 ──
//   처음 설정: 가게 이름(되찾기 글씨 포함)·마지막 화면·완료 화면(버튼 둘) / 켜는 절차: 1/3 확인 화면 C-1(전화 칸이 보이는 가장 긴 경우)·3/3(서버 백업 체크 줄)·C-3(이미 등록됨)·
//   등록 완료 화면("공공기관 명단 받기를 켰어요") / 서버 기능 종료 — 곧장 가게 이름 화면(이전 없음)·완료 화면에 켜기 버튼 없음.
//   계약: 스크롤·키보드 없이 첫 화면(scrollY 0)에서 진한 버튼이 화면 안, 가로 넘침 0, 누르는 곳 44px 이상, 확인 화면(C-1)의 진한 버튼은 [다음] 하나.
//   마지막 화면은 [완료] 줄이 늘 화면 아래에 붙어 있고(sticky), 맨 아래까지 내려도 동의 체크 칸을 가리지 않는다.
async function runSetupModeProfile(browser, url, w, h) {
  const tagBase = `처음 설정 갈래 ${w}×${h}`;
  const errors = [];
  async function fresh({ registered = [], ended = false } = {}) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
    await context.route('**/api/**', route => {
      const p = new URL(route.request().url()).pathname;
      const body = p === '/api/restaurants' ? STORE_MOCK : p === '/api/registered' ? registered : [];
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
    });
    if (ended) { const end = new Date(Date.now() - 86400000 + 9 * 3600000).toISOString().slice(0, 10); await context.addInitScript(e => { window.__serverEnd = { notice: '', end: e }; }, end); }
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { if (d.type() !== 'confirm') errors.push('native dialog: ' + d.type()); d.accept().catch(() => {}); });   // 가게 고르기의 "우리 가게가 맞나요?"(confirm)는 예전부터 있다
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName', { timeout: 15000 });
    if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.locator('[data-a="setup-welcome-start"]').click();
    await page.waitForSelector('#setupLocalName', { timeout: 15000 });
    return { context, page };
  }
  // 가게 이름 → 마지막 화면 → 비밀번호 → 완료 화면까지(켜는 절차에 들어가려면 이 길을 지나야 한다)
  async function toGuide(page) {
    await page.locator('#setupLocalName').fill('하네스로컬식당'); await page.locator('[data-a="setup-local-name-next"]').click();
    await page.waitForSelector('[data-a="setup-local-complete"]');
    await page.locator('#setupTermsChk').check(); await page.locator('[data-a="setup-local-complete"]').click();
    await page.waitForSelector('[data-a="pin-key"]', { timeout: 8000 });
    for (let i = 0; i < 2; i++) { for (const key of ['1', '2', '3', '4']) await page.locator(`[data-a="pin-key"][data-key="${key}"]`).click(); await page.waitForTimeout(350); }
    await page.waitForSelector('[data-a="guide-add-employee"]', { timeout: 8000 });
  }
  async function pickSearch(page) {
    await page.locator('#setupStoreName').fill('하네스김밥');
    await page.locator('[data-a="setup-store-search"]').click();
    await page.waitForSelector('#dongBlock-setup [data-a="idx-old"]', { timeout: 8000 }); await page.locator('#dongBlock-setup [data-a="idx-old"]').first().click();
    await page.waitForSelector('[data-a="setup-store-pick"]', { timeout: 8000 }); await page.locator('[data-a="setup-store-pick"]').first().click();
    await page.waitForSelector('.setup-selected', { timeout: 8000 }); await page.waitForTimeout(250);
  }
  const boxes = (page, sels) => page.evaluate(ss => { window.scrollTo(0, 0); const out = { vh: innerHeight, cw: document.documentElement.clientWidth, sy: scrollY }; for (const [k, s] of Object.entries(ss)) { const e = document.querySelector(s); if (!e) { out[k] = null; continue; } const r = e.getBoundingClientRect(); out[k] = { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; } out.prim = document.querySelectorAll('.setup .btn-primary').length; return out; }, sels);
  const inView = (m, r) => !!r && r.top >= -1 && r.bottom <= m.vh + 1 && r.left >= -1 && r.right <= m.cw + 1;
  const report = (tag, m, keys) => keys.forEach(([nm, k]) => {
    check(inView(m, m[k]), `${tag}: ${nm}이(가) 스크롤 없이 첫 화면 안에 없다 (${m[k] ? `${Math.round(m[k].top)}~${Math.round(m[k].bottom)} / vh ${m.vh}` : '없음'})`);
    check(!!m[k] && m[k].height >= 44, `${tag}: ${nm} 누르는 곳이 44px 미만 (${m[k] ? Math.round(m[k].height) : '?'}px)`);
  });
  const NEXT = '.setup .btn-primary[data-a="setup-next"]', AGAIN = '.setup-again [data-a="setup-store-again"]';
  function confirmChecks(tag, m) {
    check(m.sy === 0, `${tag}: 검사는 첫 화면(스크롤 0)에서`);
    report(tag, m, [['[다음]', 'next']]);
    check(m.prim === 1, `${tag}: 확인 화면의 진한 버튼은 [다음] 하나 (${m.prim}개)`);
    if (m.next && m.form) check(Math.abs(m.next.width - m.form.width) < 2, `${tag}: [다음]은 가로 전체 (${Math.round(m.next.width)} / ${Math.round(m.form.width)})`);
  }
  async function finalChecks(page, tag) {
    await noHorizontalOverflow(page, `${tag} 마지막 화면`, w);
    const m = await boxes(page, { done: '[data-a="setup-local-complete"]', back: '.setup-actions [data-a="setup-back2"]', chk: '#setupTermsChk' });
    report(`${tag} 마지막 화면`, m, [['[완료]', 'done'], ['[이전]', 'back']]);
    check((await page.locator('.setup .btn-primary').count()) === 1, `${tag} 마지막 화면: 진한 버튼은 [완료] 하나`);
    const cover = await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); const c = document.querySelector('#setupTermsChk'); const r = c.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { own: !!hit && (hit === c || !!hit.closest('.terms-row')), top: r.top, vh: innerHeight }; });
    check(cover.own, `${tag} 마지막 화면: 맨 아래까지 내리면 동의 체크 칸이 [완료] 줄에 가리지 않는다 (${JSON.stringify(cover)})`);
  }
  const closers = [];
  try {
    // 처음 설정 — 가게 이름(되찾기 글씨 포함) → 마지막 화면 → 완료 화면(버튼 둘)
    let { context, page } = await fresh(); closers.push(context);
    await noHorizontalOverflow(page, `${tagBase} 가게 이름`, w);
    let m = await boxes(page, { next: '[data-a="setup-local-name-next"]', restore: '.setup [data-a="welcome-restore"]', input: '#setupLocalName' });
    report(`${tagBase} 가게 이름`, m, [['[다음]', 'next'], ['가게 이름 칸', 'input']]);
    check(inView(m, m.restore) && m.restore.height >= 40, `${tagBase} 가게 이름: 되찾기 글씨가 첫 화면 안이고 누를 만하다`);
    check(m.prim === 1, `${tagBase} 가게 이름: 진한 버튼은 [다음] 하나 (${m.prim}개)`);
    check((await page.locator('.setup .setup-actions button').count()) === 1, `${tagBase} 가게 이름: [이전]이 없다`);
    await page.locator('#setupLocalName').fill('하네스로컬식당'); await page.locator('[data-a="setup-local-name-next"]').click();
    await page.waitForSelector('[data-a="setup-local-complete"]');
    await finalChecks(page, tagBase);
    await page.locator('#setupTermsChk').check();
    await page.locator('[data-a="setup-local-complete"]').click();
    await page.waitForSelector('[data-a="pin-key"]', { timeout: 8000 });
    for (let i = 0; i < 2; i++) { for (const key of ['1', '2', '3', '4']) await page.locator(`[data-a="pin-key"][data-key="${key}"]`).click(); await page.waitForTimeout(350); }
    await page.waitForSelector('[data-a="guide-add-employee"]', { timeout: 8000 });
    await noHorizontalOverflow(page, `${tagBase} 완료 화면(local)`, w);
    m = await boxes(page, { add: '[data-a="guide-add-employee"]', enable: '[data-a="enable-start"]', home: '[data-a="guide-dismiss"]' });
    report(`${tagBase} 완료 화면(local)`, m, [['[한 명씩 등록]', 'add'], ['[공공기관 명단 받기 켜기]', 'enable']]);
    check(inView(m, m.home), `${tagBase} 완료 화면(local): [나중에 할게요 (홈으로)]가 첫 화면 안`);
    check(m.prim === 1, `${tagBase} 완료 화면(local): 진한 버튼은 [한 명씩 등록] 하나 (${m.prim}개)`);
    // 켜는 절차 1/3 → C-1 확인 화면 → 3/3 → [켜기] → 등록 완료 화면
    await page.locator('[data-a="enable-start"]').click(); await page.waitForSelector('#setupStoreName');
    await noHorizontalOverflow(page, `${tagBase} 켜는 절차 1/3`, w);
    await pickSearch(page);
    check((await page.locator('#setupStoreTel').inputValue().catch(() => '')) === '02-111-2222', `${tagBase} C-1: 채워져 온 전화번호 칸은 그대로 보인다`);
    await noHorizontalOverflow(page, `${tagBase} C-1`, w);
    confirmChecks(`${tagBase} C-1`, await boxes(page, { next: NEXT, form: '.setup-confirm-next', again: AGAIN }));
    await page.locator(NEXT).click(); await page.waitForSelector('[data-a="setup-to-contact"]', { timeout: 8000 });
    await page.locator('[data-a="setup-to-contact"]').click(); await page.waitForSelector('#enableGoBtn');
    await noHorizontalOverflow(page, `${tagBase} 켜는 절차 3/3`, w);
    m = await boxes(page, { go: '#enableGoBtn', back: '.setup-actions [data-a="setup-back2"]', chk: '.enable-cloud-card', email: '#setupContactEmail' });
    report(`${tagBase} 켜는 절차 3/3`, m, [['[켜기]', 'go'], ['[이전]', 'back']]);
    check(inView(m, m.chk) && inView(m, m.email), `${tagBase} 켜는 절차 3/3: 서버 백업 체크 줄과 이메일 칸이 첫 화면 안`);
    check((await page.locator('.setup .btn-primary').count()) === 1, `${tagBase} 켜는 절차 3/3: 진한 버튼은 [켜기] 하나`);
    await page.locator('#enableGoBtn').click();
    await page.waitForSelector('#enableGoBtn', { state: 'detached', timeout: 20000 }); await page.waitForTimeout(600);
    await noHorizontalOverflow(page, `${tagBase} 등록 완료 화면`, w);
    check((await page.locator('.setup h1').innerText().catch(() => '')).includes('공공기관 명단 받기를 켰어요'), `${tagBase} 등록 완료 화면: 제목 "공공기관 명단 받기를 켰어요"`);
    m = await boxes(page, { add: '[data-a="guide-add-employee"]', agency: '[data-a="guide-start-agency"]', home: '[data-a="guide-dismiss"]' });
        check(!!m.add && !!m.agency && m.add.height >= 44 && m.agency.height >= 44, `${tagBase} 등록 완료 화면: 두 버튼이 있고 44px 이상`);
    check(m.sy === 0, `${tagBase} 등록 완료 화면: 검사는 첫 화면(스크롤 0)에서`);
    await context.close();
    // C-3 다른 기기에 이미 등록된 가게(켜는 절차 안에서)
    ({ context, page } = await fresh({ registered: ['rid-a'] })); closers.push(context);
    await toGuide(page); await page.locator('[data-a="enable-start"]').click(); await page.waitForSelector('#setupStoreName');
    await pickSearch(page);
    await noHorizontalOverflow(page, `${tagBase} C-3`, w);
    m = await boxes(page, { again: '.setup [data-a="setup-store-again"]', restore: '.setup .btn-primary[data-a="welcome-restore"]' });
    report(`${tagBase} C-3`, m, [['[다시 고르기]', 'again'], ['[백업 파일로 되찾기]', 'restore']]);
    check(m.prim === 1, `${tagBase} C-3: 진한 버튼은 [백업 파일로 되찾기] 하나 (${m.prim}개)`);
    check((await page.locator('[data-a="setup-local"]').count()) === 0, `${tagBase} C-3: "이 기기에서만 쓸게요" 글씨가 없다`);
    await context.close();
    // 서버 기능 종료 — 곧장 가게 이름 화면([이전] 없음), 완료 화면에 켜기 버튼 없음
    ({ context, page } = await fresh({ ended: true })); closers.push(context);
    await noHorizontalOverflow(page, `${tagBase} 종료 가게 이름`, w);
    m = await boxes(page, { next: '[data-a="setup-local-name-next"]', line: '.setup-ended-line' });
    report(`${tagBase} 종료 가게 이름`, m, [['[다음]', 'next']]);
    check(!!m.line && (await page.locator('.setup .setup-actions button').count()) === 1, `${tagBase} 종료 가게 이름: 종료 한 줄이 있고 [이전]은 없다`);
    await toGuide(page);
    check((await page.locator('[data-a="enable-start"]').count()) === 0, `${tagBase} 종료 완료 화면: [공공기관 명단 받기 켜기]가 없다`);
    await noHorizontalOverflow(page, `${tagBase} 종료 완료 화면`, w);
    await context.close();
    check(errors.length === 0, `${tagBase}: 페이지 오류·기본 팝업(가게 고르기 확인 제외) 0 (${JSON.stringify(errors.slice(0, 2))})`);
  } finally { for (const c of closers) await c.close().catch(() => {}); }
}

// ── LF-2(L2, §4.1·4.2·4.3): 주 1회 백업 창과 백업 카드의 "백업 알림" 줄 ─────────────────────────────────────────────
//   계약: ① 창은 **스크롤 없이** 화면 안(버튼 셋 모두 ≥44px·글자 안 잘림·가로 넘침 0), 진한 버튼은 하나
//         ② 보내기가 진한 창(안내 한 줄이 더 붙어 가장 긴 창)도 같다 ③ 카드의 "백업 알림 [매주] [매달]" 한 줄: 한 줄·버튼 ≥44px·카드 안
//   서버는 전부 500이고(이 기기에서만 쓰는 가게라 부르지도 않는다), 시계를 옮겨 첫 기록에서 9일·40일이 지난 날로 만든다.
async function runAskProfile(browser, url, w, h) {
  for (const variant of [{ days: 9, share: false }, { days: 40, share: true }]) {
    const tag = `백업 창 ${w}×${h} ${variant.share ? '(보내기가 진한 창)' : '(두기가 진한 창)'}`;
    const context = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 640, hasTouch: true, deviceScaleFactor: 2 });
    await context.route('**/api/**', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"internal"}' }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { errors.push('native dialog: ' + d.type()); d.dismiss().catch(() => {}); });
    try {
      await page.clock.install({ time: Date.now() });
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForSelector('[data-a="setup-welcome-start"]', { timeout: 15000 });
      await seed(page);
      await page.clock.setSystemTime(Date.now() + variant.days * 86400000);
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('.cust-screen, [data-a="pin-key"]', { timeout: 8000 });
      if (await page.locator('[data-a="lock-to-pin"]').count()) { await page.locator('[data-a="lock-to-pin"]').click(); await page.waitForSelector('[data-a="pin-key"]'); }
      for (const key of ['1', '2', '3', '4']) await page.locator(`[data-a="pin-key"][data-key="${key}"]`).click();
      await page.waitForSelector('.choice-modal #choiceTitle', { timeout: 10000 });
      const d = await page.evaluate(() => {
        const m = document.querySelector('.choice-modal'); const r = e => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height, sw: e.scrollWidth, cw: e.clientWidth, text: e.innerText.replace(/\s+/g, ' ').trim(), fs: parseFloat(getComputedStyle(e).fontSize) }; };
        return { vh: innerHeight, vw: document.documentElement.clientWidth, title: m.querySelector('#choiceTitle').innerText, modal: r(m), sh: m.scrollHeight, ch: m.clientHeight, btns: [...m.querySelectorAll('[data-a="choice-pick"]')].map(b => ({ ...r(b), val: b.dataset.val, prim: /btn-primary/.test(b.className) })), lines: [...m.querySelectorAll('.choice-line')].map(r) };
      });
      check(d.title === '백업 파일을 만들 때가 됐어요', `${tag}: 창 제목 (${d.title})`);
      check(d.modal.top >= -1 && d.modal.bottom <= d.vh + 1 && d.modal.left >= -1 && d.modal.right <= d.vw + 1, `${tag}: 창이 화면 밖으로 나갔다 (${Math.round(d.modal.top)}~${Math.round(d.modal.bottom)} / vh ${d.vh})`);
      check(d.sh <= d.ch + 1, `${tag}: 창 안을 스크롤해야 다 보인다 (scrollHeight ${d.sh} > ${d.ch})`);
      check(d.btns.length === 3 && d.btns.map(b => b.val).join() === (variant.share ? 'share,save,later' : 'save,share,later'), `${tag}: 버튼 셋의 순서(진한 쪽이 위) (${d.btns.map(b => b.val).join()})`);
      check(d.btns.filter(b => b.prim).length === 1 && d.btns[0].prim, `${tag}: 진한 버튼은 하나이고 맨 위다`);
      d.btns.forEach(b => {
        check(b.height >= 44 && b.bottom <= d.vh + 1 && b.top >= -1, `${tag}: 버튼 "${b.text}"이(가) 화면 안·44px 이상 (${Math.round(b.top)}~${Math.round(b.bottom)}, ${Math.round(b.height)}px)`);
        check(b.sw <= b.cw + 1 && b.right <= d.vw + 1, `${tag}: 버튼 "${b.text}" 글자가 잘리거나 화면 밖이다`);
      });
      const extra = d.lines.some(l => l.text.includes('이번에는 기기 밖에도 한 부'));
      check(extra === variant.share, `${tag}: 안내 한 줄은 보내기가 진한 창에만 (${extra})`);
      check(d.lines.every(l => l.fs >= 15 - 0.01), `${tag}: 창 안 글씨는 15px 이상 (${JSON.stringify(d.lines.map(l => l.fs))})`);
      await noHorizontalOverflow(page, `${tag}`, w);
      await page.screenshot({ path: path.join(root, 'harness', 'screenshots', `ask-window-${variant.share ? 'share' : 'save'}-${w}x${h}.png`) }).catch(() => {});
      await page.waitForTimeout(650);// LF-4: 이 창은 뜬 뒤 0.5초 동안 버튼 탭을 받지 않는다
      await page.locator('.choice-modal [data-a="choice-pick"][data-val="later"]').click();
      await page.waitForTimeout(250);
      await page.locator('[data-a="screen"][data-screen="settings"]').click();
      const head = page.locator('.fold-head[data-card="ledger"]'); await head.click();
      await page.waitForSelector('#guardEvery', { timeout: 8000 });
      await head.scrollIntoViewIfNeeded();
      await noHorizontalOverflow(page, `${tag} 카드`, w);
      const e = await page.evaluate(() => {
        const row = document.querySelector('#guardEvery'); const card = row.closest('.settings-card'); const r = el => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height, width: b.width, sw: el.scrollWidth, cw: el.clientWidth, text: el.innerText.trim() }; };
        return { vw: document.documentElement.clientWidth, row: r(row), card: r(card), kids: [...row.children].map(r), btns: [...row.querySelectorAll('button')].map(b => ({ ...r(b), pressed: b.getAttribute('aria-pressed') })), primary: card.querySelectorAll('.btn-primary').length };
      });
      check(e.row.left >= e.card.left - 1 && e.row.right <= e.card.right + 1 && e.row.right <= e.vw + 1, `${tag} 카드: "백업 알림" 줄이 카드 안이다`);
      check(Math.max(...e.kids.map(k => (k.top + k.bottom) / 2)) - Math.min(...e.kids.map(k => (k.top + k.bottom) / 2)) <= 3 && e.row.height <= 70, `${tag} 카드: "백업 알림 [매주] [매달]"이 한 줄이다 (줄 높이 ${Math.round(e.row.height)}px)`);
      check(e.btns.length === 2 && e.btns.every(b => b.height >= 44 && b.sw <= b.cw + 1 && b.right <= e.vw + 1) && e.btns.filter(b => b.pressed === 'true').length === 1, `${tag} 카드: 두 버튼 ≥44px·글자 안 잘림·눌린 쪽 하나`);
      check(e.primary === 1, `${tag} 카드: 진한 버튼은 여전히 하나`);
      check(errors.length === 0, `${tag}: 페이지 오류·기본 팝업 0 (${JSON.stringify(errors.slice(0, 3))})`);
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  }
}

async function main() {
  await fsp.mkdir(path.join(root, 'harness', 'screenshots'), { recursive: true }).catch(() => {});
  const { server, url } = await startServer();
  const chromePath = findChrome();
  const browser = await chromium.launch({ headless: true, ...(chromePath ? { executablePath: chromePath } : {}) });
  try {
    // RESP_ONLY=setup-mode: 처음 설정 방식 고르기 프로필만(I3 — 수정 전 앱과 견줄 때)
    if (process.env.RESP_ONLY === 'setup-mode') { for (const { w, h } of STATE_PROFILES) { try { await runSetupModeProfile(browser, url, w, h); } catch (err) { check(false, `방식 고르기 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); } }
      await browser.close(); server.close();
      if (failures.length) { console.error(`❌ 방식 고르기 반응형 실패 ${failures.length}건 / ${checks} 검사`); failures.forEach(f => console.error('  · ' + f)); process.exit(1); }
      console.log(`✅ 방식 고르기 반응형 ${checks} 통과`); process.exit(0);
    }
    // RESP_ONLY=ask: 주 1회 백업 창·백업 알림 줄만(L2 — 수정 전 앱과 견줄 때)
    if (process.env.RESP_ONLY === 'ask') { for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) { try { await runAskProfile(browser, url, w, h); } catch (err) { check(false, `백업 창 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); } }
      await browser.close(); server.close();
      if (failures.length) { console.error(`❌ 백업 창 반응형 실패 ${failures.length}건 / ${checks} 검사`); failures.forEach(f => console.error('  · ' + f)); process.exit(1); }
      console.log(`✅ 백업 창 반응형 ${checks} 통과`); process.exit(0);
    }
    // RESP_ONLY=hold: 확인 번호 · 임시 저장 새 화면 넷만(PN — 수정 전 앱과 견줄 때)
    if (process.env.RESP_ONLY === 'hold') { for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) { try { await runHoldProfile(browser, url, w, h); } catch (err) { check(false, `임시 저장 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); } }
      await browser.close(); server.close();
      if (failures.length) { console.error(`❌ 임시 저장 반응형 실패 ${failures.length}건 / ${checks} 검사`); failures.forEach(f => console.error('  · ' + f)); process.exit(1); }
      console.log(`✅ 임시 저장 반응형 ${checks} 통과`); process.exit(0);
    }
    // RESP_ONLY=state: 서버 기능 상태 7가지 + 다시 동의 창 프로필만(I4)
    if (process.env.RESP_ONLY === 'state') { for (const { w, h } of STATE_PROFILES) { try { await runStateProfile(browser, url, w, h); } catch (err) { check(false, `상태 7가지 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); } }
      await browser.close(); server.close();
      if (failures.length) { console.error(`❌ 상태·약관 창 반응형 실패 ${failures.length}건 / ${checks} 검사`); failures.forEach(f => console.error('  · ' + f)); process.exit(1); }
      console.log(`✅ 상태·약관 창 반응형 ${checks} 통과`); process.exit(0);
    }
    for (const { w, h } of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: w, height: h },
        isMobile: w <= 640,
        hasTouch: w <= 640,
        deviceScaleFactor: 2
      });
      // 중계 서버 호출은 전부 차단(로컬 렌더링만 검증한다).
      await context.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[]' }));
      try {
        await runViewport(context, url, w, h);
      } finally {
        await context.close();
      }
    }
    // beta.55(C2): 태블릿 가로·세로 프로필
    for (const { w, h } of TABLET_PROFILES) {
      try { await runTabletProfile(browser, url, w, h); } catch (err) { check(false, `태블릿 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // LF-2(L2): 주 1회 백업 창(두기가 진한 창·보내기가 진한 창)과 카드의 백업 알림 줄 — 폰 4폭 + 태블릿 6종
    for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) {
      try { await runAskProfile(browser, url, w, h); } catch (err) { check(false, `백업 창 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // beta.60: 비밀번호 분실 복구 화면(①②③ / ③만) — 폰 4폭 + 태블릿 6종
    for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) {
      try { await runRecoveryProfile(browser, url, w, h); } catch (err) { check(false, `복구 화면 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // beta.60b: 가게 찾기 1/3 — 진행 표시 + [그만두기]가 들어와도 버튼이 가려지지 않는다(폰 4폭 + 태블릿 6종)
    for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) {
      try { await runStoreStopProfile(browser, url, w, h); } catch (err) { check(false, `가게 찾기(그만두기) ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // beta.61: [이력] > [월별] — 폰 4폭 + 태블릿 6종 가로 넘침 0
    for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) {
      try { await runMonthProfile(browser, url, w, h); } catch (err) { check(false, `월별 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // beta.61(구역 D): 부서 이동 창 — 폰 4폭 + 태블릿 6종 × 후보 1명·12명
    for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) for (const n of [1, 12]) {
      try { await runMoveProfile(browser, url, w, h, n); } catch (err) { check(false, `부서 이동 창(${n}명) ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // 1.0(I2, §9.3): 서버 기능 상태 7가지 × 6폭 — 홈 칩·설정 [자동 등록] 카드
    for (const { w, h } of STATE_PROFILES) {
      try { await runStateProfile(browser, url, w, h); } catch (err) { check(false, `상태 7가지 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // 1.0(I3, §3.11·§9.3): 처음 설정의 방식 고르기(C-1~C-4)·'등록 없이' 마지막 화면·3/3·완료 화면 × 6폭
    for (const { w, h } of STATE_PROFILES) {
      try { await runSetupModeProfile(browser, url, w, h); } catch (err) { check(false, `방식 고르기 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // 1.0(PN): 확인 번호 · 임시 저장 — compose + 보조 버튼·번호 판·완료 화면·사장님 목록 창 × 폰 4폭 + 태블릿 6종
    for (const { w, h } of [...VIEWPORTS, ...TABLET_PROFILES]) {
      try { await runHoldProfile(browser, url, w, h); } catch (err) { check(false, `임시 저장 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // beta.55(A2): 장부 지키기 카드·창 4종 기하
    for (const { w, h } of GUARD_PROFILES) {
      try { await runGuardProfile(browser, url, w, h); } catch (err) { check(false, `장부 지키기 ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0]})`); }
    }
    // beta.60(A3b): 환영 화면 설치 안내 — 폰 4폭 × (안드로이드 크롬·아이폰 사파리·카카오톡) + 태블릿 6종 × (안드로이드·아이패드)
    for (const { w, h } of VIEWPORTS) for (const kind of ['android-chrome', 'ios-safari', 'inapp']) {
      try { await runInstallWelcomeProfile(browser, url, w, h, kind); } catch (err) { check(false, `설치 안내(${kind}) ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    for (const { w, h } of TABLET_PROFILES) for (const kind of ['tablet-android', 'tablet-ipad']) {
      try { await runInstallWelcomeProfile(browser, url, w, h, kind); } catch (err) { check(false, `설치 안내(${kind}) ${w}×${h}: 시나리오가 끝까지 가지 못했다 (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`); }
    }
    // 손님 검색 타이핑 회귀(beta.20) — 실제 디바이스 프로파일(터치·모바일 UA)과 데스크톱을 함께 돌린다.
    for (const [label, opts] of [
      ['Pixel 7', devices['Pixel 7']],
      ['iPhone 13', { ...devices['iPhone 13'], isMobile: true, hasTouch: true }],
      ['데스크톱', { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false }]
    ]) {
      await runTypingProfile(browser, url, label, opts);
    }
  } finally {
    await browser.close();
    server.close();
  }

  if (failures.length) {
    console.error(`❌ 반응형 검증 실패 ${failures.length}건 / ${checks} 검사`);
    failures.forEach(f => console.error('  · ' + f));
    process.exit(1);
  }
  console.log(`✅ 반응형 검증 ${checks} 통과 (${VIEWPORTS.map(v => `${v.w}×${v.h}`).join(' / ')} + 태블릿 ${TABLET_PROFILES.map(v => `${v.w}×${v.h}`).join(' / ')} + 장부 지키기 ${GUARD_PROFILES.map(v => `${v.w}×${v.h}`).join(' / ')})`);
}

main().catch(err => { console.error(err); process.exit(1); });

// MF-1(방식 먼저 고르기, 2026-12-19 시험 구현): 환영 다음이 방식 고르기 화면이면 [공공기관 명단 받기]를 눌러 1/3로(그 화면이 없는 옛 앱은 그대로 1/3).
async function __modeReg(p) {   // LF-1: 가게 이름 → 약관 → 비밀번호 → 완료 안내 → [공공기관 명단 받기 켜기] → 켜는 절차 1/3
  await p.waitForSelector('#setupLocalName', { timeout: 15000 });
  await p.locator('#setupLocalName').fill('하네스식당'); await p.locator('[data-a="setup-local-name-next"]').click();
  await p.waitForSelector('#setupTermsChk'); await p.locator('#setupTermsChk').check(); await p.locator('[data-a="setup-local-complete"]').click();
  await p.waitForSelector('[data-a="pin-key"]', { timeout: 8000 });
  for (let i = 0; i < 2; i++) { for (const key of ['1', '2', '3', '4']) await p.locator(`[data-a="pin-key"][data-key="${key}"]`).click(); await p.waitForTimeout(350); }
  await p.waitForSelector('[data-a="enable-start"]', { timeout: 15000 });
  await p.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 8000 }).catch(() => {});   // 설정 완료 토스트가 화면 아래를 덮은 채 재지 않는다
  await p.locator('[data-a="enable-start"]').click(); await p.waitForSelector('#setupStoreName', { timeout: 15000 });
}
