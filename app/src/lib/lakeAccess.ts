"use client";

/**
 * Lake checkpoints: which features a learner may open (LAKE-CHECKPOINTS r2.3
 * §3). Grammar, Sentences and the Reader appear once their lake is reached;
 * before that they have no entry, and a deep link says which lake opens them.
 *
 * With the next-build flag off, on a tree without lakes, or in owner mode,
 * everything is open as today. Reading access never records a lake: the
 * course-gating evaluation records them (Home, the trail, sessions).
 *
 * A feature's own surfaces (its route, the Reader tab) first check what is
 * known without counting lessons: the grants in the event log and what this
 * device last saw open, both in the current reset epoch (§5.3). Only a
 * feature not known open costs the course index, so sentence practice keeps
 * its cold start.
 */
import { privateGuided } from './alphaBinding';
import { getActiveAccountId } from './localNamespace';
import { useEffect, useState } from "react";
import { cachedContentIndex, type LanguageCode } from "./content";
import { loadEventLog } from "./events";
import { opensGrammarAlone } from "./grammarSeparate";
import { evaluateLakeState, type LakeStateResult } from "./lakeEvaluation";
import { lakeOpening } from "./lakeGating";
import { LAKE_FEATURES, type Lake, type LakeFeature, type LakeUnlock } from "./lakeSchedule";
import { earnedGrants } from "./lakeState";
import { getStoredLearningMode, LEARNING_MODE_CHANGE_EVENT } from "./learningChoices";
import { accountOwnedStorageKey } from "./localNamespace";
import { captureModeOpen, modeKnownFeatures, modeLakeState } from "./modeOpening";
import { nextBuildEnabled, nextBuildFromEnv } from "./nextBuild";
import { PROGRESS_EVENT_TYPES } from "./progressBoundary";
import { progressEpoch, replayedProgressEpoch, subscribeDerivationRevision } from "./scheduler";

export type LakeAccess =
  /** Not known yet: gated entries stay hidden. */
  | { readonly status: "pending" }
  /** Lakes don't gate here. */
  | { readonly status: "open" }
  /** Features known open without counting lessons; the rest are unknown. */
  | { readonly status: "known"; readonly features: ReadonlySet<LakeFeature> }
  | { readonly status: "lakes"; readonly result: LakeStateResult };

export type FeatureGate =
  | { readonly state: "open" }
  | { readonly state: "pending" }
  | { readonly state: "unknown" }
  /** `lake` opens it (null when no lake can be named), `lessonsRemaining` away. */
  | { readonly state: "closed"; readonly lake: Lake | null; readonly lessonsRemaining: number | null };

export function featureGate(access: LakeAccess, feature: LakeFeature): FeatureGate {
  switch (access.status) {
    case "open":
      return { state: "open" };
    case "pending":
      return { state: "pending" };
    case "known":
      // Not known open is not closed: only the evaluation names the lake.
      return access.features.has(feature) ? { state: "open" } : { state: "pending" };
    case "lakes": {
      const { result } = access;
      if (result.access.has(feature)) return { state: "open" };
      // A fail-closed file, or a read that failed: name no lake.
      if (result.mode !== "lakes") return { state: "unknown" };
      const lake = lakeOpening(result.schedule, feature);
      return { state: "closed", lake, lessonsRemaining: lake ? Math.max(0, lake.at - result.n) : null };
    }
  }
}

const OPEN: LakeAccess = { status: "open" };
const PENDING: LakeAccess = { status: "pending" };
/** The lake state could not be read: fail closed, naming no lake. Its epoch
 *  is unknown, so nothing is remembered from it. */
const UNREADABLE: LakeAccess = {
  status: "lakes",
  result: { mode: "failClosed", schedule: null, n: 0, access: new Set(), rewards: new Map(), unseen: [], next: null, legacyCards: new Set(), epoch: "" },
};

/** A failed re-run keeps the last evaluation; a first failure opens nothing. */
export function accessAfterFailure(previous: { key: string; access: LakeAccess } | null, key: string): LakeAccess {
  if (privateGuided()) return UNREADABLE;
  if (previous?.key === key && (previous.access.status === "lakes" || previous.access.status === "open")) return previous.access;
  return UNREADABLE;
}

/** State after a failed check. The unreadable access is shared, so a failure
 *  for another key must still be stored under that key. */
export function stateAfterFailure(
  previous: { key: string; access: LakeAccess } | null,
  key: string
): { key: string; access: LakeAccess } {
  const access = accessAfterFailure(previous, key);
  if (previous?.key === key && previous.access === access) return previous;
  return { key, access };
}

/**
 * What this device last found open, per language and account, as
 * `{ epoch, features }`: the reset epoch the evaluation ran in, and what it
 * found open there. A guest reset or claim removes the guest's with the
 * history it came from, and deleting an account removes the account's
 * (accountLocalState).
 */
const REMEMBERED_KEY = "polku-lake-features";
const REMEMBERED_EVENT = "polku-lake-features-change";

function rememberedKey(lang: LanguageCode): string {
  return accountOwnedStorageKey(`${REMEMBERED_KEY}:${lang}`);
}

/**
 * The features this device last found open, if it found them in `epoch`.
 * After a progress reset nothing found before it counts (§5.3), so this is
 * null, meaning unknown, for another epoch, for no epoch, for a list kept
 * before epochs were, and when storage can't be read.
 */
export function readRememberedFeatures(lang: LanguageCode, epoch: string | null): ReadonlySet<LakeFeature> | null {
  if (epoch === null) return null;
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(rememberedKey(lang)) ?? "null");
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const kept = value as { epoch?: unknown; features?: unknown };
    if (kept.epoch !== epoch || !Array.isArray(kept.features)) return null;
    const features: readonly unknown[] = kept.features;
    return new Set(LAKE_FEATURES.filter((feature) => features.includes(feature)));
  } catch {
    return null;
  }
}

/** Keep what a full evaluation in `epoch` found open; surfaces that only
 *  check what is known hear about the change. */
export function rememberFeatures(lang: LanguageCode, epoch: string, access: LakeAccess): void {
  const features =
    access.status === "open" ? [...LAKE_FEATURES]
    : access.status === "lakes" ? LAKE_FEATURES.filter((feature) => access.result.access.has(feature))
    : null;
  if (!features) return;
  try {
    const value = JSON.stringify({ epoch, features });
    if (window.localStorage.getItem(rememberedKey(lang)) === value) return;
    window.localStorage.setItem(rememberedKey(lang), value);
    window.dispatchEvent(new Event(REMEMBERED_EVENT));
  } catch {
    // A convenience only: the evaluation decides.
  }
}

/**
 * Features open without counting lessons, both in the current reset epoch:
 * earned at a lake, or found open when this device last evaluated. After a
 * reset, local or synced, neither holds until a lake is reached again.
 */
export async function knownOpenFeatures(lang: LanguageCode): Promise<Set<LakeFeature>> {
  if(privateGuided()) {
    const open=await lakeOpenNow(lang);
    return new Set(LAKE_FEATURES.filter(f=>open.includes(f)));
  }
  // The log first: the epoch then comes from the same read (loadProgressResets).
  const [snapshot, epoch] = await Promise.all([loadEventLog(), progressEpoch(lang)]);
  const grants = earnedGrants(snapshot, lang, epoch);
  const remembered = readRememberedFeatures(lang, epoch);
  return modeKnownFeatures(grants, remembered, getStoredLearningMode(lang));
}

/**
 * Everything open for this learner now, as the mode choice keeps it
 * (the choice then closes nothing). Reads only; records no lake.
 */
export async function lakeOpenNow(lang: LanguageCode): Promise<LakeUnlock[]> {
  const read = await evaluateLakeState(lang, { record: false });
  if (privateGuided() && (read.mode!=="lakes" || read.schedule?.schema_version!==3)) throw Error("Schedule unavailable");
  const open = modeLakeState(read, getStoredLearningMode(lang), opensGrammarAlone(lang));
  return open.mode === "inactive" ? [] : captureModeOpen(open.access);
}

/**
 * Guided can keep things opened in Self-directed even with no progress. Without those opens or progress in any
 * language, the first lesson plays from its own small file (lessonOne.ts), and nothing may load the course before
 * its first card. A reset counts as progress.
 */
async function nothingDoneYet(lang: LanguageCode): Promise<boolean> {
  const mode = getStoredLearningMode(lang);
  if (mode?.mode === "self_directed" || mode?.opened.length) return false;
  const log = await loadEventLog();
  return log.progressResets.length === 0 && !log.all.some((event) => PROGRESS_EVENT_TYPES[event.type] === true);
}

/**
 * Lake access for a language, refreshed on every derivation revision. Until
 * the first check it is "open" in a build without the flag, so such a build
 * renders exactly as before (a device testing lakes switches after mount).
 *
 * - `feature` null (Home, which has the course loaded): the full evaluation.
 * - A feature: what is known first; the full evaluation only when the feature
 *   is not known open, and, with `loadCourse` false, only when the course
 *   index is already loaded (the tab bar, on every screen). In a private
 *   Guided build the evaluation always runs, except for that reader while a
 *   learner has done nothing and the index isn't loaded.
 */
export function useLakeAccess(
  lang: LanguageCode | null,
  owner: boolean,
  feature: LakeFeature | null = null,
  loadCourse = true
): LakeAccess {
  const key = `${lang && privateGuided() ? getActiveAccountId() : ""}:${lang ?? ""}:${owner}:${feature ?? ""}:${loadCourse}`;
  const [state, setState] = useState<{ key: string; access: LakeAccess } | null>(null);
  useEffect(() => {
    if (!privateGuided() && (!nextBuildEnabled() || owner)) {
      setState({ key, access: OPEN });
      return;
    }
    if (!lang) return;
    let active = true;
    const full = () => {
      void evaluateLakeState(lang, { record: false }).then(
        (read) => {
          if (!active) return;
          if (privateGuided() && (read.mode!=="lakes" || read.schedule?.schema_version!==3)) {
            setState({key,access:UNREADABLE});
            return;
          }
          const result = modeLakeState(read, getStoredLearningMode(lang), opensGrammarAlone(lang));
          const access: LakeAccess = result.mode === "inactive" ? OPEN : { status: "lakes", result };
          rememberFeatures(lang, result.epoch, access);
          setState({ key, access });
        },
        // A failed re-run keeps the last evaluation; a first failure opens nothing.
        () => {
          if (!active) return;
          setState((previous) => stateAfterFailure(previous, key));
        }
      );
    };
    const run = () => {
      if (privateGuided() && !loadCourse && !cachedContentIndex(lang)) {
        void nothingDoneYet(lang).then(
          (nothing) => { if (active && !nothing) full(); },
          () => { if (active) full(); }
        );
        return;
      }
      if (privateGuided() || feature === null) {
        full();
        return;
      }
      void knownOpenFeatures(lang).then(
        (features) => {
          if (!active) return;
          if (features.has(feature) || !(loadCourse || cachedContentIndex(lang))) {
            setState({ key, access: { status: "known", features } });
            return;
          }
          full();
        },
        () => { if (active) full(); }
      );
    };
    if (!privateGuided() && feature !== null) {
      // The first paint, before the event log loads: what this device found
      // open in the epoch it last replayed. The check below still decides.
      const remembered = readRememberedFeatures(lang, replayedProgressEpoch(lang));
      if (remembered?.has(feature)) setState({ key, access: { status: "known", features: remembered } });
    }
    run();
    const unsubscribe = subscribeDerivationRevision(run);
    if (typeof window !== "undefined") {
      // A full evaluation elsewhere (Home) may have found this feature open.
      if (feature !== null) window.addEventListener(REMEMBERED_EVENT, run);
      window.addEventListener(LEARNING_MODE_CHANGE_EVENT, run);
    }
    return () => {
      active = false;
      unsubscribe();
      if (typeof window !== "undefined") {
        window.removeEventListener(REMEMBERED_EVENT, run);
        window.removeEventListener(LEARNING_MODE_CHANGE_EVENT, run);
      }
    };
  }, [feature, key, lang, loadCourse, owner]);
  if (state?.key === key) return state.access;
  return privateGuided() || nextBuildFromEnv() ? PENDING : OPEN;
}
