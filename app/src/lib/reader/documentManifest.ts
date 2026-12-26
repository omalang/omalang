/**
 * A document's contents list, and where the learner left off.
 *
 * The manifest is small and separate from the sections on purpose: a library
 * page and the prev/next controls need to know what exists without pulling any
 * prose. Sections stay independently cacheable, which is what lets one already
 * read stay available offline while the rest are still on the server.
 */

export interface SectionEntry {
  id: string;
  order: number;
  label: string;
  tokens: number;
  owned: number;
}

export interface DocumentManifest {
  v: 1;
  id: string;
  title: string;
  lang: string;
  sections: SectionEntry[];
  tokens: number;
  owned: number;
  /**
   * Licence fields, present on the built public manifests and absent from a
   * private document assembled per account. Optional rather than required so a
   * manifest without them renders without them, instead of printing "undefined"
   * where an attribution belongs.
   */
  attribution?: string | null;
  licence?: string | null;
}

/** A section id is `<documentId>-<order>`, so the document is derivable. */
export function documentIdOf(sectionId: string): string | null {
  // Public sections are zero-padded to three digits (`doc-001`); private ones
  // are addressed by their document UUID and an unpadded position
  // (`<uuid>-4`), because the position comes from a database column rather
  // than a filename. Requiring exactly three digits silently returned null for
  // every private section, which costs the contents list and prev/next
  // navigation -- the section still reads, so the failure is quiet.
  const match = /^(.*)-(\d{1,5})$/.exec(sectionId);
  return match ? match[1] : null;
}

/**
 * A private document is identified by a UUID, and its manifest is assembled
 * from the section index rather than sitting on disk. Same discriminator the
 * section fetch uses, so both halves of a document resolve to the same shelf.
 */
const PRIVATE_DOCUMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPrivateDocumentId(documentId: string): boolean {
  return PRIVATE_DOCUMENT.test(documentId);
}

/** Static public assets never own a UUID prefix, even with a malformed suffix. */
export function isPrivateReaderId(id: string): boolean {
  return id.length >= 36 && isPrivateDocumentId(id.slice(0, 36));
}

export function manifestUrl(documentId: string): string {
  return isPrivateDocumentId(documentId)
    ? `/api/reader/document/${encodeURIComponent(documentId)}`
    : `/sections/${encodeURIComponent(documentId)}.manifest.json`;
}

export async function fetchManifest(
  documentId: string,
  signal?: AbortSignal,
): Promise<DocumentManifest | null> {
  try {
    if (process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1" && isPrivateReaderId(documentId)) return null;
    if (isPrivateDocumentId(documentId)) return null;
    const response = await fetch(manifestUrl(documentId), { signal });
    if (!response.ok) return null;
    return (await response.json()) as DocumentManifest;
  } catch {
    return null;
  }
}

export function neighbours(
  manifest: DocumentManifest | null,
  sectionId: string,
): { previous: SectionEntry | null; next: SectionEntry | null; index: number } {
  if (!manifest) return { previous: null, next: null, index: -1 };
  const index = manifest.sections.findIndex((entry) => entry.id === sectionId);
  if (index < 0) return { previous: null, next: null, index: -1 };
  return {
    previous: index > 0 ? manifest.sections[index - 1] : null,
    next: index < manifest.sections.length - 1 ? manifest.sections[index + 1] : null,
    index,
  };
}

type StorageKey = (base: string, accountId: string) => string;
const POSITION_KEY = "polku.reader.position";

/**
 * Last section opened per document. Deliberately not scroll position: a learner
 * returning to a book wants the section they were reading, and a stored pixel
 * offset is wrong the moment the window is a different width.
 */
export function rememberPosition(
  documentId: string,
  sectionId: string,
  accountId: string,
  key: StorageKey,
): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(key(POSITION_KEY, accountId));
    const all = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    all[documentId] = sectionId;
    window.localStorage.setItem(key(POSITION_KEY, accountId), JSON.stringify(all));
  } catch {
    // Persisting where you were is a convenience, never a precondition.
  }
}

export function recallPosition(documentId: string, accountId: string, key: StorageKey): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key(POSITION_KEY, accountId));
    if (!raw) return null;
    return (JSON.parse(raw) as Record<string, string>)[documentId] ?? null;
  } catch {
    return null;
  }
}

/**
 * The section a stored bookmark names, or null when it names nothing.
 *
 * Storage holds one bare section id per document: no title, no order, no
 * timestamp. A return link therefore cannot be labelled from storage alone —
 * "Return to section 12" has to come from the manifest that actually lists
 * section 12, and a bookmark left behind by a rebuilt document must resolve to
 * NOTHING rather than quietly falling back to the first section. A label that
 * says one place and opens another is worse than no label.
 */
export function bookmarkEntry(
  manifest: DocumentManifest | null,
  sectionId: string | null,
): SectionEntry | null {
  if (!manifest || !sectionId) return null;
  return manifest.sections.find((entry) => entry.id === sectionId) ?? null;
}

/**
 * Resolve this document's stored bookmark against its own manifest.
 *
 * The manifest is fetched ONLY when a bookmark exists, so a shelf of documents
 * nobody has opened costs no requests at all, and one that has been opened
 * costs a few kilobytes of section list rather than any prose.
 */
export async function resolveStoredBookmark(
  documentId: string,
  accountId: string,
  key: StorageKey,
  load: (id: string) => Promise<DocumentManifest | null>,
  shelf: "public" | "account" = "public",
): Promise<SectionEntry | null> {
  // Account rows use the verified owner adapter, never the static public loader.
  if (process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1" && isPrivateReaderId(documentId) &&
      (shelf !== "account" || !isPrivateDocumentId(documentId))) return null;
  const stored = recallPosition(documentId, accountId, key);
  if (!stored) return null;
  return bookmarkEntry(await load(documentId), stored);
}
