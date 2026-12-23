#!/usr/bin/env node
// 시험판(새 약관) 배포일 자리표시를 한 번에 채운다 — 약관 시행일·방침 개정일·홈페이지 공지·CHANGELOG 날짜.
//
//   node harness/set-release-date.mjs 2026-12-22           # 드라이런(기본): 바꿀 자리만 보여 준다, 파일은 그대로
//   node harness/set-release-date.mjs 2026-12-22 --write   # 실제로 고친다
//   node harness/set-release-date.mjs --check              # 자리표시가 하나라도 남아 있으면 exit 1 (배포 직전 확인)
//
// 자리표시 두 꼴(같은 날을 말하는 두 표기):
//   ① 'YYYY-MM-[ ]'       → 'YYYY-MM-DD'     (머리·바닥글·개정 이력·CHANGELOG 제목)
//   ② 'YYYY년 M월 [ ]일'  → 'YYYY년 M월 D일' (약관 본문·홈페이지 공지처럼 문장 속)
// 자리표시의 연·월과 주는 날짜의 연·월이 다르면(예: 배포가 1월로 밀림) 연·월까지 주는 날짜로 바꾸고 경고한다 —
// 그때는 약관 판(harness/service-stage.json의 termsVer, 앱·담당자 웹의 TERMS_VER, docs/terms.html의 .ver)도
// 배포하는 달로 함께 바꿔야 한다(check-static이 판 일치를 본다).
// 대상 파일은 아래 TARGETS로 정해 둔다(이관 문서에 설명으로 적힌 자리표시까지 바꾸지 않게). --check는 공개 문서 전체도 훑는다.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = ['docs/terms.html', 'docs/terms-2026-07.html', 'docs/terms-2026-12b.html', 'docs/terms-2026-12c.html', 'docs/privacy.html', 'homepage/index.html', 'CHANGELOG.md'];
const RE_ISO = /(\d{4})-(\d{2})-\[ \]/g;
const RE_KO = /(\d{4})년 (\d{1,2})월 \[ \]일/g;

const args = process.argv.slice(2);
const check = args.includes('--check');
const write = args.includes('--write');
const date = args.find(a => /^\d{4}-\d{2}-\d{2}$/.test(a));

const read = f => readFileSync(join(ROOT, f), 'utf8');
const lineOf = (t, i) => t.slice(0, i).split('\n').length;
function find(f) {
  const t = read(f), out = [];
  for (const re of [RE_ISO, RE_KO]) for (const m of t.matchAll(re)) out.push({ f, line: lineOf(t, m.index), text: m[0], y: +m[1], mo: +m[2] });
  return out;
}

if (check) {
  const pub = [...new Set([...TARGETS,
    ...readdirSync(join(ROOT, 'docs')).filter(f => f.endsWith('.html')).map(f => `docs/${f}`),
    ...readdirSync(join(ROOT, 'homepage')).filter(f => f.endsWith('.html')).map(f => `homepage/${f}`),
    'index.html', 'agency-web/index.html'])].filter(f => existsSync(join(ROOT, f)));
  const left = pub.flatMap(find);
  for (const h of left) console.log(`  남음  ${h.f}:${h.line}  ${h.text}`);
  console.log(left.length ? `❌ 배포일 자리표시 ${left.length}곳이 남아 있습니다 — node harness/set-release-date.mjs <배포일> --write` : '✅ 배포일 자리표시 없음');
  process.exit(left.length ? 1 : 0);
}

if (!date) {
  console.error('사용법: node harness/set-release-date.mjs YYYY-MM-DD [--write]   |   node harness/set-release-date.mjs --check');
  process.exit(2);
}
const [Y, M, D] = date.split('-').map(Number);
const probe = new Date(Date.UTC(Y, M - 1, D));
if (probe.getUTCFullYear() !== Y || probe.getUTCMonth() !== M - 1 || probe.getUTCDate() !== D) { console.error(`날짜가 아닙니다: ${date}`); process.exit(2); }

let total = 0, warned = false;
for (const f of TARGETS) {
  if (!existsSync(join(ROOT, f))) { console.log(`  (없음) ${f}`); continue; }
  const hits = find(f);
  if (!hits.length) continue;
  for (const h of hits) {
    const to = h.text.includes('년') ? `${Y}년 ${M}월 ${D}일` : date;
    if (h.y !== Y || h.mo !== M) warned = true;
    console.log(`  ${write ? '바꿈' : '바꿀 것'}  ${f}:${h.line}  ${h.text} → ${to}${h.y !== Y || h.mo !== M ? '  ⚠️ 연·월이 다름' : ''}`);
  }
  total += hits.length;
  if (write) {
    const t = read(f).replace(RE_ISO, date).replace(RE_KO, `${Y}년 ${M}월 ${D}일`);
    writeFileSync(join(ROOT, f), t);
  }
}
console.log(`${write ? '✅ 바꿈' : 'ℹ︎ 드라이런 — 바꿀 자리'} ${total}곳${write ? '' : ' (실제로 고치려면 --write)'}`);
if (warned) {
  const stage = JSON.parse(read('harness/service-stage.json'));
  console.log(`⚠️ 자리표시의 연·월과 배포일(${date})이 다릅니다. 약관 판(지금 ${stage.termsVer})을 배포하는 달 ${date.slice(0, 7)}로 함께 바꾸고` +
    ' (service-stage.json·index.html TERMS_VER·agency-web TERMS_VER·docs/terms.html .ver와 본문의 "판 …") check-static을 다시 돌릴 것.');
}
if (write) {
  const left = TARGETS.filter(f => existsSync(join(ROOT, f))).flatMap(find);
  if (left.length) { console.log(`❌ 아직 남은 자리표시 ${left.length}곳`); process.exit(1); }
}
