// AWS Lambda 함수 (Node.js 20+, ESM)
// 역할: 브라우저 → (이 함수) → Anthropic API 중계. API 키는 여기(서버)에만 존재.
//
// 필요한 환경변수 (Lambda 콘솔 → 구성 → 환경 변수):
//   ANTHROPIC_API_KEY  : 필수. console.anthropic.com 에서 발급한 키.
//   ANTHROPIC_MODEL    : 선택. 기본값은 아래 DEFAULT_MODEL. 콘솔에서 현재 유효한 모델명 확인 권장.
//   ALLOW_ORIGIN       : 선택. CORS 허용 오리진. 기본 "*". 배포 후엔 S3/CloudFront 주소로 좁히는 걸 권장.

const DEFAULT_MODEL = "claude-haiku-4-5-20251001"; // 비용 절약용 기본값. 품질을 원하면 Sonnet 계열로 교체.

export const handler = async (event) => {
  const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || "*";
  const cors = {
    "Access-Control-Allow-Origin": ALLOW_ORIGIN,
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
    "Content-Type": "application/json",
  };

  // CORS preflight
  if (event.requestContext?.http?.method === "OPTIONS" || event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: cors, body: "" };
  }

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    return { statusCode: 500, headers: cors, body: JSON.stringify({ error: "서버에 API 키가 설정되지 않았습니다 (ANTHROPIC_API_KEY)." }) };
  }

  let payload;
  try {
    payload = typeof event.body === "string" ? JSON.parse(event.body) : (event.body || {});
  } catch {
    return { statusCode: 400, headers: cors, body: JSON.stringify({ error: "잘못된 요청 본문(JSON 파싱 실패)." }) };
  }

  const { system, messages, max_tokens = 2200 } = payload;
  if (!Array.isArray(messages) || messages.length === 0) {
    return { statusCode: 400, headers: cors, body: JSON.stringify({ error: "messages가 필요합니다." }) };
  }

  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;

  try {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({ model, max_tokens, system, messages }),
    });

    const data = await resp.json();
    if (!resp.ok) {
      // Anthropic이 준 에러 메시지를 그대로 전달(디버깅용). 키 자체는 노출 안 됨.
      return { statusCode: resp.status, headers: cors, body: JSON.stringify({ error: data?.error?.message || "Anthropic API 오류" }) };
    }
    // 텍스트만 뽑아서 돌려준다(프론트가 이걸 우선 사용).
    const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    return { statusCode: 200, headers: cors, body: JSON.stringify({ text }) };
  } catch (e) {
    return { statusCode: 502, headers: cors, body: JSON.stringify({ error: "Anthropic 호출 실패: " + (e?.message || String(e)) }) };
  }
};
