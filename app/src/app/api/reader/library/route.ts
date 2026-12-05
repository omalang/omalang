import "server-only";

import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { accountsConfigured } from "@/lib/account";
import { requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

interface DocumentRow {
  id: string;
  title: string;
  language: string;
  source_bytes: number;
  created_at: string;
  library_sections: { count: number }[];
}

type VerifiedAccount = { id: string };

function json(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function authFailure(status = 401): NextResponse {
  return json(
    { error: "not signed in", documents: [], signedIn: false },
    status
  );
}

async function verifyAccount(request: NextRequest): Promise<VerifiedAccount | null> {
  // the one account switch; off in a preview build.
  if (!accountsConfigured()) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  try {
    const supabase = createServerClient(url, anonKey, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: () => {},
      },
    });
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    return { id: data.user.id };
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  // Account mode is authoritative: a legacy device cookie can never replace
  // the verified Supabase identity. Authenticate before considering storage
  // configuration so an unauthenticated caller never gets a configured:false
  // response that could unlock private UI.
  if (accountsConfigured()) {
    const account = await verifyAccount(request);
    if (!account) return authFailure();

    if (!accountsConfigured()) return authFailure(503);
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

    try {
      const supabase = createServerClient(url, anonKey, {
        cookies: {
          getAll: () => request.cookies.getAll(),
          setAll: () => {},
        },
      });
      const { data, error } = await supabase
        .from("library_documents")
        .select("id,title,language,source_bytes,created_at,library_sections(count)")
        .order("created_at", { ascending: false });
      if (error) {
        return json(
          {
            error: "Could not load your private library.",
            signedIn: true,
            accountId: account.id,
          },
          500
        );
      }
      const documents = ((data ?? []) as DocumentRow[]).map((document) => ({
        id: document.id,
        title: document.title,
        lang: document.language,
        bytes: document.source_bytes,
        sections: document.library_sections?.[0]?.count ?? 0,
        createdAt: document.created_at,
      }));
      return json({ documents, signedIn: true, accountId: account.id });
    } catch {
      return json(
        {
          error: "Could not load your private library.",
          signedIn: true,
          accountId: account.id,
        },
        500
      );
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
