import { serverPut } from "./serverChecks";
import type { Tuple } from "./serverChecks";
import type { Envelope } from "./envelope";
import type {
  Backend,
  CursorKind,
  ErrorBody,
  GetQuery,
  GetResponse,
  PutResponse,
  PutResult,
} from "./backend";

export type StoredRecord = {
  pos?: string;
  record: Envelope;
};

export type MemoryBackendOptions = {
  cursorKind: CursorKind;
  nowMs: number;
  stored?: StoredRecord[];
  setCursor?: string;
};

export type MemorySeedOptions = {
  cursorKind?: CursorKind;
  nowMs?: number;
  stored?: StoredRecord[];
  setCursor?: string;
};

export type MemoryBackendSnapshot = {
  cursorKind: CursorKind;
  nowMs: number;
  stored: StoredRecord[];
  setCursor: string;
};

export type MemoryBackend = Backend & {
  seed(opts?: MemorySeedOptions): void;
  snapshot(): MemoryBackendSnapshot;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: unknown, key: string): boolean {
  return isObject(value) && Object.prototype.hasOwnProperty.call(value, key);
}

function requireOwn(value: unknown, key: string, label: string): unknown {
  if (!hasOwn(value, key)) {
    throw new TypeError(`${label} is missing own property ${key}`);
  }
  return (value as Record<string, unknown>)[key];
}

function cloneStored(item: unknown): StoredRecord {
  if (!isObject(item)) {
    throw new TypeError("stored wrapper must be an object");
  }
  const recordValue = requireOwn(item, "record", "stored wrapper");
  if (!isObject(recordValue)) {
    throw new TypeError("stored record must be an object");
  }
  for (const key of ["ch", "ctx", "device", "id"]) {
    const field = requireOwn(recordValue, key, "stored record");
    if (typeof field !== "string") {
      throw new TypeError(`stored record property ${key} must be a string`);
    }
  }

  const clone: StoredRecord = { record: recordValue as Envelope };
  if (hasOwn(item, "pos")) {
    const pos = (item as Record<string, unknown>).pos;
    if (pos !== undefined) {
      if (typeof pos !== "string") {
        throw new TypeError("stored wrapper pos must be a string");
      }
      clone.pos = pos;
    }
  }
  return clone;
}

function cloneStoredList(value: unknown, label: string): StoredRecord[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array`);
  }
  return value.map((item) => cloneStored(item));
}

function badRequest(detail: string): ErrorBody {
  return { error: "bad_request", detail };
}

function checkGetQuery(q: unknown): ErrorBody | null {
  if (!isObject(q)) {
    return badRequest("get query must be an object");
  }
  for (const key of ["pv", "ch", "ctx", "limit"]) {
    if (!hasOwn(q, key)) {
      return badRequest(`get query is missing own property ${key}`);
    }
  }
  if (hasOwn(q, "after")) {
    const after = q.after;
    if (after !== undefined && typeof after !== "string") {
      return badRequest("get query after must be a string when present");
    }
  }

  const pv = q.pv;
  if (typeof pv !== "number" || !Number.isSafeInteger(pv) || pv < 0) {
    return badRequest("get query pv is invalid");
  }
  const ch = q.ch;
  if (ch !== "events" && ch !== "texts") {
    return badRequest("get query ch is invalid");
  }
  if (typeof q.ctx !== "string") {
    return badRequest("get query ctx is invalid");
  }
  const limit = q.limit;
  if (
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  ) {
    return badRequest("get query limit is invalid");
  }
  return null;
}

function positionOf(item: StoredRecord): string | undefined {
  return hasOwn(item, "pos") && typeof item.pos === "string"
    ? item.pos
    : undefined;
}

function normalizeDecimal(value: string): string {
  if (!/^[0-9]+$/.test(value)) {
    return "0";
  }
  const normalized = value.replace(/^0+(?=\d)/, "");
  return normalized === "" ? "0" : normalized;
}

function compareDecimal(a: string, b: string): number {
  const left = normalizeDecimal(a);
  const right = normalizeDecimal(b);
  if (left.length !== right.length) {
    return left.length < right.length ? -1 : 1;
  }
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function incrementDecimal(value: string): string {
  const chars = normalizeDecimal(value).split("");
  let carry = 1;
  for (let i = chars.length - 1; i >= 0 && carry > 0; i -= 1) {
    const digit = chars[i].charCodeAt(0) - 48 + carry;
    chars[i] = String(digit % 10);
    carry = Math.floor(digit / 10);
  }
  if (carry > 0) {
    chars.unshift("1");
  }
  return chars.join("");
}

function maxPosition(stored: StoredRecord[]): string {
  let max = "0";
  for (const item of stored) {
    const pos = positionOf(item);
    if (pos !== undefined && compareDecimal(pos, max) > 0) {
      max = normalizeDecimal(pos);
    }
  }
  return max;
}

function compareStoredByPos(a: StoredRecord, b: StoredRecord): number {
  return compareDecimal(positionOf(a) ?? "0", positionOf(b) ?? "0");
}

export function makeMemoryBackend(opts: MemoryBackendOptions): MemoryBackend {
  if (!isObject(opts)) {
    throw new TypeError("options must be an object");
  }
  const cursorKindValue = requireOwn(opts, "cursorKind", "options");
  if (cursorKindValue !== "prefix" && cursorKindValue !== "full_set") {
    throw new TypeError("options.cursorKind must be prefix or full_set");
  }
  const cursorKind: CursorKind = cursorKindValue;
  const nowMsValue = requireOwn(opts, "nowMs", "options");
  if (typeof nowMsValue !== "number" || !Number.isFinite(nowMsValue)) {
    throw new TypeError("options.nowMs must be a finite number");
  }
  let cursorKindState: CursorKind = cursorKind;
  let nowMs = nowMsValue;
  let stored: StoredRecord[] = [];
  if (hasOwn(opts, "stored")) {
    const storedValue = (opts as Record<string, unknown>).stored;
    if (storedValue !== undefined) {
      stored = cloneStoredList(storedValue, "options.stored");
    }
  }
  let setCursor = "0";
  if (hasOwn(opts, "setCursor")) {
    const setCursorValue = (opts as Record<string, unknown>).setCursor;
    if (setCursorValue !== undefined) {
      if (typeof setCursorValue !== "string") {
        throw new TypeError("options.setCursor must be a string");
      }
      setCursor = setCursorValue;
    }
  }
  const usedSetCursors = new Set<string>();
  usedSetCursors.add(setCursor);
  let setCursorCounter = 0;

  function lookup(tuple: Tuple): Envelope | undefined {
    for (const item of stored) {
      const record = item.record;
      if (
        hasOwn(record, "ctx") &&
        record.ctx === tuple.ctx &&
        hasOwn(record, "ch") &&
        record.ch === tuple.ch &&
        hasOwn(record, "device") &&
        record.device === tuple.device &&
        hasOwn(record, "id") &&
        record.id === tuple.id
      ) {
        return record;
      }
    }
    return undefined;
  }

  function nextSetCursor(): string {
    let candidate = "";
    do {
      setCursorCounter += 1;
      candidate = `set-${setCursorCounter}`;
    } while (usedSetCursors.has(candidate));
    usedSetCursors.add(candidate);
    return candidate;
  }

  function recordMatchesScope(record: Envelope, q: GetQuery): boolean {
    return (
      hasOwn(record, "ch") &&
      hasOwn(record, "ctx") &&
      record.ch === q.ch &&
      record.ctx === q.ctx
    );
  }

  function put(text: string): PutResponse | ErrorBody {
    const result = serverPut(text, nowMs, lookup);

    if (!result.ok) {
      const body: ErrorBody = { error: result.code };
      if (result.detail !== undefined) {
        body.detail = result.detail;
      }
      return body;
    }

    const results: PutResult[] = result.results.map(
      (entry, index) => ({ index, ...entry }) as PutResult,
    );

    let acceptedAny = false;
    let nextPos = cursorKindState === "prefix" ? maxPosition(stored) : "0";

    for (let i = 0; i < result.results.length; i += 1) {
      if (result.results[i].outcome !== "accepted") {
        continue;
      }
      const record = result.request.records[i] as Envelope;
      acceptedAny = true;
      if (cursorKindState === "prefix") {
        nextPos = incrementDecimal(nextPos);
        stored.push({ pos: nextPos, record });
      } else {
        stored.push({ record });
      }
    }

    let infoCursor: string | null;
    if (cursorKindState === "prefix") {
      infoCursor = maxPosition(stored);
    } else {
      infoCursor = null;
      if (acceptedAny) {
        setCursor = nextSetCursor();
      }
    }

    return { results, info_cursor: infoCursor };
  }

  function get(q: GetQuery): GetResponse | ErrorBody {
    const queryError = checkGetQuery(q);
    if (queryError !== null) {
      return queryError;
    }

    if (cursorKindState === "full_set") {
      const cursor = setCursor;
      if (
        hasOwn(q, "after") &&
        typeof q.after === "string" &&
        q.after === cursor
      ) {
        return { records: [], cursor, caughtUp: true };
      }

      const records: Envelope[] = [];
      for (const item of stored) {
        const record = item.record;
        if (recordMatchesScope(record, q)) {
          records.push(record);
        }
      }
      return { records, cursor, caughtUp: true };
    }

    const hasAfter = hasOwn(q, "after") && typeof q.after === "string";
    const afterCursor = hasAfter ? (q.after as string) : "0";
    const items: StoredRecord[] = [];

    for (const item of stored) {
      const record = item.record;
      if (!recordMatchesScope(record, q)) {
        continue;
      }
      const pos = positionOf(item);
      if (pos === undefined) {
        continue;
      }
      if (compareDecimal(pos, afterCursor) > 0) {
        items.push(item);
      }
    }

    items.sort(compareStoredByPos);
    const page = items.slice(0, q.limit);
    const records = page.map((item) => item.record);
    const last = page[page.length - 1];
    const cursor =
      records.length === 0 || last === undefined
        ? afterCursor
        : positionOf(last) ?? afterCursor;

    return {
      records,
      cursor,
      caughtUp: records.length < q.limit,
    };
  }

  function seed(next: MemorySeedOptions = {}): void {
    if (!isObject(next)) {
      throw new TypeError("seed options must be an object");
    }

    if (hasOwn(next, "cursorKind")) {
      const value = (next as Record<string, unknown>).cursorKind;
      if (value !== undefined) {
        if (value !== "prefix" && value !== "full_set") {
          throw new TypeError("seed.cursorKind must be prefix or full_set");
        }
        cursorKindState = value;
      }
    }

    if (hasOwn(next, "nowMs")) {
      const value = (next as Record<string, unknown>).nowMs;
      if (value !== undefined) {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new TypeError("seed.nowMs must be a finite number");
        }
        nowMs = value;
      }
    }

    if (hasOwn(next, "stored")) {
      const value = (next as Record<string, unknown>).stored;
      if (value !== undefined) {
        stored = cloneStoredList(value, "seed.stored");
      }
    }

    if (hasOwn(next, "setCursor")) {
      const value = (next as Record<string, unknown>).setCursor;
      if (value !== undefined) {
        if (typeof value !== "string") {
          throw new TypeError("seed.setCursor must be a string");
        }
        setCursor = value;
        usedSetCursors.add(value);
      }
    }
  }

  function snapshot(): MemoryBackendSnapshot {
    return {
      cursorKind: cursorKindState,
      nowMs,
      stored: stored.map(cloneStored),
      setCursor,
    };
  }

  return {
    get cursorKind() {
      return cursorKindState;
    },
    put,
    get,
    seed,
    snapshot,
  };
}
