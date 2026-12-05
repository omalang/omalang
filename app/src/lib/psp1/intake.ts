import { ENVELOPE_FIELDS, checkBody } from "./envelope";
import { instantMs } from "./eventSchema";
import { CTX_RE, DEVICE_RE, SUPPORTED_PV } from "./serverChecks";

export type Scope = { ch: string; ctx: string };

export type IntakeResult =
  | { ok: true }
  | {
      ok: false;
      quarantine: "reader_failed" | "scope_mismatch";
      check: "I1" | "I2" | "I3" | "I4" | "I5";
    };

const NUMBER_FIELDS: ReadonlySet<string> = new Set([
  "pv",
  "v",
  "seq",
  "ev",
  "bytes",
]);

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ISO_UTC_RE =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const KIND_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ENC_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const LOWER_TIMESTAMP_MS = 1577836800000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function readerFailed(check: "I1" | "I2" | "I3" | "I4"): IntakeResult {
  return { ok: false, quarantine: "reader_failed", check };
}

function hasEnvelopeStructure(rec: Record<string, unknown>): boolean {
  for (const field of ENVELOPE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(rec, field)) {
      return false;
    }
    const expectedType = NUMBER_FIELDS.has(field) ? "number" : "string";
    if (typeof rec[field] !== expectedType) {
      return false;
    }
  }
  return true;
}

function hasEnvelopeShapes(rec: Record<string, unknown>): boolean {
  if (!isSafeNonNegativeInt(rec.pv) || !SUPPORTED_PV.includes(rec.pv)) {
    return false;
  }
  if (!isSafeNonNegativeInt(rec.v) || rec.v !== 1) {
    return false;
  }
  if (rec.ch !== "events" && rec.ch !== "texts") {
    return false;
  }
  if (!CTX_RE.test(rec.ctx as string)) {
    return false;
  }
  if (!ULID_RE.test(rec.id as string)) {
    return false;
  }
  if (!DEVICE_RE.test(rec.device as string)) {
    return false;
  }
  if (!isSafeNonNegativeInt(rec.seq)) {
    return false;
  }
  if (!ISO_UTC_RE.test(rec.ts as string)) {
    return false;
  }
  if (!KIND_RE.test(rec.kind as string)) {
    return false;
  }
  if (!isSafeNonNegativeInt(rec.ev) || rec.ev < 1) {
    return false;
  }
  if (!ENC_RE.test(rec.enc as string)) {
    return false;
  }
  if (!isSafeNonNegativeInt(rec.bytes)) {
    return false;
  }
  if (!SHA256_RE.test(rec.sha256 as string)) {
    return false;
  }
  return true;
}

export function intake(rec: unknown, scope: Scope): IntakeResult {
  if (!isPlainObject(rec) || !hasEnvelopeStructure(rec)) {
    return readerFailed("I1");
  }

  if (!hasEnvelopeShapes(rec)) {
    return readerFailed("I2");
  }

  const tsMs = instantMs(rec.ts as string);
  if (tsMs === null || tsMs < LOWER_TIMESTAMP_MS) {
    return readerFailed("I3");
  }

  const bodyProblem = checkBody({
    ch: rec.ch as "events" | "texts",
    enc: rec.enc as string,
    bytes: rec.bytes as number,
    sha256: rec.sha256 as string,
    body: rec.body as string,
  });
  if (bodyProblem !== null) {
    return readerFailed("I4");
  }

  if (rec.ch !== scope.ch || rec.ctx !== scope.ctx) {
    return { ok: false, quarantine: "scope_mismatch", check: "I5" };
  }

  return { ok: true };
}

export function tupleEligible(r: IntakeResult): boolean {
  if (r.ok) {
    return true;
  }
  return r.check !== "I1" && r.check !== "I2";
}
