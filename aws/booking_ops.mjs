// 예약 운영 공통 규칙 — 프론트(src/store_repository.js)과 Lambda(aws/stores.mjs)가 함께 사용한다.
// · 예약 취소/변경 권한(손님은 PIN 없이 취소·날짜/시간·인원/옵션 변경, 관리자 작업은 PIN)
// · 차단(휴무) 목록(blockedSlots): 특정 날짜·매주 요일·시간대
// · 정원/중복 검증: 같은 대상·시간대 중복, 수량(정원) 초과, 차단된 날짜·시간 거절 (한국어 메시지)
// Date.now() 기준 연도는 테스트에서 opts.now 로 고정할 수 있다.

export const CANCELLED_STATUS = "취소";
export const WEEKDAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
const DAY_MS = 86400000;

/* ── 상태 ─────────────────────────────────────────────────── */
export function isCancelledStatus(status) {
  const v = String(status == null ? "" : status).trim().toLowerCase();
  return v === "취소" || v === "cancelled" || v === "canceled";
}

// 'cancelled'/'canceled' 별칭도 저장 시 한국어 상태 '취소'로 통일한다.
export function normalizeStatus(status) {
  if (status == null) return status;
  return isCancelledStatus(status) ? CANCELLED_STATUS : String(status);
}

/* ── 손님/관리자 변경 권한 ────────────────────────────────── */
// 손님이 PIN 없이 바꿀 수 있는 항목: 취소(상태 '취소')와 날짜/시간·인원·옵션.
// 대상(target)·종류(kind)·그 밖의 상태 변경(사용 중 등)은 관리자 PIN이 필요하다.
export const GUEST_EDITABLE_KEYS = new Set([
  "status",
  "slotKey", "when", "date", "dateTs", "time",
  "checkIn", "checkOut", "checkInTs", "checkOutTs",
  "rangeFrom", "rangeTo", "fromTs", "toTs", "nights",
  "qty", "headcount", "partySize", "people", "guests", "capacity",
  "inputs", "detail", "quote", "option", "options",
  "contact", "phone", "name", "guestName", "memo", "request",
]);

export function patchNeedsPin(patch) {
  const p = patch && typeof patch === "object" ? patch : {};
  const keys = Object.keys(p);
  if (keys.length === 0) return true; // 빈 패치는 관리자 확인용
  if (!keys.every((k) => GUEST_EDITABLE_KEYS.has(k))) return true;
  if ("status" in p && !isCancelledStatus(p.status)) return true;
  return false;
}

/* ── 날짜·시간 파싱 ──────────────────────────────────────── */
function pad2(n) {
  return String(n).padStart(2, "0");
}

function dateObj(y, m, d) {
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return {
    y, m, d,
    ts: dt.getTime(),
    weekday: dt.getDay(),
    iso: `${y}-${pad2(m)}-${pad2(d)}`,
    md: `${m}/${d}`,
  };
}

// "2026-12-25", "2026.12.25", "12월 25일", "12/25" → { y, m, d, iso, md, weekday, ts }
// 연도가 없는 M/D 는 기준 시각(now)의 연도로 보고, 반년 넘게 지난 날짜면 다음 해로 본다(12월→1월).
export function parseDateToken(token, now = Date.now()) {
  if (token == null || token === "") return null;
  if (typeof token === "number" && isFinite(token)) {
    const d = new Date(token);
    if (isNaN(d.getTime())) return null;
    return dateObj(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }
  const s = String(token).trim();
  let m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (m) return dateObj(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일?$/);
  if (m) return dateObj(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})월\s*(\d{1,2})일?$/);
  if (m) return inferYear(+m[1], +m[2], now);
  m = s.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (m) return inferYear(+m[1], +m[2], now);
  return null;
}

function inferYear(month, day, now) {
  const ref = new Date(now);
  let y = ref.getFullYear();
  let cand = dateObj(y, month, day);
  if (!cand) {
    // 2월 29일 등 해당 연도에 없는 날짜면 다음 윤년 시도
    for (let i = 1; i <= 4; i++) {
      const c = dateObj(y + i, month, day);
      if (c) return c;
    }
    return null;
  }
  if (cand.ts < now - 183 * DAY_MS) {
    const next = dateObj(y + 1, month, day);
    if (next) cand = next;
  }
  return cand;
}

export function normalizeDateInput(input, now = Date.now()) {
  const d = parseDateToken(input, now);
  return d ? d.iso : "";
}

export function normalizeTime(input) {
  if (input == null || input === "") return "";
  const m = String(input).trim().match(/^(\d{1,2}):?(\d{2})?$/);
  if (!m) return "";
  const h = +m[1], mi = m[2] != null ? +m[2] : 0;
  if (h > 23 || mi > 59) return "";
  return `${pad2(h)}:${pad2(mi)}`;
}

export function weekdayFromKorean(input) {
  if (typeof input === "number" && input >= 0 && input <= 6) return Math.floor(input);
  const s = String(input == null ? "" : input).trim();
  if (/^[0-6]$/.test(s)) return +s;
  const hit = WEEKDAY_NAMES.findIndex((w) => s === w || s === `${w}요일`);
  return hit >= 0 ? hit : null;
}

/* ── 슬롯 형식 해석 ──────────────────────────────────────── */
// "12/19 14:00"(시간) / "12/19~12/20"(기간) / "12/25"(하루) / "3개"(수량)
export function parseSlotKey(slotKey, now = Date.now()) {
  const s = String(slotKey == null ? "" : slotKey).trim();
  if (!s) return null;
  let m = s.match(/^(.+?)\s+(\d{1,2}):(\d{2})$/);
  if (m) {
    const d = parseDateToken(m[1], now);
    const time = normalizeTime(`${m[2]}:${m[3]}`);
    if (d && time) return { kind: "slot", date: d, time };
    return null;
  }
  m = s.match(/^([^~]+?)\s*~\s*(.+)$/);
  if (m) {
    const a = parseDateToken(m[1], now);
    const b = parseDateToken(m[2], now);
    if (a && b) return { kind: "range", from: a, to: b };
    return null;
  }
  const d = parseDateToken(s, now);
  if (d) return { kind: "day", date: d };
  return null;
}

function eachDate(from, to, inclusiveEnd) {
  const out = [];
  let cur = new Date(from.y, from.m - 1, from.d);
  const endTs = new Date(to.y, to.m - 1, to.d).getTime();
  let guard = 0;
  while (guard++ < 400) {
    const ts = cur.getTime();
    if (inclusiveEnd ? ts > endTs : ts >= endTs) break;
    out.push(`${cur.getFullYear()}-${pad2(cur.getMonth() + 1)}-${pad2(cur.getDate())}`);
    cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
  }
  return out;
}

// 예약이 차지하는 날짜 집합과 시간(슬롯형만). 날짜가 없는 수량형은 null.
function occupiedFromBooking(b, now) {
  if (!b || typeof b !== "object") return null;
  if (b.kind === "block") {
    const from = parseDateToken(b.blockFrom, now) || parseDateToken(b.slotKey, now);
    const to = parseDateToken(b.blockTo, now) || from;
    if (!from) return null;
    return { dates: new Set(eachDate(from, to, true)), time: null, allDay: true };
  }
  const parsed = parseSlotKey(b.slotKey, now);
  if (!parsed) {
    // 날짜 없는 수량형(예: "3개") — 날짜 비교는 하지 않고 정원(수량)으로만 다툰다.
    return { dates: null, time: null };
  }
  if (parsed.kind === "slot") return { dates: new Set([parsed.date.iso]), time: parsed.time };
  if (parsed.kind === "day") return { dates: new Set([parsed.date.iso]), time: null };
  if (parsed.kind === "range") {
    const dates = eachDate(parsed.from, parsed.to, false);
    return { dates: new Set(dates.length ? dates : [parsed.from.iso]), time: null };
  }
  return null;
}

function scopeMatches(a, b) {
  const ta = a && a.target, tb = b && b.target;
  const fa = a && a.facility, fb = b && b.facility;
  const wild = (x) => x == null || x === "" || x === "__ALL__";
  if (ta === "__ALL__" || tb === "__ALL__") return true;
  if (fa && fb && fa !== fb) return false;
  if (wild(ta) && wild(tb)) return true;
  if (wild(ta) || wild(tb)) return true;
  return ta === tb;
}

function occupanciesOverlap(a, b) {
  if (!a || !b) return false;
  if (!a.dates || !b.dates) return true; // 날짜 없는 수량형은 같은 대상이면 같은 수량 풀로 본다
  let common = false;
  for (const d of a.dates) {
    if (b.dates.has(d)) { common = true; break; }
  }
  if (!common) return false;
  if (a.time && b.time) return a.time === b.time;
  return true; // 한쪽이 종일(차단·하루 단위)이면 같은 날짜에 겹친다
}

/* ── 차단(휴무) 슬롯 ─────────────────────────────────────── */
// slot: { id, date?: "YYYY-MM-DD", weekday?: 0~6, time?: "HH:MM"|null, allDay, reason, createdAt }
export function buildBlockedSlot(input, { now = Date.now(), existing = [] } = {}) {
  const inp = input && typeof input === "object" ? input : {};
  const hasDate = inp.date != null && String(inp.date).trim() !== "";
  const hasWeekday = inp.weekday != null && String(inp.weekday).trim() !== "";
  const hasTime = inp.time != null && String(inp.time).trim() !== "";
  let date = hasDate ? normalizeDateInput(inp.date, now) : "";
  let weekday = hasWeekday ? weekdayFromKorean(inp.weekday) : null;
  const time = hasTime ? normalizeTime(inp.time) : "";
  if (!hasDate && !hasWeekday) throw new Error("차단할 날짜 또는 요일을 선택하세요.");
  if (hasDate && !date) throw new Error("날짜 형식이 올바르지 않아요. 예: 2026-12-25");
  if (!hasDate && hasWeekday && weekday == null) throw new Error("요일을 선택하세요. 예: 화요일");
  if (hasTime && !time) throw new Error("시간 형식이 올바르지 않아요. 예: 14:00");
  if (date) weekday = null;
  const reason = String(inp.reason == null ? "" : inp.reason).trim().slice(0, 80);
  const used = new Set((existing || []).map((s) => s && s.id).filter(Boolean));
  let seq = 1001 + (existing || []).length;
  let id = `S${seq}`;
  while (used.has(id)) { seq += 1; id = `S${seq}`; }
  return {
    id,
    ...(date ? { date } : { weekday }),
    time: time || null,
    allDay: !time,
    reason,
    createdAt: now,
  };
}

export function normalizeBlockedSlotList(list, now = Date.now()) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    let date = "";
    if (raw.date) date = normalizeDateInput(raw.date, now);
    let weekday = null;
    if (!date && raw.weekday != null) weekday = weekdayFromKorean(raw.weekday);
    if (!date && weekday == null) continue;
    const time = raw.time ? normalizeTime(raw.time) : "";
    let id = raw.id != null && String(raw.id).trim() ? String(raw.id).trim() : "";
    if (!id) {
      let seq = 1001 + out.length;
      id = `S${seq}`;
      while (seen.has(id)) { seq += 1; id = `S${seq}`; }
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      ...(date ? { date } : { weekday }),
      time: time || null,
      allDay: !time,
      reason: String(raw.reason == null ? "" : raw.reason).trim().slice(0, 80),
      createdAt: Number(raw.createdAt) || now,
    });
  }
  return out;
}

export function blockedSlotLabel(slot, now = Date.now()) {
  if (!slot) return "";
  const parts = [];
  if (slot.date) {
    const d = parseDateToken(slot.date, now);
    parts.push(d ? `${d.iso} (${WEEKDAY_NAMES[d.weekday]})` : String(slot.date));
  } else if (slot.weekday != null) {
    parts.push(`매주 ${WEEKDAY_NAMES[slot.weekday]}요일`);
  }
  parts.push(slot.time ? normalizeTime(slot.time) : "종일");
  return parts.join(" · ");
}

// 날짜(ts)가 종일 차단(또는 지정 시간 차단)에 걸리는지. time 을 주면 그 시간대 차단까지 본다.
export function blockedSlotOnDate(blockedSlots, ts, { time = null, now = Date.now() } = {}) {
  if (!blockedSlots || !blockedSlots.length) return null;
  const dt = new Date(ts);
  if (isNaN(dt.getTime())) return null;
  const iso = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  const wd = dt.getDay();
  const wantTime = normalizeTime(time);
  for (const slot of blockedSlots) {
    if (!slot) continue;
    if (slot.time) {
      const st = normalizeTime(slot.time);
      if (!wantTime || st !== wantTime) continue;
    }
    if (slot.date) {
      const d = parseDateToken(slot.date, now);
      if (d && d.iso === iso) return slot;
    } else if (slot.weekday != null && Number(slot.weekday) === wd) {
      return slot;
    }
  }
  return null;
}

function findBlockedSlotForBooking(blockedSlots, booking, now) {
  if (!blockedSlots || !blockedSlots.length) return null;
  const occ = occupiedFromBooking({ ...booking, kind: booking.kind === "block" ? "block" : booking.kind }, now);
  if (!occ || !occ.dates) return null;
  for (const slot of blockedSlots) {
    if (!slot) continue;
    if (slot.time) {
      const st = normalizeTime(slot.time);
      if (!occ.time || st !== occ.time) continue;
    }
    if (slot.date) {
      const d = parseDateToken(slot.date, now);
      if (d && occ.dates.has(d.iso)) return slot;
    } else if (slot.weekday != null) {
      for (const iso of occ.dates) {
        const d = parseDateToken(iso, now);
        if (d && d.weekday === Number(slot.weekday)) return slot;
      }
    }
  }
  return null;
}

function blockedMessage(slot, now) {
  const reason = slot.reason ? ` (${slot.reason})` : "";
  if (slot.weekday != null && !slot.date) {
    const t = slot.time ? ` ${normalizeTime(slot.time)}` : "";
    return `매주 ${WEEKDAY_NAMES[Number(slot.weekday)]}요일${t}은 휴무로 막아 둔 날짜라 예약·변경할 수 없어요.${reason}`;
  }
  const d = parseDateToken(slot.date, now);
  const md = d ? `${d.m}월 ${d.d}일` : "선택한 날짜";
  const t = slot.time ? ` ${normalizeTime(slot.time)}` : "";
  return `${md}${t}은 휴무·차단된 날짜라 예약·변경할 수 없어요.${reason}`;
}

function toPositiveInt(v) {
  const n = Number(v);
  return isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

/* ── 예약 검증: 차단·중복·정원 ────────────────────────────── */
// existing: 해당 가맹점의 전체 예약/차단 목록, candidate: 추가하거나 변경한 뒤의 예약 한 건.
// 반환: { ok: true } 또는 { ok: false, code, message }
export function validateBookingCandidate(existing, blockedSlots, candidate, opts = {}) {
  const now = opts.now != null ? opts.now : Date.now();
  if (!candidate || typeof candidate !== "object") return { ok: true };
  if (candidate.kind === "block") return { ok: true }; // 관리자 차단은 기존 예약과 겹쳐도 경고만 하고 만든다
  if (isCancelledStatus(candidate.status)) return { ok: true };

  // 1) 휴무·차단된 날짜/시간
  const blocked = findBlockedSlotForBooking(blockedSlots, candidate, now);
  if (blocked) return { ok: false, code: "SLOT_BLOCKED", message: blockedMessage(blocked, now) };

  const occ = occupiedFromBooking(candidate, now);
  if (!occ) return { ok: true }; // 날짜·시간이 없는 신청형(승인 등)은 여기서 끝

  const ignoreId = opts.ignoreId != null ? opts.ignoreId : candidate.id;
  const active = (Array.isArray(existing) ? existing : []).filter(
    (b) => b && b.id !== ignoreId && !isCancelledStatus(b.status)
  );
  const sameScope = active.filter((b) => scopeMatches(candidate, b));

  const cap = toPositiveInt(candidate.capacity) ?? 1;
  const mineQty = Math.max(1, toPositiveInt(candidate.qty) ?? 1);
  const isQty = candidate.alloc === "quantity";

  // 2) 정원(수량) 초과 — 수량제이거나 정원이 2 이상인 자원
  if (isQty || cap > 1) {
    let used = 0;
    let firstBlock = null;
    for (const b of sameScope) {
      const bo = occupiedFromBooking(b, now);
      if (!occupanciesOverlap(occ, bo)) continue;
      if (b.kind === "block") { firstBlock = firstBlock || b; continue; }
      const bcap = toPositiveInt(b.capacity) ?? 1;
      if (!isQty && cap > 1 && bcap <= 1) continue; // 정원제 자원에 든 기존 단건 예약은 1자리로 센다
      used += isQty ? Math.max(1, toPositiveInt(b.qty) ?? 1) : 1;
    }
    if (used + mineQty > cap) {
      if (cap === 1) {
        return { ok: false, code: "DUPLICATE_SLOT", message: "이미 예약된 날짜·시간이에요. 다른 날짜나 시간을 선택해 주세요." };
      }
      const left = Math.max(0, cap - used);
      return {
        ok: false, code: "CAPACITY_EXCEEDED",
        message: `정원을 초과해 예약할 수 없어요. 최대 ${cap}개 중 ${used}개가 이미 예약되어 남은 자리는 ${left}개예요.`,
      };
    }
    if (firstBlock && !isQty) {
      return {
        ok: false, code: "SLOT_BLOCKED",
        message: `관리자가 막아 둔 기간(${firstBlock.blockFrom || ""}${firstBlock.blockTo && firstBlock.blockTo !== firstBlock.blockFrom ? `~${firstBlock.blockTo}` : ""})이라 예약·변경할 수 없어요.`,
      };
    }
    if (isQty) {
      // 수량형도 관리자 차단 기간이 겹치면 거절
      if (firstBlock) {
        return {
          ok: false, code: "SLOT_BLOCKED",
          message: `관리자가 막아 둔 기간(${firstBlock.blockFrom || ""}${firstBlock.blockTo && firstBlock.blockTo !== firstBlock.blockFrom ? `~${firstBlock.blockTo}` : ""})이라 예약·변경할 수 없어요.`,
        };
      }
      return { ok: true };
    }
  }

  // 3) 같은 대상·시간대 중복(독점 자원) 및 관리자 기간 차단
  for (const b of sameScope) {
    const bo = occupiedFromBooking(b, now);
    if (!occupanciesOverlap(occ, bo)) continue;
    if (b.kind === "block") {
      return {
        ok: false, code: "SLOT_BLOCKED",
        message: `관리자가 막아 둔 기간(${b.blockFrom || ""}${b.blockTo && b.blockTo !== b.blockFrom ? `~${b.blockTo}` : ""})이라 예약·변경할 수 없어요.`,
      };
    }
    if (isQty) continue;
    if (cap === 1) {
      return {
        ok: false, code: "DUPLICATE_SLOT",
        message: `이미 예약된 날짜·시간(${b.slotKey || b.target || ""})이에요. 다른 날짜나 시간을 선택해 주세요.`,
      };
    }
  }
  return { ok: true };
}

// 변경 패치가 날짜/시간·인원 등 검증이 필요한 변경인지
export function patchTouchesSchedule(patch) {
  const p = patch && typeof patch === "object" ? patch : {};
  const keys = Object.keys(p);
  if (keys.length === 0) return false;
  return keys.some((k) => k !== "status");
}

export function describeBookingPatchKey(key) {
  const map = { status: "상태", slotKey: "날짜·시간", qty: "인원", inputs: "옵션", quote: "금액" };
  return map[key] || "";
}
