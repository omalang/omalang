import type { SupabaseClient } from "@supabase/supabase-js";
import { isPrivateDocumentId, type DocumentManifest, type SectionEntry } from "./documentManifest";
import { parsePrivateSectionId } from "./sectionSource";
import { buildSectionPayload } from "./resolvePrivate";
import { checkQuery, ReaderDenied } from "./verification";

interface DocumentRow {
  id: string;
  title: string;
  language: string;
  source_bytes: number;
  created_at: string;
  library_sections: { count: number }[];
}
interface SectionRow {
  position: number;
  label: string | null;
  token_count: number;
  owned_count: number;
}

async function pages<T>(
  signal: AbortSignal,
  read: (offset: number) => PromiseLike<{ data: unknown; error: unknown; status?: number }>,
  key: (row: T) => string | number,
) {
  const rows = new Map<string | number, T>();
  for (let offset = 0; ;) {
    signal.throwIfAborted();
    const result = await read(offset);
    checkQuery(result.error, signal, result.status);
    if (!Array.isArray(result.data)) throw new Error("Reader unavailable");
    if (!result.data.length) return [...rows.values()];
    for (const row of result.data as T[]) rows.set(key(row), row);
    offset += result.data.length;
  }
}

export async function listAccountDocuments(client: SupabaseClient, uid: string, signal: AbortSignal) {
  const rows = await pages<DocumentRow>(
    signal,
    (start) =>
      client
        .from("library_documents")
        .select("id,title,language,source_bytes,created_at,library_sections(count)")
        .eq("user_id", uid)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(start, start + 99)
        .abortSignal(signal),
    (row) => row.id,
  );
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    lang: row.language,
    bytes: row.source_bytes,
    sections: row.library_sections?.[0]?.count ?? 0,
    createdAt: row.created_at,
  }));
}

export async function loadAccountManifest(
  client: SupabaseClient,
  uid: string,
  id: string,
  signal: AbortSignal,
): Promise<DocumentManifest | null> {
  if (!isPrivateDocumentId(id)) return null;
  signal.throwIfAborted();
  const {
    data: doc,
    error,
    status,
  } = await client
    .from("library_documents")
    .select("id,title,language")
    .eq("user_id", uid)
    .eq("id", id)
    .abortSignal(signal)
    .maybeSingle();
  checkQuery(error, signal, status);
  if (!doc || doc.id !== id.toLowerCase()) return null;
  const rows = await pages<SectionRow>(
    signal,
    (start) =>
      client
        .from("library_sections")
        .select("position,label,token_count,owned_count")
        .eq("user_id", uid)
        .eq("document_id", id)
        .order("position", { ascending: true })
        .range(start, start + 99)
        .abortSignal(signal),
    (row) => row.position,
  );
  const sections: SectionEntry[] = rows.map((row) => ({
    id: id + "-" + row.position,
    order: row.position,
    label: row.label ?? "Section " + row.position,
    tokens: row.token_count,
    owned: row.owned_count,
  }));
  return {
    v: 1,
    id,
    title: doc.title,
    lang: doc.language,
    sections,
    tokens: sections.reduce((n, s) => n + s.tokens, 0),
    owned: sections.reduce((n, s) => n + s.owned, 0),
  };
}

export async function loadAccountSection(
  client: SupabaseClient,
  uid: string,
  id: string,
  signal: AbortSignal,
) {
  const parsed = parsePrivateSectionId(id);
  if (!parsed) return null;
  signal.throwIfAborted();
  const { data, error, status } = await client
    .rpc("reader_section_source_v1", {
      p_expected_user: uid,
      p_document: parsed.documentId,
      p_position: parsed.position,
    })
    .abortSignal(signal);
  checkQuery(error, signal, status);
  if (!data) return null;
  if (data.accountId !== uid) throw new ReaderDenied();
  if (
    data.id !== parsed.documentId.toLowerCase() ||
    data.position !== parsed.position ||
    !["fi", "sv"].includes(data.lang) ||
    typeof data.prose !== "string"
  )
    return null;
  return buildSectionPayload({
    supabase: client,
    sectionId: id,
    language: data.lang,
    prose: data.prose,
    signal,
  });
}
