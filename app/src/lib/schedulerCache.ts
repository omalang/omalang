import { resetEpochFor } from "./progressBoundary";
import { clearStoredLearningMode } from "./learningChoices";
import { createEmptyCard, type Card, type Grade } from "ts-fsrs";
import {
  getEventLanguage, loadAll, loadMarkKnown, loadMarkUnknown, loadProgressResets, type ReviewEvent,
} from "./events";
import {
  cachedContentIndex, courseFormatFor, lastManifestVersionFor, loadCourseManifest, type LanguageCode,
} from "./content";
import { getStoredAlreadyKnownScheduling, subscribeAlreadyKnownScheduling, subscribeRetention } from "./settings";
import { accountOwnedStorageKey, getActiveAccountId, type LocalAccountId } from "./localNamespace";
import {
  effectiveInstantMs, f, monotonicInstant, resetEngine, stepConcept, type FlashcardConceptState,
} from "./schedulerEngine";
import {
  beforeEpoch, eventLang, isClozeReviewEvent, isLegacyNotionKey, isReplayableClozeEvent,
  isReplayableEvent, keyAfter, replayScheduler, type ReplayCache, type ReplayInputs,
} from "./schedulerReplay";
import { clearReportCaches } from "./schedulerReports";

/** Replay this language's resets and all legacy global resets. */
export function progressEpochFrom(resets: readonly { type: string; ts: string; lang?: string }[], account: LocalAccountId, lang: string): string {
  const epoch = resetEpochFor(resets, lang);
  recordReplayedEpoch(account, lang, epoch);
  return epoch;
}

export async function progressEpoch(lang: string): Promise<string> {
  const account = getActiveAccountId();
  return progressEpochFrom(await loadProgressResets(), account, lang);
}

/** localStorage, per account: the progress epoch this device last replayed. */
export const REPLAYED_EPOCH_STORAGE_KEY = "polku-progress-epoch";

/**
 * The progress epoch this device last replayed for the active account, read
 * without loading the event log. A first paint that shows what the device
 * remembered (the lake features it last found open) accepts only what was
 * remembered in this epoch. progressEpoch() records it, so it moves on as
 * soon as anything re-derives after a local or synced reset. Null before the
 * first replay, or when storage can't be read.
 */
export function replayedProgressEpoch(lang: string): string | null {
  try {
    return window.localStorage.getItem(accountOwnedStorageKey(`${REPLAYED_EPOCH_STORAGE_KEY}:${lang}`));
  } catch {
    return null;
  }
}

/** Per account and language: the replayed epoch this tab last saw, and how often it found another one in its place. */
const epochsSeen = new Map<string, { readonly epoch: string | null; readonly resets: number }>();

/**
 * How many resets this tab has seen replayed for the active account: only for
 * comparing with an earlier answer. It goes up when another epoch has taken the
 * place of the replayed one, also when another tab replayed it. This tab's first
 * replay on a device that has no epoch yet isn't a reset: it takes nothing's
 * place, and leaves the learning mode as it is. (Another tab's first replay does
 * count, since a reset may have followed it unseen. That costs one more run.)
 */
export function replayedProgressResets(lang: string): number {
  const key = accountOwnedStorageKey(lang);
  const epoch = replayedProgressEpoch(lang);
  const seen = epochsSeen.get(key) ?? { epoch, resets: 0 };
  const resets = seen.epoch === epoch ? seen.resets : seen.resets + 1;
  epochsSeen.set(key, { epoch, resets });
  return resets;
}

function recordReplayedEpoch(account: LocalAccountId, lang: string, epoch: string): void {
  // The account changed during the replay: the next replay records the new one.
  if (getActiveAccountId() !== account) return;
  try {
    const key = accountOwnedStorageKey(`${REPLAYED_EPOCH_STORAGE_KEY}:${lang}`, account);
    const previous = window.localStorage.getItem(key);
    const resets = replayedProgressResets(lang);
    // The mode goes first: whoever finds the new epoch, in any tab, finds the mode it left.
    if (previous !== null && epoch > previous) clearStoredLearningMode(lang);
    if (previous !== epoch) window.localStorage.setItem(key, epoch);
    if (previous === null) epochsSeen.set(accountOwnedStorageKey(lang, account), { epoch, resets });
  } catch {
    // No storage here (a worker, a test): readers that need the epoch await progressEpoch().
  }
}

// Keep the live FSRS instance in sync with the persisted retention setting
// even if some other tab/component changes it without going through this
// module's invalidate() (belt-and-suspenders — settings.ts also calls
// invalidate() directly on change).
if (typeof window !== "undefined") {
  subscribeRetention(() => {
    invalidate();
  });
  subscribeAlreadyKnownScheduling(() => {
    invalidate();
  });
}

type DerivationRevisionListener = () => void;

let derivationRevision = 0;
const derivationRevisionListeners = new Set<DerivationRevisionListener>();

/** Monotonic process-local revision for every scheduler/report derivation change. */
export function getDerivationRevision(): number {
  return derivationRevision;
}

/** Subscribe to scheduler/report derivation changes. */
export function subscribeDerivationRevision(
  listener: DerivationRevisionListener
): () => void {
  derivationRevisionListeners.add(listener);
  return () => derivationRevisionListeners.delete(listener);
}

function bumpDerivationRevision(): void {
  derivationRevision++;
  for (const listener of [...derivationRevisionListeners]) {
    try {
      listener();
    } catch {
      // One broken subscriber must not prevent cache invalidation or other
      // subscribers from observing the new revision.
    }
  }
}

type LiveReplay = ReplayCache & { readonly inputs: ReplayInputs };

const cacheByLang = new Map<string, LiveReplay>();
const cachePromiseByLang = new Map<string, Promise<LiveReplay>>();

/** Legacy de/ru card keys are notion ULIDs. Once the loaded
 *  de/ru course is v2 (manifest course_format 2) they no longer name any card and
 *  are left out of replay. Legacy courses, fi and sv: never.
 *  Before the index is cached, the last manifest read decides. */
export function retiredLegacyKeys(lang: string): boolean {
  if (lang !== "de" && lang !== "ru") return false;
  const version = knownCourseVersion(lang);
  return version !== undefined && courseFormatFor(lang, version) === 2;
}

/** The course version this session knows: the cached index's, else the last manifest read. */
function knownCourseVersion(lang: string): string | undefined {
  return cachedContentIndex(lang)?.version ?? lastManifestVersionFor(lang);
}

/** A de/ru course whose format this session has not read yet. */
function courseFormatUnknown(lang: string): boolean {
  return (lang === "de" || lang === "ru") && knownCourseVersion(lang) === undefined;
}

/** retiredLegacyKeys once the course format is known: reads the 65-byte manifest when no
 *  version is known (shared with loadIndex). A failed read answers as a legacy course, as before. */
export function retiredLegacyKeysSettled(lang: string): boolean | Promise<boolean> {
  if (!courseFormatUnknown(lang)) return retiredLegacyKeys(lang);
  return loadCourseManifest(lang as LanguageCode).then(() => retiredLegacyKeys(lang), () => retiredLegacyKeys(lang));
}

/** With the format unknown, drop and keep replay the same unless this language's
 *  log holds a retired-shape key. Only then is the format read. The event-log snapshot is shared
 *  with the replay that follows, so the scan costs no extra IndexedDB read. */
async function settleCourseFormat(lang: string): Promise<void> {
  const [reviews, knowns, unknowns] = await Promise.all([loadAll(), loadMarkKnown(), loadMarkUnknown()]);
  const legacy = (ev: { concept: string; lang?: string }) => eventLang(ev) === lang && isLegacyNotionKey(ev.concept);
  if (reviews.some(legacy) || knowns.some(legacy) || unknowns.some(legacy)) await retiredLegacyKeysSettled(lang);
}

/** Replay cache memo key: a language replays differently once its course is v2. */
function replayCacheKey(lang: string, drop: boolean): string {
  return `${lang}|${drop ? "v2" : "legacy"}`;
}

/** A known/unknown mark for a de/ru legacy notion-id key, once that course is v2.
 *  `drop` is the caller's captured retiredLegacyKeys(lang), so the filter agrees with the memo key. */
function retiredLegacyMark(ev: { concept: string }, drop: boolean): boolean {
  return drop && isLegacyNotionKey(ev.concept);
}

const markKnownCacheByLang = new Map<string, Set<string>>();
const markKnownPromiseByLang = new Map<string, Promise<Set<string>>>();

/** Clear derived scheduler/report/known caches only; events.ts owns its raw
 *  snapshot. Also rebuilds the FSRS instance from persisted retention, so a
 *  retention change is a full replay under the new parameter, not an incremental
 *  patch. Clears every language's cache — cheap, and language switches are
 *  rare relative to reads. The cloze lane lives inside the same per-language
 *  replay cache, so its states, last-keys and last-instants are cleared here
 *  too. */
export function invalidate(): void {
  cacheByLang.clear();
  cachePromiseByLang.clear();
  markKnownCacheByLang.clear();
  markKnownPromiseByLang.clear();
  clearReportCaches();
  resetEngine();
  bumpDerivationRevision();
}

/** Incremental cloze-lane twin of applyLocalReview: patch one newly appended
 *  cloze review into the lane's maps, with the same epoch, language, ordering
 *  and monotonic-instant rules a cold replay uses. Any ambiguity falls back to
 *  a full invalidation. Flashcard maps are never touched. */
function applyLocalClozeReview(ev: ReviewEvent): void {
  if (!isReplayableClozeEvent(ev)) {
    invalidate();
    return;
  }
  const lang = eventLang(ev);
  if (lang === null) {
    invalidate();
    return;
  }
  // With v2 loaded a ULID de/ru key names no card, and a
  // cold replay drops it, so the incremental cloze lane must ignore it too.
  const drop = retiredLegacyKeys(lang);
  if (drop && isLegacyNotionKey(ev.concept)) return;
  const cache = cacheByLang.get(replayCacheKey(lang, drop));
  if (!cache || beforeEpoch(ev, cache.epoch)) {
    invalidate();
    return;
  }
  const concept = ev.concept;
  const key = { ts: ev.ts, id: ev.id };
  const previousKey = cache.clozeLastKeys.get(concept);
  if (previousKey && !keyAfter(key, previousKey)) {
    invalidate();
    return;
  }

  const existing = cache.clozeStates.get(concept);
  const instantMs = monotonicInstant(
    existing ? cache.clozeLastInstants.get(concept) ?? null : null,
    effectiveInstantMs(ev)
  );
  const card: Card = existing
    ? existing.card
    : createEmptyCard(new Date(instantMs));
  try {
    const next = f.next(card, new Date(instantMs), Number(ev.rating) as Grade).card;
    cache.clozeStates.set(concept, {
      card: next,
      reviewCount: (existing?.reviewCount ?? 0) + 1,
    });
    cache.clozeLastKeys.set(concept, key);
    cache.clozeLastInstants.set(concept, instantMs);
    bumpDerivationRevision();
  } catch {
    invalidate();
  }
}

/** Patch an already-built language replay cache for one newly appended local
 *  review. A duplicate key (same ts and id as the concept's last applied key)
 *  is a no-op; an earlier key takes the full-replay path. Any ordering/epoch/
 *  cache ambiguity takes the safe full-replay path. */
export function applyLocalReview(ev: ReviewEvent): void {
  // Cloze reviews route to their own lane: their concept is a
  // cloze_item_key, not a nid, so they must never patch flashcard state.
  if (isClozeReviewEvent(ev)) {
    applyLocalClozeReview(ev);
    return;
  }
  // Step events never feed FSRS. Named learning steps do change the separate
  // pre-FSRS derivation, so take the safe full-replay path for those only.
  if (ev.payload?.step === true) {
    if (ev.payload.learning_step) invalidate();
    return;
  }
  if (!isReplayableEvent(ev)) {
    invalidate();
    return;
  }
  const lang = eventLang(ev);
  if (lang === null) {
    invalidate();
    return;
  }
  const drop = retiredLegacyKeys(lang);
  // With v2 loaded a ULID key names no card, so replay ignores
  // this review and there is no state to patch.
  if (drop && isLegacyNotionKey(ev.concept)) return;
  const cache = cacheByLang.get(replayCacheKey(lang, drop));
  if (!cache || beforeEpoch(ev, cache.epoch)) {
    invalidate();
    return;
  }
  // The first ordinary outcome after graduation simultaneously creates an
  // FSRS card and removes pending learning state. A cold replay owns that
  // cross-model handoff and also validates ordering against the graduation
  // marker, which the FSRS-only incremental key map intentionally omits.
  if (cache.learningSteps.has(ev.concept)) {
    invalidate();
    return;
  }
  const key = { ts: ev.ts, id: ev.id };
  const previousKey = cache.lastKeys.get(ev.concept);
  if (previousKey && key.ts === previousKey.ts && key.id === previousKey.id) {
    return;
  }
  if (previousKey && !keyAfter(key, previousKey)) {
    invalidate();
    return;
  }

  const existing = cache.states.get(ev.concept);
  // Same effective-instant rule as the full replay, so an incremental patch
  // and a cold rebuild always agree (see effectiveInstantMs).
  const instantMs = monotonicInstant(
    existing ? cache.lastInstants.get(ev.concept) ?? null : null,
    effectiveInstantMs(ev)
  );
  const state: FlashcardConceptState =
    existing ?? {
      card: createEmptyCard(new Date(instantMs)),
      reviewCount: 0,
      realReview: false,
      proven: false,
      everQualified: false,
    };
  try {
    cache.states.set(ev.concept, stepConcept(state, ev, instantMs, false));
    cache.lastKeys.set(ev.concept, key);
    cache.lastInstants.set(ev.concept, instantMs);
    bumpDerivationRevision();
  } catch {
    invalidate();
  }
}

export async function getReplayCache(
  lang: string = getEventLanguage()
): Promise<LiveReplay> {
  if (courseFormatUnknown(lang)) {
    const legacyKey = replayCacheKey(lang, false);
    if (!cacheByLang.has(legacyKey) && !cachePromiseByLang.has(legacyKey)) await settleCourseFormat(lang);
  }
  const drop = retiredLegacyKeys(lang);
  const memoKey = replayCacheKey(lang, drop);
  const cached = cacheByLang.get(memoKey);
  if (cached) return cached;
  let promise = cachePromiseByLang.get(memoKey);
  if (!promise) {
    const alreadyKnownScheduling = getStoredAlreadyKnownScheduling();
    promise = Promise.all([
      loadAll(),
      loadMarkKnown(),
      loadMarkUnknown(),
      progressEpoch(lang),
    ])
      .then(([events, knowns, unknowns, epoch]) => {
        const cache = Object.assign(replayScheduler(
          events,
          knowns,
          unknowns,
          lang,
          epoch,
          alreadyKnownScheduling,
          drop
        ), { inputs: { epoch, dropLegacyKeys: drop, alreadyKnownScheduling } });
        if (cachePromiseByLang.get(memoKey) === promise) cacheByLang.set(memoKey, cache);
        return cache;
      })
      .catch((err) => {
        // Never leave a rejected promise memoized: a transient failure
        // (IndexedDB not ready yet, a one-off read error) would otherwise
        // permanently break every stats read for the rest of the session —
        // see the module-doc note above on the dashboard-population bug.
        if (cachePromiseByLang.get(memoKey) === promise) cachePromiseByLang.delete(memoKey);
        throw err;
      });
    cachePromiseByLang.set(memoKey, promise);
  }
  return promise;
}

export async function getMarkKnown(
  lang: string = getEventLanguage()
): Promise<Set<string>> {
  // The memo key carries the course format, as the replay
  // cache does, so a v2 read after a legacy warm read rebuilds instead of reusing it.
  if (courseFormatUnknown(lang)) {
    const legacyKey = replayCacheKey(lang, false);
    if (!markKnownCacheByLang.has(legacyKey) && !markKnownPromiseByLang.has(legacyKey)) await settleCourseFormat(lang);
  }
  const drop = retiredLegacyKeys(lang);
  const memoKey = replayCacheKey(lang, drop);
  const cached = markKnownCacheByLang.get(memoKey);
  if (cached) return cached;
  let promise = markKnownPromiseByLang.get(memoKey);
  if (!promise) {
    // The effective known set is the merge of
    // mark_known and mark_unknown, replayed last-writer-wins per concept in
    // (ts, id) order — a mark_unknown after a mark_known un-knows it, a later
    // mark_known re-knows it. Pre-Bundle-B logs have no mark_unknown events,
    // so this reduces to the old "every mark_known" behavior.
    promise = Promise.all([loadMarkKnown(), loadMarkUnknown(), progressEpoch(lang)])
      .then(([knowns, unknowns, epoch]) => {
        const merged = [...knowns, ...unknowns]
          .filter((ev) => eventLang(ev) === lang && !beforeEpoch(ev, epoch) && !retiredLegacyMark(ev, drop))
          .sort((a, b) => {
            if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
          });
        const known = new Set<string>();
        for (const ev of merged) {
          if (ev.type === "mark_known") known.add(ev.concept);
          else known.delete(ev.concept);
        }
        if (markKnownPromiseByLang.get(memoKey) === promise) markKnownCacheByLang.set(memoKey, known);
        return known;
      })
      .catch((err) => {
        if (markKnownPromiseByLang.get(memoKey) === promise) markKnownPromiseByLang.delete(memoKey);
        throw err;
      });
    markKnownPromiseByLang.set(memoKey, promise);
  }
  return promise;
}
