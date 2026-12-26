import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { accountsConfigured } from "@/lib/account";
import { verifyReaderSession } from "@/lib/account-server";
import { ReaderDenied, type Verification } from "@/lib/reader/verification";

export function json(body: unknown, status = 200, owner?: string) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      ...(owner && { "X-Reader-Account": owner }),
    },
  });
}

export async function privateResponse(
  request: NextRequest,
  read: (session: Extract<Verification, { kind: "verified" }>) => Promise<unknown>,
) {
  if (!accountsConfigured()) return json({ error: "accounts are not configured" }, 501);
  const session = await verifyReaderSession(request);
  if (session.kind === "denied") return json({ error: "not signed in" }, 401);
  if (session.kind !== "verified") return json({ error: "Reader unavailable" }, 503);
  try {
    const data = await read(session);
    return data ? json(data, 200, session.id) : json({ error: "Not found" }, 404);
  } catch (error) {
    return error instanceof ReaderDenied
      ? json({ error: "not signed in" }, 401)
      : json({ error: "Reader unavailable" }, 503);
  }
}
