/**
 * the learner's learning mode, per course language.
 *
 * One JSON record at `polku-learning-mode-v1:<language>`, kept on this device
 * in the existing preference store (safeStorage's localStore), beside the
 * lesson style of guidedStyle.ts and the non-guided value of nonGuidedMode.ts.
 * It is a preference only: it is not synced, it is not an event, it adds no
 * record to the progress log, and no other lane reads it. No record means the
 * learner has not chosen, and every surface keeps its behaviour from before.
 *
 * Guided (the default) has no controls of its own. Self-directed has three:
 * Patterns in lessons, sentence practice on Home, and mixed review. `opened`
 * holds what the learner opened early with "Open it now", and what was already
 * open when the choice was made, so a choice never closes anything.
 */
import type { LakeUnlock } from "./lakeSchedule";
import { localStore } from "./safeStorage";

export type LearnerMode = "guided" | "self_directed";

export interface LearningModeRecord {
  readonly schema: 1;
  readonly mode: LearnerMode;
  /** Grammar Patterns stay in the one Learn session (off: they are played in Grammar). */
  readonly patternsInLessons: boolean;
  /** Sentence practice is offered on Home (off: cards only on Home; the route stays). */
  readonly sentencePractice: boolean;
  /** Review mixes content kinds; read by the mixed review session when it exists. */
  readonly mixedReview: boolean;
  readonly opened: readonly LakeUnlock[];
}

export type SelfDirectedControl = "patternsInLessons" | "sentencePractice" | "mixedReview";
export const SELF_DIRECTED_CONTROLS: readonly SelfDirectedControl[] = ["patternsInLessons", "sentencePractice", "mixedReview"];

export const LEARNING_MODE_CHANGE_EVENT = "polku-learning-mode-change";

type PreferenceStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function learningModeKey(language: string): string {
  return `polku-learning-mode-v1:${language}`;
}

/** Guided's fixed values; Self-directed starts from its own preset and may change each. */
const GUIDED_CONTROLS: Readonly<Record<SelfDirectedControl, boolean>> = {
  patternsInLessons: true,
  sentencePractice: true,
  mixedReview: true,
};
const SELF_DIRECTED_PRESET: Readonly<Record<SelfDirectedControl, boolean>> = {
  patternsInLessons: false,
  sentencePractice: true,
  mixedReview: false,
};

function uniqueOpens(opened: readonly LakeUnlock[]): LakeUnlock[] {
  return [...new Set(opened)].sort();
}

export function learningModePreset(mode: LearnerMode, opened: readonly LakeUnlock[] = []): LearningModeRecord {
  const controls = mode === "guided" ? GUIDED_CONTROLS : SELF_DIRECTED_PRESET;
  return { schema: 1, mode, ...controls, opened: uniqueOpens(opened) };
}

export function isLakeUnlock(value: unknown): value is LakeUnlock {
  return value === "feature:grammar" || value === "feature:sentences" || value === "feature:reader" ||
    (typeof value === "string" && value.startsWith("pathway:") && value.length > "pathway:".length);
}

export function parseLearningModeRecord(raw: string | null): LearningModeRecord | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const kept = value as Record<string, unknown>;
    if (kept.schema !== 1 || (kept.mode !== "guided" && kept.mode !== "self_directed")) return null;
    if (!SELF_DIRECTED_CONTROLS.every((control) => typeof kept[control] === "boolean")) return null;
    if (!Array.isArray(kept.opened) || !kept.opened.every(isLakeUnlock)) return null;
    return {
      schema: 1,
      mode: kept.mode,
      patternsInLessons: kept.patternsInLessons as boolean,
      sentencePractice: kept.sentencePractice as boolean,
      mixedReview: kept.mixedReview as boolean,
      opened: uniqueOpens(kept.opened),
    };
  } catch {
    return null;
  }
}

export function readLearningMode(store: PreferenceStore, language: string): LearningModeRecord | null {
  try {
    return parseLearningModeRecord(store.getItem(learningModeKey(language)));
  } catch {
    return null;
  }
}

function announce(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(LEARNING_MODE_CHANGE_EVENT));
  }
}

function writeLearningMode(store: PreferenceStore, language: string, record: LearningModeRecord): LearningModeRecord {
  const checked = parseLearningModeRecord(JSON.stringify(record));
  if (!checked) throw new Error("Invalid learning mode record");
  try {
    store.setItem(learningModeKey(language), JSON.stringify(checked));
  } catch {
    // safeStorage keeps a page-local value when persistent storage refuses it.
  }
  announce();
  return checked;
}

/** The first-run or Settings choice: the mode's preset, keeping every open already held. */
export function chooseLearningMode(store: PreferenceStore, language: string, mode: LearnerMode, alreadyOpen: readonly LakeUnlock[] = []): LearningModeRecord {
  const kept = readLearningMode(store, language)?.opened ?? [];
  return writeLearningMode(store, language, learningModePreset(mode, [...kept, ...alreadyOpen]));
}

/**
 * Settings' choice: pressing the mode already chosen changes nothing (no
 * access read, no write, no announcement), so a repeat press never resets
 * Self-directed's controls. Another mode is chosen as above, keeping what
 * `openNow` reports open; `openNow` is read only then.
 */
export async function switchLearningMode(store: PreferenceStore, language: string, mode: LearnerMode, openNow: () => Promise<readonly LakeUnlock[]>): Promise<LearningModeRecord> {
  const current = readLearningMode(store, language);
  if (current?.mode === mode) return current;
  return chooseLearningMode(store, language, mode, await openNow());
}

/** One Self-directed control; the mode and the opens are kept. */
export function updateLearningMode(store: PreferenceStore, language: string, control: SelfDirectedControl, value: boolean): LearningModeRecord | null {
  const current = readLearningMode(store, language);
  if (!current) return null;
  return writeLearningMode(store, language, { ...current, [control]: value });
}

/**
 * "Open it now": adds one unlock to `opened`; writes nothing else. Only a
 * learner with a mode has the action, so with no record nothing is written.
 */
export function openLearningModeUnlock(store: PreferenceStore, language: string, unlock: LakeUnlock): LearningModeRecord | null {
  const current = readLearningMode(store, language);
  if (!current) return null;
  return writeLearningMode(store, language, { ...current, opened: uniqueOpens([...current.opened, unlock]) });
}

/** The values the app acts on: Guided always has its fixed values, whatever is stored. */
export function effectiveLearningMode(record: LearningModeRecord): LearningModeRecord {
  return record.mode === "guided" ? { ...record, ...GUIDED_CONTROLS } : record;
}

export function getStoredLearningMode(language: string): LearningModeRecord | null {
  if (typeof window === "undefined") return null;
  const record = readLearningMode(localStore(), language);
  return record ? effectiveLearningMode(record) : null;
}

export function chooseStoredLearningMode(language: string, mode: LearnerMode, alreadyOpen: readonly LakeUnlock[] = []): LearningModeRecord {
  return effectiveLearningMode(chooseLearningMode(localStore(), language, mode, alreadyOpen));
}

export async function switchStoredLearningMode(language: string, mode: LearnerMode, openNow: () => Promise<readonly LakeUnlock[]>): Promise<LearningModeRecord> {
  return effectiveLearningMode(await switchLearningMode(localStore(), language, mode, openNow));
}

export function updateStoredLearningMode(language: string, control: SelfDirectedControl, value: boolean): LearningModeRecord | null {
  const next = updateLearningMode(localStore(), language, control, value);
  return next ? effectiveLearningMode(next) : null;
}

export function openStoredLearningModeUnlock(language: string, unlock: LakeUnlock): LearningModeRecord | null {
  const next = openLearningModeUnlock(localStore(), language, unlock);
  return next ? effectiveLearningMode(next) : null;
}
