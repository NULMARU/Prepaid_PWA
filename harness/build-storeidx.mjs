#!/usr/bin/env node
// 가게 색인(storeidx) 생성기 — 행안부 인허가 전체 파일(CSV, cp949) 세 가지(일반음식점·휴게음식점·제과점영업) → 시군구별 정적 JSON.
//
//   node harness/build-storeidx.mjs <CSV> [<CSV> …] [옵션]           ← 업종을 밝히려면 general=<CSV> cafe=<CSV> bakery=<CSV>
//   node harness/build-storeidx.mjs --input cafe=<CSV> …               ← 위와 같다(--input 은 여러 번)
//   node harness/build-storeidx.mjs --download [--kinds general,cafe,bakery] [--keep <파일 또는 폴더>] [옵션]
//   node harness/build-storeidx.mjs --mirror https://app.bapjangbu.com/storeidx/ [--out 폴더]   ← 라이브 색인을 그대로 받아 오기
//
//   옵션: --out <폴더>        출력 폴더(기본: 리포/storeidx). 끝까지 성공해야 이 폴더를 바꿔 끼운다(실패하면 예전 것 그대로).
//         --zipmap <폴더>     지역 이름표(기본: 리포/zipmap) — 시도·시군구 표기를 여기에 맞춘다.
//         --built YYYY-MM-DD  meta.built 값(기본: 오늘, 한국 시각).
//         --min-total <N>     세 자료를 합친 영업 가게가 N보다 적으면 실패(CI에서 반쪽 자료가 배포되지 않게). 기본 0.
//         --min-kind <규칙>   업종별 최소 건수. `default`(아래 KINDS의 min) 또는 `general=500000,cafe=150000,bakery=14000`.
//                             전국 --download(--org-code 없음)는 따로 적지 않아도 default를 쓴다(끄려면 `cafe=0`처럼).
//         --kinds <목록>      --download 로 받을 업종(기본: 셋 다). `--kinds general`이면 예전처럼 일반음식점만.
//         --keep <경로>       내려받은 파일을 지우지 않고 남긴다 — 업종 하나면 그 파일 경로, 여럿이면 폴더(<폴더>/<slug>.csv).
//         --gap <초>          --download 에서 파일 사이에 쉬는 시간(기본 5초 — 같은 IP의 연달은 내려받기 한도 대비).
//         --report <파일>     집계(버린 행·못 맞춘 지역·업종별 건수 등)를 JSON으로 저장.
//
// 원자료(전국): https://file.localdata.go.kr/file/download/<slug>/info — slug는 아래 KINDS
//         (일반 general_restaurants 약 700MB · 휴게 rest_cafes 약 200MB · 제과점 bakeries). 세 파일 모두 39열·같은 머리줄·cp949·같은 영업상태코드.
//         `?orgCode=3040000`(시군구 코드)를 붙이면 그 시군구만. 브라우저 User-Agent와 Referer(`…/file/<slug>/info`)가 있어야 200(없으면 403).
// **업종 하나라도 받기·읽기·검사(업종별 최소 건수, 관리번호 업종 번호)에 실패하면 색인을 만들지 않고 실패로 끝낸다** —
//   그 주에 카페만 색인에서 사라지는 일이 없게. CI는 그때 라이브 색인을 그대로 싣는다.
// 업종은 관리번호 가운데 번호로 갈린다(일반 101 · 휴게 104 · 제과점 121, 서로 겹치지 않음). 형식 v1은 그대로다(업종 칸을 더하지 않는다).
// 형식(v1, 계약서 .claude/reviews/beta61-contract.md 2절):
//   storeidx/meta.json        { v:1, built, total, regions:{ <시도>:{ <시군구>:{ f:"<slug>/<번호>.json", n } } }, kinds?:{ general:n, cafe:n, bakery:n } }
//                             (kinds는 업종을 밝힌 입력으로 만들 때만 붙는 추가 필드 — 읽는 쪽은 쓰지 않는다. 나머지 네 필드의 뜻은 그대로)
//   storeidx/<slug>/<번호>.json { v:1, rows:[[관리번호, 사업장명, 도로명주소, 지번주소, 도로명우편번호], …] } (사업장명 가나다순)
//   · 영업상태코드 01(영업)만. **전화번호는 넣지 않는다**(불변식 4).
//   · 지역은 주소(도로명주소, 없으면 지번주소)의 앞머리로 정하고 zipmap 키에 맞춘다. 주소 앞머리가 zipmap에 없으면
//     (인천 중구·서구처럼 이름이 바뀐 구, 시 아래 일반구가 빠진 주소) 우편번호 → 동 이름 순으로 zipmap에서 찾는다.
//   · <번호>는 zipmap/index.json의 그 시도 시군구 목록 순번(2자리) — zipmap이 그대로면 날마다 같은 파일 이름.
//
// 외부 패키지 없음. Node 내장 TextDecoder('euc-kr')는 Node 빌드에 따라 cp949 확장 한글(똠·햏 등 8,822자)을
// 풀지 못하므로(Node 24에서 실측), cp949 표는 KS X 1001 영역만 내장 해석기로 얻고 확장 한글은 규칙으로 채운다.
import { createReadStream, createWriteStream, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, existsSync, statSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ── cp949 해석기 ────────────────────────────────────────────────────────────────
let CP949 = null;
export function cp949Table() {
  if (CP949) return CP949;
  const t = new Uint16Array(65536).fill(0xFFFD);
  const nat = new TextDecoder('euc-kr');
  const ksHangul = new Set();
  // ① KS X 1001(EUC-KR) 영역: 리드·트레일 0xA1~0xFE — 내장 해석기로 한 칸씩
  for (let l = 0xA1; l <= 0xFE; l++) for (let r = 0xA1; r <= 0xFE; r++) {
    const s = nat.decode(Uint8Array.of(l, r));
    const c = s.length === 1 ? s.charCodeAt(0) : 0xFFFD;
    // 사용자 정의 영역(C9xx·FExx)은 내장 해석기가 사설 영역(U+E000~)으로 주지만 cp949(윈도 949)에는 없다 → 풀 수 없음으로
    if (c !== 0xFFFD && !(c >= 0xE000 && c <= 0xF8FF)) {
      t[(l << 8) | r] = c;
      if (c >= 0xAC00 && c <= 0xD7A3) ksHangul.add(c);
    }
  }
  // 윈도 949가 나중에 더한 두 글자(내장 해석기에 없는 빌드가 있다)
  t[0xA2E6] = 0x20AC; t[0xA2E7] = 0x00AE;   // € ®
  // ② 확장 한글(UHC): KS X 1001에 없는 한글 음절 8,822자를 코드 순서대로 다음 자리에 채운다(WHATWG index-euc-kr와 같은 배치)
  //    리드 0x81~0xA0: 트레일 41~5A, 61~7A, 81~FE / 리드 0xA1~0xC6: 트레일 41~5A, 61~7A, 81~A0
  const rest = [];
  for (let c = 0xAC00; c <= 0xD7A3; c++) if (!ksHangul.has(c)) rest.push(c);
  let k = 0;
  for (let l = 0x81; l <= 0xC6 && k < rest.length; l++) {
    const trails = [];
    for (let r = 0x41; r <= 0x5A; r++) trails.push(r);
    for (let r = 0x61; r <= 0x7A; r++) trails.push(r);
    for (let r = 0x81; r <= (l < 0xA1 ? 0xFE : 0xA0); r++) trails.push(r);
    for (const r of trails) { if (k >= rest.length) break; t[(l << 8) | r] = rest[k++]; }
  }
  // ③ 자기 점검 — 어긋나면 만들지 않는다(CI는 라이브 색인으로 대신한다)
  const must = { 0xB0A1: '가', 0xC8FE: '힝', 0xA1A1: '　', 0xCAA1: '伽', 0x8141: '갂', 0x8C63: '똠', 0xC652: '힣', 0xAE9D: '츧' };
  for (const [code, ch] of Object.entries(must))
    if (t[+code] !== ch.charCodeAt(0)) throw new Error(`cp949 표 자기 점검 실패: 0x${(+code).toString(16)} → U+${t[+code].toString(16)} (기대 ${ch})`);
  if (ksHangul.size !== 2350 || k !== 8822) throw new Error(`cp949 표 자기 점검 실패: KS 한글 ${ksHangul.size}(기대 2350), 확장 ${k}(기대 8822)`);
  CP949 = t;
  return t;
}

// 흘려 읽기용 해석기: decode(바이트 조각) → 문자열. 조각 끝에 걸친 리드 바이트는 다음 조각으로 넘긴다.
// 풀 수 없는 2바이트는 U+FFFD 하나 — 트레일이 ASCII면 그 바이트는 다시 ASCII로 읽는다(쉼표·따옴표를 먹지 않게).
export function makeCp949Decoder() {
  const t = cp949Table();
  const u16 = new TextDecoder('utf-16le');
  let carry = -1;
  return function decode(chunk, last = false) {
    const out = new Uint16Array(chunk.length + 2);
    let o = 0, i = 0;
    if (carry >= 0) {
      if (chunk.length) { i = pair(carry, chunk[0]); } else if (last) { out[o++] = 0xFFFD; }
      carry = -1;
    }
    function pair(l, r) {
      const c = t[(l << 8) | r];
      if (c !== 0xFFFD) { out[o++] = c; return 1; }
      out[o++] = 0xFFFD;
      return r < 0x80 ? 0 : 1;      // ASCII 트레일은 다시 읽는다
    }
    const n = chunk.length;
    while (i < n) {
      const b = chunk[i];
      if (b < 0x80) { out[o++] = b; i++; continue; }
      if (b === 0x80 || b === 0xFF) { out[o++] = 0xFFFD; i++; continue; }
      if (i + 1 >= n) { if (last) out[o++] = 0xFFFD; else carry = b; i++; break; }
      i += 1 + pair(b, chunk[i + 1]);
    }
    return u16.decode(out.subarray(0, o));
  };
}

// ── CSV(RFC 4180) 흘려 읽기 ─────────────────────────────────────────────────────
// 따옴표 칸 안의 쉼표·줄바꿈·"" 처리. 행이 끝날 때마다 onRow(필드 배열).
export class CsvParser {
  constructor(onRow) { this.onRow = onRow; this.row = []; this.field = ''; this.st = 0; } // 0 칸 시작, 1 보통 칸, 2 따옴표 칸, 3 따옴표 칸에서 " 본 직후
  push(s) {
    let i = 0, st = this.st; const n = s.length;
    while (i < n) {
      if (st === 2) {
        const j = s.indexOf('"', i);
        if (j < 0) { this.field += s.slice(i); i = n; break; }
        this.field += s.slice(i, j); i = j + 1; st = 3; continue;
      }
      const c = s.charCodeAt(i);
      if (st === 3) { if (c === 34) { this.field += '"'; i++; st = 2; continue; } st = 1; }
      else if (st === 0) { if (c === 34) { st = 2; i++; continue; } st = 1; }
      let j = i;
      while (j < n) { const d = s.charCodeAt(j); if (d === 44 || d === 10 || d === 13) break; j++; }
      if (j > i) this.field += s.slice(i, j);
      i = j;
      if (j >= n) break;
      const d = s.charCodeAt(j); i++;
      if (d === 44) { this.row.push(this.field); this.field = ''; st = 0; }
      else if (d === 10) { this.row.push(this.field); this.field = ''; this.flush(); st = 0; }
      // \r 은 버린다(CRLF)
    }
    this.st = st;
  }
  flush() { const r = this.row; this.row = []; if (r.length === 1 && r[0] === '') return; this.onRow(r); }
  end() { if (this.st !== 0 || this.field !== '' || this.row.length) { this.row.push(this.field); this.field = ''; this.flush(); } this.st = 0; }
}

// ── 지역 해석(zipmap 키에 맞추기) ───────────────────────────────────────────────
// 주소에 적힌 예전·다른 시도 이름 → zipmap 이름. zipmap에 원래 이름이 있으면 그것을 먼저 쓴다.
const SIDO_ALIAS = {
  '서울': '서울특별시', '서울시': '서울특별시', '부산': '부산광역시', '부산시': '부산광역시', '대구': '대구광역시', '대구시': '대구광역시',
  '인천': '인천광역시', '인천시': '인천광역시', '대전': '대전광역시', '대전시': '대전광역시', '울산': '울산광역시', '울산시': '울산광역시',
  '세종': '세종특별자치시', '세종시': '세종특별자치시', '경기': '경기도',
  '강원도': '강원특별자치도', '강원': '강원특별자치도', '충북': '충청북도', '충남': '충청남도',
  '전라북도': '전북특별자치도', '전북': '전북특별자치도',
  '광주광역시': '전남광주통합특별시', '광주': '전남광주통합특별시', '전라남도': '전남광주통합특별시', '전남': '전남광주통합특별시',
  '경북': '경상북도', '경남': '경상남도', '제주도': '제주특별자치도', '제주': '제주특별자치도',
};
const DONG_RE = /^[가-힣0-9.·]+[동가리읍면]$/;

export function loadZipmap(dir) {
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  const sido = new Map();               // 시도 → { slug, keys:[...], keySet, num:Map(key→번호), zip:Map(zip→Set(key)), dong:Map(dong→Set(key)) }
  const zipAll = new Map();             // zip → Set("시도|키")
  const keyAll = new Map();             // 키 → Set(시도)
  for (const s of index.sido) {
    const m = JSON.parse(readFileSync(join(dir, s.slug + '.json'), 'utf8'));
    const e = { slug: s.slug, keys: s.sigungu, keySet: new Set(s.sigungu), num: new Map(), zip: new Map(), dong: new Map() };
    s.sigungu.forEach((k, i) => e.num.set(k, String(i).padStart(2, '0')));
    for (const [k, dongs] of Object.entries(m)) {
      for (const [d, zips] of Object.entries(dongs)) {
        if (!e.dong.has(d)) e.dong.set(d, new Set()); e.dong.get(d).add(k);
        for (const z of zips) {
          if (!e.zip.has(z)) e.zip.set(z, new Set()); e.zip.get(z).add(k);
          if (!zipAll.has(z)) zipAll.set(z, new Set()); zipAll.get(z).add(s.name + '|' + k);
        }
      }
      if (!keyAll.has(k)) keyAll.set(k, new Set()); keyAll.get(k).add(s.name);
    }
    sido.set(s.name, e);
  }
  return { updatedAt: index.updatedAt, sido, zipAll, keyAll };
}

// 주소 안의 동 이름 후보: 지번주소의 시군구 뒤 토큰들 + 도로명주소 괄호 안 첫 이름
function dongCands(road, jibun) {
  const out = [];
  for (const tok of String(jibun || '').split(/\s+/).slice(1, 6)) if (DONG_RE.test(tok) && !/[시도군구]$/.test(tok)) out.push(tok);
  const p = String(road || '').match(/\(([^)]*)\)\s*$/);
  if (p) for (const tok of p[1].split(/[,\s]+/)) if (DONG_RE.test(tok)) out.push(tok);
  return out;
}

// 후보 키 집합 안에서 우편번호 → 동 이름으로 하나를 고른다. 하나로 안 갈리면 ''.
function pickIn(e, cands, zip, dongs) {
  if (zip && e.zip.has(zip)) { const hit = [...e.zip.get(zip)].filter(k => cands.has(k)); if (hit.length === 1) return [hit[0], 'zip']; }
  for (const d of dongs) {
    for (const dd of [d, d.replace(/\d+(?=동$)/, '')]) {
      const s = e.dong.get(dd); if (!s) continue;
      const hit = [...s].filter(k => cands.has(k)); if (hit.length === 1) return [hit[0], 'dong'];
    }
  }
  return ['', ''];
}

// → { sido, key, how } | { fail:'사유', head:'주소 앞머리' }
export function resolveRegion(zm, addr, zip, road, jibun) {
  const t = String(addr || '').trim().split(/\s+/);
  const head = t.slice(0, 2).join(' ');
  let sidoName = zm.sido.has(t[0]) ? t[0] : (SIDO_ALIAS[t[0]] && zm.sido.has(SIDO_ALIAS[t[0]]) ? SIDO_ALIAS[t[0]] : '');
  const dongs = dongCands(road, jibun);
  if (sidoName) {
    const e = zm.sido.get(sidoName);
    // 세종처럼 시군구가 없는 곳: zipmap 키가 시도 이름 하나
    if (e.keys.length === 1 && e.keys[0] === sidoName) return { sido: sidoName, key: sidoName, how: 'single' };
    const t1 = t[1] || '', t2 = t[2] || '';
    if (t2 && e.keySet.has(t1 + ' ' + t2)) return { sido: sidoName, key: t1 + ' ' + t2, how: 'exact' };
    const subs = e.keys.filter(k => k.startsWith(t1 + ' '));
    if (subs.length) {
      // "화성시 …"처럼 일반구가 빠진 주소 → 그 시의 일반구 중에서 우편번호·동으로
      const [k, how] = pickIn(e, new Set(subs), zip, dongs);
      if (k) return { sido: sidoName, key: k, how: 'city-' + how };
      if (e.keySet.has(t1)) return { sido: sidoName, key: t1, how: 'city-bare' };
      return { fail: '일반구를 정하지 못함', head };
    }
    if (e.keySet.has(t1)) return { sido: sidoName, key: t1, how: 'exact' };
    // 시군구 이름이 zipmap에 없음(인천 중구→제물포구·영종구 등) → 그 시도 안에서 우편번호·동으로
    const [k, how] = pickIn(e, e.keySet, zip, dongs);
    if (k) return { sido: sidoName, key: k, how: 'renamed-' + how };
  }
  // 시도가 바뀐 곳(경북 군위군 → 대구 군위군) 또는 시도 이름이 낯선 주소: 전국 우편번호 → 전국에서 하나뿐인 시군구 이름
  if (zip && zm.zipAll.has(zip) && zm.zipAll.get(zip).size === 1) {
    const [s, k] = [...zm.zipAll.get(zip)][0].split('|');
    return { sido: s, key: k, how: 'zip-national' };
  }
  for (const cand of [t[1] + ' ' + (t[2] || ''), t[1]]) {
    const ss = zm.keyAll.get(cand);
    if (ss && ss.size === 1) return { sido: [...ss][0], key: cand, how: 'name-national' };
  }
  return { fail: sidoName ? '시군구를 정하지 못함' : '시도 이름 모름', head };
}

// ── 업종(원자료 세 가지) ────────────────────────────────────────────────────────
// slug = file.localdata.go.kr 주소의 자리, mid = 관리번호 가운데 번호, min = 전국 파일의 영업 가게 최소 건수(잘린 파일 거르기).
// min은 2026-12-12 전국 파일 실측(일반 671,667 · 휴게 198,496 · 제과점 20,413)의 약 69~76%.
export const KINDS = {
  general: { slug: 'general_restaurants', label: '일반음식점', mid: '101', min: 500000 },
  cafe:    { slug: 'rest_cafes',          label: '휴게음식점', mid: '104', min: 150000 },
  bakery:  { slug: 'bakeries',            label: '제과점영업', mid: '121', min: 14000 },
};
export const KIND_ORDER = ['general', 'cafe', 'bakery'];
export function defaultMinKind(kinds = KIND_ORDER) { const o = {}; for (const k of kinds) o[k] = KINDS[k].min; return o; }
// 관리번호의 업종 번호가 이 비율보다 적게 맞으면 "다른 업종 파일을 받았다"로 보고 실패(주소가 바뀌어 엉뚱한 파일이 오는 경우)
const MID_MATCH_MIN = 0.9;
const ID_SHAPE = /^\d{7}-(\d{3})-/;

// ── 만들기 ──────────────────────────────────────────────────────────────────────
const NEED = ['관리번호', '영업상태코드', '사업장명', '도로명주소', '지번주소', '도로명우편번호'];
const clean = s => String(s || '').replace(/�/g, '').replace(/\s+/g, ' ').trim();

// inputs: [ "<경로>" | { path, kind? } ] — kind는 KINDS의 키. 예전 쓰임 input:"<경로>"(업종 모름)도 그대로 받는다.
// minKind: { <kind>: N } — 그 업종에서 실은 가게가 N보다 적으면 실패. minTotal: 합친 수의 최소.
// 어느 입력 하나라도 없거나·머리줄이 틀리거나·업종 번호가 안 맞거나·최소 건수에 못 미치면 아무것도 쓰지 않고 throw(예전 색인 그대로).
export async function buildIndex({ input, inputs, outDir, zipmapDir, built, minTotal = 0, minKind = {}, log = console.log }) {
  const t0 = Date.now();
  const list = (inputs && inputs.length ? inputs : [input]).map(x => (typeof x === 'string' || !x) ? { path: x, kind: '' } : { path: x.path, kind: x.kind || '' });
  const kindsSeen = new Set();
  for (const it of list) {
    if (!it.path) throw new Error('입력 파일이 없음');
    if (it.kind) {
      if (!KINDS[it.kind]) throw new Error('모르는 업종: ' + it.kind + ' (' + KIND_ORDER.join('·') + ')');
      if (kindsSeen.has(it.kind)) throw new Error('같은 업종 입력이 둘: ' + it.kind);
      kindsSeen.add(it.kind);
    }
    if (!existsSync(it.path)) throw new Error('입력 파일이 없음: ' + it.path + (it.kind ? ` (${KINDS[it.kind].label})` : ''));
  }
  for (const k of Object.keys(minKind)) if (!KINDS[k]) throw new Error('모르는 업종(최소 건수): ' + k);
  const zm = loadZipmap(zipmapDir);
  const st = { rows: 0, active: 0, kept: 0, closedByCode: {}, drop: { cols: 0, noId: 0, dup: 0, noName: 0, noAddr: 0, region: 0 }, fffdRows: 0, how: {}, unmatched: {}, perInput: [] };
  const buckets = new Map();   // "시도|키" → [JSON 문자열] (원본 조각을 붙잡지 않게 문자열로 보관)
  const seen = new Set();
  let col = null, hdrLen = 0, cur = null;
  const onRow = f => {
    if (!col) {
      f[0] = f[0].replace(/^﻿/, '');
      col = {}; f.forEach((h, i) => { col[h.trim()] = i; }); hdrLen = f.length;
      const miss = NEED.filter(h => !(h in col));
      if (miss.length) throw new Error('머리줄에 필요한 열이 없음: ' + miss.join(', ') + (cur.kind ? ` [${KINDS[cur.kind].label}]` : '') + ' (머리줄: ' + f.slice(0, 8).join(',') + '…)');
      return;
    }
    st.rows++; cur.rows++;
    if (f.length !== hdrLen) { st.drop.cols++; return; }
    const code = f[col['영업상태코드']].trim();
    if (code !== '01') { st.closedByCode[code] = (st.closedByCode[code] || 0) + 1; return; }
    st.active++; cur.active++;
    const id = clean(f[col['관리번호']]);
    if (!id) { st.drop.noId++; return; }
    const m = ID_SHAPE.exec(id);
    if (m) { cur.idShaped++; if (cur.kind && m[1] === KINDS[cur.kind].mid) cur.midMatch++; (cur.mids[m[1]] = (cur.mids[m[1]] || 0) + 1); }
    if (seen.has(id)) { st.drop.dup++; cur.dup++; return; }
    const rawName = f[col['사업장명']], rawRoad = f[col['도로명주소']], rawJibun = f[col['지번주소']];
    if ((rawName + rawRoad + rawJibun).includes('�')) st.fffdRows++;
    const name = clean(rawName), road = clean(rawRoad), jibun = clean(rawJibun);
    if (!name) { st.drop.noName++; return; }
    if (!road && !jibun) { st.drop.noAddr++; return; }
    const zr = f[col['도로명우편번호']].trim(); const zip = /^\d{5}$/.test(zr) ? zr : '';
    let r = resolveRegion(zm, road || jibun, zip, road, jibun);
    if (r.fail && road && jibun) { const r2 = resolveRegion(zm, jibun, zip, road, jibun); if (!r2.fail) r = r2; }
    if (r.fail) {
      st.drop.region++;
      const k = r.fail + ' · ' + r.head; st.unmatched[k] = (st.unmatched[k] || 0) + 1;
      return;
    }
    st.how[r.how] = (st.how[r.how] || 0) + 1;
    seen.add(Buffer.from(id).toString());          // 새 문자열(원본 조각을 붙잡지 않게)
    const bk = r.sido + '|' + r.key;
    let b = buckets.get(bk); if (!b) { b = []; buckets.set(bk, b); }
    b.push(JSON.stringify([id, name, road, jibun, zip]));
    st.kept++; cur.kept++;
  };

  // 입력마다 따로 읽는다(머리줄도 파일마다). 같은 관리번호는 먼저 읽은 파일의 것을 남긴다(업종끼리는 번호가 겹치지 않는다).
  let bytes = 0;
  for (const it of list) {
    cur = { path: it.path, kind: it.kind, label: it.kind ? KINDS[it.kind].label : '', bytes: 0, rows: 0, active: 0, kept: 0, dup: 0, idShaped: 0, midMatch: 0, mids: {} };
    st.perInput.push(cur);
    col = null; hdrLen = 0;
    const parser = new CsvParser(onRow);
    const decode = makeCp949Decoder();
    for await (const chunk of createReadStream(it.path, { highWaterMark: 1 << 20 })) {
      bytes += chunk.length; cur.bytes += chunk.length;
      parser.push(decode(chunk));
    }
    parser.push(decode(new Uint8Array(0), true));
    parser.end();
    const tag = it.kind ? `${KINDS[it.kind].label}(${it.kind})` : it.path;
    if (!col) throw new Error('빈 파일이거나 머리줄이 없음: ' + tag);
    if (it.kind) {
      const want = KINDS[it.kind].mid;
      if (!cur.idShaped || cur.midMatch / cur.idShaped < MID_MATCH_MIN)
        throw new Error(`${tag}: 관리번호 업종 번호 ${want}이(가) ${cur.midMatch}/${cur.idShaped}건뿐 — 다른 업종 파일을 받은 듯(번호별 ${JSON.stringify(cur.mids)})`);
    }
  }
  const tParse = Date.now();
  // 업종별 최소 건수 — 한 업종 파일만 잘려도 합계는 넘을 수 있으므로 업종마다 따로 본다
  const kinds = {};
  for (const p of st.perInput) if (p.kind) kinds[p.kind] = p.kept;
  for (const [k, n] of Object.entries(minKind)) {
    if (!(n > 0)) continue;
    const got = kinds[k] || 0;
    if (got < n) throw new Error(`${KINDS[k].label}(${k}) 영업 가게 ${got}건 — 기대 최소 ${n}건보다 적음(그 업종 자료가 잘렸거나 빠진 듯 — 색인을 만들지 않는다)`);
  }
  if (st.kept < minTotal) throw new Error(`영업 가게 ${st.kept}건 — 기대 최소 ${minTotal}건보다 적음(자료가 잘렸거나 형식이 바뀐 듯)`);

  // 임시 폴더에 다 쓴 뒤 바꿔 끼운다
  const tmp = outDir + '.tmp-' + process.pid;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const coll = new Intl.Collator('ko');
  const meta = { v: 1, built, total: st.kept, regions: {} };
  const allKinded = st.perInput.every(p => p.kind);
  const files = [];
  try {
    for (const sidoName of [...zm.sido.keys()].sort((a, b) => coll.compare(a, b))) {
      const e = zm.sido.get(sidoName);
      for (const key of e.keys) {
        const b = buckets.get(sidoName + '|' + key);
        if (!b || !b.length) continue;
        const rows = b.map(s => JSON.parse(s)).sort((x, y) => coll.compare(x[1], y[1]) || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
        const rel = e.slug + '/' + e.num.get(key) + '.json';
        mkdirSync(join(tmp, e.slug), { recursive: true });
        const body = JSON.stringify({ v: 1, rows });
        writeFileSync(join(tmp, rel), body);
        (meta.regions[sidoName] ||= {})[key] = { f: rel, n: rows.length };
        files.push({ rel, sido: sidoName, key, n: rows.length, bytes: Buffer.byteLength(body) });
      }
    }
    if (allKinded) { meta.kinds = {}; for (const k of KIND_ORDER) if (k in kinds) meta.kinds[k] = kinds[k]; }   // 추가 필드(읽는 쪽은 쓰지 않음)
    writeFileSync(join(tmp, 'meta.json'), JSON.stringify(meta));
  } catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
  rmSync(outDir, { recursive: true, force: true });
  renameSync(tmp, outDir);

  const emptyKeys = [];
  for (const [sidoName, e] of zm.sido) for (const key of e.keys) if (!buckets.has(sidoName + '|' + key)) emptyKeys.push(sidoName + ' ' + key);
  const report = { input: list.length === 1 ? list[0].path : list.map(p => p.path), bytes, zipmapUpdatedAt: zm.updatedAt, built, kinds: allKinded ? meta.kinds : null, ...st, files: files.length,
    totalBytes: files.reduce((a, f) => a + f.bytes, 0), biggest: [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 5),
    over3MB: files.filter(f => f.bytes > 3 * 1024 * 1024).map(f => f.rel), emptyKeys,
    ms: { parse: tParse - t0, write: Date.now() - tParse }, rssMB: Math.round(process.memoryUsage().rss / 1048576) };
  log(`✅ 색인 — 행 ${st.rows.toLocaleString()} · 영업 ${st.active.toLocaleString()} · 실은 가게 ${st.kept.toLocaleString()} · 파일 ${files.length} · ${(report.totalBytes / 1048576).toFixed(1)}MB → ${outDir}`);
  if (st.perInput.length > 1 || allKinded) log('   업종별: ' + st.perInput.map(p => `${p.label || p.path} 영업 ${p.active.toLocaleString()} → 실음 ${p.kept.toLocaleString()}`).join(' · '));
  log(`   버린 영업 행: ${JSON.stringify(st.drop)} · 풀 수 없는 글자가 든 행 ${st.fffdRows}`);
  if (Object.keys(st.unmatched).length) log('   ⚠️ 지역을 못 맞춘 주소: ' + JSON.stringify(st.unmatched));
  if (report.over3MB.length) log('   ⚠️ 3MB 넘는 파일: ' + report.over3MB.join(', '));
  return report;
}

// ── 내려받기 ────────────────────────────────────────────────────────────────────
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// 검사(storeidx.test.mjs)만 이 기기 안의 가짜 서버로 바꿔 끼운다 — 127.0.0.1 주소일 때만 받는다.
const FILE_BASE = /^http:\/\/127\.0\.0\.1:\d+\/file\/$/.test(process.env.STOREIDX_FILE_BASE || '') ? process.env.STOREIDX_FILE_BASE : 'https://file.localdata.go.kr/file/';
export function downloadUrl(kind = 'general', orgCode = '') {
  if (!KINDS[kind]) throw new Error('모르는 업종: ' + kind);
  return FILE_BASE + 'download/' + KINDS[kind].slug + '/info' + (orgCode ? '?orgCode=' + encodeURIComponent(orgCode) : '');
}
export async function download(dest, { kind = 'general', orgCode = '', log = console.log, fetchImpl = fetch } = {}) {
  if (!KINDS[kind]) throw new Error('모르는 업종: ' + kind);
  const label = KINDS[kind].label;
  const h = { 'User-Agent': UA, Referer: FILE_BASE + KINDS[kind].slug + '/info', Accept: 'text/csv,*/*' };
  const v = await fetchImpl(FILE_BASE + 'validate/download-count', { headers: h, signal: AbortSignal.timeout(30000) });
  if (v.status === 429) throw new Error(`내려받기 한도(429) — ${label}: ` + (await v.text()).slice(0, 200));
  if (!v.ok) throw new Error(`내려받기 확인 실패 HTTP ${v.status} — ${label}`);
  const url = downloadUrl(kind, orgCode);
  const res = await fetchImpl(url, { headers: h, redirect: 'manual', signal: AbortSignal.timeout(30 * 60 * 1000) });
  const ct = res.headers.get('content-type') || '';
  if (res.status !== 200 || !/csv/i.test(ct)) throw new Error(`내려받기 실패(${label}) HTTP ${res.status} (${ct}) ${res.headers.get('location') || ''}`);
  mkdirSync(dirname(dest), { recursive: true });
  const t0 = Date.now();
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  const size = statSync(dest).size;
  const len = +res.headers.get('content-length') || 0;
  if (len && size !== len) throw new Error(`내려받은 크기 ${size} ≠ Content-Length ${len} (${label})`);
  log(`⬇️  ${label} ${url} → ${dest} (${(size / 1048576).toFixed(1)}MB, ${((Date.now() - t0) / 1000).toFixed(1)}초)`);
  return dest;
}

// 여러 업종을 차례로 받는다(동시에 받지 않는다 — 같은 IP의 내려받기 한도). 사이에 gapMs만큼 쉰다.
// 하나라도 실패하면 throw — 받은 파일은 dests 그대로(지우는 것은 부른 쪽 몫). 돌려주는 값은 buildIndex의 inputs 모양.
export async function downloadAll(dests, { kinds = KIND_ORDER, orgCode = '', gapMs = 5000, log = console.log, fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const out = [];
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    if (i && gapMs > 0) await sleep(gapMs);
    await download(dests[kind], { kind, orgCode, log, fetchImpl });
    out.push({ path: dests[kind], kind });
  }
  return out;
}

// ── 라이브 색인 그대로 가져오기(배포 때 만들기가 실패하면) ─────────────────────
// base 예: https://app.bapjangbu.com/storeidx/ — meta.json과 그 안의 파일을 전부 받아 모양을 확인한 뒤에만 바꿔 끼운다.
const REL_RE = /^[a-z-]+\/\d{2}\.json$/;
export async function mirrorLive(base, outDir, { log = console.log, fetchImpl = fetch } = {}) {
  if (!base.endsWith('/')) base += '/';
  const get = async (rel) => {
    for (let a = 1; ; a++) {
      try {
        const r = await fetchImpl(base + rel, { signal: AbortSignal.timeout(60000) });
        if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.final = r.status === 404; throw e; }   // 404 = 라이브에 없음 → 다시 묻지 않는다
        return await r.text();
      } catch (e) { if (e.final || a >= 3) throw new Error(`${base + rel}: ${e.message}`); await new Promise(s => setTimeout(s, 2000 * a)); }
    }
  };
  const metaText = await get('meta.json');
  const meta = JSON.parse(metaText);
  if (meta.v !== 1 || !meta.regions || typeof meta.total !== 'number') throw new Error('라이브 meta.json 모양이 다름(v1 아님)');
  const list = [];
  for (const ks of Object.values(meta.regions)) for (const ent of Object.values(ks)) {
    if (!REL_RE.test(ent.f)) throw new Error('라이브 meta.json에 이상한 파일 경로: ' + ent.f);
    list.push(ent);
  }
  const tmp = outDir + '.tmp-' + process.pid;
  rmSync(tmp, { recursive: true, force: true });
  try {
    let next = 0, sum = 0;
    const worker = async () => {
      while (next < list.length) {
        const ent = list[next++];
        const body = await get(ent.f);
        const j = JSON.parse(body);
        if (j.v !== 1 || !Array.isArray(j.rows) || j.rows.length !== ent.n) throw new Error(`라이브 ${ent.f} 모양·건수가 meta와 다름`);
        sum += ent.n;
        mkdirSync(join(tmp, dirname(ent.f)), { recursive: true });
        writeFileSync(join(tmp, ent.f), body);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    if (sum !== meta.total) throw new Error(`라이브 색인 건수 합 ${sum} ≠ total ${meta.total}`);
    writeFileSync(join(tmp, 'meta.json'), metaText);
  } catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
  rmSync(outDir, { recursive: true, force: true });
  renameSync(tmp, outDir);
  log(`↩️  라이브 색인을 그대로 가져옴 — ${meta.built} 기준 · 가게 ${meta.total.toLocaleString()} · 파일 ${list.length} → ${outDir}`);
  return meta;
}

// ── 명령줄 ──────────────────────────────────────────────────────────────────────
function kstToday() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
// 입력 하나: "<경로>" 또는 "<업종>=<경로>"(업종 = general·cafe·bakery)
function parseInputSpec(a) {
  const m = /^([a-z]+)=(.+)$/.exec(a);
  if (m && KINDS[m[1]]) return { path: resolve(m[2]), kind: m[1] };
  return { path: resolve(a), kind: '' };
}
// "default" 또는 "general=500000,cafe=150000" → { general:500000, … }
function parseMinKind(s, into) {
  for (const part of String(s).split(',').map(x => x.trim()).filter(Boolean)) {
    if (part === 'default') { Object.assign(into, defaultMinKind()); continue; }
    const m = /^([a-z]+)=(\d+)$/.exec(part);
    if (!m || !KINDS[m[1]]) throw new Error('--min-kind 는 default 또는 general=N,cafe=N,bakery=N: ' + part);
    into[m[1]] = +m[2];
  }
  return into;
}
async function main(argv) {
  const opt = { out: join(ROOT, 'storeidx'), zipmap: join(ROOT, 'zipmap'), built: kstToday(), minTotal: 0, minKind: null, report: '', keep: '', download: false, kinds: KIND_ORDER, orgCode: '', inputs: [], mirror: '', gap: 5 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--download') opt.download = true;
    else if (a === '--out') opt.out = resolve(argv[++i]);
    else if (a === '--zipmap') opt.zipmap = resolve(argv[++i]);
    else if (a === '--built') opt.built = argv[++i];
    else if (a === '--min-total') opt.minTotal = +argv[++i];
    else if (a === '--min-kind') opt.minKind = parseMinKind(argv[++i], opt.minKind || {});
    else if (a === '--kinds') { opt.kinds = String(argv[++i]).split(',').map(x => x.trim()).filter(Boolean); for (const k of opt.kinds) if (!KINDS[k]) throw new Error('--kinds 에 모르는 업종: ' + k); }
    else if (a === '--gap') opt.gap = +argv[++i];
    else if (a === '--report') opt.report = resolve(argv[++i]);
    else if (a === '--keep') opt.keep = resolve(argv[++i]);
    else if (a === '--org-code') opt.orgCode = argv[++i];
    else if (a === '--mirror') opt.mirror = argv[++i];
    else if (a === '--input') opt.inputs.push(parseInputSpec(argv[++i]));
    else if (!a.startsWith('--')) opt.inputs.push(parseInputSpec(a));
    else throw new Error('모르는 인자: ' + a);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opt.built)) throw new Error('--built 는 YYYY-MM-DD');
  if (!(opt.gap >= 0)) throw new Error('--gap 은 0 이상의 초');
  if (opt.mirror) { await mirrorLive(opt.mirror, opt.out); return; }
  const tempFiles = [];
  try {
    if (opt.download) {
      if (opt.inputs.length) throw new Error('--download 와 입력 파일을 함께 쓸 수 없음');
      if (new Set(opt.kinds).size !== opt.kinds.length || !opt.kinds.length) throw new Error('--kinds 가 비었거나 겹침');
      const dests = {};
      for (const k of opt.kinds) {
        if (opt.keep) dests[k] = opt.kinds.length === 1 ? opt.keep : join(opt.keep, KINDS[k].slug + '.csv');   // 업종 하나면 예전처럼 파일 경로
        else { dests[k] = join(tmpdir(), `storeidx-src-${process.pid}-${KINDS[k].slug}.csv`); tempFiles.push(dests[k]); }
      }
      opt.inputs = await downloadAll(dests, { kinds: opt.kinds, orgCode: opt.orgCode, gapMs: opt.gap * 1000 });
      // 전국 파일이면 업종별 최소 건수를 따로 적지 않아도 건다(--min-kind 로 덮어쓸 수 있다). 한 구만 받을 때(--org-code)는 걸지 않는다.
      if (!opt.orgCode) opt.minKind = { ...defaultMinKind(opt.kinds), ...(opt.minKind || {}) };
    }
    const missing = opt.inputs.filter(it => !existsSync(it.path));
    if (!opt.inputs.length || missing.length) {
      if (missing.length) console.error('입력 파일이 없음: ' + missing.map(it => (it.kind ? it.kind + '=' : '') + it.path).join(', '));
      console.error('사용법: node harness/build-storeidx.mjs <CSV> [general=<CSV> cafe=<CSV> bakery=<CSV>] [--out 폴더] [--min-total N] [--min-kind default] [--report 파일]\n       node harness/build-storeidx.mjs --download [--kinds general,cafe,bakery] [--keep 파일|폴더] [--org-code 3040000] [--gap 초] …\n       node harness/build-storeidx.mjs --mirror <라이브 storeidx 주소> [--out 폴더]');
      process.exit(2);
    }
    const rep = await buildIndex({ inputs: opt.inputs, outDir: opt.out, zipmapDir: opt.zipmap, built: opt.built, minTotal: opt.minTotal, minKind: opt.minKind || {} });
    if (opt.report) writeFileSync(opt.report, JSON.stringify(rep, null, 2));
  } finally {
    for (const f of tempFiles) rmSync(f, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(e => { console.error('❌ ' + (e && e.message || e)); process.exit(1); });
}
