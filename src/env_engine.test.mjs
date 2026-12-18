import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeEnv, applyPricing, buildPriceSpec, computeQuote, prunePricingConfig,
  envToText, humanizeField, fieldLabel, prettyStep, prettyState, prettyValue,
  describeRule, expandPattern, encodeState, decodeState, configLabel, configValueHint,
  modifierShort, breakdownText, ruleNoteLines, bookingInputLines, objectParticle,
} from "./env_engine.js";

const SAT_TS = new Date(2026, 11, 19, 12, 0, 0).getTime(); // 2026-12-19 토요일
const MON_TS = new Date(2026, 11, 21, 12, 0, 0).getTime(); // 2026-12-21 월요일

const hotelEnv = {
  meta: { name: "호텔 객실 예약 시스템", domain: "hotel" },
  entities: [
    { id: "customer", fields: ["name", "grade"] },
    { id: "reservation", fields: ["checkInDate", "checkOutDate"] },
  ],
  relationships: [
    { id: "booking", participants: ["customer", "room"], fields: ["guestName"],
      states: { list: ["Confirmed", "CheckedIn", "CheckedOut"], transitions: [] } },
  ],
  resources: [
    {
      id: "room", label: "객실",
      occupancy: { temporal: { unit: "range" }, allocation: { type: "exclusive", capacity: 1 } },
      // count를 40으로 잘못 적어도 floors×roomsPerFloor(30×10=300)가 기준이어야 한다.
      pattern: { floors: 30, roomsPerFloor: 10, count: 40 },
      states: { list: ["Clean", "Occupied"], transitions: [] },
    },
  ],
  workflows: [{ id: "reservation_flow", steps: [{ name: "Check-in" }, { name: "Check-out" }, { name: "Cleaning" }] }],
  rules: [
    { id: "weekend_surcharge", type: "calculation", when: [{ key: "isWeekend", op: "eq", value: true }], then: { op: "multiply", target: "basePrice", value: 1.2 } },
    { id: "vip_discount", type: "calculation", when: [{ key: "grade", op: "eq", value: "VIP" }], then: { op: "multiply", target: "basePrice", value: 0.9 } },
  ],
  configuration: {
    basePrice: 150000,          // 잘못 섞여 들어온 별칭 값(화면에 15만원이 새면 안 됨)
    pricePerNight: 120000,      // 실제 1박 요금(우선순위)
    weekendRate: 1.2,
    vipDiscount: 0.9,
    cancelDeadlineDays: 1,
    operatingHours: { open: "15:00", close: "11:00" },
  },
};

const hospitalEnv = {
  meta: { name: "이비인후과 예약 시스템" },
  entities: [
    {
      id: "patient",
      fields: [
        { field: "patient_name", type: "string" },
        { name: "visitType", type: "string" },
        { type: "string" },
        "string",
      ],
    },
  ],
  resources: [
    { id: "doctor", label: "의사", occupancy: { temporal: { unit: "slot" }, allocation: { type: "exclusive" } }, instances: ["김민서", "이준호"] },
  ],
  workflows: [{ id: "visit_flow", steps: [{ name: "Intake" }, { name: "Schedule" }, { name: "Consultation" }, { name: "Complete" }] }],
  rules: [
    { id: "new_duration", type: "calculation", when: [{ key: "isFirstVisit", op: "eq", value: true }], then: { op: "set", target: "duration", value: 60 } },
    { id: "returning_duration", type: "calculation", when: [{ key: "isFirstVisit", op: "eq", value: false }], then: { op: "set", target: "duration", value: 30 } },
  ],
  configuration: { slotMinutes: 30, cancelNoticeHours: 24, newPatientSlot: 60 },
};

test("호텔 패턴: 30층 × 층당 10개 → 300개 전부 생성", () => {
  const nenv = normalizeEnv(hotelEnv);
  const r = nenv.resources[0];
  assert.equal(r.instances.length, 300);
  assert.equal(r.instances[0].label, "객실 1층 1호");
  assert.equal(r.instances[0].floor, 1);
  assert.equal(r.instances[299].label, "객실 30층 10호");
  assert.equal(r.instances[299].floor, 30);
  assert.equal(r.patternInfo.total, 300);
  assert.equal(r.patternInfo.text, "30층 × 층당 10개");
});

test("expandPattern: count만 있는 패턴도 개수대로", () => {
  const ex = expandPattern({ id: "locker", label: "사물함", pattern: { count: 12 } });
  assert.equal(ex.instances.length, 12);
  assert.equal(ex.instances[11].label, "사물함 12");
  assert.equal(ex.patternInfo.text, "12개");
});

test("개발자 표기 → 한국어 라벨 매핑", () => {
  assert.equal(humanizeField("isfirstvisit"), "초진 여부");
  assert.equal(humanizeField("isFirstVisit"), "초진 여부");
  assert.equal(humanizeField("hoursuntilappointment"), "예약까지 남은 시간");
  assert.equal(humanizeField("hoursUntilAppointment"), "예약까지 남은 시간");
  assert.equal(humanizeField("grade"), "회원 등급");
  assert.equal(humanizeField("basePrice"), "기본 요금");
  assert.equal(humanizeField("string"), "");
  assert.equal(humanizeField("field"), "");
  assert.equal(fieldLabel({ field: "patient_name", type: "string" }), "환자 이름");
  assert.equal(fieldLabel("visitType"), "초진/재진");
  assert.equal(prettyStep("Intake"), "접수");
  assert.equal(prettyStep("Schedule"), "예약");
  assert.equal(prettyStep("Consultation"), "진료");
  assert.equal(prettyStep("Complete"), "완료");
  assert.equal(prettyStep("Check-in"), "체크인");
  assert.equal(prettyStep("Cleaning"), "객실 청소");
  assert.equal(prettyState("Confirmed"), "확정");
  assert.equal(prettyValue(true), "예");
  assert.equal(prettyValue(false), "아니요");
  assert.equal(objectParticle("초진 여부"), "를");
  assert.equal(objectParticle("예약 시간"), "을");
});

test("요금 스펙: 별칭 키 정리 + 단일 기준(pricePerNight 120,000원)", () => {
  const nenv = applyPricing(normalizeEnv(hotelEnv));
  const spec = nenv.priceSpec;
  assert.equal(spec.baseKey, "pricePerNight");
  assert.equal(spec.basePrice, 120000);
  assert.ok(spec.droppedKeys.includes("basePrice"));
  assert.equal("basePrice" in nenv.configuration, false);   // 정리된 설정에는 별칭이 없음
  assert.equal(nenv.configuration.pricePerNight, 120000);
  assert.equal(spec.modifiers.length, 2);                    // configuration+rule 중복은 하나로
  assert.deepEqual(spec.modifiers.map(m => m.category).sort(), ["vip", "weekend"]);
  assert.equal(modifierShort(spec.modifiers.find(m => m.category === "weekend")), "주말 20% 할증");
  assert.equal(modifierShort(spec.modifiers.find(m => m.category === "vip")), "VIP 10% 할인");
  // 조건 필드(회원 등급)가 사용자 입력으로 노출된다
  assert.equal(spec.conditionFields.length, 1);
  assert.equal(spec.conditionFields[0].key, "grade");
  assert.equal(spec.conditionFields[0].label, "회원 등급");
  assert.ok(spec.conditionFields[0].values.some(v => v.value === "VIP"));
  assert.ok(spec.conditionFields[0].values.some(v => v.value === "일반"));
});

test("견적: 주말 할증 + VIP 할인 순차 계산", () => {
  const nenv = applyPricing(normalizeEnv(hotelEnv));
  const spec = nenv.priceSpec;
  // 토요일 1박 + VIP
  const q = computeQuote(spec, { units: 1, dates: [SAT_TS], inputs: { grade: "VIP" } });
  assert.equal(q.base.amount, 120000);
  assert.equal(q.steps.length, 2);
  assert.equal(q.steps[0].label, "주말 20% 할증");
  assert.equal(q.steps[0].amount, 24000);
  assert.equal(q.steps[0].subtotal, 144000);
  assert.equal(q.steps[1].label, "VIP 10% 할인");
  assert.equal(q.steps[1].amount, 14400);
  assert.equal(q.finalAmount, 129600);
  assert.equal(breakdownText(q), "기본 120,000원 · 주말 20% 할증 +24,000원 · VIP 10% 할인 −14,400원");
  // 평일 1박 + 일반 → 할인/할증 없음
  const q2 = computeQuote(spec, { units: 1, dates: [MON_TS], inputs: { grade: "일반" } });
  assert.equal(q2.steps.length, 0);
  assert.equal(q2.finalAmount, 120000);
  assert.ok(q2.notes.some(n => /주말/.test(n.text)));
  // 날짜 미선택 → 기본 금액 안내 + 조건 안내
  const q3 = computeQuote(spec, { units: 1, dates: null, inputs: {} });
  assert.equal(q3.finalAmount, 120000);
  assert.equal(q3.steps.length, 0);
  assert.ok(q3.notes.some(n => /회원 등급/.test(n.text)));
  // 2박(금·토) 중 주말 1박만 할증
  const q4 = computeQuote(spec, { units: 2, dates: [new Date(2026, 11, 18, 12).getTime(), SAT_TS], inputs: {} });
  assert.equal(q4.base.amount, 240000);
  assert.equal(q4.steps[0].amount, 24000);
  assert.equal(q4.finalAmount, 264000);
});

test("요약(말로): 호텔 — 300개·기본 요금·할인/할증이 한 기준으로, 개발자 표기 없음", () => {
  const nenv = applyPricing(normalizeEnv(hotelEnv));
  const txt = envToText(nenv);
  assert.match(txt, /객실\(기간\(체크인~체크아웃\) 예약\): 300개 \(30층 × 층당 10개\)\./);
  assert.match(txt, /기본 요금 1박 120,000원/);
  assert.match(txt, /주말 20% 할증/);
  assert.match(txt, /VIP 10% 할인/);
  assert.match(txt, /예약 1일 전까지 취소 가능/);
  assert.match(txt, /진행 순서: 체크인 → 체크아웃 → 객실 청소\./);
  assert.match(txt, /예약 시 받는 정보: 이름, 회원 등급\./);
  for (const bad of ["basePrice", "pricePerNight", "grade", "weekendRate", "vipDiscount", "Check-in", "Cleaning", "150,000", "string", "field"]) {
    assert.equal(txt.includes(bad), false, `요약에 '${bad}'가 노출됨:\n${txt}`);
  }
});

test("요약(말로): 병원 — 원시 타입·영문 단계명·식별자 제거", () => {
  const nenv = applyPricing(normalizeEnv(hospitalEnv));
  const txt = envToText(nenv);
  assert.match(txt, /진행 순서: 접수 → 예약 → 진료 → 완료\./);
  assert.match(txt, /규칙: 초진이면 이용 시간 60분; 재진이면 이용 시간 30분\./);
  assert.match(txt, /예약 시 받는 정보: 환자 이름, 초진\/재진\./);
  assert.match(txt, /30분 단위로 예약/);
  assert.match(txt, /예약 24시간 전까지 취소 가능/);
  for (const bad of ["Intake", "Schedule", "Consultation", "Complete", "isfirstvisit", "isFirstVisit", "string", "field", "patient_name", "visitType", "duration", "slotMinutes"]) {
    assert.equal(txt.includes(bad), false, `요약에 '${bad}'가 노출됨:\n${txt}`);
  }
});

test("규칙 문장: 불리언·화폐 값도 사람 말로", () => {
  const txt = describeRule({ type: "calculation", when: [{ key: "isWeekend", op: "eq", value: true }], then: { op: "multiply", target: "basePrice", value: 1.2 } });
  assert.equal(txt, "주말이면 기본 요금 20% 할증");
  const t2 = describeRule({ type: "calculation", when: [{ key: "grade", op: "eq", value: "VIP" }], then: { op: "multiply", target: "basePrice", value: 0.9 } });
  assert.equal(t2, "회원 등급이 VIP이면 기본 요금 10% 할인");
});

test("관리자 설정 라벨·힌트도 한국어", () => {
  const nenv = applyPricing(normalizeEnv(hotelEnv));
  const spec = nenv.priceSpec;
  assert.equal(configLabel("pricePerNight"), "1박 요금");
  assert.equal(configLabel("weekendRate"), "주말 할증률");
  assert.equal(configLabel("vipDiscount"), "VIP 할인율");
  assert.equal(configLabel("cancelDeadlineDays"), "취소 마감(일 전)");
  assert.equal(configValueHint("pricePerNight", 120000, spec), "1박 기준 120,000원");
  assert.equal(configValueHint("weekendRate", 1.2, spec), "20% 할증");
  assert.equal(configValueHint("vipDiscount", 0.9, spec), "10% 할인");
  assert.equal(configValueHint("cancelDeadlineDays", 1, spec), "예약 1일 전까지 취소 가능");
  assert.deepEqual(ruleNoteLines(nenv.configuration, spec).filter(x => /취소/.test(x)), ["취소는 예약 1일 전까지 가능합니다."]);
});

test("관리자 수정값 반영: 주말 할증률을 30%로 바꾸면 견적도 30%", () => {
  const priced = applyPricing(normalizeEnv(hotelEnv));
  const cfg = { ...priced.configuration, weekendRate: 1.3 };
  const spec = buildPriceSpec(cfg, priced.rules, priced.kind, []);
  const q = computeQuote(spec, { units: 1, dates: [SAT_TS], inputs: {} });
  assert.equal(q.steps[0].amount, 36000);
  assert.equal(q.finalAmount, 156000);
  // prunePricingConfig는 별칭만 지운다
  const pruned = prunePricingConfig(hotelEnv.configuration, priced.priceSpec);
  assert.equal("basePrice" in pruned, false);
  assert.equal(pruned.weekendRate, 1.2);
});

test("예약 입력값 줄: 영문 키가 한국어 라벨로", () => {
  const lines = bookingInputLines({ detail: { target: "객실 1층 1호", inputs: { grade: "VIP" } }, inputs: { grade: "VIP", isFirstVisit: true } });
  assert.deepEqual(lines, ["회원 등급: VIP", "초진 여부: 예"]);
});

test("공유 상태 인코딩/디코딩 왕복", () => {
  const st = { v: 2, text: "호텔 예약 & 요금", yaml: "environment:\n  meta: { name: '호텔' }\n", bookings: [{ id: "R1001", target: "객실 1층 1호", quote: { finalAmount: 129600 } }], pick: { target: "객실 1층 1호", inputs: { grade: "VIP" } } };
  const enc = encodeState(st);
  assert.match(enc, /^[A-Za-z0-9_-]+$/);       // URL-safe
  assert.deepEqual(decodeState(enc), st);
  assert.equal(decodeState("!!!not-base64!!!"), null);
});
