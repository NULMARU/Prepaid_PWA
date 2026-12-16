// 중계 서버 (Cloudflare Worker). 스펙 §1.1·§2.2. 개인정보 평문 미저장·미로깅.
// 핵심 로직은 store 인터페이스에 의존 → D1(운영)과 메모리(테스트)에서 동일 동작.
// 기관 담당자 이메일도 예외가 아니다: agency_otp·agency_token·consent_log 어디에도 평문을
// 저장하지 않고 SHA-256 해시(64자 hex)만 남긴다(개인정보처리방침 "해시값(평문 미보관)"과 일치).
// 평문 이메일은 Resend 발송 호출에만 일시적으로 쓰이고 어떤 저장소·로그에도 남지 않는다.

// CORS: ALLOW_ORIGIN은 콤마 구분 화이트리스트(또는 "*"). Origin 헤더가 없는 요청
// (curl, 하니스, 서버 간 호출)은 차단하지 않고 그냥 CORS 헤더 없이 통과시킨다 —
// CORS는 브라우저 강제 정책이지 서버 인증이 아니므로 여기서 막을 이유가 없다.
function CORS(env, request) {
  const list = String((env && env.ALLOW_ORIGIN) || '*').split(',').map(s => s.trim()).filter(Boolean);
  const headers = {
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Agency-Token, X-Admin-Token, X-Auth-Token'
  };
  if (list.includes('*')) {
    headers['Access-Control-Allow-Origin'] = '*';
    return headers;
  }
  const origin = request && request.headers && request.headers.get('Origin');
  if (origin && list.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}
// 응답 보안 헤더(감사 H-5 서버 몫). 모든 API 응답에 공통 적용한다 — API 응답은 캐시 대상이
// 아니므로 no-store로 중간 캐시·브라우저 캐시 보관을 막고(수신함 요약 등 민감 응답 잔존 방지),
// MIME 스니핑·리퍼러 유출·평문 HTTP 다운그레이드를 함께 차단한다. CORS 헤더와는 독립이라
// 기존 CORS 동작(화이트리스트 echo / Origin 없으면 헤더 생략)은 그대로다.
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains'
};
const json = (env, request, body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS, ...CORS(env, request) } });

// 입력 길이 상한(방어적 검증). 초과 시 400.
const MAX_STR = 200;            // 일반 문자열 필드(기관명·부서·연월·검색어·이메일 등)
const MAX_DISTRICT = 100;       // 관할 지역(공개 사업장 정보, 예 "서울특별시 광진구")
const MAX_PUBKEY = 8 * 1024;    // 공개키(SPKI base64)
const MAX_CIPHERTEXT = 200 * 1024; // 암호 blob 직렬화(JSON.stringify) 바이트 근사
const MAX_LEDGER_BLOB = 1024 * 1024; // 암호화 원장 백업 blob(base64 문자열) 상한 ~1MB
const MAX_REGISTERED_IDS = 100;    // /api/registered?ids= 한 번에 조회 가능한 id 개수(초과 시 400 — 청킹은 클라이언트 몫)
const MAX_ALG = 64;                // 암호 blob의 alg 표기(선택) 길이 상한
// ── 조각(segment) 백업(beta.55, PROTOCOL §4.13) ──
// 원장 백업이 1MB 단일 blob 상한에 닿는 가게(서명 그림이 많은 가게)를 위해, 클라이언트가 장부를
// 여러 조각으로 나눠 암호화해 올린다. 서버는 조각의 내용을 모른다(전부 암호문 문자열).
const MAX_SEG_BLOB = 400000;       // 조각 하나의 blob 문자열 길이 상한
const MAX_SEG_NO = 999;            // seg_no 범위 0..999
const MAX_SEGMENTS_PER_STORE = 1000; // 가게당 조각 행 상한(모든 gen 합계)
const MAX_SEG_GET = 5;             // /api/ledger-backup/seg/get 한 번에 받을 수 있는 조각 수
const SEG_GEN_RE = /^[A-Za-z0-9_-]{8,40}$/; // 백업 세대(gen) 식별자 형식
// ── 고아 조각 정리(beta.55 후속, PROTOCOL §4.13 "고아 조각") ──
// 머리가 끝내 오지 않은 세대(끊긴 업로드·기기 교체 등)의 조각은 아무 머리도 가리키지 않는 '고아'다. 그대로 두면
// 가게당 1,000행 상한을 채워 그 가게의 업로드가 영영 막힐 수 있다(운영자 손이 필요해지는 경로).
//  - cron ⑦: 14일 넘게 손대지 않은 고아 세대를 지운다(세대 단위 — 그 세대의 가장 최근 행이 14일보다 오래돼야 한다).
//  - 업로드 중 상한에 닿으면: 24시간 넘게 손대지 않은 고아 세대를 그 자리에서 비우고 계속한다.
// 지키는 세대(어느 쪽도 지우지 않음): ① 머리의 세대 = `ledger_backup.gen`(머리 업로드에 실려 온 gen을 그대로 저장 —
//   추정하지 않는다. 시각으로 추정하면 머리 세대의 조각이 다시 올라가 시작 시각이 바뀐 경우 진짜 머리 세대를 지울 수 있다).
//   머리가 없거나 gen이 NULL(v1 머리)이면 '머리의 세대'는 없다. ② cron: 가장 최근에 쓰인 세대(진행 중인 업로드)
//   ③ 업로드 경로: 지금 올리고 있는 세대. 머리(ledger_backup)는 어느 쪽도 지우지 않는다.
const ORPHAN_SEG_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const SEG_EVICT_AGE_MS = 24 * 60 * 60 * 1000;
// ── 머리 교체 때 다른 세대 조각을 지우는 조건(beta.60 S-9) ──
// 예전에는 gen 머리가 저장되는 순간 '다른 모든 세대'를 지웠다. 같은 열쇠의 두 세션(두 기기·두 탭)이 동시에 백업하면
// A 머리가 B 조각을, B 머리가 A 조각을 지워 서버에는 "B 머리 + 조각 없음"만 남았다(양쪽 다 성공으로 보였다).
// 이제 머리는 **최근 HEAD_SEG_GRACE_MS 동안 아무도 쓰지 않은 세대만** 지운다 — 진행 중인 다른 업로드(조각을 올릴
// 때마다 그 세대의 최근 시각이 갱신된다)는 건드리지 않고, 진 쪽 세대는 다음 머리 교체(유예가 지난 뒤)나 고아 정리 cron이 치운다.
// 조각 업로드 사이 간격은 길어야 90초(429 대기)라 15분이면 넉넉하다.
const HEAD_SEG_GRACE_MS = 15 * 60 * 1000;
// ── 미확인 가게의 조각 백업 할당량(beta.60 S-10) ──
// 실존 대조를 거치지 못한 등록(verified=0 — 공공 API 장애 중 등록·옛 등록분)과 진단용 id(`__diag_`)는 자기 RSA 키만 있으면
// 만들 수 있어, 예전에는 가게 하나에 조각 1,000행 × 40만 자(약 4억 자)를 쌓을 수 있었다(가짜 가게 수만큼 반복).
// 근거(2026-11-16 실측): 300건 조각 하나 = 서명 그림 없이 gzip + 암호화 + base64 ≈ 5.7만 자(해시가 무작위라 잘 안 줄어든다).
//   장부 3만 건 = 조각 100개 ≈ 570만 자. 새 세대를 다시 올리는 동안 옛 세대가 함께 있을 수 있어 2배 + 여유 → 1,200만 자·250행.
//   필드테스트 가게의 서버 백업은 35만 자 수준이라 미확인으로 남아 있어도 넉넉하다.
// verified=1(공공데이터에서 실존·상호가 확인된 가게)은 예전 한도(1,000행) 그대로. 2026-12부터 글자 수 상한도 둔다
// (segQuotaFor — BACKUP_STORE_MAX_CHARS, 머리 포함). 아래 chars는 segQuotaFor가 env 값으로 바꿔 쓴다.
const SEG_QUOTA_VERIFIED = { rows: MAX_SEGMENTS_PER_STORE, chars: Infinity };
const SEG_QUOTA_UNVERIFIED = { rows: 250, chars: 12000000 };
// 진단용 id는 라이브 스모크가 등록·해제만 쓴다(백업은 올리지 않는다) — 가장 작게.
const SEG_QUOTA_DIAG = { rows: 2, chars: 20000 };
const DIAG_HEAD_MAX = 20000; // 진단용 id의 머리(ledger_backup) 상한(일반 가게는 MAX_LEDGER_BLOB)
// 2026-12: 실존 확인 가게도 글자 수 상한(BACKUP_STORE_MAX_CHARS, 기본 6,000만 자 — 실측 3만 건 ≈ 570만 자의 10배)을 둔다.
//   '실존 확인'은 그 가게가 공공데이터에 있다는 뜻이지 등록한 사람이 주인이라는 뜻이 아니다. 합계에는 머리도 들어간다.
function segQuotaFor(restaurant_id, reg, env) {
  if (isDiagId(restaurant_id)) return SEG_QUOTA_DIAG;
  if (reg && Number(reg.verified) === 1)
    return { rows: SEG_QUOTA_VERIFIED.rows, chars: envInt(env, 'BACKUP_STORE_MAX_CHARS', BACKUP_STORE_MAX_CHARS_DEFAULT) };
  return SEG_QUOTA_UNVERIFIED;
}
const ORPHAN_GEN_LIMIT = 200; // cron 한 번에 지우는 고아 세대 수 상한(남은 것은 다음 날)
// stats: 한 가게의 [{gen, mn, mx}] (세대별 최소·최대 updated_at). 지워도 되는 세대 이름 목록을 돌려준다.
// cron(D1)은 같은 규칙을 SQL 한 문장으로 실행한다 — 하니스가 메모리·D1 양쪽에서 결과가 같은지 확인한다.
// D1 cron ⑦ — pickOrphanGens(stats, {headGen, keepTop:true, cutoff})와 같은 규칙. 바인딩: cutoff, cutoff, limit.
//   g = 가게·세대별 최대(mx) 시각, t = 가게별 가장 최근 쓰기(top_mx).
//   지우는 세대: mx < cutoff(세대 전체가 14일 넘게 조용) AND mx < top_mx(가장 최근 세대 아님)
//               AND 그 가게 머리의 gen이 아님(h.gen = g.gen인 머리 행이 없음 — gen이 NULL이면 일치하지 않는다).
//   바깥 updated_at < ? 는 행 단위 이중 안전장치.
const ORPHAN_SEG_WHERE =
  'updated_at < ? AND (restaurant_id, gen) IN (' +
  'WITH g AS (SELECT restaurant_id, gen, MAX(updated_at) AS mx FROM ledger_backup_seg GROUP BY restaurant_id, gen), ' +
  't AS (SELECT restaurant_id, MAX(mx) AS top_mx FROM g GROUP BY restaurant_id) ' +
  'SELECT g.restaurant_id, g.gen FROM g JOIN t ON t.restaurant_id = g.restaurant_id ' +
  'WHERE g.mx < ? AND g.mx < t.top_mx ' +
  'AND NOT EXISTS (SELECT 1 FROM ledger_backup h WHERE h.restaurant_id = g.restaurant_id AND h.gen = g.gen) ' +
  'ORDER BY g.mx LIMIT ?)';
const ORPHAN_SEG_SQL = 'DELETE FROM ledger_backup_seg WHERE ' + ORPHAN_SEG_WHERE;
// headGen: 머리 행의 gen(없거나 NULL이면 null — 지킬 머리 세대 없음).
function pickOrphanGens(stats, { headGen = null, keepGen = '', keepTop, cutoff }) {
  if (!stats.length) return [];
  const top = Math.max(...stats.map(s => s.mx));
  return stats.filter(s => s.mx < cutoff && (!keepTop || s.mx < top) && s.gen !== keepGen && !(headGen != null && s.gen === headGen))
    .map(s => s.gen);
}
// ── 명단 신청 상한(beta.55, E-5) ──
// 가게 하나에 쌓일 수 있는 미수령(PENDING·72시간 이내) 신청 수 상한. 정상 운용은 한 달에 부서 수만큼
// (수 건~십수 건)이고, 이를 넘는 것은 오작동·남용이다(사장님 수신함이 묻힌다).
// 동시 제출 경합으로 1~2건 넘칠 수 있는 '느슨한 상한'이다(정확한 원자 상한은 필요 없다).
// 2026-12: 30 → 60. 대신 같은 메일 도메인 하나가 쌓을 수 있는 건수를 따로 10건으로 묶는다(PENDING_PER_DOMAIN_MAX_DEFAULT)
//   — 한 도메인이 가게 전체 상한을 혼자 채워 다른 기관의 명단을 막지 못하게. 수신함 응답은 한 번에 50건(INBOX_LIMIT)이라
//   60건이 쌓여도 앱이 받거나 거절한 뒤 다시 부르면 나머지가 나온다.
const MAX_PENDING_PER_RESTAURANT = 60;
const INBOX_LIMIT = 50;            // /api/inbox 한 번에 돌려주는 최대 건수(오래된 것부터)
// ── 운영자 휴지통 가게의 인수 잠금(beta.55, E-2) ──
// 운영자(/api/admin/deregister)가 휴지통에 넣은 가게는 7일 동안 '다른 열쇠'로 인수할 수 없다.
// ADMIN_TOKEN이 새어도 "휴지통에 넣고 → 곧바로 자기 열쇠로 인수"가 되지 않게 하는 시간 벽이다.
// 원래 열쇠를 가진 기기의 같은 키 재등록(되돌리기)은 잠금과 무관하게 즉시 된다.
const ADMIN_TAKEOVER_LOCK_MS = 7 * 24 * 60 * 60 * 1000;
// ── 같은 열쇠 재활성의 구버전 호환(beta.60 S-8) ──
// 새 규칙: 해제(휴지통)된 가게를 같은 공개키로 되살리려면 소유 증명(auth_token)이 필요하다 — 공개키는 공개값이라
// 그것만으로 되살리고 상호를 바꿀 수 있었다. 그런데 beta.59 앱은 [자동 등록 중단] 뒤 같은 기기에서 다시 등록할 때
// 토큰을 싣지 않는다(relayStop이 relayRegisteredAt을 지우고, relayRegister는 그 값이 있을 때만 토큰을 시도한다).
// 서버가 앱보다 먼저 배포되므로, 토큰 없는 요청은 **예전 상태를 그대로 되돌리는 경우만** 받는다:
//   상호가 같고(정규화 비교, 빈 상호는 '바꾸지 않음') · 관할을 바꾸지 않고(F5 규칙 그대로) · 운영자 휴지통이 아닐 때.
// 그 밖(상호 변경·운영자 휴지통)은 예전 응답 그대로 401 auth_required(앱에 안내가 있다).
// 모든 기기가 토큰을 싣는 앱(beta.60+)으로 바뀐 뒤 env REACTIVATE_COMPAT="0"으로 끈다.
function reactivateCompatOn(env) { return String((env && env.REACTIVATE_COMPAT) || '1') !== '0'; }

// 데이터 보존 최소화(PROTOCOL.md §6): 암호문은 수령(승인/거절) 즉시 파기, 미수령 시
// 최대 72시간 후 자동 파기. 비식별 요약(총액·인원·해시)만 30일 보관 후 삭제.
const PENDING_TTL_MS = 72 * 60 * 60 * 1000;       // 미수령 3일(72시간) 만료
const RETENTION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 처리 완료(APPROVED/REJECTED/EXPIRED) 후 비식별 요약 보관 기간
const CONSENT_RETENTION_TTL_MS = 180 * 24 * 60 * 60 * 1000; // consent_log(기관·부서·연월·이메일 해시) 보관 기간(§6)
const FEEDBACK_RETENTION_TTL_MS = 180 * 24 * 60 * 60 * 1000; // feedback(자유 입력) 보관 기간(§6) — 무기한 보관 금지
// 등록 해제(=휴지통) 유예: 해제해도 공개키 행·암호화 원장 백업을 30일 보관한다(§4.2/§4.12).
// 그 안에 같은 열쇠로 재등록하면 백업을 그대로 되찾을 수 있고, 지나면 cron이 둘 다 지운다.
const DEREGISTER_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
// 기관 담당자 인증 토큰 수명(beta.61, 사용자 결정 2026-11-22 "인증 3개월"): 인증한 때부터 **90일 고정**.
// 쓸 때마다 늘리지 않는다(verifyAgencyToken은 읽기만 한다) — 90일이 지나면 다시 인증번호를 받는다.
// 서무 자리는 개인 PC이고 자주 바뀌지 않아, 인증 메일(하루 80통 예산)을 아끼려고 24시간에서 늘렸다.
// 자리를 옮기거나 함께 쓰는 PC면 담당자 웹의 [로그아웃](POST /api/agency/logout)이 이 행을 지운다.
// 만료된 행은 일일 정리(cron)의 expired_auth 단계가 지운다(예전과 같다).
const AGENCY_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
// TTL cron 분기(beta.60 S-14): wrangler.toml의 cron은 **매시 17분** 하나다(무료 플랜 cron 트리거 수를 늘리지 않음).
//   · 매시: 미수령 72시간 만료(암호문 파기)만 — "미수령 암호문은 72시간 뒤 삭제" 약속을 72시간+1시간 안에 지킨다.
//   · 하루 한 번(UTC 18시 = KST 03:17): 예전과 같은 전체 정리(30일 요약·인증 만료·180일·휴지통·보관 칸·고아 조각).
const DAILY_CLEANUP_UTC_HOUR = 18;
function cronJobFor(scheduledTime) {
  const t = Number(scheduledTime);
  const h = new Date(Number.isFinite(t) && t > 0 ? t : Date.now()).getUTCHours();
  return h === DAILY_CLEANUP_UTC_HOUR ? 'daily' : 'hourly';
}
// 대량 정리(cron)에서 IN (...) 배치 문 하나에 넣을 최대 id 개수.
// ⚠️ 99인 이유: D1은 문장 하나당 **바인딩 파라미터 100개**가 상한이다. 만료 전이 UPDATE는
//    `SET processed_at=?`(1개) + `WHERE id IN (…)`(N개)를 함께 바인딩하므로 N=100이면 101개가 되어
//    문장 전체가 실패한다(만료 건이 100건 이상 몰린 날 cron이 통째로 죽는 경로였다). 99 + 1 = 100.
const CLEANUP_CHUNK = 99;
function chunkIds(ids, size) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}
function tooLong(v, max) { return typeof v === 'string' && v.length > max; }

// 관할 지역(district) 정규화 — 저장·조회 양쪽에 같은 규칙을 적용해 "정확 일치" 비교를 가능하게 한다.
// district는 항상 "{시도} {시군구}" 규칙으로 만들어진다(앱 relayDistrict() = 시도명 + ' ' + 기관명에서
// '청' 제거, 담당자 웹 jurisQuery()도 동일 규칙). 유니코드 정규화(NFC — macOS/iOS 입력의 NFD 조합형
// 방지) + 연속 공백 1칸 + 앞뒤 공백 제거만 수행하고 그 외 문자는 건드리지 않는다.
function normalizeDistrict(v) {
  if (typeof v !== 'string') return '';
  return v.normalize('NFC').replace(/\s+/g, ' ').trim();
}
// LIKE 패턴 이스케이프(사용자 입력 sido에 %·_가 섞여 와일드카드로 동작하지 않게). ESCAPE '\' 와 함께 사용.
function likeEscape(v) { return String(v).replace(/[\\%_]/g, m => '\\' + m); }
// D1 컬럼값을 normalizeDistrict와 동등하게 정규화하는 SQL 식(공백 변형만 — 저장 시 이미 정규화하므로
// 레거시/외부 유입 행의 앞뒤·연속 공백만 관용하면 충분). REPLACE 3중첩으로 최대 8칸 연속 공백까지 축약.
const SQL_NORM_DISTRICT = "REPLACE(REPLACE(REPLACE(TRIM(district),'  ',' '),'  ',' '),'  ',' ')";
// 업무용 연락처(선택): 오픈채팅 링크는 전화번호·개인 프로필 비노출 형식(open.kakao.com)만 허용.
const KAKAO_LINK_RE = /^https:\/\/open\.kakao\.com\//;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 휴대전화번호 패턴(불변식 4 방어용 — 자유 입력에 전화번호가 섞여 저장되는 것을 막는다).
const PHONE_RE = /01[0-9]-?\d{3,4}-?\d{4}/;
function validKakaoLink(v) { return typeof v === 'string' && v.length <= MAX_STR && KAKAO_LINK_RE.test(v); }
function validEmailFormat(v) { return typeof v === 'string' && v.length <= MAX_STR && EMAIL_RE.test(v); }
function validAmount(v) { const n = Number(v); return Number.isSafeInteger(n) && n >= 0 && n <= 1e13; }
function validCount(v) { const n = Number(v); return Number.isSafeInteger(n) && n >= 0 && n <= 100000; }

// ── 가게 식별번호 형식(2026-12 보안 수정, PROTOCOL §4.15) ──
// 가게 식별번호는 공공데이터의 관리번호(`0000000-000-0000-00000`, ASCII 숫자·하이픈) 하나뿐이다. 예외는 라이브 스모크의
// 진단용 `__diag_…`. 모양이 다른 값(앞뒤 공백·보이지 않는 문자·비ASCII 등)은 공공데이터 대조와 저장 키가 서로 다른 가게를
// 가리키게 만들 수 있어 받지 않는다. 판정은 이 함수 하나로 한다:
//   · 행을 만들거나 바꾸는 입구 → 400 invalid_restaurant_id
//   · 읽기만 하는 입구 → 그 가게가 '없을 때'와 같은 답(새 오류 코드를 만들지 않는다 — 옛 앱 호환)
const RESTAURANT_ID_RE = /^\d{7}-\d{3}-\d{4}-\d{5}$/;
const DIAG_ID_RE = /^__diag_[A-Za-z0-9_-]{1,40}$/;
function validRestaurantId(id) { return typeof id === 'string' && (RESTAURANT_ID_RE.test(id) || DIAG_ID_RE.test(id)); }

// 자유 입력 칸의 연락처 검사는 NFKC로 정규화한 뒤에 한다(전각 숫자 등으로 모양만 바꾼 연락처를 같은 값으로 본다).
// 저장은 원문 그대로다 — 검사용으로만 바꾼다.
function nfkc(v) { try { return String(v == null ? '' : v).normalize('NFKC'); } catch (_) { return String(v == null ? '' : v); } }

// ── 저장 공간·남용 상한(2026-12 보안 수정) ── 값은 env로 바꿀 수 있다(숫자가 아니면 기본값).
const BACKUP_STORE_MAX_CHARS_DEFAULT = 60000000;   // 실존 확인 가게 하나의 서버 백업(조각 합계 + 머리) 글자 수 상한
const BACKUP_TOTAL_MAX_CHARS_DEFAULT = 300000000;  // 서버 전체 백업(머리·조각·보관 칸) 글자 수 상한 — 넘으면 늘어나는 쓰기를 507
const BACKUP_TOTAL_COUNTER = 'backup_chars_total'; // stats_counter의 전체 합계 행(쓸 때 더하고 빼며, 일일 정리 회차가 실제 값으로 다시 맞춘다)
const BACKUP_TOTAL_WARN_RATIO = 0.7;               // 운영 대시보드 '지금 볼 것' 경고 기준
const REGISTER_DAILY_MAX_DEFAULT = 100;            // 하루(UTC)에 새로 만들어지는 가게 행 수 상한(재등록·되돌리기·인수·진단 id는 세지 않음)
const REGISTER_IP_DAILY_MAX_DEFAULT = 5;           // (보완 V1) 한 IP의 하루 새 가게 등록 수 — 전체 상한보다 먼저 건다
const REGISTER_DIAG_DAILY_MAX_DEFAULT = 20;        // (보완 V1) 진단용 __diag_ id의 하루 새 등록 수(라이브 스모크는 한 번에 1곳)
const PENDING_PER_SENDER_MAX_DEFAULT = 10;         // (보완 V1) 한 가게에 같은 보낸 사람(인증 메일 주소)이 쌓아 둘 수 있는 미수령 신청 수
const PENDING_PER_DOMAIN_MAX_DEFAULT = 30;         // (보완 V1) 한 가게에 같은 조직 도메인(orgDomainOf)이 쌓아 둘 수 있는 미수령 신청 수
const SUBMIT_DAILY_PER_TOKEN_DEFAULT = 200;        // 담당자 인증 토큰 하나의 하루(UTC) 제출 수
const OTP_PER_EMAIL_DAILY_DEFAULT = 5;             // 같은 메일 주소로 하루(UTC) 보내는 인증 메일 수
const FEEDBACK_DAILY_MAX_DEFAULT = 200;            // 의견 보내기 하루(UTC) 전체 건수
const SEEN_RETENTION_MS = 400 * 24 * 60 * 60 * 1000;     // seen_* 표: 마지막으로 본 날부터 400일
const KEYCHECK_RETENTION_MS = 400 * 24 * 60 * 60 * 1000; // 사람별 지문 확인 기록: 확인한 날부터 400일(그 뒤에는 다시 확인)
function envInt(env, name, dflt) {
  const raw = env && env[name];
  if (raw == null || raw === '') return dflt;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
}
// 하루 단위 카운터 이름에 붙이는 UTC 날짜(otp_sent_YYYY-MM-DD와 같은 규칙).
function utcDay(now) {
  const d = new Date(now);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}
function secondsToUtcMidnight(now) {
  const d = new Date(now);
  return Math.max(1, Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now) / 1000));
}
// 하루만 쓰고 버리는 카운터(토큰별 제출 수·메일 주소별 인증 메일 수)의 접두사. 일일 정리 회차가 어제 이전 행을 지운다.
const DAILY_SCRATCH_PREFIXES = ['subtok_', 'otpmail_', 'reg_ip_'];
// 날짜를 섞은 해시(하루짜리 카운터 이름용 — 원래 값(IP 등)을 저장하지 않는다). 서버 비밀값(EMAIL_PEPPER)이 있으면 HMAC.
async function dayHash(env, purpose, day, value) {
  const msg = purpose + '|' + day + '|' + String(value);
  return env && env.EMAIL_PEPPER ? await hmacSha256hex(env.EMAIL_PEPPER, msg) : await sha256hex(msg);
}
// 조직 도메인(보완 V1): 허용 도메인 규칙(go.kr·or.kr·ac.kr 하위 / korea.kr)에서 기관 하나를 가리키는 부분만 남긴다.
//   a.b.gwangjin.go.kr → gwangjin.go.kr · s1.evil.or.kr → evil.or.kr · x.korea.kr → korea.kr. 하위 도메인을 늘려 상한을 비켜 가지 못하게.
function orgDomainOf(domain) {
  const d = String(domain || '').toLowerCase();
  if (!d) return null;
  const labels = d.split('.');
  if (d === 'korea.kr' || d.endsWith('.korea.kr')) return 'korea.kr';
  if (/\.(go|or|ac)\.kr$/.test('.' + d)) return labels.slice(-3).join('.');
  return labels.slice(-3).join('.');
}
const LEGACY_ORIGIN = 'https://nulmaru.github.io';
let legacyOriginNotedDay = '';
// AUTH_MODE="dev"(응답에 인증번호를 싣는 로컬 개발 모드)는 요청 주소가 이 기기 자신일 때만 dev로 동작한다.
// 설정이 잘못 실려 운영 주소에서 dev가 켜져도 인증번호가 응답에 나가지 않게 — 그때는 prod처럼 동작한다.
function isLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}
function effectiveAuthMode(env, url) {
  const m = env && env.AUTH_MODE;
  if (m === 'dev' && !isLocalHost(url && url.hostname)) return 'prod';
  return m;
}

// ── 접수번호(submission_id)와 중복 판정 키(dedupe_key) ──
// 담당자 웹이 [보내기]를 누를 때마다 새로 만드는 값(재시도만 같은 값). 이 값이 있으면
// "같은 내용을 다시 보냈다"가 더 이상 조용히 삼켜지지 않는다(별도 결제분 재전송이 가능해진다).
// 형식은 UUID v4를 그대로 담을 수 있는 최소 규칙만 강제한다(8~64자, 영숫자·하이픈).
const SUBMISSION_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
// 중복 판정 키: 접수번호가 있으면 그것만으로(같은 내용이어도 새 접수번호면 새 건),
// 없으면(구버전 담당자 웹) 예전 규칙에 '연월'을 더한 키로 — 같은 달 같은 내용만 멱등이고
// 달이 바뀌면 새 건이 된다(매달 같은 명단을 보내는 정상 운용을 막지 않기 위함).
function dedupeKeyOf(submission_id, batch_hash, year_month) {
  if (submission_id) return 'sid:' + submission_id;
  if (batch_hash) return 'bh:' + batch_hash + '|' + year_month;
  return null; // 판정 재료가 없으면 멱등 처리를 하지 않는다(항상 새 건)
}

// ── 암호 blob(ciphertext) 화이트리스트 ──
// 서버는 blob을 열지 못하므로 "무엇이 들어 있는지"를 검사할 수 없다 — 대신 **필드 이름**을
// 화이트리스트로 고정해, 담당자 웹 버그나 조작된 클라이언트가 평문 필드(phone·name 등)를
// 끼워 넣어 저장시키는 경로를 막는다(§0 불변식의 구조적 방어선). 저장은 허용 4키만 재조립한
// JSON으로 한다 — 통과한 요청에도 다른 필드가 남지 않는다.
const CIPHERTEXT_KEYS = ['alg', 'encKey', 'iv', 'ct'];
const CIPHERTEXT_B64_RE = /^[A-Za-z0-9+/=]+$/;
// 반환: {ok:true, value:{…}} | {ok:false, error:'…'}
function normalizeCiphertext(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, error: 'ciphertext 형식 오류(암호 blob 아님)' };
  for (const k of Object.keys(c)) {
    if (!CIPHERTEXT_KEYS.includes(k)) return { ok: false, error: 'ciphertext 형식 오류(허용되지 않은 필드)' };
  }
  for (const k of ['encKey', 'iv', 'ct']) {
    const v = c[k];
    if (typeof v !== 'string' || !v || !CIPHERTEXT_B64_RE.test(v)) return { ok: false, error: 'ciphertext 형식 오류(암호 blob 아님)' };
  }
  const out = { encKey: c.encKey, iv: c.iv, ct: c.ct };
  if (c.alg != null) {
    if (typeof c.alg !== 'string' || c.alg.length > MAX_ALG) return { ok: false, error: 'ciphertext 형식 오류(암호 blob 아님)' };
    out.alg = c.alg;
  }
  // 저장 순서는 기존 담당자 웹이 만들던 순서(alg,encKey,iv,ct)를 유지한다.
  return { ok: true, value: out.alg != null ? { alg: out.alg, encKey: out.encKey, iv: out.iv, ct: out.ct } : { encKey: out.encKey, iv: out.iv, ct: out.ct } };
}

function uuid() {
  return (globalThis.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// ── 서버측 소유 증명 인증(챌린지-응답)용 crypto 유틸. PROTOCOL.md §2와 동일한 인코딩. ──
const subtle = globalThis.crypto.subtle;
const encU = new TextEncoder(), decU = new TextDecoder();
function b64(buf) { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); }
function unb64(s) { const x = atob(s), u = new Uint8Array(x.length); for (let i = 0; i < x.length; i++) u[i] = x.charCodeAt(i); return u.buffer; }
async function sha256hex(str) {
  const h = await subtle.digest('SHA-256', encU.encode(str));
  return Array.from(new Uint8Array(h)).map(v => v.toString(16).padStart(2, '0')).join('');
}
function hex(buf) { return Array.from(new Uint8Array(buf)).map(v => v.toString(16).padStart(2, '0')).join(''); }
async function hmacSha256hex(key, msg) {
  const k = await subtle.importKey('raw', encU.encode(String(key)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle.sign('HMAC', k, encU.encode(String(msg))));
}
// 이메일 저장 키(F-09/M-8): pepper(secret)가 설정돼 있으면 HMAC-SHA256(EMAIL_PEPPER, email),
// 없으면 기존과 동일한 SHA-256(email). 순수 SHA-256은 이메일 후보 공간이 좁아(기관 도메인 +
// 짧은 로컬파트) 무차별 대입으로 역산될 수 있어 서버 비밀값을 섞는다. pepper 미설정 시 구
// 동작을 그대로 유지하므로 "secret 등록 전 배포"도 안전하다(배포 순서 자유).
async function emailKey(env, email) {
  const pepper = env && env.EMAIL_PEPPER;
  return pepper ? await hmacSha256hex(pepper, String(email)) : await sha256hex(String(email));
}
// 전환기 조회 폴백: pepper 도입 전에 SHA-256으로 저장된 agency_otp 행(10분 내 자연 소멸)도 계속 찾을 수
// 있게 구 해시를 함께 시도한다. (agency_token 행의 이메일 해시는 조회 키가 아니다 — 토큰은 토큰 해시로 찾는다.
// beta.61부터 토큰은 90일 살아 있으므로, pepper 등록 전에 발급된 토큰의 행은 최대 90일 동안 구 SHA-256 해시를
// 담고 있다가 만료·정리된다.) pepper 미설정이면 둘이 같은 값이라
// 폴백은 자동으로 no-op이 된다.
async function emailKeyLegacy(email) { return await sha256hex(String(email)); }
// 저장된 기관 이메일 값이 이미 해시(64자 hex — SHA-256 또는 HMAC-SHA256)인지 판별. 전환기(구 평문 행) 방어용.
const HEX64_RE = /^[0-9a-f]{64}$/;
function isEmailHash(v) { return typeof v === 'string' && HEX64_RE.test(v); }
// 이미 해시면 그대로, (구버전이 남긴) 평문이면 해싱해서 반환 — 평문이 하위 저장소로 흘러가지 않게 한다.
async function normalizeEmailHash(env, v) {
  if (v == null) return null;
  return isEmailHash(v) ? v : await emailKey(env, String(v));
}
// 공개키 지문(열쇠 지문): SHA-256(공개키 SPKI raw bytes) → hex 소문자 → 앞 8자 → 대문자 4자씩
// 하이픈("ABCD-EF12"). 담당자(서무)가 사장님과 전화로 육성 대조하는 값이므로 세 컴포넌트
// (음식점 앱·담당자 웹·서버)가 반드시 같은 규칙으로 계산해야 한다(PROTOCOL §4.8).
const FINGERPRINT_RE = /^[0-9A-F]{4}-[0-9A-F]{4}$/;
// 지문 확인 기록 후보 행들 → 가게마다 한 줄(2026-12, 사람 단위). 행: {restaurant_id, fingerprint, key_hash, checked_at, mine, registered_at}.
// 내 기록이 있으면 그것, 없으면 가장 최근의 남의 기록. 메모리·D1이 같은 함수를 쓴다. 최근 확인 순.
function pickKeychecks(rows) {
  const best = new Map();
  for (const r of rows || []) {
    if (!r || r.restaurant_id == null) continue;
    const rid = String(r.restaurant_id), mine = !!Number(r.mine), at = Number(r.checked_at) || 0;
    const cur = best.get(rid);
    if (!cur || (mine && !cur.mine) || (mine === cur.mine && at > cur.at)) best.set(rid, { r, mine, at });
  }
  return [...best.values()].sort((a, b) => b.at - a.at).map(({ r, mine, at }) => ({
    restaurant_id: String(r.restaurant_id), fingerprint: String(r.fingerprint || ''), checked_at: at,
    confirmed_at: at, key_hash: r.key_hash != null && r.key_hash !== '' ? String(r.key_hash) : null, mine,
    registered_at: r.registered_at != null ? Number(r.registered_at) : null
  }));
}
async function fingerprintOfSpki(publicKeySpkiB64) {
  const h = await subtle.digest('SHA-256', unb64(String(publicKeySpkiB64)));
  const s = hex(h).slice(0, 8).toUpperCase();
  return s.slice(0, 4) + '-' + s.slice(4, 8);
}
// ⚠️ 챌린지·보관 칸 챌린지 토큰은 randomB64(32) = 표준 base64 44자(끝 '=')가 계약이다(PROTOCOL §4.1) — 1.0 이상 앱은 이 모양만 돌려보내므로
//    길이·인코딩을 바꾸면 승인·백업·해제가 막힌다.
function randomB64(nBytes) {
  const b = new Uint8Array(nBytes);
  crypto.getRandomValues(b);
  return b64(b.buffer);
}
function randomOtp6() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}
// RSA-OAEP-2048/SHA-256 평문 상한 = 256 - 2*32 - 2 = 190바이트. token_b64(44자)는 여유롭게 들어감.
async function encryptChallenge(publicKeySpkiB64, tokenB64) {
  const pub = await subtle.importKey('spki', unb64(publicKeySpkiB64), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'RSA-OAEP' }, pub, encU.encode(tokenB64));
  return b64(ct);
}
// 공개키 검증(beta.55, E-2c): 등록 시점에 '실제로 쓸 수 있는 RSA-OAEP 공개키'인지 확인한다.
// 예전에는 아무 문자열이나 저장돼, 깨진 키로 가게를 선점하면 담당자 웹·챌린지 발급이 그 자리에서
// 터지거나(500) 진짜 주인이 소유 증명을 받을 수 없는 상태가 만들어졌다.
// 음식점 앱은 RSA-OAEP 2048/SHA-256 키를 `exportKey('spki')` → base64로 보낸다(index.html genKeyPair) —
// encryptChallenge와 **같은 importKey 인자**로 열리는지 보고, 모듈러스는 2048~4096비트만 받는다.
const RSA_MIN_BITS = 2048, RSA_MAX_BITS = 4096;
async function validRsaPublicKey(publicKeySpkiB64) {
  try {
    const k = await subtle.importKey('spki', unb64(String(publicKeySpkiB64)), { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt']);
    const bits = k && k.algorithm && k.algorithm.modulusLength;
    return Number.isInteger(bits) && bits >= RSA_MIN_BITS && bits <= RSA_MAX_BITS;
  } catch (_) {
    return false;
  }
}
// 2026-12 보안 수정: **새로 등록·교체되는 열쇠**는 음식점 앱이 만드는 모양(모듈러스 2048비트 이상, 공개 지수 65537)만 받는다.
// 공개 지수를 마음대로 고를 수 있으면 전화로 부르는 짧은 지문을 원하는 값에 맞춘 열쇠를 쉽게 만들 수 있다.
// 런타임의 CryptoKey 속성에 기대지 않고 SPKI(DER)를 직접 읽는다. 이미 저장된 열쇠(같은 열쇠 재등록)에는 걸지 않는다.
const RSA_ENCRYPTION_OID = '2a864886f70d010101'; // 1.2.840.113549.1.1.1
function derRead(u, pos) {
  if (pos + 2 > u.length) return null;
  const tag = u[pos];
  let len = u[pos + 1], p = pos + 2;
  if (len & 0x80) {
    const nb = len & 0x7f;
    if (nb < 1 || nb > 3 || p + nb > u.length) return null;
    len = 0;
    for (let i = 0; i < nb; i++) len = (len << 8) | u[p + i];
    p += nb;
  }
  if (p + len > u.length) return null;
  return { tag, start: p, end: p + len };
}
function rsaSpkiParams(publicKeySpkiB64) {
  let u;
  try { u = new Uint8Array(unb64(String(publicKeySpkiB64))); } catch (_) { return null; }
  const spki = derRead(u, 0);
  if (!spki || spki.tag !== 0x30 || spki.end !== u.length) return null;
  const alg = derRead(u, spki.start);
  if (!alg || alg.tag !== 0x30) return null;
  const oid = derRead(u, alg.start);
  if (!oid || oid.tag !== 0x06 || hex(u.slice(oid.start, oid.end)) !== RSA_ENCRYPTION_OID) return null;
  const bits = derRead(u, alg.end);
  if (!bits || bits.tag !== 0x03 || bits.end !== spki.end || u[bits.start] !== 0) return null;
  const rsa = derRead(u, bits.start + 1);
  if (!rsa || rsa.tag !== 0x30 || rsa.end !== bits.end) return null;
  const n = derRead(u, rsa.start);
  if (!n || n.tag !== 0x02) return null;
  const e = derRead(u, n.end);
  if (!e || e.tag !== 0x02 || e.end !== rsa.end) return null;
  let ns = n.start; while (ns < n.end - 1 && u[ns] === 0) ns++;
  const modBits = (n.end - ns) * 8 - Math.clz32(u[ns]) + 24;
  let es = e.start; while (es < e.end - 1 && u[es] === 0) es++;
  if (e.end - es > 4) return { bits: modBits, e: -1 };
  let ev = 0; for (let i = es; i < e.end; i++) ev = ev * 256 + u[i];
  return { bits: modBits, e: ev };
}
// 보완(V1): 정규 DER만 — 읽은 n·e로 SPKI를 다시 만들어(최소 길이 정수·짧은 꼴 길이·NULL 매개변수) 입력 바이트와 같을 때만.
// 같은 열쇠도 앞에 0을 덧붙이거나 길이를 긴 꼴로 쓰면 SPKI 바이트(=지문)가 달라지므로, 한 열쇠에 지문 하나만 있게 한다.
function derLen(n) {
  if (n < 0x80) return [n];
  const out = [];
  while (n > 0) { out.unshift(n & 0xff); n = Math.floor(n / 256); }
  return [0x80 | out.length, ...out];
}
function derTlv(tag, body) { return [tag, ...derLen(body.length), ...body]; }
function derUint(bytes) {
  let i = 0; while (i < bytes.length - 1 && bytes[i] === 0) i++;
  const b = Array.from(bytes.slice(i));
  return derTlv(0x02, b[0] & 0x80 ? [0, ...b] : b);
}
function canonicalRsaSpki(u) {
  const spki = derRead(u, 0), alg = derRead(u, spki.start), bits = derRead(u, alg.end), rsa = derRead(u, bits.start + 1);
  const n = derRead(u, rsa.start), e = derRead(u, n.end);
  const algId = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const key = derTlv(0x30, [...derUint(u.slice(n.start, n.end)), ...derUint(u.slice(e.start, e.end))]);
  return derTlv(0x30, [...algId, ...derTlv(0x03, [0, ...key])]);
}
function strictRsaPublicKey(publicKeySpkiB64) {
  const p = rsaSpkiParams(publicKeySpkiB64);
  if (!p || p.e !== 65537 || p.bits < RSA_MIN_BITS || p.bits > RSA_MAX_BITS) return false;
  let u;
  try { u = new Uint8Array(unb64(String(publicKeySpkiB64))); } catch (_) { return false; }
  const c = canonicalRsaSpki(u);
  if (c.length !== u.length) return false;
  for (let i = 0; i < c.length; i++) if (c[i] !== u[i]) return false;
  return true;
}
// 열쇠 전체 해시(key_hash): SPKI 바이트의 SHA-256 hex 64자. 전화로 부르는 8글자 지문(fingerprintOfSpki)은 그대로 두고,
// 확인 기록에는 이 값을 함께 남겨 "확인한 뒤 열쇠가 바뀌었나"를 지문 길이와 상관없이 판정한다.
async function keyHashOfSpki(publicKeySpkiB64) {
  return hex(await subtle.digest('SHA-256', unb64(String(publicKeySpkiB64))));
}
// 보호 엔드포인트 공통 인증 검사: SHA-256(auth_token)이 해당 restaurant_id의 미만료 챌린지와
// 일치하면 그 챌린지 행을 삭제(1회용)하고 true. 아니면 false → 호출부에서 401 auth_required.
async function verifyAuth(store, restaurant_id, auth_token) {
  if (!auth_token || !restaurant_id) return false;
  const token_hash = await sha256hex(String(auth_token));
  return await store.consumeChallenge(String(restaurant_id), token_hash);
}
// 기관 OTP 인증 토큰 검증(소비하지 않음 — 발급 후 AGENCY_TOKEN_TTL_MS(90일) 동안 재사용 가능).
// 읽기만 한다: 쓸 때마다 만료를 늘리지 않는다(인증한 때부터 90일 고정, beta.61).
async function verifyAgencyToken(store, token) {
  if (!token) return null;
  const token_hash = await sha256hex(String(token));
  const row = await store.getAgencyToken(token_hash);
  if (!row || row.expires_at < Date.now()) return null;
  return row;
}
// Resend REST API로 기관 OTP 이메일을 발송한다(Cloudflare Email Sending 대신 — Workers
// 유료 플랜 없이도 쓸 수 있는 무료 이메일 API). env.RESEND_API_KEY는 `wrangler secret put`으로
// 등록하는 비밀값이며 코드/파일에는 값을 두지 않는다. 반환값은 {ok:true} 또는
// {ok:false, reason}(호출부가 reason만 로깅하고 이메일/코드 평문은 로깅하지 않는다).
export async function sendOtpEmail(env, email, otp) {
  const text = '[밥장부] 기관 담당자 본인확인용 인증번호: ' + otp + '\n\n' +
    '유효시간: 10분\n' +
    '본 인증번호는 기관 담당자 본인확인용입니다. 타인에게 알리지 마세요.\n' +
    '본인이 요청하지 않았다면 이 메일을 무시하세요.';
  const html = '<p>[밥장부] 기관 담당자 본인확인용 인증번호입니다.</p>' +
    '<p style="font-size:28px;font-weight:bold;letter-spacing:4px;">' + otp + '</p>' +
    '<p>유효시간: <b>10분</b></p>' +
    '<p>본 인증번호는 기관 담당자 본인확인용입니다. <b>타인에게 알리지 마세요.</b></p>' +
    '<p>본인이 요청하지 않았다면 이 메일을 무시하세요.</p>';
  let res;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: '밥장부 <noreply@bapjangbu.com>',
        to: [email],
        subject: '[밥장부] 인증번호 ' + otp,
        text,
        html
      })
    });
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'fetch_error' };
  }
  if (!res.ok) return { ok: false, reason: 'resend_http_' + res.status };
  return { ok: true };
}
// 담당자 인증 허용 도메인. 공공기관(go.kr·korea.kr)이 주 대상이고, 복지관·공단 등
// 비영리·공공성 기관(or.kr)과 학교(ac.kr)까지 허용한다(2026-08 확장).
// 경계 규칙: 도메인이 허용값 **그 자체**이거나 그 **하위 도메인**(`.` + 허용값으로 끝남)일 때만 통과.
// 부분 문자열 매칭이 아니므로 `evilgo.kr`(라벨 경계 없음)·`go.kr.attacker.com`(끝이 다름)은 거부된다.
// 담당자 웹(agency-web/index.html AGENCY_EMAIL_RE)과 **동일한 규칙**을 유지할 것.
const AGENCY_EMAIL_DOMAIN_RE = /^([a-z0-9-]+\.)*(go|korea|or|ac)\.kr$/;
function isAgencyEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 0) return false;
  const domain = e.slice(at + 1);
  return AGENCY_EMAIL_DOMAIN_RE.test(domain);
}
// 인증 도메인 전달(F-04): 인증에 성공한 기관 이메일의 **도메인 부분만** 뽑아 소문자로 정규화한다.
// 로컬파트(사람을 가리키는 부분)는 절대 담지 않으므로 개인정보가 아니다 — "gwangjin.go.kr"처럼
// 어느 조직의 메일 계정으로 인증했는지만 남는다(PROTOCOL §4.11).
// 입력이 이미 도메인만인 경우(토큰 행에서 다시 읽을 때)도 그대로 통과시키며, '@'가 섞여 들어오면
// 마지막 '@' 뒤만 취해 로컬파트가 하위 저장소로 새어나가지 않게 막는다(마지막 방어선).
// 도메인 모양이 아니면 null(구버전 토큰·손상 값 → 앱은 "확인 불가"로 표시).
const DOMAIN_SHAPE_RE = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/;
function emailDomainOf(v) {
  const e = String(v == null ? '' : v).trim().toLowerCase();
  const at = e.lastIndexOf('@');
  const d = (at >= 0 ? e.slice(at + 1) : e).trim();
  if (!d || d.length > MAX_STR) return null;
  return DOMAIN_SHAPE_RE.test(d) ? d : null;
}

// ── 레이트 리밋(베스트 에포트) ──
// Cloudflare Workers Rate Limiting 바인딩은 wrangler.toml에서 `[[unsafe.bindings]]
// type="ratelimit"`로 선언 가능하지만 이 프로젝트의 compatibility_date/플랜에서 안정적으로
// 검증하지 못해(문서상으로도 계정·플랜 제약이 있어) per-isolate 메모리 Map으로 대체한다.
// 한계(주석으로 명시): Workers는 요청마다 다른 isolate로 라우팅될 수 있어 이 Map은 전역 카운터가
// 아니다 — 완전한 보장이 아닌 베스트 에포트. 운영에서는 Cloudflare 대시보드의
// Rate Limiting Rule(요청 기반, 전역 집계)을 병행 적용할 것을 권장(PROTOCOL.md §6).
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 60;
const rateLimitMap = new Map();
// 반환: {ok:boolean, retry_after_s:number} — retry_after_s는 이 IP의 창이 끝나기까지 남은 초(올림).
function rateLimitStateWith(map, request, max, windowMs = RATE_LIMIT_WINDOW_MS) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) return { ok: true, retry_after_s: 0 }; // 헤더 없는 요청(로컬·하니스·서버간 호출)은 대상 밖
  const now = Date.now();
  const entry = map.get(ip);
  if (!entry || now - entry.windowStart > windowMs) {
    map.set(ip, { windowStart: now, count: 1 });
    return { ok: true, retry_after_s: 0 };
  }
  entry.count++;
  return { ok: entry.count <= max, retry_after_s: Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000)) };
}
function checkRateLimitWith(map, request, max, windowMs = RATE_LIMIT_WINDOW_MS) {
  return rateLimitStateWith(map, request, max, windowMs).ok;
}
function checkRateLimit(request) { return checkRateLimitWith(rateLimitMap, request, RATE_LIMIT_MAX); }

// 연락처 크롤링 완화(감사 항목 3): /api/public-key는 연락처(카톡 링크·이메일)까지 노출하므로
// 위 전역 한도(분당 60)보다 더 엄격한 IP당 분당 20회로 별도 제한한다. 완전한 방어는 아니다 —
// per-isolate 메모리 Map 한계는 위와 동일(§6.3). 대량 수집을 노리는 공격자는 여러 isolate/IP로
// 분산할 수 있으므로, 운영에서는 Cloudflare 대시보드 Rate Limiting Rule 또는 Turnstile을
// 이 엔드포인트에 병행 적용할 것을 권장한다(PROTOCOL.md §6.3).
const PUBLIC_KEY_RATE_LIMIT_MAX = 20;
const publicKeyRateLimitMap = new Map();
function checkPublicKeyRateLimit(request) { return checkRateLimitWith(publicKeyRateLimitMap, request, PUBLIC_KEY_RATE_LIMIT_MAX); }

// 등록 음식점 지역별 조회(/api/registered-list)도 대량 수집(크롤링) 유인이 있어 public-key와 동일한
// 별도 낮은 한도(IP당 분당 20회)를 재사용 패턴으로 적용한다(독립 카운터). per-isolate 한계는 동일(§6.3).
const registeredListRateLimitMap = new Map();
function checkRegisteredListRateLimit(request) { return checkRateLimitWith(registeredListRateLimitMap, request, PUBLIC_KEY_RATE_LIMIT_MAX); }

// 관리자 통계 API(/api/admin/stats)는 브루트포스 방어를 위해 훨씬 낮은 한도(IP당 분당 10회)로
// 별도 제한한다(전역 한도와 무관한 독립 카운터). per-isolate 한계는 위와 동일(§6.3).
const ADMIN_RATE_LIMIT_MAX = 10;
const adminRateLimitMap = new Map();
function checkAdminRateLimit(request) { return checkRateLimitWith(adminRateLimitMap, request, ADMIN_RATE_LIMIT_MAX); }
// 운영자 휴지통 처리(/api/admin/deregister)는 상태를 바꾸는 유일한 관리자 쓰기라 더 좁게 막는다.
//  ① IP당 시간당 10회(per-isolate 메모리 — 베스트 에포트, §6.3과 같은 한계)
//  ② 전역 24시간 20건: admin_action_log 행수로 센다(D1이라 isolate 분산과 무관한 '전역' 상한).
//     ADMIN_TOKEN이 새도 등록 가게 전부를 한꺼번에 휴지통에 넣는 피해를 하루 20곳으로 묶는다.
const ADMIN_ACTION_RATE_LIMIT_MAX = 10;
const ADMIN_ACTION_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1시간
const adminActionRateLimitMap = new Map();
function checkAdminActionRateLimit(request) {
  return checkRateLimitWith(adminActionRateLimitMap, request, ADMIN_ACTION_RATE_LIMIT_MAX, ADMIN_ACTION_RATE_LIMIT_WINDOW_MS);
}
const ADMIN_ACTION_DAILY_MAX = 20;
// 휴지통 사유 코드(화이트리스트). 화면 문구는 admin.html이 갖고 서버는 코드만 저장한다.
const ADMIN_DEREGISTER_REASONS = ['test', 'closed', 'owner_request_verified', 'squatting'];
const ADMIN_MEMO_MAX = 100;
// 운영자 메모에 개인정보가 섞이지 않게(불변식 3·4): 휴대전화(PHONE_RE, 피드백과 같은 규칙) +
// 유선 번호(구분자 있는 02-123-4567 형태 / 0으로 시작하는 9~11자리 연속 숫자) + 이메일 모양.
// 앞뒤가 숫자·하이픈이면 번호가 아니라 관리번호(예 3040000-101-2017-00034)의 일부이므로 제외한다.
const ADMIN_MEMO_LANDLINE_RE = /(^|[^\d-])0\d{1,2}[-._)\s]\s?\d{3,4}[-._\s]\d{4}(?![\d-])/;
const ADMIN_MEMO_DIGITRUN_RE = /(^|\D)0\d{8,10}(\D|$)/;
const ADMIN_MEMO_EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
// beta.60(S-D2): 공백·점으로 끊어 쓴 휴대전화(010 1234 5678 · 010.1234.5678)와 국가번호 표기(+82 10-…)도 잡는다.
const PHONE_SPACED_RE = /(^|\D)01[0-9][-._\s]\s?\d{3,4}[-._\s]\s?\d{4}(?!\d)/; // 2026-12: 밑줄 구분도
const PHONE_INTL_RE = /(^|[^\d])\+?82[-.\s)]*\(?0?\)?1[0-9][-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)/;
// 자유 입력(의견함·운영자 메모)에 연락처가 섞였는가 — 휴대전화(기존 PHONE_RE + 공백·점 구분 + 국가번호) +
// 유선 번호(구분자 있는 02-123-4567 / 0으로 시작하는 9~11자리 연속 숫자) + 이메일 모양. 관리번호(3040000-101-2017-00034)는 제외된다.
// 2026-12: NFKC로 정규화한 뒤 검사한다(전각 숫자·전각 기호로 모양만 바꾼 연락처).
// 보완(V1): 흔한 다른 표기도 같은 꼴로 바꿔 한 번 더 본다 — 대시류(‐‑‒–—―−)·한글 'ㅡ'·'/'를 하이픈으로, 숫자·하이픈 사이 공백을 지운 꼴,
// '(at)'·'[at]'을 '@'로 바꾼 꼴. 원래 꼴로도 그대로 본다(어느 한 꼴이라도 걸리면 연락처).
const CONTACT_DASH_RE = /[\u2010-\u2015\u2212\uFE58\uFE63\u3161\u1173\/]/g; // ㅡ는 NFKC 뒤 U+1173
function contactLooks(s) {
  return PHONE_RE.test(s) || PHONE_SPACED_RE.test(s) || PHONE_INTL_RE.test(s) || ADMIN_MEMO_LANDLINE_RE.test(s)
    || ADMIN_MEMO_DIGITRUN_RE.test(s) || ADMIN_MEMO_EMAIL_RE.test(s);
}
function hasPersonalContact(m) {
  const s = nfkc(m);
  if (contactLooks(s)) return true;
  const compact = s.replace(CONTACT_DASH_RE, '-').replace(/(?<=[\d-])\s+(?=[\d-])/g, '');
  if (compact !== s && contactLooks(compact)) return true;
  if (/[(\[]\s*at\s*[)\]]/i.test(s)) {
    const at = s.replace(/\s*[(\[]\s*at\s*[)\]]\s*/gi, '@').replace(/\s*@\s*/g, '@');
    if (ADMIN_MEMO_EMAIL_RE.test(at)) return true;
  }
  return false;
}
function memoHasPersonalInfo(m) { return hasPersonalContact(m); }
// 피드백 수신(/api/feedback)은 스팸 방지를 위해 IP당 분당 5회로 별도 제한한다(독립 카운터).
const FEEDBACK_RATE_LIMIT_MAX = 5;
const feedbackRateLimitMap = new Map();
function checkFeedbackRateLimit(request) { return checkRateLimitWith(feedbackRateLimitMap, request, FEEDBACK_RATE_LIMIT_MAX); }

// 소유 증명 챌린지 발급(/api/challenge)도 public-key와 동일한 강화 한도(IP당 분당 20회, 독립
// 카운터). 챌린지는 RSA 암호화 1회 + D1 쓰기 1회라 무제한 호출은 비용·저장 남용 경로가 된다.
const challengeRateLimitMap = new Map();
function checkChallengeRateLimit(request) { return checkRateLimitWith(challengeRateLimitMap, request, PUBLIC_KEY_RATE_LIMIT_MAX); }
// restaurant_id당 '미만료' 챌린지 상한. 정상 클라이언트는 발급 즉시 소비(1회용)하므로 동시에
// 여러 건이 살아 있을 이유가 없다 — 미소비 챌린지 누적(저장 남용)을 막는 상한이며, 삽입 전에
// 만료분을 먼저 지운다. beta.55(E-1): 상한에 차면 429로 거절하지 않고 **가장 오래된 것을 지우고**
// 새로 발급한다 — /api/challenge는 무인증이라 예전에는 남이 5번만 불러 두면 진짜 사장님의
// 승인·백업·해제가 5분간 전부 막혔다(429). 행 수 상한(5)은 그대로 유지된다.
const MAX_OPEN_CHALLENGES = 5;

// OTP 발송 남용 차단(F-03).
//  ① 서버 자체 일일 예산: D1 카운터(stats_counter의 otp_sent_YYYY-MM-DD)로 하루 발송량을 세고
//     OTP_DAILY_BUDGET(기본 80)을 넘으면 Resend를 호출하지 않고 429 email_quota_exceeded.
//     Resend 무료 플랜의 "하루 100통"에 닿기 전에 우리 쪽에서 먼저 멈추기 위한 안전 여유값이다.
//     이 카운터는 D1에 있으므로 isolate 분산과 무관한 '전역' 집계다.
//  ② IP당 저한도: 같은 IP에서 시간당 5회. 이쪽은 per-isolate 메모리 Map이라 전역 보장이 아니다
//     (§6.3의 한계 그대로 — 여러 isolate/IP로 분산하면 우회 가능). 없는 것보다 낫다는 수준의
//     방어이며, 전역 차단은 ①(D1 일일 예산)과 Cloudflare 대시보드 Rate Limiting Rule이 담당한다.
const OTP_DAILY_BUDGET_DEFAULT = 80;
const OTP_IP_RATE_LIMIT_MAX = 5;
const OTP_IP_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1시간
const otpRateLimitMap = new Map();
function otpIpRateLimitState(request) {
  return rateLimitStateWith(otpRateLimitMap, request, OTP_IP_RATE_LIMIT_MAX, OTP_IP_RATE_LIMIT_WINDOW_MS);
}
const OTP_RESEND_THROTTLE_MS = 60 * 1000; // 같은 이메일 재요청 최소 간격
const OTP_MAX_ATTEMPTS = 5;               // OTP 하나당 비교 시도 상한(맞힌 시도 포함)
// 발송 예산 카운터 키(UTC 일자). stats_counter를 재사용하므로 스키마 변경이 없고, 값은
// "그날 몇 통 보냈나"라는 비식별 집계뿐이다(수신자 정보 없음).
function otpBudgetKey(now) {
  const d = now || new Date();
  return 'otp_sent_' + d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

// 상수시간 문자열 비교(관리자 토큰 검증용 타이밍 공격 방어). 길이 정보는 노출될 수 있으나
// 랜덤 시크릿에서는 실질 위험이 낮다. 내용 비교는 XOR 누적으로 조기 반환 없이 수행한다.
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = encU.encode(a), bb = encU.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}
// 현재 연월(UTC 기준) "YYYY-MM" — stats_counter의 월별 발송 카운터 키에 사용.
function currentYearMonth(now) {
  const d = now || new Date();
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

// ── 운영자 대시보드 스냅샷(2026-11, PROTOCOL §8.5) ──
// 서버가 **비식별 집계 숫자 + 공개 정보(가게 관리번호·상호·관할)**만 담은 스냅샷을 admin_snapshot 표에 남긴다.
// 직원명·개인 금액·전화·이메일(해시 포함)·토큰·공개키·암호문·기관/부서 **이름**은 담지 않는다(불변식 3 — 기관·부서는 개수만).
// 주 1회(일일 정리 회차에서 조건부) + 운영자의 [지금 갱신](manual, 가장 최근 한 건만 유지). weekly는 2년 보관.
// 표가 없는 DB(마이그레이션 전)에서는 대시보드 길만 503 dashboard_not_ready, cron은 조용히 건너뛴다(다른 API 무영향).
const SNAPSHOT_VERSION = 1;
const SNAPSHOT_WEEKLY_MIN_GAP_MS = (6 * 24 + 20) * 60 * 60 * 1000; // 6일 20시간 — 매일 도는 회차가 조금 밀려도 주 1회가 되게
const SNAPSHOT_WEEKLY_RETENTION_MS = 730 * 24 * 60 * 60 * 1000;   // weekly 2년 보관
const SNAPSHOT_REFRESH_DEBOUNCE_MS = 30 * 1000;                    // [지금 갱신] 연타 방지
const SNAPSHOT_HISTORY_MAX = 52;
const SNAPSHOT_DB_LIMIT_BYTES = 500000000;                         // D1 무료 플랜 DB 하나의 한도(500MB)
const SNAPSHOT_STALE_LIST_MAX = 20;
const SNAPSHOT_REGION_TOP = 10;
const SNAPSHOT_PER_STORE_MAX = 300;                                // per_store 상한(넘으면 등록 오래된 순 300곳 + per_store_more)
const STORE_SERIES_POINTS_MAX = 26;                                // store_series: 최근 weekly 최대 26개(+ manual 꼬리)
const DAILY_CLEANUP_UTC_MINUTE = 17;                               // wrangler.toml crons "17 * * * *" — 다음 주간 예정 시각 추정에만 쓴다
const DAY_MS = 24 * 60 * 60 * 1000;
const BACKUP_FRESH_MS = 8 * DAY_MS, BACKUP_OLD_MS = 30 * DAY_MS;
// 표가 없을 때(D1: "D1_ERROR: no such table: admin_snapshot: SQLITE_ERROR", node:sqlite·메모리: "no such table: admin_snapshot").
function isSnapshotTableMissing(e) { return /no such table:?\s*admin_snapshot/i.test(String((e && e.message) || e || '')); }
function utcDayKey(ts) {
  const d = new Date(ts);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}
function otpBudgetOf(env) {
  const n = Number(env && env.OTP_DAILY_BUDGET != null ? env.OTP_DAILY_BUDGET : OTP_DAILY_BUDGET_DEFAULT);
  return Number.isFinite(n) ? n : null;
}
// 스냅샷 원자료를 모을 때 store에 넘기는 기준값(메모리·D1이 같은 값을 쓴다).
function snapshotParams(now) {
  const days = [];
  for (let i = 6; i >= 0; i--) days.push('otp_sent_' + utcDayKey(now - i * DAY_MS));
  const ym = currentYearMonth(new Date(now));
  const monthFirst = 'otp_sent_' + ym + '-01';
  // 2026-12: 오늘 새로 만든 가게 수(reg_new_)·지난 7일 옛 출처 요청이 있던 날(origin_legacy_)
  const originDays = [];
  for (let i = 6; i >= 0; i--) originDays.push('origin_legacy_' + utcDayKey(now - i * DAY_MS));
  return {
    now, ym,
    since7: now - 7 * DAY_MS, since30: now - 30 * DAY_MS,
    otpDays: days, otpMonthPrefix: 'otp_sent_' + ym + '-',
    // 카운터 범위 조회 하한·상한(이름이 'otp_sent_YYYY-MM-DD'라 사전순 = 날짜순).
    otpFrom: days[0] < monthFirst ? days[0] : monthFirst, otpTo: days[days.length - 1],
    counterNames: ['sends', 'sends_' + ym, 'members_total', 'amount_total', 'reg_new_' + utcDayKey(now)],
    originDays, originFrom: originDays[0], originTo: originDays[originDays.length - 1]
  };
}
// 원자료(raw) → 스냅샷 JSON(v1). 메모리·D1이 같은 함수를 써서 정의가 갈라지지 않게 한다.
// raw: { registry:[{restaurant_id,restaurant_name,district,registered_at,verified,deregistered_at,last_backup_at,has_sigs}],
//        summaries:[{restaurant_id,status,created_at,processed_at,member_count,total_amount}] (진단 가게 제외, 지난 30일 접수분 + 지금 대기),
//        distinct30:{institutions,departments}, tokens:{active,domains}, counters:{이름:값}, counts:{…}, heads:{n,chars},
//        segs:{ledger:{n,chars},sig:{n,chars}},
//        store_segs:{ <restaurant_id>: {ledger:chars, sig:chars} } (지금 주인의 머리 세대 조각만 — 머리 자체는 빼고), db_bytes }
function buildAdminSnapshot(raw, { now, kind, env, params }) {
  const p = params || snapshotParams(now);
  const reg = raw.registry || [];
  const diag = reg.filter(r => isDiagId(r.restaurant_id));
  const real = reg.filter(r => !isDiagId(r.restaurant_id));
  const active = real.filter(r => r.deregistered_at == null);
  const num = (v) => Number(v) || 0;
  const stores = {
    active: active.length,
    verified: active.filter(r => Number(r.verified) === 1).length,
    unverified: active.filter(r => Number(r.verified) !== 1).length,
    trashed: real.filter(r => r.deregistered_at != null).length,
    new7: active.filter(r => num(r.registered_at) >= p.since7).length,
    new30: active.filter(r => num(r.registered_at) >= p.since30).length,
    with_backup: 0, with_sigs: 0, backup_fresh: 0, backup_stale: 0, backup_old: 0, no_backup: 0, by_region: []
  };
  const staleRows = [], noBackupRows = [];
  const regions = new Map();
  for (const r of active) {
    const lb = r.last_backup_at != null ? Number(r.last_backup_at) : null;
    if (lb == null || !Number.isFinite(lb)) {
      stores.no_backup++;
      if (num(r.registered_at) < now - BACKUP_FRESH_MS) noBackupRows.push(r);
    } else {
      stores.with_backup++;
      const age = now - lb;
      if (age <= BACKUP_FRESH_MS) stores.backup_fresh++;
      else { if (age <= BACKUP_OLD_MS) stores.backup_stale++; else stores.backup_old++; staleRows.push(r); }
      if (Number(r.has_sigs)) stores.with_sigs++;
    }
    const d = typeof r.district === 'string' ? r.district.trim() : '';
    if (d) regions.set(d, (regions.get(d) || 0) + 1);
  }
  stores.by_region = [...regions].map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, SNAPSHOT_REGION_TOP);
  staleRows.sort((a, b) => Number(a.last_backup_at) - Number(b.last_backup_at));
  noBackupRows.sort((a, b) => num(a.registered_at) - num(b.registered_at));
  const stale = staleRows.concat(noBackupRows).slice(0, SNAPSHOT_STALE_LIST_MAX).map(r => ({
    id: String(r.restaurant_id), name: String(r.restaurant_name || ''), last_backup_at: r.last_backup_at != null ? Number(r.last_backup_at) : null
  }));

  // 명단(deposit_summary — 처리 뒤 30일이 지나면 지워지므로 '서버에 남아 있는 것' 기준)
  const sums = raw.summaries || [];
  const win = (since) => {
    const xs = sums.filter(s => num(s.created_at) >= since);
    const st = (k) => xs.filter(s => s.status === k).length;
    return {
      submitted: xs.length, approved: st('APPROVED'), rejected: st('REJECTED'), expired: st('EXPIRED'), pending: st('PENDING'),
      headcount: xs.reduce((a, s) => a + num(s.member_count), 0), amount: xs.reduce((a, s) => a + num(s.total_amount), 0)
    };
  };
  const pendingNow = sums.filter(s => s.status === 'PENDING');
  const durs = sums.filter(s => s.status === 'APPROVED' && num(s.created_at) >= p.since30 && s.processed_at != null && num(s.processed_at) >= num(s.created_at))
    .map(s => (num(s.processed_at) - num(s.created_at)) / 3600000).sort((a, b) => a - b);
  let median = null;
  if (durs.length) {
    const m = durs.length >> 1;
    median = Math.round((durs.length % 2 ? durs[m] : (durs[m - 1] + durs[m]) / 2) * 10) / 10;
  }
  const rosters = {
    d7: win(p.since7), d30: win(p.since30),
    pending_now: pendingNow.length,
    pending_over48h: pendingNow.filter(s => num(s.created_at) < now - 48 * 60 * 60 * 1000).length,
    approve_median_h: median,
    institutions30: num(raw.distinct30 && raw.distinct30.institutions),
    departments30: num(raw.distinct30 && raw.distinct30.departments)
  };

  // 가게별 주간 자료(2차 계약 A.1) — 서버가 가게별로 볼 수 있는 것은 서버 백업(시각·크기)과 명단 **건수**뿐이다.
  // 가게별 인원수·금액은 넣지 않는다(방침 제3조 — 가게별 주간 금액은 사실상 명단 한 건의 요약이 된다).
  const segBy = raw.store_segs || {};
  const sumBy = new Map();
  for (const s of sums) {
    if (s.restaurant_id == null) continue;
    const rid = String(s.restaurant_id);
    let t = sumBy.get(rid);
    if (!t) sumBy.set(rid, (t = { sub7: 0, appr7: 0, pending: 0 }));
    if (num(s.created_at) >= p.since7) { t.sub7++; if (s.status === 'APPROVED') t.appr7++; }
    if (s.status === 'PENDING') t.pending++;
  }
  const byId = (a, b) => { const x = String(a.restaurant_id), y = String(b.restaurant_id); return x < y ? -1 : x > y ? 1 : 0; };
  let perRows = active;
  let perMore = 0;
  if (active.length > SNAPSHOT_PER_STORE_MAX) {
    perRows = active.slice().sort((a, b) => num(a.registered_at) - num(b.registered_at) || byId(a, b)).slice(0, SNAPSHOT_PER_STORE_MAX);
    perMore = active.length - SNAPSHOT_PER_STORE_MAX;
  }
  const per_store = perRows.slice().sort(byId).map(r => {
    const id = String(r.restaurant_id);
    const lb = r.last_backup_at != null && Number.isFinite(Number(r.last_backup_at)) ? Number(r.last_backup_at) : null;
    const sg = segBy[id] || {};
    const su = sumBy.get(id) || { sub7: 0, appr7: 0, pending: 0 };
    const d = typeof r.district === 'string' && r.district.trim() ? r.district.trim() : null;
    return {
      id, name: String(r.restaurant_name || ''), district: d, registered_at: num(r.registered_at), verified: Number(r.verified) === 1 ? 1 : 0,
      last_backup_at: lb,
      // 머리가 없으면(또는 지금 주인의 머리가 아니면) store_segs에 그 가게가 없다 → 0
      ledger_chars: lb == null ? 0 : num(sg.ledger), sig_chars: lb == null ? 0 : num(sg.sig),
      sub7: su.sub7, appr7: su.appr7, pending: su.pending
    };
  });

  const c = raw.counters || {};
  const cnt = (name) => num(c[name]);
  const counts = raw.counts || {};
  // getStats(/api/admin/stats)가 주는 누적 값 그대로 — 단 feedback 본문 목록은 넣지 않는다(자유 입력 — 스냅샷은 숫자만).
  const totals = {
    restaurants: { current: num(counts.registry_current), total: num(counts.seen_restaurants) },
    institutions_total: num(counts.seen_institutions),
    departments_total: num(counts.seen_departments),
    sends: { total: cnt('sends'), this_month: cnt('sends_' + p.ym) },
    pending: num(counts.pending_all),
    members_total: cnt('members_total'),
    amount_total: cnt('amount_total')
  };
  const otpDayVals = p.otpDays.map(k => cnt(k));
  const otpMonth = Object.keys(c).filter(k => k.startsWith(p.otpMonthPrefix)).reduce((a, k) => a + cnt(k), 0);
  const agency = {
    tokens_active: num(raw.tokens && raw.tokens.active), domains_active: num(raw.tokens && raw.tokens.domains),
    otp_today: otpDayVals[otpDayVals.length - 1], otp_7d: otpDayVals.reduce((a, v) => a + v, 0),
    otp_max_day_7d: Math.max(0, ...otpDayVals), otp_month: otpMonth, otp_budget: otpBudgetOf(env)
  };
  const heads = raw.heads || {}, segs = raw.segs || {}, segL = segs.ledger || {}, segS = segs.sig || {};
  const dbBytes = Number(raw.db_bytes);
  const storage = {
    db_bytes: raw.db_bytes != null && Number.isFinite(dbBytes) && dbBytes > 0 ? dbBytes : null,
    db_limit_bytes: SNAPSHOT_DB_LIMIT_BYTES,
    rows: {
      registry: num(counts.registry), summaries: num(counts.summaries), blobs: num(counts.blobs), backups: num(heads.n),
      backup_segs: num(segL.n), sig_segs: num(segS.n), archives: num(counts.archives), tokens: num(counts.tokens),
      consent: num(counts.consent), feedback: num(counts.feedback), snapshots: num(counts.snapshots)
    },
    backup_chars: num(heads.chars) + num(segL.chars), sig_chars: num(segS.chars)
  };
  // 2026-12: 서버 전체 백업 글자 수(머리·조각·보관 칸 — 쓰기 상한 BACKUP_TOTAL_MAX_CHARS와 같은 정의)와 상한, 70% 경고.
  {
    const totalChars = num(heads.chars) + num(segL.chars) + num(segS.chars) + num(raw.archive_chars);
    const maxChars = envInt(env, 'BACKUP_TOTAL_MAX_CHARS', BACKUP_TOTAL_MAX_CHARS_DEFAULT);
    const ratio = maxChars > 0 ? Math.round((totalChars / maxChars) * 10000) / 10000 : null;
    storage.backup_total_chars = totalChars;
    storage.backup_total_max_chars = maxChars;
    storage.backup_total_ratio = ratio;
    storage.backup_total_warn = ratio != null && ratio >= BACKUP_TOTAL_WARN_RATIO;
    storage.backup_store_max_chars = envInt(env, 'BACKUP_STORE_MAX_CHARS', BACKUP_STORE_MAX_CHARS_DEFAULT);
  }
  const out = {
    v: SNAPSHOT_VERSION, taken_at: now, kind,
    stores, stale, rosters, totals, agency, storage,
    feedback: { d7: num(counts.feedback7), total: num(counts.feedback) },
    admin_actions30: num(counts.admin_actions30),
    diag_rows: diag.length,
    // 2026-12: 오늘(UTC) 새로 만든 가게 수와 하루 상한, 지난 7일 중 옛 출처(nulmaru.github.io) 요청이 있던 날 수.
    security: {
      register_today: cnt(p.counterNames[4]),
      register_daily_max: envInt(env, 'REGISTER_DAILY_MAX', REGISTER_DAILY_MAX_DEFAULT),
      legacy_origin_days_7d: (p.originDays || []).filter(k => cnt(k) > 0).length
    },
    per_store
  };
  if (perMore > 0) out.per_store_more = perMore;
  return out;
}
// 스냅샷 하나 만들어 저장. kind='manual'이면 예전 manual 행을 같은 배치에서 지운다(가장 최근 한 건만).
async function createAdminSnapshot(store, env, kind, now) {
  const params = snapshotParams(now);
  const raw = await store.snapshotGatherRaw(params);
  const snap = buildAdminSnapshot(raw, { now, kind, env, params });
  await store.snapshotSave({ taken_at: now, kind, data: JSON.stringify(snap) });
  return snap;
}
// 다음 일일 정리 회차(UTC 18:17) 가운데 ts보다 **뒤**인 첫 시각(추정 — cron 지연은 반영하지 않는다).
function nextDailyRunAfter(ts) {
  const d = new Date(ts);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), DAILY_CLEANUP_UTC_HOUR, DAILY_CLEANUP_UTC_MINUTE);
  while (t <= ts) t += DAY_MS;
  return t;
}
// 일일 정리 회차에서 부른다: 가장 최근 weekly가 6일 20시간보다 오래됐거나 없으면 하나 만들고, 2년 지난 weekly를 지운다.
// 표가 없으면(마이그레이션 전) 조용히 { skipped:'not_ready' }. 그 밖의 오류는 던진다(호출부가 잡아 다른 정리와 분리).
async function maybeWeeklySnapshot(store, env, now) {
  let last;
  try { last = await store.snapshotLatest('weekly'); }
  catch (e) { if (isSnapshotTableMissing(e)) return { skipped: 'not_ready' }; throw e; }
  let created = false;
  if (!last || now - Number(last.taken_at) > SNAPSHOT_WEEKLY_MIN_GAP_MS) {
    await createAdminSnapshot(store, env, 'weekly', now);
    created = true;
  }
  const pruned = await store.snapshotPruneWeekly(now - SNAPSHOT_WEEKLY_RETENTION_MS);
  return { created, pruned };
}
function parseSnapshotRow(row) {
  let s;
  try { s = JSON.parse(row.data); } catch (_) { return null; }
  return s && typeof s === 'object' ? s : null;
}
function snapshotHistoryItem(row, parsed) {
  const s = parsed !== undefined ? parsed : parseSnapshotRow(row);
  if (!s) return null;
  const g = (o, k) => (o && o[k] != null ? o[k] : null);
  return {
    taken_at: Number(row.taken_at), kind: row.kind,
    stores_active: g(s.stores, 'active'), stores_verified: g(s.stores, 'verified'),
    with_backup: g(s.stores, 'with_backup'), with_sigs: g(s.stores, 'with_sigs'),
    submitted7: g(s.rosters && s.rosters.d7, 'submitted'), headcount7: g(s.rosters && s.rosters.d7, 'headcount'),
    amount7: g(s.rosters && s.rosters.d7, 'amount'), otp_7d: g(s.agency, 'otp_7d'), db_bytes: g(s.storage, 'db_bytes')
  };
}
// 가게별 시계열(2차 계약 A.2). valid = [{row, s}] 오래된 순(이미 읽고 파싱한 weekly — D1 호출을 늘리지 않는다).
// points = 최근 weekly 최대 26개 + (가장 최근 스냅샷이 manual이면) 꼬리. stores = 가장 최근 스냅샷의 per_store 가게(지금 등록된 가게),
// s = points와 같은 길이·순서(그 시점 스냅샷에 가게가 없거나 per_store가 없는 옛 스냅샷이면 null).
function buildStoreSeries(valid, latestRow, latestSnap) {
  const pts = valid.slice(-STORE_SERIES_POINTS_MAX);
  if (latestRow.kind === 'manual' && latestSnap) pts.push({ row: latestRow, s: latestSnap });
  const num = (v) => Number(v) || 0;
  const maps = pts.map(({ s }) => {
    const m = new Map();
    if (Array.isArray(s.per_store)) for (const e of s.per_store) if (e && e.id != null) m.set(String(e.id), e);
    return m;
  });
  const cur = latestSnap && Array.isArray(latestSnap.per_store) ? latestSnap.per_store : [];
  return {
    points: pts.map(({ row }) => ({ taken_at: Number(row.taken_at), kind: row.kind })),
    stores: cur.filter(e => e && e.id != null).map(e => {
      const id = String(e.id);
      return {
        id, name: e.name != null ? String(e.name) : '', district: e.district != null ? e.district : null,
        registered_at: e.registered_at != null ? Number(e.registered_at) : null, verified: Number(e.verified) === 1 ? 1 : 0,
        s: maps.map(m => {
          const x = m.get(id);
          return x ? {
            backup_at: x.last_backup_at != null ? Number(x.last_backup_at) : null,
            ledger_chars: num(x.ledger_chars), sig_chars: num(x.sig_chars), sub7: num(x.sub7), appr7: num(x.appr7), pending: num(x.pending)
          } : null;
        })
      };
    })
  };
}
// GET·refresh 응답 모양: { snapshot, history, store_series, weekly_due_at, server_time } (+ refreshed: 이번 호출이 새로 만들었는가)
async function dashboardResponse(store, latestRow, now, refreshed) {
  const snapshot = parseSnapshotRow(latestRow);
  const weeklyRows = await store.snapshotList('weekly', SNAPSHOT_HISTORY_MAX); // 최근 순
  const valid = weeklyRows.slice().reverse().map(row => ({ row, s: parseSnapshotRow(row) })).filter(x => x.s); // 오래된 순, 깨진 행 제외
  const history = valid.map(x => snapshotHistoryItem(x.row, x.s)).filter(Boolean);
  if (latestRow.kind === 'manual') { const it = snapshotHistoryItem(latestRow, snapshot); if (it) history.push(it); }
  const store_series = buildStoreSeries(valid, latestRow, snapshot);
  const lastWeekly = weeklyRows[0];
  const weekly_due_at = lastWeekly ? nextDailyRunAfter(Number(lastWeekly.taken_at) + SNAPSHOT_WEEKLY_MIN_GAP_MS) : nextDailyRunAfter(now);
  return { snapshot, history, store_series, weekly_due_at, server_time: now, refreshed: !!refreshed };
}

// 공공 음식점 조회서비스 프록시 (지역 필수). 키는 서버 시크릿.
// 기본값: data.go.kr 행정안전부_식품_일반음식점 조회서비스(apis.data.go.kr/1741000/general_restaurants).
// serviceKey 는 반드시 "Decoding(일반)" 키를 사용(URL 재인코딩 이중처리 방지).
function extractRows(data) {
  // data.go.kr 표준: response.body.items.item[]
  const b = data && data.response && data.response.body;
  if (b && b.items) { const it = b.items.item != null ? b.items.item : b.items; return Array.isArray(it) ? it : (it ? [it] : []); }
  // LOCALDATA: result.body.rows[0].row[]
  const ld = data && data.result && data.result.body && data.result.body.rows;
  if (Array.isArray(ld)) return (ld[0] && ld[0].row) || [];
  // 배열 그대로
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.items)) return data.items;
  return [];
}
function pick(r, keys) { for (const k of keys) { if (r[k] != null && String(r[k]).trim() !== '') return String(r[k]); } return ''; }
// 공공 API 한 페이지 호출 → 원본 행 배열. params 는 [키, 값] 배열(값은 여기서 인코딩).
// cond[...] 파라미터명은 브래킷을 리터럴로 유지하고 값만 인코딩(값에 serviceKey +,/,= 포함 가능).
// 공공 API를 기다리는 한도(전체 한 번의 검색·대조 기준). 2026-11-14 실측: 공공 API가 한 응답에 16~75초를
// 쓰는 날이 있다 — 한도가 없으면 사장님은 앱의 20초 제한이 끊을 때까지 멍하니 기다리고, 가게 등록의 실존 대조는
// 그 20초를 넘겨 등록 자체가 실패한다. 15초 안에 답이 없으면 '지금은 안 됨'을 바로 알린다(앱 제한보다 짧게).
const PUBLIC_API_TIMEOUT_MS = 15000;
// 긴 한도(beta.57): 2026-11-14 밤 실측 — 공공 API 응답 52회 중 15초 안은 절반, 25초 안은 약 90%였다.
//   가게 찾기는 한 번 실패하면 앱이 동네 49구역 순회로 넘어가 몇 분이 걸리므로, **새 앱(자체 제한 30초)이
//   `wait=long`으로 요청할 때만** 25초까지 기다린다. 옛 앱(자체 제한 20초)·담당자 웹·직원 앱과 가게 등록의
//   실존 대조는 그대로 15초다(그쪽은 20초 안에 답을 받아야 한다).
const PUBLIC_API_TIMEOUT_LONG_MS = 25000;
function publicApiDeadline(env, long) {
  const ms = Number(env && (long ? env.PUBLIC_API_TIMEOUT_LONG_MS : env.PUBLIC_API_TIMEOUT_MS));
  return Date.now() + (Number.isFinite(ms) && ms > 0 ? ms : (long ? PUBLIC_API_TIMEOUT_LONG_MS : PUBLIC_API_TIMEOUT_MS));
}
function publicApiTimeoutError() { const e = new Error('공공API 응답 시간 초과'); e.code = 'public_api_timeout'; return e; }
// deadline(절대 시각 ms)을 주면 그때까지만 기다린다. 응답 머리뿐 아니라 본문 읽기까지 같은 한도 안이다.
// base(선택): 조회서비스 주소. 없으면 일반음식점(env.PUBLIC_API_BASE 또는 기본값) — 이름·우편번호 검색은 늘 이쪽이다.
async function fetchPublicRows(env, extraParams, deadline, base) {
  const key = env.PUBLIC_API_KEY || env.LOCALDATA_KEY;
  if (!key) throw new Error('PUBLIC_API_KEY 미설정');
  base = base || env.PUBLIC_API_BASE || 'https://apis.data.go.kr/1741000/general_restaurants/info';
  const params = [['serviceKey', key], ['returnType', 'json']].concat(extraParams);
  const qs = params.map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const left = (deadline || publicApiDeadline(env)) - Date.now();
  if (left <= 0) throw publicApiTimeoutError();
  const ctl = new AbortController();
  let timer = null;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => { try { ctl.abort(); } catch (_) {} reject(publicApiTimeoutError()); }, left); });
  const work = (async () => {
    const res = await fetch(base + '?' + qs, { signal: ctl.signal });
    if (!res.ok) throw new Error('공공API HTTP ' + res.status);
    return res.json();
  })();
  work.catch(() => {}); // 한도가 먼저 끝난 뒤 늦게 오는 거절이 '처리 안 된 거절'로 남지 않게
  let data;
  try { data = await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
  const hdr = data && data.response && data.response.header;
  if (hdr && hdr.resultCode != null && !['0', '00'].includes(String(hdr.resultCode)))
    throw new Error('공공API 오류: ' + (hdr.resultMsg || hdr.resultCode));
  return extractRows(data);
}
// 원본 행 → 앱이 쓰는 형태. kw 가 있으면 상호 부분일치로 우리 쪽에서 거른다(한글 필터는 서버에서 수행).
// 대조는 등록 대조와 같은 정규화(NFC + 공백·괄호 제거)를 거친다 — 사장님이 "도쿄 오므라이스"라고
// 띄어 써도 "도쿄오므라이스"가 나오게.
function mapStoreRows(rows, kw) {
  const key = normalizeStoreName(kw);
  return rows
    .map(r => ({
      // 행정안전부_식품_일반음식점 조회서비스 실제 필드 우선, LOCALDATA 변형 후순위
      restaurant_id: pick(r, ['MNG_NO', 'mgtNo', 'MGTNO', '관리번호']),
      name: pick(r, ['BPLC_NM', 'bplcNm', 'BPLCNM', '사업장명']),
      address: pick(r, ['ROAD_NM_ADDR', 'LOTNO_ADDR', 'rdnWhlAddr', 'siteWhlAddr', '소재지전체주소']),
      status: pick(r, ['SALS_STTS_NM', 'DTL_SALS_STTS_NM', 'trdStateNm', '영업상태명']),
      category: pick(r, ['BZSTAT_SE_NM', 'SNTTN_BZSTAT_NM']),
      region_code: pick(r, ['OPN_ATMY_GRP_CD']),
      // 온보딩 1/3에서 가게를 고르면 전화번호까지 자동으로 채워 주기 위한 필드(사장님이 수정 가능).
      tel: pick(r, ['TELNO', 'LOCP_TEL_NO', 'SITE_TEL_NO', 'siteTel', 'LOCPLC_TEL_NO', '소재지전화']),
      zip: pick(r, ['ROAD_NM_ZIP', 'LCTN_ZIP'])
    }))
    .filter(r => r.restaurant_id && r.name)
    .filter(r => !r.status.includes('폐업'))   // 영업 중인 곳만
    .filter(r => !key || normalizeStoreName(r.name).includes(key));
}
// 우편번호 검색 시 훑는 최대 페이지 수(100건/페이지). 도로명 우편번호 하나에 딸린 음식점은
// 대개 100~300곳이라 3페이지면 충분하고, Workers 서브요청 한도(무료 50)에도 여유가 있다.
const ZIP_MAX_PAGES = 3;
async function defaultSearch(env, region, q, zip, opts) {
  // data.go.kr 행정안전부_식품_일반음식점 조회서비스 /info 오퍼레이션.
  // cond[OPN_ATMY_GRP_CD::EQ]=개방자치단체코드(지역), cond[ROAD_NM_ZIP::EQ]=도로명 우편번호,
  // cond[BPLC_NM::LIKE]=사업장명.
  //
  // ⚠️ 2026-08-08 확인: 공공 API가 **조건값에 한글이 들어가면 무조건 0건**을 돌려준다
  //    (resultCode "0"/정상 + totalCount 0). UTF-8·EUC-KR·이중 인코딩 모두 동일하고, 같은
  //    조건에 ASCII 값을 넣으면 정상 동작하므로 우리 쪽 인코딩 문제가 아니라 상대 서비스 회귀다.
  //    따라서 **상호(한글) 조건은 서버가 밀어 넣어도 소용이 없다** — ASCII로 좁힐 수 있는
  //    우편번호(ROAD_NM_ZIP)·지역코드(OPN_ATMY_GRP_CD)로 후보를 받아 상호는 여기서 거른다.
  //    상호 조건은 그대로 남겨 둔다(상대가 고치면 자동으로 다시 빨라진다).
  const zipKey = String(zip == null ? '' : zip).replace(/\D/g, '');
  if (zipKey) {
    const zipParam = env.PUBLIC_API_ZIP_PARAM || 'cond[ROAD_NM_ZIP::EQ]';
    const rows = [];
    const deadline = publicApiDeadline(env, !!(opts && opts.long)); // 페이지를 여러 장 받아도 전체 한도는 하나
    for (let page = 1; page <= ZIP_MAX_PAGES; page++) {
      const got = await fetchPublicRows(env, [[zipParam, zipKey], ['pageNo', String(page)], ['numOfRows', '100']], deadline);
      rows.push(...got);
      if (got.length < 100) break;
    }
    return mapStoreRows(rows, q);
  }
  const regionParam = env.PUBLIC_API_REGION_PARAM || 'cond[OPN_ATMY_GRP_CD::EQ]';
  const nameParam = env.PUBLIC_API_NAME_PARAM || 'cond[BPLC_NM::LIKE]';
  const extra = [['pageNo', '1'], ['numOfRows', '100']];
  if (region) extra.push([regionParam, region]);
  if (q) extra.push([nameParam, q]);
  return mapStoreRows(await fetchPublicRows(env, extra, publicApiDeadline(env, !!(opts && opts.long))), q);
}
// 실존 확인에 쓰는 조회서비스를 관리번호 가운데 번호(업종)로 고른다(2026-12, 카페·빵집 등록 — S1 실측).
//   101 일반음식점 · 104 휴게음식점(카페 등) · 121 제과점영업(빵집). 응답 칸 이름(MNG_NO·BPLC_NM …)과 조건(cond[MNG_NO::EQ])은 같다.
//   env로 업종별 주소를 덮어쓸 수 있다(하니스·대체 주소): PUBLIC_API_BASE_101(없으면 PUBLIC_API_BASE)·PUBLIC_API_BASE_104·PUBLIC_API_BASE_121.
//   표에 없는 가운데 번호는 null → '판정 불가'(지금 원칙 그대로 — 등록은 허용, verified=0).
const PUBLIC_API_KIND_BASES = {
  '101': 'https://apis.data.go.kr/1741000/general_restaurants/info',
  '104': 'https://apis.data.go.kr/1741000/rest_cafes/info',
  '121': 'https://apis.data.go.kr/1741000/bakeries/info'
};
function publicApiBaseForId(env, id) {
  const m = /^\d{7}-(\d{3})-/.exec(String(id || ''));
  if (!m || !PUBLIC_API_KIND_BASES[m[1]]) return null;
  const k = m[1];
  if (k === '101') return (env && (env.PUBLIC_API_BASE_101 || env.PUBLIC_API_BASE)) || PUBLIC_API_KIND_BASES[k];
  return (env && env['PUBLIC_API_BASE_' + k]) || PUBLIC_API_KIND_BASES[k];
}
// 공개ID(관리번호 MNG_NO)로 한 곳만 조회 — 값이 ASCII라 위 한글 조건 장애의 영향을 받지 않는다.
// 반환: 행 객체 | null(실존하지 않음) | undefined(판정 불가 — 장애·키 미설정·모르는 업종 번호)
// 2026-12: 값을 다듬지 않는다(앞뒤 공백을 떼면 다른 저장 키가 같은 가게로 대조된다). 관리번호 모양이 아니면 '없음'.
async function lookupStoreById(env, restaurant_id) {
  const idParam = env.PUBLIC_API_ID_PARAM || 'cond[MNG_NO::EQ]';
  const id = typeof restaurant_id === 'string' ? restaurant_id : '';
  if (!RESTAURANT_ID_RE.test(id)) return null;
  const base = publicApiBaseForId(env, id);
  if (!base) return undefined; // 모르는 업종 번호 — 판정 불가
  let rows;
  try {
    rows = await fetchPublicRows(env, [[idParam, id], ['pageNo', '1'], ['numOfRows', '5']], undefined, base);
  } catch (_) {
    return undefined; // 공공 API 장애·키 미설정·타임아웃 — 가용성 우선
  }
  const list = mapStoreRows(rows, '');
  const row = list.find(x => String(x.restaurant_id) === id);
  if (row) return row;
  // 폐업이라 걸러졌는지, 정말 없는지 구분: 원본 행에 관리번호가 있으면 실존은 한다.
  if (rows.some(r => String(pick(r, ['MNG_NO', 'mgtNo', 'MGTNO', '관리번호'])) === id)) return undefined;
  return null;
}

// ── 가게 등록 강화(F-01): 공공데이터로 실존·이름 대조 ──
// 사업장명 비교용 정규화: NFC + 모든 공백 제거 + 괄호류 제거(공공데이터의 "정식김밥(본점)"과
// 앱이 보낸 "정식김밥 (본점)"이 같은 값으로 취급되게). 그 밖의 문자는 건드리지 않는다.
function normalizeStoreName(v) {
  return String(v == null ? '' : v).normalize('NFC').replace(/[\s()[\]{}（）［］｛｝]/g, '');
}
// 공공 API 검색 키워드: 상호의 첫 토큰(공백·괄호 앞까지)만 쓴다. 공공데이터는 부분 일치(LIKE)로
// 찾으므로, 앱이 보낸 "진짜식당 (본점)"을 통째로 넣으면 저장값 "진짜식당(본점)"과 공백 차이만으로
// 0건이 나온다 — 첫 토큰으로 넓게 찾고 대조는 정규화 후 전체 이름으로 한다.
function storeSearchKeyword(name) {
  const s = String(name == null ? '' : name).normalize('NFC').trim();
  const head = s.split(/[\s()[\]{}（）［］｛｝]/).filter(Boolean)[0] || '';
  return head.length >= 2 ? head : s;
}
// 반환값 3분기:
//   'ok'       — 공공데이터에 그 restaurant_id가 있고 사업장명도 일치
//   'mismatch' — 조회는 성공했는데 그 id가 없거나 이름이 다름 → 등록 거부(400 store_not_found)
//   'unknown'  — 공공 API 장애·키 미설정·결과 잘림 등으로 판정 불가 → **등록을 막지 않고**
//                verified=0으로 표시(가용성 우선 — 공공 API가 죽었다고 신규 가게가 못 쓰면 안 된다)
// 배포된 실서버를 검사하는 라이브 스모크(harness/phase2.live.mjs)용 예약 접두사.
// 실제 가게 id로 스모크를 돌리면 그 자체가 "가게 선점"이 되어버리므로, 진단용 id는
// 실존 대조를 건너뛰되(verified=0) 담당자 목록(/api/registered-list)에서는 제외한다.
// 공개 mgtNo 형식이 아니므로 이 접두사를 악용해도 가로챌 실제 가게가 없다.
const DIAG_ID_PREFIX = '__diag_';
const isDiagId = (id) => String(id == null ? '' : id).startsWith(DIAG_ID_PREFIX);

// 조각 번호 검사(정수 0..999). JSON 숫자만 받는다("3" 같은 문자열·3.5·음수는 거절).
function validSegNo(v) { return Number.isInteger(v) && v >= 0 && v <= MAX_SEG_NO; }
// 다른 열쇠 인수(beta.55 E-2) 이전의 백업인가 — 인수 시각보다 먼저 쓰인 머리·조각은 새 주인의 것이 아니다.
function takeoverCutoff(reg) { return reg && reg.taken_over_at != null ? Number(reg.taken_over_at) : 0; }
function isPreTakeover(row, reg) { const t = takeoverCutoff(reg); return !!t && Number(row.updated_at) < t; }

async function verifyStoreIdentity(env, restaurant_id, restaurant_name) {
  if (isDiagId(restaurant_id)) return 'unknown'; // 진단용 id — 등록 허용, verified=0
  // 상호가 비어 있으면 대조 자체가 성립하지 않는다 — 조건 없는 전체 조회를 날리지 않고
  // 곧바로 '판정 불가'로 둔다(등록은 허용하되 verified=0).
  if (!String(restaurant_name == null ? '' : restaurant_name).trim()) return 'unknown';
  // 커스텀 검색기(테스트 목·대체 데이터원)가 주입돼 있으면 기존 이름 검색 경로를 그대로 쓴다.
  if (env.searchRestaurants) {
    let list;
    try {
      list = await env.searchRestaurants(env, '', storeSearchKeyword(restaurant_name));
    } catch (_) {
      return 'unknown'; // 공공 API 장애·키 미설정·타임아웃 — 가용성 우선
    }
    if (!Array.isArray(list)) return 'unknown';
    const row = list.find(x => x && String(x.restaurant_id) === String(restaurant_id));
    if (row) return normalizeStoreName(row.name) === normalizeStoreName(restaurant_name) ? 'ok' : 'mismatch';
    // 이름 검색 결과가 한 페이지(numOfRows=100)를 가득 채웠다면 뒤쪽에 잘렸을 수 있다 —
    // 흔한 상호(예 "김밥천국")에서 정상 가게를 오탐 거부하지 않도록 판정 불가로 둔다.
    if (list.length >= 100) return 'unknown';
    return 'mismatch';
  }
  // 실서비스 경로: 관리번호(ASCII) 정확 일치로 한 곳만 조회한다. 상호(한글) 조건 검색이
  // 상대 서비스 장애로 0건이 되는 상황에서도 이 대조는 그대로 동작한다.
  const row = await lookupStoreById(env, restaurant_id);
  if (row === undefined) return 'unknown';  // 판정 불가 — 가용성 우선(등록 허용, verified=0)
  if (row === null) return 'mismatch';      // 공공데이터에 없는 공개ID
  return normalizeStoreName(row.name) === normalizeStoreName(restaurant_name) ? 'ok' : 'mismatch';
}

export async function handle(request, env, store) {
  const url = new URL(request.url);
  const path = url.pathname;
  const j = (body, status = 200) => json(env, request, body, status);
  // 비식별 집계 통계 증가(베스트 에포트): 실패해도 본 기능이 깨지지 않도록 삼켜서 처리하며,
  // 개인정보(직원명·개인금액·이메일)는 절대 기록·로깅하지 않는다(조직정보·공개ID·누적 카운터만).
  const bumpStats = async (fn) => { try { await fn(); } catch (_) { /* 집계 실패 무시(개인정보 로깅 금지) */ } };
  // 요청 본문(JSON 객체) 읽기(2026-12): 깨진 JSON·객체가 아닌 본문은 400 invalid_json(예전에는 500 internal).
  // 파싱 오류 메시지에는 본문 일부가 들어 있을 수 있어 로그로 흘리지 않는다(바깥 catch가 code만 보고 답한다).
  const readJson = async () => {
    let v;
    try { v = await request.json(); } catch (_) { throw Object.assign(new Error('invalid_json'), { code: 'invalid_json' }); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('invalid_json'), { code: 'invalid_json' });
    return v;
  };
  const authMode = effectiveAuthMode(env, url);
  // 옛 출처(https://nulmaru.github.io)에서 오는 요청이 아직 있는지 하루 단위로 센다(2026-12, 보안 점검 21번 — 허용 목록에서
  // 빼기 전 근거 모으기). 같은 isolate에서는 하루 한 번만 쓴다(저장 횟수를 늘리지 않게). 값은 '그날 본 적 있음'뿐이다.
  if (request.headers.get('Origin') === LEGACY_ORIGIN) {
    const day = utcDay(Date.now());
    if (legacyOriginNotedDay !== day) { legacyOriginNotedDay = day; await bumpStats(async () => { await store.incrCounter('origin_legacy_' + day, 1); }); }
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...CORS(env, request) } });
  if (!checkRateLimit(request)) return j({ error: 'rate_limited' }, 429);
  // 연락처 크롤링 완화(감사 항목 3): public-key 조회만 더 낮은 한도로 추가 제한.
  if (path === '/api/public-key' && request.method === 'GET' && !checkPublicKeyRateLimit(request))
    return j({ error: 'rate_limited' }, 429);
  // 등록 음식점 지역별 조회도 동일한 강화 한도(분당 20)로 별도 제한.
  if (path === '/api/registered-list' && request.method === 'GET' && !checkRegisteredListRateLimit(request))
    return j({ error: 'rate_limited' }, 429);
  // 소유 증명 챌린지 발급도 동일한 강화 한도(분당 20, 독립 카운터).
  if ((path === '/api/challenge' || path === '/api/ledger-archive/challenge') && request.method === 'POST' && !checkChallengeRateLimit(request))
    return j({ error: 'rate_limited' }, 429);
  // OTP 요청은 이메일 발송(외부 비용·수신자 괴롭힘)로 이어지므로 IP당 시간당 5회로 더 낮게 제한.
  // beta.55(D-3): 사무실 NAT를 함께 쓰는 담당자들은 이 한도에 최대 1시간 막힐 수 있다 — 담당자 웹이
  // "1분 뒤"가 아니라 정확한 안내를 하도록 scope('ip')와 retry_after_s(남은 초)를 함께 싣는다.
  // error 값은 예전과 같은 'rate_limited'다(기존 클라이언트 호환).
  if (path === '/api/agency/request-otp' && request.method === 'POST') {
    const st = otpIpRateLimitState(request);
    if (!st.ok) return j({ error: 'rate_limited', scope: 'ip', retry_after_s: st.retry_after_s }, 429);
  }

  try {
    if (path === '/api/register-key' && request.method === 'POST') {
      const b = await readJson();
      if (!b.restaurant_id || !b.public_key) return j({ error: 'restaurant_id·public_key 필요' }, 400);
      if (!validRestaurantId(b.restaurant_id)) return j({ error: 'invalid_restaurant_id' }, 400);
      const restaurant_id = String(b.restaurant_id);
      const restaurant_name = String(b.restaurant_name || '');
      const public_key = String(b.public_key);
      // district(선택): 관할 지역(공개 사업장 정보, 예 "서울특별시 광진구"). 개인정보 아님(§0 허용).
      // 길이 제한은 원문 기준으로 검사한 뒤 정규화해 저장한다(저장값을 항상 "{시도} {시군구}" 정규형으로
      // 유지 → 조회의 정확 일치가 성립).
      const districtRaw = b.district != null ? String(b.district) : '';
      const district = normalizeDistrict(districtRaw);
      if (tooLong(restaurant_id, MAX_STR) || tooLong(restaurant_name, MAX_STR) || tooLong(public_key, MAX_PUBKEY) || tooLong(districtRaw, MAX_DISTRICT))
        return j({ error: '입력 길이 초과' }, 400);
      // beta.55(E-2c): 열리지 않는 공개키는 어떤 경로(최초·재등록·인수)로도 저장하지 않는다.
      if (!(await validRsaPublicKey(public_key))) return j({ error: 'invalid_public_key' }, 400);
      // 침묵 덮어쓰기 방지: 이미 등록된 restaurant_id에 '다른' 공개키로 재등록하려면
      // 기존 키 소유를 증명(챌린지-응답)해야 한다. 동일 키 재등록은 앱 재시도(네트워크 실패 등)일
      // 수 있으므로 인증 없이 200(멱등). 최초 등록은 선착순으로 인증 불요.
      // 어느 재등록 경로든 district가 오면 갱신한다(레거시/미채움 등록분을 앱 재등록으로 채울 수 있게).
      const existing = await store.getPublicKey(restaurant_id);
      // 2026-12: 새로 등록·교체되는 열쇠는 앱이 만드는 모양(2048비트 이상·공개 지수 65537)만. 같은 열쇠 재등록은 그대로 받는다.
      if (!(existing && existing.public_key === public_key) && !strictRsaPublicKey(public_key))
        return j({ error: 'invalid_public_key' }, 400);
      // beta.60(S-10): 상호가 비어 있으면 실존 대조가 성립하지 않는다(예전에는 '판정 불가'로 보고 verified=0 등록을
      // 허용해, 아무 id·자기 키로 대조 없이 가게를 만들 수 있었다). 최초 등록·다른 열쇠 인수에서는 400으로 거절한다.
      // 앱은 검색 결과(상호가 있는 행만)에서 고른 가게만 등록하므로 빈 상호를 보내는 경로가 없다.
      // 같은 열쇠의 재등록(관할 치유·되돌리기)에서는 빈 상호를 '상호를 바꾸지 않음'으로 본다.
      const nameGiven = !!restaurant_name.trim();
      // 소유 증명 토큰은 1회용이라 한 요청에서 한 번만 소비한다(관할 변경·되돌리기가 같은 토큰을 함께 쓴다).
      let authState = null;
      const ensureAuth = async () => {
        if (authState === null) authState = b.auth_token ? await verifyAuth(store, restaurant_id, b.auth_token) : false;
        return authState;
      };
      if (existing) {
        const deregistered = existing.deregistered_at != null;
        if (existing.public_key === public_key) {
          // district 갱신 권한(F5): **이미 값이 있는데 다른 값으로 바꾸는 것**만 소유 증명을 요구한다.
          // 공개키는 공개값이라 누구나 같은 키로 멱등 재등록 요청을 만들 수 있는데, 그것만으로
          // 관할이 바뀌면 남이 그 가게를 엉뚱한 구의 담당자 목록으로 옮길 수 있다(오배송 경로).
          // 반대로 저장값이 비어 있으면(레거시·미채움) 무인증 갱신을 유지한다 — 치유 경로를 막으면
          // 구버전 등록분이 영원히 담당자 목록에 뜨지 않는다(§4.6의 자기치유 목적).
          if (district) {
            const currentDistrict = normalizeDistrict(existing.district || '');
            if (currentDistrict && currentDistrict !== district) {
              if (!(await ensureAuth())) return j({ error: 'auth_required' }, 401);
            }
          }
          // 해제 상태에서 같은 열쇠로 다시 등록하면 '되돌리기'다(30일 휴지통, §4.12) — 서버 원장 백업·연락처가 그대로 살아난다.
          // beta.60(S-8): **소유 증명이 필요하다.** 예전에는 "같은 공개키 = 같은 기기"로 보고 인증 없이 받았지만 공개키는
          // 공개값이라(담당자 화면·/api/public-key), 남이 그 키를 복사해 해제를 취소하고 상호를 바꾸고 운영자 휴지통 조치를
          // 풀 수 있었다. 토큰이 없으면 구버전 앱 호환(reactivateCompatOn)으로 '예전 상태 그대로 되돌리기'만 받는다.
          if (deregistered) {
            const deregAt = Number(existing.deregistered_at);
            const nameChanged = nameGiven && normalizeStoreName(restaurant_name) !== normalizeStoreName(existing.restaurant_name || '');
            if (b.auth_token) {
              if (!(await ensureAuth())) return j({ error: 'auth_required' }, 401);
            } else if (!reactivateCompatOn(env) || nameChanged || await store.wasAdminDeregistered(restaurant_id, deregAt)) {
              return j({ error: 'auth_required' }, 401);
            }
            // 상호를 바꾸면 최초 등록처럼 공공데이터 실존·상호를 다시 대조한다(mismatch → 400, 확인되면 verified=1).
            // 판정 불가(공공 API 시간 초과·장애)면 **기존 verified를 그대로 둔다**(undefined → COALESCE 유지) — 이미 1이던
            // 가게가 느린 날 하루 때문에 '미확인' 할당량(250행·1,200만 자)으로 떨어지지 않게(beta.60 검증 보완).
            let verifiedNew;
            if (nameChanged) {
              const v = await verifyStoreIdentity(env, restaurant_id, restaurant_name);
              if (v === 'mismatch') return j({ error: 'store_not_found' }, 400);
              if (v === 'ok') verifiedNew = 1;
            }
            // 처음 읽은 상태(같은 키·같은 해제 시각)가 그대로일 때만 되돌린다 — 그 사이 다른 열쇠가 인수했으면 409.
            const back = await store.reactivateKey({
              restaurant_id, public_key, expect_deregistered_at: deregAt,
              restaurant_name: nameGiven ? restaurant_name : String(existing.restaurant_name || ''),
              district: district || null, verified: verifiedNew
            });
            if (!back) return j({ error: 'state_conflict' }, 409);
            return j({ ok: true, reactivated: true });
          }
          if (district) await store.setDistrict(restaurant_id, district);
          return j({ ok: true });
        }
        if (deregistered) {
          // 해제된 가게를 '다른 열쇠'로 등록하는 것은 재등록이 아니라 **선착순 신규 등록**이다
          // (예전의 하드 삭제와 같은 취급 — 폐업 후 다른 사장님이 같은 자리를 인수하는 경로).
          // 따라서 최초 등록과 동일하게 공공데이터 실존·상호를 대조하고, 옛 연락처는 그 시점에 지운다
          // (다음 주인이 이전 주인의 연락처를 물려받지 않게).
          //
          // beta.55(E-2): **운영자가 휴지통에 넣은 가게는 7일간 다른 열쇠로 인수할 수 없다**(409 takeover_locked).
          //   ADMIN_TOKEN이 새면 "휴지통 → 곧바로 자기 열쇠로 인수"가 한 번에 가능했다. 7일이면 원래
          //   사장님이 앱을 열어 같은 열쇠로 되살릴(재등록 = 되돌리기) 시간이 충분하다.
          //   사장님 스스로의 해제(/api/deregister — 소유 증명 필요)는 잠그지 않는다(폐업·양도 경로).
          // beta.60(S-5, 결정 3-가): 인수 순간 옛 주인의 백업(머리+조각)과 **옛 공개키**를 보관 칸(ledger_backup_archive)으로
          //   옮긴다 — 새 주인의 업로드·삭제는 보관 칸에 닿지 않는다. 옛 열쇠 소유자는 해제 시각부터 30일 동안
          //   /api/ledger-archive/*로 **읽기만** 할 수 있고(옛 개인키 소유 증명), 30일 뒤 cron이 지운다.
          // beta.60(S-7): 처음 읽은 상태(해제 시각·옛 키)가 그대로일 때만 인수한다 — 공공 API 대조를 기다리는 사이 원래
          //   주인이 되돌렸거나 다른 인수가 먼저 끝났으면 409 takeover_conflict(아무것도 바꾸지 않는다).
          // beta.60(S-6): 인수와 같은 트랜잭션에서 그 가게의 미사용 챌린지를 지운다(옛 열쇠로 미리 받아 둔 토큰 무효).
          if (!nameGiven) return j({ error: 'store_name_required' }, 400);
          const deregAt = Number(existing.deregistered_at);
          if (Date.now() - deregAt < ADMIN_TAKEOVER_LOCK_MS && await store.wasAdminDeregistered(restaurant_id, deregAt)) {
            return j({ error: 'takeover_locked', locked_until: deregAt + ADMIN_TAKEOVER_LOCK_MS }, 409);
          }
          const verdictTakeover = await verifyStoreIdentity(env, restaurant_id, restaurant_name);
          if (verdictTakeover === 'mismatch') return j({ error: 'store_not_found' }, 400);
          const nowTk = Date.now();
          const moved = await store.takeoverKey({
            restaurant_id, restaurant_name, public_key, registered_at: nowTk, taken_over_at: nowTk,
            district: district || null, verified: verdictTakeover === 'ok' ? 1 : 0,
            archive_id: uuid(),
            expect: { deregistered_at: deregAt, public_key: existing.public_key, taken_over_at: existing.taken_over_at != null ? Number(existing.taken_over_at) : null }
          });
          if (!moved) return j({ error: 'takeover_conflict' }, 409);
          return j({ ok: true });
        }
        if (!(await ensureAuth())) return j({ error: 'auth_required' }, 401);
        // 다른 열쇠로 교체(소유 증명 통과). beta.60: 상호를 바꾸면 실존 대조를 다시 하고(S-8과 같은 규칙),
        // 처음 읽은 키가 그대로일 때만 바꾸며(S-7), 같은 트랜잭션에서 미사용 챌린지를 지운다(S-6).
        const nameChangedU = nameGiven && normalizeStoreName(restaurant_name) !== normalizeStoreName(existing.restaurant_name || '');
        // 판정 불가면 기존 verified 유지(위 되돌리기와 같은 규칙 — undefined는 updateKey가 건드리지 않는다).
        let verifiedU;
        if (nameChangedU) {
          const v = await verifyStoreIdentity(env, restaurant_id, restaurant_name);
          if (v === 'mismatch') return j({ error: 'store_not_found' }, 400);
          if (v === 'ok') verifiedU = 1;
        }
        const swapped = await store.updateKey({
          restaurant_id, public_key, registered_at: Date.now(), expect_public_key: existing.public_key,
          restaurant_name: nameGiven ? restaurant_name : String(existing.restaurant_name || ''), verified: verifiedU
        });
        if (!swapped) return j({ error: 'state_conflict' }, 409);
        if (district) await store.setDistrict(restaurant_id, district);
        return j({ ok: true });
      }
      if (!nameGiven) return j({ error: 'store_name_required' }, 400);
      // 최초 등록(선점) 강화(F-01): 공공데이터로 실존·이름을 대조한다. 아무나 남의 가게
      // restaurant_id를 먼저 등록해 담당자 전송을 가로채는 '가게 선점'의 1차 방어선이다
      // (2차는 담당자-사장님 간 열쇠 지문 확인 §4.8). 공공 API가 답하지 않으면(장애·키 미설정)
      // 등록을 막지 않고 verified=0으로 표시만 한다 — 가용성 우선.
      const verdict = await verifyStoreIdentity(env, restaurant_id, restaurant_name);
      if (verdict === 'mismatch') return j({ error: 'store_not_found' }, 400);
      // 2026-12(C14): 새 가게 행을 만드는 등록만 하루 상한으로 센다(같은 열쇠 재등록·되돌리기·인수는 위에서 이미 끝났다).
      // 진단용 id는 세지 않는다. 대조를 통과한 뒤에 한 칸 예약하고, 저장이 실패하면 되돌린다.
      //   보완(V1): ① 진단용 id는 따로 하루 REGISTER_DIAG_DAILY_MAX(기본 20)곳 ② 한 IP가 전체 예산을 다 쓰지 못하게 IP당 하루
      //   REGISTER_IP_DAILY_MAX(기본 5)곳을 전체 상한보다 **먼저** 건다. IP는 저장하지 않는다 — 날짜(+서버 비밀값)를 섞은 해시 앞 16자로
      //   하루짜리 카운터 이름을 만들고, 다음 정리 회차가 지운다. 거절은 429 register_daily_limit + scope('ip'|'all').
      const nowReg = Date.now(), regDay = utcDay(nowReg);
      const held = [];
      const releaseHeld = async () => { for (const k of held) { try { await store.releaseCounter(k); } catch (_) { /* 보수적으로 센 셈 */ } } };
      if (isDiagId(restaurant_id)) {
        const diagMax = envInt(env, 'REGISTER_DIAG_DAILY_MAX', REGISTER_DIAG_DAILY_MAX_DEFAULT);
        const k = 'reg_diag_' + regDay;
        if (diagMax <= 0 || !(await store.reserveCounter(k, diagMax))) return j({ error: 'register_daily_limit', max: diagMax, scope: 'all' }, 429);
        held.push(k);
      } else {
        const ip = request.headers.get('CF-Connecting-IP');
        if (ip) {
          const ipMax = envInt(env, 'REGISTER_IP_DAILY_MAX', REGISTER_IP_DAILY_MAX_DEFAULT);
          const k = 'reg_ip_' + regDay + '_' + (await dayHash(env, 'reg-ip', regDay, ip)).slice(0, 16);
          if (ipMax <= 0 || !(await store.reserveCounter(k, ipMax))) return j({ error: 'register_daily_limit', max: ipMax, scope: 'ip' }, 429);
          held.push(k);
        }
        const regMax = envInt(env, 'REGISTER_DAILY_MAX', REGISTER_DAILY_MAX_DEFAULT);
        const k = 'reg_new_' + regDay;
        if (regMax <= 0 || !(await store.reserveCounter(k, regMax))) { await releaseHeld(); return j({ error: 'register_daily_limit', max: regMax, scope: 'all' }, 429); }
        held.push(k);
      }
      try {
        await store.registerKey({
          restaurant_id, restaurant_name, public_key, registered_at: nowReg,
          district: district || null, verified: verdict === 'ok' ? 1 : 0
        });
      } catch (e) {
        await releaseHeld();
        throw e;
      }
      // 비식별 집계: 신규 등록된 음식점 공개ID(LOCALDATA mgtNo — 공개값)만 기록, 누적 등록 카운터 +1.
      await bumpStats(async () => {
        await store.noteRestaurant(restaurant_id);
        await store.incrCounter('registrations', 1);
      });
      return j({ ok: true });
    }

    if (path === '/api/public-key' && request.method === 'GET') {
      const id = url.searchParams.get('restaurant_id') || '';
      // 모양이 틀린 식별번호는 '없는 가게'와 같은 답(2026-12).
      const row = validRestaurantId(id) ? await store.getPublicKey(id) : null;
      // 해제(휴지통) 상태는 '없는 것'과 같이 보인다 — 담당자가 해제한 가게로 명단을 보낼 수
      // 없어야 하기 때문이다(행은 30일 남지만 외부에 노출되지 않는다, §4.12).
      if (!row || row.deregistered_at != null) return j({ error: '등록된 공개키 없음' }, 404);
      return j({
        restaurant_id: row.restaurant_id, public_key: row.public_key,
        contact: { kakao_link: row.contact_kakao || null, email: row.contact_email || null }
      });
    }

    // 소유 증명 챌린지 발급. 등록된 공개키로 무작위 토큰을 봉인해 돌려주고,
    // 해시만 서버에 5분 보관한다(평문 토큰은 저장하지 않음).
    if (path === '/api/challenge' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      if (tooLong(restaurant_id, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      const row = validRestaurantId(restaurant_id) ? await store.getPublicKey(restaurant_id) : null;
      if (!row) return j({ error: '등록된 공개키 없음' }, 404);
      // 저장 남용 방어: 삽입 전에 만료분을 먼저 지우고, 미만료 챌린지가 상한(5)에 차 있으면
      // 가장 오래된 것부터 지워 새 1건이 들어갈 자리를 만든다(beta.55 E-1 — 예전엔 429 거절이라
      // 무인증 호출 5번으로 사장님 인증을 막을 수 있었다). 행 수는 여전히 최대 5다.
      // 남는 위험: 공격자가 '발급~소비' 사이(수백 ms)에 5건을 더 발급하면 그 1건이 밀려날 수 있다 —
      // IP당 분당 20회 한도가 그 속도를 늦추고, 앱은 401이면 챌린지를 다시 받아 재시도한다.
      const nowChal = Date.now();
      await store.deleteExpiredChallenges(restaurant_id, nowChal);
      const openChal = await store.countOpenChallenges(restaurant_id, nowChal);
      if (openChal >= MAX_OPEN_CHALLENGES)
        await store.deleteOldestChallenges(restaurant_id, nowChal, openChal - MAX_OPEN_CHALLENGES + 1);
      const token_b64 = randomB64(32);
      const token_hash = await sha256hex(token_b64);
      // beta.60(S-6): 챌린지는 **발급 당시의 공개키**(pk)에 묶인다. 소비할 때 그 가게의 현재 공개키와 같아야 한다 —
      // 키 교체·인수와 발급이 엇갈려 옛 키로 봉인된 토큰이 키가 바뀐 뒤 들어오는 경로를 닫는다(교체 시 삭제와 짝).
      await store.createChallenge({ restaurant_id, token_hash, expires_at: nowChal + 5 * 60 * 1000, pk: row.public_key });
      const challenge_ct = await encryptChallenge(row.public_key, token_b64);
      return j({ challenge_ct });
    }

    // ── 인수된 가게의 옛 백업 보관 칸(beta.60 S-5, PROTOCOL §4.14) — 옛 열쇠 소유자 **읽기 전용** ──
    // 다른 열쇠가 해제된 가게를 인수하면 옛 주인의 백업(머리+조각)과 옛 공개키가 보관 칸으로 옮겨진다. 옛 주인은
    // 해제 시각부터 30일 동안 자기 옛 개인키로 소유를 증명하고 읽기만 할 수 있다. 쓰기·삭제·등록 변경 경로는 없다.
    // 토큰은 보관 칸 전용 표(archive_challenge)에 따로 둔다 — 일반 엔드포인트(verifyAuth)로는 절대 통하지 않는다.
    if (path.startsWith('/api/ledger-archive/') && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String((b && b.restaurant_id) || '');
      const public_key = String((b && b.public_key) || '');
      if (!restaurant_id || !public_key) return j({ error: 'restaurant_id·public_key 필요' }, 400);
      if (tooLong(restaurant_id, MAX_STR) || tooLong(public_key, MAX_PUBKEY)) return j({ error: '입력 길이 초과' }, 400);
      const nowA = Date.now();
      const arc = await store.findArchive(restaurant_id, public_key, nowA - DEREGISTER_GRACE_MS);
      if (path === '/api/ledger-archive/challenge') {
        if (!arc) return j({ error: 'not_found' }, 404);
        await store.pruneArchiveChallenges(arc.archive_id, nowA, MAX_OPEN_CHALLENGES - 1);
        const token_b64 = randomB64(32);
        await store.createArchiveChallenge({ archive_id: arc.archive_id, token_hash: await sha256hex(token_b64), expires_at: nowA + 5 * 60 * 1000 });
        const challenge_ct = await encryptChallenge(arc.public_key, token_b64);
        return j({ challenge_ct, archived_at: arc.archived_at, keep_until: Number(arc.deregistered_at) + DEREGISTER_GRACE_MS, has_head: !!arc.has_head });
      }
      const isGet = path === '/api/ledger-archive/get', isSegGet = path === '/api/ledger-archive/seg/get', isSegList = path === '/api/ledger-archive/seg/list';
      if (isGet || isSegGet || isSegList) {
        let gen = '', uniq = null;
        if (isSegGet) {
          gen = String(b.gen == null ? '' : b.gen);
          if (!SEG_GEN_RE.test(gen)) return j({ error: 'invalid_gen' }, 400);
          const seg_nos = b.seg_nos;
          if (!Array.isArray(seg_nos) || seg_nos.length < 1 || seg_nos.length > MAX_SEG_GET || !seg_nos.every(validSegNo))
            return j({ error: 'invalid_seg_nos', max: MAX_SEG_GET }, 400);
          uniq = [...new Set(seg_nos.map(Number))];
        }
        if (!arc) return j({ error: 'not_found' }, 404);
        const tokenOk = b.auth_token ? await store.consumeArchiveChallenge(arc.archive_id, await sha256hex(String(b.auth_token)), nowA) : false;
        if (!tokenOk) return j({ error: 'auth_required' }, 401);
        if (isGet) {
          const head = await store.getArchiveHead(arc.archive_id);
          if (!head || head.blob == null) return j({ error: 'not_found' }, 404);
          return j({ blob: head.blob, blob_hash: head.blob_hash, updated_at: head.updated_at });
        }
        if (isSegGet) {
          const rows = await store.getArchiveSegs(arc.archive_id, gen, uniq);
          return j({
            segments: rows.sort((a, c) => a.seg_no - c.seg_no)
              .map(x => ({ seg_no: x.seg_no, blob: x.blob, blob_hash: x.blob_hash != null ? x.blob_hash : null, updated_at: x.updated_at }))
          });
        }
        const rows = await store.listArchiveSegs(arc.archive_id);
        return j({
          segments: rows.map(x => ({ gen: x.gen, seg_no: x.seg_no, blob_hash: x.blob_hash != null ? x.blob_hash : null, updated_at: x.updated_at, size: Number(x.size) || 0 }))
        });
      }
    }

    // 음식점 주인 등록 해제 (명단 받기 중단). 담당자에게는 즉시 '없는 가게'가 된다.
    // 소유 증명(auth_token) 필요.
    //
    // 2026-09 변경(§4.12): 행을 **즉시 지우지 않고 30일 휴지통**에 둔다(deregistered_at 기록).
    //   이유 — 예전에는 해제 순간 공개키와 클라우드 원장 백업이 함께 사라졌다. 그러면 기기를
    //   잃은 사장님이 "일단 중단해 두자"는 선택 하나로 **되찾을 수 있었던 백업까지** 잃는다
    //   (소유 증명은 공개키 행이 있어야 발급되므로 복구 경로 자체가 닫힌다). 30일 안에 같은
    //   열쇠로 재등록하면 백업을 그대로 되찾을 수 있고, 30일이 지나면 cron이 둘 다 지운다.
    if (path === '/api/deregister' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      const authed = validRestaurantId(restaurant_id) && await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      const deregisteredAt = Date.now();
      await store.deregisterKey(restaurant_id, deregisteredAt);
      return j({ ok: true, backup_kept_until: deregisteredAt + DEREGISTER_GRACE_MS });
    }

    // 음식점 주인이 직접 등록·삭제하는 선택적 "업무용 연락처"(카톡 오픈채팅 링크·공식 접수
    // 이메일). 소유 증명(auth_token) 필요. 빈 문자열을 보내면 해당 필드를 삭제(NULL)한다.
    if (path === '/api/contact' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      if (tooLong(restaurant_id, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      if (!validRestaurantId(restaurant_id)) return j({ error: 'invalid_restaurant_id' }, 400);
      const authed = await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      const kakaoRaw = b.kakao_link != null ? String(b.kakao_link) : '';
      const emailRaw = b.email != null ? String(b.email) : '';
      if (kakaoRaw && !validKakaoLink(kakaoRaw)) return j({ error: 'invalid_kakao_link' }, 400);
      if (emailRaw && !validEmailFormat(emailRaw)) return j({ error: 'invalid_email' }, 400);
      const row = await store.getPublicKey(restaurant_id);
      // 해제(휴지통) 상태에서는 연락처를 새로 등록·수정할 수 없다 — 어차피 public-key가 404라
      // 노출되지 않고, 되돌리려면 먼저 재등록(자동 등록)을 해야 한다는 신호를 준다.
      if (!row || row.deregistered_at != null) return j({ error: 'not_found' }, 404);
      await store.setContact(restaurant_id, { kakao_link: kakaoRaw || null, email: emailRaw || null });
      return j({ ok: true });
    }

    // 담당자 웹: 후보 음식점 중 '명단 받기 가능(등록된)' 목록만 반환.
    if (path === '/api/registered' && request.method === 'GET') {
      const ids = (url.searchParams.get('ids') || '').split(',').map(s => s.trim()).filter(Boolean);
      // D1의 IN (...) 바인딩 상한을 넘기면 500(internal)으로 터졌다 → 명확한 400으로 바꾼다(F-14).
      // 담당자 웹은 후보 목록을 100개 이하로 잘라 여러 번 호출한다(청킹은 클라이언트 몫).
      if (ids.length > MAX_REGISTERED_IDS) return j({ error: 'too_many_ids', max: MAX_REGISTERED_IDS }, 400);
      // 모양이 틀린 식별번호는 '등록 안 됨'과 같다(묻지 않고 뺀다 — 2026-12).
      return j(await store.registeredAmong(ids.filter(validRestaurantId)));
    }

    // 담당자 웹: 특정 시도(+선택 시군구)의 '등록된(명단 받기 가능)' 음식점 목록.
    // 공개 정보만 반환(id·이름·district — 연락처 미포함). district 없는(레거시) 등록분은 제외.
    // 매칭(정확 일치): sigungu가 있으면 district == "{sido} {sigungu}", 없으면 district == sido 이거나
    // "{sido} "로 시작(시도 경계 고정). 과거 부분 일치(LIKE '%시군구%')는 시군구명이 다른 시군구명의
    // 부분문자열인 실제 3쌍(부산 서구⊂강서구, 대구 서구⊂달서구, 경기 양주시⊂남양주시)에서 남의 관할
    // 음식점을 노출시켰다 — 담당자가 다른 구의 음식점으로 명단을 보낼 수 있는 경로라 정확 일치로 고정.
    if (path === '/api/registered-list' && request.method === 'GET') {
      const sidoRaw = String(url.searchParams.get('sido') || ''), sigunguRaw = String(url.searchParams.get('sigungu') || '');
      const sido = normalizeDistrict(sidoRaw), sigungu = normalizeDistrict(sigunguRaw);
      if (!sido) return j({ error: 'sido_required' }, 400);
      if (tooLong(sidoRaw, MAX_STR) || tooLong(sigunguRaw, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      const restaurants = await store.registeredByDistrict(sido, sigungu);
      return j({ restaurants });
    }

    if (path === '/api/restaurants' && request.method === 'GET') {
      const region = url.searchParams.get('region') || '';
      const q = url.searchParams.get('q') || '';
      // 우편번호(도로명 5자리) 검색: 상호(한글) 조건이 공공 API에서 0건이 되는 장애를 우회하는 경로.
      const zip = (url.searchParams.get('zip') || '').replace(/\D/g, '').slice(0, 5);
      if (!region && !q && !zip) return j({ error: '지역·우편번호 또는 가게 이름이 필요합니다' }, 400);
      if (tooLong(region, MAX_STR) || tooLong(q, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      if (zip && zip.length !== 5) return j({ error: '우편번호는 5자리 숫자입니다' }, 400);
      const search = env.searchRestaurants || defaultSearch;
      let list;
      // wait=long: 새 앱(beta.57+)만 보낸다 — 공공 API를 25초까지 기다린다(그 밖의 호출자는 15초 그대로).
      const long = url.searchParams.get('wait') === 'long';
      try { list = await search(env, region, q, zip, { long }); }
      catch (e) {
        // 공공 API가 한도 안에 답하지 않았다 — 우리 서버 고장(500 internal)과 구분해 알린다.
        // 앱은 "가게 목록을 불러오지 못했어요 · 다시 찾기 / 직접 입력"으로 안내한다.
        if (e && e.code === 'public_api_timeout') return j({ error: 'public_api_timeout' }, 503);
        throw e;
      }
      await bumpStats(async () => { await store.incrCounter('searches', 1); });
      return j(list);
    }

    if (path === '/api/submit' && request.method === 'POST') {
      const b = await readJson();
      const s = b.summary, blob = b.blob, consent = b.consent;
      if (!s || !blob || !blob.ciphertext) return j({ error: 'summary·blob 필요' }, 400);
      // 평문 PII 방어(화이트리스트): ciphertext는 암호 blob이어야 하며 **허용된 4키 외에는 어떤
      // 필드도 실릴 수 없다**(phone·name 같은 평문 필드가 저장되는 경로를 구조적으로 차단).
      const ctCheck = normalizeCiphertext(blob.ciphertext);
      if (!ctCheck.ok) return j({ error: ctCheck.error }, 400);
      const institution = String(s.institution || ''), department = String(s.department || '');
      const restaurant_id = String(s.restaurant_id || ''), restaurant_name = String(s.restaurant_name || '');
      const year_month = String(s.year_month || ''), batch_hash = String(s.batch_hash || '');
      const blob_restaurant_id = String(blob.restaurant_id || s.restaurant_id || '');
      if ([institution, department, restaurant_id, restaurant_name, year_month, batch_hash, blob_restaurant_id]
        .some(v => tooLong(v, MAX_STR)))
        return j({ error: '입력 길이 초과' }, 400);
      // 2026-12: 받는 가게의 식별번호는 관리번호 모양만(쓰는 입구 — 400 invalid_restaurant_id).
      if (!validRestaurantId(restaurant_id) || !validRestaurantId(blob_restaurant_id)) return j({ error: 'invalid_restaurant_id' }, 400);
      // 2026-12: 이름 칸(기관·부서·가게 이름)은 평문으로 저장되므로 연락처(전화번호·이메일 꼴)가 섞이면 받지 않는다(NFKC 뒤 검사).
      if ([institution, department].some(hasPersonalContact)) return j({ error: 'pii_in_field' }, 400);
      // 가게 이름 칸(보완 V1): 담당자가 적는 값이 아니라 등록된 공식 상호다 — 그 가게의 등록 상호와 같으면(정규화 비교) 검사하지 않는다
      // (공식 상호가 우연히 연락처 꼴이어도 그 가게로 보낼 수 있게). 다르면 지금처럼 검사한다.
      if (hasPersonalContact(restaurant_name)) {
        const regName = await store.getPublicKey(restaurant_id);
        if (!regName || normalizeStoreName(regName.restaurant_name || '') !== normalizeStoreName(restaurant_name)) return j({ error: 'pii_in_field' }, 400);
      }
      // 저장은 화이트리스트로 재조립한 객체만(요청에 다른 필드가 있었다면 위에서 이미 400).
      const ciphertextStr = JSON.stringify(ctCheck.value);
      if (ciphertextStr.length > MAX_CIPHERTEXT) return j({ error: '입력 길이 초과' }, 400);
      // 접수번호(선택): 담당자 웹이 [보내기]마다 새로 만든다. 형식이 어긋나면 조용히 무시하지 않고
      // 400으로 알린다 — 무시하면 "새 접수번호로 보냈다"고 믿은 재전송이 조용히 멱등 처리된다.
      const submission_id = s.submission_id != null ? String(s.submission_id) : '';
      if (submission_id && !SUBMISSION_ID_RE.test(submission_id)) return j({ error: 'submission_id 형식 오류' }, 400);
      // 금액/인원 검증: Number()|0 은 NaN·음수·32비트 랩어라운드를 조용히 0/오값으로 만드는 버그였음.
      if (!validAmount(s.total_amount)) return j({ error: 'total_amount 유효하지 않음' }, 400);
      if (!validCount(s.member_count)) return j({ error: 'member_count 유효하지 않음' }, 400);
      const total_amount = Number(s.total_amount), member_count = Number(s.member_count);
      // consent 검증도 **쓰기 전에** 끝낸다. 예전에는 summary·blob을 먼저 저장한 뒤 consent 길이를
      // 검사해 400을 반환했다 — 그 요청은 "실패"로 보이지만 서버에는 명단이 남아, 담당자가 다시
      // 보내면 dedupe로 조용히 삼켜지는 유령 상태가 만들어졌다(원자 저장의 전제 조건).
      let consentRow = null;
      if (consent) {
        const cInstitution = String(consent.institution || ''), cDepartment = String(consent.department || '');
        const cYearMonth = String(consent.year_month || '');
        if ([cInstitution, cDepartment, cYearMonth].some(v => tooLong(v, MAX_STR)))
          return j({ error: '입력 길이 초과' }, 400);
        if ([cInstitution, cDepartment].some(hasPersonalContact)) return j({ error: 'pii_in_field' }, 400);
        consentRow = { institution: cInstitution, department: cDepartment, year_month: cYearMonth };
      }

      // 기관 OTP 인증(단계적 활성화): REQUIRE_AGENCY_AUTH="1"이면 X-Agency-Token 필수.
      // 아니면 토큰이 없어도 허용하되, 있으면 검증 후 consent_log에 이메일 '해시'만 남긴다.
      const agencyToken = request.headers.get('X-Agency-Token') || '';
      let agencyRow = null;
      if (agencyToken) agencyRow = await verifyAgencyToken(store, agencyToken);
      if (env.REQUIRE_AGENCY_AUTH === '1' && !agencyRow) return j({ error: 'agency_auth_required' }, 401);
      // 인증 도메인 전달(F-04, §4.11): 서버는 기관명(institution)이 참인지 검증할 수단이 없다
      // — 담당자가 직접 적는 자칭 값이기 때문이다. 반면 '어느 도메인 메일로 OTP 인증을 통과했는가'는
      // 서버가 실제로 확인한 사실이므로, 그 도메인을 요약에 함께 실어 음식점 앱이 사장님에게
      // 보여주게 한다(눈으로 대조 — "○○구청"인데 도메인이 대학교면 이상하다).
      // 값의 출처는 **토큰 행뿐**이다. 클라이언트가 body에 넣어 보낸 값은 절대 쓰지 않는다(자칭 방지).
      // 토큰이 없거나(REQUIRE_AGENCY_AUTH=0·pilot 등) 구버전 토큰이면 null → 앱이 "확인 불가"로 표시.
      const agency_domain = agencyRow ? emailDomainOf(agencyRow.email_domain) : null;

      // 중복 제출 방지(멱등)의 키는 **접수번호**다(§4.7). 접수번호가 오면 `sid:…`,
      // 구버전 담당자 웹이라 없으면 `bh:<batch_hash>|<연월>`. 같은 키가 이미 있으면 새 행을
      // 만들지 않고 기존 건을 가리키는 응답을 준다 — UNIQUE 인덱스 구조상 재제출로 새 summary가
      // 생길 수 없으므로, "왜 아무 일도 안 일어난 것처럼 보이는지"(이미 승인·거절·만료됨)를
      // 담당자가 알 수 있는 유일한 통로가 응답이다. 신규 제출 응답은 기존과 동일하게 {summary_id}만.
      const dedupe_key = dedupeKeyOf(submission_id, batch_hash, year_month);
      const nowSubmit = Date.now();
      // beta.55(E-5): 받는 가게가 **지금 활성 등록 상태**여야 새 암호문을 받는다. 예전에는 아무
      // restaurant_id로나 접수돼, 등록되지 않았거나 휴지통에 있는 가게 앞으로 아무도 열지 못할 암호문이
      // 72시간씩 쌓였다. 휴지통 상태도 '없는 가게'와 똑같이 404 — /api/public-key와 같은 규칙(§4.12)이라
      // 해제 여부를 새로 드러내지 않는다. 이미 접수된 건의 멱등 응답(deduped)은 이 검사 앞에서 돌려준다
      // (응답만 잃은 재시도가 "없는 가게"로 바뀌어 보이지 않게).
      const requireActiveRestaurant = async () => {
        const reg = await store.getPublicKey(restaurant_id);
        return !!reg && reg.deregistered_at == null;
      };
      if (dedupe_key) {
        const dup = await store.findSummaryByDedupe(restaurant_id, dedupe_key);
        if (dup) {
          // 고아 요약 복구: 예전 구현은 summary를 넣고 blob 삽입에 실패하면 "요약만 있고 암호문이
          // 없는" 행을 남겼다 — 음식점 수신함(blob JOIN)에는 보이지 않는데 재전송은 dedupe로
          // 막히는 막다른 길이었다. 아직 살아 있는 건(PENDING + 72시간 이내)에 한해 암호문만
          // 채워 넣어 되살린다. 이미 처리·만료된 건에는 **절대** 새 암호문을 만들지 않는다
          // (승인·거절·만료 시 즉시 파기한다는 보존 정책 §6을 되돌리는 경로가 되므로).
          const repairable = dup.status === 'PENDING' && Number(dup.created_at) > nowSubmit - PENDING_TTL_MS;
          if (repairable && !(await store.hasBlob(dup.id))) {
            if (!(await requireActiveRestaurant())) return j({ error: 'not_registered' }, 404);
            await store.insertBlob({
              id: uuid(), summary_id: dup.id, restaurant_id: blob_restaurant_id,
              ciphertext: ciphertextStr, delivered: 0, created_at: nowSubmit
            });
            return j({ summary_id: dup.id, deduped: true, status: 'PENDING', repaired: true });
          }
          return j({ summary_id: dup.id, deduped: true, status: dup.status });
        }
      }

      if (!(await requireActiveRestaurant())) return j({ error: 'not_registered' }, 404);
      // 가게별 미수령 신청 상한(beta.55 E-5 → 2026-12 → 보완 V1): 수신함(PENDING·72시간 이내, 암호문 있는 건) 기준으로
      //   ① 같은 **보낸 사람**(토큰 행의 이메일 해시로 만든 보낸 사람 키)이 10건 — 한 사람이 남의 가게 수신함을 채우지 못하게
      //   ② 같은 **조직 도메인**(orgDomainOf — 하위 도메인을 늘려도 한 묶음, 토큰 없는 제출은 '도메인 없음' 한 묶음)이 30건 —
      //      같은 구청의 여러 과가 한꺼번에 보내도 막히지 않을 만큼, 한 조직이 가게 전체를 채우지는 못하게
      //   ③ 가게 전체 60건. 오류 코드는 예전과 같은 too_many_pending, 어느 상한인지는 scope('sender'|'domain'|'store').
      //   사장님이 받거나 거절하면(또는 72시간이 지나면) 다시 받는다.
      const senderKey = agencyRow && agencyRow.email_hash != null ? (await sha256hex('pend-sender|' + String(agencyRow.email_hash))).slice(0, 32) : null;
      const orgDomain = orgDomainOf(agency_domain);
      if (senderKey) {
        const sMax = envInt(env, 'PENDING_PER_SENDER_MAX', PENDING_PER_SENDER_MAX_DEFAULT);
        if (await store.inboxCountBySender(restaurant_id, senderKey) >= sMax)
          return j({ error: 'too_many_pending', max: sMax, scope: 'sender' }, 429);
      }
      const pendDomMax = envInt(env, 'PENDING_PER_DOMAIN_MAX', PENDING_PER_DOMAIN_MAX_DEFAULT);
      if (await store.inboxCountByDomain(restaurant_id, orgDomain) >= pendDomMax)
        return j({ error: 'too_many_pending', max: pendDomMax, scope: 'domain' }, 429);
      const pendMax = envInt(env, 'PENDING_PER_RESTAURANT_MAX', MAX_PENDING_PER_RESTAURANT);
      if (await store.inboxCount(restaurant_id) >= pendMax)
        return j({ error: 'too_many_pending', max: pendMax, scope: 'store' }, 429);
      // 담당자 인증 토큰 하나의 하루 제출 수(2026-12): 접수번호가 새로운 제출만 센다(위의 멱등 응답은 세지 않음).
      // 토큰 해시 앞 16자로 하루짜리 카운터를 만들고, 일일 정리 회차가 지난 날 행을 지운다.
      let tokKey = null;
      if (agencyRow) {
        const tokMax = envInt(env, 'SUBMIT_DAILY_PER_TOKEN', SUBMIT_DAILY_PER_TOKEN_DEFAULT);
        tokKey = 'subtok_' + utcDay(nowSubmit) + '_' + (await sha256hex(String(agencyToken))).slice(0, 16);
        if (tokMax <= 0 || !(await store.reserveCounter(tokKey, tokMax)))
          return j({ error: 'submit_daily_limit', max: tokMax, retry_after_s: secondsToUtcMidnight(nowSubmit) }, 429);
      }

      // 원자 저장: summary + blob + consent를 **한 배치(D1 트랜잭션)**로 쓴다. 예전에는 문장을
      // 따로 실행해, blob 삽입이 실패하면 요약만 남는 고아 상태가 만들어졌다(위 복구 경로가
      // 생긴 이유). 이제는 전부 성공하거나 전부 반영되지 않는다.
      const summary_id = uuid();
      const submission = {
        summary: {
          id: summary_id,
          institution, department, restaurant_id, restaurant_name, year_month,
          total_amount, member_count, agency_domain, sender_key: senderKey,
          batch_hash, dedupe_key, status: 'PENDING', created_at: nowSubmit
        },
        blob: {
          id: uuid(), summary_id, restaurant_id: blob_restaurant_id,
          ciphertext: ciphertextStr, delivered: 0, created_at: nowSubmit
        },
        // agency_token에 저장된 값은 이미 이메일의 SHA-256 해시(64자 hex)이므로 재해싱하지 않는다.
        // 전환기 방어: 구버전이 평문으로 남긴 토큰 행(2026-07 이전 발급분 — 이미 소멸)이 오면 해시로 바꿔 기록한다 —
        // 어떤 경로로도 평문 이메일이 consent_log에 들어가지 않게 하는 마지막 방어선.
        consent: consentRow ? {
          id: uuid(), institution: consentRow.institution, department: consentRow.department,
          year_month: consentRow.year_month,
          agency_email_hash: agencyRow ? await normalizeEmailHash(env, agencyRow.email_hash) : null,
          consented_at: nowSubmit
        } : null
      };
      try {
        await store.insertSubmission(submission);
      } catch (e) {
        if (tokKey) { try { await store.releaseCounter(tokKey); } catch (_) { /* 보수적으로 센 셈 */ } }
        // 동시 제출 경합(같은 접수번호로 두 요청이 동시에 들어와 UNIQUE 충돌)은 실패가 아니라
        // 중복이다 — 다시 조회해 dedupe 응답으로 돌려준다. 그 밖의 오류는 그대로 500으로 올린다
        // (배치 실패 = 아무것도 저장되지 않음이므로 담당자가 재시도하면 된다).
        const again = dedupe_key ? await store.findSummaryByDedupe(restaurant_id, dedupe_key) : null;
        if (!again) throw e;
        return j({ summary_id: again.id, deduped: true, status: again.status });
      }
      // 비식별 집계(성공 제출만): 기관명(조직정보)·기관+부서 조합·발송 카운터·인원/금액 누적.
      // 직원명·개인별 금액은 절대 저장하지 않는다 — summary의 집계값(총액·인원수)만 누적한다.
      await bumpStats(async () => {
        if (institution) await store.noteInstitution(institution);
        if (institution || department) await store.noteDepartment(institution + '' + department);
        await store.incrCounter('sends', 1);
        if (year_month) await store.incrCounter('sends_' + year_month, 1);
        await store.incrCounter('members_total', member_count);
        await store.incrCounter('amount_total', total_amount);
      });
      return j({ summary_id });
    }

    // 수신함 조회(F-02/M-5): 소유 증명 필수. 예전에는 restaurant_id만 알면 누구나 그 음식점의
    // 기관·부서·총액·인원과 암호문까지 받아갈 수 있었다(restaurant_id는 공개값이다). 암호문은
    // 개인키 없이 못 열지만 요약 메타 자체가 조직 정보라 인증 뒤로 옮긴다.
    // auth_token은 쿼리(?auth_token=) 또는 헤더(X-Auth-Token)로 받는다(GET이라 body가 없음).
    if (path === '/api/inbox' && request.method === 'GET') {
      const id = url.searchParams.get('restaurant_id') || '';
      if (!id) return j({ error: 'restaurant_id 필요' }, 400);
      const auth_token = url.searchParams.get('auth_token') || request.headers.get('X-Auth-Token') || '';
      const authed = validRestaurantId(id) && await verifyAuth(store, id, auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      const items = await store.inbox(id);
      return j(items);
    }

    // 경량 알림용(배지·백그라운드 폴링): 수신함 '개수만' 반환. 요약 메타(기관·부서·총액)나
    // 암호문은 일절 담지 않는다 — 응답은 {count:N} 뿐. 필터는 /api/inbox와 동일
    // (PENDING + created_at > 72시간 cutoff, 이중 방어 §6)하되 COUNT로만 수행한다.
    // 인증 없음(건수만 — 앱이 이 건수를 그대로 보여 주므로 2026-12 묶음에서는 바꾸지 않았다, 1.0 정식판 뒤 재검토).
    // 남용 방어는 전역 레이트리밋(분당 60).
    // 2026-12(1.0 §12-5 (d)): `registered`(그 가게가 지금 활성 등록인가)를 함께 싣는다 — 새 앱은 이것으로 등록 풀림 확인을
    //   대신해 /api/registered를 따로 부르지 않는다. 옛 앱은 모르는 필드라 무시한다. count는 예전 그대로.
    //   모양이 틀린 식별번호는 '없는 가게'와 같은 답({count:0, registered:false}).
    if (path === '/api/inbox-count' && request.method === 'GET') {
      const id = url.searchParams.get('restaurant_id') || '';
      if (!id) return j({ error: 'restaurant_id 필요' }, 400);
      if (!validRestaurantId(id)) return j({ count: 0, registered: false });
      const count = await store.inboxCount(id);
      const reg = await store.getPublicKey(id);
      return j({ count, registered: !!reg && reg.deregistered_at == null });
    }

    if (path === '/api/approve' && request.method === 'POST') {
      const b = await readJson();
      const status = b.status === 'APPROVED' ? 'APPROVED' : b.status === 'REJECTED' ? 'REJECTED' : null;
      if (!b.summary_id || !status || !b.restaurant_id) return j({ error: 'summary_id·status·restaurant_id 필요' }, 400);
      const summary_id = String(b.summary_id), restaurant_id = String(b.restaurant_id);
      const existing = await store.getSummary(summary_id);
      if (!existing) return j({ error: 'not_found' }, 404);
      if (existing.restaurant_id !== restaurant_id) return j({ error: 'restaurant_mismatch' }, 403);
      // 소유 증명(auth_token) 필요 — 챌린지를 발급받은 그 음식점만 승인/거절 가능.
      const authed = await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      // 상태 전이 가드: PENDING → (APPROVED|REJECTED) 만 허용. 이미 처리·만료된 건 재처리 방지.
      // 데이터 보존 최소화(PROTOCOL.md §6): 수령(승인/거절) 즉시 암호문 파기.
      // beta.60(S-13): 상태 전이와 암호문 삭제를 **한 배치(트랜잭션)** 로 한다. 예전에는 전이가 성공한 뒤 삭제가
      // 일시 실패하면 첫 요청은 500, 재시도는 409(이미 처리됨)라 암호문이 30일 정리까지 남았다.
      const changed = await store.setStatusAndPurge(summary_id, status);
      if (!changed) {
        // 이미 처리된 건의 재시도에서도 남은 암호문이 있으면 지운다(처리된 건 = PENDING이 아닌 건만).
        await store.purgeProcessedBlob(summary_id);
        return j({ error: 'already_processed' }, 409);
      }
      return j({ ok: true });
    }

    // ── 암호화 원장 클라우드 백업 (zero-knowledge). blob은 클라이언트가 자기 공개키로
    // 하이브리드 암호화한 base64 — 서버는 복호화할 수 없다. 소유 증명 필요. ──
    if (path === '/api/ledger-backup' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      const blob = b.blob, blob_hash = String(b.blob_hash || '');
      if (!restaurant_id || typeof blob !== 'string' || !blob) return j({ error: 'restaurant_id·blob 필요' }, 400);
      if (tooLong(restaurant_id, MAX_STR) || tooLong(blob_hash, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      if (!validRestaurantId(restaurant_id)) return j({ error: 'invalid_restaurant_id' }, 400);
      if (blob.length > MAX_LEDGER_BLOB) return j({ error: 'blob 크기 초과(1MB)' }, 400);
      // 선택 필드 gen(beta.55, §4.13): 조각 백업의 '머리'라는 표시. 오면 형식을 검사하고, 머리 저장과
      // **같은 배치로** 이 가게의 다른 세대(gen) 조각을 지운다. 없으면(v1 앱) 조각을 건드리지 않는다.
      const gen = b.gen != null ? String(b.gen) : '';
      if (b.gen != null && !SEG_GEN_RE.test(gen)) return j({ error: 'invalid_gen' }, 400);
      // 선택 필드 seg_count(beta.60 S-9): 이 머리가 가리키는 조각 수(0..seg_count-1). 오면 서버가 그 세대의 조각이
      // **모두 있는지** 같은 트랜잭션에서 확인하고, 하나라도 없으면 머리를 바꾸지 않고 409 segments_missing.
      // 없으면(beta.59 앱) 예전처럼 확인하지 않는다(호환).
      let seg_count = null;
      if (b.seg_count != null) {
        if (!gen || !Number.isInteger(b.seg_count) || b.seg_count < 1 || b.seg_count > MAX_SEG_NO + 1)
          return j({ error: 'invalid_seg_count' }, 400);
        seg_count = b.seg_count;
      }
      if (isDiagId(restaurant_id) && blob.length > DIAG_HEAD_MAX) return j({ error: 'backup_quota_exceeded', max_chars: DIAG_HEAD_MAX }, 400);
      const authed = await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      // 해제(휴지통) 상태에서는 **새 백업을 받지 않는다**(409). 30일 뒤 지워질 자리에 새 백업을
      // 쌓으면 "백업해 뒀다"는 잘못된 안심을 주기 때문이다. 되찾기(/ledger-backup/get)는 30일
      // 안에는 그대로 되고, 다시 쓰려면 재등록(같은 열쇠)으로 되살리면 된다.
      const regRow = await store.getPublicKey(restaurant_id);
      if (regRow && regRow.deregistered_at != null) return j({ error: 'deregistered' }, 409);
      // 2026-12: 가게당 글자 수 상한에 머리도 넣는다(조각 합계 + 머리). 이 머리가 함께 지울 옛 세대(유예가 지난 다른 세대)는 빼고 센다.
      const nowHead = Date.now();
      const quotaH = segQuotaFor(restaurant_id, regRow, env);
      const genStats = await store.segGenStats(restaurant_id);
      const dropped = (s) => !!gen && s.gen !== gen && s.mx < nowHead - HEAD_SEG_GRACE_MS;
      const keepChars = genStats.filter(s => !dropped(s)).reduce((a, s) => a + (Number(s.chars) || 0), 0);
      if (keepChars + blob.length > quotaH.chars) return j({ error: 'backup_quota_exceeded', max_chars: quotaH.chars }, 400);
      // 서버 전체 상한(2026-12): 늘어나는 쓰기만 막는다(같은 크기 이하로 덮어쓰기·줄이기는 그대로). 합계 행 고치기와 상한 판정은
      // 쓰기와 같은 배치 안에서 한다(store.upsertLedgerBackup — 미리 읽은 값으로 빼지 않는다).
      await store.ensureBackupTotal();
      const wrote = await store.upsertLedgerBackup({ restaurant_id, blob, blob_hash, updated_at: nowHead, gen: gen || null, seg_count },
        envInt(env, 'BACKUP_TOTAL_MAX_CHARS', BACKUP_TOTAL_MAX_CHARS_DEFAULT));
      if (wrote === 'storage_full') return j({ error: 'backup_storage_full' }, 507);
      if (wrote !== true) return j({ error: 'segments_missing' }, 409);
      return j({ ok: true });
    }

    if (path === '/api/ledger-backup/get' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      const authed = validRestaurantId(restaurant_id) && await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      const row = await store.getLedgerBackup(restaurant_id);
      // 다른 열쇠로 인수되기 전의 옛 백업은 새 주인에게 '없는 것'이다(beta.55 E-2 — 예전엔 인수 때 지워져
      // 404였다. 지금은 운영자 복구용으로 30일 남지만 응답은 예전과 같은 404).
      if (!row || isPreTakeover(row, await store.getPublicKey(restaurant_id))) return j({ error: 'not_found' }, 404);
      return j({ blob: row.blob, blob_hash: row.blob_hash, updated_at: row.updated_at });
    }

    // 백업을 직접 지우고 싶을 때(예: 기기를 되찾아 클라우드 백업이 더는 필요 없을 때) 사용.
    // 소유 증명(auth_token) 필요(감사 항목 2). beta.55: 머리와 함께 조각(§4.13)도 지운다.
    // 응답은 예전과 같다 — 지울 것이 하나도 없으면 404, 있으면 {ok:true}.
    if (path === '/api/ledger-backup/delete' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      const authed = validRestaurantId(restaurant_id) && await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      const since = takeoverCutoff(await store.getPublicKey(restaurant_id));
      const removed = await store.deleteLedgerBackup(restaurant_id, since); // 전체 합계도 같은 배치에서 뺀다
      if (!removed) return j({ error: 'not_found' }, 404);
      return j({ ok: true });
    }

    // ── 조각(segment) 백업 (beta.55, PROTOCOL §4.13) ── 전부 소유 증명(1회용 auth_token) 필요.
    // 서버는 조각의 내용을 모른다(클라이언트가 자기 공개키로 암호화한 문자열). 조각은 세대(gen)로 묶이고,
    // 그 세대의 '머리'를 /api/ledger-backup(gen 포함)에 올리는 순간 다른 세대 조각은 같은 배치로 지워진다.
    if (path === '/api/ledger-backup/seg' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      const gen = String(b.gen == null ? '' : b.gen);
      const seg_no = b.seg_no;
      const blob = b.blob;
      const blob_hash = b.blob_hash != null ? String(b.blob_hash) : '';
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      if (tooLong(restaurant_id, MAX_STR) || tooLong(blob_hash, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      if (!validRestaurantId(restaurant_id)) return j({ error: 'invalid_restaurant_id' }, 400);
      if (!SEG_GEN_RE.test(gen)) return j({ error: 'invalid_gen' }, 400);
      if (!validSegNo(seg_no)) return j({ error: 'invalid_seg_no' }, 400);
      if (typeof blob !== 'string' || !blob) return j({ error: 'blob 필요' }, 400);
      if (blob.length > MAX_SEG_BLOB) return j({ error: 'blob 크기 초과', max: MAX_SEG_BLOB }, 400);
      const authed = await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      const regRow = await store.getPublicKey(restaurant_id);
      if (regRow && regRow.deregistered_at != null) return j({ error: 'deregistered' }, 409);
      // 가게당 조각 할당량(모든 세대 합계). 이미 있는 (gen,seg_no)를 다시 올리는 것은 행이 늘지 않으므로 행 수는 허용.
      // beta.60(S-10): 할당량은 가게 상태에 따라 다르다(segQuotaFor) — 실존 확인 가게는 1,000행(예전 그대로),
      // 미확인 가게는 250행·1,200만 자, 진단용 id는 2행·2만 자. 글자 수는 상한이 있는 가게만 센다.
      // 2026-12: 실존 확인 가게에도 글자 수 상한(BACKUP_STORE_MAX_CHARS, 기본 6,000만 자)이 있고, 합계에 머리도 넣는다.
      const quota = segQuotaFor(restaurant_id, regRow, env);
      const withChars = Number.isFinite(quota.chars);
      const rowsOk = (c) => c.exists || c.total < quota.rows;
      const charsOk = (c) => !withChars || (c.chars - c.existingChars + blob.length + (c.headChars || 0)) <= quota.chars;
      let cnt = await store.countLedgerSegs(restaurant_id, gen, seg_no, withChars);
      if (!rowsOk(cnt) || !charsOk(cnt)) {
        // 상한에 닿았다: 24시간 넘게 손대지 않은 고아 세대(지금 올리는 세대·머리의 세대 제외)를 비우고 다시 센다.
        const nowCap = Date.now(), evictCutoff = nowCap - SEG_EVICT_AGE_MS;
        const headRow = await store.getLedgerBackup(restaurant_id);
        const headGen = headRow && headRow.gen != null ? String(headRow.gen) : null;
        const stats = await store.segGenStats(restaurant_id);
        const evict = pickOrphanGens(stats, { headGen, keepGen: gen, keepTop: false, cutoff: evictCutoff });
        if (evict.length) {
          await store.deleteSegGens(restaurant_id, evict, evictCutoff); // 전체 합계도 같은 배치에서 뺀다
          cnt = await store.countLedgerSegs(restaurant_id, gen, seg_no, withChars);
        }
        if (rowsOk(cnt) && !charsOk(cnt))
          return j({ error: 'backup_quota_exceeded', max_chars: quota.chars }, 400);
        if (!rowsOk(cnt)) {
          // 여전히 가득 — 기다리면 풀리는지(reason:'recent_orphans' + retry_after_s) 아니면 지킬 세대만으로 찼는지
          // (reason:'full', 기다려도 안 풀림)를 구분해 준다. error·max는 예전 그대로(추가 필드만).
          const left = stats.filter(s => !evict.includes(s.gen));
          const waitGens = pickOrphanGens(left, { headGen, keepGen: gen, keepTop: false, cutoff: Infinity });
          if (waitGens.length) {
            const soonest = Math.min(...left.filter(s => waitGens.includes(s.gen)).map(s => s.mx));
            const retry_after_s = Math.max(1, Math.ceil((soonest + SEG_EVICT_AGE_MS - nowCap) / 1000));
            return j({ error: 'too_many_segments', max: quota.rows, reason: 'recent_orphans', retry_after_s }, 400);
          }
          return j({ error: 'too_many_segments', max: quota.rows, reason: 'full' }, 400);
        }
      }
      // 서버 전체 상한(2026-12): 늘어나는 쓰기만 막는다(같은 조각을 같은 크기 이하로 다시 올리는 것은 그대로). 합계 고치기·판정은
      // 쓰기와 같은 배치 안에서(store.upsertLedgerSeg).
      await store.ensureBackupTotal();
      const updated_at = Date.now();
      const wroteS = await store.upsertLedgerSeg({ restaurant_id, gen, seg_no, blob, blob_hash: blob_hash || null, updated_at },
        envInt(env, 'BACKUP_TOTAL_MAX_CHARS', BACKUP_TOTAL_MAX_CHARS_DEFAULT));
      if (wroteS !== true) return j({ error: 'backup_storage_full' }, 507);
      return j({ ok: true, updated_at });
    }

    if (path === '/api/ledger-backup/seg/get' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      const gen = String(b.gen == null ? '' : b.gen);
      const seg_nos = b.seg_nos;
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      if (tooLong(restaurant_id, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      if (!SEG_GEN_RE.test(gen)) return j({ error: 'invalid_gen' }, 400);
      if (!Array.isArray(seg_nos) || seg_nos.length < 1 || seg_nos.length > MAX_SEG_GET || !seg_nos.every(validSegNo))
        return j({ error: 'invalid_seg_nos', max: MAX_SEG_GET }, 400);
      const authed = validRestaurantId(restaurant_id) && await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      // 휴지통 상태에서도 된다(v1 get과 같다 — 30일 복구 경로). 인수 전 옛 조각은 빠진다.
      const since = takeoverCutoff(await store.getPublicKey(restaurant_id));
      const uniq = [...new Set(seg_nos.map(Number))];
      const rows = await store.getLedgerSegs(restaurant_id, gen, uniq);
      return j({
        segments: rows.filter(x => !(since && x.updated_at < since))
          .sort((a, c) => a.seg_no - c.seg_no)
          .map(x => ({ seg_no: x.seg_no, blob: x.blob, blob_hash: x.blob_hash != null ? x.blob_hash : null, updated_at: x.updated_at }))
      });
    }

    if (path === '/api/ledger-backup/seg/list' && request.method === 'POST') {
      const b = await readJson();
      const restaurant_id = String(b.restaurant_id || '');
      if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
      if (tooLong(restaurant_id, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      const authed = validRestaurantId(restaurant_id) && await verifyAuth(store, restaurant_id, b.auth_token);
      if (!authed) return j({ error: 'auth_required' }, 401);
      const since = takeoverCutoff(await store.getPublicKey(restaurant_id));
      const rows = await store.listLedgerSegs(restaurant_id);
      return j({
        segments: rows.filter(x => !(since && x.updated_at < since))
          .map(x => ({ gen: x.gen, seg_no: x.seg_no, blob_hash: x.blob_hash != null ? x.blob_hash : null, updated_at: x.updated_at, size: Number(x.size) || 0 }))
      });
    }

    // ── 기관 OTP 인증 인프라 (단계적 활성화, AUTH_MODE 3분기) ──
    // dev: 로컬 개발 전용 — 응답에 평문 dev_otp 포함, 이메일 미발송.
    // pilot: 이메일 발송 인프라를 아직 온보딩(도메인 인증) 전 단계로 잠가둔 베타 운영값 —
    //   OTP는 생성·해시 저장하지만 발송하지 않고 {ok:true, sent:false}만 응답한다. agency-web은
    //   sent:false를 보고 "형식 확인됨(파일럿)" 수준으로만 진행(REQUIRE_AGENCY_AUTH='0' 유지로
    //   제출 자체는 막히지 않음).
    // prod: Resend REST API(env.RESEND_API_KEY secret, sendOtpEmail 헬퍼)로 실제 발송 —
    //   Cloudflare Email Sending은 Workers 유료 플랜이 필요해 무료 대안인 Resend로 전환했다.
    //   감사 항목 1(정직성 원칙): 어떤 모드의 응답에도 평문 OTP가 실려나가서는 안 되므로
    //   dev_otp는 AUTH_MODE==='dev'일 때만 포함하고, prod는 발송 성공 시 sent:true만 반환한다.
    if (path === '/api/agency/request-otp' && request.method === 'POST') {
      const b = await readJson();
      const email = String(b.email || '').trim();
      if (!email) return j({ error: 'email 필요' }, 400);
      if (tooLong(email, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      // 형식 검증(§4.4): "@go.kr"처럼 로컬파트가 없는 값도 도메인 검사만으로는 통과했었다.
      if (!validEmailFormat(email)) return j({ error: 'invalid_email' }, 400);
      if (!isAgencyEmail(email)) return j({ error: 'invalid_domain' }, 400);
      const now = Date.now();
      // 저장 키는 이메일 해시(평문 미저장, §0) — EMAIL_PEPPER가 있으면 HMAC, 없으면 SHA-256.
      // 60초 재요청 스로틀도 해시 키 기준이며, 전환기에는 구 SHA-256 키 행도 함께 살핀다.
      // 2026-12: 해시는 **소문자로 맞춘 주소**로 만든다(대소문자만 바꾼 같은 편지함을 다른 사람으로 세지 않게 — 간격·예산·토큰 기록 모두).
      //   발송은 사람이 적은 주소 그대로 한다. 이미 발급된 토큰은 토큰 해시로 찾으므로 영향이 없다.
      const emailNorm = email.toLowerCase();
      const email_hash = await emailKey(env, emailNorm);
      const email_hash_legacy = await emailKeyLegacy(emailNorm);
      const existing = await store.getAgencyOtp(email_hash)
        || (email_hash_legacy !== email_hash ? await store.getAgencyOtp(email_hash_legacy) : null);
      // beta.55(D-3): 이메일 단위 60초 스로틀은 scope:'email' + 남은 초를 함께 알린다.
      if (existing && existing.created_at && now - existing.created_at < OTP_RESEND_THROTTLE_MS)
        return j({ error: 'rate_limited', scope: 'email', retry_after_s: Math.max(1, Math.ceil((existing.created_at + OTP_RESEND_THROTTLE_MS - now) / 1000)) }, 429);
      // 서버 자체 일일 발송 예산(F-03): Resend를 호출하기 전에 D1 카운터로 먼저 막는다.
      // OTP 행을 만들기 '전'에 검사하므로 60초 스로틀을 소모하지 않는다(재시도 블랙홀 방지).
      // beta.60(S-11): 예전에는 '읽기 → 발송 → 성공하면 +1'이라 동시 요청이 모두 79를 읽고 상한을 넘겼고, 카운터를
      // 못 읽으면 0으로 보고 보냈다. 이제 발송 **전에** 조건부 원자 증가로 한 통을 예약한다(count<budget일 때만 +1).
      //   · 예약 실패 = 오늘 예산 소진 → 429 email_quota_exceeded(예전과 같은 응답)
      //   · 예산 저장소 오류 → **보내지 않는다**(500 email_send_failed — 담당자 웹은 "보내지 못했어요"로 안내)
      //   · 발송이 확실히 안 된 경우(Resend가 HTTP 오류로 답함·키 미설정)만 예약을 되돌린다. fetch 자체가 끊긴 경우는
      //     실제로 나갔는지 알 수 없으므로 되돌리지 않는다(예산을 보수적으로 센다).
      const budgetKey = otpBudgetKey(new Date(now));
      let budgetReserved = false;
      // 2026-12: 같은 주소(소문자 기준)로는 하루(UTC) OTP_PER_EMAIL_DAILY(기본 5)통까지만 보낸다. 넘으면 예전과 같은 스로틀 응답
      //   (rate_limited·scope:'email')에 다음 날까지 남은 초를 싣는다. 실제로 메일을 보내는 prod에서만 센다.
      const mailKey = 'otpmail_' + utcDay(now) + '_' + String(email_hash).slice(0, 16);
      let mailReserved = false;
      const releaseBudget = async () => {
        if (budgetReserved) { budgetReserved = false; try { await store.releaseCounter(budgetKey); } catch (_) { /* 되돌리기 실패는 보수적으로 센 셈 — 무시 */ } }
        if (mailReserved) { mailReserved = false; try { await store.releaseCounter(mailKey); } catch (_) { /* 같은 이유로 무시 */ } }
      };
      if (authMode === 'prod') {
        const perEmail = envInt(env, 'OTP_PER_EMAIL_DAILY', OTP_PER_EMAIL_DAILY_DEFAULT);
        try { mailReserved = perEmail > 0 && await store.reserveCounter(mailKey, perEmail); }
        catch (e) {
          console.error('agency-otp budget store unavailable: ' + ((e && e.message) || 'error'));
          return j({ error: 'email_send_failed' }, 500);
        }
        if (!mailReserved) return j({ error: 'rate_limited', scope: 'email', retry_after_s: secondsToUtcMidnight(now) }, 429);
        const budget = Number(env.OTP_DAILY_BUDGET != null ? env.OTP_DAILY_BUDGET : OTP_DAILY_BUDGET_DEFAULT);
        if (Number.isFinite(budget)) {
          if (budget <= 0) { await releaseBudget(); return j({ error: 'email_quota_exceeded' }, 429); }
          try { budgetReserved = await store.reserveCounter(budgetKey, budget); }
          catch (e) {
            console.error('agency-otp budget store unavailable: ' + ((e && e.message) || 'error'));
            await releaseBudget();
            return j({ error: 'email_send_failed' }, 500);
          }
          if (!budgetReserved) { await releaseBudget(); return j({ error: 'email_quota_exceeded' }, 429); }
        }
      }
      // 예외 환원(beta.60 검증 보완): 발송 요청을 **보내기 전**에 던진 예외(OTP 행 쓰기 실패 등)는 메일이 나가지 않은 것이
      // 확실하므로 예약을 되돌린다. Resend 호출을 시작한 뒤의 예외·끊김은 나갔는지 알 수 없어 되돌리지 않는다
      // (예산 = 보낸 통수의 상한 — 모호하면 쓴 것으로 센다).
      let sendStarted = false;
      try {
      const otp = randomOtp6();
      const otp_hash = await sha256hex(otp);
      await store.upsertAgencyOtp({ email_hash, otp_hash, expires_at: now + 10 * 60 * 1000, attempts: 0, created_at: now });
      // 전환기 정리: 구 SHA-256 키로 남아 있던 같은 이메일의 행은 지운다(같은 이메일에 두 행이
      // 살아남아 스로틀·시도 횟수가 갈라지지 않게).
      if (email_hash_legacy !== email_hash) await store.deleteAgencyOtp(email_hash_legacy);
      if (authMode === 'dev') return j({ ok: true, dev_otp: otp });
      if (authMode === 'prod') {
        // 발송에 실패하면 방금 쓴 OTP 행을 되돌린다 — 남겨두면 60초 스로틀에 걸려 담당자가
        // 재시도조차 못 하는 블랙홀이 된다(행이 없으면 다음 요청이 곧바로 새 OTP를 발급받는다).
        if (!env.RESEND_API_KEY) {
          // secret 미등록 상태로 prod 전환됨 — 발송 시도조차 하지 않고 명확히 알린다.
          console.error('agency-otp email not configured: RESEND_API_KEY missing');
          await releaseBudget(); // 발송을 시도조차 하지 않았다 — 예약 되돌림
          await store.deleteAgencyOtp(email_hash);
          return j({ error: 'email_not_configured' }, 500);
        }
        // 평문 이메일은 여기(Resend 발송)에서만 쓰이고 저장·로깅되지 않는다.
        sendStarted = true;
        const result = await sendOtpEmail(env, email, otp);
        if (!result.ok) {
          // 개인정보 보호: 이메일 평문·OTP는 로깅하지 않는다. 실패 사유만 남긴다.
          console.error('agency-otp email send failed: ' + (result.reason || 'unknown'));
          // Resend가 HTTP 오류로 답했다 = 발송되지 않은 것이 확실 → 예약을 되돌린다(fetch 예외는 되돌리지 않음).
          if (String(result.reason || '').startsWith('resend_http_')) await releaseBudget();
          // 발송이 안 된 요청이 60초 스로틀을 소모하지 않도록 방금 쓴 OTP 행은 되돌린다.
          await store.deleteAgencyOtp(email_hash);
          // Resend 무료 플랜은 하루 100통·월 3,000통 한도가 있어 트래픽이 몰리는 날에는
          // 429가 돌아온다. 일시적 한도 초과와 진짜 발송 실패를 구분해 담당자에게
          // "내일 다시" 같은 정확한 안내를 할 수 있게 별도 코드로 응답한다.
          if (String(result.reason || '').startsWith('resend_http_429'))
            return j({ error: 'email_quota_exceeded' }, 429);
          return j({ error: 'email_send_failed' }, 500);
        }
        // 발송 성공분은 이미 예약(+1)으로 세어져 있다(beta.60 S-11 — 예전의 '성공 뒤 +1'을 대신한다).
        return j({ ok: true, sent: true });
      }
      // pilot(및 그 외 값): 발송 인프라 미가동 — 형식만 확인.
      return j({ ok: true, sent: false });
      } catch (e) {
        if (!sendStarted) await releaseBudget(); // 발송 요청 전 예외 = 확실히 미발송
        throw e; // 응답은 바깥의 공통 처리(500 internal)
      }
    }

    if (path === '/api/agency/verify-otp' && request.method === 'POST') {
      const b = await readJson();
      const email = String(b.email || '').trim();
      const otp = String(b.otp || '');
      if (!email || !otp) return j({ error: 'email·otp 필요' }, 400);
      if (tooLong(email, MAX_STR) || tooLong(otp, 20)) return j({ error: '입력 길이 초과' }, 400);
      // 조회·삭제 모두 해시 키 기준(평문 미저장, §0). EMAIL_PEPPER 도입 전에 저장된 구
      // SHA-256 키 행도 찾아 처리한다(전환기 폴백 — 그 행의 키로 시도 증가·삭제를 수행).
      // 2026-12: 해시는 소문자로 맞춘 주소로 만든다(request-otp와 같다). 배포 직전에 대소문자 그대로 저장된 행(10분 안에 사라짐)도
      //   찾을 수 있게 원래 표기의 해시도 뒤에 시도한다. 토큰 행에는 언제나 소문자 기준 해시를 남긴다.
      const emailNorm = email.toLowerCase();
      const email_hash = await emailKey(env, emailNorm);
      const candidates = [email_hash, await emailKey(env, email), await emailKeyLegacy(emailNorm), await emailKeyLegacy(email)]
        .filter((v, i, a) => a.indexOf(v) === i);
      let lookup_key = email_hash;
      let row = null;
      for (const k of candidates) { row = await store.getAgencyOtp(k); if (row) { lookup_key = k; break; } }
      if (!row || row.expires_at < Date.now()) return j({ error: 'invalid_otp' }, 401);
      if (row.attempts >= OTP_MAX_ATTEMPTS) return j({ error: 'too_many_attempts' }, 429);
      // beta.55(E-4): 시도 횟수를 **비교하기 전에 원자적으로** 하나 올린다(attempts<5일 때만).
      // 예전에는 '읽기 → 비교 → 틀리면 +1'이라, 같은 순간에 수십 건을 보내면 모두 attempts=0을 읽고
      // 통과해 5회 상한이 무력했다(6자리 OTP를 병렬로 대입하는 경로). 이제 증가에 실패하면(이미 5회)
      // 비교 자체를 하지 않는다. 맞힌 시도도 한 번으로 세지만 곧바로 행을 지우므로 영향이 없다.
      const slot = await store.tryIncrementAgencyOtpAttempts(lookup_key, OTP_MAX_ATTEMPTS);
      if (!slot) {
        // 0행 갱신 = 이미 5회를 다 썼거나, 그 사이 다른 요청이 맞혀서 행이 지워졌다.
        const still = await store.getAgencyOtp(lookup_key);
        if (!still) return j({ error: 'invalid_otp' }, 401);
        return j({ error: 'too_many_attempts' }, 429);
      }
      const otp_hash = await sha256hex(otp);
      if (otp_hash !== row.otp_hash) {
        return j({ error: 'invalid_otp' }, 401);
      }
      // 맞힌 요청도 원자 삭제의 '승자'만 토큰을 받는다(같은 코드를 병렬로 보내 토큰 여러 개를 받지 않게).
      if (!(await store.consumeAgencyOtp(lookup_key, row.otp_hash))) return j({ error: 'invalid_otp' }, 401);
      const token = randomB64(32);
      const token_hash = await sha256hex(token);
      // 토큰 행에는 항상 '현재 방식'의 이메일 해시를 저장한다(consent_log 기록에 그대로 재사용).
      // 여기에 더해 인증에 성공한 이메일의 **도메인 부분만** 함께 남긴다(F-04, §4.11) — 로컬파트는
      // 저장하지 않는다(개인정보 최소화: 저장되는 것은 "gwangjin.go.kr" 같은 조직 도메인뿐).
      // 이 값은 /api/submit이 요약에 실어 음식점 앱까지 전달하며, 사장님이 기관명과 대조한다.
      // 도메인은 verify-otp를 실제로 통과한 경우에만 생긴다 — pilot 모드처럼 OTP 검증 단계를
      // 건너뛰는 경로에는 토큰 자체가 없으므로 전달되는 도메인도 없다(null).
      const email_domain = emailDomainOf(emailNorm);
      await store.createAgencyToken({ token_hash, email_hash, email_domain, expires_at: Date.now() + AGENCY_TOKEN_TTL_MS });
      return j({ token });
    }

    // ── 담당자 로그아웃(beta.61) ── 헤더 X-Agency-Token의 토큰 행을 지운다. 언제나 200 {ok:true}(멱등):
    // 헤더가 없거나, 모르는 토큰이거나, 이미 만료·로그아웃된 토큰이어도 같다 — 담당자 웹은 결과와 상관없이
    // 기기에 둔 값을 지우므로, 여기서 "그런 토큰 없음"을 구분해 알려 줄 이유가 없다(토큰 존재 여부 오라클도 막는다).
    // 지우는 것은 그 토큰 한 줄뿐이다 — 같은 이메일로 다른 PC에서 받은 토큰은 그대로 둔다.
    if (path === '/api/agency/logout' && request.method === 'POST') {
      const token = request.headers.get('X-Agency-Token') || '';
      if (token && !tooLong(token, MAX_STR)) await store.deleteAgencyToken(await sha256hex(String(token)));
      return j({ ok: true });
    }

    // ── 열쇠 지문 확인 기록 (§4.8, 가게 선점 방어의 핵심) ──
    // 담당자(서무)가 사장님과 통화로 공개키 지문을 육성 대조하고 "확인했다"를 체크하면 그 사실을
    // 기관+부서 단위로 기록한다. 같은 부서는 재확인 불필요, 다른 부서는 처음에 다시 확인해야 한다
    // (부서별 독립 확인 — 한 부서의 확인이 기관 전체의 신뢰로 번지지 않게).
    // 서버는 '지문 계산'을 클라이언트에 맡기지 않고 등록된 공개키로 직접 재계산해 대조한다 —
    // 그래야 "확인했다"는 기록이 실제로 그 시점의 공개키를 가리킨다는 보증이 생긴다.
    // 2026-12(사람 단위): 기록은 **확인한 사람**(토큰 행의 이메일 해시) 한 줄씩이다(agency_keycheck_person).
    //   같은 메일 도메인에는 많은 사람이 있을 수 있어(전국 공무원·대학 공용 도메인 등), 남이 남긴 '확인함'이 내 화면에서
    //   '확인 완료'로 보이거나 남이 내 기록을 덮어쓰면 안 된다. 쓰기는 언제나 **내 줄만** 만들고 고친다.
    //   조회는 줄마다 mine(내가 확인했나)·key_hash(확인한 열쇠 전체 해시)·confirmed_at·registered_at(그 가게 열쇠가 등록된 시각)을
    //   함께 준다 — 담당자 웹은 mine:true만 '확인 완료'로, key_hash가 다르거나 registered_at > confirmed_at이면 '열쇠가 바뀜'으로 본다.
    //   예전 표(agency_keycheck·agency_keycheck_dom)의 기록은 누가 남겼는지 모르므로 언제나 '남의 기록'(mine:false)으로 읽는다.
    if (path === '/api/agency/keycheck' && request.method === 'POST') {
      const agencyRow = await verifyAgencyToken(store, request.headers.get('X-Agency-Token') || '');
      if (!agencyRow) return j({ error: 'agency_auth_required' }, 401);
      const b = await readJson();
      const institution = String(b.institution || ''), department = String(b.department || '');
      const restaurant_id = String(b.restaurant_id || ''), fingerprint = String(b.fingerprint || '').toUpperCase();
      if (!institution || !department || !restaurant_id || !fingerprint)
        return j({ error: 'institution·department·restaurant_id·fingerprint 필요' }, 400);
      if ([institution, department, restaurant_id, fingerprint].some(v => tooLong(v, MAX_STR)))
        return j({ error: '입력 길이 초과' }, 400);
      if (!validRestaurantId(restaurant_id)) return j({ error: 'invalid_restaurant_id' }, 400);
      if (!FINGERPRINT_RE.test(fingerprint)) return j({ error: 'invalid_fingerprint' }, 400);
      if ([institution, department].some(hasPersonalContact)) return j({ error: 'pii_in_field' }, 400);
      const row = await store.getPublicKey(restaurant_id);
      // 해제(휴지통) 상태는 담당자에게 '없는 가게'다 — 확인 기록을 새로 남길 대상이 아니다.
      if (!row || row.deregistered_at != null) return j({ error: 'not_found' }, 404);
      const current = await fingerprintOfSpki(row.public_key);
      const key_hash = await keyHashOfSpki(row.public_key);
      if (current !== fingerprint) return j({ error: 'fingerprint_mismatch', current }, 409);
      // beta.55(D-7): 이 (기관·부서·음식점)에 **이미 다른 열쇠로 확인한 기록**(내 기록, 없으면 같은 도메인의 가장 최근 남의 기록)이 있으면,
      // 담당자가 "기기 변경을 사장님과 통화로 확인했다"는 뜻으로 confirm_change:true를 보낼 때만 내 줄을 쓴다.
      // 2026-12: '다른 열쇠'는 지문 8글자가 아니라 열쇠 전체 해시(있으면)와 등록 시각(확인 뒤에 열쇠가 등록·교체됐나)으로 판정한다.
      // 예전 값 자체는 돌려주지 않는다 — 있었다는 사실만 알린다. 남의 줄은 어떤 경우에도 고치지 않는다.
      // beta.60(S-12) 도메인 결속은 그대로: 남의 기록도 **같은 도메인의 기록**만 본다.
      const kcDomain = emailDomainOf(agencyRow.email_domain);
      const myHash = agencyRow.email_hash != null ? String(agencyRow.email_hash) : '';
      const prevKc = kcDomain ? await store.getKeycheckFor(institution, department, restaurant_id, kcDomain, myHash) : null;
      const prevChanged = !!prevKc && (
        (prevKc.key_hash ? prevKc.key_hash !== key_hash : (!!prevKc.fingerprint && prevKc.fingerprint !== current))
        || Number(row.registered_at) > Number(prevKc.checked_at));
      if (prevChanged && b.confirm_change !== true)
        return j({ error: 'fingerprint_changed', current, key_hash, had_previous: true }, 409);
      // 확인 기록은 **그 도메인으로 인증한 담당자 본인**의 것이다(F5 + 2026-12 사람 단위). 기관·부서명은 담당자가 직접
      // 적는 자칭 값이라, 조회는 같은 도메인만 돌려준다. 도메인이 없는 구버전 토큰의 확인은 저장하지 않는다(어차피 조회되지 않는다).
      const checked_at = Date.now();
      if (kcDomain && myHash) {
        await store.upsertKeycheckPerson({
          institution, department, restaurant_id, email_hash: myHash, agency_domain: kcDomain,
          fingerprint: current, key_hash, checked_at
        });
      }
      return j({ ok: true, fingerprint: current, key_hash, confirmed_at: checked_at, mine: true });
    }

    // 그 부서가 이미 확인해 둔 음식점 목록(재확인 안내를 끄기 위한 조회). 응답에는 가게마다 한 줄 —
    // restaurant_id·fingerprint·checked_at(예전과 같음) + mine·key_hash·confirmed_at(=checked_at)·registered_at(2026-12)만 담는다.
    // 인원·금액·다른 사람이 누구인지는 절대 싣지 않는다. 같은 가게에 여러 사람의 기록이 있으면 내 것, 없으면 같은 도메인의 가장 최근 남의 것.
    if (path === '/api/agency/keychecks' && request.method === 'GET') {
      const agencyRow = await verifyAgencyToken(store, request.headers.get('X-Agency-Token') || '');
      if (!agencyRow) return j({ error: 'agency_auth_required' }, 401);
      const institution = String(url.searchParams.get('institution') || '');
      const department = String(url.searchParams.get('department') || '');
      if (!institution || !department) return j({ error: 'institution·department 필요' }, 400);
      if (tooLong(institution, MAX_STR) || tooLong(department, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
      // 도메인 결속(F5): 토큰이 인증한 도메인의 기록만 돌려준다. `agency_domain`이 없는
      // 레거시 행(2026-09 이전 기록)은 어느 도메인의 것인지 알 수 없으므로 돌려주지 않는다.
      const kcDomain = emailDomainOf(agencyRow.email_domain);
      const rows = kcDomain ? await store.listKeycheckRows(institution, department, kcDomain, agencyRow.email_hash != null ? String(agencyRow.email_hash) : '') : [];
      return j({ keychecks: pickKeychecks(rows) });
    }

    // ── 관리자 통계 API (비밀번호 보호, 비식별 집계만 노출) ──
    // env.ADMIN_TOKEN(secret) 미설정이면 기능 자체를 잠근다(503). 토큰 불일치는 상수시간
    // 비교로 401. 개인정보 필드는 응답에 없다(조직정보·공개ID·누적 카운터·피드백만).
    if (path === '/api/admin/stats' && request.method === 'GET') {
      if (!env.ADMIN_TOKEN) return j({ error: 'admin_not_configured' }, 503);
      if (!checkAdminRateLimit(request)) return j({ error: 'rate_limited' }, 429);
      const token = request.headers.get('X-Admin-Token') || '';
      if (!timingSafeEqual(token, String(env.ADMIN_TOKEN))) return j({ error: 'unauthorized' }, 401);
      const stats = await store.getStats(currentYearMonth());
      return j(stats);
    }

    // ── 운영자 등록 가게 관리(조회 + 30일 휴지통 처리) ──
    // ⚠️ 여기에 일부러 **없는** 것(운영 런북 §12 "하지 말 것"):
    //   · 즉시(하드) 삭제 — 휴지통은 사장님이 열쇠 백업을 찾으면 30일 안에 원장 백업을 되찾는 마지막
    //     복구선이다. 즉시 삭제가 필요한 예외는 터미널 수작업으로만 한다(토큰 하나로 되돌릴 수 없는 일을 하지 않게).
    //   · 되돌리기(재활성) — 재활성은 **같은 공개키를 가진 기기**가 /api/register-key로만 한다. 운영자가
    //     켜 주면 소유 증명을 우회하는 셈이다.
    //   · 공개키 지정·교체 — 운영자는 사장님 기기의 키를 알 방법이 없고 알아서도 안 된다.
    //   · 무인증 경로 — 전부 ADMIN_TOKEN 필수.
    // ADMIN_TOKEN이 새면(정확한 범위 — beta.55에서 고쳐 씀): 이 경로로 직접 하는 일은 "가게를 휴지통에 넣기"
    // (하루 20곳 상한)뿐이지만, 휴지통 가게는 다른 열쇠로 선착순 인수(register-key)될 수 있다. 예전에는
    // "가로채기·백업 삭제로 이어지지 않는다"고 적었으나 사실이 아니었다(휴지통 → 공격자 열쇠로 인수 → 그 순간
    // 옛 백업 삭제). beta.55부터 ① 운영자 휴지통 가게는 7일간 다른 열쇠 인수가 막히고(takeover_locked) 그동안
    // 원래 열쇠를 가진 기기는 같은 키 재등록으로 즉시 되살릴 수 있으며 ② 인수가 일어나도 옛 백업은 30일
    // 남는다(새 주인에게는 숨김). 남는 위험: 사장님이 7일 안에 앱을 열지 않으면 그 뒤에는 인수될 수 있다.
    if (path.startsWith('/api/admin/') && path !== '/api/admin/stats') {
      const isRegistry = path === '/api/admin/registry' && request.method === 'GET';
      const isActions = path === '/api/admin/actions' && request.method === 'GET';
      const isDereg = path === '/api/admin/deregister' && request.method === 'POST';
      const isDash = path === '/api/admin/dashboard' && request.method === 'GET';
      const isDashRefresh = path === '/api/admin/dashboard/refresh' && request.method === 'POST';
      if (isRegistry || isActions || isDereg || isDash || isDashRefresh) {
        if (!env.ADMIN_TOKEN) return j({ error: 'admin_not_configured' }, 503);
        // 토큰 추측은 stats와 같은 카운터를 공유한다(엔드포인트를 바꿔 가며 한도를 늘리지 못하게).
        if (!checkAdminRateLimit(request)) return j({ error: 'rate_limited' }, 429);
        if (isDereg && !checkAdminActionRateLimit(request)) return j({ error: 'rate_limited' }, 429);
        const token = request.headers.get('X-Admin-Token') || '';
        if (!timingSafeEqual(token, String(env.ADMIN_TOKEN))) return j({ error: 'unauthorized' }, 401);

        if (isRegistry) {
          // 공개 정보만: 연락처는 값 대신 "있음/없음"만, 공개키·백업 내용은 싣지 않는다.
          const rows = await store.adminListRegistry(Date.now() - PENDING_TTL_MS);
          return j({
            restaurants: rows.map(x => ({
              restaurant_id: x.restaurant_id,
              restaurant_name: x.restaurant_name || '',
              district: x.district || null,
              registered_at: x.registered_at,
              deregistered_at: x.deregistered_at != null ? x.deregistered_at : null,
              purge_after: x.deregistered_at != null ? x.deregistered_at + DEREGISTER_GRACE_MS : null,
              verified: x.verified ? 1 : 0,
              has_contact: !!x.has_contact,
              has_backup: !!x.has_backup,
              pending: Number(x.pending) || 0,
              is_diag: isDiagId(x.restaurant_id)
            })),
            grace_ms: DEREGISTER_GRACE_MS
          });
        }

        // 운영자 대시보드(PROTOCOL §8.5) — 비식별 집계 스냅샷. 표가 없으면(마이그레이션 전) 503 dashboard_not_ready.
        //   GET: 가장 최근 스냅샷(없으면 그 자리에서 manual 하나 만들어 저장) + weekly 추이.
        //   POST refresh: 새 manual 스냅샷(30초 안의 재호출은 방금 것을 그대로 — 연타 방지).
        if (isDash || isDashRefresh) {
          try {
            const now = Date.now();
            let latest = await store.snapshotLatest();
            let made = false;
            const fresh = latest && Number(latest.taken_at) <= now && now - Number(latest.taken_at) < SNAPSHOT_REFRESH_DEBOUNCE_MS;
            if (!latest || (isDashRefresh && !fresh)) {
              await createAdminSnapshot(store, env, 'manual', now);
              latest = await store.snapshotLatest();
              made = true;
            }
            if (!latest) return j({ error: 'dashboard_not_ready' }, 503);
            return j(await dashboardResponse(store, latest, now, made));
          } catch (e) {
            if (isSnapshotTableMissing(e)) return j({ error: 'dashboard_not_ready' }, 503);
            throw e;
          }
        }

        if (isActions) {
          let limit = parseInt(url.searchParams.get('limit') || '50', 10);
          if (!Number.isFinite(limit) || limit < 1) limit = 50;
          if (limit > 200) limit = 200;
          return j({ actions: await store.adminListActions(limit) });
        }

        // isDereg — 효과는 사장님의 /api/deregister와 **똑같다**(deregistered_at만 기록, 행·연락처·
        // 원장 백업·미수령 신청은 그대로). 다른 점은 ① 이미 휴지통이면 시각을 덮어쓰지 않는다(30일 유예를
        // 운영자가 늘리지 못하게) ② 감사 기록(admin_action_log)을 같은 배치로 남긴다는 것뿐이다.
        const b = await readJson();
        const restaurant_id = String((b && b.restaurant_id) || '');
        const confirm_id = String((b && b.confirm_id) || '');
        const reason_code = String((b && b.reason_code) || '');
        const memo = b && b.memo != null ? String(b.memo).trim() : '';
        if (!restaurant_id) return j({ error: 'restaurant_id 필요' }, 400);
        if (tooLong(restaurant_id, MAX_STR)) return j({ error: '입력 길이 초과' }, 400);
        if (confirm_id !== restaurant_id) return j({ error: 'confirm_mismatch' }, 400);
        // 2026-12: 모양이 틀린 식별번호는 받지 않는다 — 다만 이 규칙 이전에 생긴 그런 행이 남아 있으면 휴지통에는 넣을 수 있게 둔다.
        if (!validRestaurantId(restaurant_id) && !(await store.getPublicKey(restaurant_id))) return j({ error: 'invalid_restaurant_id' }, 400);
        if (!ADMIN_DEREGISTER_REASONS.includes(reason_code)) return j({ error: 'invalid_reason' }, 400);
        if (memo.length > ADMIN_MEMO_MAX) return j({ error: 'invalid_memo' }, 400);
        if (memo && memoHasPersonalInfo(memo)) return j({ error: 'no_personal_info' }, 400);
        const row = await store.getPublicKey(restaurant_id);
        if (!row) return j({ error: 'not_found' }, 404);
        if (row.deregistered_at != null) {
          return j({ ok: true, already_deregistered: true, deregistered_at: row.deregistered_at, purge_after: row.deregistered_at + DEREGISTER_GRACE_MS });
        }
        const now = Date.now();
        if (await store.adminCountActionsSince(now - 24 * 60 * 60 * 1000) >= ADMIN_ACTION_DAILY_MAX)
          return j({ error: 'admin_daily_limit', max: ADMIN_ACTION_DAILY_MAX }, 429);
        const changed = await store.adminDeregister({
          restaurant_id, now,
          log: { id: uuid(), action: 'deregister', restaurant_id, reason_code, memo: memo || null, created_at: now }
        });
        if (!changed) {
          // 확인과 갱신 사이에 사장님이 먼저 해제한 경우(경합) — 이미 휴지통이므로 멱등 응답.
          const again = await store.getPublicKey(restaurant_id);
          if (!again) return j({ error: 'not_found' }, 404);
          return j({ ok: true, already_deregistered: true, deregistered_at: again.deregistered_at, purge_after: again.deregistered_at + DEREGISTER_GRACE_MS });
        }
        return j({ ok: true, restaurant_id, deregistered_at: now, purge_after: now + DEREGISTER_GRACE_MS });
      }
    }

    // ── 피드백 수신 API ──
    // 자유 입력이므로 저장은 그대로 하되 응답·로그에 내용을 반영하지 않는다. 스팸 방지 레이트리밋.
    if (path === '/api/feedback' && request.method === 'POST') {
      if (!checkFeedbackRateLimit(request)) return j({ error: 'rate_limited' }, 429);
      const b = await readJson();
      const role = String(b.role || '');
      const message = String(b.message || '');
      const contact = b.contact != null ? String(b.contact) : '';
      if (!['음식점', '기관', '직원', '기타'].includes(role)) return j({ error: 'invalid_role' }, 400);
      if (message.length < 1 || message.length > 2000) return j({ error: 'invalid_message' }, 400);
      if (contact.length > 200) return j({ error: 'invalid_contact' }, 400);
      // 불변식 4 보호: 전화번호는 어떤 서버 경로에도 실리지 않는다. 자유 입력 창구인 피드백은
      // 사용자가 "연락처: 010-…"처럼 무심코 적기 쉬운 유일한 구멍이라 서버에서 저장 전에 막는다.
      // beta.60(S-D2, 결정 2): 휴대전화(01x)만 막던 것을 유선전화·공백/점 구분·국가번호 표기·이메일 주소까지 넓혔다
      // (운영자 메모와 같은 규칙 hasPersonalContact). 응답 형태는 예전과 같다. 이미 저장된 행은 건드리지 않는다(180일 cron 몫).
      if (hasPersonalContact(message) || hasPersonalContact(contact)) return j({ error: 'no_personal_info' }, 400);
      // 2026-12: 하루(UTC) 전체 상한(FEEDBACK_DAILY_MAX, 기본 200) — 도배가 운영 화면의 의견 목록을 덮지 않게.
      const fbMax = envInt(env, 'FEEDBACK_DAILY_MAX', FEEDBACK_DAILY_MAX_DEFAULT);
      const nowFb = Date.now();
      if (fbMax <= 0 || !(await store.reserveCounter('feedback_day_' + utcDay(nowFb), fbMax)))
        return j({ error: 'rate_limited', scope: 'daily', retry_after_s: secondsToUtcMidnight(nowFb) }, 429);
      await store.insertFeedback({ id: uuid(), role, message, contact: contact || null, created_at: Date.now() });
      return j({ ok: true });
    }

    return j({ error: 'not found' }, 404);
  } catch (e) {
    // 깨진 JSON 본문(2026-12): 서버 고장이 아니라 요청 오류다 — 400으로 알리고 로그는 남기지 않는다(본문 조각 유출 방지).
    if (e && e.code === 'invalid_json') return json(env, request, { error: 'invalid_json' }, 400);
    // 예외 객체 전체를 찍으면 스택·요청 본문 조각(개인정보 포함 가능)이 로그로 흘러갈 수 있다 —
    // 메시지만 남긴다(F-16).
    console.error(e && e.message);
    return json(env, request, { error: 'internal' }, 500);
  }
}

// ── D1 store (운영) ──
// 서버 전체 백업 글자 수의 실제 값(머리·조각·보관 칸 머리·보관 칸 조각). 표 이름은 상수 — 사용자 값이 들어가지 않는다.
const BACKUP_TOTAL_SUM_SQL =
  '(SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg)' +
  ' + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive_seg)';
// 표·컬럼이 아직 없는 DB(마이그레이션 전)인가 — D1("D1_ERROR: no such table: x: SQLITE_ERROR")·node:sqlite·메모리 모두 같은 문구.
function isTableMissing(e, name) { return new RegExp('no such (table|column):?\\s*' + name, 'i').test(String((e && e.message) || e || '')); }
function isColumnMissing(e) { return /no such column|has no column named/i.test(String((e && e.message) || e || '')); }
// seen_* 표 기록(마지막으로 본 시각 포함). table·col은 이 파일의 상수만 넘긴다.
async function seenUpsert(DB, table, col, val) {
  try {
    await DB.prepare('INSERT INTO ' + table + ' (' + col + ',last_seen_at) VALUES (?,?) ON CONFLICT(' + col + ') DO UPDATE SET last_seen_at=excluded.last_seen_at')
      .bind(val, Date.now()).run();
  } catch (e) {
    if (!isColumnMissing(e)) throw e;
    await DB.prepare('INSERT OR IGNORE INTO ' + table + ' (' + col + ') VALUES (?)').bind(val).run();
  }
}
export function makeD1Store(DB) {
  return {
    async registerKey(r) {
      // 침묵 덮어쓰기 방지: 이미 등록된 restaurant_id는 handle()에서 사전 차단하므로
      // 여기서는 신규 삽입만 수행(다른 키로의 재등록은 updateKey를 통해서만 가능).
      await DB.prepare('INSERT INTO public_key_registry (restaurant_id,restaurant_name,public_key,registered_at,district,verified) VALUES (?,?,?,?,?,?)')
        .bind(r.restaurant_id, r.restaurant_name, r.public_key, r.registered_at, r.district != null ? r.district : null, r.verified ? 1 : 0).run();
    },
    // 관할 지역(공개 사업장 정보) 갱신. 재등록 경로에서 district가 오면 호출(§ 등록 목록).
    async setDistrict(restaurant_id, district) {
      await DB.prepare('UPDATE public_key_registry SET district=? WHERE restaurant_id=?').bind(district, restaurant_id).run();
    },
    async updateKey(r) {
      // 소유 증명(챌린지-응답) 통과 후에만 handle()에서 호출됨.
      // beta.60: 처음 읽은 키가 그대로이고 활성일 때만 바꾸고(S-7과 같은 조건부 갱신), 같은 트랜잭션에서 그 가게의
      // 미사용 챌린지를 지운다(S-6 — 옛 키로 미리 받아 둔 토큰이 교체 뒤 남지 않게). 반환: 실제로 바꿨으면 true.
      const res = await DB.batch([
        DB.prepare('UPDATE public_key_registry SET restaurant_name=?, public_key=?, registered_at=?, verified=COALESCE(?,verified) WHERE restaurant_id=? AND public_key=? AND deregistered_at IS NULL')
          .bind(r.restaurant_name, r.public_key, r.registered_at, r.verified != null ? r.verified : null, r.restaurant_id, r.expect_public_key),
        DB.prepare('DELETE FROM auth_challenge WHERE restaurant_id=? AND EXISTS (SELECT 1 FROM public_key_registry WHERE restaurant_id=? AND public_key=? AND registered_at=?)')
          .bind(r.restaurant_id, r.restaurant_id, r.public_key, r.registered_at)
      ]);
      return !!(res && res[0] && res[0].meta && res[0].meta.changes > 0);
    },
    // district·deregistered_at까지 함께 읽는다: 전자는 '관할 변경에 인증이 필요한가'(F5) 판정용,
    // 후자는 '해제(휴지통) 상태인가' 판정용. 호출부가 엔드포인트별로 노출 여부를 정한다.
    async getPublicKey(id) {
      // taken_over_at(beta.55): 다른 열쇠 인수 시각 — 그보다 오래된 백업은 새 주인에게 보이지 않는다.
      // verified(beta.60 S-10): 조각 백업 할당량(segQuotaFor)이 실존 확인 여부를 본다.
      // registered_at(2026-12): 지문 확인 기록의 '확인 뒤 열쇠가 바뀌었나' 판정(키 교체·인수 때 새로 쓰이고 같은 열쇠 재활성 때는 그대로).
      return await DB.prepare('SELECT restaurant_id,restaurant_name,public_key,registered_at,contact_kakao,contact_email,district,deregistered_at,taken_over_at,verified FROM public_key_registry WHERE restaurant_id=?').bind(id).first();
    },
    // 등록 해제 = 30일 휴지통(§4.12). 행·연락처·원장 백업을 지우지 않고 표시만 남긴다 —
    // 담당자에게는 즉시 '없는 가게'가 되고(활성 필터), 30일 뒤 cron이 실제로 지운다.
    async deregisterKey(id, now) {
      await DB.prepare('UPDATE public_key_registry SET deregistered_at=? WHERE restaurant_id=?').bind(now, id).run();
    },
    // 같은 열쇠로 되돌리기: 해제 표시를 지우고 이름·관할(·상호를 바꿨으면 verified)만 갱신(공개키·등록시각·연락처·백업 유지).
    // beta.60: 처음 읽은 상태(같은 키·같은 해제 시각)일 때만 — 그 사이 인수됐으면 0행(false).
    async reactivateKey(r) {
      const res = await DB.prepare('UPDATE public_key_registry SET deregistered_at=NULL, restaurant_name=?, district=COALESCE(?,district), verified=COALESCE(?,verified) WHERE restaurant_id=? AND public_key=? AND deregistered_at=?')
        .bind(r.restaurant_name, r.district != null ? r.district : null, r.verified != null ? r.verified : null, r.restaurant_id, r.public_key, r.expect_deregistered_at).run();
      return !!(res && res.meta && res.meta.changes > 0);
    },
    // 해제된 가게를 '다른 열쇠'로 선착순 인수: 키·이름·관할·verified를 새로 쓰고 해제 표시를 지우며
    // 옛 연락처를 지운다(다음 주인이 물려받지 않게). beta.55(E-2): 옛 원장 백업(머리·조각)은 **지우지 않는다** —
    // taken_over_at을 남겨 그보다 오래된 백업을 새 주인에게서 숨기고, 30일 뒤 cron이 지운다(운영자 복구 여지).
    // beta.60(S-5·S-6·S-7): 한 배치(트랜잭션)로 ① 옛 백업(머리+조각, 지난 인수 뒤에 쓰인 것)과 옛 공개키를 보관 칸으로 복사
    //   ② 산 표에서 지우고 ③ 등록을 바꾸고 ④ 그 가게의 미사용 챌린지를 지운다. ①~③은 **처음 읽은 상태(해제 시각·옛 키)가
    //   그대로일 때만** 일어난다(조건이 문장마다 같은 트랜잭션 안에서 평가된다) — 아니면 아무것도 바뀌지 않고 false.
    //   보관 칸 행은 백업이 하나라도 있을 때만 만든다. 지난 인수(beta.55) 이전에 남은 옛옛 백업은 옮기지 않고 그대로 둔다
    //   (taken_over_at 숨김·30일 정리 규칙 그대로).
    async takeoverKey(r) {
      const x = r.expect || {};
      const since = x.taken_over_at != null ? Number(x.taken_over_at) : 0;
      const arcExists = 'EXISTS (SELECT 1 FROM ledger_backup_archive a WHERE a.archive_id=?)';
      const res = await DB.batch([
        DB.prepare('INSERT INTO ledger_backup_archive (archive_id,restaurant_id,public_key,deregistered_at,archived_at,blob,blob_hash,updated_at,gen) ' +
          'SELECT ?, r.restaurant_id, r.public_key, r.deregistered_at, ?, b.blob, b.blob_hash, b.updated_at, b.gen ' +
          'FROM public_key_registry r LEFT JOIN ledger_backup b ON b.restaurant_id=r.restaurant_id AND b.updated_at>=? ' +
          'WHERE r.restaurant_id=? AND r.deregistered_at=? AND r.public_key=? ' +
          'AND (b.restaurant_id IS NOT NULL OR EXISTS (SELECT 1 FROM ledger_backup_seg s WHERE s.restaurant_id=r.restaurant_id AND s.updated_at>=?))')
          .bind(r.archive_id, r.taken_over_at, since, r.restaurant_id, x.deregistered_at, x.public_key, since),
        DB.prepare('INSERT INTO ledger_backup_archive_seg (archive_id,gen,seg_no,blob,blob_hash,updated_at) SELECT ?, s.gen, s.seg_no, s.blob, s.blob_hash, s.updated_at FROM ledger_backup_seg s WHERE s.restaurant_id=? AND s.updated_at>=? AND ' + arcExists)
          .bind(r.archive_id, r.restaurant_id, since, r.archive_id),
        DB.prepare('DELETE FROM ledger_backup_seg WHERE restaurant_id=? AND updated_at>=? AND ' + arcExists).bind(r.restaurant_id, since, r.archive_id),
        DB.prepare('DELETE FROM ledger_backup WHERE restaurant_id=? AND updated_at>=? AND ' + arcExists).bind(r.restaurant_id, since, r.archive_id),
        DB.prepare('UPDATE public_key_registry SET restaurant_name=?, public_key=?, registered_at=?, district=?, verified=?, contact_kakao=NULL, contact_email=NULL, deregistered_at=NULL, taken_over_at=? WHERE restaurant_id=? AND deregistered_at=? AND public_key=?')
          .bind(r.restaurant_name, r.public_key, r.registered_at, r.district != null ? r.district : null, r.verified ? 1 : 0, r.taken_over_at, r.restaurant_id, x.deregistered_at, x.public_key),
        DB.prepare('DELETE FROM auth_challenge WHERE restaurant_id=? AND EXISTS (SELECT 1 FROM public_key_registry WHERE restaurant_id=? AND public_key=? AND taken_over_at=?)')
          .bind(r.restaurant_id, r.restaurant_id, r.public_key, r.taken_over_at)
      ]);
      return !!(res && res[4] && res[4].meta && res[4].meta.changes > 0);
    },
    // ── 인수 전 옛 백업 보관 칸(beta.60 S-5) — 읽기 전용 ──
    // minDeregAt: 이 시각보다 뒤에 해제된(=아직 30일이 안 지난) 보관만. 같은 (가게, 옛 키)가 여러 번이면 가장 최근 것.
    async findArchive(restaurant_id, public_key, minDeregAt) {
      return await DB.prepare('SELECT archive_id, restaurant_id, public_key, deregistered_at, archived_at, (blob IS NOT NULL) AS has_head FROM ledger_backup_archive WHERE restaurant_id=? AND public_key=? AND deregistered_at>? ORDER BY archived_at DESC LIMIT 1')
        .bind(restaurant_id, public_key, minDeregAt).first();
    },
    async getArchiveHead(archive_id) {
      return await DB.prepare('SELECT blob, blob_hash, updated_at, gen FROM ledger_backup_archive WHERE archive_id=?').bind(archive_id).first();
    },
    async getArchiveSegs(archive_id, gen, seg_nos) {
      if (!seg_nos.length) return [];
      const ph = seg_nos.map(() => '?').join(',');
      const r = await DB.prepare('SELECT seg_no, blob, blob_hash, updated_at FROM ledger_backup_archive_seg WHERE archive_id=? AND gen=? AND seg_no IN (' + ph + ')')
        .bind(archive_id, gen, ...seg_nos).all();
      return r.results || [];
    },
    async listArchiveSegs(archive_id) {
      const r = await DB.prepare('SELECT gen, seg_no, blob_hash, updated_at, length(blob) AS size FROM ledger_backup_archive_seg WHERE archive_id=? ORDER BY gen, seg_no')
        .bind(archive_id).all();
      return r.results || [];
    },
    async createArchiveChallenge(c) {
      await DB.prepare('INSERT INTO archive_challenge (archive_id,token_hash,expires_at) VALUES (?,?,?)').bind(c.archive_id, c.token_hash, c.expires_at).run();
    },
    // 만료분 + 가장 최근 keep개를 넘는 미만료분을 한 문장으로 지운다(새 1건을 넣으면 최대 keep+1개).
    async pruneArchiveChallenges(archive_id, now, keep) {
      await DB.prepare('DELETE FROM archive_challenge WHERE archive_id=? AND (expires_at<=? OR rowid NOT IN (SELECT rowid FROM archive_challenge WHERE archive_id=? AND expires_at>? ORDER BY expires_at DESC, rowid DESC LIMIT ?))')
        .bind(archive_id, now, archive_id, now, keep).run();
    },
    async consumeArchiveChallenge(archive_id, token_hash, now) {
      const r = await DB.prepare('DELETE FROM archive_challenge WHERE archive_id=? AND token_hash=? AND expires_at>?').bind(archive_id, token_hash, now).run();
      return !!(r && r.meta && r.meta.changes > 0);
    },
    // 그 해제가 운영자 휴지통 처리였는가(beta.55 E-2b): adminDeregister는 deregistered_at과 감사 행의
    // created_at에 **같은 now**를 쓴다. 사장님이 그 뒤 스스로 해제했다면 시각이 달라 false가 된다.
    async wasAdminDeregistered(restaurant_id, deregistered_at) {
      const r = await DB.prepare("SELECT 1 c FROM admin_action_log WHERE restaurant_id=? AND action='deregister' AND created_at=? LIMIT 1").bind(restaurant_id, deregistered_at).first();
      return !!r;
    },
    // 업무용 연락처(선택) upsert. 대상 restaurant_id가 없으면 영향 row 0(호출부에서 404 사전 체크).
    async setContact(restaurant_id, contact) {
      await DB.prepare('UPDATE public_key_registry SET contact_kakao=?, contact_email=? WHERE restaurant_id=?')
        .bind(contact.kakao_link, contact.email, restaurant_id).run();
    },
    async registeredAmong(ids) {
      if (!ids.length) return [];
      const ph = ids.map(() => '?').join(',');
      // 해제(휴지통) 상태는 '명단 받기 가능'이 아니다 — 활성 행만 반환한다(§4.12).
      const r = await DB.prepare('SELECT restaurant_id FROM public_key_registry WHERE deregistered_at IS NULL AND restaurant_id IN (' + ph + ')').bind(...ids).all();
      return (r.results || []).map(x => x.restaurant_id);
    },
    // 진단용 id 제외(beta.55 E-8): 예전 `NOT LIKE '__diag\_%'`는 앞의 '__'가 이스케이프되지 않아
    // '아무 두 글자 + diag_'로 시작하는 실제 id까지 숨겼다. 접두사 7글자를 그대로 비교한다.
    // 시도(+선택 시군구)로 등록 음식점 조회 — 정규화 후 '정확 일치'.
    //  · sigungu 있음: 정규화(district) = "{sido} {sigungu}"  (부분 일치 금지 — 서구/강서구 오매칭 방지)
    //  · sigungu 없음: 정규화(district) = sido  또는  "{sido} "로 시작(시도 경계를 공백으로 고정)
    // NULL district(레거시)는 제외. 이름 가나다 정렬(BINARY=한글 순서).
    // 정규화 식(SQL_NORM_DISTRICT)은 인덱스를 타지 못하지만 등록 음식점 테이블은 소규모라 무시 가능.
    async registeredByDistrict(sido, sigungu) {
      let sql = "SELECT restaurant_id, restaurant_name, district, registered_at, verified FROM public_key_registry WHERE deregistered_at IS NULL AND district IS NOT NULL AND substr(restaurant_id,1,7) <> '__diag_' AND ";
      const params = [];
      if (sigungu) {
        sql += SQL_NORM_DISTRICT + ' = ?';
        params.push(sido + ' ' + sigungu);
      } else {
        sql += '(' + SQL_NORM_DISTRICT + " = ? OR " + SQL_NORM_DISTRICT + " LIKE ? ESCAPE '\\')";
        params.push(sido, likeEscape(sido) + ' %');
      }
      sql += ' ORDER BY restaurant_name';
      const r = await DB.prepare(sql).bind(...params).all();
      // registered_at·verified는 담당자 웹의 "신규 등록" 배지·"실존 확인" 표시용(둘 다 개인정보 아님).
      return (r.results || []).map(x => ({
        restaurant_id: x.restaurant_id, restaurant_name: x.restaurant_name, district: x.district,
        registered_at: x.registered_at, verified: x.verified ? 1 : 0
      }));
    },
    // 제출 원자 저장(§4.7): summary + blob + (선택)consent를 한 배치 = 한 트랜잭션으로 쓴다.
    // 문장을 따로 실행하면 blob 삽입 실패 시 "요약만 있고 암호문이 없는" 고아 행이 남는다 —
    // 수신함(JOIN)에는 안 보이는데 재전송은 dedupe로 막히는 막다른 길이라 반드시 한 배치여야 한다.
    // agency_domain: 인증된 기관 이메일의 도메인(로컬파트 없음 — 개인정보 아님, §4.11).
    // sender_key(보완 V1): 보낸 사람별 대기 상한용 키(이메일 해시에서 만든 값 — 평문 아님). 컬럼이 없는 DB(마이그레이션 전)면 빼고 쓴다.
    async insertSubmission({ summary: s, blob: b, consent: c }, noSenderCol) {
      const withSender = !noSenderCol;
      const stmts = [
        (withSender
          ? DB.prepare('INSERT INTO deposit_summary (id,institution,department,restaurant_id,restaurant_name,year_month,total_amount,member_count,batch_hash,dedupe_key,status,created_at,agency_domain,sender_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          : DB.prepare('INSERT INTO deposit_summary (id,institution,department,restaurant_id,restaurant_name,year_month,total_amount,member_count,batch_hash,dedupe_key,status,created_at,agency_domain) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)'))
          .bind(s.id, s.institution, s.department, s.restaurant_id, s.restaurant_name, s.year_month, s.total_amount, s.member_count, s.batch_hash, s.dedupe_key != null ? s.dedupe_key : null, s.status, s.created_at, s.agency_domain != null ? s.agency_domain : null,
            ...(withSender ? [s.sender_key != null ? s.sender_key : null] : [])),
        DB.prepare('INSERT INTO encrypted_blob (id,summary_id,restaurant_id,ciphertext,delivered,created_at) VALUES (?,?,?,?,?,?)')
          .bind(b.id, b.summary_id, b.restaurant_id, b.ciphertext, b.delivered, b.created_at)
      ];
      if (c) stmts.push(DB.prepare('INSERT INTO consent_log (id,institution,department,year_month,agency_email_hash,consented_at) VALUES (?,?,?,?,?,?)')
        .bind(c.id, c.institution, c.department, c.year_month, c.agency_email_hash || null, c.consented_at));
      try { await DB.batch(stmts); }
      catch (e) {
        if (withSender && isColumnMissing(e)) return this.insertSubmission({ summary: s, blob: b, consent: c }, true);
        throw e;
      }
    },
    // 고아 요약 복구 전용(암호문만 뒤늦게 채워 넣는 경로). 문장 하나라 그 자체로 원자적이다.
    async insertBlob(b) {
      await DB.prepare('INSERT INTO encrypted_blob (id,summary_id,restaurant_id,ciphertext,delivered,created_at) VALUES (?,?,?,?,?,?)')
        .bind(b.id, b.summary_id, b.restaurant_id, b.ciphertext, b.delivered, b.created_at).run();
    },
    async hasBlob(summary_id) {
      const r = await DB.prepare('SELECT 1 c FROM encrypted_blob WHERE summary_id=? LIMIT 1').bind(summary_id).first();
      return !!r;
    },
    // 멱등 응답에 기존 건의 처리 상태(PENDING/APPROVED/REJECTED/EXPIRED)를 함께 실어주기 위해 status도,
    // 고아 복구 가능 여부(72시간 이내) 판정을 위해 created_at도 함께 조회한다.
    // dedupe_key가 NULL인 레거시 행(마이그레이션 백필 누락)은 이 조회에 걸리지 않을 뿐 오류가 되지는 않는다.
    async findSummaryByDedupe(restaurant_id, dedupe_key) {
      return await DB.prepare('SELECT id, status, created_at FROM deposit_summary WHERE restaurant_id=? AND dedupe_key=? LIMIT 1')
        .bind(restaurant_id, dedupe_key).first();
    },
    async getSummary(id) {
      return await DB.prepare('SELECT id, restaurant_id, status FROM deposit_summary WHERE id=?').bind(id).first();
    },
    async inbox(restaurant_id) {
      // 이중 방어(§6): cron이 하루 1회뿐이므로 status='PENDING'이어도 72시간 지난 항목은
      // 쿼리 조건(created_at)으로 직접 걸러낸다(cron이 아직 EXPIRED로 전이시키기 전이어도 안전).
      const cutoff = Date.now() - PENDING_TTL_MS;
      // batch_hash는 응답에 싣지 않는다(오라클 차단, §4.9) — 서버가 가진 값을 그대로 돌려주면
      // 명단을 아는 자가 "이 배치가 맞나"를 서버에 물어볼 수 있는 확인 채널이 된다. 수신 측
      // 검증은 blob 내부(암호문 평문)의 batch_hash로 수행한다.
      // agency_domain은 실어 보낸다(§4.11): 기관명은 담당자 자칭이라 서버가 검증할 수 없고,
      // 검증 가능한 유일한 단서가 '인증된 이메일 도메인'이므로 음식점 앱이 함께 표시해 대조하게 한다.
      // 구버전 토큰·마이그레이션 이전 행은 null 그대로 나간다(앱이 "확인 불가"로 표시).
      // beta.55(E-5): 한 번에 최대 INBOX_LIMIT(50)건, 오래된 것부터(예전과 같은 순서). 가게별 미수령 상한(30)이
      // 있어 정상 운용에서는 잘리지 않는다 — 상한 도입 전에 쌓인 건이 있어도 응답이 무한히 커지지 않게.
      const r = await DB.prepare("SELECT s.id as summary_id, s.institution, s.department, s.restaurant_id, s.restaurant_name, s.year_month, s.total_amount, s.member_count, s.agency_domain, s.created_at, s.status, b.ciphertext FROM deposit_summary s JOIN encrypted_blob b ON b.summary_id=s.id WHERE s.restaurant_id=? AND s.status='PENDING' AND s.created_at>? ORDER BY s.created_at LIMIT ?").bind(restaurant_id, cutoff, INBOX_LIMIT).all();
      return (r.results || []).map(row => ({
        summary_id: row.summary_id,
        summary: { institution: row.institution, department: row.department, restaurant_id: row.restaurant_id, restaurant_name: row.restaurant_name, year_month: row.year_month, total_amount: row.total_amount, member_count: row.member_count, agency_domain: row.agency_domain != null ? row.agency_domain : null, created_at: row.created_at },
        ciphertext: JSON.parse(row.ciphertext), status: row.status
      }));
    },
    // inbox와 동일 필터를 COUNT로만(행 본문·암호문을 읽지 않음). 알림 배지용 경량 조회.
    // encrypted_blob JOIN까지 동일하게 건다 — blob이 이미 파기된 고아 summary(수령 실패·부분 정리 등)는
    // /api/inbox에 나오지 않으므로, 세기만 하면 "열 수 없는 알림 배지"가 남는다.
    async inboxCount(restaurant_id) {
      const cutoff = Date.now() - PENDING_TTL_MS;
      const r = await DB.prepare("SELECT COUNT(*) c FROM deposit_summary s JOIN encrypted_blob b ON b.summary_id=s.id WHERE s.restaurant_id=? AND s.status='PENDING' AND s.created_at>?")
        .bind(restaurant_id, cutoff).first();
      return (r && r.c) || 0;
    },
    // 같은 필터 + 보낸 사람의 메일 도메인(2026-12, 도메인별 대기 상한). domain이 없으면(토큰 없는 제출) '도메인 없음' 묶음.
    // 보완 V1: domain은 조직 도메인 — 그 도메인 자체이거나 그 하위 도메인('.' + domain으로 끝남)인 건을 함께 센다.
    async inboxCountByDomain(restaurant_id, domain) {
      const cutoff = Date.now() - PENDING_TTL_MS;
      const r = domain
        ? await DB.prepare("SELECT COUNT(*) c FROM deposit_summary s JOIN encrypted_blob b ON b.summary_id=s.id WHERE s.restaurant_id=? AND s.status='PENDING' AND s.created_at>? AND (s.agency_domain=? OR (length(s.agency_domain)>length(?) AND substr(s.agency_domain, -(length(?)+1))=('.' || ?)))").bind(restaurant_id, cutoff, domain, domain, domain, domain).first()
        : await DB.prepare("SELECT COUNT(*) c FROM deposit_summary s JOIN encrypted_blob b ON b.summary_id=s.id WHERE s.restaurant_id=? AND s.status='PENDING' AND s.created_at>? AND s.agency_domain IS NULL").bind(restaurant_id, cutoff).first();
      return (r && r.c) || 0;
    },
    // 같은 필터 + 보낸 사람 키(보완 V1). 컬럼이 없으면(마이그레이션 전) 0 — 그때는 조직 도메인·가게 상한만 걸린다.
    async inboxCountBySender(restaurant_id, sender_key) {
      const cutoff = Date.now() - PENDING_TTL_MS;
      try {
        const r = await DB.prepare("SELECT COUNT(*) c FROM deposit_summary s JOIN encrypted_blob b ON b.summary_id=s.id WHERE s.restaurant_id=? AND s.status='PENDING' AND s.created_at>? AND s.sender_key=?").bind(restaurant_id, cutoff, sender_key).first();
        return (r && r.c) || 0;
      } catch (e) { if (isColumnMissing(e)) return 0; throw e; }
    },
    async setStatus(summary_id, status) {
      // 상태 전이 가드: PENDING인 건만 전이 가능. 영향 row 0이면 이미 처리·만료된 것.
      // processed_at: TTL 정리(30일) 기준 시각.
      const r = await DB.prepare("UPDATE deposit_summary SET status=?, processed_at=? WHERE id=? AND status='PENDING'")
        .bind(status, Date.now(), summary_id).run();
      return !!(r && r.meta && r.meta.changes > 0);
    },
    // beta.60(S-13): 승인·거절 = 상태 전이 + 암호문 삭제를 **한 배치(트랜잭션)** 로. 둘 다 되거나 둘 다 안 된다.
    // 삭제는 '그 건이 이제 PENDING이 아님'일 때만(전이가 실제로 일어난 경우·이미 처리된 경우).
    async setStatusAndPurge(summary_id, status) {
      const res = await DB.batch([
        DB.prepare("UPDATE deposit_summary SET status=?, processed_at=? WHERE id=? AND status='PENDING'").bind(status, Date.now(), summary_id),
        DB.prepare("DELETE FROM encrypted_blob WHERE summary_id=? AND EXISTS (SELECT 1 FROM deposit_summary WHERE id=? AND status<>'PENDING')").bind(summary_id, summary_id)
      ]);
      return !!(res && res[0] && res[0].meta && res[0].meta.changes > 0);
    },
    // 이미 처리된 건(PENDING 아님)에 남은 암호문 정리 — 409 재시도 경로에서 부른다.
    async purgeProcessedBlob(summary_id) {
      await DB.prepare("DELETE FROM encrypted_blob WHERE summary_id=? AND EXISTS (SELECT 1 FROM deposit_summary WHERE id=? AND status<>'PENDING')").bind(summary_id, summary_id).run();
    },
    async deleteBlob(summary_id) {
      // 데이터 보존 최소화: 수령(승인/거절) 즉시 또는 미수령 만료 시 암호문 파기.
      await DB.prepare('DELETE FROM encrypted_blob WHERE summary_id=?').bind(summary_id).run();
    },
    // ── 소유 증명 챌린지 ──
    // pk(beta.60 S-6): 발급 당시의 공개키. 마이그레이션 전에 발급된 행은 NULL(5분 안에 사라진다 — 소비 때 허용).
    async createChallenge(c) {
      await DB.prepare('INSERT INTO auth_challenge (restaurant_id,token_hash,expires_at,pk) VALUES (?,?,?,?)')
        .bind(c.restaurant_id, c.token_hash, c.expires_at, c.pk != null ? c.pk : null).run();
    },
    async consumeChallenge(restaurant_id, token_hash) {
      // 단일 DELETE로 조회+소비를 원자적으로 수행(경쟁 상태 방지). 발급 키가 지금 키와 같아야 한다(S-6).
      const now = Date.now();
      const r = await DB.prepare('DELETE FROM auth_challenge WHERE restaurant_id=? AND token_hash=? AND expires_at>? AND (pk IS NULL OR pk=(SELECT public_key FROM public_key_registry WHERE restaurant_id=?))')
        .bind(restaurant_id, token_hash, now, restaurant_id).run();
      return !!(r && r.meta && r.meta.changes > 0);
    },
    // 발급 전 정리·상한 검사(저장 남용 방어). cron(하루 1회)만으로는 만료분이 오래 남는다.
    async deleteExpiredChallenges(restaurant_id, now) {
      await DB.prepare('DELETE FROM auth_challenge WHERE restaurant_id=? AND expires_at<=?').bind(restaurant_id, now).run();
    },
    async countOpenChallenges(restaurant_id, now) {
      const r = await DB.prepare('SELECT COUNT(*) c FROM auth_challenge WHERE restaurant_id=? AND expires_at>?').bind(restaurant_id, now).first();
      return (r && r.c) || 0;
    },
    // 상한에 찼을 때 가장 먼저 만료될(=가장 오래된) 미만료 챌린지 n개를 지운다(beta.55 E-1).
    async deleteOldestChallenges(restaurant_id, now, n) {
      await DB.prepare('DELETE FROM auth_challenge WHERE rowid IN (SELECT rowid FROM auth_challenge WHERE restaurant_id=? AND expires_at>? ORDER BY expires_at ASC, rowid ASC LIMIT ?)')
        .bind(restaurant_id, now, n).run();
    },
    // ── 암호화 원장 백업 ──
    // b.gen이 있으면(조각 백업의 머리, §4.13) 머리 저장과 같은 배치로 다른 세대 조각을 지운다.
    // 머리 행의 gen 컬럼에는 이번 업로드의 gen을 그대로 적는다 — gen 없는 v1 업로드는 NULL로 되돌린다
    // (그 머리는 조각을 가리키지 않는다). 고아 조각 정리가 이 값으로 '머리의 세대'를 정확히 지킨다.
    // beta.60(S-9): ① 다른 세대 조각은 **최근 HEAD_SEG_GRACE_MS 동안 아무도 쓰지 않은 세대만** 지운다(진행 중인 다른
    //   세션의 업로드 보호). ② seg_count가 오면 그 세대의 조각 0..seg_count-1이 **모두 있을 때만** 머리를 쓰고 지운다.
    // 2026-12(전체 합계): 합계 행을 **같은 배치 안에서** 실제로 바뀌는 양(새 머리 - 옛 머리 - 이 배치가 지우는 옛 세대 조각)만큼
    //   고친다 — 미리 읽어 둔 값으로 빼면, 그 사이 같은 가게의 다른 요청이 옛 세대를 다시 써서 지워지지 않을 때 합계가 실제보다 작아진다.
    //   늘어나는 쓰기는 고친 합계가 limit 이하일 때만 쓰고, 못 쓰면 같은 배치에서 되돌린다(전부 한 트랜잭션).
    //   반환: true(썼다) | 'segments_missing'(seg_count 조건) | 'storage_full'(전체 상한).
    async upsertLedgerBackup(b, limit) {
      const g = b.gen ? String(b.gen) : null;
      const rid = b.restaurant_id, len = String(b.blob).length;
      const upsertTail = ' ON CONFLICT(restaurant_id) DO UPDATE SET blob=excluded.blob, blob_hash=excluded.blob_hash, updated_at=excluded.updated_at, gen=excluded.gen';
      const n = g && b.seg_count != null ? Number(b.seg_count) : null;
      const seg = n == null ? '1=1' : '(SELECT COUNT(*) FROM ledger_backup_seg WHERE restaurant_id=? AND gen=? AND seg_no>=0 AND seg_no<?)=?';
      const segA = n == null ? [] : [rid, g, n, n];
      const stale = 'restaurant_id=? AND gen<>? AND gen IN (SELECT gen FROM ledger_backup_seg WHERE restaurant_id=? GROUP BY gen HAVING MAX(updated_at)<?)';
      const staleA = g ? [rid, g, rid, b.updated_at - HEAD_SEG_GRACE_MS] : [];
      const delta = '((? - COALESCE((SELECT length(blob) FROM ledger_backup WHERE restaurant_id=?),0))' +
        (g ? ' - (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg WHERE ' + stale + ')' : '') + ')';
      const deltaA = [len, rid, ...staleA];
      const ok = limit == null ? '1=1' : '(' + delta + ' <= 0 OR (SELECT count FROM stats_counter WHERE name=?) <= ?)';
      const okA = limit == null ? [] : [...deltaA, BACKUP_TOTAL_COUNTER, limit];
      const wrote = 'EXISTS (SELECT 1 FROM ledger_backup WHERE restaurant_id=? AND updated_at=? AND gen IS ? AND length(blob)=?)';
      const wroteA = [rid, b.updated_at, g, len];
      const stmts = [
        DB.prepare('UPDATE stats_counter SET count=MAX(0, count + ' + delta + ') WHERE name=? AND ' + seg).bind(...deltaA, BACKUP_TOTAL_COUNTER, ...segA),
        DB.prepare('INSERT INTO ledger_backup (restaurant_id,blob,blob_hash,updated_at,gen) SELECT ?,?,?,?,? WHERE ' + seg + ' AND ' + ok + upsertTail)
          .bind(rid, b.blob, b.blob_hash, b.updated_at, g, ...segA, ...okA)
      ];
      if (g) stmts.push(DB.prepare('DELETE FROM ledger_backup_seg WHERE ' + stale + ' AND ' + wrote).bind(...staleA, ...wroteA));
      // 못 썼으면(상한) 첫 문장의 더하기를 되돌린다 — 머리·조각이 그대로라 같은 식이 같은 값이다.
      stmts.push(DB.prepare('UPDATE stats_counter SET count=MAX(0, count - ' + delta + ') WHERE name=? AND ' + seg + ' AND NOT ' + wrote)
        .bind(...deltaA, BACKUP_TOTAL_COUNTER, ...segA, ...wroteA));
      const res = await DB.batch(stmts);
      if (res && res[1] && res[1].meta && res[1].meta.changes > 0) return true;
      if (n != null) {
        const c = await DB.prepare('SELECT COUNT(*) c FROM ledger_backup_seg WHERE restaurant_id=? AND gen=? AND seg_no>=0 AND seg_no<?').bind(rid, g, n).first();
        if (!c || Number(c.c) !== n) return 'segments_missing';
      }
      return 'storage_full';
    },
    // gen은 서버 안에서만 쓴다(/api/ledger-backup/get 응답은 blob·blob_hash·updated_at 그대로).
    async getLedgerBackup(restaurant_id) {
      return await DB.prepare('SELECT blob, blob_hash, updated_at, gen FROM ledger_backup WHERE restaurant_id=?').bind(restaurant_id).first();
    },
    // 머리와 조각을 한 배치로 지운다. since(인수 시각)가 있으면 그 뒤에 쓰인 것만 — 인수 전 옛 백업은
    // 새 주인이 지울 수 있는 '자기 것'이 아니다(cron 몫). 반환: 하나라도 지웠으면 true.
    // 2026-12: 전체 합계는 같은 배치 안에서 지워지는 바로 그 행들의 글자 수만큼 뺀다.
    async deleteLedgerBackup(restaurant_id, since = 0) {
      const res = await DB.batch([
        DB.prepare('UPDATE stats_counter SET count=MAX(0, count - (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup WHERE restaurant_id=? AND updated_at>=?) - (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg WHERE restaurant_id=? AND updated_at>=?)) WHERE name=?')
          .bind(restaurant_id, since, restaurant_id, since, BACKUP_TOTAL_COUNTER),
        DB.prepare('DELETE FROM ledger_backup WHERE restaurant_id=? AND updated_at>=?').bind(restaurant_id, since),
        DB.prepare('DELETE FROM ledger_backup_seg WHERE restaurant_id=? AND updated_at>=?').bind(restaurant_id, since)
      ]);
      return (res || []).slice(1).some(x => x && x.meta && x.meta.changes > 0);
    },
    // ── 조각 백업(§4.13) ──
    // withChars(beta.60 S-10): 글자 수 할당량이 있는 가게만 length(blob) 합계를 센다(큰 가게에서 본문을 읽지 않게).
    // 2026-12: 글자 수를 셀 때는 그 가게 머리의 길이(headChars)도 함께 돌려준다(가게당 상한 = 조각 합계 + 머리).
    async countLedgerSegs(restaurant_id, gen, seg_no, withChars) {
      const sql = withChars
        ? 'SELECT COUNT(*) c, COALESCE(SUM(CASE WHEN gen=? AND seg_no=? THEN 1 ELSE 0 END),0) e, COALESCE(SUM(length(blob)),0) ch, COALESCE(SUM(CASE WHEN gen=? AND seg_no=? THEN length(blob) ELSE 0 END),0) ech, (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup WHERE restaurant_id=?) hch FROM ledger_backup_seg WHERE restaurant_id=?'
        : 'SELECT COUNT(*) c, COALESCE(SUM(CASE WHEN gen=? AND seg_no=? THEN 1 ELSE 0 END),0) e FROM ledger_backup_seg WHERE restaurant_id=?';
      const r = await (withChars ? DB.prepare(sql).bind(gen, seg_no, gen, seg_no, restaurant_id, restaurant_id) : DB.prepare(sql).bind(gen, seg_no, restaurant_id)).first();
      return { total: (r && r.c) || 0, exists: !!(r && r.e), chars: Number(r && r.ch) || 0, existingChars: Number(r && r.ech) || 0, headChars: Number(r && r.hch) || 0 };
    },
    // ── 서버 전체 백업 글자 수(2026-12) ── stats_counter의 한 행(backup_chars_total). 쓰고 지우는 배치가 그 안에서 실제로 바뀌는
    //   양만큼 고친다(upsertLedgerSeg·upsertLedgerBackup·deleteLedgerBackup·deleteSegGens·일일 정리). 행이 없으면(배포 직후) 쓰기 전에
    //   실제 합계로 한 번 만든다(ensureBackupTotal). 일일 정리 회차가 recomputeBackupTotal로 다시 맞춘다(안전망).
    async ensureBackupTotal() {
      const has = await DB.prepare('SELECT 1 c FROM stats_counter WHERE name=?').bind(BACKUP_TOTAL_COUNTER).first();
      if (!has) await DB.prepare('INSERT OR IGNORE INTO stats_counter (name,count) VALUES (?, ' + BACKUP_TOTAL_SUM_SQL + ')').bind(BACKUP_TOTAL_COUNTER).run();
    },
    async recomputeBackupTotal() {
      await DB.prepare('INSERT INTO stats_counter (name,count) VALUES (?, ' + BACKUP_TOTAL_SUM_SQL + ') ON CONFLICT(name) DO UPDATE SET count=excluded.count').bind(BACKUP_TOTAL_COUNTER).run();
      const r = await DB.prepare('SELECT count FROM stats_counter WHERE name=?').bind(BACKUP_TOTAL_COUNTER).first();
      return Number(r && r.count) || 0;
    },
    // 조각 1개 upsert + 같은 배치에서 합계 고치기(새 길이 - 같은 자리의 옛 길이). 늘어나는 쓰기는 고친 합계가 limit 이하일 때만 쓰고,
    // 못 쓰면 같은 배치에서 되돌린다. 반환: true | 'storage_full'.
    async upsertLedgerSeg(x, limit) {
      const len = String(x.blob).length;
      const d = '(? - COALESCE((SELECT length(blob) FROM ledger_backup_seg WHERE restaurant_id=? AND gen=? AND seg_no=?),0))';
      const dA = [len, x.restaurant_id, x.gen, x.seg_no];
      const ok = limit == null ? '1=1' : '(' + d + ' <= 0 OR (SELECT count FROM stats_counter WHERE name=?) <= ?)';
      const okA = limit == null ? [] : [...dA, BACKUP_TOTAL_COUNTER, limit];
      const res = await DB.batch([
        DB.prepare('UPDATE stats_counter SET count=MAX(0, count + ' + d + ') WHERE name=?').bind(...dA, BACKUP_TOTAL_COUNTER),
        DB.prepare('INSERT INTO ledger_backup_seg (restaurant_id,gen,seg_no,blob,blob_hash,updated_at) SELECT ?,?,?,?,?,? WHERE ' + ok +
          ' ON CONFLICT(restaurant_id,gen,seg_no) DO UPDATE SET blob=excluded.blob, blob_hash=excluded.blob_hash, updated_at=excluded.updated_at')
          .bind(x.restaurant_id, x.gen, x.seg_no, x.blob, x.blob_hash, x.updated_at, ...okA),
        // 썼으면 같은 자리 길이 = 새 길이라 d=0(되돌릴 것 없음), 못 썼으면 d가 그대로라 첫 문장을 되돌린다.
        DB.prepare('UPDATE stats_counter SET count=MAX(0, count - ' + d + ') WHERE name=? AND ' + d + ' > 0').bind(...dA, BACKUP_TOTAL_COUNTER, ...dA)
      ]);
      return res && res[1] && res[1].meta && res[1].meta.changes > 0 ? true : 'storage_full';
    },
    async getLedgerSegs(restaurant_id, gen, seg_nos) {
      if (!seg_nos.length) return [];
      const ph = seg_nos.map(() => '?').join(',');
      const r = await DB.prepare('SELECT seg_no, blob, blob_hash, updated_at FROM ledger_backup_seg WHERE restaurant_id=? AND gen=? AND seg_no IN (' + ph + ')')
        .bind(restaurant_id, gen, ...seg_nos).all();
      return r.results || [];
    },
    async listLedgerSegs(restaurant_id) {
      const r = await DB.prepare('SELECT gen, seg_no, blob_hash, updated_at, length(blob) AS size FROM ledger_backup_seg WHERE restaurant_id=? ORDER BY gen, seg_no')
        .bind(restaurant_id).all();
      return r.results || [];
    },
    // 한 가게의 세대별 최근 updated_at(고아 판정용 — 본문 없음).
    // 2026-12: 세대별 글자 수(chars)도 함께(머리 상한·전체 합계 보정용).
    async segGenStats(restaurant_id) {
      const r = await DB.prepare('SELECT gen, MAX(updated_at) AS mx, COALESCE(SUM(length(blob)),0) AS ch FROM ledger_backup_seg WHERE restaurant_id=? GROUP BY gen')
        .bind(restaurant_id).all();
      return (r.results || []).map(x => ({ gen: x.gen, mx: Number(x.mx), chars: Number(x.ch) || 0 }));
    },
    // 고른 세대의 조각 중 cutoff보다 오래된 행만 지운다(바인딩: restaurant_id·cutoff 2개 + gen 최대 97개 = 99).
    // 2026-12: 청크마다 [합계에서 지울 행 글자 수 빼기, 지우기]를 한 배치로(같은 조건 — 같은 행). 첫 문장 바인딩 = 2 + 97 + 이름 1 = 100.
    async deleteSegGens(restaurant_id, gens, cutoff) {
      for (const part of chunkIds(gens, CLEANUP_CHUNK - 2)) {
        const ph = part.map(() => '?').join(',');
        const where = 'restaurant_id=? AND updated_at<? AND gen IN (' + ph + ')';
        await DB.batch([
          DB.prepare('UPDATE stats_counter SET count=MAX(0, count - (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg WHERE ' + where + ')) WHERE name=?')
            .bind(restaurant_id, cutoff, ...part, BACKUP_TOTAL_COUNTER),
          DB.prepare('DELETE FROM ledger_backup_seg WHERE ' + where).bind(restaurant_id, cutoff, ...part)
        ]);
      }
    },
    // ── 기관 OTP ──
    // agency_otp.email / agency_token.email 컬럼에는 **이메일의 SHA-256 해시**만 넣는다(평문 미저장,
    // §0). 스키마 변경 없이 같은 TEXT 컬럼을 재사용하며, 코드에서는 email_hash로 별칭해 읽는다.
    async getAgencyOtp(emailHash) {
      return await DB.prepare('SELECT email AS email_hash, otp_hash, expires_at, attempts, created_at FROM agency_otp WHERE email=?').bind(emailHash).first();
    },
    async upsertAgencyOtp(o) {
      await DB.prepare('DELETE FROM agency_otp WHERE email=?').bind(o.email_hash).run();
      await DB.prepare('INSERT INTO agency_otp (email,otp_hash,expires_at,attempts,created_at) VALUES (?,?,?,?,?)')
        .bind(o.email_hash, o.otp_hash, o.expires_at, o.attempts, o.created_at).run();
    },
    async incrementAgencyOtpAttempts(emailHash) {
      await DB.prepare('UPDATE agency_otp SET attempts=attempts+1 WHERE email=?').bind(emailHash).run();
    },
    // beta.55(E-4): 조건부 원자 증가 — attempts<max일 때만 +1. 갱신된 행이 있으면 true(비교해도 된다).
    async tryIncrementAgencyOtpAttempts(emailHash, max) {
      const r = await DB.prepare('UPDATE agency_otp SET attempts=attempts+1 WHERE email=? AND attempts<?').bind(emailHash, max).run();
      return !!(r && r.meta && r.meta.changes > 0);
    },
    // 맞힌 OTP 소비: 같은 해시의 행을 지운 요청만 true(병렬로 같은 코드를 보내도 토큰은 1개).
    async consumeAgencyOtp(emailHash, otpHash) {
      const r = await DB.prepare('DELETE FROM agency_otp WHERE email=? AND otp_hash=?').bind(emailHash, otpHash).run();
      return !!(r && r.meta && r.meta.changes > 0);
    },
    async deleteAgencyOtp(emailHash) {
      await DB.prepare('DELETE FROM agency_otp WHERE email=?').bind(emailHash).run();
    },
    async createAgencyToken(t) {
      // email 컬럼 = 이메일 해시(평문 미저장), email_domain 컬럼 = 도메인 부분만(로컬파트 없음, §4.11).
      // 도메인은 해시하지 않는다 — 음식점 앱에 사람이 읽는 형태로 전달해야 대조가 가능하고,
      // 로컬파트가 없으므로 개인을 식별하지 않는다(§0 불변식 유지).
      await DB.prepare('INSERT INTO agency_token (token_hash,email,expires_at,email_domain) VALUES (?,?,?,?)')
        .bind(t.token_hash, t.email_hash, t.expires_at, t.email_domain != null ? t.email_domain : null).run();
    },
    async getAgencyToken(token_hash) {
      return await DB.prepare('SELECT email AS email_hash, email_domain, expires_at FROM agency_token WHERE token_hash=?').bind(token_hash).first();
    },
    // 담당자 로그아웃(beta.61): 그 토큰 한 줄만 지운다(없으면 0행 — 멱등).
    async deleteAgencyToken(token_hash) {
      await DB.prepare('DELETE FROM agency_token WHERE token_hash=?').bind(token_hash).run();
    },
    // ── 열쇠 지문 확인 기록(§4.8) ── 기관+부서+음식점 단위 1행(upsert). 장기 보관(정리 대상 아님).
    // beta.60(S-12): 새 기록은 도메인별 표 agency_keycheck_dom(키 = 도메인·기관·부서·음식점)에만 쓴다 — 다른 도메인이
    //   같은 기관·부서명을 적어도 남의 기록을 덮어쓸 수 없다. 옛 표 agency_keycheck는 더 쓰지 않고 읽기만 한다
    //   (같은 도메인이 남긴 옛 기록은 새 기록이 생기기 전까지 그대로 인정 — 기존 행을 고치는 마이그레이션 없음).
    //   도메인이 없는 구버전 토큰의 확인은 저장하지 않는다(어차피 조회되지 않는다).
    async upsertKeycheck(k) {
      if (!k.agency_domain) return;
      await DB.prepare('INSERT INTO agency_keycheck_dom (agency_domain,institution,department,restaurant_id,fingerprint,checked_at) VALUES (?,?,?,?,?,?) ON CONFLICT(agency_domain,institution,department,restaurant_id) DO UPDATE SET fingerprint=excluded.fingerprint, checked_at=excluded.checked_at')
        .bind(k.agency_domain, k.institution, k.department, k.restaurant_id, k.fingerprint, k.checked_at).run();
    },
    async getKeycheck(institution, department, restaurant_id, agency_domain) {
      if (!agency_domain) return null;
      const d = await DB.prepare('SELECT fingerprint, checked_at, agency_domain FROM agency_keycheck_dom WHERE agency_domain=? AND institution=? AND department=? AND restaurant_id=?')
        .bind(agency_domain, institution, department, restaurant_id).first();
      if (d) return d;
      return await DB.prepare('SELECT fingerprint, checked_at, agency_domain FROM agency_keycheck WHERE institution=? AND department=? AND restaurant_id=? AND agency_domain=?')
        .bind(institution, department, restaurant_id, agency_domain).first();
    },
    // 도메인 결속(F5): 인증 도메인이 같은 행만. agency_domain이 NULL인 레거시 행은 어느 도메인의
    // 기록인지 알 수 없으므로 제외한다(토큰에 도메인이 없으면 결과도 비어 있다 — 구버전 토큰).
    async listKeychecks(institution, department, agency_domain) {
      if (!agency_domain) return [];
      const r = await DB.prepare(
        'SELECT restaurant_id, fingerprint, checked_at FROM agency_keycheck_dom WHERE agency_domain=? AND institution=? AND department=? ' +
        'UNION ALL SELECT k.restaurant_id, k.fingerprint, k.checked_at FROM agency_keycheck k WHERE k.institution=? AND k.department=? AND k.agency_domain=? ' +
        'AND NOT EXISTS (SELECT 1 FROM agency_keycheck_dom d WHERE d.agency_domain=k.agency_domain AND d.institution=k.institution AND d.department=k.department AND d.restaurant_id=k.restaurant_id) ' +
        'ORDER BY checked_at DESC')
        .bind(agency_domain, institution, department, institution, department, agency_domain).all();
      return (r.results || []).map(x => ({ restaurant_id: x.restaurant_id, fingerprint: x.fingerprint, checked_at: x.checked_at }));
    },
    // ── 사람 단위 지문 확인 기록(2026-12, agency_keycheck_person) ──
    // 쓰기는 이 표에만(키 = 기관·부서·가게·확인한 사람의 이메일 해시). 예전 두 표는 읽기만 하며 언제나 '남의 기록'(mine 0)이다.
    // 표가 없으면(마이그레이션 전 서버) 예전 도메인 표에 쓰고 예전 표만 읽는다 — 배포 순서가 어긋나도 확인 절차가 멈추지 않게.
    async upsertKeycheckPerson(k) {
      try {
        await DB.prepare('INSERT INTO agency_keycheck_person (institution,department,restaurant_id,email_hash,agency_domain,fingerprint,key_hash,checked_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(institution,department,restaurant_id,email_hash) DO UPDATE SET agency_domain=excluded.agency_domain, fingerprint=excluded.fingerprint, key_hash=excluded.key_hash, checked_at=excluded.checked_at')
          .bind(k.institution, k.department, k.restaurant_id, k.email_hash, k.agency_domain, k.fingerprint, k.key_hash != null ? k.key_hash : null, k.checked_at).run();
      } catch (e) {
        if (!isTableMissing(e, 'agency_keycheck_person')) throw e;
        await this.upsertKeycheck(k);
      }
    },
    // 후보 행(가게별로 여러 줄일 수 있다): {restaurant_id, fingerprint, key_hash, checked_at, mine, registered_at}. 고르기는 pickKeychecks.
    async listKeycheckRows(institution, department, agency_domain, email_hash, restaurant_id) {
      if (!agency_domain) return [];
      const one = restaurant_id != null;
      const legacy =
        'SELECT d.restaurant_id, d.fingerprint, NULL AS key_hash, d.checked_at, 0 AS mine FROM agency_keycheck_dom d WHERE d.agency_domain=? AND d.institution=? AND d.department=?' + (one ? ' AND d.restaurant_id=?' : '') +
        ' UNION ALL SELECT k.restaurant_id, k.fingerprint, NULL, k.checked_at, 0 FROM agency_keycheck k WHERE k.institution=? AND k.department=? AND k.agency_domain=?' + (one ? ' AND k.restaurant_id=?' : '') +
        ' AND NOT EXISTS (SELECT 1 FROM agency_keycheck_dom d2 WHERE d2.agency_domain=k.agency_domain AND d2.institution=k.institution AND d2.department=k.department AND d2.restaurant_id=k.restaurant_id)';
      const legacyArgs = one
        ? [agency_domain, institution, department, restaurant_id, institution, department, agency_domain, restaurant_id]
        : [agency_domain, institution, department, institution, department, agency_domain];
      const wrap = (inner) => 'SELECT u.restaurant_id, u.fingerprint, u.key_hash, u.checked_at, u.mine, r.registered_at FROM (' + inner + ') u LEFT JOIN public_key_registry r ON r.restaurant_id=u.restaurant_id AND r.deregistered_at IS NULL';
      const person = 'SELECT p.restaurant_id, p.fingerprint, p.key_hash, p.checked_at, CASE WHEN p.email_hash=? THEN 1 ELSE 0 END AS mine FROM agency_keycheck_person p WHERE p.agency_domain=? AND p.institution=? AND p.department=?' + (one ? ' AND p.restaurant_id=?' : '');
      const personArgs = one ? [email_hash || '', agency_domain, institution, department, restaurant_id] : [email_hash || '', agency_domain, institution, department];
      let r;
      try { r = await DB.prepare(wrap(person + ' UNION ALL ' + legacy)).bind(...personArgs, ...legacyArgs).all(); }
      catch (e) {
        if (!isTableMissing(e, 'agency_keycheck_person')) throw e;
        r = await DB.prepare(wrap(legacy)).bind(...legacyArgs).all();
      }
      return r.results || [];
    },
    async getKeycheckFor(institution, department, restaurant_id, agency_domain, email_hash) {
      const rows = await this.listKeycheckRows(institution, department, agency_domain, email_hash, restaurant_id);
      return pickKeychecks(rows)[0] || null;
    },
    // ── 비식별 집계 통계(조직정보·공개ID·누적 카운터·피드백만 — 개인정보 없음) ──
    // 2026-12: 마지막으로 본 시각(last_seen_at)을 함께 적는다 — 일일 정리 회차가 400일 넘게 보지 못한 행을 지운다.
    //   컬럼이 없으면(마이그레이션 전) 예전 문장으로 적는다.
    async noteInstitution(name) { await seenUpsert(DB, 'seen_institution', 'name', name); },
    async noteDepartment(key) { await seenUpsert(DB, 'seen_department', 'key', key); },
    async noteRestaurant(restaurant_id) { await seenUpsert(DB, 'seen_restaurant', 'restaurant_id', restaurant_id); },
    async incrCounter(name, by) {
      await DB.prepare('INSERT INTO stats_counter (name,count) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET count=count+?')
        .bind(name, by, by).run();
    },
    // 단일 카운터 조회(OTP 일일 발송 예산 검사용 — 전역 집계라 isolate 분산과 무관).
    async getCounter(name) {
      const r = await DB.prepare('SELECT count FROM stats_counter WHERE name=?').bind(name).first();
      return (r && r.count) || 0;
    },
    // beta.60(S-11): 조건부 원자 증가 — count<max일 때만 +1(행이 없으면 1로 만든다). 예약했으면 true.
    async reserveCounter(name, max) {
      const r = await DB.prepare('INSERT INTO stats_counter (name,count) VALUES (?,1) ON CONFLICT(name) DO UPDATE SET count=count+1 WHERE count<?')
        .bind(name, max).run();
      return !!(r && r.meta && r.meta.changes > 0);
    },
    async releaseCounter(name) {
      await DB.prepare('UPDATE stats_counter SET count=count-1 WHERE name=? AND count>0').bind(name).run();
    },
    async insertFeedback(f) {
      await DB.prepare('INSERT INTO feedback (id,role,message,contact,created_at) VALUES (?,?,?,?,?)')
        .bind(f.id, f.role, f.message, f.contact, f.created_at).run();
    },
    async getStats(currentYM) {
      const num = async (sql) => { const r = await DB.prepare(sql).first(); return (r && r.c) || 0; };
      const counter = async (name) => { const r = await DB.prepare('SELECT count FROM stats_counter WHERE name=?').bind(name).first(); return (r && r.count) || 0; };
      const fb = await DB.prepare('SELECT role,message,contact,created_at FROM feedback ORDER BY created_at DESC LIMIT 50').all();
      return {
        restaurants: {
          // current = '현재 등록 유지 중' — 해제(휴지통) 상태는 빼야 의미가 맞는다(§4.12).
          current: await num('SELECT COUNT(*) c FROM public_key_registry WHERE deregistered_at IS NULL'),
          total: await num('SELECT COUNT(*) c FROM seen_restaurant')
        },
        institutions_total: await num('SELECT COUNT(*) c FROM seen_institution'),
        departments_total: await num('SELECT COUNT(*) c FROM seen_department'),
        sends: { total: await counter('sends'), this_month: await counter('sends_' + currentYM) },
        pending: await num("SELECT COUNT(*) c FROM deposit_summary WHERE status='PENDING'"),
        members_total: await counter('members_total'),
        amount_total: await counter('amount_total'),
        feedback: (fb.results || []).map(f => ({ role: f.role, message: f.message, contact: f.contact, created_at: f.created_at }))
      };
    },
    // ── 운영자 등록 가게 관리 ──
    // 연락처는 값이 아니라 있음/없음(0|1)만, 원장 백업도 존재 여부만 읽는다. pending은 수신함과 같은
    // 기준(PENDING + 72시간 이내). 등록 가게 테이블은 소규모라 상관 서브쿼리로 충분하다.
    async adminListRegistry(pendingCutoff) {
      const r = await DB.prepare(
        "SELECT r.restaurant_id, r.restaurant_name, r.district, r.registered_at, r.deregistered_at, r.verified," +
        " CASE WHEN COALESCE(r.contact_kakao,'')<>'' OR COALESCE(r.contact_email,'')<>'' THEN 1 ELSE 0 END AS has_contact," +
        // 인수(beta.55) 전 옛 백업은 지금 주인의 것이 아니므로 '있음'으로 세지 않는다.
        " EXISTS(SELECT 1 FROM ledger_backup b WHERE b.restaurant_id=r.restaurant_id AND b.updated_at >= COALESCE(r.taken_over_at,0)) AS has_backup," +
        " (SELECT COUNT(*) FROM deposit_summary s WHERE s.restaurant_id=r.restaurant_id AND s.status='PENDING' AND s.created_at > ?) AS pending" +
        " FROM public_key_registry r ORDER BY r.registered_at DESC LIMIT 500"
      ).bind(pendingCutoff).all();
      return r.results || [];
    },
    // 휴지통 처리 + 감사 기록을 한 배치(트랜잭션)로. 갱신은 '아직 활성인 행'에만(이미 해제된 행의 시각을
    // 덮어써 30일 유예를 늘리지 않는다), 감사 행은 그 갱신이 실제로 일어났을 때만 들어간다.
    // 반환: 실제로 휴지통에 넣었으면 true.
    async adminDeregister({ restaurant_id, now, log }) {
      const res = await DB.batch([
        DB.prepare('UPDATE public_key_registry SET deregistered_at=? WHERE restaurant_id=? AND deregistered_at IS NULL').bind(now, restaurant_id),
        DB.prepare('INSERT INTO admin_action_log (id,action,restaurant_id,reason_code,memo,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM public_key_registry WHERE restaurant_id=? AND deregistered_at=?)')
          .bind(log.id, log.action, log.restaurant_id, log.reason_code, log.memo, log.created_at, restaurant_id, now)
      ]);
      return !!(res && res[0] && res[0].meta && res[0].meta.changes > 0);
    },
    async adminCountActionsSince(ts) {
      const r = await DB.prepare('SELECT COUNT(*) c FROM admin_action_log WHERE created_at > ?').bind(ts).first();
      return (r && r.c) || 0;
    },
    async adminListActions(limit) {
      const r = await DB.prepare('SELECT action, restaurant_id, reason_code, memo, created_at FROM admin_action_log ORDER BY created_at DESC LIMIT ?').bind(limit).all();
      return (r.results || []).map(x => ({ action: x.action, restaurant_id: x.restaurant_id, reason_code: x.reason_code, memo: x.memo, created_at: x.created_at }));
    },
    // ── 운영자 대시보드 스냅샷(PROTOCOL §8.5) ──
    // 원자료는 **읽기 문장 8개를 한 batch**(D1 호출 1회·한 트랜잭션 = 일관된 한 시점)로 모은다. 표 전체를 한 번씩 훑는 집계라
    // 가게 수백 곳·조각 수천 행에서도 읽는 행은 수만 행 수준이다(주 1회 + 수동). 개인정보 열(직원명·이메일 해시·토큰·공개키·
    // 암호문 본문·기관/부서 이름)은 **SELECT하지 않는다** — 기관·부서는 DISTINCT 개수만, 암호문은 length()만 읽는다.
    // D1 크기: 결과 meta.size_after("the size of the database after the query is successfully applied" — Cloudflare D1 문서
    // worker-api/return-object, SELECT에도 실림)를 쓴다. 없으면 null(node:sqlite 어댑터·메모리 store).
    async snapshotGatherRaw(p) {
      const notDiag = "substr(restaurant_id,1,7) <> '__diag_'";
      const res = await DB.batch([
        // 1) 가게별: 지금 주인의 마지막 백업 시각(인수 전 옛 백업 제외 — adminListRegistry와 같은 기준) + 지금 머리 세대에 서명 조각(500~999)이 있는가
        DB.prepare(
          'SELECT r.restaurant_id, r.restaurant_name, r.district, r.registered_at, r.verified, r.deregistered_at,' +
          ' (SELECT b.updated_at FROM ledger_backup b WHERE b.restaurant_id=r.restaurant_id AND b.updated_at >= COALESCE(r.taken_over_at,0)) AS last_backup_at,' +
          ' EXISTS(SELECT 1 FROM ledger_backup b JOIN ledger_backup_seg s ON s.restaurant_id=b.restaurant_id AND s.gen=b.gen' +
          '   WHERE b.restaurant_id=r.restaurant_id AND b.updated_at >= COALESCE(r.taken_over_at,0) AND s.seg_no >= 500) AS has_sigs' +
          ' FROM public_key_registry r'),
        // 2) 명단 요약(숫자 열 + 가게 관리번호): 지난 30일 접수분 + 지금 대기 중(진단 가게 제외). 가게별 건수(per_store)도 여기서 센다.
        DB.prepare("SELECT restaurant_id, status, created_at, processed_at, member_count, total_amount FROM deposit_summary WHERE " + notDiag + " AND (created_at >= ? OR status='PENDING')").bind(p.since30),
        // 3) 지난 30일 기관·부서 **개수만**(이름은 DB 밖으로 나오지 않는다)
        DB.prepare("SELECT COUNT(DISTINCT institution) i, COUNT(DISTINCT institution || char(31) || department) d FROM deposit_summary WHERE " + notDiag + " AND created_at >= ?").bind(p.since30),
        // 4) 만료되지 않은 담당자 인증 토큰 수와 도메인 수(도메인 이름은 읽지 않는다)
        DB.prepare('SELECT COUNT(*) n, COUNT(DISTINCT email_domain) d FROM agency_token WHERE expires_at > ?').bind(p.now),
        // 5) 카운터: 누적 4종 + 인증 메일 일 카운터(지난 7일·이번 달)
        DB.prepare('SELECT name, count FROM stats_counter WHERE name IN (?,?,?,?,?) OR (name >= ? AND name <= ?) OR (name >= ? AND name <= ?)')
          .bind(p.counterNames[0], p.counterNames[1], p.counterNames[2], p.counterNames[3], p.counterNames[4], p.otpFrom, p.otpTo, p.originFrom, p.originTo),
        // 6) 표별 행 수와 기타 개수(한 행)
        DB.prepare(
          'SELECT (SELECT COUNT(*) FROM seen_restaurant) seen_restaurants, (SELECT COUNT(*) FROM seen_institution) seen_institutions,' +
          ' (SELECT COUNT(*) FROM seen_department) seen_departments,' +
          ' (SELECT COUNT(*) FROM public_key_registry) registry, (SELECT COUNT(*) FROM public_key_registry WHERE deregistered_at IS NULL) registry_current,' +
          " (SELECT COUNT(*) FROM deposit_summary) summaries, (SELECT COUNT(*) FROM deposit_summary WHERE status='PENDING') pending_all," +
          ' (SELECT COUNT(*) FROM encrypted_blob) blobs, (SELECT COUNT(*) FROM ledger_backup_archive) archives,' +
          ' (SELECT COUNT(*) FROM agency_token) tokens, (SELECT COUNT(*) FROM consent_log) consent,' +
          ' (SELECT COUNT(*) FROM feedback) feedback, (SELECT COUNT(*) FROM feedback WHERE created_at >= ?) feedback7,' +
          ' (SELECT COUNT(*) FROM admin_action_log WHERE created_at >= ?) admin_actions30, (SELECT COUNT(*) FROM admin_snapshot) snapshots'
        ).bind(p.since7, p.since30),
        // 7) 백업 머리 행 수·글자 수 + (2026-12) 보관 칸 글자 수(서버 전체 백업 합계에 들어간다)
        DB.prepare('SELECT COUNT(*) n, COALESCE(SUM(length(blob)),0) c, (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive_seg) ac FROM ledger_backup'),
        // 8) 조각 행 수·글자 수 — 가게 × (장부 0~499 / 서명 500~999) × (지금 주인의 머리 세대인가)로 한 번 훑기.
        //    전체 합(storage)은 모든 행을, 가게별 크기(per_store)는 cur=1 행만 쓴다. 가게마다 문장을 늘리지 않는다.
        DB.prepare(
          'SELECT s.restaurant_id rid, CASE WHEN s.seg_no >= 500 THEN 1 ELSE 0 END sig,' +
          ' CASE WHEN b.gen IS NOT NULL AND s.gen = b.gen AND b.updated_at >= COALESCE(r.taken_over_at,0) THEN 1 ELSE 0 END cur,' +
          ' COUNT(*) n, COALESCE(SUM(length(s.blob)),0) c' +
          ' FROM ledger_backup_seg s LEFT JOIN ledger_backup b ON b.restaurant_id = s.restaurant_id' +
          ' LEFT JOIN public_key_registry r ON r.restaurant_id = s.restaurant_id' +
          ' GROUP BY s.restaurant_id, sig, cur')
      ]);
      const rows = (i) => (res[i] && res[i].results) || [];
      const counters = {};
      for (const x of rows(4)) counters[x.name] = Number(x.count) || 0;
      const segs = { ledger: { n: 0, chars: 0 }, sig: { n: 0, chars: 0 } };
      const store_segs = {};
      for (const x of rows(7)) {
        const k = Number(x.sig) ? 'sig' : 'ledger', n = Number(x.n) || 0, c = Number(x.c) || 0;
        segs[k].n += n; segs[k].chars += c;
        if (Number(x.cur)) {
          const t = store_segs[x.rid] || (store_segs[x.rid] = { ledger: 0, sig: 0 });
          t[k] += c;
        }
      }
      const d3 = rows(2)[0] || {}, t4 = rows(3)[0] || {}, h7 = rows(6)[0] || {};
      let db_bytes = null;
      for (const x of res || []) {
        const v = x && x.meta && x.meta.size_after;
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) db_bytes = v;
      }
      return {
        registry: rows(0), summaries: rows(1),
        distinct30: { institutions: Number(d3.i) || 0, departments: Number(d3.d) || 0 },
        tokens: { active: Number(t4.n) || 0, domains: Number(t4.d) || 0 },
        counters, counts: rows(5)[0] || {}, heads: { n: Number(h7.n) || 0, chars: Number(h7.c) || 0 }, segs, store_segs, db_bytes,
        archive_chars: Number(h7.ac) || 0
      };
    },
    // 가장 최근 스냅샷 한 건(kind를 주면 그 종류만). 없으면 null. 표가 없으면 'no such table'로 던진다(호출부가 503/건너뜀으로 바꾼다).
    async snapshotLatest(kind) {
      const r = kind
        ? await DB.prepare('SELECT taken_at, kind, data FROM admin_snapshot WHERE kind=? ORDER BY taken_at DESC LIMIT 1').bind(kind).first()
        : await DB.prepare('SELECT taken_at, kind, data FROM admin_snapshot ORDER BY taken_at DESC LIMIT 1').first();
      return r || null;
    },
    async snapshotList(kind, limit) {
      const r = await DB.prepare('SELECT taken_at, kind, data FROM admin_snapshot WHERE kind=? ORDER BY taken_at DESC LIMIT ?').bind(kind, limit).all();
      return r.results || [];
    },
    // 저장 + (manual이면) 예전 manual 삭제를 한 배치로 — manual은 언제나 가장 최근 한 건만 남는다.
    async snapshotSave(s) {
      const stmts = [DB.prepare('INSERT OR REPLACE INTO admin_snapshot (taken_at, kind, data) VALUES (?,?,?)').bind(s.taken_at, s.kind, s.data)];
      if (s.kind === 'manual') stmts.push(DB.prepare("DELETE FROM admin_snapshot WHERE kind='manual' AND taken_at <> ?").bind(s.taken_at));
      await DB.batch(stmts);
    },
    async snapshotPruneWeekly(cutoff) {
      const r = await DB.prepare("DELETE FROM admin_snapshot WHERE kind='weekly' AND taken_at < ?").bind(cutoff).run();
      return Number(r && r.meta && r.meta.changes) || 0;
    },
    // ── 미수령 72시간 만료(매시 cron — beta.60 S-14) ──
    // 72시간 지난 PENDING → EXPIRED 전이 + 암호문 파기(§6). 99개씩 IN (...) 배치, 청크마다 삭제·전이를 한 트랜잭션으로.
    // ⚠️ 바인딩 100개 상한: processed_at 1개 + id 99개 = 100. CLEANUP_CHUNK를 100으로 올리면
    //    전이 문장만 101개가 되어 만료 건이 몰린 날 cron이 통째로 실패한다. 반환: 만료시킨 건수.
    async expirePending(now) {
      const pendingCutoff = now - PENDING_TTL_MS;
      const expiredRows = await DB.prepare("SELECT id FROM deposit_summary WHERE status='PENDING' AND created_at < ?").bind(pendingCutoff).all();
      const expiredIds = (expiredRows.results || []).map(r => r.id);
      for (const part of chunkIds(expiredIds, CLEANUP_CHUNK)) {
        const ph = part.map(() => '?').join(',');
        await DB.batch([
          DB.prepare('DELETE FROM encrypted_blob WHERE summary_id IN (' + ph + ')').bind(...part),
          DB.prepare("UPDATE deposit_summary SET status='EXPIRED', processed_at=? WHERE status='PENDING' AND id IN (" + ph + ")").bind(now, ...part)
        ]);
      }
      return expiredIds.length;
    },
    // ── TTL 정리(개인정보 최소화 목적). cron에서 호출. ──
    // beta.55(E-10): 단계마다 try/catch — 예전에는 한 단계가 던지면 그 뒤 단계(휴지통 비우기 등)가
    // 그날 통째로 건너뛰어졌다. 실패한 단계 이름·메시지만 errors에 담아 돌려준다(개인정보 없음).
    // 질의 수(무료 플랜 상한 호출당 50, batch는 1로 셈): 고정 19회(대상 조회 3·인증 정리 4·consent·feedback·인수 전 2·고아·보관 칸
    //   + 2026-12: 하루짜리 카운터 2·백업 합계 2·seen 1·사람별 확인 기록 1)
    //   + ⌈미수령 만료 대상/99⌉ + ⌈처리 완료 30일 경과/99⌉ + ⌈휴지통 30일 경과/99⌉ — 세 묶음 합계 약 3,600건(37청크)을 넘는 날에만 50을 넘는다.
    async cleanupTTL(now, opts = {}) { // opts.skipRecompute: 하니스 전용 — 삭제 단계가 합계를 스스로 맞추는지 재계산 없이 본다
      const errors = [];
      const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(name + ': ' + ((e && e.message) || 'error')); } };
      let expiredCount = 0, ids = [], deregCount = 0, orphanSegments = 0, archivesPurged = 0;
      // 1) 미수령 72시간 경과 PENDING → EXPIRED 전이 + blob 즉시 파기(§6). beta.60부터 매시 cron도 이 단계만 돈다.
      await step('expire_pending', async () => { expiredCount = await this.expirePending(now); });
      // 2) 처리 완료(APPROVED/REJECTED/EXPIRED) 후 30일 지난 비식별 요약 삭제(동일하게 배치 실행).
      await step('purge_processed', async () => {
        const cutoff = now - RETENTION_TTL_MS;
        const rows = await DB.prepare("SELECT id FROM deposit_summary WHERE status IN ('APPROVED','REJECTED','EXPIRED') AND processed_at IS NOT NULL AND processed_at < ?").bind(cutoff).all();
        ids = (rows.results || []).map(r => r.id);
        // 청크마다 두 DELETE를 한 batch(= D1 질의 1회로 셈, 한 트랜잭션)로 — 예전에는 청크당 문장 2개였다(beta.60 검증 보완).
        for (const part of chunkIds(ids, CLEANUP_CHUNK)) {
          const ph = part.map(() => '?').join(',');
          await DB.batch([
            DB.prepare('DELETE FROM encrypted_blob WHERE summary_id IN (' + ph + ')').bind(...part),
            DB.prepare('DELETE FROM deposit_summary WHERE id IN (' + ph + ')').bind(...part)
          ]);
        }
      });
      await step('expired_auth', async () => {
        await DB.prepare('DELETE FROM auth_challenge WHERE expires_at<?').bind(now).run();
        await DB.prepare('DELETE FROM archive_challenge WHERE expires_at<?').bind(now).run();
        await DB.prepare('DELETE FROM agency_otp WHERE expires_at<?').bind(now).run();
        await DB.prepare('DELETE FROM agency_token WHERE expires_at<?').bind(now).run();
      });
      // 3) consent_log(기관·부서·연월·이메일 해시)도 무기한 보관하지 않고 180일 후 삭제(§6).
      await step('consent_log', async () => {
        await DB.prepare('DELETE FROM consent_log WHERE consented_at < ?').bind(now - CONSENT_RETENTION_TTL_MS).run();
      });
      // 4) feedback(자유 입력 본문)도 보존기한을 둔다 — 180일 경과분 삭제(§6).
      await step('feedback', async () => {
        await DB.prepare('DELETE FROM feedback WHERE created_at IS NOT NULL AND created_at < ?').bind(now - FEEDBACK_RETENTION_TTL_MS).run();
      });
      // 5) 등록 해제 후 30일 지난 휴지통 비우기(§4.12): 암호화 원장 백업(머리·조각)을 먼저 지우고 키 행을 지운다.
      //    순서가 중요하다 — 키 행이 먼저 사라지면 소유 증명을 발급할 수 없어, 남은 백업은 아무도
      //    되찾을 수 없는 죽은 데이터가 된다.
      // beta.60(S-4): 조회와 삭제 사이에 사장님이 되살렸거나(재활성) 다른 열쇠가 인수했으면 지우지 않는다 — 세 DELETE 모두
      //   **삭제 시점에** 그 가게가 여전히 '30일 넘게 해제된 상태'인지를 조건으로 다시 보고, 청크마다 한 트랜잭션으로 묶는다.
      //   바인딩: cutoff 1개 + id 99개 = 100.
      await step('purge_deregistered', async () => {
        const deregCutoff = now - DEREGISTER_GRACE_MS;
        const deregRows = await DB.prepare('SELECT restaurant_id FROM public_key_registry WHERE deregistered_at IS NOT NULL AND deregistered_at < ?').bind(deregCutoff).all();
        const deregIds = (deregRows.results || []).map(r => r.restaurant_id);
        const stale = (col) => 'EXISTS (SELECT 1 FROM public_key_registry r WHERE r.restaurant_id=' + col + ' AND r.deregistered_at IS NOT NULL AND r.deregistered_at < ?)';
        for (const part of chunkIds(deregIds, CLEANUP_CHUNK)) {
          const ph = part.map(() => '?').join(',');
          // 2026-12: 같은 배치에서 지워질 행의 글자 수를 먼저 전체 합계에서 뺀다(같은 조건 — 같은 행). 바인딩: 99 + 1 + 이름 1 → 머리·조각 따로.
          const minus = (tbl) => DB.prepare('UPDATE stats_counter SET count=MAX(0, count - (SELECT COALESCE(SUM(length(blob)),0) FROM ' + tbl + ' WHERE restaurant_id IN (' + ph + ') AND ' + stale(tbl + '.restaurant_id') + ')) WHERE name=?')
            .bind(...part, deregCutoff, BACKUP_TOTAL_COUNTER);
          const res = await DB.batch([
            minus('ledger_backup'), minus('ledger_backup_seg'),
            DB.prepare('DELETE FROM ledger_backup WHERE restaurant_id IN (' + ph + ') AND ' + stale('ledger_backup.restaurant_id')).bind(...part, deregCutoff),
            DB.prepare('DELETE FROM ledger_backup_seg WHERE restaurant_id IN (' + ph + ') AND ' + stale('ledger_backup_seg.restaurant_id')).bind(...part, deregCutoff),
            DB.prepare('DELETE FROM public_key_registry WHERE restaurant_id IN (' + ph + ') AND deregistered_at IS NOT NULL AND deregistered_at < ?').bind(...part, deregCutoff)
          ]);
          deregCount += Number(res && res[4] && res[4].meta && res[4].meta.changes) || 0;
        }
      });
      // 6) 다른 열쇠 인수(beta.55 E-2) 후 30일 지난 '인수 전 옛 백업'(머리·조각) 삭제. 인수 때 바로 지우지 않고
      //    새 주인에게서 숨겨 둔 것을 여기서 정리한다(새 주인이 그 사이 새 백업을 올렸으면 이미 대체됐다).
      await step('purge_pre_takeover', async () => {
        const tkCutoff = now - DEREGISTER_GRACE_MS;
        const pre = (tbl) => 'EXISTS (SELECT 1 FROM public_key_registry r WHERE r.restaurant_id=' + tbl + '.restaurant_id AND r.taken_over_at IS NOT NULL AND r.taken_over_at < ? AND ' + tbl + '.updated_at < r.taken_over_at)';
        const minus = (tbl) => DB.prepare('UPDATE stats_counter SET count=MAX(0, count - (SELECT COALESCE(SUM(length(blob)),0) FROM ' + tbl + ' WHERE ' + pre(tbl) + ')) WHERE name=?').bind(tkCutoff, BACKUP_TOTAL_COUNTER);
        await DB.batch([ // 2026-12: 합계 빼기와 삭제를 한 배치로(같은 조건)
          minus('ledger_backup'), minus('ledger_backup_seg'),
          DB.prepare('DELETE FROM ledger_backup WHERE ' + pre('ledger_backup')).bind(tkCutoff),
          DB.prepare('DELETE FROM ledger_backup_seg WHERE ' + pre('ledger_backup_seg')).bind(tkCutoff)
        ]);
      });
      // 7) 고아 조각(머리가 끝내 오지 않은 세대) 정리 — 규칙은 pickOrphanGens(keepTop) 주석. 14일 넘게 손대지 않은
      //    세대만, 한 번에 ORPHAN_GEN_LIMIT 세대까지. 문장 하나(바인딩 3개)라 바인딩 상한과 무관하고, 세대 고르기·삭제가
      //    한 문장 안에서 일어나 그 사이에 올라온 조각을 지우는 일이 없다. 머리(ledger_backup)는 읽기만 한다.
      await step('purge_orphan_segments', async () => {
        const cutoff = now - ORPHAN_SEG_AGE_MS;
        const res = await DB.batch([ // 2026-12: 합계 빼기와 삭제를 한 배치로(같은 조건 — 같은 트랜잭션이라 같은 세대)
          DB.prepare('UPDATE stats_counter SET count=MAX(0, count - (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg WHERE ' + ORPHAN_SEG_WHERE + ')) WHERE name=?')
            .bind(cutoff, cutoff, ORPHAN_GEN_LIMIT, BACKUP_TOTAL_COUNTER),
          DB.prepare(ORPHAN_SEG_SQL).bind(cutoff, cutoff, ORPHAN_GEN_LIMIT)
        ]);
        orphanSegments = Number(res && res[1] && res[1].meta && res[1].meta.changes) || 0;
      });
      // 8) 인수 전 옛 백업 보관 칸(beta.60 S-5): 옛 주인의 **해제 시각부터 30일**이 지난 보관(머리·조각·보관 칸 토큰)을 지운다.
      //    보관 칸의 해제 시각은 바뀌지 않으므로 같은 하위 조회를 세 문장이 다시 써도 같은 집합이다.
      await step('purge_archive', async () => {
        const cutoff = now - DEREGISTER_GRACE_MS;
        const sub = 'SELECT archive_id FROM ledger_backup_archive WHERE deregistered_at < ?';
        const res = await DB.batch([
          // 2026-12: 지울 보관 칸(머리·조각)의 글자 수를 같은 배치에서 먼저 뺀다
          DB.prepare('UPDATE stats_counter SET count=MAX(0, count - (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive_seg WHERE archive_id IN (' + sub + '))' +
            ' - (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive WHERE deregistered_at < ?)) WHERE name=?').bind(cutoff, cutoff, BACKUP_TOTAL_COUNTER),
          DB.prepare('DELETE FROM ledger_backup_archive_seg WHERE archive_id IN (' + sub + ')').bind(cutoff),
          DB.prepare('DELETE FROM archive_challenge WHERE archive_id IN (' + sub + ')').bind(cutoff),
          DB.prepare('DELETE FROM ledger_backup_archive WHERE deregistered_at < ?').bind(cutoff)
        ]);
        archivesPurged = Number(res && res[3] && res[3].meta && res[3].meta.changes) || 0;
      });
      // 9) (2026-12) 하루만 쓰는 남용 방지 카운터(토큰별 제출 수·주소별 인증 메일 수) — 오늘(UTC) 것만 남기고 지운다.
      await step('daily_scratch_counters', async () => {
        const today = utcDay(now);
        for (const pre of DAILY_SCRATCH_PREFIXES)
          await DB.prepare('DELETE FROM stats_counter WHERE substr(name,1,?)=? AND name<?').bind(pre.length, pre, pre + today).run();
      });
      // 10) (2026-12) 서버 전체 백업 글자 수를 실제 값으로 다시 맞춘다(쓰기 때 더하고 뺀 값의 어긋남 — 정리 삭제분 포함).
      let backupTotal = null;
      if (!opts.skipRecompute) await step('backup_total', async () => { backupTotal = await this.recomputeBackupTotal(); });
      // 11) (2026-12) seen_* 표: 마지막으로 본 날부터 400일 지난 행 삭제. 컬럼이 생기기 전에 있던 행(NULL)은 오늘 본 것으로 적어 둔다
      //     (그날부터 400일). 컬럼이 아직 없으면(마이그레이션 전) 조용히 건너뛴다.
      await step('seen_retention', async () => {
        const cut = now - SEEN_RETENTION_MS;
        try {
          await DB.batch(['seen_institution', 'seen_department', 'seen_restaurant'].flatMap(tb => [
            DB.prepare('UPDATE ' + tb + ' SET last_seen_at=? WHERE last_seen_at IS NULL').bind(now),
            DB.prepare('DELETE FROM ' + tb + ' WHERE last_seen_at IS NOT NULL AND last_seen_at<?').bind(cut)
          ]));
        } catch (e) { if (!isColumnMissing(e)) throw e; }
      });
      // 12) (2026-12) 사람별 지문 확인 기록: 확인한 날부터 400일 지난 줄 삭제(그 담당자는 다시 한 번 확인한다). 표가 없으면 건너뛴다.
      await step('keycheck_person_retention', async () => {
        try { await DB.prepare('DELETE FROM agency_keycheck_person WHERE checked_at<?').bind(now - KEYCHECK_RETENTION_MS).run(); }
        catch (e) { if (!isTableMissing(e, 'agency_keycheck_person')) throw e; }
      });
      return { deletedSummaries: ids.length, expiredSummaries: expiredCount, purgedDeregistered: deregCount, orphanSegments, archivesPurged, backupTotal, errors };
    }
  };
}

export { cronJobFor, maybeWeeklySnapshot, buildAdminSnapshot, nextDailyRunAfter };
// 하니스 단위 검사용(보완 V1) — 동작은 handle()과 같은 함수다.
export { hasPersonalContact, orgDomainOf, strictRsaPublicKey };
// Cloudflare 진입점
export default {
  async fetch(request, env) {
    return handle(request, env, makeD1Store(env.DB));
  },
  // 개인정보 최소화 목적 TTL cron: ① 미수령(PENDING) 72시간 경과 항목을 EXPIRED로 전이하고
  // 암호 blob을 즉시 파기, ② 처리 완료(APPROVED/REJECTED/EXPIRED) 후 30일 지난 비식별 집계와
  // 만료된 인증 챌린지/기관 OTP/기관 토큰, ③ 180일 지난 consent_log·feedback,
  // ④ 등록 해제 후 30일 지난 휴지통(공개키 행 + 암호화 원장 백업, §4.12), ⑤ 인수 30일 뒤 옛 백업,
  // ⑥ 14일 넘게 방치된 고아 조각(머리가 오지 않은 세대, §4.13)을 정리한다(암호 blob은
  // 승인/거절 시 이미 즉시 삭제되므로 ①은 대개 no-op). 서버는 zero-knowledge이므로 원장 진실은 항상
  // 음식점 기기에 있다 — 이 정리는 서버 보관 데이터를 최소화할 뿐 데이터 손실이 아니다.
  // beta.60(S-14): cron은 매시 17분 하나다. UTC 18시(KST 03:17)에는 예전과 같은 전체 정리, 그 밖의 시각에는
  // 미수령 72시간 만료만 한다(cronJobFor) — "미수령 암호문 72시간 뒤 삭제"를 72시간+1시간 안에 지킨다.
  async scheduled(event, env, ctx) {
    const store = makeD1Store(env.DB);
    const job = cronJobFor(event && event.scheduledTime);
    ctx.waitUntil((async () => {
      const now = Date.now();
      if (job === 'daily') {
        const result = await store.cleanupTTL(now);
        // 단계별 실패가 있으면 error 로그로 남긴다(실패 단계 이름·메시지뿐 — 개인정보 없음).
        if (result.errors && result.errors.length) console.error('TTL cleanup step errors', result.errors);
        console.log('TTL cleanup', result);
        // 운영자 대시보드 주간 스냅샷(PROTOCOL §8.5): 정리가 끝난 뒤(만료 반영된 숫자로) 조건부로 하나. 실패해도 정리와 무관하다.
        // 표가 없으면(마이그레이션 전) 조용히 건너뛴다 — error 로그를 남기지 않는다.
        try { console.log('admin snapshot', await maybeWeeklySnapshot(store, env, Date.now())); }
        catch (e) { console.error('admin snapshot error', (e && e.message) || 'error'); }
        return;
      }
      try { console.log('TTL hourly expire', { expiredSummaries: await store.expirePending(now) }); }
      catch (e) { console.error('TTL hourly expire error', (e && e.message) || 'error'); }
    })());
  }
};

// ── 메모리 store (테스트) ──
export function makeMemoryStore() {
  const keys = new Map(), summaries = [], blobs = [], consents = [];
  const challenges = [], ledgerBackups = new Map(), agencyOtps = new Map(), agencyTokens = new Map();
  const ledgerSegs = new Map(); // key: restaurant_id\u0000gen\u0000seg_no → {restaurant_id,gen,seg_no,blob,blob_hash,updated_at}
  const keychecks = new Map(); // key: institution\u0000department\u0000restaurant_id (옛 표 — beta.60부터 읽기 전용)
  const keychecksDom = new Map(); // key: agency_domain\u0000institution\u0000department\u0000restaurant_id (beta.60 S-12)
  // 인수 전 옛 백업 보관 칸(beta.60 S-5): archive_id → {…머리}, 조각 key: archive_id\u0000gen\u0000seg_no
  const archives = new Map(), archiveSegs = new Map(), archiveChallenges = [];
  // 비식별 집계 통계(하니스용 — D1과 동등 구조): 조직정보·공개ID 집합, 누적 카운터, 피드백.
  const seenInstitutions = new Set(), seenDepartments = new Set(), seenRestaurants = new Set();
  const seenAt = new Map(); // (2026-12) seen_*.last_seen_at과 동등: 'inst'|'dept'|'rest' + '\u0000' + 값 → 시각
  const keychecksPerson = new Map(); // (2026-12) agency_keycheck_person과 동등: 기관\u0000부서\u0000가게\u0000이메일해시 → 행
  const counters = new Map(), feedbacks = [];
  const adminActions = []; // admin_action_log와 동등(id·action·restaurant_id·reason_code·memo·created_at — IP·이메일 없음)
  const snapshots = new Map(); // admin_snapshot과 동등: taken_at → {taken_at, kind, data}
  let snapshotTableMissing = false; // 하니스 전용: 마이그레이션 전(표 없음) 재현
  const needSnapshotTable = () => { if (snapshotTableMissing) throw new Error('no such table: admin_snapshot'); };
  // 고장 주입 스위치(하니스 전용): D1 배치가 실패했을 때 "부분 저장이 남지 않는다"를 검증하려면
  // 목에서도 같은 실패를 재현할 수 있어야 한다. insertSubmission 안에서만 본다(1회용).
  let failNextBlobInsert = false;
  let failCleanupStep = null; // cleanupTTL 단계 고장 주입(1회용, 하니스 전용)
  let failNextBlobDelete = false; // 승인·거절 배치 고장 주입(1회용, 하니스 전용 — S-13)
  let failCounterOps = false;     // 카운터 저장소 고장 주입(하니스 전용 — S-11)
  const hooks = {};               // 경합 주입 훅(하니스 전용 — S-4: afterDeregSelect)
  // D1 바인딩 상한(문장당 100개) 재현기: 목은 SQL을 쓰지 않으므로 '한 문장에 몇 개를 묶었는가'를
  // 직접 세어 상한을 넘으면 D1과 같이 실패시킨다 — CLEANUP_CHUNK 회귀(100으로 되돌리기)를 잡는다.
  const D1_MAX_BINDS = 100;
  let maxBindsSeen = 0;
  const noteBinds = (n, what) => {
    if (n > maxBindsSeen) maxBindsSeen = n;
    if (n > D1_MAX_BINDS) throw new Error('D1 바인딩 상한 초과(' + what + '): ' + n + ' > ' + D1_MAX_BINDS);
  };
  // 한 가게의 세대별 최근 updated_at(D1 segGenStats와 동등).
  // 서버 전체 백업 글자 수 행(D1과 동등): 행이 없으면 고치지 않고, 늘리는 쓰기는 행이 있고 상한 안일 때만.
  const btAdd = (d) => { if (d && counters.has(BACKUP_TOTAL_COUNTER)) counters.set(BACKUP_TOTAL_COUNTER, Math.max(0, counters.get(BACKUP_TOTAL_COUNTER) + d)); };
  const btCanAdd = (d, limit) => d <= 0 || limit == null || (counters.has(BACKUP_TOTAL_COUNTER) && counters.get(BACKUP_TOTAL_COUNTER) + d <= limit);
  const segStatsOf = (restaurant_id) => {
    const m = new Map();
    for (const x of ledgerSegs.values()) {
      if (x.restaurant_id !== restaurant_id) continue;
      const s = m.get(x.gen);
      if (!s) m.set(x.gen, { gen: x.gen, mx: x.updated_at, chars: String(x.blob).length });
      else { if (x.updated_at > s.mx) s.mx = x.updated_at; s.chars += String(x.blob).length; }
    }
    return [...m.values()];
  };
  return {
    _dump: () => ({ keys, summaries, blobs, consents, challenges, ledgerBackups, ledgerSegs, agencyOtps, agencyTokens, keychecks, keychecksDom, keychecksPerson, archives, archiveSegs, archiveChallenges, seenInstitutions, seenDepartments, seenRestaurants, seenAt, counters, feedbacks, adminActions, snapshots, maxBindsSeen }),
    _dropSnapshotTable(v = true) { snapshotTableMissing = !!v; },
    _failNextBlobDelete(v = true) { failNextBlobDelete = !!v; },
    _failCounterOps(v = true) { failCounterOps = !!v; },
    _hooks: hooks,
    // 하니스가 원자성(전부 성공 or 전부 미반영)을 검증하기 위한 1회용 고장 주입 스위치.
    _failNextBlobInsert(v = true) { failNextBlobInsert = !!v; },
    // 침묵 덮어쓰기 방지: 이미 등록된 restaurant_id는 handle()에서 사전 차단하므로
    // 여기서는 신규 삽입만 수행(다른 키로의 재등록은 updateKey를 통해서만 가능).
    async registerKey(r) { keys.set(r.restaurant_id, { ...r, verified: r.verified ? 1 : 0, deregistered_at: null, taken_over_at: null }); },
    // D1의 updateKey(UPDATE ... SET restaurant_name=,public_key=,registered_at= WHERE ...)는
    // contact_kakao/contact_email 컬럼을 건드리지 않아 보존된다. 메모리 store도 전체 치환이
    // 아닌 병합으로 동일하게 동작시켜야 한다(연락처가 키 재등록 시 조용히 사라지면 안 됨).
    // beta.60: D1과 같은 조건부 갱신(처음 읽은 키·활성일 때만) + 그 가게 미사용 챌린지 삭제(S-6·S-7).
    async updateKey(r) {
      const row = keys.get(r.restaurant_id);
      if (!row || row.public_key !== r.expect_public_key || row.deregistered_at != null) return false;
      row.restaurant_name = r.restaurant_name;
      row.public_key = r.public_key;
      row.registered_at = r.registered_at;
      if (r.verified != null) row.verified = r.verified ? 1 : 0;
      for (let i = challenges.length - 1; i >= 0; i--) if (challenges[i].restaurant_id === r.restaurant_id) challenges.splice(i, 1);
      return true;
    },
    async getPublicKey(id) { return keys.get(id) || null; },
    // 관할 지역(공개 사업장 정보) 갱신 — D1 setDistrict와 동등(대상 없으면 no-op).
    async setDistrict(restaurant_id, district) { const row = keys.get(restaurant_id); if (row) row.district = district; },
    // 등록 해제 = 30일 휴지통(§4.12). D1과 동등하게 행·연락처·백업을 지우지 않고 표시만 남긴다.
    async deregisterKey(id, now) { const row = keys.get(id); if (row) row.deregistered_at = now; },
    // 같은 열쇠로 되돌리기 — 해제 표시를 지우고 이름·관할만 갱신(D1 reactivateKey의 COALESCE와 동등).
    async reactivateKey(r) {
      const row = keys.get(r.restaurant_id);
      // beta.60: 처음 읽은 상태(같은 키·같은 해제 시각)일 때만(D1과 동등).
      if (!row || row.public_key !== r.public_key || row.deregistered_at == null || Number(row.deregistered_at) !== Number(r.expect_deregistered_at)) return false;
      row.deregistered_at = null;
      row.restaurant_name = r.restaurant_name;
      if (r.district != null) row.district = r.district;
      if (r.verified != null) row.verified = r.verified ? 1 : 0;
      return true;
    },
    // 해제된 가게를 다른 열쇠로 선착순 인수 — 키·이름·관할·verified 갱신 + 연락처 제거(D1과 동등).
    // beta.55(E-2): 옛 백업은 지우지 않고 taken_over_at만 남긴다(새 주인에게 숨김 → 30일 뒤 cron).
    // beta.60(S-5·S-6·S-7): D1 배치와 동등 — 처음 읽은 상태일 때만, 옛 백업(지난 인수 뒤 것)과 옛 키를 보관 칸으로 옮기고
    // 등록을 바꾸고 미사용 챌린지를 지운다. 검사와 변경 사이에 await가 없어 이 자체로 원자적이다.
    async takeoverKey(r) {
      const row = keys.get(r.restaurant_id);
      const x = r.expect || {};
      if (!row || row.deregistered_at == null || Number(row.deregistered_at) !== Number(x.deregistered_at) || row.public_key !== x.public_key) return false;
      const since = x.taken_over_at != null ? Number(x.taken_over_at) : 0;
      const h = ledgerBackups.get(r.restaurant_id);
      const headOk = h && h.updated_at >= since;
      const segKeys = [...ledgerSegs].filter(([, s]) => s.restaurant_id === r.restaurant_id && s.updated_at >= since);
      if (headOk || segKeys.length) {
        archives.set(r.archive_id, {
          archive_id: r.archive_id, restaurant_id: r.restaurant_id, public_key: row.public_key, deregistered_at: row.deregistered_at,
          archived_at: r.taken_over_at, blob: headOk ? h.blob : null, blob_hash: headOk ? h.blob_hash : null,
          updated_at: headOk ? h.updated_at : null, gen: headOk ? h.gen : null
        });
        for (const [k, s] of segKeys) {
          archiveSegs.set(r.archive_id + '\u0000' + s.gen + '\u0000' + s.seg_no, { archive_id: r.archive_id, gen: s.gen, seg_no: s.seg_no, blob: s.blob, blob_hash: s.blob_hash, updated_at: s.updated_at });
          ledgerSegs.delete(k);
        }
        if (headOk) ledgerBackups.delete(r.restaurant_id);
      }
      for (let i = challenges.length - 1; i >= 0; i--) if (challenges[i].restaurant_id === r.restaurant_id) challenges.splice(i, 1);
      row.restaurant_name = r.restaurant_name;
      row.public_key = r.public_key;
      row.registered_at = r.registered_at;
      row.district = r.district != null ? r.district : null;
      row.verified = r.verified ? 1 : 0;
      row.contact_kakao = null;
      row.contact_email = null;
      row.deregistered_at = null;
      row.taken_over_at = r.taken_over_at;
      return true;
    },
    // ── 보관 칸(beta.60 S-5) — D1과 동등 ──
    async findArchive(restaurant_id, public_key, minDeregAt) {
      const list = [...archives.values()].filter(a => a.restaurant_id === restaurant_id && a.public_key === public_key && a.deregistered_at > minDeregAt)
        .sort((a, b) => b.archived_at - a.archived_at);
      const a = list[0];
      return a ? { archive_id: a.archive_id, restaurant_id: a.restaurant_id, public_key: a.public_key, deregistered_at: a.deregistered_at, archived_at: a.archived_at, has_head: a.blob != null ? 1 : 0 } : null;
    },
    async getArchiveHead(archive_id) { const a = archives.get(archive_id); return a ? { blob: a.blob, blob_hash: a.blob_hash, updated_at: a.updated_at, gen: a.gen } : null; },
    async getArchiveSegs(archive_id, gen, seg_nos) {
      return seg_nos.map(n => archiveSegs.get(archive_id + '\u0000' + gen + '\u0000' + n)).filter(Boolean)
        .map(x => ({ seg_no: x.seg_no, blob: x.blob, blob_hash: x.blob_hash, updated_at: x.updated_at }));
    },
    async listArchiveSegs(archive_id) {
      return [...archiveSegs.values()].filter(x => x.archive_id === archive_id)
        .sort((a, b) => (a.gen < b.gen ? -1 : a.gen > b.gen ? 1 : a.seg_no - b.seg_no))
        .map(x => ({ gen: x.gen, seg_no: x.seg_no, blob_hash: x.blob_hash, updated_at: x.updated_at, size: x.blob.length }));
    },
    async createArchiveChallenge(c) { archiveChallenges.push({ ...c }); },
    async pruneArchiveChallenges(archive_id, now, keep) {
      const live = archiveChallenges.filter(c => c.archive_id === archive_id && c.expires_at > now)
        .map(c => ({ c, i: archiveChallenges.indexOf(c) })).sort((a, b) => b.c.expires_at - a.c.expires_at || b.i - a.i).slice(0, keep).map(x => x.c);
      for (let i = archiveChallenges.length - 1; i >= 0; i--) {
        const c = archiveChallenges[i];
        if (c.archive_id === archive_id && !live.includes(c)) archiveChallenges.splice(i, 1);
      }
    },
    async consumeArchiveChallenge(archive_id, token_hash, now) {
      const i = archiveChallenges.findIndex(c => c.archive_id === archive_id && c.token_hash === token_hash && c.expires_at > now);
      if (i === -1) return false;
      archiveChallenges.splice(i, 1);
      return true;
    },
    async wasAdminDeregistered(restaurant_id, deregistered_at) {
      return adminActions.some(a => a.restaurant_id === restaurant_id && a.action === 'deregister' && a.created_at === deregistered_at);
    },
    // 해제(휴지통) 상태는 '명단 받기 가능'이 아니다 — D1과 동일하게 활성 행만.
    async registeredAmong(ids) { return ids.filter(id => { const row = keys.get(id); return !!row && row.deregistered_at == null; }); },
    // 시도(+선택 시군구)로 등록 음식점 조회 — D1 registeredByDistrict와 동등(정규화 후 정확 일치).
    // 레거시(district 없음) 제외, 이름 가나다 정렬.
    async registeredByDistrict(sido, sigungu) {
      const out = [];
      const want = sigungu ? sido + ' ' + sigungu : '';
      for (const row of keys.values()) {
        if (row.deregistered_at != null) continue;      // 해제(휴지통) 상태는 목록에서 제외(D1과 동등)
        if (isDiagId(row.restaurant_id)) continue; // 진단용 id는 담당자 목록에 노출하지 않는다
        const d = row.district;
        if (typeof d !== 'string' || !d) continue;
        const nd = normalizeDistrict(d);
        if (want) { if (nd !== want) continue; }
        else if (nd !== sido && !nd.startsWith(sido + ' ')) continue;
        out.push({
          restaurant_id: row.restaurant_id, restaurant_name: row.restaurant_name, district: d,
          registered_at: row.registered_at, verified: row.verified ? 1 : 0
        });
      }
      out.sort((a, b) => String(a.restaurant_name || '').localeCompare(String(b.restaurant_name || ''), 'ko'));
      return out;
    },
    // 업무용 연락처(선택) upsert. 대상이 없으면 false(호출부에서 404 사전 체크 후 호출하므로
    // 정상 경로에서는 발생하지 않지만 방어적으로 처리).
    async setContact(restaurant_id, contact) {
      const row = keys.get(restaurant_id);
      if (!row) return false;
      row.contact_kakao = contact.kakao_link;
      row.contact_email = contact.email;
      return true;
    },
    // D1 insertSubmission(DB.batch)과 동등한 원자성: 모든 검사를 마친 뒤 한꺼번에 반영한다.
    // 고장이 주입되면 **아무것도** 반영하지 않고 던진다(부분 저장 0건 — 하니스가 계약으로 고정).
    // agency_domain 미지정(구버전 호출)은 null로 정규화해 저장한다(§4.11).
    async insertSubmission({ summary: s, blob: b, consent: c }) {
      // D1 UNIQUE(restaurant_id, dedupe_key)도 함께 재현한다 — 충돌 시 배치 전체가 실패한다.
      if (s.dedupe_key != null && summaries.some(x => x.restaurant_id === s.restaurant_id && x.dedupe_key === s.dedupe_key))
        throw new Error('UNIQUE constraint failed: deposit_summary.dedupe_key');
      if (failNextBlobInsert) { failNextBlobInsert = false; throw new Error('D1_ERROR: encrypted_blob insert failed(주입된 고장)'); }
      summaries.push({ ...s, dedupe_key: s.dedupe_key != null ? s.dedupe_key : null, agency_domain: s.agency_domain != null ? s.agency_domain : null, sender_key: s.sender_key != null ? s.sender_key : null });
      blobs.push({ ...b });
      if (c) consents.push({ ...c });
    },
    // 고아 요약 복구 전용(D1과 동일하게 문장 하나 = 원자적).
    async insertBlob(b) { blobs.push({ ...b }); },
    async hasBlob(summary_id) { return blobs.some(x => x.summary_id === summary_id); },
    // D1과 동등: 멱등 응답에 실을 status, 고아 복구 판정에 쓸 created_at도 함께 반환.
    async findSummaryByDedupe(restaurant_id, dedupe_key) {
      const s = summaries.find(x => x.restaurant_id === restaurant_id && x.dedupe_key === dedupe_key);
      return s ? { id: s.id, status: s.status, created_at: s.created_at } : null;
    },
    async getSummary(id) {
      const s = summaries.find(x => x.id === id);
      return s ? { id: s.id, restaurant_id: s.restaurant_id, status: s.status } : null;
    },
    // D1 inbox는 encrypted_blob과 JOIN이므로 blob 없는(고아) summary는 애초에 나오지 않는다.
    // 메모리 store도 동일 시맨틱으로 통일한다(과거엔 ciphertext:null로 반환해 D1과 달랐음).
    async inbox(restaurant_id) {
      // 이중 방어(§6): cron이 하루 1회뿐이므로 status='PENDING'이어도 72시간 지난 항목은
      // 여기서 created_at으로 직접 걸러낸다.
      const cutoff = Date.now() - PENDING_TTL_MS;
      const out = [];
      // D1의 ORDER BY created_at과 동등하게 시각 순으로(정렬은 안정 — 같은 시각이면 삽입 순).
      const ordered = summaries.slice().sort((a, b) => a.created_at - b.created_at);
      for (const s of ordered) {
        if (s.restaurant_id !== restaurant_id || s.status !== 'PENDING' || !(s.created_at > cutoff)) continue;
        const b = blobs.find(x => x.summary_id === s.id);
        if (!b) continue; // D1의 JOIN과 동일 — blob이 없으면 제외
        // D1과 동일하게 batch_hash는 응답에서 제외하고(오라클 차단, §4.9), agency_domain은 포함한다(§4.11).
        if (out.length >= INBOX_LIMIT) break; // D1의 ORDER BY created_at LIMIT 50과 동등(삽입 순 = 시각 순)
        out.push({ summary_id: s.id, summary: { institution: s.institution, department: s.department, restaurant_id: s.restaurant_id, restaurant_name: s.restaurant_name, year_month: s.year_month, total_amount: s.total_amount, member_count: s.member_count, agency_domain: s.agency_domain != null ? s.agency_domain : null, created_at: s.created_at }, ciphertext: JSON.parse(b.ciphertext), status: s.status });
      }
      return out;
    },
    // inbox와 동일 필터의 개수만(D1 inboxCount와 동등 — blob JOIN 포함). 알림 배지용 경량 조회.
    async inboxCount(restaurant_id) {
      const cutoff = Date.now() - PENDING_TTL_MS;
      return summaries.filter(s => s.restaurant_id === restaurant_id && s.status === 'PENDING' && s.created_at > cutoff
        && blobs.some(b => b.summary_id === s.id)).length;
    },
    async inboxCountByDomain(restaurant_id, domain) {
      const cutoff = Date.now() - PENDING_TTL_MS;
      const inOrg = (d) => d != null && (d === domain || (d.length > domain.length && d.endsWith('.' + domain)));
      return summaries.filter(s => s.restaurant_id === restaurant_id && s.status === 'PENDING' && s.created_at > cutoff
        && (domain ? inOrg(s.agency_domain) : s.agency_domain == null) && blobs.some(b => b.summary_id === s.id)).length;
    },
    async inboxCountBySender(restaurant_id, sender_key) {
      const cutoff = Date.now() - PENDING_TTL_MS;
      return summaries.filter(s => s.restaurant_id === restaurant_id && s.status === 'PENDING' && s.created_at > cutoff
        && s.sender_key === sender_key && blobs.some(b => b.summary_id === s.id)).length;
    },
    // 상태 전이 가드: PENDING인 건만 전이 가능. 처리 성공 여부(boolean)를 반환.
    async setStatus(id, status) {
      const s = summaries.find(x => x.id === id && x.status === 'PENDING');
      if (!s) return false;
      s.status = status;
      s.processed_at = Date.now();
      return true;
    },
    async deleteBlob(summary_id) {
      // 데이터 보존 최소화: 수령(승인/거절) 즉시 또는 미수령 만료 시 암호문 파기.
      const bi = blobs.findIndex(b => b.summary_id === summary_id);
      if (bi !== -1) blobs.splice(bi, 1);
    },
    // beta.60(S-13): D1 배치와 동등 — 고장이 주입되면 아무것도 바꾸지 않고 던진다(전이·삭제 둘 다 미반영).
    async setStatusAndPurge(id, status) {
      const s = summaries.find(x => x.id === id && x.status === 'PENDING');
      if (failNextBlobDelete) { failNextBlobDelete = false; throw new Error('D1_ERROR: encrypted_blob delete failed(주입된 고장)'); }
      if (s) { s.status = status; s.processed_at = Date.now(); }
      const cur = summaries.find(x => x.id === id);
      if (cur && cur.status !== 'PENDING') for (let i = blobs.length - 1; i >= 0; i--) if (blobs[i].summary_id === id) blobs.splice(i, 1);
      return !!s;
    },
    async purgeProcessedBlob(id) {
      const cur = summaries.find(x => x.id === id);
      if (cur && cur.status !== 'PENDING') for (let i = blobs.length - 1; i >= 0; i--) if (blobs[i].summary_id === id) blobs.splice(i, 1);
    },
    // ── 소유 증명 챌린지 ──
    async createChallenge(c) { challenges.push({ ...c, pk: c.pk != null ? c.pk : null }); },
    async consumeChallenge(restaurant_id, token_hash) {
      const now = Date.now();
      const cur = keys.get(restaurant_id);
      // beta.60(S-6): 발급 당시 키(pk)가 지금 키와 같아야 한다(pk 없는 옛 행은 허용 — D1과 동등).
      const idx = challenges.findIndex(c => c.restaurant_id === restaurant_id && c.token_hash === token_hash && c.expires_at > now
        && (c.pk == null || (!!cur && c.pk === cur.public_key)));
      if (idx === -1) return false;
      challenges.splice(idx, 1);
      return true;
    },
    // 발급 전 정리·상한 검사(D1과 동등).
    async deleteExpiredChallenges(restaurant_id, now) {
      for (let i = challenges.length - 1; i >= 0; i--)
        if (challenges[i].restaurant_id === restaurant_id && challenges[i].expires_at <= now) challenges.splice(i, 1);
    },
    async countOpenChallenges(restaurant_id, now) {
      return challenges.filter(c => c.restaurant_id === restaurant_id && c.expires_at > now).length;
    },
    // D1과 동등: 가장 먼저 만료될 미만료 챌린지 n개 삭제(같은 만료 시각이면 먼저 넣은 것부터).
    async deleteOldestChallenges(restaurant_id, now, n) {
      const victims = challenges.map((c, i) => ({ c, i }))
        .filter(x => x.c.restaurant_id === restaurant_id && x.c.expires_at > now)
        .sort((a, b) => a.c.expires_at - b.c.expires_at || a.i - b.i)
        .slice(0, Math.max(0, n)).map(x => x.c);
      for (const v of victims) { const i = challenges.indexOf(v); if (i !== -1) challenges.splice(i, 1); }
    },
    // ── 암호화 원장 백업 ──
    // D1 배치와 동등: gen이 있으면 머리 저장과 함께 다른 세대 조각 삭제(§4.13).
    // beta.60(S-9): D1과 동등 — 유예(HEAD_SEG_GRACE_MS) 동안 쓰이지 않은 다른 세대만 지우고, seg_count가 오면 조각이 모두 있을 때만.
    // 2026-12: 합계 행은 쓰는 그 순간 실제로 바뀌는 양으로 고친다(검사·쓰기 사이에 await가 없어 D1 배치와 같은 원자성).
    async upsertLedgerBackup(b, limit) {
      const g = b.gen ? String(b.gen) : null;
      if (g && b.seg_count != null) {
        const n = Number(b.seg_count);
        let have = 0;
        for (const x of ledgerSegs.values()) if (x.restaurant_id === b.restaurant_id && x.gen === g && x.seg_no >= 0 && x.seg_no < n) have++;
        if (have !== n) return 'segments_missing';
      }
      const cut = b.updated_at - HEAD_SEG_GRACE_MS;
      const stale = g ? new Set(segStatsOf(b.restaurant_id).filter(st => st.gen !== g && st.mx < cut).map(st => st.gen)) : new Set();
      let dropped = 0;
      for (const x of ledgerSegs.values()) if (x.restaurant_id === b.restaurant_id && stale.has(x.gen)) dropped += String(x.blob).length;
      const old = ledgerBackups.get(b.restaurant_id);
      const d = String(b.blob).length - (old ? String(old.blob).length : 0) - dropped;
      if (!btCanAdd(d, limit)) return 'storage_full';
      btAdd(d);
      ledgerBackups.set(b.restaurant_id, { restaurant_id: b.restaurant_id, blob: b.blob, blob_hash: b.blob_hash, updated_at: b.updated_at, gen: g });
      for (const [k, x] of ledgerSegs) if (x.restaurant_id === b.restaurant_id && stale.has(x.gen)) ledgerSegs.delete(k);
      return true;
    },
    async getLedgerBackup(restaurant_id) { return ledgerBackups.get(restaurant_id) || null; },
    async deleteLedgerBackup(restaurant_id, since = 0) {
      let removed = false, freed = 0;
      const h = ledgerBackups.get(restaurant_id);
      if (h && h.updated_at >= since) { freed += String(h.blob).length; ledgerBackups.delete(restaurant_id); removed = true; }
      for (const [k, x] of ledgerSegs) if (x.restaurant_id === restaurant_id && x.updated_at >= since) { freed += String(x.blob).length; ledgerSegs.delete(k); removed = true; }
      btAdd(-freed);
      return removed;
    },
    // ── 조각 백업(§4.13) — D1과 동등 ──
    async countLedgerSegs(restaurant_id, gen, seg_no, withChars) {
      let total = 0, exists = false, chars = 0, existingChars = 0;
      for (const x of ledgerSegs.values()) if (x.restaurant_id === restaurant_id) {
        total++; if (withChars) chars += x.blob.length;
        if (x.gen === gen && x.seg_no === seg_no) { exists = true; if (withChars) existingChars = x.blob.length; }
      }
      const h = ledgerBackups.get(restaurant_id);
      return { total, exists, chars, existingChars, headChars: withChars && h ? String(h.blob).length : 0 };
    },
    // ── 서버 전체 백업 글자 수(2026-12) — D1과 동등 ──
    _realBackupTotal() {
      let c = 0;
      for (const h of ledgerBackups.values()) c += String(h.blob).length;
      for (const x of ledgerSegs.values()) c += String(x.blob).length;
      for (const a of archives.values()) if (a.blob != null) c += String(a.blob).length;
      for (const x of archiveSegs.values()) c += String(x.blob).length;
      return c;
    },
    async ensureBackupTotal() { if (!counters.has(BACKUP_TOTAL_COUNTER)) counters.set(BACKUP_TOTAL_COUNTER, this._realBackupTotal()); },
    async recomputeBackupTotal() { const v = this._realBackupTotal(); counters.set(BACKUP_TOTAL_COUNTER, v); return v; },
    async upsertLedgerSeg(x, limit) {
      const k = x.restaurant_id + '\u0000' + x.gen + '\u0000' + x.seg_no;
      const old = ledgerSegs.get(k);
      const d = String(x.blob).length - (old ? String(old.blob).length : 0);
      if (!btCanAdd(d, limit)) return 'storage_full';
      btAdd(d);
      ledgerSegs.set(k, { ...x });
      return true;
    },
    async getLedgerSegs(restaurant_id, gen, seg_nos) {
      return seg_nos.map(n => ledgerSegs.get(restaurant_id + '\u0000' + gen + '\u0000' + n)).filter(Boolean)
        .map(x => ({ seg_no: x.seg_no, blob: x.blob, blob_hash: x.blob_hash, updated_at: x.updated_at }));
    },
    async listLedgerSegs(restaurant_id) {
      return [...ledgerSegs.values()].filter(x => x.restaurant_id === restaurant_id)
        .sort((a, b) => (a.gen < b.gen ? -1 : a.gen > b.gen ? 1 : a.seg_no - b.seg_no))
        .map(x => ({ gen: x.gen, seg_no: x.seg_no, blob_hash: x.blob_hash, updated_at: x.updated_at, size: x.blob.length }));
    },
    async segGenStats(restaurant_id) { return segStatsOf(restaurant_id); },
    async deleteSegGens(restaurant_id, gens, cutoff) {
      for (const part of chunkIds(gens, CLEANUP_CHUNK - 2)) {
        noteBinds(part.length + 2, 'DELETE ledger_backup_seg gen IN');
        for (const [k, x] of ledgerSegs) if (x.restaurant_id === restaurant_id && x.updated_at < cutoff && part.includes(x.gen)) { btAdd(-String(x.blob).length); ledgerSegs.delete(k); }
      }
    },
    // ── 기관 OTP ── (키·저장값 모두 이메일의 SHA-256 해시 — D1과 동일하게 평문 미저장)
    async getAgencyOtp(emailHash) { return agencyOtps.get(emailHash) || null; },
    async upsertAgencyOtp(o) { agencyOtps.set(o.email_hash, o); },
    async incrementAgencyOtpAttempts(emailHash) { const o = agencyOtps.get(emailHash); if (o) o.attempts++; },
    // D1의 조건부 UPDATE와 동등 — 검사와 증가 사이에 await가 없어 이 자체로 원자적이다.
    async tryIncrementAgencyOtpAttempts(emailHash, max) {
      const o = agencyOtps.get(emailHash);
      if (!o || !(o.attempts < max)) return false;
      o.attempts++;
      return true;
    },
    async consumeAgencyOtp(emailHash, otpHash) {
      const o = agencyOtps.get(emailHash);
      if (!o || o.otp_hash !== otpHash) return false;
      agencyOtps.delete(emailHash);
      return true;
    },
    async deleteAgencyOtp(emailHash) { agencyOtps.delete(emailHash); },
    // D1과 동등: email_domain 미지정(구버전 토큰)은 null로 정규화(§4.11 — 하위호환 경로).
    async createAgencyToken(t) { agencyTokens.set(t.token_hash, { ...t, email_domain: t.email_domain != null ? t.email_domain : null }); },
    async getAgencyToken(token_hash) { return agencyTokens.get(token_hash) || null; },
    async deleteAgencyToken(token_hash) { agencyTokens.delete(token_hash); },
    // ── 열쇠 지문 확인 기록(§4.8) — D1의 PRIMARY KEY(institution,department,restaurant_id)와 동등 ──
    // beta.60(S-12): 새 기록은 도메인별 표(keychecksDom)에만 — D1과 동등. 옛 표(keychecks)는 읽기만(하니스가 _seedLegacyKeycheck로 깐다).
    async upsertKeycheck(k) {
      if (!k.agency_domain) return;
      keychecksDom.set(k.agency_domain + '\u0000' + k.institution + '\u0000' + k.department + '\u0000' + k.restaurant_id,
        { institution: k.institution, department: k.department, restaurant_id: k.restaurant_id, fingerprint: k.fingerprint, checked_at: k.checked_at, agency_domain: k.agency_domain });
    },
    _seedLegacyKeycheck(k) {
      keychecks.set(k.institution + '\u0000' + k.department + '\u0000' + k.restaurant_id, { ...k, agency_domain: k.agency_domain != null ? k.agency_domain : null });
    },
    async getKeycheck(institution, department, restaurant_id, agency_domain) {
      if (!agency_domain) return null;
      const d = keychecksDom.get(agency_domain + '\u0000' + institution + '\u0000' + department + '\u0000' + restaurant_id);
      if (d) return d;
      const v1 = keychecks.get(institution + '\u0000' + department + '\u0000' + restaurant_id);
      return v1 && v1.agency_domain === agency_domain ? v1 : null;
    },
    // D1과 동등한 도메인 결속(F5): 인증 도메인이 같은 행만, 레거시(agency_domain NULL)는 제외.
    async listKeychecks(institution, department, agency_domain) {
      if (!agency_domain) return [];
      const dom = [...keychecksDom.values()].filter(k => k.agency_domain === agency_domain && k.institution === institution && k.department === department);
      const shadow = new Set(dom.map(k => k.restaurant_id));
      const v1 = [...keychecks.values()].filter(k => k.institution === institution && k.department === department && k.agency_domain === agency_domain && !shadow.has(k.restaurant_id));
      return dom.concat(v1)
        .sort((a, b) => b.checked_at - a.checked_at)
        .map(k => ({ restaurant_id: k.restaurant_id, fingerprint: k.fingerprint, checked_at: k.checked_at }));
    },
    // ── 사람 단위 지문 확인 기록(2026-12) — D1과 동등 ──
    async upsertKeycheckPerson(k) {
      keychecksPerson.set(k.institution + '\u0000' + k.department + '\u0000' + k.restaurant_id + '\u0000' + k.email_hash,
        { institution: k.institution, department: k.department, restaurant_id: k.restaurant_id, email_hash: k.email_hash, agency_domain: k.agency_domain,
          fingerprint: k.fingerprint, key_hash: k.key_hash != null ? k.key_hash : null, checked_at: k.checked_at });
    },
    async listKeycheckRows(institution, department, agency_domain, email_hash, restaurant_id) {
      if (!agency_domain) return [];
      const one = restaurant_id != null;
      const regAt = (rid) => { const r = keys.get(rid); return r && r.deregistered_at == null ? r.registered_at : null; };
      const out = [];
      for (const p of keychecksPerson.values())
        if (p.agency_domain === agency_domain && p.institution === institution && p.department === department && (!one || p.restaurant_id === restaurant_id))
          out.push({ restaurant_id: p.restaurant_id, fingerprint: p.fingerprint, key_hash: p.key_hash, checked_at: p.checked_at, mine: p.email_hash === (email_hash || '') ? 1 : 0, registered_at: regAt(p.restaurant_id) });
      const dom = [...keychecksDom.values()].filter(k => k.agency_domain === agency_domain && k.institution === institution && k.department === department && (!one || k.restaurant_id === restaurant_id));
      const shadow = new Set(dom.map(k => k.restaurant_id));
      const v1 = [...keychecks.values()].filter(k => k.institution === institution && k.department === department && k.agency_domain === agency_domain && !shadow.has(k.restaurant_id) && (!one || k.restaurant_id === restaurant_id));
      for (const k of dom.concat(v1)) out.push({ restaurant_id: k.restaurant_id, fingerprint: k.fingerprint, key_hash: null, checked_at: k.checked_at, mine: 0, registered_at: regAt(k.restaurant_id) });
      return out;
    },
    async getKeycheckFor(institution, department, restaurant_id, agency_domain, email_hash) {
      return pickKeychecks(await this.listKeycheckRows(institution, department, agency_domain, email_hash, restaurant_id))[0] || null;
    },
    // ── 비식별 집계 통계(조직정보·공개ID·누적 카운터·피드백만 — 개인정보 없음) ──
    async noteInstitution(name) { seenInstitutions.add(name); seenAt.set('inst\u0000' + name, Date.now()); },
    async noteDepartment(key) { seenDepartments.add(key); seenAt.set('dept\u0000' + key, Date.now()); },
    async noteRestaurant(restaurant_id) { seenRestaurants.add(restaurant_id); seenAt.set('rest\u0000' + restaurant_id, Date.now()); },
    async incrCounter(name, by) { counters.set(name, (counters.get(name) || 0) + by); },
    async getCounter(name) { if (failCounterOps) throw new Error('D1_ERROR: stats_counter(주입된 고장)'); return counters.get(name) || 0; },
    // beta.60(S-11): D1의 조건부 upsert와 동등(검사·증가 사이 await 없음 = 원자적).
    async reserveCounter(name, max) {
      if (failCounterOps) throw new Error('D1_ERROR: stats_counter(주입된 고장)');
      const c = counters.get(name) || 0;
      if (counters.has(name) && !(c < max)) return false;
      counters.set(name, c + 1);
      return true;
    },
    async releaseCounter(name) { const c = counters.get(name) || 0; if (c > 0) counters.set(name, c - 1); },
    async insertFeedback(f) { feedbacks.push({ ...f }); },
    async getStats(currentYM) {
      const feedback = feedbacks.slice().sort((a, b) => b.created_at - a.created_at).slice(0, 50)
        .map(f => ({ role: f.role, message: f.message, contact: f.contact, created_at: f.created_at }));
      return {
        // current = '현재 등록 유지 중' — 해제(휴지통) 상태 제외(D1과 동등, §4.12).
        restaurants: { current: [...keys.values()].filter(k => k.deregistered_at == null).length, total: seenRestaurants.size },
        institutions_total: seenInstitutions.size,
        departments_total: seenDepartments.size,
        sends: { total: counters.get('sends') || 0, this_month: counters.get('sends_' + currentYM) || 0 },
        pending: summaries.filter(s => s.status === 'PENDING').length,
        members_total: counters.get('members_total') || 0,
        amount_total: counters.get('amount_total') || 0,
        feedback
      };
    },
    // ── 운영자 등록 가게 관리(D1과 동등) ──
    async adminListRegistry(pendingCutoff) {
      return [...keys.values()]
        .slice().sort((a, b) => (b.registered_at || 0) - (a.registered_at || 0)).slice(0, 500)
        .map(k => ({
          restaurant_id: k.restaurant_id, restaurant_name: k.restaurant_name, district: k.district != null ? k.district : null,
          registered_at: k.registered_at, deregistered_at: k.deregistered_at != null ? k.deregistered_at : null,
          verified: k.verified ? 1 : 0,
          has_contact: (k.contact_kakao || k.contact_email) ? 1 : 0,
          has_backup: (ledgerBackups.has(k.restaurant_id) && ledgerBackups.get(k.restaurant_id).updated_at >= (k.taken_over_at || 0)) ? 1 : 0,
          pending: summaries.filter(s => s.restaurant_id === k.restaurant_id && s.status === 'PENDING' && s.created_at > pendingCutoff).length
        }));
    },
    // D1 배치와 동등: 활성 행에만 시각을 적고, 실제로 바뀌었을 때만 감사 행을 남긴다.
    async adminDeregister({ restaurant_id, now, log }) {
      const row = keys.get(restaurant_id);
      if (!row || row.deregistered_at != null) return false;
      row.deregistered_at = now;
      adminActions.push({ ...log });
      return true;
    },
    async adminCountActionsSince(ts) { return adminActions.filter(a => a.created_at > ts).length; },
    async adminListActions(limit) {
      return adminActions.slice().sort((a, b) => b.created_at - a.created_at).slice(0, limit)
        .map(a => ({ action: a.action, restaurant_id: a.restaurant_id, reason_code: a.reason_code, memo: a.memo, created_at: a.created_at }));
    },
    // ── 운영자 대시보드 스냅샷(D1과 동등 — 같은 원자료 모양, 정의는 buildAdminSnapshot 하나) ──
    async snapshotGatherRaw(p) {
      needSnapshotTable(); // D1은 문장 6이 admin_snapshot을 세므로 표가 없으면 배치 전체가 실패한다 — 같게
      const notDiag = (rid) => !isDiagId(rid);
      const registry = [...keys.values()].map(k => {
        const h = ledgerBackups.get(k.restaurant_id);
        const own = h && h.updated_at >= (k.taken_over_at || 0) ? h : null;
        const has_sigs = !!(own && own.gen != null && [...ledgerSegs.values()].some(x => x.restaurant_id === k.restaurant_id && x.gen === own.gen && x.seg_no >= 500));
        return {
          restaurant_id: k.restaurant_id, restaurant_name: k.restaurant_name, district: k.district != null ? k.district : null,
          registered_at: k.registered_at, verified: k.verified ? 1 : 0, deregistered_at: k.deregistered_at != null ? k.deregistered_at : null,
          last_backup_at: own ? own.updated_at : null, has_sigs: has_sigs ? 1 : 0
        };
      });
      const realSums = summaries.filter(s => notDiag(s.restaurant_id));
      const sums = realSums.filter(s => s.created_at >= p.since30 || s.status === 'PENDING')
        .map(s => ({ restaurant_id: s.restaurant_id, status: s.status, created_at: s.created_at, processed_at: s.processed_at != null ? s.processed_at : null, member_count: s.member_count, total_amount: s.total_amount }));
      const s30 = realSums.filter(s => s.created_at >= p.since30);
      const liveTokens = [...agencyTokens.values()].filter(t => t.expires_at > p.now);
      const cn = {};
      for (const [name, v] of counters) if (p.counterNames.includes(name) || (name >= p.otpFrom && name <= p.otpTo) || (name >= p.originFrom && name <= p.originTo)) cn[name] = v;
      const segs = { ledger: { n: 0, chars: 0 }, sig: { n: 0, chars: 0 } };
      const store_segs = {}; // D1 문장 8의 cur=1과 같다: 지금 주인의 머리 세대 조각만
      for (const x of ledgerSegs.values()) {
        const sig = x.seg_no >= 500, t = sig ? segs.sig : segs.ledger, len = String(x.blob).length;
        t.n++; t.chars += len;
        const h = ledgerBackups.get(x.restaurant_id), k = keys.get(x.restaurant_id);
        if (h && h.gen != null && x.gen === h.gen && h.updated_at >= ((k && k.taken_over_at) || 0)) {
          const ss = store_segs[x.restaurant_id] || (store_segs[x.restaurant_id] = { ledger: 0, sig: 0 });
          ss[sig ? 'sig' : 'ledger'] += len;
        }
      }
      const heads = { n: ledgerBackups.size, chars: [...ledgerBackups.values()].reduce((a, h) => a + String(h.blob).length, 0) };
      return {
        registry, summaries: sums,
        distinct30: { institutions: new Set(s30.map(s => s.institution)).size, departments: new Set(s30.map(s => s.institution + '\u001f' + s.department)).size },
        tokens: { active: liveTokens.length, domains: new Set(liveTokens.map(t => t.email_domain).filter(d => d != null)).size },
        counters: cn,
        counts: {
          seen_restaurants: seenRestaurants.size, seen_institutions: seenInstitutions.size, seen_departments: seenDepartments.size,
          registry: keys.size, registry_current: [...keys.values()].filter(k => k.deregistered_at == null).length,
          summaries: summaries.length, pending_all: summaries.filter(s => s.status === 'PENDING').length,
          blobs: blobs.length, archives: archives.size, tokens: agencyTokens.size, consent: consents.length,
          feedback: feedbacks.length, feedback7: feedbacks.filter(f => f.created_at != null && f.created_at >= p.since7).length,
          admin_actions30: adminActions.filter(a => a.created_at >= p.since30).length, snapshots: snapshots.size
        },
        heads, segs, store_segs, db_bytes: null,
        archive_chars: [...archives.values()].reduce((a, x) => a + (x.blob != null ? String(x.blob).length : 0), 0)
          + [...archiveSegs.values()].reduce((a, x) => a + String(x.blob).length, 0)
      };
    },
    async snapshotLatest(kind) {
      needSnapshotTable();
      let best = null;
      for (const s of snapshots.values()) if ((!kind || s.kind === kind) && (!best || s.taken_at > best.taken_at)) best = s;
      return best ? { ...best } : null;
    },
    async snapshotList(kind, limit) {
      needSnapshotTable();
      return [...snapshots.values()].filter(s => s.kind === kind).sort((a, b) => b.taken_at - a.taken_at).slice(0, limit).map(s => ({ ...s }));
    },
    async snapshotSave(s) {
      needSnapshotTable();
      snapshots.set(s.taken_at, { taken_at: s.taken_at, kind: s.kind, data: s.data });
      if (s.kind === 'manual') for (const [t, x] of snapshots) if (x.kind === 'manual' && t !== s.taken_at) snapshots.delete(t);
    },
    async snapshotPruneWeekly(cutoff) {
      needSnapshotTable();
      let n = 0;
      for (const [t, x] of snapshots) if (x.kind === 'weekly' && t < cutoff) { snapshots.delete(t); n++; }
      return n;
    },
    // ── TTL 정리 ── (D1과 같은 단계·같은 순서, 단계별 try/catch — beta.55 E-10)
    // 하니스 전용 고장 주입: _failCleanupStep(name)으로 그 단계를 1회 실패시켜 "다음 단계는 계속된다"를 검증한다.
    _failCleanupStep(name) { failCleanupStep = name; },
    // 미수령 72시간 만료(매시 cron — beta.60 S-14). D1 expirePending과 동등. 반환: 만료시킨 건수.
    async expirePending(now) {
      const pendingCutoff = now - PENDING_TTL_MS;
      const toExpire = summaries.filter(s => s.status === 'PENDING' && s.created_at < pendingCutoff);
      for (const part of chunkIds(toExpire, CLEANUP_CHUNK)) {
        noteBinds(part.length, 'DELETE encrypted_blob IN');
        noteBinds(part.length + 1, "UPDATE deposit_summary SET processed_at=? WHERE id IN");
        part.forEach(s => {
          const bi = blobs.findIndex(b => b.summary_id === s.id); if (bi !== -1) blobs.splice(bi, 1);
          s.status = 'EXPIRED';
          s.processed_at = now;
        });
      }
      return toExpire.length;
    },
    async cleanupTTL(now, opts = {}) { // opts.skipRecompute: 하니스 전용 — 삭제 단계가 합계를 스스로 맞추는지 재계산 없이 본다
      const errors = [];
      const step = async (name, fn) => {
        try {
          if (failCleanupStep === name) { failCleanupStep = null; throw new Error('주입된 고장'); }
          await fn();
        } catch (e) { errors.push(name + ': ' + ((e && e.message) || 'error')); }
      };
      let expiredCount = 0, toDelete = [], deregCount = 0, orphanSegments = 0, archivesPurged = 0;
      // 1) 미수령 72시간 경과 PENDING → EXPIRED 전이 + blob 즉시 파기(§6).
      // D1과 동일하게 CLEANUP_CHUNK 단위로 묶어 처리하고, 문장당 바인딩 수(상한 100)를 재현 검사한다
      // — UPDATE는 processed_at 1개 + id N개를 함께 바인딩하므로 N=100이면 D1에서 터진다.
      await step('expire_pending', async () => { expiredCount = await this.expirePending(now); });
      // 2) 처리 완료(APPROVED/REJECTED/EXPIRED) 후 30일 지난 비식별 요약 삭제.
      await step('purge_processed', async () => {
        const cutoff = now - RETENTION_TTL_MS;
        toDelete = summaries.filter(s => (s.status === 'APPROVED' || s.status === 'REJECTED' || s.status === 'EXPIRED') && s.processed_at && s.processed_at < cutoff);
        for (const part of chunkIds(toDelete, CLEANUP_CHUNK)) {
          noteBinds(part.length, 'DELETE encrypted_blob IN');
          noteBinds(part.length, 'DELETE deposit_summary IN');
          part.forEach(s => {
            const bi = blobs.findIndex(b => b.summary_id === s.id); if (bi !== -1) blobs.splice(bi, 1);
            const si = summaries.indexOf(s); if (si !== -1) summaries.splice(si, 1);
          });
        }
      });
      await step('expired_auth', async () => {
        for (let i = challenges.length - 1; i >= 0; i--) if (challenges[i].expires_at < now) challenges.splice(i, 1);
        for (let i = archiveChallenges.length - 1; i >= 0; i--) if (archiveChallenges[i].expires_at < now) archiveChallenges.splice(i, 1);
        for (const [email, o] of agencyOtps) if (o.expires_at < now) agencyOtps.delete(email);
        for (const [th, t] of agencyTokens) if (t.expires_at < now) agencyTokens.delete(th);
      });
      // 3) consent_log도 무기한 보관하지 않고 180일 후 삭제(§6).
      await step('consent_log', async () => {
        const consentCutoff = now - CONSENT_RETENTION_TTL_MS;
        for (let i = consents.length - 1; i >= 0; i--) if (consents[i].consented_at < consentCutoff) consents.splice(i, 1);
      });
      // 4) feedback(자유 입력)도 180일 경과분 삭제(§6) — D1과 동등.
      await step('feedback', async () => {
        const feedbackCutoff = now - FEEDBACK_RETENTION_TTL_MS;
        for (let i = feedbacks.length - 1; i >= 0; i--) if (feedbacks[i].created_at != null && feedbacks[i].created_at < feedbackCutoff) feedbacks.splice(i, 1);
      });
      // 5) 등록 해제 후 30일 지난 휴지통 비우기(§4.12) — 백업(머리·조각) 먼저, 그 다음 키 행(D1과 같은 순서).
      // beta.60(S-4): 삭제 시점에 여전히 '30일 넘게 해제된 상태'인 가게만 지운다(D1의 조건부 DELETE와 동등).
      await step('purge_deregistered', async () => {
        const deregCutoff = now - DEREGISTER_GRACE_MS;
        const deregIds = [...keys.values()].filter(k => k.deregistered_at != null && k.deregistered_at < deregCutoff).map(k => k.restaurant_id);
        if (hooks.afterDeregSelect) await hooks.afterDeregSelect(deregIds); // 하니스 전용 경합 주입
        for (const part of chunkIds(deregIds, CLEANUP_CHUNK)) {
          noteBinds(part.length + 1, 'DELETE ledger_backup IN');
          noteBinds(part.length + 1, 'DELETE ledger_backup_seg IN');
          noteBinds(part.length + 1, 'DELETE public_key_registry IN');
          part.forEach(id => {
            const k = keys.get(id);
            if (!k || k.deregistered_at == null || !(k.deregistered_at < deregCutoff)) return;
            const h0 = ledgerBackups.get(id); if (h0) btAdd(-String(h0.blob).length);
            ledgerBackups.delete(id);
            for (const [key, x] of ledgerSegs) if (x.restaurant_id === id) { btAdd(-String(x.blob).length); ledgerSegs.delete(key); }
            keys.delete(id);
            deregCount++;
          });
        }
      });
      // 6) 다른 열쇠 인수 후 30일 지난 '인수 전 옛 백업'(머리·조각) 삭제(beta.55 E-2) — D1과 동등.
      await step('purge_pre_takeover', async () => {
        const tkCutoff = now - DEREGISTER_GRACE_MS;
        for (const k of keys.values()) {
          if (k.taken_over_at == null || !(k.taken_over_at < tkCutoff)) continue;
          const h = ledgerBackups.get(k.restaurant_id);
          if (h && h.updated_at < k.taken_over_at) { btAdd(-String(h.blob).length); ledgerBackups.delete(k.restaurant_id); }
          for (const [key, x] of ledgerSegs) if (x.restaurant_id === k.restaurant_id && x.updated_at < k.taken_over_at) { btAdd(-String(x.blob).length); ledgerSegs.delete(key); }
        }
      });
      // 7) 고아 조각 정리 — D1의 ORPHAN_SEG_SQL과 같은 규칙(pickOrphanGens, keepTop)·같은 상한(ORPHAN_GEN_LIMIT, 오래된 세대부터).
      await step('purge_orphan_segments', async () => {
        const cutoff = now - ORPHAN_SEG_AGE_MS;
        noteBinds(3, 'DELETE ledger_backup_seg orphan');
        const rids = new Set([...ledgerSegs.values()].map(x => x.restaurant_id));
        const picked = [];
        for (const rid of rids) {
          const stats = segStatsOf(rid);
          const h = ledgerBackups.get(rid);
          for (const g of pickOrphanGens(stats, { headGen: h && h.gen != null ? h.gen : null, keepTop: true, cutoff }))
            picked.push({ rid, gen: g, mx: stats.find(s => s.gen === g).mx });
        }
        picked.sort((a, b) => a.mx - b.mx);
        const chosen = new Set(picked.slice(0, ORPHAN_GEN_LIMIT).map(p => p.rid + '\u0000' + p.gen));
        for (const [k, x] of ledgerSegs)
          if (x.updated_at < cutoff && chosen.has(x.restaurant_id + '\u0000' + x.gen)) { btAdd(-String(x.blob).length); ledgerSegs.delete(k); orphanSegments++; }
      });
      // 8) 보관 칸(beta.60 S-5): 옛 주인의 해제 시각부터 30일이 지난 보관 삭제 — D1과 동등.
      await step('purge_archive', async () => {
        const cutoff = now - DEREGISTER_GRACE_MS;
        for (const [id, a] of archives) {
          if (!(a.deregistered_at < cutoff)) continue;
          for (const [k, x] of archiveSegs) if (x.archive_id === id) { btAdd(-String(x.blob).length); archiveSegs.delete(k); }
          if (a.blob != null) btAdd(-String(a.blob).length);
          for (let i = archiveChallenges.length - 1; i >= 0; i--) if (archiveChallenges[i].archive_id === id) archiveChallenges.splice(i, 1);
          archives.delete(id);
          archivesPurged++;
        }
      });
      // 9)~12) (2026-12) D1과 같은 단계.
      await step('daily_scratch_counters', async () => {
        const today = utcDay(now);
        for (const name of [...counters.keys()])
          for (const pre of DAILY_SCRATCH_PREFIXES) if (name.startsWith(pre) && name < pre + today) counters.delete(name);
      });
      let backupTotal = null;
      if (!opts.skipRecompute) await step('backup_total', async () => { backupTotal = await this.recomputeBackupTotal(); });
      await step('seen_retention', async () => {
        const cut = now - SEEN_RETENTION_MS;
        const sets = { inst: seenInstitutions, dept: seenDepartments, rest: seenRestaurants };
        for (const [kind, set] of Object.entries(sets)) for (const v of [...set]) {
          const k = kind + '\u0000' + v;
          if (!seenAt.has(k)) seenAt.set(k, now);
          else if (seenAt.get(k) < cut) { set.delete(v); seenAt.delete(k); }
        }
      });
      await step('keycheck_person_retention', async () => {
        for (const [k, p] of keychecksPerson) if (p.checked_at < now - KEYCHECK_RETENTION_MS) keychecksPerson.delete(k);
      });
      return { deletedSummaries: toDelete.length, expiredSummaries: expiredCount, purgedDeregistered: deregCount, orphanSegments, archivesPurged, backupTotal, errors };
    }
  };
}
