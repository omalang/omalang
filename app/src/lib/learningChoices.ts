/**
 * The learner's learning mode, per course language.
 *
 * One JSON record at `polku-learning-mode-v1:<language>`, kept on this device
 * in the existing preference store (safeStorage's localStore), beside the
 * lesson style of guidedStyle.ts and the non-guided value of nonGuidedMode.ts.
 * It is a preference only: the mode alone goes to the account as a
 * `setting_changed` event; the controls and the opens stay on this device, and
 * no other module reads it. It adds no record to the progress log. No record
 * means the learner has not chosen, and every surface keeps its behaviour from
 * before.
 *
 * Guided (the default) has no controls of its own. Self-directed has three:
 * Patterns in lessons, sentence practice on Home, and mixed review. `opened`
 * holds what the learner opened early with "Open it now", and what was already
 * open when the choice was made, so a choice never closes anything.
 */
import { accountChanges, accountOwnedStorageKey, getActiveAccountId } from './localNamespace';
import { isAnonymousGuest } from "./guestAccess";
import type { LakeUnlock } from "./lakeSchedule";
import { modeOpens } from "./modeOpening";
import { forgetLocalPageCopy, hasLocalPageCopyFrom, localStore, readPersistedLocalItem } from "./safeStorage";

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
  /**
   * "Open everything" was chosen: Foundations is open in full too, and stays so in Guided. Absent in records from
   * before it. Stored as EVERYTHING_OPENED among the opens, never as a field.
   */
  readonly everything?: true;
}

/**
 * How `everything` is stored: an entry of `opened` that belongs to no pathway. An app from before it, still open in
 * another tab, writes back the opens and drops every field it doesn't know; it also clears the opens at a reset.
 */
const EVERYTHING_OPENED: LakeUnlock = "pathway:everything-opened";

export type SelfDirectedControl = "patternsInLessons" | "sentencePractice" | "mixedReview";
export const SELF_DIRECTED_CONTROLS: readonly SelfDirectedControl[] = ["patternsInLessons", "sentencePractice", "mixedReview"];

export const LEARNING_MODE_CHANGE_EVENT = "polku-learning-mode-change";

type PreferenceStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function learningModeKey(language: string): string {
  // The record belongs to the account in every build; a guest's key has no suffix.
  return accountOwnedStorageKey(`polku-learning-mode-v1:${language}`);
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
      opened: uniqueOpens(kept.opened).filter((unlock) => unlock !== EVERYTHING_OPENED),
      ...(kept.opened.includes(EVERYTHING_OPENED) && { everything: true as const }),
    };
  } catch {
    return null;
  }
}

function storedText({ everything, ...record }: LearningModeRecord): string {
  return JSON.stringify(everything ? { ...record, opened: uniqueOpens([...record.opened, EVERYTHING_OPENED]) } : record);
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

function writeLearningMode(store: PreferenceStore, language: string, record: LearningModeRecord, reportWriteFailure = false): LearningModeRecord {
  const checked = parseLearningModeRecord(storedText(record));
  if (!checked) throw new Error("Invalid learning mode record");
  try {
    store.setItem(learningModeKey(language), storedText(checked));
  } catch (error) {
    if (reportWriteFailure) throw error;
  }
  announce();
  return checked;
}

function writeModeChoice(store: PreferenceStore, language: string, mode: LearnerMode, alreadyOpen: readonly LakeUnlock[], reportWriteFailure = false): LearningModeRecord {
  const kept = readLearningMode(store, language);
  const next = learningModePreset(mode, [...(kept?.opened ?? []), ...alreadyOpen]);
  return writeLearningMode(store, language, kept?.everything ? { ...next, everything: true } : next, reportWriteFailure);
}

/** The first-run choice: the mode's preset, keeping every open already held. */
export function chooseLearningMode(store: PreferenceStore, language: string, mode: LearnerMode, alreadyOpen: readonly LakeUnlock[] = []): LearningModeRecord {
  return writeModeChoice(store, language, mode, alreadyOpen);
}

/** The account's mode arriving on this device: its preset, keeping every open
 * this device already holds and "Open everything"; a failed write is reported. */
export function applyAccountLearningMode(language: string, mode: LearnerMode, alreadyOpen: readonly LakeUnlock[]): LearningModeRecord {
  return effectiveLearningMode(writeModeChoice(localStore({ requirePersistence: true }), language, mode, alreadyOpen, true));
}

/**
 * A choice on a given store (switchLearningMode): pressing the mode already
 * chosen changes nothing (no access read, no write, no announcement), so a
 * repeat press never resets Self-directed's controls. Another mode is chosen
 * as above, keeping what `openNow` reports open; `openNow` is read only then.
 * Settings uses switchSettingsModeChoice below.
 */
async function switchModeChoice(store: PreferenceStore, language: string, mode: LearnerMode, openNow: () => Promise<readonly LakeUnlock[]>, reportWriteFailure = false): Promise<LearningModeRecord> {
  const current = readLearningMode(store, language);
  if (current?.mode === mode) return current;
  return writeModeChoice(store, language, mode, await openNow(), reportWriteFailure);
}

/**
 * Settings' choice; a failed write is reported. `device` is the
 * record on the device itself (undefined when it cannot be read), `page` what
 * this page reads (its own copy first).
 * - The device record holds the mode: when this page's fallback copy also
 *   holds the mode and started from the same raw device record (no peer
 *   change), the page copy is kept and returned (no access read, no write);
 *   otherwise the page copy is dropped and the device record is returned as
 *   is, so a stale page copy never overwrites the matching choice later.
 * - The device record cannot be read and the page holds the mode: nothing
 *   changes (no write), since a write could reset Self-directed's controls.
 * - The page holds the mode and the device record is absent, invalid or
 *   another mode: the page's record is written as is, controls and opens
 *   kept (no access read, no preset).
 * - Otherwise it is a new choice: the mode's preset, keeping what `openNow`
 *   reports open. If the device record changed while `openNow` was read
 *   (another tab), nothing is written and the choice is rejected, so Settings
 *   shows the device record and a retry starts afresh.
 */
async function switchSettingsModeChoice(store: PreferenceStore, language: string, mode: LearnerMode, openNow: () => Promise<readonly LakeUnlock[]>): Promise<LearningModeRecord> {
  const key = learningModeKey(language);
  const deviceRaw = readPersistedLocalItem(key);
  const device = deviceRaw === undefined ? undefined : parseLearningModeRecord(deviceRaw);
  if (device?.mode === mode) {
    if (hasLocalPageCopyFrom(key, deviceRaw)) {
      const page = readLearningMode(store, language);
      if (page?.mode === mode) return page;
    }
    forgetLocalPageCopy(key);
    return device;
  }
  const page = readLearningMode(store, language);
  if (page?.mode === mode) return device === undefined ? page : writeLearningMode(store, language, page, true);
  const opens = await openNow();
  // Somebody signed out or in while this waited: the choice belongs to neither.
  if (learningModeKey(language) !== key || isAnonymousGuest()) throw new Error("The account changed during the choice");
  if (readPersistedLocalItem(key) !== deviceRaw) throw new Error("The learning mode record changed during the choice");
  return writeModeChoice(store, language, mode, opens, true);
}

export function switchLearningMode(store: PreferenceStore, language: string, mode: LearnerMode, openNow: () => Promise<readonly LakeUnlock[]>): Promise<LearningModeRecord> {
  return switchModeChoice(store, language, mode, openNow);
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

/**
 * The values the app acts on: Guided always has its fixed values, whatever is stored.
 * Without an account there is only Guided: a guest's Self-directed record is read as
 * Guided that keeps open what the record opens by itself. The record isn't touched.
 */
export function effectiveLearningMode(record: LearningModeRecord): LearningModeRecord {
  if (record.mode === "self_directed" && isAnonymousGuest()) return learningModePreset("guided", modeOpens(record));
  if (record.everything && isAnonymousGuest()) return learningModePreset("guided", record.opened);
  return record.mode === "guided" ? { ...record, ...GUIDED_CONTROLS } : record;
}

/** Whether this learner chose "Open everything": a later choice of Guided closes nothing. Pass the values the app acts on: a guest has none. */
export function opensEverything(record: LearningModeRecord | null): boolean {
  return record?.everything === true;
}

export function getStoredLearningMode(language: string): LearningModeRecord | null {
  if (typeof window === "undefined") return null;
  const record = readLearningMode(localStore(), language);
  return record ? effectiveLearningMode(record) : null;
}

export function getPersistedLearningMode(language: string): LearningModeRecord | null | undefined {
  const raw = readPersistedLocalItem(learningModeKey(language));
  if (raw === undefined) return undefined;
  const record = parseLearningModeRecord(raw);
  return record ? effectiveLearningMode(record) : null;
}

export function chooseStoredLearningMode(language: string, mode: LearnerMode, alreadyOpen: readonly LakeUnlock[] = []): LearningModeRecord {
  if (isAnonymousGuest()) {
    // A guest's choice is Guided, and an older Self-directed record is never written over.
    const kept = readLearningMode(localStore(), language);
    if (kept?.mode === "self_directed") return effectiveLearningMode(kept);
    mode = "guided";
  }
  const owner = getActiveAccountId();
  const change = accountChanges();
  const before = getStoredLearningMode(language);
  const record = effectiveLearningMode(chooseLearningMode(localStore(), language, mode, alreadyOpen));
  const chosen = mode === "self_directed" || (before !== null && before.mode !== mode);
  void sendMode(owner, change, language, mode, chosen).catch(() => undefined);
  return record;
}

async function sendMode(owner: string, change: number, language: string, mode: LearnerMode, chosen: boolean): Promise<void> {
  const { commitModeChoice } = await import("./syncSettings");
  if (getActiveAccountId() !== owner || accountChanges() !== change) {
    throw new Error("The account changed during the choice");
  }
  return commitModeChoice(language, mode, chosen);
}

export async function switchStoredLearningMode(language: string, mode: LearnerMode, openNow: () => Promise<readonly LakeUnlock[]>): Promise<LearningModeRecord> {
  if (isAnonymousGuest()) throw new Error("A guest has only Guided");
  const owner = getActiveAccountId();
  const change = accountChanges();
  const store = localStore({ requirePersistence: true });
  const record = effectiveLearningMode(await switchSettingsModeChoice(store, language, mode, openNow));
  await sendMode(owner, change, language, mode, true);
  return getStoredLearningMode(language) ?? record;
}

export function updateStoredLearningMode(language: string, control: SelfDirectedControl, value: boolean): LearningModeRecord | null {
  if (isAnonymousGuest()) return getStoredLearningMode(language);
  const next = updateLearningMode(localStore(), language, control, value);
  return next ? effectiveLearningMode(next) : null;
}

export function updatePersistedLearningMode(language: string, control: SelfDirectedControl, value: boolean): LearningModeRecord | null | undefined {
  const current = getPersistedLearningMode(language);
  if (current === undefined) return undefined;
  if (!current || current.mode !== "self_directed") return current;
  return effectiveLearningMode(writeLearningMode(localStore(), language, { ...current, [control]: value }));
}

export async function openAllLearningModeUnlocks(language: import("./content").LanguageCode, expected: LearningModeRecord) {
  const key=learningModeKey(language);
  const {loadLakeSchedule} = await import("./lakeScheduleLoader");
  const {index,load}=await loadLakeSchedule(language);
  const current=getPersistedLearningMode(language);
  if (learningModeKey(language)!==key || !current || current.mode!=="self_directed" || JSON.stringify(current)!==JSON.stringify(expected) ||
    load.mode!=="lakes" || load.schedule.schema_version!==3 || load.schedule.language!==language ||
    load.schedule.content_version!==index.version || !index.profile_sha256 ||
    load.schedule.profile_sha256!==index.profile_sha256) throw Error("Course or mode changed");
  return confirmedOpen(language,{...current,everything:true},load.schedule.ladder);
}

function confirmedOpen(language:string,current:LearningModeRecord,targets:readonly LakeUnlock[]) {
  const next={...current,opened:uniqueOpens([...current.opened,...targets])};
  writeLearningMode(localStore({requirePersistence:true}),language,next,true);
  const saved=getPersistedLearningMode(language);
  if (!saved || JSON.stringify(saved)!==JSON.stringify(next)) throw Error("Access was not saved");
  return saved;
}

export function openStoredLearningModeUnlock(language: string, unlock: LakeUnlock): LearningModeRecord | null {
  if (process.env.POLKU_ALPHA_REQUIRED === "1") {
    const current=getPersistedLearningMode(language);
    if (current?.mode!=="self_directed") return null;
    return confirmedOpen(language,current,[unlock]);
  }
  const next = openLearningModeUnlock(localStore(), language, unlock);
  return next ? effectiveLearningMode(next) : null;
}

export function clearStoredLearningModeOpens(language: string): void {
  try {
    const store = localStore();
    const current = readLearningMode(store, language);
    if (current?.opened.length || current?.everything) writeLearningMode(store, language, { ...current, opened: [], everything: undefined });
  } catch {
    // Device preferences may be unavailable.
  }
}

/** Reset all progress: forget this language's mode choice. No record is the default ("not chosen"). Announces only when a record was removed. */
export function clearStoredLearningMode(language: string): void {
  try {
    const store = localStore();
    if (store.getItem(learningModeKey(language)) === null) return;
    store.removeItem(learningModeKey(language));
    announce();
  } catch {
    // Device preferences may be unavailable.
  }
}
