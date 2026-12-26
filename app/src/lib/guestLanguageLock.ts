import { getStoredLanguage, PRODUCT_LANGUAGES, setStoredLanguage, type LanguageCode } from "./content";
import { loadEventLog } from "./events";
import { isAnonymousGuest } from "./guestAccess";
import {
  G1_GRANDFATHER_BEFORE,
  guestLanguagesUsed,
  guestLockedLanguages,
  guestPickedLanguage,
  type GuestHistory,
} from "./guestPickRecord";
import { getActiveAccountId } from "./localNamespace";

export interface GuestLockDeps {
  isGuest(): boolean;
  loadPick(): LanguageCode | null;
  loadHistory(): Promise<GuestHistory>;
  cutoff: string;
  commit(code: LanguageCode): void | Promise<void>;
  current(): LanguageCode;
  namespace(): string;
}

export function guestLockDeps(overrides?: Partial<GuestLockDeps>): GuestLockDeps {
  return {
    isGuest: isAnonymousGuest,
    loadPick: guestPickedLanguage,
    loadHistory: loadEventLog,
    cutoff: G1_GRANDFATHER_BEFORE,
    commit: setStoredLanguage,
    current: getStoredLanguage,
    namespace: getActiveAccountId,
    ...overrides,
  };
}

export type LanguageSwitchCheck =
  | { allowed: true }
  | { allowed: false; reason: "guest-language-locked"; locked: LanguageCode[] };

export type LanguageSwitchResult = LanguageSwitchCheck | { allowed: false; reason: "namespace-changed" };

type GuestLockOptions = { ownWrite?: LanguageCode | null };

async function readGuestState(deps: GuestLockDeps, options: GuestLockOptions = {}) {
  if (!deps.isGuest()) return null;

  let history: GuestHistory;
  try {
    history = await deps.loadHistory();
  } catch {
    history = { reviews: [], attempts: [], grammarAttempts: [] };
  }

  const used = guestLanguagesUsed(history, deps.cutoff);
  let pick = deps.loadPick();
  if (pick === options.ownWrite) pick = null;
  return { pick, used, lock: guestLockedLanguages(pick, used) };
}

export async function readGuestLock(
  deps = guestLockDeps(),
  options: GuestLockOptions = {},
): Promise<LanguageCode[] | null> {
  return (await readGuestState(deps, options))?.lock ?? null;
}

export async function checkLanguageSwitch(
  target: LanguageCode,
  deps = guestLockDeps(),
  options: GuestLockOptions = {},
): Promise<LanguageSwitchCheck> {
  const locked = await readGuestLock(deps, options);
  if (locked === null || locked.length === 0 || locked.includes(target)) return { allowed: true };
  return { allowed: false, reason: "guest-language-locked", locked };
}

export async function switchLanguageIfAllowed(
  target: LanguageCode,
  apply: (code: LanguageCode) => void,
  deps = guestLockDeps(),
  options: GuestLockOptions = {},
): Promise<LanguageSwitchResult> {
  const owner = deps.namespace();
  const check = await checkLanguageSwitch(target, deps, options);
  if (deps.namespace() !== owner) return { allowed: false, reason: "namespace-changed" };

  if (check.allowed) {
    await deps.commit(target);
    if (deps.namespace() !== owner) return { allowed: false, reason: "namespace-changed" };
    apply(target);
  }
  return check;
}

export type StudyEntryResult =
  | { allowed: true; namespace: string; language: LanguageCode }
  | { allowed: false; reason: "guest-language-locked"; namespace: string; language: LanguageCode; locked: LanguageCode[] }
  | { allowed: false; reason: "namespace-changed" };

export async function enterStudyLanguage(
  requested: LanguageCode | null,
  deps = guestLockDeps(),
): Promise<StudyEntryResult> {
  if (!deps.isGuest()) {
    return { allowed: true, namespace: deps.namespace(), language: requested ?? deps.current() };
  }

  const owner = deps.namespace();
  const s = await readGuestState(deps);
  if (s === null || !deps.isGuest() || deps.namespace() !== owner) return { allowed: false, reason: "namespace-changed" };

  if (requested !== null && s.lock.length > 0 && !s.lock.includes(requested)) {
    return {
      allowed: false,
      reason: "guest-language-locked",
      namespace: owner,
      language: requested,
      locked: s.lock,
    };
  }

  const latest = s.used.latest;
  const language = requested ?? s.pick ?? (
    latest !== null && s.lock.includes(latest) ? latest : s.lock[0] ?? deps.current()
  );
  if (s.pick === null) await deps.commit(language);
  return { allowed: true, namespace: owner, language };
}

export type WelcomeChoice = { languages: readonly LanguageCode[]; language: LanguageCode; locked: boolean };

export function welcomeChoice(lock: LanguageCode[] | null, stored: LanguageCode): WelcomeChoice {
  const locked = lock !== null && lock.length > 0;
  const languages = locked ? lock : PRODUCT_LANGUAGES;
  return { languages, language: languages.includes(stored) ? stored : languages[0], locked };
}

export function welcomeTapAllowed(
  target: LanguageCode,
  stored: LanguageCode | null,
  ownWrite: LanguageCode | null,
  offered: readonly LanguageCode[],
): boolean {
  return offered.includes(target) && (stored === null || stored === ownWrite || stored === target);
}

export async function welcomeLanguageTap(
  target: LanguageCode,
  welcome: WelcomeChoice,
  ownWrite: LanguageCode | null,
  deps = guestLockDeps(),
): Promise<{ chosen: true; ownWrite: LanguageCode | null } | { chosen: false }> {
  const owner = deps.namespace();
  if (!deps.isGuest()) {
    await deps.commit(target);
    return { chosen: true, ownWrite };
  }

  if (welcome.locked) {
    if (!welcome.languages.includes(target)) return { chosen: false };
    const check = await checkLanguageSwitch(target, deps);
    if (deps.namespace() !== owner) return { chosen: false };
    if (!check.allowed) return { chosen: false };
    await deps.commit(target);
    return { chosen: true, ownWrite: null };
  }

  if (!welcomeTapAllowed(target, deps.loadPick(), ownWrite, welcome.languages)) return { chosen: false };
  await deps.commit(target);
  return { chosen: true, ownWrite: target };
}

export function guestOfflineAllows(lang: string, part: string, deps = guestLockDeps()): boolean {
  return !deps.isGuest() || (part !== "search" && lang === deps.current());
}

export function guestOfflineScope(deps = guestLockDeps()): { languages: readonly LanguageCode[] } | null {
  return deps.isGuest() ? { languages: [deps.current()] } : null;
}

export async function guestDownloadLanguages(deps = guestLockDeps()): Promise<LanguageCode[] | null> {
  const locked = await readGuestLock(deps);
  if (locked === null) return null;
  return locked.length > 0 ? locked : [deps.current()];
}

export async function guestPackEntitlement(
  deps = guestLockDeps(),
): Promise<{ kind: "account" } | { kind: "guest"; languages: LanguageCode[] }> {
  const languages = await guestDownloadLanguages(deps);
  return languages === null ? { kind: "account" } : { kind: "guest", languages };
}
