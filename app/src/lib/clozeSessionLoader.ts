import { resetEpochFor } from "@/lib/progressBoundary";
import { type ClozePack } from "./clozeContent";
import {
  type CourseStateSummary,
} from "./courseState";
import type { LanguageCode } from "./content";
import { fsrsCardIds } from "./scheduler";
import {
  type ClozeSelectionResult,
  type PriorClozeAttempt,
  eligibleClozeCandidates,
  chooseClozeCandidate,
} from "./clozeSelector";

export interface ClozeSessionRequest {
  language: LanguageCode;
  now?: Date;
  visitedOccurrenceIds?: readonly string[];
}

export interface ClozeAttemptLogSnapshot {
  readonly progressResets?: readonly { type: string; ts: string; lang?: string }[];
  readonly attempts: readonly unknown[];
}

export interface ClozeSessionLoaderDependencies {
  loadPack: (language: string) => Promise<ClozePack>;
  loadCourseStateSummary: (
    language: LanguageCode,
    now?: Date
  ) => Promise<CourseStateSummary>;
  loadEventLog: () => Promise<ClozeAttemptLogSnapshot>;
  fsrsCardIds?: (language: string) => Promise<Set<string>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function occurrenceKey(sentenceId: string, sentenceRevisionId: string): string {
  return `${sentenceId}\u0000${sentenceRevisionId}`;
}

function readPriorAttempts(
  attempts: readonly unknown[],
  pack: ClozePack,
  language: string,
  epoch: string
): PriorClozeAttempt[] {
  const occurrenceById = new Map(
    pack.occurrences.map((occurrence) => [occurrence.occurrence_id, occurrence])
  );
  return attempts.flatMap((event): PriorClozeAttempt[] => {
    if (
      !isRecord(event) ||
      (typeof event.ts === "string" && event.ts < epoch) ||
      event.type !== "attempt" ||
      event.lang !== language ||
      typeof event.concept !== "string" ||
      !isRecord(event.payload) ||
      event.payload.context !== "cloze" ||
      typeof event.payload.occurrence_id !== "string"
    ) {
      return [];
    }
    const occurrence = occurrenceById.get(event.payload.occurrence_id);
    if (!occurrence || occurrence.learning_item.nid !== event.concept) return [];
    return [{ occurrenceId: occurrence.occurrence_id }];
  });
}

/**
 * Debug/test adapter for explicitly supplied v2 packs. Production uses
 * sentenceStorage; nothing under app/src/app imports this module. Assemble one
 * frozen, read-only selector input from cloze content, shared course state,
 * and analytical attempt evidence. A pack/course version difference is not an
 * event here either: candidates are filtered by exact card membership only.
 */
export async function loadClozeSession(
  request: ClozeSessionRequest,
  dependencies: ClozeSessionLoaderDependencies
): Promise<ClozeSelectionResult> {
  const [pack, course, eventLog, fsrsIds] = await Promise.all([
    dependencies.loadPack(request.language),
    dependencies.loadCourseStateSummary(request.language, request.now),
    dependencies.loadEventLog(),
    (dependencies.fsrsCardIds ?? fsrsCardIds)(request.language),
  ]);
  if (pack.language !== request.language || course.language !== request.language) {
    return { status: "no_eligible_cloze" };
  }

  const courseCardIds = new Set(course.byNid.keys());
  const candidates = eligibleClozeCandidates({ pack, language: request.language, courseVersion: course.contentVersion, courseCardIds, fsrsCardIds: fsrsIds });
  const epoch = resetEpochFor(eventLog.progressResets, request.language);
  return chooseClozeCandidate({ candidates, priorAttempts: readPriorAttempts(eventLog.attempts, pack, request.language, epoch), visitedOccurrenceIds: new Set(request.visitedOccurrenceIds ?? []) });
}
