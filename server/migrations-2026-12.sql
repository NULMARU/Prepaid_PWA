-- 2026-12 보안 수정 묶음(서버). 운영 D1에는 `wrangler d1 execute prepaid-relay --remote --command "<문장>"`으로 **한 문장씩** 실행한다
-- (`--file`은 OAuth 토큰과 import API가 맞지 않는다 — CLAUDE.md 운영 함정). 기존 행을 고치거나 지우는 문장은 없다(표·컬럼·인덱스 추가만).
-- 배포 순서: 이 파일의 문 1~6 → 서버 deploy → (앱·담당자 웹). 문 3~6(ALTER)을 다시 실행하면 duplicate column 오류 — 이미 적용된 것이라 정상.
-- 배포 직전 확인: SELECT email_hash, key_hash FROM agency_keycheck_person LIMIT 0;  SELECT last_seen_at FROM seen_department LIMIT 0;  SELECT sender_key FROM deposit_summary LIMIT 0;

-- 문 1: 사람 단위 지문 확인 기록 표(PROTOCOL §4.8 — 쓰기는 자기 줄만, 예전 두 표는 읽기만)
CREATE TABLE IF NOT EXISTS agency_keycheck_person (institution TEXT NOT NULL, department TEXT NOT NULL, restaurant_id TEXT NOT NULL, email_hash TEXT NOT NULL, agency_domain TEXT NOT NULL, fingerprint TEXT NOT NULL, key_hash TEXT, checked_at INTEGER NOT NULL, PRIMARY KEY (institution, department, restaurant_id, email_hash));

-- 문 2: 그 표의 조회 인덱스(도메인·기관·부서)
CREATE INDEX IF NOT EXISTS idx_keycheck_person_scope ON agency_keycheck_person(agency_domain, institution, department);

-- 문 3: seen_institution에 마지막으로 본 시각(400일 보관 기한용)
ALTER TABLE seen_institution ADD COLUMN last_seen_at INTEGER;

-- 문 4: seen_department에 마지막으로 본 시각
ALTER TABLE seen_department ADD COLUMN last_seen_at INTEGER;

-- 문 5: seen_restaurant에 마지막으로 본 시각
ALTER TABLE seen_restaurant ADD COLUMN last_seen_at INTEGER;

-- 문 6: deposit_summary에 보낸 사람별 대기 상한용 키(이메일 해시에서 만든 값 — 평문 아님, 요약과 함께 30일 뒤 삭제)
ALTER TABLE deposit_summary ADD COLUMN sender_key TEXT;
