import type { CourseStateSummary } from "./courseState";
import {
  isClozeReviewEvent,
  loadEventLog,
  type EventLogSnapshot,
  type MarkKnownEvent,
  type MarkUnknownEvent,
  type ReviewEvent,
} from "./events";
import { getActiveAccountId } from "./localNamespace";
import { resetAppliesTo, resetEpochFor } from "./progressBoundary";
import { isKnownWord } from "./progressPresentation";
import { getDerivationRevision, isLegacyNotionKey, replayScheduler, type ReplayCache } from "./scheduler";

const week = 7 * 86400000;
const membership = new WeakMap<readonly string[], ReadonlySet<string>>();
type Evidence = ReviewEvent | MarkKnownEvent | MarkUnknownEvent;
type WeeklyGain = { delta: number; nextChangeAt: number | null };

export function deriveWeeklyGain(
  summary: CourseStateSummary,
  log: EventLogSnapshot,
  nowMs: number
): WeeklyGain | null {
  const { language, globalNids, replayInputs, schedulerByNid } = summary;
  if (!Number.isFinite(nowMs) || summary.lessonErrors.size || !globalNids || !replayInputs) return null;
  for (const reset of log.progressResets) {
    if (!resetAppliesTo(reset, language)) continue;
    const time = typeof reset.ts === "string" ? Date.parse(reset.ts) : NaN;
    if (!Number.isFinite(time) || time > nowMs) return null;
  }
  const epoch = resetEpochFor(log.progressResets, language);
  const epochMs = Date.parse(epoch);
  if (epoch !== replayInputs.epoch || !Number.isFinite(epochMs) || epochMs > nowMs) return null;

  let members = membership.get(globalNids);
  if (!members) {
    members = new Set(globalNids);
    membership.set(globalNids, members);
  }
  for (const id of members) {
    if (!schedulerByNid.has(id)) return null;
  }

  const { dropLegacyKeys } = replayInputs;
  // null skips irrelevant evidence. NaN makes the comparison unreliable.
  function admittedTime(ev: Evidence): number | null {
    if (dropLegacyKeys && isLegacyNotionKey(ev.concept)) return null;
    if (ev.type === "review") {
      if (isClozeReviewEvent(ev) || (ev.lang ?? "sv") !== language) return null;
    } else if (ev.lang !== language) return null;

    const time = typeof ev.ts === "string" ? Date.parse(ev.ts) : NaN;
    if (!Number.isFinite(time)) return NaN;
    if (ev.ts < epoch) return null;
    return time > nowMs ? NaN : time;
  }

  const cutoff = nowMs - week;
  const affectedIds = new Set<string>();
  let hasBaselineCandidate = false;
  let earliest = Infinity;
  for (const rows of [log.reviews, log.markKnown, log.markUnknown]) {
    for (const ev of rows) {
      if (!members.has(ev.concept)) continue;
      const time = admittedTime(ev);
      if (time === null) continue;
      if (!Number.isFinite(time)) return null;
      if (time <= cutoff) {
        hasBaselineCandidate = true;
      } else {
        affectedIds.add(ev.concept);
        earliest = Math.min(earliest, time);
      }
    }
  }

  if (!affectedIds.size) return { delta: 0, nextChangeAt: null };

  // Due time cannot change Known. Only words with evidence in the
  // window need a baseline, and their current labels are already available.
  let prior: ReplayCache | undefined;
  if (epochMs <= cutoff && hasBaselineCandidate) {
    const inPrefix = (ev: Evidence) => {
      if (!affectedIds.has(ev.concept)) return false;
      const time = admittedTime(ev);
      return time !== null && time <= cutoff;
    };
    const reviews = log.reviews.filter(inPrefix);
    const knownMarks = log.markKnown.filter(inPrefix);
    const unknownMarks = log.markUnknown.filter(inPrefix);
    if (reviews.length || knownMarks.length || unknownMarks.length) {
      prior = replayScheduler(
        reviews, knownMarks, unknownMarks, language, epoch,
        replayInputs.alreadyKnownScheduling, dropLegacyKeys
      );
    }
  }

  let delta = 0;
  for (const id of affectedIds) {
    if (schedulerByNid.get(id)!.label === "known") delta++;
    if (!prior) continue;
    const state = prior.states.get(id);
    if (isKnownWord({
      fsrsState: state?.card.state ?? null,
      proven: state?.proven ?? false,
      activeLearning: prior.learningSteps.has(id),
    })) delta--;
  }
  return { delta, nextChangeAt: earliest + week };
}

export async function loadWeeklyGain(summary: CourseStateSummary): Promise<WeeklyGain | null> {
  try {
    if (!summary.replayInputs || !summary.globalNids || summary.lessonErrors.size ||
        summary.derivationRevision !== getDerivationRevision()) return null;

    const account = getActiveAccountId();
    const log = await loadEventLog();
    if (account !== getActiveAccountId() || summary.derivationRevision !== getDerivationRevision()) return null;
    return deriveWeeklyGain(summary, log, Date.now());
  } catch {
    return null;
  }
}

export function formatWeeklyGain(delta: number): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "\u2212" : "";
  return `Known words · last 7 days ${sign}${Math.abs(delta).toLocaleString("en-US")}`;
}
