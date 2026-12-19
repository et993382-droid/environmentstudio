/* ══════════════════════════════════════════════
   rule_nlp.js — "말로 규칙 수정" 결정론적 로컬 파서 + Diff 계획
   · 외부 API 키 없이 100% 로컬에서 동작한다.
   · parseRuleCommand(문장) → 의도와 값
   · planRuleChange({yaml, cfgOverride, blockedSlots}, 문장) → 변경 전/후 Diff + 다음 상태
     (적용 전에는 아무 상태도 바꾸지 않는다 — 호출부가 [적용]을 눌렀을 때만 next 를 반영)
   · 지원 예: "주말 할증 20%로", "주말 할증 빼줘", "기본 요금 15만원",
             "VIP 할인 15%", "매주 화요일 휴무", "2026-12-25 막아줘",
             "성수기 할증 30%", "취소 3일 전까지", "예약 간격 30분"
   ══════════════════════════════════════════════ */
import { parseYaml, stringifyYaml } from "./yaml_lite.js";
import {
  normalizeEnv, applyPricing, repriceEnv, isBasePriceKey, toNumber, formatWon, modifierShort,
} from "./env_engine.js";
import {
  buildBlockedSlot, blockedSlotLabel, parseDateToken, WEEKDAY_NAMES, normalizeTime,
} from "../aws/booking_ops.mjs";

export const RULE_EXAMPLES = [
  "주말 할증 20%로",
  "주말 할증 빼줘",
  "기본 요금 15만원",
  "VIP 할인 15%",
  "매주 화요일 휴무",
  "2026-12-25 막아줘",
];

const REMOVE_RE = /(빼|빼줘|빼\s*주|없애|없애줘|제거|지워|지워줘|삭제|해제|풀어|풀어줘|말고|중지|꺼줘|끄기|꺼\s*줘|비활성)/;
const BLOCK_RE = /(막아|막아줘|막아\s*주|휴무|휴일|쉬어|쉬는|쉬겠|쉴래|닫아|닫기|예약\s*안|예약\s*불가|차단|클로즈|오프)/;

function parsePercentOrFactor(text) {
  let m = text.match(/(\d+(?:\.\d+)?)\s*(?:%|퍼센트|프로)/);
  if (m) return { pct: Number(m[1]) };
  m = text.match(/(\d+(?:\.\d+)?)\s*배/);
  if (m) return { factor: Number(m[1]) };
  return null;
}

function parseMoney(text) {
  let m = text.match(/(\d[\d,]*)\s*만\s*(?:원)?/);
  if (m) return Math.round(Number(m[1].replace(/,/g, "")) * 10000);
  m = text.match(/(\d[\d,]*)\s*천\s*원/);
  if (m) return Math.round(Number(m[1].replace(/,/g, "")) * 1000);
  m = text.match(/(\d[\d,]*)\s*원/);
  if (m) return Math.round(Number(m[1].replace(/,/g, "")));
  // 원 단위가 생략된 "150000" 처럼 큰 숫자만 허용(20% 같은 비율·개수와 구분)
  m = text.match(/(?:요금|가격|금액|가|을|를|으로)\s*(\d{3,})\s*(?!\s*(?:%|퍼센트|프로|분|일|개|박|시간))/);
  if (m) return Math.round(Number(m[1].replace(/,/g, "")));
  return null;
}

function findDateInText(text, now) {
  let m = text.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?/);
  if (m) return { token: `${m[1]}-${m[2]}-${m[3]}`, date: parseDateToken(`${m[1]}-${m[2]}-${m[3]}`, now) };
  m = text.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (m) return { token: `${m[1]}월 ${m[2]}일`, date: parseDateToken(`${m[1]}월 ${m[2]}일`, now) };
  m = text.match(/(\d{1,2})\s*\/\s*(\d{1,2})(?!\d)/);
  if (m) return { token: `${m[1]}/${m[2]}`, date: parseDateToken(`${m[1]}/${m[2]}`, now) };
  return null;
}

function findWeekdayInText(text) {
  const m = text.match(/(월|화|수|목|금|토|일)\s*요일/);
  if (m) return { weekday: WEEKDAY_NAMES.indexOf(m[1]), raw: m[0] };
  const m2 = text.match(/매주\s*(월|화|수|목|금|토|일)(?:\s|$|,)/);
  if (m2) return { weekday: WEEKDAY_NAMES.indexOf(m2[1]), raw: m2[0].trim() };
  const m3 = text.match(/(월|화|수|목|금|토|일)욜/);
  if (m3) return { weekday: WEEKDAY_NAMES.indexOf(m3[1]), raw: m3[0] };
  return null;
}

/* ── 1) 문장 → 의도 ─────────────────────────────────────── */
export function parseRuleCommand(input, opts = {}) {
  const now = opts.now != null ? opts.now : Date.now();
  const text = String(input == null ? "" : input).replace(/\s+/g, " ").trim().replace(/[.!?。]+$/, "");
  if (!text) return { ok: false, message: "바꿀 규칙을 말로 입력해 주세요." };
  const remove = REMOVE_RE.test(text);
  const block = BLOCK_RE.test(text);

  // 날짜 차단/해제 — "2026-12-25 막아줘", "12월 25일 휴무"
  const dateHit = findDateInText(text, now);
  if (dateHit && dateHit.date && (block || remove)) {
    return {
      ok: true, intent: remove ? "unblockDate" : "blockDate",
      date: dateHit.date.iso, raw: dateHit.token,
    };
  }

  // 매주 요일 휴무 — "매주 화요일 휴무"
  const wdHit = findWeekdayInText(text);
  if (wdHit && wdHit.weekday >= 0 && (block || remove)) {
    return {
      ok: true, intent: remove ? "unblockWeekday" : "blockWeekday",
      weekday: wdHit.weekday,
    };
  }

  // 주말 할증/할인
  if (/주말|weekend/i.test(text)) {
    if (remove) return { ok: true, intent: "removeWeekend" };
    const pf = parsePercentOrFactor(text);
    if (pf) {
      const isDiscount = /할인|내려|인하|다운/.test(text) && !/할증|인상|올려/.test(text);
      if (pf.pct != null) {
        if (isDiscount) {
          if (!(pf.pct > 0 && pf.pct < 100)) return { ok: false, message: "할인율은 1~99% 사이로 말해 주세요." };
          return { ok: true, intent: "setWeekend", kind: "discount", pct: pf.pct, factor: 1 - pf.pct / 100 };
        }
        if (!(pf.pct > 0 && pf.pct < 300)) return { ok: false, message: "할증률은 1~299% 사이로 말해 주세요." };
        return { ok: true, intent: "setWeekend", kind: "surcharge", pct: pf.pct, factor: 1 + pf.pct / 100 };
      }
      if (isDiscount) {
        if (!(pf.factor > 1)) return { ok: false, message: "배수는 1보다 큰 값으로 말해 주세요." };
        return { ok: true, intent: "setWeekend", kind: "discount", pct: Math.round((1 - 1 / pf.factor) * 100), factor: 1 / pf.factor };
      }
      if (!(pf.factor > 1)) return { ok: false, message: "할증 배수는 1보다 큰 값으로 말해 주세요." };
      return { ok: true, intent: "setWeekend", kind: "surcharge", pct: Math.round((pf.factor - 1) * 100), factor: pf.factor };
    }
    return { ok: false, message: "주말 할증은 '주말 할증 20%로' 또는 '주말 할증 빼줘'처럼 말해 주세요." };
  }

  // 성수기 할증
  if (/성수기|peak/i.test(text)) {
    if (remove) return { ok: true, intent: "removePeak" };
    const pf = parsePercentOrFactor(text);
    if (pf && pf.pct != null && pf.pct > 0 && pf.pct < 300) {
      return { ok: true, intent: "setPeak", kind: "surcharge", pct: pf.pct, factor: 1 + pf.pct / 100 };
    }
    return { ok: false, message: "성수기 할증은 '성수기 할증 30%로'처럼 말해 주세요." };
  }

  // VIP 할인
  if (/vip|브이아이피/i.test(text)) {
    if (remove) return { ok: true, intent: "removeVip" };
    const pf = parsePercentOrFactor(text);
    if (pf && pf.pct != null) {
      if (!(pf.pct > 0 && pf.pct < 100)) return { ok: false, message: "VIP 할인율은 1~99% 사이로 말해 주세요." };
      return { ok: true, intent: "setVip", pct: pf.pct, factor: 1 - pf.pct / 100 };
    }
    return { ok: false, message: "VIP 할인은 'VIP 할인 15%'처럼 말해 주세요." };
  }

  // 기본 요금 — "기본 요금 15만원"
  if (/(기본\s*요금|기본\s*가격|기본가|1박\s*요금|숙박\s*요금|요금|가격|금액)/.test(text)) {
    const money = parseMoney(text);
    if (money != null && money >= 100) return { ok: true, intent: "setBasePrice", amount: money };
    if (money != null) return { ok: false, message: "기본 요금은 100원 이상으로 말해 주세요." };
  }

  // 취소 마감 — "취소 3일 전까지"
  if (/취소/.test(text)) {
    const m = text.match(/(\d+)\s*(일|시간)\s*전/);
    if (m) return { ok: true, intent: "setCancelDeadline", unit: m[2] === "시간" ? "hour" : "day", value: Number(m[1]) };
  }

  // 예약 간격 — "예약 간격 30분"
  if (/(예약\s*간격|시간\s*간격|간격|슬롯|몇\s*분\s*단위)/.test(text)) {
    const m = text.match(/(\d+)\s*분/);
    if (m) return { ok: true, intent: "setSlotMinutes", minutes: Number(m[1]) };
  }

  return {
    ok: false,
    message: "문장을 알아보지 못했어요. 예: \"주말 할증 20%로\", \"기본 요금 15만원\", \"매주 화요일 휴무\"",
  };
}

/* ── 2) 계획 세우기 ─────────────────────────────────────── */
function buildEffective(yaml, cfgOverride) {
  const model = parseYaml(yaml || "");
  const env = model && model.environment;
  if (!env || typeof env !== "object") return null;
  const base = normalizeEnv(env);
  if (!base) return null;
  const priced = applyPricing(base);
  const eff = repriceEnv(priced, cfgOverride || {});
  return { model, env, eff };
}

function condsOf(rule) {
  if (!rule) return [];
  return Array.isArray(rule.when) ? rule.when : (rule.when ? [rule.when] : []);
}
function isPriceTarget(t) {
  return /price|fee|amount|rate|요금|금액|가격/i.test(String((t && t.target) || ""));
}
function ruleMatchesWeekend(r) {
  if (!r || !r.then || r.then.op !== "multiply" || !isPriceTarget(r.then)) return false;
  const keys = condsOf(r).map((c) => String((c && c.key) || "")).join(" ");
  return /weekend|주말/i.test(keys) || /weekend|주말/i.test(String(r.id || ""));
}
function ruleMatchesVip(r) {
  if (!r || !r.then || r.then.op !== "multiply" || !isPriceTarget(r.then)) return false;
  const cs = condsOf(r);
  const keys = cs.map((c) => String((c && c.key) || "")).join(" ");
  const vals = cs.map((c) => String((c && c.value) || "")).join(" ");
  return /vip/i.test(keys) || /vip/i.test(vals) || (/vip/i.test(String(r.id || "")) && /grade|등급|member|회원/i.test(keys));
}
function ruleMatchesPeak(r) {
  if (!r || !r.then || r.then.op !== "multiply" || !isPriceTarget(r.then)) return false;
  const keys = condsOf(r).map((c) => String((c && c.key) || "")).join(" ");
  return /peak|성수기/i.test(keys) || /peak|성수기/i.test(String(r.id || ""));
}

const isWeekendKey = (k) => /weekend|주말/i.test(k);
const isVipKey = (k) => /vip/i.test(k);
const isPeakKey = (k) => /peak|성수기/i.test(k);
const isNonRateKey = (k) => {
  const s = String(k).toLowerCase().replace(/weekend/g, "").replace(/주말/g, "");
  return /(hour|time|open|close|count|limit|slot|start|end|기간|시간|일수|인원)/.test(s);
};

function collectModifierBefore(spec, category) {
  const m = (spec?.modifiers || []).find((x) => x.category === category);
  return m ? modifierShort(m) : "없음";
}
function pctOf(factor) {
  return Math.round(Math.abs(1 - factor) * 100);
}

function cloneCfg(cfg) {
  const out = {};
  for (const [k, v] of Object.entries(cfg || {})) out[k] = v;
  return out;
}

// configuration(환경 YAML)과 cfgOverride 에 같은 값을 반영한다.
function setConfigValue(env, cfgNext, matchFn, defaultKey, value, touched = []) {
  const keys = new Set();
  for (const k of Object.keys(env.configuration || {})) if (matchFn(k)) keys.add(k);
  for (const k of Object.keys(cfgNext)) if (matchFn(k)) keys.add(k);
  if (keys.size === 0) keys.add(defaultKey);
  for (const k of keys) {
    env.configuration[k] = value;
    cfgNext[k] = value;
    touched.push(k);
  }
  return [...keys];
}

export function planRuleChange(state, input, opts = {}) {
  const now = opts.now != null ? opts.now : Date.now();
  const yaml = state && typeof state.yaml === "string" ? state.yaml : "";
  const cfgOverride = state && state.cfgOverride && typeof state.cfgOverride === "object" ? state.cfgOverride : {};
  const blockedSlots = state && Array.isArray(state.blockedSlots) ? state.blockedSlots : [];

  const cmd = parseRuleCommand(input, { now });
  if (!cmd.ok) return { ok: false, message: cmd.message, command: cmd };

  const effObj = buildEffective(yaml, cfgOverride);
  if (!effObj) return { ok: false, message: "먼저 운영 환경 설계(YAML)가 있어야 규칙을 바꿀 수 있어요.", command: cmd };
  const { model, env, eff } = effObj;
  const spec = eff.priceSpec || {};
  const nextCfg = cloneCfg(cfgOverride);
  const changes = [];
  let nextBlocked = blockedSlots.map((s) => ({ ...s }));

  const finish = (title) => {
    if (changes.length === 0) {
      return { ok: true, noop: true, title, changes: [], message: "바뀌는 내용이 없어요.", next: null, command: cmd };
    }
    return {
      ok: true, title, changes, command: cmd,
      next: {
        yaml: stringifyYaml(model),
        cfgOverride: nextCfg,
        blockedSlots: nextBlocked,
      },
    };
  };

  if (!env.configuration || typeof env.configuration !== "object" || Array.isArray(env.configuration)) env.configuration = {};
  if (!Array.isArray(env.rules)) env.rules = [];

  /* ── 기본 요금 ── */
  if (cmd.intent === "setBasePrice") {
    const before = spec.basePrice != null ? `${spec.unitLabel || "1박"} ${formatWon(spec.basePrice)}` : "없음";
    const amount = cmd.amount;
    if (spec.basePrice != null && Number(spec.basePrice) === amount) {
      return { ok: false, message: `기본 요금이 이미 ${formatWon(amount)}이에요.` };
    }
    // YAML 안의 기본 요금 키(없으면 기존 기준 키)를 정한다.
    let baseKey = null;
    for (const k of Object.keys(env.configuration)) {
      if (isBasePriceKey(k)) { baseKey = baseKey || k; }
    }
    if (!baseKey) {
      for (const k of Object.keys(cfgOverride)) if (isBasePriceKey(k)) { baseKey = baseKey || k; }
    }
    if (!baseKey) baseKey = spec.baseKey || (env.resources && env.resources[0] && /range/.test(JSON.stringify(env.resources[0].occupancy || {})) ? "pricePerNight" : "basePrice");
    for (const k of Object.keys(env.configuration)) {
      if (isBasePriceKey(k)) env.configuration[k] = amount;
    }
    env.configuration[baseKey] = amount;
    // cfgOverride 의 옛 기본 요금 키(별칭 포함)는 지우고 기준 키만 새 값으로 둔다.
    for (const k of Object.keys(nextCfg)) if (isBasePriceKey(k)) delete nextCfg[k];
    nextCfg[baseKey] = amount;
    const after = `${spec.unitLabel || "1박"} ${formatWon(amount)}`;
    changes.push({ label: "기본 요금", before, after });
    return finish("기본 요금 변경");
  }

  /* ── 주말 할증/할인 ── */
  if (cmd.intent === "setWeekend") {
    const cat = cmd.kind === "discount" ? "weekendDiscount" : "weekend";
    const before = cmd.kind === "discount"
      ? (() => { const m = (spec.modifiers || []).find((x) => x.category === "weekend" && x.kind === "discount"); return m ? modifierShort(m) : "없음"; })()
      : collectModifierBefore(spec, "weekend");
    const factor = cmd.factor;
    const k = cmd.kind === "discount" ? "weekendDiscount" : "weekendRate";
    if (cmd.kind === "discount") {
      setConfigValue(env, nextCfg, (x) => isWeekendKey(x) && /discount|할인/i.test(x) && !isNonRateKey(x), k, factor);
    } else {
      // 주말 할인 설정이 있었다면 지우고 할증으로 통일
      for (const x of Object.keys(env.configuration)) if (isWeekendKey(x) && /discount|할인/i.test(x)) delete env.configuration[x];
      for (const x of Object.keys(nextCfg)) if (isWeekendKey(x) && /discount|할인/i.test(x)) delete nextCfg[x];
      setConfigValue(env, nextCfg, (x) => isWeekendKey(x) && !/discount|할인/i.test(x) && !isNonRateKey(x), k, factor);
    }
    for (const r of env.rules) {
      if (ruleMatchesWeekend(r)) r.then.value = factor;
    }
    const after = cmd.kind === "discount" ? `주말 ${pctOf(factor)}% 할인` : `주말 ${pctOf(factor)}% 할증`;
    if (before === after) return { ok: false, message: `이미 ${after}(으)로 설정되어 있어요.` };
    changes.push({ label: cmd.kind === "discount" ? "주말 할인" : "주말 할증", before, after });
    return finish(cmd.kind === "discount" ? "주말 할인 변경" : "주말 할증 변경");
  }

  if (cmd.intent === "removeWeekend") {
    const beforeMods = (spec.modifiers || []).filter((m) => m.category === "weekend");
    const before = beforeMods.length ? beforeMods.map(modifierShort).join(", ") : "없음";
    let removed = false;
    for (const x of Object.keys(env.configuration)) {
      if (isWeekendKey(x) && !isNonRateKey(x)) { delete env.configuration[x]; removed = true; }
    }
    for (const x of Object.keys(nextCfg)) if (isWeekendKey(x)) { delete nextCfg[x]; removed = true; }
    const keptRules = [];
    for (const r of env.rules) {
      if (ruleMatchesWeekend(r)) { removed = true; continue; }
      keptRules.push(r);
    }
    env.rules = keptRules;
    if (!removed || before === "없음") return { ok: false, message: "지울 주말 할증이 없어요." };
    changes.push({ label: "주말 할증", before, after: "없음" });
    return finish("주말 할증 삭제");
  }

  /* ── 성수기 할증 ── */
  if (cmd.intent === "setPeak") {
    const before = collectModifierBefore(spec, "peak");
    const factor = cmd.factor;
    setConfigValue(env, nextCfg, (x) => isPeakKey(x) && !/discount|할인/i.test(x) && !isNonRateKey(x), "peakRate", factor);
    for (const r of env.rules) if (ruleMatchesPeak(r)) r.then.value = factor;
    const after = `성수기 ${pctOf(factor)}% 할증`;
    if (before === after) return { ok: false, message: `이미 ${after}(으)로 설정되어 있어요.` };
    changes.push({ label: "성수기 할증", before, after });
    return finish("성수기 할증 변경");
  }
  if (cmd.intent === "removePeak") {
    const before = collectModifierBefore(spec, "peak");
    let removed = false;
    for (const x of Object.keys(env.configuration)) if (isPeakKey(x) && !isNonRateKey(x)) { delete env.configuration[x]; removed = true; }
    for (const x of Object.keys(nextCfg)) if (isPeakKey(x)) { delete nextCfg[x]; removed = true; }
    env.rules = env.rules.filter((r) => { if (ruleMatchesPeak(r)) { removed = true; return false; } return true; });
    if (!removed || before === "없음") return { ok: false, message: "지울 성수기 할증이 없어요." };
    changes.push({ label: "성수기 할증", before, after: "없음" });
    return finish("성수기 할증 삭제");
  }

  /* ── VIP 할인 ── */
  if (cmd.intent === "setVip") {
    const before = collectModifierBefore(spec, "vip");
    const factor = cmd.factor;
    setConfigValue(env, nextCfg, (x) => isVipKey(x) && !isNonRateKey(x), "vipDiscount", factor);
    for (const r of env.rules) {
      if (ruleMatchesVip(r)) r.then.value = factor;
    }
    const after = `VIP ${pctOf(factor)}% 할인`;
    if (before === after) return { ok: false, message: `이미 ${after}(으)로 설정되어 있어요.` };
    changes.push({ label: "VIP 할인", before, after });
    return finish("VIP 할인 변경");
  }
  if (cmd.intent === "removeVip") {
    const before = collectModifierBefore(spec, "vip");
    let removed = false;
    for (const x of Object.keys(env.configuration)) if (isVipKey(x) && !isNonRateKey(x)) { delete env.configuration[x]; removed = true; }
    for (const x of Object.keys(nextCfg)) if (isVipKey(x)) { delete nextCfg[x]; removed = true; }
    env.rules = env.rules.filter((r) => { if (ruleMatchesVip(r)) { removed = true; return false; } return true; });
    if (!removed || before === "없음") return { ok: false, message: "지울 VIP 할인이 없어요." };
    changes.push({ label: "VIP 할인", before, after: "없음" });
    return finish("VIP 할인 삭제");
  }

  /* ── 매주 요일 휴무 ── */
  if (cmd.intent === "blockWeekday" || cmd.intent === "unblockWeekday") {
    const wd = cmd.weekday;
    const wdName = WEEKDAY_NAMES[wd];
    const existing = nextBlocked.filter((s) => s && s.weekday === wd && !s.date && !s.time);
    if (cmd.intent === "blockWeekday") {
      if (existing.length) return { ok: false, message: `이미 매주 ${wdName}요일은 휴무로 막혀 있어요.` };
      let slot;
      try {
        slot = buildBlockedSlot({ weekday: wd }, { now, existing: nextBlocked });
      } catch (e) {
        return { ok: false, message: e?.message || "요일 휴무를 추가하지 못했어요." };
      }
      nextBlocked = [...nextBlocked, slot];
      changes.push({ label: "정기 휴무", before: "없음", after: blockedSlotLabel(slot, now) });
      return finish(`매주 ${wdName}요일 휴무`);
    }
    if (!existing.length) return { ok: false, message: `매주 ${wdName}요일 휴무가 설정되어 있지 않아요.` };
    nextBlocked = nextBlocked.filter((s) => !(s && s.weekday === wd && !s.date && !s.time));
    changes.push({ label: "정기 휴무", before: blockedSlotLabel(existing[0], now), after: "해제" });
    return finish(`매주 ${wdName}요일 휴무 해제`);
  }

  /* ── 특정 날짜 차단 ── */
  if (cmd.intent === "blockDate" || cmd.intent === "unblockDate") {
    const d = parseDateToken(cmd.date, now);
    if (!d) return { ok: false, message: "날짜를 알아보지 못했어요. 예: 2026-12-25" };
    const existing = nextBlocked.filter((s) => {
      if (!s || !s.date || s.time) return false;
      const sd = parseDateToken(s.date, now);
      return sd && sd.iso === d.iso;
    });
    const dayLabel = `${d.iso} (${WEEKDAY_NAMES[d.weekday]})`;
    if (cmd.intent === "blockDate") {
      if (existing.length) return { ok: false, message: `이미 ${d.iso}은 막혀 있어요.` };
      let slot;
      try {
        slot = buildBlockedSlot({ date: d.iso }, { now, existing: nextBlocked });
      } catch (e) {
        return { ok: false, message: e?.message || "날짜 차단을 추가하지 못했어요." };
      }
      nextBlocked = [...nextBlocked, slot];
      changes.push({ label: "날짜 차단", before: "없음", after: blockedSlotLabel(slot, now) });
      return finish(`${dayLabel} 휴무`);
    }
    if (!existing.length) return { ok: false, message: `${d.iso}은 차단되어 있지 않아요.` };
    nextBlocked = nextBlocked.filter((s) => !existing.includes(s));
    changes.push({ label: "날짜 차단", before: blockedSlotLabel(existing[0], now), after: "해제" });
    return finish(`${dayLabel} 차단 해제`);
  }

  /* ── 취소 마감 ── */
  if (cmd.intent === "setCancelDeadline") {
    const key = cmd.unit === "hour" ? "cancelDeadlineHours" : "cancelDeadlineDays";
    const curText = (() => {
      const entries = Object.entries({ ...(env.configuration || {}), ...cfgOverride });
      for (const [k, v] of entries) {
        const nk = String(k).toLowerCase();
        if (!/cancel|취소/.test(nk)) continue;
        if (cmd.unit === "hour" && /hour|시간/.test(nk)) return toNumber(v);
        if (cmd.unit === "day" && /day|일/.test(nk)) return toNumber(v);
      }
      return null;
    })();
    const before = curText != null ? `예약 ${curText}${cmd.unit === "hour" ? "시간" : "일"} 전까지` : "없음";
    const after = `예약 ${cmd.value}${cmd.unit === "hour" ? "시간" : "일"} 전까지`;
    if (before === after) return { ok: false, message: `이미 ${after} 취소 가능해요.` };
    setConfigValue(env, nextCfg, (x) => /cancel|취소/i.test(x) && (cmd.unit === "hour" ? /hour|시간/i.test(x) : /day|일/i.test(x)), key, cmd.value);
    changes.push({ label: "취소 마감", before, after });
    return finish("취소 마감 변경");
  }

  /* ── 예약 간격 ── */
  if (cmd.intent === "setSlotMinutes") {
    const cur = (() => {
      const entries = Object.entries({ ...(env.configuration || {}), ...cfgOverride });
      for (const [k, v] of entries) {
        const nk = String(k).toLowerCase();
        if (/slot/.test(nk) && /min|분|len|dur/.test(nk)) return toNumber(v);
      }
      return null;
    })();
    const before = cur != null ? `${cur}분` : "없음";
    const after = `${cmd.minutes}분`;
    if (before === after) return { ok: false, message: `이미 예약 간격이 ${after}이에요.` };
    setConfigValue(env, nextCfg, (x) => /slot/i.test(x) && /min|분|len|dur/i.test(x), "slotMinutes", cmd.minutes);
    changes.push({ label: "예약 간격", before, after });
    return finish("예약 간격 변경");
  }

  return { ok: false, message: "문장을 알아보지 못했어요. 예: \"주말 할증 20%로\", \"기본 요금 15만원\", \"매주 화요일 휴무\"", command: cmd };
}
