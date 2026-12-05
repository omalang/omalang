"use client";

import { useEffect, useState } from "react";
import { resolveReportIsAdmin } from "@/components/ReportError";
import { accountsConfigured, onAuthStateChange } from "./account";
import type { ContentIndex, LanguageCode } from "./content";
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
  type EventLogSnapshot,
} from "./events";
import { evaluateLakeState, type LakeStateResult } from "./lakeEvaluation";
import { accessPathways, cachedLegacyStartedLessons, evaluateLakeGating, lakeOpening } from "./lakeGating";
import type { Lake, LakeUnlock } from "./lakeSchedule";
import { lakeOwnerMode, watchLearningMode, wholeCourseOpen, type LearningMode } from "./learningMode";
import { getStoredLearningMode, LEARNING_MODE_CHANGE_EVENT } from "./learningChoices";
import { modeLakeState } from "./modeOpening";
import { accountOwnedStorageKey, getActiveAccountId } from "./localNamespace";
import { nextBuildEnabled } from "./nextBuild";
import { groupLessonsByPathway, loadPathwayPreview } from "./pathwayPreview";
import { getDerivationRevision, subscribeDerivationRevision } from "./scheduler";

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
 * The learning mode for this viewer: the one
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
  return mode;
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

export function progressView(summary: CourseStateSummary, index: ContentIndex): LessonProgressView {
  const metas = new Map(
    [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])].map((meta) => [meta.id, meta])
  );
  return {
    complete: (lessonId) => {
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
 * rollout summary for an unlock that no longer stands, and the pathway's own reveal still belongs to the learner.
 */
function unrevealedPathways(events: EventLogSnapshot, lang: string): Set<string> {
  const unlockedAt = new Map<string, string>();
  for (const ev of events.pathwayUnlocks) {
    if (ev.lang !== lang || ev.source === "rollout") continue;
    const at = unlockedAt.get(ev.pathway_id);
    if (at === undefined || ev.ts < at) unlockedAt.set(ev.pathway_id, ev.ts);
  }
  for (const ev of events.pathwayRevealsSeen) {
    const at = ev.lang === lang ? unlockedAt.get(ev.pathway_id) : undefined;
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
 * Runs never overlap, and callers waiting on the same queued run share it.
 */
export function evaluateCourseGatingState(
  lang: LanguageCode,
  options: { owner?: boolean } = {}
): Promise<CourseGatingState> {
  const key = lang + (options.owner === true ? ":owner" : "");
  const existing = inflightEvaluations.get(key);
  if (existing && existing.revision >= getDerivationRevision()) return existing.run;
  const entry = { revision: Number.POSITIVE_INFINITY } as InflightEvaluation;
  const start = () => {
    entry.revision = getDerivationRevision();
    return evaluateOnce(lang, options);
  };
  entry.run = (existing ? existing.run.then(start, start) : start()).finally(() => {
    if (inflightEvaluations.get(key) === entry) inflightEvaluations.delete(key);
  });
  inflightEvaluations.set(key, entry);
  return entry.run;
}

async function evaluateOnce(
  lang: LanguageCode,
  options: { owner?: boolean }
): Promise<CourseGatingState> {
  const { index, load } = await loadCourseGating(lang);
  if (load.mode === "ungated") {
    return { mode: "ungated", index, evaluation: null, gating: null, revealPending: [], lakes: null };
  }
  const owner = options.owner === true;
  // Owner mode records nothing: a lake just reached still opens, and the next
  // ordinary evaluation records it.
  const [summary, snapshot, lakeState] = await Promise.all([
    loadCourseStateSummary(lang),
    loadEventLog(),
    nextBuildEnabled() ? evaluateLakeState(lang, { record: !owner }) : null,
  ]);
  const progress = progressView(summary, index);
  // Under lakes only lakes open pathways (LAKE-CHECKPOINTS §5.4): the
  // cascade's unlocks are neither read nor written.
  // a chosen learning mode decides which lake opens what; with no
  // mode, the state is used as read.
  const lakes = lakeState && lakeState.mode !== "inactive" ? modeLakeState(lakeState, getStoredLearningMode(lang)) : null;
  const unlocked = lakes ? accessPathways(lakes.access) : unlockedPathwaySet(snapshot, lang);

  if (load.mode === "failClosed") {
    const preview = await loadPathwayPreview(lang, index.version);
    const grouped = preview ? groupLessonsByPathway(index.lessons, preview) : null;
    const pathwayByLesson = new Map<string, string>();
    for (const [pathwayId, lessons] of Object.entries(grouped?.byPathway ?? {})) {
      for (const lesson of lessons) if (!pathwayByLesson.has(lesson.id)) pathwayByLesson.set(lesson.id, pathwayId);
    }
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
    const evaluation = evaluateLakeGating({ gating, progress, access: lakes.access, owner, learnerMode: getStoredLearningMode(lang)?.mode, legacyStarted });
    return { mode: "gated", index, evaluation, gating, revealPending: [], lakes };
  }
  // Every learner is gated by the Foundations frontier alone (
  // 2026-09-27: no §6 rollout or grandfathering).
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
 * React binding (§4.2 F15): evaluates on mount, then again after every
 * derivation revision (local append, sync merge, version change): at once,
 * or, when the revision follows a tap or key, once per
 * GATING_REVISION_SETTLE_MS; and when owner mode toggles.
 *
 * `once`: evaluate until the first result, then stop following revisions. For
 * a screen that decides on the state it finds and never shows it again (the
 * session gate): every step of a session appends events, and re-evaluating the
 * whole course after each one is a long task on the tap that follows.
 *
 * `session`: the decision belongs to this value (the session gate's URL key).
 * A new value evaluates again, and no state read for an earlier value is
 * returned, so a client navigation to the next lesson is decided on the
 * progress the finished lesson left (B-01).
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
