"use client";

import { privateGuided } from './alphaBinding';
import { PRODUCT } from './product';
import { getSessionCheckpointStore } from './events';
import { PROGRESS_EVENT_TYPES, resetEpochFor } from "@/lib/progressBoundary";
import { useEffect, useState } from "react";
import { resolveReportIsAdmin } from "@/components/ReportError";
import { accountsConfigured, onAuthStateChange } from "./account";
import { selectTheme3Library, type ContentIndex, type LanguageCode } from "./content";
import { loadCourseStateSummary, type CourseStateSummary } from "./courseState";
import {
  evaluateCourseGating,
  FOUNDATIONS_PATHWAY,
  type CourseGating,
  type GatingEvaluation,
  type LessonProgressView,
} from "./courseGating";
import { loadCourseGating, type CourseGatingLoad } from "./courseGatingLoader";
import {
  appendPathwayUnlocks,
  loadEventLog,
  unlockedPathwaySet,
  type AnyEvent,
  type EventLogSnapshot,
} from "./events";
import { evaluateLakeState, type LakeStateResult } from "./lakeEvaluation";
import { accessPathways, cachedLegacyStartedLessons, evaluateLakeGating, lakeOpening } from "./lakeGating";
import type { Lake, LakeUnlock } from "./lakeSchedule";
import { afterCurated } from "./lastPathway";
import { lakeOwnerMode, watchLearningMode, wholeCourseOpen, type LearningMode } from "./learningMode";
import { getStoredLearningMode, LEARNING_MODE_CHANGE_EVENT, opensEverything } from "./learningChoices";
import { opensGrammarAlone } from "./grammarSeparate";
import { readGrammarSetting, settingLost, type GrammarSetting } from "./grammarSetting";
import { modeLakeState } from "./modeOpening";
import { accountOwnedStorageKey, getActiveAccountId } from "./localNamespace";
import { nextBuildEnabled } from "./nextBuild";
import { groupLessonsByPathway, loadPathwayPreview } from "./pathwayPreview";
import { getDerivationRevision, isLegacyNotionKey, subscribeDerivationRevision } from "./scheduler";
import { inventory } from "./simpleTreeInventory";

/** Events that show a learner has started this course. The sentence-practice record does not: opening an empty Sentences page is not a start. */
export function countsAsCourseStart(event: { type: string }): boolean {
  return PROGRESS_EVENT_TYPES[event.type as AnyEvent["type"]] === true && event.type !== "sentence_practice";
}

/** Only a first Russian delivery can rule out these older starts without a predecessor mapping. */
function priorRussianStart(event: AnyEvent, summary: CourseStateSummary): boolean {
  if (event.type === "checkpoint_reached") return event.content_version !== summary.contentVersion;
  if ("lang" in event) {
    return event.lang === "ru" && "concept" in event && typeof event.concept === "string" && isLegacyNotionKey(event.concept);
  }
  // Path changes have no language. A current lesson can still have an old-shaped id.
  if (event.type !== "set_relevance" && event.type !== "set_personal_adjustment") return false;
  const lesson = event.payload?.lesson;
  return typeof lesson === "string" && lesson.endsWith(":ru") && isLegacyNotionKey(lesson.slice(0, -3)) &&
    !summary.byLesson.has(lesson) && !summary.lessonErrors.has(lesson);
}

/** Owner-only "Show the whole course" (§5.4). Stored per account. */
const OWNER_WHOLE_COURSE_KEY = "polku-owner-show-whole-course";
const OWNER_WHOLE_COURSE_EVENT = "polku-owner-whole-course-change";
export function readOwnerWholeCourse(): boolean {
  try {
    return window.localStorage.getItem(accountOwnedStorageKey(OWNER_WHOLE_COURSE_KEY)) === "true";
  } catch {
    return false;
  }
}
export function writeOwnerWholeCourse(value: boolean): void {
  try {
    window.localStorage.setItem(accountOwnedStorageKey(OWNER_WHOLE_COURSE_KEY), String(value));
  } catch {
    // Local preference only.
  }
  window.dispatchEvent(new Event(OWNER_WHOLE_COURSE_EVENT));
}

/**
 * The learning mode (learningMode.ts) for this viewer: the one
 * switch every gate reads. Null while it is decided, and again during each
 * owner recheck. In a public build only a confirmed owner account opens it;
 * no account is no owner. The account's admin flag is looked up only when the
 * toggle is on in a public build with accounts, so a learner costs no profile
 * request; only then does it follow sign-in changes (watchLearningMode). It
 * reads the stored toggle only: no address, query or tab storage.
 */
export function useLearningMode(lang: LanguageCode | null = null): LearningMode | null {
  const [mode, setMode] = useState<LearningMode | null>(null);
  useEffect(
    () =>
      watchLearningMode(
        lang,
        {
          readToggle: readOwnerWholeCourse,
          accountsConfigured,
          resolveIsAdmin: resolveReportIsAdmin,
          onAuthChange: onAuthStateChange,
          onToggleChange: (listener) => {
            window.addEventListener(OWNER_WHOLE_COURSE_EVENT, listener);
            return () => window.removeEventListener(OWNER_WHOLE_COURSE_EVENT, listener);
          },
        },
        setMode
      ),
    [lang]
  );
  return privateGuided() ? 'guided' : mode;
}

/** Owner mode ("Show the whole course") is on only in the unrestricted learning mode. */
export function useGatingOwnerMode(): boolean {
  return wholeCourseOpen(useLearningMode());
}

/**
 * Owner mode for surfaces gated only by lakes (the tab bar, feature routes),
 * which are on every screen: on only when lakes run and the learning mode is
 * unrestricted. useLearningMode looks the admin flag up only when the setting
 * is set, so a learner costs no profile request.
 */
export function useLakeOwnerMode(): boolean {
  const mode = useLearningMode();
  const [lakes, setLakes] = useState(false);
  useEffect(() => {
    setLakes(nextBuildEnabled());
  }, []);
  return lakeOwnerMode(lakes, mode);
}

export interface CourseGatingState {
  readonly mode: CourseGatingLoad["mode"];
  readonly index: ContentIndex;
  /** null when the tree is ungated: every surface keeps today's behaviour. */
  readonly evaluation: GatingEvaluation | null;
  readonly gating: CourseGating | null;
  /** Unlocked pathways this device has not revealed yet, in queue order. */
  readonly revealPending: readonly string[];
  /**
   * Lake checkpoints (next build): the lake state when lakes run this tree,
   * or fail closed; null when they don't apply and the cascade gates.
   */
  readonly lakes: LakeStateResult | null;
  /** The completed lessons of a tree-3 course; absent for the others. */
  readonly completedLessonIds?: ReadonlySet<string>;
}

/**
 * Under lakes, the lake that opens a closed topic pathway (LAKE-CHECKPOINTS
 * §3: deep links say "Opens at lake k"). Null when the pathway is open, is
 * Foundations, or no lake opens it.
 */
export function pathwayLake(state: CourseGatingState | null, pathwayId: string | undefined): Lake | null {
  const lakes = state?.lakes;
  if (!lakes || !pathwayId || pathwayId === FOUNDATIONS_PATHWAY) return null;
  const unlock: LakeUnlock = `pathway:${pathwayId}`;
  return lakes.access.has(unlock) ? null : lakeOpening(lakes.schedule, unlock);
}

/** The lake that opens a lesson's pathway; see pathwayLake. */
export function lessonLake(state: CourseGatingState | null, lessonId: string): Lake | null {
  return pathwayLake(state, state?.evaluation?.pathwayOf(lessonId));
}

export function gatingPathwayLabels(gating: CourseGating | null): Map<string, string> {
  return new Map((gating?.pathways ?? []).map((pathway) => [pathway.id, pathway.label ?? pathway.id]));
}

export function progressView(summary: CourseStateSummary, index: ContentIndex, completed?: ReadonlySet<string>): LessonProgressView {
  const metas = new Map(
    [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])].map((meta) => [meta.id, meta])
  );
  return {
    complete: (lessonId) => {
      if (index.library_tree?.schema_version===3) return completed?.has(lessonId) ?? false;
      const state = summary.byLesson.get(lessonId);
      return !state || state.activeWordCount === 0 || state.knownCount >= state.activeWordCount;
    },
    started: (lessonId) => (summary.byLesson.get(lessonId)?.knownCount ?? 0) > 0,
    orderKey: (lessonId) => {
      const meta = metas.get(lessonId);
      return [meta?.order ?? 0, meta?.seq ?? 0];
    },
  };
}

/**
 * Frontier-unlocked pathways whose reveal no device has shown yet. A reveal
 * seen before the pathway's frontier unlock does not count: that was the
 * rollout summary for a revoked unlock. The learner still controls the pathway reveal.
 */
function unrevealedPathways(events: EventLogSnapshot, lang: string): Set<string> {
  const epoch = resetEpochFor(events.progressResets, lang);
  const unlockedAt = new Map<string, string>();
  for (const ev of events.pathwayUnlocks) {
    if (ev.ts < epoch || ev.lang !== lang || ev.source === "rollout") continue;
    const at = unlockedAt.get(ev.pathway_id);
    if (at === undefined || ev.ts < at) unlockedAt.set(ev.pathway_id, ev.ts);
  }
  for (const ev of events.pathwayRevealsSeen) {
    const at = ev.ts >= epoch && ev.lang === lang ? unlockedAt.get(ev.pathway_id) : undefined;
    if (at !== undefined && ev.ts >= at) unlockedAt.delete(ev.pathway_id);
  }
  return new Set(unlockedAt.keys());
}

/**
 * The single evaluator run (§4.2): load, evaluate, record new unlocks.
 * Owner mode writes no events. `revision` is the derivation revision the run
 * reads: set when it starts, and unbounded while it waits its turn, since it
 * will read whatever is newest then.
 */
interface InflightEvaluation {
  run: Promise<CourseGatingState>;
  revision: number;
  /** Read when the run was asked for, and again after a reset: the run and its lake evaluation count lessons by it. */
  setting: GrammarSetting;
}
const inflightEvaluations = new Map<string, InflightEvaluation>();

/**
 * Evaluate gating for one language. Concurrent callers (Home and the
 * completion reveal, say) share one run: an evaluation appends unlock events,
 * and two overlapping runs would each see the pathway as not yet unlocked.
 *
 * A caller that arrives after a newer change (an answer saved, a sync) than
 * the run in flight has read gets a fresh run queued behind it instead, so the
 * lesson or lake that change completed is not missed until the next one.
 * So does a caller after the learner's grammar setting changed.
 * When a reset is replayed during a tree-3 run (settingLost), the run starts
 * again in the new epoch with the setting read again, so its callers get a
 * usable result. When the account changes, the run is refused.
 * Runs never overlap, and callers waiting on the same queued run share it.
 */
export function evaluateCourseGatingState(
  lang: LanguageCode,
  options: { owner?: boolean } = {}
): Promise<CourseGatingState> {
  const setting = readGrammarSetting(lang);
  const key = setting.account + ':' + lang + (options.owner === true ? ":owner" : "");
  const existing = inflightEvaluations.get(key);
  if (existing && existing.revision >= getDerivationRevision() && existing.setting.separate === setting.separate) return existing.run;
  const entry = { revision: Number.POSITIVE_INFINITY, setting } as InflightEvaluation;
  const start = async (): Promise<CourseGatingState> => {
    entry.revision = getDerivationRevision();
    try {
      const state = await evaluateOnce(lang, options, entry.setting);
      if (!settingLost(entry.setting, lang)) return state;
    } catch (error) {
      if (settingLost(entry.setting, lang) !== "reset") throw error;
    }
    if (settingLost(entry.setting, lang) === "account") throw Error("Changed progress owner");
    // Not through evaluateCourseGatingState: this run still holds the slot, and would wait for itself.
    entry.setting = readGrammarSetting(lang);
    return start();
  };
  entry.run = (existing ? existing.run.then(start, start) : start()).finally(() => {
    if (inflightEvaluations.get(key) === entry) inflightEvaluations.delete(key);
  });
  inflightEvaluations.set(key, entry);
  return entry.run;
}

async function evaluateOnce(
  lang: LanguageCode,
  options: { owner?: boolean },
  setting: GrammarSetting
): Promise<CourseGatingState> {
  const { account: accountId, separate: grammarSeparate } = setting;
  // The setting is this account's. A run that waited its turn doesn't start for another one.
  if (accountId!==getActiveAccountId()) throw Error("Changed progress owner");
  const { index, load } = await loadCourseGating(lang);
  if (index.profile_sha256 && (load.mode!=="gated" || load.gating.schema_version!==2)) throw Error("Schedule unavailable");
  if (load.mode === "ungated") {
    return { mode: "ungated", index, evaluation: null, gating: null, revealPending: [], lakes: null };
  }
  const owner = !index.profile_sha256 && options.owner === true;
  const library = selectTheme3Library(index);
  const summaryRequest = loadCourseStateSummary(lang);
  const matchingSummary = (index.profile_sha256 || library.mode === "v2") ? summaryRequest.then((summary) => {
    if (summary.language !== index.language || summary.contentVersion !== index.version) {
      throw new Error("Course progress does not match the gating release");
    }
    return summary;
  }) : summaryRequest;

  const tree3 = index.library_tree?.schema_version===3;
  setting.tree3 = tree3;
  // Lake evaluation can record unlocks. Wait for matching progress in v2.
  // Owner mode reads lake access without recording it. In a tree-3 course it counts lessons by the setting this run read.
  const loadLakes = () => {
    // Recording can't be undone: never hand this setting to another account's lakes, or to those of a new epoch.
    if (settingLost(setting, lang)) throw Error("Changed progress owner");
    return evaluateLakeState(lang, (index.profile_sha256 || library.mode === "v2")
      ? { record: !owner, expectedContentVersion: index.version, ...(tree3 && { grammarSeparate }) }
      : { record: !owner, ...(tree3 && { grammarSeparate }) }
    );
  };
  const [summary, snapshot, lakeState] = await Promise.all([
    matchingSummary,
    loadEventLog(),
    (index.profile_sha256 || nextBuildEnabled()) ? ((index.profile_sha256 || library.mode === "v2") ? matchingSummary.then(loadLakes) : loadLakes()) : null,
  ]);
  if (index.profile_sha256 && (load.mode!=="gated" || lakeState?.mode!=="lakes" ||
      lakeState.schedule?.schema_version!==3 || lakeState.schedule.schedule_sha256!==load.gating.schedule_sha256 ||
      lakeState.schedule.content_version!==index.version || lakeState.schedule.language!==lang)) throw Error("Inconsistent schedule");
  const wordsOnly = tree3 && grammarSeparate;
  const evidence = tree3 && !wordsOnly
    ? await (await import("./guidedRuntime")).patternCompletionEvidence(index,snapshot,summary.derivationRevision)
    : undefined;
  const count = tree3 ? (await import("./lakeState")).completedLessons : undefined;
  if (settingLost(setting, lang)) throw Error("Changed progress owner");
  // The evidence read refuses changed progress. Without it, that is checked here.
  if (wordsOnly && getDerivationRevision()!==summary.derivationRevision) throw Error("Changed progress owner");
  const completed = count?.(summary,index,evidence,wordsOnly);
  const progress = progressView(summary, index, completed);
  // Under lakes only lakes open pathways: the
  // cascade's unlocks are neither read nor written.
  // A chosen learning mode decides which lake opens what; with no
  // mode, the state is used as read.
  const lakes = lakeState && lakeState.mode !== "inactive" ? modeLakeState(lakeState, getStoredLearningMode(lang), opensGrammarAlone(lang)) : null;
  const unlocked = lakes ? accessPathways(lakes.access) : unlockedPathwaySet(snapshot, lang);

  if (load.mode === "failClosed") {
    const pathwayByLesson = library.mode === "v2" ? library.owners : await legacyGatingOwners(lang, index);
    const evaluation = evaluateCourseGating({
      gating: null, progress, unlocked, owner, learnerMode: getStoredLearningMode(lang)?.mode, legacyPathwayOf: (id) => pathwayByLesson.get(id),
    });
    return { mode: "failClosed", index, evaluation, gating: null, revealPending: [], lakes };
  }

  const gating = load.gating;
  if (lakes) {
    // Lessons outside Access begun before lakes, kept across the evaluations
    // of a session for this learner's history alone (lakeGating).
    const legacyStarted = cachedLegacyStartedLessons({
      owner: getActiveAccountId(),
      epoch: lakes.epoch,
      index,
      gating,
      access: lakes.access,
      legacyCards: lakes.legacyCards,
    });
    let freshCourse=false;
    if (index.profile_sha256 && library.mode==='v2') {
      const epoch=resetEpochFor(snapshot.progressResets,lang);
      const slots=await getSessionCheckpointStore().listSlots({product:PRODUCT.id,accountId,language:lang});
      if (accountId!==getActiveAccountId() || lakes.epoch!==epoch) throw Error('Course owner changed');
      const installed = PRODUCT.id === "omalang" && lang === "ru" ? inventory(lang) : undefined;
      const firstRussian = installed?.predecessor === null && installed.version === index.version;
      freshCourse=summary.totals.activeWordCount>0 && summary.totals.counts.new===summary.totals.activeWordCount &&
        !slots.some(slot=>slot.updatedAt>=Date.parse(epoch) && (!firstRussian || slot.contentVersion===index.version)) &&
        !snapshot.all.some(event=>countsAsCourseStart(event) && event.ts>=epoch &&
          (!('lang' in event) || event.lang===lang) && (!firstRussian || !priorRussianStart(event, summary)));
    }
    const patternLessons = wordsOnly
      ? new Set(index.lessons.filter((lesson) => lesson.required_patterns?.length).map((lesson) => lesson.id))
      : undefined;
    const chosen = getStoredLearningMode(lang);
    const evaluation = evaluateLakeGating({ gating, freshCourse, progress, access: lakes.access, owner, learnerMode: chosen?.mode, everything: opensEverything(chosen), legacyStarted,
      afterCurated: afterCurated(index, lang, lakes.epoch), patternLessons });
    return { mode: "gated", index, evaluation, gating, revealPending: [], lakes, ...(completed && { completedLessonIds: completed }) };
  }
  // The Foundations frontier applies to every learner.
  const evaluation = evaluateCourseGating({ gating, progress, unlocked, owner, learnerMode: getStoredLearningMode(lang)?.mode });
  let events = snapshot;
  if (!owner && evaluation.newUnlocks.length > 0) {
    await appendPathwayUnlocks({
      lang,
      contentVersion: index.version,
      frontierIndex: evaluation.frontierIndex,
      frontierP: evaluation.frontierP,
      unlocks: evaluation.newUnlocks,
    });
    events = await loadEventLog();
  }
  const unrevealed = unrevealedPathways(events, lang);
  return {
    mode: "gated",
    index,
    evaluation,
    gating,
    revealPending: gating.pathways.filter((p) => p.id !== FOUNDATIONS_PATHWAY && unrevealed.has(p.id)).map((p) => p.id),
    lakes: null,
  };
}

async function legacyGatingOwners(lang: LanguageCode, index: ContentIndex): Promise<ReadonlyMap<string, string>> {
  const preview = await loadPathwayPreview(lang, index.version);
  const grouped = preview ? groupLessonsByPathway(index.lessons, preview) : null;
  const owners = new Map<string, string>();
  for (const [pathwayId, lessons] of Object.entries(grouped?.byPathway ?? {})) {
    for (const lesson of lessons) if (!owners.has(lesson.id)) owners.set(lesson.id, pathwayId);
  }
  return owners;
}

export interface CourseGatingHookResult {
  /** null until the first evaluation for this language settles. */
  readonly state: CourseGatingState | null;
  /** The evaluation could not run; surfaces must not fall back to ungated. */
  readonly error: boolean;
}

/**
 * How long a re-evaluation waits after a derivation change. The change mostly
 * comes with a tap (an answer saved, a word marked known) whose transition is
 * on screen; an evaluation reads the whole course (a long task on a phone), so
 * it runs once that has played, and every
 * change in the meantime shares it. It reads the newest state when it runs.
 */
export const GATING_REVISION_SETTLE_MS = 300;

/** When the learner last tapped, clicked or pressed a key (performance.now()). */
let lastInputAt = Number.NEGATIVE_INFINITY;
let inputWatched = false;
export function watchInput(): void {
  if (inputWatched || typeof window === "undefined") return;
  inputWatched = true;
  const note = () => { lastInputAt = performance.now(); };
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, note, { capture: true, passive: true });
}

/**
 * Whether a derivation change follows the learner's input closely enough that
 * its transition is on screen. Only then does a re-evaluation wait: a change
 * with no input behind it (the learner's events loading, a sync merge) is
 * evaluated at once, so what gating shows (the tabs) arrives with the page
 * rather than moving it later.
 */
export function revisionFollowsInput(now: number = performance.now()): boolean {
  return now - lastInputAt < GATING_REVISION_SETTLE_MS;
}

/**
 * React binding: evaluates on mount, then again after every
 * derivation revision (local append, sync merge, version change): at once,
 * or, when the revision follows a tap or key, once per
 * GATING_REVISION_SETTLE_MS; and when owner mode toggles.
 *
 * `once`: evaluate until the first result, then stop following revisions. For
 * a screen that decides on the state it finds and never shows it again (the
 * session gate): every step of a session appends events, and re-evaluating the
 * whole course after each one is a long task on the tap that follows.
 *
 * `session`: the decision belongs to this value, such as a URL key or a retry attempt.
 * A new value evaluates again, and no state read for an earlier value is
 * returned, so a client navigation to the next lesson is decided on the
 * progress the finished lesson left.
 */
export function useCourseGating(
  lang: LanguageCode | null,
  owner = false,
  { once = false, session }: { once?: boolean; session?: string } = {},
): CourseGatingHookResult {
  const [result, setResult] = useState<CourseGatingHookResult & { lang: LanguageCode | null; owner: boolean; session: string | undefined }>(
    { state: null, error: false, lang: null, owner, session }
  );
  useEffect(() => {
    if (!lang) return;
    let active = true;
    let unsubscribe = () => {};
    let settle: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      void evaluateCourseGatingState(lang, { owner }).then(
        (next) => {
          if (!active) return;
          setResult({ state: next, error: false, lang, owner, session });
          if (once) {
            active = false;
            if (settle !== null) clearTimeout(settle);
            settle = null;
            unsubscribe();
          }
        },
        // A failed re-run keeps the last good evaluation; only a first
        // failure is surfaced.
        () => {
          if (active) {
            setResult((previous) =>
              previous.lang === lang && previous.owner === owner && previous.session === session && previous.state
                ? previous
                : { state: null, error: true, lang, owner, session }
            );
          }
        }
      );
    };
    run();
    watchInput();
    // "Open it now" and a mode choice change access without a derivation revision.
    if (typeof window !== "undefined") window.addEventListener(LEARNING_MODE_CHANGE_EVENT, run);
    unsubscribe = subscribeDerivationRevision(() => {
      if (settle !== null) return;
      if (!revisionFollowsInput()) {
        run();
        return;
      }
      settle = setTimeout(() => {
        settle = null;
        run();
      }, GATING_REVISION_SETTLE_MS);
    });
    return () => {
      active = false;
      if (settle !== null) clearTimeout(settle);
      if (typeof window !== "undefined") window.removeEventListener(LEARNING_MODE_CHANGE_EVENT, run);
      unsubscribe();
    };
  }, [lang, owner, once, session]);
  return result.lang === lang && result.owner === owner && result.session === session
    ? { state: result.state, error: result.error }
    : { state: null, error: false };
}
