import type { CheckpointEnvelope } from "./checkpointIdentity";
import type { LanguageCode } from "./content";
import type { CourseStateSummary } from "./courseState";
import { selectionWithKeptPlace, type StoredDailyLessonSelection } from "./dailyLessonSelection";
import { getSessionCheckpointStore } from "./events";
import { defaultGuidedLessonChoiceDeps, guidedPlayOrderLaunch, type GuidedLessonChoiceDeps } from "./guidedLessonChoice";
import { GUIDED_CHECKPOINT_MODE, guidedPlanFingerprint, parseGuidedCheckpointState } from "./guidedRuntime";
import { isLessonCompleted } from "./lakeTrail";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";

/**
 * A kept place: a lesson's play-order checkpoint that Done left active and not closed, because
 * only Patterns were left. The lesson's next learn launch resumes it (R5.6), so Home and the trail name the lesson as
 * current. Both read it through loadKeptLesson, the one shared read.
 */
export interface KeptPlace {
  readonly lessonId: string;
  readonly updatedAt: number;
  /** What the row was saved from (its checkpoint context), compared with what the lesson's launch opens today (I2.1). */
  readonly contentVersion: string;
  readonly planFingerprint: string;
}

/** A lesson's checkpoint context today: the two values openGuidedRuntime compares a stored row with. */
export interface KeptPlaceContext {
  readonly contentVersion: string;
  readonly planFingerprint: string;
}

/** The store's listing of one owner's rows in a language, with their state (checkpointStore.ts listSlots). */
export interface KeptPlaceStore {
  listSlots(context: { product: string; accountId: string; language: string }): Promise<CheckpointEnvelope[]>;
}

/**
 * The kept places among stored rows: a lesson's own play-order slot (mode "guided", not a Pattern played alone),
 * active and unexpired, whose state the resume validator accepts (parseGuidedCheckpointState) for the same lesson, and
 * not closed. This is the test openGuidedRuntime makes before it resumes a row: a closed row is replaced, never
 * resumed (R5.8), so a closed row that is still active (a record still waiting) keeps no place. A header alone
 * (hasSavedPlace) cannot tell the two apart.
 */
export function keptPlaces(rows: readonly CheckpointEnvelope[], language: string, now: number): KeptPlace[] {
  return rows.flatMap((row) => {
    if (row.language !== language || row.mode !== GUIDED_CHECKPOINT_MODE || row.status !== "active" || row.expiresAt <= now) return [];
    const state = parseGuidedCheckpointState(row.state);
    const place = { lessonId: row.lessonId, updatedAt: row.updatedAt, contentVersion: row.contentVersion, planFingerprint: row.planFingerprint };
    return state !== null && state.lessonId === row.lessonId && state.closed !== true ? [place] : [];
  });
}

/**
 * The context the lesson's learn launch opens with today: the successful play-order choice that reaches
 * the player (guidedPlayOrderLaunch: chooseGuidedLesson's own decision once the lesson's data loaded, for a lesson with
 * a play order), with its pack's courseVersion and guidedPlanFingerprint, as guidedRuntime.ts contextOf builds them for
 * openGuidedRuntime. Null when the launch opens no play-order checkpoint (no Guided lesson, or a lesson that cannot
 * play: a failed v1 file, data that did not load, a missing preload card), so none keeps a place.
 */
export async function keptPlaceContext(
  language: LanguageCode,
  lessonId: string,
  deps: GuidedLessonChoiceDeps = defaultGuidedLessonChoiceDeps
): Promise<KeptPlaceContext | null> {
  const opened = await guidedPlayOrderLaunch(language, lessonId, deps);
  return opened === null ? null : { contentVersion: opened.pack.courseVersion, planFingerprint: guidedPlanFingerprint(opened.pack, opened.lesson) };
}

/**
 * Whether today's launch of the lesson resumes the kept place: its row was saved from the course version
 * and plan the launch opens with (assessCheckpointCompatibility's two context values). A row of an older course version
 * or play order is replaced when the launch opens it (R5.8), so it keeps no place.
 */
export function placeOpensToday(place: KeptPlace, today: KeptPlaceContext | null): boolean {
  if (today === null) return false;
  if (place.contentVersion !== today.contentVersion) return false;
  if (place.planFingerprint !== today.planFingerprint) return false;
  return true;
}

/**
 * The learner's kept places in a language, read from the checkpoint store, that today's launch of their lesson resumes
 * (placeOpensToday); none when the store cannot be read. The pack is read only when a row could keep a place.
 */
export async function readKeptPlaces(input: {
  language: LanguageCode;
  now?: number;
  store?: KeptPlaceStore;
  owner?: { product: string; accountId: string };
  /** How a lesson's launch is chosen (guidedLessonChoice.ts); the app's own when left out. */
  choice?: GuidedLessonChoiceDeps;
}): Promise<KeptPlace[]> {
  try {
    const owner = input.owner ?? { product: PRODUCT.id, accountId: getActiveAccountId() };
    const store = input.store ?? getSessionCheckpointStore();
    const rows = await store.listSlots({ ...owner, language: input.language });
    const places = keptPlaces(rows, input.language, input.now ?? Date.now());
    const today = await Promise.all(places.map((place) => keptPlaceContext(input.language, place.lessonId, input.choice)));
    return places.filter((place, index) => placeOpensToday(place, today[index]));
  } catch {
    return [];
  }
}

/**
 * The lesson Home and the trail name as current: the most recently saved kept place whose words are all learned
 * (isLessonCompleted, the trail's own reading). A lesson with a word left is not done and keeps today's rules.
 */
export function keptLesson(places: readonly KeptPlace[], summary: Pick<CourseStateSummary, "byLesson">): string | null {
  const done = places.filter((place) => isLessonCompleted(summary.byLesson.get(place.lessonId)));
  done.sort((a, b) => b.updatedAt - a.updatedAt || (a.lessonId < b.lessonId ? -1 : a.lessonId > b.lessonId ? 1 : 0));
  return done[0]?.lessonId ?? null;
}

/** The shared read: Home's selection (app/page.tsx) and the trail (useKeptLesson) both call it. */
export async function loadKeptLesson(
  input: Parameters<typeof readKeptPlaces>[0] & { summary: Pick<CourseStateSummary, "byLesson"> }
): Promise<string | null> {
  return keptLesson(await readKeptPlaces(input), input.summary);
}

/**
 * Home's lesson: the gated pick with a kept place ahead of it
 * (selectionWithKeptPlace), read through the shared read, and whether the lesson Home names is that kept place. A kept
 * place has no new word left, and Home still offers Learn for it (homePresentation, homeRecommendation and
 * homeLearnTarget read keptPlace).
 */
export async function homeKeptSelection(
  resolved: StoredDailyLessonSelection | null,
  read: Parameters<typeof loadKeptLesson>[0],
  options: Parameters<typeof selectionWithKeptPlace>[2]
): Promise<{ selection: StoredDailyLessonSelection | null; keptPlace: boolean }> {
  const kept = await loadKeptLesson(read);
  const selection = selectionWithKeptPlace(resolved, kept, options);
  return { selection, keptPlace: kept !== null && selection?.lessonId === kept };
}
