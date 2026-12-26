// Erasable types only. The publication planner also imports this file in Node.
import type { CatalogueEntry } from "./catalogue";
import type { DocumentManifest, SectionEntry } from "./documentManifest";
import type { SectionPayload } from "./section";

export const PUBLIC_LICENCES = new Set(["CC BY 4.0", "CC BY-SA 4.0", "CC0 1.0", "public domain"]);
export const ATTRIBUTION_LICENCES = new Set(["CC BY 4.0", "CC BY-SA 4.0"]);

export function isPublicReaderId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id) &&
    !/^(?:doc_|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})/i.test(id) &&
    !/^(?:catalogue|manifest)$|\.(?:manifest|json)$/i.test(id);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
function counts(row: Record<string, unknown>) {
  const { owned, tokens } = row;
  return typeof owned === "number" && typeof tokens === "number" &&
    Number.isSafeInteger(owned) && Number.isSafeInteger(tokens) && owned >= 0 && owned <= tokens;
}

export function validatePublicRights(value: unknown) {
  if (!record(value) || !nonblank(value.licence)) return false;
  const licence = value.licence.trim();
  return PUBLIC_LICENCES.has(licence) &&
    (value.attribution == null || typeof value.attribution === "string") &&
    (!ATTRIBUTION_LICENCES.has(licence) || nonblank(value.attribution));
}

export function isValidSectionEntry(value: unknown): value is SectionEntry {
  return record(value) && isPublicReaderId(value.id) && Number.isSafeInteger(value.order) &&
    typeof value.label === "string" && counts(value);
}

export function validReferences(refs: unknown): refs is SectionEntry[] {
  if (!Array.isArray(refs) || !refs.length) return false;
  const seen = new Set<string>();
  let order = -Infinity;
  for (const ref of refs) {
    if (!isValidSectionEntry(ref) || ref.order <= order || seen.has(ref.id.toLowerCase())) return false;
    seen.add(ref.id.toLowerCase());
    order = ref.order;
  }
  return true;
}

export function isValidSectionPayload(value: unknown, minimumStride: number): value is SectionPayload {
  if (!record(value) || value.v !== 1 || !isPublicReaderId(value.id)) return false;
  const { blocks, realizations, stride, tokens, lemmas, morphs } = value;
  return Array.isArray(blocks) && blocks.every((block) =>
    record(block) && (block.k === "heading" || block.k === "paragraph") && typeof block.t === "string") &&
    record(realizations) && Object.values(realizations).every((item) =>
      record(item) && typeof item.t === "string" && Array.isArray(item.en) &&
      item.en.every((gloss) => typeof gloss === "string")) &&
    typeof stride === "number" && Number.isSafeInteger(stride) && stride >= minimumStride &&
    Array.isArray(tokens) && tokens.length % stride === 0 && tokens.every(Number.isSafeInteger) &&
    Array.isArray(lemmas) && lemmas.every((lemma) => typeof lemma === "string") &&
    Array.isArray(morphs) && morphs.every((item) => record(item) &&
      (item.p === null || typeof item.p === "string") && record(item.f) &&
      Object.values(item.f).every((f) => typeof f === "string" ||
        (Array.isArray(f) && f.every((part) => typeof part === "string"))));
}

export interface PublicCatalogue {
  version: 1;
  documents: CatalogueEntry[];
  assets: Record<string, string>;
}

function invalid(): never {
  throw new Error("Invalid Reader publication");
}

// A browser may omit individually ineligible rows. Ambiguous keys invalidate
// the entire response. A build must account for every row and every asset.
export function validatePublicCatalogue(
  input: unknown, languages: readonly string[], strict = true,
): PublicCatalogue {
  if (!record(input) || input.version !== 1 || !Array.isArray(input.documents) ||
      !Object.hasOwn(input, "assets") || !record(input.assets)) invalid();
  const assets: Record<string, string> = Object.create(null);
  const keys = new Set<string>();
  for (const [path, hash] of Object.entries(input.assets)) {
    const match = /^\/sections\/([^/]+?)(?:\.manifest)?\.json$/.exec(path);
    if (!match || !isPublicReaderId(match[1]) || typeof hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(hash) || keys.has(match[1].toLowerCase())) invalid();
    keys.add(match[1].toLowerCase());
    assets[path] = hash;
  }
  const ids = new Set<string>();
  const documents: CatalogueEntry[] = [];
  for (const row of input.documents) {
    if (typeof row?.id === "string") {
      const key = row.id.toLowerCase();
      if (ids.has(key)) invalid();
      ids.add(key);
    }
    if (!isPublicReaderId(row?.id) || !nonblank(row.title) ||
        !["fi", "sv"].includes(row.lang) || !languages.includes(row.lang) ||
        !Number.isSafeInteger(row.sections) || row.sections < 1 || !counts(row) ||
        !validatePublicRights(row) || !Object.hasOwn(assets, `/sections/${row.id}.manifest.json`)) {
      if (strict) invalid();
      continue;
    }
    documents.push(row);
  }
  return { version: 1, documents, assets };
}

export function matchesPublicManifest(value: unknown, row: CatalogueEntry): value is DocumentManifest {
  return record(value) && value.v === 1 && value.id === row.id && value.lang === row.lang &&
    value.title === row.title && value.tokens === row.tokens && value.owned === row.owned &&
    validatePublicRights(value) && nonblank(value.licence) && value.licence.trim() === row.licence?.trim() &&
    (nonblank(value.attribution) ? value.attribution : null) === (row.attribution ?? null) &&
    validReferences(value.sections) && value.sections.length === row.sections;
}
