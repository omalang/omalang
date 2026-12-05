import { adoptGuestLanguageIfAbsent } from './accountLanguage';
import { clearClozeContentCaches } from './clozeContent';
import { SUPPORTED_LANGUAGES, clearContentCaches } from './content';
import { clearCourseStateCache } from './courseState';
import {
  anonymousEventCount,
  closeEventStore,
  deleteAccountEventStore,
  deleteAnonymousEventStore,
  moveAnonymousEventsToAccount,
} from './events';
import { GRAMMAR_LESSON_CHECKPOINT_PREFIX } from './grammarLessonProgress';
import { materializeGuestPick } from './guestPickRecord';
import { clearLegacyLessonCache } from './lakeGating';
import {
  ANONYMOUS_ACCOUNT_ID,
  anonymousClaimDismissedStorageKey,
  anonymousClaimedStorageKey,
  accountOwnedStorageKey,
  accountOwnedStorageSuffix,
  getActiveAccountId,
  setActiveAccountId,
  type LocalAccountId,
} from './localNamespace';
import { PRODUCT } from './product';
import { closeAndDeleteReaderDatabase, readerDbName } from './reader/db';
import { invalidate, REPLAYED_EPOCH_STORAGE_KEY } from './scheduler';
import { quiesceSyncForAccountChange } from './sync';

export const ANONYMOUS_CLAIM_PROMPT =
  'Adopt this device\u0027s existing progress into your account?';

export const ANONYMOUS_CONTINUITY_STORAGE_KEYS = [
  'language-app-language',
  'beginner-path-state',
  'language-app-desired-retention',
  'language-app-already-known-scheduling',
  'polku.reader.settings',
] as const;

export const GUEST_RESET_CONFIRMATION =
  'Delete guest learning history and locally imported reader texts, marks, and bookmarks from this device. Local reader data is shared on this browser, including data used while signed in. Synced account progress will not be deleted.';

export const GUEST_RESET_STALE_ERROR =
  'This reset is no longer valid because the signed-in account changed. Guest data was not deleted.';

const EXTRA_ANONYMOUS_RESET_KEYS = [
  'language-app-device-id',
  'polku-sync-etag',
  'polku-quarantine-release',
  'polku.reader.position',
] as const;

/**
 * What this device derived from the guest's lake history: the progress epoch
 * it last replayed (scheduler), and per language the features it last found
 * open (lakeAccess) and the Home rows opened after a lake (homeLakes). They
 * go with that history, so a later guest on this device inherits none of it.
 */
function anonymousLakeKeys(): string[] {
  return [
    REPLAYED_EPOCH_STORAGE_KEY,
    ...SUPPORTED_LANGUAGES.flatMap((language) => [
      'polku-lake-features:' + language,
      'polku-home-unlock-seen:' + language,
    ]),
  ];
}

type ClaimPrompt = (message: string) => boolean | Promise<boolean>;

export interface AccountLocalStateTransitionOptions {
  offerAnonymousClaim?: boolean;
  prompt?: ClaimPrompt;
}

let transitionQueue: Promise<void> = Promise.resolve();
let claimQueue: Promise<void> = Promise.resolve();

function localStorageOrNull(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function ykiAccountMode(): boolean {
  return (
    PRODUCT.id === 'ykipolku' &&
    Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    )
  );
}

function readMarker(storage: Storage | null, key: string): boolean {
  try {
    return storage?.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeMarker(storage: Storage | null, key: string): void {
  try {
    storage?.setItem(key, '1');
  } catch {
  }
}

function defaultPrompt(message: string): boolean {
  return typeof window !== 'undefined' && typeof window.confirm === 'function'
    ? window.confirm(message)
    : false;
}

async function withAnonymousClaimLock<T>(task: () => Promise<T>): Promise<T> {
  const lockManager = typeof navigator === 'undefined'
    ? undefined
    : (navigator as Navigator & {
        locks?: { request<T>(name: string, callback: () => Promise<T>): Promise<T> };
      }).locks;
  if (lockManager) {
    return lockManager.request(anonymousClaimedStorageKey(), task);
  }
  const next = claimQueue.then(task);
  claimQueue = next.then(() => undefined, () => undefined);
  return next;
}

function adoptAnonymousContinuitySettings(accountId: string): void {
  const storage = localStorageOrNull();
  if (!storage) return;
  for (const baseKey of ANONYMOUS_CONTINUITY_STORAGE_KEYS) {
    const sourceKey = accountOwnedStorageKey(baseKey, ANONYMOUS_ACCOUNT_ID);
    const targetKey = accountOwnedStorageKey(baseKey, accountId);
    let sourceValue: string | null;
    let targetValue: string | null;
    try {
      sourceValue = storage.getItem(sourceKey);
      targetValue = storage.getItem(targetKey);
    } catch {
      throw new Error('Could not read guest course settings for adoption.');
    }
    if (sourceValue === null || targetValue !== null) continue;
    try {
      storage.setItem(targetKey, sourceValue);
      if (storage.getItem(targetKey) !== sourceValue) {
        throw new Error('Course setting was not stored.');
      }
    } catch {
      throw new Error('Could not save adopted course settings. Guest values were left in place.');
    }
  }
}

/**
 * After a claim the guest history belongs to the account, and the guest's
 * store is empty, usually still in the same reset epoch: what the device
 * derived from that history would otherwise still count for the next guest.
 * Best effort, since the events have already moved.
 */
function removeAnonymousLakeKeys(storage: Storage | null): void {
  for (const key of anonymousLakeKeys()) {
    try {
      storage?.removeItem(key);
    } catch {
      // The claim has succeeded; a storage failure here can't undo it.
    }
  }
}

async function offerAnonymousClaim(accountId: string, prompt: ClaimPrompt): Promise<void> {
  await withAnonymousClaimLock(async () => {
    const storage = localStorageOrNull();
    const claimed = readMarker(storage, anonymousClaimedStorageKey());
    if (
      (!ykiAccountMode() && claimed) ||
      readMarker(storage, anonymousClaimDismissedStorageKey(accountId)) ||
      (await anonymousEventCount()) === 0
    ) {
      return;
    }
    if (await prompt(ANONYMOUS_CLAIM_PROMPT)) {
      if (ykiAccountMode()) await materializeGuestPick();
      adoptAnonymousContinuitySettings(accountId);
      await moveAnonymousEventsToAccount(accountId);
      writeMarker(storage, anonymousClaimedStorageKey());
      removeAnonymousLakeKeys(storage);
    } else {
      writeMarker(storage, anonymousClaimDismissedStorageKey(accountId));
    }
  });
}

async function runTransition(
  accountId: LocalAccountId,
  options: AccountLocalStateTransitionOptions
): Promise<void> {
  const nextAccountId = accountId || ANONYMOUS_ACCOUNT_ID;
  const changed = getActiveAccountId() !== nextAccountId;
  await quiesceSyncForAccountChange();
  await closeEventStore();
  invalidate();
  clearCourseStateCache();
  clearLegacyLessonCache();
  clearContentCaches();
  clearClozeContentCaches();
  if (
    changed &&
    nextAccountId !== ANONYMOUS_ACCOUNT_ID &&
    options.offerAnonymousClaim !== false
  ) {
    await offerAnonymousClaim(nextAccountId, options.prompt ?? defaultPrompt);
  }
  // A-02: the guest's course language goes with the sign-in, whatever the
  // event count or the claim answer, unless this account has one here.
  if (changed && nextAccountId !== ANONYMOUS_ACCOUNT_ID) {
    adoptGuestLanguageIfAbsent(nextAccountId);
  }
  setActiveAccountId(nextAccountId);
  invalidate();
}

export function transitionAccountLocalState(
  accountId: LocalAccountId,
  options: AccountLocalStateTransitionOptions = {}
): Promise<void> {
  const next = transitionQueue.then(() => runTransition(accountId, options));
  transitionQueue = next.catch(() => undefined);
  return next;
}

function clearAccountStorageKeys(accountId: Exclude<LocalAccountId, 'anonymous'>): void {
  const storage = localStorageOrNull();
  if (!storage) return;
  const suffix = accountOwnedStorageSuffix(accountId);
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.endsWith(suffix)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

/**
 * Like clearAccountStorageKeys, but for an account the server has deleted.
 * Unavailable storage is an error, and so are a failing read or removal and
 * any key left behind. The caller can then report the failure and retry
 * (R15) instead of "succeeding" with the account's keys still present.
 */
function clearAccountStorageKeysStrict(
  accountId: Exclude<LocalAccountId, 'anonymous'>
): void {
  const storage = localStorageOrNull();
  if (!storage) throw new Error('account storage unavailable');
  const suffix = accountOwnedStorageSuffix(accountId);
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.endsWith(suffix)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
  for (let index = 0; index < storage.length; index += 1) {
    if (storage.key(index)?.endsWith(suffix)) {
      throw new Error('account storage keys remain');
    }
  }
}

async function runAccountDeletionCleanup(
  accountId: Exclude<LocalAccountId, 'anonymous'>,
  clearKeys: (
    accountId: Exclude<LocalAccountId, 'anonymous'>
  ) => void = clearAccountStorageKeys
): Promise<void> {
  if (getActiveAccountId() !== accountId) {
    throw new Error('cannot clear a local account namespace that is not active');
  }
  await quiesceSyncForAccountChange();
  await closeEventStore();
  await deleteAccountEventStore(accountId);
  clearKeys(accountId);
  invalidate();
  clearCourseStateCache();
  clearLegacyLessonCache();
  clearContentCaches();
  clearClozeContentCaches();
  setActiveAccountId(ANONYMOUS_ACCOUNT_ID);
  invalidate();
}

export function clearAccountLocalState(
  accountId: Exclude<LocalAccountId, 'anonymous'>
): Promise<void> {
  const next = transitionQueue.then(() => runAccountDeletionCleanup(accountId));
  transitionQueue = next.catch(() => undefined);
  return next;
}

/**
 * Clear what this device keeps for an account the server has deleted, while
 * that account, the guest or another account is active. Only the deleted
 * account's event database and its own storage keys go. The deletion journal,
 * the deletion proof, guest keys, other accounts' keys and the shared reader
 * database stay.
 */
async function runDeletedAccountCleanup(
  accountId: Exclude<LocalAccountId, 'anonymous'>
): Promise<void> {
  if (getActiveAccountId() === accountId) {
    return runAccountDeletionCleanup(accountId, clearAccountStorageKeysStrict);
  }
  // The active namespace stays open. deleteAccountEventStore closes the
  // module's store only when it is this account's, so another account's
  // store is never closed here.
  await deleteAccountEventStore(accountId);
  clearAccountStorageKeysStrict(accountId);
}

export function clearDeletedAccountLocalData(
  accountId: Exclude<LocalAccountId, 'anonymous'>
): Promise<void> {
  const next = transitionQueue.then(() => runDeletedAccountCleanup(accountId));
  transitionQueue = next.catch(() => undefined);
  return next;
}

function assertGuestResetOwnership(): void {
  if (!ykiAccountMode() || getActiveAccountId() !== ANONYMOUS_ACCOUNT_ID) {
    throw new Error(GUEST_RESET_STALE_ERROR);
  }
}

function shouldRemoveAnonymousGuestKey(key: string): boolean {
  if ((ANONYMOUS_CONTINUITY_STORAGE_KEYS as readonly string[]).includes(key)) {
    return true;
  }
  if ((EXTRA_ANONYMOUS_RESET_KEYS as readonly string[]).includes(key)) {
    return true;
  }
  if (key.startsWith('polku.reader.') && !key.includes(':')) {
    return true;
  }
  if (anonymousLakeKeys().includes(key)) return true;
  for (const language of SUPPORTED_LANGUAGES) {
    if (
      key === 'polku-daily-lesson-selection:' + language ||
      key === 'polku-daily-lesson-recompute:' + language ||
      key === 'polku-pathway-navigation:v1:' + PRODUCT.id + ':' + language
    ) {
      return true;
    }
    // FIX-GRAMMAR-LOSS B4: a guest's grammar lesson position (<prefix>:<lang>:<lessonId>).
    // An account's key carries its ':<product>:<account>' suffix and stays.
    const lessonPosition = GRAMMAR_LESSON_CHECKPOINT_PREFIX + ':' + language + ':';
    if (key.startsWith(lessonPosition) && !key.slice(lessonPosition.length).includes(':')) {
      return true;
    }
  }
  if (key === anonymousClaimedStorageKey()) return true;
  if (key.startsWith('polku-anonymous-events-claim-dismissed:' + PRODUCT.id + ':')) {
    return true;
  }
  return false;
}

function removeAnonymousGuestStorageKeys(): void {
  const storage = localStorageOrNull();
  if (!storage) {
    throw new Error('This browser blocked local storage. Guest keys could not be removed.');
  }
  const keys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && shouldRemoveAnonymousGuestKey(key)) keys.push(key);
    }
  } catch {
    throw new Error('Could not list guest storage keys.');
  }
  try {
    for (const key of keys) storage.removeItem(key);
  } catch {
    throw new Error('Could not remove guest storage keys.');
  }
}

function wrapGuestResetFailure(error: unknown): Error {
  if (error instanceof Error && error.message === GUEST_RESET_STALE_ERROR) {
    return error;
  }
  const detail = error instanceof Error ? error.message : 'Storage failed.';
  return new Error(
    detail + ' Guest progress was not fully reset. Close other tabs of this app and try again.'
  );
}

async function runGuestProgressReset(): Promise<void> {
  assertGuestResetOwnership();
  await quiesceSyncForAccountChange();
  await closeEventStore();
  assertGuestResetOwnership();
  try {
    await deleteAnonymousEventStore();
    await closeAndDeleteReaderDatabase(readerDbName());
    removeAnonymousGuestStorageKeys();
  } catch (error) {
    throw wrapGuestResetFailure(error);
  }
  invalidate();
  clearCourseStateCache();
  clearLegacyLessonCache();
  clearContentCaches();
  clearClozeContentCaches();
}

/**
 * Everything this app keeps on the device, as "Start fresh" sees it. The browser implementation lives in
 * startFresh.ts; tests pass their own.
 */
export interface DeviceStores {
  /** Every IndexedDB database of this origin. */
  databaseNames(): Promise<string[]>;
  /** True once deleted; false while another tab keeps it open. */
  deleteDatabase(name: string): Promise<boolean>;
  clearCaches(): Promise<void>;
  unregisterServiceWorkers(): Promise<void>;
  /** End a signed-in session on this device only; the account stays. */
  signOutLocally(): Promise<void>;
  clearStorage(): void;
}

export const START_FRESH_BLOCKED_ERROR =
  "Some of this app's data is still open in another tab. Close other tabs of this app and try again.";

async function runStartFresh(stores: DeviceStores): Promise<void> {
  await quiesceSyncForAccountChange();
  await closeEventStore();
  const names = await stores.databaseNames();
  const kept: string[] = [];
  for (const name of names) {
    if (!(await stores.deleteDatabase(name))) kept.push(name);
  }
  // Nothing else is cleared until every store is gone, so a retry starts
  // from the same place.
  if (kept.length > 0) throw new Error(START_FRESH_BLOCKED_ERROR);
  await stores.clearCaches();
  await stores.unregisterServiceWorkers();
  try {
    await stores.signOutLocally();
  } catch {
    // The stored session is cleared below either way.
  }
  stores.clearStorage();
  invalidate();
  clearCourseStateCache();
  clearLegacyLessonCache();
  clearContentCaches();
  clearClozeContentCaches();
  setActiveAccountId(ANONYMOUS_ACCOUNT_ID);
}

/** Clear everything on this device; the caller then reloads at "/". */
export function startFreshOnThisDevice(stores: DeviceStores): Promise<void> {
  const next = transitionQueue.then(() => runStartFresh(stores));
  transitionQueue = next.catch(() => undefined);
  return next;
}

export function resetGuestLocalState(): Promise<void> {
  const next = transitionQueue.then(() => runGuestProgressReset());
  transitionQueue = next.catch(() => undefined);
  return next;
}

export async function submitGuestProgressReset(
  typed: string,
  reload: () => void
): Promise<void> {
  if (typed.trim().toUpperCase() !== 'RESET') return;
  await resetGuestLocalState();
  reload();
}
