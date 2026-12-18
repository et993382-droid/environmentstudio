// 로컬 개발용 프록시 서버 (외부 라이브러리 없이 Node 내장 http만 사용).
// 목적: `npm run dev` 로 로컬에서 데모를 돌릴 때, 브라우저의 /api/claude 요청을
//       이 서버가 받아 Anthropic으로 중계한다. 키는 여기(서버)에만 둔다.
//
// 실행:
//   ANTHROPIC_API_KEY=sk-ant-... node proxy-server.js
//   (또는 .env 파일을 만들고 아래 dotenv 없이 shell에서 export)
//
// 그다음 다른 터미널에서:  npm run dev
// vite.config.js 가 /api → http://localhost:8787 로 넘겨준다.

import http from "node:http";

const PORT = process.env.PROXY_PORT || 8787;
const MODEL = process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001";
const KEY = process.env.ANTHROPIC_API_KEY;

if (!KEY) {
  console.error("❌ ANTHROPIC_API_KEY 환경변수가 없습니다. 예: ANTHROPIC_API_KEY=sk-ant-... node proxy-server.js");
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
    "Content-Type": "application/json",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  if (req.method !== "POST" || !req.url.startsWith("/api/claude")) {
    res.writeHead(404, cors); res.end(JSON.stringify({ error: "not found" })); return;
  }

  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    try {
      const { system, messages, max_tokens = 2200 } = JSON.parse(body || "{}");
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({ model: MODEL, max_tokens, system, messages }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        res.writeHead(resp.status, cors);
        res.end(JSON.stringify({ error: data?.error?.message || "Anthropic 오류" }));
        return;
      }
      const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
      res.writeHead(200, cors);
      res.end(JSON.stringify({ text }));
    } catch (e) {
      res.writeHead(502, cors);
      res.end(JSON.stringify({ error: String(e?.message || e) }));
    }
  });
});

server.listen(PORT, () => console.log(`✅ 로컬 프록시 실행 중: http://localhost:${PORT}  (모델: ${MODEL})`));
