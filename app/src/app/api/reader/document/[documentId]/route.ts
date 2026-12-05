import "server-only";
import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { accountsConfigured } from "@/lib/account";

/**
 * The contents list for a PRIVATE document.
 *
 * The manifest twin of the section route. It answers what exists -- titles,
 * order, sizes -- so a library page and the prev/next controls can work
 * without pulling any prose. That separation is why a section already read
 * stays available offline while the rest are still on the server.
 *
 * Deliberately carries NO source text. The section index stores where each
 * section starts and ends, never its content, so this endpoint can describe a
 * whole book without reproducing a word of it.
 *
 * Same rule as the section route: the client is built from the request's own
 * cookies, so RLS decides what is visible and a missing document is
 * indistinguishable from someone else's.
 */

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SectionRow {
  position: number;
  label: string | null;
  token_count: number;
  owned_count: number;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  const { documentId } = await params;
  if (!UUID.test(documentId)) {
    return NextResponse.json({ error: "malformed document id" }, { status: 400 });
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

  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth?.user) {
    return NextResponse.json({ error: "not signed in" }, { status: 401 });
  }

  const { data: document, error: documentError } = await supabase
    .from("library_documents")
    .select("id,title,language")
    .eq("id", documentId)
    .maybeSingle();
  if (documentError) {
    return NextResponse.json({ error: documentError.message }, { status: 500 });
  }
  if (!document) {
    return NextResponse.json({ error: "no such document" }, { status: 404 });
  }

  const { data: rows, error: sectionsError } = await supabase
    .from("library_sections")
    .select("position,label,token_count,owned_count")
    .eq("document_id", documentId)
    .order("position", { ascending: true });
  if (sectionsError) {
    return NextResponse.json({ error: sectionsError.message }, { status: 500 });
  }

  const sections = ((rows ?? []) as SectionRow[]).map((row) => ({
    // The same `<documentId>-<position>` the section route parses, so a
    // contents entry links straight to something servable.
    id: `${documentId}-${row.position}`,
    order: row.position,
    label: row.label ?? `Section ${row.position}`,
    tokens: row.token_count,
    owned: row.owned_count,
  }));

  return NextResponse.json(
    {
      v: 1,
      id: document.id,
      title: document.title,
      lang: document.language,
      sections,
      // Totalled from the sections rather than stored, so the manifest cannot
      // disagree with the list it is describing.
      tokens: sections.reduce((sum, entry) => sum + entry.tokens, 0),
      owned: sections.reduce((sum, entry) => sum + entry.owned, 0),
    },
    { headers: { "Cache-Control": "private, max-age=60, must-revalidate" } }
  );
}
