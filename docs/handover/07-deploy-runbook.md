# 07 — 배포 런북

5개 서피스는 **배포 파이프라인이 서로 다르다.** `git push` 하나로 전부 나가지 않는다 — 이것이 이 리포에서 가장 흔한 사고 원인이다.

> ⚠️ 원본 배포 문서 `docs/phase2-deploy.md`는 **`.gitignore`에 등재되어 리포에 포함되지 않는다.** 이 런북이 리포에 남는 유일한 배포 문서다.

---

## 1. 서피스별 배포 명령

| # | 서피스 | 명령 | git push로 나가나 |
|---|---|---|---|
| 1 | 음식점 앱 + 문서(`docs/`) + 가게 색인(`storeidx/`, beta.61) | `git push` → GitHub Actions `pages.yml`(**`test`·`smoke` 통과 후** 허용 목록의 파일만 아티팩트로 업로드 — §6). 색인은 리포에 없고 배포 단계에서 아티팩트에만 싣는다 — push 때는 라이브 색인 그대로, 주 1회 예약 실행(한국 월요일 03:23)이 새로 만든다([storeidx-pipeline.md](../storeidx-pipeline.md)) | ✅ |
| 2 | 담당자 웹 | `npx wrangler pages deploy agency-web --project-name=prepaid-agency --branch=main` | ❌ |
| 3 | 소개 홈페이지 | `npx wrangler pages deploy homepage --project-name=bapjangbu-home --branch=main` | ❌ |
| 4 | 중계 서버 | `cd server && npx wrangler deploy` — ⚠️ 반드시 `server/`에서. `server/ended/`(종료판)는 서버 기능을 끝낼 때만, `-c wrangler.ended.toml`을 밝혀야 나간다(§14) | ❌ |
| 5 | D1 마이그레이션 | `npx wrangler d1 execute prepaid-relay --remote --command "<한 문장>"` (§4) | ❌ |

직원용 앱(`staff.bapjangbu.com`)은 **별도 리포 `NULMARU/bapjangbu-staff`** 에서 배포된다. 이 리포에서 나가지 않는다.

⚠️ **CI 배포 게이트는 1번에만 걸린다.** `pages.yml`의 `test` job(`node harness/phase2.e2e.mjs`)이 실패하면 음식점 앱·docs는 배포되지 않지만, 2~5번은 `wrangler`로 직접 나가므로 **게이트를 거치지 않는다**([06](06-testing.md) §2.1).

---

## 2. 배포 순서 (계약 변경이 있을 때)

```
① D1 마이그레이션   →  ② 서버(wrangler deploy)  →  ③ 프론트
```

**이유**: 서버가 먼저 새 필드·새 응답을 **받아들일 수 있어야** 신버전 클라이언트가 깨지지 않고, 구버전 클라이언트도 계속 동작해야 한다(서버는 하위 호환을 유지하도록 작성돼 있다). 순서가 어긋나면 라이브 승인/제출이 **일시적으로 깨진다**. ①을 건너뛰고 ②를 하면 새 컬럼이 없어 제출이 500으로 떨어진다.

**③의 내부 순서** — 원칙은 **"새 필드를 읽는 쪽을 먼저"**(수신자가 받을 수 있게 된 뒤에 발신을 바꾼다). 양쪽 새 필드가 전부 **선택 필드**라 구버전이 무시해도 안전한 릴리스라면 순서는 자유다.

| 릴리스 | 실제 순서 | 비고 |
|---|---|---|
| **2026-12 보안 수정 묶음** (서버·담당자 웹·앱·배포 설정 — 1.0 시험판 `1.0.0-beta.66`과 **한 번에** 나간다. 순서는 아래 시험판 줄) | ① D1 `migrations-2026-12.sql` **문 1~6**(`--command` 한 문장씩, §4.2) → ② **배포 직전 확인 문장**(§4.2 — 넷 다 오류 없이 빈 결과) → ③ 서버 `cd server && npx wrangler deploy` → `node harness/phase2.live.mjs <서버URL>` → ④ 음식점 앱·문서 `git push`(**`package-lock.json`·`SECURITY.md`·`.github/dependabot.yml`을 같은 커밋에** — lock이 없으면 smoke의 `npm ci`가 실패해 배포가 멈춘다) → ⑤ 담당자 웹 `pages deploy --branch=main`(직전에 `node harness/check-static.mjs` (i)(k)·`node harness/agency-terms.e2e.mjs`) → ⑥ 홈페이지 `pages deploy --branch=main` → ⑦ 개인용 앱(별도 리포) → ⑧ 태그 `live-beta66` | 🔴 **새 담당자 웹을 마이그레이션·새 서버보다 먼저 올리면 안 된다.** 사람 단위 확인 기록 표(문 1·2)가 없으면 서버가 예전 표에 쓰고 '남의 기록'(`mine:false`)으로 읽어, 새 담당자 웹에는 모든 가게가 늘 "다른 담당자가 확인했어요"로 보이고 확인해도 다음 세션에 다시 그렇게 보여 **명단을 하나도 보낼 수 없다**([04](04-contracts.md) C23). 지금 라이브의 앱(beta.65)·담당자 웹은 새 서버에서, 그리고 마이그레이션 전 스키마에서도 그대로 돈다(옛 클라이언트 호환 묶음). 배포 뒤 **담당자마다 가게당 한 번씩 지문을 다시 확인**한다(예전 기록은 누가 남겼는지 몰라 '남의 기록' — 의도). 서버 배포 뒤 첫 일일 정리(KST 03:17)가 전체 백업 합계를 실제 값으로 맞추고 `seen_*`의 빈 시각을 채운다(행 삭제 없음). 카페·빵집(104·121) 실존 확인은 운영자의 공공데이터 활용신청 승인 전에는 '판정 불가'(등록은 됨, `verified=0`) — 색인에 카페가 실리기 **전에** 이 서버가 먼저 나가야 한다. 배포 뒤 라이브 확인(앱 주소 404·200 목록)은 §6 |
| **1.0 정식판 `1.0.0`** (2027-01 — 계획) | 음식점 앱·문서(`git push`) → `git tag live-v1.0.0 <배포 커밋>` | 시험판에서 나온 수정을 반영한 뒤 `APP_VERSION='1.0.0'`·`CACHE_NAME='prepaid-ledger-v1.0.0'`(둘을 함께). "시범 운영 중" 표시는 운영자가 뗄 때까지 그대로(`harness/service-stage.json`의 `serviceStage`). 갱신 보존 게이트는 `live-beta66`(시험판) → 작업 트리. ⚠️ 태그는 **`live-v1.0.0`**(`v`를 빼면 게이트가 못 찾고 옛 `live-beta*`와 조용히 비교한다 — [06](06-testing.md) §2.2). 이후 판은 `live-v1.0.1`… |
| **1.0 시험판 `1.0.0-beta.66`** (2026-12 하순 — 보안 수정 묶음 포함) | ⓪ `node harness/set-release-date.mjs <배포일> --write`(약관 시행일·방침 개정일·홈페이지 공지·CHANGELOG의 자리표시 `2026-12-[ ]`·`2026년 12월 [ ]일`을 한 번에) → `node harness/set-release-date.mjs --check` → `node harness/check-static.mjs` → ① D1 `migrations-2026-12.sql` 문 1~6(§4.2) → ② 배포 직전 확인 문장 → ③ 서버 `cd server && npx wrangler deploy` → `node harness/phase2.live.mjs <서버URL>` → ④ 음식점 앱·문서·약관 `git push`(`package-lock.json`·`SECURITY.md`·`.github/dependabot.yml` 같은 커밋) → Pages 런 확인 → ⑤ 담당자 웹 `pages deploy --branch=main` → ⑥ 홈페이지 `pages deploy --branch=main`(약관 공지 줄·도움말·양식 쪽) → ⑦ 개인용 앱(별도 리포 push) → ⑧ 가게 색인 수동 실행(`gh workflow run pages.yml --ref main -f storeidx_only=true`로 카페·빵집이 실리는지 먼저 본 뒤 `gh workflow run pages.yml --ref main`) → ⑨ `git tag live-beta66 <배포 커밋>` | 🔴 **배포하는 순간 모든 등록 가게의 서버 기능이 멈춘다**(약관 판이 `2026-12`로 바뀌어 `terms` 상태로 시작 — 잠금을 풀면 다시 동의 창, 동의하면 바로 이어짐. [04](04-contracts.md) C20). 판 값 넷(`harness/service-stage.json termsVer`·앱·담당자 웹 `TERMS_VER`·`docs/terms.html`의 `.ver`)은 정적 검사 (f)가 기본 실행으로 맞춰 본다 — 배포가 1월로 밀리면 넷 다 `2027-01`로 바꾸고 자리표시의 연·월도(`set-release-date.mjs`가 경고한다). 약관 교체는 끝났다: 지금 약관 `docs/terms.html`(판 2026-12, `id="changes"` 요약), 옛 약관 `docs/terms-2026-07.html`, `docs/terms-next.html`은 새 약관으로 넘기는 안내 쪽. 담당자 웹도 판이 바뀌어 모든 담당자에게 다시 묻는다. 🔴 새 담당자 웹은 ①~③ 뒤에(위 보안 묶음 줄). 시험 가게에는 "잠금을 풀면 약관 창이 한 번 뜬다 — [동의하고 계속]"을 미리 알린다. 라이브 확인: 앱 `APP_VERSION='1.0.0-beta.66'`·`TERMS_VER='2026-12'`, `docs/terms.html`의 `<span class="ver">2026-12</span>`와 시행일, 허용 목록 밖 경로 404(§6) |
| beta.62 (2026-11-23, 배포 전 — 계획) | 음식점 앱·문서(`git push`) → `git tag live-beta62` | **앱만**. 서버·D1·담당자 웹·직원 앱·홈페이지 코드 무변경, 마이그레이션 없음(서명 조각은 기존 조각 API의 500~999 번호대를 쓴다 — PROTOCOL §4.13 "서명 조각"). 홈페이지는 `homepage/help.html` 한 문장(서버 백업에 서명 그림 포함)이 바뀌었으니 문구를 함께 내보내려면 `pages deploy homepage --branch=main`. 라이브 확인은 앱 `APP_VERSION='1.0.0-beta.62'`와 문서 `docs/privacy.html`의 "개정 2026-11-23" 문자열. 배포 뒤 두 가게의 다음 서버 백업에서 서명 조각이 올라갔는지는 가게 화면(장부 지키기 상자에 "서명 그림 N건은 아직…"이 없는지)으로 본다 — 운영자는 암호문만 보므로 D1로는 행 수(`seg_no >= 500`)만 확인할 수 있다 |
| beta.61 (2026-11, 배포 전 — 계획) | 서버 → 음식점 앱·문서(색인 포함) → 담당자 웹 → 직원 앱 → `git tag live-beta61` | D1 마이그레이션 없음. 서버를 먼저: 새 담당자 웹의 [로그아웃]은 예전 서버의 404도 오류로 보지 않지만, 서버 토큰은 새 서버부터 90일이다(예전 서버가 준 24시간 토큰은 그대로 만료되고 다시 인증하면 90일). 담당자 웹·직원 앱은 `app.bapjangbu.com/storeidx/`를 읽으므로, 색인이 실린 앱 배포가 먼저면 첫날부터 색인을 쓴다(없어도 예전 방식으로 찾는다). 푸시 직후 `workflow_dispatch`(`storeidx_only`)로 GitHub 러너에서 공공데이터 내려받기가 되는지 시험할 것 |
| beta.60 (2026-11, 배포 전) | 마이그레이션 7문(`migrations-2026-11b.sql`) → 서버 → 음식점 앱·문서 → 담당자 웹 → 홈페이지 → 직원 앱 → `git tag live-beta60` | 🔴 **문 1(`auth_challenge.pk`)을 서버 배포 전에** — 새 서버의 `/api/challenge`가 이 컬럼에 쓰므로 없으면 챌린지 발급이 500 → 승인·서버 백업·등록 해제·연락처가 **전부** 막힌다. 문 2~6(보관 칸)이 없으면 다른 열쇠 인수가 500, 문 7(`agency_keycheck_dom`)이 없으면 담당자 웹의 지문 확인이 500. 서버를 올리면 cron이 **매시 17분**으로 바뀐다(§8). 구버전 앱(beta.59)은 토큰 없이 같은 열쇠로 재등록하는데, 서버가 `REACTIVATE_COMPAT`(기본 켜짐)으로 상호·관할이 같을 때만 받아 준다(§8). 새 오류 코드(`segments_missing`·`state_conflict`·`takeover_conflict`·`store_name_required`·`backup_quota_exceeded`)는 구버전 앱에 일반 오류로 보일 뿐 깨지지 않는다 |
| beta.55 (2026-11) | 마이그레이션 3문(`migrations-2026-11.sql`) → 서버 → 음식점 앱·문서 → 담당자 웹 → 홈페이지 → 직원 앱 (2026-11-14 이 순서로 배포, 태그 `live-beta55`) | 🔴 **문 2(`taken_over_at`)·문 3(`ledger_backup.gen`) 컬럼을 서버 배포 전에** — 새 서버의 `getPublicKey`·백업 저장이 이 컬럼을 읽고 쓰므로 없으면 등록·챌린지·백업이 전부 500. 프론트 쪽 새 필드(`gen`, `confirm_change`)는 선택 필드이고 새 오류 코드(`not_registered`·`too_many_pending`·`takeover_locked`·`invalid_public_key`·`fingerprint_changed`)는 구버전 프론트가 일반 오류로 보여 줄 뿐 깨지지 않는다 |
| beta.48 (2026-09) | 마이그레이션 7문 → 서버 → **담당자 웹 → 음식점 앱** | `submission_id`·`transfer_id`가 둘 다 선택 필드라 어느 쪽을 먼저 내도 깨지지 않는다. `migrations-2026-09.sql` 머리말·`PROTOCOL.md` §9가 이 순서로 적혀 있다 |
| beta.26 (2026-08) | 마이그레이션 → 서버 → 음식점 앱 → 담당자 웹 | 앱이 **수신자**인 계약 변경이었다(`org` 선택 필드 + district) |

- 계약 변경이 없는 단순 수정이면 순서는 자유.
- 계약 변경의 정의는 [04-contracts.md](04-contracts.md) 참조.

---

## 3. 검증 — ⚠️ 상태가 아니라 **라이브 콘텐츠 문자열**로 확인한다

배포 도구의 "성공" 메시지는 **배포되었다는 뜻이지 프로덕션 도메인에 반영되었다는 뜻이 아니다.**

```bash
# 1) 음식점 앱 — 방금 올린 버전이 실제로 서빙되는가
curl -s https://app.bapjangbu.com/ | grep -o "1\.0\.0-beta\.[0-9]*" | head -1
curl -s https://app.bapjangbu.com/sw.js | head -1     # CACHE_NAME도 같이 올랐는가

# 2) 담당자 웹 — 이번 변경에서 새로 들어간 고유 문자열로 확인
curl -s https://agency.bapjangbu.com/ | grep -c "<이번 변경의 고유 문자열>"

# 3) 홈페이지
curl -s https://bapjangbu.com/ | grep -c "<이번 변경의 고유 문자열>"

# 4) 서버 — 새 엔드포인트/새 응답 필드를 직접 찌른다
curl -s "https://prepaid-relay.sulsul-plus.workers.dev/api/registered-list?sido=서울특별시" | head -c 200

# 5) 전체
bash harness/verify-all.sh    # 12/12 기대
```

**`verify-all.sh`의 앱 체크(10번)는 라이브와 로컬 `index.html`의 `APP_VERSION`을 대조**하므로 음식점 앱의 구버전 서빙은 잡아낸다. 그러나 **담당자 웹·홈페이지·서버는 HTTP 200만 본다** — 그쪽 배포 판정은 반드시 위의 콘텐츠 문자열로 할 것([06-testing.md](06-testing.md) §2).

**커스텀 도메인 반영에 수십 초~1분 지연**이 있을 수 있다. 한 번 실패했다고 재배포하지 말고 다시 확인할 것.

---

## 4. D1 마이그레이션 (함정 있음)

- 마이그레이션 파일은 **월별로 나뉘고 각 파일이 append-only**다. 기존 문장을 수정하지 말고, 새 달이면 새 파일을 만든다.

  | 파일 | 내용 |
  |---|---|
  | `server/migrations-2026-07.sql` | `processed_at`, `district`, `contact_*`, `agency_email_hash`, 보존·집계 계열 |
  | `server/migrations-2026-08.sql` | 문 1~5 — `verified`, `agency_domain`(deposit_summary), `agency_keycheck` 등 |
  | `server/migrations-2026-09.sql` | 문 1~7 — beta.48(아래) |
  | `server/migrations-2026-10.sql` | 문 1~2 — `admin_action_log`(운영자 휴지통 처리) |
  | `server/migrations-2026-11.sql` | 문 1~3 — beta.55 `ledger_backup_seg`(조각 백업) + `public_key_registry.taken_over_at`(인수 시각) + `ledger_backup.gen`(머리의 세대 — 고아 조각 정리가 씀). **세 문 모두 `wrangler deploy` 전에** 적용. 문 2·3은 ALTER라 재실행하면 duplicate column — 이미 적용된 것 |
  | `server/migrations-2026-11b.sql` | 문 1~7 — beta.60. 문 1 `ALTER TABLE auth_challenge ADD COLUMN pk TEXT`(챌린지의 발급 키 — **빠지면 챌린지 발급 500으로 승인·백업·해제가 전부 막힌다**), 문 2~6 인수 전 옛 백업 **보관 칸**(`ledger_backup_archive`·`ledger_backup_archive_seg`·`archive_challenge` + 인덱스 2), 문 7 `agency_keycheck_dom`(도메인별 지문 확인 기록). **일곱 문 모두 `wrangler deploy` 전에**, `--command`로 한 문장씩 순서대로. 문 1을 다시 실행하면 duplicate column — 이미 적용된 것(정상). 문 2~7은 `IF NOT EXISTS`라 재실행 안전. 같은 달 두 번째 파일이라 이름에 `b`가 붙었다(같은 달 `-11.sql`은 append-only로 건드리지 않음) |

  | `server/migrations-2026-12.sql` | 문 1~6 — 2026-12 보안 수정. 문 1·2 사람 단위 지문 확인 기록 표 `agency_keycheck_person` + 인덱스, 문 3~5 `seen_institution`·`seen_department`·`seen_restaurant`에 `last_seen_at`(400일 보관 기한), 문 6 `deposit_summary.sender_key`(보낸 사람별 대기 상한). 기존 행을 고치거나 지우는 문장 없음. 문 1·2는 재실행 안전, 문 3~6은 재실행하면 duplicate column(이미 적용된 것 — 정상). §4.2 |

  신규 설치는 `server/schema.sql` 하나로 끝난다(마이그레이션 결과가 이미 반영돼 있다).
- 🔴 **`wrangler d1 execute --remote --file`을 쓰지 말 것.** OAuth 토큰과 import API가 비호환이라 **오류 2036**이 난다.
  → **`--command`로 문 단위 실행**할 것.
  ```bash
  cd server
  npx wrangler d1 execute prepaid-relay --remote --command "CREATE TABLE IF NOT EXISTS foo (…)"
  ```
- SQLite `ALTER TABLE ADD COLUMN`은 **이미 존재하면 에러**다(`IF NOT EXISTS`가 없다). 재실행하지 말고, 이미 있으면 건너뛴다.
- `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` / `DROP INDEX IF EXISTS`는 재실행 안전.
- 적용 후 즉시 `npx wrangler deploy`로 서버를 올릴 것(스키마만 바뀌고 코드가 구버전이면 새 컬럼이 채워지지 않는다).
- 확인:
  ```bash
  npx wrangler d1 execute prepaid-relay --remote --command "PRAGMA table_info(public_key_registry)"
  ```

### 4.1 beta.48 (2026-09) — 7문, 순서가 중요하다

```bash
cd server
npx wrangler d1 execute prepaid-relay --remote --command "ALTER TABLE deposit_summary ADD COLUMN dedupe_key TEXT"
npx wrangler d1 execute prepaid-relay --remote --command "UPDATE deposit_summary SET dedupe_key='bh:'||batch_hash||'|'||year_month WHERE dedupe_key IS NULL"
npx wrangler d1 execute prepaid-relay --remote --command "DROP INDEX IF EXISTS idx_summary_batch"
npx wrangler d1 execute prepaid-relay --remote --command "CREATE UNIQUE INDEX IF NOT EXISTS idx_summary_dedupe ON deposit_summary(restaurant_id, dedupe_key)"
npx wrangler d1 execute prepaid-relay --remote --command "CREATE INDEX IF NOT EXISTS idx_summary_batch_lookup ON deposit_summary(restaurant_id, batch_hash)"
npx wrangler d1 execute prepaid-relay --remote --command "ALTER TABLE public_key_registry ADD COLUMN deregistered_at INTEGER"
npx wrangler d1 execute prepaid-relay --remote --command "ALTER TABLE agency_keycheck ADD COLUMN agency_domain TEXT"
```

🔴 **문 2(백필)는 문 4(UNIQUE 인덱스)보다 반드시 먼저.** 백필 없이 UNIQUE를 만들면 기존 행의 `dedupe_key`가 전부 NULL이라 — NULL은 서로 충돌하지 않으므로 인덱스는 **만들어지고 에러도 나지 않는다** — 구버전 담당자 웹의 재제출이 기존 건을 찾지 못해 중복 행이 생긴다.

확인:
```bash
npx wrangler d1 execute prepaid-relay --remote --command "PRAGMA table_info(deposit_summary)"
npx wrangler d1 execute prepaid-relay --remote --command "SELECT COUNT(*) n FROM deposit_summary WHERE dedupe_key IS NULL"   # 0이어야 한다
```

### 4.2 2026-12 보안 수정 — 6문 + 배포 직전 확인

```bash
cd server
npx wrangler d1 execute prepaid-relay --remote --command "CREATE TABLE IF NOT EXISTS agency_keycheck_person (institution TEXT NOT NULL, department TEXT NOT NULL, restaurant_id TEXT NOT NULL, email_hash TEXT NOT NULL, agency_domain TEXT NOT NULL, fingerprint TEXT NOT NULL, key_hash TEXT, checked_at INTEGER NOT NULL, PRIMARY KEY (institution, department, restaurant_id, email_hash))"
npx wrangler d1 execute prepaid-relay --remote --command "CREATE INDEX IF NOT EXISTS idx_keycheck_person_scope ON agency_keycheck_person(agency_domain, institution, department)"
npx wrangler d1 execute prepaid-relay --remote --command "ALTER TABLE seen_institution ADD COLUMN last_seen_at INTEGER"
npx wrangler d1 execute prepaid-relay --remote --command "ALTER TABLE seen_department ADD COLUMN last_seen_at INTEGER"
npx wrangler d1 execute prepaid-relay --remote --command "ALTER TABLE seen_restaurant ADD COLUMN last_seen_at INTEGER"
npx wrangler d1 execute prepaid-relay --remote --command "ALTER TABLE deposit_summary ADD COLUMN sender_key TEXT"
```
문장의 원본은 `server/migrations-2026-12.sql`이다(위와 다르면 파일이 맞다).

**배포 직전 확인**(넷 다 **오류 없이 빈 결과**면 서버를 올린다 — 오류가 나면 그 문장을 다시 실행):
```bash
npx wrangler d1 execute prepaid-relay --remote --command "SELECT email_hash, key_hash FROM agency_keycheck_person LIMIT 0"
npx wrangler d1 execute prepaid-relay --remote --command "SELECT last_seen_at FROM seen_department LIMIT 0"
npx wrangler d1 execute prepaid-relay --remote --command "SELECT last_seen_at FROM seen_institution LIMIT 0"
npx wrangler d1 execute prepaid-relay --remote --command "SELECT sender_key FROM deposit_summary LIMIT 0"
```
마이그레이션을 빠뜨려도 새 서버는 멈추지 않는다(확인 기록은 예전 표로, `seen_*`는 예전 문장으로, 정리의 새 단계는 건너뛰고, 보낸 사람 상한은 0으로 본다 — `phase2.migrate.mjs` [다]). 그러나 그 상태에서는 위 §2의 "새 담당자 웹이 아무것도 못 보냄"이 생기므로 순서대로 한다.

---

## 5. Cloudflare Pages 함정 — `--branch=main` 필수

```bash
npx wrangler pages deploy agency-web --project-name=prepaid-agency --branch=main
npx wrangler pages deploy homepage   --project-name=bapjangbu-home --branch=main
```

🔴 **`--branch=main`을 빠뜨리면** wrangler가 **현재 git 브랜치명**을 Pages 브랜치로 써서 **프리뷰 배포**가 되고, 커스텀 도메인(`agency.bapjangbu.com`·`bapjangbu.com`)은 **옛 내용 그대로 남는다**. 성공 메시지는 똑같이 나오므로 속기 쉽다. 반드시 §3의 콘텐츠 문자열로 확인.

---

## 6. GitHub Pages 함정 — 실패한 런을 rerun하지 말 것

워크플로: `.github/workflows/pages.yml`(push to `main`, 주 1회 예약(가게 색인), 수동 dispatch, `concurrency: pages`).
**게이트 2개 → 배포** — `test`(서버 계약·정적·링크·색인 생성기) + `smoke`(앱 기동, Playwright는 `package-lock.json` 고정판을 `npm ci`로) → `deploy`(`needs: [test, smoke]`).
게이트가 하나라도 실패하면 배포 자체가 일어나지 않는다. Pages 쓰기 권한은 `deploy` 작업에만 있고, 액션은 커밋 SHA로 고정돼 있다(줄 끝 주석이 태그 — 올리는 것은 Dependabot).

**앱 주소에는 허용 목록만 올라간다(2026-12~, 보안 점검 15번).** `deploy`의 "앱 주소에 올릴 파일 모으기" 단계가 `_site/`에
`index.html`·`sw.js`·`manifest.json`·`icons/`·`agency-index.json`·`agency-departments.json`·`agency-depts/`·`zipmap/`·`storeidx/`(가져온 것)·`.nojekyll`·`CNAME`·`.well-known/`(있으면)과
`docs/`의 공개 문서(`docs/*.html`·`*.css`·`assets/`·`manuals/`·`marketing/`, `.md`는 빼고)만 모아 올린다. `agency-web/`·`homepage/`·`harness/`·`server/`·`docs/handover/`·`CLAUDE.md` 등은 앱 주소로 읽히지 않는다.
- 그 단계가 스스로 `sw.js` 프리캐시 목록·`manifest.json` 아이콘·고정 경로(약관·방침·안내서·대시보드·`zipmap/index.json`)가 빠졌는지, 실리면 안 되는 것이 들어갔는지 보고 **배포를 멈춘다**.
- ⚠️ **앱이 같은 주소에서 새 파일을 부르게 하거나(fetch·프리캐시), 홈페이지·담당자 웹·개인용 앱·안내서에서 `app.bapjangbu.com/…`으로 새 파일을 걸면 그 단계의 `cp` 줄에도 더한다.**
  `docs/` 바로 아래 html·css와 `docs/assets|manuals|marketing/` 안의 새 파일은 따로 손대지 않아도 실린다. 확인은 로컬에서 같은 단계를 돌려 만든 폴더에 `app-smoke`·`sw.e2e`·링크 검사를 돌리는 것.
- 옛 주소(`nulmaru.github.io/Prepaid_PWA/…`)의 301은 GitHub가 주소 단위로 하는 것이라 목록과 무관하다(목록에 없는 파일은 넘어간 뒤 404).
- 허용 목록이 처음 나가는 배포(2026-12 보안 수정) 뒤 확인(10분 캐시가 있다): **404여야** — `/CLAUDE.md`·`/agency-web/index.html`·`/server/src/worker.js`·`/docs/handover/README.md`·`/harness/app-smoke.mjs`·`/docs/TERMS.md`. **200이어야** — `/`·`/sw.js`·`/manifest.json`·`/icons/bowl-192.png`·`/agency-index.json`·`/agency-depts/busan.json`·`/zipmap/index.json`·`/storeidx/meta.json`·`/docs/terms.html`·`/docs/admin.html`. 그리고 앱 콘솔 오류 0, 대시보드 로그인 뒤 화면이 그려지는지(CSP), 담당자 웹·개인용 앱의 가게 찾기(색인)·약관 링크. Actions 런 요약에 "앱 주소에 올린 파일: N개".

🔴 실패한 런을 **rerun하면 중복 아티팩트 오류**가 난다.
→ rerun 금지. **새 런을 띄운다**:
```bash
gh workflow run pages.yml --ref main
gh run list --workflow=pages.yml --limit 3
```
그 다음 §3의 콘텐츠 문자열로 확인.

> 참고: **`.gitignore`된 파일은 절대 배포되지 않는다**(`docs/STATUS.md` 등 — checkout에 없다). 2026-12 전까지는 리포 루트 전체가 올라갔다.

---

## 7. 시크릿

현재 등록된 것 3개(전부 Workers secret):

| 이름 | 용도 | 미설정 시 |
|---|---|---|
| `PUBLIC_API_KEY` | data.go.kr LOCALDATA 검색 프록시(Decoding 일반 키) | 가게 검색 불가 |
| `RESEND_API_KEY` | 담당자 OTP 이메일 발송 | `500 email_not_configured` |
| `ADMIN_TOKEN` | 운영 대시보드(`docs/admin.html`)의 `/api/admin/*` 보호 — §13 | `503 admin_not_configured`(기능 비활성) |

등록:
```bash
cd server
npx wrangler secret put RESEND_API_KEY
# ↑ 실행 후 "프롬프트에" 값을 입력한다
```
🔴 **명령줄에 값을 쓰지 말 것** — 이름으로 등록되고 값이 셸 히스토리에 노출된다.

확인: `npx wrangler secret list`

---

## 8. 환경변수 (`server/wrangler.toml`, 값이 코드처럼 동작함)

| 변수 | 현재 값 | 의미 |
|---|---|---|
| `ALLOW_ORIGIN` | 7개 도메인 콤마 목록 | CORS 화이트리스트. **새 프론트 도메인은 여기 먼저 넣고 deploy** |
| `AUTH_MODE` | `prod` | `dev`=응답에 평문 OTP 포함(**운영 금지** — 2026-12부터 요청 주소가 `localhost`·`127.0.0.1`·`::1`일 때만 dev로 동작하고, 그 밖에서는 `prod`처럼 동작한다. 하니스가 요청 주소를 `http://localhost`로 쓰는 이유) / `pilot`=발송 안 함 / `prod`=Resend 실발송 |
| `REQUIRE_AGENCY_AUTH` | `1` | `/api/submit`에 `X-Agency-Token` 필수(없으면 `401 agency_auth_required`) |
| `PUBLIC_API_BASE` / `*_REGION_PARAM` / `*_NAME_PARAM` | data.go.kr | 검색 프록시 파라미터 |
| `crons` | `17 * * * *` (beta.60, 예전 `17 18 * * *`) | **매시 17분** 한 개(무료 플랜 트리거 수를 늘리지 않음). 매시 회차는 **미수령 72시간 만료(암호문 파기)만** 한다 — "받지 않으면 3일 뒤 삭제" 약속을 72시간+1시간 안에 지킨다. **UTC 18시 회차(KST 03:17)만** 예전 일일 정리 전체(처리 완료 30일·인증 만료·180일 보존·휴지통·보관 칸 ⑧·고아 조각 ⑦, PROTOCOL §6.3). 분기는 `worker.js` `cronJobFor` |
| `REACTIVATE_COMPAT` | 설정 안 함(= `"1"`, 켜짐) | beta.60. 구버전 앱(beta.59 이하)이 [자동 등록 중단] 뒤 같은 열쇠로 다시 등록할 때 **토큰 없이** 오는 것을, 상호·관할이 같고 운영자 휴지통이 아닐 때만 받아 준다(PROTOCOL §4.12). 필드테스트 기기가 **모두 beta.60 이상**이 된 것을 확인하면 `[vars]`에 `REACTIVATE_COMPAT = "0"`을 넣고 deploy — 끄면 토큰 없는 되돌리기는 전부 `401 auth_required` |

`ALLOW_ORIGIN`에는 `staff.bapjangbu.com`이 **선등재**돼 있다. 옛 출처 `https://nulmaru.github.io`는 2026-12 보안 수정에서 **일부러 남겼다** — 옛 주소로 설치된 기기가 캐시 화면으로 뜨면 그 출처로 API를 부를 수 있어서다. 서버가 그 출처의 요청이 있던 날을 세어 운영 대시보드 스냅샷 `security.legacy_origin_days_7d`(지난 7일 중 며칠)로 보여 준다 — **여러 주 연속 0이면** 목록에서 빼고 deploy([09](09-open-items.md) K절).

**2026-12 보안 수정의 상한 값** — `wrangler.toml`에는 적지 않고 **코드 기본값**을 쓴다. 바꿀 때만 `[vars]`에 숫자 문자열로 적고 `wrangler deploy`(이름과 기본값은 `worker.js`의 `envInt(env, '…', …)`가 원본).

| 변수 | 기본값 | 넘으면 | 언제 바꾸나 |
|---|---|---|---|
| `BACKUP_STORE_MAX_CHARS` | 60,000,000 | 실존 확인 가게 하나의 서버 백업(조각 합계 + 머리) — `400 backup_quota_exceeded` | 실측 최대 가게가 수백만 자 수준이라 당분간 그대로 |
| `BACKUP_TOTAL_MAX_CHARS` | 300,000,000 | 서버 전체 백업 합계를 늘리는 쓰기 — `507 backup_storage_full`(줄이거나 같은 크기는 허용) | 유료 플랜(DB 10GB)으로 올린 뒤 — [09](09-open-items.md) F0. 찼을 때는 §15 |
| `REGISTER_DAILY_MAX` | 100 | 하루(UTC) 새 가게 등록 전체 — `429 register_daily_limit`(`scope:'all'`) | **공개 홍보 주간에는 올려 둔다**(그날 새 가게가 몰리면 101번째부터 다음 날까지 등록이 안 된다) |
| `REGISTER_IP_DAILY_MAX` | 5 | 한 IP의 하루 새 가게 등록(전체보다 먼저) — `429 register_daily_limit`(`scope:'ip'`) | 상가 공용 와이파이처럼 한 곳에서 여러 가게가 같은 날 처음 등록한다는 문의가 오면 |
| `REGISTER_DIAG_DAILY_MAX` | 20 | 진단 id(`__diag_`) 하루 새 등록 — 라이브 스모크는 한 번에 1곳 | 스모크를 하루 20번 넘게 돌릴 일은 없다 |
| `PENDING_PER_SENDER_MAX` | 10 | 한 가게·한 보낸 사람(인증 메일 주소)의 미수령 명단 — `429 too_many_pending`(`scope:'sender'`) | 서무 한 명이 한 가게로 72시간 안에 11개 넘는 부서 명단을 보낸다는 문의가 오면 |
| `PENDING_PER_DOMAIN_MAX` | 30 | 한 가게·한 조직 도메인(하위 도메인은 한 조직)의 미수령 — `scope:'domain'` | 큰 기관(구청 한 도메인)이 막힌다는 문의가 오면 |
| `PENDING_PER_RESTAURANT_MAX` | 60 | 한 가게 전체 미수령 — `scope:'store'` | — |
| `SUBMIT_DAILY_PER_TOKEN` | 200 | 담당자 토큰 하나의 하루(UTC) 새 제출 — `429 submit_daily_limit` | — |
| `OTP_PER_EMAIL_DAILY` | 5 | 같은 메일 주소로 하루 보내는 인증 메일 — `429 rate_limited`(`scope:'email'`) | — |
| `FEEDBACK_DAILY_MAX` | 200 | 의견 보내기 하루 전체 — `429 rate_limited`(`scope:'daily'`) | — |
| `PUBLIC_API_BASE_101`·`_104`·`_121` | (설정 안 함) | 업종별 실존 확인 조회 주소 덮어쓰기(101은 없으면 `PUBLIC_API_BASE`) | 하니스·대체 주소용. 운영은 그대로 |

⚠️ 하루 상한의 "하루"는 **UTC**다 — 한국 시간 오전 9시에 풀린다(화면 문구의 "내일 다시"와 어긋남은 [09](09-open-items.md) K절).

---

## 9. 도메인·이메일 (건드리면 안 되는 것)

- **`bapjangbu.com`은 Cloudflare Email Obfuscation ON** — 라이브 소스에서 이메일이 `data-cfemail`로 난독화된다. **정상 동작이다.** `curl | grep contact@` 하면 0건이 나오지만 버그가 아니다.
- **발신 = Resend**(`send.` 서브도메인의 DKIM/SPF), **수신 = Cloudflare Email Routing**(`contact@bapjangbu.com` → 운영자 편지함).
  🔴 **apex MX 레코드는 수신 라우팅용이다. Resend와 별개이니 건드리지 말 것.**
- 옛 주소(`nulmaru.github.io/Prepaid_PWA`, `prepaid-agency.pages.dev`)는 계속 작동한다(301/병행 서빙). **다만 오리진이 다르므로 저장 데이터는 이전되지 않는다**([03-data-model.md](03-data-model.md) §9).

---

## 10. 릴리스 체크리스트 (음식점 앱)

1. `index.html`의 `APP_VERSION`과 `sw.js`의 `CACHE_NAME`을 **함께** 올린다(코드가 대조하지 않는다).
2. `bash harness/verify-all.sh` → 12/12.
3. 계약 변경이 있으면 §2 순서를 따른다.
4. `git push` → Actions 완료 대기.
5. §3의 콘텐츠 문자열로 **라이브 확인**.
6. `CLAUDE.md`의 「현재 상태」·「완료」 절에 상세 내역을 기록하고, **`CHANGELOG.md`에 해당 버전 항목을 추가한다**(릴리스 단위 요약 — 배경·설계 판단은 `CLAUDE.md`, 요약은 `CHANGELOG.md`).
7. **배포 태그**: 시험판은 `git tag live-betaNN <배포 커밋>`(예: 1.0 시험판 `live-beta66`), 정식판부터는 `git tag live-vX.Y.Z <배포 커밋>`(예: `live-v1.0.0`). 갱신 보존 게이트는 `live-v*`를 먼저, 없으면 `live-beta*`를 "지금 라이브"로 쓴다([06](06-testing.md) §2.2).
8. **약관 판을 바꾸는 배포**면(1.0 시험판이 처음): 위 §2의 1.0 시험판 줄 — 판 값 넷을 맞추고 `node harness/check-static.mjs`(1.0 규칙 (f)는 시험판부터 기본 실행·CI 게이트), 문서 교체를 같은 push에. 시행일·개정일 자리표시는 `node harness/set-release-date.mjs <배포일> --write` → `--check`.

---

## 11. 장애 대응 빠른 참조

| 증상 | 먼저 볼 곳 |
|---|---|
| 담당자 웹에 관할 음식점이 안 뜬다 | D1 `public_key_registry.district`가 채워졌는가 → 앱의 `relayDistrict()`·자동 치유([04](04-contracts.md) C2) |
| 사장님이 "가게 등록이 안 된다"(재설치 후) | 서버에 예전 열쇠의 등록이 남은 고아 등록 → §12 수동 해제 |
| 담당자가 "인증번호가 안 온다" | Resend 하루 100통 한도(`429 email_quota_exceeded`) / `AUTH_MODE`가 `prod`인가 / `RESEND_API_KEY` 등록 여부 |
| 음식점 앱이 명단을 못 받는다 | `batch_hash` 불일치([04](04-contracts.md) C1) / 72시간 만료 / 승인 후 재조회 |
| 담당자가 "보냈는데 없어졌다" | `deduped:true` 응답 확인([04](04-contracts.md) C6) / `batch_hash` 충돌([04](04-contracts.md) C1 부수 계약) / 담당자 웹이 `submission_id`를 싣는 버전인가(구버전은 같은 달 같은 내용이 멱등으로 삼켜진다) |
| 사장님이 "같은 명단이 두 번 들어갔다" | 승인 아웃박스([04](04-contracts.md) C11) — 수신함에 `장부에 반영됨 · 서버 알림 대기`가 떠 있는가 / 직접 전달 파일을 두 번 열었는가(`transfer_id`가 없는 구버전 파일이면 경고만 뜬다) |
| 등록 해제한 가게가 담당자 목록에 계속 보인다 | `deregistered_at`이 실제로 찍혔는가 — 활성 필터가 빠진 경로가 있는지 확인([04](04-contracts.md) C12) |
| "등록 해제했는데 백업을 되찾고 싶다" | 해제 후 **30일 안**이면 같은 열쇠로 재등록하면 된다(`reactivated:true` — beta.60 앱은 소유 증명 토큰을 싣는다). 30일이 지났으면 cron이 이미 지웠다 — 복구 불가. 그 사이 **다른 열쇠가 인수**했으면 beta.60부터 옛 백업이 **보관 칸**으로 옮겨져 해제 시각부터 30일 동안 남는다 — 옛 열쇠가 있는 기기(예전에 서버 백업을 올린 기기)에서 설정 > 장부 지키기 > [되찾기] > [서버에서 되찾기]로 사장님이 직접 받는다(운영자 작업 없음, PROTOCOL §4.14) |
| 사장님 앱이 "다른 기기에 등록됨"으로 재등록이 401 | 같은 열쇠의 해제 가게 되돌리기는 beta.60부터 소유 증명이 필요하다. beta.60 앱은 자동으로 토큰을 싣는다. 구버전 앱은 `REACTIVATE_COMPAT`이 켜져 있고 상호·관할이 같을 때만 통과(§8) — 앱을 beta.60으로 갱신하게 안내 |
| 사장님이 "가게 등록이 `takeover_locked`로 막힌다" | 운영자가 [휴지통으로] 처리한 지 7일이 안 된 가게를 **다른 열쇠**로 등록하려는 것(beta.55). 원래 기기는 같은 열쇠로 바로 되살릴 수 있다. 부당 선점 정리 직후라면 7일 뒤에 진짜 사장님이 등록하거나, 본인 확인 후 아래 §12 터미널 절차로 잠금 없이 처리 |
| 담당자가 "`too_many_pending`으로 안 보내진다" | 그 가게 수신함에 미수령 신청이 쌓였다. 2026-12부터 상한이 셋 — 같은 보낸 사람 10건(`scope:'sender'`)·같은 조직 도메인 30건(`'domain'`)·가게 전체 60건(`'store'`), 담당자 웹이 scope별 문구를 보인다. 사장님이 받기·거절을 하면 풀린다(72시간 지나면 자동 만료). 정상 업무가 막히는 규모면 §8의 env 값 |
| 사장님 앱이 서버 백업에 실패하고 서버가 `507 backup_storage_full` | 서버 전체 백업 합계가 상한에 닿았다(대시보드 '지금 볼 것'의 저장 공간 줄이 먼저 70%에서 알린다). §15 수동 회수, 또는 유료 플랜으로 올린 뒤 `BACKUP_TOTAL_MAX_CHARS`를 올린다 |
| 사장님이 "가게 등록이 안 된다", 서버 응답 `429 register_daily_limit` | `scope:'all'`이면 그날(UTC) 새 가게가 100곳을 넘었다 — 한국 오전 9시에 풀린다. 홍보 주간이면 §8 `REGISTER_DAILY_MAX`를 올려 deploy. `scope:'ip'`면 같은 IP에서 그날 5곳을 넘었다(공용 와이파이 — 다음 날 또는 다른 망) |
| 담당자 웹이 빈 화면·버튼 무반응(콘솔에 Content Security Policy 위반) | `agency-web/index.html`의 스크립트를 고치고 `_headers` 해시를 안 바꾼 채 배포 — §16 |
| 운영 대시보드가 그려지지 않음(로그인 칸도 안 듣는다) | `docs/admin.html`의 스크립트·스타일을 고치고 meta CSP 해시를 안 바꿈 — §16 |
| 담당자 화면에 확인했던 가게가 "다른 담당자가 확인했어요"로 보인다 | 2026-12 배포 직후 한 번은 정상(예전 기록은 누가 남겼는지 몰라 '남의 기록'). 확인한 뒤에도 다음에 또 그렇게 보이면 12월 마이그레이션 문 1·2가 빠졌다 — §4.2 확인 문장 |
| 사장님 앱이 "서버 백업 자리가 가득 찼어요"(`too_many_segments`) | 운영자가 할 일은 대개 없다(beta.55) — 서버가 스스로 고아 조각(머리가 오지 않은 세대)을 치운다: 업로드 때 24시간 지난 고아 세대를 바로 비우고, cron ⑦이 14일 지난 것을 지운다. 응답의 `reason`이 `recent_orphans`면 `retry_after_s` 뒤 다시 하면 풀리고, `full`이면 머리의 세대만으로 1,000행이 찬 것(장부가 비정상적으로 크다 — 앱의 조각 크기·압축을 볼 것). cron 로그의 `orphanSegments`·`errors`(`purge_orphan_segments`)로 정리 여부 확인. **머리(`ledger_backup`)는 지우지 말 것** |
| 가게 찾기 색인의 기준일이 며칠째 그대로 | Actions의 예약 실행 기록 — 공공데이터 내려받기 실패면 라이브 색인을 그대로 실은 것(요약 `### 가게 색인: …`). 공개 리포는 60일 동안 커밋이 없으면 예약 실행이 꺼지니 Actions 탭에서 다시 켠다([storeidx-pipeline.md](../storeidx-pipeline.md) §6) |
| 담당자가 "매번 인증번호를 다시 받는다"(beta.61 이후) | 브라우저가 저장소를 막는 기관 PC면 그 창을 닫을 때까지만 기억한다(화면 안내 "이 창을 닫기 전까지…"). 서버 토큰은 인증한 때부터 90일 |
| 사장님이 "서버에서 되찾았는데 서명 그림이 없다"(beta.62 이후) | 되찾기 창의 한 줄로 가른다 — "이 서버 백업에는 서명 그림이 없어요(예전 방식으로 올린 백업)"이면 beta.61 이하 앱이 마지막으로 올린 백업이다(같은 열쇠를 쓰는 다른 기기가 예전 버전인지 확인 — 앱을 beta.62로 갱신). "서명 그림 N건은 서버 백업에서 받지 못했어요"면 서명 조각 일부를 못 받은 것(인터넷 끊김 등 — 다시 되찾기, 또는 내 보관 백업 파일로). 장부는 어느 경우든 그대로 돌아온다 |
| 배포했는데 안 바뀐다 | Pages `--branch=main` 누락(§5) / GitHub Pages 런 실패(§6) / 커스텀 도메인 반영 지연 |
| 새 프론트에서 CORS 오류 | `ALLOW_ORIGIN`에 추가 후 `wrangler deploy`(§8) |
| 관리자 통계가 503 | `ADMIN_TOKEN` 미등록(§7) |
| 대시보드에 "서버를 먼저 배포해야 보여요" | `admin_snapshot` 표가 없다(`503 dashboard_not_ready`) → `migrations-2026-11c.sql` 1문 적용, 또는 서버가 구버전(404) → `wrangler deploy`(§13) |
| 대시보드 "자료가 N일 전 것이에요" | 주간 스냅샷이 멈춤 — cron(매시 17분, UTC 18시 회차가 전체 정리·스냅샷)의 로그를 본다. [지금 갱신]으로 당장 새 자료는 만들 수 있다 |

---

## 12. 고아 등록 수동 해제 (운영자 런북)

**언제 필요한가**: 사장님이 앱을 삭제 후 재설치했거나 열쇠 없이 초기화해서, 서버에 **예전 공개키의 등록만 남은** 경우. 새 설치의 등록 시도는 `register-key`가 401 `auth_required`로 거절하고, 앱은 "이 가게는 이미 등록되어 있어요" 안내에서 ①예전 폰 해제 ②열쇠 백업 복원 ③운영자 문의(contact@bapjangbu.com)를 권한다. ①·②가 불가능한 사장님이 ③으로 오면 이 절차를 따른다.

> beta.28부터 설정의 완전초기화는 지우기 전에 서버 등록을 스스로 해제하므로(`wipeDeregisterGate`), 이 절차가 필요한 경우는 **앱 삭제·브라우저 데이터 삭제·PIN 분실 복구 초기화** 뒤의 재등록뿐이다. PIN 분실 복구 경로가 등록을 해제하지 않는 것은 의도된 설계다(무PIN 화면 — 제3자의 가게 가로채기·백업 소실 방지).

**본인 확인(필수)**: 요청 이메일의 가게 이름·주소·전화번호를 받아, 공개된 가게 전화번호로 **직접 전화**해 사장님 본인이 요청했는지 확인한다. 확인 전에는 절대 지우지 않는다 — 이 절차 자체가 소유증명의 대체물이므로, 여기가 뚫리면 서버의 가로채기 방지가 통째로 무력화된다.

### 우선 경로 — 관리자 화면 [휴지통으로] (2026-10~)

본인 확인을 마쳤으면 터미널 대신 `https://app.bapjangbu.com/docs/admin.html`(ADMIN_TOKEN 로그인) → **등록 가게** 표에서 해당 행의 [휴지통으로] → 사유(테스트 등록 / 폐업 / 사장님 요청·본인 확인 완료 / 부당 선점) 고르기 → 메모(선택, 개인정보 금지) → **가게 ID를 그대로 입력** → [휴지통으로 옮기기]. 효과는 아래 터미널 절차 3)과 같고(`/api/admin/deregister`, PROTOCOL §8.4), 미수령 건수·클라우드 백업 유무가 창에 미리 보이며, 처리 내역은 같은 화면의 **운영자 조치 기록**(`admin_action_log`)에 남는다. 전역 24시간 20건 상한이 있다.
- **부당 선점**이면 — ⚠️ beta.55부터 관리자 화면으로 휴지통에 넣은 가게는 **7일 동안 다른 열쇠로 인수할 수 없다**(`409 takeover_locked`, ADMIN_TOKEN 유출 시 "휴지통 → 곧바로 인수" 차단). 선점한 쪽은 같은 열쇠로 언제든 되살릴 수 있으므로, 진짜 사장님이 곧바로 등록해야 하는 부당 선점 정리는 **아래 터미널 절차 3)**으로 한다(감사 행이 없어 잠금이 걸리지 않는다 — 터미널 접근 = Cloudflare 계정 권한이라 토큰 유출과 같은 위험이 아니다). 그 뒤 진짜 사장님이 앱 설정의 [공공기관 명단 받기 켜기](이미 쓰던 가게면 등록 안내의 버튼)로 바로 등록하게 안내한다(다른 열쇠로 먼저 등록하는 쪽이 선착순으로 인수).
- 관리자 화면에는 즉시 삭제·되돌리기·키 지정이 **일부러 없다**(아래 "하지 말 것"과 같은 이유). 화면을 쓸 수 없을 때(서버 배포 전 등)만 아래 터미널 절차를 쓴다.

### 터미널 절차(대체) — **삭제가 아니라 휴지통에 넣는다** (beta.48~)

`/api/deregister`와 같은 방식으로 `deregistered_at`만 찍는다. 담당자에게는 **즉시** '없는 가게'가 되어 재등록이 열리지만, 사장님이 나중에 열쇠 백업을 찾아내면 **30일 안에는 원장 백업을 되찾을 수 있다**([04](04-contracts.md) C12). 즉시 삭제는 그 마지막 복구선까지 함께 없앤다.

```bash
cd server
# 1) 대상 행 확인 — restaurant_id·이름·district가 요청과 일치하는가, 이미 해제된 건 아닌가
npx wrangler d1 execute prepaid-relay --remote --command \
  "SELECT restaurant_id, restaurant_name, district, registered_at, deregistered_at FROM public_key_registry WHERE restaurant_name LIKE '%가게명%'"

# 2) 미수령 신청·잔존 데이터 확인(있으면 사장님에게 고지 후 진행)
npx wrangler d1 execute prepaid-relay --remote --command \
  "SELECT COUNT(*) AS pending FROM deposit_summary WHERE restaurant_id='<ID>' AND status='PENDING'"

# 3) 휴지통에 넣는다(현재 epoch ms를 직접 적는다 — `date +%s000`)
npx wrangler d1 execute prepaid-relay --remote --command \
  "UPDATE public_key_registry SET deregistered_at=<now_ms> WHERE restaurant_id='<ID>' AND deregistered_at IS NULL"
```

이 시점부터 새 열쇠의 `register-key`는 **선착순 신규 등록**으로 통과한다(공공데이터 실존·상호 대조 수행). 다른 키로 등록되는 순간 서버가 **옛 연락처를 스스로 지운다**. 옛 원장 백업(`ledger_backup`·`ledger_backup_seg`)은 beta.55부터 **그 순간 지우지 않는다** — `taken_over_at`(인수 시각)보다 오래된 백업은 새 주인에게 보이지 않고, 인수 30일 뒤 cron이 지운다. 운영자가 따로 지울 필요가 없다. 30일이 지나도록 아무도 등록하지 않으면 cron이 행과 백업(머리·조각)을 함께 정리한다.

#### 인수 뒤 옛 백업 (beta.55 → beta.60)

**beta.60부터**: 다른 열쇠가 인수하는 순간 옛 백업(머리·조각)과 옛 공개키가 **보관 칸**(`ledger_backup_archive*`)으로 옮겨지고, 옛 주인의 해제 시각부터 30일 동안 옛 열쇠로 **읽기만** 할 수 있다(PROTOCOL §4.14). 옛 주인은 앱의 [되찾기] > [서버에서 되찾기]로 직접 받으므로 운영자가 행을 고칠 일은 없다. 아래 수작업은 beta.60 배포 **전에** 인수된 가게(산 표에 `taken_over_at`보다 오래된 백업이 남은 경우)에만 해당한다.

잘못된 인수(착오·토큰 유출)였다면, 인수 후 **30일 안**에는 옛 주인의 백업 행이 그대로 있다(옛 열쇠로 암호화된 상태). 이때 옛 주인이 열쇠 백업을 갖고 있다면 본인 확인 후 운영자가 수작업으로 되돌릴 수 있다 — 단, 새 키를 심는 것이 아니라 **새 주인 등록을 휴지통에 넣고(3) 옛 주인이 자기 열쇠로 다시 등록**하게 하는 순서다(다시 '다른 열쇠 인수'가 되므로 `taken_over_at`이 갱신되고, 그보다 오래된 옛 백업은 여전히 숨겨진다 → 필요하면 `UPDATE ledger_backup SET updated_at=<now_ms> WHERE restaurant_id='<ID>'`로 '지금 주인 것'으로 표시. 이 UPDATE는 본인 확인을 마친 경우에만).

사장님에게는 "앱 설정의 [공공기관 명단 받기]에서 다시 등록해 주세요(등록 대기면 홈의 [우리 가게 등록을 마무리하세요])"라고 회신한다. beta.26+ 앱은 district도 함께 실어 보내므로 담당자 웹 관할 목록에 바로 나타난다.

### 즉시 삭제가 필요한 경우 (예외)

폐업·사업자 변경처럼 **되돌릴 일이 없고 옛 백업을 남겨 둘 이유도 없는** 경우, 또는 사장님이 "지금 전부 지워 달라"고 명시적으로 요청한 경우에만.

```bash
# 백업(머리·조각)을 먼저, 키 행을 나중에 — 순서가 뒤바뀌면 아무도 되찾을 수 없는 백업만 남는다
npx wrangler d1 execute prepaid-relay --remote --command \
  "DELETE FROM ledger_backup WHERE restaurant_id='<ID>'"
npx wrangler d1 execute prepaid-relay --remote --command \
  "DELETE FROM ledger_backup_seg WHERE restaurant_id='<ID>'"
npx wrangler d1 execute prepaid-relay --remote --command \
  "DELETE FROM public_key_registry WHERE restaurant_id='<ID>'"
```

**하지 말 것**: `UPDATE public_key_registry SET public_key=...`(새 키를 대신 심는 것 — 사장님 기기의 키를 운영자가 알 방법이 없고 알아서도 안 된다). 자동 만료·무인증 덮어쓰기 기능 추가(활성 가게 가로채기 경로가 된다 — [05](05-invariants.md)). **`deregistered_at`을 되돌려 활성으로 만드는 것**(재활성은 같은 공개키를 가진 기기만 `register-key`로 할 수 있다 — 운영자가 손으로 켜 주면 소유 증명을 우회하는 셈이다).

---

## 13. 운영 대시보드 (`docs/admin.html`, 2026-11-29~)

주소 `https://app.bapjangbu.com/docs/admin.html` — `ADMIN_TOKEN`으로 로그인한다(토큰은 그 탭의 `sessionStorage`에만 남고 탭을 닫으면 사라진다). `git push`로 배포된다.
**첫 화면은 한눈에, 세부는 세부창** — 첫 화면만 보고 "문제 없음 / 이것을 챙겨야 함"을 알 수 있게 했고, 숫자를 더 보고 싶을 때만 세부창을 연다.

첫 화면(위에서부터, PC 1280폭에서 한 화면 반 이내):

| 자리 | 무엇 | 누르면 |
|---|---|---|
| 머리 | "자료 기준 YYYY-MM-DD HH:MM · 매주 자동으로 새로 만들어요(다음 MM-DD쯤)", 진한 버튼 [지금 갱신], [로그아웃] | — |
| 지금 볼 것 | 챙길 일만 "무엇이 · 왜 · 다음 행동" 한 줄씩(조건은 아래). 없으면 "지금 챙길 것이 없어요" | 가게 이름 → 그 가게 세부창 |
| 카드 5장 | 가게("등록 N곳" / "8일 안에 백업 n곳 · 멈춤 m곳 · 백업 없음 k곳") · 명단("지난 7일 N건" / "대기 n건 · 48시간 넘음 k건") · 인증 메일("오늘 N통" / "하루 한도 · 7일 최대") · 저장 공간("P%" / "x MB / 500 MB") · 시스템("정상" 또는 "확인 필요 n건" / "앱 beta.NN · 색인 MM-DD"). 카드마다 상태 표시 — 좋음(●)·주의(▲)·위험(◆)·모름(–), 색과 모양·글자를 함께 | 그 카드의 세부창 |
| 가게별 사용 현황 | 가게 한 줄씩(최대 10줄, 백업이 멈춘 가게 먼저 → 상호 가나다): 상호·관할 · **최근 8주**(주마다 ● 8일 안에 백업 / ○ 멈춤 / – 백업 없음 / · 자료 없음) · 마지막 서버 백업(날짜·n일 전) · 지난 7일 명단(건수·대기). 넘치면 [가게 전체 보기 (N곳)] | 가게 세부창 / 가게 전체(상호·관할 거르기) |
| 관리 | [등록 가게 관리 (N)] [의견 (N)] [조치 기록] | 등록 가게 표·휴지통 처리(§12) / 최근 의견 / 운영자 조치 기록 |
| 맨 아래 | "장부 내용(직원·거래)은 서버가 볼 수 없어요. …" | — |

세부창(한 번에 하나, Esc·바깥 누르기·[닫기]·**브라우저 뒤로 가기**로 닫힘, 주소 `#v=…`로 새로 고쳐도 같은 창이 다시 열림, 폰에서는 화면 전체):

| 세부창(`#v=`) | 내용 | 자료 출처 |
|---|---|---|
| 가게 `stores` | 등록(확인됨·미확인·휴지통), 새 등록 7·30일, 서명까지 올라간 가게, 서버 백업 상태 4칸, 주별 추이(등록 가게·백업 있는 가게) | 스냅샷 |
| 명단 `rosters` | 지난 7·30일 접수·승인·거절·만료·대기·인원·금액, 지금 대기·48시간 넘음, 승인까지 걸린 시간(중앙값), 주별 추이, 누적(전송·인원·금액) | 스냅샷(누적은 `/api/admin/stats`) |
| 인증 메일 `mail` | 인증된 담당자 브라우저(90일 토큰)·기관 도메인 수, 오늘·7일 최대와 한도 막대, 7일 합계·이번 달, 주별 추이 | 스냅샷 |
| 저장 공간 `storage` | DB 크기와 한도(500MB) 막대(서버가 크기를 모르면 그렇게 적힘), 접힌 "표별 행 수"(백업·서명 글자 수 포함) | 스냅샷 |
| 시스템 `system` | 라이브 앱 버전(`../index.html`의 `APP_VERSION`), 가게 색인 기준일·가게 수(`../storeidx/meta.json`), 중계 서버 응답 시간(`/api/registered?ids=x`), 최근 배포 5건(GitHub 공개 API) | **브라우저가 열 때·[지금 갱신] 때 직접** |
| 가게 하나 `store:<관리번호>` | 상호·관리번호·관할·등록일·실존 확인 → 요약(마지막 서버 백업 / 백업 크기 / 지난 7일 명단) → 주별 표(최근 것이 위, 최대 26주: 기준일 · 올라옴/멈춤/없음+날짜 · 백업 크기 KB와 앞 주보다 늘어난 양("그대로") · 접수·승인) → 백업 크기 선 차트(점 2개 이상) | 응답의 `store_series` |
| 가게 전체 `store-list` | 가게 전체 목록 + 상호·관할 거르기 | `store_series` |
| 등록 가게 관리 `registry` · 의견 `feedback` · 조치 기록 `actions` | 예전 운영자 화면의 표 그대로(휴지통 확인 창은 세부창 위에 뜬다) | `/api/admin/registry`·`stats`·`actions` |

- **가게가 앱을 쓰는지는 서버 백업으로 가늠한다** — 서버는 장부 내용(거래 건수·금액)을 볼 수 없다. "그 주에 백업이 8일 안"은 그 점의 시각 − 마지막 백업 시각 ≤ 8일.
  백업 크기 = 장부 조각 + 서명 조각 글자 수 ÷ 1024(KB). 크기가 늘면 그 주에 장부 기록이 있었다는 뜻이다.
- **자료는 주 1회 자동** — 서버가 매일 한 번 도는 전체 정리 회차(UTC 18시대)에서 가장 최근 주간 스냅샷이 6일 20시간보다 오래됐으면 새로 만든다. 스냅샷은 비식별 집계와
  공개 정보(가게 관리번호·상호·관할)뿐이다(PROTOCOL 참조). **[지금 갱신]**은 서버에 새 스냅샷을 바로 만들게 한다(30초 안에 다시 누르면 방금 것을 그대로 주고
  "방금 만든 자료예요(30초 안에는 다시 만들지 않아요)"). 실패하면 이유가 화면 위에 남고 그려진 숫자는 그대로다. 세부창을 연 채 갱신하면 창 안 숫자도 바뀐다.
- **운영자 요청 한도는 IP당 분당 10회**(stats·registry·actions·dashboard 공용). 페이지를 열면 2회(stats·dashboard), [등록 가게 관리]·[조치 기록]은 그 창을
  처음 열 때 1회씩(세션 동안 기억, 휴지통 처리 뒤 등록 가게는 다시 읽음), [지금 갱신]은 1회(POST refresh)만 쓴다. 429면 "잠시 뒤(1분) 다시 눌러 주세요".
- **지금 볼 것의 조건** — 서버 백업 8일 넘게 멈춘 가게(그리고 등록 8일이 넘도록 백업이 없는 가게) / 48시간 넘게 대기 중인 명단 / 인증 메일 최근 7일 하루 최대 ≥ 예산의 70%
  (90%부터 '위험') / DB ≥ 한도의 70% / 가게 색인 기준일 10일 초과 또는 읽지 못함 / 라이브 앱 버전을 읽지 못함 / 중계 서버 무응답 / 가장 최근 완료된 배포가 실패 /
  스냅샷이 8일 넘게 묵음 / 최근 7일 새 의견(참고). 시스템 카드의 "확인 필요 n건"은 이 중 시스템 항목(앱 버전·색인·중계 서버·배포)의 수다.
- 인증 메일 "오늘"은 서버의 UTC 날짜라 한국 시간 오전 9시에 바뀐다.
- 서버가 대시보드를 아직 모르면(`503 dashboard_not_ready` = 표 없음, `404` = 구서버) "서버를 먼저 배포해야 보여요"만 보이고(서버 자료 카드 4장·가게 표는 숨김)
  시스템 카드와 관리(등록 가게·의견·조치 기록)는 그대로 동작한다. 응답에 `store_series`가 없는 서버(1차 형식)면 가게 표 자리에 "가게별 자료는 서버를 새로 배포하면 보여요".
  배포 순서: D1 `migrations-2026-11c.sql` 1문(`--command`) → `wrangler deploy` → `git push`.
- 운영자 토큰은 중계 서버로만 간다. 시스템 확인의 GitHub·같은 출처 요청에는 싣지 않는다(하니스가 요청 머리로 확인). 스냅샷·토큰은 `localStorage`에 두지 않는다.
- 검사: `node harness/admin-dash.e2e.mjs [admin.html 경로] [캡처 폴더]`(목 서버 — 라이브에 요청하지 않음).
- **다 쓰면 [로그아웃]하고, 대시보드를 연 탭에서 앱(`app.bapjangbu.com/`)이나 다른 문서로 넘어가지 말 것**(앱은 새 탭으로). 대시보드는 앱과 같은 주소라, 같은 탭에서 앱으로 넘어가면 그 탭의 로그인 상태가 앱 쪽 스크립트에 보일 수 있다.
  대시보드에는 보안 정책(meta CSP — 자기 스크립트·스타일 한 덩어리씩만 허용, 요청은 같은 주소·중계 서버·GitHub 공개 API만)이 걸려 있다.
  ⚠️ `docs/admin.html`의 스타일·스크립트 덩어리를 고치면 그 sha256 값도 바꿔야 화면이 그려진다 — `admin-dash.e2e.mjs`가 실패하며 새 값을 알려 준다.

### 13.1 로그인과 비밀번호(`ADMIN_TOKEN`) 관리

**들어가기** — PC·폰 어디서나 `https://app.bapjangbu.com/docs/admin.html`을 열고 "운영자 비밀번호" 칸에 `ADMIN_TOKEN` 값을 넣는다. 계정·아이디는 없다(비밀번호 하나).
브라우저의 비밀번호 저장을 쓰면 다음부터 자동으로 채워진다(화면에 보이지 않는 사용자 이름 "밥장부 운영자"로 저장된다). 이 주소는 검색에 걸리지 않게 해 두었고 홈페이지·앱 어디에서도 링크하지 않는다.

| 상황 | 화면에 나오는 말 | 할 일 |
|---|---|---|
| 비밀번호가 틀림 | "비밀번호가 틀렸습니다" | 다시 입력. 1분에 10번을 넘기면 잠시 막힌다 |
| 1분에 10번 넘게 요청 | "요청이 많아 잠시 막혔습니다" | 1분 뒤 다시 |
| 서버에 비밀번호가 없음 | "운영자 토큰(ADMIN_TOKEN)이 아직 설정되지 않았습니다" | 아래 "새로 정하기" |
| 30분 동안 조작 없음(탭을 닫았다 다시 연 경우 포함) | "30분 동안 쓰지 않아 로그아웃했어요" | 다시 로그인 |
| 다른 곳에서 비밀번호를 새로 정함 | "비밀번호가 바뀌었어요. 새 비밀번호로 다시 들어와 주세요." | 새 비밀번호로 로그인 |

- 로그인 상태는 **그 탭에만** 남는다(`sessionStorage`). [로그아웃]을 누르거나 탭을 닫으면 끝난다. 공용 PC에서는 브라우저에 저장하지 말고 쓰고 나서 [로그아웃].
- **잊었을 때·새로 정할 때** — 서버에 저장된 값은 다시 볼 수 없다. Cloudflare 계정에 로그인된 터미널에서 새로 정한다(예전 값은 그 즉시 못 쓴다. 서버 재배포는 필요 없다).
  1. 새 값 만들기: `openssl rand -base64 32` (32자 이상 무작위 값을 권한다 — 짧거나 뜻이 있는 낱말은 쓰지 않는다)
  2. `cd server && npx wrangler secret put ADMIN_TOKEN` → **프롬프트에** 붙여 넣기(명령줄에 값을 쓰지 않는다)
  3. 비밀번호 관리자(브라우저 저장·메모 앱 등)에 옮겨 적고, 대시보드에서 새 값으로 로그인되는지 확인
- **바꿔야 하는 때** — 값이 채팅·메일·화면 공유에 드러났을 때, 운영을 다른 사람·기관에 넘길 때, 쓰던 기기를 잃었을 때. 주기적으로 바꿀 필요는 없다.
- **이 비밀번호로 할 수 있는 일** — 집계와 공개 정보 보기, 의견 읽기, 가게를 휴지통에 넣기(하루 20곳까지, 7일 동안 다른 열쇠로 인수 불가 — §12). 장부·명단 내용 보기, 즉시 삭제, 휴지통에서 되살리기, 가게 열쇠 바꾸기는 **할 수 없다**(그런 길이 서버에 없다).
- 운영자가 여러 명이어도 비밀번호는 하나라 조치 기록에 "누가"는 남지 않는다. 사람을 나눠야 하면 그때 설계를 다시 한다(지금은 운영자 한 명 전제).
- 라이브 확인(2026-11-29): `ADMIN_TOKEN` 등록됨, 비밀번호 없는·틀린 요청은 401, 허용 출처 밖의 화면에서는 요청이 통하지 않음.

---

## 14. 서버 기능 종료 절차 (1.0 시험판에 앱 쪽 장치, 2026-12 보안 수정에 서버 종료판 파일 — **종료판은 배포하지 않은 채 둔다**)

밥장부는 개인이 무료로 운영한다. 서버 기능(명단 받기·서버 백업)을 끝내야 할 때를 대비해 **앱 쪽 장치는 1.0 시험판에 들어 있고**, 서버 쪽 "종료판" 워커는 `server/ended/worker.js` + `server/ended/wrangler.ended.toml`로 만들어 두었다([PROTOCOL §10](../../server/PROTOCOL.md), [04](04-contracts.md) C19).

**종료판 워커(파일만 있음)**
- 모든 경로·메서드에 CORS를 붙인 `410 {"error":"service_ended","ended_at":"YYYY-MM-DD"}`, `OPTIONS`는 204. D1·secret·cron이 없다(아무것도 읽거나 쓰지 않는다). 이름은 운영판과 같은 `prepaid-relay` — 같은 `workers.dev` 주소를 이어받아야 이미 설치된 앱이 410을 받는다.
- 🔴 **설정 파일 이름이 `wrangler.toml`이 아니다** — 그 폴더에서 평범한 `npx wrangler deploy`를 하면 위 폴더의 운영 설정(`server/wrangler.toml`)을 찾아 **운영판**이 나간다(오배포 방지). 종료판은 설정 파일을 밝혀야만 나간다:
  ```bash
  cd server/ended && npx wrangler deploy -c wrangler.ended.toml
  ```
- 배포 전에 toml의 `ENDED_AT`을 종료일(한국 날짜 `YYYY-MM-DD` — 앱·담당자 웹 `SERVER_END.end`와 같은 값)로 채운다. 비어 있거나 날짜 꼴이 아니면 본문은 `{"error":"service_ended"}`뿐이다(앱·담당자 웹은 날짜 없는 문구로 보인다 — 깨지지는 않는다).
- 종료판의 `OPTIONS`는 `X-Admin-Token`을 허용하지 않으므로 **종료 뒤 운영 대시보드는 CORS 실패로 보인다** — 마지막 집계는 종료판을 올리기 전에 본다. D1 자료는 운영판 계정에 그대로 남으므로(바인딩만 없음) 파기는 아래 D+1~D+30에 `wrangler d1 execute`로 한다.
- 되돌리기: `cd server && npx wrangler deploy`(운영판 다시 올리기 — D1을 지우지 않았다면 그대로 이어진다).

**앱 쪽 장치(이미 있음)**
- `index.html`의 `SERVER_END={notice:'',end:''}` — 한국 날짜 `'YYYY-MM-DD'`. `notice`(종료일 30일 전)부터 등록 가게 홈에 예고 배너("○월 ○일부터 암호화된 서버 기능(명단 받기·서버 백업)이 멈춰요" → [지금 백업하기]), `end` 날 0시부터 종료 상태(`serverState()==='ended'` — 서버 호출 0, 칩 "서버 기능이 끝났어요 — 장부는 이 기기에서 그대로 써요"). **종료 예고 때 이 한 줄만 바꿔 배포**하고, 담당자 웹의 같은 상수도 같은 값으로(정적 검사 `--v1` (h)). `APP_VERSION`·`CACHE_NAME`도 올려야 기기가 새 판을 받는다.
- 서버가 `410 {"error":"service_ended","ended_at":…}`을 주면 앱은 그 자리에서 종료 상태가 되고(`meta.serverEnded`), 잘못 나간 410이면 7일 뒤 다시 확인해 푼다([04](04-contracts.md) C19).
- **옛 판(beta.65 이하)은 이 장치가 없다** — 410을 받으면 "서버 백업이 안 됐어요"가 영원히 서고 실패 문구가 와이파이를 탓한다. 그래서 종료 D-60 전에 1.0 이상이 퍼져 있어야 한다(앱 화면은 네트워크 우선이라 온라인으로 한 번 연 기기는 새 판을 받는다 — 운영 대시보드의 가게별 마지막 서버 백업 시각으로 오래 안 연 가게를 본다).

**순서(초안 — 종료를 결정하면 다시 검토)**

| 시점 | 할 일 |
|---|---|
| D-60 이전 | 1.0 이상의 앱이 퍼져 있는지 확인. 도메인 여러 해 갱신 확인 |
| D-30 | 약관에 정한 대로 **30일 전에 알린다**: 앱 `SERVER_END.notice`·`end`를 넣어 배포(예고 배너), 담당자 웹 상수도 같은 값, 홈페이지·도움말 상단 공지, 접수 이메일을 넣은 가게에는 개별 안내. 문구: "○월 ○일부터 공공기관 명단 받기와 서버 백업이 멈춰요. 장부는 이 기기에 그대로 있어요. 지금 [지금 백업하기]로 백업 파일을 하나 남겨 두세요." |
| D-30~D-7 | 암호 건 백업 파일을 남기게 안내. 기기를 잃은 가게가 있으면 이때 [서버 백업에서 되찾기] |
| D-7 | 새 명단 접수 닫기(`/api/submit`·`/api/agency/request-otp`), 담당자 웹을 종료 안내 화면으로 교체("명단은 음식점에 엑셀(CSV) 파일로 직접 전해 주세요 — 음식점 앱의 [손님 등록] > [엑셀 명단(CSV) 불러오기]"). 이미 접수된 명단은 72시간 만료 규칙대로 소진 |
| D-day | 워커를 **종료판**으로 교체 — `ENDED_AT`을 채운 뒤 `cd server/ended && npx wrangler deploy -c wrangler.ended.toml`. 모든 `/api/*`에 CORS를 붙인 `410 {"error":"service_ended","ended_at":"YYYY-MM-DD"}`, `OPTIONS`는 204(PROTOCOL §10). 배포 뒤 `curl -si <서버>/api/registered?ids=__diag_alive`가 410·`Access-Control-Allow-Origin: *`인지 본다. **`/api/registered`에 `200 []`를 주지 말 것**(앱이 "등록 해제" 배너를 띄운다). 앱의 `SERVER_END.end`가 이날. 홈페이지 의견 폼 닫기 |
| D+1~D+30 | D1 자료 파기(명단 요약·백업·등록부·인증 기록·대시보드 스냅샷) — 방침에 적은 기한 안에. Resend 키 폐기, secret 삭제, 파기 기록을 운영자 문서에 |
| 이후 계속 | **도메인 `bapjangbu.com` 유지, `app.`에 마지막 앱 판 서빙(GitHub Pages 검증 TXT 유지), `contact@` 메일 라우팅 유지, Cloudflare 계정·`workers.dev` 이름 유지.** 종료판 워커는 무료 한도 안이면 그대로 둔다(지우면 옛 앱은 끊김으로 보인다 — 1.0 이상이면 `SERVER_END`로 이미 종료 상태라 무해) |

---

## 15. 서버 백업 저장 공간이 찼을 때 — 수동 회수 (2026-12)

> 🔴 **실제 가게의 서버 백업을 지우는 절차다. 지우기 전에 목록을 운영자에게 확인받는다**(가게 식별번호·상호·크기·남용으로 본 근거). 확인 전에는 아무것도 지우지 않는다.

**언제**: 운영 대시보드 '지금 볼 것'에 서버 백업 저장 공간 줄(전체 상한의 70% 이상)이 뜨거나, 사장님 앱이 `507 backup_storage_full`로 서버 백업에 실패할 때. 정상 가게들이 자라서 찬 것이면 지우지 말고 **유료 플랜으로 올린 뒤 `BACKUP_TOTAL_MAX_CHARS`를 올린다**([09](09-open-items.md) F0, §8). 아래는 **남용(선점·장난 업로드)으로 찬 경우**에만. 운영 화면의 [휴지통으로]는 공간을 바로 비우지 않는다(백업이 30일 남는다) — 그래서 터미널 절차가 필요하다.

```bash
cd server
# 0) 복원 지점을 먼저 적어 둔다(D1 Time Travel — 잘못 지웠을 때 이 시점으로 되돌린다)
npx wrangler d1 time-travel info prepaid-relay

# 1) 큰 백업을 찾는다
npx wrangler d1 execute prepaid-relay --remote --command \
  "SELECT restaurant_id, SUM(length(blob)) c FROM ledger_backup_seg GROUP BY restaurant_id ORDER BY c DESC LIMIT 5"
```
2. 그 가게가 남용인지 확인하고(등록 시각·실존 확인 여부·상호, 진짜 가게면 공개 전화로 본인 확인 — §12와 같은 기준) **목록을 운영자에게 확인받은 뒤**, 운영 화면에서 그 가게를 [휴지통으로](사유 '부당 선점' — 감사 기록이 남는다).
3. 그 가게의 조각·머리를 지운다(문 단위, 가게마다):
   ```bash
   npx wrangler d1 execute prepaid-relay --remote --command "DELETE FROM ledger_backup_seg WHERE restaurant_id='<관리번호>'"
   npx wrangler d1 execute prepaid-relay --remote --command "DELETE FROM ledger_backup WHERE restaurant_id='<관리번호>'"
   ```
4. 전체 합계 행을 실제 값으로 맞춘다(손으로 지운 것은 합계에 반영되지 않는다 — 안 하면 다음 일일 정리(KST 03:17)까지 507이 계속된다):
   ```bash
   npx wrangler d1 execute prepaid-relay --remote --command "INSERT INTO stats_counter (name,count) VALUES ('backup_chars_total', (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_seg) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive) + (SELECT COALESCE(SUM(length(blob)),0) FROM ledger_backup_archive_seg)) ON CONFLICT(name) DO UPDATE SET count=excluded.count"
   ```
   또는 다음 일일 정리를 기다린다(그 회차가 합계를 다시 계산한다).

**하지 말 것**: 휴지통에 넣지 않은 채 백업만 지우기(그 가게가 바로 다시 올린다), 지우기 전 확인 없이 1)의 상위 가게를 그대로 지우기(실측 가장 큰 가게가 정상 가게일 수 있다).

---

## 16. CSP 해시 맞추기 — 담당자 웹·운영 대시보드 (2026-12)

담당자 웹(`agency-web/_headers`의 `script-src`)과 운영 대시보드(`docs/admin.html`의 meta CSP `script-src`·`style-src`)는 **인라인 덩어리의 내용 해시**로만 스크립트(대시보드는 스타일도)를 허용한다([04](04-contracts.md) C25). 그 덩어리를 한 글자라도 고치면 해시가 바뀌고, 그대로 배포하면 화면이 통째로 멈춘다.

1. 고친 뒤 `node harness/check-static.mjs`를 돌린다. (i)·(j)가 실패하면 그 줄 아래 **"새 값(이것으로 바꿀 것)"**에 `'sha256-…'`가 찍힌다.
2. 그 값을 그대로 붙인다 — 담당자 웹은 `agency-web/_headers`의 `script-src` 뒤 해시 두 개(QR 라이브러리·본 화면 순, 바뀐 것만 바뀐다), 대시보드는 `docs/admin.html` 머리의 meta `script-src`·`style-src`.
3. 다시 `node harness/check-static.mjs`(전부 통과) → 담당자 웹은 `node harness/agency-terms.e2e.mjs`(T9 — 실제 CSP를 걸고 화면이 도는가), 대시보드는 `node harness/admin-dash.e2e.mjs`(CSP 위반 0).
4. 배포 뒤 확인: `curl -s https://agency.bapjangbu.com/ | shasum`과 리포 파일을 대조(Cloudflare가 HTML을 고치는 기능 — Rocket Loader·자동 삽입 스크립트 — 이 켜져 있으면 해시가 깨진다), 브라우저 콘솔에 CSP 위반이 없는지.

⚠️ 대시보드는 `git push` → CI의 `check-static`이 게이트라 낡은 해시로는 배포되지 않지만, **담당자 웹은 손으로 `wrangler pages deploy`** 하므로 게이트가 없다 — 담당자 웹 배포 직전에 반드시 1번을 돌린다. 담당자 웹 `style-src`는 `'unsafe-inline'`을 남겨 두었다(스타일 속성이 많아 큰 재작성 없이는 못 뺀다 — [09](09-open-items.md) K절).
