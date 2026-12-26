/**
 * SHA-256 hex digests for reader documents. Used for `originalChecksum`
 * (the exact pasted source) and revision `normalizedChecksum` (the analysis
 * text), so a repository round-trip can prove content integrity, not just
 * that some record survived.
 *
 * Uses the Web Crypto SubtleCrypto digest, which is present in browsers and
 * in the Node test runtime (`globalThis.crypto.subtle`). No Node-only APIs,
 * so this stays env-free for both the lab and YKIPolku bundles.
 */
const ENCODER = new TextEncoder();

export async function sha256Hex(input: string): Promise<string> {
  return sha256BytesHex(ENCODER.encode(input));
}

export async function sha256BytesHex(input: ArrayBuffer | Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("SubtleCrypto is unavailable for reader checksums");
  }
  const digest = await subtle.digest("SHA-256", input instanceof Uint8Array ? new Uint8Array(input) : input);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
