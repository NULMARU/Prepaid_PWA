#!/usr/bin/env bash
# 밥장부(선입금대장) 전체 재점검 — 한 번에 모든 것을 검증한다.
#   사용법:  bash harness/verify-all.sh
#   (선택) 다른 배포를 가리키려면: RELAY=... PAGES=... APP=... bash harness/verify-all.sh
#   (선택) 로컬 묶음만: VERIFY_LOCAL_ONLY=1 bash harness/verify-all.sh
#          — [2]의 라이브 스모크(phase2.live.mjs)는 라이브 서버에 진단용 가게(__diag_)를 등록했다가 해제한다(쓰기 요청).
#            배포 전 점검처럼 라이브에 쓰면 안 되는 때에는 이것으로 [2]·[3]을 건너뛴다.
set -u
cd "$(dirname "$0")/.."
RELAY="${RELAY:-https://prepaid-relay.sulsul-plus.workers.dev}"
PAGES="${PAGES:-https://agency.bapjangbu.com}"
APP="${APP:-https://app.bapjangbu.com/}"
pass=0; fail=0; noted=0
note(){ echo "  ⚠️ 참고: $1"; noted=$((noted+1)); }
ok(){ if [ "$1" = "0" ]; then echo "  ✅ $2"; pass=$((pass+1)); else echo "  ❌ $2"; fail=$((fail+1)); fi; }

echo "=================================================="
echo " 밥장부 전체 재점검  $(date '+%Y-%m-%d %H:%M')"
echo "=================================================="

echo; echo "[1] 로컬 자동 테스트"
node harness/prepaid.e2e.js >/tmp/v1.log 2>&1; grep -q '"ok": true' /tmp/v1.log; ok $? "phase1 e2e (설정·PIN·차감·서명·백업·초기화)"
{ node harness/phase2.e2e.mjs >/tmp/v2.log 2>&1 && node harness/phase2.migrate.mjs >/tmp/v2b.log 2>&1; }; test $? -eq 0; ok $? "phase2 목 하니스 ($(grep -oE '[0-9]+ 통과' /tmp/v2.log | tail -1)) + 라이브 스키마에 마이그레이션 문장 적용 ($(grep -oE '[0-9]+ 통과' /tmp/v2b.log | tail -1)) — 등록→암호화→복호화→batch_hash→변조탐지→해제"
# 1.0 화면(시험판 beta.66~): 처음 설정 한 길(beta.69 — 방식을 묻지 않음)·설정 네 묶음·주 1회 백업 창·한 대에서만(옮기기)·약관 다시 동의·서버 기능 종료·새 명단 하루 한 번·바쁠 때 임시 저장(확인 번호)
{ node harness/mode.e2e.mjs >/tmp/v10a.log 2>&1 && node harness/settings.e2e.mjs >/tmp/v10f.log 2>&1 && node harness/backup-window.e2e.mjs >/tmp/v10g.log 2>&1 && node harness/devmove.e2e.mjs >/tmp/v10h.log 2>&1 && node harness/terms.e2e.mjs >/tmp/v10b.log 2>&1 && node harness/server-gone.e2e.mjs >/tmp/v10c.log 2>&1 && node harness/inbox-check.e2e.mjs >/tmp/v10d.log 2>&1 && node harness/hold.e2e.mjs >/tmp/v10e.log 2>&1; }; test $? -eq 0; ok $? "1.0 화면 e2e — 처음 설정·켜는 절차(mode)·설정 네 묶음(settings)·주 1회 백업 창(backup-window)·한 대에서만(devmove)·약관 다시 동의(terms)·서버 기능 종료(server-gone)·새 명단 하루 한 번(inbox-check)·바쁠 때 임시 저장(hold)"
node harness/responsive.e2e.mjs >/tmp/v4.log 2>&1; test $? -eq 0; ok $? "폰 반응형 e2e ($(grep -oE '[0-9]+ 통과' /tmp/v4.log | tail -1)) — 360/390/412/768px 가로스크롤·이름잘림·모달버튼"
{ node harness/storeidx.test.mjs >/tmp/v5f.log 2>&1 && node harness/dongsearch.e2e.mjs >/tmp/v5.log 2>&1 && node harness/unregistered.e2e.mjs >/tmp/v5b.log 2>&1 && node harness/backup-pass.e2e.mjs >/tmp/v5c.log 2>&1 && node harness/install.e2e.mjs >/tmp/v5d.log 2>&1 && node harness/sw.e2e.mjs >/tmp/v5e.log 2>&1 && node harness/custsearch.e2e.mjs >/tmp/v5g.log 2>&1 && node harness/migrate.e2e.mjs >/tmp/v5h.log 2>&1; }; test $? -eq 0; ok $? "동 이름 검색 e2e ($(grep -oE '[0-9]+ 통과' /tmp/v5.log | tail -1)) + 미등록 가게 e2e ($(grep -oE '[0-9]+ 통과' /tmp/v5b.log | tail -1)) + 백업 암호 기억 e2e ($(grep -oE '[0-9]+ 통과' /tmp/v5c.log | tail -1)) + 손님 검색 e2e ($(grep -oE '[0-9]+ 통과' /tmp/v5g.log | tail -1)) + 기기 이전 리허설 e2e ($(grep -oE 'PASS [0-9]+/[0-9]+' /tmp/v5h.log | tail -1)) — zipmap 전 구역 완주·그만/계속 찾기·비추측 원칙·429 재시도·검색 중 입력 보존"
{ node harness/agency-xlsx.e2e.mjs && node harness/agency-csvchoice.e2e.mjs && node harness/agency-sent.e2e.mjs && node harness/agency-net.e2e.mjs && node harness/agency-auth.e2e.mjs && node harness/agency-terms.e2e.mjs && node harness/admin-dash.e2e.mjs; } >/tmp/v6.log 2>&1; test $? -eq 0; ok $? "담당자 웹·운영 대시보드 e2e ($(grep -oE '[0-9]+ pass' /tmp/v6.log | paste -sd+ - | sed 's/ pass//g' | bc) 통과) — 엑셀 양식·바꾸기/덧붙이기·급량개수×단가·보내기 완료 잠금·약관 판 재확인·CSP 해시"

node harness/check-static.mjs >/tmp/v7.log 2>&1; test $? -eq 0; ok $? "정적 계약 검사 — meta 키⊂META_KEYS·APP_VERSION=CACHE_NAME·NUL 바이트 없음·기관 수($(grep -oE '[0-9]+개 기관' /tmp/v7.log | head -1))·1.0 고정 문구·약관 판·종료 상수·CSP 해시$(grep -q '배포일 자리표시 [0-9]*곳' /tmp/v7.log && echo ' (경고: 배포일 자리표시 남음 — set-release-date.mjs)')"
node harness/check-links.mjs >/tmp/v8.log 2>&1; test $? -eq 0; ok $? "문서·홈페이지 링크 ($(grep -oE '링크 [0-9]+개' /tmp/v8.log | head -1), 깨짐 0 · 경고 $(grep -oE '경고 [0-9]+건' /tmp/v8.log | grep -oE '[0-9]+'))"
# 갱신 데이터 보존: 최신 live-v* 태그(1.0 이후), 없으면 live-beta* 태그, 그것도 없으면 origin/main의 앱으로 장부를 만들고 작업 트리 앱에서 필드 단위 비교(일반·서비스워커 2모드).
bash harness/upgrade-check.sh >/tmp/v9.log 2>&1; test $? -eq 0; ok $? "갱신 보존 ($(grep -m1 '^기준: ' /tmp/v9.log | sed -E 's/^기준: ([^ ]+) ([^ ]+).*/\2, 구버전=\1/'), $(grep -oE '결과: [0-9]+/[0-9]+' /tmp/v9.log | sed 's/결과: //' | paste -sd',' -)) — 구버전 앱으로 만든 장부를 작업 트리 앱이 그대로 여는지(일반·서비스워커 배포 경로)"

if [ "${VERIFY_LOCAL_ONLY:-}" = "1" ]; then
  echo; echo "[2]·[3] 라이브 항목은 건너뜀 (VERIFY_LOCAL_ONLY=1)"
  echo; echo "=================================================="
  echo " 결과(로컬만): $pass 통과 / $fail 실패"
  echo "=================================================="
  if [ "$fail" = "0" ]; then echo "🎉 로컬 묶음 전부 통과"; else echo "⚠️ 실패 항목 로그: /tmp/v1.log ~ /tmp/v10*.log (v7 정적 · v8 링크 · v9 갱신 보존 · v10 1.0 화면)"; fi
  exit $fail
fi

echo; echo "[2] 라이브 서버 (배포된 실제 시스템 + D1)"
node harness/phase2.live.mjs "$RELAY" >/tmp/v3.log 2>&1; test $? -eq 0; ok $? "phase2 라이브 6단계 ($(grep -oE '[0-9]+ 통과' /tmp/v3.log | head -1)) — 등록→조회→암호화 + 인증강제(무토큰/무효토큰 제출 401)→등록해제"
# 공공 API는 2026-08-08부터 **조건값에 한글이 들어가면 0건**을 돌려주는 회귀 상태다(상대 서비스 문제).
# 그래서 생존 확인은 우편번호(ASCII)로 하고, 상호는 서버가 받아온 후보에서 걸러 준다.
# 공공 API는 가끔 한 번 응답에 30초 넘게 걸리거나 오류를 준다(2026-11-14 배포 직후 실측 — 우리 서버는 정상).
# 한 번의 지연을 "0건"으로 읽지 않도록 최대 70초를 기다리고, 0건이면 두 번 더 물어본다.
# 가게 찾기의 주 경로는 가게 색인([3]의 '가게 색인' 항목)이고, 아래 셋은 예전 길(중계 서버가 공공데이터 서버에 직접 묻기)이다.
# 공공데이터가 느린 날(중계 서버가 503 public_api_timeout)은 우리 결함이 아니므로 '참고'로 적고 실패로 세지 않는다(2026-12-07).
# 그 밖의 답(500·빈 목록·접속 불가·폐업 포함)은 실패다. 느린 날이어도 중계 서버 자체는 [3]의 '중계 서버' 항목이 따로 본다.
pubprobe(){ # $1=질의 $2=본문을 남길 파일 → 출력 "<건수> <ok|slow|bad>"
  local i raw code body n
  for i in 1 2 3; do
    raw=$(curl -s -m 70 -w '\n%{http_code}' "$RELAY/api/restaurants?$1"); code="${raw##*$'\n'}"; body="${raw%$'\n'*}"
    n=$(printf '%s' "$body" | python3 -c "import sys,json;d=json.load(sys.stdin);print(len(d) if isinstance(d,list) else 0)" 2>/dev/null)
    if [ "${n:-0}" -gt 0 ]; then printf '%s' "$body" > "$2"; echo "$n ok"; return; fi
    sleep 5
  done
  if [ "$code" = "503" ] && printf '%s' "$body" | grep -q 'public_api_timeout'; then echo "0 slow"; else echo "0 bad"; fi
}
pubitem(){ # $1=건수 $2=상태 $3=이름
  case "$2" in
    ok) ok 0 "$3 — $1건";;
    slow) note "$3 — 공공데이터 서버가 느려 확인하지 못함(우리 결함 아님 · 가게 찾기는 색인으로 동작)";;
    *) ok 1 "$3 — 0건";;
  esac
}
rm -f /tmp/vpub1.json /tmp/vpub2.json
read -r N NS <<<"$(pubprobe "zip=05021" /tmp/vpub1.json)"
pubitem "$N" "$NS" "공공API 실검색(우편번호)"
read -r NQ NQS <<<"$(pubprobe "zip=05021&q=%EB%8F%84%EC%BF%84" /tmp/vpub2.json)"
pubitem "$NQ" "$NQS" "공공API 상호 필터(우편번호+상호)"
if [ "$NS" = "ok" ]; then
  PE=$(python3 -c "import sys,json;d=json.load(open('/tmp/vpub1.json'));print('OK' if not any('폐업' in x['status'] for x in d) else 'BAD')" 2>/dev/null)
  test "$PE" = "OK"; ok $? "폐업 자동 제외"
elif [ "$NS" = "slow" ]; then note "폐업 자동 제외 — 공공데이터 서버가 느려 확인하지 못함"
else ok 1 "폐업 자동 제외"; fi
curl -s -X POST "$RELAY/api/submit" -H "Content-Type: application/json" -d '{"summary":{},"blob":{"ciphertext":{"items":[1]}}}' | grep -q "형식 오류"; ok $? "평문 개인정보 제출 거부 (불변식 §1.2-1)"

echo; echo "[3] 3개 앱 접속"
# 버전은 APP_VERSION 상수에서 뽑는다 — 첫 등장 문자열을 집으면 본문 주석의 옛 버전(beta.27)이 걸려
# 구버전이 서빙되고 있어도 눈치채지 못한다. 로컬 index.html의 APP_VERSION과 일치해야 통과.
# (2026-12-10) beta.N만 뽑지 않고 APP_VERSION 문자열 전체를 비교한다 — 정식 번호(1.0.0·1.0.1…)에는 'beta.'가 없어
# 예전 방식이면 둘 다 빈 값이 되어 늘 실패했다. '1.0.0-beta.65'와 '1.0.0'도 서로 다르게 읽힌다.
appver() { grep -oE "APP_VERSION='[^']+'" | head -1 | sed -E "s/APP_VERSION='([^']+)'/\1/"; }
LOCALV=$(appver < index.html)
V=$(curl -s "$APP" | appver)
test -n "$V" && test "$V" = "$LOCALV"; ok $? "음식점 앱 버전 (라이브 ${V:-?} = 로컬 ${LOCALV:-?})"
test "$(curl -s -o /dev/null -w '%{http_code}' "$PAGES/")" = "200"; ok $? "담당자 웹 (200)"
# 중계 서버 접속 확인 — 앞선 라이브 하니스가 짧은 시간에 요청을 몰아 분당 레이트리밋(60)에
# 걸릴 수 있다. 서버가 살아 있는지 보는 검사이므로 한 번 실패하면 잠깐 쉬고 재시도한다.
# (2026-11-22) 공공데이터에 기대지 않는 경로로 본다 — /api/restaurants는 공공데이터가 무응답인 날 503이라 우리 서버가 멀쩡해도 실패로 읽혔다.
RC=$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$RELAY/api/registered?ids=x")
if [ "$RC" != "200" ]; then sleep 45; RC=$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$RELAY/api/registered?ids=x"); fi
test "$RC" = "200"; ok $? "중계 서버 (200)"
# (beta.61) 가게 색인 — 라이브에 있고 기준일이 10일 안인지(주 1회 예약 실행이 멈추면 여기서 드러난다. 60일 무커밋이면 GitHub가 예약을 멈춘다).
IDXB=$(curl -s -m 20 "${APP}storeidx/meta.json" | python3 -c "import sys,json,datetime;d=json.load(sys.stdin);b=datetime.date.fromisoformat(d['built']);print(d['built'] if d.get('v')==1 and d.get('total',0)>500000 and (datetime.date.today()-b).days<=10 else 'OLD:'+d['built'])" 2>/dev/null)
case "${IDXB:-none}" in OLD:*|none) false;; *) true;; esac; ok $? "가게 색인 (기준일 ${IDXB:-없음})"

echo; echo "=================================================="
echo " 결과: $pass 통과 / $fail 실패$( [ "$noted" != "0" ] && echo " / 참고 $noted" )"
echo "=================================================="
if [ "$fail" = "0" ] && [ "$noted" != "0" ]; then echo "✅ 실패 없음 — 참고 ${noted}건은 공공데이터 서버가 느려 확인하지 못한 항목(다른 날 다시 확인)"; elif [ "$fail" = "0" ]; then echo "🎉 전부 통과 — 시스템 정상"; else echo "⚠️ 실패 항목 로그: /tmp/v1.log ~ /tmp/v10*.log (v7 정적 · v8 링크 · v9 갱신 보존 · v10 1.0 화면)"; fi
exit $fail
