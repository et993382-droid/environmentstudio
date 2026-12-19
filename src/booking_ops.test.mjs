import test from "node:test";
import assert from "node:assert/strict";
import { LocalStoreRepository, StoreError, patchNeedsPin } from "./store_repository.js";
import {
  parseDateToken, parseSlotKey, buildBlockedSlot, blockedSlotOnDate, blockedSlotLabel,
  patchNeedsPin as sharedPatchNeedsPin, normalizeStatus, isCancelledStatus,
} from "../aws/booking_ops.mjs";

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}
const NOW = new Date(2026, 11, 19, 12, 0, 0).getTime(); // 2026-12-19 (토)
const HOTEL_STATE = { text: "호텔", yaml: "environment:\n  meta: { name: 호텔 }", cfgOverride: {} };

async function makeStore() {
  const repo = new LocalStoreRepository(memStorage());
  await repo.createStore({ code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE, address: "서울 강남구 테헤란로 1" });
  return repo;
}

test("예약 규칙: 날짜/슬롯 파싱과 차단 슬롯 라벨", () => {
  const d = parseDateToken("12월 25일", NOW);
  assert.equal(d.iso, "2026-12-25");
  assert.equal(d.weekday, 5); // 금요일
  assert.equal(parseDateToken("12/22", NOW).weekday, 2); // 화요일
  assert.equal(parseDateToken("2027-01-05", NOW).iso, "2027-01-05");
  assert.equal(parseDateToken("1/5", NOW).iso, "2027-01-05"); // 연말엔 다음 해로
  assert.equal(parseDateToken("2026-02-30", NOW), null);

  const slot = parseSlotKey("12/25 14:00", NOW);
  assert.equal(slot.kind, "slot");
  assert.equal(slot.date.iso, "2026-12-25");
  assert.equal(slot.time, "14:00");
  const range = parseSlotKey("12/24~12/26", NOW);
  assert.equal(range.kind, "range");
  assert.equal(range.from.iso, "2026-12-24");
  assert.equal(range.to.iso, "2026-12-26");
  assert.equal(parseSlotKey("3개", NOW), null);

  const s1 = buildBlockedSlot({ date: "2026-12-25", reason: "크리스마스" }, { now: NOW, existing: [] });
  assert.equal(s1.id, "S1001");
  assert.equal(s1.allDay, true);
  assert.equal(s1.reason, "크리스마스");
  const s2 = buildBlockedSlot({ weekday: "화요일" }, { now: NOW, existing: [s1] });
  assert.equal(s2.weekday, 2);
  assert.equal(s2.id, "S1002");
  assert.match(blockedSlotLabel(s1, NOW), /2026-12-25 \(금\)/);
  assert.match(blockedSlotLabel(s2, NOW), /매주 화요일/);
  assert.throws(() => buildBlockedSlot({}, { now: NOW }), /날짜 또는 요일/);
  assert.throws(() => buildBlockedSlot({ date: "2026-99-99" }, { now: NOW }), /날짜 형식/);

  // 종일 차단은 지정 날짜/요일에만, 시간 차단은 그 시간에만 걸린다
  const timeSlot = buildBlockedSlot({ date: "2026-12-24", time: "14:00" }, { now: NOW });
  assert.equal(blockedSlotOnDate([s1, s2, timeSlot], new Date(2026, 11, 25).getTime(), { now: NOW }).id, "S1001");
  assert.equal(blockedSlotOnDate([s1, s2, timeSlot], new Date(2026, 11, 22).getTime(), { now: NOW }).id, "S1002");
  assert.equal(blockedSlotOnDate([s1, s2, timeSlot], new Date(2026, 11, 24).getTime(), { now: NOW }), null);
  assert.equal(blockedSlotOnDate([s1, s2, timeSlot], new Date(2026, 11, 24).getTime(), { now: NOW, time: "14:00" }).id, timeSlot.id);
});

test("상태·PIN 규칙: 손님은 취소와 날짜/시간·인원/옵션 변경을 PIN 없이", () => {
  assert.equal(isCancelledStatus("cancelled"), true);
  assert.equal(isCancelledStatus("취소"), true);
  assert.equal(normalizeStatus("cancelled"), "취소");
  assert.equal(patchNeedsPin({ status: "취소" }), false);
  assert.equal(patchNeedsPin({ status: "cancelled" }), false);
  assert.equal(patchNeedsPin({ slotKey: "12/26~12/27" }), false);
  assert.equal(patchNeedsPin({ qty: 3, inputs: { grade: "VIP" } }), false);
  assert.equal(patchNeedsPin({ status: "사용 중" }), true);
  assert.equal(patchNeedsPin({ target: "객실 1층 2호" }), true);
  assert.equal(patchNeedsPin({ status: "취소", target: "다른 객실" }), true);
  assert.equal(patchNeedsPin({}), true);
  // 프론트 저장소와 Lambda 핸들러가 같은 규칙을 쓴다
  assert.equal(patchNeedsPin, sharedPatchNeedsPin);
});

test("LocalStoreRepository: 중복 예약 차단, 손님 변경·관리자 변경 구분", async () => {
  const repo = await makeStore();
  const b1 = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" });
  assert.equal(b1.id, "R1001");

  // 같은 객실·같은 기간 중복 → 거절
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" }),
    (e) => e instanceof StoreError && e.code === "DUPLICATE_SLOT" && e.status === 409 && /이미 예약된/.test(e.message)
  );
  // 기간이 겹치면(체크아웃일과 다음 체크인일이 같으면 겹치지 않음) — 12/21~12/22 는 겹치지 않는다
  const b2 = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/21~12/22" });
  assert.equal(b2.slotKey, "12/21~12/22");
  // 12/20~12/22 는 12/20, 12/21 밤을 차지 → b1·b2 와 겹침
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/22" }),
    (e) => e.code === "DUPLICATE_SLOT"
  );

  // 손님: PIN 없이 날짜 변경 (겹치지 않는 날짜)
  const changed = await repo.updateBooking("gangnam-stay", "R1001", { slotKey: "12/24~12/25" });
  assert.equal(changed.slotKey, "12/24~12/25");
  // 손님: 겹치는 날짜로는 변경 불가
  await assert.rejects(
    () => repo.updateBooking("gangnam-stay", "R1001", { slotKey: "12/21~12/22" }),
    (e) => e.code === "DUPLICATE_SLOT" && /이미 예약된/.test(e.message)
  );
  // 손님: 인원/옵션 변경 OK
  const opt = await repo.updateBooking("gangnam-stay", "R1001", { qty: 2, inputs: { grade: "VIP" } });
  assert.equal(opt.qty, 2);
  // 손님: 대상 변경·다른 상태 변경은 PIN 필요
  await assert.rejects(() => repo.updateBooking("gangnam-stay", "R1001", { target: "객실 9층 9호" }), (e) => e.code === "UNAUTHORIZED");
  await assert.rejects(() => repo.updateBooking("gangnam-stay", "R1001", { status: "사용 중" }), (e) => e.code === "UNAUTHORIZED");
  // 관리자(PIN): 대상 변경 가능
  const adminMoved = await repo.updateBooking("gangnam-stay", "R1001", { target: "객실 9층 9호" }, { pin: "4821" });
  assert.equal(adminMoved.target, "객실 9층 9호");

  // 손님: 취소(cancelled 별칭 → '취소') PIN 없이
  const cancelled = await repo.updateBooking("gangnam-stay", "R1001", { status: "cancelled" });
  assert.equal(cancelled.status, "취소");
  // 취소된 예약은 자리를 비워준다 → 같은 기간 다시 예약 가능
  const reused = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 9층 9호", slotKey: "12/24~12/25" });
  assert.equal(reused.status, "확정");
});

test("LocalStoreRepository: 휴무·차단 날짜/요일/시간 추가·삭제와 예약 거절", async () => {
  const repo = await makeStore();
  // PIN 없이는 차단 추가 불가
  await assert.rejects(() => repo.addBlockedSlot("gangnam-stay", { date: "2026-12-25" }, { pin: "0000" }), (e) => e.code === "UNAUTHORIZED");

  const s1 = await repo.addBlockedSlot("gangnam-stay", { date: "2026-12-25", reason: "크리스마스 휴무" }, { pin: "4821" });
  assert.equal(s1.blockedSlots.length, 1);
  assert.equal(s1.blockedSlots[0].date, "2026-12-25");

  // 12/25 하루(기간) 예약 거절 — 명확한 한국어 메시지
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/25~12/26" }),
    (e) => e.code === "SLOT_BLOCKED" && /12월 25일/.test(e.message) && /예약·변경할 수 없어요/.test(e.message) && /크리스마스 휴무/.test(e.message)
  );
  // 12/24~12/26 은 12/25 밤을 포함 → 거절
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/24~12/26" }),
    (e) => e.code === "SLOT_BLOCKED"
  );
  // 12/24~12/25 는 12/24 밤만 → 가능
  const ok1 = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/24~12/25" });
  assert.equal(ok1.status, "확정");

  // 매주 화요일 휴무 추가 → 2026-12-22(화) 예약 거절
  const s2 = await repo.addBlockedSlot("gangnam-stay", { weekday: "화요일" }, { pin: "4821" });
  assert.equal(s2.blockedSlots.length, 2);
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "day", target: "객실 2층 1호", slotKey: "12/22" }),
    (e) => e.code === "SLOT_BLOCKED" && /매주 화요일/.test(e.message)
  );
  // 수요일은 가능
  const wed = await repo.addBooking("gangnam-stay", { kind: "day", target: "객실 2층 1호", slotKey: "12/23" });
  assert.equal(wed.slotKey, "12/23");

  // 특정 시간대만 차단: 12/24 14:00
  const s3 = await repo.addBlockedSlot("gangnam-stay", { date: "2026-12-24", time: "14:00" }, { pin: "4821" });
  assert.equal(s3.blockedSlots.length, 3);
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "slot", target: "상담실", slotKey: "12/24 14:00" }),
    (e) => e.code === "SLOT_BLOCKED" && /14:00/.test(e.message)
  );
  const otherTime = await repo.addBooking("gangnam-stay", { kind: "slot", target: "상담실", slotKey: "12/24 15:00" });
  assert.equal(otherTime.slotKey, "12/24 15:00");
  // 기존 예약을 차단 시간대로 변경 → 거절, 다른 날짜로 변경 → 가능
  await assert.rejects(
    () => repo.updateBooking("gangnam-stay", otherTime.id, { slotKey: "12/24 14:00" }),
    (e) => e.code === "SLOT_BLOCKED"
  );
  const moved = await repo.updateBooking("gangnam-stay", otherTime.id, { slotKey: "12/26 15:00" });
  assert.equal(moved.slotKey, "12/26 15:00");

  // 삭제(PIN) → 다시 예약 가능
  await assert.rejects(() => repo.removeBlockedSlot("gangnam-stay", s1.blockedSlots[0].id, { pin: "0000" }), (e) => e.code === "UNAUTHORIZED");
  const afterDel = await repo.removeBlockedSlot("gangnam-stay", s1.blockedSlots[0].id, { pin: "4821" });
  assert.equal(afterDel.blockedSlots.length, 2);
  const freed = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 3층 1호", slotKey: "12/25~12/26" });
  assert.equal(freed.status, "확정");
  await assert.rejects(() => repo.removeBlockedSlot("gangnam-stay", "S9999", { pin: "4821" }), (e) => e.code === "NOT_FOUND");

  // 차단 목록은 저장소 재생성(새로고침) 후에도 유지
  const repo2 = new LocalStoreRepository(repo.storage);
  assert.equal((await repo2.getStore("gangnam-stay")).blockedSlots.length, 2);
  assert.equal((await repo2.getStore("gangnam-stay")).address, "서울 강남구 테헤란로 1");
});

test("LocalStoreRepository: 정원(수량) 초과 거절과 관리자 기간 차단", async () => {
  const repo = await makeStore();
  // 수량제(주차 3면): 2면 예약 후 2면 더 → 정원 초과
  const q1 = await repo.addBooking("gangnam-stay", { kind: "none", alloc: "quantity", target: "주차장", slotKey: "2개", qty: 2, capacity: 3 });
  assert.equal(q1.id, "R1001");
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "none", alloc: "quantity", target: "주차장", slotKey: "2개", qty: 2, capacity: 3 }),
    (e) => e.code === "CAPACITY_EXCEEDED" && /정원을 초과/.test(e.message) && /남은 자리는 1개/.test(e.message)
  );
  const q2 = await repo.addBooking("gangnam-stay", { kind: "none", alloc: "quantity", target: "주차장", slotKey: "1개", qty: 1, capacity: 3 });
  assert.equal(q2.status, "확정");
  // 예약 수량 변경도 정원 검사(2→3 이면 1+3>3)
  await assert.rejects(
    () => repo.updateBooking("gangnam-stay", q1.id, { qty: 3 }),
    (e) => e.code === "CAPACITY_EXCEEDED"
  );

  // 관리자 기간 차단(kind block) → 같은 객실 겹치는 예약 거절
  const blk = await repo.addBooking("gangnam-stay", { kind: "block", target: "객실 5층 1호", blockFrom: "12/28", blockTo: "12/30", note: "인테리어" });
  assert.equal(blk.id, "B1003");
  await assert.rejects(
    () => repo.addBooking("gangnam-stay", { kind: "range", target: "객실 5층 1호", slotKey: "12/29~12/30" }),
    (e) => e.code === "SLOT_BLOCKED" && /관리자가 막아 둔 기간/.test(e.message)
  );
  // 다른 객실은 가능
  const other = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 5층 2호", slotKey: "12/29~12/30" });
  assert.equal(other.status, "확정");
  // 기간 차단 해제는 손님 취소 규칙이 아니라 PIN 필요
  const blockId = blk.id;
  await assert.rejects(() => repo.updateBooking("gangnam-stay", blockId, { status: "취소" }), (e) => e.code === "UNAUTHORIZED");
  const released = await repo.updateBooking("gangnam-stay", blockId, { status: "취소" }, { pin: "4821" });
  assert.equal(released.status, "취소");
  const afterRelease = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 5층 1호", slotKey: "12/29~12/30" });
  assert.equal(afterRelease.status, "확정");
});
