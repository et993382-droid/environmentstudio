/* ══════════════════════════════════════════════
   qr_code.js — 가게 전용 QR 코드 (외부 API 없이 로컬 생성)
   · qrcode-generator 순수 JS 라이브러리로 QR 행렬을 만들고 SVG/Canvas(PNG)로 그린다.
   · 손님용 링크: <origin+path>?store=<code>
   ══════════════════════════════════════════════ */
import qrcode from "qrcode-generator";

export function storeGuestUrl(code, base) {
  const c = String(code == null ? "" : code).trim();
  const b = String(base == null ? "" : base);
  return `${b}?store=${encodeURIComponent(c)}`;
}

export function storeAdminUrl(code, base) {
  return `${storeGuestUrl(code, base)}&role=admin`;
}

// text → { size, modules: boolean[][], isDark(r,c) }
export function qrMatrix(text, opts = {}) {
  const ecc = ["L", "M", "Q", "H"].includes(opts.ecc) ? opts.ecc : "M";
  const qr = qrcode(0, ecc);
  qr.addData(String(text == null ? "" : text), "Byte");
  qr.make();
  const size = qr.getModuleCount();
  const modules = [];
  for (let r = 0; r < size; r++) {
    const row = [];
    for (let c = 0; c < size; c++) row.push(!!qr.isDark(r, c));
    modules.push(row);
  }
  return { size, modules, ecc, isDark: (r, c) => (r >= 0 && c >= 0 && r < size && c < size ? modules[r][c] : false) };
}

export function qrSvgString(text, opts = {}) {
  const border = Math.max(0, opts.border != null ? opts.border : 4);
  const dark = opts.dark || "#111111";
  const light = opts.light || "#ffffff";
  const m = qrMatrix(text, opts);
  const total = m.size + border * 2;
  let d = "";
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (m.modules[r][c]) d += `M${c + border} ${r + border}h1v1h-1z`;
    }
  }
  const title = String(opts.title || "QR 코드").replace(/[<>&"]/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="${title}"><rect width="${total}" height="${total}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}

export function qrSvgDataUrl(text, opts = {}) {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(qrSvgString(text, opts));
}

// Canvas 에 QR 을 그린다(브라우저). moduleSize 픽셀/칸.
export function drawQrOnCanvas(canvas, text, opts = {}) {
  const border = Math.max(0, opts.border != null ? opts.border : 4);
  const m = qrMatrix(text, opts);
  const total = m.size + border * 2;
  const cell = Math.max(1, Math.floor(opts.cellSize || 8));
  canvas.width = total * cell;
  canvas.height = total * cell;
  const ctx = canvas.getContext && canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = opts.light || "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = opts.dark || "#111111";
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (m.modules[r][c]) ctx.fillRect((c + border) * cell, (r + border) * cell, cell, cell);
    }
  }
  return canvas;
}

// PNG data URL (약 targetPx 크기로 맞춘다)
export function qrPngDataUrl(text, opts = {}) {
  if (typeof document === "undefined") return "";
  const m = qrMatrix(text, opts);
  const total = m.size + 8;
  const cell = Math.max(4, Math.round((opts.targetPx || 720) / total));
  const canvas = document.createElement("canvas");
  drawQrOnCanvas(canvas, text, { ...opts, border: 4, cellSize: cell });
  return canvas.toDataURL("image/png");
}

export function qrFileName(code) {
  const safe = String(code == null ? "" : code).replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "") || "store";
  return `store-${safe}-qr.png`;
}

// PNG 파일로 내려받기 (브라우저)
export function downloadQrPng(text, filename) {
  const url = qrPngDataUrl(text, { targetPx: 720 });
  if (!url || typeof document === "undefined") return false;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "store-qr.png";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { try { a.remove(); } catch (_) {} }, 0);
  return true;
}
