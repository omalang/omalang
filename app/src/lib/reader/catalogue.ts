/**
 * The built public catalogue: which prepared documents exist, and under what
 * licence they may be offered.
 *
 * `catalogue.json` is a build artifact regenerated from the manifests that are
 * actually committed, so it cannot claim a text that is not servable, and a
 * document appears only when it declares a public licence. Nothing here loads
 * prose, and nothing here is per-account.
 */

export interface CatalogueEntry {
  id: string;
  title: string;
  lang: string;
  sections: number;
  tokens: number;
  owned: number;
  licence?: string | null;
  attribution?: string | null;
}

export const CATALOGUE_URL = "/sections/catalogue.json";

/**
 * One document's licence record, or null when there is none to show.
 *
 * Used only where a manifest turned out not to carry its own attribution: CC BY
 * requires the credit wherever the work is offered, so a reading screen that
 * cannot find it in the manifest asks the catalogue rather than quietly
 * offering the text with no credit at all. A failure returns null and the
 * caller says so; it never invents an attribution.
 */
export async function fetchCatalogueEntry(
  documentId: string,
  signal?: AbortSignal
): Promise<CatalogueEntry | null> {
  try {
    const response = await fetch(CATALOGUE_URL, { signal });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      documents?: CatalogueEntry[];
    } | null;
    return (
      payload?.documents?.find((entry) => entry.id === documentId) ?? null
    );
  } catch {
    return null;
  }
}

import { admittedReaderLanguages } from "./availability";
import { manifestUrl, type DocumentManifest } from "./documentManifest";
import { validatePublicCatalogue, type PublicCatalogue } from "./publicPolicy";

// The worker marks only responses made from its embedded publication. A
// generic controller (or an older worker) cannot promise a stable release.
let catalogue: PublicCatalogue | undefined;
let controller: ServiceWorker | null = null;
const manifests = new Map<string, { digest: string; manifest: DocumentManifest }>();
let lifetime = new AbortController();
let generation = 0;
let refresh = 0;
const listeners = new Set<() => void>();

export function subscribeVisitor(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function visitorGeneration() { return generation; }
export function clearVisitorSession() {
  generation++;
  catalogue = undefined;
  controller = null;
  manifests.clear();
  lifetime.abort();
  lifetime = new AbortController();
  listeners.forEach((fn) => fn());
}

export function visitorSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, lifetime.signal]);
}

export const publicFetch = (url: string, signal: AbortSignal) =>
  fetch(url, { signal, mode: "same-origin", credentials: "omit", redirect: "error", cache: "no-store" });

export async function loadVisitorCatalogue(
  signal: AbortSignal, language: string, { fresh = false } = {},
) {
  signal.throwIfAborted();
  if (fresh) clearVisitorSession();
  const active = globalThis.navigator?.serviceWorker?.controller;
  const read = visitorSignal(signal);
  const languages = admittedReaderLanguages();
  if (!catalogue || !controller || active !== controller) {
    const sequence = ++refresh;
    catalogue = undefined;
    controller = null;
    const response = await publicFetch(CATALOGUE_URL, read);
    if (response.redirected || (!response.ok && response.status !== 404)) throw new Error("Catalogue unavailable");
    const result = validatePublicCatalogue(response.status === 404
      ? { version: 1, documents: [], assets: {} } : await response.json(), languages, false);
    read.throwIfAborted();
    if (sequence !== refresh) throw new DOMException("Superseded", "AbortError");
    for (const [id, cached] of manifests) {
      if (result.assets[manifestUrl(id)] !== cached.digest) manifests.delete(id);
    }
    catalogue = result;
    if (active && response.headers.get("X-Reader-Publication") === "1") controller = active;
  }
  const current = catalogue;
  const documents = current.documents.filter(row => row.lang === language && languages.some(lang => lang === language));
  function check() {
    read.throwIfAborted();
    if (current !== catalogue) throw new DOMException("Superseded", "AbortError");
  }
  return {
    documents, assets: current.assets, signal: read, check,
    cached(id: string) {
      check();
      const entry = manifests.get(id);
      return entry?.digest === current.assets[manifestUrl(id)] ? entry?.manifest : undefined;
    },
    remember(manifest: DocumentManifest) {
      check();
      const id = manifest.id;
      manifests.delete(id);
      manifests.set(id, { digest: current.assets[manifestUrl(id)], manifest });
      if (manifests.size > 4) manifests.delete(manifests.keys().next().value!);
    },
  };
}
