// 서비스 종료판 중계 서버(PROTOCOL §10 "서비스 종료 응답(service_ended)"). **지금은 배포하지 않는다** — 서버 기능을 실제로
// 끝내기로 결정했을 때만 `npx wrangler deploy -c wrangler.ended.toml`로 올린다(절차: docs/handover/07-deploy-runbook.md §14).
//
// 종료판은 D1·secret에 접근하지 않고, 모든 경로·메서드·본문에 같은 답을 준다:
//   · OPTIONS → 204 + CORS 머리글(아래 PREFLIGHT_HEADERS)
//   · 그 밖   → 410 + {"error":"service_ended","ended_at":"YYYY-MM-DD"} (그 밖의 필드 없음 — 사람 말 문장은 앱·웹이 만든다)
// 절대 주지 않는 답: 2xx·3xx·401·403·404·429·5xx, HTML 본문, CORS 머리글이 없는 응답.
//   (예: /api/registered의 200 [] — 앱이 "등록이 해제됐어요"로 잘못 읽는다. CORS가 없으면 브라우저가 상태 코드를 숨겨 '와이파이 문제'로만 보인다.)
// ended_at: env.ENDED_AT(한국 날짜 'YYYY-MM-DD')가 있으면 그 값. 없거나 모양이 틀리면 ended_at 필드를 빼고 {"error":"service_ended"}만
// 준다 — 요청한 날의 날짜를 지어내면 화면이 매일 "오늘 끝났어요"라고 말하게 된다.

const ENDED_AT_RE = /^\d{4}-\d{2}-\d{2}$/;
const PREFLIGHT_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Auth-Token, X-Agency-Token',
  'Access-Control-Max-Age': '86400'
};

export function kstDate(now) {
  const d = new Date(Number(now) + 9 * 60 * 60 * 1000);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

export function endedResponse(request, env, now = Date.now()) {
  if (request && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: PREFLIGHT_HEADERS });
  const v = env && typeof env.ENDED_AT === 'string' ? env.ENDED_AT.trim() : '';
  const body = ENDED_AT_RE.test(v) ? { error: 'service_ended', ended_at: v } : { error: 'service_ended' };
  void now;
  return new Response(JSON.stringify(body), {
    status: 410,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export default {
  async fetch(request, env) {
    // 본문을 읽지 않는다(크기·모양과 상관없이 같은 답). 어떤 예외도 410 밖으로 새지 않게 한 겹 더 감싼다.
    try { return endedResponse(request, env); }
    catch (_) { return endedResponse({ method: 'GET' }, {}); }
  }
};
