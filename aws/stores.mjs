// Environment Studio — 가맹점(멀티테넌트) 백엔드 Lambda 핸들러 (Node.js 20+, ESM)
// ─────────────────────────────────────────────────────────────────────────
// API (API Gateway HTTP API → 이 Lambda):
//   POST   /stores                       가맹점 개설 { code, name, pin, state }
//   GET    /stores/{code}                가맹점 조회(공개, PIN 해시 제외)
//   PUT    /stores/{code}                가맹점 설정·설계 수정 { pin, name?, state? }  ← PIN 필요
//   POST   /stores/{code}/bookings       예약/신청 추가 { booking }
//   PATCH  /stores/{code}/bookings/{id}  예약 상태 변경 { pin?, patch } ← 관리자 변경은 PIN 필요, 손님 "취소"는 허용
//
// DynamoDB 단일 테이블 설계 (PK = STORE#{code}):
//   가맹점 메타 : PK=STORE#{code}, SK=META        (name, pinHash, state, bookingSeq, createdAt, updatedAt)
//   예약/신청   : PK=STORE#{code}, SK=BOOKING#{id} (id, data(JSON), status, createdAt)
//   → 가맹점 코드별로 PK 파티션이 달라 서로의 데이터가 완전히 격리된다.
//
// 환경변수:
//   STORE_TABLE   DynamoDB 테이블 이름 (기본 environmentstudio-stores)
//   ALLOW_ORIGIN  CORS 허용 오리진 (기본 *)
//
// 테스트에서는 createHandler({ repo }) 로 저장소를 주입해 AWS 없이 검증한다.

import crypto from "node:crypto";

/* ── 가맹점 코드·PIN 검증 (프론트 src/store_repository.js 와 같은 규칙/형식) ── */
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

export function normalizeStoreCode(input) {
  return String(input == null ? "" : input).trim().toLowerCase();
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

export function isValidStoreCode(input) {
  return storeCodeError(input) === "";
}

export function pinError(pin) {
  const s = String(pin == null ? "" : pin);
  if (!s) return "관리자 PIN을 입력하세요.";
  if (s.length < PIN_MIN) return `관리자 PIN은 ${PIN_MIN}자 이상이어야 해요.`;
  if (s.length > PIN_MAX) return `관리자 PIN은 ${PIN_MAX}자 이하로 입력하세요.`;
  if (/\s/.test(s)) return "관리자 PIN에는 공백을 넣을 수 없어요.";
  return "";
}

export function hashPin(pin, opts = {}) {
  const iterations = opts.iterations || PIN_ITERATIONS;
  const salt = opts.salt || crypto.randomBytes(16);
  const bits = crypto.pbkdf2Sync(String(pin), salt, iterations, 32, "sha256");
  return `${PIN_HASH_PREFIX}${iterations}$${salt.toString("base64")}$${bits.toString("base64")}`;
}

export function verifyPin(pin, storedHash) {
  try {
    if (typeof storedHash !== "string" || !storedHash.startsWith(PIN_HASH_PREFIX)) return false;
    const parts = storedHash.slice(PIN_HASH_PREFIX.length).split("$");
    if (parts.length !== 3) return false;
    const iterations = parseInt(parts[0], 10);
    if (!Number.isFinite(iterations) || iterations < 1) return false;
    const salt = Buffer.from(parts[1], "base64");
    const expected = Buffer.from(parts[2], "base64");
    const bits = crypto.pbkdf2Sync(String(pin), salt, iterations, expected.length || 32, "sha256");
    if (bits.length !== expected.length) return false;
    return crypto.timingSafeEqual(bits, expected);
  } catch (_) {
    return false;
  }
}

/* ── 입력 정리 ────────────────────────────────────────────── */
function sanitizeState(state) {
  const s = state && typeof state === "object" ? state : {};
  return {
    text: typeof s.text === "string" ? s.text : "",
    yaml: typeof s.yaml === "string" ? s.yaml : "",
    cfgOverride: s.cfgOverride && typeof s.cfgOverride === "object" ? s.cfgOverride : {},
  };
}

function patchNeedsPin(patch) {
  const p = patch && typeof patch === "object" ? patch : {};
  const keys = Object.keys(p);
  if (keys.length === 0) return true;
  if (keys.length === 1 && keys[0] === "status" && p.status === "취소") return false;
  return true;
}

/* ── DynamoDB 단일 테이블 저장소 ──────────────────────────── */
// 저수준(@aws-sdk/client-dynamodb) AttributeValue 로 직접 marshalling 한다.
function toAttr(v) {
  if (v === null || v === undefined) return { NULL: true };
  if (typeof v === "string") return { S: v };
  if (typeof v === "number") return { N: String(v) };
  if (typeof v === "boolean") return { BOOL: v };
  if (Array.isArray(v)) return { L: v.map(toAttr) };
  if (typeof v === "object") {
    const m = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) m[k] = toAttr(x);
    return { M: m };
  }
  return { S: String(v) };
}

function fromAttr(a) {
  if (!a) return null;
  if ("S" in a) return a.S;
  if ("N" in a) return Number(a.N);
  if ("BOOL" in a) return a.BOOL;
  if ("NULL" in a) return null;
  if ("L" in a) return (a.L || []).map(fromAttr);
  if ("M" in a) {
    const o = {};
    for (const [k, v] of Object.entries(a.M || {})) o[k] = fromAttr(v);
    return o;
  }
  return null;
}

function parseJson(v, fallback) {
  try {
    return v == null ? fallback : JSON.parse(v);
  } catch (_) {
    return fallback;
  }
}

// DynamoDB 아이템({속성명: AttributeValue})을 일반 객체로 되돌린다.
function unmarshallItem(item) {
  if (!item || typeof item !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(item)) out[k] = fromAttr(v);
  return out;
}

export function createDynamoRepository({ client, commands, tableName }) {
  const { GetItemCommand, PutItemCommand, UpdateItemCommand, QueryCommand } = commands;
  const table = tableName || "environmentstudio-stores";
  const pkOf = (code) => `STORE#${normalizeStoreCode(code)}`;
  const metaKey = (code) => ({ PK: { S: pkOf(code) }, SK: { S: "META" } });
  const bookingKey = (code, id) => ({ PK: { S: pkOf(code) }, SK: { S: `BOOKING#${id}` } });

  async function getMeta(code) {
    const out = await client.send(new GetItemCommand({ TableName: table, Key: metaKey(code) }));
    return out && out.Item ? unmarshallItem(out.Item) : null;
  }

  function metaToPublic(meta, bookings) {
    return {
      code: meta.code,
      name: meta.name,
      state: sanitizeState(parseJson(meta.state, {})),
      bookings,
      createdAt: meta.createdAt || null,
      updatedAt: meta.updatedAt || null,
    };
  }

  async function listBookingItems(code) {
    const items = [];
    let ExclusiveStartKey;
    do {
      const out = await client.send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
          ExpressionAttributeValues: { ":pk": { S: pkOf(code) }, ":sk": { S: "BOOKING#" } },
          ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
        })
      );
      for (const it of out.Items || []) items.push(unmarshallItem(it));
      ExclusiveStartKey = out.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }

  return {
    kind: "dynamo",

    async getStore(code) {
      const meta = await getMeta(code);
      if (!meta) return null;
      const items = await listBookingItems(code);
      const bookings = items
        .map((it) => parseJson(it.data, null))
        .filter(Boolean)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      return metaToPublic(meta, bookings);
    },

    async getPinHash(code) {
      const meta = await getMeta(code);
      return meta ? meta.pinHash || null : null;
    },

    async createStore({ code, name, pinHash, state }) {
      const norm = normalizeStoreCode(code);
      const now = Date.now();
      const item = {
        PK: { S: pkOf(norm) },
        SK: { S: "META" },
        type: { S: "store" },
        code: { S: norm },
        name: { S: String(name == null ? "" : name).trim() || norm },
        pinHash: { S: pinHash },
        state: { S: JSON.stringify(sanitizeState(state)) },
        bookingSeq: { N: "0" },
        createdAt: { N: String(now) },
        updatedAt: { N: String(now) },
      };
      try {
        await client.send(
          new PutItemCommand({
            TableName: table,
            Item: item,
            ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
          })
        );
      } catch (e) {
        if (e && (e.name === "ConditionalCheckFailedException" || /ConditionalCheckFailed/.test(String(e)))) {
          throw new StoreError(`가맹점 코드 '${norm}'은(는) 이미 사용 중이에요.`, "CODE_TAKEN", 409);
        }
        throw e;
      }
      return metaToPublic(unmarshallItem(item), []);
    },

    async updateStore(code, patch = {}) {
      const meta = await getMeta(code);
      if (!meta) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
      const nextState = sanitizeState(meta.state ? parseJson(meta.state, {}) : {});
      if (patch.state && typeof patch.state === "object") {
        if (typeof patch.state.text === "string") nextState.text = patch.state.text;
        if (typeof patch.state.yaml === "string") nextState.yaml = patch.state.yaml;
        if (patch.state.cfgOverride && typeof patch.state.cfgOverride === "object") nextState.cfgOverride = patch.state.cfgOverride;
      }
      const name = patch.name != null ? String(patch.name).trim() || meta.name : meta.name;
      const now = Date.now();
      await client.send(
        new UpdateItemCommand({
          TableName: table,
          Key: metaKey(code),
          ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
          UpdateExpression: "SET #name = :name, #state = :state, updatedAt = :updatedAt",
          ExpressionAttributeNames: { "#name": "name", "#state": "state" },
          ExpressionAttributeValues: {
            ":name": { S: name },
            ":state": { S: JSON.stringify(nextState) },
            ":updatedAt": { N: String(now) },
          },
        })
      );
      return {
        code: meta.code,
        name,
        state: nextState,
        bookings: [],
        createdAt: meta.createdAt || null,
        updatedAt: now,
      };
    },

    async addBooking(code, booking) {
      const norm = normalizeStoreCode(code);
      const now = Date.now();
      let seqOut;
      try {
        seqOut = await client.send(
          new UpdateItemCommand({
            TableName: table,
            Key: metaKey(norm),
            ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
            UpdateExpression: "SET bookingSeq = if_not_exists(bookingSeq, :zero) + :one, updatedAt = :now",
            ExpressionAttributeValues: { ":zero": { N: "0" }, ":one": { N: "1" }, ":now": { N: String(now) } },
            ReturnValues: "ALL_NEW",
          })
        );
      } catch (e) {
        if (e && (e.name === "ConditionalCheckFailedException" || /ConditionalCheckFailed/.test(String(e)))) {
          throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
        }
        throw e;
      }
      const seq = fromAttr((seqOut && seqOut.Attributes && seqOut.Attributes.bookingSeq) || { N: "1" }) || 1;
      const id = (booking.kind === "block" ? "B" : "R") + String(1000 + seq);
      const saved = {
        ...booking,
        id,
        createdAt: now,
        status: booking.status || "확정",
      };
      await client.send(
        new PutItemCommand({
          TableName: table,
          Item: {
            PK: { S: pkOf(norm) },
            SK: { S: `BOOKING#${id}` },
            type: { S: "booking" },
            id: { S: id },
            status: { S: String(saved.status) },
            data: { S: JSON.stringify(saved) },
            createdAt: { N: String(now) },
          },
        })
      );
      return saved;
    },

    async updateBooking(code, id, patch = {}) {
      const norm = normalizeStoreCode(code);
      const out = await client.send(
        new GetItemCommand({ TableName: table, Key: bookingKey(norm, id) })
      );
      const item = out && out.Item ? unmarshallItem(out.Item) : null;
      if (!item) throw new StoreError("예약을 찾을 수 없어요.", "NOT_FOUND", 404);
      const current = parseJson(item.data, { id });
      const updated = { ...current, ...patch };
      await client.send(
        new PutItemCommand({
          TableName: table,
          Item: {
            PK: { S: pkOf(norm) },
            SK: { S: `BOOKING#${id}` },
            type: { S: "booking" },
            id: { S: id },
            status: { S: String(updated.status || "확정") },
            data: { S: JSON.stringify(updated) },
            createdAt: { N: String(updated.createdAt || Date.now()) },
          },
          ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
        })
      );
      return updated;
    },
  };
}

/* ── HTTP 핸들러 ──────────────────────────────────────────── */
function getMethod(event) {
  return String(event?.requestContext?.http?.method || event?.httpMethod || "GET").toUpperCase();
}

function getPath(event) {
  const raw = String(event?.rawPath || event?.path || "/");
  const i = raw.indexOf("/stores");
  return i >= 0 ? raw.slice(i) : raw;
}

function parseBody(event) {
  if (!event || event.body == null || event.body === "") return {};
  let text = event.body;
  if (event.isBase64Encoded) {
    try {
      text = Buffer.from(String(text), "base64").toString("utf8");
    } catch (_) {}
  }
  if (typeof text === "object") return text;
  try {
    return JSON.parse(String(text));
  } catch (_) {
    throw new StoreError("요청 본문(JSON)을 읽을 수 없어요.", "BAD_REQUEST", 400);
  }
}

export function createHandler({ repo, allowOrigin } = {}) {
  return async function handle(event) {
    const origin = allowOrigin != null ? allowOrigin : process.env.ALLOW_ORIGIN || "*";
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,OPTIONS",
      "Content-Type": "application/json",
    };
    const json = (status, body) => ({
      statusCode: status,
      headers: cors,
      body: body === undefined ? "" : JSON.stringify(body),
    });

    const method = getMethod(event);
    if (method === "OPTIONS") return { statusCode: 204, headers: cors, body: "" };

    try {
      if (!repo) throw new StoreError("저장소가 설정되지 않았어요.", "NO_REPO", 500);
      const path = getPath(event);

      // /stores
      if (/^\/stores\/?$/.test(path)) {
        if (method !== "POST") return json(405, { error: "허용되지 않는 메서드예요.", code: "METHOD_NOT_ALLOWED" });
        const body = parseBody(event);
        const code = normalizeStoreCode(body.code);
        const codeErr = storeCodeError(code);
        if (codeErr) throw new StoreError(codeErr, "INVALID_CODE", 400);
        const pErr = pinError(body.pin);
        if (pErr) throw new StoreError(pErr, "INVALID_PIN", 400);
        const pinHash = hashPin(body.pin);
        const store = await repo.createStore({
          code,
          name: body.name != null && String(body.name).trim() ? String(body.name).trim() : code,
          pinHash,
          state: sanitizeState(body.state),
        });
        return json(201, { store });
      }

      // /stores/:code/bookings/:id
      let m = path.match(/^\/stores\/([^/]+)\/bookings\/([^/]+)\/?$/);
      if (m) {
        const code = normalizeStoreCode(decodeURIComponent(m[1]));
        const id = decodeURIComponent(m[2]);
        if (method !== "PATCH") return json(405, { error: "허용되지 않는 메서드예요.", code: "METHOD_NOT_ALLOWED" });
        const body = parseBody(event);
        const patch = body.patch && typeof body.patch === "object" ? body.patch : {};
        if (patchNeedsPin(patch)) {
          const hash = await repo.getPinHash(code);
          if (!hash) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
          if (!verifyPin(body.pin == null ? "" : body.pin, hash)) {
            throw new StoreError("관리자 PIN이 필요해요.", "UNAUTHORIZED", 401);
          }
        }
        const booking = await repo.updateBooking(code, id, patch, { pin: body.pin });
        return json(200, { booking });
      }

      // /stores/:code/bookings
      m = path.match(/^\/stores\/([^/]+)\/bookings\/?$/);
      if (m) {
        const code = normalizeStoreCode(decodeURIComponent(m[1]));
        if (method !== "POST") return json(405, { error: "허용되지 않는 메서드예요.", code: "METHOD_NOT_ALLOWED" });
        const body = parseBody(event);
        const booking = body.booking && typeof body.booking === "object" ? body.booking : null;
        if (!booking) throw new StoreError("예약 내용(booking)이 필요해요.", "BAD_REQUEST", 400);
        const saved = await repo.addBooking(code, booking);
        return json(201, { booking: saved });
      }

      // /stores/:code
      m = path.match(/^\/stores\/([^/]+)\/?$/);
      if (m) {
        const code = normalizeStoreCode(decodeURIComponent(m[1]));
        if (method === "GET") {
          const store = await repo.getStore(code);
          if (!store) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
          return json(200, { store });
        }
        if (method === "PUT") {
          const body = parseBody(event);
          const hash = await repo.getPinHash(code);
          if (!hash) throw new StoreError("가맹점을 찾을 수 없어요.", "NOT_FOUND", 404);
          if (!verifyPin(body.pin == null ? "" : body.pin, hash)) {
            throw new StoreError("관리자 PIN이 맞지 않아요.", "UNAUTHORIZED", 401);
          }
          const patch = {};
          if (body.name !== undefined) patch.name = body.name;
          if (body.state !== undefined) patch.state = sanitizeState(body.state);
          const store = await repo.updateStore(code, { pin: body.pin, patch });
          return json(200, { store });
        }
        return json(405, { error: "허용되지 않는 메서드예요.", code: "METHOD_NOT_ALLOWED" });
      }

      return json(404, { error: "없는 경로예요.", code: "NOT_FOUND" });
    } catch (e) {
      if (e && e.name === "StoreError") {
        return json(e.status || 400, { error: e.message, code: e.code });
      }
      return json(500, { error: "서버 오류: " + (e?.message || String(e)), code: "INTERNAL" });
    }
  };
}

/* ── Lambda 기본 진입점 (@aws-sdk/client-dynamodb 는 Lambda 런타임에 포함) ── */
let _defaultHandlerPromise = null;

export async function getDefaultHandler() {
  if (!_defaultHandlerPromise) {
    _defaultHandlerPromise = (async () => {
      const sdk = await import("@aws-sdk/client-dynamodb");
      const client = new sdk.DynamoDBClient({ region: process.env.AWS_REGION || "ap-northeast-2" });
      const repo = createDynamoRepository({
        client,
        commands: {
          GetItemCommand: sdk.GetItemCommand,
          PutItemCommand: sdk.PutItemCommand,
          UpdateItemCommand: sdk.UpdateItemCommand,
          QueryCommand: sdk.QueryCommand,
        },
        tableName: process.env.STORE_TABLE || "environmentstudio-stores",
      });
      return createHandler({ repo });
    })();
  }
  return _defaultHandlerPromise;
}

export const handler = async (event) => {
  try {
    const h = await getDefaultHandler();
    return await h(event);
  } catch (e) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": process.env.ALLOW_ORIGIN || "*" },
      body: JSON.stringify({ error: "서버 초기화 실패: " + (e?.message || String(e)), code: "INTERNAL" }),
    };
  }
};
