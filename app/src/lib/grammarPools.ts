/**
 * Grammar pool descriptors, gates and exhaustion proofs.
 *
 * The pack identity includes language, concept/facet scope, release, capability
 * policy and gate-policy revision. Repetition is only authorized after a
 * complete eligibility index proves no unseen sentence remains for the pack.
 */

import type { ExerciseCapability } from "./grammarContracts";
import { poolPolicyStatus, sentenceGate, type GateResult } from "./grammarContracts";
import type { LanguageCode } from "./content";
import type { SentenceExposureSource } from "./events";

export interface GrammarPoolItem {
  conceptId: string;
  facetId: string;
  sentenceId: string;
  sentenceRevisionId: string;
  noveltyKey: string;
  capability: ExerciseCapability;
  production: boolean;
  sourceMode: SentenceExposureSource;
  requiredCardIds: string[];
}

export interface PoolDescriptorInput {
  language: LanguageCode;
  conceptId: string;
  release: string;
  gatePolicyRevision: string;
  annotationRevision: string;
  taxonomyVersion: string;
  ruleVersion: string;
  exampleCounts: Record<string, number>;
  exerciseCounts: Record<string, number>;
  exerciseCapabilities: Record<string, readonly ExerciseCapability[]>;
  sourceCandidates: number;
  accepted: number;
  fullyLinked: number;
  confirmedTags: number;
  illustrative: number;
  testable: number;
  eligibleByProfile: {
    grammar_entry: number;
    beginner_cards: number;
    intermediate_cards: number;
    all_cards: number;
  };
  detectionSupported?: boolean;
}

export function describePool(input: PoolDescriptorInput) {
  const facets = [...new Set([...Object.keys(input.exampleCounts), ...Object.keys(input.exerciseCounts)])].sort();
  return {
    schema_version: 1 as const,
    contract_version: "grammar-contracts-v1",
    language: input.language,
    concept_id: input.conceptId,
    release: input.release,
    gate_policy_revision: input.gatePolicyRevision,
    provenance: {
      annotation_revision: input.annotationRevision,
      taxonomy_version: input.taxonomyVersion,
      rule_version: input.ruleVersion,
    },
    index_roots: { examples: [], exercises: [] },
    facets: facets.map((facetId) => ({
      facet_id: facetId,
      example_count: input.exampleCounts[facetId] ?? 0,
      exercise_count: input.exerciseCounts[facetId] ?? 0,
      exercise_capabilities: [...(input.exerciseCapabilities[facetId] ?? [])],
    })),
    counts: {
      source_candidates: input.sourceCandidates,
      accepted: input.accepted,
      fully_linked: input.fullyLinked,
      confirmed_tags: input.confirmedTags,
      illustrative: input.illustrative,
      testable: input.testable,
      eligible_by_profile: input.eligibleByProfile,
    },
    policy_status: poolPolicyStatus(input.testable, input.detectionSupported ?? true),
    detection_class: "token_feature" as const,
  };
}

export interface ExhaustionProof {
  packId: string;
  gateRevision: string;
  currentGateRevision: string;
  partitionsTotal: number;
  partitionsChecked: number;
  completeLocalIndex: boolean;
  emptyBootstrapWindow: boolean;
}

export function exhaustionProven(proof: ExhaustionProof): boolean {
  return (
    proof.packId !== "" &&
    proof.partitionsTotal > 0 &&
    proof.partitionsChecked >= proof.partitionsTotal &&
    proof.completeLocalIndex &&
    !proof.emptyBootstrapWindow &&
    proof.gateRevision === proof.currentGateRevision
  );
}

export type PacedMode = "paced" | "power";

export function conceptUnlock(
  conceptId: string,
  prerequisiteIds: readonly string[],
  coveredConceptIds: ReadonlySet<string>,
  mode: PacedMode
): GateResult {
  if (mode === "power") return { state: "eligible", reason: "all_gates_passed" };
  const missing = prerequisiteIds.filter((id) => !coveredConceptIds.has(id));
  if (missing.length) return { state: "pending", reason: "grammar_prerequisite_unmet" };
  return { state: "eligible", reason: "all_gates_passed" };
}

export function lessonUnlock(
  lessonSequence: number,
  completedLessonIds: ReadonlySet<string>,
  lessonIdsInOrder: readonly string[],
  mode: PacedMode
): GateResult {
  if (mode === "power") return { state: "eligible", reason: "all_gates_passed" };
  const required = lessonIdsInOrder.slice(0, Math.max(0, lessonSequence - 1));
  if (required.every((id) => completedLessonIds.has(id))) {
    return { state: "eligible", reason: "all_gates_passed" };
  }
  return { state: "pending", reason: "lesson_sequence_blocked" };
}

export interface SentenceGateInput {
  accepted: boolean;
  rightsValid: boolean;
  allWordsLinked: boolean;
  reportsCurrent: boolean;
  cardGateEnabled: boolean;
  cardsPresent: boolean;
  published: boolean;
}

export function poolItemGate(input: SentenceGateInput): GateResult {
  return sentenceGate({
    accepted: input.accepted,
    rightsValid: input.rightsValid,
    allWordsLinked: input.allWordsLinked,
    reportsCurrent: input.reportsCurrent,
    cardGateEnabled: input.cardGateEnabled,
    cardsPresent: input.cardsPresent,
    published: input.published,
  });
}
