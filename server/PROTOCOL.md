# 다자간 연동 프로토콜 v1 (담당자 웹 ↔ 중계 서버 ↔ 음식점 앱)

> 본 문서는 세 컴포넌트가 공유하는 **암호 blob 포맷·batch_hash 규칙·REST 계약**의 단일 기준이다.
> 스펙 §1.2(불변식), §2.2(서버 스키마), §4.2(암호화)를 구현으로 고정한다.

## 0. 절대 불변식 (서버 코드가 반드시 지킴)
- 서버는 **평문 개인정보(직원명·금액 리스트·전화번호)를 저장·로깅하지 않는다.** 저장 대상은 암호문(`ciphertext`)뿐이며 서버는 복호화 키가 없다.
- 전화번호는 담당자 경로(웹·서버·blob)에 **존재하지 않는다.**
- 집계(`deposit_summary`)는 총액·인원수·해시만 보관한다(개인별 금액·이름 ❌).
- **기관 담당자 이메일도 평문으로 저장하지 않는다.** `agency_otp`·`agency_token`의 `email` 컬럼에는
  이메일의 **해시(64자 hex)** 만 들어가며(§4.4), `consent_log.agency_email_hash`도 같은 해시다.
  해시 방식은 `EMAIL_PEPPER`(wrangler secret)가 설정돼 있으면 **HMAC-SHA256(EMAIL_PEPPER, email)**,
  없으면 기존 **SHA-256(email)**이다(§4.4 — 전환기에는 구 SHA-256 키도 조회 폴백으로 인식).
  평문 이메일은 OTP 발송(Resend) 호출에만 일시적으로 쓰이고 저장·로깅되지 않는다.
  단, **도메인부만**(로컬파트 제외, 예 `gwangjin.go.kr`)은 `agency_token.email_domain`·
  `deposit_summary.agency_domain`에 평문으로 남는다 — 사람을 가리키는 부분이 없어 개인정보가
  아니며, 음식점 앱이 기관명 대조에 쓰도록 전달하기 위한 값이다(§4.11).
- **전화번호는 자유 입력 창구로도 들어오지 못한다.** `POST /api/feedback`은 `message`·`contact`에
  휴대전화번호 패턴(`01[0-9]-?\d{3,4}-?\d{4}`)이 있으면 저장하지 않고 `400 {error:'no_personal_info'}`
  로 거부한다(§8.3 — 불변식 "전화번호는 어떤 서버 경로에도 실리지 않는다"의 마지막 방어선).

## 1. 키
- 음식점 앱: `RSA-OAEP` 2048 / SHA-256 키페어. 공개키는 SPKI를 base64로 인코딩해 등록.
- 식별자 `restaurant_id`: LOCALDATA 관리번호(`mgtNo`) 또는 음식점이 설정에서 정한 값. 등록·blob·summary에서 동일하게 사용.

## 2. 암호 blob 포맷 (하이브리드: AES-GCM 본문 + RSA-OAEP 키 봉인)
명단이 RSA 직접 암호화 한계(~190B)를 넘으므로 하이브리드 고정.

평문(직원 명단):
```json
{ "v":1, "items":[ {"name":"홍길동","dept":"세무과","amount":90000}, ... ] }
```
items의 **선택 필드**(구버전 앱은 무시, batch_hash 계산에 불포함 — §3):
- `org` — 소속(공공기관명·회사명). 없으면 앱이 summary.institution으로 폴백.
- `payer` — **결제자·입금자명(선택, 2026-08)**. CSV '입금자명' 열. 사장님이 결제 내역과 명단을 대조하는 **보조값**.
  ⚠️ 2026-08 정정: 결제는 **음식점별로 각각** 이뤄지며 **카드결제가 다수**다(계좌이체도 있음).
  **카드결제 시 비어 있는 것이 정상**이며, 값이 없어도 어떤 검증에도 영향을 주지 않는다(필수 강제 금지).
  개인 이름(PII)이므로 **암호문 안에서만** 이동하고 summary(평문)에는 절대 싣지 않는다.
- `payMethod` — **결제구분(선택, 2026-08 / 제로페이 추가 2026-09)**. CSV '결제구분' 열,
  값 `카드`|`계좌이체`|`제로페이`(그 외 값은 담당자 웹이 경고만 하고 원문 전달).
  음식점 앱이 승인 확인 화면에서 **그 방식에 맞는 확인 안내**(카드=매출전표·POS 정산,
  계좌이체=통장 입금 내역, 제로페이=가맹점 앱 정산 내역 또는 통장 입금 내역)만 보여주는 데 쓴다.
  값이 없거나 앱이 모르는 값이면 앱은 모든 방식을 병기한다(구버전 앱 호환의 근거).
  batch_hash 계산에 불포함(§3) — 값이 있든 없든 해시가 달라지지 않는다.
- (2026-12, beta.64) 담당자 웹의 **현재 양식에서 '입금자명'·'결제구분' 열을 뺐다**(6열: 음식점명·소속기관·부서명·직원명·급량개수·선금금액).
  두 필드의 정의·blob 모양·batch_hash는 그대로다 — 예전 양식 파일로 올린 명단에서만 값이 오고, 앱은 값이 없으면 입금자명 줄을 보이지 않고 확인처는 모든 방식을 병기한다.
  → 그래서 **표준값 추가는 통신 계약 변경이 아니다**(서버 무변경, 기존 양식 파일·구버전 앱 그대로 동작).
암호화 절차:
1. `aesKey` = 무작위 AES-256-GCM 키
2. `iv` = 무작위 12바이트
3. `ct` = AES-GCM(aesKey, iv, UTF8(JSON(plaintext)))
4. `encKey` = RSA-OAEP(restaurant_public_key, raw(aesKey))

blob(서버로 전송·저장되는 ciphertext, base64 필드):
```json
{ "alg":"RSA-OAEP-2048+AES-256-GCM", "encKey":"<b64>", "iv":"<b64>", "ct":"<b64>" }
```
복호화(음식점 앱): `aesKey = RSA-OAEP^-1(priv, encKey)` → `plaintext = AES-GCM^-1(aesKey, iv, ct)`.

### 2.1 `ciphertext` 필드 화이트리스트 (2026-09)

서버는 blob을 열 수 없으므로 "무엇이 들어 있는지"를 검사할 수 없다. 대신 **필드 이름**을 고정해,
담당자 웹 버그나 조작된 클라이언트가 평문 필드(`phone`·`name` 등)를 끼워 넣어 저장시키는 경로를
구조적으로 막는다(§0 불변식의 마지막 방어선).

- 허용 키는 `alg`(선택, 문자열 ≤64자)·`encKey`·`iv`·`ct`(필수, 비어 있지 않은 문자열,
  `^[A-Za-z0-9+/=]+$`) **넷뿐**이다. 그 밖의 키가 하나라도 있으면
  `400 {error:'ciphertext 형식 오류(허용되지 않은 필드)'}`, 필수 키가 없거나 모양이 어긋나면
  `400 {error:'ciphertext 형식 오류(암호 blob 아님)'}`.
- 저장은 **허용 4키만 재조립한 JSON**으로 한다 — 통과한 요청에도 다른 필드가 남지 않는다.
- 명단 평문(`items`)의 선택 필드(`org`·`payer`·`payMethod`)는 **암호문 안**에 있으므로 이 검사와
  무관하다(서버는 존재조차 알지 못한다).

### 2.2 직접 전달(무보관 모드) 파일·QR 계약

담당자 웹이 서버를 거치지 않고 파일·QR로 전달할 때 만드는 JSON이다. **서버 코드와 무관**하지만
음식점 앱과 담당자 웹이 공유하는 계약이므로 여기에 적는다.

```json
{ "v":1, "type":"direct-transfer", "transfer_id":"<uuid v4>",
  "restaurant_id":"...", "restaurant_name":"정식김밥",
  "institution":"서울특별시 강남구", "department":"세무과", "year_month":"2026-07",
  "summary":{ "total_amount":2700000, "member_count":30, "batch_hash":"<hex>" },
  "ciphertext":{ …§2 blob… } }
```
- `transfer_id`(선택, 문자열 8~64자)는 **파일과 QR이 같은 값**을 쓴다(한 번 만든 JSON을 둘 다에 싣는다).
  음식점 앱은 처리한 `transfer_id`를 기기에 기록해 **같은 파일을 두 번 올리는 사고**(선금 이중 반영)를
  차단한다. 값이 없는 구버전 파일은 기존 경고 흐름(같은 명단 해시 경고)으로 처리한다.
- `transfer_id`는 batch_hash canonical과 무관하다(§3).

## 3. batch_hash (전송 변조 탐지, 스펙 §4.3)
담당자 웹이 평문 명단으로 계산, summary에 실어 보냄. 음식점 앱이 복호화 후 재계산해 대조.
```
canonical = items 정렬(name,dept,amount 오름차순)을 "name|dept|amount" 줄로 join("\n")
batch_hash = SHA-256(hex)
```
canonical에 들어가는 필드는 **`name`·`dept`·`amount` 셋뿐이며 고정이다.** items에 그 밖의 선택 필드
(예: 소속 표기 `org`)가 실려도 batch_hash 계산·대조에 **영향을 주지 않는다** — 선택 필드는 blob 안에서
음식점 앱까지 그대로 전달될 뿐이다(서버는 암호문을 열지 않으므로 존재조차 알지 못한다). 새 필드를
canonical에 끼워 넣으면 담당자 웹/음식점 앱 버전이 엇갈릴 때 정상 전송이 '변조'로 오탐된다.
같은 이유로 **summary(메타)에 필드가 추가돼도 batch_hash와는 무관하다** — 예: `agency_domain`
(§4.11)은 서버가 요약에 덧붙이는 값일 뿐 canonical에 들어가지 않는다.

## 4. REST 계약 (서버)
모든 응답 JSON. 오류는 `{error}` + 상태코드.

| 메서드·경로 | 요청 | 응답 | 비고 |
|---|---|---|---|
| `POST /api/register-key` | `{restaurant_id, restaurant_name, public_key, auth_token?, district?}` | `{ok:true}` / `{ok:true, reactivated:true}` / 400/401 / 409(`takeover_locked`·`takeover_conflict`·`state_conflict`) | 공개키 등록. **최초 등록은 공공데이터로 실존·상호를 대조**하고 어긋나면 `400 {error:'store_not_found'}`(§4.10). 최초 등록·동일 키 재등록은 인증 불요. 다른 키로 재등록 시 `auth_token` 필요(§4.1). 선택 필드 `district`(관할 지역, 공개 사업장 정보, ≤100자, 예 "서울특별시 광진구") 저장 — **저장값이 비어 있으면 무인증 갱신, 값이 있는데 다르면 소유 증명 필요**(§4.6). 해제(휴지통) 상태에서 같은 키면 **재활성**(`reactivated:true`), 다른 키면 선착순 신규 등록(§4.12). **beta.55**: `public_key`가 RSA-OAEP(2048~4096비트) SPKI로 열리지 않으면 `400 {error:'invalid_public_key'}`(모든 경로). 운영자가 휴지통에 넣은 가게를 7일 안에 **다른 키**로 등록하면 `409 {error:'takeover_locked', locked_until}`(같은 키 되돌리기는 잠금 없음, §4.12). **beta.60**: ① 최초 등록·다른 키 인수에서 상호가 비었으면 `400 {error:'store_name_required'}` ② 휴지통 가게의 **같은 키 되돌리기도 `auth_token` 필요**(없으면 구버전 앱 호환 경로 — 상호·관할을 바꾸지 않고 운영자 휴지통이 아닐 때만 받음, 그 밖은 `401 auth_required`). 상호를 바꾸면 실존 대조를 다시 한다(`400 store_not_found`, 확인되면 `verified=1`, 판정 불가면 **기존 `verified` 유지**) ③ 인수·되돌리기·키 교체는 **처음 읽은 상태가 그대로일 때만** — 아니면 `409 {error:'takeover_conflict'}`(인수) / `409 {error:'state_conflict'}`(되돌리기·키 교체) ④ 인수 때 옛 백업과 옛 공개키는 보관 칸으로(§4.14) ⑤ 키 교체·인수 때 그 가게의 미사용 챌린지가 지워진다(§4.1) **2026-12(§4.15)**: 식별번호가 관리번호 모양이 아니면 `400 invalid_restaurant_id`. **새로 등록·교체되는 열쇠**는 2048비트 이상·공개 지수 65537만(아니면 `400 invalid_public_key` — 같은 열쇠 재등록은 그대로). 새 가게 행을 만드는 등록은 하루(UTC) 100곳까지, 그보다 먼저 **한 IP당 하루 5곳**, 진단 id(`__diag_`)는 따로 하루 20곳(`429 {error:'register_daily_limit', max, scope:'ip'\|'all'}` — 재등록·되돌리기·인수는 세지 않음). 실존 대조는 관리번호 가운데 번호로 업종 조회서비스를 고른다(101·104·121, §4.10) |
| `POST /api/challenge` | `{restaurant_id}` | `{challenge_ct}` / 404 | 소유 증명 챌린지 발급(§4.1). **beta.55**: 미만료 챌린지가 상한(5)이면 가장 오래된 것을 지우고 발급한다(예전 `429 too_many_challenges`는 더 나오지 않음). **beta.60**: 챌린지는 발급 당시의 공개키에 묶인다 — 소비할 때 키가 바뀌었으면 `401`(§4.1) **2026-12**: 모양이 틀린 식별번호는 없는 가게와 같은 `404` |
| `POST /api/deregister` | `{restaurant_id, auth_token}` | `{ok:true, backup_kept_until}` / 401 | 음식점 주인 등록 해제(명단 받기 중단). **즉시 삭제가 아니라 30일 휴지통**(§4.12) — 담당자에게는 곧바로 '없는 가게'가 되지만 공개키 행·원장 백업은 30일 보관되고 그 안에 같은 키로 재등록하면 되살아난다. `backup_kept_until`은 삭제 예정 시각(epoch ms). 인증 필요 |
| `POST /api/contact` | `{restaurant_id, auth_token, kakao_link, email}` | `{ok:true}` / 400/401/404 | 업무용 연락처 등록·수정·삭제(§4.5). 인증 필요 **2026-12**: 모양이 틀린 식별번호 `400 invalid_restaurant_id` |
| `GET /api/public-key?restaurant_id=` | — | `{restaurant_id, public_key, contact:{kakao_link,email}}` / 404 | 담당자 웹이 암호화 전 조회. **해제(휴지통) 상태는 404**(§4.12 — 해제한 가게로는 보낼 수 없어야 한다). `contact`는 미등록 시 각 필드 `null`. IP당 분당 20회로 별도 레이트리밋(§6.3) **2026-12**: 모양이 틀린 식별번호는 없는 가게와 같은 `404` |
| `GET /api/registered?ids=a,b,c` | — | `[활성 등록 id…]` / 400 | 담당자 웹: '명단 받기 가능' 표시용. **한 번에 100개까지**(초과 시 `400 {error:'too_many_ids', max:100}` — 청킹은 클라이언트 몫) **2026-12**: 모양이 틀린 id는 등록 안 됨과 같다(결과에 없음) |
| `GET /api/registered-list?sido=&sigungu=` | — | `{restaurants:[{restaurant_id,restaurant_name,district,registered_at,verified}]}` / 400 | 시도(+선택 시군구)의 등록 음식점 목록(§4.6). `sido` 필수(없으면 `400 {error:'sido_required'}`). **매칭은 정규화 후 정확 일치**(`district == "{sido} {sigungu}"` — 부분 일치 금지, §4.6). 공개 정보만(연락처 미포함), 레거시(district 없음) 제외, 이름 가나다 정렬. `registered_at`(등록 시각)·`verified`(0\|1, §4.10)는 담당자 웹의 "신규 등록"·"실존 확인" 배지용(개인정보 아님). IP당 분당 20회 별도 레이트리밋(§6.3) |
| `GET /api/restaurants?region=&q=&zip=&wait=` | — | `[{restaurant_id,name,address,status,category,region_code,tel,zip}]` | data.go.kr 프록시(키 은닉). `region`(개방자치단체코드)·`q`(상호)·`zip`(도로명 우편번호 5자리) 중 **하나 이상 필수**, 폐업 제외. `zip`이 오면 우편번호로 후보를 받아(최대 3페이지=300건) **상호는 서버가 부분일치로 거른다** — §7.4의 상대 서비스 회귀 우회 경로. `zip`이 5자리가 아니면 `400`. (음식점 앱 beta.60+는 화면에 우편번호 칸이 없고, 동네 순회가 내부에서 `zip`을 보낸다 — §7.4.) **대기 한도(beta.56)**: 공공데이터를 검색 한 번 전체에 15초(`PUBLIC_API_TIMEOUT_MS`)까지만 기다리고, 넘으면 `503 {error:"public_api_timeout"}` — 앱은 "가게 목록을 불러오지 못했어요 · 와이파이 확인 · 직접 입력"으로 안내한다(그 밖의 공공 API 오류는 `500 internal` 그대로). **긴 한도(beta.57)**: `wait=long`을 붙이면 25초(`PUBLIC_API_TIMEOUT_LONG_MS`)까지 기다린다 — 자체 제한이 30초인 음식점 앱 beta.57+의 가게 찾기만 보낸다. `wait`가 없으면 15초 그대로(옛 앱 20초 제한·담당자 웹·직원 앱), 가게 등록의 실존 대조도 15초 그대로다. |
| `POST /api/submit` | `{summary, blob, consent}` (아래) + 헤더 `X-Agency-Token`(운영 시 필수) | 신규 `{summary_id}` / 재제출 `{summary_id, deduped:true, status, repaired?}` / 400/401/404/429 | 부서·음식점 단위 1건(§4.3). **beta.55**: 받는 가게가 활성 등록이 아니면(미등록·휴지통 모두) `404 {error:'not_registered'}`, 그 가게의 미수령(PENDING·72시간 이내) 신청이 이미 30건이면 `429 {error:'too_many_pending', max:30}` — 둘 다 이미 접수된 접수번호의 재시도(deduped)에는 적용하지 않는다(§4.7). 멱등 판정 키는 **접수번호**(`summary.submission_id`)이며 없으면 `batch_hash`+연월(§4.7). summary·blob·consent는 **한 트랜잭션**으로 저장된다(부분 저장 없음). `blob.ciphertext`는 **허용 4키 화이트리스트**(§2.1). 서버가 **토큰에서 읽은 인증 이메일 도메인**을 `deposit_summary.agency_domain`에 함께 기록한다(§4.11 — body로 온 값은 무시) **2026-12(§4.15)**: 받는 가게 식별번호(`summary.restaurant_id`·`blob.restaurant_id`)가 관리번호 모양이 아니면 `400 invalid_restaurant_id`. 이름 칸(`institution`·`department`·`restaurant_name`, `consent`의 `institution`·`department`)에 전화번호·이메일 꼴(NFKC 정규화 뒤 검사)이 있으면 `400 {error:'pii_in_field'}`. 미수령 상한(보완 V1): **(가게, 보낸 사람)당 10건**(`scope:'sender'`), **(가게, 조직 도메인)당 30건**(`scope:'domain'` — 하위 도메인은 한 조직, 토큰 없는 제출은 '도메인 없음' 한 묶음), **가게 전체 60건**(`scope:'store'`) — 모두 `429 {error:'too_many_pending', max, scope}`. 가게 이름 칸은 그 가게의 등록 상호와 같으면 연락처 필터를 건너뛴다. 토큰 하나의 하루(UTC) 새 제출 200건(`429 {error:'submit_daily_limit', max, retry_after_s}` — 멱등 재전송은 세지 않음) |
| `GET /api/inbox?restaurant_id=&auth_token=` (또는 헤더 `X-Auth-Token`) | — | `[{summary_id, summary, ciphertext, status}]` / 401 | 음식점 앱 폴링(PENDING만, `encrypted_blob` JOIN — 암호문 없는 건은 제외). **소유 증명 필수**(§4.1의 1회용 `auth_token`, 없거나 무효면 `401 {error:'auth_required'}`). `summary`에 **`batch_hash`는 실리지 않는다**(§4.9). `summary.agency_domain`(인증 이메일 도메인, 미인증·구버전이면 `null`)이 실린다(§4.11). **beta.55**: 한 번에 **최대 50건**, 오래된 것부터(순서는 예전과 같음) **2026-12**: 모양이 틀린 식별번호는 `401 auth_required`(없는 가게와 같음) |
| `GET /api/inbox-count?restaurant_id=` | — | `{"count":2}` / 400 | 알림 배지·경량 폴링용 **개수만**. `/api/inbox`와 동일 필터(PENDING + 72시간 이내 + `encrypted_blob` JOIN)를 COUNT로만 수행하고 요약 메타·암호문은 반환하지 않는다. `restaurant_id` 누락 시 `400 {error:'restaurant_id 필요'}`. **인증 없음** — 같은 id로 `/api/inbox`를 호출하면 이미 알 수 있는 값의 부분집합이라 새로 노출되는 정보가 0(남용 방어는 전역 레이트리밋 분당 60, §6.3) **2026-12(1.0 §12-5 (d))**: 응답에 **`registered: true\|false`**(그 가게가 지금 활성 등록인가 — 휴지통·없는 가게·모양이 틀린 id는 `false`)를 더한다. `count`는 그대로. 옛 앱은 모르는 필드라 무시한다. 인증 없음은 그대로(1.0 정식판 뒤 재검토) |
| `POST /api/approve` | `{summary_id, status:"APPROVED"\|"REJECTED", restaurant_id, auth_token}` | `{ok:true}` / 401/403/404/409 | 승인/거절. 상태 전이 성공 시 암호문(`encrypted_blob`) 즉시 파기(§6). 인증 필요. **beta.60**: 전이와 삭제가 **한 트랜잭션** — 삭제가 실패하면 전이도 취소돼 재시도가 200이 된다. 이미 처리된 건의 재시도(`409 already_processed`)도 남아 있던 암호문을 지운다 |
| `POST /api/ledger-backup` | `{restaurant_id, auth_token, blob, blob_hash, gen?, seg_count?}` | `{ok:true}` / 400/401/409 | 암호화 원장 클라우드 백업 upsert(§4.2). 인증 필요. **beta.55** 선택 필드 `gen`(조각 백업의 머리, §4.13): 오면 형식 검사(틀리면 `400 {error:'invalid_gen'}`) 후 머리 저장과 **같은 배치로** 다른 세대 조각을 지운다 — **beta.60**부터는 **15분 넘게 아무도 쓰지 않은 세대만**(동시 백업 보호, §4.13). 없으면 조각을 건드리지 않는다(v1 앱 그대로). **beta.60** 선택 필드 `seg_count`(정수 1~1000, `gen`과 함께만): 그 세대의 조각 0..seg_count-1이 모두 있을 때만 머리를 쓰고, 아니면 `409 {error:'segments_missing'}`(머리·조각 무변경). 형식이 틀리면 `400 {error:'invalid_seg_count'}`. 진단용 id(`__diag_`)는 머리 2만 자까지(`400 backup_quota_exceeded`). **해제(휴지통) 상태에서는 `409 {error:'deregistered'}`** — 30일 뒤 지워질 자리에 새 백업을 받아 "백업해 뒀다"는 잘못된 안심을 주지 않는다(되찾기는 그대로 가능) **2026-12(§4.15)**: 모양이 틀린 식별번호 `400 invalid_restaurant_id`. 가게당 글자 수 상한에 **머리도 포함**(조각 합계 + 머리 — 이 머리가 함께 지울 옛 세대는 빼고 센다), 넘으면 `400 backup_quota_exceeded`. 서버 전체 백업 합계가 상한(`BACKUP_TOTAL_MAX_CHARS`, 기본 3억 자)을 넘기는 **늘어나는** 쓰기는 `507 {error:'backup_storage_full'}`(같은 크기 이하 덮어쓰기·삭제는 그대로) |
| `POST /api/ledger-backup/get` | `{restaurant_id, auth_token}` | `{blob, blob_hash, updated_at}` / 404 | 백업 조회. 인증 필요. 다른 열쇠 인수 **전**에 쓰인 백업은 404(§4.12, beta.55) |
| `POST /api/ledger-backup/delete` | `{restaurant_id, auth_token}` | `{ok:true}` / 401/404 | 백업 삭제(예: 기기를 되찾아 클라우드 백업이 더 이상 필요 없을 때). 인증 필요. **beta.55**: 머리와 함께 조각(§4.13)도 지운다. 지울 것이 하나도 없으면 404 |
| `POST /api/ledger-backup/seg` | `{restaurant_id, auth_token, gen, seg_no, blob, blob_hash?}` | `{ok:true, updated_at}` / 400/401/409 | **beta.55** 조각 1개 upsert(§4.13). 휴지통이면 `409 deregistered`, 가게당 1,000행 초과면 `400 too_many_segments`(24시간 지난 고아 세대는 먼저 비움, `reason` 동봉). **beta.60** 할당량: 실존 미확인(`verified=0`) 가게 250행·글자 합계 1,200만 자, 진단용 id 2행·2만 자 — 행 초과는 `too_many_segments`(`max`=그 가게의 행 한도), 글자 초과는 `400 {error:'backup_quota_exceeded', max_chars}` **2026-12(§4.15)**: 실존 확인 가게에도 글자 수 상한(`BACKUP_STORE_MAX_CHARS`, 기본 6,000만 자 — 조각 합계 + 머리), 넘으면 `400 backup_quota_exceeded`. 전체 상한을 넘기는 늘어나는 쓰기는 `507 backup_storage_full`. 모양이 틀린 식별번호 `400 invalid_restaurant_id` |
| `POST /api/ledger-backup/seg/get` | `{restaurant_id, auth_token, gen, seg_nos:[…≤5]}` | `{segments:[{seg_no, blob, blob_hash, updated_at}]}` / 400/401 | **beta.55** 조각 받기(없는 번호는 빠짐). 휴지통 상태에서도 된다 |
| `POST /api/ledger-backup/seg/list` | `{restaurant_id, auth_token}` | `{segments:[{gen, seg_no, blob_hash, updated_at, size}]}` / 401 | **beta.55** 조각 목록(본문 없음, `size`=blob 글자 수) |
| `POST /api/ledger-archive/challenge` | `{restaurant_id, public_key}` | `{challenge_ct, archived_at, keep_until, has_head}` / 400/404/429 | **beta.60** 인수된 가게의 옛 백업 보관 칸 — **옛 열쇠 소유자 전용 읽기 챌린지**(§4.14). 옛 공개키로 봉인. 보관 칸이 없거나 30일이 지났으면 `404 not_found` |
| `POST /api/ledger-archive/get` | `{restaurant_id, public_key, auth_token}` | `{blob, blob_hash, updated_at}` / 400/401/404 | **beta.60** 보관 칸의 옛 머리(§4.14, `/api/ledger-backup/get`과 같은 모양). 토큰은 보관 칸 전용 1회용 |
| `POST /api/ledger-archive/seg/get` | `{restaurant_id, public_key, auth_token, gen, seg_nos:[…≤5]}` | `{segments:[{seg_no, blob, blob_hash, updated_at}]}` / 400/401/404 | **beta.60** 보관 칸의 옛 조각(§4.14, `/seg/get`과 같은 규칙) |
| `POST /api/ledger-archive/seg/list` | `{restaurant_id, public_key, auth_token}` | `{segments:[{gen, seg_no, blob_hash, updated_at, size}]}` / 401/404 | **beta.60** 보관 칸의 옛 조각 목록(§4.14) |
| `POST /api/agency/request-otp` | `{email}` | `{ok:true, dev_otp?, sent?}` / 400/429/500 | 기관 이메일 OTP 발급(§4.4). **beta.55**: OTP 전용 한도에 걸린 `429 {error:'rate_limited'}`에 `scope`(`'ip'`=IP당 시간당 5회, `'email'`=같은 이메일 60초)와 `retry_after_s`(다시 될 때까지 남은 초)가 함께 실린다. **beta.60**: 일일 예산은 발송 **전** 원자 예약 — 예산 저장소 오류면 보내지 않고 `500 {error:'email_send_failed'}`(§4.4) **2026-12**: 해시(간격·예산·토큰 기록)는 **소문자로 맞춘 주소**로 만든다(발송은 적은 그대로). 같은 주소로 하루(UTC) 5통까지 — 넘으면 `429 {error:'rate_limited', scope:'email', retry_after_s}`(다음 날까지 남은 초, 실제 발송하는 prod에서만 셈). `AUTH_MODE="dev"`는 요청 주소가 localhost·127.0.0.1·::1일 때만 dev(아니면 prod처럼 — 인증번호를 응답에 싣지 않음) |
| `POST /api/agency/verify-otp` | `{email, otp}` | `{token}` / 401/429 | OTP 검증 → 기관 토큰 발급. **beta.61**: 토큰 수명은 **인증한 때부터 90일 고정**(`AGENCY_TOKEN_TTL_MS`, 예전 24시간 — 쓸 때마다 늘지 않는다, §4.4). 시도 5회 초과 `429 {error:'too_many_attempts'}` — **beta.55**부터 시도 횟수는 비교 **전에** 원자적으로 센다(병렬 대입 차단, §4.4) **2026-12**: 주소는 소문자로 맞춰 대조(배포 직전에 대소문자 그대로 저장된 10분짜리 행도 찾는다). 토큰 행의 이메일 해시는 소문자 기준 — **이미 발급된 토큰은 토큰 해시로 찾으므로 그대로 통한다** |
| `POST /api/agency/keycheck` | 헤더 `X-Agency-Token` + `{institution, department, restaurant_id, fingerprint}` | `{ok:true, fingerprint}` / 400/401/404/409 | 열쇠 지문 확인 기록(§4.8). 서버가 현재 공개키로 지문을 재계산해 **일치할 때만** 저장(upsert). 불일치 시 `409 {error:'fingerprint_mismatch', current}`. **beta.55**: 이미 **다른 지문으로 확인한 기록**이 있으면 `confirm_change:true`일 때만 덮어쓰고, 아니면 `409 {error:'fingerprint_changed', current, had_previous:true}`. **beta.60**: 기록은 **인증 도메인별로 따로** 저장된다 — 다른 도메인이 같은 기관·부서명을 적어도 남의 기록을 덮어쓰지 못하고, `fingerprint_changed` 비교도 같은 도메인의 기록과만 한다(§4.8) **2026-12(§4.8 사람 단위)**: 기록은 **확인한 사람**(토큰 행의 이메일 해시) 한 줄씩 — 쓰기는 언제나 자기 줄만(`confirm_change`도 자기 줄만). 응답에 `key_hash`(SPKI SHA-256 hex 64자)·`confirmed_at`·`mine:true`를 더한다. `fingerprint_changed` 판정은 내 기록(없으면 같은 도메인의 가장 최근 남의 기록)과 — 열쇠 전체 해시가 다르거나(없으면 지문) **그 가게 `registered_at`이 확인 시각보다 뒤**면 바뀐 것. 모양이 틀린 식별번호 `400 invalid_restaurant_id`, 기관·부서 칸에 연락처 꼴이면 `400 pii_in_field` |
| `GET /api/agency/keychecks?institution=&department=` | 헤더 `X-Agency-Token` | `{keychecks:[{restaurant_id, fingerprint, checked_at}]}` / 400/401 | 그 **부서가** 확인해 둔 음식점 목록(§4.8). **토큰이 인증한 도메인의 기록만** 반환한다(기관·부서명은 자칭 값이므로 — §4.8 도메인 결속). 다른 정보(인원·금액 등)는 절대 싣지 않는다 **2026-12(§4.8)**: 항목에 `mine`(내가 확인했나)·`key_hash`(확인한 열쇠 전체 해시, 예전 표의 기록은 `null`)·`confirmed_at`(=`checked_at`)·`registered_at`(그 가게 열쇠가 등록·교체된 시각, 활성 아니면 `null`)을 더한다. 가게마다 한 줄 — 내 기록이 있으면 그것, 없으면 같은 도메인의 가장 최근 남의 기록(`mine:false`) |
| `POST /api/agency/logout` | 헤더 `X-Agency-Token`(본문 없음) | 언제나 `200 {ok:true}` | **beta.61** 담당자 로그아웃(§4.4). 그 토큰 행 하나만 지운다. 머리가 없거나·모르는 토큰·이미 만료/로그아웃한 토큰이어도 `200 {ok:true}`(멱등 — 토큰 존재 여부를 알려 주지 않는다). 같은 이메일로 다른 PC에서 받은 토큰은 그대로 |
| `GET /api/admin/stats` | 헤더 `X-Admin-Token` | `{restaurants, institutions_total, …, feedback[]}` / 401/503/429 | 비식별 집계 통계(관리자 전용, §8) |
| `GET /api/admin/registry` | 헤더 `X-Admin-Token` | `{restaurants:[{restaurant_id, restaurant_name, district, registered_at, deregistered_at, purge_after, verified, has_contact, has_backup, pending, is_diag}], grace_ms}` / 401/503/429 | 등록 가게 목록(관리자 전용, §8.4). 공개 정보만 — 연락처·백업은 **있음/없음(boolean)만**, 공개키 미포함. 휴지통·진단(`__diag_`) 행도 포함하되 표시 |
| `POST /api/admin/deregister` | 헤더 `X-Admin-Token` + `{restaurant_id, confirm_id, reason_code, memo?}` | `{ok:true, restaurant_id, deregistered_at, purge_after}` / 이미 휴지통 `{ok:true, already_deregistered:true, deregistered_at, purge_after}` / 400/401/404/429/503 | 운영자 **30일 휴지통** 처리(§8.4). 효과는 `/api/deregister`와 동일. `confirm_id`는 `restaurant_id`와 정확히 같아야 함. 감사 기록 `admin_action_log` **2026-12**: 모양이 틀린 식별번호는 그 행이 있을 때만 받는다(없으면 `400 invalid_restaurant_id` — 규칙 이전에 생긴 행을 휴지통에 넣을 수 있게) |
| `GET /api/admin/actions?limit=` | 헤더 `X-Admin-Token` | `{actions:[{action, restaurant_id, reason_code, memo, created_at}]}` / 401/503/429 | 운영자 조치 기록 최신순(기본 50, 최대 200, §8.4) |
| `GET /api/admin/dashboard` | 헤더 `X-Admin-Token` | `{snapshot, history[], store_series, weekly_due_at, server_time, refreshed}` / 401/503(`admin_not_configured`·`dashboard_not_ready`)/429 | **2026-11-29** 운영자 대시보드(§8.5). 가장 최근 비식별 집계 스냅샷 + weekly 추이(최대 52) + 가게별 시계열(최근 weekly 26 + manual 꼬리, 백업 시각·크기와 명단 건수만). 스냅샷이 하나도 없으면 그 자리에서 `manual` 하나를 만들어 준다 |
| `POST /api/admin/dashboard/refresh` | 헤더 `X-Admin-Token`(본문 없음) | GET과 같은 모양 / 401/503/429 | **2026-11-29** [지금 갱신] — 새 `manual` 스냅샷(예전 manual은 지움). 30초 안의 재호출은 새로 만들지 않고 방금 것(`refreshed:false`)(§8.5) |
| `POST /api/feedback` | `{role, message, contact?}` | `{ok:true}` / 400/429 | 피드백 수신(§8.3). **beta.60**: 유선전화·공백/점 구분 전화·국가번호 표기·이메일 주소도 `400 no_personal_info` **2026-12**: 연락처 검사는 NFKC 정규화 뒤(전각 숫자 등), 밑줄 구분 전화번호도. 하루(UTC) 전체 200건(`429 {error:'rate_limited', scope:'daily', retry_after_s}`) |

**모든 `POST` 본문(2026-12)**: 깨진 JSON이거나 JSON 객체가 아니면(`null`·배열·문자열·숫자) `400 {"error":"invalid_json"}`(예전 `500 internal`). 서버 로그에 본문을 남기지 않는다.

`POST /api/submit` 본문:
```json
{
  "summary": { "institution":"서울특별시 강남구", "department":"세무과",
    "restaurant_id":"...", "restaurant_name":"정식김밥", "year_month":"2026-07",
    "total_amount":2700000, "member_count":30, "batch_hash":"<hex>",
    "submission_id":"3f2b1c8e-…" },
  "blob":   { "restaurant_id":"...", "ciphertext": { ...§2 blob... } },
  "consent":{ "institution":"서울특별시 강남구", "department":"세무과", "year_month":"2026-07" }
}
```
`summary`에 `agency_domain`을 넣어 보내도 **서버는 무시한다** — 이 값은 서버가 `X-Agency-Token`에서만
읽어 기록하는 필드다(§4.11).

`GET /api/inbox` 응답의 `summary`:
```json
{ "institution":"서울특별시 강남구", "department":"세무과", "restaurant_id":"...",
  "restaurant_name":"정식김밥", "year_month":"2026-07",
  "total_amount":2700000, "member_count":30, "agency_domain":"gangnam.go.kr",
  "created_at":1785900000000 }
```
`batch_hash`는 없고(§4.9), `agency_domain`은 미인증·구버전 제출이면 `null`이다(§4.11).
`created_at`은 **명단 전송 시각(epoch ms)** — 음식점 앱이 승인 확인 화면에 표시해, 사장님이
그 날짜 근처의 **결제 내역(카드 매출전표·통장 입금)**을 찾아 대조할 수 있게 한다(2026-08 추가).
개인정보가 아니며 구버전 앱은 무시한다.

### 4.1 소유 증명 인증 (챌린지-응답)

승인/거절, 등록 해제, 다른 키로의 재등록, 원장 백업 업/다운로드는 "그 음식점 개인키를 실제로
갖고 있다"는 증명(`auth_token`)을 요구한다. 흐름:

1. 클라이언트가 `POST /api/challenge {restaurant_id}` 호출.
2. 서버: 등록된 공개키가 있으면 32바이트 무작위 토큰을 생성해 `token_b64=base64(토큰)`으로 만들고,
   `SHA-256(token_b64)`만 D1(`auth_challenge`)에 5분 TTL로 저장(평문 토큰은 저장하지 않음).
   응답으로 `challenge_ct = base64(RSA-OAEP-2048/SHA-256(UTF8(token_b64), 등록된 공개키))`를 반환.
   (RSA-OAEP-2048 평문 상한 190바이트 — `token_b64`는 44자이므로 직접 봉인 가능, 하이브리드 불필요.)
   **토큰 모양은 계약이다(2026-12)**: 32바이트 난수의 표준 base64 — 44자, 끝 `=` 하나(`/^[A-Za-z0-9+/]{43}=$/`). 1.0 이상 앱은 푼 값이 이 모양일 때만
   서버에 돌려보내므로, **이 모양을 바꾸면 1.0 이상 앱의 승인·백업·해제가 막힌다.** 보관 칸 챌린지(§4.14)도 같은 모양이다.
3. 클라이언트가 자신의 개인키로 `challenge_ct`를 복호화해 `token_b64` 문자열을 얻고, 이를 그대로
   보호 엔드포인트의 `auth_token` 필드에 실어 보낸다.
4. 서버는 `SHA-256(auth_token)`이 해당 `restaurant_id`의 미만료 챌린지와 일치하면 그 챌린지 행을
   즉시 삭제(1회용)하고 요청을 진행한다. 불일치·만료·미제공 시 `401 {error:'auth_required'}`.

**챌린지 슬롯(beta.55)**: `restaurant_id`당 미만료 챌린지는 최대 5개다. `/api/challenge`는 무인증이므로
예전처럼 5개가 차면 거절(429)하면 **남이 5번만 불러 두어도 진짜 사장님의 승인·백업·해제가 5분간 막혔다**.
이제 차 있으면 **가장 오래된 것을 지우고** 새로 발급한다(행 수 상한은 그대로 5). 남는 위험은 공격자가
사장님의 '발급~소비' 사이(수백 ms)에 5건을 더 발급해 그 1건을 밀어내는 것뿐이며, IP당 분당 20회 한도가
그 속도를 늦추고 앱은 401이면 챌린지를 다시 받아 재시도한다.

**챌린지는 발급 당시 공개키에 묶인다(beta.60, S-6)**: `auth_challenge.pk`에 발급 시점의 공개키를 적고, 소비할 때
그 가게의 **현재** 공개키와 같아야 통과한다(마이그레이션 전에 발급된 `pk` NULL 행은 5분 안에 사라지므로 허용).
그리고 다른 키로의 교체(소유 증명 재등록)·다른 열쇠 인수는 **같은 트랜잭션에서 그 가게의 미사용 챌린지를 지운다**.
예전에는 옛 키 소유자가 토큰을 미리 여러 개 받아 두면 키가 바뀐 뒤에도 최대 5분 동안 새 주인의 가게를 해제·백업 삭제할
수 있었다. 앱 동작은 바뀌지 않는다(토큰은 원래 받자마자 한 번 쓴다).

**앱의 등록 요청(beta.60, 클라이언트 쪽 사실)**: 음식점 앱(`relayRegister`)은 기기에 가게 열쇠(`meta.pubKey`)가 있으면
`register-key`를 보내기 전에 **항상** 이 챌린지로 `auth_token`을 먼저 얻어 싣는다(예전에는 등록에 성공한 적이 있는 기기만).
토큰을 얻지 못하면(처음 등록이라 404, 다른 열쇠로 등록된 가게, 끊김) 토큰 없이 보내고 결과는 서버 답에 맡긴다. 같은 열쇠의
해제 가게 되돌리기(§4.12 S-8)가 토큰을 요구하므로, 이 동작이 그 경로의 정상 길이다.

`POST /api/approve`는 body에 `restaurant_id`도 함께 받아 summary의 `restaurant_id`와 일치하는지
검증한다(불일치 시 `403 {error:'restaurant_mismatch'}`) — 다른 음식점의 챌린지로 엉뚱한 summary를
승인하는 것을 막기 위함.

### 4.2 암호화 원장 클라우드 백업

음식점 기기가 유실되어도 복구할 수 있도록, 클라이언트가 **자기 공개키로 하이브리드 암호화한**
원장 blob(base64, 최대 1MB)을 서버에 보관할 수 있다. 서버는 이 blob을 복호화할 수 없다
(zero-knowledge 불변식 유지 — §0). `restaurant_id`당 최신본 1행만 유지(upsert).
`POST /api/ledger-backup/delete`로 직접 지울 수 있다(인증 필요, 없으면 404).

**등록 해제와의 관계(2026-09 변경, §4.12)**: 예전에는 `POST /api/deregister` 시점에 공개키와 함께
백업을 **즉시** 삭제했다. 그러면 기기를 잃은 사장님이 "일단 명단 받기를 중단해 두자"는 선택 하나로
**되찾을 수 있었던 백업까지** 잃는다(공개키가 없으면 소유 증명을 발급받을 수 없어 복구 경로 자체가
닫힌다). 그래서 해제는 **30일 휴지통**으로 바뀌었다 — 해제 후에도 30일 동안 `POST /api/challenge`와
`POST /api/ledger-backup/get`이 그대로 동작하고, 30일이 지나면 TTL cron이 백업과 공개키 행을 함께
삭제한다. 해제 상태에서 **새 백업 저장**(`POST /api/ledger-backup`)만 `409 {error:'deregistered'}`로
막는다. 다른 키가 그 가게를 선착순으로 인수하면(§4.12) 옛 백업은 **그 시점에 지우지 않고**(beta.55 —
예전에는 지웠다) 새 주인에게서 숨긴 채 30일 보관했다가 cron이 지운다. 새 주인이 새 백업을 올리면 그 자리에서 대체된다.
**beta.60부터** 인수 순간 옛 백업은 **보관 칸**(§4.14)으로 옮겨져 새 주인의 업로드가 지우지 못하고, 옛 주인의 해제 시각부터 30일
동안 옛 열쇠로 읽기만 할 수 있다.

**백업에 들어가지 않는 것(앱 쪽 사실)**: 음식점 앱이 서버로 올리는 백업(v1 blob·v2 머리·조각 모두)에서는
**직원 전화번호·문자 동의**(beta.55), **가게 전화번호 `meta.shopTel`**(beta.60, `stripPhonesForCloud` — 불변식 4)을 뺀다.
서버 백업으로 되찾을 때 빠진 값은 같은 기기면 기기 값을 그대로 두고, 새 기기면 비어 있다(사장님이 가게 전화만 다시 적는다).
내 보관 백업 파일과 기기 장부에는 그대로 있다.
**서명 그림**은 beta.55~61에서는 서버 백업에서 뺐고(확인값 `signatureHash`만 남김), **beta.62부터 v2 조각 백업에 한해** 별도의
**서명 조각**(같은 세대의 `seg_no` 500~999, 가게 공개키로 하이브리드 암호화 — §4.13 "서명 조각")으로 함께 올린다. 장부 조각의 거래(`segTx`)에는
여전히 서명 그림이 없다. 조각 API가 없는 예전 서버로 가는 v1 한 덩어리 업로드(폴백)는 지금도 서명 그림을 뺀다.

장부가 1MB에 들어가지 않는 가게는 **조각 백업**(§4.13)을 쓴다 — 이 절의 머리(`ledger_backup`)가 조각 목록을
가리키는 구조이며, v1 단일 blob 백업은 그대로 계속 동작한다.

### 4.3 `/api/submit`과 기관 인증

`env.REQUIRE_AGENCY_AUTH==='1'`이면 `X-Agency-Token` 헤더가 유효한 기관 토큰이어야 하며,
없거나 무효하면 `401 {error:'agency_auth_required'}`. 비활성(`'0'`)이면 토큰 없이도
제출을 허용한다. 어느 쪽이든 유효한 토큰이 있으면 검증 후 `consent_log.agency_email_hash`에
**이메일의 SHA-256 해시만** 기록한다(평문 이메일은 절대 저장하지 않음). `agency_token`에 이미
해시가 저장돼 있으므로 재해싱하지 않고 그대로 옮겨 적으며, 값이 64자 hex가 아니면(구버전이
평문으로 남긴 행 — 2026-07 해시 저장 전환 전 발급분으로 이미 소멸) 그 자리에서 해싱해 기록한다(평문 유입 차단).

**운영 상태(2026-07~)**: `REQUIRE_AGENCY_AUTH="1"`(필수). OTP 이메일 인증(Resend,
`AUTH_MODE="prod"`)이 라이브에서 `.go.kr` 실주소로 발송·검증까지 정상 확인되어 기관
제출 인증을 필수화했다. 담당자 웹은 `/api/agency/verify-otp`로 받은 토큰을 자동으로
`X-Agency-Token`에 첨부하므로 정상 사용자 흐름은 영향이 없고, 인증 없는 제출만 차단된다.
직접전달 모드는 서버를 경유하지 않으므로 이 게이트와 무관하다.

### 4.4 기관 OTP 인증

- `POST /api/agency/request-otp {email}`: 이메일 **형식 검증**(`^[^\s@]+@[^\s@]+\.[^\s@]+$`,
  200자 이하 — 실패 시 `400 {error:'invalid_email'}`) 후 **허용 도메인**만 통과
  (실패 시 `400 {error:'invalid_domain'}`). 6자리 OTP를 생성해 해시만 저장(10분 TTL, 5회 시도
  제한, 이메일당 60초 재요청 제한).
  - **시도 횟수는 원자적으로(beta.55)**: `verify-otp`는 비교하기 **전에**
    `UPDATE agency_otp SET attempts=attempts+1 WHERE email=? AND attempts<5`로 한 칸을 먼저 차지하고,
    0행이면 비교 없이 `429 {error:'too_many_attempts'}`(행이 그 사이 지워졌으면 `401 invalid_otp`).
    예전의 '읽기 → 비교 → 틀리면 +1'은 같은 순간에 수십 건을 보내면 모두 0을 읽어 5회 상한이 무력했다.
    맞힌 요청도 원자 삭제(`DELETE … WHERE email=? AND otp_hash=?`)의 승자만 토큰을 받는다(동시에 같은
    코드를 보내도 토큰 1개).
  - **거절 이유를 정확히(beta.55, D-3)**: OTP 전용 한도의 `429`는 예전처럼 `error:'rate_limited'`이고
    두 필드가 더해진다 — `scope:'ip'`(같은 IP 시간당 5회 — 사무실 공용 회선이면 동료와 한도를 나눠 쓴다,
    최대 1시간) 또는 `scope:'email'`(같은 이메일 60초), 그리고 `retry_after_s`(다시 될 때까지 남은 초, 올림).
    전역 레이트리밋(분당 60)의 `rate_limited`에는 이 필드가 없다(어느 경로인지 구분하지 않는 일반 한도).
  - **허용 도메인(2026-08 확장)**: `go.kr`, `korea.kr`, `or.kr`, `ac.kr`. 주 대상은 공공기관
    (`go.kr`·`korea.kr`)이며, 복지관·공단 등 공공성 기관(`or.kr`)과 학교(`ac.kr`)를 추가했다.
    판정은 도메인부(마지막 `@` 뒤)에 대한 정규식 `^([a-z0-9-]+\.)*(go|korea|or|ac)\.kr$`
    (worker.js `AGENCY_EMAIL_DOMAIN_RE`) — 허용값 **그 자체**이거나 그 **하위 도메인**만
    통과한다. 라벨 경계를 강제하므로 `evilgo.kr`(경계 없는 부분 일치)·`go.kr.attacker.com`
    (다른 TLD로 이어짐)·`ac.kr.evil.com`은 모두 거부된다. 담당자 웹의 `AGENCY_EMAIL_RE`
    (`agency-web/index.html`)는 여기에 로컬파트 검사만 덧댄 **동일 규칙**이므로, 한쪽을
    바꾸면 반드시 다른 쪽도 함께 바꿀 것.
  - **저장 키는 이메일의 해시**다. `agency_otp.email`·`agency_token.email` 컬럼(TEXT)에
    해시 문자열을 넣어 재사용하므로 스키마 변경이 없다. 60초 재요청 스로틀·시도 횟수 증가·
    삭제 모두 해시 키 기준으로 동작하며, 서버 어디에도 평문 이메일이 남지 않는다(§0).
    - **pepper(2026-08~)**: `env.EMAIL_PEPPER`(wrangler secret)가 설정돼 있으면 해시는
      `HMAC-SHA256(EMAIL_PEPPER, email)`이다. 순수 SHA-256은 후보 공간이 좁아(허용 도메인 +
      짧은 로컬파트) D1이 유출되면 무차별 대입으로 원본 주소를 역산할 수 있는데, 서버만 아는
      비밀값을 섞으면 그 계산이 불가능해진다.
    - **미설정이면 기존 SHA-256으로 그대로 동작**하므로 secret 등록 전에 배포해도 안전하다
      (배포 순서 자유). 등록 후에도 **구 SHA-256 키로 저장된 행을 조회 폴백**으로 함께 찾으므로
      전환 순간에 진행 중이던 인증이 깨지지 않는다(그 행은 검증 성공 시 삭제되고, 새 행은 항상
      HMAC 키로 저장된다 — 구 키 `agency_otp` 행은 10분 안에 자연 소멸한다). **beta.61부터 토큰은 90일**이므로,
      pepper 등록 **전에** 발급된 `agency_token` 행은 최대 90일 동안 구 SHA-256 이메일 해시를 담은 채 남고, 그동안
      그 토큰으로 제출한 건의 `consent_log.agency_email_hash`도 구 해시로 기록된다(토큰 조회는 토큰 해시로 하므로 인증 자체는 영향 없음).
  - **발송 남용 차단(2026-08~)**:
    - **서버 자체 일일 예산**: `AUTH_MODE='prod'`에서 하루 발송량을 D1 카운터
      (`stats_counter`의 `otp_sent_YYYY-MM-DD` — 비식별 집계, 수신자 정보 없음)로 세고,
      `env.OTP_DAILY_BUDGET`(기본 80)을 넘으면 **Resend를 호출하지 않고**
      `429 {error:'email_quota_exceeded'}`를 반환한다(Resend가 429를 준 경우와 같은 코드 —
      담당자에게는 "오늘 한도 도달" 안내로 동일하게 보인다). Resend 무료 플랜의 "하루 100통"에
      닿기 전에 우리 쪽에서 먼저 멈추기 위한 안전 여유값이다. 이 검사는 OTP 행을 만들기
      **전**에 하므로 60초 스로틀을 소모하지 않는다. D1 카운터라 isolate 분산과 무관한 전역 집계다.
      **beta.60(S-11)**: 예전의 '읽기 → 발송 → 성공하면 +1'은 동시 요청이 모두 같은 값을 읽어 상한을 넘었고,
      카운터를 못 읽으면 0으로 보고 보냈다. 이제 발송 **전에** 조건부 원자 증가(`count<budget`일 때만 +1)로 한 통을
      예약한다. 예약 실패 = `429 email_quota_exceeded`(예전과 같음). **예산 저장소 오류면 보내지 않는다**
      (`500 {error:'email_send_failed'}`). 발송이 **확실히 안 된** 경우(Resend가 HTTP 오류로 답함·키 미설정·발송 요청 **전**의 예외 — 예: OTP 행 쓰기 실패)만 예약을
      되돌리고, `fetch` 자체가 끊긴 경우(실제로 나갔는지 모름)는 되돌리지 않는다(예산을 보수적으로 센다).
    - **IP당 저한도**: `POST /api/agency/request-otp`는 `CF-Connecting-IP`당 **시간당 5회**로
      별도 제한한다(`429 {error:'rate_limited'}`). 이쪽은 per-isolate 메모리 Map이라 §6.3의
      한계를 그대로 가진다(여러 isolate/IP로 분산하면 우회 가능) — 전역 차단은 위 D1 일일
      예산과 Cloudflare 대시보드 Rate Limiting Rule이 담당한다.
    - **후속 권장(이번 범위 밖)**: `request-otp`와 `/api/public-key`에 **Turnstile**을 붙이면
      봇 기반 대량 요청을 근본적으로 줄일 수 있다. 위젯 발급이 Cloudflare 대시보드 작업이라
      이번 변경에는 포함하지 않았다.
  - **발송 실패 시 스로틀을 소모하지 않는다**: OTP 행을 먼저 쓰고 발송하되, 발송이 실패하면
    (`email_send_failed`·`email_not_configured`) 방금 쓴 행을 삭제한다 — 남겨두면 60초 스로틀에
    걸려 담당자가 재시도조차 못 하는 상태가 된다. 발송에 성공한 뒤에는 스로틀이 정상 적용된다.
  - `env.AUTH_MODE` 세 값 — 응답 분기가 서로 다르다:
    - `"dev"`(로컬 개발 전용): 응답 `{ok:true, dev_otp}` — 평문 OTP를 포함해 이메일 없이 테스트
      가능. **운영 배포 절대 금지.** 이메일 미발송.
    - `"pilot"`(베타 운영값): 응답 `{ok:true, sent:false}` — OTP는 생성·해시 저장하지만
      **발송하지 않는다**(이메일 발송 도메인 온보딩 전 단계). `dev_otp`/`otp` 필드는 포함하지 않음.
    - `"prod"`: Resend REST API(`POST https://api.resend.com/emails`, `worker.js`의
      `sendOtpEmail(env, email, otp)` 헬퍼)로 **실제 이메일을 발송**한다. Cloudflare Email
      Sending은 Workers 유료 플랜이 필요해 쓰지 않고, 무료로 쓸 수 있는 Resend로 전환했다.
      인증 헤더는 `Authorization: Bearer ${env.RESEND_API_KEY}`(wrangler secret, 코드/파일에
      값을 두지 않음). 발신 주소는 `noreply@bapjangbu.com`(표시명 "밥장부"), 제목
      `[밥장부] 인증번호 <6자리>`, 본문(text+html 둘 다)에 6자리 코드·유효시간(10분)·"기관
      담당자 본인확인용, 타인에게 알리지 마세요" 안내를 한국어로 담는다.
      - `env.RESEND_API_KEY`가 설정돼 있지 않으면 발송을 **시도조차 하지 않고**
        `500 {error:'email_not_configured'}`를 반환한다.
      - Resend 응답이 2xx가 아니거나 `fetch` 자체가 실패(reject)하면
        `500 {error:'email_send_failed'}`를 반환하고, 서버 로그에는 실패 사유만 남기며
        이메일 주소·OTP 평문은 로깅하지 않는다.
      - 단, Resend가 **429**(무료 플랜 하루 100통·월 3,000통 한도 초과)를 반환하면
        일시적 한도 초과이므로 `429 {error:'email_quota_exceeded'}`로 구분해 응답한다.
        agency-web은 이 코드에서 "오늘 발송 한도 도달 — 잠시 후 또는 다음 날 재시도"를
        안내한다(담당자 입력 오류가 아님을 명확히 하기 위함).
      - 발송 성공(Resend 2xx) 시 응답 `{ok:true, sent:true}`이며 `otp`/`dev_otp`는 **절대**
        포함하지 않는다.
      **prod 전환 전 선행 조건**: `bapjangbu.com` 도메인을 Resend 대시보드에서 도메인
      인증(DNS 레코드 등록)하고, `wrangler secret put RESEND_API_KEY`로 API 키를 등록해야
      한다 — 완료 전에 `AUTH_MODE`를 `"prod"`로 바꾸면 모든 요청이 `email_not_configured`
      또는 `email_send_failed`로 실패한다.
  - **정직성 원칙(감사 항목 1)**: 어떤 응답에도 평문 OTP가 실려나가서는 안 되므로 `dev_otp`는
    `AUTH_MODE==='dev'`일 때만 포함한다. `wrangler.toml`의 베타 운영값은 `AUTH_MODE="pilot"`이며,
    이 모드에서는 이메일 발송 인프라가 아직 온보딩 전이라 담당자가 실제로 OTP를 받을 방법이
    없다(`sent:false`로 이를 명시). 이 상태에서 "인증됨"이라고 표시하면 거짓이므로, agency-web은
    서버가 실제 이메일 소유를 검증하지 못한 경우(`sent:false` 응답, 그리고 구버전 서버 호환용
    fallback 경로) "✅ 인증됨" 대신 "기관 이메일 형식만 확인됨 — 이 서버에서는 인증번호 확인이
    진행되지 않았습니다"라고 정직하게 표시하고, 실제 OTP 검증 단계를 건너뛴다. `sent:true` 응답을 받으면(prod)
    실제 OTP 입력 단계를 표시하고 `/api/agency/verify-otp`로 검증을 완료한다. 운영 서버는
    이제 `AUTH_MODE="prod"`(실제 이메일 발송) + `REQUIRE_AGENCY_AUTH="1"`(제출 시 토큰 필수)
    이므로 담당자는 verify-otp로 받은 토큰으로만 제출할 수 있다(§4.3의 운영 상태 참조).
    위 `"pilot"` 관련 설명은 인프라 온보딩 전 단계의 fallback 동작 기록이다.
- `POST /api/agency/verify-otp {email, otp}`: 성공 시 32바이트 토큰 발급(`agency_token`). 이 토큰이
  `X-Agency-Token` 헤더 값이 된다. (`AUTH_MODE==='pilot'`에서는
  담당자가 실제 OTP 값을 알 방법이 없으므로 이 엔드포인트가 정상 호출되는 경우가 드물다 —
  위 정직성 원칙 참조.)
  - **수명(beta.61, 사용자 결정 2026-11-22 "인증 3개월")**: **인증한 때부터 90일 고정**(`AGENCY_TOKEN_TTL_MS`,
    예전 24시간). `expires_at = 발급 시각 + 90일`로 한 번 정하고, 토큰을 쓰는 길(`/api/submit`·`/api/agency/keycheck`·
    `/api/agency/keychecks`)은 읽기만 한다 — 쓸 때마다 늘리지 않는다. 90일이 지나면 세 길 모두 `401 {error:'agency_auth_required'}`
    (`/api/submit`은 `REQUIRE_AGENCY_AUTH="1"`일 때)이고 담당자 웹은 인증 화면으로 돌아간다. 근거: 서무 자리는 개인 PC이고 자주
    바뀌지 않아, 인증 메일(하루 80통 예산)을 줄인다. 인증번호(10분)·발송 한도·도메인 규칙은 그대로다.
    D1 스키마 변경 없음(`expires_at` 값만 길어진다). 만료된 행은 일일 정리 ③이 지운다(§6.3).
  - **토큰 행에 90일 동안 남는 것**: 토큰 해시(`token_hash`)·이메일 해시(`email`, HMAC/SHA-256 — 평문 아님)·
    인증 도메인(`email_domain`, 예 `gwangjin.go.kr` — 로컬파트 없음)·만료 시각. 예전에는 하루 안에 사라졌다.
- `POST /api/agency/logout`(beta.61, 헤더 `X-Agency-Token`, 본문 없음): 그 토큰 행 **하나만** 지우고 `200 {ok:true}`.
  머리가 없거나, 모르는 토큰이거나, 이미 만료·로그아웃된 토큰이어도 `200 {ok:true}` — **멱등**이며 토큰이 있었는지 알려 주지
  않는다(담당자 웹은 결과와 상관없이 기기에 둔 값을 지운다). 200자를 넘는 값은 저장소를 건드리지 않고 그대로 200.
  같은 이메일로 다른 PC에서 받은 토큰과 다른 담당자의 토큰은 그대로다. CORS(`POST`·`X-Agency-Token` 허용)·보안 머리·
  전역 레이트리밋(IP당 분당 60회)이 다른 길과 같이 적용된다. 구서버에는 이 길이 없어 `404 {error:'not found'}` —
  담당자 웹은 404·네트워크 오류여도 기기 값만 지우면 된다(배포 순서: 서버 먼저).

### 4.5 업무용 연락처 (선택)

연락처는 음식점 주인이 직접 등록·삭제하는 선택적 사업장 연락 정보다(카카오 오픈채팅 링크는
전화번호·개인 프로필이 비노출되는 형식만 허용) — 담당자가 승인/거절 전에 문의할 수 있는
채널을 제공하되, 전화번호 등 개인 식별 정보는 서버에 두지 않는다는 §0 불변식을 유지한다.
**화면 숨김(2026-11-22, beta.60)**: 음식점 앱의 오픈채팅 링크 칸과 담당자 웹의 [카톡으로 보내기]는 스위치 상수
`KAKAO_LINK_ENABLED=false`로 화면에서 숨겼다(앱 연락처는 접수 이메일 하나). 아래 계약·저장된 값·`contact` 응답은
그대로다 — 나중에 다시 켤 수 있다.
`POST /api/contact`는 소유 증명(`auth_token`, §4.1)을 요구하며, `kakao_link`는 비어 있으면
필드를 삭제(NULL)하고 값이 있으면 `https://open.kakao.com/`로 시작하고 200자 이하여야
한다(`400 {error:'invalid_kakao_link'}`). `email`도 마찬가지로 비어 있으면 삭제하고 값이
있으면 기본 이메일 형식(200자 이하)이어야 한다(`400 {error:'invalid_email'}`). 미등록
`restaurant_id`는 `404`. 등록된 연락처는 `GET /api/public-key` 응답의 `contact` 필드로
노출된다.

등록을 해제하면(§4.12) `GET /api/public-key`가 404이므로 연락처도 **즉시 보이지 않게 되고**,
해제 상태에서는 `POST /api/contact`도 `404`다. 30일 안에 **같은 열쇠로 되돌리면 연락처가 그대로
살아나고**, 다른 열쇠가 선착순으로 인수하면 옛 연락처는 그 시점에 삭제된다(다음 주인이 이전
사업장의 연락처를 물려받지 않게).

### 4.6 관할 지역(선택) · 등록 음식점 지역별 조회

음식점 앱은 `POST /api/register-key` 시 선택 필드 `district`(관할 지역, 예 "서울특별시 광진구")를
함께 보낼 수 있다. `district`는 **가게 주소에서 유도한 공개 사업장 정보**(시도 전체명 + 시군구명)
이므로 §0의 zero-knowledge 불변식을 위반하지 않는다(관할지역은 공개값이라 평문 저장 허용).
서버는 이를 `public_key_registry.district`(≤100자)에 저장한다. **재등록 시 `district`가 오면
갱신**한다 — 멱등 재등록(동일 키, 200)·소유증명 재등록(다른 키) 어느 경로든, 이미 등록된
행(레거시·미채움 포함)이 앱 재등록으로 관할을 채울 수 있게 한다.

**갱신 권한(2026-09)**: 공개키는 공개값이라 누구나 "같은 키로 멱등 재등록" 요청을 만들 수 있다.
그것만으로 관할이 바뀌면 **남이 그 가게를 엉뚱한 구의 담당자 목록으로 옮길 수 있다**(담당자가
다른 구의 음식점에 명단을 보내게 되는 오배송 경로). 그래서 동일 키 재등록에서는
- 저장된 `district`가 **비어 있으면**(NULL·빈 문자열) 지금처럼 **무인증 갱신**(레거시 자기치유 유지),
- 저장된 값이 **있는데 다른 값**이면 소유 증명(§4.1)이 필요하다(없으면 `401 {error:'auth_required'}`).
비교는 이 절의 정규화(NFC + 공백 축약·trim)를 거친 값으로 하므로, 공백 표기만 다른 같은 관할을
다시 보내는 앱 재시도는 인증 없이 그대로 200이다.

담당자 웹은 `GET /api/registered-list?sido=<시도명>&sigungu=<시군구명>`으로 특정 지역의
'등록된(명단 받기 가능)' 음식점을 조회한다.
- 응답 `200 {"restaurants":[{"restaurant_id","restaurant_name","district"}]}`, 이름 가나다 정렬.
- `sido` 필수(없으면 `400 {error:'sido_required'}`), `sigungu`는 선택(없으면 시도 전체).
- **매칭은 정규화 후 '정확 일치'다**(부분 일치 금지):
  - `sigungu`가 있으면 `정규화(district) == "{sido} {sigungu}"`.
  - `sigungu`가 없으면 `정규화(district) == sido` 이거나 `"{sido} "`로 시작(시도 경계를 공백으로 고정).
  - 정규화 = 유니코드 NFC + 연속 공백 1칸 축약 + 앞뒤 공백 제거. `POST /api/register-key`는 **저장 시점에도
    같은 정규화**를 적용하므로 저장값은 항상 `"{시도} {시군구}"` 정규형이다(레거시·외부 유입 행의 공백
    변형은 조회 시 관용 — D1은 `TRIM`+`REPLACE`로 동등 처리).
  - `district` 생성 규칙(3개 컴포넌트 공통): 음식점 앱 `relayDistrict()` = `시도명 + ' ' + 기관명에서 '청' 제거`,
    담당자 웹 `jurisQuery()` = `sido=시도명`, `sigungu=기관명에서 '청' 제거`. 양쪽이 같은 규칙이라 정확 일치가 성립한다.
  - ⚠️ 과거 구현은 `district LIKE '{sido}%' AND district LIKE '%{sigungu}%'`(부분 일치)여서, 시군구명이
    다른 시군구명의 부분문자열인 실제 3쌍 — **부산 서구⊂강서구, 대구 서구⊂달서구, 경기 양주시⊂남양주시** —
    에서 남의 관할 음식점을 함께 반환했다(담당자가 다른 구의 음식점에 명단을 보낼 수 있는 경로). 정확
    일치로 고정된 이유이며, 되돌리면 안 된다(`harness/phase2.e2e.mjs` §20-h 회귀 단언).
  - `sido`·`sigungu`는 LIKE 와일드카드로 해석되지 않는다(`%`·`_`·`\` 이스케이프 + `ESCAPE '\'`).
- `district` 없는(레거시) 등록분은 결과에서 **제외**. 반환은 **공개 정보만**(id·이름·district —
  연락처는 미포함).
- 대량 수집(크롤링) 완화를 위해 `GET /api/public-key`와 동일한 강화 레이트리밋(IP당 분당 20회,
  독립 카운터)을 적용한다(§6.3).

### 4.7 `/api/submit` 접수번호 · 멱등(재제출) 응답 · 원자 저장

**접수번호(`summary.submission_id`, 선택, 2026-09)** — 담당자 웹이 [보내기]를 누를 때마다 새로
만드는 값(UUID v4). 형식은 8~64자 `[A-Za-z0-9-]`이며, 어긋나면 `400 {error:'submission_id 형식 오류'}`
(조용히 무시하면 "새 번호로 보냈다"고 믿은 재전송이 멱등으로 삼켜진다). 자동 재시도(fetchRetry)는
같은 body를 다시 보내므로 자연히 같은 접수번호다.

**중복 판정 키 `dedupe_key`**: `submission_id`가 있으면 `sid:<submission_id>`, 없으면(구버전 담당자 웹)
`bh:<batch_hash>|<year_month>`. `UNIQUE(restaurant_id, dedupe_key)`.
- ⚠️ 예전 규칙은 `UNIQUE(restaurant_id, batch_hash)`였다. 그래서 **같은 명단을 별도로 결제해 다시
  보내는 정상 업무가 영구히 삼켜졌다**(달이 바뀌어도 막혔고, 담당자 화면에는 성공처럼 보였다).
  이제 새 접수번호면 같은 내용·같은 달이어도 새 건이 되고, 구버전 담당자 웹은 "같은 달 같은 내용"만
  멱등이다. **중복의 최종 판별자는 통장**이므로(음식점 앱 원칙) 서버는 차단하지 않고 접수하고,
  음식점 앱이 "이미 올린 명단과 같다" 경고로 사장님에게 판단 재료를 준다.
- `batch_hash` canonical(`name|dept|amount`)과 앱의 대조 로직은 **불변**이다(§3).

**응답**
- 신규 제출: `200 {summary_id}` — 기존 계약 그대로(추가 필드 없음).
- 재제출(중복): `200 {summary_id, deduped:true, status}` — `status`는 기존 건의 현재 상태
  (`PENDING` | `APPROVED` | `REJECTED` | `EXPIRED`).
- **고아 요약 복구**: `200 {summary_id, deduped:true, status:'PENDING', repaired:true}`. 기존 건이
  `PENDING`이고 제출 후 72시간 이내인데 암호문(`encrypted_blob`)이 없으면, 이번 요청의 암호문을
  채워 넣어 되살린다. 요약만 있고 암호문이 없는 행은 수신함(JOIN)에 보이지 않는데 재전송은
  dedupe로 막히는 **막다른 길**이었다(원자 저장 이전의 부분 실패 잔재). 이미 처리·만료된 건
  (`APPROVED`/`REJECTED`/`EXPIRED`)이나 72시간이 지난 건에는 **절대** 새 암호문을 만들지 않는다 —
  수령 즉시 파기(§6)를 되돌리는 경로가 되기 때문이다.

**받는 가게 확인 · 미수령 상한(beta.55)**: 새 건을 접수하기 전에 ① `summary.restaurant_id`가 **활성 등록**
(`public_key_registry`에 있고 `deregistered_at IS NULL`)인지 보고, 아니면 `404 {error:'not_registered'}` —
휴지통 가게도 미등록과 **같은 응답**이다(§4.12: 해제 여부를 새로 드러내지 않는다). ② 그 가게의 수신함
(PENDING·72시간 이내·암호문 있음 = `inbox-count`와 같은 기준)이 이미 **30건**이면
`429 {error:'too_many_pending', max:30}`. 사장님이 받거나 거절하면(또는 72시간이 지나면) 다시 접수된다.
동시 제출 경합으로 1~2건 넘칠 수 있는 느슨한 상한이다. **이미 있는 접수번호의 재시도(`deduped`)는 두 검사
앞에서 응답**하므로, 응답만 잃은 재시도가 "없는 가게"·"상한"으로 바뀌어 보이지 않는다(고아 복구 `repaired`는
암호문을 새로 쓰므로 ①을 거친다). 담당자 웹은 `too_many_pending`을 일시 오류처럼 자동 재시도하지 말 것.

**원자 저장(2026-09)**: `deposit_summary` + `encrypted_blob` + (있으면) `consent_log`를 **한 배치
(D1 트랜잭션)**로 쓴다. 모든 검증(consent 길이 포함)은 어떤 쓰기보다 앞에서 끝난다. 예전에는 문장을
따로 실행해, blob 삽입이나 consent 검증이 실패하면 요약만 남는 고아 행이 생겼다.

담당자 웹은 `deduped:true`이고 `status`가 `PENDING`이 아니면 "✅ 보냄"이 아니라 "이미 있는 명단 ·
상태 X"로 표시한다(이미 거절·만료된 명단을 다시 보냈다고 착각하지 않게). `deduped` 필드가 없는
구서버 응답은 기존 동작(그냥 성공)으로 처리된다 — 하위 호환.

### 4.8 열쇠 지문 확인 (가게 선점 방어)

`restaurant_id`(LOCALDATA 관리번호)는 공개값이라, 나쁜 마음을 먹은 사람이 **남의 가게 id로 먼저
공개키를 등록**해 담당자가 보낸 명단을 가로챌 수 있다(선점). §4.10의 공공데이터 실존·상호 대조가
1차 방어지만, 상호까지 그대로 베끼면 통과한다. 최종 방어는 **사람이 육성으로 대조하는 열쇠 지문**이다.

- **지문 정의(세 컴포넌트 공통, 절대 바꾸지 말 것)**:
  `SHA-256(공개키 SPKI raw bytes)` → hex 소문자 → **앞 8자** → 대문자로 4자씩 하이픈 → `ABCD-EF12`.
  음식점 앱은 설정 화면에 이 값을 크게 보여주고, 담당자 웹은 명단을 보내기 전에 같은 값을 계산해
  화면에 띄운다. 담당자(서무)가 사장님께 **전화로 여덟 글자를 불러 대조**한다.
- `POST /api/agency/keycheck`(X-Agency-Token 필수): 담당자가 "확인했다"를 체크하면 호출한다.
  서버는 클라이언트가 보낸 `fingerprint`를 믿지 않고 **`public_key_registry`의 현재 공개키로 직접
  재계산**해 대조한다. 일치하면 `(institution, department, restaurant_id)` 기준 upsert로 저장하고
  `200 {ok:true, fingerprint}`. 불일치면 저장하지 않고 `409 {error:'fingerprint_mismatch', current}`
  (`current`는 서버가 계산한 현재 지문 — 담당자 화면에 "지금 지문은 XXXX-YYYY입니다"로 안내).
  형식이 `^[0-9A-F]{4}-[0-9A-F]{4}$`가 아니면 `400 {error:'invalid_fingerprint'}`(소문자 입력은
  대문자로 정규화), 미등록 음식점은 `404 {error:'not_found'}`.
- `GET /api/agency/keychecks?institution=&department=`(X-Agency-Token 필수): 그 부서가 확인해 둔
  목록. 응답 항목은 **`restaurant_id`·`fingerprint`·`checked_at` 세 필드뿐**이며 인원·금액 등 다른
  정보는 절대 싣지 않는다. `institution`·`department` 둘 다 필수(없으면 400).
- **도메인 결속(2026-09)**: `institution`·`department`는 담당자가 **직접 적는 자칭 값**이다(§4.11).
  그래서 예전에는 허용 도메인 메일 하나만 있으면 남의 기관·부서명을 적어 조회해 **그 부서가 어느
  음식점과 거래하는지와 열쇠 지문**을 읽어갈 수 있었다. 이제 저장 시 토큰이 인증한 도메인
  (`agency_token.email_domain`)을 `agency_keycheck.agency_domain`에 함께 기록하고, 조회는 **토큰
  도메인이 같은 행만** 반환한다. `agency_domain`이 NULL인 레거시 행(2026-09 이전 기록)은 어느
  도메인의 것인지 알 수 없으므로 반환하지 않는다 — 담당자가 한 번 재확인하면 값이 채워져 다시 보인다.
- **도메인별 저장(beta.60, S-12)**: 위 표(`agency_keycheck`)는 키가 (기관·부서·음식점)뿐이라, 다른 도메인 토큰이
  같은 기관·부서명을 적어 확인하면 **원래 도메인의 기록을 덮어써** 그 도메인의 목록에서 사라지게 할 수 있었다.
  새 기록은 `agency_keycheck_dom`(키 = **도메인**·기관·부서·음식점)에만 쓴다. 옛 표는 더 쓰지 않고 읽기만 한다 —
  같은 도메인이 남긴 옛 기록은 그 도메인이 새로 확인하기 전까지 그대로 목록에 나온다(기존 행을 고치는 마이그레이션
  없음). `confirm_change` 비교(아래)도 **같은 도메인의 기록**과만 한다. 도메인이 없는 구버전 토큰의 확인은 저장하지
  않는다(어차피 조회되지 않는다).
- **사람 단위(2026-12 보안 수정)**: 같은 메일 도메인에는 많은 사람이 있다(전국 공무원 공용 도메인·대학 도메인 등). 그래서 도메인 단위
  기록은 "같은 도메인의 누군가가 확인함"을 "내가 확인함"과 구별하지 못했고, 남의 기록을 덮어쓸 수도 있었다. 새 기록은
  `agency_keycheck_person`(키 = 기관·부서·음식점·**확인한 사람의 이메일 해시** — 토큰 행 `agency_token.email`과 같은 값, 평문 아님)에만 쓰고,
  쓰기는 언제나 **자기 줄만** 만든다·고친다(`confirm_change`도 자기 줄만). 예전 두 표(`agency_keycheck`·`agency_keycheck_dom`)는 읽기만 하며
  누가 남겼는지 모르므로 언제나 남의 기록이다.
  - 조회 응답 항목: 예전 세 칸 + `mine`(true = 내 기록) · `key_hash`(확인한 열쇠 SPKI의 SHA-256 hex 64자, 예전 표 기록은 `null`) ·
    `confirmed_at`(= `checked_at`) · `registered_at`(그 가게 열쇠가 등록·교체된 시각 — 활성이 아니면 `null`). 가게마다 한 줄 — 내 기록이 있으면 그것,
    없으면 **같은 도메인**의 가장 최근 남의 기록(`mine:false`). 도메인이 다르면 보이지 않는다(위 도메인 결속 그대로).
  - 담당자 웹의 판정: `mine:true`만 "확인 완료". "확인한 뒤 열쇠가 바뀌었나"는 지문 8글자가 아니라 **`key_hash`가 지금 열쇠와 다르거나
    `registered_at > confirmed_at`**. `registered_at`은 다른 열쇠로 교체·인수될 때만 새로 쓰이고, 같은 열쇠 되돌리기·같은 열쇠 재등록 때는
    그대로다(헛경고가 없다 — 하니스가 셋 다 고정).
  - 서버의 `fingerprint_changed`(아래) 판정도 같은 재료: 내 기록(없으면 같은 도메인의 가장 최근 남의 기록)의 `key_hash`가 다르거나(없으면 지문),
    그 기록 뒤에 열쇠가 등록·교체됐으면 `confirm_change:true`가 있어야 내 줄을 쓴다.
  - 보존: 확인한 날부터 **400일** 뒤 일일 정리 회차가 그 줄을 지운다(그 담당자는 다시 한 번 확인한다). 이메일 해시를 무기한 두지 않기 위해서다.
  - 사람 구분은 이메일 해시로 한다 — 2026-12부터 해시는 소문자 주소 기준이라, 그 전에 대소문자를 섞어 인증한 사람은 다음 인증 뒤
    자기 예전 기록을 남의 기록으로 보고 한 번 다시 확인한다.
  - 표가 없는 DB(마이그레이션 전)에서 새 서버는 예전 도메인 표로 물러나 쓰고 예전 표만 읽는다(전부 `mine:false`) — 배포 순서가 어긋나도 멈추지 않는다.
- **부서 단위 격리**: 같은 부서는 재확인이 필요 없지만, **같은 기관의 다른 부서**는 처음 보낼 때
  다시 확인해야 한다(한 부서의 확인이 기관 전체의 신뢰로 번지지 않게). 기관 간에도 물론 격리된다.
- **이미 확인한 지문을 바꾸려면 `confirm_change:true`(beta.55, D-7)**: 같은 (기관·부서·음식점)에 **다른
  지문으로 확인한 기록**이 있으면, 새 지문이 서버의 현재 지문과 일치하더라도 body에 `confirm_change:true`가
  있어야 덮어쓴다. 없으면 `409 {error:'fingerprint_changed', current, had_previous:true}`(예전 지문 값은
  돌려주지 않는다 — 다른 도메인이 남긴 기록일 수 있다). 예전에는 조용히 덮어써 확인 이력이 '바뀐 열쇠'를
  아무 표시 없이 승인한 것처럼 바뀌었다. 담당자 웹(`confirmKey`)은 409에서 `current`가 화면 지문과 같으면
  `confirm_change:true`로 다시 보내므로(사장님과 통화로 기기 변경을 확인한 뒤의 체크) 흐름이 그대로 이어진다.
  처음 확인하는 가게·같은 지문 재확인에는 필요 없다.
- **키가 바뀌면 확인은 무효가 된다**: 음식점이 소유 증명 후 다른 키로 재등록하면(기기 교체·탈취 모두
  이 경로다) 지문이 달라져 이전 지문 제출은 `409`가 되고, 담당자 웹은 재확인을 요구해야 한다.
- **보존**: `agency_keycheck`(예전 두 표)는 **TTL 정리 대상이 아니다**(장기 보관 — 사람 단위 표는 위의 400일). 확인 이력을 지우면 담당자가
  매번 다시 전화해야 하므로, 개인정보가 없는(조직정보·공개ID·지문·인증 도메인·시각) 이 표만 예외로
  유지한다. 음식점이 등록을 해제해도 행은 남지만, 재등록 시 지문이 바뀌면 위 규칙으로 자연히
  무효화된다. 해제(휴지통) 상태의 음식점에는 **새 확인 기록을 남길 수 없다**(`404 {error:'not_found'}`).

### 4.9 `/api/inbox` 인증 · `batch_hash` 오라클 차단

- **인증 필수(2026-08~)**: `GET /api/inbox`는 §4.1의 1회용 `auth_token`을 **쿼리(`?auth_token=`)
  또는 헤더(`X-Auth-Token`)** 로 요구한다. 예전에는 `restaurant_id`만 알면(공개값이다) 누구나 그
  음식점의 기관·부서·총액·인원과 암호문까지 받아갈 수 있었다 — 암호문은 개인키 없이 못 열지만
  요약 메타 자체가 조직 정보이므로 인증 뒤로 옮겼다.
  - ⚠️ **하위호환 주의**: 구버전 음식점 앱은 인증 없이 호출하므로 **서버를 먼저 배포하면 그 사이
    구버전 앱의 수신함이 401로 일시 실패**한다(승인 전 단계라 데이터 손실은 없고, 앱을 새로
    받으면 즉시 복구된다). 앱과 같은 릴리스로 나가는 것을 전제로 수용한 변경이다.
  - `GET /api/inbox-count`는 **현행대로 무인증**이다 — 응답이 `{count}`뿐이라 새로 노출되는
    정보가 0이기 때문이다. 이 엔드포인트에는 앞으로도 요약 메타를 절대 넣지 말 것.
- **최대 50건(beta.55)**: 응답은 `created_at` 오름차순(예전과 같음)으로 최대 50건이다. 가게별 미수령 상한
  (30, §4.7)이 있어 정상 운용에서는 잘리지 않는다 — 상한 도입 전에 쌓인 건이 있어도 응답이 무한히 커지지 않게
  하는 안전장치다. 51번째부터는 앞의 건을 받거나 거절하면 다음 조회에 나온다.
- **`batch_hash`는 응답에서 제거**: 서버가 보관 중인 `batch_hash`를 그대로 돌려주면, 명단 후보를
  가진 자가 "이 배치가 맞나"를 서버에 물어볼 수 있는 확인 채널(오라클)이 된다. 따라서
  `/api/inbox` 응답의 `summary`에는 `batch_hash`가 없다(서버 저장은 유지 — 멱등 판정용).
- **수신 측 검증 규칙(계약)**: 음식점 앱은 **blob 내부(암호문을 연 평문)의 `batch_hash`** 로 변조를
  검증한다. 담당자 웹은 평문 blob에 이 값을 함께 넣는다:
  ```json
  { "v":1, "batch_hash":"<hex>", "items":[ {"name":"…","dept":"…","amount":0}, … ] }
  ```
  `batch_hash` 계산식은 §3 그대로(`name|dept|amount` canonical) — **계산식은 불변이고, 실려 오는
  자리만 요약에서 blob 안으로 옮긴 것**이다. 서버는 blob을 열지 못하므로 이 값을 알 수도, 바꿀
  수도 없다(오라클이 성립하지 않는 이유). blob에 `batch_hash`가 없는 구버전 담당자 웹 전송분을
  앱이 어떻게 처리할지(경고 후 진행 / 차단)는 앱·담당자 웹 릴리스 정책에서 정한다.

### 4.10 가게 등록 강화 (공공데이터 실존·상호 대조)

> **2026-12**: 식별번호는 관리번호 모양만 받고, 실존 대조는 가운데 번호(101·104·121)로 업종 조회서비스를 고른다 — §4.15.

`POST /api/register-key`의 **최초 등록**(그 `restaurant_id`가 아직 없을 때)에는 공공데이터
(data.go.kr 일반음식점)로 실존 여부와 상호를 대조한다. 실서비스 경로는 **관리번호(MNG_NO) 정확
일치 조회**(`cond[MNG_NO::EQ]` — 값이 ASCII라 §7.4의 한글 조건 장애를 타지 않는다)이고,
`env.searchRestaurants`가 주입된 경우(테스트 목·대체 데이터원)에만 기존 이름 검색 경로를 쓴다.

- 조회 키워드는 상호의 **첫 토큰**(공백·괄호 앞까지)으로 넓게 잡고, 대조는 **정규화 후 전체 이름
  일치**로 판정한다. 정규화 = NFC + 모든 공백 제거 + 괄호류(`()[]{}（）［］｛｝`) 제거 — 앱이 보낸
  `"진짜식당 (본점)"`과 공공데이터의 `"진짜식당(본점)"`이 같은 값으로 취급된다.
- 판정 3분기:
  - **일치** → 등록 200, `public_key_registry.verified = 1`.
  - **불일치**(조회는 됐는데 그 id가 없거나 상호가 다름) → `400 {error:'store_not_found'}`. 공개키는
    저장되지 않는다.
  - **판정 불가**(공공 API 장애·`PUBLIC_API_KEY` 미설정·타임아웃, 또는 결과가 한 페이지 100건을
    가득 채워 잘렸을 가능성) → **등록을 막지 않고** 200, `verified = 0`. **가용성 우선** —
    공공 API가 죽었다고 새 가게가 서비스를 못 쓰게 되어서는 안 된다.
- **재등록(멱등·소유 증명 경로)에서는 재대조하지 않는다** — 이미 그 가게의 개인키를 증명한
  주체이므로 공공 API 상태에 등록 갱신이 좌우되지 않게 한다.
- `verified`는 개인정보가 아니며 `/api/registered-list` 응답에 `registered_at`과 함께 실린다.
  담당자 웹은 `verified=0`·최근 `registered_at`을 "실존 미확인"·"신규 등록" 배지로 표시해 §4.8의
  지문 확인을 유도하는 데 쓴다. 마이그레이션 이전 등록분은 모두 `verified=0`이다(대조를 거치지
  않았으므로 정확한 표기).

### 4.11 인증 도메인 전달 (기관명 자칭 문제, 보안 점검 F-04)

**설계 의도 — 서버가 검증할 수 있는 것과 없는 것을 구분한다.**
`summary.institution`(기관명)·`department`(부서명)는 담당자가 **직접 적어 보내는 자칭 값**이며,
서버는 그것이 참인지 검증할 수단이 없다(기관 명부와 대조할 권위 있는 API가 없고, 있어도
"이 사람이 그 기관 소속"임은 증명되지 않는다). 게다가 §4.4의 허용 도메인은 `go.kr`·`korea.kr`·
`or.kr`·`ac.kr`까지 넓어, **대학 메일 계정 하나로도 "○○구청 총무과" 명의의 제출이 가능**하다.

반면 **어느 도메인의 메일로 OTP 인증을 통과했는가**는 서버가 실제로 확인한 사실이다.
그래서 서버는 그 도메인을 제출 건에 함께 실어 음식점 앱까지 전달하고, **음식점 앱이 기관명과
나란히 표시해 사장님이 눈으로 대조**하게 한다(서버는 판정하지 않는다 — 판단은 사람이 한다).

- **저장 위치·시점**
  - `POST /api/agency/verify-otp` 성공 시: 인증된 이메일의 **도메인부만** 소문자로 정규화해
    `agency_token.email_domain`에 저장한다(예 `gwangjin.go.kr`). **로컬파트는 저장하지 않는다** —
    저장·전달되는 값에 사람을 가리키는 부분이 없으므로 개인정보가 아니며, 평문 이메일 미저장
    불변식(§0)은 그대로 유지된다(이메일 자체는 여전히 해시로만 남는다).
  - `POST /api/submit`: 유효한 `X-Agency-Token`이 있으면 그 토큰 행의 도메인을
    `deposit_summary.agency_domain`에 옮겨 적는다. **출처는 토큰 행뿐이며, 요청 body의
    `summary.agency_domain`은 무시한다**(자칭 값이 끼어들 틈을 남기지 않는다).
  - `GET /api/inbox`: 응답 `summary.agency_domain`으로 그대로 노출한다.
- **`null`의 의미(하위호환)**: 아래 경우 `agency_domain`은 `null`이며, 서버는 `null`을 그대로
  내보낸다. **음식점 앱은 `null`을 "확인 불가"로 표시**한다(빈칸으로 두지 말 것 — 표시가 없으면
  사장님은 검증된 것으로 오해한다).
  - 마이그레이션 이전에 발급된 구버전 토큰(`email_domain` 없음) — 당시 수명 24시간이라 이미 소멸.
  - 마이그레이션 이전에 저장된 `deposit_summary` 행.
  - `REQUIRE_AGENCY_AUTH='0'`이거나 `AUTH_MODE`가 `pilot`/fallback이라 토큰 없이 제출된 건
    (pilot에서는 담당자 웹이 OTP 검증 단계를 건너뛰므로 애초에 토큰이 없다).
  - 도메인 모양이 아닌 손상 값(방어적으로 `null` 처리).
- **`batch_hash`와 무관**: canonical은 §3의 `name|dept|amount` **그대로 불변**이다. `agency_domain`은
  summary(메타)에만 추가되는 필드이며 해시 계산에 들어가지 않으므로, 이 변경으로 기존 담당자 웹·
  음식점 앱의 해시 대조가 깨지지 않는다.
- **한계(정직하게)**: 이것은 "기관명이 참임"의 증명이 아니라 **대조 재료의 제공**이다. 같은 기관의
  다른 부서를 사칭하는 경우처럼 도메인이 일치하는 사칭은 이것으로 걸러지지 않는다(그쪽은 §4.8
  열쇠 지문 확인과 수령 전 사장님 확인이 담당한다).
- **배포 순서**: `server/migrations-2026-08.sql`의 문 4·5 적용 → `wrangler deploy` → 프론트 배포.

### 4.12 등록 해제 = 30일 휴지통 (2026-09)

**배경**: 예전 `POST /api/deregister`는 공개키 행과 클라우드 원장 백업을 **즉시** 삭제했다. 공개키가
사라지면 소유 증명(§4.1)을 더는 발급받을 수 없으므로 **백업을 되찾을 길도 함께 닫힌다** — 기기를
잃은 사장님이 "일단 명단 받기를 중단해 두자"고 누르는 순간, 남아 있던 복구 수단까지 잃는 구조였다.

**동작**: 해제는 `public_key_registry.deregistered_at`에 시각을 적는 것이다(행·연락처·백업 유지).
- **담당자에게는 즉시 '없는 가게'**가 된다: `GET /api/public-key` 404, `GET /api/registered` 제외,
  `GET /api/registered-list` 제외, `POST /api/agency/keycheck` 404, `POST /api/contact` 404.
  (`/api/admin/stats`의 `restaurants.current`에서도 빠진다 — '현재 등록 유지 중'이라는 뜻이므로.)
- **해제 상태에서도 되는 것**: `POST /api/challenge`(소유 증명 발급)와 `POST /api/ledger-backup/get`
  (백업 되찾기). 복구 경로를 열어 두는 것이 이 변경의 목적이다.
- **해제 상태에서 막는 것**: `POST /api/ledger-backup`(새 백업 저장) → `409 {error:'deregistered'}`.
- **되돌리기**: 30일 안에 **같은 공개키**로 `POST /api/register-key` → `200 {ok:true, reactivated:true}`
  (해제 표시 제거 + 이름·관할 갱신, 연락처·백업·등록 시각 유지).
  - **beta.60(S-8) — 소유 증명 필요**: 예전에는 "같은 공개키 = 같은 기기"로 보고 인증 없이 받았지만 공개키는 공개값이라
    (`/api/public-key`), 남이 복사해 해제를 취소하고 **상호를 바꾸고 운영자 휴지통 조치를 풀** 수 있었다. 이제 `auth_token`
    (§4.1 — 휴지통 상태에서도 챌린지는 발급된다)을 실어야 한다. 틀린 토큰은 `401`. 상호를 바꾸면(정규화 비교) 실존 대조를
    다시 해 `mismatch`면 `400 store_not_found`, 맞으면 `verified`도 갱신한다. 빈 상호는 '바꾸지 않음'이다.
  - **구버전 앱 호환(토큰 없음)**: beta.59 앱은 [자동 등록 중단] 뒤 같은 기기에서 다시 등록할 때 토큰을 싣지 않는다. 그래서
    토큰이 없으면 **예전 상태를 그대로 되돌리는 경우만** 받는다 — 상호가 같고(빈 상호 포함), 관할을 바꾸지 않고(§4.6 규칙
    그대로), 운영자 휴지통이 아닐 때. 그 밖은 `401 {error:'auth_required'}`(앱의 기존 안내로 간다). 모든 기기가 토큰을 싣는
    앱으로 바뀐 뒤 `env.REACTIVATE_COMPAT="0"`으로 끈다(끄면 토큰 없는 되돌리기는 전부 401).
  - 처음 읽은 상태(같은 키·같은 해제 시각)가 그대로일 때만 되돌린다 — 그 사이 다른 열쇠가 인수했으면 `409 {error:'state_conflict'}`.
- **선착순 인수**: 해제 상태에서 **다른 공개키**로 등록하면 재등록이 아니라 최초 등록과 같은
  선착순 신규 등록이다(공공데이터 실존·상호 대조 §4.10 수행, `verified` 갱신, `registered_at`=현재).
  **옛 연락처는 그 시점에 삭제**한다(다음 주인이 이전 사업장의 것을 물려받지 않게).
  - **beta.60(S-5·S-6·S-7)**: 인수는 한 트랜잭션으로 ① 옛 주인의 백업(머리+조각 — 지난 인수 뒤에 쓰인 것)과 **옛 공개키**를
    **보관 칸**(§4.14)으로 옮기고 ② 산 표에서 지우고 ③ 등록을 바꾸고 ④ 그 가게의 미사용 챌린지를 지운다. ①~③은 **처음 읽은
    상태(해제 시각·옛 공개키)가 그대로일 때만** 일어난다 — 공공데이터 대조를 기다리는 사이 원래 주인이 되돌렸거나 다른 인수가
    먼저 끝났으면 아무것도 바꾸지 않고 `409 {error:'takeover_conflict'}`(예전에는 마지막 쓰기가 이겨 방금 되살아난 가게의 키를
    덮어썼다). 상호가 비었으면 `400 store_name_required`. 아래 beta.55의 `taken_over_at` 숨김은 **배포 전 인수로 산 표에 남은 옛
    백업**에만 의미가 있다(새 인수는 산 표에 옛 백업을 남기지 않는다) — 규칙·cron ⑥은 그대로 둔다.
  - **옛 원장 백업은 지우지 않는다(beta.55, E-2)**: 예전에는 같은 배치로 지웠다 — 그러면 잘못된 인수
    (토큰 유출·착오) 한 번이 되돌릴 수 없는 백업 소실이 됐다. 이제 `public_key_registry.taken_over_at`에
    인수 시각을 남기고, 그보다 먼저 쓰인 머리·조각은 **새 주인에게 '없는 것'**이다(`/ledger-backup/get` 404,
    `/seg/get`·`/seg/list`에서 제외, `/ledger-backup/delete`도 건드리지 않음, 관리자 목록 `has_backup`도 지금
    주인 기준). 새 열쇠로는 어차피 열 수 없는 암호문이므로 노출돼도 내용은 새지 않지만, 새 주인 앱이
    "열리지 않는 백업"을 만나지 않게 예전과 같은 404로 둔다. 30일 동안 운영자 수작업 복구의 여지로
    남았다가 cron ⑥이 지운다. 새 주인이 새 백업을 올리면 머리는 그 자리에서 대체되고, `gen`을 실은
    머리(§4.13)는 다른 세대 조각을 같은 배치로 지운다.
  - **운영자 휴지통 가게의 7일 인수 잠금(beta.55, E-2)**: 그 해제가 `POST /api/admin/deregister`였으면
    (감사 행 `admin_action_log.created_at == deregistered_at`) **7일 동안 다른 키 등록은
    `409 {error:'takeover_locked', locked_until}`**이다. `ADMIN_TOKEN`이 새어도 "휴지통 → 곧바로 자기 열쇠로
    인수"를 한 번에 할 수 없게 하는 시간 벽이다. **같은 키 되돌리기는 잠금과 무관하게 즉시** 되고, 사장님
    스스로의 해제(`/api/deregister` — 소유 증명 필요)는 잠그지 않는다(폐업·양도 경로). 잠금 검사는 공공데이터
    대조보다 먼저라 잠긴 동안 외부 호출도 없다. 상수는 `ADMIN_TAKEOVER_LOCK_MS = 7일`.
- **만료**: TTL cron이 `deregistered_at < now-30일`인 행의 `ledger_backup`·`ledger_backup_seg`를 먼저 지우고 키 행을
  지운다(순서 중요 — 키 행이 먼저 사라지면 남은 백업은 아무도 되찾을 수 없는 죽은 데이터가 된다).
  **beta.60(S-4)**: 세 DELETE 모두 **삭제 시점에** 그 가게가 여전히 '30일 넘게 해제된 상태'인지를 조건으로 다시 보고,
  청크마다 한 트랜잭션으로 묶는다 — 대상 조회와 삭제 사이에 되살아났거나 인수된 가게는 지우지 않는다.
  상수는 `worker.js`의 `DEREGISTER_GRACE_MS = 30일`.
- **자동 만료는 없다**: 해제하지 않은 등록은 시간이 지나도 사라지지 않는다(운영 런북 §12 —
  자동 만료는 '가게 가로채기' 경로라 금기).

### 4.13 조각(segment) 백업 (2026-11, beta.55)

**배경**: v1 클라우드 백업(§4.2)은 장부 전체를 blob 하나(≤1MB)로 올린다. 서명 그림이 많은 가게는 이 상한에
닿는다. 조각 백업은 클라이언트가 장부를 여러 조각으로 나눠 **각각 자기 공개키로 암호화**해 올리고, 마지막에
조각 목록을 담은 **머리**(head)를 기존 `/api/ledger-backup`에 올리는 구조다. 서버는 조각의 내용을 모른다
(전부 암호문 문자열, zero-knowledge §0 그대로).

**저장**: `ledger_backup_seg(restaurant_id, gen, seg_no, blob, blob_hash, updated_at)`, PK `(restaurant_id, gen, seg_no)`.
`gen`(세대)은 클라이언트가 백업 한 번마다 새로 만드는 식별자 — 같은 세대의 조각과 머리가 한 묶음이다.

**공통 규칙**: 세 엔드포인트 모두 소유 증명 `auth_token`(§4.1, 1회용) 필수 — 없거나 무효면 `401 auth_required`.
- `gen` = `/^[A-Za-z0-9_-]{8,40}$/` — 어긋나면 `400 {error:'invalid_gen'}`.
- `seg_no` = JSON **정수** 0..999 — 문자열 `"3"`·`1.5`·음수·1000 이상은 `400 {error:'invalid_seg_no'}`.
- `blob` = 비어 있지 않은 문자열, 길이 ≤ **400,000** — 넘으면 `400 {error:'blob 크기 초과', max:400000}`.
- `blob_hash`(선택) ≤ 200자.

| 엔드포인트 | 요청 | 응답 |
|---|---|---|
| `POST /api/ledger-backup/seg` | `{restaurant_id, auth_token, gen, seg_no, blob, blob_hash?}` | `{ok:true, updated_at}`. upsert(같은 `(gen,seg_no)`는 덮어쓰기). 휴지통 상태면 `409 {error:'deregistered'}`(v1과 같다). 가게당 행이 이미 **1,000개**(모든 세대 합계)이고 새 행이면 먼저 **24시간 넘게 손대지 않은 고아 세대**(아래 "고아 조각")를 그 자리에서 비우고 다시 센다. 그래도 차 있으면 `400 {error:'too_many_segments', max:1000, reason}` — `reason:'recent_orphans'`(24시간이 안 된 고아가 자리를 차지 — `retry_after_s` 뒤 다시 하면 풀린다) / `reason:'full'`(머리의 세대와 지금 올리는 세대만으로 찼다 — 기다려도 안 풀림). 이미 있는 행의 덮어쓰기는 허용 |
| `POST /api/ledger-backup/seg/get` | `{restaurant_id, auth_token, gen, seg_nos:[정수 1~5개]}` | `{segments:[{seg_no, blob, blob_hash, updated_at}]}` — `seg_no` 오름차순, **없는 번호는 빠진다**(오류 아님). `seg_nos`가 배열이 아니거나 0개·6개 이상이면 `400 {error:'invalid_seg_nos', max:5}`. 휴지통 상태에서도 된다(v1 get과 같이 30일 되찾기 경로) |
| `POST /api/ledger-backup/seg/list` | `{restaurant_id, auth_token}` | `{segments:[{gen, seg_no, blob_hash, updated_at, size}]}` — 본문 없음, `size`=blob 글자 수, `gen`·`seg_no` 순. 휴지통 상태에서도 된다 |

**머리와 세대 교체**: `POST /api/ledger-backup`에 선택 필드 `gen`이 오면(형식 검사 후) 머리 upsert와
`DELETE FROM ledger_backup_seg WHERE restaurant_id=? AND gen<>?`를 **같은 배치(트랜잭션)**로 실행한다 —
새 세대 머리가 저장되는 순간 이전 세대 조각이 사라지고, 둘 중 하나만 반영되는 상태는 없다. 그래서 클라이언트는
**조각을 전부 올린 뒤 마지막에 머리를 올린다**(중간에 끊기면 이전 세대 머리·조각이 그대로 남아 복원 가능).
`gen`이 없는 머리(v1 앱)는 조각을 건드리지 않는다. 서버는 머리 행의 `ledger_backup.gen` 컬럼에 **이번 업로드의 `gen`을
그대로** 적는다(gen 없는 v1 업로드는 **NULL로 되돌린다** — 그 머리는 조각을 가리키지 않는다). 이 값은 서버 안에서만
쓰이고(고아 조각 정리), `/api/ledger-backup/get` 응답은 예전 그대로 `{blob, blob_hash, updated_at}`다(응답 계약 무변경).

**beta.60(S-9) — 동시 백업 보호**: 예전 규칙(머리 저장 = 다른 **모든** 세대 삭제)은 같은 열쇠의 두 세션이 동시에 백업하면
A 머리가 B 조각을, B 머리가 A 조각을 지워 "B 머리 + 조각 없음"을 남겼다(양쪽 다 200). 이제 머리 저장은 **최근 15분
(`HEAD_SEG_GRACE_MS`) 동안 아무도 쓰지 않은 다른 세대만** 지운다(세대의 최대 `updated_at` 기준 — 진행 중인 업로드는 조각을 올릴 때마다
갱신된다). 진 쪽 세대는 유예가 지난 다음 머리 저장이나 고아 정리가 치운다. 선택 필드 **`seg_count`**(정수 1~1000)를 머리와 함께
보내면 서버는 그 세대의 조각 `0..seg_count-1`이 **모두 있는지** 같은 트랜잭션에서 확인하고, 하나라도 없으면 머리·조각을 바꾸지
않고 `409 {error:'segments_missing'}`를 돌려준다(beta.59 앱은 보내지 않는다 — 그때는 예전처럼 확인 없음). 앱은 이 409를 받으면
새 세대로 처음부터 다시 올리면 된다(⚠️ 앱의 `cloudFail`은 409를 `deregistered`로 읽으므로 `error` 값으로 먼저 가를 것).
**beta.60 앱(클라이언트 쪽 사실)**: 조각이 하나라도 있는 머리에는 언제나 `seg_count`를 싣는다. `segments_missing`을 받으면
`error` 값으로 먼저 갈라(`deregistered`로 읽지 않는다) 끊긴 세대 기록을 비우고 **새 세대로 한 번만** 처음부터 다시 올린다.
그래도 실패하면 더 되풀이하지 않고 상태 상자에 "서버에 올린 장부 일부가 사라져 백업을 마치지 못했어요"로 남긴다.

**beta.60(S-10) — 실존 미확인 가게의 할당량**: `verified=0`(공공 API 장애 중 등록 등)은 조각 **250행·글자 합계 1,200만 자**,
진단용 id(`__diag_`)는 **2행·2만 자**(머리도 2만 자). 근거: 300건 조각 하나 ≈ 5.7만 자(서명 제외·gzip·암호화·base64, 2026-11-16
실측) → 장부 3만 건 ≈ 570만 자, 다시 올리는 동안 두 세대가 겹칠 수 있어 2배 + 여유. 행 초과는 `too_many_segments`(`max`=그 가게의
행 한도), 글자 초과는 `400 {error:'backup_quota_exceeded', max_chars}`(먼저 24시간 지난 고아 세대를 비우고 다시 센다).
`verified=1`은 예전 그대로 1,000행(글자 합계는 세지 않는다).

**삭제되는 곳(머리와 항상 함께)**: `POST /api/ledger-backup/delete`(머리·조각 모두, 지울 것이 없으면 404),
30일 휴지통 cron ⑤, 인수 후 30일 cron ⑥(인수 전 옛 조각, §4.12). 인수 시점에는 지우지 않고 새 주인에게서
숨긴다(`updated_at < taken_over_at`인 조각은 `get`·`list`에서 빠진다).

**고아 조각(머리가 끝내 오지 않은 세대)**: 끊긴 업로드·기기 교체로 생긴다. 다음 성공한 머리 업로드가 지우지만,
그 전까지 행 상한 1,000에 함께 세므로 서버가 스스로 치운다(운영자 손이 필요 없게).
- **지키는 세대**(어느 경로도 지우지 않음): ① **머리의 세대 = `ledger_backup.gen`**(정확한 값 — 시각으로 추정하지 않는다.
  시각 추정은 머리 세대의 조각이 다시 올라가 시작 시각이 바뀌면 진짜 머리 세대를 지울 수 있다). 머리가 없거나 `gen`이
  NULL(v1 머리)이면 '머리의 세대'는 없다. ② cron: **가장 최근에 쓰인 세대**
  (진행 중인 업로드 — 앱은 끊긴 새 세대를 같은 gen으로 이어 올린다) ③ 업로드 경로: **지금 올리고 있는 세대**.
  머리(`ledger_backup`)는 읽기만 한다.
- **cron ⑦**(§6.3): 세대 전체가 **14일** 넘게 조용한(세대의 최대 `updated_at` < now−14일) 고아 세대를 지운다 —
  세대 안에 14일 안 된 행이 하나라도 있으면 그 세대는 통째로 남긴다. 한 번에 200세대까지(오래된 것부터), 남은 것은 다음 날.
- **업로드 중 상한**: 새 행이 1,000행 상한에 걸리면 **24시간** 넘게 조용한 고아 세대(①③ 제외)를 그 자리에서 지우고 다시 센다.
  지워진 고아 세대를 나중에 같은 gen으로 이어 올리는 앱은 `seg/list`를 보고 빠진 조각을 다시 올린다(머리는 마지막).

**알아 둘 것**: 가게당 최대 1,000 × 400,000자 ≈ 400MB까지 이론상 가능하므로 D1 DB 하나의 용량(무료 500MB·유료 10GB —
5GB는 무료 계정 합계이지 DB 하나의 한도가 아니다, 2026-12-10 정정)을 생각해 클라이언트는 압축으로 조각 수를 작게 유지하고, 서명 조각은 아래 상한(한 세대 장부+서명 450행 이하)을 지킨다.
관리자 목록의 `has_backup`은 머리 존재 여부 그대로다.

**서명 조각 (beta.62 — 클라이언트 약속, 서버 코드·스키마 무변경)**: 서명 그림을 서버 백업에 넣으면서 서버는 고치지 않았다.
위 조각 API를 그대로 쓰고, **번호대**로 장부와 서명을 나눈다. 서버는 둘을 구별하지 않는다(전부 암호문 문자열 — zero-knowledge 그대로).
- **번호대 약속**: 장부 조각은 지금처럼 `seg_no` **0부터**, 서명 조각은 **같은 세대(`gen`)의 500~999**. 머리의 `seg_count`(서버의 `0..n-1` 확인)는
  **장부 조각 수만** 싣는다 — 서명 조각은 셈에 들지 않는다. 장부 조각이 500개를 넘는 가게는 서명 조각을 올리지 않는다(번호가 겹치므로).
- **같은 세대라서 생기는 것**: 머리 저장 때의 다른 세대 삭제, 고아 조각 정리(cron ⑦·업로드 중 상한), `/delete`, 휴지통 30일 cron ⑤,
  인수 때 보관 칸(`ledger_backup_archive_seg`) 이동과 30일 cron ⑧, `/api/ledger-archive/seg/get`·`seg/list` 읽기가 **서명 조각에도 그대로** 적용된다.
  보유 기간·삭제 시점은 장부 조각과 같다.
- **서명 조각 평문**(봉투는 장부 조각과 같은 `base64(JSON{v:2,z,encKey,iv,ct})`, 안쪽은 gzip 가능):
  `{v:1, kind:'sig', seg_no, sigs:[{id, sig}]}` — `id`=거래 id, `sig`=그 거래의 `signatureData`(dataURL) **그대로**(줄이거나 다시 굽지 않는다 —
  `signatureHash`와 맞아야 한다). 서명이 있는 거래(취소된 거래 포함)를 원장 순서로 담고, **압축 전 JSON 22만 자**에서 닫는다(압축이 안 되는 기기에서도
  봉인 뒤 400,000자 아래). 닫힌 서명 조각은 압축 전 바이트의 SHA-256이 같으면 다시 올리지 않는다(장부 조각과 같은 원칙). 한 장이 그 크기를 넘는
  아주 큰 예전 서명은 올리지 않고 '못 올림'으로 센다.
- **머리의 추가 필드**: 암호화된 머리(`v:2` 그대로) 안에 `sigSegs:[{n, ph, count}]` — `n`=500~999, `ph`=그 서명 조각 평문의 SHA-256, `count`=담긴 서명 수.
  **그 세대에 서버가 실제로 가진 서명 조각만** 싣는다. 예전 앱(beta.61 이하)은 모르는 필드라 무시하고 장부만 되찾는다(머리 판별은 `v===2 && segs`).
- **순서**: 장부 조각 → 서명 조각 → 머리(완성 선언). 서명 조각을 올리다 실패해도 **장부 백업은 그대로 끝낸다** — 머리에는 직전까지 성공한 서명 조각만 싣고,
  나머지는 다음 백업 때 다시 올린다. 한 번의 백업에서 새로 올리는 서명 조각은 40개까지(나머지는 다음 번).
- **되찾기**: 장부를 먼저 살린 뒤 `sigSegs`가 가리키는 조각을 `seg/get`으로 5개씩 받아 거래 id로 붙인다. 붙이기 전에 **`signatureHash`와 대조**해 맞는 것만
  붙인다. 받지 못한 조각·맞지 않는 그림은 버리고, 장부 되찾기는 성공으로 끝낸다(앱이 "서명 그림 N건은 받지 못했어요"를 보인다). 보관 칸 되찾기도 같다.
  `sigSegs`가 없는 머리(beta.55~61)와 v1 한 덩어리는 예전처럼 서명 그림 없이 되찾는다.
- **상한**: 서버의 가게당 행 상한(실존 확인 1,000행 / 미확인 250행·1,200만 자, §4.13 S-10)은 세대 교체 때 두 세대가 잠깐 함께 있으므로, 앱은
  **한 세대의 장부+서명을 450행 이하**, 서명 조각은 최대 500개(500~999)로 둔다. 미확인 가게처럼 글자 수 상한이 있는 가게는 서버가 처음
  `backup_quota_exceeded`를 돌려준 값을 기억해 그 절반 안에서만 싣고, 장부 조각이 자리 부족에 막히면 서버에 있는 서명 조각을 작은 자리표 blob으로
  덮어(서버에는 조각 하나를 지우는 길이 없다 — 행은 남고 글자만 줄어든다) 장부를 먼저 올린다. 되찾기는 자리표를 '받지 못한 조각'으로 센다.
  상한에 닿으면 앱은 "서명 그림 일부는 서버에 못 올렸어요 — 내 보관 백업을 해 주세요"를 보인다(장부 백업은 계속된다).
- **예전 앱과 섞일 때**: 예전 앱(beta.61)이 새 형식 백업 위에 백업하면 새 세대 머리에 `sigSegs`가 없고, 머리 저장이 이전 세대(서명 조각 포함)를 지우므로
  **서버의 서명 그림이 잠시 사라진다**. 새 앱의 다음 백업이 다시 올린다. 장부는 영향이 없다. 같은 열쇠를 쓰는 두 기기의 버전이 섞여 있으면 이 일이 되풀이될 수 있다.
- **전화번호**: 서명 조각에는 거래 id와 서명 그림만 있다. 직원·가게 전화번호는 어느 조각·머리에도 싣지 않는다(불변식 4).
- 회귀 단언: `phase2.e2e.mjs`의 beta.62 묶음(500대 put/get/list·`seg_count`는 장부 조각만·세대 교체·보관 칸 이동과 읽기·행/글자 상한과 자리표·해제 30일 정리 —
  메모리 store와 node:sqlite D1 양쪽), `prepaid.e2e.js` `runBeta62`(`E2E_ONLY=beta62`).

### 4.14 인수된 가게의 옛 백업 보관 칸 (2026-11, beta.60 — 결정 3-가)

**배경**: 사장님이 스스로 해제(`/api/deregister`)한 가게는 남이 다른 열쇠로 곧바로 인수할 수 있다(폐업·양도 경로라 잠그지
않는다 — 잠그면 "예전 폰에서 해제 → 새 폰에서 등록" 길이 막힌다). 그런데 인수 뒤 새 주인이 백업을 올리면 옛 백업이 대체·삭제되어,
잘못된 인수(착오·악의) 한 번이 옛 주인의 마지막 복구선을 없앴다. 이제 인수 순간 옛 백업과 옛 공개키를 **보관 칸**으로 옮기고,
옛 열쇠 소유자에게 **읽기 전용** 경로를 준다.

**저장**: `ledger_backup_archive(archive_id, restaurant_id, public_key, deregistered_at, archived_at, blob, blob_hash, updated_at, gen)`
+ `ledger_backup_archive_seg(archive_id, gen, seg_no, blob, blob_hash, updated_at)`. 백업이 하나도 없던 가게의 인수는 행을 만들지 않는다.
새 주인의 업로드·삭제(`/api/ledger-backup*`)는 이 표에 닿지 않는다. **보존: 옛 주인의 해제 시각(`deregistered_at`)부터 30일** —
일일 cron ⑧이 머리·조각·보관 칸 토큰을 함께 지운다(인수가 해제 29일째였다면 하루 남는다 — 예전 휴지통 30일과 같은 시계).

**인증**: 보관 칸 전용 챌린지(`archive_challenge`, 옛 공개키로 봉인, 5분, 1회용, 보관 칸당 미만료 5개)다. 이 토큰은 일반 엔드포인트
(`verifyAuth`)에서 **통하지 않고**, 일반 토큰도 보관 칸에서 통하지 않는다. 쓰기·삭제·등록 변경 경로는 없다(`/api/ledger-archive/`의
다른 경로는 404).

| 엔드포인트 | 요청 | 응답 |
|---|---|---|
| `POST /api/ledger-archive/challenge` | `{restaurant_id, public_key}` (`public_key` = 앱이 가진 **자기 옛 공개키** SPKI base64, ≤8KB) | `200 {challenge_ct, archived_at, keep_until, has_head}` — `challenge_ct`는 `/api/challenge`와 같은 형식(옛 공개키로 RSA-OAEP 봉인한 `token_b64`). `keep_until` = 지워질 시각(epoch ms), `has_head` = 머리 유무. 그 (가게, 공개키)의 살아 있는 보관이 없으면 `404 {error:'not_found'}`. 필드 누락 `400`. IP당 분당 20회(`/api/challenge`와 같은 카운터) |
| `POST /api/ledger-archive/get` | `{restaurant_id, public_key, auth_token}` | `200 {blob, blob_hash, updated_at}`(`/api/ledger-backup/get`과 같은 모양) / 머리 없음·보관 없음 `404 not_found` / 토큰 없음·틀림·재사용 `401 auth_required` |
| `POST /api/ledger-archive/seg/get` | `{restaurant_id, public_key, auth_token, gen, seg_nos:[정수 1~5개]}` | `200 {segments:[{seg_no, blob, blob_hash, updated_at}]}` — `/api/ledger-backup/seg/get`과 같은 규칙(`400 invalid_gen`·`invalid_seg_nos`, 없는 번호는 빠짐) / 401 / 404 |
| `POST /api/ledger-archive/seg/list` | `{restaurant_id, public_key, auth_token}` | `200 {segments:[{gen, seg_no, blob_hash, updated_at, size}]}` / 401 / 404 |

**앱이 이 경로를 시도할 때**: 기기에 그 가게의 열쇠(`meta.pubKey`·개인키)가 있는데 서버가 **다른 열쇠**를 가진 경우 — 구체적으로
① `register-key`가 `401 auth_required`(다른 기기에 등록됨) ② `/api/challenge`는 200인데 `challenge_ct`가 이 기기 개인키로 풀리지 않음
(복호화 오류 = 서버의 공개키가 바뀜) ③ 서버 되찾기(`/api/ledger-backup/get`)가 401·404. 이때 **되찾기 흐름에서만**
`/api/ledger-archive/challenge`를 부르고, 200이면 개인키로 풀어 `get` → (v2 머리면) `seg/get` 5개씩 — 일반 서버 되찾기와 같은 처리
(머리 `gen`·조각 확인값 검사, 토큰은 요청마다 새로). 404면 "서버에 보관된 예전 백업이 없어요(인수 뒤 30일이 지났거나 백업이 없었음)".
보관 칸에서 되찾은 장부는 **그 가게의 등록을 되돌리지 않는다**(지금 등록은 새 주인 것) — 앱은 안내만 하고 등록은 시도하지 않는다.

**앱의 진입 위치(beta.60, 클라이언트 쪽 사실)**: 설정 > 장부 지키기 > [되찾기] > **[서버에서 되찾기]** 한 곳뿐이다(`archiveRestoreRun`).
① 등록된 기기는 일반 서버 되찾기가 열쇠 불일치·401·404로 막히면 이어서 보관 칸을 본다. ② 등록이 막힌 기기(다른 기기에 등록됨)는
이 기기가 예전에 서버 백업을 올린 적이 있을 때만 [서버에서 되찾기]를 보여 주고("이 기기가 예전에 서버에 올린 백업을 찾아요(30일 동안
남아 있어요)") 곧바로 보관 칸을 본다. 404면 앱 안 창 "서버에 남은 예전 백업이 없어요"로 [파일에서 되찾기]를 안내한다.

### 4.15 2026-12 보안 수정 — 서버 계약 한눈에

> 이 절은 무엇을 왜 막는가만 적는다. 표의 각 줄에 같은 내용이 "**2026-12**"로 붙어 있다.

- **가게 식별번호 형식** — 한 함수 `validRestaurantId`: `^\d{7}-\d{3}-\d{4}-\d{5}$`(공공데이터 관리번호, ASCII) 또는 진단용 `^__diag_[A-Za-z0-9_-]{1,40}$`.
  문자열이 아니거나 앞뒤 공백·보이지 않는 문자·비ASCII가 섞이면 거짓. 저장 키와 공공데이터 대조가 서로 다른 가게를 가리키지 않게 하려는 것이다.
  - 행을 만들거나 바꾸는 입구(`register-key`·`submit`·백업 머리·조각·`contact`·`agency/keycheck` 쓰기·운영자 해제) → `400 {error:'invalid_restaurant_id'}`.
  - 읽기만 하는 입구(`public-key`·`registered`·`inbox-count`·`challenge`·`inbox`·백업 받기 등) → **그 가게가 없을 때와 같은 답**(새 오류 코드 없음 — 옛 앱 호환).
  - 실존 대조(`lookupStoreById`)는 값을 다듬지 않는다. 관리번호 모양이 아니면 '없음'(거절), 모르는 업종 번호는 '판정 불가'(등록 허용·`verified=0`).
- **카페·빵집 실존 확인** — 관리번호 가운데 번호로 조회서비스를 고른다: `101` 일반음식점(`general_restaurants`) · `104` 휴게음식점(`rest_cafes`) ·
  `121` 제과점영업(`bakeries`), 모두 `apis.data.go.kr/1741000/<이름>/info`·같은 인증키·`cond[MNG_NO::EQ]`. 업종별 주소 덮어쓰기: `PUBLIC_API_BASE_101`(없으면
  `PUBLIC_API_BASE`)·`PUBLIC_API_BASE_104`·`PUBLIC_API_BASE_121`. 조회서비스 활용신청 전(403)이면 '판정 불가' → 등록 허용·`verified=0`(지금 원칙).
  이름·우편번호 검색(`/api/restaurants`)은 일반음식점만 그대로다(카페·빵집은 가게 색인으로 찾는다).
- **새 열쇠의 모양** — 새로 등록·교체·인수되는 공개키는 모듈러스 2048~4096비트·**공개 지수 65537**만, 그리고 **정규 DER**만(읽은 n·e로 다시 만든 SPKI가 입력 바이트와 같을 때 — 같은 열쇠에 지문이 하나만 있게)(SPKI를 직접 읽어 확인). 공개 지수를 고를 수
  있으면 짧은 지문을 원하는 값에 맞춘 열쇠를 쉽게 만들 수 있다. 이미 저장된 열쇠의 같은 열쇠 재등록에는 걸지 않는다.
- **저장 공간 상한** — ① 가게당 서버 백업 글자 수(조각 합계 + 머리): 실존 확인 가게 `BACKUP_STORE_MAX_CHARS`(기본 6,000만 자 — 실측 3만 건 ≈ 570만 자),
  미확인 가게 1,200만 자·진단 2만 자(예전 그대로, 머리 포함으로 바뀜). ② 서버 전체(머리·조각·보관 칸) `BACKUP_TOTAL_MAX_CHARS`(기본 3억 자 — D1 DB 하나
  500MB 안에서 명단·인증용 자리를 남김): 넘기는 **늘어나는** 쓰기만 `507 backup_storage_full`. 합계는 요청마다 다시 세지 않고 `stats_counter`의
  `backup_chars_total` 한 행에 둔다 — 쓰고 지우는 **그 배치 안에서** 실제로 바뀌는 양으로 고치고(미리 읽은 값으로 빼지 않는다 — 보완 V1),
  늘어나는 쓰기는 고친 합계가 상한 이하일 때만 쓰며 못 쓰면 같은 배치에서 되돌린다. 일일 정리의 삭제도 같은 방식이고, 마지막에 실제 값으로 다시 맞춘다(안전망). 운영 대시보드
  `storage.backup_total_*`(§8.5)로 보이고 70%에서 경고한다.
- **새 가게 하루 상한** — 새 `restaurant_id` 행을 만드는 등록만 하루(UTC) `REGISTER_DAILY_MAX`(기본 100)곳. 그보다 **먼저** 한 IP당
  `REGISTER_IP_DAILY_MAX`(기본 5)곳 — IP는 저장하지 않고 날짜(+서버 비밀값)를 섞은 해시 16자로 하루짜리 카운터를 만들어 다음 정리 회차가 지운다.
  진단 id(`__diag_`)는 따로 `REGISTER_DIAG_DAILY_MAX`(기본 20)곳. 같은 열쇠 재등록·되돌리기·다른 열쇠 인수는 세지 않는다.
  넘으면 `429 {error:'register_daily_limit', max, scope:'ip'|'all'}`.
- **수신함 채우기** — 미수령 상한을 셋으로: (가게, **보낸 사람**) `PENDING_PER_SENDER_MAX`(기본 10) · (가게, **조직 도메인**) `PENDING_PER_DOMAIN_MAX`(기본 30)
  · 가게 전체 60. 조직 도메인 = `go.kr`·`or.kr`·`ac.kr` 하위는 끝 세 라벨(`a.b.gwangjin.go.kr` → `gwangjin.go.kr`), `korea.kr`은 하나(전국 공용). 같은 구청의
  여러 과가 한꺼번에 보내도 막히지 않고, 하위 도메인을 늘려도 한 묶음이다. 보낸 사람은 `deposit_summary.sender_key`(담당자 토큰의 이메일 해시에서 만든 값,
  평문 아님 — 요약과 함께 30일 뒤 삭제). 토큰 하나의 하루(UTC) 새 제출 `SUBMIT_DAILY_PER_TOKEN`(기본 200)건. 오류 코드는 예전 `too_many_pending`
  (+`scope:'sender'|'domain'|'store'`)과 새 `submit_daily_limit`.
- **지문 확인 기록은 사람 단위** — §4.8.
- **인증 메일** — 소문자 주소로 해시, 주소당 하루 5통(`OTP_PER_EMAIL_DAILY`). `AUTH_MODE="dev"`는 로컬 주소에서만.
- **이름 칸 연락처 필터** — 명단 제출의 기관·부서·가게 이름, 동의 기록의 기관·부서, 확인 기록의 기관·부서 → NFKC 정규화 뒤 전화번호·이메일 꼴이면
  `400 pii_in_field`(정상 이름 "1388…"·"제2별관…"·"3·1운동…"은 통과 — 하니스 고정, 기관·부서 자료 전체도 오탐 0). 대시류·'ㅡ'·'/'·숫자 사이 공백·'(at)' 표기도
  같은 꼴로 바꿔 한 번 더 본다. 가게 이름 칸은 그 가게의 **등록 상호와 같으면** 검사하지 않는다(공식 상호라 담당자가 고칠 수 없다). 의견 보내기도 같은 검사.
- **보관 기한** — `seen_*`(기관·부서·가게 공개ID 누적) 표는 마지막으로 본 날부터 400일(`last_seen_at`, 컬럼이 생기기 전 행은 처음 도는 정리 회차가 그날로 채움).
  하루짜리 남용 방지 카운터(`subtok_`·`otpmail_`)는 다음 정리 회차가 지운다.
- **그 밖** — 깨진 JSON 본문 `400 invalid_json`, 의견 보내기 하루 전체 200건, 옛 출처(`https://nulmaru.github.io`)에서 온 요청이 있던 날을
  `stats_counter`의 `origin_legacy_YYYY-MM-DD`에 센다(같은 isolate에서 하루 한 번 쓰기 — 허용 목록에서 뺄 근거 모으기).
- **바꾸지 않은 것** — `inbox-count`의 인증 방식(정식판 뒤 재검토), `ALLOW_ORIGIN`의 `https://nulmaru.github.io`(옛 주소로 설치된 앱이 캐시 화면으로
  뜨는 경우를 아직 배제하지 못함 — 위 카운터가 몇 주 0이면 뺀다), `batch_hash` canonical·암호 형식·모든 기존 응답 필드.

## 5. 상태 머신
`deposit_summary.status`: `PENDING` →(approve)→ `APPROVED` / `REJECTED`, 또는
`PENDING` →(72시간 미수령)→ `EXPIRED`.
거절 시 음식점 앱은 복호화하지 않고 폐기. 승인 시에만 blob 복호화.
`APPROVED`/`REJECTED`/`EXPIRED` 어느 쪽이든 상태 전이 시점에 `encrypted_blob` 행이 파기된다(§6).
`processed_at`(상태 전이 시각)은 비식별 요약의 TTL 정리(30일, §6)의 기준이 된다.

## 6. 보존 기간 · TTL 정리(cron) · 레이트 리밋

### 6.0 보존 정책 (요약)

암호문(`encrypted_blob`)은 **음식점이 수령(승인/거절)하는 즉시 파기**되며, 수령하지 않은
경우에도 **최대 72시간(3일) 후 자동 파기**된다. 개인을 식별할 수 없는 요약 정보
(`deposit_summary`의 총액·인원수·해시·상태)만 처리 완료 후 30일간 보관 후 삭제된다.
`consent_log`(기관·부서·연월·기관 이메일 해시)와 `feedback`(자유 입력 본문)은 180일 후
TTL cron이 삭제한다(§6.3). 이메일 해시의 pepper(HMAC)는 2026-08에 도입됐다(§4.4).
기관 담당자 인증 토큰(`agency_token` — 토큰 해시·이메일 해시·인증 도메인)은 **인증 후 90일**(beta.61, 예전 24시간)에
만료되고 일일 정리가 지운다. 담당자가 [로그아웃]하면 그 자리에서 지워진다(§4.4). 인증번호(`agency_otp`)는 10분.

등록을 해제하면 공개키 행과 암호화 원장 백업(머리·조각)은 **30일 휴지통**(§4.12)에 들어갔다가 삭제된다.
다른 열쇠가 인수한 가게의 '인수 전 옛 백업'도 인수 후 30일에 삭제된다(beta.55, §4.12). beta.60부터는 인수 때 옛 백업이
보관 칸(§4.14)으로 옮겨져 **옛 주인의 해제 시각부터 30일**에 삭제된다(일일 cron ⑧).

**예외(장기 보관)**: `agency_keycheck`(§4.8 열쇠 지문 확인 이력)와 `public_key_registry`(등록 유지 중인
공개키·관할·연락처)는 TTL 정리 대상이 아니다 — 전자는 지우면 담당자가 매번 다시 전화해야 하고,
후자는 등록이 유지되는 동안 필요한 현재 상태다. 둘 다 개인정보를 담지 않는다(조직정보·공개ID·
공개키·지문·시각).

이와 별도로 담당자 웹에는 **무보관 모드("직접 전달")**가 존재한다 — 담당자가 암호화한 blob을
서버로 전송하지 않고 파일·QR 등으로 음식점에 직접 전달하는 경로로, 이 경로에서는 명단(암호문
포함)이 **서버에 일절 저장되지 않는다**. 이 모드는 담당자 웹(클라이언트) 구현이며, 본 문서가
기술하는 서버(`worker.js`)에는 해당 경로를 위한 별도 코드가 없다 — 서버는 그저 호출되지 않을
뿐이다.

### 6.1 즉시 파기 (승인/거절)

`POST /api/approve`가 `deposit_summary.status`를 `PENDING`에서 `APPROVED` 또는 `REJECTED`로
전이시키는 데 성공하면, 같은 요청 처리 안에서 곧바로 해당 `summary_id`에 연결된
`encrypted_blob` 행을 삭제한다. **beta.60(S-13)**: 전이와 삭제는 **한 트랜잭션**이다(삭제가 실패하면 전이도 취소돼
`500` → 재시도가 `200`). 이미 처리된 건의 재시도(`409`)는 그 건이 PENDING이 아니면 **남아 있던 암호문을 지운다**(예전에는 첫 요청의
삭제가 실패하면 재시도가 409로 끝나 암호문이 30일 정리까지 남았다). `deposit_summary` 행(비식별 요약) 자체는 삭제하지 않고 §6.3의
30일 TTL까지 유지한다.

### 6.2 미수령 72시간 만료

`PENDING` 상태로 72시간(제출 시각 `created_at` 기준) 지난 항목은 이중으로 방어된다:

1. **조회 시점**: `GET /api/inbox`는 `status='PENDING'`이어도 `created_at`이 72시간을
   넘었으면 결과에서 제외한다(아래 cron이 아직 돌지 않았어도 노출되지 않음).
   `GET /api/inbox-count`도 같은 조건을 COUNT에 적용해 만료분을 세지 않는다.
   두 엔드포인트는 **`encrypted_blob` JOIN까지 동일**하다 — 암호문이 이미 파기된 고아 summary는
   `/api/inbox`에 나오지 않으므로 개수에서도 빠져야 한다(그렇지 않으면 "열 수 없는 알림 배지"가
   남는다). 즉 언제나 `inbox-count == inbox.length`.
2. **cron 시점**: TTL cron이 **매시(beta.60)** 72시간 지난 `PENDING` 항목을 `status='EXPIRED'`로
   전이시키고 연결된 `encrypted_blob`을 즉시 삭제한다(`processed_at`을 전이 시각으로 기록, 청크마다 한 트랜잭션).
   예전에는 하루 1회라 실제 삭제가 최대 약 96시간 뒤였다 — 이제 **72시간 + 1시간 안**에 지워진다.

### 6.3 TTL cron · 레이트 리밋

- **cron 분기(beta.60, S-14)**: `wrangler.toml` cron은 **매시 17분 하나**(`"17 * * * *"` — 무료 플랜 트리거 수를 늘리지 않는다).
  `scheduled()`가 `event.scheduledTime`의 UTC 시각으로 가른다(`cronJobFor`): **UTC 18시 회차만** 아래 일일 정리 전체,
  나머지 23회는 ①(미수령 72시간 만료)만. ⑧ = 보관 칸(§4.14) 중 옛 주인 해제 30일이 지난 것 삭제(beta.60).
  ⑨ (2026-11-29) 일일 정리가 끝난 **뒤** 운영자 대시보드 주간 스냅샷(§8.5): 가장 최근 `weekly`가 6일 20시간보다 오래됐으면 하나 만들고,
  2년 지난 `weekly`를 지운다. 정리 단계(①~⑧)와 따로 try/catch — 실패해도 정리 결과는 그대로이고 `console.error('admin snapshot error')`
  한 줄. `admin_snapshot` 표가 없으면(마이그레이션 전) **조용히 건너뛴다**(`console.log`만).
  **2026-12**: 일일 정리에 단계 넷이 붙는다 — ⑨' `daily_scratch_counters`(지난 날의 `subtok_`·`otpmail_` 카운터 삭제) ⑩ `backup_total`(서버 전체 백업 글자 수를
  실제 값으로 다시 맞춤, §4.15) ⑪ `seen_retention`(`seen_*` 400일, 컬럼이 없으면 건너뜀) ⑫ `keycheck_person_retention`(사람별 확인 기록 400일, 표가 없으면 건너뜀).
  질의 수는 고정 19회 + 청크 수(무료 플랜 호출당 50 안).
- **TTL cron** (일일 정리, UTC 18:17=KST 새벽 03:17): 개인정보
  최소화 목적으로 ① 72시간 지난 `PENDING`을 `EXPIRED`로 전이하며 `encrypted_blob`을 즉시 삭제
  (§6.2 — 승인/거절 건은 §6.1에서 이미 즉시 삭제되었으므로 이 단계는 대개 no-op),
  ② `APPROVED`/`REJECTED`/`EXPIRED` 후 30일 지난 `deposit_summary`(+ 혹시 남아있는
  `encrypted_blob`)를 삭제, ③ 만료된 `auth_challenge`/`agency_otp`/`agency_token`을 삭제,
  ④ 180일 지난 `consent_log`와 `feedback`을 삭제(§6.0), ⑤ 등록 해제 후 30일 지난 휴지통
  (`ledger_backup`·`ledger_backup_seg` → `public_key_registry` 순서, §4.12)을 비운다, ⑥ 다른 열쇠 인수 후 30일 지난
  가게의 '인수 전 옛 백업'(`updated_at < taken_over_at`인 머리·조각)을 지운다(beta.55), ⑦ 14일 넘게 조용한
  **고아 조각 세대**(머리가 오지 않은 세대 — 머리의 세대·가장 최근 세대는 제외, §4.13)를 지운다(beta.55). ⑦은 세대 고르기와
  삭제를 **한 문장**(`DELETE … WHERE updated_at < ? AND (restaurant_id, gen) IN (WITH … LIMIT 200)`, 바인딩 3개)으로 실행하고
  결과의 `orphanSegments`(지운 행 수)로 남는다.
  - **단계별 격리(beta.55, E-10)**: 각 단계는 따로 try/catch로 감싸진다. 한 단계가 실패해도 다음 단계는
    그대로 돌고, 실패한 단계 이름·메시지만 결과의 `errors` 배열에 담겨 `console.error`로 남는다(개인정보 없음).
    예전에는 한 단계가 던지면 그 뒤 단계(휴지통 비우기 등)가 그날 통째로 건너뛰어졌다. 서버는 zero-knowledge이며 원장 진실은
  항상 음식점 기기에 있으므로, 이 정리는 서버 보관 데이터를 줄이는 것일 뿐 데이터 손실이 아니다.
  - ①②⑤는 대상 id를 **`CLEANUP_CHUNK`개씩 묶어 `IN (...)` 배치 문**으로 실행한다(행마다 문장 2개를
    발행하던 구현과 결과는 동일하고 D1 왕복만 줄인다 — 만료 건이 몰린 날 cron이 폭주하지 않게).
  - ⚠️ `CLEANUP_CHUNK = 99`다(2026-09 수정). D1은 **문장당 바인딩 파라미터 100개**가 상한인데,
    ①의 만료 전이 문은 `SET processed_at=?`(1개) + `WHERE id IN (…)`(N개)를 함께 바인딩한다.
    100으로 두면 101개가 되어 **만료 건이 100건 이상 몰린 날 cron이 통째로 실패**한다. 99 + 1 = 100.
    목 하니스(`harness/phase2.e2e.mjs`)의 메모리 store가 이 상한을 재현 검사하므로 되돌리면 실패한다.
- **레이트 리밋(베스트 에포트)**: `CF-Connecting-IP`당 분당 60회로 per-isolate 메모리 Map을
  사용해 제한한다(초과 시 `429 {error:'rate_limited'}`). Cloudflare Workers는 요청마다 다른
  isolate로 라우팅될 수 있어 이 Map은 전역 카운터가 아니며 **완전한 보장이 아니다**. 운영에서는
  Cloudflare 대시보드의 Rate Limiting Rule(요청 기반, 전역 집계)을 **병행 적용**할 것을 권장한다.
  - **엔드포인트별 강화 한도(각각 독립 카운터)**: `GET /api/public-key`·`GET /api/registered-list`·
    `POST /api/challenge` = IP당 분당 20회, `GET /api/admin/stats`·`registry`·`actions`·`dashboard`·`POST /api/admin/deregister`·`dashboard/refresh` =
    **합산** 분당 10회(토큰 추측 방어 카운터 공유), `POST /api/admin/deregister`는 추가로 **시간당 10회** +
    **전역 24시간 20건**(`admin_action_log` 행수 — D1이라 isolate와 무관, §8.4),
    `POST /api/feedback` = 분당 5회, `POST /api/agency/request-otp` = **시간당 5회**(§4.4).
  - **미소비 챌린지 상한**: `POST /api/challenge`는 발급 전에 그 `restaurant_id`의 만료된
    챌린지를 지우고, 그래도 미만료 챌린지가 **5개**면 **가장 오래된 것을 지우고** 발급한다(beta.55 —
    예전에는 `429 {error:'too_many_challenges'}`로 거절해, 무인증 호출 5번으로 사장님 인증을 막을 수 있었다,
    §4.1). 행 수 상한(5)은 그대로라 저장 남용(무한 발급으로 `auth_challenge`를 부풀리기)은 여전히 막힌다.
  - **`GET /api/public-key`는 별도로 더 낮은 한도(IP당 분당 20회)를 추가 적용한다**(감사 항목
    3) — 이 엔드포인트는 업무용 연락처(카톡 링크·이메일)까지 노출하므로 대량 수집(크롤링)
    유인이 더 크다. 다만 이 역시 per-isolate 메모리 Map의 한계를 그대로 가지는 **베스트
    에포트일 뿐 완전한 방어가 아니다** — 공격자가 여러 IP/isolate로 분산하면 우회 가능하다.
    운영에서는 이 엔드포인트에 Cloudflare 대시보드 Rate Limiting Rule 또는 **Turnstile**을
    병행 적용할 것을 권장한다.

### 6.4 응답 보안 헤더

모든 API 응답(성공·오류·OPTIONS 프리플라이트 포함)에 아래 4개를 붙인다. `worker.js`의 응답 헬퍼
한 곳(`SECURITY_HEADERS` + `json()`)에서 나오므로 엔드포인트별로 빠질 수 없다.

| 헤더 | 값 | 이유 |
|---|---|---|
| `Cache-Control` | `no-store` | API 응답(수신함 요약 등)이 중간 캐시·브라우저 디스크에 남지 않게 |
| `X-Content-Type-Options` | `nosniff` | JSON을 다른 타입으로 해석시키는 스니핑 공격 차단 |
| `Referrer-Policy` | `no-referrer` | 쿼리(`restaurant_id`·`auth_token`)가 리퍼러로 외부에 새지 않게 |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | 평문 HTTP 다운그레이드 차단 |

CORS 헤더와는 독립이므로 **CORS 동작(화이트리스트 echo / Origin 없으면 헤더 생략)은 그대로**다.

## 7. 컴플라이언스

- **이 서버는 자금 이동·결제·정산 기능이 없으며, 앞으로도 추가하지 않는다.** 계좌번호·카드번호·
  이체 API 연동, 잔액 보관, 정산 자동화 등은 전자금융거래법(전금법) 상 별도 인허가가 필요한
  영역이므로 범위 밖이다. 이 서버가 하는 일은 오직 (1) 공개키 등록/조회, (2) 암호문 중계,
  (3) 소유 증명 인증, (4) 최소한의 집계(총액·인원수) 보관뿐이다.
- **암호문 외 개인정보를 저장하지 않는다.** 직원명·개인별 금액·전화번호는 서버 어디에도
  평문으로 존재하지 않는다(§0). 기관 OTP 인증의 이메일도 해시로만 남긴다(§4.3).
- **암호문은 수령 즉시 파기, 미수령 시 최대 72시간(3일) 후 자동 파기한다.** 비식별 요약
  (총액·인원·해시)만 30일 보관한다(§6). 무보관 모드("직접 전달")를 이용하면 명단이 서버에
  일절 저장되지 않는다(구현은 담당자 웹 클라이언트 측 — 서버 코드 변경 없음).
- 원장의 진실은 항상 음식점 기기에 있다(로컬 우선). 서버는 전송 중계와 백업 보관소일 뿐,
  권위 있는 원장이 아니다.

## 8. 비식별 집계 통계 · 관리자 API · 피드백

운영 현황 파악을 위해 **개인을 식별할 수 없는 집계·조직 정보만** 수집한다. 직원명·개인별
금액·전화번호·이메일 평문/해시는 이 통계 어디에도 저장하지 않는다(§0 불변식 유지). 통계
증가 로직은 모두 `try/catch`로 감싸 실패해도 본 기능이 깨지지 않게 하며, 개인정보를 로깅하지
않는다.

### 8.1 집계 대상 테이블 (모두 비개인)

- `seen_institution(name)` — 기관명(조직정보). 중복 없이 몇 개 기관이 사용했는지.
- `seen_department(key)` — "기관명부서명" 조합(조직정보). 부서 단위 사용 폭.
- `seen_restaurant(restaurant_id)` — 음식점 공개ID(LOCALDATA `mgtNo` — 공개값). 누적 등록 음식점 수.
- `stats_counter(name, count)` — 누적 카운터. `sends`(총 발송), `sends_YYYY-MM`(월별 발송),
  `registrations`(신규 등록), `searches`(검색), `members_total`(집계 인원 누적),
  `amount_total`(집계 금액 누적).
- `feedback(id, role, message, contact, created_at)` — 사용자 피드백(§8.3). 180일 후 TTL cron이 삭제(§6.3).
- `stats_counter`의 `otp_sent_YYYY-MM-DD` — OTP 이메일 일일 발송 건수(§4.4의 예산 검사에 사용).
  수신자 정보 없이 "그날 몇 통" 숫자만 남는 비식별 카운터다.
- `agency_keycheck(institution, department, restaurant_id, fingerprint, checked_at)` — 열쇠 지문 확인
  이력(§4.8). 조직정보·공개ID·공개키 지문·시각만 — 개인정보 없음. **TTL 정리 대상 아님(장기 보관).**

증가 시점(성공 시에만):
- `POST /api/submit` 성공: `seen_institution(institution)`·`seen_department(institution+department)`
  INSERT OR IGNORE, `sends`+1·`sends_${year_month}`+1·`members_total`+=member_count·
  `amount_total`+=total_amount. **직원명·개인별 금액은 저장하지 않고 summary의 집계값만 누적.**
- `POST /api/register-key` 신규 등록(기존에 없던 `restaurant_id`): `seen_restaurant` INSERT OR
  IGNORE, `registrations`+1. (다른 키로의 재등록·동일 키 재시도는 신규가 아니므로 카운트 안 함.)
- `GET /api/restaurants` 검색: `searches`+1.

### 8.2 관리자 통계 API

`GET /api/admin/stats`, 헤더 `X-Admin-Token`:
- `env.ADMIN_TOKEN`(wrangler secret) 미설정 → `503 {error:'admin_not_configured'}`(기능 잠금).
- 토큰 불일치 → `401 {error:'unauthorized'}`(상수시간 비교로 타이밍 공격 방어).
- 브루트포스 방어를 위해 IP당 분당 10회 별도 레이트리밋(`429 {error:'rate_limited'}`).
- 성공 시 JSON(개인정보 필드 없음):

```json
{
  "restaurants": { "current": 0, "total": 0 },
  "institutions_total": 0,
  "departments_total": 0,
  "sends": { "total": 0, "this_month": 0 },
  "pending": 0,
  "members_total": 0,
  "amount_total": 0,
  "feedback": [ { "role": "음식점", "message": "…", "contact": "…", "created_at": 0 } ]
}
```

- `restaurants.current` = `public_key_registry` 행수(현재 등록 유지 중), `restaurants.total` =
  `seen_restaurant` 행수(역대 누적, 해제해도 유지).
- `sends.this_month`는 **서버가 계산한 현재 UTC 연월**(`sends_YYYY-MM`) 카운터.
- `feedback`은 최근 50개, 최신순.
- `admin.html`은 앱 주소(`https://app.bapjangbu.com/docs/admin.html`)에서 서빙되며 그 출처가 `ALLOW_ORIGIN`에 있다(CORS는
  `X-Admin-Token` 헤더 허용).

### 8.3 피드백 수신 API

`POST /api/feedback` body `{role, message, contact?}`:
- `role`: `'음식점'|'기관'|'직원'|'기타'` 화이트리스트(그 외 `400 {error:'invalid_role'}`).
- `message`: 1~2000자 필수(범위 밖 `400 {error:'invalid_message'}`).
- `contact`: 선택, 0~200자(초과 `400 {error:'invalid_contact'}`).
- **전화번호 차단(불변식 4)**: `message`·`contact` 어느 쪽이든 휴대전화번호 패턴
  (`01[0-9]-?\d{3,4}-?\d{4}`)이 있으면 **저장하지 않고** `400 {error:'no_personal_info'}`.
  자유 입력은 사용자가 "연락처: 010-…"을 무심코 적기 가장 쉬운 창구라 서버에서 막는다.
  날짜(`2026-08-01`) 등 다른 숫자는 통과한다.
  **beta.60(S-D2, 결정 2)**: 운영자 메모와 같은 규칙(`hasPersonalContact`)으로 넓혔다 — 공백·점으로 끊은 휴대전화
  (`010 1234 5678`·`010.1234.5678`), 국가번호 표기(`+82 10-…`), **유선전화**(`02-123-4567`·`031)123-4567`·0으로 시작하는
  9~11자리 연속 숫자), **이메일 주소**도 같은 `400 {error:'no_personal_info'}`. 관리번호(`3040000-101-2017-00034`)·날짜·금액·
  버전 표기는 통과. 이미 저장된 행은 건드리지 않는다(180일 cron이 지운다).
- 스팸 방지로 IP당 분당 5회 레이트리밋(`429`). 성공 시 `200 {ok:true}`.
- **주의**: 자유 입력이므로 저장은 그대로 하되, 응답·서버 로그에 입력 내용을 반영하지 않는다.

### 8.4 운영자 등록 가게 관리 — 조회 · 30일 휴지통 처리 (2026-10)

`docs/admin.html`의 "등록 가게" 표와 [휴지통으로] 창이 쓰는 API. 인증·잠금은 §8.2와 같다
(`X-Admin-Token`, 미설정 `503 admin_not_configured`, 불일치 `401 unauthorized`, 상수시간 비교).

`GET /api/admin/registry` — `public_key_registry` 전 행(최신 등록순, 최대 500)을 **공개 정보만**으로:
`restaurant_id`·`restaurant_name`·`district`·`registered_at`·`deregistered_at`(활성이면 `null`)·
`purge_after`(휴지통이면 `deregistered_at+30일`)·`verified`·`has_contact`·`has_backup`(값이 아니라 boolean)·
`pending`(수신함과 같은 기준: PENDING + 72시간 이내)·`is_diag`(`__diag_` 접두 진단 행). 공개키·연락처 값·백업 내용은 싣지 않는다.

`POST /api/admin/deregister` body `{restaurant_id, confirm_id, reason_code, memo?}`:
- `confirm_id !== restaurant_id` → `400 {error:'confirm_mismatch'}`(운영자가 ID를 직접 입력하게 하는 확인 장치).
- `reason_code` ∈ `test`(테스트 등록)·`closed`(폐업)·`owner_request_verified`(사장님 요청·본인 확인 완료)·
  `squatting`(부당 선점), 그 밖 `400 {error:'invalid_reason'}`.
- `memo`(선택) 100자 초과 `400 {error:'invalid_memo'}`. 휴대전화(§8.3과 같은 패턴)·유선 번호·0으로 시작하는
  9~11자리 연속 숫자·이메일 모양이 있으면 `400 {error:'no_personal_info'}`(불변식 3·4). 관리번호
  (`3040000-101-2017-00034`)는 통과한다.
- 없는 가게 `404 {error:'not_found'}`. 이미 휴지통이면 `200 {ok:true, already_deregistered:true, …}` —
  **시각을 덮어쓰지 않는다**(30일 유예를 운영자가 늘리지 못하게) · 감사 행도 남기지 않는다.
- **효과는 `/api/deregister`와 똑같다**: `deregistered_at=now`만 기록(`WHERE deregistered_at IS NULL`).
  행·공개키·연락처·원장 백업·미수령 신청은 그대로이고 나머지는 §4.12가 그대로 적용된다(담당자에게 즉시
  '없는 가게', 원래 열쇠는 30일 안에 백업 되찾기·같은 키 재등록으로 되돌리기, 30일 뒤 cron 정리).
- 같은 배치로 `admin_action_log(id, action='deregister', restaurant_id, reason_code, memo, created_at)`를
  남긴다(실제로 휴지통에 넣었을 때만). **운영자 IP·이메일은 남기지 않는다.**
- 레이트리밋: §8.2 카운터(합산 분당 10회) + IP당 시간당 10회(`429 rate_limited`) + 전역 24시간 20건
  (`429 {error:'admin_daily_limit', max:20}`).

`GET /api/admin/actions?limit=50` — `admin_action_log` 최신순(1~200).

**일부러 없는 것**(운영 런북 §12 "하지 말 것"): 하드 삭제, 되돌리기(재활성), 공개키 지정·교체, 무인증 경로.
**`ADMIN_TOKEN`이 새면(정확한 범위, beta.55에서 고쳐 씀)**: 이 경로로 직접 할 수 있는 것은 하루 20곳을
휴지통에 넣는 것이다. 예전 문서는 "가게 가로채기·백업 삭제로는 이어지지 않는다"고 적었지만 사실이 아니었다 —
휴지통 가게는 **아무 열쇠로나 선착순 인수**(§4.12)되고 그 순간 옛 원장 백업이 지워졌으므로, 토큰 유출 →
휴지통 → 공격자 열쇠로 인수 → 백업 삭제가 한 번에 가능했다. beta.55부터는 ① 운영자가 휴지통에 넣은 가게는
**7일간 다른 열쇠로 인수할 수 없고**(`takeover_locked`) 그동안 원래 열쇠를 가진 기기는 같은 키 재등록으로
즉시 되살린다 ② 인수가 일어나도 **옛 백업은 30일 남는다**(새 주인에게는 숨김, 운영자 수작업 복구 가능).
남는 위험: 원래 사장님이 7일 안에 앱을 열지 않으면 그 뒤에는 인수될 수 있다(그때도 백업은 30일 남는다).
즉시 삭제가 꼭 필요한 예외는 터미널 수작업으로만 한다(런북 §12).

⚠️ **부당 선점의 한계**: 재활성은 "같은 공개키 = 같은 기기"로 인증 없이 되므로, 선점한 쪽이 자기 열쇠로
다시 `register-key`하면 되살아난다. 휴지통 처리 직후 **진짜 사장님이 다른 열쇠로 먼저 등록**해야
(선착순 인수, §4.12) 선점이 끝난다.

### 8.5 운영자 대시보드 — 주간 스냅샷 (2026-11-29)

`docs/admin.html`의 대시보드 구역이 쓰는 API. 인증·잠금·레이트리밋은 §8.2와 같다(`X-Admin-Token`, 미설정 `503 admin_not_configured`,
불일치 `401 unauthorized`, 상수시간 비교, 운영자 합산 카운터 분당 10회). CORS는 기존 허용 목록 그대로(`GET,POST,OPTIONS` ·
`X-Admin-Token` 머리 — `https://app.bapjangbu.com`이 `ALLOW_ORIGIN`에 있다). 응답에 보안 머리(`no-store` 등) 공통.

**저장**: 표 `admin_snapshot(taken_at INTEGER PRIMARY KEY, kind TEXT, data TEXT)`(기존 DB는 `migrations-2026-11c.sql` 문 1).
`kind` = `weekly`(일일 정리 회차 ⑨에서 조건부, 2년 보관) | `manual`([지금 갱신]·첫 GET, **가장 최근 한 건만** — 새로 만들 때 같은 배치로 예전 manual 삭제).
명단 요약(`deposit_summary`)은 처리 30일 뒤 지워지므로 스냅샷이 쌓여야 주별 추이가 남는다.

**표가 없을 때(배포 순서가 어긋난 경우)**: 두 길 모두 인증 뒤 `503 {error:'dashboard_not_ready'}`, cron ⑨는 조용히 건너뜀, **다른 API 무영향**
(새 표를 읽는 곳은 이 두 길과 cron ⑨뿐이다). 토큰 없는 호출은 표 유무와 관계없이 401.

**스냅샷 JSON(v1)** — 집계 숫자와 공개 정보(가게 관리번호·상호·관할)만. 직원명·개인 금액·전화·이메일(해시 포함)·토큰·공개키·암호문·
기관/부서 **이름**·인증 도메인 이름·의견 본문은 담지 않는다(불변식 3 — 하니스가 심은 문자열로 고정). 서버는 그런 열을 SELECT하지도 않는다
(기관·부서는 `COUNT(DISTINCT …)`, 암호문은 `length()`만).
```
{ v:1, taken_at, kind,
  stores:{active, verified, unverified, trashed, new7, new30, with_backup, with_sigs, backup_fresh, backup_stale, backup_old, no_backup,
          by_region:[{name, count}]≤10},
  stale:[{id, name, last_backup_at|null}]≤20,
  rosters:{d7:{submitted, approved, rejected, expired, pending, headcount, amount}, d30:{…}, pending_now, pending_over48h,
           approve_median_h|null, institutions30, departments30},
  totals:{restaurants:{current,total}, institutions_total, departments_total, sends:{total,this_month}, pending, members_total, amount_total},
  agency:{tokens_active, domains_active, otp_today, otp_7d, otp_max_day_7d, otp_month, otp_budget|null},
  storage:{db_bytes|null, db_limit_bytes:500000000,
           rows:{registry, summaries, blobs, backups, backup_segs, sig_segs, archives, tokens, consent, feedback, snapshots},
           backup_chars, sig_chars,
           backup_total_chars, backup_total_max_chars, backup_total_ratio|null, backup_total_warn, backup_store_max_chars},   // 2026-12
  feedback:{d7, total}, admin_actions30, diag_rows,
  security:{register_today, register_daily_max, legacy_origin_days_7d},   // 2026-12
  per_store:[{id, name, district|null, registered_at, verified, last_backup_at|null, ledger_chars, sig_chars, sub7, appr7, pending}]≤300,
  per_store_more? }   // 2차(2026-11-29 오후) — 가게별 주간 자료. per_store_more는 300곳을 넘을 때만(넘친 수)
```
정의(시각은 스냅샷 시각 `taken_at` 기준):
- 진단 id(`__diag_` 접두)는 가게 숫자·명단 숫자 **모두에서 빼고** `diag_rows`(진단 등록 행 수, 휴지통 포함)로만 센다.
  `active` = 휴지통 아님, `trashed` = 휴지통, `verified`/`unverified` = active 중 `verified` 1/0, `new7`·`new30` = active 중 `registered_at`이 7·30일 안.
- `with_backup` = active 중 **지금 주인의** 백업 머리가 있는 가게(인수 전 옛 백업 `updated_at < taken_over_at`은 없음으로 — `/api/admin/registry`의
  `has_backup`과 같은 기준). `with_sigs` = 그중 **머리의 세대**에 `seg_no >= 500` 조각이 있는 가게. 백업 신선도: `backup_fresh` 마지막 백업 8일 이내,
  `backup_stale` 8~30일, `backup_old` 30일 초과, `no_backup` 머리 없음 — **넷의 합 = active**. `by_region` = active의 `district` 상위 10(관할 없음 제외).
- `stale` = active 중 `backup_stale`·`backup_old` 가게(마지막 백업 오래된 순) 뒤에 `no_backup`이면서 등록 8일 넘은 가게(등록 오래된 순), 합쳐 20개까지.
- `rosters`(진단 가게 제외): `d7`/`d30` = 접수(`created_at`)가 지난 7·30일인 건의 개수와 **지금 상태별** 개수, `headcount`·`amount` = 그 건들의
  `member_count`·`total_amount` 합(상태 무관). `pending_now` = 지금 `PENDING`, `pending_over48h` = 그중 접수 48시간 초과(72시간 만료 임박).
  `approve_median_h` = 접수가 지난 30일인 `APPROVED` 건의 접수→승인 시간 중앙값(시간, 소수 1자리, 없으면 `null`). `institutions30`·`departments30` = 지난 30일 기관·
  (기관,부서) 개수. 요약은 처리 30일 뒤 지워지므로 "서버에 남아 있는 것" 기준이다.
- `totals` = `/api/admin/stats`의 누적 값 그대로(진단 포함 — 같은 정의), 단 `feedback[]` 본문 목록은 넣지 않는다.
- `agency`: 만료 전 `agency_token` 수와 그 `email_domain` 개수(이름은 넣지 않음), 인증 메일 일 카운터(`stats_counter`의 `otp_sent_YYYY-MM-DD`, **UTC 날짜**):
  오늘·지난 7일(오늘 포함) 합·그 7일의 하루 최대·이번 달(UTC) 합, `otp_budget` = `OTP_DAILY_BUDGET`(기본 80, 숫자가 아니면 `null`).
- `storage.db_bytes` = D1 결과 `meta.size_after`("the size of the database after the query is successfully applied" — Cloudflare D1 Worker API
  return object 문서, 읽기 문장에도 실림). 값이 없으면 `null`(0이 아님). `rows.backups` = 머리 행, `backup_segs` = 장부 조각(0~499) 행,
  `sig_segs` = 서명 조각(500~999) 행, `archives` = 보관 칸 머리 행, `tokens` = 만료 포함 토큰 행. `backup_chars` = 머리 + 장부 조각 글자 수, `sig_chars` = 서명 조각 글자 수.
  `rows.snapshots` = 이 스냅샷을 만들기 **직전**의 행 수.
  **2026-12**: `backup_total_chars` = 머리 + 장부·서명 조각 + 보관 칸(머리·조각) 글자 수(쓰기 상한 `BACKUP_TOTAL_MAX_CHARS`와 같은 정의),
  `backup_total_max_chars` = 그 상한(기본 3억), `backup_total_ratio` = 둘의 비(소수 4자리, 상한이 0이면 `null`), `backup_total_warn` = 비가 0.7 이상,
  `backup_store_max_chars` = 실존 확인 가게 하나의 상한(기본 6,000만). 운영 화면 "지금 볼 것"은 `backup_total_warn`이 참이면 한 줄.
- `security`(2026-12): `register_today` = 오늘(UTC) 새로 만든 가게 수(`reg_new_YYYY-MM-DD`), `register_daily_max` = 하루 상한,
  `legacy_origin_days_7d` = 지난 7일 중 옛 출처(`https://nulmaru.github.io`) 요청이 있던 날 수(0~7).
- `feedback.d7` = 지난 7일 의견 수, `admin_actions30` = 지난 30일 운영자 조치 수.
- `per_store`(2차) = active·진단 아닌 가게마다 한 항목, 관리번호(`id`) 오름차순. 300곳을 넘으면 등록 오래된 순 300곳(그다음 관리번호 순)과
  최상위 `per_store_more`(넘친 수). 서버가 가게별로 볼 수 있는 것은 **서버 백업(시각·크기)과 명단 건수뿐**이다(거래·금액은 암호문 안).
  `last_backup_at` = `stores`·`stale`과 같은 기준(지금 주인의 머리, 인수 전 옛 백업은 `null`). `ledger_chars` = 지금 머리 **세대**의 장부 조각
  (`seg_no < 500`) `length(blob)` 합 — 머리 자체는 뺀다(시각이 들어 있어 길이가 흔들린다), `sig_chars` = 같은 세대의 서명 조각(`>= 500`) 합.
  백업이 없으면 둘 다 0. 다른 세대·인수 전 주인의 조각은 세지 않는다. `sub7` = 접수가 지난 7일인 명단 건수, `appr7` = 그중 지금 `APPROVED`,
  `pending` = 지금 `PENDING` 건수. **가게별 인원수·금액은 넣지 않는다**(방침 제3조: 요약은 처리 후 30일 — 가게별 주간 금액은 사실상 명단 한 건의
  요약이 된다). `district`는 앞뒤 공백을 떼고 빈 값은 `null`.

**`GET /api/admin/dashboard`** → `200 {snapshot, history, store_series, weekly_due_at, server_time, refreshed}`:
- `snapshot` = 가장 최근 스냅샷(종류 무관). 하나도 없으면 그 자리에서 `manual`을 만들어 저장하고 준다(`refreshed:true`).
- `history` = `weekly`를 오래된 순으로 최대 52개 + (가장 최근 스냅샷이 `manual`이면) 그것을 마지막에. 항목은
  `{taken_at, kind, stores_active, stores_verified, with_backup, with_sigs, submitted7, headcount7, amount7, otp_7d, db_bytes}`. 깨진 행은 건너뛴다.
- `store_series`(2차) = 가게별 시계열 `{points:[{taken_at, kind}], stores:[{id, name, district, registered_at, verified, s:[…]}]}`.
  `points` = 최근 `weekly` 최대 26개(오래된 순, 깨진 행 제외) + (가장 최근 스냅샷이 `manual`이면) 그것을 마지막에. `stores` = **가장 최근 스냅샷의
  `per_store`에 있는 가게**(지금 등록된 가게, 같은 순서). `s`는 `points`와 같은 길이·순서이고 각 칸은
  `{backup_at, ledger_chars, sig_chars, sub7, appr7, pending}`(그 시점 `per_store`의 `last_backup_at`… 그대로) 또는 `null`(그 시점 스냅샷에 가게가
  없었거나, `per_store`가 없는 옛 스냅샷). 응답 조립은 `history`를 위해 이미 읽은 weekly 행을 다시 쓴다(D1 호출 추가 없음).
- `weekly_due_at` = 다음 weekly 예정 시각(추정): 마지막 weekly + 6일 20시간 뒤 첫 일일 회차(UTC 18:17), weekly가 없으면 다음 일일 회차.
- `server_time` = 서버 시각(ms). `refreshed` = 이번 호출이 새 스냅샷을 만들었는가(계약서 밖의 추가 필드 — 화면 안내용).

**`POST /api/admin/dashboard/refresh`** → 같은 모양. 가장 최근 스냅샷이 30초 안이면 새로 만들지 않고 그것을(`refreshed:false`), 아니면 새 `manual`(`refreshed:true`).

**D1 비용**: 스냅샷 하나 = 읽기 문장 8개를 **한 batch**(D1 호출 1회·한 시점) + 쓰기 batch 1회(저장 + 예전 manual 삭제). 표 전체를 한 번씩 훑는
집계라 읽는 행은 대략 `3×가게 + 2×명단요약 + 3×조각 행(문장 8이 조각마다 머리·등록 행을 기본키로 찾는다) + 머리 행 + 표별 COUNT(각 표 행 수)`
— 가게 300곳·조각 1.2만 행·요약 1,800·동의 3,000 가정에서 약 5만 행(무료 플랜 하루 500만 행의 1%). 가게별 자료(`per_store`)는 문장 2(명단 요약에
`restaurant_id`)와 문장 8(가게·장부/서명·머리 세대 여부로 GROUP BY)에서 함께 나오므로 **문장 수는 8개 그대로**다. GET은 최근 스냅샷 1행 +
weekly 최대 52행. 크기: 스냅샷 한 행에 `per_store`가 가게당 약 200바이트(300곳이면 약 60KB), `store_series` 응답은 가게 300곳 × 27점이면 약 0.7MB.

## 7.4 공공데이터 API 한글 조건 장애 (2026-08-08 확인 → 2026-11-14 복구 확인)

> **2026-11-14 밤 실측(키로 직접 호출 52회 + 라이브 앱 재현 4회):**
> - **한글 조건이 다시 된다** — `cond[BPLC_NM::LIKE]=김밥` 29,662건, `cond[ROAD_NM_ADDR::LIKE]=아차산로 355` 19건.
>   언제 고쳐졌는지는 모른다(포털의 이 API 수정일은 2026-08-25). 아래 우회 설계는 그대로 두었다(다시 깨져도 동작).
> - **응답이 느리다** — 인증 오류 응답은 0.2초인데 정상 조회는 한 건에 5.7~41초(15초 안 절반, 25초 안 약 90%).
>   조건·행 수와 무관하다(명세에 있는 조건이든 아니든 같다). 이 API는 행안부 공지 "장애 예방 점검"(2026-11-09 18~22시,
>   지방행정인허가 195종+생활편의 14종, 문의 02-2031-9523·02-2195-1080)의 대상 목록에 들어 있다 — 인과는 확인 못 함.
>   대응: 서버 대기 한도 15초(beta.56) + 새 앱의 `wait=long` 25초·첫 검색 재시도 3회(beta.57).
> - **우리가 쓰는 `cond[ROAD_NM_ZIP::EQ]`·`cond[MNG_NO::EQ]`는 포털 명세(data.go.kr/data/15154916)의 조건 목록에 없다.**
>   지금은 정상 동작하지만 문서로 보장된 조건이 아니다. 명세에 있는 조건: `LCPMT_YMD`(GTE/LT)·`SALS_STTS_CD::EQ`·
>   `BPLC_NM::LIKE`·`ROAD_NM_ADDR::LIKE`·`DAT_UPDT_PNT`(GTE/LT)·`OPN_ATMY_GRP_CD::EQ`.


data.go.kr **행정안전부_식품_일반음식점 조회서비스**(`apis.data.go.kr/1741000/general_restaurants/info`)가
**조건값에 한글이 들어가면 언제나 0건**을 돌려준다. 우리 쪽 문제가 아님을 다음으로 확인했다.

- `cond[BPLC_NM::LIKE]=김밥` → `resultCode "0"`(정상) + `totalCount 0`.
  UTF-8·EUC-KR·이중 인코딩·소문자 퍼센트 표기 모두 동일.
- 같은 조건에 **ASCII 값**(`cond[BPLC_NM::LIKE]=1`)을 주면 정상(23,661건). 상호 아닌 다른 한글 필드
  (`cond[ROAD_NM_ADDR::LIKE]=광진`, `cond[BZSTAT_SE_NM::EQ]=기타`)도 똑같이 0건 — **필드가 아니라
  값의 한글 여부**가 갈림선이다.
- 지역코드(`cond[OPN_ATMY_GRP_CD::EQ]=3040000`, 18,284건)·우편번호(`cond[ROAD_NM_ZIP::EQ]=05021`,
  149건)·관리번호(`cond[MNG_NO::EQ]`, 1건)는 ASCII라 정상 동작한다. 연산자는 `::EQ`/`::LIKE`만 유효
  (`::CONTAIN` 등은 HTTP_ERROR), `numOfRows`는 500·1000을 넣어도 **100이 상한**이다.

**우회 설계(현재 구현):** 상호(한글)는 서버가 후보를 받아 **우리 코드에서** 부분일치로 거른다.
후보를 좁히는 키는 ASCII인 우편번호(`zip`)·지역코드(`region`)다. 상호 조건은 요청에 그대로 남겨
두므로 **상대가 고치면 자동으로 예전 성능으로 복귀**한다(코드 변경 불필요).

**재확인 방법:** `curl "https://prepaid-relay.sulsul-plus.workers.dev/api/restaurants?q=김밥"` 이
0건이 아니게 되면 복구된 것이다. 복구 후에도 우편번호 경로는 유지한다(더 정확한 검색 수단).

**동 이름 보조 경로(2026-08-09, beta.36):** 사장님이 우편번호를 모를 때를 위해 앱이
"광진구 구의동" 같은 동 이름을 정적 zipmap(`zipmap/…`, 우체국 우편번호 DB에서 생성)으로 우편번호
목록으로 바꿔 이 `?zip=` 검색을 구역별로 순회한다(클라이언트 전용 — 서버 계약 무변경).
probe(`server/probe-emd.mjs`) 실측 결과 공공 API 응답·조건에 법정동 코드 필드가 없어
동코드 직접 조회는 불가능하다.

**앱 화면의 우편번호 칸 삭제(2026-11-22, beta.60):** 음식점 앱은 가게 찾기 화면(처음 설정 1/3·설정의 가게
찾기 창)에 **우편번호 칸을 두지 않는다** — 칸은 가게 이름·지역(구·군과 동) 두 개다. `?zip=`은 위 동네 순회가
내부에서 쓴다(서버 계약 무변경). 담당자 웹 '이름으로 검색'과 직원 앱 검색은 우편번호 입력을 그대로 받는다.

## 10. 서비스 종료 응답(`service_ended`) — **앱 준비됨, 종료판 워커 파일 있음(배포하지 않음)** (2026-12, 1.0 시험판)

> 지금 라이브 서버에는 이 응답이 **없다**. 음식점 앱(1.0 시험판 `1.0.0-beta.66` 이상)이 이 응답을 알아듣도록 먼저 준비해 두었고,
> "종료판" 워커는 `server/ended/worker.js` + `server/ended/wrangler.ended.toml`로 만들어 두었다(**배포하지 않는다**). 설정 파일 이름이 `wrangler.toml`이
> 아니어서 그 폴더에서 그냥 `wrangler deploy`를 해도 종료판은 올라가지 않는다. 서버 기능을 실제로 끝내기로 결정하면 `ENDED_AT`을 채워
> `cd server/ended && npx wrangler deploy -c wrangler.ended.toml`로 배포한다(절차는 `docs/handover/07-deploy-runbook.md` §14).
> `phase2.e2e.mjs`의 `[종료판]` 묶음이 아래 계약(모든 경로·메서드 410 + 정확한 본문·머리글, OPTIONS 204)을 고정한다.

서버 기능을 끝낼 때 중계 서버는 "종료판" 워커로 바뀐다. 종료판은 D1·secret에 접근하지 않고, **모든 `/api/*` 경로·메서드·본문에 같은 답**을 준다.

- `OPTIONS` → `204`, 머리글 `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Auth-Token, X-Agency-Token`, `Access-Control-Max-Age: 86400`.
- 그 밖 → `410 Gone`, `Content-Type: application/json; charset=utf-8`, `Access-Control-Allow-Origin: *`, `Cache-Control: no-store`, 본문 `{"error":"service_ended","ended_at":"YYYY-MM-DD"}`(그 밖의 필드 없음 — 사람 말 문장은 앱·웹이 만든다).
- **절대 주지 않는 답**: 모든 2xx(특히 `/api/registered`의 `200 []` — beta.63 이후 앱이 "가게 등록이 해제되어 있어요 [다시 등록하기]"를 띄운다; `/api/inbox-count`의 `200 {count:0}`), 401·403·404(앱이 "가게 확인 실패"·"등록을 찾지 못했어요"로 엉뚱한 곳을 가리킨다), 429(재시도를 부른다), 3xx·HTML 본문, CORS 머리글이 없는 응답(브라우저가 상태 코드를 숨겨 앱은 '와이파이 문제'로만 본다), 5xx.
- 해석(1.0 이상): `410`이고 본문 `error==="service_ended"`일 때만 종료로 본다. 410이라도 본문이 다르면 일반 오류.
- 종료판의 `ENDED_AT`이 비었거나 날짜 꼴이 아니면 본문은 `{"error":"service_ended"}`(`ended_at` 없음)다 — 날짜를 지어내지 않는다. 앱·웹은 `ended_at`이 없으면 날짜 없는 문구를 쓴다.
- 워커를 지우거나 계정이 닫히면 이 계약을 지킬 수 없다 — 종료 뒤에도 Cloudflare 계정과 `workers.dev` 이름, 도메인·앱 주소는 유지한다.

**앱 쪽 처리(1.0 시험판에 들어 있음)**: `relayFetch`가 410 본문을 읽어 `error==="service_ended"`면 `meta.serverEnded={at,on:ended_at,checkedAt}`를 세운다(응답은 호출부에 그대로 돌려준다). 그 뒤로는 `relayFetch` 입구가 네트워크 없이 `service_ended`를 던진다(서버 호출 0). 잘못 나간 410에 대비해, 앱 판 상수 종료일이 지나지 않았으면 `checkedAt`에서 7일 뒤 `GET /api/registered?ids=__diag_alive` 한 번으로 다시 묻고 `200` + 배열이면 종료 표지를 지운다 — **그래서 종료판은 이 조회에도 410을 줘야 하고, 정상 서버는 이 조회에 `200 []`(등록된 적 없는 id)를 준다**. 앱 판 상수 `SERVER_END={notice,end}`(한국 날짜)로도 같은 종료 상태가 된다 — 담당자 웹도 같은 값.

**옛 판(beta.65 이하)이 410을 받으면** — 1.0이 종료 전에 퍼져 있어야 하는 이유:

| 자리 | beta.65의 모습 |
|---|---|
| 홈 칩 | "공공기관 명단 받는 중" 그대로(`checkServerReg`는 `!r.ok`면 판정 안 함) |
| 📩 | 4xx는 조용히 넘김 → 마지막 건수 그대로. 누르면 "신청을 불러오지 못했어요" + 기본 문구 |
| 서버 백업 | 챌린지 410 → 코드 `service_ended`(문구 없음) → "⚠ 서버 백업이 안 됐어요 / 잠시 뒤 다시 해 주세요. — 인터넷을 연결하고…", 8일 뒤부터 홈 배너가 앱을 열 때마다 |
| 가게 찾기 | 색인 길은 정상, 이름만 찾기는 "가게 목록을 불러오지 못했어요. 와이파이…" |
| 등록·중단·연락처 | "…실패했어요. 인터넷 연결을 확인하고…" |
| 장부 쓰기·파일 백업·파일 되찾기 | 영향 없음 |

→ 종료 절차의 D-60 이전에 1.0(이 처리가 든 판)이 배포돼 있어야 한다. 앱 화면은 네트워크 우선이라 온라인으로 한 번 연 기기는 새 판을 받는다.

## 9. 변경 이력 (서버 계약)

| 버전 | 날짜 | 계약 변경 | 마이그레이션 |
|---|---|---|---|
| 챌린지 토큰 모양 고정 | 2026-12 | 계약 문장만 추가(코드 무변경): 챌린지·보관 칸 챌린지 토큰은 32바이트 난수의 표준 base64(44자, 끝 `=`) — 1.0 이상 앱이 이 모양만 돌려보낸다(§4.1). 하니스가 메모리·D1에서 고정 | 없음 |
| 보안 수정(서버) | 2026-12 | §4.15 한눈에 — ① 식별번호 형식(`invalid_restaurant_id`, 읽기는 없는 가게와 같은 답) ② 저장 상한(가게당 머리 포함·실존 확인 가게 6,000만 자, 전체 3억 자 `507 backup_storage_full`, 새 가게 하루 100 `register_daily_limit`) ③ 새 열쇠는 공개 지수 65537·2048비트 이상 ④ 수신함 (가게, 도메인) 10건·가게 60건·토큰 하루 200건(`submit_daily_limit`) ⑤ 지문 확인 기록 사람 단위(`mine`·`key_hash`·`confirmed_at`·`registered_at` 추가, §4.8) ⑥ 인증 메일 소문자 해시·주소당 하루 5통 ⑦ 이름 칸 연락처 필터(`pii_in_field`)·NFKC ⑧ `inbox-count`에 `registered` ⑨ 카페·빵집 실존 확인(104·121) ⑩ 깨진 JSON `400 invalid_json`·dev 모드 로컬 한정·의견 하루 200 ⑪ 종료판 워커 파일(§10, 배포 안 함 — `wrangler.ended.toml`, `ENDED_AT`이 없으면 `ended_at` 없이). **보완(V1)**: 전체 합계를 쓰기·지우기 배치 안에서 고침, IP당 하루 새 가게 5·진단 id 20(`scope:'ip'\|'all'`), 수신함 상한 보낸 사람 10·조직 도메인 30·가게 60(`scope:'sender'\|'domain'\|'store'`), 가게 이름 칸은 등록 상호면 필터 건너뜀, 정규 DER만, 필터 표기 추가. **기존 응답 필드·코드는 그대로**(더하기만 — 하니스 '옛 클라이언트 호환' 묶음) | **`migrations-2026-12.sql`**(신규) 6문(`agency_keycheck_person` 표·인덱스, `seen_*.last_seen_at` 3, `deposit_summary.sender_key`) — `--command` 한 문장씩. 표·컬럼이 없어도 새 서버는 예전 모양으로 물러나 동작 |
| 1.0 시험판 | 2026-12 | **서버 계약 무변경(코드·스키마 그대로)**. 서비스 종료 응답 `410 {"error":"service_ended","ended_at"}` 계약을 문서로만 추가(§10) — **앱은 준비됨(1.0 시험판이 해석), 서버 종료판 워커는 구현 예정**. 앱 쪽 변화: 약관 판(`TERMS_VER`)이 기기에 동의한 판과 다르면 앱이 서버 호출을 멈춘다(서버는 모름 — 등록·인증·쓰기 요청이 동의할 때까지 오지 않을 뿐), 새 명단 확인(`/api/inbox-count`)이 하루 한 번 + 사장님이 볼 때로 줄어든다(같은 엔드포인트·같은 응답). `inbox-count` 답의 `registered` 추가 필드는 앱이 있으면 읽고 없으면 무시 — 서버 쪽 추가는 다음 서버 작업 | 없음. 배포는 앱·문서·담당자 웹·홈페이지 |
| admin-dash | 2026-11-29 | 운영자 대시보드: `GET /api/admin/dashboard`·`POST /api/admin/dashboard/refresh` 신설(§8.5), 일일 정리 회차 ⑨ 주간 스냅샷(§6.3). 기존 계약 무변경(`/api/admin/stats` 응답 그대로). 앱 버전 변화 없음 | **`migrations-2026-11c.sql`**(신규 파일) 문 1(`admin_snapshot`) — `--command`. 표가 없어도 새 서버는 대시보드 길만 503 |
| beta.62 | 2026-11 | **서버 계약 무변경**(코드·스키마 그대로). 클라이언트 약속만 추가: 서명 조각을 같은 세대의 `seg_no` 500~999에, 머리(`v:2`)의 추가 필드 `sigSegs:[{n,ph,count}]`, `seg_count`는 장부 조각만(§4.13 "서명 조각"). 예전 앱은 `sigSegs`를 무시한다 | 없음. 배포는 음식점 앱만 |
| beta.61 | 2026-11 | ① 기관 토큰 수명 24시간 → **90일, 인증한 때부터 고정**(`AGENCY_TOKEN_TTL_MS`, 쓸 때마다 늘지 않음 — §4.4). ② `POST /api/agency/logout` 신설(헤더 `X-Agency-Token`, 언제나 `200 {ok:true}` — 멱등, 그 토큰 행만 삭제, §4.4). 예전 담당자 웹은 그대로 동작(토큰을 더 오래 쓸 수 있을 뿐) | 없음(스키마 무변경). 배포 순서: 서버 → 담당자 웹 |
| beta.60 | 2026-11 | ① 휴지통 cron이 삭제 시점에 상태를 다시 확인(S-4, §4.12). ② 인수 때 옛 백업+옛 공개키를 **보관 칸**으로, 옛 열쇠 읽기 전용 `/api/ledger-archive/{challenge,get,seg/get,seg/list}` 신설·cron ⑧(S-5, §4.14). ③ 챌린지를 발급 키에 결속 + 키 교체·인수 때 미사용 챌린지 삭제(S-6, §4.1). ④ 인수·되돌리기·키 교체를 처음 읽은 상태 조건부로 — `409 takeover_conflict`·`state_conflict`(S-7). ⑤ 같은 키 되돌리기에 소유 증명(토큰 없으면 구버전 호환 — 상호·관할 그대로·운영자 휴지통 아님만, `REACTIVATE_COMPAT`), 상호 변경 시 실존 재대조(S-8, §4.12). ⑥ 머리 교체는 15분 넘게 조용한 세대만 지움 + 선택 `seg_count` 검증 `409 segments_missing`(S-9, §4.13). ⑦ 빈 상호 등록 `400 store_name_required`, 미확인·진단 가게 조각 할당량 `backup_quota_exceeded`(S-10). ⑧ OTP 예산 원자 예약·확인된 실패만 환원·저장소 오류면 미발송(S-11, §4.4). ⑨ 지문 확인 기록 도메인별 저장(S-12, §4.8). ⑩ 승인·거절 전이+삭제 한 트랜잭션, 409 재시도도 남은 암호문 삭제(S-13, §6.1). ⑪ cron 매시(만료만) + UTC 18시 일일 정리(S-14, §6.2·§6.3). ⑫ 의견함 개인정보 차단 확대(S-D2, §8.3) | **`migrations-2026-11b.sql`**(신규 파일) 문 1(`ALTER … auth_challenge ADD COLUMN pk`)·문 2~6(보관 칸 3표 + 인덱스 2)·문 7(`agency_keycheck_dom`) — 문 단위 `--command`, **일곱 문 모두 서버 배포 전에** |
| beta.55 | 2026-11 | ① **조각 백업**: `POST /api/ledger-backup/seg`·`/seg/get`·`/seg/list` 신설, `/api/ledger-backup`에 선택 필드 `gen`(머리 저장과 같은 배치로 다른 세대 조각 삭제), `/delete`·휴지통 cron이 조각도 삭제(§4.13). ② 인수 때 옛 백업을 **지우지 않음**(`taken_over_at`으로 숨김, 30일 뒤 cron ⑥) + 운영자 휴지통 가게 **7일 인수 잠금** `409 takeover_locked` + `400 invalid_public_key`(§4.12). ③ 챌린지 상한에서 429 대신 가장 오래된 것 교체(§4.1). ④ OTP 시도 원자 증가(§4.4). ⑤ `/api/submit` 활성 가게 확인 `404 not_registered`·미수령 상한 `429 too_many_pending`, `/api/inbox` 최대 50건(§4.7·§4.9). ⑥ OTP `rate_limited`에 `scope`·`retry_after_s` 추가(기존 필드 유지, §4.4). ⑦ keycheck 지문 변경 시 `confirm_change` 필요 `409 fingerprint_changed`(§4.8). ⑧ cron 단계별 격리 `errors`(§6.3), 진단 id 제외를 `substr`로(LIKE 와일드카드 수정). ⑨ **고아 조각 정리**: cron ⑦(14일) + 업로드 중 상한에서 24시간 지난 고아 세대 비우기, `too_many_segments`에 `reason`(`recent_orphans`+`retry_after_s` / `full`) 추가(기존 필드 유지, §4.13), 머리의 세대를 지키려고 `ledger_backup.gen` 저장(서버 내부용 — 응답 무변경) | **`migrations-2026-11.sql`**(신규 파일) 문 1(`ledger_backup_seg`)·문 2(`ALTER … public_key_registry ADD COLUMN taken_over_at`)·문 3(`ALTER … ledger_backup ADD COLUMN gen`) — 문 단위 `--command`, **세 문 모두 서버 배포 전에** |
| admin | 2026-10 | 운영자 등록 가게 관리: `GET /api/admin/registry`·`POST /api/admin/deregister`(30일 휴지통, 효과는 `/api/deregister`와 동일)·`GET /api/admin/actions`(§8.4). 기존 계약 무변경 | **`migrations-2026-10.sql`**(신규 파일) 문 1~2(`admin_action_log` + 인덱스) — 문 단위 `--command` |
| beta.48 | 2026-09 | ① `/api/submit`에 **접수번호 `submission_id`**(선택) 추가 — 멱등 키가 `batch_hash`에서 `dedupe_key`로 바뀜(§4.7). ② 제출 **원자 저장**(summary+blob+consent 한 트랜잭션) + **고아 요약 복구** `repaired:true`(§4.7). ③ `blob.ciphertext` **필드 화이트리스트**(§2.1). ④ 등록 해제 = **30일 휴지통**, `deregister` 응답에 `backup_kept_until`, 같은 키 재등록 시 `reactivated:true`(§4.12). ⑤ 같은 키 재등록의 **district 변경에 소유 증명 필요**(저장값이 있고 다를 때만, §4.6). ⑥ `keychecks` 조회의 **인증 도메인 결속**(§4.8). ⑦ 직접 전달 파일·QR에 `transfer_id`(§2.2, 클라이언트 계약). ⑧ cron `CLEANUP_CHUNK` 100 → **99**(D1 바인딩 상한, §6.3) | **`migrations-2026-09.sql`**(신규 파일, append-only) 문 1~7 — 문 단위 `--command` 실행. 문 2(백필)는 문 4(UNIQUE 인덱스)보다 먼저 |
| beta.31~35 | 2026-08 | 인증 도메인 전달(`agency_domain`, §4.11), 열쇠 지문 확인(`agency_keycheck`, §4.8), 등록 실존 대조(`verified`, §4.10), `/api/inbox` 소유 증명 필수·`batch_hash` 제거(§4.9), 이메일 해시 pepper(§4.4), `/api/restaurants?zip=`(§7.4) | `migrations-2026-08.sql` 문 1~5 |
| beta.26~30 | 2026-07~08 | 관할 지역 `district`·`/api/registered-list` 정확 일치(§4.6), 제출 멱등 응답 `deduped`(§4.7), 기관 이메일 해시 저장(§4.4), 보존 기간·TTL cron(§6), 비식별 집계·관리자 API·피드백(§8) | `migrations-2026-07.sql` |

> 배포 순서는 언제나 **마이그레이션 → `wrangler deploy` → 프론트(담당자 웹 → 음식점 앱)**다.
> 순서가 어긋나면 라이브 제출·승인이 일시적으로 깨진다(컬럼 부재 500 또는 계약 불일치).
