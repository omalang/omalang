export type Lang = "fi" | "sv";
export type SupportLang = "en";
export type PrivateLearningItemId = `pli_${string}`;
export type CanonicalItemRef = { kind: "canonical"; lang: Lang; nid: string; conceptId: string };
export type PrivateItemRef = { kind: "private"; id: PrivateLearningItemId };
export type Provenance = { source: string; version: string; artifactId?: string; generatedAt: string };

export type AccountSaveRefusalKind = "conflict" | "limit";

export interface PrivateDocument {
  byteLength?: number;
  accountSave?:
    | { state: "pending"; refusal?: { kind: AccountSaveRefusalKind; revisionId: string } }
    | { state: "saved"; id: string };
  id: string; ownerProfileId: string; title: string; author?: string;
  inputType: "paste" | "txt" | "epub"; sourceUrl?: string; targetLang: Lang;
  supportLang: SupportLang; originalChecksum: string; activeRevisionId: string;
  importVersion: string; parserVersion: string; createdAt: string; openedAt: string;
  deletedAt?: string; preparation: "quick" | "whole"; rightsAssertedAt: string;
}
export interface DocumentRevision {
  id: string; documentId: string; normalizedChecksum: string; blockIds: string[];
  cursors: Partial<Record<"acquire"|"normalize"|"segment"|"analyze"|"link"|"translate", string>>;
  status: "processing" | "ready" | "paused" | "failed"; characterCount: number;
  tokenCount: number; sentenceCount: number; previousRevisionId?: string;
}
export interface DocumentBlock {
  id: string; revisionId: string; order: number;
  type: "heading" | "paragraph" | "list" | "quote" | "separator";
  displayText: string; analysisText: string; sourceStart?: number; sourceEnd?: number;
  epubLocation?: string;
}
export interface PrivateSentence {
  id: string; revisionId: string; blockId: string; order: number;
  displayText: string; normalizedText: string; charStartScalar: number; charEndScalar: number;
  language: Lang; variety: "unknown" | "neutral" | "sv-FI" | "sv-SE" | "other";
  analysisStatus: "pending" | "partial" | "ready" | "failed";
  pedagogicalStatus: "unassessed" | "eligible" | "ineligible";
}
export interface AnalysisReading {
  lemma: string; upos: string; morphology: Record<string, string | string[]>;
  score: number; source: "course-form" | "voikko" | "saldo" | "compound" | "stanza" | "learner";
  components?: string[]; particleSpan?: [number, number]; provenance: Provenance;
}
export interface TokenOccurrence {
  id: string; sentenceId: string; surface: string; tokenStart: number; tokenEnd: number;
  charStartScalar: number; charEndScalar: number; readings: AnalysisReading[];
  multiwordId?: string; canonicalLink?: CanonicalItemRef; privateItemId?: PrivateLearningItemId;
  ambiguity: "resolved" | "ranked" | "unresolved"; linkConfidence?: number; linkEvidence: string[];
}
export interface TranslationArtifact {
  id: string; cacheKey: string; scope: { kind: "sentence" | "block"; id: string };
  sourceLang: Lang; supportLang: SupportLang; contextHash: string; provider: string;
  providerVersion: string; glossaryVersion: string; output: string;
  alignment?: Array<{ sourceStart: number; sourceEnd: number; targetStart: number; targetEnd: number }>;
  author: "provider" | "learner"; parentId?: string; createdAt: string; billedChars?: number;
  status: "ready" | "retry" | "stale" | "error";
}
export interface PrivateLearningItem {
  id: PrivateLearningItemId; language: Lang; lemma: string; upos: string; sense: string;
  teachingCue: string; acceptedAnswers: string[]; forms: Record<string, string[]>;
  pronunciation?: string; occurrenceIds: string[]; fieldProvenance: Record<string, Provenance>;
  canonicalAlias?: CanonicalItemRef; state: "active" | "archived" | "deleted";
}
export interface PrivatePack {
  id: string; title: string; documentIds: string[];
  members: Array<{ ref: CanonicalItemRef | PrivateItemRef; origin: "manual" | "recommended"; order: number }>;
  view?: "source-essential" | "distinctive"; createdAt: string; updatedAt: string;
}
export interface PrivateStudyEvent {
  id: string; ts: string; itemId: PrivateLearningItemId; type: "review" | "attempt";
  rating?: 1 | 2 | 3 | 4; mode: string; outcome: string; evidence: Record<string, boolean | number | string>;
}
