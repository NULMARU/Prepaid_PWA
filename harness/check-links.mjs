#!/usr/bin/env node
// 링크 검사 (네트워크 없음) — homepage/*.html · docs/*.html의 상대 링크·파일·앵커가 실제로 있는지 본다.
//   사용법:  node harness/check-links.mjs        (실패 1건 이상이면 종료 코드 1)
//
//   · href·src·srcset·CSS url() 의 상대 경로 → 파일 존재 확인, `#앵커` → 대상 HTML에 id/name 존재 확인.
//   · 우리 도메인 절대 주소도 로컬 파일로 바꿔 확인한다(요청은 보내지 않는다):
//       https://bapjangbu.com/…          → homepage/…        (Cloudflare Pages bapjangbu-home)
//       https://app.bapjangbu.com/…      → 리포 루트/…       (GitHub Pages)
//     agency.·staff.는 다른 리포·다른 배포라 확인하지 않는다.
//   · 경고(실패 아님): 화면 예시 기준 버전 표기가 현재 APP_VERSION보다 오래된 곳.
//       읽는 표기: "beta.63 기준"(시범판 = 1.0.0-beta.63), "앱 1.0 기준"·"· 1.0.2 기준"·"v1.1 기준"(정식판 — 앞에 '앱'·'·'·'v'가
//       붙은 것만 버전으로 본다. "2026.12 기준" 같은 날짜를 버전으로 오인하지 않게). 적힌 자릿수까지만 비교한다 —
//       "앱 1.0 기준"은 1.0.x 동안 낡지 않았고 1.1.0부터 낡았다. 정식판 1.0.0은 어떤 beta.N보다 새롭다.
//   · APP_VERSION을 읽지 못하면 실패로 센다(예전에는 beta가 아니면 경고가 조용히 꺼졌다 — 2026-12-10).
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SITES = [
  { dir: 'homepage', root: join(ROOT, 'homepage'), host: 'bapjangbu.com' },
  { dir: 'docs', root: ROOT, host: 'app.bapjangbu.com' },
];
const HOSTS = { 'bapjangbu.com': join(ROOT, 'homepage'), 'www.bapjangbu.com': join(ROOT, 'homepage'), 'app.bapjangbu.com': ROOT };
const SKIP = /^(mailto:|tel:|sms:|javascript:|data:|blob:|about:|intent:|kakaotalk:)/i;

const idCache = new Map();
function idsOf(file) {
  if (!idCache.has(file)) {
    const t = readFileSync(file, 'utf8');
    idCache.set(file, new Set([...t.matchAll(/\s(?:id|name)\s*=\s*["']([^"']+)["']/g)].map(m => m[1])));
  }
  return idCache.get(file);
}
const lineOf = (t, i) => t.slice(0, i).split('\n').length;

const errors = [], warns = [];
let checked = 0;
// 버전을 [주, 부, 수, 시범] 배열로 — 시범판은 시범 번호, 정식판은 Infinity(어떤 beta.N보다 크다).
function parseAppVer(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(v || '');
  return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]] : null;
}
// 문서 표기는 적힌 자릿수만큼만 비교한다 — doc이 짧으면 그 길이까지.
function olderThan(doc, app) {
  for (let i = 0; i < doc.length; i++) { if (doc[i] !== app[i]) return doc[i] < app[i]; }
  return false;
}
const appVerStr = (readFileSync(join(ROOT, 'index.html'), 'utf8').match(/APP_VERSION='([^']+)'/) || [])[1] || '';
const appVer = parseAppVer(appVerStr);
if (!appVer) errors.push(`index.html  APP_VERSION을 읽지 못함("${appVerStr}") — 안내서 기준 표기 검사를 할 수 없다(형식: 1.0.0 또는 1.0.0-beta.N)`);
// 문서 속 "…기준" 표기 → [버전 배열, 원문]
function docVersions(t) {
  const out = [];
  for (const m of t.matchAll(/(?:\d+\.\d+\.\d+-)?beta\.(\d+)\s*(?:버전\s*)?기준/g)) out.push([[1, 0, 0, +m[1]], m]);
  for (const m of t.matchAll(/(?:앱\s*|·\s*|\bv)(\d+)\.(\d+)(?:\.(\d+))?\s*(?:버전\s*)?기준/g))
    out.push([m[3] === undefined ? [+m[1], +m[2]] : [+m[1], +m[2], +m[3], Infinity], m]);
  return out;
}

function checkRef(srcFile, siteRoot, ref, line) {
  ref = ref.trim().replace(/&amp;/g, '&');
  if (!ref || SKIP.test(ref)) return;
  let base = dirname(srcFile), path = ref;
  const abs = ref.match(/^(?:https?:)?\/\/([^/?#]+)(.*)$/i);
  if (abs) {
    const host = abs[1].toLowerCase();
    if (!HOSTS[host]) return;           // 남의 사이트·다른 배포 — 확인 안 함
    base = HOSTS[host]; path = abs[2] || '/';
    if (path.startsWith('/')) path = '.' + path;
  } else if (ref.startsWith('/')) { base = siteRoot; path = '.' + ref; }
  const [pathPart, hash] = path.split('#');
  const clean = decodeURIComponent(pathPart.split('?')[0]);
  let target = clean ? resolve(base, clean) : srcFile;
  if (clean && existsSync(target) && statSync(target).isDirectory()) target = join(target, 'index.html');
  // 홈페이지(Cloudflare Pages)는 `…/help.html`을 `…/help`로 넘긴다 — 검색용 주소(canonical)는 확장자 없는 쪽을 적는다.
  if (clean && !existsSync(target) && !extname(target) && target.startsWith(join(ROOT, 'homepage')) && existsSync(target + '.html')) target += '.html';
  checked += 1;
  const where = `${relative(ROOT, srcFile)}:${line}`;
  if (!existsSync(target)) { errors.push(`${where}  없는 파일: ${ref}`); return; }
  if (hash && extname(target) === '.html' && !idsOf(target).has(decodeURIComponent(hash)))
    errors.push(`${where}  없는 앵커: ${ref}`);
}

for (const site of SITES) {
  const dir = join(ROOT, site.dir);
  const files = readdirSync(dir).filter(f => /\.(html|css)$/.test(f)).map(f => join(dir, f));
  for (const f of files) {
    const t = readFileSync(f, 'utf8');
    if (f.endsWith('.html')) {
      for (const m of t.matchAll(/\s(?:href|src)\s*=\s*"([^"]*)"/g)) checkRef(f, site.root, m[1], lineOf(t, m.index));
      for (const m of t.matchAll(/\s(?:href|src)\s*=\s*'([^']*)'/g)) checkRef(f, site.root, m[1], lineOf(t, m.index));
      for (const m of t.matchAll(/\ssrcset\s*=\s*"([^"]*)"/g))
        m[1].split(',').map(s => s.trim().split(/\s+/)[0]).forEach(u => checkRef(f, site.root, u, lineOf(t, m.index)));
      if (appVer) for (const [dv, m] of docVersions(t))
        if (olderThan(dv, appVer)) warns.push(`${relative(ROOT, f)}:${lineOf(t, m.index)}  오래된 기준 표기 "${m[0].trim()}" (현재 ${appVerStr})`);
    }
    for (const m of t.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) checkRef(f, site.root, m[1], lineOf(t, m.index));
  }
}

warns.forEach(w => console.log(`⚠️  ${w}`));
errors.forEach(e => console.log(`❌ ${e}`));
console.log(`\n링크 ${checked}개 확인 — 깨짐 ${errors.length}건, 경고 ${warns.length}건`);
process.exit(errors.length ? 1 : 0);
