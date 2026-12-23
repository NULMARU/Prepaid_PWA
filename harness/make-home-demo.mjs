// 홈페이지 첫 화면의 "움직이는 화면"(사용 시연 영상)을 만든다 — 실제 앱(작업 트리의 index.html)을 가상 데이터로 조작해 녹화한다.
//   node harness/make-home-demo.mjs            → homepage/img/demo-tablet.{mp4,webm,jpg(포스터)}, demo-phone.{mp4,webm,jpg}
//   node harness/make-home-demo.mjs --keep     → 중간 녹화본(스크래치 폴더)을 지우지 않는다
// 흐름(손님 → 사장님): 이름 찾기 → [네, 맞아요] → 금액 → 서명 → [사장님 확인 받기] → 사장님 비밀번호 → [저장] → 잔액증표.
// 원칙: 이름·금액은 모두 가상(예시식당 · 예시구청 총무과 홍길동). 바깥 요청은 전부 끊는다(서버 호출 0). 앱 코드는 건드리지 않는다 —
//   손가락 자국(동그라미)은 녹화용 페이지에만 얹는다. 앱 화면·문구가 바뀌면 이 스크립트를 다시 돌려 영상을 새로 만든다(홍보물은 앱에서 파생).
// 필요: Playwright(이 리포 node_modules), ffmpeg(시스템). 영상은 소리 없음·12초 안팎·한 개 1MB 이하를 목표로 한다.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, startStatic, sleep } from './lib/v1-fixtures.mjs';

const KEEP = process.argv.includes('--keep');
const OUT = join(ROOT, 'homepage', 'img');
const WORK = join(tmpdir(), 'bapjangbu-home-demo-' + Date.now());
mkdirSync(WORK, { recursive: true });

const SHOP = '예시식당', ORG = '예시구청', DEPT = '총무과', NAME = '홍길동', OPEN = '180000', PIN = '1234';

// 손가락 자국 — 녹화용 페이지에만. 누르면 동그라미가 진해졌다 옅어진다.
const TOUCH_DOT = () => {
  const mk = () => {
    if (document.getElementById('__demoDot')) return;
    const d = document.createElement('div'); d.id = '__demoDot';
    d.style.cssText = 'position:fixed;left:-99px;top:-99px;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgba(20,60,120,.28);border:2px solid rgba(20,60,120,.55);pointer-events:none;z-index:2147483647;transition:transform .12s ease,background .12s ease;transform:scale(.8)';
    document.documentElement.appendChild(d);
    const mv = e => { d.style.left = e.clientX + 'px'; d.style.top = e.clientY + 'px'; };
    addEventListener('mousemove', mv, true);
    addEventListener('mousedown', e => { mv(e); d.style.transform = 'scale(1.15)'; d.style.background = 'rgba(20,60,120,.5)'; }, true);
    addEventListener('mouseup', () => { d.style.transform = 'scale(.8)'; d.style.background = 'rgba(20,60,120,.28)'; }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', mk); else mk();
};

async function glide(page, sel, { hold = 260, after = 650 } = {}) {
  const loc = page.locator(sel).first();
  await loc.waitFor({ state: 'visible', timeout: 10000 });
  const b = await loc.boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y, { steps: 14 }); await sleep(160);
  await page.mouse.down(); await sleep(hold); await page.mouse.up();
  await sleep(after);
}
async function pin(page, gap = 230) {
  await page.waitForSelector('[data-a="pin-key"]', { timeout: 15000 });
  for (const k of PIN) await glide(page, `[data-a="pin-key"][data-key="${k}"]`, { hold: 110, after: gap });
}
async function sign(page) {
  const b = await page.locator('#signCanvas').boundingBox();
  const P = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];
  const path = [[.16, .62], [.24, .30], [.32, .66], [.40, .34], [.47, .60], [.55, .42], [.62, .62], [.70, .46], [.80, .58], [.88, .40]];
  await page.mouse.move(...P(...path[0]), { steps: 12 }); await sleep(150);
  await page.mouse.down();
  for (const p of path.slice(1)) { await page.mouse.move(...P(...p), { steps: 7 }); await sleep(35); }
  await page.mouse.up(); await sleep(500);
}
const clearPopups = async page => {
  for (let i = 0; i < 4; i++) {
    const g = page.locator('[data-a="guide-dismiss"]'); if (await g.count()) { await g.first().click().catch(() => {}); await sleep(200); continue; }
    const c = page.locator('.choice-modal [data-a="choice-pick"]'); if (await c.count()) { await c.last().click().catch(() => {}); await sleep(250); continue; }
    break;
  }
};

async function record(tag, viewport) {
  const { srv, base } = await startStatic();
  const dir = join(WORK, tag); mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'ko-KR', timezoneId: 'Asia/Seoul', serviceWorkers: 'block', recordVideo: { dir, size: viewport } });
  await ctx.route(u => !String(u).startsWith(base), r => r.abort());      // 바깥 요청 0
  await ctx.addInitScript(TOUCH_DOT);
  const page = await ctx.newPage(); page.setDefaultTimeout(15000);
  const t0 = Date.now();
  // ── 준비(영상에서 잘라 낸다): 처음 설정 → 손님 한 명 등록
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('[data-a="setup-welcome-start"], #setupLocalName');
  if (await page.locator('[data-a="setup-welcome-start"]').count()) await page.click('[data-a="setup-welcome-start"]');
  await page.fill('#setupLocalName', SHOP); await page.click('[data-a="setup-local-name-next"]');
  await page.waitForSelector('[data-a="setup-local-complete"]'); await page.check('#setupTermsChk'); await page.click('[data-a="setup-local-complete"]');
  for (let n = 0; n < 2; n++) { await page.waitForSelector('[data-a="pin-key"]'); for (const k of PIN) { await page.click(`[data-a="pin-key"][data-key="${k}"]`); await sleep(120); } await sleep(700); }
  await sleep(900); await clearPopups(page);
  await page.locator('[data-a="screen"][data-screen="settings"]').click(); await page.waitForSelector('.fold-head');
  const head = page.locator('.fold-head[data-card="enroll-manual"]'); if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await page.click('[data-a="add-employee"]');
  await page.fill('#empOrg', ORG).catch(() => {}); await page.fill('#empDept', DEPT); await page.fill('#empName', NAME); await page.fill('#empOpen', OPEN);
  await page.click('[data-a="save-employee"]'); await page.waitForFunction(() => !document.querySelector('#empName')); await sleep(600);
  await clearPopups(page);
  await page.locator('[data-a="screen"][data-screen="home"]').click(); await sleep(500); await clearPopups(page);
  await page.click('[data-a="hand-to-customer"]'); await page.waitForSelector('#custSearchInput'); await sleep(900);
  await page.mouse.move(viewport.width * 0.5, viewport.height * 0.85);
  // ── 여기부터 영상
  const start = (Date.now() - t0) / 1000;
  await sleep(700);
  await glide(page, '#custSearchInput', { after: 350 });
  await page.keyboard.type('홍길', { delay: 260 }); await sleep(900);
  if (await page.locator('[data-a="cust-pick"]').count()) await glide(page, '[data-a="cust-pick"]', { after: 700 });
  await glide(page, '[data-a="cust-confirm"]', { after: 1100 });
  await page.waitForSelector('#custAmountInput');
  await glide(page, '#custAmountInput', { after: 300 });
  await page.keyboard.type('9000', { delay: 210 }); await sleep(500);
  await page.evaluate(() => { const a = document.activeElement; if (a && a.blur) a.blur(); }); await sleep(250);
  await sign(page);
  await glide(page, '[data-a="cust-sign-submit"]', { after: 1300 });
  await pin(page);
  await page.waitForSelector('[data-a="save-use"]'); await sleep(1300);
  await glide(page, '[data-a="save-use"]', { after: 400 });
  await page.waitForSelector('.receipt-modal'); await sleep(2600);
  const end = (Date.now() - t0) / 1000;
  await ctx.close(); await browser.close(); srv.close();
  const raw = join(dir, readdirSync(dir).find(f => f.endsWith('.webm')));
  return { raw, start, dur: end - start };
}

function encode(tag, { raw, start, dur }, width) {
  const ss = start.toFixed(2), t = dur.toFixed(2);
  const vf = `fps=15,scale=${width}:-2:flags=lanczos`;
  const mp4 = join(OUT, `demo-${tag}.mp4`), webm = join(OUT, `demo-${tag}.webm`), poster = join(OUT, `demo-${tag}.jpg`);
  const ff = a => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a]);
  ff(['-ss', ss, '-t', t, '-i', raw, '-an', '-vf', vf, '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-crf', '27', '-preset', 'slow', '-movflags', '+faststart', mp4]);
  ff(['-ss', ss, '-t', t, '-i', raw, '-an', '-vf', vf, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '38', '-row-mt', '1', webm]);
  // 포스터 = 금액·서명을 마친 장면(영상의 55% 지점) — 영상을 못 트는 기기·움직임을 줄인 기기에서 보인다
  ff(['-ss', (start + dur * 0.55).toFixed(2), '-i', raw, '-frames:v', '1', '-vf', `scale=${width}:-2:flags=lanczos`, '-q:v', '4', poster]);
  return [mp4, webm, poster].map(f => `${f.replace(ROOT + '/', '')} ${(statSync(f).size / 1024).toFixed(0)}KB`).join(' · ');
}

const jobs = [['tablet', { width: 1024, height: 700 }, 1024], ['phone', { width: 400, height: 720 }, 400]];
for (const [tag, vp, w] of jobs) {
  const r = await record(tag, vp);
  console.log(`${tag}: ${r.dur.toFixed(1)}초 — ${encode(tag, r, w)}`);
}
if (!KEEP && existsSync(WORK)) rmSync(WORK, { recursive: true, force: true });
else console.log('중간 녹화본:', WORK);
