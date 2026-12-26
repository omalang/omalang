import {
  localCurrent, localInstalled, localSnapshot, subscribeLocal, validInstalledJournal, type LocalOwner, type LocalSnapshot,
} from './installedIdentity';
import { InstalledMoveError, withInstalledMoveLock } from './installedMoveLock';
export { InstalledMoveError } from './installedMoveLock';
import { openDB } from 'idb';
import { COURSE_RECORDS_DATABASE, deleteCourseRecords } from './alphaContinuity';
import { adoptGuestLanguageIfAbsent } from './accountLanguage';
import { openAccountCourse } from './accountCourse';
import { clearClozeContentCaches } from './clozeContent';
import { clearGuestLearningModes, guestLessonChoicesLeft, resetGuidedLessonState } from './guidedStyleReset';
import { SUPPORTED_LANGUAGES, clearContentCaches } from './content';
import { courseCheckpointKeys } from './courseCheckpoint';
import { clearCourseStateCache } from './courseState';
import {
  closeEventStore,
  withEventStoresClosed, installedGuestEvents, anonymousAnswerHistory,
  deleteAccountEventStore,
  deleteAnonymousEventStore,
  discardEventLogSnapshot,
  moveAnonymousEventsToAccount,
  type AnyEvent,
  type ProgressResetEvent,
} from './events';
import { GRAMMAR_LESSON_CHECKPOINT_PREFIX } from './grammarLessonProgress';
import { eventsForAccount } from './guestMoveEvents';
import { isGuestProduct } from './guestProduct';
import { accountsConfigured } from './previewBuild';
import { guestPickKey, guestPickedLanguage, guestLanguagesUsed, G1_GRANDFATHER_BEFORE, materializeGuestPick } from './guestPickRecord';
import { clearLegacyLessonCache } from './lakeGating';
import { lastPathwayKeys } from './lastPathway';
import {
  ANONYMOUS_ACCOUNT_ID,
  accountChanges,
  anonymousClaimDismissedStorageKey,
  anonymousClaimedStorageKey,
  accountOwnedStorageKey,
  accountOwnedStorageSuffix,
  eventDatabaseName,
  getActiveAccountId,
  setActiveAccountId,
  type LocalAccountId,
} from './localNamespace';
import { syncInstance } from './newCourseData';
import { DELETION_JOURNAL_KEY, hasPendingLocalCleanup } from './polku1136/deletionJournal';
import { PRODUCT } from './product';
import { PROGRESS_EVENT_TYPES } from './progressBoundary';
import { accountReaderDbName, closeAndDeleteReaderDatabase, readerDbName } from './reader/db';
import { readPersistedLocalItem } from './safeStorage';
import { invalidate, REPLAYED_EPOCH_STORAGE_KEY } from './scheduler';
import {
  START_FRESH_CHANGED_ERROR, START_FRESH_CHECK_FAILED, START_FRESH_NOT_STARTED,
  START_FRESH_STORAGE_ERROR, START_FRESH_UNFINISHED_ERROR, startFreshUnsyncedError,
  type StartFreshMode,
} from './startFreshCopy';
import {
  START_FRESH_MARKER_KEY, markerStorage, writeStartFreshMarker, startFreshMarkerNames, clearStartFreshMarker, startFreshPending,
} from './startFreshMarker';
import { quiesceSyncForAccountChange } from './sync';
import { connectSettingsTab } from './syncSettings';

export const ANONYMOUS_CONTINUITY_STORAGE_KEYS = [
  'language-app-language',
  'beginner-path-state',
  'language-app-desired-retention',
  'language-app-already-known-scheduling',
] as const;

export const GUEST_RESET_CONFIRMATION =
  'Delete guest learning history and locally imported reader texts, marks, and bookmarks from this device. Local reader data is shared on this browser, including data used while signed in. Synced account progress will not be deleted.';

export const GUEST_RESET_STALE_ERROR =
  'This reset is no longer valid because the signed-in account changed. Guest data was not deleted.';

const STORAGE_BLOCKED = 'This browser blocked local storage. Guest keys could not be removed.';
const KEYS_NOT_REMOVED = 'Could not remove guest storage keys.';

const EXTRA_ANONYMOUS_RESET_KEYS = [
  'language-app-device-id',
  'polku-sync-etag',
  'polku-quarantine-release',
  'polku.reader.position',
] as const;

/**
 * What this device derived from the guest's lake history: the progress epoch
 * it last replayed (scheduler), and per language the features it last found
 * open (lakeAccess), the Home rows opened after a lake (homeLakes), the
 * pathway used last (lastPathway), the course page opened last
 * (courseCheckpoint) and the due sentences that couldn't be shown
 * (reviewUnservable). They go with that history, so a later
 * guest on this device inherits none of it.
 */
function anonymousLakeKeys(): string[] {
  return [
    REPLAYED_EPOCH_STORAGE_KEY,
    ...SUPPORTED_LANGUAGES.flatMap((language) => [
      REPLAYED_EPOCH_STORAGE_KEY + ':' + language,
      'polku-lake-features:' + language,
      'polku-home-unlock-seen:' + language,
      'polku-last-pathway:' + language,
      'polku-course-checkpoint:' + language,
      'polku-review-unservable:' + language,
    ]),
  ];
}

/**
 * A sign-out this browser asked for ("Sign out", "Start fresh", a deleted account), told apart from a session that
 * ended by itself. The note is written before the session is ended (`done` false) and again once it has ended; a failure
 * takes it back. One that is only begun can be left behind by a tab that was closed meanwhile, so it proves nothing by
 * itself. The session's id keeps it from speaking about another sign-in. It goes to the browser's other tabs twice: as a
 * storage event, and by a channel for a browser that refuses to store it.
 */
const OWN_SIGN_OUT_KEY = 'polku-own-sign-out-v1:' + PRODUCT.id;
interface OwnSignOut { readonly session: string | null; readonly done: boolean }
/** This tab's own. Begun, it is under way right here. */
let mine: OwnSignOut | null = null;
/** Another tab's word, heard while the session of now was in use. */
let heard: OwnSignOut | null = null;

/** What an access token says about itself. Null when it doesn't. */
export function tokenClaim(accessToken: unknown, name: 'session_id' | 'sub'): string | null {
  try {
    const payload = (accessToken as string).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claim = (JSON.parse(atob(payload)) as Record<string, unknown>)[name];
    return typeof claim === 'string' && claim ? claim : null;
  } catch {
    return null;
  }
}

/** The id of the sign-in an access token belongs to. A renewal keeps it. */
export function sessionIdOf(accessToken: unknown): string | null {
  return tokenClaim(accessToken, 'session_id');
}

function parseOwnSignOut(raw: unknown): OwnSignOut | null {
  try {
    const note = JSON.parse(raw as string) as { session?: unknown; done?: unknown } | null;
    if (typeof note?.done !== 'boolean') return null;
    return { session: typeof note.session === 'string' && note.session ? note.session : null, done: note.done };
  } catch {
    return null;
  }
}

function storedOwnSignOut(): OwnSignOut | null {
  try {
    return parseOwnSignOut(localStorageOrNull()?.getItem(OWN_SIGN_OUT_KEY) ?? null);
  } catch {
    return null;
  }
}

function storeOwnSignOut(note: OwnSignOut | null): void {
  try {
    if (note) localStorageOrNull()?.setItem(OWN_SIGN_OUT_KEY, JSON.stringify(note));
    else localStorageOrNull()?.removeItem(OWN_SIGN_OUT_KEY);
  } catch {
  }
}

function sayOwnSignOut(note: OwnSignOut | null): void {
  mine = note;
  storeOwnSignOut(note);
  try {
    const channel = new BroadcastChannel(OWN_SIGN_OUT_KEY);
    channel.postMessage(note && JSON.stringify(note));
    channel.close();
  } catch {
    // An old browser: its other tabs have the storage event.
  }
}

/** This tab ends the session, or (`done`) it has ended for good. */
export function noteOwnSignOut(accessToken: unknown, done = false): void {
  sayOwnSignOut({ session: sessionIdOf(accessToken), done });
}

/** The sign-out this tab began has ended the session. */
export function finishOwnSignOut(): void {
  if (mine) sayOwnSignOut({ ...mine, done: true });
}

/** The sign-out failed, so the session goes on. */
export function dropOwnSignOut(): void {
  sayOwnSignOut(null);
}

/** `told` runs after each word of another tab. Returns how to stop listening. */
export function hearOwnSignOuts(told: () => void): () => void {
  const hear = (raw: unknown) => {
    heard = parseOwnSignOut(raw);
    told();
  };
  const onStorage = (event: StorageEvent) => { if (event.key === OWN_SIGN_OUT_KEY) hear(event.newValue); };
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(OWN_SIGN_OUT_KEY);
    channel.onmessage = (event) => hear(event.data);
  } catch {
  }
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('storage', onStorage);
    channel?.close();
  };
}

/**
 * Whether this browser asked for the end of this session. 'begun': another tab began to end it, and nobody has said that
 * it is done. Without an id on both sides only a word heard or said during this session counts.
 */
export function ownSignOutOf(sessionId: string | null): 'yes' | 'begun' | 'no' {
  let begun = false;
  for (const note of [mine, heard, storedOwnSignOut()]) {
    if (!note) continue;
    const known = note.session !== null && sessionId !== null;
    if (known ? note.session !== sessionId : note !== mine && note !== heard) continue;
    if (note.done || note === mine) return 'yes';
    begun = true;
  }
  return begun ? 'begun' : 'no';
}

/** A session is in use. A note about another one, or one that was begun and left behind, is over. */
export function forgetOldOwnSignOut(sessionId: string | null): void {
  const stays = (note: OwnSignOut | null) => note !== null && note.done && sessionId !== null && note.session === sessionId;
  const underWay = mine !== null && !mine.done;
  if (!underWay && !stays(mine)) mine = null;
  if (!stays(heard)) heard = null;
  if (!underWay && storedOwnSignOut() && !stays(storedOwnSignOut())) storeOwnSignOut(null);
}

/**
 * A session that has ended, and as far as anybody knows nobody here asked for it. Kept until the next sign-in, or until
 * a sign-out of this browser says that it was the reason: each start says again that they were signed out, unless `closed`.
 */
const SIGNED_OUT_UNASKED_KEY = 'polku-signed-out-unasked-v1:' + PRODUCT.id;
export interface UnaskedEnd {
  readonly session: string | null;
  /** False while a sign-out that was begun may still say that it was the reason. */
  readonly sure: boolean;
  /** The person has gone on without signing in. Written down too, so that no tab takes a sign-in for this choice, or says it again. */
  readonly closed?: boolean;
}

/** Null without one. What an earlier version has written ("1") is a sure one. */
function parseUnaskedEnd(raw: string | null): UnaskedEnd | null {
  if (raw === null) return null;
  try {
    const end = JSON.parse(raw) as { session?: unknown; sure?: unknown; closed?: unknown } | null;
    return {
      session: typeof end?.session === 'string' && end.session ? end.session : null, sure: end?.sure !== false,
      ...(end?.closed === true && { closed: true }),
    };
  } catch {
    return { session: null, sure: true };
  }
}

export function unaskedEnd(): UnaskedEnd | null {
  try {
    return parseUnaskedEnd(localStorageOrNull()?.getItem(SIGNED_OUT_UNASKED_KEY) ?? null);
  } catch {
    return null;
  }
}

export function signedOutUnasked(): boolean {
  const end = unaskedEnd();
  return end !== null && !end.closed;
}

export function setSignedOutUnasked(end: UnaskedEnd | false): void {
  try {
    if (end) localStorageOrNull()?.setItem(SIGNED_OUT_UNASKED_KEY, JSON.stringify(end));
    else localStorageOrNull()?.removeItem(SIGNED_OUT_UNASKED_KEY);
  } catch {
    // This tab knows it all the same.
  }
}

/** What another tab says about it: such an end, null when it is over, or undefined when the event is about something else. */
export function unaskedEndFrom(event: Pick<StorageEvent, 'key' | 'newValue'>): UnaskedEnd | null | undefined {
  return event.key === SIGNED_OUT_UNASKED_KEY ? parseUnaskedEnd(event.newValue) : undefined;
}

/** What the question is about: something was learned as a guest, or there are only things they saved: settings, a report. */
export type GuestClaim = 'progress' | 'saved';
/** The person's own yes or no. Null when nobody has answered: the question was withdrawn. */
export type ClaimAnswer = boolean | null;

export interface AccountLocalStateTransitionOptions {
  offerAnonymousClaim?: boolean;
  /** Offers also when this account is already open. */
  offerWhenOpen?: boolean;
  /** Asks the person (AccountLocalStateBoundary). Without it nobody is asked, nothing moves and nothing is marked. */
  prompt?: (what: GuestClaim) => ClaimAnswer | Promise<ClaimAnswer>;
  /** Asks again after a move that failed. `begun`: it broke off half way, so it can only be finished. Without it the sign-in fails. */
  askAgain?: (what: GuestClaim, begun: boolean) => ClaimAnswer | Promise<ClaimAnswer>;
  /** Whether this is still who is signed in. Once it isn't, nothing is asked, no answer counts, and nothing is opened. */
  isCurrent?: () => boolean;
}

/** Somebody else is signed in by now, or nobody: nothing was opened, and the namespace is the one of before. */
export class SignInChanged extends Error {
  override name = 'SignInChanged';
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

function guestAccountMode(): boolean {
  return localInstalled() || (isGuestProduct(PRODUCT.id) && accountsConfigured());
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

type TabLocks = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };

/** The browser's lock between tabs. Undefined where there is none: an old browser, or an address without https. */
function tabLocks(): TabLocks | undefined {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: Partial<TabLocks> }).locks;
  return typeof locks?.request === 'function' ? (locks as TabLocks) : undefined;
}

/** Two tabs could move the same records: without a lock between them no move is begun, and none is finished. */
class NoTabLock extends Error {
  constructor() {
    super('This browser has no lock between tabs. Nothing was moved.');
  }
}

/**
 * Without tabLocks() this only orders what one tab does. That is enough for a guest reset, which does the same in every
 * tab. A move isn't begun then (offerAnonymousClaim, guestProgressToMove, runGuestProgressMove), nor finished
 * (finishGuestMove).
 */
async function withAnonymousClaimLock<T>(task: () => Promise<T>): Promise<T> {
  if (localInstalled()) return withInstalledMoveLock(task);
  const locks = tabLocks();
  if (locks) return locks.request(anonymousClaimedStorageKey(), task);
  const next = claimQueue.then(task);
  claimQueue = next.then(() => undefined, () => undefined);
  return next;
}

/**
 * What was begun with the guest's data of this product, written before its first change and removed after its
 * last. A claim or a reset that broke off is so finished before anybody goes on. "ended": the account of an unfinished
 * claim was deleted. Then the guest keeps what is still here, and it is offered to nobody until a guest reset.
 * "claim-only": a claim of just these records, so that whoever finishes it moves no others. It has a name of its
 * own because an earlier version would take a "claim" for one of everything; what it doesn't know it leaves alone.
 */
type GuestMoveNote =
  | { readonly begun: 'claim'; readonly account: string }
  | { readonly begun: 'claim-only'; readonly account: string; readonly only: readonly string[] }
  | { readonly begun: 'reset' }
  | { readonly begun: 'ended' };

/** Neither a guest key nor an account's: only its own steps, or Start fresh, remove it. */
export function guestMoveNoteKey(): string {
  return 'polku-guest-move-v1:' + PRODUCT.id;
}

/** Null without a note. A note that can't be understood counts as ended. */
function parseGuestMoveNote(raw: string | null): GuestMoveNote | null {
  if (raw === null) return null;
  try {
    const note = JSON.parse(raw) as { begun?: unknown; account?: unknown; only?: unknown } | null;
    if (note?.begun === 'reset') return { begun: 'reset' };
    if (typeof note?.account === 'string' && note.account) {
      if (note.begun === 'claim') return { begun: 'claim', account: note.account };
      if (note.begun === 'claim-only' && Array.isArray(note.only) && note.only.every((id) => typeof id === 'string')) {
        return { begun: 'claim-only', account: note.account, only: note.only };
      }
    }
  } catch {
  }
  return { begun: 'ended' };
}

/**
 * The browser's own value, never this page's copy. Throws when the browser refuses the read: that isn't an absent
 * value, and whoever asks here would otherwise delete, offer or go on over something unfinished.
 */
function readForSure(key: string): string | null {
  if (typeof window === 'undefined') return null;
  const raw = readPersistedLocalItem(key);
  if (raw === undefined) throw new Error(STORAGE_BLOCKED);
  return raw;
}

function readGuestMoveNote(): GuestMoveNote | null {
  const raw = readForSure(guestMoveNoteKey());
  if (localInstalled() && raw !== null && !validInstalledJournal(raw)) throw new InstalledMoveError('storage');
  return parseGuestMoveNote(raw);
}

/** Whether something begun with the guest's data must be finished before anybody goes on. Yes too when nobody can tell. */
export function guestMoveOwed(): boolean {
  try {
    return isOwed(readGuestMoveNote());
  } catch {
    return true;
  }
}

/** Whether a storage event says that another tab has begun a claim or a reset. */
export function guestMoveBegun(event: Pick<StorageEvent, 'key' | 'newValue'>): boolean {
  return event.key === guestMoveNoteKey() && isOwed(parseGuestMoveNote(event.newValue));
}

function isOwed(note: GuestMoveNote | null): boolean {
  return note !== null && note.begun !== 'ended';
}

/** A claim, of everything or of just some records: what it is about is the account's. */
function isClaim(note: GuestMoveNote | null): note is Extract<GuestMoveNote, { account: string }> {
  return note?.begun === 'claim' || note?.begun === 'claim-only';
}

/** Throws unless the browser holds the note afterwards. What was there before is then put back. */
function writeGuestMoveNote(note: GuestMoveNote): void {
  const key = guestMoveNoteKey();
  const value = JSON.stringify({ v: 1, ...note });
  if (localInstalled() && !validInstalledJournal(value)) throw new InstalledMoveError('storage');
  const before = readPersistedLocalItem(key);
  const storage = localStorageOrNull();
  if (before === value) return;
  if (before === undefined || !storage) throw new Error(STORAGE_BLOCKED);
  try {
    storage.setItem(key, value);
    if (storage.getItem(key) === value) return;
  } catch {
  }
  // Never roll back an uncertain installed write. Recovery must see it if it stuck.
  if (localInstalled()) throw new InstalledMoveError('storage');
  try {
    if (before === null) storage.removeItem(key);
    else storage.setItem(key, before);
  } catch {
  }
  throw new Error(STORAGE_BLOCKED);
}

function removeGuestMoveNote(): void {
  removeKeysForGood([guestMoveNoteKey()]);
}

/** Throws when the browser still holds one of the keys afterwards, or can't say. */
function removeKeysForGood(keys: readonly string[]): void {
  const storage = localStorageOrNull();
  if (!storage) throw new Error(STORAGE_BLOCKED);
  try {
    for (const key of keys) storage.removeItem(key);
  } catch {
    throw new Error(KEYS_NOT_REMOVED);
  }
  assertKeysGone(keys);
}

function assertKeysGone(keys: readonly string[]): void {
  if (keys.some((key) => readPersistedLocalItem(key) !== null)) throw new Error(KEYS_NOT_REMOVED);
}

/** Whether this device still owes the cleanup of this account, which the server has deleted. One read decides. */
function accountCleanupOwed(accountId: string): boolean {
  const raw = readForSure(DELETION_JOURNAL_KEY);
  if (localInstalled() && raw !== null) {
    const entry = JSON.parse(raw);
    if (!entry || typeof entry !== 'object' || (entry.localCleanup && typeof entry.accountId !== 'string')) {
      throw new InstalledMoveError('storage');
    }
  }
  if (raw === null || !hasPendingLocalCleanup({ getItem: () => raw })) return false;
  return (JSON.parse(raw) as { accountId?: unknown }).accountId === accountId;
}

/**
 * Finish what the note says, inside withAnonymousClaimLock. It works on the guest and on the account in the note, never
 * on who is signing in. Every step may run again. Throws, and keeps the note, when it can't be finished; a claim without a
 * lock between tabs waits like that, and nothing of it is touched. True when an ended note stays: then the guest's history
 * is offered to nobody.
 */
async function finishGuestMove(): Promise<boolean> {
  const note = readGuestMoveNote();
  if (note === null) return false;
  if (note.begun === 'ended') return true;
  if (localInstalled()) {
    if (isClaim(note) && accountCleanupOwed(note.account)) {
      writeGuestMoveNote({ begun: 'ended' });
      return true;
    }
    await withEventStoresClosed(() => finishInstalledNote(note));
    return false;
  }
  if (isClaim(note) && accountCleanupOwed(note.account)) {
    try {
      writeGuestMoveNote({ begun: 'ended' });
    } catch {
      // The account's cleanup ends the note before it deletes anything (endClaimOf). Until then this answer is the same.
    }
    return true;
  }
  if (isClaim(note)) {
    if (!tabLocks()) throw new NoTabLock();
    await claimForAccount(note.account, note.begun === 'claim-only' ? note.only : undefined);
  } else await deleteGuestData();
  removeGuestMoveNote();
  return false;
}

/** Before a deleted account's store goes: its unfinished claim must never bring it back. Throws when nobody can tell. */
async function endClaimOf(accountId: string): Promise<void> {
  const unfinished = () => {
    const note = readGuestMoveNote();
    return isClaim(note) && note.account === accountId;
  };
  if (!localInstalled() && !unfinished()) return;
  await withAnonymousClaimLock(async () => {
    if (unfinished()) writeGuestMoveNote({ begun: 'ended' });
  });
}

function adoptAnonymousContinuitySettings(accountId: string): void {
  const storage = localStorageOrNull();
  if (!storage && localInstalled()) throw new InstalledMoveError('storage');
  if (!storage) return;
  for (const baseKey of [...ANONYMOUS_CONTINUITY_STORAGE_KEYS, ...lastPathwayKeys(), ...courseCheckpointKeys()]) {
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
      if (baseKey === "language-app-language") openAccountCourse(accountId);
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
 * A key that stays keeps the claim unfinished.
 */
function removeAnonymousLakeKeys(): void {
  removeKeysForGood(anonymousLakeKeys());
}

/**
 * The steps of a claim the learner has said yes to. Each may run again after a break. With `only` the yes was about those
 * records. What else the guest has stays theirs, with all that is derived from it; there is no clean-up it could be lost in.
 */
async function claimForAccount(accountId: string, only?: readonly string[]): Promise<void> {
  if (guestAccountMode()) await materializeGuestPick();
  adoptAnonymousContinuitySettings(accountId);
  await moveAnonymousEventsToAccount(accountId, only);
  if (only) return;
  // The count of the lessons those events finished. It isn't copied; the next guest must not start with it.
  await deleteCourseRecords(ANONYMOUS_ACCOUNT_ID);
  writeMarker(localStorageOrNull(), anonymousClaimedStorageKey());
  removeAnonymousLakeKeys();
}

/** The whole move, inside withAnonymousClaimLock. The note lets the next start finish it after a break, for this account. */
async function moveToAccount(accountId: string, only?: readonly string[]): Promise<void> {
  writeGuestMoveNote(only ? { begun: 'claim-only', account: accountId, only } : { begun: 'claim', account: accountId });
  await claimForAccount(accountId, only);
  removeGuestMoveNote();
}

interface GuestProgress {
  /** The ids of everything an account would get, of whatever kind. A reset and what it hides stay the guest's. */
  readonly records: readonly string[];
  /** The highest id of a record of progress; ids begin with their time. '' without any. */
  readonly newest: string;
  readonly count: number;
  /** Whether the account would get any: what the guest's own reset hides isn't progress. */
  readonly moves: boolean;
}

/** The guest's progress on this device. Reads their store only if there is one, and never makes it. */
async function guestProgress(): Promise<GuestProgress> {
  if (localInstalled()) return summarizeGuest(await installedGuestEvents());
  let made = false;
  const db = await openDB(eventDatabaseName(ANONYMOUS_ACCOUNT_ID), undefined, {
    upgrade(_db, _old, _new, transaction) {
      made = true;
      void transaction.done.catch(() => {});
      transaction.abort();
    },
    blocking(_current, _blocked, event) { (event.target as IDBDatabase).close(); },
  }).catch((error: unknown) => {
    if (made) return null;
    throw error;
  });
  if (!db) return { records: [], newest: '', count: 0, moves: false };
  try {
    return summarizeGuest(await db.getAll('events'));
  } finally {
    db.close();
  }
}

function summarizeGuest(all: AnyEvent[]): GuestProgress {
  const counts = (event: AnyEvent) => PROGRESS_EVENT_TYPES[event.type] === true;
  const progress = all.filter(counts);
  const resets = all.filter((event): event is ProgressResetEvent => event.type === 'progress_reset');
  const theirs = eventsForAccount(all, resets);
  return {
    records: theirs.map(({ id }) => id),
    newest: progress.reduce((newest, { id }) => (id > newest ? id : newest), ''),
    count: progress.length,
    moves: theirs.some(counts),
  };
}

/** A No is about the progress there was. Null for the mark of before ("1"), which doesn't say what that was. */
function readNo(storage: Storage | null, accountId: string): (Pick<GuestProgress, 'newest' | 'count'> &
  { records?: readonly string[] }) | null {
  try {
    const no = JSON.parse(storage?.getItem(anonymousClaimDismissedStorageKey(accountId)) ?? 'null') as
      { newest?: unknown; count?: unknown; records?: unknown } | null;
    if (typeof no?.newest !== 'string' || typeof no.count !== 'number') return null;
    return { newest: no.newest, count: no.count, records: Array.isArray(no.records) ? no.records : undefined };
  } catch {
    if (localInstalled()) throw new InstalledMoveError('storage');
    return null;
  }
}

function writeNo(storage: Storage | null, accountId: string, { newest, count, records }: GuestProgress): void {
  try {
    const key = anonymousClaimDismissedStorageKey(accountId);
    const value = JSON.stringify(localSnapshot()?.kind === 'own' ? { newest, count, records } : { newest, count });
    storage?.setItem(key, value);
    if (localInstalled() && readForSure(key) !== value) throw new InstalledMoveError('storage');
  } catch {
    if (localInstalled()) throw new InstalledMoveError('storage');
    // Not kept: the next sign-in asks again.
  }
}

/**
 * Newer than the No. The number helps where a clock went back, and the id where the store was emptied meanwhile (another
 * account took what was in it).
 */
function newerThan(no: Pick<GuestProgress, 'newest' | 'count'>, now: GuestProgress): boolean {
  return now.moves && (now.newest !== no.newest || now.count > no.count);
}

/** What a guest left here and this account hasn't said No to. Null: nothing to ask about. Inside withAnonymousClaimLock. */
async function leftForAccount(accountId: string): Promise<GuestProgress | null> {
  // Another tab may have moved or reset it. After a break this finishes the move.
  if (await finishGuestMove()) return null;
  const storage = localStorageOrNull();
  if (!guestAccountMode() && readMarker(storage, anonymousClaimedStorageKey())) return null;
  const left = await guestProgress();
  if (left.records.length === 0) return null;
  const no = readNo(storage, accountId);
  return no && !newerThan(no, left) ? null : left;
}

type InstalledStatus = GuestClaim | 'none' | Exclude<InstalledMoveError['code'], 'changed'>;
interface DisplayedGuest {
  owner: LocalOwner;
  hint: string;
  namespace: number;
  progress: GuestProgress;
}

let selection: DisplayedGuest | null = null;
let watching = false;

function watchSelection() {
  if (watching) return;
  subscribeLocal(() => {
    if (selection && (!localCurrent(selection.owner) || localSnapshot()?.hint !== selection.hint)) selection = null;
  });
  watching = true;
}

async function installedBoundary<T>(run: () => Promise<T>, fallback: 'storage' | 'move-failed' = 'storage'): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof InstalledMoveError) {
      if (error.code === 'changed') selection = null;
      throw error;
    }
    throw new InstalledMoveError(fallback);
  }
}

function invalidateMove() {
  selection = null;
  discardEventLogSnapshot();
  clearCourseStateCache();
  clearLegacyLessonCache();
  invalidate();
}

async function verifyCourseCleanup() {
  let absent = false;
  const db = await openDB(COURSE_RECORDS_DATABASE, undefined, {
    upgrade(_db, _old, _next, tx) {
      absent = true;
      void tx.done.catch(() => {});
      tx.abort();
    },
  }).catch(error => {
    if (!absent) throw error;
    return null;
  });
  if (!db) return;
  try {
    for (const key of await db.getAllKeys('history')) {
      const parts = JSON.parse(String(key));
      if (Array.isArray(parts) && parts[0] === ANONYMOUS_ACCOUNT_ID) throw Error();
    }
  } finally { db.close(); }
}

async function installedContinuity(account: string) {
  // The web helper intentionally swallows storage failures. Here an unverified
  // pick must stop the transfer while its source history is still available.
  if (!guestPickedLanguage(readForSure)) {
    const { latest } = guestLanguagesUsed(await anonymousAnswerHistory(), G1_GRANDFATHER_BEFORE);
    if (latest) {
      localStorageOrNull()?.setItem(guestPickKey(), latest);
      if (readForSure(guestPickKey()) !== latest) throw new InstalledMoveError('storage');
    }
  }
  adoptAnonymousContinuitySettings(account);
}

// A committed note is the authority for local recovery, even when the new
// connection has no hint or belongs to someone else. Never start a sync here.
async function finishInstalledNote(note: GuestMoveNote) {
  const change = accountChanges();
  const identity = localSnapshot();
  const check = () => {
    if (!identity || !sameIdentity(identity) || change !== accountChanges() ||
        readForSure(guestMoveNoteKey()) !== JSON.stringify({ v: 1, ...note }) ||
        (isClaim(note) && accountCleanupOwed(note.account))) throw new InstalledMoveError('changed');
  };
  check();
  if (isClaim(note)) await installedBoundary(() => installedContinuity(note.account));
  await installedBoundary(async () => {
    check();
    if (isClaim(note)) {
      const only = note.begun === 'claim-only' ? note.only : undefined;
      await moveAnonymousEventsToAccount(note.account, only, check);
      check();
      if (!only) {
        await deleteCourseRecords(ANONYMOUS_ACCOUNT_ID);
        await verifyCourseCleanup();
        check();
        const key = anonymousClaimedStorageKey();
        localStorageOrNull()?.setItem(key, '1');
        if (readForSure(key) !== '1') throw Error();
        removeAnonymousLakeKeys();
      }
    } else if (note.begun === 'reset') await deleteGuestData();
    check();
    removeGuestMoveNote();
    selection = null;
  }, 'move-failed');
}

function assertAvailable(account: string): boolean {
  const note = readGuestMoveNote();
  if (isOwed(note)) throw new InstalledMoveError('move-failed');
  if (readForSure(START_FRESH_MARKER_KEY) !== null) throw new InstalledMoveError('busy');
  return !note && !accountCleanupOwed(account);
}

function checkDisplay(asked: DisplayedGuest, isCurrent: () => boolean) {
  const state = localSnapshot();
  if (!state || !isCurrent() || !localCurrent(asked.owner) || asked.namespace !== accountChanges() ||
      state.hint !== asked.hint || (state.phase !== 'connected' && state.phase !== 'offline')) {
    throw new InstalledMoveError('changed');
  }
}

// Called under exclusion. Settings ignores the automatic offer's per-account No.
async function displayedGuest(account: string, automatic: boolean): Promise<DisplayedGuest | null> {
  if (!assertAvailable(account)) return null;
  const state = localSnapshot();
  if (!state) throw new InstalledMoveError('changed');
  const { owner, hint, phase } = state;
  if (!owner || owner.account !== account || !hint || (phase !== 'connected' && phase !== 'offline')) return null;
  const namespace = accountChanges();
  const progress = await guestProgress();
  const asked = { owner, namespace, hint, progress };
  checkDisplay(asked, () => true);
  if (!progress.records.length) return null;
  const no = automatic && readNo(localStorageOrNull(), account);
  if (!no) return asked;
  if (owner.kind === 'own') {
    // A changed saved-only selection is also a new offer.
    return Array.isArray(no.records) && no.records.length === progress.records.length &&
      no.records.every((id, i) => id === progress.records[i]) ? null : asked;
  }
  return newerThan(no, progress) ? asked : null;
}

export async function installedMoveStatus(): Promise<InstalledStatus> {
  if (!localInstalled()) return 'none';
  try {
    return await withInstalledMoveLock(async () => {
      selection = null;
      watchSelection();
      selection = await displayedGuest(getActiveAccountId(), false);
      return !selection ? 'none' : selection.progress.moves ? 'progress' : 'saved';
    });
  } catch (error) {
    selection = null;
    return error instanceof InstalledMoveError ? error.code === 'changed' ? 'none' : error.code : 'storage';
  }
}

async function settleInstalled(asked: DisplayedGuest, yes: boolean, automatic: boolean, isCurrent: () => boolean) {
  const { owner: { account }, progress } = asked;
  const commit = async () => {
    checkDisplay(asked, isCurrent);
    const now = await displayedGuest(account, automatic);
    if (!now || progress.moves !== now.progress.moves || progress.records.length !== now.progress.records.length ||
        progress.records.some((id, i) => now.progress.records[i] !== id)) throw new InstalledMoveError('changed');
    if (!assertAvailable(account)) throw new InstalledMoveError('changed');
    checkDisplay(asked, isCurrent);
    if (!yes) {
      writeNo(localStorageOrNull(), account, progress);
      return;
    }
    const note: GuestMoveNote = progress.moves ? { begun: 'claim', account }
      : { begun: 'claim-only', account, only: progress.records };
    writeGuestMoveNote(note);
    await finishInstalledNote(note);
  };
  await installedBoundary(async () => {
    if (yes) await quiesceSyncForAccountChange();
    await withInstalledMoveLock(() => yes ? withEventStoresClosed(commit) : commit());
    if (yes) invalidateMove();
  });
}

async function offerWithHint(account: string, options: AccountLocalStateTransitionOptions) {
  const { prompt, askAgain, isCurrent = () => true } = options;
  if (!prompt) return;
  if (!isCurrent()) throw new InstalledMoveError('changed');
  // An unfinished guest lesson can wait for a later offer. Settlement
  // still rechecks the slots and rejects unfinished work before journaling.
  const asked = await withInstalledMoveLock(() => displayedGuest(account, true)).catch(error => {
    if (error instanceof InstalledMoveError && error.code === 'unfinished') return null;
    throw error;
  });
  if (!isCurrent()) throw new InstalledMoveError('changed');
  if (!asked) return;
  const what = asked.progress.moves ? 'progress' : 'saved';
  let answer = await prompt(what);
  while (answer !== null) {
    try {
      await settleInstalled(asked, answer, true, isCurrent);
      return;
    } catch (error) {
      if (!answer || !askAgain || !isCurrent() || !(error instanceof InstalledMoveError) ||
          error.code === 'changed' || error.code === 'unfinished') throw error;
      const begun = await withInstalledMoveLock(async () => isOwed(readGuestMoveNote()));
      answer = await askAgain(what, begun);
      if (begun) {
        if (answer !== true) throw error;
        await quiesceSyncForAccountChange();
        await withInstalledMoveLock(finishGuestMove);
        invalidateMove();
        return;
      }
    }
  }
}

export function offerInstalledGuest(accountId: string, options: AccountLocalStateTransitionOptions): Promise<void> {
  const next = transitionQueue.then(() => installedBoundary(async () => {
    if (!localInstalled() || getActiveAccountId() !== accountId || localSnapshot()?.owner?.account !== accountId) {
      throw new InstalledMoveError('changed');
    }
    await offerAnonymousClaim(accountId, options);
  }));
  transitionQueue = next.catch(() => undefined);
  return next;
}

async function settleSettings(account: string, isCurrent: () => boolean, asked: DisplayedGuest | null) {
  selection = null;
  if (localInstalled() && !asked) {
    // An interrupted move has priority even if status could not cache a selection.
    await withInstalledMoveLock(async () => { assertAvailable(account); });
  }
  if (!localInstalled() || !asked || asked.owner.account !== account || getActiveAccountId() !== account) {
    throw new InstalledMoveError('changed');
  }
  await settleInstalled(asked, true, false, isCurrent);
}

export function moveInstalledGuest(accountId: string, isCurrent: () => boolean): Promise<void> {
  const asked = selection;
  const next = transitionQueue.then(() => installedBoundary(() => settleSettings(accountId, isCurrent, asked)));
  transitionQueue = next.catch(() => undefined);
  return next;
}

/**
 * The question stands outside the lock: another tab need not wait until somebody answers here. So for each answer everything
 * is looked at again inside the lock, and the sign-in in the same breath as the writing. An answer is the answer of the
 * sign-in it was asked for, about what was asked, or none: a No written down in another tab came first and stands, and a yes
 * to something else than what is there now moves nothing. What is there now is then asked about.
 */
async function offerAnonymousClaim(accountId: string, options: AccountLocalStateTransitionOptions): Promise<void> {
  const { prompt, askAgain, isCurrent = () => true } = options;
  if (localInstalled()) return offerWithHint(accountId, options);
  if (!prompt || !tabLocks()) return;
  const kindOf = (left: GuestProgress): GuestClaim => (left.moves ? 'progress' : 'saved');
  /** Returns what is still to be asked about. */
  const settle = async (asked: GuestProgress, yes: boolean): Promise<GuestProgress | null> => {
    const now = await leftForAccount(accountId);
    if (now === null || !isCurrent()) return null;
    if (!yes) {
      writeNo(localStorageOrNull(), accountId, asked);
      return newerThan(asked, now) ? now : null;
    }
    if (now.records.join() !== asked.records.join()) return now;
    if (asked.moves) {
      await moveToAccount(accountId);
      return null;
    }
    // Only what was saved: anything that comes meanwhile is asked about next.
    await moveToAccount(accountId, asked.records);
    return leftForAccount(accountId);
  };
  const answered = async (asked: GuestProgress, first: ClaimAnswer): Promise<GuestProgress | null> => {
    for (let answer = first; answer !== null; ) {
      const yes: boolean = answer;
      try {
        return await withAnonymousClaimLock(() => settle(asked, yes));
      } catch (error) {
        if (!yes || !askAgain) throw error;
        answer = isCurrent() ? await askAgain(kindOf(asked), guestMoveOwed()) : null;
      }
    }
    return null;
  };
  let left = await withAnonymousClaimLock(() => leftForAccount(accountId));
  while (left !== null && isCurrent()) left = await answered(left, await prompt(kindOf(left)));
}

/** Whether this device still has guest progress this account hasn't been asked about. False when nobody can tell. */
export async function guestLeftToAskAbout(accountId: string): Promise<boolean> {
  try {
    if (localInstalled()) {
      if (getActiveAccountId() !== accountId) return false;
      return await withInstalledMoveLock(async () => !!await displayedGuest(accountId, true));
    }
    if (!tabLocks() || getActiveAccountId() !== accountId || readGuestMoveNote() !== null) return false;
    return await withAnonymousClaimLock(async () => {
      if (getActiveAccountId() !== accountId || readGuestMoveNote() !== null) return false;
      return (await leftForAccount(accountId)) !== null;
    });
  } catch {
    return false;
  }
}

/** Whether a signed-in person has guest progress on this device that may still be moved. False when nobody can tell. */
export async function guestProgressToMove(): Promise<boolean> {
  try {
    if (localInstalled()) return (await installedMoveStatus()) === 'progress';
    if (!tabLocks() || getActiveAccountId() === ANONYMOUS_ACCOUNT_ID || readGuestMoveNote() !== null) return false;
    if (!guestAccountMode() && readMarker(localStorageOrNull(), anonymousClaimedStorageKey())) return false;
    return (await guestProgress()).moves;
  } catch {
    return false;
  }
}

async function runGuestProgressMove(accountId: string, isCurrent: () => boolean): Promise<void> {
  if (localInstalled()) return settleSettings(accountId, isCurrent, selection);
  const assertActive = () => {
    if (accountId === ANONYMOUS_ACCOUNT_ID || getActiveAccountId() !== accountId || !isCurrent()) {
      throw new Error('The signed-in account changed. Nothing was moved.');
    }
  };
  assertActive();
  if (!tabLocks()) throw new NoTabLock();
  await withAnonymousClaimLock(async () => {
    // Another tab may have moved or reset it while this one waited.
    if (await finishGuestMove()) return;
    assertActive();
    if (!(await guestProgress()).moves) return;
    assertActive();
    await moveToAccount(accountId);
  });
  // The move wrote through its own connection. What this page read before lacks those records, and sync would not send them.
  discardEventLogSnapshot();
  invalidate();
  clearCourseStateCache();
  clearLegacyLessonCache();
}

/**
 * "Move it to my account" in Settings, for the account shown there. The same move as after a yes. `isCurrent`: whether
 * that account is still the one signed in in this browser.
 */
export function moveGuestProgressToAccount(accountId: Exclude<LocalAccountId, 'anonymous'>, isCurrent: () => boolean): Promise<void> {
  if (localInstalled()) return moveInstalledGuest(accountId, isCurrent);
  const next = transitionQueue.then(() => runGuestProgressMove(accountId, isCurrent));
  transitionQueue = next.catch(() => undefined);
  return next;
}

// A change of hint cancels a question but does not close a lesson.
function sameIdentity(before: LocalSnapshot): boolean {
  const now = localSnapshot();
  return now?.kind === before.kind && now.generation === before.generation &&
    (before.owner ? localCurrent(before.owner) : now.owner === null);
}

async function runTransition(
  accountId: LocalAccountId,
  options: AccountLocalStateTransitionOptions
): Promise<void> {
  const nextAccountId = accountId || ANONYMOUS_ACCOUNT_ID;
  const changed = getActiveAccountId() !== nextAccountId;
  const identity = localSnapshot();
  const before = accountChanges();
  const stillCurrent = () => !!identity && before === accountChanges() && sameIdentity(identity) &&
    (identity.owner?.account ?? ANONYMOUS_ACCOUNT_ID) === nextAccountId && options.isCurrent?.() !== false;
  await quiesceSyncForAccountChange();
  await closeEventStore();
  invalidate();
  clearCourseStateCache();
  clearLegacyLessonCache();
  clearContentCaches();
  clearClozeContentCaches();
  if (identity) {
    if (!stillCurrent()) throw new InstalledMoveError('changed');
    await withInstalledMoveLock(async () => {
      if (readForSure(START_FRESH_MARKER_KEY) !== null) throw new InstalledMoveError('busy');
      await finishGuestMove();
    });
  } else if (guestMoveOwed()) {
    try {
      await withAnonymousClaimLock(finishGuestMove);
    } catch (error) {
      // An account has a store of its own. The guest's is half another account's until the move is finished: it stays shut.
      if (!(error instanceof NoTabLock) || nextAccountId === ANONYMOUS_ACCOUNT_ID) throw error;
    }
  }
  if (
    (changed || options.offerWhenOpen) &&
    nextAccountId !== ANONYMOUS_ACCOUNT_ID &&
    options.offerAnonymousClaim !== false
  ) {
    await offerAnonymousClaim(nextAccountId, !identity ? options : { ...options, isCurrent: stillCurrent });
  }
  // Nothing is waited for from here to the switch.
  if (identity && !stillCurrent()) {
    throw new InstalledMoveError('changed');
  }
  if (!identity && options.isCurrent?.() === false) throw new SignInChanged();
  // The guest's course language goes with the sign-in, whatever the
  // event count or the claim answer, unless this account has one here.
  if (changed && nextAccountId !== ANONYMOUS_ACCOUNT_ID) {
    adoptGuestLanguageIfAbsent(nextAccountId);
  }
  // A store the guest's page opened meanwhile goes with the guest.
  void closeEventStore();
  setActiveAccountId(nextAccountId);
  connectSettingsTab();
  invalidate();
}

export function transitionAccountLocalState(
  accountId: LocalAccountId,
  options: AccountLocalStateTransitionOptions = {}
): Promise<void> {
  const next = transitionQueue.then(() => localInstalled()
    ? installedBoundary(() => runTransition(accountId, options)) : runTransition(accountId, options));
  transitionQueue = next.catch(() => undefined);
  return next;
}

/**
 * Whether a stored key is this account's: by its ending, or one of the four whose names syncSupabase.ts writes the other
 * way round, <id>:<instance>. The instance is the product, and with YKIPolku's new course the history it shares, too. The
 * whole name counts: ids can begin alike.
 */
function ownsStorageKey(accountId: Exclude<LocalAccountId, 'anonymous'>): (key: string | null) => key is string {
  const suffix = accountOwnedStorageSuffix(accountId);
  const syncKeys = [
    'polku-supabase-initial-upload', 'polku-supabase-initial-upload-checkpoint',
    'account-sync-budget-paused-until', 'polku-sync-deferred-events',
  ].flatMap((prefix) => [PRODUCT.id, syncInstance()].map((instance) => `${prefix}:${accountId}:${instance}`));
  return (key): key is string => key !== null && (key.endsWith(suffix) || syncKeys.includes(key));
}

function clearAccountStorageKeys(accountId: Exclude<LocalAccountId, 'anonymous'>): void {
  const storage = localStorageOrNull();
  if (!storage) return;
  const owns = ownsStorageKey(accountId);
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (owns(key)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

/**
 * Like clearAccountStorageKeys, but for an account the server has deleted.
 * Unavailable storage is an error, and so are a failing read or removal and
 * any key left behind. The caller can report the failure and retry.
 */
function clearAccountStorageKeysStrict(
  accountId: Exclude<LocalAccountId, 'anonymous'>
): void {
  const storage = localStorageOrNull();
  if (!storage) throw new Error('account storage unavailable');
  const owns = ownsStorageKey(accountId);
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (owns(key)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
  for (let index = 0; index < storage.length; index += 1) {
    if (owns(storage.key(index))) {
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
  await endClaimOf(accountId);
  await deleteCourseRecords(accountId);
  await closeAndDeleteReaderDatabase(accountReaderDbName(accountId));
  // Last, and nothing is waited for from here to the switch to the guest: a read in between would make it again.
  await deleteAccountEventStore(accountId);
  clearKeys(accountId);
  clearCourseStateCache();
  clearLegacyLessonCache();
  clearContentCaches();
  clearClozeContentCaches();
  // The guest is the active one before invalidate() tells the page to read again: the tab bar and others do so at once,
  // and would open the deleted account's database.
  setActiveAccountId(ANONYMOUS_ACCOUNT_ID);
  connectSettingsTab();
  invalidate();
  // Once more: an evaluation that was under way may have stored the account's finished lessons again. It asks for the active
  // account in the transaction that stores them (reconcile in alphaContinuity.ts), so none can come after this.
  await deleteCourseRecords(accountId);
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
 * account's event and Reader databases, its course records and its own storage keys go. The
 * deletion journal, the deletion proof, guest keys, other accounts' keys and the shared reader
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
  await endClaimOf(accountId);
  await deleteCourseRecords(accountId);
  await closeAndDeleteReaderDatabase(accountReaderDbName(accountId));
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
  if (!guestAccountMode() || getActiveAccountId() !== ANONYMOUS_ACCOUNT_ID) {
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
    // A guest's grammar lesson position (<prefix>:<lang>:<lessonId>).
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

/** Returns the keys it removed. */
function removeAnonymousGuestStorageKeys(): string[] {
  const storage = localStorageOrNull();
  if (!storage) {
    throw new Error(STORAGE_BLOCKED);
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
  removeKeysForGood(keys);
  return keys;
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

/** The steps of a guest reset. Each may run again after a break. */
async function deleteGuestData(): Promise<void> {
  await deleteAnonymousEventStore();
  await deleteCourseRecords(ANONYMOUS_ACCOUNT_ID);
  await closeAndDeleteReaderDatabase(readerDbName());
  const keys = removeAnonymousGuestStorageKeys();
  // The lesson choices are the active account's, and an account may still be the active one while this is finished.
  const active = getActiveAccountId();
  setActiveAccountId(ANONYMOUS_ACCOUNT_ID);
  try {
    clearGuestLearningModes();
    resetGuidedLessonState();
    if (guestLessonChoicesLeft()) throw new Error(KEYS_NOT_REMOVED);
  } finally {
    setActiveAccountId(active);
  }
  assertKeysGone(keys);
}

async function runGuestProgressReset(): Promise<void> {
  assertGuestResetOwnership();
  await quiesceSyncForAccountChange();
  await closeEventStore();
  assertGuestResetOwnership();
  try {
    await withAnonymousClaimLock(async () => {
      assertGuestResetOwnership();
      // An unfinished claim comes first: those events are the account's.
      if (isClaim(readGuestMoveNote())) await finishGuestMove();
      if (localInstalled()) {
        assertGuestResetOwnership();
        return withEventStoresClosed(async () => {
          assertGuestResetOwnership();
          if (localSnapshot()?.owner || readForSure(START_FRESH_MARKER_KEY) !== null) throw new InstalledMoveError('changed');
          writeGuestMoveNote({ begun: 'reset' });
          await finishInstalledNote({ begun: 'reset' });
        });
      }
      writeGuestMoveNote({ begun: 'reset' });
      await deleteGuestData();
      removeGuestMoveNote();
    });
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
 * Device data cleared by "Start fresh". The browser implementation lives in
 * startFresh.ts; tests pass their own.
 */
export interface DeviceStores {
  /** Which loss explanation applies now (startFreshMode in guestAccess). */
  mode(): StartFreshMode;
  /** Events no account holds, summed over the event databases in `names`. */
  unbackedEvents(names: readonly string[]): Promise<{ pending: number; deviceOnly: number }>;
  /** Every IndexedDB database of this origin. */
  databaseNames(): Promise<string[]>;
  /** True once deleted; false when not finished within the wait (another tab holds it; the request stays queued). Rejects on any other failure. */
  deleteDatabase(name: string): Promise<boolean>;
  clearCaches(): Promise<void>;
  unregisterServiceWorkers(): Promise<void>;
  /** End a signed-in session on this device only; the account stays. */
  signOutLocally(): Promise<void>;
  /** Returns false when local storage could not be cleared; the Start fresh marker is then kept. */
  clearStorage(): boolean | void;
}

export interface StartFreshOptions {
  /** The mode whose text the learner confirmed. */
  shownMode: StartFreshMode;
  /** The never-syncable count the learner was shown (0 outside account mode). */
  acknowledgedDeviceOnly: number;
}

/** Only this error type carries a message the dialog can show before any data is cleared. */
export class StartFreshRefusal extends Error {
  override name = "StartFreshRefusal";
}
/** Progress a sync can still send has not reached the account. */
export class StartFreshUnsyncedError extends StartFreshRefusal {
  readonly pending: number;
  constructor(pending: number) {
    super(startFreshUnsyncedError(pending));
    this.pending = pending;
  }
}

/** Refuse while progress a sync can still send is missing from the
 *  account, or when what the learner was shown no longer holds. */
async function assertStartFreshAllowed(stores: DeviceStores, options: StartFreshOptions, names: readonly string[]): Promise<void> {
  const mode = stores.mode();
  if (mode !== options.shownMode) throw new StartFreshRefusal(START_FRESH_CHANGED_ERROR);
  if (mode !== "account" && !localInstalled()) return;
  if (localInstalled() && (localSnapshot()?.owner?.account ?? ANONYMOUS_ACCOUNT_ID) !== getActiveAccountId()) {
    throw new StartFreshRefusal(START_FRESH_CHANGED_ERROR);
  }
  let risk: { pending: number; deviceOnly: number };
  try {
    risk = await stores.unbackedEvents(names);
  } catch {
    throw new StartFreshRefusal(START_FRESH_CHECK_FAILED);
  }
  if (risk.pending > 0 && mode === "device") {
    throw new StartFreshRefusal("Connect the account with unsent progress and let it sync before starting fresh.");
  }
  if (risk.pending > 0) throw new StartFreshUnsyncedError(risk.pending);
  if (mode !== "account") return;
  if (risk.deviceOnly > options.acknowledgedDeviceOnly) throw new StartFreshRefusal(START_FRESH_CHANGED_ERROR);
}

async function runStartFresh(stores: DeviceStores, options: StartFreshOptions): Promise<void> {
  let names: string[] = [];
  const identity = localSnapshot();
  const before = accountChanges();
  try {
    // 1. A refusal here has no side effect: sync, its queue and the event store are untouched.
    await assertStartFreshAllowed(stores, options, await stores.databaseNames());
    // 2. Stop writers in this tab.
    await quiesceSyncForAccountChange();
    await closeEventStore();
    // 3. The final check under the quiesced state, before anything is touched.
    names = await stores.databaseNames();
    await assertStartFreshAllowed(stores, options, names);
    if (identity && (!sameIdentity(identity) || before !== accountChanges() ||
        stores.mode() !== options.shownMode ||
        isOwed(readGuestMoveNote()) || readForSure(START_FRESH_MARKER_KEY) !== null)) {
      throw new StartFreshRefusal(START_FRESH_CHANGED_ERROR);
    }
    // 4. commit before the first delete; from here the reset always finishes.
    if (!writeStartFreshMarker(markerStorage(), names)) throw new StartFreshRefusal(START_FRESH_STORAGE_ERROR);
  } catch (error) {
    // Nothing was cleared. Only learner copy leaves this function before the marker.
    throw error instanceof StartFreshRefusal ? error : new StartFreshRefusal(START_FRESH_NOT_STARTED);
  }
  await finishStartFresh(stores, names);
}

async function finishStartFresh(stores: DeviceStores, names: readonly string[]): Promise<void> {
  const installed = localInstalled();
  if (installed) {
    const raw = readForSure(START_FRESH_MARKER_KEY);
    if (raw === null) throw new StartFreshRefusal(START_FRESH_STORAGE_ERROR);
    const marker = JSON.parse(raw);
    if (marker?.v !== 1 || !Array.isArray(marker.names) || typeof marker.startedAt !== 'string' ||
        marker.names.some((name: unknown) => typeof name !== 'string' || !name)) throw new Error(START_FRESH_STORAGE_ERROR);
    await stores.signOutLocally();
  }
  // All deletes at once: a database held by another tab costs one wait, not one per database.
  // map() starts them synchronously in `names` order.
  const results = await Promise.all(
    names.map(async (name) => ({ name, deleted: await stores.deleteDatabase(name) })),
  );
  const kept = results.filter((result) => !result.deleted).map((result) => result.name);
  // A delete that did not finish stays queued in the browser and completes
  // when the other tab lets go; the marker makes the next open finish the rest.
  if (kept.length > 0) throw new Error(START_FRESH_UNFINISHED_ERROR);
  await stores.clearCaches();
  await stores.unregisterServiceWorkers();
  if (!installed) {
    try {
      await stores.signOutLocally();
    } catch {
      // The stored session is cleared below either way.
    }
  }
  // If local storage cannot be cleared, keep the marker so the reset can resume.
  if (stores.clearStorage() !== false) clearStartFreshMarker(markerStorage());
  invalidate();
  clearCourseStateCache();
  clearLegacyLessonCache();
  clearContentCaches();
  clearClozeContentCaches();
  setActiveAccountId(ANONYMOUS_ACCOUNT_ID);
  connectSettingsTab();
}

/** Clear everything on this device; the caller then reloads at "/". */
export function startFreshOnThisDevice(stores: DeviceStores, options: StartFreshOptions): Promise<void> {
  // The press precedes the queue, lock probe and store freeze. A round trip
  // through another owner during any of them invalidates the confirmation.
  const before = accountChanges();
  let identity: LocalSnapshot | null;
  try {
    identity = localSnapshot();
  } catch {
    return Promise.reject(new StartFreshRefusal(START_FRESH_CHECK_FAILED));
  }
  const next = transitionQueue.then(async () => {
    if (!identity && !localInstalled()) return runStartFresh(stores, options);
    try {
      await withInstalledMoveLock(() => withEventStoresClosed(() => {
        if (!identity || !sameIdentity(identity) || accountChanges() !== before) {
          throw new StartFreshRefusal(START_FRESH_CHANGED_ERROR);
        }
        return runStartFresh(stores, options);
      }));
    } catch (error) {
      if (startFreshPending(markerStorage()) || error instanceof StartFreshRefusal) throw error;
      throw new StartFreshRefusal(START_FRESH_CHECK_FAILED);
    }
  });
  transitionQueue = next.catch(() => undefined);
  return next;
}

/** Finish a confirmed Start fresh that was interrupted (marker present). */
export function resumeStartFreshOnThisDevice(stores: DeviceStores): Promise<void> {
  const resume = async () => {
    if (localInstalled() ? readForSure(START_FRESH_MARKER_KEY) === null : !startFreshPending(markerStorage())) return;
    await quiesceSyncForAccountChange();
    await closeEventStore();
    const listed = await stores.databaseNames();
    const names = [...new Set([...listed, ...startFreshMarkerNames(markerStorage())])];
    await finishStartFresh(stores, names);
    // No other tab is holding the database here.
    if (startFreshPending(markerStorage())) throw new Error("Start fresh marker could not be removed");
  };
  const next = transitionQueue.then(() => localInstalled()
    ? withInstalledMoveLock(() => withEventStoresClosed(resume)) : resume());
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
