import "server-only";

import { verifyReaderSession } from "@/lib/account-server";
import { listAccountDocuments } from "@/lib/reader/privateQueries";
import { ReaderDenied } from "@/lib/reader/verification";
import { json } from "../privateResponse";
import { NextRequest, NextResponse } from "next/server";
import { accountsConfigured } from "@/lib/account";
import { requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

function authFailure(status = 401): NextResponse {
  return json(
    { error: "not signed in", documents: [], signedIn: false },
    status
  );
}

export async function GET(request: NextRequest) {
  if (accountsConfigured()) {
    const session = await verifyReaderSession(request);
    if (session.kind === "denied") return authFailure();
    if (session.kind !== "verified") return json({error:"Reader unavailable"},503);
    try {
      const documents = await listAccountDocuments(session.client,session.id,request.signal);
      return json({documents,signedIn:true,accountId:session.id});
    } catch (error) {
      if (error instanceof ReaderDenied) return authFailure();
      return json({error:"Could not load your private library.",signedIn:true,accountId:session.id},500);
    }
  }

  // Legacy/device mode remains HMAC-protected. In production, an absent
  // secret is a deployment error; development keeps the existing local-open
  // behavior. Both paths authenticate before returning configured:false.
  if (!process.env.AUTH_SECRET && process.env.NODE_ENV === "production") {
    return authFailure(503);
  }
  if (!(await requireAuth(request))) return authFailure();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return json({ documents: [], signedIn: true, configured: false });
  }
  // This branch is defensive for a partially configured deployment. The
  // account mode above is selected only when both values are present.
  return json({ documents: [], signedIn: true, configured: false });
}

export async function POST() {
  return json({ error: "Method not allowed" }, 405);
}
