import { Capacitor } from "@capacitor/core";
import type { SettingChangedEvent } from "./events";
import type { LakeUnlock } from "./lakeSchedule";
import { accountOwnedStorageKey, ANONYMOUS_ACCOUNT_ID, accountChanges, getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { localStore } from "./safeStorage";

export type SyncedSetting =
  | { key: "language"; value: string }
  | { key: "learn_at_once"; value: number }
  | { key: "forgiving_case"; value: boolean }
  | { key: "exercise_types"; value: string }
  | { key: "sentence_practice"; value: "typed" | "multiple_choice" };

export type ModeSetting = { key: `learning_mode:${string}`; value: "guided" | "self_directed" };

const EXERCISE_TYPE_VALUES = [
  "flip", "mc", "typed", "flip,mc", "flip,typed", "mc,typed", "flip,mc,typed",
] as const;

export function isSyncedSetting(value: unknown): value is SyncedSetting {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const setting = value as Record<string, unknown>;
  if (Object.keys(setting).some((key) => key !== "key" && key !== "value")) return false;
  switch (setting.key) {
    case "language":
      return typeof setting.value === "string" && setting.value.length <= 32
        && /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(setting.value);
    case "learn_at_once":
      return typeof setting.value === "number" && Number.isInteger(setting.value)
        && setting.value >= 1 && setting.value <= 100;
    case "forgiving_case":
      return typeof setting.value === "boolean";
    case "exercise_types":
      return typeof setting.value === "string"
        && (EXERCISE_TYPE_VALUES as readonly string[]).includes(setting.value);
    case "sentence_practice":
      return setting.value === "typed" || setting.value === "multiple_choice";
    default:
      return false;
  }
}

export function isModeSetting(value: unknown): value is ModeSetting {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const setting = value as Record<string, unknown>;
  if (Object.keys(setting).some((key) => key !== "key" && key !== "value")) return false;
  return typeof setting.key === "string"
    && setting.key.length <= 46
    && /^learning_mode:[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(setting.key)
    && (setting.value === "guided" || setting.value === "self_directed");
}

export function usesAccountSettings(): boolean {
  return PRODUCT.id === "omalang" && getActiveAccountId() !== ANONYMOUS_ACCOUNT_ID;
}

const accountWork = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
type SettingKey = SyncedSetting["key"];
type PracticeKey = "exercise_types" | "sentence_practice";
type PracticeSetting =
  | { key: "exercise_types"; value: string }
  | { key: "sentence_practice"; value: "typed" | "multiple_choice" };
export const SETTING_STORAGE_KEYS = {
  language: "language-app-language",
  learn_at_once: "language-app-learn-count",
  forgiving_case: "language-app-forgiving-case",
  exercise_types: "language-app-review-exercise-types",
  sentence_practice: "language-app-cloze-answer-mode",
} as const;
const settingKeys = Object.keys(SETTING_STORAGE_KEYS) as SettingKey[];
type SettingOrigin = "guest" | "account";
const ORIGIN_KEY_PREFIX = "polku-setting-origin-v1:";
const OLD_CHOICE_TIME = "2026-07-07T18:10:25.001Z";
const PRACTICE_KEYS: readonly PracticeKey[] = ["exercise_types", "sentence_practice"];

function settingOriginKey(key: PracticeKey): string {
  return `${ORIGIN_KEY_PREFIX}${key}`;
}

function readSettingOrigin(key: PracticeKey): SettingOrigin | null {
  try {
    const value = localStore().getItem(settingOriginKey(key));
    return value === "guest" || value === "account" ? value : null;
  } catch {
    return null;
  }
}

function setSettingOrigin(key: PracticeKey, origin: SettingOrigin): void {
  try {
    localStore().setItem(settingOriginKey(key), origin);
  } catch {
    // A mark never breaks a choice.
  }
}

function sameOwner(owner: string, change: number): boolean {
  return getActiveAccountId() === owner && accountChanges() === change;
}

function pushForOwner(owner: string): void {
  void import("./sync").then(({ push }) => {
    if (getActiveAccountId() === owner) return push();
  }).catch(() => undefined);
}
type SettingHint = { account: string; key: SettingKey; ts: string };
type SettingsTab = ReturnType<typeof openSettingsTab>;
let settingsTab: SettingsTab | undefined;

export function readTabSetting(key: SettingKey, fallback: () => string | null): string | null {
  return settingsTab?.owner === getActiveAccountId() ? (settingsTab.values.get(key) ?? null) : fallback();
}

export function recordTabSetting(key: SettingKey, value: string): void {
  if (settingsTab?.owner === getActiveAccountId()) settingsTab.values.set(key, value);
}

export function hintAccountCourse(): void {
  if (settingsTab?.owner === getActiveAccountId()) {
    settingsTab.send({ account: settingsTab.owner, key: "language", ts: "" });
  }
}

export function connectSettingsTab() {
  const owner = getActiveAccountId();
  if (settingsTab?.owner === owner) return settingsTab;
  settingsTab?.close();
  settingsTab = usesAccountSettings() && typeof window !== "undefined"
    && /^https?:$/.test(window.location?.protocol) && window.location.hostname !== "polku.localhost"
    && !Capacitor.isNativePlatform() ? openSettingsTab(owner) : undefined;
  return settingsTab;
}

function openSettingsTab(owner: string) {
  const name = accountOwnedStorageKey("polku-settings-updated", owner);
  const channel = typeof window.BroadcastChannel === "function" ? new window.BroadcastChannel(name) : undefined;
  const reconcile = (key?: SettingKey) => {
    void serialize(owner, () => applySyncedSettings(owner, tab, key)).catch(() => undefined);
  };
  const onForeground = (event: Event) => {
    if (event.type === "focus" || document.visibilityState === "visible") reconcile();
  };
  const receive = (hint: SettingHint | null) => {
    if (getActiveAccountId() !== owner || hint?.account !== owner || !settingKeys.includes(hint.key)) return;
    reconcile(hint.key);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== name || !event.newValue) return;
    try { receive(JSON.parse(event.newValue)); } catch { /* Invalid storage hint. */ }
  };
  const tab = {
    owner,
    applied: new Map<SettingKey, SettingChangedEvent>(),
    values: new Map(settingKeys.map((key) => {
      const storageKey = SETTING_STORAGE_KEYS[key];
      return [key, localStore().getItem(accountOwnedStorageKey(storageKey, owner))
        ?? (key === "language" ? null : localStore().getItem(storageKey))] as const;
    })),
    send(hint: SettingHint) {
      if (channel) channel.postMessage(hint);
      else try {
        window.localStorage.setItem(name, JSON.stringify(hint));
        window.localStorage.removeItem(name);
      } catch { /* The committed event remains in IndexedDB. */ }
    },
    close() {
      if (channel) channel.close();
      else window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onForeground);
      globalThis.document?.removeEventListener("visibilitychange", onForeground);
    },
  };
  if (channel) channel.onmessage = ({ data }) => receive(data);
  else window.addEventListener("storage", onStorage);
  window.addEventListener("focus", onForeground);
  globalThis.document?.addEventListener("visibilitychange", onForeground);
  reconcile();
  return tab;
}

export function subscribeAccountPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publishPreferences(): void {
  for (const listener of listeners) listener();
}

function serialize(owner: string, operation: () => Promise<void>): Promise<void> {
  const running = (accountWork.get(owner) ?? Promise.resolve()).then(operation);
  const settled = running.catch(() => undefined);
  accountWork.set(owner, settled);
  void settled.then(() => {
    if (accountWork.get(owner) === settled) accountWork.delete(owner);
  });
  return running;
}

export function commitSyncedSetting(
  payload: SyncedSetting,
  unchanged: () => boolean,
  apply: () => void,
): Promise<void> {
  const owner = getActiveAccountId();
  const change = accountChanges();
  return serialize(owner, async () => {
    if (getActiveAccountId() !== owner) throw new Error("Setting owner changed");
    const course = payload.key === "language" ? await import("./accountCourse") : null;
    const unresolved = course ? !course.accountCourseKnown() : false;
    if (getActiveAccountId() !== owner) throw new Error("Setting owner changed");
    const tab = connectSettingsTab();
    if (!tab && !unresolved && unchanged()) return;
    const { appendSettingChange } = await import("./events");
    const event = await appendSettingChange(owner, payload, tab && !unresolved ? unchanged : undefined);
    if (getActiveAccountId() !== owner) throw new Error("Setting owner changed");
    if (tab) await applySyncedSettings(owner, tab, payload.key, event && { event, apply });
    else {
      apply();
      publishPreferences();
    }
    if (getActiveAccountId() !== owner) throw new Error("Setting owner changed");
    if (payload.key === "language" && course) course.confirmAccountCourse(change);
    if (!event) return;
    // A settings edit also syncs on clients whose study flow never calls push.
    pushForOwner(owner);
  });
}

/**
 * A typing / multiple choice choice has already been written locally. This
 * marks where it came from and, for an account, sends it as a setting event.
 * It never throws and returns nothing.
 */
export function sendPracticeChoice(setting: PracticeSetting): void {
  try {
    if (PRODUCT.id !== "omalang") return;
    if (!usesAccountSettings()) {
      setSettingOrigin(setting.key, "guest");
      return;
    }
    void commitSyncedSetting(setting, () => false, () => setSettingOrigin(setting.key, "account"))
      .catch(() => undefined);
  } catch {
    // The local choice stands even when sending cannot start.
  }
}

function isPracticeDefault(key: PracticeKey, value: string): boolean {
  if (key === "exercise_types") return value === "flip,mc,typed" || value === "mc,typed";
  return value === "typed";
}

async function replayPracticeChoices(owner: string, change: number): Promise<void> {
  try {
    if (!sameOwner(owner, change)) return;
    const events = await import("./events");
    if (!sameOwner(owner, change)) return;
    const present = new Set<string>();
    await events.readSettingWinners(owner, PRACTICE_KEYS, (winners) => {
      for (const event of winners) {
        if (isSyncedSetting(event.payload)) present.add(event.payload.key);
      }
    });
    if (!sameOwner(owner, change)) return;
    const [exerciseTypes, studyPreferences] = await Promise.all([
      import("./exerciseTypes"),
      import("./studyPreferences"),
    ]);
    if (!sameOwner(owner, change)) return;
    let appended = false;
    for (const key of PRACTICE_KEYS) {
      if (present.has(key)) continue;
      try {
        const origin = readSettingOrigin(key);
        if (origin === "account") continue;
        const value = key === "exercise_types"
          ? exerciseTypes.serializeExerciseTypes(exerciseTypes.getStoredExerciseTypes())
          : studyPreferences.getStoredClozeAnswerMode();
        if (origin !== "guest" && isPracticeDefault(key, value)) continue;
        if (!sameOwner(owner, change)) return;
        const setting: PracticeSetting = key === "exercise_types"
          ? { key: "exercise_types", value }
          : { key: "sentence_practice", value: value as "typed" | "multiple_choice" };
        const event = await events.appendSettingChange(owner, setting, undefined, { exactly: OLD_CHOICE_TIME });
        if (!sameOwner(owner, change)) return;
        if (!event) continue;
        setSettingOrigin(key, "account");
        appended = true;
      } catch {
        // The mark stays; the next fetch tries again.
      }
    }
    if (appended && sameOwner(owner, change)) pushForOwner(owner);
  } catch {
    // These choices never stop the sync.
  }
}

async function settleMode(owner: string, change: number, language: string, opens?: readonly LakeUnlock[]): Promise<void> {
  if (!sameOwner(owner, change)) return;
  const [scheduler, learningChoices, events] = await Promise.all([
    import("./schedulerCache"),
    import("./learningChoices"),
    import("./events"),
  ]);
  if (!sameOwner(owner, change)) return;
  const epoch = await scheduler.progressEpoch(language);
  if (!sameOwner(owner, change)) return;
  const winner = await events.readModeWinner(owner, language, epoch);
  if (!sameOwner(owner, change)) return;
  const record = learningChoices.getPersistedLearningMode(language);
  if (record === undefined) return;
  const winnerSetting = winner && isModeSetting(winner.payload) ? winner : undefined;
  const winnerMode = winnerSetting && isModeSetting(winnerSetting.payload) ? winnerSetting.payload.value : undefined;
  const recordMode = record?.mode ?? null;
  const epochMs = Date.parse(epoch);
  if (winnerMode === undefined) {
    if (recordMode === null) return;
    const exact = new Date(epochMs + (recordMode === "guided" ? 1 : 2)).toISOString();
    const payload: ModeSetting = { key: `learning_mode:${language}`, value: recordMode };
    const event = await events.appendSettingChange(owner, payload, undefined, { exactly: exact });
    if (!sameOwner(owner, change)) return;
    if (event) pushForOwner(owner);
    return;
  }
  if (winnerMode === "guided" && recordMode === "self_directed"
    && Date.parse(winnerSetting!.ts) === epochMs + 1) {
    const payload: ModeSetting = { key: `learning_mode:${language}`, value: "self_directed" };
    const event = await events.appendSettingChange(
      owner, payload, undefined, { exactly: new Date(epochMs + 2).toISOString() },
    );
    if (!sameOwner(owner, change)) return;
    if (event) pushForOwner(owner);
    return;
  }
  if (winnerMode === recordMode) return;
  if (opens === undefined) {
    void openForMode(owner, change, language);
    return;
  }
  learningChoices.applyAccountLearningMode(language, winnerMode, opens);
  publishPreferences();
}

function openForMode(owner: string, change: number, language: string): void {
  void (async () => {
    try {
      if (!sameOwner(owner, change)) return;
      const { lakeOpenNow } = await import("./lakeAccess");
      if (!sameOwner(owner, change)) return;
      const answer = await lakeOpenNow(language as Parameters<typeof lakeOpenNow>[0]);
      if (!sameOwner(owner, change)) return;
      void serialize(owner, () => settleMode(owner, change, language, answer)).catch(() => undefined);
    } catch {
      // Nothing open was read: write nothing; the next fetch tries again.
    }
  })();
}

export function commitModeChoice(language: string, mode: ModeSetting["value"], chosen: boolean): Promise<void> {
  if (!usesAccountSettings()) return Promise.resolve();
  const owner = getActiveAccountId();
  const change = accountChanges();
  return serialize(owner, async () => {
    if (!sameOwner(owner, change)) throw new Error("Setting owner changed");
    const [{ progressEpoch }, { readModeWinner, appendSettingChange }] = await Promise.all([
      import("./schedulerCache"),
      import("./events"),
    ]);
    if (!sameOwner(owner, change)) throw new Error("Setting owner changed");
    const epoch = await progressEpoch(language);
    if (!sameOwner(owner, change)) throw new Error("Setting owner changed");
    const winner = await readModeWinner(owner, language, epoch);
    if (!sameOwner(owner, change)) throw new Error("Setting owner changed");
    const winnerMode = winner && isModeSetting(winner.payload) ? winner.payload.value : undefined;
    if (chosen && winnerMode !== mode) {
      const payload: ModeSetting = { key: `learning_mode:${language}`, value: mode };
      const event = await appendSettingChange(owner, payload, undefined, { after: epoch });
      if (!sameOwner(owner, change)) throw new Error("Setting owner changed");
      if (event) pushForOwner(owner);
    }
    try {
      await settleMode(owner, change, language);
    } catch {
      // The choice is stored; a later fetch settles the device.
    }
  });
}

export async function finishSettingWrites(): Promise<void> {
  await accountWork.get(getActiveAccountId());
}

export function replaySyncedSettings(): Promise<void> {
  if (!usesAccountSettings()) return Promise.resolve();
  const owner = getActiveAccountId();
  const change = accountChanges();
  const tab = connectSettingsTab();
  return serialize(owner, async () => {
    await applySyncedSettings(owner, tab, undefined, undefined, true);
    if (!sameOwner(owner, change)) return;
    await replayPracticeChoices(owner, change);
    if (!sameOwner(owner, change)) return;
    const { PRODUCT_LANGUAGES } = await import("./content");
    if (!sameOwner(owner, change)) return;
    for (const language of PRODUCT_LANGUAGES) {
      if (!sameOwner(owner, change)) return;
      try {
        await settleMode(owner, change, language);
      } catch {
        // One language's error does not stop the others or the sync.
      }
    }
  });
}

async function applySyncedSettings(
  owner: string, tab?: SettingsTab, key?: SettingKey,
  commit?: { event: SettingChangedEvent; apply: () => void }, broadcast = false,
): Promise<void> {
  const [{ readSettingWinners, compareEventKey }, content, settings, exerciseTypes, studyPreferences] = await Promise.all([
    import("./events"),
    import("./content"),
    import("./settings"),
    import("./exerciseTypes"),
    import("./studyPreferences"),
  ]);
  if (getActiveAccountId() !== owner) return;
  let changed = false;
  let tabChanged = false;
  await readSettingWinners(owner, key ? [key] : settingKeys, (winners) => {
    if (getActiveAccountId() !== owner || (tab && tab !== settingsTab)) return;
    for (const event of winners) {
      if (!isSyncedSetting(event.payload)) continue;
      const setting = event.payload;
      const previous = tab?.applied.get(setting.key);
      if (!previous || compareEventKey(event, previous) > 0) {
        const cached = tab?.values.get(setting.key);
        if (commit && compareEventKey(event, commit.event) === 0) commit.apply();
        else applySetting(setting);
        tab?.applied.set(setting.key, event);
        if (tab) {
          // Compare against the tab's snapshot from before applying the winner.
          const [before, winner] = setting.key === "language"
            ? [content.linkedLanguageOrDefault(cached ?? ""), content.PRODUCT_LANGUAGES.find((code) => code === setting.value)]
            : setting.key === "learn_at_once"
              ? [
                  content.LEARN_COUNT_OPTIONS.find((size) => size === Number(cached)) ?? content.DEFAULT_LEARN_COUNT,
                  content.LEARN_COUNT_OPTIONS.find((size) => size === setting.value),
                ]
              : setting.key === "forgiving_case"
                ? [cached !== "false", setting.value]
                : [cached, setting.value];
          if (winner !== undefined) {
            tabChanged ||= before !== winner;
            tab.values.set(setting.key, String(winner));
          }
        }
      } else if (!commit) continue;
      if (broadcast || commit) tab?.send({ account: owner, key: setting.key, ts: event.ts });
    }
    if (tab ? tabChanged : changed) publishPreferences();
  });
  const course = await import("./accountCourse");
  if (getActiveAccountId() !== owner || !course.accountCourseWaiting()) return;
  const { admitStoredCourse } = await import("./accountLanguage");
  if (getActiveAccountId() === owner) admitStoredCourse();
  function applySetting(setting: SyncedSetting): void {
    switch (setting.key) {
      case "language": {
        const language = content.PRODUCT_LANGUAGES.find((code) => code === setting.value);
        if (language && (tab || content.storedLanguageFor(owner) !== language)) {
          content.setStoredLanguage(language, false);
          changed = true;
        }
        break;
      }
      case "learn_at_once": {
        const size = content.LEARN_COUNT_OPTIONS.find((option) => option === setting.value);
        if (size !== undefined && (tab || content.getStoredLearnCount() !== size)) {
          content.setStoredLearnCount(size, false);
          changed = true;
        }
        break;
      }
      case "forgiving_case":
        if (tab || settings.getStoredForgivingCase() !== setting.value) {
          settings.setStoredForgivingCase(setting.value, false);
          changed = true;
        }
        break;
      case "exercise_types": {
        const selection = exerciseTypes.parseExerciseTypes(setting.value);
        const raw = localStore().getItem(exerciseTypes.EXERCISE_TYPES_STORAGE_KEY);
        const read = exerciseTypes.serializeExerciseTypes(exerciseTypes.getStoredExerciseTypes());
        if (selection && (raw !== setting.value || read !== setting.value)) {
          exerciseTypes.setStoredExerciseTypes(selection);
          changed = true;
        }
        setSettingOrigin("exercise_types", "account");
        break;
      }
      case "sentence_practice": {
        const raw = localStore().getItem(studyPreferences.CLOZE_ANSWER_MODE_STORAGE_KEY);
        const read = studyPreferences.getStoredClozeAnswerMode();
        if (raw !== setting.value || read !== setting.value) {
          studyPreferences.setStoredClozeAnswerMode(setting.value);
          changed = true;
        }
        setSettingOrigin("sentence_practice", "account");
        break;
      }
    }
  }
}
