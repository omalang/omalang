/**
 * Static grammar catalogue loader and progress derivation.
 *
 * Production reads a small mutable pointer and fetches the immutable release
 * and its release receipt on demand. There is no fixture fallback: a missing
 * pointer or release shows the unavailable state. The checked-in fixture is
 * reachable only from tests.
 */

import { isRecord, validReleaseReceipt } from "./grammarReferenceData";
import { isEmptyGrammar } from "./emptyGrammar.mjs";
import type { LanguageCode } from "./content";
import { omalangDevGrammar, resolveGrammarPublication } from "./grammarPublication";
export { GRAMMAR_CATALOG_POINTER_PATH, GRAMMAR_UNPUBLISHED_LANGUAGES, resolveGrammarPublication } from "./grammarPublication";
import type {
  GrammarConceptReviewCompletedEvent,
  GrammarLessonCompletedV2Event,
} from "./events";
import {
  isTypedInputCapability,
  type ExerciseCapability,
} from "./grammarContracts";
import type {
  GrammarExerciseInstance,
  GrammarExerciseOption,
  GrammarSurfaceLink,
} from "./grammarExercises";
import {
  conceptDueMs,
  replayGrammar,
  type GrammarConceptDefinition,
} from "./grammarScheduler";
import { previewBuild } from "./previewBuild";
import {
  compiledGrammarIdentity,
  grammarPeer,
  isGrammarBuildId,
  isGrammarDigest,
  matchesGrammarResponse,
  pageGrammarGrant,
  type GrammarGrant,
} from "./offline/grammarIdentity";

/** Test-only fixture paths. The production loader never touches these. */
export const GRAMMAR_FIXTURE_CATALOG_PATH: Partial<Record<LanguageCode, string>> = {
  fi: "/content/fi/grammar-fixture/catalog.json",
  sv: "/content/sv/grammar-fixture/catalog.json",
};

export interface GrammarCatalogConcept {
  conceptId: string;
  title: string;
  objective: string;
  band: string;
  publicationForm: "lessons" | "reference_only";
  prerequisiteIds: string[];
  lessonIds: string[];
  requiredLessons: number;
  requiredFacets: string[];
  explanation: {
    facets: Array<{ facetId: string; anchor: string; screens: string[]; links: GrammarSurfaceLink[] }>;
  };
}

export interface GrammarCatalogStep {
  stepId: string;
  facetId: string;
  /** The step's exercises in order: `exercise_instance_ids`, or `card_instance_ids` in a standard-546 lesson. */
  exerciseInstanceIds: string[];
  /**
   * Continuation step gate: every facet here must already be
   * taught before this step's activity is eligible. Empty for launch steps.
   */
  requiredPriorFacets?: string[];
  /** Teaching page shown before this step's exercises. */
  page?: GrammarTeachingPage;
}

/** A step's teaching page: prose, then worked examples by sentence id. */
export interface GrammarTeachingPage {
  pageRef: string;
  text: string;
  workedExampleSentenceIds: string[];
}

export interface GrammarCatalogLesson {
  lessonId: string;
  conceptId: string;
  sequence: number;
  title: string;
  steps: GrammarCatalogStep[];
  /** Served after every step: `transfer_exercise_instance_ids`, or `closing_exercise_instance_ids` in a standard-546 lesson. */
  transferExerciseInstanceIds: string[];
  /** Review state, e.g. "unreviewed"; absent when the catalogue gives none. */
  reviewStatus?: string;
}

export type GrammarCheckpointAnchor = { kind: "lesson" | "record"; id: string };

/**
 * A zero-Y continuation record: a review, handoff check,
 * consolidation check or review transfer. It reuses existing facets and
 * grants no coverage; `resolvedCheckpoint` places it, its own
 * `requiredPriorFacets` gate it.
 */
export interface GrammarContinuationRecord {
  recordId: string;
  curriculumId: string;
  kind: "review" | "handoff_check" | "consolidation_check" | "review_transfer";
  language: string;
  deliveryChunk: string;
  resolvedCheckpoint: {
    after: GrammarCheckpointAnchor;
    before: GrammarCheckpointAnchor | null;
    ordinal: number;
  };
  assessedFacets: string[];
  requiredPriorFacets: string[];
  capabilities: string[];
  recipes: Array<{ recipeId: string; conceptId: string; facetId: string; capability: string; role: "check" | "transfer" }>;
  exerciseInstanceIds: string[];
}

export interface GrammarSentenceToken {
  tokenIndex: number;
  displaySurface: string;
  charStart: number;
  charEnd: number;
  whitespaceAfter: string;
  tokenKind: string;
  requiresCard: boolean;
  supplied: boolean;
  cardId?: string;
}

export interface GrammarSentence {
  sentenceId: string;
  sentenceRevisionId: string;
  displayText: string;
  englishText: string;
  tokens: GrammarSentenceToken[];
}

export interface GrammarSuppliedChunk {
  chunkId: string;
  surface: string;
  conceptId: string;
  tokens: Array<{ surface: string; cardId: string }>;
}

export interface GrammarCatalog {
  schemaVersion: number;
  fixture: boolean;
  note?: string;
  language: string;
  release: string;
  concepts: GrammarCatalogConcept[];
  lessons: GrammarCatalogLesson[];
  exerciseInstances: Record<string, GrammarExerciseInstance>;
  sentences: Record<string, GrammarSentence>;
  suppliedChunks: GrammarSuppliedChunk[];
  cardLinks: Record<string, string[]>;
  /** Zero-Y continuation records; empty for launch catalogues. */
  continuationRecords?: GrammarContinuationRecord[];
  /** A preview catalogue (preview: true); only a preview build loads one. */
  preview?: boolean;
  /** Catalogue review state, e.g. "unreviewed"; a lesson's own state wins. */
  reviewStatus?: string;
}

/**
 * Catalogue schema versions this app understands. Version 2 is the first that
 * may carry continuation step gates and records; a catalogue
 * that carries them MUST declare version 2, so an app build that predates the
 * gate consumer (which accepts only 1) refuses it instead of silently dropping
 * the gates.
 */
export const GRAMMAR_CATALOG_SCHEMA_VERSIONS = [1, 2] as const;

const RECORD_KINDS = ["review", "handoff_check", "consolidation_check", "review_transfer"] as const;

function fail(detail: string): never {
  throw new Error(`Invalid grammar catalogue: ${detail}`);
}

function parseLinks(raw: unknown): GrammarSurfaceLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((link): link is Record<string, unknown> => isRecord(link))
    .map((link) => ({ surface: String(link.surface), cardId: String(link.card_id) }));
}

function parseOptions(raw: unknown): GrammarExerciseOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((option): option is Record<string, unknown> => isRecord(option))
    .map((option) => ({
      optionId: String(option.option_id),
      label: String(option.label),
      language: typeof option.language === "string" ? option.language : undefined,
      cardId: typeof option.card_id === "string" ? option.card_id : undefined,
    }));
}

function parseContract(raw: Record<string, unknown>): GrammarExerciseInstance["contract"] {
  const kind = String(raw.kind);
  switch (kind) {
    case "accepted_surfaces":
      return { kind, acceptedAnswers: (raw.accepted_answers as string[]) ?? [], orderAgnostic: raw.order_agnostic === true };
    case "verified_output":
      return { kind, acceptedAnswers: (raw.accepted_answers as string[]) ?? [] };
    case "option_ids":
      return { kind, correctOptionIds: (raw.correct_option_ids as string[]) ?? [] };
    case "feature_label":
      return { kind, featureLabel: String(raw.feature_label ?? "") };
    case "licensed_surface":
      return { kind, stem: String(raw.stem ?? ""), licensedEndings: (raw.licensed_endings as string[]) ?? [] };
    case "joint_answer":
      return {
        kind,
        parts: ((raw.parts as Array<Record<string, unknown>>) ?? []).map((part) => ({
          span: {
            tokenStart: Number((part.span as Record<string, unknown>).token_start),
            tokenEnd: Number((part.span as Record<string, unknown>).token_end),
          },
          acceptedAnswers: (part.accepted_answers as string[]) ?? [],
        })),
      };
    case "token_multiset":
      return {
        kind,
        accepted: ((raw.accepted as Array<Array<Record<string, unknown>>>) ?? []).map((answer) =>
          answer.map((requirement) => ({
            surface: String(requirement.surface),
            lemma: String(requirement.lemma),
            cardId: String(requirement.card_id),
            count: Number(requirement.count),
          }))
        ),
      };
    case "licensed_order":
      return {
        kind,
        licensedOrders: (raw.licensed_orders as string[][]) ?? [],
        groupedConstituents: raw.grouped_constituents as string[][] | undefined,
      };
    default:
      fail(`unknown answer contract ${kind}`);
  }
}

/** A step's teaching page, kept only when it has text. */
function optionalPage(raw: unknown): { page?: GrammarTeachingPage } {
  if (!isRecord(raw) || typeof raw.text !== "string" || !raw.text.trim()) return {};
  return {
    page: {
      pageRef: typeof raw.page_ref === "string" ? raw.page_ref : "",
      text: raw.text,
      workedExampleSentenceIds: Array.isArray(raw.worked_example_sentence_ids)
        ? raw.worked_example_sentence_ids.filter((id): id is string => typeof id === "string")
        : [],
    },
  };
}

/**
 * One sentence in the compiled catalogue's form (snake_case keys). The
 * catalogue and the Guided pack (`guidedPack.ts`) both read sentences here.
 */
export function parseGrammarSentence(id: string, raw: unknown): GrammarSentence {
  if (!isRecord(raw) || typeof raw.display_text !== "string" || !Array.isArray(raw.tokens)) {
    fail(`sentence ${id}`);
  }
  return {
    sentenceId: id,
    sentenceRevisionId: String(raw.sentence_revision_id),
    displayText: raw.display_text,
    englishText: typeof raw.english_text === "string" ? raw.english_text : "",
    tokens: (raw.tokens as Array<Record<string, unknown>>).map((token, index) => ({
      tokenIndex: typeof token.token_index === "number" ? token.token_index : index,
      displaySurface: String(token.display_surface),
      charStart: Number(token.char_start),
      charEnd: Number(token.char_end),
      whitespaceAfter: String(token.whitespace_after ?? ""),
      tokenKind: String(token.token_kind ?? "word"),
      requiresCard: token.requires_card === true || token.token_kind === "word" || token.token_kind === undefined,
      supplied: token.supplied === true,
      cardId: typeof token.card_id === "string" ? token.card_id : undefined,
    })),
  };
}

/**
 * One exercise item in the compiled catalogue's form (snake_case keys). The
 * catalogue also requires a tested facet; the Guided pack's cloze sentences
 * test none, so that rule stays with the caller.
 */
export function parseGrammarExerciseInstance(id: string, raw: unknown): GrammarExerciseInstance {
  if (!isRecord(raw)) fail(`exercise instance ${id}`);
  const tested = Array.isArray(raw.tested) ? raw.tested : [];
  if (!Array.isArray(raw.target_spans) || !isRecord(raw.contract)) {
    fail(`exercise instance ${id} fields`);
  }
  if (raw.exercise_instance_id !== id) fail(`exercise instance ${id} key mismatch`);
  return {
    exerciseInstanceId: id,
    language: String(raw.language),
    capability: raw.capability as ExerciseCapability,
    sentenceId: String(raw.sentence_id),
    sentenceRevisionId: String(raw.sentence_revision_id),
    tested: tested.map((entry) => ({
      conceptId: String((entry as Record<string, unknown>).concept_id),
      facetId: String((entry as Record<string, unknown>).facet_id),
    })),
    targetSpans: (raw.target_spans as Array<Record<string, unknown>>).map((span) => ({
      tokenStart: Number(span.token_start),
      tokenEnd: Number(span.token_end),
      cardId: typeof span.card_id === "string" ? span.card_id : undefined,
    })),
    prompt: isRecord(raw.prompt)
      ? {
          text: String(raw.prompt.text),
          language: typeof raw.prompt.language === "string" ? raw.prompt.language : undefined,
          meaningConstraint: typeof raw.prompt.meaning_constraint === "string" ? raw.prompt.meaning_constraint : undefined,
          gloss: typeof raw.prompt.gloss === "string" ? raw.prompt.gloss : undefined,
          links: parseLinks(raw.prompt.links),
        }
      : { text: "" },
    contract: parseContract(raw.contract as Record<string, unknown>),
    options: parseOptions(raw.options),
    distractors: Array.isArray(raw.distractors)
      ? raw.distractors
          .filter((distractor): distractor is Record<string, unknown> => isRecord(distractor))
          .map((distractor) => ({
            optionId: String(distractor.option_id),
            surface: String(distractor.surface),
            lemma: typeof distractor.lemma === "string" ? distractor.lemma : undefined,
            cardId: typeof distractor.card_id === "string" ? distractor.card_id : undefined,
            rejectionReason: String(distractor.rejection_reason),
          }))
      : undefined,
    variants:
      isRecord(raw.variants) &&
      typeof raw.variants.typed_id === "string" &&
      typeof raw.variants.non_typed_id === "string"
        ? { typedId: raw.variants.typed_id, nonTypedId: raw.variants.non_typed_id }
        : undefined,
    feedback: isRecord(raw.feedback) && isRecord(raw.feedback.explanation_ref)
      ? {
          explanationRef: {
            conceptId: String((raw.feedback.explanation_ref as Record<string, unknown>).concept_id),
            facetId: String((raw.feedback.explanation_ref as Record<string, unknown>).facet_id),
            anchor: String((raw.feedback.explanation_ref as Record<string, unknown>).anchor),
          },
          correction: typeof raw.feedback.correction === "string" ? raw.feedback.correction : undefined,
          links: parseLinks(raw.feedback.links),
        }
      : { explanationRef: { conceptId: "", facetId: "", anchor: "" } },
  };
}

export function parseGrammarCatalog(value: unknown, empty = false): GrammarCatalog {
  if (!isRecord(value)) fail("not an object");
  const schemaVersion = value.schema_version;
  if (schemaVersion !== 1 && schemaVersion !== 2) fail("unsupported schema version");
  if (typeof value.language !== "string") fail("missing language");
  if (typeof value.release !== "string") fail("missing release");
  if (!Array.isArray(value.concepts) || (!value.concepts.length && !empty)) fail("no concepts");
  if (!Array.isArray(value.lessons)) fail("no lessons");
  if (!isRecord(value.exercise_instances)) fail("no exercise instances");
  const concepts = value.concepts.map((raw, index) => {
    if (!isRecord(raw)) fail(`concept ${index} is not an object`);
    if (typeof raw.concept_id !== "string" || typeof raw.title !== "string") fail(`concept ${index} identity`);
    const explanation = raw.explanation;
    if (!isRecord(explanation) || !Array.isArray(explanation.facets)) fail(`concept ${index} explanation`);
    return {
      conceptId: raw.concept_id,
      title: raw.title,
      objective: typeof raw.objective === "string" ? raw.objective : "",
      band: typeof raw.band === "string" ? raw.band : "",
      publicationForm:
        raw.publication_form === "reference_only"
          ? ("reference_only" as const)
          : ("lessons" as const),
      prerequisiteIds: Array.isArray(raw.prerequisite_ids)
        ? raw.prerequisite_ids.filter((item): item is string => typeof item === "string")
        : [],
      lessonIds: Array.isArray(raw.lesson_ids)
        ? raw.lesson_ids.filter((item): item is string => typeof item === "string")
        : [],
      requiredLessons: typeof raw.required_lessons === "number" ? raw.required_lessons : 0,
      requiredFacets: Array.isArray(raw.required_facets)
        ? raw.required_facets.filter((item): item is string => typeof item === "string")
        : [],
      explanation: {
        facets: explanation.facets.map((facet, facetIndex) => {
          if (!isRecord(facet) || typeof facet.facet_id !== "string" || typeof facet.anchor !== "string" || !Array.isArray(facet.screens)) {
            fail(`concept ${index} facet ${facetIndex}`);
          }
          return {
            facetId: facet.facet_id,
            anchor: facet.anchor,
            screens: facet.screens.filter((screen): screen is string => typeof screen === "string"),
            links: parseLinks(facet.links) ?? [],
          };
        }),
      },
    };
  });
  const lessons = value.lessons.map((raw, index) => {
    if (!isRecord(raw) || typeof raw.lesson_id !== "string" || typeof raw.concept_id !== "string") {
      fail(`lesson ${index}`);
    }
    if (!Array.isArray(raw.steps)) fail(`lesson ${index} steps`);
    // A standard-546 lesson
    // lists each step's exercises as card_instance_ids and its closing items as
    // closing_exercise_instance_ids; every other lesson reads exercise_instance_ids and
    // transfer_exercise_instance_ids as before. The lesson's shape alone picks the
    // fields: the other shape's fields, if present, are ignored.
    const standard = raw.shape === "standard-546";
    const stepKey = standard ? "card_instance_ids" : "exercise_instance_ids";
    const closing = standard ? raw.closing_exercise_instance_ids : raw.transfer_exercise_instance_ids;
    return {
      lessonId: raw.lesson_id,
      conceptId: raw.concept_id,
      sequence: typeof raw.sequence === "number" ? raw.sequence : index + 1,
      title: typeof raw.title === "string" ? raw.title : raw.lesson_id,
      steps: raw.steps.map((step, stepIndex) => {
        const listed = isRecord(step) ? step[stepKey] : undefined;
        if (!isRecord(step) || typeof step.step_id !== "string" || typeof step.facet_id !== "string" || !Array.isArray(listed)) {
          fail(`lesson ${index} step ${stepIndex}`);
        }
        return {
          stepId: step.step_id,
          facetId: step.facet_id,
          exerciseInstanceIds: listed.filter((item): item is string => typeof item === "string"),
          requiredPriorFacets: parseFacetList(
            step.required_prior_facets,
            `lesson ${index} step ${stepIndex} required_prior_facets`,
            schemaVersion
          ),
          ...optionalPage(step.page),
        };
      }),
      transferExerciseInstanceIds: Array.isArray(closing)
        ? closing.filter((item): item is string => typeof item === "string")
        : [],
      ...(typeof raw.review_status === "string" ? { reviewStatus: raw.review_status } : {}),
    };
  });
  const sentences: Record<string, GrammarSentence> = {};
  if (isRecord(value.sentences)) {
    for (const [id, raw] of Object.entries(value.sentences)) {
      sentences[id] = parseGrammarSentence(id, raw);
    }
  }
  const instances: Record<string, GrammarExerciseInstance> = {};
  for (const [id, raw] of Object.entries(value.exercise_instances)) {
    if (!isRecord(raw)) fail(`exercise instance ${id}`);
    const tested = Array.isArray(raw.tested) ? raw.tested : [];
    if (!tested.length) fail(`exercise instance ${id} fields`);
    instances[id] = parseGrammarExerciseInstance(id, raw);
  }
  for (const [id, instance] of Object.entries(instances)) {
    if (!isTypedInputCapability(instance.capability)) continue;
    const variantId = instance.variants?.nonTypedId;
    if (!variantId) fail(`exercise instance ${id} is typed but declares no non-typed variant`);
    const variant = instances[variantId];
    if (!variant) fail(`exercise instance ${id} names missing non-typed variant ${variantId}`);
    if (isTypedInputCapability(variant.capability)) {
      fail(`exercise instance ${id} variant ${variantId} is still a typed capability`);
    }
    if (
      variant.tested.length !== instance.tested.length ||
      variant.tested.some(
        (entry, index) =>
          entry.conceptId !== instance.tested[index].conceptId ||
          entry.facetId !== instance.tested[index].facetId
      )
    ) {
      fail(`exercise instance ${id} variant ${variantId} tests a different decision`);
    }
  }
  const suppliedChunks: GrammarSuppliedChunk[] = [];
  if (Array.isArray(value.supplied_chunks)) {
    for (const raw of value.supplied_chunks) {
      if (!isRecord(raw) || !Array.isArray(raw.tokens)) fail("supplied chunk fields");
      suppliedChunks.push({
        chunkId: String(raw.chunk_id),
        surface: String(raw.surface),
        conceptId: String(raw.concept_id ?? ""),
        tokens: raw.tokens
          .filter((token): token is Record<string, unknown> => isRecord(token))
          .map((token) => ({ surface: String(token.surface), cardId: String(token.card_id) })),
      });
    }
  }
  const cardLinks: Record<string, string[]> = {};
  if (isRecord(value.card_links)) {
    for (const [surface, cards] of Object.entries(value.card_links)) {
      if (Array.isArray(cards)) {
        cardLinks[surface] = cards.filter((card): card is string => typeof card === "string");
      }
    }
  }
  const continuationRecords = parseContinuationRecords(value.continuation_records, schemaVersion);
  const catalog: GrammarCatalog = {
    schemaVersion,
    fixture: value.fixture === true,
    note: typeof value.note === "string" ? value.note : undefined,
    language: value.language,
    release: value.release,
    concepts,
    lessons,
    exerciseInstances: instances,
    sentences,
    suppliedChunks,
    cardLinks,
    continuationRecords,
    ...(value.preview === true ? { preview: true } : {}),
    ...(typeof value.review_status === "string" ? { reviewStatus: value.review_status } : {}),
  };
  validateContinuationReferences(catalog);
  return catalog;
}

const FACET_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Strict unique facet-id list; any continuation data requires schema 2. */
function parseFacetList(raw: unknown, where: string, schemaVersion: 1 | 2, nonEmpty = false): string[] {
  if (raw === undefined) {
    if (nonEmpty) fail(`${where} missing`);
    return [];
  }
  if (!Array.isArray(raw)) fail(`${where} must be an array`);
  if (raw.length > 0 && schemaVersion < 2) {
    fail(`${where}: continuation gates require schema_version 2`);
  }
  if (nonEmpty && raw.length === 0) fail(`${where} must not be empty`);
  const seen = new Set<string>();
  for (const facet of raw) {
    if (typeof facet !== "string" || !FACET_ID_RE.test(facet)) fail(`${where} has an invalid facet id`);
    if (seen.has(facet)) fail(`${where} repeats ${facet}`);
    seen.add(facet);
  }
  return raw as string[];
}

function parseAnchor(raw: unknown, where: string): GrammarCheckpointAnchor {
  if (!isRecord(raw) || (raw.kind !== "lesson" && raw.kind !== "record") || typeof raw.id !== "string" || !raw.id) {
    fail(`${where} anchor`);
  }
  return { kind: raw.kind, id: raw.id };
}

function parseContinuationRecords(raw: unknown, schemaVersion: 1 | 2): GrammarContinuationRecord[] {
  if (raw === undefined) return [];
  if (schemaVersion < 2) fail("continuation_records require schema_version 2");
  if (!Array.isArray(raw)) fail("continuation_records must be an array");
  const seen = new Set<string>();
  return raw.map((entry, index) => {
    const where = `continuation record ${index}`;
    if (!isRecord(entry)) fail(where);
    if (typeof entry.record_id !== "string" || !/^cr-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.record_id)) fail(`${where} record_id`);
    if (seen.has(entry.record_id)) fail(`${where} duplicates ${entry.record_id}`);
    seen.add(entry.record_id);
    if (typeof entry.curriculum_id !== "string" || !entry.curriculum_id) fail(`${where} curriculum_id`);
    if (!RECORD_KINDS.includes(entry.kind as (typeof RECORD_KINDS)[number])) fail(`${where} kind`);
    // Zero-Y by contract: a record can never add coverage.
    if (entry.Y !== 0 || entry.new_coverage !== false) fail(`${where} must be zero-Y with no new coverage`);
    if (typeof entry.language !== "string" || typeof entry.delivery_chunk !== "string") fail(`${where} language/chunk`);
    const checkpoint = entry.resolved_checkpoint;
    if (!isRecord(checkpoint)) fail(`${where} resolved_checkpoint`);
    const ordinal = checkpoint.ordinal;
    if (typeof ordinal !== "number" || !Number.isInteger(ordinal) || ordinal < 1) fail(`${where} ordinal`);
    const recipes = entry.recipes;
    if (!Array.isArray(recipes) || recipes.length === 0) fail(`${where} recipes`);
    const capabilities = entry.capabilities;
    if (!Array.isArray(capabilities) || !capabilities.length || !capabilities.every((c) => typeof c === "string")) {
      fail(`${where} capabilities`);
    }
    const ids = entry.exercise_instance_ids;
    if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === "string")) fail(`${where} exercise_instance_ids`);
    return {
      recordId: entry.record_id,
      curriculumId: entry.curriculum_id,
      kind: entry.kind as GrammarContinuationRecord["kind"],
      language: entry.language,
      deliveryChunk: entry.delivery_chunk,
      resolvedCheckpoint: {
        after: parseAnchor(checkpoint.after, `${where} after`),
        before:
          checkpoint.before === null || checkpoint.before === undefined
            ? null
            : parseAnchor(checkpoint.before, `${where} before`),
        ordinal,
      },
      assessedFacets: parseFacetList(entry.assessed_facets, `${where} assessed_facets`, schemaVersion, true),
      requiredPriorFacets: parseFacetList(entry.required_prior_facets, `${where} required_prior_facets`, schemaVersion),
      capabilities: capabilities as string[],
      recipes: recipes.map((recipe, recipeIndex) => {
        if (
          !isRecord(recipe) ||
          typeof recipe.recipe_id !== "string" ||
          typeof recipe.concept_id !== "string" ||
          typeof recipe.facet_id !== "string" ||
          typeof recipe.capability !== "string" ||
          (recipe.role !== "check" && recipe.role !== "transfer")
        ) {
          fail(`${where} recipe ${recipeIndex}`);
        }
        return {
          recipeId: recipe.recipe_id,
          conceptId: recipe.concept_id,
          facetId: recipe.facet_id,
          capability: recipe.capability,
          role: recipe.role,
        };
      }),
      exerciseInstanceIds: ids as string[],
    };
  });
}

/**
 * Cross-reference checks: every gate names a facet this catalogue can teach
 * (an unteachable gate would block forever), every record anchor exists, and
 * every record exercise exists. Fails loudly rather than dropping a gate.
 */
function validateContinuationReferences(catalog: GrammarCatalog): void {
  const teachable = new Set(catalog.lessons.flatMap((lesson) => lesson.steps.map((step) => step.facetId)));
  const lessonIds = new Set(catalog.lessons.map((lesson) => lesson.lessonId));
  const records = catalog.continuationRecords ?? [];
  const recordIds = new Set(records.map((record) => record.recordId));
  for (const lesson of catalog.lessons) {
    for (const step of lesson.steps) {
      for (const facet of step.requiredPriorFacets ?? []) {
        if (!teachable.has(facet)) fail(`lesson ${lesson.lessonId} step ${step.stepId} gate names unknown facet ${facet}`);
      }
    }
  }
  for (const record of records) {
    for (const facet of [...record.assessedFacets, ...record.requiredPriorFacets]) {
      if (!teachable.has(facet)) fail(`record ${record.recordId} names unknown facet ${facet}`);
    }
    for (const anchor of [record.resolvedCheckpoint.after, record.resolvedCheckpoint.before]) {
      if (!anchor) continue;
      const known = anchor.kind === "lesson" ? lessonIds.has(anchor.id) : recordIds.has(anchor.id);
      if (!known) fail(`record ${record.recordId} anchor ${anchor.kind} ${anchor.id} is unknown`);
    }
    for (const id of record.exerciseInstanceIds) {
      if (!catalog.exerciseInstances[id]) fail(`record ${record.recordId} exercise ${id} is missing`);
    }
  }
}

/** The sentence shown behind an exercise, resolved by sentence id. */
export function sentenceForExercise(
  catalog: GrammarCatalog,
  instance: GrammarExerciseInstance
): GrammarSentence | undefined {
  return catalog.sentences[instance.sentenceId];
}

/**
 * Lesson opening explanation: the first
 * distinction is explained with its illustrative sentences before any check.
 */
export interface GrammarLessonIntro {
  title: string;
  facetId: string;
  screens: string[];
  examples: GrammarSentence[];
}

export function lessonIntro(
  catalog: GrammarCatalog,
  lesson: GrammarCatalogLesson
): GrammarLessonIntro | null {
  const concept = catalog.concepts.find((entry) => entry.conceptId === lesson.conceptId);
  const firstStep = lesson.steps[0];
  if (!concept || !firstStep) return null;
  if (firstStep.page) return pageIntro(catalog, concept.title, firstStep.facetId, firstStep.page);
  const facet = concept.explanation.facets.find((entry) => entry.facetId === firstStep.facetId);
  const exampleIds = [
    ...firstStep.exerciseInstanceIds,
    ...lesson.transferExerciseInstanceIds,
  ];
  const examples = exampleIds
    .map((id) => catalog.exerciseInstances[id])
    .filter((instance): instance is GrammarExerciseInstance => instance !== undefined)
    .map((instance) => catalog.sentences[instance.sentenceId])
    .filter((sentence): sentence is GrammarSentence => sentence !== undefined)
    .slice(0, 3);
  return {
    // Facet ids are internal: the catalogue carries
    // no facet titles, so the learner sees the concept's own title.
    title: concept.title,
    facetId: firstStep.facetId,
    screens: facet?.screens ?? [concept.objective],
    examples,
  };
}

/** A teaching page as an explanation screen: paragraphs split on blank lines, then its worked examples. */
function pageIntro(
  catalog: GrammarCatalog,
  title: string,
  facetId: string,
  page: GrammarTeachingPage
): GrammarLessonIntro {
  return {
    title,
    facetId,
    screens: page.text
      .split(/\n\s*\n/)
      .map((paragraph) => paragraph.trim())
      .filter((paragraph) => paragraph.length > 0),
    examples: page.workedExampleSentenceIds
      .map((id) => catalog.sentences[id])
      .filter((sentence): sentence is GrammarSentence => sentence !== undefined),
  };
}

/**
 * The teaching pages of a lesson's later steps, keyed by the position of the
 * step's first exercise in lessonExerciseInstances. In the standard flow,
 * lessonIntro serves the first page. A bite needs every authored chunk page
 * (including its first), matched to the step that supplied the chunk.
 */
export function lessonStepPages(
  catalog: GrammarCatalog,
  lesson: GrammarCatalogLesson,
  biteChunks?: readonly { stepId: string; start: number }[]
): Record<number, GrammarLessonIntro> {
  const concept = catalog.concepts.find((entry) => entry.conceptId === lesson.conceptId);
  const title = concept?.title ?? lesson.title;
  const pages: Record<number, GrammarLessonIntro> = {};
  if (biteChunks) {
    for (const chunk of biteChunks) {
      const step = lesson.steps.find((entry) => entry.stepId === chunk.stepId);
      if (step?.page) pages[chunk.start] = pageIntro(catalog, title, step.facetId, step.page);
    }
    return pages;
  }
  let start = 0;
  lesson.steps.forEach((step, stepIndex) => {
    if (stepIndex > 0 && start > 0 && step.page) {
      pages[start] = pageIntro(catalog, title, step.facetId, step.page);
    }
    start += step.exerciseInstanceIds.filter((id) => catalog.exerciseInstances[id] !== undefined).length;
  });
  return pages;
}

/** Whether a lesson shows the Unreviewed badge: its own review state, else the catalogue's. */
export function lessonUnreviewed(catalog: GrammarCatalog, lesson: GrammarCatalogLesson): boolean {
  return (lesson.reviewStatus ?? catalog.reviewStatus) === "unreviewed";
}

function resolveContentPath(pointerPath: string, relative: string): string {
  const parts = pointerPath.split("/");
  parts.pop();
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

interface GrammarCatalogPointer {
  releaseId: string;
  catalogPath: string;
  releaseReceiptPath: string;
  catalogSha256: string;
  receiptSha256: string;
}

export function parseGrammarCatalogPointer(value: unknown, language: string): GrammarCatalogPointer {
  if (!isRecord(value)) fail("pointer is not an object");
  if (value.schema_version !== 1) fail("unsupported pointer schema version");
  if (value.language !== language) fail("pointer language does not match");
  if (typeof value.release_id !== "string" || !value.release_id) fail("pointer release id");
  if (typeof value.catalog_path !== "string" || !value.catalog_path) fail("pointer catalogue path");
  if (typeof value.release_receipt_path !== "string" || !value.release_receipt_path) fail("pointer receipt path");
  if (typeof value.catalog_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.catalog_sha256)) {
    fail("pointer catalogue hash");
  }
  if (typeof value.receipt_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.receipt_sha256)) {
    fail("pointer receipt hash");
  }
  return {
    releaseId: value.release_id,
    catalogPath: value.catalog_path,
    releaseReceiptPath: value.release_receipt_path,
    catalogSha256: value.catalog_sha256,
    receiptSha256: value.receipt_sha256,
  };
}

import { binding, privateGuided, sha256Hex } from "./alphaBinding";

type CatalogVerification = Pick<GrammarGrant, "identity" | "current">;
const verifiedGrants = new WeakMap<GrammarCatalog, CatalogVerification>();
export function currentSvCatalog(catalog: GrammarCatalog): boolean {
  try {
    const grant = verifiedGrants.get(catalog);
    const sv = binding("sv").sv!;
    return !!grant && grant.current() && catalog.language === "sv" && catalog.release === sv.releaseId &&
      grant.identity.releaseId === sv.releaseId && grant.identity.pointerSha256 === sv.pointerSha256 &&
      grant.identity.catalogSha256 === sv.catalogSha256 && grant.identity.receiptSha256 === sv.receiptSha256;
  } catch { return false; }
}

export interface LoadGrammarCatalogOptions {
  /** Explicit pointer path. Production uses the language's default pointer. */
  pointerPath?: string;
}

function isMissingGrammarResource(response: Response, path: string): boolean {
  if (response.ok) return false;
  if (response.status === 404 || response.status === 410) return true;
  throw new Error("Grammar catalogue request failed with HTTP " + response.status + ": " + path);
}

/**
 * Fetch a published grammar catalogue through its pointer and release receipt.
 *
 * There is deliberately no fixture fallback: a missing pointer or release,
 * invalid receipt, or hash mismatch returns null so callers show the
 * unavailable state. Other non-success HTTP responses throw so callers can
 * expose a retry path. Both artifacts are verified against the pointer hashes.
 */
const catalogMemo = new Map<LanguageCode, { promise: Promise<GrammarCatalog | null>; grant?: GrammarGrant }>();

/** Drop memoised catalogues (tests and explicit reloads). */
export function clearGrammarCatalogMemo(): void {
  catalogMemo.clear();
}

/**
 * With the default fetcher and pointer, a verified catalogue is
 * memoised per language for the page's lifetime, so remounting grammar routes
 * no longer refetches, re-hashes and re-parses it. Null and failures are not
 * memoised, so a transient error recovers on the next load.
 */
export async function loadGrammarCatalog(
  language: LanguageCode,
  fetcher?: typeof fetch,
  options: LoadGrammarCatalogOptions = {}
): Promise<GrammarCatalog | null> {
  if (fetcher || options.pointerPath) {
    if (language === "sv" && privateGuided()) return null;
    return fetchGrammarCatalog(language, fetcher ?? fetch, options);
  }
  if (!resolveGrammarPublication(language).pointerPath) return null;

  const grant = language === "fi" ? undefined : await pageGrammarGrant(language, true);
  if (language !== "fi" && !grant) {
    catalogMemo.delete(language);
    return null;
  }

  let memo = catalogMemo.get(language);
  if (!memo || memo.grant?.controller !== grant?.controller || (memo.grant && (!memo.grant.current() ||
      (language === "sv" && privateGuided() && JSON.stringify(memo.grant.identity) !== JSON.stringify(grant?.identity))))) {
    memo = { promise: fetchGrammarCatalog(language, fetch, options, grant), grant };
    catalogMemo.set(language, memo);
  }
  try {
    const catalog = await memo.promise;
    if (grant && (!grant.current() || (catalog && language === "sv" && privateGuided() && !currentSvCatalog(catalog)))) {
      if (catalogMemo.get(language) === memo) catalogMemo.delete(language);
      return null;
    }
    if (!catalog && catalogMemo.get(language) === memo) catalogMemo.delete(language);
    return catalog;
  } catch (error) {
    if (catalogMemo.get(language) === memo) catalogMemo.delete(language);
    if (grant && !grant.current()) return null;
    throw error;
  }
}

/** An older worker can serve identical study files without granting access to its build's storage. */
export async function loadControlledStudyCatalog(
  language: LanguageCode,
  controller: ServiceWorker,
): Promise<GrammarCatalog | null> {
  const buildId = process.env.NEXT_PUBLIC_POLKU_BUILD_ID;
  const identity = compiledGrammarIdentity(language);
  if (!resolveGrammarPublication(language).pointerPath || !isGrammarBuildId(buildId) ||
      !identity || !isGrammarDigest(identity.pointerSha256)) return null;

  const current = () => navigator.serviceWorker?.controller === controller;
  const reply = await grammarPeer(controller, language);
  if (!current() || reply?.pointerSha256 !== identity.pointerSha256) {
    throw new Error("Grammar controller unavailable");
  }
  if (reply.buildId === buildId) return loadGrammarCatalog(language);

  // Cross-build reads must never populate the ordinary catalogue memo.
  const catalog = await fetchGrammarCatalog(language, fetch, {}, { identity, current }, true);
  if (!catalog || !current()) throw new Error("Grammar controller unavailable");
  return catalog;
}

function matchesStudyResponse(response: Response, path: string): boolean {
  if (response.status !== 200 || response.redirected) return false;
  if (!response.url) return true; // A worker snapshot can be a synthetic response.
  const actual = new URL(response.url);
  return actual.origin === location.origin && actual.pathname === path;
}

async function fetchGrammarCatalog(
  language: LanguageCode,
  fetcher: typeof fetch,
  options: LoadGrammarCatalogOptions,
  grant?: CatalogVerification,
  crossBuild = false,
): Promise<GrammarCatalog | null> {
  const publication = resolveGrammarPublication(language);
  const pointerPath = omalangDevGrammar() ? publication.pointerPath : options.pointerPath ?? publication.pointerPath;
  if (!pointerPath) return null;
  // no-cache revalidates every time (ETag -> 304); the pointer's hashes still
  // gate the receipt and catalogue bytes below.
  const pointerResponse = await fetcher(pointerPath, { cache: "no-cache" });
  if (crossBuild && !matchesStudyResponse(pointerResponse, pointerPath)) return null;
  if (isMissingGrammarResource(pointerResponse, pointerPath)) return null;
  if (grant && (!await matchesGrammarResponse(pointerResponse, grant.identity.pointerSha256) || !grant.current())) return null;
  const rawPointer: unknown = await pointerResponse.json();
  const pointer = parseGrammarCatalogPointer(rawPointer, language);

  // Receipt and catalogue both come from the pointer, so fetch them together
  // instead of as two more serial round trips.
  const receiptPath = resolveContentPath(pointerPath, pointer.releaseReceiptPath);
  const catalogPath = resolveContentPath(pointerPath, pointer.catalogPath);
  if (crossBuild) {
    if (!grant?.current()) return null;
    const { identity } = grant;
    if (pointer.releaseId !== identity.releaseId || receiptPath !== identity.receiptPath ||
        catalogPath !== identity.catalogPath || pointer.receiptSha256 !== identity.receiptSha256 ||
        pointer.catalogSha256 !== identity.catalogSha256) return null;
  }
  const [receiptResponse, catalogResponse] = await Promise.all([
    fetcher(receiptPath, { cache: "no-cache" }),
    fetcher(catalogPath, { cache: "no-cache" }),
  ]);
  if (crossBuild && (!matchesStudyResponse(receiptResponse, receiptPath) ||
      !matchesStudyResponse(catalogResponse, catalogPath))) return null;
  if (isMissingGrammarResource(receiptResponse, receiptPath)) return null;
  if (isMissingGrammarResource(catalogResponse, catalogPath)) return null;
  const [receiptBody, catalogBody] = await Promise.all([
    receiptResponse.arrayBuffer(),
    catalogResponse.arrayBuffer(),
  ]);
  if (!globalThis.crypto?.subtle) return null;
  if ((await sha256Hex(receiptBody)) !== pointer.receiptSha256) return null;
  if ((await sha256Hex(catalogBody)) !== pointer.catalogSha256) return null;
  const receipt = JSON.parse(new TextDecoder().decode(receiptBody));
  // An unpublished preview loads only in
  // a preview build; a public build shows the unavailable state instead. The
  // flag is read on the raw JSON, before any schema check, so a flagged file
  // that would not validate or parse still gives null rather than an error.
  if (!previewBuild() && isRecord(receipt) && receipt.preview === true) return null;
  const rawCatalog: unknown = JSON.parse(new TextDecoder().decode(catalogBody));
  const empty = isRecord(rawPointer) && rawPointer.content_status === "production" &&
    isEmptyGrammar(language, pointer.releaseId, rawCatalog, receipt);
  if (!previewBuild() && isRecord(rawCatalog) && rawCatalog.preview === true) return null;
  if (!empty && !validReleaseReceipt(receipt, pointer, language)) return null;
  const catalog = parseGrammarCatalog(rawCatalog, empty);
  if (catalog.release !== pointer.releaseId) return null;
  if (catalog.language !== language) return null;
  if (grant && language === "sv") {
    if (!grant.current() || (privateGuided() && (pointer.catalogSha256 !== grant.identity.catalogSha256 ||
        pointer.receiptSha256 !== grant.identity.receiptSha256 || pointer.releaseId !== grant.identity.releaseId))) return null;
    verifiedGrants.set(catalog, grant);
    if (privateGuided() && !currentSvCatalog(catalog)) return null;
  }
  return catalog;
}

export function definitionsFromCatalog(catalog: GrammarCatalog): GrammarConceptDefinition[] {
  return catalog.concepts.map((concept) => ({
    conceptId: concept.conceptId,
    language: catalog.language,
    requiredLessonIds: concept.lessonIds,
    requiredFacets: concept.requiredFacets,
    prerequisiteIds: concept.prerequisiteIds,
  }));
}

export interface GrammarConceptProgressSummary {
  conceptId: string;
  title: string;
  band: string;
  referenceOnly: boolean;
  covered: boolean;
  coveredAt: number | null;
  dueMs: number | null;
  due: boolean;
  unlocked: boolean;
  nextLessonId: string | null;
}

export function deriveConceptProgress(
  catalog: GrammarCatalog,
  events: readonly (GrammarLessonCompletedV2Event | GrammarConceptReviewCompletedEvent)[],
  now: number = Date.now()
): GrammarConceptProgressSummary[] {
  const definitions = definitionsFromCatalog(catalog);
  const replay = replayGrammar(events, definitions);
  const coveredIds = new Set(
    [...replay.states.values()].filter((state) => state.coveredAt !== null).map((state) => state.conceptId)
  );
  return catalog.concepts.map((concept) => {
    const referenceOnly = concept.publicationForm === "reference_only";
    const state = replay.states.get(concept.conceptId);
    const covered = !referenceOnly && state?.coveredAt !== null && state?.coveredAt !== undefined;
    const dueMs = referenceOnly ? null : state ? conceptDueMs(state) : null;
    const unlocked = concept.prerequisiteIds.every((id) => coveredIds.has(id));
    const completed = new Set(state?.completedLessonIds ?? []);
    const nextLesson = referenceOnly
      ? undefined
      : [...catalog.lessons]
          .filter((lesson) => lesson.conceptId === concept.conceptId)
          .sort((a, b) => a.sequence - b.sequence)
          .find((lesson) => !completed.has(lesson.lessonId));
    return {
      conceptId: concept.conceptId,
      title: concept.title,
      band: concept.band,
      referenceOnly,
      covered,
      coveredAt: referenceOnly ? null : state?.coveredAt ?? null,
      dueMs,
      due: dueMs !== null && dueMs <= now,
      unlocked,
      nextLessonId: nextLesson?.lessonId ?? null,
    };
  });
}

/**
 * The next lesson to recommend. `isStartable` skips a lesson whose
 * step gates are not met; that concept then waits (lesson order within a
 * concept is kept) while the next concept's lesson may be offered.
 */
export function recommendedNextLesson(
  catalog: GrammarCatalog,
  progress: readonly GrammarConceptProgressSummary[],
  isStartable: (lesson: GrammarCatalogLesson) => boolean = () => true
): GrammarCatalogLesson | null {
  const ordered = [...catalog.lessons].sort((a, b) => a.sequence - b.sequence);
  for (const entry of progress) {
    if (!entry.unlocked || entry.covered || !entry.nextLessonId) continue;
    const lesson = ordered.find((candidate) => candidate.lessonId === entry.nextLessonId);
    if (lesson && isStartable(lesson)) return lesson;
  }
  return null;
}

/** Lesson exercise sequence: every step, then transfer. */
export function lessonExerciseInstances(
  catalog: GrammarCatalog,
  lesson: GrammarCatalogLesson
): GrammarExerciseInstance[] {
  const ids = [
    ...lesson.steps.flatMap((step) => step.exerciseInstanceIds),
    ...lesson.transferExerciseInstanceIds,
  ];
  return ids
    .map((id) => catalog.exerciseInstances[id])
    .filter((instance): instance is GrammarExerciseInstance => instance !== undefined);
}

/**
 * Serve the learner's typing preference:
 *
 * - typing available: the authored sequence, including its typed items;
 * - typing off: every typed item is replaced by its non-typed equivalent on
 *   the same grammatical decision (choice or blank-choice). An item is never
 *   dropped and progress is never blocked.
 */
export function selectGrammarExerciseInstances(
  catalog: GrammarCatalog,
  instances: readonly GrammarExerciseInstance[],
  typingAvailable: boolean
): GrammarExerciseInstance[] {
  if (typingAvailable) return [...instances];
  return instances.map((instance) => {
    if (!isTypedInputCapability(instance.capability)) return instance;
    const variantId = instance.variants?.nonTypedId;
    const variant = variantId ? catalog.exerciseInstances[variantId] : undefined;
    if (!variant || isTypedInputCapability(variant.capability)) {
      throw new Error(
        `Grammar catalogue cannot serve ${instance.exerciseInstanceId} without typing: no non-typed equivalent`
      );
    }
    return variant;
  });
}


