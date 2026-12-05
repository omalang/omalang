import "server-only";
import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { accountsConfigured } from "@/lib/account";
import { buildSectionPayload } from "@/lib/reader/resolveSection";

/**
 * Serve one section of a PRIVATE document, resolved on demand.
 *
 * Public texts are static files under /sections. A private document cannot be,
 * because a section payload contains the book's own prose -- so it is derived
 * per request from the source text the account uploaded, and never stored.
 * Deriving one measured 173ms locally, which is an ordinary round trip.
 *
 * NO SERVICE ROLE. The client is built from the request's own cookies, so
 * every query runs as the signed-in user and row level security does the
 * isolation. A service-role client here would work and would move the security
 * boundary from the database into this file, where a missing filter is a
 * cross-account leak rather than an empty result.
 *
 * The response is the same shape a static section has, so the reader component
 * does not know or care which kind it is reading.
 */

export const dynamic = "force-dynamic";

// A private section is addressed as <documentUuid>-<position>. A UUID contains
// hyphens, so the split is on the LAST one.
function parseSectionId(sectionId: string): { documentId: string; position: number } | null {
  const cut = sectionId.lastIndexOf("-");
  if (cut <= 0) return null;
  const documentId = sectionId.slice(0, cut);
  const position = Number(sectionId.slice(cut + 1));
  if (!Number.isSafeInteger(position) || position < 1) return null;
  if (!/^[0-9a-f-]{36}$/i.test(documentId)) return null;
  return { documentId, position };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sectionId: string }> }
) {
  const { sectionId } = await params;
  const parsed = parseSectionId(sectionId);
  if (!parsed) {
    return NextResponse.json({ error: "malformed section id" }, { status: 400 });
  }

  // the one account switch; off in a preview build.
  if (!accountsConfigured()) {
    return NextResponse.json({ error: "accounts are not configured" }, { status: 501 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: () => {},
    },
  });

  const { data: user, error: authError } = await supabase.auth.getUser();
  if (authError || !user?.user) {
    return NextResponse.json({ error: "not signed in" }, { status: 401 });
  }

  // Two queries rather than a PostgREST embed: the section-to-document foreign
  // key is composite, over (user_id, document_id), and relying on the embed to
  // follow that is a bet on resource-discovery behaviour rather than on
  // something the schema guarantees.
  const { data: section, error: sectionError } = await supabase
    .from("library_sections")
    .select("position,char_start,char_end,label,token_count")
    .eq("document_id", parsed.documentId)
    .eq("position", parsed.position)
    .maybeSingle();
  if (sectionError) {
    return NextResponse.json({ error: sectionError.message }, { status: 500 });
  }
  // RLS makes another account's section indistinguishable from a missing one,
  // which is the correct answer to give either way.
  if (!section) {
    return NextResponse.json({ error: "no such section" }, { status: 404 });
  }

  const { data: document, error: documentError } = await supabase
    .from("library_documents")
    .select("id,title,language,source_text")
    .eq("id", parsed.documentId)
    .maybeSingle();
  if (documentError) {
    return NextResponse.json({ error: documentError.message }, { status: 500 });
  }
  if (!document) {
    return NextResponse.json({ error: "no such document" }, { status: 404 });
  }

  const prose = document.source_text.slice(section.char_start, section.char_end);
  const payload = await buildSectionPayload({
    supabase,
    sectionId,
    language: document.language,
    prose,
  });

  return NextResponse.json(payload, {
    headers: {
      // Private content. It must never land in a shared cache, and the browser
      // may keep it only for the length of a reading session.
      "Cache-Control": "private, max-age=300, must-revalidate",
    },
  });
}
