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
