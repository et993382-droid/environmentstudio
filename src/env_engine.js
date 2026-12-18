/* ══════════════════════════════════════════════
   env_engine.js — Environment Studio의 순수 로직 모음.
   라벨(개발자 식별자 → 한국어), 요금 스펙·견적, 자원 개수(패턴 확장),
   정규화(normalizeEnv), 상태 직렬화(공유 링크). React에 의존하지 않아
   node --test 로 검증할 수 있다.
   ══════════════════════════════════════════════ */

const toArr = x => (Array.isArray(x) ? x : (x == null || x === "" ? [] : [x]));

export const RAW_TYPES = new Set([
  "string", "number", "boolean", "bool", "integer", "int", "float", "double",
  "object", "array", "text", "any", "unknown", "null", "date", "datetime",
  "undefined", "field",
]);
const HANGUL = /[\uAC00-\uD7A3]/;
export const hasHangul = s => HANGUL.test(String(s == null ? "" : s));
export const normKey = s => String(s == null ? "" : s).toLowerCase().replace(/[\s_\-.]+/g, "");

/* ── 단어 분해: camelCase / snake_case / kebab-case ── */
export function splitWords(raw) {
  return String(raw == null ? "" : raw)
    .replace(/check[\s_-]*in/gi, "checkin")
    .replace(/check[\s_-]*out/gi, "checkout")
    .replace(/no[\s_-]*show/gi, "noshow")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-./]+/g, " ")
    .replace(/([a-zA-Z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-zA-Z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w.toLowerCase());
}

/* ── 토큰 → 한국어 (사람이 읽는 말) ── */
const TOKEN = {
  // 연결어/조사성 토큰(출력에서 제외)
  is: "", are: "", has: "", can: "", the: "", of: "", for: "", by: "", to: "", in: "", on: "", at: "",
  per: "당", with: "", and: "",
  // 예약·방문
  first: "첫", visit: "방문", visits: "방문", patient: "환자", patients: "환자", new: "신규",
  returning: "재진", return: "재진", type: "유형", kind: "종류",
  appointment: "예약", appointments: "예약", schedule: "예약", scheduled: "예약", booking: "예약",
  bookings: "예약", reservation: "예약", reservations: "예약", reserve: "예약", reserved: "예약",
  // 시간
  hour: "시간", hours: "시간", minute: "분", minutes: "분", minute_s: "분", day: "일", days: "일",
  week: "주", weeks: "주", month: "개월", months: "개월", until: "까지", before: "전", after: "후",
  remaining: "남은", elapsed: "경과", left: "남은",
  // 회원·고객
  grade: "회원 등급", grades: "회원 등급", membership: "회원 등급", member: "회원", members: "회원",
  level: "등급", tier: "등급", vip: "VIP", guest: "고객", guests: "고객", customer: "고객",
  customers: "고객", user: "사용자", users: "사용자",
  // 요금·할인
  weekend: "주말", weekends: "주말", weekday: "평일", holiday: "공휴일", holidays: "공휴일",
  peak: "성수기", season: "성수기", off: "비수기",
  base: "기본", price: "요금", prices: "요금", fee: "요금", fees: "요금", cost: "비용", costs: "비용",
  amount: "금액", charge: "요금", nightly: "1박", night: "박", nights: "박",
  discount: "할인", discounts: "할인", surcharge: "할증", surcharges: "할증",
  increase: "인상", markup: "할증", multiplier: "배율", rate: "요율", ratio: "비율", percent: "비율",
  total: "총", subtotal: "소계", tax: "세금", vat: "부가세", deposit: "보증금",
  // 취소·기간
  cancel: "취소", cancelation: "취소", cancellation: "취소", deadline: "기한", limit: "한도",
  window: "기간", bookable: "예약 가능", advance: "사전", free: "무료",
  // 운영·시간표
  slot: "시간대", slots: "시간대", length: "간격", duration: "이용 시간", time: "시간",
  start: "시작", begin: "시작", open: "영업 시작", opening: "영업 시작", close: "종료",
  end: "종료", closing: "영업 종료", operating: "운영", business: "영업",
  // 호텔·객실
  checkin: "체크인", checkout: "체크아웃", cleaning: "객실 청소", clean: "객실 청소",
  housekeeping: "객실 정비", room: "객실", rooms: "객실", floor: "층", floors: "층",
  // 일반 업무
  employee: "직원", employees: "직원", staff: "직원", product: "상품", products: "상품",
  order: "주문", orders: "주문", inventory: "재고", stock: "재고", safety: "안전",
  quantity: "수량", qty: "수량", capacity: "수용 인원", available: "잔여", points: "적립 포인트",
  name: "이름", phone: "연락처", contact: "연락처", email: "이메일", address: "주소",
  birth: "생년월일", date: "날짜", reason: "사유", memo: "메모", note: "메모", notes: "메모",
  request: "요청사항", requests: "요청사항", special: "특별", symptom: "증상", symptoms: "증상",
  department: "부서", dept: "부서", status: "상태", state: "상태", id: "번호", number: "번호",
  no: "번호", code: "코드", key: "키", value: "값", field: "항목", fields: "항목",
  input: "입력", inputs: "입력", info: "정보", information: "정보", data: "데이터",
  detail: "상세", details: "상세", content: "내용", count: "개수", num: "개수",
  paid: "결제 완료", payment: "결제", pay: "결제", arrived: "도착", verified: "확인",
  // 단계·상태
  intake: "접수", reception: "접수", registration: "접수", consult: "진료", consultation: "진료",
  treatment: "진료", exam: "검사", examination: "검사", diagnosis: "진단", test: "검사",
  confirm: "확정", confirmed: "확정", confirmation: "확정", complete: "완료", completed: "완료",
  completion: "완료", finish: "완료", finished: "완료", approve: "승인", approved: "승인",
  approval: "승인", review: "검토", reviewed: "검토", reject: "반려", rejected: "반려",
  submit: "제출", submitted: "제출", requested: "신청", apply: "신청", applied: "신청",
  application: "신청", assign: "할당", assigned: "할당", allocation: "재고 할당",
  picking: "피킹", pick: "피킹", inspect: "검수", inspection: "검수", ship: "출고",
  shipped: "출고", shipping: "출고", dispatch: "출고", deliver: "배송", delivered: "배송 완료",
  delivery: "배송", started: "진행 중", progress: "진행", inprogress: "진행 중", pending: "대기",
  waiting: "대기", canceled: "취소", cancelled: "취소", noshow: "노쇼", backorder: "백오더",
  done: "완료", draft: "작성 중", created: "생성", closed: "마감", opened: "오픈",
  active: "진행 중", inactive: "중지", pending_approval: "승인 대기", hold: "보류", held: "보류", checkedin: "체크인",
  checkedout: "체크아웃", flow: "절차", process: "절차", system: "시스템", stay: "숙박", blocked: "차단",
  occupied: "사용 중", dirty: "청소 필요", vacant: "비어 있음",
};

/* 정확히 아는 조합은 통째로 매핑(어순 문제 방지) */
const EXACT = {
  isfirstvisit: "초진 여부", firstvisit: "초진 여부", isnewpatient: "초진 여부",
  isreturningpatient: "재진 여부", returningpatient: "재진 여부", visittype: "초진/재진",
  hoursuntilappointment: "예약까지 남은 시간", hoursuntilscheduled: "예약까지 남은 시간",
  hoursbeforeappointment: "예약 전 남은 시간", hoursbefore: "예약 전 남은 시간",
  hoursbeforestart: "이용 전 남은 시간", hoursuntilstart: "이용까지 남은 시간",
  daysuntilappointment: "예약까지 남은 날", daysuntilscheduled: "예약까지 남은 날",
  daysbefore: "예약 며칠 전", daysbeforescheduled: "예약 며칠 전",
  timeuntilappointment: "예약까지 남은 시간", minutesbefore: "이용 전 남은 시간",
  minutesuntil: "이용까지 남은 시간", minutesbeforestart: "이용 전 남은 시간",
  isweekend: "주말 여부", isweekends: "주말 여부", ispeakseason: "성수기 여부",
  ispeak: "성수기 여부", isholiday: "공휴일 여부", isvip: "VIP 여부", vipcustomer: "VIP 여부",
  grade: "회원 등급", membergrade: "회원 등급", membershipgrade: "회원 등급",
  membershiplevel: "회원 등급", customergrade: "회원 등급", customerlevel: "회원 등급",
  customertier: "회원 등급", memberlevel: "회원 등급", level: "등급",
  headcount: "인원 수", qty: "수량", quantity: "수량", available: "남은 재고",
  stock: "재고", points: "적립 포인트", insured: "보험 적용 여부", arrived: "환자 도착 여부",
  paid: "결제 완료 여부", idverified: "신분 확인 여부", visitisnew: "초진 여부",
  baseprice: "기본 요금", pricepernight: "1박 요금", priceperday: "1일 요금",
  priceperhour: "1시간 요금", priceperslot: "1회 요금", pernightprice: "1박 요금",
  nightlyrate: "1박 요금", nightlyprice: "1박 요금", weekdayprice: "평일 요금",
  weekendprice: "주말 요금", peakprice: "성수기 요금", basepricepernight: "1박 기본 요금",
  price: "요금", fee: "요금", amount: "금액", cost: "비용",
  weekendrate: "주말 할증률", weekendsurcharge: "주말 할증률", weekendincrease: "주말 할증률",
  weekendincreaserate: "주말 할증률", weekendmarkup: "주말 할증률",
  weekendmultiplier: "주말 할증률", weekendpercent: "주말 할증률",
  peakrate: "성수기 할증률", peaksurcharge: "성수기 할증률", peakseasonrate: "성수기 할증률",
  peakincreaserate: "성수기 할증률", peakmultiplier: "성수기 할증률",
  vipdiscount: "VIP 할인율", vipdiscountrate: "VIP 할인율", viprate: "VIP 할인율",
  vip할인: "VIP 할인율", gradediscount: "회원 등급 할인율", gradediscountrate: "회원 등급 할인율",
  memberdiscount: "회원 등급 할인율", membershipdiscount: "회원 등급 할인율",
  membershipdiscountrate: "회원 등급 할인율",
  discountrate: "할인율", discount: "할인율", discountpercent: "할인율",
  canceldeadlinedays: "취소 마감(일 전)", canceldeadlinehours: "취소 마감(시간 전)",
  cancellationdeadlinedays: "취소 마감(일 전)", cancellationdeadlinehours: "취소 마감(시간 전)",
  cancelbeforehours: "취소 마감(시간 전)", cancelbeforedays: "취소 마감(일 전)",
  freedays: "무료 취소 기한(일 전)", freecancelhours: "무료 취소 기한(시간 전)",
  slotminutes: "예약 간격(분)", slotlength: "예약 간격(분)", slotduration: "예약 간격(분)",
  slotunitminutes: "예약 간격(분)", slotinterval: "예약 간격(분)", slotlengthminutes: "예약 간격(분)",
  openinghours: "운영 시간", operatinghours: "운영 시간", businesshours: "영업 시간",
  open: "영업 시작", close: "영업 종료", openhours: "영업 시작 시간", closehours: "영업 종료 시간",
  newpatientslot: "초진 진료 시간(분)", returningpatientslot: "재진 진료 시간(분)",
  newpatientslotminutes: "초진 진료 시간(분)", returningpatientslotminutes: "재진 진료 시간(분)",
  safetystock: "안전 재고", capacity: "수용 가능 수량", bookingwindowdays: "예약 가능 기간(일 전)",
  maxnights: "최대 숙박 일수",
  // 상태·단계 이름
  inprogress: "진행 중", checkedin: "체크인", checkedout: "체크아웃", noshow: "노쇼",
  "check-in": "체크인", "check-out": "체크아웃",
};

/* ── 개발자 용어 → 사람이 읽는 한국어 ── */
export function humanizeField(raw) {
  let s = raw;
  if (s && typeof s === "object") s = s.name || s.id || s.key || s.field || s.label || "";
  s = String(s == null ? "" : s).trim();
  if (!s) return "입력 정보";
  if (RAW_TYPES.has(s.toLowerCase())) return "";
  if (hasHangul(s)) return s;
  const n = normKey(s);
  if (EXACT[n]) return EXACT[n];
  // 정규식으로 먼저 잡는 흔한 조합
  if (/weekend|주말/.test(n) && /(rate|surcharge|increase|multiplier|markup|percent)/.test(n)) return "주말 할증률";
  if (/peak|성수기/.test(n) && /(rate|surcharge|increase|multiplier|markup|percent)/.test(n)) return "성수기 할증률";
  if (/vip/.test(n) && /discount|rate|할인/.test(n)) return "VIP 할인율";
  if (/cancel|취소/.test(n)) return /hour|시간/.test(n) ? "취소 마감(시간 전)" : "취소 마감(일 전)";
  if (/slot/.test(n) && /min|분|len|dur/.test(n)) return "예약 간격(분)";
  if (/discount|할인/.test(n) && /rate|percent|ratio|율/.test(n)) return "할인율";
  const words = splitWords(s);
  const ko = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "is" && i === 0) continue;
    if (TOKEN[w]) { if (!ko.length || ko[ko.length - 1] !== TOKEN[w]) ko.push(TOKEN[w]); }
    else if (/^\d+$/.test(w)) ko.push(w);
  }
  if (ko.length) {
    let out = ko.join(" ");
    if (words[0] === "is" && !/여부|할인|시간|날|요금|등급/.test(out)) out += " 여부";
    return out;
  }
  return "입력 정보";
}

/* 단계·상태·이름처럼 사람에게 보여주는 짧은 라벨 */
export function prettyLabel(raw, fallback = "항목") {
  let s = raw;
  if (s && typeof s === "object") s = s.label || s.name || s.title || s.id || "";
  s = String(s == null ? "" : s).trim();
  if (!s) return fallback;
  if (RAW_TYPES.has(s.toLowerCase())) return fallback;
  if (hasHangul(s)) return s;
  const n = normKey(s);
  if (EXACT[n]) return EXACT[n];
  const words = splitWords(s);
  const ko = [];
  for (const w of words) {
    if (TOKEN[w]) { if (!ko.length || ko[ko.length - 1] !== TOKEN[w]) ko.push(TOKEN[w]); }
    else if (/^\d+$/.test(w)) ko.push(w);
  }
  if (ko.length && ko.length >= Math.ceil(words.length / 2)) return ko.join(" ");
  return fallback;
}
export const prettyStep = name => prettyLabel(name, "단계");
export const prettyState = name => prettyLabel(name, "상태");
export const prettyName = (name, fallback = "내 시스템") => {
  const s = String(name == null ? "" : name).trim();
  if (!s) return fallback;
  if (hasHangul(s)) return s;
  const words = splitWords(s);
  const ko = words.map(w => TOKEN[w]).filter(Boolean);
  if (ko.length === words.length && ko.length) return ko.join(" ");
  if (s.includes("_") || /^[a-z][a-zA-Z0-9]*$/.test(s)) return ko.length ? ko.join(" ") : fallback;
  return s;
};

export function prettyValue(v) {
  if (v === true) return "예";
  if (v === false) return "아니요";
  if (v == null) return "";
  const s = String(v).trim();
  if (s === "true") return "예";
  if (s === "false") return "아니요";
  if (/^[A-Z]{2,}$/.test(s)) return s;               // VIP, ID 같은 약어는 유지
  if (/^[A-Za-z][A-Za-z0-9_\- ]*$/.test(s)) {
    const p = prettyLabel(s, "");
    return p || s;
  }
  return s;
}

/* 필드 객체/문자열 → 화면에 보여줄 한국어 라벨 (원시 타입은 빈 문자열) */
export function fieldKeyOf(f) {
  if (typeof f === "string") return f;
  return String((f && (f.name || f.id || f.key || f.field)) || "field");
}
export function fieldLabel(f) {
  if (typeof f === "string") return humanizeField(f);
  if (f && typeof f === "object") {
    const lbl = f.label || f.title || f.description || f.desc;
    if (lbl && hasHangul(lbl)) return String(lbl).trim();
    const key = f.name || f.id || f.key || f.field;
    if (key) return humanizeField(key);
    if (lbl && !RAW_TYPES.has(String(lbl).toLowerCase())) return humanizeField(lbl);
    return "";
  }
  return humanizeField(f);
}

export function entityLabel(o) {
  if (typeof o === "string") return prettyLabel(o, "기본 정보");
  if (!o) return "기본 정보";
  return prettyLabel(o.label || o.name || o.id, "기본 정보");
}
export function workflowLabel(w) {
  if (!w) return "진행 순서";
  const id = String(w.id || "");
  const base = hasHangul(id) ? id : prettyLabel(id, "");
  if (!base || base === "진행") return "진행 순서";
  return `${base} 진행 순서`;
}

/* ── 규칙을 사람 말로 ── */
function valuePhrase(key, v) {
  if (v === true) {
    if (/weekend|주말/.test(normKey(key))) return "주말";
    if (/first|newpatient|초진/.test(normKey(key))) return "초진";
    if (/vip/.test(normKey(key))) return "VIP 고객";
    if (/peak|성수기/.test(normKey(key))) return "성수기";
    if (/returning|재진/.test(normKey(key))) return "재진";
    return "예";
  }
  if (v === false) {
    if (/weekend|주말/.test(normKey(key))) return "평일";
    if (/first|newpatient|초진/.test(normKey(key))) return "재진";
    if (/vip/.test(normKey(key))) return "일반 고객";
    if (/peak|성수기/.test(normKey(key))) return "비수기";
    return "아니요";
  }
  return prettyValue(v);
}
function describeCondition(c) {
  const key = String(c.key || "").split(".").pop();
  const n = normKey(key);
  const label = humanizeField(key);
  const v = c.value;
  if (c.op === "eq") {
    if (v === true || v === "true") return `${valuePhrase(key, true)}이면`;
    if (v === false || v === "false") return `${valuePhrase(key, false)}이면`;
    if (/weekend|주말/.test(n)) return `${prettyValue(v)} 주말이면`;
    return `${label}이 ${prettyValue(v)}이면`;
  }
  if (c.op === "neq") return `${label}이 ${prettyValue(v)}이 아닐 때`;
  if (c.op === "gte") return `${label}이 ${prettyValue(v)} 이상일 때`;
  if (c.op === "lte") return `${label}이 ${prettyValue(v)} 이하일 때`;
  if (c.op === "in") return `${label}이 ${toArr(v).map(prettyValue).join(", ")} 중 하나일 때`;
  if (c.op === "truthy") return `${label}이 있을 때`;
  if (c.op === "falsy") return `${label}이 없을 때`;
  return `${label} 조건일 때`;
}
export function describeRule(rl) {
  if (!rl || typeof rl !== "object") return "";
  const when = toArr(rl.when)[0];
  const t = rl.then;
  if (!t) return "";
  const tgtKey = String(t.target || "").split(".").pop();
  const tgt = humanizeField(tgtKey || "값");
  const rawVal = t.value;
  const numVal = rawVal != null && rawVal !== "" && !isNaN(Number(rawVal)) ? Number(rawVal) : null;
  const cond = when ? describeCondition(when) : "";
  const prefix = cond ? `${cond} ` : "";
  if (t.op === "multiply" && numVal != null) {
    if (/(price|fee|cost|amount|요금|가격|금액)/i.test(tgtKey)) {
      if (numVal > 1) return `${prefix}${tgt} ${Math.round((numVal - 1) * 100)}% 할증`;
      if (numVal > 0 && numVal < 1) return `${prefix}${tgt} ${Math.round((1 - numVal) * 100)}% 할인`;
    }
    return `${prefix}${tgt} ${numVal}배`;
  }
  if (t.op === "increment" && numVal != null) return `${prefix}${tgt} ${numVal} 증가`;
  if (t.op === "set" && rawVal != null) {
    const unit = /(duration|minutes|slot|time|이용|시간)/i.test(tgtKey) && numVal != null ? "분" : "";
    const vtxt = numVal != null && unit ? `${numVal.toLocaleString("ko-KR")}${unit}` : prettyValue(rawVal);
    return `${prefix}${tgt} ${vtxt}`;
  }
  return `${prefix}${tgt} 설정`;
}

/* ══════════════════════════════════════════════
   자원 인스턴스(패턴) 확장 — 개수는 floors × roomsPerFloor 가 단일 소스.
   30층 × 층당 10개 = 300개 전부를 만든다(이전에는 40개로 잘라 버렸다).
   ══════════════════════════════════════════════ */
export function expandPattern(resource) {
  const p = resource.pattern || {};
  const baseLabel = prettyLabel(resource.label || resource.id || "자원", "자원");
  const floors = p.floors != null && isFinite(Number(p.floors)) && Number(p.floors) > 0 ? Math.floor(Number(p.floors)) : null;
  const perRaw = p.roomsPerFloor != null ? p.roomsPerFloor : (p.perFloor != null ? p.perFloor : p.unitsPerFloor);
  const per = perRaw != null && isFinite(Number(perRaw)) && Number(perRaw) > 0 ? Math.floor(Number(perRaw)) : null;
  const countRaw = p.count != null && isFinite(Number(p.count)) && Number(p.count) > 0 ? Math.floor(Number(p.count)) : null;

  if (floors && per) {
    const total = floors * per;               // count가 잘못 적혀 있어도 층×개수가 기준
    const instances = [];
    for (let f = 1; f <= floors; f++) {
      for (let u = 1; u <= per; u++) {
        instances.push({
          id: `${resource.id || "res"}_f${f}_r${u}`,
          label: per > 1 ? `${baseLabel} ${f}층 ${u}호` : `${baseLabel} ${f}층`,
          floor: f, floorLabel: `${f}층`, unit: u,
        });
      }
    }
    return {
      instances,
      patternInfo: {
        floors, roomsPerFloor: per, total,
        text: `${floors}층 × 층당 ${per}개`,
      },
    };
  }
  const n = countRaw || floors || 0;
  const instances = Array.from({ length: n }, (_, i) => ({
    id: `${resource.id || "res"}_${i}`,
    label: `${baseLabel} ${i + 1}`,
    floor: null, unit: i + 1,
  }));
  return {
    instances,
    patternInfo: n ? { floors: null, roomsPerFloor: null, total: n, text: `${n}개` } : null,
  };
}

/* ══════════════════════════════════════════════
   정규화 레이어 — 파싱된 DSL을 화면들이 믿을 수 있는 '일정한 형태'로.
   ══════════════════════════════════════════════ */
export function normalizeEnv(env) {
  if (!env) return null;
  const A = toArr;
  const strOf = x => (x == null ? "" : (typeof x === "string" || typeof x === "number") ? String(x) : (x.label || x.name || x.id || x.title || "항목"));
  const fieldsOf = o => A(o.fields).map(f => {
    if (typeof f === "string") return { key: f, label: f };
    return {
      key: f.name || f.id || f.key || f.field || "field",
      label: f.label || f.description || f.desc || f.name || f.id || f.key || f.field || "field",
    };
  });
  const machineOf = o => (o.states ? {
    list: A(o.states.list).map(strOf),
    transitions: A(o.states.transitions).map(t => ({ from: strOf(t.from), event: strOf(t.event), to: strOf(t.to) })),
  } : null);

  const cfg = env.configuration || {};
  const resources = A(env.resources).map(r => {
    const occ = r.occupancy || {};
    const legacyDim = occ.dimension;
    let unit = occ.temporal?.unit || occ.unit;
    if (!unit) {
      if (legacyDim === "minute") unit = "slot";
      else if (legacyDim === "day") unit = "day";
      else if (legacyDim === "quantity") unit = "none";
      else unit = "slot";
    }
    if (!["none", "slot", "day", "range"].includes(unit)) unit = "slot";
    let allocType = occ.allocation?.type || occ.allocation;
    let capacity = occ.allocation?.capacity;
    if (capacity == null) capacity = occ.capacity;
    if (!allocType) {
      if (legacyDim === "quantity") allocType = "quantity";
      else if (capacity != null && +capacity > 1) allocType = "quantity";
      else allocType = "exclusive";
    }
    if (!["exclusive", "quantity"].includes(allocType)) allocType = "exclusive";
    capacity = capacity != null ? +capacity : (allocType === "exclusive" ? 1 : null);

    let insts = A(r.instances).map((x, i) => ({
      id: (x && x.id) || `${r.id || "res"}_${i}`,
      label: strOf(x),
      floor: (x && typeof x === "object" && x.floor != null) ? +x.floor : null,
      unit: i + 1,
    }));
    let patternInfo = null;
    if (insts.length === 0 && r.pattern) {
      const expanded = expandPattern(r);
      insts = expanded.instances;
      patternInfo = expanded.patternInfo;
    }
    return {
      id: r.id || "resource",
      label: r.label || r.id || "자원",
      unit, alloc: allocType, capacity,
      dim: unit === "slot" ? "minute" : unit === "range" ? "day" : unit === "day" ? "day" : (allocType === "quantity" ? "quantity" : "none"),
      size: occ.size != null ? +occ.size : null,
      instances: insts, patternInfo, states: machineOf(r),
    };
  });

  const workflows = A(env.workflows).map(w => ({
    id: w.id || "workflow",
    steps: A(w.steps).map(s => (typeof s === "string" ? { name: s } : { name: s.name || s.id || "단계", constraints: A(s.constraints) })),
  }));
  const entities = A(env.entities).map(e => ({ id: e.id || "entity", label: e.label || e.name || "", fields: fieldsOf(e), states: machineOf(e) }));
  const relationships = A(env.relationships).map(r => ({ id: r.id || "relationship", label: r.label || r.name || "", participants: A(r.participants).map(strOf), fields: fieldsOf(r), states: machineOf(r) }));

  return {
    meta: { name: env.meta?.name || "내 시스템", domain: env.meta?.domain || "" },
    entities, relationships, resources, workflows,
    rules: A(env.rules),
    configuration: cfg,
    kind: resources.length === 0 ? "approval" : resources[0].unit,
  };
}

/* 정규화된 환경의 모든 필드를 평평하게 */
export function collectFields(nenv) {
  const out = [];
  if (!nenv) return out;
  [...toArr(nenv.entities), ...toArr(nenv.relationships), ...toArr(nenv.resources)].forEach(o => {
    toArr(o.fields).forEach(f => {
      const key = typeof f === "string" ? f : (f.key || f.name || f.id || "field");
      const label = fieldLabel(f) || humanizeField(key);
      out.push({ key, label, raw: f });
    });
  });
  return out;
}

/* ══════════════════════════════════════════════
   요금 스펙 — configuration + rules 를 하나의 단일 소스로.
   화면(요약·사용자·완료·관리자)은 모두 이 스펙/견적만 사용한다.
   ══════════════════════════════════════════════ */
const PRICEISH = /(price|fee|cost|amount|charge|rate|요금|가격|금액|비용)/i;

export function toNumber(v) {
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v === "boolean" || v == null) return null;
  const s = String(v).replace(/,/g, "").replace(/원/g, "").trim();
  if (!s) return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
}
export function formatWon(n) {
  if (n == null || isNaN(Number(n))) return "-";
  return Number(Math.round(Number(n))).toLocaleString("ko-KR") + "원";
}

export function isBasePriceKey(key) {
  const n = normKey(key);
  if (!PRICEISH.test(n)) return false;
  if (/discount|surcharge|할인|할증|increase|인상|multiplier|markup|배율|weekend|주말|peak|성수기|vip|grade|등급|cancel|취소|deposit|보증금|tax|세금|vat|부가세|slot|open|close/.test(n)) return false;
  return true;
}
function basePricePriority(key) {
  const n = normKey(key);
  if (n === "pricepernight") return 0;
  if (/pernight|nightly|1박/.test(n)) return 1;
  if (/^(baseprice|basefee|baseamount|basecost|baserate|basepricepernight)$/.test(n)) return 2;
  if (/^(price|fee|amount|cost|rate|priceperday|priceperhour|priceperslot|priceperperson|priceperunit|요금|가격)$/.test(n)) return 3;
  return 4;
}
function findBasePrice(cfg) {
  const cands = [];
  Object.keys(cfg || {}).forEach((k, idx) => {
    if (!isBasePriceKey(k)) return;
    const v = toNumber(cfg[k]);
    if (v == null || v < 100) return;              // 배수·비율 등은 금액이 아님
    cands.push({ key: k, value: v, pri: basePricePriority(k), idx });
  });
  cands.sort((a, b) => (a.pri - b.pri) || (a.idx - b.idx));
  return cands[0] || null;
}

function classifyCfgModifier(key) {
  const raw = normKey(key);
  // 'discount' 안의 count 등 부분 문자열이 막지 않도록 할인 단어를 뺀 나머지로 비율 키가 아닌 것을 걸러낸다.
  const n = raw.replace(/discount/g, "").replace(/할인/g, "");
  if (/day|hour|time|open|close|count|limit|window|max|min|name|label|note|enabled|include|포함|기간|시간|일수/.test(n)) return null;
  const isDiscount = /discount|할인/.test(raw);
  if (/weekend|주말/.test(n)) return { category: "weekend", kind: isDiscount ? "discount" : "surcharge" };
  if (/peak|성수기/.test(n)) return { category: "peak", kind: isDiscount ? "discount" : "surcharge" };
  if (/vip/.test(n)) return { category: "vip", kind: "discount" };
  if (/(grade|등급|membership|회원)/.test(n) && isDiscount) return { category: "grade", kind: "discount" };
  if (isDiscount) return { category: "discount", kind: "discount" };
  if (/surcharge|할증|markup|increase|인상|multiplier|배율/.test(n)) return { category: "surcharge", kind: "surcharge" };
  return null;
}
function surchargeRateFromValue(v) {
  if (v == null || !isFinite(v) || v <= 0) return null;
  if (v === 1) return null;
  if (v < 1) return v;             // 0.2 → 20% 할증
  if (v < 5) return v - 1;         // 1.2 → 20% 할증
  if (v <= 300) return v / 100;    // 20 → 20% 할증
  return null;
}
function discountRateFromValue(v) {
  if (v == null || !isFinite(v) || v <= 0) return null;
  if (v < 0.5) return v;           // 0.1 → 10% 할인
  if (v < 1) return 1 - v;         // 0.9 → 10% 할인
  if (v === 1) return null;
  if (v <= 100) return v / 100;    // 10 → 10% 할인
  return null;
}
function findGradeField(fieldsList) {
  const hit = (fieldsList || []).find(f => /(grade|membership|memberlevel|tier|등급|vip)/.test(normKey(f.key)));
  return hit ? hit.key : null;
}
function condSig(cond) {
  const c = cond || {};
  return c.type === "field" ? `field:${normKey(c.key)}:${String(c.value)}` : c.type;
}
function dedupeSig(m) { return `${m.category}|${m.kind}|${condSig(m.condition)}`; }

function modifierFromRule(rl, idx, fieldsList) {
  const t = rl && rl.then;
  if (!t || t.op !== "multiply") return null;
  if (!PRICEISH.test(String(t.target || ""))) return null;
  const factor = toNumber(t.value);
  if (factor == null || factor === 1 || factor <= 0) return null;
  const when = toArr(rl.when)[0];
  if (!when) return null;
  const ck = String(when.key || "").split(".").pop();
  const cn = normKey(ck);
  const wv = when.value;
  let condition = null, category = "rule";
  if (/weekend|주말/.test(cn)) { category = "weekend"; condition = { type: "weekend" }; }
  else if (/peak|성수기/.test(cn)) { category = "peak"; condition = { type: "peak" }; }
  else if (/vip/i.test(cn)) {
    category = "vip";
    condition = { type: "field", key: ck, op: when.op || "eq", value: wv };
  } else if (/vip/i.test(String(wv == null ? "" : wv))) {
    category = "vip";
    const keys = (fieldsList || []).map(f => f.key);
    const key = keys.includes(ck) ? ck : (findGradeField(fieldsList) || ck);
    condition = { type: "field", key, op: when.op || "eq", value: wv };
  } else if (/grade|등급|membership|level|tier|회원/.test(cn)) {
    category = "grade";
    const keys = (fieldsList || []).map(f => f.key);
    const key = keys.includes(ck) ? ck : (findGradeField(fieldsList) || ck);
    condition = { type: "field", key, op: when.op || "eq", value: wv };
  } else if (when.op === "eq" && typeof wv === "boolean" && /^(is|has|can)/i.test(ck)) {
    category = "rule";
    condition = { type: "field", key: ck, op: when.op, value: wv };
  } else return null;
  const kind = factor > 1 ? "surcharge" : "discount";
  const rate = kind === "surcharge" ? factor - 1 : 1 - factor;
  if (!(rate > 0) || rate > 2) return null;
  return { id: rl.id || `rule:${idx}`, category, kind, rate, condition, source: "rule", sourceId: rl.id || String(idx) };
}

function makeConfigModifier(key, value, cat, basePrice, vipCondition) {
  if (!cat) return null;
  const n = normKey(key);
  const v = toNumber(value);
  if (v == null) return null;
  let kind = cat.kind, rate = null;
  const isAbsoluteAmount = basePrice != null && v >= 100 && /price|amount|요금|금액/.test(n);
  if (isAbsoluteAmount) {
    if (v === basePrice) return null;
    if (v > basePrice) { kind = "surcharge"; rate = (v - basePrice) / basePrice; }
    else { kind = "discount"; rate = (basePrice - v) / basePrice; }
  } else if (kind === "surcharge") rate = surchargeRateFromValue(v);
  else rate = discountRateFromValue(v);
  if (rate == null || !(rate > 0) || rate > 2) return null;
  let condition;
  if (cat.category === "weekend") condition = { type: "weekend" };
  else if (cat.category === "peak") condition = { type: "peak" };
  else if (cat.category === "vip" || cat.category === "grade") condition = vipCondition || { type: "field", key: "grade", op: "eq", value: "VIP" };
  else condition = { type: "conditional" };
  return { id: `cfg:${key}`, category: cat.category, kind, rate, condition, source: "key", sourceKey: key, rawValue: value };
}

function catRank(m) {
  switch (m.category) {
    case "weekend": return 0;
    case "peak": return 1;
    case "surcharge": return 2;
    case "grade": return 3;
    case "vip": return 4;
    case "discount": return 5;
    default: return 6;
  }
}
function unitForKind(kind) {
  if (kind === "range") return { label: "1박", short: "박" };
  if (kind === "day") return { label: "1일", short: "일" };
  if (kind === "slot") return { label: "1회", short: "회" };
  if (kind === "none" || kind === "quantity") return { label: "1개", short: "개" };
  return { label: "1건", short: "건" };
}

export function modifierShort(m) {
  const pct = Math.round((m.rate || 0) * 100);
  const word = m.kind === "discount" ? "할인" : "할증";
  const c = m.condition || {};
  if (m.category === "weekend") return `주말 ${pct}% ${word}`;
  if (m.category === "peak") return `성수기 ${pct}% ${word}`;
  if (m.category === "vip") {
    if (c.type === "field" && c.value === true) return `VIP ${pct}% ${word}`;
    return `VIP ${pct}% ${word}`;
  }
  if (m.category === "grade") return `회원 등급 ${pct}% ${word}`;
  if (c.type === "field") return `${humanizeField(c.key)} ${prettyValue(c.value)} ${pct}% ${word}`;
  return `${word} ${pct}%`;
}

function collectConditionFields(modifiers, fieldsList) {
  const map = new Map();
  (modifiers || []).forEach(m => {
    const c = m.condition || {};
    if (c.type !== "field" || !c.key) return;
    if (c.op && c.op !== "eq" && c.op !== "in") return;
    if (c.op === "in") {
      toArr(c.value).forEach(v => addOption(map, m, c.key, v, fieldsList));
    } else {
      addOption(map, m, c.key, c.value, fieldsList);
    }
  });
  const out = [];
  map.forEach(f => {
    if (/(grade|membership|memberlevel|tier|등급)/.test(normKey(f.key)) && !f.values.some(o => String(o.value) === "일반")) {
      f.values.push({ value: "일반", label: "일반", hint: "" });
    }
    out.push(f);
  });
  return out;
}
function addOption(map, m, key, value, fieldsList) {
  if (!map.has(key)) {
    const fl = (fieldsList || []).find(f => f.key === key);
    map.set(key, { key, label: fl ? fl.label : humanizeField(key), values: [], mods: [] });
  }
  const f = map.get(key);
  if (!f.mods.includes(m)) f.mods.push(m);
  if (!f.values.some(o => String(o.value) === String(value))) {
    f.values.push({ value, label: condValueLabel(key, value), hint: `${Math.round(m.rate * 100)}% ${m.kind === "discount" ? "할인" : "할증"}` });
  }
}
function condValueLabel(key, v) {
  if (v === true) return /vip/.test(normKey(key)) ? "VIP" : "예";
  if (v === false) return /vip/.test(normKey(key)) ? "일반" : "아니요";
  return prettyValue(v);
}

export function buildPriceSpec(cfg, rules, kind, fieldsList) {
  cfg = cfg || {};
  const base = findBasePrice(cfg);
  const basePrice = base ? base.value : null;
  const ruleMods = toArr(rules).map((r, i) => modifierFromRule(r, i, fieldsList)).filter(Boolean);
  const vipRuleCond = (ruleMods.find(m => m.category === "vip") || ruleMods.find(m => m.category === "grade"));
  const gradeKey = findGradeField(fieldsList) || "grade";
  const vipCondition = vipRuleCond ? vipRuleCond.condition
    : { type: "field", key: gradeKey, op: "eq", value: /vip|grade/i.test(gradeKey) || /vip/i.test(gradeKey) ? "VIP" : "VIP" };

  const mods = [], seen = new Set(), handledKeys = [], droppedKeys = [];
  Object.keys(cfg).forEach(k => {
    if (base && k === base.key) { handledKeys.push(k); return; }
    if (isBasePriceKey(k)) { if (base) droppedKeys.push(k); return; }
    const cat = classifyCfgModifier(k);
    if (!cat) return;
    const m = makeConfigModifier(k, cfg[k], cat, basePrice, vipCondition);
    if (!m) return;
    const sig = dedupeSig(m);
    if (seen.has(sig)) { droppedKeys.push(k); return; }
    seen.add(sig); mods.push(m); handledKeys.push(k);
  });
  ruleMods.forEach(m => {
    const sig = dedupeSig(m);
    if (seen.has(sig)) return;
    seen.add(sig); mods.push(m);
  });
  mods.sort((a, b) => catRank(a) - catRank(b));
  const u = unitForKind(kind);
  return {
    baseKey: base ? base.key : null,
    basePrice,
    unitLabel: u.label,
    unitShort: u.short,
    modifiers: mods,
    handledKeys,
    droppedKeys,
    conditionFields: collectConditionFields(mods, fieldsList),
  };
}

export function prunePricingConfig(cfg, spec) {
  const drop = new Set(spec?.droppedKeys || []);
  const out = {};
  Object.keys(cfg || {}).forEach(k => { if (!drop.has(k)) out[k] = cfg[k]; });
  return out;
}

/* 정규화된 환경에 요금 스펙을 붙이고, 별칭 중복 키를 정리한 configuration으로 교체 */
export function applyPricing(nenv) {
  if (!nenv) return null;
  const fieldsList = collectFields(nenv);
  const spec = buildPriceSpec(nenv.configuration || {}, nenv.rules || [], nenv.kind, fieldsList);
  return { ...nenv, configuration: prunePricingConfig(nenv.configuration || {}, spec), priceSpec: spec };
}
export function repriceEnv(priced, cfgOverride) {
  if (!priced) return null;
  const cfg = { ...(priced.configuration || {}), ...(cfgOverride || {}) };
  const fieldsList = collectFields(priced);
  const spec = buildPriceSpec(cfg, priced.rules || [], priced.kind, fieldsList);
  return { ...priced, configuration: cfg, priceSpec: spec };
}

/* ── 견적 계산 ── */
function sameValue(a, b) { return String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }
export { sameValue };
function isWeekendTs(ts) { const d = new Date(ts).getDay(); return d === 0 || d === 6; }
function compareCondition(cond, inp, hasVal) {
  if (!hasVal) return false;
  switch (cond.op) {
    case "eq": return sameValue(inp, cond.value);
    case "neq": return !sameValue(inp, cond.value);
    case "in": return toArr(cond.value).some(v => sameValue(inp, v));
    case "gte": return (toNumber(inp) ?? -Infinity) >= (toNumber(cond.value) ?? Infinity);
    case "lte": return (toNumber(inp) ?? Infinity) <= (toNumber(cond.value) ?? -Infinity);
    case "truthy": return inp === true || /^(true|예|yes|1)$/i.test(String(inp));
    case "falsy": return inp === false || inp === "" || /^(false|아니|no|0)$/i.test(String(inp));
    default: return false;
  }
}
function evaluateModifier(m, ctx) {
  const c = m.condition || {};
  const pct = Math.round(m.rate * 100);
  const word = m.kind === "discount" ? "할인" : "할증";
  if (c.type === "weekend") {
    if (!ctx.dates || ctx.dates.length === 0) {
      return { applies: false, note: "날짜를 선택하면 주말 주말 할증이 적용되는지 계산해 드려요.".replace("주말 주말", "주말") };
    }
    const wk = ctx.dates.filter(isWeekendTs).length;
    if (wk > 0) {
      const labels = ctx.dates.filter(isWeekendTs).map(ts => `${new Date(ts).getMonth() + 1}/${new Date(ts).getDate()}`).join(", ");
      return { applies: true, weekendUnits: wk, reason: `주말 ${wk}${ctx.unitShort || "박"}(${labels})` };
    }
    return { applies: false, note: "선택한 날짜는 주말(토·일)이 아니어서 주말 할증이 적용되지 않아요." };
  }
  if (c.type === "peak") return { applies: false, note: `성수기에는 ${pct}% ${word}이 적용돼요.` };
  if (c.type === "conditional") return { applies: false, note: `조건을 만족하면 ${pct}% ${word}이 적용돼요.` };
  if (c.type === "field") {
    const inp = ctx.inputs ? ctx.inputs[c.key] : undefined;
    const hasVal = inp !== undefined && inp !== null && inp !== "";
    if (compareCondition(c, inp, hasVal)) {
      return { applies: true, reason: `${humanizeField(c.key)} ${condValueLabel(c.key, c.value)}` };
    }
    if (!hasVal) return { applies: false, note: `${humanizeField(c.key)}을 ${condValueLabel(c.key, c.value)}로 선택하면 ${pct}% ${word}이 적용돼요.` };
    return { applies: false, note: `${humanizeField(c.key)} ${prettyValue(inp)} 조건에는 ${pct}% ${word}이 적용되지 않아요.` };
  }
  return { applies: false };
}

export function computeQuote(spec, ctx = {}) {
  if (!spec || spec.basePrice == null) return null;
  const units = Math.max(1, Math.round(Number(ctx.units || 1)) || 1);
  const baseAmount = spec.basePrice * units;
  const inputs = ctx.inputs || {};
  const dates = ctx.dates || null;
  const unitShort = spec.unitShort || "박";
  const steps = [], notes = [];
  let subtotal = baseAmount;
  (spec.modifiers || []).forEach(m => {
    const ev = evaluateModifier(m, { units, dates, inputs, unitShort });
    if (ev.applies) {
      let amount;
      if (m.category === "weekend" && ev.weekendUnits != null) {
        amount = Math.round(spec.basePrice * ev.weekendUnits * m.rate);
      } else {
        amount = Math.round(subtotal * m.rate);
      }
      if (amount === 0) return;
      if (m.kind === "discount") subtotal -= amount; else subtotal += amount;
      steps.push({
        kind: m.kind, category: m.category, label: modifierShort(m), ratePct: Math.round(m.rate * 100),
        reason: ev.reason || "", amount, signed: m.kind === "discount" ? -amount : amount, subtotal,
      });
    } else if (ev.note) {
      notes.push({ label: modifierShort(m), text: ev.note });
    }
  });
  return {
    base: { perUnit: spec.basePrice, units, unitLabel: spec.unitLabel || "1박", unitShort, amount: baseAmount },
    steps, finalAmount: subtotal, notes,
    hasModifiers: (spec.modifiers || []).length > 0,
  };
}

export function breakdownText(q) {
  if (!q) return "";
  const parts = [`기본 ${formatWon(q.base.amount)}`];
  (q.steps || []).forEach(s => parts.push(`${s.label} ${s.kind === "discount" ? "−" : "+"}${formatWon(s.amount)}`));
  return parts.join(" · ");
}

export function priceSpecSummary(spec) {
  if (!spec || spec.basePrice == null) return "";
  const parts = [`${spec.unitLabel} ${formatWon(spec.basePrice)}`];
  (spec.modifiers || []).forEach(m => parts.push(modifierShort(m)));
  return parts.join(" · ");
}

/* 사용자 화면 안내 문구(취소 정책 + 적용 가능한 요금 규칙) */
export function ruleNoteLines(cfg, spec) {
  const notes = [];
  Object.entries(cfg || {}).forEach(([k, v]) => {
    const n = normKey(k);
    if (!/cancel|취소/.test(n)) return;
    const num = toNumber(v);
    if (num == null) return;
    notes.push(`취소는 예약 ${num}${/hour|시간/.test(n) ? "시간" : "일"} 전까지 가능합니다.`);
  });
  (spec?.modifiers || []).forEach(m => {
    const pct = Math.round(m.rate * 100);
    const word = m.kind === "discount" ? "할인" : "할증";
    const c = m.condition || {};
    if (m.category === "weekend") notes.push(`주말(토·일) 숙박은 ${pct}% ${word}됩니다.`);
    else if (m.category === "peak") notes.push(`성수기에는 ${pct}% ${word}됩니다.`);
    else if (c.type === "field") notes.push(`${humanizeField(c.key)}이 ${condValueLabel(c.key, c.value)}이면 ${pct}% ${word}됩니다.`);
    else if (m.kind === "discount") notes.push(`조건에 따라 ${pct}% 할인이 적용됩니다.`);
  });
  return [...new Set(notes)];
}

/* 관리자 설정 탭: 키 → 한국어 라벨 / 값 설명 */
export function configLabel(key) {
  const n = normKey(key);
  if (EXACT[n]) return EXACT[n];
  if (/cancel|취소/.test(n)) return /hour|시간/.test(n) ? "취소 마감(시간 전)" : "취소 마감(일 전)";
  if (/weekend|주말/.test(n)) return /discount|할인/.test(n) ? "주말 할인율" : "주말 할증률";
  if (/peak|성수기/.test(n)) return /discount|할인/.test(n) ? "성수기 할인율" : "성수기 할증률";
  if (/vip/.test(n)) return "VIP 할인율";
  if (/discount|할인/.test(n)) return "할인율";
  if (/slot/.test(n) && /min|분|len|dur/.test(n)) return "예약 간격(분)";
  if (/safety.*stock|안전재고/.test(n)) return "안전 재고";
  if (/open|영업.*시작/.test(n) && /hour|time|시간/.test(n)) return "영업 시작 시간";
  if (/close|영업.*종료|마감/.test(n) && /hour|time|시간/.test(n)) return "영업 종료 시간";
  if (isBasePriceKey(key)) return "기본 요금";
  const h = humanizeField(key);
  return h && h !== "입력 정보" ? h : "";
}
export function configValueHint(key, value, spec) {
  const v = toNumber(value);
  const n = normKey(key);
  if (spec && key === spec.baseKey && v != null) return `${spec.unitLabel} 기준 ${formatWon(v)}`;
  const mod = (spec?.modifiers || []).find(m => m.sourceKey === key);
  if (mod) return `${Math.round(mod.rate * 100)}% ${mod.kind === "surcharge" ? "할증" : "할인"}`;
  if (/cancel|취소/.test(n) && v != null) return /hour|시간/.test(n) ? `예약 ${v}시간 전까지 취소 가능` : `예약 ${v}일 전까지 취소 가능`;
  if (/slot/.test(n) && /min|분|len|dur/.test(n) && v != null) return `${v}분 단위로 예약`;
  if (/safety.*stock|안전재고/.test(n) && v != null) return `안전 재고 ${v}개`;
  return "";
}

/* 예약 1건에 담긴 입력값을 사람이 읽는 줄로 (관리자·내 예약 화면용) */
const BOOKING_SKIP = /^(dateTs|checkInTs|checkOutTs|checkIn|checkOut|date|time|slotKey|resId|target|qty|inputs|quote|rangeFrom|rangeTo|fromTs|toTs|nights|facility)$/;
export function bookingInputLines(b) {
  const src = { ...(b?.detail || {}), ...(b?.inputs || {}) };
  const lines = [];
  Object.entries(src).forEach(([k, v]) => {
    if (BOOKING_SKIP.test(k) || v === "" || v == null) return;
    const label = humanizeField(k);
    if (!label) return;
    lines.push(`${label}: ${prettyValue(v)}`);
  });
  return [...new Set(lines)];
}

/* ══════════════════════════════════════════════
   DSL(정규화본)을 사람의 말로 요약 — AI 없이 템플릿 조합.
   일반 UI에는 개발자 식별자·영문 단계명이 절대 나오지 않는다.
   ══════════════════════════════════════════════ */
export function envToText(nenv) {
  if (!nenv) return "";
  const L = [];
  const name = nenv.meta?.name;
  if (name) L.push(`${prettyName(name)}.`);
  (nenv.resources || []).forEach(r => {
    const rlabel = prettyLabel(r.label || r.id, "예약 대상");
    const dimTxt = r.unit === "slot" ? "시간 단위 예약" : r.unit === "range" ? "기간(체크인~체크아웃) 예약" : r.unit === "day" ? "하루 단위 예약" : r.alloc === "quantity" ? "수량 관리" : "예약";
    const insts = r.instances || [];
    if (r.patternInfo && insts.length > 8) L.push(`${rlabel}(${dimTxt}): ${insts.length}개 (${r.patternInfo.text}).`);
    else if (insts.length > 8) L.push(`${rlabel}(${dimTxt}): 총 ${insts.length}개.`);
    else if (insts.length) L.push(`${rlabel}(${dimTxt}): ${insts.map(i => prettyLabel(i.label, "대상")).join(", ")}.`);
    else if (r.capacity != null) L.push(`${rlabel}(${dimTxt}), 재고 ${r.capacity}개.`);
    else L.push(`${rlabel}(${dimTxt}).`);
  });

  const AUTO = /^(id|state|status|age|duration|scheduled|created|total_price|.*_ts)$/i;
  const inputEnt = (nenv.resources || []).length === 0
    ? ((nenv.entities || [])[0] || (nenv.relationships || [])[0])
    : (nenv.entities || [])[0];
  if (inputEnt && (inputEnt.fields || []).length) {
    const fs = [];
    inputEnt.fields.forEach(f => {
      const key = f.key || f.name || f.id || "";
      if (AUTO.test(key) || RAW_TYPES.has(String(key).toLowerCase())) return;
      const label = fieldLabel(f);
      if (label && !RAW_TYPES.has(label.toLowerCase()) && !fs.includes(label)) fs.push(label);
    });
    if (fs.length) L.push(`${(nenv.resources || []).length === 0 ? "신청" : "예약"} 시 받는 정보: ${fs.join(", ")}.`);
  }

  const wf = (nenv.workflows || [])[0];
  if (wf && (wf.steps || []).length) L.push(`진행 순서: ${wf.steps.map(s => prettyStep(typeof s === "string" ? s : s.name)).join(" → ")}.`);
  else {
    const m = (nenv.relationships || []).find(r => r.states)?.states
      || (nenv.resources || []).find(r => r.states)?.states
      || (nenv.entities || []).find(e => e.states)?.states;
    if (m && m.list?.length > 1) L.push(`상태 흐름: ${m.list.map(prettyState).join(" → ")}.`);
  }

  const ruleTxt = [];
  (nenv.rules || []).forEach(rl => {
    const txt = describeRule(rl);
    if (txt) ruleTxt.push(txt);
  });
  if (ruleTxt.length) L.push(`규칙: ${ruleTxt.join("; ")}.`);

  const cfg = nenv.configuration || {};
  const spec = nenv.priceSpec || buildPriceSpec(cfg, nenv.rules || [], nenv.kind, collectFields(nenv));
  const cfgTxt = [];
  const seen = new Set();
  const add = x => { if (x && !seen.has(x)) { seen.add(x); cfgTxt.push(x); } };
  const handled = new Set([...(spec.handledKeys || []), ...(spec.droppedKeys || [])]);
  if (spec.basePrice != null) add(`기본 요금 ${spec.unitLabel} ${formatWon(spec.basePrice)}`);
  (spec.modifiers || []).forEach(m => add(modifierShort(m)));

  Object.entries(cfg).forEach(([k, v]) => {
    if (handled.has(k)) return;
    const s = k.toLowerCase();
    const n = normKey(k);
    if (/^sample_|_sample|예시|example/.test(s)) return;
    if (Array.isArray(v)) return;
    if (typeof v === "object" && v) {
      if (/operating|운영|영업|hours/.test(s)) add("운영시간 설정 있음");
      return;
    }
    if (/new_patient_slot|초진.*분/.test(s)) add(`초진 ${prettyValue(v)}분`);
    else if (/returning_patient_slot|재진.*분/.test(s)) add(`재진 ${prettyValue(v)}분`);
    else if (/slot.*min|slotlen|slotlen|slot_unit|slotduration|slotinterval/.test(n)) add(`${prettyValue(v)}분 단위로 예약`);
    else if (/cancel.*day|취소.*일|deadlin.*day/.test(n)) add(`예약 ${prettyValue(v)}일 전까지 취소 가능`);
    else if (/cancel.*hour|취소.*시간|deadlin.*hour/.test(n)) add(`예약 ${prettyValue(v)}시간 전까지 취소 가능`);
    else if (/safety.*stock|안전재고/.test(n)) add(`안전 재고 ${prettyValue(v)}개`);
    else if (/(open|opening).*(hour|time|시간)|영업.*시작/.test(n)) add(`운영 시작 ${prettyValue(v)}`);
    else if (/(close|closing|end).*(hour|time|시간)|영업.*종료|마감/.test(n)) add(`운영 종료 ${prettyValue(v)}`);
  });
  if (cfgTxt.length) L.push(cfgTxt.join(", ") + ".");
  return L.join("\n");
}

/* ══════════════════════════════════════════════
   상태 직렬화 — 공유 링크(#state=)용 URL-safe base64 (UTF-8)
   ══════════════════════════════════════════════ */
export function encodeState(obj) {
  const json = JSON.stringify(obj);
  if (typeof Buffer !== "undefined" && typeof btoa !== "function") {
    return Buffer.from(json, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeState(str) {
  try {
    let b = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
    while (b.length % 4) b += "=";
    let json;
    if (typeof atob === "function") {
      const bin = atob(b);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      json = new TextDecoder().decode(bytes);
    } else if (typeof Buffer !== "undefined") {
      json = Buffer.from(b, "base64").toString("utf8");
    } else return null;
    return JSON.parse(json);
  } catch (_) {
    return null;
  }
}

/* 파티클 등 호출부 편의 */
export function objectParticle(word) {
  const s = String(word || "");
  const ch = s[s.length - 1];
  if (!ch) return "를";
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return ((code - 0xac00) % 28) > 0 ? "을" : "를";
  return "를";
}
