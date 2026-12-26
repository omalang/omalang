import { loadVisitorCatalogue, publicFetch } from "./catalogue";
import { sha256BytesHex } from "./checksum";
import { documentIdOf, manifestUrl } from "./documentManifest";
import { isPublicReaderId, isValidSectionPayload, matchesPublicManifest } from "./publicPolicy";
import { TOKEN_COLUMNS } from "./section";
import { sectionUrl } from "./sectionSource";

type Publication = Awaited<ReturnType<typeof loadVisitorCatalogue>>;

async function verifiedJson(url: string, publication: Publication): Promise<unknown> {
  const digest = publication.assets[url];
  if (!digest) return null;
  publication.check();
  const response = await publicFetch(url, publication.signal);
  if (response.redirected || response.status === 404 || response.status === 403 || response.status === 401) return null;
  if (!response.ok) throw new Error("Reader unavailable");
  const bytes = await response.arrayBuffer();
  if (await sha256BytesHex(bytes) !== digest) return null;
  publication.check();
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

export async function loadVisitorManifest(
  id: string, signal: AbortSignal, language: string, options: { fresh?: boolean } = {},
) {
  if (!isPublicReaderId(id)) return null;
  const publication = await loadVisitorCatalogue(signal, language, options);
  publication.check();
  const row = publication.documents.find(item => item.id === id);
  if (!row) return null;
  const value = publication.cached(id) ?? await verifiedJson(manifestUrl(id), publication);
  if (!matchesPublicManifest(value, row)) return null;
  const owners = new Set(publication.documents.map(item => item.id));
  const sections = value.sections.filter(ref => {
    const owner = documentIdOf(ref.id);
    return owner && owners.has(owner) && Object.hasOwn(publication.assets, sectionUrl(ref.id));
  });
  // Cache the verified original. Re-evaluate the shared links on every hit.
  if (!sections.length) return null;
  publication.remember(value);
  return { manifest: { ...value, sections }, publication };
}

export async function loadVisitorSection(
  id: string, signal: AbortSignal, language: string, options: { fresh?: boolean } = {},
) {
  if (!isPublicReaderId(id)) return null;
  const owner = documentIdOf(id);
  if (!owner || !isPublicReaderId(owner)) return null;
  const contents = await loadVisitorManifest(owner, signal, language, options);
  if (!contents?.manifest.sections.some(ref => ref.id === id)) return null;
  const section = await verifiedJson(sectionUrl(id), contents.publication);
  contents.publication.check();
  if (!isValidSectionPayload(section, TOKEN_COLUMNS.lexical + 1) ||
      section.id !== id || section.lang !== language) return null;
  return { section, manifest: contents.manifest };
}
