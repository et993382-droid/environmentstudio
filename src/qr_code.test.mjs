import test from "node:test";
import assert from "node:assert/strict";
import {
  storeGuestUrl, storeAdminUrl, qrMatrix, qrSvgString, qrSvgDataUrl, qrFileName,
} from "./qr_code.js";

test("QR: 가게 손님용 링크(?store=code) 생성", () => {
  const base = "https://studio.example.com/";
  assert.equal(storeGuestUrl("gangnam-stay", base), "https://studio.example.com/?store=gangnam-stay");
  assert.equal(storeAdminUrl("gangnam-stay", base), "https://studio.example.com/?store=gangnam-stay&role=admin");
  assert.match(storeGuestUrl("my store", base), /my%20store/);
});

test("QR: 로컬 생성 행렬·SVG — 외부 API 없이 유효한 QR 모양", () => {
  const url = storeGuestUrl("gangnam-stay", "https://studio.example.com/");
  const m = qrMatrix(url);
  assert.ok(m.size >= 21 && m.size <= 177, `size=${m.size}`);
  assert.equal(m.modules.length, m.size);
  assert.equal(m.modules[0].length, m.size);
  // QR 규격: 세 모서리의 7×7 파인더 패턴(가장자리 검정, 안쪽 흰 테두리, 중심 3×3 검정)
  const finderOk = (r0, c0) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const want = ring || core;
        assert.equal(m.modules[r0 + r][c0 + c], want, `finder (${r0},${c0}) at (${r},${c})`);
      }
    }
  };
  finderOk(0, 0);
  finderOk(0, m.size - 7);
  finderOk(m.size - 7, 0);
  // 정보가 다르면 QR 도 달라진다
  const m2 = qrMatrix(storeGuestUrl("hongdae-house", "https://studio.example.com/"));
  assert.notDeepEqual(m.modules, m2.modules);

  const svg = qrSvgString(url, { border: 4 });
  assert.match(svg, /^<svg /);
  assert.match(svg, /<path d="M/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(qrSvgDataUrl(url), /^data:image\/svg\+xml;charset=utf-8,/);
  assert.equal(qrFileName("gangnam-stay"), "store-gangnam-stay-qr.png");
});