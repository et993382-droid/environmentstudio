import test from "node:test";
import assert from "node:assert/strict";
import { parseYaml, stringifyYaml } from "./yaml_lite.js";
import { normalizeEnv, applyPricing, repriceEnv, computeQuote } from "./env_engine.js";
import { parseRuleCommand, planRuleChange, RULE_EXAMPLES } from "./rule_nlp.js";

const NOW = new Date(2026, 11, 19, 12, 0, 0).getTime(); // 2026-12-19

const HOTEL_YAML = `environment:
  meta: { name: 호텔 객실 예약 시스템, domain: hotel }
  entities:
    - id: customer
      fields: [name, grade]
  relationships:
    - id: booking
      participants: [customer, room]
      fields: [guestName, checkInDate, checkOutDate]
      states:
        list: [확정, 사용 중, 체크아웃, 취소]
        transitions: []
  resources:
    - id: room
      label: 객실
      occupancy:
        temporal: { unit: range }
        allocation: { type: exclusive, capacity: 1 }
      pattern: { floors: 30, roomsPerFloor: 10 }
  workflows:
    - id: reservation_flow
      steps: [예약, 체크인, 체크아웃, 객실 청소]
  rules:
    - id: weekend_surcharge
      type: calculation
      when:
        - key: isWeekend
          op: eq
          value: true
      then:
        op: multiply
        target: basePrice
        value: 1.2
    - id: vip_discount
      type: calculation
      when:
        - key: grade
          op: eq
          value: VIP
      then:
        op: multiply
        target: basePrice
        value: 0.9
  configuration: { pricePerNight: 120000, weekendRate: 1.2, vipDiscount: 0.9, cancelDeadlineDays: 1 }`;

function effOf(plan) {
  const model = parseYaml(plan.next.yaml);
  return repriceEnv(applyPricing(normalizeEnv(model.environment)), plan.next.cfgOverride || {});
}

test("YAML 직렬화 왕복: 호텔 설계를 다시 읽어도 같은 구조", () => {
  const m1 = parseYaml(HOTEL_YAML);
  const out = stringifyYaml(m1);
  const m2 = parseYaml(out);
  assert.deepEqual(m2, m1);
  assert.match(out, /environment:/);
});

test("자연어 규칙 파서: 핵심 한국어 패턴 6종 + 확장 패턴", () => {
  assert.deepEqual(
    { ...parseRuleCommand("주말 할증 20%로") },
    { ok: true, intent: "setWeekend", kind: "surcharge", pct: 20, factor: 1.2 }
  );
  assert.equal(parseRuleCommand("주말 할증 빼줘").intent, "removeWeekend");
  const base = parseRuleCommand("기본 요금 15만원");
  assert.equal(base.intent, "setBasePrice");
  assert.equal(base.amount, 150000);
  const vip = parseRuleCommand("VIP 할인 15%");
  assert.equal(vip.intent, "setVip");
  assert.equal(vip.pct, 15);
  assert.ok(Math.abs(vip.factor - 0.85) < 1e-9);
  const wd = parseRuleCommand("매주 화요일 휴무");
  assert.equal(wd.intent, "blockWeekday");
  assert.equal(wd.weekday, 2);
  const dt = parseRuleCommand("2026-12-25 막아줘", { now: NOW });
  assert.equal(dt.intent, "blockDate");
  assert.equal(dt.date, "2026-12-25");
  // 확장
  assert.equal(parseRuleCommand("기본 요금을 150,000원으로").amount, 150000);
  assert.equal(parseRuleCommand("성수기 할증 30%").intent, "setPeak");
  assert.equal(parseRuleCommand("취소 3일 전까지").intent, "setCancelDeadline");
  assert.equal(parseRuleCommand("예약 간격 30분").intent, "setSlotMinutes");
  assert.equal(parseRuleCommand("12월 25일 휴무", { now: NOW }).date, "2026-12-25");
  assert.equal(parseRuleCommand("화요일 쉬어", { now: NOW }).weekday, 2);
  assert.equal(parseRuleCommand("그냥 아무 말").ok, false);
  // 예시 칩은 모두 파싱된다
  for (const ex of RULE_EXAMPLES) {
    assert.equal(parseRuleCommand(ex, { now: NOW }).ok, true, ex);
  }
});

test("Diff 계획: 주말 할증 20%로 / 25% / 빼줘 — 적용 전 상태는 그대로", () => {
  const state = { yaml: HOTEL_YAML, cfgOverride: {}, blockedSlots: [] };
  const plan25 = planRuleChange(state, "주말 할증 25%로", { now: NOW });
  assert.equal(plan25.ok, true);
  assert.equal(plan25.changes.length, 1);
  assert.equal(plan25.changes[0].before, "주말 20% 할증");
  assert.equal(plan25.changes[0].after, "주말 25% 할증");
  // 원본은 건드리지 않는다
  assert.equal(state.yaml, HOTEL_YAML);
  assert.deepEqual(state.cfgOverride, {});
  // 다음 상태에 반영하면 견적이 25% 할증으로 바뀐다
  const eff = effOf(plan25);
  const weekend = eff.priceSpec.modifiers.find((m) => m.category === "weekend");
  assert.equal(Math.round(weekend.rate * 100), 25);
  const q = computeQuote(eff.priceSpec, { units: 1, dates: [new Date(2026, 11, 26).getTime()], inputs: {} });
  assert.equal(q.finalAmount, 150000); // 120,000 × 1.25

  // 이미 같은 값이면 바꿀 내용 없음
  const same = planRuleChange(state, "주말 할증 20%로", { now: NOW });
  assert.equal(same.ok, false);
  assert.match(same.message, /이미/);

  // 빼줘 → 주말 할증 규칙·설정 모두 제거
  const removed = planRuleChange(state, "주말 할증 빼줘", { now: NOW });
  assert.equal(removed.ok, true);
  assert.equal(removed.changes[0].after, "없음");
  const effR = effOf(removed);
  assert.equal(effR.priceSpec.modifiers.some((m) => m.category === "weekend"), false);
  const qR = computeQuote(effR.priceSpec, { units: 1, dates: [new Date(2026, 11, 26).getTime()], inputs: {} });
  assert.equal(qR.finalAmount, 120000);
  // 한 번 더 빼면 지울 것이 없다
  const again = planRuleChange(removed.next, "주말 할증 빼줘", { now: NOW });
  assert.equal(again.ok, false);
});

test("Diff 계획: 기본 요금 15만원, VIP 할인 15%", () => {
  const base = planRuleChange({ yaml: HOTEL_YAML, cfgOverride: {} }, "기본 요금 15만원", { now: NOW });
  assert.equal(base.ok, true);
  assert.equal(base.changes[0].label, "기본 요금");
  assert.equal(base.changes[0].before, "1박 120,000원");
  assert.equal(base.changes[0].after, "1박 150,000원");
  const effB = effOf(base);
  assert.equal(effB.priceSpec.basePrice, 150000);
  assert.equal(Math.round(effB.priceSpec.modifiers.find((m) => m.category === "weekend").rate * 100), 20);

  const vip = planRuleChange({ yaml: HOTEL_YAML, cfgOverride: {} }, "VIP 할인 15%", { now: NOW });
  assert.equal(vip.ok, true);
  assert.equal(vip.changes[0].before, "VIP 10% 할인");
  assert.equal(vip.changes[0].after, "VIP 15% 할인");
  const effV = effOf(vip);
  const m = effV.priceSpec.modifiers.find((x) => x.category === "vip");
  assert.equal(Math.round(m.rate * 100), 15);
  const qV = computeQuote(effV.priceSpec, { units: 1, dates: [new Date(2026, 11, 22).getTime()], inputs: { grade: "VIP" } });
  assert.equal(qV.finalAmount, 102000); // 120,000 × 0.85

  // 관리자 설정(cfgOverride)으로 바뀐 값이 있어도 Diff 의 '변경 전'은 실제 적용값을 보여준다
  const withOverride = planRuleChange({ yaml: HOTEL_YAML, cfgOverride: { pricePerNight: 130000 } }, "기본 요금 15만원", { now: NOW });
  assert.equal(withOverride.changes[0].before, "1박 130,000원");
  assert.equal(withOverride.next.cfgOverride.pricePerNight, 150000);
  assert.equal(effOf(withOverride).priceSpec.basePrice, 150000);
});

test("Diff 계획: 매주 화요일 휴무 / 2026-12-25 막아줘 — blockedSlots 추가·해제", () => {
  const state = { yaml: HOTEL_YAML, cfgOverride: {}, blockedSlots: [] };
  const wd = planRuleChange(state, "매주 화요일 휴무", { now: NOW });
  assert.equal(wd.ok, true);
  assert.equal(wd.changes[0].label, "정기 휴무");
  assert.equal(wd.changes[0].after, "매주 화요일 · 종일");
  assert.equal(wd.next.blockedSlots.length, 1);
  assert.equal(wd.next.blockedSlots[0].weekday, 2);
  assert.equal(state.blockedSlots.length, 0); // 원본 유지
  // 중복 추가 거절
  const dupWd = planRuleChange(wd.next, "매주 화요일 휴무", { now: NOW });
  assert.equal(dupWd.ok, false);
  assert.match(dupWd.message, /이미 매주 화요일/);
  // 해제
  const unWd = planRuleChange(wd.next, "매주 화요일 휴무 해제", { now: NOW });
  assert.equal(unWd.ok, true);
  assert.equal(unWd.next.blockedSlots.length, 0);

  const dt = planRuleChange(state, "2026-12-25 막아줘", { now: NOW });
  assert.equal(dt.ok, true);
  assert.equal(dt.changes[0].label, "날짜 차단");
  assert.match(dt.changes[0].after, /2026-12-25 \(금\)/);
  assert.equal(dt.next.blockedSlots[0].date, "2026-12-25");
  assert.equal(dt.next.blockedSlots[0].allDay, true);
  const dupDt = planRuleChange(dt.next, "2026-12-25 막아줘", { now: NOW });
  assert.equal(dupDt.ok, false);
  // 연달아 적용하면 두 개가 함께 남는다
  const both = planRuleChange(dt.next, "매주 화요일 휴무", { now: NOW });
  assert.equal(both.next.blockedSlots.length, 2);
  const undo = planRuleChange(both.next, "2026-12-25 풀어줘", { now: NOW });
  assert.equal(undo.ok, true);
  assert.equal(undo.next.blockedSlots.length, 1);
  assert.equal(undo.next.blockedSlots[0].weekday, 2);
});

test("Diff 계획: 알아듣지 못한 문장·빈 입력은 상태를 바꾸지 않는다", () => {
  const state = { yaml: HOTEL_YAML, cfgOverride: {}, blockedSlots: [] };
  const bad = planRuleChange(state, "오늘 날씨 어때", { now: NOW });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /알아보지 못했어요/);
  const empty = planRuleChange(state, "   ", { now: NOW });
  assert.equal(empty.ok, false);
  const noYaml = planRuleChange({ yaml: "", cfgOverride: {} }, "주말 할증 20%로", { now: NOW });
  assert.equal(noYaml.ok, false);
});
