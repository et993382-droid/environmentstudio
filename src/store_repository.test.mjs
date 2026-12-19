import test from "node:test";
import assert from "node:assert/strict";
import {
  STORES_KEY, StoreError, isValidStoreCode, storeCodeError, normalizeStoreCode, generateStoreCode,
  pinError, hashPin, verifyPin, createStoreRepository,
  LocalStoreRepository, RemoteStoreRepository,
} from "./store_repository.js";

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _dump: () => Object.fromEntries(map),
  };
}

const HOTEL_STATE = {
  text: "객실 예약 호텔. 30층에 층당 10개 객실. 1박 12만원…",
  yaml: "environment:\n  meta: { name: 호텔 객실 예약 시스템 }",
  cfgOverride: { pricePerNight: 120000 },
};

test("가맹점 코드 형식: 소문자·숫자·하이픈만 허용", () => {
  assert.equal(isValidStoreCode("gangnam-stay"), true);
  assert.equal(isValidStoreCode("store123"), true);
  assert.equal(isValidStoreCode("a1"), true);
  assert.equal(isValidStoreCode("Gangnam-Stay"), true); // 입력은 소문자로 정규화
  assert.equal(normalizeStoreCode("  Gangnam-Stay "), "gangnam-stay");
  assert.equal(isValidStoreCode("a"), false);             // 너무 짧음
  assert.equal(isValidStoreCode(""), false);
  assert.equal(isValidStoreCode("-abc"), false);
  assert.equal(isValidStoreCode("abc-"), false);
  assert.equal(isValidStoreCode("ab--c"), false);
  assert.equal(isValidStoreCode("강남-stay"), false);
  assert.equal(isValidStoreCode("gangnam_stay"), false);
  assert.equal(isValidStoreCode("a".repeat(31)), false);
  assert.match(storeCodeError("Gangnam Stay"), /소문자/);
});

test("가맹점 코드 자동 생성: 항상 규칙에 맞는 코드", () => {
  for (let i = 0; i < 20; i++) {
    const code = generateStoreCode("호텔 객실 예약 시스템");
    assert.equal(isValidStoreCode(code), true, code);
  }
  const withSeed = generateStoreCode("hotel reservation system");
  assert.equal(withSeed.startsWith("hotel-"), true, withSeed);
  assert.notEqual(generateStoreCode("hotel"), generateStoreCode("hotel")); // 무작위 꼬리
});

test("관리자 PIN: 해시 저장·검증, 원문 PIN은 저장하지 않음", async () => {
  assert.match(pinError("123"), /4자 이상/);
  assert.equal(pinError("1234"), "");
  const h1 = await hashPin("1234");
  const h2 = await hashPin("1234");
  assert.equal(h1.startsWith("pbkdf2$sha256$"), true);
  assert.notEqual(h1, h2); // salt가 달라 해시가 다름
  assert.equal(h1.includes("1234"), false);
  assert.equal(await verifyPin("1234", h1), true);
  assert.equal(await verifyPin("9999", h1), false);
  assert.equal(await verifyPin("1234", "not-a-hash"), false);
});

test("LocalStoreRepository: 개설 → 조회, PIN 해시 저장(원문 없음)", async () => {
  const storage = memStorage();
  const repo = new LocalStoreRepository(storage);
  const store = await repo.createStore({
    code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE,
  });
  assert.equal(store.code, "gangnam-stay");
  assert.equal(store.name, "강남 스테이");
  assert.equal(store.state.yaml, HOTEL_STATE.yaml);
  assert.equal("pinHash" in store, false);
  assert.equal("pin" in store, false);
  assert.deepEqual(store.bookings, []);

  // 원본 저장소(envstudio.stores.v1)에는 해시만 있고 원문 PIN은 없다
  const raw = JSON.parse(storage.getItem(STORES_KEY));
  assert.ok(raw.stores["gangnam-stay"]);
  assert.match(raw.stores["gangnam-stay"].pinHash, /^pbkdf2\$sha256\$/);
  assert.equal(storage.getItem(STORES_KEY).includes('"4821"'), false);

  const loaded = await repo.getStore("gangnam-stay");
  assert.deepEqual(loaded.state, HOTEL_STATE);
  assert.equal(await repo.getStore("no-such-store"), null);

  await assert.rejects(() => repo.createStore({ code: "gangnam-stay", name: "중복", pin: "1111", state: {} }),
    (e) => e instanceof StoreError && e.code === "CODE_TAKEN" && e.status === 409);
  await assert.rejects(() => repo.createStore({ code: "Bad Code", name: "x", pin: "1111", state: {} }),
    (e) => e.code === "INVALID_CODE");
  await assert.rejects(() => repo.createStore({ code: "good-code", name: "x", pin: "12", state: {} }),
    (e) => e.code === "INVALID_PIN");
});

test("LocalStoreRepository: 수정은 PIN 일치 시에만, 요금 설정 변경 반영", async () => {
  const repo = new LocalStoreRepository(memStorage());
  await repo.createStore({ code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE });

  await assert.rejects(() => repo.updateStore("gangnam-stay", { pin: "0000", patch: { name: "해킹" } }),
    (e) => e.code === "UNAUTHORIZED" && e.status === 401);
  await assert.rejects(() => repo.verifyAdminPin("gangnam-stay", "0000"), (e) => e.code === "UNAUTHORIZED");
  assert.equal((await repo.verifyAdminPin("gangnam-stay", "4821")).code, "gangnam-stay");
  await assert.rejects(() => repo.verifyAdminPin("missing", "4821"), (e) => e.code === "NOT_FOUND");

  const updated = await repo.updateStore("gangnam-stay", {
    pin: "4821",
    patch: {
      name: "강남 스테이 2호점",
      state: { ...HOTEL_STATE, cfgOverride: { pricePerNight: 150000, weekendRate: 1.3 } },
    },
  });
  assert.equal(updated.name, "강남 스테이 2호점");
  assert.equal(updated.state.cfgOverride.pricePerNight, 150000);
  assert.equal(updated.state.cfgOverride.weekendRate, 1.3);
  const loaded = await repo.getStore("gangnam-stay");
  assert.equal(loaded.state.cfgOverride.pricePerNight, 150000);
});

test("LocalStoreRepository: 예약 누적·상태 변경(PIN 규칙)·취소", async () => {
  const repo = new LocalStoreRepository(memStorage());
  await repo.createStore({ code: "gangnam-stay", name: "강남 스테이", pin: "4821", state: HOTEL_STATE });

  const b1 = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 3층 2호", slotKey: "1/5~1/6", quote: { finalAmount: 120000 } });
  assert.equal(b1.id, "R1001");
  assert.equal(b1.status, "확정");
  assert.ok(b1.createdAt > 0);
  const b2 = await repo.addBooking("gangnam-stay", { kind: "block", target: "객실 3층 2호", blockFrom: "1/10", blockTo: "1/12", note: "점검" });
  assert.equal(b2.id, "B1002");

  // 관리자 상태 변경(사용 중)은 PIN 필요
  await assert.rejects(() => repo.updateBooking("gangnam-stay", "R1001", { status: "사용 중" }), (e) => e.code === "UNAUTHORIZED");
  const updated = await repo.updateBooking("gangnam-stay", "R1001", { status: "사용 중" }, { pin: "4821" });
  assert.equal(updated.status, "사용 중");
  assert.equal((await repo.getStore("gangnam-stay")).bookings[0].status, "사용 중");

  // 손님 취소는 PIN 없이 허용
  const cancelled = await repo.updateBooking("gangnam-stay", "R1001", { status: "취소" });
  assert.equal(cancelled.status, "취소");

  await assert.rejects(() => repo.updateBooking("gangnam-stay", "R9999", { status: "취소" }), (e) => e.code === "NOT_FOUND");
  await assert.rejects(() => repo.addBooking("missing", { kind: "range" }), (e) => e.code === "NOT_FOUND");
});

test("가맹점 격리: 서로 다른 storeCode 의 설정·예약이 섞이지 않는다", async () => {
  const storage = memStorage();
  const repo = new LocalStoreRepository(storage);
  await repo.createStore({ code: "gangnam-stay", name: "강남 스테이", pin: "1111", state: HOTEL_STATE });
  await repo.createStore({
    code: "hongdae-house", name: "홍대 하우스", pin: "2222",
    state: { text: "게스트하우스", yaml: "environment:\n  meta: { name: 홍대 하우스 }", cfgOverride: { pricePerNight: 60000 } },
  });

  await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 3층 2호", slotKey: "1/5~1/6" });
  await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 4층 1호", slotKey: "1/7~1/8" });

  const a = await repo.getStore("gangnam-stay");
  const b = await repo.getStore("hongdae-house");
  assert.equal(a.bookings.length, 2);
  assert.equal(b.bookings.length, 0);
  assert.equal(a.name, "강남 스테이");
  assert.equal(b.name, "홍대 하우스");

  // 한쪽 가맹점 설정/PIN 변경이 다른 쪽에 영향 없음
  await repo.updateStore("hongdae-house", { pin: "2222", patch: { state: { cfgOverride: { pricePerNight: 70000 } } } });
  assert.equal((await repo.getStore("gangnam-stay")).state.cfgOverride.pricePerNight, 120000);
  assert.equal((await repo.getStore("hongdae-house")).state.cfgOverride.pricePerNight, 70000);
  await assert.rejects(() => repo.updateStore("hongdae-house", { pin: "1111", patch: {} }), (e) => e.code === "UNAUTHORIZED");
  // 홍대 하우스 예약 추가는 gangnam-stay 에 나타나지 않음
  await repo.addBooking("hongdae-house", { kind: "range", target: "1호실", slotKey: "2/1~2/2" });
  assert.equal((await repo.getStore("gangnam-stay")).bookings.length, 2);
  assert.equal((await repo.getStore("hongdae-house")).bookings.length, 1);

  // 저장소 재생성(새로고침) 후에도 유지
  const repo2 = new LocalStoreRepository(storage);
  assert.equal((await repo2.getStore("gangnam-stay")).bookings.length, 2);
  assert.equal((await repo2.listStores()).length, 2);
});

test("RemoteStoreRepository: REST 경로·메서드·본문, 404→null, 오류 매핑", async () => {
  const calls = [];
  const responses = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers });
    const r = responses.shift();
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  const repo = createStoreRepository({ apiBase: "https://api.example.com/", fetchImpl: fakeFetch });
  assert.ok(repo instanceof RemoteStoreRepository);
  assert.equal(repo.base, "https://api.example.com");

  responses.push({ status: 201, body: { store: { code: "gangnam-stay", name: "강남", state: HOTEL_STATE, bookings: [] } } });
  const created = await repo.createStore({ code: "Gangnam-Stay", name: "강남", pin: "4821", state: HOTEL_STATE });
  assert.equal(created.code, "gangnam-stay");
  assert.deepEqual(calls[0], {
    url: "https://api.example.com/stores", method: "POST",
    body: { code: "gangnam-stay", name: "강남", pin: "4821", state: HOTEL_STATE },
    headers: { "Content-Type": "application/json" },
  });

  responses.push({ status: 200, body: { store: { code: "gangnam-stay", bookings: [] } } });
  await repo.getStore("gangnam-stay");
  assert.equal(calls[1].method, "GET");
  assert.equal(calls[1].url, "https://api.example.com/stores/gangnam-stay");
  assert.equal(calls[1].body, undefined);

  responses.push({ status: 404, body: { error: "없음", code: "NOT_FOUND" } });
  assert.equal(await repo.getStore("unknown"), null);

  responses.push({ status: 200, body: { store: { code: "gangnam-stay", state: { cfgOverride: { pricePerNight: 130000 } } } } });
  const updated = await repo.updateStore("gangnam-stay", { pin: "4821", patch: { state: { cfgOverride: { pricePerNight: 130000 } } } });
  assert.equal(updated.state.cfgOverride.pricePerNight, 130000);
  assert.equal(calls[3].method, "PUT");
  assert.equal(calls[3].url, "https://api.example.com/stores/gangnam-stay");
  assert.deepEqual(calls[3].body, { pin: "4821", state: { cfgOverride: { pricePerNight: 130000 } } });

  responses.push({ status: 201, body: { booking: { id: "R1001", status: "확정" } } });
  const b = await repo.addBooking("gangnam-stay", { kind: "range", target: "객실 1층 1호" });
  assert.equal(b.id, "R1001");
  assert.equal(calls[4].method, "POST");
  assert.equal(calls[4].url, "https://api.example.com/stores/gangnam-stay/bookings");
  assert.deepEqual(calls[4].body.booking, { kind: "range", target: "객실 1층 1호" });

  responses.push({ status: 200, body: { booking: { id: "R1001", status: "사용 중" } } });
  const patched = await repo.updateBooking("gangnam-stay", "R1001", { status: "사용 중" }, { pin: "4821" });
  assert.equal(patched.status, "사용 중");
  assert.equal(calls[5].method, "PATCH");
  assert.equal(calls[5].url, "https://api.example.com/stores/gangnam-stay/bookings/R1001");
  assert.deepEqual(calls[5].body, { pin: "4821", patch: { status: "사용 중" } });

  responses.push({ status: 401, body: { error: "관리자 PIN이 맞지 않아요.", code: "UNAUTHORIZED" } });
  await assert.rejects(() => repo.verifyAdminPin("gangnam-stay", "0000"),
    (e) => e instanceof StoreError && e.code === "UNAUTHORIZED" && e.status === 401);
  assert.equal(calls[6].method, "PUT");
  assert.deepEqual(calls[6].body, { pin: "0000" });
});

test("createStoreRepository: API 주소 미설정이면 localStorage fallback", () => {
  const storage = memStorage();
  const repo = createStoreRepository({ apiBase: "", storage });
  assert.ok(repo instanceof LocalStoreRepository);
  assert.ok(createStoreRepository({ apiBase: "https://x" }) instanceof RemoteStoreRepository);
});
