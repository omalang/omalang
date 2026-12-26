import { intake } from "./intake";
import type { Scope } from "./intake";
import { decryptBody, sha256Hex, utf8Encode } from "./envelope";
import type { CipherRegistry } from "./ciphers";
import { TEST_CIPHERS } from "./ciphers";
import {
  COMPLETE_KINDS,
  instantMs,
  readComplete,
} from "./eventSchema";
import type { EnvelopeView } from "./eventSchema";
import { PARTIAL_KINDS, readPartial } from "./eventSchemaPartial";

export type QuarantineClass =
  | "server_rejected"
  | "local_invalid"
  | "reader_failed"
  | "inner_mismatch"
  | "undecryptable"
  | "scope_mismatch"
  | "conflict_lost";

export type IncomingState =
  | "validated_replay"
  | "preserved_skipped"
  | `quarantined:${QuarantineClass}`;

export type Triple = { ch: string; kind: string; ev: number };

export const DEFAULT_TRIPLES: readonly Triple[] = [
  ...COMPLETE_KINDS.map((kind): Triple => ({ ch: "events", kind, ev: 1 })),
  ...PARTIAL_KINDS.map((kind): Triple => ({ ch: "events", kind, ev: 1 })),
  { ch: "texts", kind: "text_put", ev: 1 },
  { ch: "texts", kind: "text_tombstone", ev: 1 },
];

const COMPLETE_KIND_SET: ReadonlySet<string> = new Set(COMPLETE_KINDS);
const PARTIAL_KIND_SET: ReadonlySet<string> = new Set(PARTIAL_KINDS);

const ISO_UTC_RE =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tripleKeyParts(ch: string, kind: string, ev: number): string {
  return JSON.stringify([ch, kind, ev]);
}

function tripleKey(t: Triple): string {
  return tripleKeyParts(t.ch, t.kind, t.ev);
}

export function readerVersion(
  triples: readonly Triple[],
  rulesTag = "psp1-r6",
): string {
  const unique = new Map<string, Triple>();
  for (const t of triples) {
    unique.set(tripleKey(t), { ch: t.ch, kind: t.kind, ev: t.ev });
  }

  const sorted = [...unique.values()].sort((a, b) => {
    if (a.ch !== b.ch) {
      return a.ch < b.ch ? -1 : 1;
    }
    if (a.kind !== b.kind) {
      return a.kind < b.kind ? -1 : 1;
    }
    if (a.ev !== b.ev) {
      return a.ev < b.ev ? -1 : 1;
    }
    return 0;
  });

  const canonical = JSON.stringify({
    format: "psp1-reader-version",
    rulesTag,
    triples: sorted.map((t) => [t.ch, t.kind, t.ev]),
  });

  return `rv1:${sha256Hex(utf8Encode(canonical))}`;
}

function quarantined(q: QuarantineClass): IncomingState {
  return `quarantined:${q}` as IncomingState;
}

function utf8ByteLength(s: string): number | null {
  try {
    return utf8Encode(s).length;
  } catch {
    return null;
  }
}

function validTextId(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const length = utf8ByteLength(value);
  return length !== null && length >= 1 && length <= 128;
}

function validFormat(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const length = utf8ByteLength(value);
  return length !== null && length >= 1 && length <= 64;
}

function validTitle(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const length = utf8ByteLength(value);
  return length !== null && length <= 512;
}

function validateText(kind: string, payload: Record<string, unknown>): boolean {
  if (kind === "text_put") {
    if (!hasOwn(payload, "text_id") || !validTextId(payload.text_id)) {
      return false;
    }
    if (!hasOwn(payload, "language") || typeof payload.language !== "string") {
      return false;
    }
    if (!hasOwn(payload, "format") || !validFormat(payload.format)) {
      return false;
    }
    if (hasOwn(payload, "title") && !validTitle(payload.title)) {
      return false;
    }
    if (!hasOwn(payload, "doc")) {
      return false;
    }
    return true;
  }

  if (kind === "text_tombstone") {
    if (!hasOwn(payload, "text_id") || !validTextId(payload.text_id)) {
      return false;
    }
    if (!hasOwn(payload, "deleted_at")) {
      return false;
    }
    const deletedAt = payload.deleted_at;
    if (
      typeof deletedAt !== "string" ||
      !ISO_UTC_RE.test(deletedAt) ||
      instantMs(deletedAt) === null
    ) {
      return false;
    }
    return true;
  }

  return false;
}

export type Reader = {
  version: string;
  read(rec: unknown, scope: Scope): { state: IncomingState; stamp: string };
};

export function makeReader(opts?: {
  triples?: readonly Triple[];
  ciphers?: CipherRegistry;
  rulesTag?: string;
}): Reader {
  const triples = opts?.triples ?? DEFAULT_TRIPLES;
  const ciphers = opts?.ciphers ?? TEST_CIPHERS;
  const rulesTag = opts?.rulesTag ?? "psp1-r6";
  const version = readerVersion(triples, rulesTag);
  const knownTriples = new Set(triples.map(tripleKey));

  return {
    version,
    read(rec, scope) {
      const stamp = version;

      const intakeResult = intake(rec, scope);
      if (!intakeResult.ok) {
        return { state: quarantined(intakeResult.quarantine), stamp };
      }

      const env = rec as Record<string, unknown>;
      const ch = env.ch as string;
      const kind = env.kind as string;
      const ev = env.ev as number;

      if (!knownTriples.has(tripleKeyParts(ch, kind, ev))) {
        return { state: "preserved_skipped", stamp };
      }

      const decrypted = decryptBody(
        { enc: env.enc as string, body: env.body as string },
        ciphers,
      );
      if (!decrypted.ok) {
        return { state: quarantined("undecryptable"), stamp };
      }

      let payload: unknown;
      try {
        const payloadText = new TextDecoder("utf-8", { fatal: true }).decode(
          decrypted.payload,
        );
        payload = JSON.parse(payloadText);
      } catch {
        return { state: quarantined("reader_failed"), stamp };
      }

      if (!isPlainObject(payload)) {
        return { state: quarantined("reader_failed"), stamp };
      }

      if (ch === "events") {
        const innerChecks: ReadonlyArray<readonly [string, string]> = [
          ["id", env.id as string],
          ["ts", env.ts as string],
          ["type", kind],
          ["device", env.device as string],
        ];

        for (const [field, expected] of innerChecks) {
          if (!hasOwn(payload, field) || payload[field] !== expected) {
            return { state: quarantined("inner_mismatch"), stamp };
          }
        }

        const view: EnvelopeView = {
          kind,
          ts: env.ts as string,
          device: env.device as string,
        };

        let state: IncomingState;
        if (COMPLETE_KIND_SET.has(kind)) {
          state = readComplete(view, payload);
        } else if (PARTIAL_KIND_SET.has(kind)) {
          state = readPartial(view, payload);
        } else {
          state = quarantined("reader_failed");
        }
        return { state, stamp };
      }

      if (ch === "texts") {
        const ok = validateText(kind, payload);
        return {
          state: ok ? "validated_replay" : quarantined("reader_failed"),
          stamp,
        };
      }

      return { state: quarantined("reader_failed"), stamp };
    },
  };
}
