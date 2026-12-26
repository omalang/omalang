import { isEmptyGrammar } from "./emptyGrammar.mjs";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validReleaseReceipt(value: unknown, pointer: { releaseId: string }, language: string): boolean {
  if (!isRecord(value)) return false;
  if (value.schema_version !== 1) return false;
  if (value.language !== language) return false;
  if (value.release_id !== pointer.releaseId) return false;
  if (typeof value.compiler_version !== "string" || !value.compiler_version) return false;
  if (!isRecord(value.source_hashes) || !Object.keys(value.source_hashes).length) return false;
  if (!Array.isArray(value.typed_verdicts) || !value.typed_verdicts.length) return false;
  if (!isRecord(value.aggregate_counts)) return false;
  return typeof value.aggregate_counts.exercise_instances === "number";
}

function excluded(value: unknown): boolean {
  return isRecord(value) && (value.fixture === true || value.preview === true ||
    value.review_status === "unreviewed" ||
    ("content_status" in value && value.content_status !== "production"));
}

function readableId(id: unknown): id is string {
  return typeof id === "string" && !!id.trim() && ![".", "..", "__shell"].includes(id) &&
    !/[/\\\x00-\x1f\x7f-\x9f]/.test(id) && decodeURIComponent(encodeURIComponent(id)) === id;
}

function projectConcept(value: unknown) {
  if (!isRecord(value) || !readableId(value.concept_id) ||
      typeof value.title !== "string" || !value.title.trim() ||
      !isRecord(value.explanation) || !Array.isArray(value.explanation.facets)) {
    throw new Error("Invalid grammar reference concept");
  }
  const facets = value.explanation.facets.map((facet: unknown) => {
    if (!isRecord(facet) || typeof facet.facet_id !== "string" ||
        typeof facet.anchor !== "string" || !Array.isArray(facet.screens)) {
      throw new Error("Invalid grammar reference facet");
    }
    const screens = facet.screens.filter((screen): screen is string => typeof screen === "string");
    return { facetId: facet.facet_id, anchor: facet.anchor, screens };
  });
  if (!facets.some((facet) => facet.screens.some((screen) => screen.trim()))) {
    throw new Error("Missing grammar reference explanation");
  }
  return {
    conceptId: value.concept_id,
    title: value.title,
    objective: typeof value.objective === "string" ? value.objective : "",
    publicationForm: value.publication_form === "reference_only" ? "reference_only" as const : "lessons" as const,
    explanation: { facets },
  };
}

/** Shared by the build and the reader. No study records escape the projection. */
export function parseGrammarReferenceCatalog(
  language: string, identity: { releaseId: string }, receipt: unknown, raw: unknown, pointerExcluded = false,
) {
  if (!isRecord(receipt) || !isRecord(raw) || receipt.language !== language || raw.language !== language ||
      receipt.release_id !== identity.releaseId || raw.release !== identity.releaseId) {
    throw new Error("Grammar reference identity mismatch");
  }
  if (pointerExcluded || excluded(receipt) || excluded(raw) ||
      (Array.isArray(raw.lessons) && raw.lessons.some(excluded))) return null;
  if (isEmptyGrammar(language, identity.releaseId, raw, receipt)) return null;
  if (!validReleaseReceipt(receipt, identity, language) || (raw.schema_version !== 1 && raw.schema_version !== 2) ||
      !Array.isArray(raw.concepts) ||
      !raw.concepts.length || !Array.isArray(raw.lessons)) {
    throw new Error("Invalid grammar reference release");
  }
  const concepts = raw.concepts.map(projectConcept);
  if (new Set(concepts.map((item) => item.conceptId)).size !== concepts.length) {
    throw new Error("Duplicate grammar reference concept");
  }
  const lessonHeadings = new Map<string, Map<string, string>>();
  for (const lesson of raw.lessons) {
    if (!isRecord(lesson) || typeof lesson.concept_id !== "string" ||
        typeof lesson.lesson_id !== "string" || !Array.isArray(lesson.steps)) {
      throw new Error("Invalid grammar reference lesson");
    }
    if (!lesson.steps.length) continue;
    const first = lesson.steps[0]?.facet_id;
    if (typeof first !== "string") throw new Error("Invalid grammar reference step");
    if (!first) continue;
    const headings = lessonHeadings.get(lesson.concept_id) ?? new Map<string, string>();
    if (!headings.has(first)) headings.set(first, typeof lesson.title === "string" ? lesson.title : lesson.lesson_id);
    lessonHeadings.set(lesson.concept_id, headings);
  }
  return { concepts, lessonHeadings };
}

export type GrammarReferenceCatalog = NonNullable<ReturnType<typeof parseGrammarReferenceCatalog>>;
