import type { PrivateLearningItemId } from "./types";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_TIMESTAMP = 2 ** 48 - 1;

export type ReaderClock = () => number;
export type ReaderRandomBytes = (length: number) => Uint8Array;

// REAL time only. Identifiers are provenance, never a schedule; the admin
// fast-forward offset is a review-selection lens (see ../clock.ts).
const systemClock: ReaderClock = Date.now;

function secureRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) {
    throw new Error("Secure randomness is unavailable for Reader ID creation");
  }
  return crypto.getRandomValues(bytes);
}

function encodeTimestamp(timestamp: number): string {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > MAX_TIMESTAMP) {
    throw new Error("Invalid Reader ULID timestamp");
  }
  let remaining = timestamp;
  const encoded = Array<string>(10);
  for (let index = encoded.length - 1; index >= 0; index -= 1) {
    encoded[index] = CROCKFORD[remaining % 32];
    remaining = Math.floor(remaining / 32);
  }
  return encoded.join("");
}

function encodeRandomness(bytes: Uint8Array): string {
  if (bytes.length !== 10) {
    throw new Error("Invalid Reader ULID randomness: expected 10 bytes");
  }
  let buffer = 0;
  let bits = 0;
  let encoded = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += CROCKFORD[(buffer >> bits) & 31];
      buffer &= (1 << bits) - 1;
    }
  }
  return encoded;
}

function ulid(
  timestamp: number | undefined,
  random: ReaderRandomBytes,
  clock: ReaderClock
): string {
  return encodeTimestamp(timestamp ?? clock()) + encodeRandomness(random(10));
}

export function createId(
  prefix: string,
  timestamp: number | undefined,
  random: ReaderRandomBytes = secureRandomBytes,
  clock: ReaderClock = systemClock
): string {
  return `${prefix}${ulid(timestamp, random, clock)}`;
}

function parseId(value: unknown, prefix: string, label: string): string {
  if (
    typeof value !== "string" ||
    !value.startsWith(prefix) ||
    !ULID_PATTERN.test(value.slice(prefix.length))
  ) {
    throw new Error(`Invalid ${label}: expected ${prefix}<ULID>`);
  }
  return value;
}

export function assertNeverCanonical(id: string): void {
  if (ULID_PATTERN.test(id) || /^nid(?:[-_:]|$)/i.test(id)) {
    throw new Error("Invalid private identity: canonical library identity is not allowed");
  }
}

export function createPrivateDocumentId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("doc_", timestamp, random, clock);
}
export function createDocumentRevisionId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("drev_", timestamp, random, clock);
}
export function createDocumentBlockId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("dblk_", timestamp, random, clock);
}
export function createPrivateSentenceId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("dsent_", timestamp, random, clock);
}
export function createTokenOccurrenceId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("docc_", timestamp, random, clock);
}
export function createTranslationArtifactId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("dtr_", timestamp, random, clock);
}
export function createPrivateLearningItemId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): PrivateLearningItemId {
  return createId("pli_", timestamp, random, clock) as PrivateLearningItemId;
}
export function createPrivatePackId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("pack_", timestamp, random, clock);
}
export function createPrivateStudyEventId(timestamp?: number, random: ReaderRandomBytes = secureRandomBytes, clock: ReaderClock = systemClock): string {
  return createId("pevt_", timestamp, random, clock);
}

export const parsePrivateDocumentId = (value: unknown): string => parseId(value, "doc_", "private document ID");
export const parseDocumentRevisionId = (value: unknown): string => parseId(value, "drev_", "document revision ID");
export const parseDocumentBlockId = (value: unknown): string => parseId(value, "dblk_", "document block ID");
export const parsePrivateSentenceId = (value: unknown): string => parseId(value, "dsent_", "private sentence ID");
export const parseTokenOccurrenceId = (value: unknown): string => parseId(value, "docc_", "token occurrence ID");
export const parseTranslationArtifactId = (value: unknown): string => parseId(value, "dtr_", "translation artifact ID");
export const parsePrivateLearningItemId = (value: unknown): PrivateLearningItemId =>
  parseId(value, "pli_", "private learning item ID") as PrivateLearningItemId;
export const parsePrivatePackId = (value: unknown): string => parseId(value, "pack_", "private pack ID");
export const parsePrivateStudyEventId = (value: unknown): string => parseId(value, "pevt_", "private study event ID");
