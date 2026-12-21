#!/usr/bin/env node
// 정적 계약 검사 — 브라우저·네트워크 없이 파일만 읽는다. 실패가 하나라도 있으면 종료 코드 1.
//   사용법:  node harness/check-static.mjs
//
//   (a) index.html에서 읽거나 쓰는 meta 키가 전부 META_KEYS에 있다
//       (없으면 저장은 되어도 복원·재시작 때 normMeta가 버린다 — CLAUDE.md "장부 보존").
//       META_DEVICE_KEYS와 backupCore()가 빼는 키도 META_KEYS 안에 있어야 한다.
//   (b) index.html APP_VERSION = sw.js CACHE_NAME의 버전 (어긋나면 갱신이 옛 캐시를 계속 내준다).
//   (c) server/src/*.js에 리터럴 NUL 바이트가 없다 (grep이 바이너리로 보고 아무것도 못 찾는다).
//   (d) agency-index.json의 시도·기관 수를 세고, "현재 상태"를 말하는 문서의 숫자와 대조한다.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');
let failures = 0;
const ok = (cond, msg, detail) => {
  console.log(`${cond ? '✅' : '❌'} ${msg}${detail ? `\n     ${detail}` : ''}`);
  if (!cond) failures += 1;
};

// ── 작은 JS 스캐너: 문자열·주석을 건너뛰며 짝 맞는 괄호를 찾는다 ──────────────────
function matchClose(src, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const stack = [pairs[src[open]]];
  for (let i = open + 1; i < src.length; i += 1) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i += 1; i < src.length && src[i] !== c; i += 1) if (src[i] === '\\') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; if (i <= 0) return -1; continue; }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i; }
  }
  return -1;
}
// 객체 리터럴 본문의 최상위 키 (스프레드는 건너뜀)
function topLevelKeys(body) {
  const parts = []; let depth = 0, cur = '';
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c === '"' || c === "'" || c === '`') {
      const s = i; for (i += 1; i < body.length && body[i] !== c; i += 1) if (body[i] === '\\') i += 1;
      cur += body.slice(s, i + 1); continue;
    }
    if ('{(['.includes(c)) depth += 1; else if ('})]'.includes(c)) depth -= 1;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  return parts.map(p => p.trim()).filter(p => p && !p.startsWith('...'))
    .map(p => (p.match(/^['"]?([A-Za-z_$][\w$]*)['"]?\s*(?::|$)/) || [])[1]).filter(Boolean);
}
function literalKeysAfter(src, re) {
  const keys = []; let m;
  while ((m = re.exec(src))) {
    const open = src.indexOf('{', m.index + m[0].length - 1);
    if (open < 0 || open > m.index + m[0].length + 2) continue;
    const close = matchClose(src, open);
    if (close > open) keys.push(...topLevelKeys(src.slice(open + 1, close)).map(k => [k, m[0]]));
  }
  return keys;
}
const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;

// ── (a) META_KEYS ───────────────────────────────────────────────────────────────
{
  const html = read('index.html');
  const arrOf = name => {
    const i = html.indexOf(`const ${name}=[`);
    if (i < 0) return null;
    const open = html.indexOf('[', i), close = matchClose(html, open);
    return [...html.slice(open + 1, close).matchAll(/'([^']+)'/g)].map(m => m[1]);
  };
  const META_KEYS = arrOf('META_KEYS');
  ok(Array.isArray(META_KEYS) && META_KEYS.length > 0, `META_KEYS 찾음 (${META_KEYS ? META_KEYS.length : 0}개)`);
  const known = new Set(META_KEYS || []);
  const used = new Map(); // key -> 처음 본 위치
  const add = (k, where) => { if (!used.has(k)) used.set(k, where); };
  const JS_METHODS = new Set(['values', 'keys', 'entries', 'has', 'get', 'set', 'delete', 'forEach', 'size', 'clear', 'hasOwnProperty', 'length']);
  // 1) X.meta.key  (state.data.meta.key, d.meta.key, …)
  for (const m of html.matchAll(/\.meta\.([A-Za-z_$][\w$]*)/g)) if (!JS_METHODS.has(m[1])) add(m[1], `${lineOf(html, m.index)}행 .meta.${m[1]}`);
  // 2) metaPatch.key =
  for (const m of html.matchAll(/\bmetaPatch\.([A-Za-z_$][\w$]*)\s*=/g)) add(m[1], `${lineOf(html, m.index)}행 metaPatch.${m[1]}=`);
  // 3) 객체 리터럴: meta:{…} / metaPatch={…} / Object.assign(state.data.meta,{…})
  for (const re of [/\bmeta:\s*\{/g, /\bmetaPatch\s*=\s*\{/g, /Object\.assign\(state\.data\.meta,\s*\{/g])
    for (const [k, w] of literalKeysAfter(html, re)) add(k, w);
  // 4) 이름이 …Meta인 함수가 돌려주는 객체 리터럴 (nextReceivedBatchMeta 등)
  for (const m of html.matchAll(/function\s+([A-Za-z_$][\w$]*Meta)\s*\([^)]*\)\s*\{/g)) {
    const open = m.index + m[0].length - 1, close = matchClose(html, open);
    if (m[1] === 'normMeta' || close < 0) continue; // normMeta는 META_KEYS 자체를 도는 함수
    const body = html.slice(open, close + 1);
    for (const [k] of literalKeysAfter(body, /return\s*\{/g)) add(k, `${m[1]}() 반환값`);
  }
  // 5) 테스트 훅·IDB 직접 키 문자열: {key:'x'}
  for (const m of html.matchAll(/\bkey:\s*'([A-Za-z_$][\w$]*)'/g)) add(m[1], `${lineOf(html, m.index)}행 key:'${m[1]}'`);
  const missing = [...used].filter(([k]) => !known.has(k));
  ok(missing.length === 0, `index.html이 쓰는 meta 키 ${used.size}개가 모두 META_KEYS에 있음`,
    missing.map(([k, w]) => `${k} (${w})`).join('\n     '));
  const dev = arrOf('META_DEVICE_KEYS') || [];
  const devMissing = dev.filter(k => !known.has(k));
  ok(dev.length > 0 && devMissing.length === 0, `META_DEVICE_KEYS ${dev.length}개 ⊂ META_KEYS`, devMissing.join(', '));
  const bc = html.match(/function backupCore\(\)\{const\{([^}]*)\}=state\.data\.meta/);
  const bcKeys = bc ? bc[1].split(',').map(s => s.trim()).filter(s => s && !s.startsWith('...')) : [];
  const bcMissing = bcKeys.filter(k => !known.has(k));
  ok(bc && bcMissing.length === 0, `backupCore()가 빼는 기기 전용 키 ${bcKeys.length}개(${bcKeys.join('·')}) ⊂ META_KEYS`, bc ? bcMissing.join(', ') : 'backupCore 패턴을 찾지 못함');
  const unused = (META_KEYS || []).filter(k => !used.has(k));
  if (unused.length) console.log(`   ℹ︎ META_KEYS에 있으나 코드에서 정적으로 안 보이는 키(참고): ${unused.join(', ')}`);
}

// ── (b) APP_VERSION = CACHE_NAME ───────────────────────────────────────────────
{
  const av = (read('index.html').match(/APP_VERSION='([^']+)'/) || [])[1];
  const cn = (read('sw.js').match(/CACHE_NAME\s*=\s*'([^']+)'/) || [])[1];
  ok(av && cn && cn === `prepaid-ledger-v${av}`, `APP_VERSION(${av || '?'}) = sw.js CACHE_NAME(${cn || '?'})`);
}

// ── (c) NUL 바이트 ──────────────────────────────────────────────────────────────
{
  const dir = join(ROOT, 'server', 'src');
  const files = existsSync(dir) ? readdirSync(dir).filter(f => /\.(m?js)$/.test(f)) : [];
  const bad = files.filter(f => readFileSync(join(dir, f)).includes(0));
  ok(files.includes('worker.js') && bad.length === 0, `server/src 리터럴 NUL 바이트 없음 (${files.join(', ')})`, bad.length ? `NUL 포함: ${bad.join(', ')} — '\\u0000' 이스케이프로 쓸 것` : '');
}

// ── (d) 기관 수 ─────────────────────────────────────────────────────────────────
{
  const idx = JSON.parse(read('agency-index.json'));
  const regions = idx.regions || [];
  const agencies = regions.reduce((s, r) => s + (r.agencies || []).length, 0);
  const health = regions.reduce((s, r) => s + (r.agencies || []).filter(a => /-health$/.test(a.id || '')).length, 0);
  console.log(`   ℹ︎ agency-index.json: ${regions.length}개 시도 · ${agencies}개 기관 (보건소 ${health}곳, updatedAt ${idx.updatedAt || '?'})`);
  // "현재 상태"를 말하는 문서만 대조한다(10~12는 날짜가 박힌 검토 기록이라 그 시점 숫자가 맞다).
  const docs = ['CLAUDE.md', 'docs/agency-data-pipeline.md',
    ...readdirSync(join(ROOT, 'docs/handover')).filter(f => /^0\d-.*\.md$/.test(f)).map(f => `docs/handover/${f}`)];
  const claims = [];
  for (const f of docs) {
    if (!existsSync(join(ROOT, f))) continue;
    const t = read(f);
    for (const m of t.matchAll(/(\d+)개 시도\s*[·・,]\s*(\d+)\s*(?:개\s*)?기관/g))
      claims.push({ f, line: lineOf(t, m.index), r: +m[1], a: +m[2] });
  }
  const wrong = claims.filter(c => c.r !== regions.length || c.a !== agencies);
  ok(wrong.length === 0, `문서의 "N개 시도·M 기관" 표기 ${claims.length}곳이 실제(${regions.length}·${agencies})와 일치`,
    wrong.map(c => `${c.f}:${c.line} → ${c.r}개 시도·${c.a} 기관`).join('\n     '));
}

// ── 1.0 규칙 (e)(f)(g)(h) — 시험판 1.0.0-beta.66부터 **기본 실행(CI 게이트)**에 들어간다(계약서 v1.0-contract.md §9.1-4). 기준 값: harness/service-stage.json ──
//   예전처럼 `--v1`을 붙여도 같다. 1.0 규칙을 빼고 (a)~(d)·(i)~(k)만 보려면 `--no-v1`(옛 판 사본을 점검할 때 등).
//   덧붙여 배포일 자리표시('YYYY-MM-[ ]'·'YYYY년 M월 [ ]일')가 공개 문서에 남아 있으면 **경고만** 한다(실패 아님) —
//   배포 직전에 node harness/set-release-date.mjs <배포일> --write 로 채우고, 확인은 node harness/set-release-date.mjs --check.
//   (e) 앱·담당자 웹의 SERVICE_STAGE·SERVICE_OPERATOR_LINE·SERVER_MAY_STOP_NOTE·OPERATOR_NAME = 기준 파일,
//       금지 낱말(bannedWords)이 사용자에게 보이는 글(주석 뺀 앱·담당자 웹, docs/manual-*.html, homepage/help.html)에 없다
//   (f) TERMS_VER: 앱 = 담당자 웹 = docs/terms.html의 <span class="ver"> = 기준 파일 termsVer
//   (g) 기기 전용 새 meta 키 넷(termsAgreedVer·serverEnded·termsLaterVer·backupNag)이 META_KEYS·META_DEVICE_KEYS·backupCore 제외·forgotPin 유지 목록 넷 모두에
//   (h) SERVER_END: 앱 = 담당자 웹 = 기준 파일 serverEnd
//   (l) 베타 표시: 앱·담당자 웹 BRAND_STAGE = 기준 파일 brandTag, 손으로 박은 꼬리표 금지, 홈페이지는 brand-tag 자리에만, docs/*.html에는 없음
if (!process.argv.includes('--no-v1')) {
  console.log('\n── 1.0 규칙(기본 — 빼려면 --no-v1) ──');
  const STAGE = JSON.parse(read('harness/service-stage.json'));
  // APP_HTML=<경로>를 주면 앱 쪽만 그 사본으로 본다(수정 전 코드에서 새 규칙이 실패하는지 볼 때 — 기존 규칙 (a)~(d)는 그대로 작업 트리).
  const app = process.env.APP_HTML ? readFileSync(process.env.APP_HTML, 'utf8') : read('index.html');
  if (process.env.APP_HTML) console.log('   ℹ︎ APP_HTML=' + process.env.APP_HTML);
  const agency = existsSync(join(ROOT, 'agency-web/index.html')) ? read('agency-web/index.html') : '';
  // 주석을 지운 글: HTML 주석, <script>·<style> 안의 JS·CSS 주석(문자열·정규식 리터럴은 남긴다 — matchClose와 같은 방식의 간단한 스캐너)
  const stripJsComments = src => {
    let out = '';
    for (let i = 0; i < src.length; i += 1) {
      const c = src[i];
      if (c === '"' || c === "'" || c === '`') { const s = i; for (i += 1; i < src.length && src[i] !== c; i += 1) if (src[i] === '\\') i += 1; out += src.slice(s, i + 1); continue; }
      if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e - 1; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; continue; }
      out += c;
    }
    return out;
  };
  const visibleText = html => html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (m, a, body, z) => a + stripJsComments(body) + z)
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, a, body, z) => a + body.replace(/\/\*[\s\S]*?\*\//g, '') + z);
  const constOf = (src, name) => { const m = src.match(new RegExp(`\\b${name}\\s*=\\s*(['"\`])((?:\\\\.|(?!\\1).)*)\\1`)); return m ? m[2] : null; };
  // (e)
  const pairs = [['SERVICE_STAGE', 'serviceStage'], ['SERVICE_OPERATOR_LINE', 'serviceOperatorLine'], ['SERVER_MAY_STOP_NOTE', 'serverMayStopNote'], ['OPERATOR_NAME', 'operatorName']];
  for (const [file, src] of [['index.html', app], ['agency-web/index.html', agency]]) {
    const bad = pairs.map(([c, k]) => [c, constOf(src, c), STAGE[k]]).filter(([, v, want]) => v !== want);
    ok(bad.length === 0, `(e) ${file}의 고정 문구 상수 ${pairs.length}개가 service-stage.json과 같음`, bad.map(([c, v, w]) => `${c}: ${v === null ? '(없음)' : JSON.stringify(v)} ≠ ${JSON.stringify(w)}`).join('\n     '));
  }
  const userFiles = [...(process.env.APP_HTML ? [] : ['index.html']), 'agency-web/index.html', 'homepage/help.html',
    ...readdirSync(join(ROOT, 'docs')).filter(f => /^manual-.*\.html$/.test(f)).map(f => `docs/${f}`)].filter(f => existsSync(join(ROOT, f)));
  const banned = [];
  if (process.env.APP_HTML) userFiles.unshift('APP_HTML');
  for (const f of userFiles) {
    const t = visibleText(f === 'APP_HTML' ? app : read(f));
    for (const w of STAGE.bannedWords || []) { let i = t.indexOf(w); while (i >= 0) { banned.push(`${f}: "${w}" — …${t.slice(Math.max(0, i - 20), i + w.length + 20).replace(/\s+/g, ' ')}…`); i = t.indexOf(w, i + 1); } }
  }
  ok(banned.length === 0, `(e) 금지 낱말(${(STAGE.bannedWords || []).join('·')})이 사용자에게 보이는 글 ${userFiles.length}개 파일에 없음(주석 제외)`, banned.slice(0, 12).join('\n     ') + (banned.length > 12 ? `\n     … 외 ${banned.length - 12}곳` : ''));
  // (f)
  const tvApp = constOf(app, 'TERMS_VER'), tvAg = constOf(agency, 'TERMS_VER');
  const termsHtml = existsSync(join(ROOT, 'docs/terms.html')) ? read('docs/terms.html') : '';
  const tvDoc = ((termsHtml.match(/<span class="ver">\s*([^<]*?)\s*<\/span>/) || [])[1]) || null;
  ok(tvApp === STAGE.termsVer && tvAg === STAGE.termsVer && tvDoc === STAGE.termsVer,
    `(f) TERMS_VER: 앱(${tvApp ?? '없음'}) = 담당자 웹(${tvAg ?? '없음'}) = docs/terms.html .ver(${tvDoc ?? '없음'}) = 기준(${STAGE.termsVer})`);
  // (g)
  const NEW_KEYS = ['termsAgreedVer', 'serverEnded', 'termsLaterVer', 'backupNag', 'holdFails', 'deviceMove']; // 1.0(PN): 임시 저장의 '오늘 틀린 횟수'도 기기 전용 · LF-4(L4): 다른 기기로 옮기는 중 표지도 기기 전용
  const arrIn = (name) => { const i = app.indexOf(`const ${name}=[`); if (i < 0) return null; const open = app.indexOf('[', i); return [...app.slice(open + 1, matchClose(app, open)).matchAll(/'([^']+)'/g)].map(m => m[1]); };
  const mk = arrIn('META_KEYS') || [], md = arrIn('META_DEVICE_KEYS') || [];
  const bc = app.match(/function backupCore\(\)\{const\{([^}]*)\}=state\.data\.meta/);
  const bcKeys = bc ? bc[1].split(',').map(s => s.trim()) : [];
  const fp = app.match(/if\(opts\.forgotPin\)\{\[([^\]]*)\]\.forEach/);
  const fpKeys = fp ? [...fp[1].matchAll(/'([^']+)'/g)].map(m => m[1]) : [];
  const gMiss = NEW_KEYS.flatMap(k => [['META_KEYS', mk], ['META_DEVICE_KEYS', md], ['backupCore 제외', bcKeys], ['forgotPin 유지 목록', fpKeys]].filter(([, a]) => !a.includes(k)).map(([n]) => `${k} ∉ ${n}`));
  ok(gMiss.length === 0 && !!bc && !!fp, `(g) 기기 전용 새 meta 키 ${NEW_KEYS.join('·')}가 META_KEYS·META_DEVICE_KEYS·backupCore 제외·forgotPin 유지 목록 모두에 있음`,
    (!bc ? 'backupCore 패턴을 찾지 못함\n     ' : '') + (!fp ? 'forgotPin 유지 목록 패턴(if(opts.forgotPin){[…].forEach)을 찾지 못함\n     ' : '') + gMiss.join('\n     '));
  // (h)
  const seOf = src => { const m = src.match(/\bSERVER_END\s*=\s*\{\s*notice\s*:\s*(['"])([^'"]*)\1\s*,\s*end\s*:\s*(['"])([^'"]*)\3\s*\}/); return m ? { notice: m[2], end: m[4] } : null; };
  const seApp = seOf(app), seAg = seOf(agency), want = STAGE.serverEnd || { notice: '', end: '' };
  const same = (a, b) => !!a && !!b && a.notice === b.notice && a.end === b.end;
  ok(same(seApp, want) && same(seAg, want), `(h) SERVER_END: 앱 ${JSON.stringify(seApp)} = 담당자 웹 ${JSON.stringify(seAg)} = 기준 ${JSON.stringify(want)}`);
  // (l) 베타 표시(BL, 운영자 2026-12-16): 이름 '밥장부' 바로 뒤 작은 꼬리표. 값은 service-stage.json brandTag 한 곳.
  //     ① 앱·담당자 웹의 BRAND_STAGE = brandTag
  //     ② 앱·담당자 웹에서 그 글자는 BRAND_STAGE 정의에서만 나온다(주석 뺀 글에 손으로 박은 꼬리표 금지 — 비우면 통째로 사라지게)
  //     ③ 홈페이지(정적 HTML)는 <span class="brand-tag">brandTag</span> 자리에만 그 글자가 있고, brandTag가 빈 값이면 brand-tag가 하나도 없어야 한다
  //     ④ 안내서·약관·방침(docs/*.html)에는 그 글자가 없다(꼬리표를 붙이지 않는 자리)
  {
    const tag = typeof STAGE.brandTag === 'string' ? STAGE.brandTag : null;
    ok(tag !== null, `(l) service-stage.json에 brandTag 있음(${JSON.stringify(tag)})`);
    const lit = '(베타)'; // 지금 값과 상관없이 늘 찾는 글자(정식판에서 brandTag를 ''로 바꾼 뒤 남은 꼬리표도 잡는다)
    const needles = [...new Set([lit, ...(tag ? [tag] : [])])];
    for (const [file, src] of [['index.html', app], ['agency-web/index.html', agency]]) {
      const v = constOf(src, 'BRAND_STAGE');
      ok(v !== null && v === tag, `(l) ${file} BRAND_STAGE(${v === null ? '없음' : JSON.stringify(v)}) = brandTag(${JSON.stringify(tag)})`);
      const t = visibleText(src).replace(/\bBRAND_STAGE\s*=\s*(['"`])(?:\\.|(?!\1).)*\1/g, 'BRAND_STAGE=…');
      const hits = needles.flatMap(w => { const r = []; let i = t.indexOf(w); while (i >= 0) { r.push(`${file}: "${w}" — …${t.slice(Math.max(0, i - 30), i + w.length + 20).replace(/\s+/g, ' ')}…`); i = t.indexOf(w, i + 1); } return r; });
      ok(hits.length === 0, `(l) ${file}의 꼬리표 글자는 BRAND_STAGE 정의에서만 나옴(손으로 박은 곳 0)`, hits.slice(0, 8).join('\n     '));
    }
    const hpFiles = existsSync(join(ROOT, 'homepage')) ? readdirSync(join(ROOT, 'homepage')).filter(f => f.endsWith('.html')).map(f => `homepage/${f}`) : [];
    let spans = 0; const hpBad = [];
    for (const f of hpFiles) {
      const raw = visibleText(read(f));
      for (const m of raw.matchAll(/<span class="brand-tag">([^<]*)<\/span>/g)) { spans += 1; if (!tag || m[1] !== tag) hpBad.push(`${f}:${lineOf(raw, m.index)} brand-tag 안 글자 ${JSON.stringify(m[1])} ≠ brandTag ${JSON.stringify(tag)}${tag ? '' : ' — brandTag가 비었으니 이 span을 통째로 지울 것'}`); }
      const rest = raw.replace(/<span class="brand-tag">[^<]*<\/span>/g, '');
      for (const w of needles) { let i = rest.indexOf(w); while (i >= 0) { hpBad.push(`${f}: brand-tag 밖의 "${w}" — …${rest.slice(Math.max(0, i - 30), i + w.length + 20).replace(/\s+/g, ' ')}…`); i = rest.indexOf(w, i + 1); } }
      if (/class="[^"]*\bbrand-tag\b[^"]*"/.test(rest)) hpBad.push(`${f}: 모양이 다른 brand-tag(예: 클래스가 둘 이상) — <span class="brand-tag">…</span> 꼴로만 쓸 것`);
    }
    ok(hpBad.length === 0 && (tag ? spans > 0 : spans === 0), `(l) 홈페이지 ${hpFiles.length}개 파일의 꼬리표는 brand-tag 자리 ${spans}곳에만 있고 값이 brandTag와 같음`, hpBad.slice(0, 8).join('\n     '));
    const docFiles = readdirSync(join(ROOT, 'docs')).filter(f => f.endsWith('.html')).map(f => `docs/${f}`);
    const docBad = [];
    for (const f of docFiles) { const t = visibleText(read(f)); for (const w of needles) if (t.includes(w)) docBad.push(`${f}: "${w}"`); }
    ok(docBad.length === 0, `(l) docs/*.html ${docFiles.length}개(안내서·약관·방침·운영 화면)에는 꼬리표 글자가 없음`, docBad.join('\n     '));
  }
  // 배포일 자리표시(경고만 — 실패로 세지 않는다). 채우는 도구: harness/set-release-date.mjs
  const phFiles = [...new Set(['docs/terms.html', 'docs/privacy.html', 'homepage/index.html', 'CHANGELOG.md',
    ...readdirSync(join(ROOT, 'docs')).filter(f => f.endsWith('.html')).map(f => `docs/${f}`),
    ...(existsSync(join(ROOT, 'homepage')) ? readdirSync(join(ROOT, 'homepage')).filter(f => f.endsWith('.html')).map(f => `homepage/${f}`) : [])])]
    .filter(f => existsSync(join(ROOT, f)));
  const ph = [];
  for (const f of phFiles) { const t = read(f); for (const m of t.matchAll(/\d{4}-\d{2}-\[ \]|\d{4}년 \d{1,2}월 \[ \]일/g)) ph.push(`${f}:${lineOf(t, m.index)} ${m[0]}`); }
  if (ph.length) console.log(`⚠️ (경고) 배포일 자리표시 ${ph.length}곳이 남아 있음 — 배포 직전 node harness/set-release-date.mjs <배포일> --write\n     ${ph.join('\n     ')}`);
  else console.log('✅ 배포일 자리표시 없음');
}

// ── 보안 규칙 (i)(j)(k) — 2026-12 보안 수정 묶음. 기본 실행(CI 게이트)에 들어간다 ──────────────────────
//   (i) agency-web/_headers의 script-src sha256 해시 = agency-web/index.html 인라인 <script> 덩어리들의 실제 해시(빠짐·남음 모두 실패),
//       script-src에 'unsafe-inline' 없음. 담당자 웹은 손으로 배포하므로(wrangler pages deploy) 해시가 낡은 채 나가면 화면이 통째로 멈춘다.
//   (j) docs/admin.html meta CSP의 script-src·style-src 해시 = 실제 인라인 <script>·<style> 덩어리의 해시(같은 이유).
//   (k) agency-web/index.html에 kcUnsupported(확인 기록 조회 404 → 확인 생략)가 없고, 중계 호출이 fetch(srv()+…)로 직접 나가지 않는다
//       (모든 중계 호출은 apiFetch를 거쳐야 종료 응답 410 service_ended를 놓치지 않는다).
//   해시 계산은 harness/agency-terms.e2e.mjs T9-1·harness/admin-dash.e2e.mjs 19와 같다: 태그 안쪽 글자를 UTF-8 그대로 SHA-256 → base64.
//   SEC_AGENCY_HTML·SEC_AGENCY_HEADERS·SEC_ADMIN_HTML=<경로>로 사본을 줄 수 있다(규칙이 고친 사본에서 실패하는지 볼 때).
{
  console.log('\n── 보안 규칙(CSP 해시·중계 호출) ──');
  const { createHash } = await import('node:crypto');
  const readEnv = (envName, p) => process.env[envName] ? readFileSync(process.env[envName], 'utf8') : read(p);
  const hashOf = s => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
  // 인라인 덩어리만(src가 있는 바깥 스크립트는 해시 대상이 아니다). HTML 주석 안의 태그는 브라우저가 실행하지 않으므로 먼저 지운다.
  const inlineBlocks = (html, tag) => [...html.replace(/<!--[\s\S]*?-->/g, '')
    .matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}>`, 'gi'))]
    .filter(m => !/\bsrc\s*=/i.test(m[1])).map(m => hashOf(m[2]));
  const directive = (csp, name) => {
    const part = csp.split(';').map(s => s.trim()).find(s => s.split(/\s+/)[0] === name);
    return part ? part.split(/\s+/).slice(1) : null;
  };
  const compare = (label, want, have) => {
    const shaHave = (have || []).filter(t => /^'sha256-/.test(t));
    const missing = want.filter(h => !shaHave.includes(h));
    const extra = shaHave.filter(h => !want.includes(h));
    ok(!!have && want.length > 0 && missing.length === 0 && extra.length === 0,
      `${label}: 인라인 덩어리 ${want.length}개의 해시 = CSP의 sha256 ${shaHave.length}개`,
      !have ? '지시문을 찾지 못함' : (missing.length || extra.length)
        ? `새 값(이것으로 바꿀 것): ${want.join(' ')}` + (missing.length ? `\n     CSP에 빠진 것: ${missing.join(' ')}` : '') + (extra.length ? `\n     CSP에 남은 옛 값: ${extra.join(' ')}` : '')
        : '');
  };
  // (i) 담당자 웹
  {
    const html = readEnv('SEC_AGENCY_HTML', 'agency-web/index.html');
    const hdr = readEnv('SEC_AGENCY_HEADERS', 'agency-web/_headers');
    const csp = ((hdr.match(/^\s*Content-Security-Policy:\s*(.+)$/m) || [])[1] || '').trim();
    const scriptSrc = csp ? directive(csp, 'script-src') : null;
    compare('(i) agency-web/_headers script-src', inlineBlocks(html, 'script'), scriptSrc);
    const noUnsafe = !!scriptSrc && !scriptSrc.includes("'unsafe-inline'");
    ok(noUnsafe, "(i) agency-web/_headers script-src에 'unsafe-inline' 없음", noUnsafe ? '' : (scriptSrc ? scriptSrc.join(' ') : 'script-src를 찾지 못함'));
  }
  // (j) 운영 대시보드
  {
    const html = readEnv('SEC_ADMIN_HTML', 'docs/admin.html');
    const meta = html.match(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content=(["'])((?:(?!\1)[\s\S])*)\1/i);
    const csp = meta ? meta[2] : '';
    ok(!!meta, '(j) docs/admin.html에 meta CSP 있음');
    compare('(j) docs/admin.html script-src', inlineBlocks(html, 'script'), meta ? directive(csp, 'script-src') : null);
    compare('(j) docs/admin.html style-src', inlineBlocks(html, 'style'), meta ? directive(csp, 'style-src') : null);
  }
  // (k) 담당자 웹 중계 호출
  {
    const html = readEnv('SEC_AGENCY_HTML', 'agency-web/index.html');
    const kc = [...html.matchAll(/kcUnsupported/g)].map(m => `${lineOf(html, m.index)}행`);
    ok(kc.length === 0, '(k) agency-web/index.html에 kcUnsupported 없음(확인 기록 조회 실패를 "확인 생략"으로 보지 않는다)', kc.join(', '));
    const direct = [...html.matchAll(/(?<![\w$])fetch\s*\(\s*srv\(\)/g)].map(m => `${lineOf(html, m.index)}행`);
    ok(direct.length === 0, '(k) agency-web/index.html의 중계 호출이 fetch(srv()+…)로 직접 나가지 않음(apiFetch만)', direct.join(', '));
  }
}

console.log(failures ? `\n정적 검사 실패 ${failures}건` : '\n정적 검사 전부 통과');
process.exit(failures ? 1 : 0);
