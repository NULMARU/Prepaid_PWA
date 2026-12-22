# 08 — 음식점 앱 프런트엔드 규약

대상: `index.html`(약 2,600줄·370KB 단일 파일, 인라인 `<style>` + 단일 `<script>`).
**이 문서의 규칙은 취향이 아니라 전부 실사용 사고에서 나온 것이다.** 어기면 돈이 어긋나거나 손님이 입력을 못 한다.

---

## 0. 파일 구조 읽는 법

- 섹션 배너: JS는 `// ── 제목 ──`, CSS는 `/* ─── 제목 ─── */`. **배너로 grep해서 이동하는 것이 유일하게 실용적인 탐색법**이다(한 함수 = 한 줄인 경우가 많아 줄 번호는 금방 낡는다).
- 순서(대략): 상수·타이머 → 안드로이드 뒤로가기 → 유틸 → 그룹핑/정렬 → IndexedDB·잔액·해시체인 → 암호 모듈 → 중계 서버 연동 → 직접 전달 수신 → UI → PIN/손님 화면 → 부분 갱신 3종 → 초기 설정 → 렌더 → 화면 HTML → 모달 → 유휴 타이머 → 이벤트(액션 맵) → CRUD → 백업/복원 → CSV → 서명 패드 → 설정 화면 → SW 등록 → `init()`.
- 상태는 **`state` 리터럴 하나**(약 60개 최상위 키). `state.data`(= `{employees, transactions, meta}`)만 영속이고 나머지는 전부 휘발성이다. 특히 `lockView` 이하 손님 화면 상태는 코드 주석이 못을 박아 둔다:
  > `// 손님 화면 상태(lockView 이하)는 전부 휘발성이다 — IndexedDB·백업 JSON에 절대 기록하지 않는다.`
  > `//   "손님은 요청을 만들고, 사장님은 기록을 만든다" — 이 4개는 요청이지 기록이 아니다.`
- **라우터가 없다.** 화면 전환은 순수 상태: `state.screen`(`home|history|settings`), `state.pinLocked`+`state.lockView`, `state.custStage`(`search|confirm|compose|self`), `state.modal.type`, `state.setupStep`. History API는 **안드로이드 뒤로가기 트랩** 용도로만 쓴다(`__retrap`).

---

## 1. 전면 재렌더 구조 — 이 앱의 근본 제약

`render()` → `custComposeGuard()` 통과 시 `renderCore()` → **`#app`의 `innerHTML`을 통째로 교체**한다(5개 상호배타 분기: 로딩 / 초기설정 / 잠금 / 가이드 / 본 화면). 교체 후 포커스·캐럿(`fid`/`ss`/`se`)과 그룹 헤더 포커스(`fgKey`)를 수동 복구한다.

즉 **재렌더가 도는 순간, DOM에만 있던 모든 것은 사라진다** — 입력 중인 값, 그린 서명, 소프트키보드 연결, IME 조합 상태.

### 렌더 규칙 2대 원칙

> **원칙 1 — 입력이 있는 화면은 부분 갱신한다.**
> 실시간 필터·실시간 표시가 붙은 화면에서는 절대 전체 `render()`를 부르지 말고, **표시 조각만** 갈아끼운다.
>
> **원칙 2 — 사용자 입력값은 반드시 `state`에 흡수한다.**
> DOM에만 있는 값은 재렌더에서 살아남지 못한다. 프리필이 있는 화면에서는 되돌림이 **빈 칸이 아니라 '그럴듯한 오답'** 이라 실패가 눈에 보이지 않는다.

#### 원칙 1의 근거 — beta.20 모바일 IME 사고

손님 이름 검색이 글자마다 전체 재렌더를 돌렸다. 데스크톱은 무증상이었지만 폰에서는 치명적이었다(`custSearchPatch` 주석):

> `// (a) 포커스된 입력 노드가 DOM에서 제거되는 순간 소프트키보드의 입력 연결이 끊긴다 → 키보드가 닫힌다.`
> `// (b) 한글 IME는 음절이 확정될 때 compositionend → compositionstart → input 이 **한 키에서** 흐른다. … → 화면의 입력창에는 그 글자가 영영 안 찍힌다("스마트폰에서 입력이 안 된다"의 정체).`
> `//   ⚠️ 조합 중(composing)에는 절대 전체 render로 넘기지 않는다 — 조합 중 노드 교체가 곧 입력 유실이다.`

#### 원칙 2의 근거 — beta.21 금액 되돌림 사고

사장님이 손님 요청 9,000원을 25,000원으로 고쳐도, 그 사이 render가 한 번 돌면 조용히 9,000원으로 되돌아갔다(`captureUsageInputs` 주석):

> `// 화면은 멀쩡해 보이고 사장님은 그대로 저장한다.`

트리거는 사소한 것들이었다 — [서명 다시 받기], 토스트 표시, **`online`/`offline` 이벤트**(지하 식당의 와이파이 경계). 그래서 `render`를 부르기 전에 반드시 `captureUsageInputs()`를 지나도록 못을 박아 두었다.

### 현재 부분 갱신 함수 목록 (여기에 없는 화면에 입력을 붙이면 사고다)

| 함수 | 갱신 범위 |
|---|---|
| `custSearchPatch()` | `#custResults`만 + `syncCustClear()` |
| `syncCustClear(q)` | `.cust-clear` ✕ 버튼만 |
| `custAmountPatch()` | `#custAmtBig`·`#custAmtBal`·`#custAmtAfter`·`#custAmtErr`의 `textContent`만 |
| `custComposeGuard()` | 최후의 방벽 — `custAmountPatch()`+`paintToast()` 후 `renderCore()` 스킵 |
| `paintToast()` | `.toast` 노드 한 개 |
| `schedulePinDelayTick()` | `#pinDelayLeft`만 |
| `setup-terms-toggle` / `terms-toggle` 액션 | 버튼 `disabled`만 |
| `onInput`의 setup-manual draft 분기 | `state.setupManualDraft`에 쓰고 렌더 없이 return |

게이트 헬퍼: `signInProgress()`, `renderIsDisruptive()`, `custComposeActive()`, `custDraftDirty()`, `captureUsageInputs()`.

### `change` 이벤트를 받지 않는 이유 (규약)

`onInput`은 `input`만 받고 `change`는 **의도적으로 무시**한다:

> `// 화면이 바뀌며 입력창이 제거될 때 blur와 함께 늦은 change가 날아와 innerHTML 교체 도중 render를 재진입시킨다 → "The node to be removed is no longer a child of this node"로 그 렌더가 통째로 실패한다.`

새 입력을 추가할 때 `change` 리스너를 붙이지 말 것.

---

## 2. 캔버스 3중 보호 (서명)

금액 입력과 서명 캔버스가 **한 화면에 공존**하는 `custStage==='compose'` 화면 때문에 도입된 계약. 원문 주석이 규범이다:

> `//     방어는 3중이다 — 셋 다 있어야 한다:`
> `//       (1) 금액 입력·빠른 금액은 render를 부르지 않는다 → custAmountPatch가 표시 세 조각만 갈아끼운다.`
> `//       (2) 비동기 render(토스트·online/offline·visibilitychange·refreshInboxCount·QR/WebAuthn 감지)는 renderIsDisruptive() 게이트를 지난다 — 획이 있으면 signInProgress()가 true라 전부 미뤄진다.`
> `//       (3) 최후의 방벽: render() 자체가 custComposeGuard()로 강등된다(획이 있는 통합 화면에서는 전체 재렌더 대신 부분 갱신). 어떤 경로가 실수로 render를 불러도 서명이 살아남는다.`

**(1)** `#custAmtBig`·`#custAmtBal`·`#custAmtAfter`·`#custAmtErr` **네 id는 계약이다.** 하나라도 바꾸면 `custAmountPatch()`가 `false`를 돌려주고 전체 render로 빠져 서명이 사라진다.

**(2)** `signInProgress()`는 `document.activeElement`가 아니라 **캔버스에 직접 획 유무를 묻는다** — 캔버스는 `preventDefault` 때문에 절대 포커스를 받지 못하므로 activeElement 기반 판정은 죽은 조건이었다. 동시에 **빈 캔버스는 막지 않는다**(막으면 화면이 영구히 굳는다).

**(3)** `function render(){ if(!custComposeGuard()) renderCore(); armIdle() }` — 게이트를 빼먹은 새 경로가 생겨도 살아남게 하는 구조적 방어.

### 부속 규칙

- **획 좌표 기억(사실상 4번째 보호)** — `initSignPad()`가 `strokes`를 보관하고 리사이즈/회전 시 재렌더한다. 예전에는 backing store가 한 번만 잡혀 **오른쪽 약 12%가 아예 기록되지 않고**, 이미 그린 획은 눌려 보였다(`손님은 아무 경고 없이 "찌그러진 서명"을 남긴다`). 재렌더 배율은 반드시 **작은 쪽 하나**(`Math.min(d.w/w, d.h/h)`) — 가로·세로를 따로 쓰면 서명이 찌그러진다.
- **리스너는 앱 전역에 딱 하나** — `resize`/`orientationchange` → `onSignViewportChange()`(100ms 디바운스) → `signPad.resize()`.
  > `// 캔버스마다 달면 렌더 교체 때마다 떨어져 나간 캔버스를 붙든 리스너가 쌓인다.`
- **`signPad`는 먼저 끊고 다시 잡는다** — 죽은 캔버스를 가리키는 `signPad`는 ① 빈 서명이 저장을 통과하고 ② `signInProgress()`가 영원히 true가 되어 화면이 굳는, 두 가지 사고를 동시에 만든다.
- **캔버스 위 움직임만으로 유휴 시계를 연장하지 않는다**(`armIfDrawing`이 `drawing===true`일 때만 `markInput()`). 태블릿에 손바닥만 얹혀 있어도 자동 잠금이 무한히 미뤄진다.
- 서명 저장 형식은 JPEG q=0.5 data URL.

---

## 3. 액션 맵 (`data-a`) 패턴

- 레지스트리: `const clickActions = { 'action-id': (el)=>{…} }` — 약 112개.
- 위임: `document.addEventListener('click', onClick)` 하나. `onClick`은
  ```js
  const el = e.target.closest('[data-a]'); if(!el) return;
  if (lockScreenActive() && !LOCK_ALLOWED.has(el.dataset.a)) return;
  const fn = clickActions[el.dataset.a]; if (fn) await fn(el);
  ```
- 페이로드는 형제 `data-*` 속성으로 전달: `data-id`, `data-screen`, `data-dept`, `data-g`, `data-amount`, `data-idx`, `data-ctx`, `data-sid`, `data-name`, `data-addr`, `data-tel`.
- 네이밍: 소문자 케밥, 도메인 접두어로 묶는다 — `cust-*`(손님/잠금 화면), `pin-*`, `setup-*`, `relay-*`, `agency-*`, `guide-*`, `emp-phone-*`, `save-*`, `fill-*`, `toggle-*`, `quick-*`, `terms-*`, `cloud-*`.
- **키보드 등가성**: `[role="button"][tabindex="0"]`(홈 그룹 헤더 등)은 브라우저가 Enter/Space를 눌러주지 않으므로 전역 `keydown` 위임이 `.click()`을 합성한다. `role="button"` 요소를 새로 만들면 이 규칙에 얹혀 있는지 확인할 것.
- 테스트 훅: `window.__prepaidTestHooks.clickActionKeys()`.

### 잠금(손님) 화면 allowlist — `LOCK_ALLOWED`

```js
const LOCK_ALLOWED = new Set(['pin-key','pin-reset','pin-forgot','pin-forgot-cancel','pin-forgot-restore',
 'lock-to-pin','pin-to-cust','cust-pick','cust-confirm','cust-cancel','cust-clear','cust-back',
 'cust-call-owner','cust-request','cust-history','cust-amt-quick','cust-sign-clear','cust-sign-submit',
 'pass-ok','pass-cancel','pass-toggle',   // beta.52 — PIN 복구 화면의 열쇠·백업 파일 암호 입력창
 'choice-pick']);                          // beta.55 — PIN 복구 화면 복원의 앱 안 선택창(열린 창이 없으면 무동작, 잠글 때 열린 창은 취소)
```

> `//   ⚠️ 이 목록에 원장을 쓰는 액션을 추가하지 말 것. 손님은 '요청'만 만들 수 있고 '기록'은 만들 수 없다.`

4중 강제:
1. `onClick` 진입부 화이트리스트.
2. `onInput` — 잠금 중에는 `#custSearchInput`·`#custAmountInput` 두 개만, 그리고 `change`는 거부.
3. 파일 input 3종(`onRestoreFile`·`onCsvFile`·`onDirectTransferFile`)이 각자 재차 방어(`// 잠금 중 파일 경로 차단(2중 안전장치)`). 유일한 예외는 1회성 `allowLockedRestore`(PIN 분실 복구).
4. 안드로이드 뒤로가기: `if(state.pinLocked){__retrap();return}`.

**1.0(PN) — 잠금 중 쓰기는 '임시 저장' 하나뿐이다.** 허용 목록에 `cust-hold-start`·`hold-key`·`hold-pad-back` 셋이 더해졌다. 이 셋이 저장소에 닿는 길은 `holdLockedWrite(patch)` 하나이고, 그 함수는 `holdQueue`·`holdFails` 두 키 밖의 패치를 거절한다(거래·직원·다른 meta는 이 길로 쓸 수 없다). 확인 번호 판(`#holdPad`)은 compose 화면 위에 **조각만** 덮어 그리고(`paintHoldPad`) render를 부르지 않는다 — 캔버스 3중 보호 그대로, [뒤로]면 서명 그림이 바이트까지 같다. 확인 번호는 손님 화면의 글자·속성·`data-*`·토스트 어디에도 싣지 않고 `holdTry` 안에서만 비교한다. 장부에 넣는 일(`holdConfirm`)은 사장님 화면에서만, 사용 등록과 같은 `makeUseTx`로. `harness/hold.e2e.mjs`의 LOCK이 허용 목록 기대값·판을 연 채 전 액션 스윕·바이트 비교로 고정한다.

추가로 `toast()`는 잠금 중 억제된다. 유일한 파괴 경로인 PIN 분실 복구 화면은 **진입 후 60초 카운트다운**(`recoveryReady()`)으로 이중 방어된다.

자세한 계약 성격은 [04-contracts.md](04-contracts.md) 참조.

---

## 4. 접힘(fits) 계약

⚠️ **`fits`는 `index.html`의 식별자가 아니다.** 하니스 `harness/responsive.e2e.mjs`의 `fitsInFirstViewport(page, tag)`가 검증하는 **레이아웃 계약**의 이름이다.

무엇을 단언하나:
- **초기 뷰포트(`scrollY === 0`)에서 잰다** — `scrollIntoView` 후에 재지 않는다(관대함 봉인).
- 대상: `#custAmountInput`, `.cust-sig #signCanvas`의 **윗변·아랫변 모두**, `.cust-actions` 버튼 3개 **전부**, `.cust-links` 버튼 2개.
- 조건: `top >= -1 && bottom <= innerHeight + 1`. 버튼 높이 ≥ 48px, 온보딩 터치 타깃 ≥ 44px.
- 적용 폭: 폰 `width <= 767` + **beta.55 태블릿 6종**(1024×768·1180×820·1280×800·960×600 가로, 768×1024·800×1280 세로) — 손님 compose·사장님 확인(PIN)·사용 모달·증표.
- 실측 근거: beta.22 iPhone 13에서 서명판은 180px 중 107px만 보였고 [사장님 확인 받기]는 **화면 밖 174px 아래**였다.

CSS 쪽 대응 규칙: 폰 세로 여유는 CSS로만 되돌려 받는다.
> `⚠️ 여기는 전부 CSS다 — 캔버스 노드를 만들거나 갈아치우지 않는다(3중 보호 계약 불변).`

**새 화면을 만들면 fits 계약도 함께 확장할 것**(CLAUDE.md 2026-08-03 항목의 교훈: 한 화면에만 걸면 나머지는 구조적으로 검증되지 않는다). 서명판 높이는 `clamp(120px, 20svh, 170px)` — **`dvh`가 아니라 `svh`** 다(주소창이 접힐 때마다 캔버스가 출렁여 채택).

---

## 5. 그 밖의 못 박힌 규칙 (짧게, 근거와 함께)

| 규칙 | 근거 |
|---|---|
| `empMatchKey`는 표시 라벨 기준(`orgDeptLabel|name`)을 **좁히지 말 것** | `⚠️ 이 키를 org\|dept\|name 같은 "저장 형태" 기준으로 되돌리면 돈이 두 장부로 갈라진다` |
| 금액 파싱은 `parseWon`만, 10진 정수만 허용 | `Number()`는 `0x2710`·`1e4`·`0b11`·전각을 조용히 받는다 — `돈에서는 그 관용이 곧 사고다` |
| 새 거래의 `createdAt`은 반드시 `nextTxTime()` | `Math.random()`·`Date.now()` 직접 사용 금지 — 비결정적 버그로 체인 오판이 났다 |
| 유휴 만료는 `lastInputAt` 기준 절대시각, `markInput()`만 연장 | 예전엔 `armIdle`이 리셋이라 `반복 호출되는 렌더 하나가 유휴 복귀를 영원히 밀어냈다`(손님 이름·잔액 무기한 노출) |
| `clearBusy`는 반드시 렌더한다 | 안 하면 "저장 중" 오버레이가 남고 자동 잠금이 안 걸린다 |
| 소속 `datalist`는 문서에 **하나만** 렌더 | 중복 id 때문에 모달 입력이 빈 목록을 읽었다 |
| 화면 전환은 지역 변수 `stage`가 아니라 `state.custStage`를 함께 고쳐야 한다 | beta.25 — 강등을 지역 변수로만 하면 세 곳의 리더가 어긋난다 |
| 사장님 홈 검색은 **부분 일치**, 손님 검색은 **접두 일치**(`nameStartsWith`) | 용도가 다르다(주석 명시). 통일하지 말 것 |
| 손님 화면 왕복 시 **금액은 보존, 서명은 재작성** | 서명 dataURL 사본을 만들면 "요청은 휘발성" 불변식이 깨진다 |

---

## 5a. beta.55에서 생긴 공통 장치 (새 코드는 이것을 쓴다)

| 장치 | 규약 |
|---|---|
| **앱 안 창 3종** — `askChoice({title,lines,buttons})` · `askText({…검증 함수})` · `state.passDialog`(`askBackupPass`) | 기본 팝업(`window.prompt/confirm/alert`)을 **새로 만들지 않는다**. 셋 다 `overlaysHtml()`에 그려 setupGuide·PIN 복구 화면 위에도 뜬다. 열려 있는 동안 `canAutoLock()`은 거짓이지만 `TIMERS.modalIdleCap`(10분) 상한으로는 잠긴다(B-10). 진한 버튼(`cls:'btn-primary'`)은 하나 — 위험한 선택지는 기본을 **[취소]** 로(되찾기에서 건수가 줄 때). busy 오버레이가 창을 덮으므로 띄우기 전 `clearBusy()`. 남아 있는 기본 팝업: 전체 초기화 확인(`confirmWipeWithBackup`의 `window.confirm` 2회) — 미결 |
| **입력 초안 보존** — `FORM_DRAFT_IDS` | 설정 화면의 입력칸(빠른 등록·가게 이름·연락처·새 부서)은 재렌더 전 값을 흡수해 되돌린다(C1 — 토스트·와이파이 끊김 한 번에 전부 지워지던 사고). 새 입력칸은 이 목록에 id를 넣거나 자체 state로 흡수할 것 |
| **중계 호출** — `relayFetch(url, opts, ms)` | 모든 서버 요청은 이것으로(기본 20초, 백업 60초, 시간 초과는 `code:'timeout'`). 오류 문구는 `relayErrMsg(e, fallback)`·`relayCodeErr(code,msg)`·`RELAY_ERR_KO` — 영문 `e.message`를 사장님에게 보이지 않는다 |
| **한 번에 한 창** — `acquireInstanceLock()` | Web Locks `prepaid-ledger-db:one-window`를 앱 수명 동안 쥔다. 두 번째 창은 저장소조차 열지 않고 "다른 창에서 이미 열려 있어요"(1.5초 뒤). Web Locks가 없으면 `withTxLock` 안의 `instanceFreshBeforeWrite()`가 꼬리 앵커를 대조한다. ⚠️ 관련 변수는 `var`(init이 스크립트 중간에서 불림 — TDZ) · **하니스는 브라우저 컨텍스트를 분리**해야 한다 |
| **태블릿 가로 배치** | `@media(min-width:768px) and (orientation:landscape)`에서 손님 compose·PIN 화면을 두 칸 grid로(`.cust-col`·`.pin-col`은 세로에서 `display:contents`). **전부 CSS** — 캔버스 노드를 만들거나 옮기지 않는다(3중 보호 불변). 서명판 높이는 `svh`에 묶는다 |
| **서명 인코딩** — `signPad.toDataUrl()`(async)·`snapshot()`+`sigEncode()` | 새 서명은 1비트 PNG 320px. 호출 시점 획을 먼저 복사하므로 인코딩 중 획이 늘어도 섞이지 않는다. `cust-sign-submit`은 `custSignEncoding` 가드 |
| **사용 등록 창 초점** | 손님 요청(`preAmount>0`)으로 열리면 초점은 [저장] — 금액 칸에 두면 태블릿 키보드가 서명·버튼을 가린다(현장 보고). 사장님이 직접 연 창은 금액 칸 |
| **백업 상태 문구** — `guardStatus()` | 백업 파일 카드의 상태 상자·접힌 요약·홈 배너(`guardBanner()`)와 **주 1회 백업 창**(`ask.due` — beta.69)이 **같은 객체**를 읽는다. 백업 관련 문구·때를 다른 곳에서 따로 계산하지 말 것 |

---

## 5b. 1.0 시험판에서 생긴 공통 장치 (새 코드는 이것을 쓴다)

| 장치 | 규약 |
|---|---|
| **서버 상태는 `serverState()` 하나** | 값 `on`·`terms`·`gone`·`pending`·`blocked`·`local`·`ended`([03](03-data-model.md) §5a). 화면 분기(칩·배너·카드·완료 화면·백업 파일 카드)는 **이 함수만** 읽는다 — `relayRegistered()`(= "이 기기에 가게 번호가 있다"는 자료 사실)로 화면을 가르지 않는다. 같은 상태를 말하는 글자는 `serverStateText(st)`(홈 칩·[자동 등록] 카드 요약), `modeRowText(st)`(beta.68 설정 맨 위 "쓰는 방식" 줄 — 방식 이름은 `MODE_REG_NAME`·`MODE_LOCAL_NAME`, 꼬리표는 `MODE_REG_TAG`·`MODE_LOCAL_TAG`이고 제목으로 서는 두 곳(처음 설정의 방식 고르기 버튼·이 줄)에만 붙인다)와 `guardStatus()`(장부 지키기·홈 배너) 세 곳에서만 만든다. 새 상태를 늘리면 반응형 하니스의 `runStateProfile`(6폭 × 상태)에 넣는다 |
| **서버 호출의 문은 셋** — `relayLookupOk()` / `relayCanTalk()` / `relayActive()` | 서버를 부르는 새 코드는 셋 중 하나를 먼저 본다. `relayLookupOk()`(종료 아님) = 공개 조회(예전 가게 찾기·검색 배지)·**권리 행사**(등록 해제·서버 백업 지우기 — 약관 동의 전에도 막지 않는다), `relayCanTalk()`(종료 아님 + 약관 판 맞음) = 등록·인증·쓰기, `relayActive()`(`relayCanTalk()` + 가게 번호) = 등록 가게의 배경 호출(새 명단 확인·서버 백업·통보·관할 치유). 사장님이 누른 버튼이 문에 막히면 `relayGateCode()`·`relayGateNotice(code)` — 약관이면 약관 창을 열고 종료면 이유 한 줄. 마지막 방벽: `relayFetch` 입구가 종료면 네트워크 없이 `service_ended`를 던진다(문을 빼먹은 경로가 생겨도 종료 뒤 호출 0 — `server-gone.e2e.mjs`가 본다). 단, 기기 안에서 끝나는 일(직접 전달 파일 열기·파일 되찾기·백업 파일 만들기)은 문에 걸지 않는다 |
| **약관 창은 `openTermsWindow()` 하나** | 다시 동의 창(`state.modal.type==='terms'`)을 여는 길은 이 함수뿐이다 — 홈 칩(`terms-open`), [공공기관 명단 받기] 카드의 [약관 확인하고 동의하기], [앱 정보]의 한 줄, 막힌 서버 버튼(`relayGateNotice('terms_needed')`). 저절로 뜨는 조건은 `termsAutoDue()` 하나(판마다 한 번 — `termsLaterVer`). [나중에]·Esc·안드로이드 뒤로 가기는 `termsLater()`, 동의는 `terms-agree` — 둘 다 `termsAnswerBusy`로 한 번만 저장한다. 이 창은 90초 자동 잠금을 막지 않는다(`modalBlocksAutoLock`에서 제외 — 잠기면 답 없이 닫히고 다음 해제에 다시). 손님 인계 흐름 중에는 `state.termsHold`로 끼어들지 않는다. 동의 상자는 처음 설정·다시 동의 창 공용 `termsAgreeBlockHtml()` — 요약 ③은 `SERVER_MAY_STOP_NOTE` 그대로 |
| **실패 문구는 와이파이만 탓하지 않는다** — `relayFailText(e)` | 사장님이 누른 서버 작업의 실패는 `relayFailText`로 말한다: `network`·`timeout`이면 같은 출처 `HEAD ./manifest.json`(4초, `relayReachProbe()`)으로 연결을 확인하고, 응답이 오면 `server_unreachable`("인터넷은 연결돼 있는데 밥장부 서버가 답하지 않아요…")로 바꾼다. 하드코딩 "인터넷 연결을 확인하고…"를 새로 쓰지 않는다(`!navigator.onLine`일 때의 "인터넷 연결을 확인해 주세요."만 사실이므로 허용). `RELAY_ERR_KO`에 새 줄을 넣을 때는 `network:` 줄 바로 뒤에 |
| **고정 문구 상수** — `SERVICE_STAGE`·`SERVICE_OPERATOR_LINE`·`SERVER_MAY_STOP_NOTE`·`OPERATOR_NAME`·`TERMS_VER`(beta.68까지 있던 `MODE_QUESTION`은 처음 설정이 방식을 묻지 않게 되어 beta.69에서 없앴다) | 값의 원본은 `harness/service-stage.json`. 앱·담당자 웹·문서가 같은 글자를 쓴다(`check-static --v1` (e)(f)). "시범 운영 중"·고지 문장은 손님 화면·증표·사용 등록 창·홈 머리글에 넣지 않는다(설정 [앱 정보]·백업 파일 카드·동의 상자에만) |
| **백업 알림은 7일** — `BACKUP_REMIND_MS` | 등록 여부와 관계없이 "마지막으로 지켜진 때" 뒤 새 기록이 있고 7일이 지나면 알린다. 홈 배너 ✕ = 7일 미루기(`backupNag.snoozeUntil`, 열쇠·종료 안내는 제외). 서버 사본이 없는 가게의 첫 기록 직후 `maybeFirstRecordNag()`가 한 번 묻는다 — 사장님 화면에서 기록을 만드는 저장(직원 등록·충전·조정·CSV·빠른 등록)을 새로 만들면 그 뒤에 이 함수를 부를 것 |
| **새 명단 확인은 하루 한 번** — `inboxPassiveCheck()` / `inboxCheckByTap()` | 지나가는 순간(앱 열기·잠금 해제·다른 앱에서 돌아옴·인터넷 재연결)은 `inboxPassiveCheck()`(하루 한 번), 보러 들어간 순간(설정 진입·칩 누름·[새 명단 확인하기]·설정 맨 위 상태 줄의 [확인하기])은 바로. 주기 타이머를 만들지 않는다(켜 둔 태블릿 수 × 24시간이라 오히려 요청이 는다) |
| **설정 네 묶음과 카드 열쇠** (beta.69) | 맨 위 상태 줄(`.card.mode-row`) → **손님과 선금**(`enroll-manual`·`employees`·`depts`) → **백업 파일**(`ledger`) → **공공기관 명단 받기 · 서버 백업 (선택)**(`enroll-auto`·`cloud`·`contact`) → **가게 기본설정**(`basic`·`pin`·`hold`). 카드 열쇠(`data-card`)와 동작 이름(`data-a`)은 약관·하니스가 부르므로 **글자만 바꾸고 이름은 바꾸지 않는다**(새 카드 열쇠는 `cloud` 하나). 새 설정 화면 단언은 `settings.e2e.mjs`의 `layout()`이 묶음 머리글·카드 순서·머리글:카드 제목 = 100:85를 본다 |
| **켜는 절차는 설정을 마친 뒤의 전체 화면** (`enableFlow`, beta.69) | 처음 설정용 가게 찾기·부서 고르기 화면(kind `setup`)을 그대로 옮겨 쓴다(지우면 수술이 크고 현장에서 검증된 검사가 사라진다). `state.enableFlow`는 메모리뿐이고 잠금·화면 전환·완료·실패가 끈다. `setup-*` 동작은 `!setupComplete` 이거나 `enableFlow`일 때만 듣는다(설정을 마친 가게에서 강제로 불러도 저장·요청이 변하지 않는지 `mode.e2e.mjs`가 본다). **서버로 장부가 올라가는 첫 요청은 [켜기] 뒤에만** — 3/3의 체크를 푼 가게는 한 번도 올라가지 않는다 |
| **주 1회 백업 창은 `guardStatus().ask`에서만** (beta.69) | 뜨는 때는 홈 알림 줄이 "백업해 달라"고 말할 때와 같다(`ask.due`) + `laterUntil`·첫 기록 창 하루 뒤·임시 저장 대기 0건·옮기는 중 아님. 띄우는 자리는 `handlePinKey` 성공 뒤(손님 인계가 아닌 갈래) 한 곳이고 `render()` 안에서 띄우지 않는다. **자동 잠금을 막지 않는다**(`choiceDialog.autoLockOk`). 진한 버튼은 `backupPrimary()` 한 함수 |
| **한 대에서만 — 옮기는 중 막이는 세 겹 + 서버 쪽 동작 목록** (`deviceMove`, beta.69) | 기록 쓰기는 ① `withTxLock` 입구(이유를 말함) ② `repo.apply`(직원·거래 변경 거절 — `holdTagEmployees`보다 앞) ③ `withTxLock`을 지나지 않는 `setPhone`·`setPhoneConsent`·`restoreEmployee`. 서버로 가는 사장님 동작은 화면 쪽 목록 `DEVMOVE_SRV_ACTIONS`와 함수 입구 `devMoveSrvBlocked()`가 막는다. **`restoreLedger` 안에는 막이를 넣지 않는다**(비밀번호 분실 복구 길이 같은 함수를 쓴다) — 설정의 되찾기 버튼 쪽에서 막는다. `relayStop()`·`fullReset()` 본문은 약관이 부르는 버튼이라 그대로 |

---

## 6. Service Worker / 버전 문자열 (⚠️ 수동 동기화)

- `index.html`: `const APP_VERSION='1.0.0-beta.NN'` — 백업 JSON의 `appVersion`과 설정 화면 표시용. **캐시 버스팅에 쓰이지 않는다.**
- `sw.js`: `const CACHE_NAME='prepaid-ledger-v1.0.0-beta.NN'` — **실제 캐시 키.**
- **두 문자열을 코드가 대조하지 않는다.** 릴리스마다 사람이 둘 다 올려야 한다.
- SW 등록은 `navigator.serviceWorker.register('./sw.js').catch(()=>{})`뿐 — `updatefound`/`waiting`/`controllerchange` 처리도, 새로고침 프롬프트도 없다.
- fetch 전략: **HTML은 네트워크 우선**(오프라인일 때만 캐시 폴백 — 구버전에 갇히는 문제 방지), 그 외 자산은 stale-while-revalidate. 그래서 온라인이면 `CACHE_NAME`을 안 올려도 대체로 자가 치유된다.
- `ASSETS` 프리캐시는 `agency-depts/` 중 `seoul.json` 하나뿐. 나머지 시도는 lazy fetch 후 SWR로 캐시에 들어간다.
- 전면 초기화 경로 `clearAppCachesAndWorker()`가 모든 캐시 삭제 + SW 등록 해제를 수행한다.

---

## 7. 새 화면·새 기능을 추가할 때 체크리스트

1. 입력이 있는 화면인가 → **부분 갱신 함수를 만든다**(전체 render 금지). 조합 중(`composing`)에는 절대 render로 넘기지 않는다.
2. 프리필이 있는가 → **입력값을 `state`에 흡수**하는 capture 함수를 만들고, 모든 render 호출 앞에 둔다.
3. 캔버스가 있는가 → 3중 보호 전부에 등록(부분 갱신 대상 id, `renderIsDisruptive` 게이트, `custComposeGuard` 강등 분기).
4. 잠금 화면에서 도달 가능한가 → `LOCK_ALLOWED`에 넣되 **원장 쓰기 경로가 아닌지** 확인. `onInput` 화이트리스트도 함께.
5. 폰에서 한 화면에 들어오는가 → `harness/responsive.e2e.mjs`의 `fits` 계약을 그 화면으로 **확장**([06-testing.md](06-testing.md)).
6. `role="button"`을 썼는가 → 키보드 등가성(Enter/Space) 위임에 걸리는 마크업인지 확인.
7. 거래를 쓰는가 → `nextTxTime()`·`makeTx(…, chainTip())` 경유, `parseWon`으로 금액 파싱.
8. 릴리스 → `APP_VERSION`과 `sw.js`의 `CACHE_NAME`을 **함께** 올린다.
9. 서버를 부르는가 → 문 함수 셋 중 하나를 먼저(§5b). 화면에 서버 상태를 말하는가 → `serverState()`·`serverStateText()`·`guardStatus()`에서만.
