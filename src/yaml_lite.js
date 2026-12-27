/* ══════════════════════════════════════════════
   yaml_lite.js — Environment DSL 전용 아주 작은 YAML 파서·직렬화기 (결정론적)
   · parseYaml: 기존 스튜디오의 최소 파서(인라인 목록/맵, 블록 목록/맵 지원)
   · stringifyYaml: 규칙 수정(자연어 → Diff) 결과를 YAML 문자열로 되돌릴 때 사용.
     parseYaml 로 다시 읽었을 때 같은 구조가 되는 것만 보장한다.
   ══════════════════════════════════════════════ */

export function parseYaml(text) {
  const lines = String(text == null ? "" : text)
    .replace(/\r/g, "")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"));
  const root = {};
  const stack = [{ indent: -1, node: root, key: null }];
  const scalar = (v) => {
    v = v.trim();
    if (v === "") return "";
    if (/^\[.*\]$/.test(v))
      return v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/^["']|["']$/g, ""));
    if (/^\{.*\}$/.test(v)) {
      const o = {};
      v.slice(1, -1).split(",").forEach((p) => {
        const i = p.indexOf(":");
        if (i > 0) o[p.slice(0, i).trim()] = scalar(p.slice(i + 1));
      });
      return o;
    }
    if (/^-?\d+(\.\d+)?$/.test(v)) return +v;
    if (v === "true") return true;
    if (v === "false") return false;
    return v.replace(/^["']|["']$/g, "");
  };
  for (const raw of lines) {
    const indent = raw.match(/^ */)[0].length;
    let line = raw.trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (line.startsWith("- ")) {
      line = line.slice(2).trim();
      if (!Array.isArray(parent._arr)) parent._arr = [];
      if (line.startsWith("{") || !line.includes(":")) {
        parent._arr.push(scalar(line));
      } else {
        const item = {};
        parent._arr.push(item);
        const k = line.slice(0, line.indexOf(":")).trim();
        const v = line.slice(line.indexOf(":") + 1);
        item[k] = v.trim() === "" ? {} : scalar(v);
        stack.push({ indent, node: item, key: null });
        if (v.trim() === "") stack.push({ indent: indent + 2, node: item[k], key: k });
      }
      continue;
    }
    const ci = line.indexOf(":");
    if (ci < 0) continue;
    const key = line.slice(0, ci).trim();
    const val = line.slice(ci + 1);
    if (val.trim() === "") {
      const node = {};
      parent[key] = node;
      stack.push({ indent, node, key });
    } else parent[key] = scalar(val);
  }
  // _arr 정리: 배열을 가진 노드를 배열로 승격
  const fix = (n) => {
    if (n && typeof n === "object") {
      if (n._arr) {
        const a = n._arr.map(fix);
        return a;
      }
      for (const k in n) n[k] = fix(n[k]);
    }
    return n;
  };
  return fix(root);
}

/* ── 직렬화(parseYaml 이 읽을 수 있는 형태) ──────────────── */
function pad(n) {
  return " ".repeat(Math.max(0, n));
}
function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function scalarStr(v, forList) {
  if (v === null || v === undefined) return '""';
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  const s = String(v);
  if (s === "") return '""';
  if (/^-?\d+(\.\d+)?$/.test(s) || s === "true" || s === "false") return JSON.stringify(s);
  if (/^\[.*\]$/.test(s) || /^\{.*\}$/.test(s)) return JSON.stringify(s);
  if (/^\s|\s$/.test(s) || s.startsWith("#")) return JSON.stringify(s);
  if (forList && s.includes(":")) return JSON.stringify(s);
  return s;
}
function inlineList(arr) {
  if (arr.every((x) => !isPlainObject(x) && !Array.isArray(x))) {
    const parts = arr.map((x) => scalarStr(x, false));
    if (parts.every((p) => !p.includes(",") && !p.includes("[") && !p.includes("]"))) {
      return "[" + parts.join(", ") + "]";
    }
  }
  return null;
}
function emitMap(obj, indent, lines) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) { lines.push(pad(indent) + k + ": []"); continue; }
      const inl = inlineList(v);
      if (inl) { lines.push(pad(indent) + k + ": " + inl); continue; }
      lines.push(pad(indent) + k + ":");
      emitArray(v, indent + 2, lines);
    } else if (isPlainObject(v)) {
      if (Object.keys(v).length === 0) { lines.push(pad(indent) + k + ": {}"); continue; }
      lines.push(pad(indent) + k + ":");
      emitMap(v, indent + 2, lines);
    } else {
      lines.push(pad(indent) + k + ": " + scalarStr(v, false));
    }
  }
}
function emitArray(arr, indent, lines) {
  for (const item of arr) {
    if (isPlainObject(item)) {
      const entries = Object.entries(item).filter(([, v]) => v !== undefined);
      if (entries.length === 0) { lines.push(pad(indent) + "- {}"); continue; }
      // parseYaml 은 목록 항목의 첫 줄이 "- key: 값" 형태여야 하므로 스칼라 항목을 앞으로 보낸다.
      const scalarIdx = entries.findIndex(([, v]) => !Array.isArray(v) && !isPlainObject(v));
      if (scalarIdx > 0) entries.unshift(entries.splice(scalarIdx, 1)[0]);
      entries.forEach(([k, v], idx) => {
        const prefix = idx === 0 ? pad(indent) + "- " : pad(indent + 2);
        const keyCol = indent + 2;
        if (Array.isArray(v)) {
          if (v.length === 0) { lines.push(prefix + k + ": []"); return; }
          const inl = inlineList(v);
          if (inl) { lines.push(prefix + k + ": " + inl); return; }
          lines.push(prefix + k + ":");
          emitArray(v, keyCol + 2, lines);
        } else if (isPlainObject(v)) {
          if (Object.keys(v).length === 0) { lines.push(prefix + k + ": {}"); return; }
          lines.push(prefix + k + ":");
          emitMap(v, keyCol + 2, lines);
        } else {
          lines.push(prefix + k + ": " + scalarStr(v, false));
        }
      });
    } else if (Array.isArray(item)) {
      const inl = inlineList(item);
      lines.push(pad(indent) + "- " + (inl || "[]"));
    } else {
      lines.push(pad(indent) + "- " + scalarStr(item, true));
    }
  }
}

export function stringifyYaml(model) {
  if (model === null || model === undefined) return "";
  if (!isPlainObject(model) && !Array.isArray(model)) return scalarStr(model, false);
  const lines = [];
  if (Array.isArray(model)) emitArray(model, 0, lines);
  else emitMap(model, 0, lines);
  return lines.join("\n") + "\n";
}
