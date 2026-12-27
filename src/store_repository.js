// 가맹점(멀티테넌트) 저장소 추상화
// ─────────────────────────────────────────────────────────────
// · VITE_STORE_API_BASE 가 설정돼 있으면 원격 REST API(RemoteStoreRepository)를 사용한다.
//     POST   /stores                      가맹점 개설
//     GET    /stores/:code                가맹점 조회(공개)
//     PUT    /stores/:code                가맹점 설정·설계 수정(PIN 필요)
//     POST   /stores/:code/bookings       예약/신청 추가
//     PATCH  /stores/:code/bookings/:id   예약 상태 변경(관리자 변경은 PIN 필요, 손님 취소 허용)
// · 미설정(정적 S3/CloudFront 환경)이면 localStorage 멀티테넌트 저장소(LocalStoreRepository)로
//   자동 fallback 해서 즉시 데모·테스트가 가능하다. 저장 키: envstudio.stores.v1
//
// 저장 구조(localStorage):
// {
//   "v": 1,
//   "stores": {
//     "gangnam-stay": {
//       code, name, pinHash, state: { text, yaml, cfgOverride },
//       bookings: [...], createdAt, updatedAt
//     }
//   }
// }
// 가맹점 코드(storeCode) 별로 레코드가 완전히 분리되어 서로의 데이터가 섞이지 않는다.
import {
  patchNeedsPin, normalizeStatus, isCancelledStatus, validateBookingCandidate,
  buildBlockedSlot, normalizeBlockedSlotList, patchTouchesSchedule,
} from "../aws/booking_ops.mjs";

export { patchNeedsPin };
export const STORES_KEY = "envstudio.stores.v1";
export const STORE_CODE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const STORE_CODE_MIN = 2;
export const STORE_CODE_MAX = 30;
export const PIN_MIN = 4;
export const PIN_MAX = 32;
export const PIN_HASH_PREFIX = "pbkdf2$sha256$";
export const PIN_ITERATIONS = 100000;

export class StoreError extends Error {
  constructor(message, code = "STORE_ERROR", status = 400) {
    super(message);
    this.name = "StoreError";
    this.code = code;
    this.status = status;
  }
}

/* ── 가맹점 코드 ──────────────────────────────────────────── */
export function normalizeStoreCode(input) {
  return String(input == null ? "" : input).trim().toLowerCase();
}

export function isValidStoreCode(input) {
  const code = normalizeStoreCode(input);
  if (code.length < STORE_CODE_MIN || code.length > STORE_CODE_MAX) return false;
  return STORE_CODE_RE.test(code);
}

export function storeCodeError(input) {
  const code = normalizeStoreCode(input);
  if (!code) return "가맹점 코드를 입력하세요.";
  if (code.length < STORE_CODE_MIN || code.length > STORE_CODE_MAX)
    return `가맹점 코드는 ${STORE_CODE_MIN}~${STORE_CODE_MAX}자로 입력하세요.`;
  if (!STORE_CODE_RE.test(code))
    return "가맹점 코드는 영문 소문자·숫자·하이픈(-)만 쓸 수 있어요. (예: gangnam-stay)";
  return "";
}

const CODE_WORDS_A = ["cozy", "sunny", "green", "warm", "happy", "urban", "quiet", "bright", "blue", "slow"];
const CODE_WORDS_B = ["stay", "room", "store", "place", "house", "spot", "desk", "hall", "hub", "care"];

// 자동 생성: 이름/도메인에 영문 단어가 있으면 앞에 붙이고, 뒤에 짧은 무작위 꼬리를 붙인다.
export function generateStoreCode(seed = "") {
  const words = String(seed == null ? "" : seed)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .split("-")
    .filter((w) => w && !["environment", "studio", "system", "env", "app"].includes(w));
  const rnd = () => {
    try {
      const a = new Uint8Array(4);
      if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(a);
      else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
      return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
    } catch (_) {
      return Math.floor(Math.random() * 1679616).toString(36).padStart(4, "0");
    }
  };
  const tail = rnd().slice(0, 4);
  let base = "";
  if (words.length > 0) {
    const w = words.find((x) => x.length >= 2 && x.length <= 12);
    if (w) base = w;
  }
  if (!base) {
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    base = `${pick(CODE_WORDS_A)}-${pick(CODE_WORDS_B)}`;
  }
  let code = `${base}-${tail}`;
  if (code.length > STORE_CODE_MAX) code = code.slice(0, STORE_CODE_MAX).replace(/-+$/, "");
  return code;
}

/* ── 관리자 PIN ───────────────────────────────────────────── */
export function pinError(pin) {
  const s = String(pin == null ? "" : pin);
  if (!s) return "관리자 PIN을 입력하세요.";
  if (s.length < PIN_MIN) return `관리자 PIN은 ${PIN_MIN}자 이상이어야 해요.`;
  if (s.length > PIN_MAX) return `관리자 PIN은 ${PIN_MAX}자 이하로 입력하세요.`;
  if (/\s/.test(s)) return "관리자 PIN에는 공백을 넣을 수 없어요.";
  return "";
}

function toB64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromB64(b64) {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function randomBytes(n) {
  const a = new Uint8Array(n);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256);
  return a;
}

async function pbkdf2Bits(pin, salt, iterations) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new StoreError("이 환경에서는 암호화(PBKDF2)를 사용할 수 없어요.", "NO_CRYPTO", 500);
  const enc = new TextEncoder();
  const key = await subtle.importKey("raw", enc.encode(String(pin)), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256
  );
  return new Uint8Array(bits);
}

// 반환 형식: pbkdf2$sha256$<iterations>$<saltB64>$<hashB64>
// AWS 핸들러(aws/stores.mjs)의 node:crypto 해시와 같은 형식이라 상호 검증이 가능하다.
export async function hashPin(pin, opts = {}) {
  const iterations = opts.iterations || PIN_ITERATIONS;
  const salt = opts.salt || randomBytes(16);
  const bits = await pbkdf2Bits(pin, salt, iterations);
  return `${PIN_HASH_PREFIX}${iterations}$${toB64(salt)}$${toB64(bits)}`;
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPin(pin, storedHash) {
  try {
    if (typeof storedHash !== "string" || !storedHash.startsWith(PIN_HASH_PREFIX)) return false;
    const rest = storedHash.slice(PIN_HASH_PREFIX.length);
    const parts = rest.split("$");
    if (parts.length !== 3) return false;
    const iterations = parseInt(parts[0], 10);
    if (!Number.isFinite(iterations) || iterations < 1) return false;
    const salt = fromB64(parts[1]);
    const expected = fromB64(parts[2]);
    const bits = await pbkdf2Bits(pin, salt, iterations);
    return timingSafeEqualBytes(bits, expected);
  } catch (_) {
    return false;
  }
}

/* ── 공통 헬퍼 ────────────────────────────────────────────── */
function defaultStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof localStorage !== "undefined") return localStorage;
  } catch (_) {}
  return null;
}

function emptyDb() {
  return { v: 1, stores: {} };
}

function cloneJson(v) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch (_) {
    return v;
  }
}

function normalizeState(state) {
  const s = state && typeof state === "object" ? state : {};
  return {
    text: typeof s.text === "string" ? s.text : "",
    yaml: typeof s.yaml === "string" ? s.yaml : "",
    cfgOverride: s.cfgOverride && typeof s.cfgOverride === "object" ? cloneJson(s.cfgOverride) : {},
  };
}

function publicRecord(rec) {
  return {
    code: rec.code,
    name: rec.name,
    address: rec.address || "",
    state: cloneJson(rec.state || normalizeState()),
    bookings: Array.isArray(rec.bookings) ? cloneJson(rec.bookings) : [],
    blockedSlots: Array.isArray(rec.blockedSlots) ? cloneJson(rec.blockedSlots) : [],
    createdAt: rec.createdAt || null,
    updatedAt: rec.updatedAt || null,
  };
}

function nextBookingId(list, kind) {
  return (kind === "block" ? "B" : "R") + String(1001 + (Array.isArray(list) ? list.length : 0));
}

/* ── localStorage 멀티테넌트 저장소 ───────────────────────── */
export class LocalStoreRepository {
  constructor(storage) {
    this.storage = storage === undefined ? defaultStorage() : storage;
    this.kind = "local";
  }

  _read() {
    try {
      const raw = this.storage && this.storage.getItem(STORES_KEY);
      if (!raw) return emptyDb();
      const db = JSON.parse(raw);
      if (!db || typeof db !== "object" || !db.stores || typeof db.stores !== "object") return emptyDb();
      return { v: 1, stores: db.stores };
    } catch (_) {
      return emptyDb();
    }
  }

  _write(db) {
    if (!this.storage) throw new StoreError("브라우저 저장소(localStorage)를 쓸 수 없어요.", "NO_STORAGE", 500);
    this.storage.setItem(STORES_KEY, JSON.stringify({ v: 1, stores: db.stores }));
  }

  async listStores() {
    const db = this._read();
    return Object.values(db.stores)
      .map((r) => ({ code: r.code, name: r.name, updatedAt: r.updatedAt || null }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async createStore({ code, name, pin, pinHash, state, address }) {
    const norm = normalizeStoreCode(code);
    const codeErr = storeCodeError(norm);
    if (codeErr) throw new StoreError(codeErr, "INVALID_CODE", 400);
    if (!pinHash) {
      const pErr = pinError(pin);
      if (pErr) throw new StoreError(pErr, "INVALID_PIN", 400);
    }
    const db = this._read();
    if (db.stores[norm]) throw new StoreError(`가맹점 코드 '${norm}'은(는) 이미 사용 중이에요.`, "CODE_TAKEN", 409);
    const now = Date.now();
    const record = {
      code: norm,
      name: String(name == null ? "" : name).trim() || norm,
      address: String(address == null ? "" : address).trim(),
      pinHash: pinHash || (await hashPin(pin)),
      state: normalizeState(state),
      bookings: [],
      blockedSlots: [],
      createdAt: now,
      updatedAt: now,
    };
    db.stores[norm] = record;
    this._write(db);
    return publicRecord(record);
  }

  _record(code) {
    const norm = normalizeStoreCode(code);
    const db = this._read();
    return { db, norm, record: db.stores[norm] || null };
  }

  async getStore(code) {
    const { record } = this._record(code);
    return record ? publicRecord(record) : null;
  }

  async getPinHash(code) {
    const { record } = this._record(code);
    return record ? record.pinHash || null : null;
  }

  async verifyAdminPin(code, pin) {
    const { record } = this._record(code);
    if (!record) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    const ok = await verifyPin(pin, record.pinHash);
    if (!ok) throw new StoreError("관리자 PIN이 맞지 않아요.", "UNAUTHORIZED", 401);
    return publicRecord(record);
  }

  async updateStore(code, { pin, patch } = {}) {
    const { db, norm, record } = this._record(code);
    if (!record) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    const ok = await verifyPin(pin, record.pinHash);
    if (!ok) throw new StoreError("관리자 PIN이 맞지 않아요.", "UNAUTHORIZED", 401);
    const p = patch && typeof patch === "object" ? patch : {};
    if (p.name != null) record.name = String(p.name).trim() || record.name;
    if (p.address != null) record.address = String(p.address).trim().slice(0, 200);
    if (p.blockedSlots !== undefined) record.blockedSlots = normalizeBlockedSlotList(p.blockedSlots);
    if (p.state && typeof p.state === "object") {
      const incoming = p.state;
      const merged = { ...record.state };
      if (typeof incoming.text === "string") merged.text = incoming.text;
      if (typeof incoming.yaml === "string") merged.yaml = incoming.yaml;
      if (incoming.cfgOverride && typeof incoming.cfgOverride === "object") merged.cfgOverride = cloneJson(incoming.cfgOverride);
      record.state = normalizeState(merged);
    }
    record.updatedAt = Date.now();
    db.stores[norm] = record;
    this._write(db);
    return publicRecord(record);
  }

  async addBooking(code, booking) {
    const { db, norm, record } = this._record(code);
    if (!record) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    if (!booking || typeof booking !== "object") throw new StoreError("예약 내용이 없어요.", "BAD_REQUEST", 400);
    const list = Array.isArray(record.bookings) ? record.bookings : [];
    const createdAt = Date.now();
    const b = {
      ...cloneJson(booking),
      id: nextBookingId(list, booking.kind),
      createdAt,
      status: normalizeStatus(booking.status) || "확정",
    };
    const check = validateBookingCandidate(list, record.blockedSlots || [], b, { now: createdAt });
    if (!check.ok) throw new StoreError(check.message, check.code, 409);
    list.push(b);
    record.bookings = list;
    record.updatedAt = createdAt;
    db.stores[norm] = record;
    this._write(db);
    return cloneJson(b);
  }

  async updateBooking(code, id, patch, opts = {}) {
    const { db, norm, record } = this._record(code);
    if (!record) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    const list = Array.isArray(record.bookings) ? record.bookings : [];
    const idx = list.findIndex((b) => b.id === id);
    if (idx < 0) throw new StoreError("예약을 찾을 수 없어요.", "NOT_FOUND", 404);
    const p = patch && typeof patch === "object" ? patch : {};
    const current = list[idx];
    // 기간 차단(block)의 해제·변경은 손님 취소 규칙을 적용하지 않고 관리자 PIN을 요구한다.
    const needsPin = patchNeedsPin(p) || (current.kind === "block" && "status" in p);
    if (needsPin) {
      const ok = await verifyPin(opts.pin, record.pinHash);
      if (!ok) throw new StoreError("관리자 PIN이 필요해요.", "UNAUTHORIZED", 401);
    }
    const clean = cloneJson(p);
    if ("status" in clean) clean.status = normalizeStatus(clean.status);
    const updated = { ...current, ...clean };
    const reviving = isCancelledStatus(current.status) && !isCancelledStatus(updated.status);
    if (!isCancelledStatus(updated.status) && updated.kind !== "block" && (patchTouchesSchedule(clean) || reviving)) {
      const check = validateBookingCandidate(list, record.blockedSlots || [], updated, { now: Date.now(), ignoreId: id });
      if (!check.ok) throw new StoreError(check.message, check.code, 409);
    }
    list[idx] = updated;
    record.bookings = list;
    record.updatedAt = Date.now();
    db.stores[norm] = record;
    this._write(db);
    return cloneJson(updated);
  }

  async _updateBlockedSlots(code, pin, mutate) {
    const { db, norm, record } = this._record(code);
    if (!record) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    const ok = await verifyPin(pin, record.pinHash);
    if (!ok) throw new StoreError("관리자 PIN이 필요해요.", "UNAUTHORIZED", 401);
    const cur = Array.isArray(record.blockedSlots) ? record.blockedSlots : [];
    record.blockedSlots = normalizeBlockedSlotList(mutate(cur));
    record.updatedAt = Date.now();
    db.stores[norm] = record;
    this._write(db);
    return publicRecord(record);
  }

  // 관리자 휴무·차단 추가 (특정 날짜 / 매주 요일 / 시간대)
  async addBlockedSlot(code, input, opts = {}) {
    const { record } = this._record(code);
    if (!record) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    const ok = await verifyPin(opts.pin, record.pinHash);
    if (!ok) throw new StoreError("관리자 PIN이 필요해요.", "UNAUTHORIZED", 401);
    let slot;
    try {
      slot = buildBlockedSlot(input, { now: Date.now(), existing: record.blockedSlots || [] });
    } catch (e) {
      throw new StoreError(e?.message || "차단 설정을 만들 수 없어요.", "INVALID_BLOCK", 400);
    }
    return this._updateBlockedSlots(code, opts.pin, (cur) => [...cur, slot]);
  }

  async removeBlockedSlot(code, id, opts = {}) {
    const { record } = this._record(code);
    if (!record) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    const cur = Array.isArray(record.blockedSlots) ? record.blockedSlots : [];
    if (!cur.some((s) => s && s.id === id)) throw new StoreError("차단 설정을 찾을 수 없어요.", "NOT_FOUND", 404);
    return this._updateBlockedSlots(code, opts.pin, (list) => list.filter((s) => !s || s.id !== id));
  }
}

/* ── 원격 REST API 저장소 ─────────────────────────────────── */
export class RemoteStoreRepository {
  constructor(apiBase, fetchImpl) {
    this.base = String(apiBase || "").replace(/\/+$/, "");
    this.fetchImpl = fetchImpl || (typeof fetch !== "undefined" ? fetch.bind(globalThis) : null);
    this.kind = "remote";
  }

  async _request(method, path, body) {
    if (!this.fetchImpl) throw new StoreError("fetch를 사용할 수 없어요.", "NO_FETCH", 500);
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, init);
    } catch (e) {
      throw new StoreError("가맹점 서버에 연결하지 못했어요. " + (e?.message || ""), "NETWORK", 0);
    }
    let data = null;
    try {
      data = await res.json();
    } catch (_) {}
    if (!res.ok) {
      const code = (data && data.code) || (res.status === 401 ? "UNAUTHORIZED" : res.status === 404 ? "NOT_FOUND" : res.status === 409 ? "CODE_TAKEN" : "STORE_ERROR");
      throw new StoreError((data && data.error) || `요청에 실패했어요 (${res.status}).`, code, res.status);
    }
    return data || {};
  }

  async listStores() {
    return [];
  }

  async createStore({ code, name, pin, state, address }) {
    const body = { code: normalizeStoreCode(code), name, pin, state };
    if (address != null) body.address = address;
    const d = await this._request("POST", "/stores", body);
    return d.store;
  }

  async getStore(code) {
    try {
      const d = await this._request("GET", `/stores/${encodeURIComponent(code)}`);
      return d.store || null;
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  async verifyAdminPin(code, pin) {
    // PUT /stores/:code 를 변경 없이 PIN 확인 용도로 호출한다.
    const d = await this._request("PUT", `/stores/${encodeURIComponent(code)}`, { pin });
    return d.store;
  }

  async updateStore(code, { pin, patch } = {}) {
    const p = patch && typeof patch === "object" ? patch : {};
    const body = { pin };
    if (p.name !== undefined) body.name = p.name;
    if (p.address !== undefined) body.address = p.address;
    if (p.blockedSlots !== undefined) body.blockedSlots = p.blockedSlots;
    if (p.state !== undefined) body.state = p.state;
    const d = await this._request("PUT", `/stores/${encodeURIComponent(code)}`, body);
    return d.store;
  }

  // 차단 추가/삭제 — 원격 API 에서는 현재 가맹점을 읽어 목록을 고친 뒤 PUT 으로 저장한다.
  async addBlockedSlot(code, input, opts = {}) {
    const store = await this.getStore(code);
    if (!store) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    let slot;
    try {
      slot = buildBlockedSlot(input, { now: Date.now(), existing: store.blockedSlots || [] });
    } catch (e) {
      throw new StoreError(e?.message || "차단 설정을 만들 수 없어요.", "INVALID_BLOCK", 400);
    }
    const next = [...(store.blockedSlots || []), slot];
    return this.updateStore(code, { pin: opts.pin, patch: { blockedSlots: next } });
  }

  async removeBlockedSlot(code, id, opts = {}) {
    const store = await this.getStore(code);
    if (!store) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
    const cur = store.blockedSlots || [];
    if (!cur.some((s) => s && s.id === id)) throw new StoreError("차단 설정을 찾을 수 없어요.", "NOT_FOUND", 404);
    const next = cur.filter((s) => !s || s.id !== id);
    return this.updateStore(code, { pin: opts.pin, patch: { blockedSlots: next } });
  }

  async addBooking(code, booking) {
    const d = await this._request("POST", `/stores/${encodeURIComponent(code)}/bookings`, { booking });
    return d.booking;
  }

  async updateBooking(code, id, patch, opts = {}) {
    const d = await this._request(
      "PATCH",
      `/stores/${encodeURIComponent(code)}/bookings/${encodeURIComponent(id)}`,
      { pin: opts.pin, patch }
    );
    return d.booking;
  }
}

export function createStoreRepository({ apiBase, storage, fetchImpl } = {}) {
  const base = String(apiBase || "").trim();
  if (base) return new RemoteStoreRepository(base, fetchImpl);
  return new LocalStoreRepository(storage);
}
