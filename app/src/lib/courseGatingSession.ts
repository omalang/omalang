import {
  isCustomSessionId,
  isDailySessionId,
  isReadingSessionId,
  isUnitLearnSessionId,
  isUnitSessionId,
  type ContentIndex,
} from "./content";
import type { GatingEvaluation } from "./courseGating";
import { patternPlayParam } from "./nonGuidedGrammar";
import { sessionPlayMode } from "./sessionNavigation";

interface SessionParams {
  get(name: string): string | null;
  getAll(name: string): string[];
}

/**
 * Whether a session URL may run under the unlock cascade. Only learning new
 * words is gated, by the mode the player itself will run (`sessionPlayMode`; a
 * malformed practice link is refused): reviews, practice, milestones, the
 * learner's own staged words and reading are never gated (a learned word is
 * always reviewed).
 * With no evaluation (an ungated tree) everything runs. A launch that names
 * one Pattern also runs where the evaluation opens the lesson for grammar only.
 */
export function sessionAllowedByGating(input: {
  readonly lessonId: string;
  readonly params: SessionParams;
  readonly evaluation: GatingEvaluation | null;
  readonly index: Pick<ContentIndex, "lessons">;
}): boolean {
  const { lessonId, params, evaluation } = input;
  if (!evaluation) return true;
  if (isDailySessionId(lessonId)) {
    const lessons = params.getAll("lesson");
    return lessons.every((id) => evaluation.canStart(id));
  }
  if (isUnitLearnSessionId(lessonId)) {
    // A whole-unit Learn spans lessons in index order, not a pathway walk:
    // it runs only when every lesson in it can be started.
    const unit = Number(lessonId.split(":")[1]);
    const lessons = input.index.lessons.filter((lesson) => lesson.unit === unit);
    return lessons.length > 0 && lessons.every((lesson) => evaluation.canStart(lesson.id));
  }
  if (isUnitSessionId(lessonId) || isCustomSessionId(lessonId) || isReadingSessionId(lessonId)) return true;
  const mode = sessionPlayMode(lessonId, params);
  if (mode !== "learn") return mode === "review";
  return evaluation.canStart(lessonId) ||
    (patternPlayParam(params) !== null && evaluation.grammarOnly?.(lessonId) === true);
}
