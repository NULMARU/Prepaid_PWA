# 03 — 데이터 모델

**진실의 원본은 코드다.** 이 문서는 "어느 함수를 열어야 하는가"를 알려주는 지도이며, 필드 목록은 인수인계 시점(IndexedDB `VER=3`, 백업 `schemaVersion:3`) 기준이다. 앱 버전 문자열은 자주 올라가므로 `index.html`의 `APP_VERSION`을 직접 볼 것.

- 서버 D1 스키마 원본 → `server/schema.sql` (컬럼별 주석 포함, 여기서 복제하지 않는다)
- 마이그레이션 이력 → `server/migrations-2026-07.sql` · `server/migrations-2026-08.sql` · `server/migrations-2026-09.sql` (**월별로 파일이 나뉘고 각 파일은 append-only**. 과거 문장을 고치지 말고 새 달 파일을 추가한다)
- 암호 blob·`batch_hash` 규격 → `server/PROTOCOL.md` §2·§3

---

## 1. 음식점 앱 — IndexedDB

`index.html` 상단 상수:

```js
const APP='선입금대장', APP_VERSION='1.0.0-beta.NN', DB='prepaid-ledger-db', VER=3, LOCAL='prepaid-ledger-local'
```

| 스토어 | keyPath | 인덱스 | 내용 |
|---|---|---|---|
| `employees` | `id` | **없음** | 직원 레코드 |
| `transactions` | `id` | **없음** | 거래 레코드 |
| `meta` | `key` | **없음** | `{key, value}` 설정·키·상태 |

- 여는 함수: `openDb()`. 래퍼 `makeRepo()` → 실패 시 `makeLocalRepo()`(localStorage 호환 모드)로 폴백.
- **인덱스가 하나도 없다**(`createIndex` 미사용). 모든 조회는 `getAll()` 후 메모리 필터. 수천 명 규모까지는 문제없지만 설계 사실로 인지할 것.
- ⚠️ `onupgradeneeded`는 **없는 스토어를 만들기만** 한다. 필드 마이그레이션 로직이 없으므로 `VER`을 4로 올려도 기존 설치본에서는 아무 일도 일어나지 않는다. 스키마 변경이 필요하면 마이그레이션 코드를 먼저 넣어야 한다.
- Repo API: `loadAll()`, `apply(patch)`(upsert — beta.54부터 `patch.deleteEmployees:[id…]`로 **거래가 없는 직원**의 물리 삭제도 받는다), `replaceAll(data)`(clear+put, 복원 경로).

### 1.1 직원(`employees`) 레코드

정규화 기준 함수: **`norm()`**. 생성 경로는 모두 이 형태를 따른다.

| 필드 | 타입 | 의미 | 누가 채우는가 |
|---|---|---|---|
| `id` | `'id-…'` (`uid()`) | PK | 전 경로 자동 |
| `org` | string | **소속** — 공공기관명·회사명·`개인`. 레거시 데이터는 `''`(옛날엔 `dept`에 합성돼 있었다) | 자동 등록(`summary.institution` 또는 `items[].org`), CSV `소속`/`회사` 열, 수동 등록 `#empOrg` |
| `orgKind` | `'public'` \| `''` | 표시·분류용 꼬리표 | 자동 등록 경로는 `'public'` 고정, 수동·CSV는 `orgKindFor(org)`(= `org === meta.orgName`일 때만 `'public'`). **beta.61**: [직원 정보 수정]에서 소속이 그대로면 기존 값을 지킨다(부서만 바꾼 공공기관 직원이 회사 그룹으로 넘어가던 결함) — 소속을 바꿨을 때만 다시 분류 |
| `dept` | string | 부서 | 위와 동일 3경로 |
| `name` | string | 이름 | 위와 동일 |
| `note` | string | 메모 | 수동 등록만 |
| `isDeleted` | boolean | **소프트 삭제**(화면에서는 "삭제"·"삭제됨") — 거래가 달린 직원은 물리 삭제하지 않는다(beta.54: 잔액이 남았으면 0원 정리 `adjust`를 함께 남김). 거래 0건 직원만 `deleteEmployees`로 물리 삭제 | `delete-emp-soft`/`delete-emp-hard`/`restore-emp` 액션 |
| `phone` | string | **AES-GCM 암호문 번들 JSON** 또는 `''` | 수동 입력만, `setPhone()` 경유 |
| `phoneConsent` | boolean | 문자 안내 동의 | `setPhone()`/`setPhoneConsent()` |
| `yearMonth` | `'YYYY-MM'` | 배치 귀속 연월 | 자동 등록(`summary.year_month`), CSV(현재 월). 수동은 `''` |
| `createdAt` / `updatedAt` | number(ms) | | 자동 |
| `code` | `'0000'`~`'9999'`(4자리 문자열) — **선택 필드** | **1.0(PN) 확인 번호** — '바쁠 때 임시 저장'에서 손님 본인 확인용. 없는 직원(켜지 않은 가게 = 지금 모든 가게)은 키 자체가 없다(`norm()`이 4자리일 때만 남긴다). 손님 화면 어디에도 나오지 않는다 | 켤 때 `holdEnable()`이 활성 직원 전원에게, 그 뒤 새로 쓰는 활성 직원은 `repo.apply` 감싸개(`holdTagEmployees`)가 자동으로. [새 번호 받기] `holdNewCode()`. 쉬운 번호(같은 숫자 4개·차례 4자리·흔한 번호)와 `holdCodesUsed`의 번호는 주지 않는다 |

- **`balance` 필드는 저장하지 않는다**(§3 참조).
- 동일인 판정: `empMatchKey(e)` = `orgDeptLabel(e) + '|' + name` — **"화면에서 같아 보이는 직원 = 같은 직원"** 원칙. 레거시 결합 `dept`와 신규 분리 `org`/`dept`가 섞여도 충전이 정확히 붙는다. 인덱스 빌더는 `activeEmployeeIndex()`.
- 매칭되면 새 카드를 만들지 않고 `topup` 거래를 추가한다(매달 재전송 시 카드 증식 방지).
- **부서 이동(beta.61)**: 명단의 줄이 매칭되지 않고 **같은 소속의 다른 부서**에 같은 표시 이름의 활성 직원이 정확히 한 명이면(같은 명단에 그 옛 부서 줄이 함께 있으면 제외, 소속이 비었거나 `개인`이면 제외) 받기 전에 묻는다(`deptMoveCandidates`·`askDeptMoves`, 기본값 = 새로 등록). [옮기기]를 고른 줄은 **같은 `id`**의 `org`/`dept`를 명단 글자로 바꾸고 그 id에 `topup` — 장부와 한 번의 `repo.apply`. 흔적은 그 충전 거래의 `note`("부서 이동 재무과 → 세무과", 해시 canonical 안). 새 필드·meta 키 없음, `batch_hash` 불변. 잔액을 다른 id로 옮기는 경로는 여전히 없다.
- 동명이인: `assignDuplicateSuffix()`가 `·2`, `·3` 마커를 부여(라틴 이름 오병합을 피하려 라틴 접미사 `a/b`에서 바꾼 것).

### 1.2 거래(`transactions`) 레코드

생성 함수: **`makeTx(fields, prevTip)`**.

| 필드 | 타입 | 비고 |
|---|---|---|
| `id` | string | PK |
| `employeeId` | string | FK |
| `type` | `'open'` \| `'topup'` \| `'use'` \| `'void'` \| `'adjust'` | 허용 집합은 `validateRestoreData()`가 강제 |
| `amount` | 정수(원) | `adjust`는 **증감분**(음수 가능), 나머지는 `>0` |
| `beforeBalance` / `afterBalance` | number | 스냅샷. `afterBalance`만 해시에 들어간다 |
| `reason` | string | `'공공기관 신청 승인'`, `'CSV 임포트'`, `'서명 확인'` 등 |
| `note` | string | 비고. 자동 등록은 `기관명 부서명` 라벨, 손님 요청 거래는 `손님 요청 금액 N원` |
| `targetTransactionId` | string\|null | `void`에서만 — 취소 대상 `use` |
| `signatureData` | string | **data URL**(`sigD()`가 `^data:image/` 강제). `use`에만 존재. **beta.55부터 새 서명은 1비트(흑백) PNG, 폭 320px**(`sigRaster`→`sigEncode`, 약 1.3~1.7K자 — CompressionStream이 없으면 320px JPEG 폴백). 예전 서명은 그대로. 서버 백업 v2에는 **실리지 않는다**(§6) |
| `signatureHash` | string | `SHA-256(signatureData)`. **txHash에는 포함되지 않는다** |
| `txHash` / `prevHash` | hex | 해시 체인(§2) |
| `createdAt` | number(ms) | 항상 `nextTxTime()` — **엄격 단조 증가(+1ms)** 로 배치 순서 = 체인 순서 |

잔액 반영: `applyTx()` — **`use`만 차감, 나머지(`open`·`topup`·`void`·`adjust`)는 가산.**

주요 작성자: `saveEmployee` / `saveTopup` / `saveAdjust` / `saveUse` / `voidUsage` / `executeCsvImport` / `relayApprove` / 직접 전달 수신부.

---

## 2. 해시 체인

계산 함수 **`txHashOf()`** — canonical 문자열이 계약이다:

```
employeeId | amount | afterBalance | prevHash | createdAt
```

`type`·`reason`·`note`·`beforeBalance`·`signatureData`는 **해시에 들어가지 않는다**(사양 사실이지 버그 아님 — 다만 "사유만 조작한 변조"는 체인으로 탐지되지 않는다는 뜻이므로 인지할 것).

- 꼬리 판정: **`chainTip()`** — "다른 어떤 거래의 `prevHash`로도 참조되지 않은 `txHash`". `createdAt` 최대값이 아니다(레거시 소수 타임스탬프·동률 백업 호환).
- 검증: **`verifyChain()`** — ① 각 거래의 자기 해시 재계산(불일치 = `해시 변조`) ② 건전한 거래의 `prevHash`가 실재하는지(부재 = `체인 단절`). `txHash`가 빈 레거시 거래는 `legacy[]`로 분리해 제외. **시각 정렬이 아니라 링크 추적**으로 구현돼 있다(2026-08-01에 오판 근본 수정).
- **깨졌을 때**: 자동 복구도, 쓰기 차단도 없다. 대신
  - `runIntegrityCheck()`가 경고 토스트 + 설정 화면 결과 표시,
  - `verifyBalanceFor(id)`가 잔액증표에서 잔액 대신 "장부에 이상이 있어 잔액을 표시할 수 없습니다",
  - 손님 화면에서 해당 직원의 **사용 요청(compose) 진입 차단**.
- 해시 구현: `hash()` = `crypto.subtle.digest('SHA-256')` → hex. ⚠️ **`crypto.subtle`이 없으면 djb2 32비트 정수 문자열로 조용히 강등**된다(비보안 오리진). 체인·checksum·`pinHash`가 동시에 무력화되므로 반드시 HTTPS/localhost에서만 운영할 것.

---

## 3. 잔액 계산 규칙

**잔액은 저장 필드가 아니라 파생값이다.**

- `balanceOf(id)` — 해당 직원 거래를 `applyTx`로 reduce(정렬하지 않음. 가감산 교환법칙이라 성립).
- `derive()` — 오름차순 1패스로 `balances` Map을 만들고, 직원 **뷰 객체**에 `balance`·`deptKey`를 붙인다. `voided` Set·그룹·합계도 여기서 나온다. **화면이 쓰는 잔액은 전부 `derive()` 산출물이다.**
- 교차 검증 3종:
  - `runIntegrityCheck()` — `(open+topup) + adjust + void == use + Σbalance` 대조(숨김 직원 포함).
  - `verifyBalanceFor(id)` — `derive()` 값 vs 시간 정렬 독립 reduce 값(`crossOk`).
  - `validateRestoreData()` — 복원 시 저장된 `before/afterBalance`와 재계산값 불일치를 **경고**(차단 아님).

---

## 4. 백업 JSON 포맷

생성: **`backupCore()`** → `buildBackupPayload()`. 이 평문 형식(schemaVersion 3)은 beta.55부터 ① "암호 없이" 고른 내 보관 백업(`밥장부백업_암호없음_YYYY-MM-DD.txt|.json`) ② 전체 초기화 직전 최종본(`밥장부백업_최종_YYYY-MM-DD.json`) ③ 암호 건 파일·안전 사본의 **안쪽 `core`** 로만 쓴다. 사장님의 기본 백업은 아래 암호 건 파일이다.

```jsonc
{
  "schemaVersion": 3,
  "appName": "선입금대장",
  "appVersion": "1.0.0-beta.NN",
  "exportedAt": 0,
  "payload": { "employees": [], "transactions": [], "meta": {} },
  "summary": { "employeeCount": 0, "totalEmployeeCount": 0, "transactionCount": 0 },
  "checksum": "<SHA-256 of core>"
}
```

`checksum`은 `core`(= `schemaVersion`~`payload`)만 대상으로 하고 `summary`·`checksum` 자신은 제외한다.

**포함**: 숨김 직원 포함 전 직원, 전 거래(**`signatureData` data URL 그대로** — 백업 용량의 지배적 요인), `meta.pubKey`, **암호화된 `phone`·`phoneConsent`**, 그리고 **"이미 받았다/이미 반영했다" 기록 4종**(`receivedBatchLog`·`receivedBatchHashes`·`receivedTransferLog`·`approvedSummaryLog`)과 미통보 대기열 `pendingNotify`.
→ 이 기록들이 백업에서 빠지면 **복원한 기기가 같은 명단을 중복 경고 없이 다시 받아들인다**(선금 이중 반영). 기기 전용이라 일부러 빼는 값(`inboxCountCache`)과 혼동하지 말 것 — 판단 기준은 "다른 기기에서 되살아나야 하는 사실인가"다.
**제외**(`backupCore()`가 구조분해로 제거): `deviceSecret`, `privKeyWrapped`, `pinHash`, `pinFails`, `pinDelayUntil`, `inboxCountCache`, **`backupPassCheck`·`cloudBackupState`**(beta.55, 기기 전용), `backupPassKeep`·`ownBackupWhere`(**beta.69**: `{how,at,shareAt}` — `shareAt` = 기기 밖으로 보낸 마지막 때. 없으면 옛 값에서 `how==='share'`일 때의 `at`. 새 기기에서 파일로 되찾은 직후에는 파일 시각으로 적는다)·`installHintOff`, **`termsAgreedVer`·`serverEnded`·`termsLaterVer`·`backupNag`**(1.0 시험판, 기기 전용 — §5 표), **`holdFails`**(1.0 PN, 기기 전용), **`deviceMove`**(beta.69, 기기 전용). `holdEnabled`·`holdQueue`·`holdCodesUsed`는 **포함**된다.
→ `deviceSecret`이 빠지므로 **다른 기기에서 복원하면 `phone` 암호문은 복호화 불가**(설계상 안전 동작).

### schemaVersion 정책 (`parseBackupPayload()`)

| 입력 | 처리 |
|---|---|
| `schemaVersion` 2 또는 3 + `payload.{employees,transactions}` 배열 | 수용 |
| 최상위 평면 `{employees, transactions}` | `version:1` 레거시로 수용 |
| 그 외 | `throw '지원하지 않는 백업 형식'` |

- **v2와 v3는 읽기 동작이 동일**하다. 필드 마이그레이션 코드가 없고, v2에 없는 `org`는 `norm()`이 `''`로 채운다.
- checksum 불일치는 **경고**(사용자가 진행 가능). `validateRestoreData().errors`(id/이름 누락, 중복 id, 미지 type, 고아 `employeeId`, 비정수 금액, 대상 없는 `void`)는 **복원 중단**.
- 복원은 `safety` 스냅샷을 떠 두고 실패 시 `repo.replaceAll(safety)`로 롤백. 데이터가 있으면 `setupComplete`를 강제 true(복원 후 마법사로 되돌아가 데이터에 못 들어가던 사고의 방어).
- **새 필드를 추가할 때**: v3를 읽는 코드가 미지 필드를 무시하고 `norm()`이 기본값을 채우는 구조이므로, **필드 추가만이라면 `schemaVersion`을 올리지 않는다**(실제로 `org` 추가 때 3을 유지했다). 기존 필드의 **의미가 바뀌거나 제거될 때만** 올리고, 그때는 `parseBackupPayload()`에 변환 분기를 반드시 함께 넣을 것.

### 잠긴 백업 파일 `prepaid-locked-backup` (beta.48)

**평문 백업이 나가면 안 되는 유일한 경로**를 위한 별도 파일 형식이다. 생성 함수 `exportLockedBackup()`, 파일명 `밥장부_잠긴백업_YYYY-MM-DD.json`(beta.60에서 앞머리를 밥장부로 — 파일 안의 `appName` 값은 그대로 '선입금대장').

```jsonc
{
  "type": "prepaid-locked-backup",
  "v": 1,
  "appName": "선입금대장",
  "appVersion": "1.0.0-beta.NN",
  "exportedAt": 0,
  "pubKeyFp": "ABCD-EF12",          // 이 파일을 열 수 있는 열쇠의 지문(keyFingerprint)
  "restaurantId": "…",              // 등록돼 있으면
  "blob": { "encKey": "", "iv": "", "ct": "" }   // buildCloudBackupBlob() 산출물 그대로
}
```

- 본문은 **클라우드 원장 백업과 같은 하이브리드 암호**다(`buildCloudBackupBlob()` 재사용) — 따라서 **전화번호 제외**(`stripPhonesForCloud`)도 그대로 따라온다. 여는 열쇠는 이 기기의 개인키와 「내 열쇠 백업」 파일에만 있다.
- **쓰는 곳은 PIN 분실 복구 화면의 초기화(`pinReset`) 하나뿐**: `confirmWipeWithBackup(introMsg, {locked:true})`. 이 화면은 비밀번호를 모르는 사람도 누를 수 있어야 하는데(잠긴 기기를 되살리는 유일한 길), 그동안 그 경로가 **직원 이름·금액이 평문으로 든 백업**을 다운로드 폴더에 떨궜다. 설정의 **인증된 전체 초기화는 지금도 평문 백업**이다(PIN을 통과한 사장님 본인이므로).
- 이 경로는 **`markBackupSaved()`를 부르지 않는다** — 사장님이 스스로 한 백업이 아니므로 `meta.lastBackupAt`을 옮기면 백업 리마인더가 거짓으로 꺼진다.
- `pubKey`가 없는 기기면 파일을 만들지 않고 2차 확인창에 `⚠️ 이 기기에는 열쇠가 없어 백업 없이 지웁니다.`를 붙인다.
- 복원: 복원 파일 선택기가 `type==='prepaid-locked-backup'`을 보면 `restoreLockedBackup()`으로 보내 개인키로 `decryptBlob` → 나온 core를 **기존 `restoreFromParsed()`** 에 그대로 태운다. 개인키가 없거나 `pubKeyFp`가 다르면 복호화를 시도하기 전에 `LOCKED_BACKUP_HELP` 안내를 띄운다("…'내 열쇠 백업'을 먼저 가져온 뒤(설정 > 자동 등록 카드) 다시 선택해 주세요").

### 암호 건 백업 파일 `prepaid-pass-backup` (beta.55 — 사장님의 기본 백업)

```jsonc
{ "type": "prepaid-pass-backup", "v": 1, "appName": "선입금대장", "appVersion": "1.0.0-beta.55", "exportedAt": 0,
  "z": 1,                                    // 1 = 안쪽이 gzip, 0 = 비압축(CompressionStream 없음)
  "kdf": { "name": "PBKDF2", "hash": "SHA-256", "it": 600000, "salt": "<b64 16B>" },
  "iv": "<b64 12B>", "ct": "<b64 AES-256-GCM>" }
// ct 평문 = gzip( JSON{ core: buildBackupPayload()(서명 그림 포함·checksum 포함), key: {pubKey, pkcs8} | null } )
```

- `buildPassBackup(pass, withKey)` / `openPassBackup(file, pass)`. **가게 열쇠(`key`)는 등록된 가게만** 넣는다 — 파일 하나 + 백업 암호 하나로 새 기기에서 장부와 열쇠를 함께 되찾는다(예전 「내 열쇠 백업」을 대체).
- 파일명 `밥장부백업_YYYY-MM-DD.txt`(공유 시트용 `text/plain`) 또는 `.json`(이 기기에 둠). 복원기는 확장자와 무관하게 `type`으로 판별한다.
- 암호는 저장하지 않는다. 기기에는 검증자 `meta.backupPassCheck = {v:1, it:600000, salt, hash}`(PBKDF2)만 두어 오타를 잡는다. 입력값 그대로 → 앞뒤 공백 뗀 값 순으로 시도.
- 복원 시 열쇠: 짝 검증(`keyPairMatches`) 실패면 장부만, 기기에 **다른** 열쇠가 있으면 지문 두 개를 보여 주고 바꿀지 묻는다(B-05).

### 관련 파일 산출물

- `ownBackupFlow(how)` → `deliverOwnBackup()` — [백업 파일 만들기]의 백업 파일 갈래(공유 시트 `navigator.share({files})` / 다운로드). 기록은 사장님 확인("보냈어요/보여요") 뒤 `markOwnBackup()`이 `lastBackupAt`(+열쇠 포함이면 `myKeyBackedUpAt`)에 남긴다.
- `restoreSafetySnapshot()` — 되찾기 덮어쓰기 직전 사본 `밥장부_되돌리기전_잠긴사본_YYYY-MM-DD.json`(가게 열쇠로 잠금, `prepaid-locked-backup`) / 같은 백업 암호로 만든 암호 사본 / 열쇠가 없을 때만 평문 사본(PIN 분실 경로에서는 평문 사본 금지).
- `exportCsvLedger()` — 이력 화면 [엑셀로 내보내기]. 소속/부서/직원명/잔액/메모 + 거래내역 CSV(엑셀 수식 주입 방지 `'` 접두). **복원 불가**. (예전 「장부 안전 저장」의 JSON+CSV 쌍은 beta.55에서 없어졌다.)
- `importKeyBackup()` — 예전 「내 열쇠 백업」 `{type:'prepaid-key-backup', v:1, pubKey, pkBackup}`(PBKDF2 120k)을 **읽기만** 한다. 새로 만드는 버튼은 없다.
- 읽기 호환(전부 설정 > 백업 파일의 [백업 파일로 되찾기]·가게 이름 화면의 "예전 장부가 있어요" 링크·PIN 복구 화면 공통 `onRestoreFile`): 평문 schemaVersion 1~3 · `prepaid-locked-backup` · `prepaid-pass-backup` · `prepaid-key-backup`.

---

## 5. 키·암호화 자산 (모두 기기 로컬)

| meta 키 | 내용 |
|---|---|
| `deviceSecret` | 32바이트 랜덤 base64. **평문으로 IndexedDB `meta`에 저장**(같은 기기 안이므로). 전화번호·개인키 래핑의 마스터. 백업 제외 |
| `pubKey` | RSA-OAEP 2048 공개키 SPKI base64. 서버 등록·클라우드 백업 암호화에 사용 |
| `privKeyWrapped` | 개인키 PKCS8을 `aesEncryptStr(…, deviceSecret)`로 래핑 |
| `pinHash` / `pinFails` / `pinDelayUntil` | 4자리 PIN. 5회 실패 60초 지연은 **meta 영속**(새로고침 우회 차단) |

- 전화번호 암호화: `setPhone()`/`getPhone()` → `aesEncryptStr`/`aesDecryptStr` = **PBKDF2-SHA256 120,000회 + 16바이트 salt → AES-GCM-256 + 12바이트 IV**, 저장 형태 `{v:1, salt, iv, ct}` JSON.
- 생성기: `ensureKeyPair()` (`deviceSecret`·`pubKey`·`privKeyWrapped`·`keyCreatedAt`).

**`meta` 키의 진실의 원본은 `index.html`의 `META_KEYS` 배열**이다(그 옆의 `META_DEVICE_KEYS`가 "이 기기에만 속하는 값" — 복원 시 백업이 아니라 현재 기기 값으로 되돌아간다).
🔴 **새 meta 키를 만들면 `META_KEYS`에 반드시 등재할 것** — 등재하지 않으면 `normMeta()`가 걸러 내므로 저장은 되어도 재시작·복원 후 사라진다. 화이트리스트 방식인 이유는 조작된 백업으로 `pinHash`·열쇠·가게 id를 치환하던 경로를 막기 위해서다(2026-08 보안 점검).

주요 키의 의미(전체 목록은 코드를 볼 것):

| 키 | 의미 |
|---|---|
| `storeAddr` | LOCALDATA 검색으로 고른 가게의 **공식 주소**. `relayDistrict(addrHint)`의 1순위 입력이며, 이게 비어 있어서 라이브 D1의 `district`가 전국 0건이던 장애가 있었다([04](04-contracts.md) C2) |
| `districtSyncedAt` | 부팅 시 1회 자동 치유(district 재전송) 완료 표시 |
| `receivedBatchHashes` | 이미 받은 배치 `batch_hash` 목록(구 키 — 다운그레이드 호환용으로 계속 채운다) |
| `receivedBatchLog` | 위의 후속 형태 `[{h, at}]` 최근 300 — "**언제** 이미 올렸는지"를 중복 경고에 실어 준다 |
| `receivedTransferLog` | **beta.48** `[{id, at}]` 최근 300. 직접 전달 파일·QR의 `transfer_id` 처리 기록 |
| `approvedSummaryLog` | **beta.48** `[{sid, h, at}]` 최근 300. 서버 승인으로 **장부에 반영한** `summary_id` |
| `pendingNotify` | **beta.48** `[{sid, at}]`. 장부에는 반영했으나 서버에 `APPROVED` 통보가 아직 성공하지 못한 건(상한 없음 — 통보가 성공하면 즉시 빠진다) |
| `inboxCountCache` | 마지막으로 확인한 📩 배지 개수. **기기 전용**(backupCore 제외). **1.0 시험판에서 모양을 넓혔다(새 키 아님)**: `{n, at}`(건수·마지막으로 서버 답을 받은 시각 — "하루 한 번" 규칙의 기준) + 서버가 등록 풀림을 알려 준 경우 `{…, gone:true, rid}`(그 가게 번호일 때만 부팅 때 `gone` 상태를 되살린다). 옛 판이 남긴 **숫자 하나**도 그대로 읽는다(`inboxCacheN`·`inboxCacheAt`). 그 밖의 모양은 `normMeta`가 버린다. 서버 기능 종료(`serverEnded`)가 서는 순간 `null` |
| `backupPassCheck` | **beta.55** 백업 암호 검증자 `{v,it,salt,hash}`. 암호 자체는 없다. **기기 전용**(backupCore 제외, 복원 시 이 기기 값 유지 — 단 암호 건 파일을 되찾았고 기기에 없으면 그 암호로 새로 만든다) |
| `cloudBackupState` | **beta.55** 서버 백업 v2 기기 상태 `{v,mode,gen,segSize,segs:{n:ph},counts,bh,txCount,fp,headAt,lastOkAt,lastTryAt,failSince,lastError,pendingGen,pendingSegSize}` + beta.62 서명 조각 상태 `{sigRaw,sigSegs:{n:ph},sigCnt,sigBh,sigLeft,sigWhy,sigErr,sigCap}`(새 meta 키가 아니라 이 값 안의 필드). **기기 전용**, 복원·초기화·서버 백업 지우기 때 `null` |
| `lastBackupAt` | (뜻 변경) beta.55부터 **"백업 파일"**(beta.68까지의 화면 이름 "내 보관 백업") 시각 — 사장님이 보냈다/보인다고 확인한 때만 갱신. 전체 초기화 최종본·안전 사본은 갱신하지 않는다 |
| `myKeyBackedUpAt` | (뜻 변경) **가게 열쇠가 든 암호 건 백업 파일**을 한 때(예전 「내 열쇠 백업」 시각도 그대로 인정). 비어 있고 등록됐으면 `keyBackupUrgent()` → "⚠ 가게 열쇠가 이 기기에만 있어요" |
| `lastCloudBackupAt` · `autoCloudBackup` | 서버 백업 마지막 성공 시각 · 자동 백업 켜짐(`!== false`). 주기는 **월말 → 주 1회**(`cloudAutoDue()`) |
| `chainTip` / `txCount` | 해시 체인 꼬리 앵커(§2) |
| `storeRegisterPending` | (기존 키, 백업에 실림·`REG_META_KEYS`) **1.0 시험판에서 뜻이 셋으로 나뉜다**: `true` = 등록 대기(`pending`), **`false` = '이 기기에서만 쓰기'를 고름(`local` — beta.67까지의 화면 이름은 '등록 없이 이 기기에서만 쓰기')**, `undefined` = 아직 정하지 않음. ⚠️ `false`는 **반드시 명시 저장**한다 — 부팅 마이그레이션(설정 완료 + 미등록 + `undefined` → `true`)이 빠진 값을 등록 대기로 되살린다. 백업 파일로 옮기면 `false`가 따라가 새 기기도 `local` |
| `termsAgreedVer` | **1.0 시험판** 이 기기가 마지막으로 동의한 약관 판(`TERMS_VER`, 예 `'2026-12'`). 문자열 ≤ 20자, 아니면 버림. 값이 `TERMS_VER`와 다르면 `serverState()==='terms'` → 서버 기능만 멈춘다. `termsAgreedAt`과 **같은 `repo.apply`**로 저장. **기기 전용**(`META_DEVICE_KEYS`·backupCore 제외·PIN 분실 복구(forgotPin) 유지 목록) — 새 기기에서 되찾으면 없으므로 다시 동의 창이 한 번 뜬다(의도). 전체 초기화 때 지움 |
| `termsLaterVer` | **1.0 시험판** 다시 동의 창에서 [나중에 할게요](또는 Esc·안드로이드 뒤로 가기)를 누른 약관 판. 이 값이 `TERMS_VER`와 같으면 창이 **저절로는** 다시 뜨지 않는다(판마다 한 번 — `termsAutoDue()`). 칩·카드·서버 버튼으로 여는 창(`openTermsWindow()`)은 이 값과 상관없다. 창이 떠 있는 채 자동 잠금으로 닫히면 저장하지 않는다(답이 없었으므로). 기기 전용·전체 초기화 때 지움 |
| `serverEnded` | **1.0 시험판** 서버가 `410 {"error":"service_ended"}`(PROTOCOL §10)로 답해 세운 종료 표지 `{at:ms, on:'YYYY-MM-DD', checkedAt:ms}`. 모양이 틀리면 `normServerEnded`가 버린다. 서면 `relayFetch` 입구가 네트워크 없이 `service_ended`를 던진다. 앱 판 상수 `SERVER_END.end`가 지나지 않았으면 `checkedAt`에서 7일 뒤 `GET /api/registered?ids=__diag_alive`로 한 번 다시 묻고 200 배열이면 지운다(잘못 나간 410 한 번이 영구 종료가 되지 않게). 기기 전용. **전체 초기화 때 넘겨받는다**(`emptyAppData`가 이어받음 — 장부가 아니라 서버 사실) |
| `backupNag` | **1.0 시험판** `{told:true|없음, snoozeUntil:ms|없음}` + **beta.69(새 최상위 키 아님 — 이 객체 안의 필드)** `toldAt`(첫 기록 창을 본 때), `every`(알림 주기 7 또는 30일 — 백업 카드의 "백업 알림 [매주] [매달]"), `laterUntil`(주 1회 창 [나중에]·잠금으로 닫힘의 다음 시각 — 지금+32일을 넘으면 버림), `sharePrimaryAt`(한 달에 한 번 [카톡·메일로 보내기]를 진한 버튼으로 띄운 때). `toldAt`·`sharePrimaryAt`이 하루 넘게 미래면 `normMeta`가 버린다. 허용 목록 밖 필드는 `normMeta`가 버린다(앱을 다시 열어도 남도록 이번에 더함).  `told` = 서버 사본이 없는 가게(`on`이 아닌 모든 상태)의 첫 기록 알림을 이미 했음(창을 띄우기 **전에** 저장 — 떠 있는 동안 앱을 닫아도 1회). `snoozeUntil` = 백업 알림 홈 배너의 ✕ = 7일 미룸(`BACKUP_REMIND_MS`). 백업하면 `snoozeUntil`을 비운다. 기기 전용·전체 초기화 때 지움 |

| `holdEnabled` | **1.0(PN)** '바쁠 때 임시 저장'을 켰는가(불리언, 없으면 꺼짐). 백업에 실림. 전체 스위치 `HOLD_FEATURE`가 거짓이면 값과 상관없이 화면에 없다 |
| `holdQueue` | **1.0(PN)** 사장님 확인을 기다리는 손님 임시 저장 `[{id, employeeId, amount, sig(1비트 PNG dataURL), at:ms, day:'YYYY-MM-DD'}]`, 가게 30건·손님당 3건 상한. **원장이 아니다** — 거래·사슬은 사장님 [그대로 확인](`holdConfirm` → `makeUseTx`, 사용 등록과 같은 함수) 때만 생긴다. 모양이 틀린 건은 `normHoldItem`이 버린다. 백업(파일·서버 머리)에 서명과 함께 실림 — 30건 × 약 1.7천 자 ≈ 5만 자(머리 상한 100만 자 안). `guardStatus`의 '새 기록'과 `ledgerFp`(서버 백업 다시 올림 판정)에 들어간다(큐가 있을 때만) |
| `holdCodesUsed` | **1.0(PN)** 한 번이라도 준 확인 번호 전부(지운 손님 것 포함) — 다시 주지 않는다. 백업에 실림 |
| `holdFails` | **1.0(PN)** 오늘 틀린 횟수 `{day:'YYYY-MM-DD', n:{직원id:횟수}}` — 5번이면 그 손님은 그날 임시 저장이 막힌다(날짜가 바뀌거나 [새 번호 받기]로 풀림). **기기 전용**(`META_DEVICE_KEYS`·backupCore 제외·forgotPin 유지 목록) |
| `deviceMove` | **beta.69(L4)** `{at:ms}` — [다른 기기로 옮기기]를 시작한 때. 있으면 이 기기는 **새 기록을 적을 수 없고**(`withTxLock`·`repo.apply`·`setPhone`·`setPhoneConsent`·`restoreEmployee` 막이) 서버 쪽 변경(등록 해제·서버 백업 지우기·명단 거절·켜기·연락처 — `DEVMOVE_SRV_ACTIONS`)도 막힌다. **기기 전용 네 곳**(`META_KEYS`·`META_DEVICE_KEYS`·`backupCore()` 제외·PIN 분실 복구 유지 목록)과 check-static (g) 목록에 등재. `normMeta`가 `{at:수}`가 아니면 버린다(이상한 값이 기기를 얼리지 않게). 백업·서버 백업에 실리지 않고 전체 초기화가 지운다. [옮기기 취소]로 지운다 |

잠금(손님) 화면에서 저장소에 쓸 수 있는 것은 `holdQueue` 한 건 더하기와 `holdFails` 갱신뿐이다(`holdLockedWrite`가 두 키 밖을 거절 — [08](08-frontend-conventions.md) §3). 옛 판(beta.65)이 이 키들이 든 백업을 되찾으면 `normMeta` 화이트리스트가 버리고 `norm()`이 직원의 `code`를 버린다(장부는 그대로 — `harness/hold.e2e.mjs` BACKUP).

**1.0 시험판의 새 키 넷(+ beta.69의 `deviceMove`)은 모두 기기 전용**이다 — `META_KEYS`·`META_DEVICE_KEYS`·`backupCore()` 제외·PIN 분실 복구 유지 목록 넷 모두에 등재돼 있는지를 `node harness/check-static.mjs --v1`의 규칙 (g)가 본다. 저장 구조(`VER 3`)·백업 파일 형식·`batch_hash`·서버 계약은 그대로다.

**beta.48의 세 키는 전부 "돈이 두 번 들어가는 것"을 막는 장치**다. `receivedTransferLog`는 같은 파일 재열기를 아예 차단하고, `approvedSummaryLog`는 이미 반영한 신청을 다시 열지 못하게 하며, `pendingNotify`는 "장부에는 넣었는데 서버에 못 알린" 상태를 기억해 두었다가 인터넷이 되면 통보만 재시도한다([04](04-contracts.md) C11). 셋 다 `backupCore()`에 **포함**된다 — 복원한 기기에서도 같은 중복 방어가 살아 있어야 하기 때문이다.

- `receivedBatchLog`·`receivedTransferLog`·`approvedSummaryLog`는 **장부(직원·거래)와 같은 `repo.apply()` 한 번**으로 커밋한다. 나눠 쓰면 그 사이의 중단이 곧 이중 반영 경로가 된다(`nextReceivedBatchMeta()`가 "무엇을 저장할지"만 계산하고 저장은 호출부가 하는 이유).

### 5a. 서버 기능 상태 모델 — `serverState()` (1.0 시험판)

화면은 서버 기능의 상태를 **`serverState()` 하나**로 읽는다(규약은 [08](08-frontend-conventions.md) §5b). 값은 자료에서 계산하며 따로 저장하지 않는다.

| 값 | 조건(위에서부터 먼저 맞는 것) | 뜻 |
|---|---|---|
| `ended` | 앱 판 상수 `SERVER_END.end`가 지났거나 `meta.serverEnded`가 있음 | 서버 기능 종료. 서버 호출 0 |
| `terms` | 가게 번호가 있고 `termsAgreedVer !== TERMS_VER` | 바뀐 약관에 동의하기 전 — 서버 기능만 멈춤, 장부는 그대로 |
| `gone` | 가게 번호가 있고 서버가 "등록 없음"이라고 답함(`/api/registered` 200 배열·`inbox-count`의 `registered:false`·백업 409 `deregistered`) | 서버 등록이 풀림 |
| `on` | 가게 번호가 있고 위 셋이 아님 | 등록·동의됨 — 명단 받기·서버 백업이 돈다 |
| `blocked` | 가게 번호 없음 + `storeRegisterBlocked` 표지 | 다른 기기에 등록된 가게라 등록이 막힘 |
| `local` | 가게 번호 없음 + `storeRegisterPending === false` | 이 기기에서만 쓰기(**beta.69부터 처음 설정의 기본값** — 방식을 묻지 않는다. 설정 맨 위 상태 줄의 이름 — `on`·`terms`·`gone`·`blocked`·`pending`은 '공공기관 명단 받는 중' 계열, `local`·`ended`는 '이 기기에서만 쓰는 중'. `modeRowText()`. [방식 바꾸기]는 없다 — 상태별 버튼은 각 카드에) |
| `pending` | 그 밖 | 등록 대기 |

- 같은 상태를 말하는 문구(홈 칩·설정 [공공기관 명단 받기] 카드 요약)는 `serverStateText(st)`, 백업 파일 카드의 상태 상자·접힌 요약·홈 배너는 `guardStatus()` — 두 함수에서만 만든다.
- 서버를 부르는 곳은 문 함수 셋 중 하나를 지난다: `relayLookupOk()`(= 종료 아님 — 공개 조회·등록 해제·서버 백업 지우기), `relayCanTalk()`(= 종료 아님 + 약관 판 맞음 — 등록·인증·쓰기), `relayActive()`(= `relayCanTalk()` + 가게 번호 — 등록 가게의 배경 호출). 마지막 방벽으로 `relayFetch` 입구가 종료면 네트워크 없이 `service_ended`를 던진다.
- `relayRegistered()`는 **"이 기기에 가게 번호가 있다"(자료 사실)**만 뜻한다 — 화면 분기에 쓰지 않는다.
- 새 명단 확인 주기: 지나가는 순간(앱 열기·잠금 해제·다른 앱에서 돌아옴·인터넷 재연결)은 **하루 한 번**(`inboxPassiveDue()` — `inboxCountCache.at`이 한국 날짜로 어제 이전이거나 24시간 넘음), 보러 들어간 순간(설정 진입·[새 명단 확인하기]·홈의 `공공기관 명단 받는 중` 칩)은 바로(1분 안 중복만 생략 — `INBOX_INTENT_MIN_MS`). 답을 받지 못하면 30분 쉰다(`INBOX_FAIL_GAP_MS`), 429는 '확인함'으로 적지 않는다. 등록 상태(`/api/registered`)는 앱을 열 때 한 번 + 하루 한 번.

---

## 6. 서버(클라우드) 원장 백업 — v2 조각 (beta.55, 서명 조각 beta.62) / v1 한 덩어리

**v2**(`cloudBackupRun()`, PROTOCOL §4.13 · [04](04-contracts.md)):
1. 거래를 `sortTxAsc`(원장 순서)로 **300건씩 조각**. 조각 평문 `{v:2, seg_no, transactions:[segTx(t)…]}` — `segTx`는 고정 키 순서로 **`signatureData`를 뺀다**(`signatureHash`는 유지). 직원의 `phone`·`phoneConsent`도 `stripPhonesForCloud()`로 뺀다.
2. `packBytes` = gzip(`z:1`, 없으면 `z:0`) → `sealForCloud` = 기존 하이브리드 암호(AES-GCM-256 + 자기 `pubKey` RSA-OAEP 래핑) → `base64(JSON{v,z,encKey,iv,ct})`. `ph` = **압축 전** JSON 바이트의 SHA-256(브라우저마다 gzip 바이트가 달라 헛재업로드가 생기므로).
3. 바뀐 조각만 `POST /api/ledger-backup/seg`(≤400,000자). (beta.62) 이어서 **서명 조각**(아래 3-1). **조각을 모두 올린 뒤** 머리 `{v:2, gen, appName, appVersion, exportedAt, employees, meta, txCount, chainTip, segs:[{n,ph,count}], sigSegs:[{n,ph,count}]}`를 같은 방식으로 봉인해 `POST /api/ledger-backup {…, gen}`(≤1,000,000자). 서버는 머리를 받는 순간 다른 세대 조각을 지운다.
3-1. **서명 조각(beta.62, `cloudSigPhase()`)** — 같은 세대의 `seg_no` **500~999**(`SIG_SEG_BASE`). 평문 `{v:1, kind:'sig', seg_no, sigs:[{id, sig}]}` — 서명이 있는 거래(취소 포함)를 원장 순서로, `sig`는 `signatureData` dataURL **그대로**(줄이지 않음 — `signatureHash`와 맞아야 함). `sigPlan()`이 **압축 전 22만 자**(`SIG_RAW_MAX`)에서 닫는다. 봉투는 장부 조각과 같은 `sealForCloud`. 닫힌 조각은 `ph`가 같고 서버의 `blob_hash`가 기록과 같으면 다시 올리지 않는다. 머리의 `sigSegs`에는 **서버에 실제로 있는 서명 조각만** 싣는다. 실패는 격리 — 서명 조각이 실패해도 머리는 올라가 장부 백업은 성공하고, 남은 수는 `sigLeft`·이유는 `sigWhy`(`error`·`later`는 다음에 다시 / `cap`·`quota`·`ledger_full`·`toobig`은 영구 — `SIG_PERMANENT`)로 남아 `cloudSigNote()` 한 함수가 상자 문구를 만든다. 상한: 한 세대 장부+서명 **450행**(`SIG_GEN_ROWS` — 서버 1,000행의 절반 아래, 세대 교체 때 두 세대가 겹치므로), 서명 조각 최대 500개, 한 번에 새로 올리는 서명 조각 40개(`SIG_PER_RUN`), 장부 조각이 500개를 넘으면 서명은 올리지 않음. 글자 수 상한이 있는 가게는 서버가 처음 `backup_quota_exceeded`를 말한 값을 `sigCap`으로 기억해 그 절반 안에서만 싣고, 장부 조각이 자리 부족에 막히면 서명 조각을 작은 자리표 blob(`SIG_TRIM_BLOB`)으로 덮어 장부를 먼저 올린다. 계약 [04](04-contracts.md) C18.
4. 새 세대(`gen`)가 필요한 때: 처음 / 거래 수가 줄었음(복원) / 닫힌 조각 내용 변경. 머리 전에 끊긴 새 세대는 `pendingGen`으로 기억했다가 **같은 번호로** 다시 올린다(고아 조각 누적 방지).
- 주기: `maybeAutoCloudBackup()` — 앱 시작·잠금 해제 때, 등록·자동 켜짐·온라인·장부 있음·마지막 성공 7일 이상·`ledgerFp()` 변경. 실패 뒤 재시도 1시간 간격. 명단 승인 직후 `cloudBackupAfterRoster()`가 조용히 한 번.
- 복원: `relayRestoreFromCloud()` — 머리 `blob_hash` 검증 → `openFromCloud`(열쇠 불일치는 `backup_key_mismatch`) → v2면 `cloudFetchSegments()`가 5개씩 받아 `ph`·건수·`chainTip` 검증(머리 건수보다 긴 조각은 앞부분이 `ph`와 맞으면 잘라 씀 — 머리 전 끊긴 업로드 대응) → `restoreLedger(…, {noSig})`. (beta.62) 장부를 살린 뒤 머리에 `sigSegs`가 있으면 `cloudFetchSigs()`가 5개씩 받고(던지지 않음 — 못 받은 조각은 `failed`로 셈) `sigAttach()`가 **`signatureHash`와 맞는 그림만** 붙인다. 같은 기기에서 되찾을 때 기기에 이미 있는 그림(같은 거래 id·같은 해시)은 그대로 둔다. 그림이 없는 `use` 거래는 이력에 "서명 그림은 이 백업에 없어요 (서명 기록은 확인됨)"이고, 되찾기 창의 한 줄은 `sigRestoreNote()`(새 형식에서 받지 못함 / 예전 방식 백업) 한 함수가 만든다. 보관 칸 되찾기도 같은 경로(`cloudParseHead`).
- **v1**(예전 서버·예전 백업): 장부 전체 한 덩어리(`MAX_LEDGER_BLOB` 1MB). 조각 API가 404인 서버에는 `cloudBackupRunV1()`이 서명 제외·압축만 적용해 같은 자리에 올린다(beta.62에도 이 폴백에는 서명 그림이 없다). 읽기는 계속 지원.
- `buildCloudBackupBlob()`은 이제 **잠긴 파일**(`exportLockedBackup` — PIN 분실 초기화·되찾기 안전 사본) 전용이다.

---

## 7. 요청(pending) — 손님 사용 요청

**메모리 전용.** IndexedDB·localStorage·서버 어디에도 쓰지 않는다.

`state.pendingCustomerId`, `state.pendingCustomerAt`, `state.pendingAmount`, `state.pendingSign`, `state.pendingExpired`.

- TTL **120초** — `TIMERS.pendingTtl`. 타이머 상수 전체:
  ```js
  const TIMERS={custIdle:30000,custComposeIdle:60000,autoLock:90000,pendingTtl:120000,
                pinDelay:60000,recoveryGate:60000,modalIdleCap:600000,ownerPinIdle:120000};
  ```
- 생성 `handToOwner(id, amount, sign)` → 만료 판정 `handoffEmp()`(렌더 시점)·`takePendingCustomer()`(PIN 해제 시 1회성 회수) → 폐기 단일 지점 `clearPendingRequest()`.
- 사장님이 `saveUse()`로 확인·저장해야만 원장 레코드가 생긴다. 자동 저장 없음.
- 관측 훅은 `pendingAmount`·`pendingSignLen`만 노출한다(서명 이미지는 절대 내보내지 않음).

---

## 8. 서버 D1 요약

원본은 `server/schema.sql`(컬럼 주석 포함). 여기서는 **역할과 수명**만.

| 테이블 | 역할 | 수명 |
|---|---|---|
| `public_key_registry` | 음식점 공개키·이름·`district`·업무용 연락처 · **`deregistered_at`**(NULL=활성) · **`taken_over_at`**(beta.55 — 다른 열쇠가 휴지통 가게를 인수한 시각. 이보다 먼저 쓰인 원장 백업은 새 주인에게 숨기고 30일 cron에 맡긴다) | 해제 시 삭제가 아니라 **30일 휴지통** → 그 뒤 cron이 삭제 |
| `deposit_summary` | 기관·부서·총액·인원수·`batch_hash`·**`dedupe_key`**·상태 (**개인별 금액·이름 없음**) | 처리 후 30일 |
| `encrypted_blob` | 암호문 | **수령 즉시 파기**, 미수령 72시간 |
| `consent_log` | 기관·부서·연월 + 담당자 이메일 **SHA-256 해시** | 180일 |
| `auth_challenge` | 소유증명 챌린지 토큰 **해시** | 5분, 1회용 |
| `ledger_backup` | 음식점당 암호화 원장 1행(v1 전체 또는 v2 **머리**). **beta.55 `gen`** 컬럼 = 머리의 세대(v1 업로드는 NULL) | 사용자 삭제 시까지 · **등록 해제 후에는 30일**(그 안에 같은 열쇠로 재등록하면 되찾는다). 다른 열쇠가 인수해도 즉시 지우지 않는다(새 주인에게는 404) |
| `ledger_backup_seg` | **beta.55** v2 조각 `(restaurant_id, gen, seg_no)` → 암호문 blob | 머리가 오면 다른 세대 삭제 · 고아 세대는 14일 뒤 cron ⑦ · 가게당 1,000행 상한(가득 차면 하루 넘게 조용한 고아 세대부터 비움) · `ledger_backup`을 지우는 모든 경로에서 함께 삭제 |
| `agency_otp` / `agency_token` | OTP 해시 / 인증 토큰 해시 (**이메일도 해시**, 도메인부만 `email_domain`에 평문) | 10분 / **인증한 때부터 90일 고정**(beta.61 `AGENCY_TOKEN_TTL_MS` — 쓰는 동안 늘지 않음). 로그아웃(`POST /api/agency/logout`)이면 그 행 즉시 삭제, 만료 행은 일일 정리 |
| `agency_keycheck` | 열쇠 지문 확인 이력(기관·부서·가게 id·지문·**`agency_domain`**) | **TTL 정리 대상 아님**(장기 보관 — 개인정보 없음) |
| `seen_institution` / `seen_department` / `seen_restaurant` / `stats_counter` | 비식별 집계 | 무기한(비개인) |
| `feedback` | 의견 자유 입력 | 180일 |

TTL 상수는 `server/src/worker.js` 상단(`PENDING_TTL_MS`, `RETENTION_TTL_MS`, `CONSENT_RETENTION_TTL_MS`, `FEEDBACK_RETENTION_TTL_MS`, **`DEREGISTER_GRACE_MS`**), 정리는 cron(`wrangler.toml` `crons = ["17 18 * * *"]`, KST 03:17). cron이 id를 묶어 지울 때의 청크 크기는 **`CLEANUP_CHUNK = 99`** — D1의 문장당 바인딩 100개 상한에서 `processed_at` 1개를 뺀 값이다(100으로 올리면 만료 처리가 통째로 실패한다).

### 2026-09(beta.48)에 들어온 세 컬럼

| 컬럼 | 왜 생겼나 |
|---|---|
| `deposit_summary.dedupe_key` | 중복 판정 키. 접수번호가 있으면 `sid:<submission_id>`, 없으면(구버전 담당자 웹) `bh:<batch_hash>\|<year_month>`. **`UNIQUE(restaurant_id, dedupe_key)`** 가 옛 `UNIQUE(restaurant_id, batch_hash)`를 대신한다 — 옛 규칙은 "같은 명단을 별도로 결제해 다시 보내는" 정상 업무를 영구히 삼켰다. `batch_hash`에는 조회용 **비유니크** 인덱스(`idx_summary_batch_lookup`)만 남는다 |
| `public_key_registry.deregistered_at` | 등록 해제 = 30일 휴지통(PROTOCOL §4.12). 담당자에게는 즉시 '없는 가게'지만 소유 증명과 백업 되찾기는 30일간 그대로 된다 |
| `agency_keycheck.agency_domain` | 확인 이력을 남긴 담당자의 **인증된 이메일 도메인**. 기관·부서명은 담당자 자칭이라, 이 결속이 없으면 남의 기관명을 적어 그 부서의 거래처·지문을 읽어갈 수 있었다. 조회는 토큰 도메인이 같은 행만 반환하고 **NULL인 레거시 행은 반환하지 않는다**(재확인 1회로 채워진다) |

마이그레이션 7문은 `server/migrations-2026-09.sql`에 있다 — **문 2(백필)가 문 4(UNIQUE 인덱스)보다 먼저** 실행되어야 한다([07](07-deploy-runbook.md) §4).

---

## 9. ⚠️ localStorage / 저장소 오리진 종속성

**IndexedDB·localStorage·sessionStorage는 모두 오리진(scheme+host+port) 단위다.** 도메인을 바꾸면 데이터는 이전되지 않는다.

| 서피스 | 저장소 | 오리진 이동 시 |
|---|---|---|
| 음식점 앱 | IndexedDB `prepaid-ledger-db` (+ 폴백 `localStorage['prepaid-ledger-local']`) | **원장 전체 소실.** 백업 JSON + 열쇠 백업으로만 이전 가능 |
| 담당자 웹 | `localStorage`(`relay-server`, `bapjangbu_terms_agreed`, **`agency-token`** = 토큰·이메일·인증 시각 — beta.61부터, 89일 뒤 스스로 버림·저장소가 막히면 `sessionStorage`로 폴백), `sessionStorage`(`agency-sent-v1` — 보낸 기록의 솔트 해시) | 재인증·재동의만 하면 됨(피해 작음). 명단 내용(직원명·금액)은 어느 저장소에도 두지 않는다 |
| 직원용 앱(별도 리포) | `localStorage` | 개인 기록 소실. 백업 JSON으로만 이전 |

- 옛 주소 `nulmaru.github.io/Prepaid_PWA` → `app.bapjangbu.com` 은 **다른 오리진**이다. 옛 주소로 설치한 사용자가 남아 있다면 자동 이전은 없다.
- `staff.bapjangbu.com` 전환은 시범 사용자 0명일 때 끝냈기 때문에 이전 비용이 0이었다. **앞으로 어떤 서피스든 도메인을 바꾸려면 "사용자가 생기기 전"이 유일한 무비용 시점**이다.
- Chrome "사이트 데이터 삭제"도 동일하게 전멸시킨다 — 앱이 백업 배너로 상시 경고한다.
