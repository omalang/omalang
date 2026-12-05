import type { NextRequest } from "next/server";

// Single-user device auth: the cookie value is an HMAC of a fixed label
// under AUTH_SECRET. Works in both the proxy and Node route runtimes.
export const AUTH_COOKIE = "polku_auth";
const LABEL = "polku-device-v1";

export async function expectedToken(secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(LABEL));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Authenticate a protected route independently of the optimistic proxy
 *  gate. The fixed-size HMAC hex is compared over every expected character;
 *  no mismatch can end the loop early.
 *
 * the shared-password login that issued this cookie is
 *  removed and production requires accounts, so a legacy cookie is never
 *  accepted in production. Development without a secret stays open.
 */
export async function requireAuth(req: NextRequest): Promise<boolean> {
  if (process.env.NODE_ENV === "production") return false;
  const secret = process.env.AUTH_SECRET;
  if (!secret) return true;

  const actual = req.cookies.get(AUTH_COOKIE)?.value ?? "";
  const expected = await expectedToken(secret);
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) {
    difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return difference === 0;
}
