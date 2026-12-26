import { ENVELOPE_FIELDS, checkBody } from "./envelope";
import type { Envelope } from "./envelope";
import { instantMs } from "./eventSchema";

export type RequestCode =
  | "bad_request"
  | "unsupported_pv"
  | "too_large"
  | "too_many_records";

export type RecordResult =
  | { outcome: "accepted" }
  | { outcome: "duplicate" }
  | { outcome: "rejected"; reason: string }
  | { outcome: "conflict"; reason: string; keeper: Envelope };

export type Tuple = {
  ctx: string;
  ch: string;
  device: string;
  id: string;
};

export type KeeperLookup = (t: Tuple) => Envelope | undefined;

export type PutRequest = {
  pv: number;
  ch: "events" | "texts";
  ctx: string;
  device: string;
  records: unknown[];
};

export const SUPPORTED_PV: readonly number[] = [1];

export const CAPS = {
  events: { requestBytes: 1048576, records: 500 },
  texts: { requestBytes: 4718592, records: 50 },
} as const;

export const MAX_REQUEST_BYTES = 4718592;

export const CTX_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const DEVICE_RE = /^[A-Za-z0-9_-]{1,128}$/;

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ISO_UTC_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const KIND_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ENC_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

const REQUEST_KEYS = new Set(["pv", "ch", "ctx", "device", "records"]);
const NUMBER_FIELDS = new Set<string>(["pv", "v", "seq", "ev", "bytes"]);
const ENVELOPE_FIELD_SET = new Set<string>(ENVELOPE_FIELDS);

const LOWER_TIMESTAMP_MS = 1577836800000;
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function hasInvalidString(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c === 0) {
      return true;
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function containsInvalidString(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === "string") {
      if (hasInvalidString(current)) {
        return true;
      }
      continue;
    }
    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        stack.push(current[i]);
      }
      continue;
    }
    if (isPlainObject(current)) {
      for (const key of Object.keys(current)) {
        if (hasInvalidString(key)) {
          return true;
        }
        stack.push(current[key]);
      }
    }
  }
  return false;
}

function scopeFieldEqual(
  rec: Record<string, unknown>,
  name: string,
  expected: unknown,
): boolean {
  return (
    Object.prototype.hasOwnProperty.call(rec, name) &&
    typeof rec[name] === typeof expected &&
    rec[name] === expected
  );
}

function tupleKey(tuple: Tuple): string {
  return JSON.stringify([tuple.ctx, tuple.ch, tuple.device, tuple.id]);
}

export function requestBytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function preflight(
  text: string,
):
  | { ok: true; request: PutRequest }
  | { ok: false; code: RequestCode; detail?: string } {
  const bytes = requestBytes(text);
  if (bytes > MAX_REQUEST_BYTES) {
    return { ok: false, code: "too_large" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, code: "bad_request" };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, code: "bad_request" };
  }

  const keys = Object.keys(parsed);
  if (keys.length !== REQUEST_KEYS.size) {
    return { ok: false, code: "bad_request" };
  }
  for (const key of keys) {
    if (!REQUEST_KEYS.has(key)) {
      return { ok: false, code: "bad_request" };
    }
  }
  for (const key of REQUEST_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) {
      return { ok: false, code: "bad_request" };
    }
  }

  const pv = parsed.pv;
  if (
    typeof pv !== "number" ||
    !Number.isSafeInteger(pv) ||
    pv < 0 ||
    !SUPPORTED_PV.includes(pv)
  ) {
    return { ok: false, code: "unsupported_pv" };
  }

  const chValue = parsed.ch;
  if (chValue !== "events" && chValue !== "texts") {
    return { ok: false, code: "bad_request" };
  }
  const ch = chValue as "events" | "texts";

  const ctxValue = parsed.ctx;
  if (typeof ctxValue !== "string" || !CTX_RE.test(ctxValue)) {
    return { ok: false, code: "bad_request" };
  }
  const ctx = ctxValue;

  const deviceValue = parsed.device;
  if (typeof deviceValue !== "string" || !DEVICE_RE.test(deviceValue)) {
    return { ok: false, code: "bad_request" };
  }
  const device = deviceValue;

  const recordsValue = parsed.records;
  if (!Array.isArray(recordsValue)) {
    return { ok: false, code: "bad_request" };
  }
  const records = recordsValue as unknown[];

  const cap = CAPS[ch];
  if (bytes > cap.requestBytes) {
    return { ok: false, code: "too_large" };
  }
  if (records.length > cap.records) {
    return { ok: false, code: "too_many_records" };
  }

  const request: PutRequest = {
    pv,
    ch,
    ctx,
    device,
    records,
  };

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (
      !isPlainObject(rec) ||
      !scopeFieldEqual(rec, "pv", pv) ||
      !scopeFieldEqual(rec, "ch", ch) ||
      !scopeFieldEqual(rec, "ctx", ctx) ||
      !scopeFieldEqual(rec, "device", device)
    ) {
      return {
        ok: false,
        code: "bad_request",
        detail: `event ${i}: scope mismatch`,
      };
    }
  }

  for (const key of Object.keys(parsed)) {
    if (hasInvalidString(key)) {
      return { ok: false, code: "bad_request" };
    }
    if (key === "records") {
      continue;
    }
    if (containsInvalidString(parsed[key])) {
      return { ok: false, code: "bad_request" };
    }
  }

  for (let i = 0; i < records.length; i += 1) {
    if (containsInvalidString(records[i])) {
      return {
        ok: false,
        code: "bad_request",
        detail: `event ${i}: invalid string`,
      };
    }
  }

  return { ok: true, request };
}

export function checkRecord(
  rec: Record<string, unknown>,
  i: number,
  ch: "events" | "texts",
  nowMs: number,
): { outcome: "rejected"; reason: string } | null {
  const reject = (reason: string): {
    outcome: "rejected";
    reason: string;
  } => ({
    outcome: "rejected",
    reason: `event ${i}: ${reason}`,
  });

  for (const field of ENVELOPE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(rec, field)) {
      return reject(`missing field ${field}`);
    }
    const expectedType = NUMBER_FIELDS.has(field) ? "number" : "string";
    if (typeof rec[field] !== expectedType) {
      return reject(`invalid ${field}`);
    }
  }

  for (const key of Object.keys(rec)) {
    if (!ENVELOPE_FIELD_SET.has(key)) {
      return reject(`unknown envelope key ${key}`);
    }
  }

  if (rec.v !== 1) {
    return reject("unsupported envelope version");
  }

  if (!isNonNegativeSafeInteger(rec.pv)) {
    return reject("invalid pv");
  }
  if (!isNonNegativeSafeInteger(rec.v)) {
    return reject("invalid v");
  }
  if (rec.ch !== "events" && rec.ch !== "texts") {
    return reject("invalid ch");
  }
  if (!CTX_RE.test(rec.ctx as string)) {
    return reject("invalid ctx");
  }
  if (!ULID_RE.test(rec.id as string)) {
    return reject("invalid id");
  }
  if (!DEVICE_RE.test(rec.device as string)) {
    return reject("invalid device");
  }
  if (!isNonNegativeSafeInteger(rec.seq)) {
    return reject("invalid seq");
  }
  if (!ISO_UTC_RE.test(rec.ts as string)) {
    return reject("invalid ts");
  }
  if (!KIND_RE.test(rec.kind as string)) {
    return reject("invalid kind");
  }
  const ev = rec.ev;
  if (!isNonNegativeSafeInteger(ev) || ev < 1) {
    return reject("invalid ev");
  }
  if (!ENC_RE.test(rec.enc as string)) {
    return reject("invalid enc");
  }
  if (!isNonNegativeSafeInteger(rec.bytes)) {
    return reject("invalid bytes");
  }
  if (!SHA256_RE.test(rec.sha256 as string)) {
    return reject("invalid sha256");
  }

  const tsMs = instantMs(rec.ts as string);
  if (tsMs === null) {
    return reject("invalid timestamp");
  }
  if (tsMs < LOWER_TIMESTAMP_MS || tsMs > nowMs + FORTY_EIGHT_HOURS_MS) {
    return reject("timestamp out of range");
  }

  const bodyProblem = checkBody({
    ch,
    enc: rec.enc as string,
    bytes: rec.bytes as number,
    sha256: rec.sha256 as string,
    body: rec.body as string,
  });
  if (bodyProblem !== null) {
    return reject(bodyProblem);
  }

  return null;
}

export function sameFields(a: Envelope, b: Envelope): boolean {
  for (const field of ENVELOPE_FIELDS) {
    if (a[field] !== b[field]) {
      return false;
    }
  }
  return true;
}

export function serverPut(
  text: string,
  nowMs: number,
  lookup: KeeperLookup,
  opts?: { preflightOnly?: boolean },
):
  | { ok: false; code: RequestCode; detail?: string }
  | { ok: true; request: PutRequest; results: RecordResult[] } {
  const pre = preflight(text);
  if (!pre.ok) {
    return pre.detail === undefined
      ? { ok: false, code: pre.code }
      : { ok: false, code: pre.code, detail: pre.detail };
  }

  const request = pre.request;
  const results: Array<RecordResult | undefined> = new Array(
    request.records.length,
  );
  const passed: number[] = [];

  for (let i = 0; i < request.records.length; i += 1) {
    const rec = request.records[i] as Record<string, unknown>;
    const rejection = checkRecord(rec, i, request.ch, nowMs);
    if (rejection !== null) {
      results[i] = rejection;
    } else {
      passed.push(i);
    }
  }

  if (opts?.preflightOnly === true) {
    for (const i of passed) {
      results[i] = { outcome: "accepted" };
    }
    return { ok: true, request, results: results as RecordResult[] };
  }

  const acceptedByTuple = new Map<string, Envelope>();

  for (const i of passed) {
    const record = request.records[i] as unknown as Envelope;
    const tuple: Tuple = {
      ctx: record.ctx,
      ch: record.ch,
      device: record.device,
      id: record.id,
    };
    const key = tupleKey(tuple);

    let keeper = lookup(tuple);
    if (keeper === undefined) {
      keeper = acceptedByTuple.get(key);
    }

    if (keeper === undefined) {
      results[i] = { outcome: "accepted" };
      acceptedByTuple.set(key, record);
    } else if (sameFields(record, keeper)) {
      results[i] = { outcome: "duplicate" };
    } else {
      results[i] = {
        outcome: "conflict",
        reason: `event ${i}: changed content under existing id`,
        keeper,
      };
    }
  }

  return { ok: true, request, results: results as RecordResult[] };
}
