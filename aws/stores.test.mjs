import test from "node:test";
import assert from "node:assert/strict";
import {
  createHandler, createDynamoRepository, hashPin, verifyPin, isValidStoreCode, storeCodeError,
  pinError, StoreError,
} from "./stores.mjs";
import { LocalStoreRepository, hashPin as webHashPin, verifyPin as webVerifyPin } from "../src/store_repository.js";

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

function parse(res) {
  return res.body ? JSON.parse(res.body) : null;
}

const HOTEL_STATE = {
  text: "객실 예약 호텔. 30층에 층당 10개 객실. 1박 12만원.",
  yaml: "environment:\n  meta: { name: 호텔 객실 예약 시스템 }",
  cfgOverride: { pricePerNight: 120000 },
};

function makeHandler() {
  const repo = new LocalStoreRepository(memStorage());
  return { repo, handle: createHandler({ repo, allowOrigin: "https://studio.example" }) };
}

test("PIN 해시(aws/node:crypto) ↔ 프론트(WebCrypto) 상호 검증", async () => {
  const awsHash = hashPin("4821");
  assert.match(awsHash, /^pbkdf2\$sha256\$/);
  assert.equal(verifyPin("4821", awsHash), true);
  assert.equal(verifyPin("0000", awsHash), false);
  assert.equal(verifyPin("4821", "garbage"), false);
  assert.equal(awsHash.includes("4821"), false);

  // 서로 다른 구현으로 만든 해시도 같은 형식이라 서로 검증된다
  assert.equal(await webVerifyPin("4821", awsHash), true);
  const webHash = await webHashPin("4821");
  assert.equal(verifyPin("4821", webHash), true);
  assert.equal(verifyPin("9999", webHash), false);
  assert.equal(isValidStoreCode("gangnam-stay"), true);
  assert.equal(isValidStoreCode("Gangnam Stay"), false);
  assert.match(storeCodeError("a"), /2~30/);
  assert.match(pinError("12"), /4자 이상/);
});

test("AWS handler: OPTIONS CORS preflight", async () => {
  const { handle } = makeHandler();
  const res = await handle(ev("OPTIONS", "/stores"));
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers["Access-Control-Allow-Origin"], "https://studio.example");
  assert.match(res.headers["Access-Control-Allow-Methods"], /PATCH/);
});

test("AWS handler: POST /stores 개설, 중복 409, 형식 검증 400", async () => {
  const { handle } = makeHandler();
  const res = await handle(ev("POST", "/stores", {
    code: "Gangnam-Stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE,
  }));
  assert.equal(res.statusCode, 201);
  const { store } = parse(res);
  assert.equal(store.code, "gangnam-stay");
  assert.equal(store.name, "강남 스테이");
  assert.deepEqual(store.state, HOTEL_STATE);
  assert.deepEqual(store.bookings, []);
  assert.equal("pinHash" in store, false);
  assert.equal(res.body.includes("4821"), false);

  // 중복 코드
  const dup = await handle(ev("POST", "/stores", { code: "gangnam-stay", name: "x", pin: "1234", state: {} }));
  assert.equal(dup.statusCode, 409);
  assert.equal(parse(dup).code, "CODE_TAKEN");

  // 잘못된 코드 / 짧은 PIN / 잘못된 JSON
  const badCode = await handle(ev("POST", "/stores", { code: "Gangnam Stay!", name: "x", pin: "1234", state: {} }));
  assert.equal(badCode.statusCode, 400);
  assert.equal(parse(badCode).code, "INVALID_CODE");
  const badPin = await handle(ev("POST", "/stores", { code: "good-code", name: "x", pin: "12", state: {} }));
  assert.equal(badPin.statusCode, 400);
  assert.equal(parse(badPin).code, "INVALID_PIN");
  const badJson = await handle(ev("POST", "/stores", "{not-json"));
  assert.equal(badJson.statusCode, 400);
  assert.equal(parse(badJson).code, "BAD_REQUEST");

  // 코드 기본값: 이름이 없으면 코드를 매장명으로
  const noName = await handle(ev("POST", "/stores", { code: "no-name", pin: "1234", state: {} }));
  assert.equal(noName.statusCode, 201);
  assert.equal(parse(noName).store.name, "no-name");
});

test("AWS handler: GET 공개 조회(404 포함), PIN 해시는 노출하지 않음", async () => {
  const { handle } = makeHandler();
  await handle(ev("POST", "/stores", { code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE }));

  const res = await handle(ev("GET", "/stores/gangnam-stay"));
  assert.equal(res.statusCode, 200);
  const { store } = parse(res);
  assert.equal(store.code, "gangnam-stay");
  assert.equal(store.state.yaml, HOTEL_STATE.yaml);
  assert.equal(res.body.includes("pinHash"), false);
  assert.equal(res.body.includes("pbkdf2"), false);

  const missing = await handle(ev("GET", "/stores/nope-store"));
  assert.equal(missing.statusCode, 404);
  assert.equal(parse(missing).code, "NOT_FOUND");

  const method = await handle(ev("DELETE", "/stores/gangnam-stay"));
  assert.equal(method.statusCode, 405);
});

test("AWS handler: PUT 수정은 PIN 일치 시에만, 요금 설정 변경 후 GET 반영", async () => {
  const { handle } = makeHandler();
  // 프론트(WebCrypto) 해시로 만든 레코드도 PIN 검증이 된다
  await handle(ev("POST", "/stores", { code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE }));

  const noPin = await handle(ev("PUT", "/stores/gangnam-stay", { state: { cfgOverride: { pricePerNight: 1 } } }));
  assert.equal(noPin.statusCode, 401);
  const wrongPin = await handle(ev("PUT", "/stores/gangnam-stay", { pin: "0000", name: "해킹" }));
  assert.equal(wrongPin.statusCode, 401);
  assert.equal(parse(wrongPin).code, "UNAUTHORIZED");

  // 빈 patch 에 올바른 PIN → PIN 확인 겸용(관리자 링크 인증)
  const verifyOnly = await handle(ev("PUT", "/stores/gangnam-stay", { pin: "4821" }));
  assert.equal(verifyOnly.statusCode, 200);
  assert.equal(parse(verifyOnly).store.name, "강남 스테이");

  const nextState = { ...HOTEL_STATE, yaml: "environment:\n  meta: { name: 호텔 객실 예약 시스템 v2 }", cfgOverride: { pricePerNight: 150000, weekendRate: 1.3 } };
  const updated = await handle(ev("PUT", "/stores/gangnam-stay", { pin: "4821", name: "강남 스테이 2호점", state: nextState }));
  assert.equal(updated.statusCode, 200);
  assert.equal(parse(updated).store.name, "강남 스테이 2호점");
  assert.equal(parse(updated).store.state.cfgOverride.pricePerNight, 150000);

  const got = parse(await handle(ev("GET", "/stores/gangnam-stay"))).store;
  assert.equal(got.state.cfgOverride.pricePerNight, 150000);
  assert.equal(got.state.cfgOverride.weekendRate, 1.3);
  assert.equal(got.name, "강남 스테이 2호점");

  const unknown = await handle(ev("PUT", "/stores/unknown-code", { pin: "4821" }));
  assert.equal(unknown.statusCode, 404);
});

test("AWS handler: 예약 추가·상태 변경(PIN 규칙)·손님 취소", async () => {
  const { handle } = makeHandler();
  await handle(ev("POST", "/stores", { code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE }));

  const add1 = await handle(ev("POST", "/stores/gangnam-stay/bookings", {
    booking: { kind: "range", alloc: "exclusive", target: "객실 3층 2호", slotKey: "1/5~1/6", quote: { finalAmount: 120000 } },
  }));
  assert.equal(add1.statusCode, 201);
  const b1 = parse(add1).booking;
  assert.equal(b1.id, "R1001");
  assert.equal(b1.status, "확정");
  assert.ok(b1.createdAt > 0);

  const add2 = await handle(ev("POST", "/stores/gangnam-stay/bookings", {
    booking: { kind: "block", target: "객실 3층 2호", blockFrom: "1/10", blockTo: "1/12", note: "점검" },
  }));
  assert.equal(parse(add2).booking.id, "B1002");

  const badAdd = await handle(ev("POST", "/stores/gangnam-stay/bookings", {}));
  assert.equal(badAdd.statusCode, 400);
  const unknownStore = await handle(ev("POST", "/stores/nope/bookings", { booking: { kind: "range" } }));
  assert.equal(unknownStore.statusCode, 404);

  // 관리자 상태 변경은 PIN 필요
  const noPin = await handle(ev("PATCH", "/stores/gangnam-stay/bookings/R1001", { patch: { status: "사용 중" } }));
  assert.equal(noPin.statusCode, 401);
  const wrongPin = await handle(ev("PATCH", "/stores/gangnam-stay/bookings/R1001", { pin: "0000", patch: { status: "사용 중" } }));
  assert.equal(wrongPin.statusCode, 401);
  const withPin = await handle(ev("PATCH", "/stores/gangnam-stay/bookings/R1001", { pin: "4821", patch: { status: "사용 중" } }));
  assert.equal(withPin.statusCode, 200);
  assert.equal(parse(withPin).booking.status, "사용 중");

  // GET(손님 화면)에 즉시 반영
  let store = parse(await handle(ev("GET", "/stores/gangnam-stay"))).store;
  assert.equal(store.bookings.find((b) => b.id === "R1001").status, "사용 중");
  assert.equal(store.bookings.length, 2);

  // 손님 취소는 PIN 없이 허용
  const cancel = await handle(ev("PATCH", "/stores/gangnam-stay/bookings/R1001", { patch: { status: "취소" } }));
  assert.equal(cancel.statusCode, 200);
  assert.equal(parse(cancel).booking.status, "취소");

  // 그 외 필드 수정은 PIN 필요
  const tamper = await handle(ev("PATCH", "/stores/gangnam-stay/bookings/R1001", { patch: { status: "취소", target: "다른 객실" } }));
  assert.equal(tamper.statusCode, 401);

  const noBooking = await handle(ev("PATCH", "/stores/gangnam-stay/bookings/R9999", { pin: "4821", patch: { status: "취소" } }));
  assert.equal(noBooking.statusCode, 404);
});

test("AWS handler: 가맹점 코드별 데이터 완전 격리", async () => {
  const { handle } = makeHandler();
  await handle(ev("POST", "/stores", { code: "gangnam-stay", name: "강남 스테이", pin: "1111", state: HOTEL_STATE }));
  await handle(ev("POST", "/stores", { code: "hongdae-house", name: "홍대 하우스", pin: "2222", state: { ...HOTEL_STATE, cfgOverride: { pricePerNight: 60000 } } }));

  await handle(ev("POST", "/stores/gangnam-stay/bookings", { booking: { kind: "range", target: "객실 3층 2호", slotKey: "1/5~1/6" } }));
  await handle(ev("POST", "/stores/gangnam-stay/bookings", { booking: { kind: "range", target: "객실 4층 1호", slotKey: "1/7~1/8" } }));

  const a = parse(await handle(ev("GET", "/stores/gangnam-stay"))).store;
  const b = parse(await handle(ev("GET", "/stores/hongdae-house"))).store;
  assert.equal(a.bookings.length, 2);
  assert.equal(b.bookings.length, 0);
  assert.equal(b.state.cfgOverride.pricePerNight, 60000);

  // gangnam PIN 으로 hongdae 수정 불가
  const cross = await handle(ev("PUT", "/stores/hongdae-house", { pin: "1111", name: "탈취" }));
  assert.equal(cross.statusCode, 401);
  // hongdae 예약은 gangnam 에 섞이지 않음
  await handle(ev("POST", "/stores/hongdae-house/bookings", { booking: { kind: "range", target: "1호실", slotKey: "2/1~2/2" } }));
  const a2 = parse(await handle(ev("GET", "/stores/gangnam-stay"))).store;
  assert.equal(a2.bookings.length, 2);
  assert.equal(parse(await handle(ev("GET", "/stores/hongdae-house"))).store.bookings.length, 1);
});

/* ── DynamoDB 단일 테이블 설계 검증 (가짜 클라이언트) ─────── */
function fakeCommands() {
  const mk = (name) => class {
    constructor(input) { this.input = input; this.name = name; }
  };
  return {
    GetItemCommand: mk("GetItem"),
    PutItemCommand: mk("PutItem"),
    UpdateItemCommand: mk("UpdateItem"),
    QueryCommand: mk("Query"),
  };
}

test("DynamoDB 저장소: 단일 테이블 키 설계 PK=STORE#{code}, SK=META/BOOKING#{id}", async () => {
  const sent = [];
  let handler;
  const client = {
    async send(cmd) {
      sent.push(cmd);
      if (cmd.name === "GetItem") return handler.getItem(cmd);
      if (cmd.name === "PutItem") return handler.putItem(cmd);
      if (cmd.name === "UpdateItem") return handler.updateItem(cmd);
      if (cmd.name === "Query") return handler.query(cmd);
      return {};
    },
  };
  const repo = createDynamoRepository({ client, commands: fakeCommands(), tableName: "environmentstudio-stores" });
  assert.equal(repo.kind, "dynamo");

  // 1) createStore → PutItem PK=STORE#gangnam-stay, SK=META
  let storedMeta = null;
  handler = {
    putItem: (cmd) => {
      storedMeta = cmd.input.Item;
      return {};
    },
  };
  const pinHash = hashPin("4821");
  const created = await repo.createStore({ code: "gangnam-stay", name: "강남 스테이", pinHash, state: HOTEL_STATE });
  assert.equal(created.code, "gangnam-stay");
  const put = sent.find((c) => c.name === "PutItem").input;
  assert.equal(put.TableName, "environmentstudio-stores");
  assert.equal(put.Item.PK.S, "STORE#gangnam-stay");
  assert.equal(put.Item.SK.S, "META");
  assert.equal(put.Item.type.S, "store");
  assert.equal(put.Item.pinHash.S, pinHash);
  assert.match(put.ConditionExpression, /attribute_not_exists/);

  // 2) 중복 코드 → 409 CODE_TAKEN
  handler = {
    putItem: () => {
      const e = new Error("cond");
      e.name = "ConditionalCheckFailedException";
      throw e;
    },
  };
  await assert.rejects(() => repo.createStore({ code: "gangnam-stay", name: "x", pinHash, state: {} }),
    (e) => e instanceof StoreError && e.code === "CODE_TAKEN" && e.status === 409);

  // 3) getStore → GetItem(META) + Query(PK=STORE#code, SK begins_with BOOKING#)
  const metaItem = {
    PK: { S: "STORE#gangnam-stay" }, SK: { S: "META" }, type: { S: "store" },
    code: { S: "gangnam-stay" }, name: { S: "강남 스테이" }, pinHash: { S: pinHash },
    state: { S: JSON.stringify(HOTEL_STATE) }, bookingSeq: { N: "1" },
    createdAt: { N: "1700000000000" }, updatedAt: { N: "1700000000000" },
  };
  const bookingItem = {
    PK: { S: "STORE#gangnam-stay" }, SK: { S: "BOOKING#R1001" }, type: { S: "booking" },
    id: { S: "R1001" }, status: { S: "확정" }, createdAt: { N: "1700000000100" },
    data: { S: JSON.stringify({ id: "R1001", kind: "range", target: "객실 3층 2호", slotKey: "1/5~1/6", status: "확정", createdAt: 1700000000100 }) },
  };
  handler = {
    getItem: (cmd) => {
      assert.equal(cmd.input.Key.PK.S, "STORE#gangnam-stay");
      assert.equal(cmd.input.Key.SK.S, "META");
      return { Item: metaItem };
    },
    query: (cmd) => {
      assert.equal(cmd.input.KeyConditionExpression, "PK = :pk AND begins_with(SK, :sk)");
      assert.equal(cmd.input.ExpressionAttributeValues[":pk"].S, "STORE#gangnam-stay");
      assert.equal(cmd.input.ExpressionAttributeValues[":sk"].S, "BOOKING#");
      return { Items: [bookingItem] };
    },
  };
  const store = await repo.getStore("gangnam-stay");
  assert.equal(store.name, "강남 스테이");
  assert.equal(store.state.yaml, HOTEL_STATE.yaml);
  assert.equal(store.bookings.length, 1);
  assert.equal(store.bookings[0].id, "R1001");
  assert.equal("pinHash" in store, false);
  assert.equal(await repo.getPinHash("gangnam-stay"), pinHash);

  // 4) addBooking → GetItem(META)+Query(기존 예약 검증) → UpdateItem(bookingSeq 증가) + PutItem(SK=BOOKING#R1001)
  let shownId = null;
  handler = {
    getItem: () => ({ Item: metaItem }),
    query: () => ({ Items: [] }),
    updateItem: (cmd) => {
      assert.equal(cmd.input.Key.PK.S, "STORE#gangnam-stay");
      assert.equal(cmd.input.Key.SK.S, "META");
      assert.match(cmd.input.UpdateExpression, /bookingSeq/);
      return { Attributes: { bookingSeq: { N: "1" } } };
    },
    putItem: (cmd) => {
      shownId = cmd.input.Item.SK.S;
      assert.equal(cmd.input.Item.PK.S, "STORE#gangnam-stay");
      assert.equal(cmd.input.Item.type.S, "booking");
      return {};
    },
  };
  const saved = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 3층 2호", slotKey: "1/5~1/6" });
  assert.equal(saved.id, "R1001");
  assert.equal(shownId, "BOOKING#R1001");
  assert.equal(saved.status, "확정");

  // 5) updateBooking → GetItem(BOOKING#R1001) + PutItem(SK=BOOKING#R1001, 갱신된 status)
  let putBooking = null;
  handler = {
    getItem: (cmd) => {
      assert.equal(cmd.input.Key.SK.S, "BOOKING#R1001");
      return { Item: bookingItem };
    },
    putItem: (cmd) => {
      putBooking = cmd.input.Item;
      assert.match(cmd.input.ConditionExpression, /attribute_exists/);
      return {};
    },
  };
  const updated = await repo.updateBooking("gangnam-stay", "R1001", { status: "사용 중" });
  assert.equal(updated.status, "사용 중");
  assert.equal(putBooking.PK.S, "STORE#gangnam-stay");
  assert.equal(putBooking.SK.S, "BOOKING#R1001");
  assert.equal(putBooking.status.S, "사용 중");
  assert.equal(JSON.parse(putBooking.data.S).status, "사용 중");

  // 6) updateStore → UpdateItem(PK=STORE#code, SK=META) + Query(응답용 예약 목록)
  handler = {
    getItem: () => ({ Item: metaItem }),
    query: () => ({ Items: [] }),
    updateItem: (cmd) => {
      assert.equal(cmd.input.Key.PK.S, "STORE#gangnam-stay");
      assert.equal(cmd.input.Key.SK.S, "META");
      assert.match(cmd.input.UpdateExpression, /#name = :name/);
      return {};
    },
  };
  const up = await repo.updateStore("gangnam-stay", {
    name: "강남 스테이 2호점",
    state: { ...HOTEL_STATE, cfgOverride: { pricePerNight: 150000 } },
  });
  assert.equal(up.name, "강남 스테이 2호점");
  assert.equal(up.state.cfgOverride.pricePerNight, 150000);
});

test("DynamoDB 저장소: 없는 가맹점은 NOT_FOUND", async () => {
  const client = { async send() { return { Item: undefined }; } };
  const repo = createDynamoRepository({ client, commands: fakeCommands(), tableName: "t" });
  assert.equal(await repo.getStore("nope"), null);
  await assert.rejects(() => repo.updateStore("nope", {}), (e) => e.code === "NOT_FOUND");
});
