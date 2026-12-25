#!/usr/bin/env node
// 홈페이지의 "기계용 요약"을 화면 글에서 파생해 만든다 (2026-12-23).
//   · homepage/index.html · help.html 머리의 구조화 정보(JSON-LD) — 검색 엔진·인공지능 검색이 읽는다
//   · homepage/llms.txt — 인공지능이 한 번에 읽는 글 요약
// 질문·답은 손으로 다시 적지 않고 화면의 <details><summary> 글에서 뽑는다(화면과 어긋나지 않게).
// 홈페이지의 질문·소개 문장을 고치면 다시 돌리고 홈페이지를 올린다.
//
//   node harness/make-home-seo.mjs          # 파일을 고친다
//   node harness/make-home-seo.mjs --check  # 고칠 것이 남았으면 exit 1 (파일은 건드리지 않음)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOME = join(ROOT, 'homepage');
const CHECK = process.argv.includes('--check');
const START = '<!-- seo:start — harness/make-home-seo.mjs가 만든다. 손으로 고치지 말 것 -->';
const END = '<!-- seo:end -->';

const SITE = 'https://bapjangbu.com/';
const URLS = {
  app: 'https://app.bapjangbu.com/',
  agency: 'https://agency.bapjangbu.com',
  personal: 'https://staff.bapjangbu.com/',
  help: 'https://bapjangbu.com/help',
  manualOwner: 'https://app.bapjangbu.com/docs/manual-restaurant.html',
  manualAgency: 'https://app.bapjangbu.com/docs/manual-agency.html',
  manualStaff: 'https://app.bapjangbu.com/docs/manual-staff.html',
  terms: 'https://app.bapjangbu.com/docs/terms.html',
  privacy: 'https://app.bapjangbu.com/docs/privacy.html',
  blog: 'https://blog.naver.com/hi_bapjangbu',   // 운영자가 쓰는 네이버 블로그 — 홈페이지 바닥글 링크와 같은 주소여야 한다
};
const OPERATOR = '밥장부 운영자';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', rarr: '→', larr: '←', hellip: '…', mdash: '—', ndash: '–' };
function text(html) {
  return html.replace(/<br\s*\/?>/gi, ' ').replace(/<\/p>\s*<p[^>]*>/gi, ' ').replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => (n in ENT ? ENT[n] : m)).replace(/\s+/g, ' ').trim();
}
function faqOf(html) {
  const out = [];
  for (const m of html.matchAll(/<details[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)) {
    const q = text(m[1]), a = text(m[2]);
    if (q && a) out.push({ q, a });
  }
  return out;
}
function meta(html, name) {
  const m = html.match(new RegExp('<meta name="' + name + '" content="([^"]*)"'));
  return m ? text(m[1]) : '';
}
const faqLd = (faq, url) => ({
  '@type': 'FAQPage', '@id': url + '#faq', inLanguage: 'ko',
  mainEntity: faq.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});
function block(obj) {
  const json = JSON.stringify(obj, null, 1).replace(/<\//g, '<\\/');
  return START + '\n<script type="application/ld+json">\n' + json + '\n</script>\n' + END;
}
function inject(html, blk) {
  const a = html.indexOf(START), b = html.indexOf(END);
  if (a >= 0 && b > a) return html.slice(0, a) + blk + html.slice(b + END.length);
  const h = html.indexOf('</head>');
  if (h < 0) throw new Error('</head> 없음');
  return html.slice(0, h) + blk + '\n' + html.slice(h);
}

const indexPath = join(HOME, 'index.html'), helpPath = join(HOME, 'help.html'), llmsPath = join(HOME, 'llms.txt');
const indexHtml = readFileSync(indexPath, 'utf8'), helpHtml = readFileSync(helpPath, 'utf8');
const strip = (h) => { const a = h.indexOf(START), b = h.indexOf(END); return a >= 0 && b > a ? h.slice(0, a) + h.slice(b + END.length) : h; };
const indexFaq = faqOf(strip(indexHtml)), helpFaq = faqOf(strip(helpHtml));
const desc = meta(indexHtml, 'description');
// 첫 화면의 '어떤 가게에 맞나요' 두 목록과 정의 한 단락도 화면 글에서 뽑는다(손으로 다시 적지 않는다).
const listOf = (html, id) => { const m = html.match(new RegExp('<ul[^>]*id="' + id + '"[^>]*>([\\s\\S]*?)</ul>')); return m ? [...m[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => text(x[1])) : []; };
const fitYes = listOf(indexHtml, 'fit-yes'), fitNo = listOf(indexHtml, 'fit-no');
const whatM = indexHtml.match(/<p class="what">([\s\S]*?)<\/p>/), what = whatM ? text(whatM[1]) : '';
if (!what || fitYes.length < 2 || fitNo.length < 2) throw new Error("첫 화면에서 '밥장부는 무엇인가요'·'어떤 가게에 맞나요'를 읽지 못했다");
// 첫 화면의 질문(아직 모르는 사람의 질문)을 앞에, 도움말의 질문을 뒤에 — 같은 질문은 도움말 것 하나만.
const helpQs = new Set(helpFaq.map((x) => x.q));
const allFaq = [...indexFaq.filter((x) => !helpQs.has(x.q)), ...helpFaq];
if (!desc || indexFaq.length < 1 || helpFaq.length < 5) throw new Error('홈페이지에서 소개 글·질문을 읽지 못했다');

const FEATURES = [
  '받은 선금과 식사 내역을 가게 태블릿·스마트폰에 기록',
  '손님이 가게 태블릿에서 이름을 찾아 금액과 서명을 넣는 손님 셀프 조회',
  '잔액 증표 보여 주기',
  '백업 파일 만들기와 백업 파일로 되찾기',
  '인터넷이 없어도 장부 사용(장부는 가게 기기에 저장)',
  '공공기관 담당자가 보낸 암호화된 직원 명단 받기(선택 기능)',
];
const indexLd = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebSite', '@id': SITE + '#site', url: SITE, name: '밥장부', alternateName: '선입금대장', inLanguage: 'ko', sameAs: [URLS.blog],
      publisher: { '@type': 'Organization', name: OPERATOR } },
    { '@type': 'SoftwareApplication', '@id': SITE + '#app', name: '밥장부', alternateName: '선입금대장',
      description: desc, url: SITE, installUrl: URLS.app, inLanguage: 'ko', sameAs: [URLS.blog],
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Android, iOS, Windows, macOS (웹 브라우저에서 열어 홈 화면에 추가)',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'KRW' },
      featureList: FEATURES,
      audience: { '@type': 'Audience', audienceType: '음식점 사장님, 공공기관 담당자(서무), 선금으로 식사하는 손님·직원' },
      publisher: { '@type': 'Organization', name: OPERATOR },
      termsOfService: URLS.terms },
    faqLd(indexFaq, SITE),
  ],
};
const helpLd = { '@context': 'https://schema.org', ...faqLd(helpFaq, URLS.help) };

const llms = [
  '# 밥장부',
  '',
  '> ' + desc,
  '',
  '이 파일은 인공지능·검색 도구가 밥장부를 정확히 소개할 수 있게 홈페이지 글을 간추린 것입니다. 자세한 내용은 아래 주소의 원문이 기준입니다.',
  '',
  '## 한눈에',
  '',
  '- 한 문장으로: ' + what,
  '- 무엇인가: 식당이 미리 받은 식대(선금·선결제)와 그 돈으로 먹은 식사 내역을 종이 장부 대신 가게 태블릿·스마트폰에 적는 장부 앱입니다. 다른 이름은 "선입금대장"입니다.',
  '- 결제앱이 아닙니다: 앱 안에서는 돈이 오가지 않습니다. 운영자는 돈을 받거나 보관하지 않고, 선금은 보내는 쪽(공공기관·회사·개인 손님)과 음식점이 앱 밖에서 직접 주고받습니다.',
  '- 누가 쓰나: 음식점 사장님(가게 태블릿에 장부를 씀), 공공기관 담당자·서무(직원 명단과 금액을 음식점에 보냄), 손님·직원(가게 태블릿에서 이름을 찾아 금액과 서명을 넣음).',
  '- 비용: 서비스 이용은 무료이고 이용료·수수료를 받지 않습니다. 개인이 운영하며 지금은 시범 운영 중입니다.',
  '- 시작: 설치 파일이나 회원 가입 없이 웹 브라우저에서 열어 홈 화면에 추가해 씁니다. 음식점 앱은 가게 이름을 적고 약관에 동의하고 비밀번호를 정하면 됩니다. 공공기관 담당자 웹은 기관 이메일로 인증번호를 받아 씁니다.',
  '- 저장: 장부는 가게 기기에 저장되고 인터넷이 없어도 쓸 수 있습니다. 서버는 공공기관이 보낸 암호화된 명단을 전달하고 암호화된 백업을 보관하는 일만 하며, 둘 다 선택 기능입니다.',
  '',
  '## 어떤 가게에 맞나요',
  '',
  '맞는 가게:',
  ...fitYes.map((x) => '- ' + x),
  '',
  '맞지 않는 경우:',
  ...fitNo.map((x) => '- ' + x),
  '',
  '## 주소',
  '',
  `- 소개: ${SITE}`,
  `- 도움말·자주 묻는 질문·의견 보내기: ${URLS.help}`,
  `- 음식점 앱: ${URLS.app}`,
  `- 공공기관 담당자 웹: ${URLS.agency}`,
  `- 밥장부 개인용 앱(내 폰에 따로 적는 개인 기록장 — 가게 장부와 자동으로 연결되지 않음): ${URLS.personal}`,
  `- 사장님 안내서: ${URLS.manualOwner}`,
  `- 공공기관 담당자 안내서: ${URLS.manualAgency}`,
  `- 손님·직원 안내서: ${URLS.manualStaff}`,
  `- 이용약관: ${URLS.terms}`,
  `- 개인정보처리방침: ${URLS.privacy}`,
  `- 네이버 블로그(운영자가 쓰는 소개 글): ${URLS.blog}`,
  '',
  '## 자주 묻는 질문',
  '',
  ...allFaq.flatMap(({ q, a }) => ['### ' + q, '', a, '']),
  `© 2026 ${OPERATOR}`,
  '',
].join('\n');

const want = [
  [indexPath, inject(indexHtml, block(indexLd)), indexHtml],
  [helpPath, inject(helpHtml, block(helpLd)), helpHtml],
  [llmsPath, llms, (() => { try { return readFileSync(llmsPath, 'utf8'); } catch { return ''; } })()],
];
let stale = 0;
for (const [p, next, cur] of want) {
  if (next === cur) continue;
  stale += 1;
  if (CHECK) console.log('낡음: ' + p.slice(ROOT.length + 1));
  else { writeFileSync(p, next); console.log('고침: ' + p.slice(ROOT.length + 1)); }
}
console.log(`첫 화면 질문 ${indexFaq.length}개 · 도움말 질문 ${helpFaq.length}개 — ` + (stale ? (CHECK ? '다시 만들어야 함(node harness/make-home-seo.mjs)' : '새로 만듦') : '그대로'));
if (CHECK && stale) process.exit(1);
