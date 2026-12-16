-- 중계 서버 D1 스키마 (스펙 §2.2). 개인정보 평문 컬럼 없음.

CREATE TABLE IF NOT EXISTS public_key_registry (
  restaurant_id   TEXT PRIMARY KEY,
  restaurant_name TEXT,
  public_key      TEXT NOT NULL,       -- SPKI base64
  registered_at   INTEGER NOT NULL,
  contact_kakao   TEXT,                -- 업무용 카카오 오픈채팅 링크(선택, https://open.kakao.com/ 로 시작)
  contact_email   TEXT,                -- 업무용 공식 접수 이메일(선택)
  district        TEXT,                -- 관할 지역(공개 사업장 정보, 예 "서울특별시 광진구"). 개인정보 아님(§0 허용). 등록 목록 조회용.
  verified        INTEGER NOT NULL DEFAULT 0, -- 1=최초 등록 시 공공데이터에서 실존·상호 대조 성공, 0=미확인(공공API 장애 등). 개인정보 아님.
  deregistered_at INTEGER,             -- 등록 해제 시각(NULL=활성). 해제는 즉시 삭제가 아니라 **30일 휴지통**이다(§4.12):
                                       -- 담당자에게는 즉시 '없는 가게'(public-key 404·목록 제외)지만, 소유 증명과
                                       -- 원장 백업 되찾기는 30일간 그대로 된다. 30일이 지나면 TTL cron이 이 행과
                                       -- ledger_backup을 함께 삭제한다. 활성 조회는 전부 `deregistered_at IS NULL`.
  taken_over_at   INTEGER              -- (2026-11, beta.55) 해제된 가게를 '다른 열쇠'가 인수한 시각(NULL=인수된 적 없음).
                                       -- 인수 때 옛 원장 백업(ledger_backup·ledger_backup_seg)을 지우지 않고, 이 시각보다
                                       -- 먼저 쓰인 백업은 새 주인에게 보이지 않게 숨긴다(get 404·list 제외). 30일 뒤 cron이 지운다.
);

CREATE TABLE IF NOT EXISTS deposit_summary (
  id              TEXT PRIMARY KEY,    -- uuid
  institution     TEXT NOT NULL,       -- 기관명
  department      TEXT NOT NULL,       -- 부서명
  restaurant_id   TEXT NOT NULL,
  restaurant_name TEXT,
  year_month      TEXT NOT NULL,       -- "2026-07"
  total_amount    INTEGER NOT NULL,    -- 부서·음식점별 선금 합계 (개인별 금액 ❌)
  member_count    INTEGER NOT NULL,    -- 대상 인원수 (이름 ❌)
  agency_domain   TEXT,                -- 제출자가 OTP 인증에 사용한 이메일의 도메인부(예 "gwangjin.go.kr").
                                       -- 로컬파트 없음 → 개인정보 아님(§0 허용). 기관명은 자칭이라 서버가
                                       -- 검증할 수 없으므로, 검증 가능한 이 도메인을 음식점 앱에 함께 보내
                                       -- 사장님이 눈으로 대조하게 한다(PROTOCOL §4.11). 미인증·구버전 토큰이면 NULL.
  batch_hash      TEXT NOT NULL,       -- 배치 무결성 해시(canonical "name|dept|amount" — 불변)
  dedupe_key      TEXT,                -- 중복 판정 키(§4.7): 접수번호가 있으면 'sid:<submission_id>',
                                       -- 없으면(구버전 담당자 웹) 'bh:<batch_hash>|<year_month>'.
                                       -- UNIQUE(restaurant_id, dedupe_key) — 같은 내용이라도 새 접수번호면 새 건이 된다.
  status          TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING|APPROVED|REJECTED|EXPIRED(미수령 72시간 경과)
  created_at      INTEGER NOT NULL,
  processed_at    INTEGER,             -- APPROVED/REJECTED/EXPIRED 전이 시각(TTL 정리 30일 기준)
  sender_key      TEXT                 -- (2026-12 보완, 기존 DB는 migrations-2026-12.sql 문 6) 보낸 사람별 대기 상한용 키 =
                                       -- SHA-256('pend-sender|' + 담당자 토큰 행의 이메일 해시) 앞 32자(평문 이메일 아님). 토큰 없는 제출은 NULL.
                                       -- 요약 행과 함께 처리 30일 뒤 지워진다.
);
CREATE INDEX IF NOT EXISTS idx_summary_restaurant ON deposit_summary(restaurant_id, status);
-- 중복 제출 방지(멱등 처리와 짝을 이룸). 2026-09부터 판정 키는 batch_hash가 아니라 dedupe_key다 —
-- 예전 UNIQUE(restaurant_id,batch_hash)는 "같은 명단을 별도로 결제해 다시 보내는" 정상 업무를
-- 영구히 삼켰고(달이 바뀌어도 막혔다), 담당자에게는 성공처럼 보였다.
CREATE UNIQUE INDEX IF NOT EXISTS idx_summary_dedupe ON deposit_summary(restaurant_id, dedupe_key);
-- batch_hash는 이제 UNIQUE가 아니다 — 조회·운영 진단용 인덱스만 둔다.
CREATE INDEX IF NOT EXISTS idx_summary_batch_lookup ON deposit_summary(restaurant_id, batch_hash);
-- PENDING 72시간 만료 스캔(inbox 이중 방어·TTL cron)을 위한 인덱스.
CREATE INDEX IF NOT EXISTS idx_summary_status_created ON deposit_summary(status, created_at);

-- 행은 승인/거절(수령) 즉시 또는 미수령 72시간 만료 시 삭제된다(§6) — 장기 보관되지 않음.
CREATE TABLE IF NOT EXISTS encrypted_blob (
  id            TEXT PRIMARY KEY,      -- uuid
  summary_id    TEXT NOT NULL,         -- → deposit_summary.id
  restaurant_id TEXT NOT NULL,
  ciphertext    TEXT NOT NULL,         -- §2 blob의 JSON 문자열 (서버는 복호화 불가)
  delivered     INTEGER NOT NULL DEFAULT 0,  -- 레거시 필드(미사용): 행이 즉시 삭제되므로 의미 없음
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blob_summary ON encrypted_blob(summary_id);

CREATE TABLE IF NOT EXISTS consent_log (
  id                TEXT PRIMARY KEY,
  institution       TEXT NOT NULL,
  department        TEXT NOT NULL,
  year_month        TEXT NOT NULL,
  agency_email_hash TEXT,              -- 기관 OTP 인증 이메일의 SHA-256 해시(평문 이메일 미저장)
  consented_at      INTEGER NOT NULL
);

-- 소유 증명(챌린지-응답) 인증. 토큰 평문은 저장하지 않고 해시만 5분 보관.
CREATE TABLE IF NOT EXISTS auth_challenge (
  restaurant_id TEXT NOT NULL,
  token_hash    TEXT NOT NULL,
  expires_at    INTEGER NOT NULL,
  pk            TEXT                   -- (2026-11, beta.60) 발급 당시의 공개키(SPKI base64). 소비할 때 그 가게의 **현재** 공개키와
                                       -- 같아야 한다(키 교체·인수 뒤 옛 키 토큰 무효). NULL = 마이그레이션 전 발급분(5분 안에 소멸, 허용).
);
CREATE INDEX IF NOT EXISTS idx_challenge_lookup ON auth_challenge(restaurant_id, token_hash);

-- 암호화 원장 클라우드 백업 (zero-knowledge). blob은 클라이언트 자체 공개키로 암호화되어
-- 서버는 복호화할 수 없다. restaurant_id당 최신본 1행.
-- gen(2026-11, beta.55): 조각 백업 머리의 세대 식별자(머리 업로드에 실려 온 값 그대로, v1 머리는 NULL).
--   고아 조각 정리가 '머리의 세대'를 정확히 지키는 데 쓴다(§4.13). 기존 DB는 migrations-2026-11.sql 문 3.
CREATE TABLE IF NOT EXISTS ledger_backup (
  restaurant_id TEXT PRIMARY KEY,
  blob          TEXT NOT NULL,
  blob_hash     TEXT,
  updated_at    INTEGER NOT NULL,
  gen           TEXT
);

-- 조각 백업(2026-11, beta.55, PROTOCOL §4.13). 장부가 1MB 단일 blob에 들어가지 않는 가게를 위해 클라이언트가
-- 장부를 조각으로 나눠 각각 암호화해 올린다(서버는 내용을 모른다 — 전부 암호문). 조각은 세대(gen)로 묶이고,
-- 그 세대의 머리(ledger_backup, gen 포함 업로드)가 저장되는 순간 같은 배치로 다른 세대 조각이 지워진다.
-- ledger_backup을 지우는 모든 곳(사용자 삭제·30일 휴지통 cron·인수 30일 뒤 cron)에서 함께 지운다. 가게당 1,000행 상한.
CREATE TABLE IF NOT EXISTS ledger_backup_seg (
  restaurant_id TEXT NOT NULL,
  gen           TEXT NOT NULL,         -- 백업 세대 식별자(/^[A-Za-z0-9_-]{8,40}$/)
  seg_no        INTEGER NOT NULL,      -- 0..999
  blob          TEXT NOT NULL,         -- 암호문(≤ 400,000자)
  blob_hash     TEXT,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (restaurant_id, gen, seg_no)
);

-- 인수 전 옛 백업 보관 칸(2026-11, beta.60 — PROTOCOL §4.14). 해제된 가게를 '다른 열쇠'가 인수하는 순간 옛 주인의
-- 원장 백업(머리+조각)과 옛 공개키를 여기로 옮긴다(같은 트랜잭션에서 산 표에서는 지운다). 새 주인의 업로드·삭제는 이 표에
-- 닿지 않는다. 옛 열쇠 소유자는 옛 개인키로 소유를 증명해 **읽기만** 할 수 있고(/api/ledger-archive/*), 옛 주인의
-- 해제 시각(deregistered_at)부터 30일 뒤 cron이 지운다. 서버는 내용을 모른다(전부 암호문).
CREATE TABLE IF NOT EXISTS ledger_backup_archive (
  archive_id      TEXT PRIMARY KEY,    -- uuid
  restaurant_id   TEXT NOT NULL,
  public_key      TEXT NOT NULL,       -- 옛 주인의 공개키(SPKI base64) — 읽기 인증(챌린지)에 쓴다
  deregistered_at INTEGER NOT NULL,    -- 옛 주인의 해제 시각(30일 보존 기준)
  archived_at     INTEGER NOT NULL,    -- 인수(보관) 시각
  blob            TEXT,                -- 옛 머리(없으면 NULL — 조각만 있던 경우)
  blob_hash       TEXT,
  updated_at      INTEGER,
  gen             TEXT
);
CREATE INDEX IF NOT EXISTS idx_archive_restaurant ON ledger_backup_archive(restaurant_id, archived_at);
CREATE TABLE IF NOT EXISTS ledger_backup_archive_seg (
  archive_id TEXT NOT NULL,
  gen        TEXT NOT NULL,
  seg_no     INTEGER NOT NULL,
  blob       TEXT NOT NULL,
  blob_hash  TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (archive_id, gen, seg_no)
);
-- 보관 칸 읽기 전용 챌린지(옛 공개키로 봉인). 일반 auth_challenge와 따로 둔다 — 보관 칸 토큰은 일반 엔드포인트에서 통하지 않는다.
CREATE TABLE IF NOT EXISTS archive_challenge (
  archive_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_archive_challenge ON archive_challenge(archive_id, token_hash);

-- 기관 OTP 인증(단계적 활성화). 이메일 도메인은 .go.kr/.korea.kr만 허용.
CREATE TABLE IF NOT EXISTS agency_otp (
  email      TEXT PRIMARY KEY,
  otp_hash   TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agency_token (
  token_hash   TEXT PRIMARY KEY,
  email        TEXT NOT NULL,   -- 이메일의 해시(HMAC/SHA-256) — 평문 미저장
  expires_at   INTEGER NOT NULL,
  email_domain TEXT             -- 인증된 이메일의 도메인부만(예 "gwangjin.go.kr", 로컬파트 제외 — 개인정보 아님).
                                -- /api/submit이 deposit_summary.agency_domain으로 옮겨 적어 음식점 앱까지 전달(§4.11).
);

-- 열쇠 지문 확인 기록(§4.8). 담당자(서무)가 사장님과 통화로 공개키 지문을 대조하고 "확인했다"를
-- 체크한 사실을 기관+부서 단위로 남긴다(같은 부서는 재확인 불필요, 다른 부서는 처음에 다시 확인).
-- 저장값은 조직정보(기관·부서)·공개ID·공개키 지문·시각뿐 — 개인정보 없음. TTL 정리 대상이 아니다
-- (확인 이력은 장기 보관해야 "이미 확인한 가게"를 계속 알아볼 수 있다).
CREATE TABLE IF NOT EXISTS agency_keycheck (
  institution   TEXT NOT NULL,
  department    TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  fingerprint   TEXT NOT NULL,   -- "ABCD-EF12" (SHA-256(SPKI) hex 앞 8자, 대문자 4자씩 하이픈)
  checked_at    INTEGER NOT NULL,
  agency_domain TEXT,            -- 기록을 남긴 담당자가 OTP 인증한 이메일 도메인(로컬파트 없음 — 개인정보 아님).
                                 -- 기관·부서명은 담당자 자칭이라, 남의 기관명을 적어 조회하면 그 부서의 거래처·지문을
                                 -- 읽어갈 수 있었다. 조회는 **토큰 도메인과 같은 행만** 반환한다(NULL 레거시 행은 제외).
  PRIMARY KEY (institution, department, restaurant_id)
);
CREATE INDEX IF NOT EXISTS idx_keycheck_dept ON agency_keycheck(institution, department);
-- 도메인별 지문 확인 기록(2026-11, beta.60 S-12). 예전 표는 키에 도메인이 없어, 다른 도메인 토큰이 같은 기관·부서명을 적어
-- 확인하면 원래 도메인의 기록을 덮어쓸 수 있었다. 새 기록은 이 표에만 쓰고(키 = 도메인·기관·부서·음식점), 옛 표는 읽기만 한다
-- (같은 도메인이 남긴 옛 기록은 새 기록이 생기기 전까지 그대로 인정 — 기존 행을 고치는 마이그레이션 없음).
CREATE TABLE IF NOT EXISTS agency_keycheck_dom (
  agency_domain TEXT NOT NULL,
  institution   TEXT NOT NULL,
  department    TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  fingerprint   TEXT NOT NULL,
  checked_at    INTEGER NOT NULL,
  PRIMARY KEY (agency_domain, institution, department, restaurant_id)
);
-- 사람 단위 지문 확인 기록(2026-12 보안 수정 — PROTOCOL §4.8, 기존 DB는 migrations-2026-12.sql 문 1·2). 같은 메일 도메인에는 많은 사람이
-- 있을 수 있어(공용 도메인), 확인 기록을 **확인한 사람**(담당자 토큰 행의 이메일 해시 — 평문 이메일 아님) 한 줄씩 둔다.
-- 쓰기는 언제나 자기 줄만(남의 줄을 덮어쓰는 길 없음). 조회는 같은 도메인의 기록만, 줄마다 mine(내 기록인가)을 붙인다.
-- 예전 두 표(agency_keycheck·agency_keycheck_dom)는 더 쓰지 않고 읽기만 한다(누가 남겼는지 모르므로 '남의 기록').
-- key_hash = 확인한 열쇠 SPKI의 SHA-256 hex 64자(전화로 부르는 8글자 지문과 별개). 확인한 날부터 400일 뒤 일일 정리 회차가 지운다.
CREATE TABLE IF NOT EXISTS agency_keycheck_person (
  institution   TEXT NOT NULL,
  department    TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  email_hash    TEXT NOT NULL,   -- 확인한 담당자의 이메일 해시(agency_token.email과 같은 방식, 평문 미저장)
  agency_domain TEXT NOT NULL,   -- 그 담당자가 인증한 메일 도메인(조회 범위 — 같은 도메인만)
  fingerprint   TEXT NOT NULL,   -- "ABCD-EF12"
  key_hash      TEXT,            -- 확인한 열쇠 전체 해시(SHA-256 hex)
  checked_at    INTEGER NOT NULL,
  PRIMARY KEY (institution, department, restaurant_id, email_hash)
);
CREATE INDEX IF NOT EXISTS idx_keycheck_person_scope ON agency_keycheck_person(agency_domain, institution, department);

-- ── 비식별 집계 통계 (개인정보 아님 — 조직정보·공개ID·누적 카운터만 저장) ──
-- 직원명·개인별 금액·이메일은 어디에도 저장하지 않는다(§0 불변식). 관리자 통계 API의 재료.
-- last_seen_at(2026-12, 기존 DB는 migrations-2026-12.sql 문 3~5): 마지막으로 본 시각. 일일 정리 회차가 400일 넘게 보지 못한 행을 지운다
-- (컬럼이 생기기 전 행은 처음 도는 회차가 그날로 채운다).
CREATE TABLE IF NOT EXISTS seen_institution (
  name TEXT PRIMARY KEY,              -- 기관명(조직정보, 비개인)
  last_seen_at INTEGER
);
CREATE TABLE IF NOT EXISTS seen_department (
  key  TEXT PRIMARY KEY,              -- "기관명부서명" 조합(조직정보, 비개인)
  last_seen_at INTEGER
);
CREATE TABLE IF NOT EXISTS seen_restaurant (
  restaurant_id TEXT PRIMARY KEY,     -- 음식점 공개ID(LOCALDATA mgtNo — 공개값)
  last_seen_at INTEGER
);
CREATE TABLE IF NOT EXISTS stats_counter (
  name  TEXT PRIMARY KEY,             -- 예: sends, sends_2026-07, registrations, searches, members_total, amount_total
                                      -- (2026-12) backup_chars_total(서버 전체 백업 글자 수), reg_new_YYYY-MM-DD(그날 새 가게 수),
                                      --   feedback_day_YYYY-MM-DD, origin_legacy_YYYY-MM-DD(옛 출처 요청이 있던 날),
                                      --   subtok_YYYY-MM-DD_<토큰해시 앞16>·otpmail_YYYY-MM-DD_<이메일해시 앞16>(하루짜리 — 다음 정리 회차가 지움)
  count INTEGER NOT NULL DEFAULT 0    -- 누적 카운터(집계값만 — 개인 식별 불가)
);
CREATE TABLE IF NOT EXISTS feedback (
  id         TEXT PRIMARY KEY,
  role       TEXT,                    -- '음식점'|'기관'|'기타'
  message    TEXT,                    -- 자유 입력 본문(응답·로그에 내용 반영 금지)
  contact    TEXT,                    -- 선택 회신 채널(자유 입력)
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);

-- 운영자 조치 감사 기록(2026-10). 지금은 docs/admin.html의 [휴지통으로](/api/admin/deregister)만 남는다.
-- 저장값은 조치 종류·가게 공개ID·사유 코드·짧은 메모(≤100자, 전화번호·이메일 모양은 서버가 거절)·시각뿐이다
-- — 운영자 IP·이메일은 남기지 않는다(불변식 3). 전역 24시간 상한(하루 20건) 판정에도 이 테이블을 센다.
CREATE TABLE IF NOT EXISTS admin_action_log (
  id            TEXT PRIMARY KEY,     -- uuid
  action        TEXT NOT NULL,        -- 'deregister'
  restaurant_id TEXT NOT NULL,        -- 음식점 공개ID(공개값)
  reason_code   TEXT NOT NULL,        -- 'test'|'closed'|'owner_request_verified'|'squatting'
  memo          TEXT,                 -- 선택 메모(≤100자, 개인정보 금지)
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_action_created ON admin_action_log(created_at);

-- 운영자 대시보드 스냅샷(2026-11-29, PROTOCOL §8.5 — 기존 DB는 migrations-2026-11c.sql 문 1). 비식별 집계 숫자와 공개 정보
-- (가게 관리번호·상호·관할)만 담은 JSON(v1)을 남긴다 — 직원명·개인 금액·전화·이메일(해시 포함)·토큰·공개키·암호문·기관/부서 이름 없음.
-- kind: 'weekly'(일일 정리 회차에서 가장 최근 weekly가 6일 20시간보다 오래됐으면 하나, 2년 보관) | 'manual'(운영자 [지금 갱신], 가장 최근 한 건만).
CREATE TABLE IF NOT EXISTS admin_snapshot (
  taken_at INTEGER PRIMARY KEY,         -- 만든 시각(ms)
  kind     TEXT NOT NULL,               -- 'weekly' | 'manual'
  data     TEXT NOT NULL                -- 스냅샷 JSON 문자열
);
