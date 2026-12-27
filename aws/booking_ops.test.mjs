import test from "node:test";
import assert from "node:assert/strict";
import {
  createHandler, createDynamoRepository, hashPin, StoreError, patchNeedsPin as awsPatchNeedsPin,
} from "./stores.mjs";
import { LocalStoreRepository, patchNeedsPin as webPatchNeedsPin } from "../src/store_repository.js";
import { validateBookingCandidate, buildBlockedSlot } from "./booking_ops.mjs";

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}
function ev(method, path, body) {
  return {
    rawPath: path,
    requestContext: { http: { method } },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  };
}
const parse = (res) => (res.body ? JSON.parse(res.body) : null);
const HOTEL_STATE = { text: "호텔", yaml: "environment:\n  meta: { name: 호텔 }", cfgOverride: {} };

function makeHandler() {
  const repo = new LocalStoreRepository(memStorage());
  return { repo, handle: createHandler({ repo, allowOrigin: "*" }) };
}

test("예약 규칙 패리티: 프론트 저장소와 Lambda 핸들러가 같은 patchNeedsPin 을 쓴다", () => {
  assert.equal(awsPatchNeedsPin, webPatchNeedsPin);
  const cases = [
    [{ status: "취소" }, false],
    [{ status: "cancelled" }, false],
    [{ slotKey: "12/26~12/27" }, false],
    [{ qty: 2, inputs: { grade: "VIP" } }, false],
    [{ status: "사용 중" }, true],
    [{ target: "다른 객실" }, true],
    [{ status: "취소", target: "다른 객실" }, true],
  ];
  for (const [patch, need] of cases) assert.equal(awsPatchNeedsPin(patch), need, JSON.stringify(patch));
});

test("validateBookingCandidate: 차단·중복·정원을 한국어 메시지로 거절", () => {
  const now = new Date(2026, 11, 19, 12, 0, 0).getTime();
  const blocked = [buildBlockedSlot({ date: "2026-12-25" }, { now })];
  const existing = [
    { id: "R1001", kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21", status: "확정" },
    { id: "R1002", kind: "none", alloc: "quantity", target: "주차장", qty: 2, capacity: 3, slotKey: "2개", status: "확정" },
    { id: "R1003", kind: "slot", target: "상담실", slotKey: "12/22 10:00", status: "확정" },
  ];
  const blockedRes = validateBookingCandidate(existing, blocked, { kind: "range", target: "객실 2층 1호", slotKey: "12/25~12/26" }, { now });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.code, "SLOT_BLOCKED");
  assert.match(blockedRes.message, /12월 25일/);
  const dup = validateBookingCandidate(existing, blocked, { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" }, { now });
  assert.equal(dup.code, "DUPLICATE_SLOT");
  const cap = validateBookingCandidate(existing, blocked, { kind: "none", alloc: "quantity", target: "주차장", qty: 2, capacity: 3, slotKey: "2개" }, { now });
  assert.equal(cap.code, "CAPACITY_EXCEEDED");
  // 같은 시간 다른 대상은 통과, 취소된 예약은 무시
  assert.equal(validateBookingCandidate(existing, blocked, { kind: "slot", target: "상담실2", slotKey: "12/22 10:00" }, { now }).ok, true);
  assert.equal(validateBookingCandidate([{ ...existing[0], status: "취소" }], blocked, { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" }, { now }).ok, true);
  // 자기 자신을 변경할 때는 자기 예약과 겹쳐도 된다
  assert.equal(validateBookingCandidate(existing, blocked, { ...existing[0], slotKey: "12/20~12/21" }, { now, ignoreId: "R1001" }).ok, true);
});

test("AWS handler: 휴무 차단 추가(PUT blockedSlots)·예약 거절 409·손님 변경 허용", async () => {
  const { handle } = makeHandler();
  const created = await handle(ev("POST", "/stores", { code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE, address: "서울 강남구 1" }));
  assert.equal(created.statusCode, 201);
  assert.equal(parse(created).store.address, "서울 강남구 1");
  assert.deepEqual(parse(created).store.blockedSlots, []);

  // 손님 예약 하나 추가
  const add1 = await handle(ev("POST", "/stores/gangnam-stay/bookings", {
    booking: { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" },
  }));
  assert.equal(add1.statusCode, 201);
  const b1 = parse(add1).booking;
  // 같은 객실·같은 기간 중복 → 409
  const dup = await handle(ev("POST", "/stores/gangnam-stay/bookings", {
    booking: { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" },
  }));
  assert.equal(dup.statusCode, 409);
  assert.equal(parse(dup).code, "DUPLICATE_SLOT");
  assert.match(parse(dup).error, /이미 예약된/);

  // 관리자: PIN 없이 차단 추가 불가, PIN 있으면 blockedSlots 저장
  const noPin = await handle(ev("PUT", "/stores/gangnam-stay", { blockedSlots: [{ date: "2026-12-25" }] }));
  assert.equal(noPin.statusCode, 401);
  const putBlock = await handle(ev("PUT", "/stores/gangnam-stay", {
    pin: "4821", blockedSlots: [{ date: "2026-12-25", reason: "크리스마스" }, { weekday: "화요일" }],
  }));
  assert.equal(putBlock.statusCode, 200);
  assert.equal(parse(putBlock).store.blockedSlots.length, 2);
  const got = parse(await handle(ev("GET", "/stores/gangnam-stay"))).store;
  assert.equal(got.blockedSlots.length, 2);
  assert.equal(got.blockedSlots[0].date, "2026-12-25");
  assert.equal(got.address, "서울 강남구 1");

  // 차단된 날짜(12/25) 예약 → 409 SLOT_BLOCKED
  const blockedAdd = await handle(ev("POST", "/stores/gangnam-stay/bookings", {
    booking: { kind: "range", target: "객실 2층 1호", slotKey: "12/25~12/26" },
  }));
  assert.equal(blockedAdd.statusCode, 409);
  assert.equal(parse(blockedAdd).code, "SLOT_BLOCKED");
  assert.match(parse(blockedAdd).error, /12월 25일/);
  // 매주 화요일(2026-12-22) → 409
  const blockedWeekday = await handle(ev("POST", "/stores/gangnam-stay/bookings", {
    booking: { kind: "day", target: "객실 2층 1호", slotKey: "12/22" },
  }));
  assert.equal(blockedWeekday.statusCode, 409);
  assert.match(parse(blockedWeekday).error, /매주 화요일/);

  // 손님: PIN 없이 날짜 변경 → 200, 차단 날짜로 변경 → 409
  const moved = await handle(ev("PATCH", `/stores/gangnam-stay/bookings/${b1.id}`, {
    patch: { slotKey: "12/23~12/24", when: new Date(2026, 11, 23).getTime() },
  }));
  assert.equal(moved.statusCode, 200);
  assert.equal(parse(moved).booking.slotKey, "12/23~12/24");
  const toBlocked = await handle(ev("PATCH", `/stores/gangnam-stay/bookings/${b1.id}`, {
    patch: { slotKey: "12/25~12/26" },
  }));
  assert.equal(toBlocked.statusCode, 409);
  assert.equal(parse(toBlocked).code, "SLOT_BLOCKED");
  // 손님: 대상 변경은 PIN 필요 → 401
  const tamper = await handle(ev("PATCH", `/stores/gangnam-stay/bookings/${b1.id}`, {
    patch: { target: "다른 객실" },
  }));
  assert.equal(tamper.statusCode, 401);
  // 관리자(PIN): 대상 변경 200
  const adminMove = await handle(ev("PATCH", `/stores/gangnam-stay/bookings/${b1.id}`, {
    pin: "4821", patch: { target: "객실 9층 9호" },
  }));
  assert.equal(adminMove.statusCode, 200);
  // 손님: cancelled 별칭 취소 → 상태 '취소'
  const cancel = await handle(ev("PATCH", `/stores/gangnam-stay/bookings/${b1.id}`, { patch: { status: "cancelled" } }));
  assert.equal(cancel.statusCode, 200);
  assert.equal(parse(cancel).booking.status, "취소");
});

/* ── DynamoDB 저장소도 같은 규칙으로 검증한다 (가짜 클라이언트) ── */
function memDynamoClient() {
  const store = new Map(); // PK|SK → item
  const keyOf = (k) => `${k.PK.S}|${k.SK.S}`;
  const commands = {};
  const mk = (name) => class { constructor(input) { this.input = input; this.name = name; } };
  for (const n of ["GetItem", "PutItem", "UpdateItem", "Query"]) commands[`${n}Command`] = mk(n);
  const failCond = () => { const e = new Error("ConditionalCheckFailed"); e.name = "ConditionalCheckFailedException"; throw e; };
  const client = {
    async send(cmd) {
      const inp = cmd.input;
      if (cmd.name === "GetItem") {
        const it = store.get(keyOf(inp.Key));
        return it ? { Item: it } : {};
      }
      if (cmd.name === "PutItem") {
        const k = keyOf(inp.Item);
        if (/attribute_not_exists/.test(inp.ConditionExpression || "") && store.has(k)) failCond();
        if (/attribute_exists/.test(inp.ConditionExpression || "") && !store.has(k)) failCond();
        store.set(k, inp.Item);
        return {};
      }
      if (cmd.name === "Query") {
        const pk = inp.ExpressionAttributeValues[":pk"].S;
        const prefix = inp.ExpressionAttributeValues[":sk"].S;
        const items = [...store.values()].filter((it) => it.PK.S === pk && it.SK.S.startsWith(prefix));
        return { Items: items };
      }
      if (cmd.name === "UpdateItem") {
        const k = keyOf(inp.Key);
        const cur = store.get(k);
        if (!cur) failCond();
        const expr = inp.UpdateExpression || "";
        if (/bookingSeq/.test(expr)) {
          const seq = Number((cur.bookingSeq && cur.bookingSeq.N) || "0") + 1;
          cur.bookingSeq = { N: String(seq) };
          return { Attributes: { ...cur } };
        }
        const names = inp.ExpressionAttributeNames || {};
        const vals = inp.ExpressionAttributeValues || {};
        for (const [attr, v] of Object.entries(vals)) {
          if (attr === ":zero" || attr === ":one" || attr === ":now") continue;
          // 표현식에서 :값 앞에 오는 속성명을 찾는다
          const re = new RegExp(`([#\\w]+)\\s*=\\s*${attr}`);
          const m = expr.match(re);
          if (!m) continue;
          const raw = m[1];
          const attrName = names[raw] || raw;
          cur[attrName] = v;
        }
        store.set(k, cur);
        return {};
      }
      return {};
    },
  };
  return { client, commands, store };
}

test("DynamoDB 저장소: blockedSlots·중복·차단·변경 검증이 Local 과 일치", async () => {
  const now = new Date(2026, 11, 19, 12, 0, 0).getTime();
  const realNow = Date.now;
  Date.now = () => now; // 날짜 해석 기준 고정 (12/25 = 2026-12-25)
  try {
    const { client, commands } = memDynamoClient();
    const repo = createDynamoRepository({ client, commands, tableName: "t" });
    const pinHash = hashPin("4821");
    await repo.createStore({ code: "gangnam-stay", name: "강남 스테이", pinHash, state: HOTEL_STATE, address: "서울 강남구 2" });

    // 관리자 차단 목록 저장 → getStore 에 포함
    const up = await repo.updateStore("gangnam-stay", { blockedSlots: [{ date: "2026-12-25", reason: "휴무" }] });
    assert.equal(up.blockedSlots.length, 1);
    assert.equal(up.blockedSlots[0].date, "2026-12-25");
    assert.equal(up.address, "서울 강남구 2");
    const got = await repo.getStore("gangnam-stay");
    assert.equal(got.blockedSlots.length, 1);
    assert.equal(got.address, "서울 강남구 2");

    // 차단 날짜 예약 거절
    await assert.rejects(
      () => repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/25~12/26" }),
      (e) => e instanceof StoreError && e.code === "SLOT_BLOCKED" && e.status === 409 && /12월 25일/.test(e.message)
    );

    // 정상 예약 → 같은 슬롯 중복 거절
    const b1 = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" });
    assert.equal(b1.id, "R1001");
    await assert.rejects(
      () => repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/20~12/21" }),
      (e) => e.code === "DUPLICATE_SLOT" && e.status === 409
    );

    // 날짜 변경: 겹치는 슬롯으로는 거절, 다른 슬롯은 허용
    const b2 = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호", slotKey: "12/22~12/23" });
    assert.equal(b2.id, "R1002");
    await assert.rejects(
      () => repo.updateBooking("gangnam-stay", b1.id, { slotKey: "12/22~12/23" }),
      (e) => e.code === "DUPLICATE_SLOT"
    );
    const moved = await repo.updateBooking("gangnam-stay", b1.id, { slotKey: "12/23~12/24" });
    assert.equal(moved.slotKey, "12/23~12/24");
    await assert.rejects(
      () => repo.updateBooking("gangnam-stay", b1.id, { slotKey: "12/25~12/26" }),
      (e) => e.code === "SLOT_BLOCKED"
    );
    // 취소(cancelled → 취소)
    const cancelled = await repo.updateBooking("gangnam-stay", b1.id, { status: "cancelled" });
    assert.equal(cancelled.status, "취소");
    // getStore 에 변경 내용·차단 목록이 함께 보인다
    const finalStore = await repo.getStore("gangnam-stay");
    assert.equal(finalStore.bookings.find((b) => b.id === b1.id).status, "취소");
    assert.equal(finalStore.blockedSlots.length, 1);
  } finally {
    Date.now = realNow;
  }
});
