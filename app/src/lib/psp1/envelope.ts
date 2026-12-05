import type { CipherRegistry } from "./ciphers";

export const ENVELOPE_FIELDS = [
  "pv",
  "v",
  "ch",
  "ctx",
  "id",
  "device",
  "seq",
  "ts",
  "kind",
  "ev",
  "enc",
  "bytes",
  "sha256",
  "body",
] as const;

export type Envelope = {
  pv: number;
  v: number;
  ch: string;
  ctx: string;
  id: string;
  device: string;
  seq: number;
  ts: string;
  kind: string;
  ev: number;
  enc: string;
  bytes: number;
  sha256: string;
  body: string;
};

export function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i += 1) {
    let cp = s.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      } else {
        throw new TypeError("unpaired surrogate");
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      throw new TypeError("unpaired surrogate");
    }

    if (cp <= 0x7f) {
      out.push(cp);
    } else if (cp <= 0x7ff) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp <= 0xffff) {
      out.push(
        0xe0 | (cp >> 12),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
  0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

function compress(
  h: Uint32Array,
  block: Uint8Array,
  offset: number,
  w: Uint32Array,
): void {
  for (let i = 0; i < 16; i += 1) {
    const j = offset + i * 4;
    w[i] =
      ((block[j]! << 24) |
        (block[j + 1]! << 16) |
        (block[j + 2]! << 8) |
        block[j + 3]!) >>>
      0;
  }

  for (let i = 16; i < 64; i += 1) {
    const w15 = w[i - 15]!;
    const w2 = w[i - 2]!;
    const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
    const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
    w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
  }

  let a = h[0]!;
  let b = h[1]!;
  let c = h[2]!;
  let d = h[3]!;
  let e = h[4]!;
  let f = h[5]!;
  let g = h[6]!;
  let hh = h[7]!;

  for (let i = 0; i < 64; i += 1) {
    const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = ((e & f) ^ (~e & g)) >>> 0;
    const temp1 = (hh + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
    const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
    const temp2 = (s0 + maj) >>> 0;

    hh = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  h[0] = (h[0]! + a) >>> 0;
  h[1] = (h[1]! + b) >>> 0;
  h[2] = (h[2]! + c) >>> 0;
  h[3] = (h[3]! + d) >>> 0;
  h[4] = (h[4]! + e) >>> 0;
  h[5] = (h[5]! + f) >>> 0;
  h[6] = (h[6]! + g) >>> 0;
  h[7] = (h[7]! + hh) >>> 0;
}

export function sha256Hex(bytes: Uint8Array): string {
  const h = new Uint32Array([
    0x6a09e667,
    0xbb67ae85,
    0x3c6ef372,
    0xa54ff53a,
    0x510e527f,
    0x9b05688c,
    0x1f83d9ab,
    0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const len = bytes.length;
  const full = len - (len % 64);

  for (let offset = 0; offset < full; offset += 64) {
    compress(h, bytes, offset, w);
  }

  const rem = len % 64;
  const tailLen = rem < 56 ? 64 : 128;
  const tail = new Uint8Array(tailLen);
  tail.set(bytes.subarray(full));
  tail[rem] = 0x80;

  const bitLen = len * 8;
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen - hi * 0x100000000;
  const n = tailLen;

  tail[n - 8] = (hi >>> 24) & 0xff;
  tail[n - 7] = (hi >>> 16) & 0xff;
  tail[n - 6] = (hi >>> 8) & 0xff;
  tail[n - 5] = hi & 0xff;
  tail[n - 4] = (lo >>> 24) & 0xff;
  tail[n - 3] = (lo >>> 16) & 0xff;
  tail[n - 2] = (lo >>> 8) & 0xff;
  tail[n - 1] = lo & 0xff;

  for (let offset = 0; offset < tailLen; offset += 64) {
    compress(h, tail, offset, w);
  }

  let out = "";
  for (let i = 0; i < 8; i += 1) {
    out += h[i]!.toString(16).padStart(8, "0");
  }
  return out;
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const n = ((b0 << 16) | (b1 << 8) | b2) >>> 0;

    out += BASE64_ALPHABET[(n >>> 18) & 63];
    out += BASE64_ALPHABET[(n >>> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(n >>> 6) & 63] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[n & 63] : "=";
  }
  return out;
}

function b64Value(code: number): number {
  if (code >= 65 && code <= 90) {
    return code - 65;
  }
  if (code >= 97 && code <= 122) {
    return code - 97 + 26;
  }
  if (code >= 48 && code <= 57) {
    return code - 48 + 52;
  }
  if (code === 43) {
    return 62;
  }
  return 63;
}

export function base64DecodeCanonical(s: string): Uint8Array | null {
  if (!BASE64_RE.test(s)) {
    return null;
  }

  const padding = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - padding);
  let pos = 0;

  for (let i = 0; i < s.length; i += 4) {
    const c0 = b64Value(s.charCodeAt(i));
    const c1 = b64Value(s.charCodeAt(i + 1));
    const c2 = s.charCodeAt(i + 2) === 61 ? 0 : b64Value(s.charCodeAt(i + 2));
    const c3 = s.charCodeAt(i + 3) === 61 ? 0 : b64Value(s.charCodeAt(i + 3));

    out[pos++] = ((c0 << 2) | (c1 >> 4)) & 0xff;
    if (s.charCodeAt(i + 2) !== 61) {
      out[pos++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
    }
    if (s.charCodeAt(i + 3) !== 61) {
      out[pos++] = ((c2 & 0x03) << 6) | c3;
    }
  }

  if (base64Encode(out) !== s) {
    return null;
  }
  return out;
}

function hasInvalidNoneText(s: string): boolean {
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

export function decodeBody(enc: string, body: string): Uint8Array | null {
  if (enc === "none") {
    if (hasInvalidNoneText(body)) {
      return null;
    }
    return utf8Encode(body);
  }
  return base64DecodeCanonical(body);
}

export type BodyCheck =
  | null
  | "invalid body encoding"
  | "body too large"
  | "body size mismatch"
  | "body hash mismatch";

export const BODY_CAP = {
  events: 16384,
  texts: 3145728,
} as const;

export function checkBody(
  rec: Pick<Envelope, "ch" | "enc" | "bytes" | "sha256" | "body">,
): BodyCheck {
  const decoded = decodeBody(rec.enc, rec.body);
  if (decoded === null) {
    return "invalid body encoding";
  }

  if (rec.ch !== "events" && rec.ch !== "texts") {
    throw new TypeError("invalid channel");
  }
  const cap = BODY_CAP[rec.ch];
  if (decoded.length > cap) {
    return "body too large";
  }

  if (decoded.length !== rec.bytes) {
    return "body size mismatch";
  }

  if (sha256Hex(decoded) !== rec.sha256) {
    return "body hash mismatch";
  }

  return null;
}

const NUMBER_FIELDS: ReadonlySet<string> = new Set([
  "pv",
  "v",
  "seq",
  "ev",
  "bytes",
]);

export function encodeEnvelope(rec: Envelope): string {
  const parts: string[] = [];
  for (const field of ENVELOPE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(rec, field)) {
      throw new Error(`missing field ${field}`);
    }

    const value = (rec as unknown as Record<string, unknown>)[field];
    const expectedType = NUMBER_FIELDS.has(field) ? "number" : "string";
    if (typeof value !== expectedType) {
      throw new Error(`invalid ${field}`);
    }

    parts.push(`${JSON.stringify(field)}:${JSON.stringify(value)}`);
  }
  return `{${parts.join(",")}}`;
}

export function decodeEnvelope(text: string): unknown {
  return JSON.parse(text);
}

export type EnvelopeHeader = Omit<
  Envelope,
  "enc" | "bytes" | "sha256" | "body"
>;

export function buildEnvelope(
  header: EnvelopeHeader,
  payloadText: string,
  enc: string,
  registry: CipherRegistry,
  nonce?: Uint8Array,
): Envelope {
  const p = utf8Encode(payloadText);
  let d: Uint8Array;
  let body: string;

  if (enc === "none") {
    d = p;
    body = payloadText;
  } else {
    const cipher = registry.get(enc);
    if (cipher === undefined) {
      throw new Error(`unregistered cipher: ${enc}`);
    }
    d = cipher.encrypt(p, nonce);
    body = base64Encode(d);
  }

  const bytes = d.length;
  const sha256 = sha256Hex(d);

  return {
    pv: header.pv,
    v: header.v,
    ch: header.ch,
    ctx: header.ctx,
    id: header.id,
    device: header.device,
    seq: header.seq,
    ts: header.ts,
    kind: header.kind,
    ev: header.ev,
    enc,
    bytes,
    sha256,
    body,
  };
}

export function decryptBody(
  rec: Pick<Envelope, "enc" | "body">,
  registry: CipherRegistry,
):
  | { ok: true; payload: Uint8Array }
  | { ok: false; reason: "invalid body encoding" | "undecryptable" } {
  const decoded = decodeBody(rec.enc, rec.body);
  if (decoded === null) {
    return { ok: false, reason: "invalid body encoding" };
  }

  if (rec.enc === "none") {
    return { ok: true, payload: decoded };
  }

  const cipher = registry.get(rec.enc);
  if (cipher === undefined) {
    return { ok: false, reason: "undecryptable" };
  }

  const payload = cipher.decrypt(decoded);
  if (payload === null) {
    return { ok: false, reason: "undecryptable" };
  }

  return { ok: true, payload };
}
