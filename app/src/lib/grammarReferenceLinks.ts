import { resolveGrammarPublication } from "./grammarPublication";
import { compiledGrammarIdentity, isGrammarDigest, type GrammarIdentity } from "./offline/grammarIdentity";
import { accountsConfigured } from "./previewBuild";
import { OMALANG_SAMPLE_BUILD, PRODUCT } from "./product";
import { LANGUAGE_NAMES, type LanguageCode } from "./productConfig";

function readReferences(): Record<string, unknown> {
  try {
    const table = JSON.parse(process.env.NEXT_PUBLIC_POLKU_GRAMMAR_REFERENCES ?? "{}");
    if (table && typeof table === "object" && !Array.isArray(table)) return table;
  } catch {
    // No readable releases when the build descriptor is corrupt.
  }
  return {};
}
const references = readReferences();

export function referenceBuildEnabled(): boolean {
  if (!PRODUCT.flags.grammar || OMALANG_SAMPLE_BUILD) return false;
  return PRODUCT.id === "ykipolku" || (PRODUCT.id === "omalang" && (
    process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1" ||
    (process.env.NODE_ENV === "development" && !accountsConfigured())
  ));
}

function isGrammarIdentity(value: unknown, code: string): value is GrammarIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Partial<GrammarIdentity>;
  const base = `/content/${code}/grammar/releases/`;
  const token = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  function canonical(path: unknown, file: string) {
    return typeof path === "string" && path.startsWith(base) && path.endsWith("/" + file) &&
      token.test(path.slice(base.length, -file.length - 1));
  }
  return typeof entry.releaseId === "string" && token.test(entry.releaseId) &&
    canonical(entry.catalogPath, "catalog.json") && canonical(entry.receiptPath, "release-receipt.json") &&
    isGrammarDigest(entry.pointerSha256) && isGrammarDigest(entry.receiptSha256) && isGrammarDigest(entry.catalogSha256);
}

export function sameGrammarIdentity(a: GrammarIdentity, b: GrammarIdentity | undefined): boolean {
  return !!b && a.releaseId === b.releaseId && a.pointerSha256 === b.pointerSha256 &&
    a.catalogPath === b.catalogPath && a.receiptPath === b.receiptPath &&
    a.catalogSha256 === b.catalogSha256 && a.receiptSha256 === b.receiptSha256;
}

export function referenceIdentity(code: string): GrammarIdentity | null {
  if (!referenceBuildEnabled() || !PRODUCT.languageAllowlist.includes(code) ||
      !Object.hasOwn(LANGUAGE_NAMES, code) || !resolveGrammarPublication(code).pointerPath ||
      !Object.hasOwn(references, code)) return null;
  const identity = references[code];
  if (!isGrammarIdentity(identity, code)) return null;
  return code === "fi" || sameGrammarIdentity(identity, compiledGrammarIdentity(code)) ? identity : null;
}

export function referenceLanguage(raw: string | null): LanguageCode | null {
  return raw && referenceIdentity(raw) ? raw as LanguageCode : null;
}

export function referenceHref(code: string): string | null {
  return referenceIdentity(code) ? `/grammar?reference=${code}` : null;
}
