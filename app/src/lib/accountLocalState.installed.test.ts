import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const hint = 'a…@example.invalid';
const state = { account: A as string | null, accountHint: hint as string | null, phase: 'connected', device: 'device', generation: 'first' };
const bridge = vi.fn();
const owner = () => state.account ? { account: state.account, device: state.device, generation: state.generation } : null;
vi.mock('./installedConnection', () => ({
  isInstalled: () => true, subscribe: vi.fn(), snapshot: () => state, refresh: async () => state, bound: () => owner(),
  current: (b: ReturnType<typeof owner>) => JSON.stringify(owner()) === JSON.stringify(b),
  message: (code: string) => code, call: (request: unknown) => bridge(request),
}));

const values = new Map<string, string>();
const storage = {
  clear: () => values.clear(), get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null,
  removeItem: (key: string) => { values.delete(key); }, getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
};
const journal = 'polku-guest-move-v1:omalang';
const wipe = 'polku-start-fresh-v1';
const guest = 'language-app-events';
const dbName = (account: string) => guest + ':omalang:' + account;
const real = 'polku-anonymous-events-claimed:omalang';
const opts = { shownMode: 'device', acknowledgedDeviceOnly: 0 } as const;
const yes = () => true;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_POLKU_PRODUCT', 'omalang');
  vi.stubEnv('NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES', 'fi,sv');
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage });
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('document', { cookie: '' });
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('network'); }));
  Object.assign(state, { account: A, accountHint: hint, phase: 'connected', generation: 'first' });
  values.clear();
  bridge.mockReset().mockResolvedValue({ ok: true, value: { held: true } });
});

afterEach(async () => {
  vi.useRealTimers();
  await (await import('./events')).closeEventStore();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup(seed = true) {
  const life = await import('./accountLocalState');
  const events = await import('./events');
  const ns = await import('./localNamespace');
  const access = await import('./guestAccess');
  const fresh = await import('./startFresh');
  if (seed) await events.appendMarkKnown({ concept: 'mine' });
  const review = (concept: string) => events.appendReview({ concept, mode: 'typed', rating: 3 });
  const open = () => life.transitionAccountLocalState(A, { offerAnonymousClaim: false });
  return { life, ns, events, access, fresh, review, open };
}

async function rejects(promise: Promise<unknown>, code: string) {
  const { InstalledMoveError } = await import('./accountLocalState');
  await expect(promise).rejects.toBeInstanceOf(InstalledMoveError);
  await expect(promise).rejects.toMatchObject({ code, message: code });
}

async function slot(checkpoint: unknown, name = guest) {
  const db = await openDB(name);
  try { await db.put('sessionCheckpoints', { key: 'lesson', checkpoint }); } finally { db.close(); }
}

function signedOut() {
  Object.assign(state, { phase: 'guest', account: null, accountHint: null, generation: 'second' });
}

it('empty guest has no question, website restrictions stay off, absent language follows sign-in', async () => {
  const { life, access } = await setup(false);
  values.set('language-app-language', 'fi');
  const prompt = vi.fn();
  await life.transitionAccountLocalState(A, { prompt });
  expect(prompt).not.toHaveBeenCalled();
  expect(await life.installedMoveStatus()).toBe('none');
  expect(access.guestAccessEnabled()).toBe(false);
  expect(values.get('language-app-language:omalang:' + A)).toBe('fi');
  expect(await indexedDB.databases()).toEqual([]);
});

it('No keeps guest work and late handles separate, suppresses another offer, then Settings can move offline', async () => {
  const { life, events, ns } = await setup();
  const prompt = vi.fn(async () => {
    expect((await events.loadEventLog()).all).toHaveLength(1);
    expect(await life.installedMoveStatus()).toBe('none'); // no owner open yet, no lock over prompt
    return false;
  });
  await life.transitionAccountLocalState(A, { prompt });
  expect(prompt).toHaveBeenCalledWith('progress');
  expect(values.has(ns.anonymousClaimDismissedStorageKey(A))).toBe(true);
  expect(values.has(ns.anonymousClaimDismissedStorageKey(B))).toBe(false);
  expect((await events.loadEventLog()).all).toEqual([]);
  await life.offerInstalledGuest(A, { prompt });
  expect(prompt).toHaveBeenCalledTimes(1);
  state.phase = 'offline';
  expect(await life.installedMoveStatus()).toBe('progress');
  await life.moveInstalledGuest(A, yes);
  expect((await events.loadEventLog()).all).toHaveLength(1);
  expect(await life.installedMoveStatus()).toBe('none');
});

it('delayed offer stays in the open namespace, defers without hint and never treats cancellation as yes', async () => {
  const { life, open, ns } = await setup();
  state.accountHint = null;
  await open();
  const prompt = vi.fn(() => null);
  const changes = ns.accountChanges();
  await life.offerInstalledGuest(A, { prompt });
  expect(prompt).not.toHaveBeenCalled();
  await rejects(life.moveInstalledGuest(A, yes), 'changed');
  state.accountHint = hint;
  await life.offerInstalledGuest(A, { prompt });
  expect(prompt).toHaveBeenCalledWith('progress');
  expect(values.has(journal)).toBe(false);
  expect(values.has(ns.anonymousClaimDismissedStorageKey(A))).toBe(false);
  await life.offerInstalledGuest(A, { prompt: yes });
  expect(ns.accountChanges()).toBe(changes);
  expect(await life.installedMoveStatus()).toBe('none');
});

it.each(['accountHint', 'generation', 'account', 'phase', 'namespace', 'cancelled', 'cleanup'])('rejects stale consent after %s changes', async key => {
  const { life, open, ns } = await setup();
  await open();
  expect(await life.installedMoveStatus()).toBe('progress');
  if (key === 'namespace') { ns.setActiveAccountId(B); ns.setActiveAccountId(A); }
  else if (key === 'cleanup') values.set('polku.deletion.journal.v1', JSON.stringify({ accountId: A, localCleanup: 'pending' }));
  else if (key !== 'cancelled') state[key as keyof typeof state] = 'different';
  await rejects(life.moveInstalledGuest(A, () => key !== 'cancelled'), 'changed');
  expect(values.has(journal)).toBe(false);
  expect(values.has(real)).toBe(false);
});

it('a slow guest write while consent stands requires a new question and leaves no stale guest handle', async () => {
  const { life, review, events } = await setup();
  let pending!: ReturnType<typeof review>;
  await rejects(life.transitionAccountLocalState(A, { prompt: () => {
    pending = review('late');
    return true;
  } }), 'changed');
  const late = await pending;
  expect(values.has(journal)).toBe(false);
  expect(await events.loadAllRaw()).toHaveLength(2);
  const prompt = vi.fn(yes);
  await life.transitionAccountLocalState(A, { prompt });
  expect(prompt).toHaveBeenCalledOnce();
  expect(await events.loadAllRaw()).toContainEqual(late);
});

it.each([
  ['active', {}, 'unfinished'], ['completed', { outbox: [{ pending: 1 }] }, 'unfinished'],
  ['discarded', { outbox: 'unknown' }, 'storage'], ['unknown', {}, 'storage'], ['completed', null, 'storage'],
] as const)('checks every slot and rejects %s with %j before writing', async (status, data, code) => {
  const { life, open } = await setup();
  await open();
  expect(await life.installedMoveStatus()).toBe('progress');
  await slot({ status, state: data });
  await rejects(life.moveInstalledGuest(A, yes), code);
  expect(await life.installedMoveStatus()).toBe(code);
  expect(values.has(journal)).toBe(false);
  const db = await openDB(guest);
  expect(await db.get('sessionCheckpoints', 'lesson')).toEqual({ key: 'lesson', checkpoint: { status, state: data } });
  expect(await db.count('events')).toBe(1);
  db.close();
});

it('storage denial or a silently dropped journal stops before transfer', async () => {
  const { life, open } = await setup();
  await open();
  expect(await life.installedMoveStatus()).toBe('progress');
  vi.spyOn(storage, 'setItem').mockImplementation(() => {});
  await rejects(life.moveInstalledGuest(A, yes), 'storage');
  expect(values.has(journal)).toBe(false);
  expect((await indexedDB.databases()).map(x => x.name)).toEqual([guest]);
  vi.spyOn(storage, 'getItem').mockImplementation(() => { throw Error('raw'); });
  expect(await life.installedMoveStatus()).toBe('storage');
  await rejects(life.offerInstalledGuest(A, { prompt: yes }), 'storage');
});

it.each(['broken', '{"begun":"reset"}', '{"v":1,"begun":"reset","extra":true}',
  '{"v":1,"begun":"claim","account":"anonymous"}', '{"v":1,"begun":"claim-only","account":"bad","only":[]}'])(
  'never interprets a malformed note as consent: %s', async raw => {
    const { life, open } = await setup();
    values.set(journal, raw);
    expect(await life.installedMoveStatus()).toBe('storage');
    await rejects(open(), 'storage');
    expect(values.get(journal)).toBe(raw);
    const db = await openDB(guest);
    expect(await db.count('events')).toBe(1);
    db.close();
  });

it('owed claim blocks guest writes and other claims, cleanup ends it without assigning the guest to B', async () => {
  const { life, review } = await setup();
  values.set(journal, JSON.stringify({ v: 1, begun: 'claim', account: A }));
  await rejects(review('blocked'), 'move-failed');
  expect(await life.installedMoveStatus()).toBe('move-failed');
  Object.assign(state, { account: B, generation: 'second' });
  values.set('polku.deletion.journal.v1', JSON.stringify({ accountId: A, localCleanup: 'pending' }));
  const prompt = vi.fn();
  await life.transitionAccountLocalState(B, { prompt });
  expect(prompt).not.toHaveBeenCalled();
  expect(JSON.parse(values.get(journal)!)).toEqual({ v: 1, begun: 'ended' });
  expect((await indexedDB.databases()).map(x => x.name)).toEqual([guest]);
});

it('uses native exclusion for a missing API, serializes local users, and refuses without either lock', async () => {
  const { life, open } = await setup();
  await open();
  const { withInstalledMoveLock } = await import('./installedMoveLock');
  const order: number[] = [];
  await Promise.all([1, 2].map(n => withInstalledMoveLock(async () => {
    order.push(n);
    await Promise.resolve();
    order.push(n);
  })));
  expect(order).toEqual([1, 1, 2, 2]);
  expect(bridge).toHaveBeenCalledWith({ v: 1, action: 'exclusive', generation: 'first' });
  expect(await life.installedMoveStatus()).toBe('progress');
  bridge.mockResolvedValue({ ok: true, value: { held: false } });
  await rejects(life.moveInstalledGuest(A, yes), 'busy');
  expect(await life.installedMoveStatus()).toBe('busy');
  expect(values.has(journal)).toBe(false);
});

it.each(['lying', 'rejecting', 'never releases', 'timeout'])('rejects a %s probe and a late callback cannot enter', async behavior => {
  const { life } = await setup();
  vi.useFakeTimers();
  let late: (() => void) | undefined;
  let calls = 0;
  const request = vi.fn(async (_name, _options, callback) => {
    calls++;
    if (behavior === 'rejecting') throw Error();
    if (behavior === 'timeout') return new Promise<void>(resolve => { late = () => resolve(callback({})); });
    return callback(behavior === 'never releases' && calls > 1 ? null : {});
  });
  vi.stubGlobal('navigator', { locks: { request } });
  bridge.mockResolvedValue({ ok: false });
  const status = life.installedMoveStatus();
  await vi.advanceTimersByTimeAsync(2001);
  expect(await status).toBe('busy');
  late?.();
  expect(bridge).toHaveBeenCalledOnce();
  expect(request.mock.calls.some(([name]) => name === real)).toBe(false);
});

it.each(['contention', 'failure'])('probes once, uses the real Web Lock and never falls back on %s', async failure => {
  const { life, open } = await setup();
  const held = new Set<string>();
  let block = false;
  const request = vi.fn(async (name, options, callback) => {
    expect(options).toMatchObject({ mode: 'exclusive', ifAvailable: true });
    if (block && name === real && failure === 'failure') throw Error('failed');
    if (held.has(name) || block) return callback(null);
    held.add(name);
    try { return await callback({ name }); } finally { held.delete(name); }
  });
  vi.stubGlobal('navigator', { locks: { request } });
  await open();
  expect(await life.installedMoveStatus()).toBe('progress');
  block = true;
  await rejects(life.moveInstalledGuest(A, yes), 'busy');
  expect(request.mock.calls.filter(([name]) => name !== real)).toHaveLength(3);
  expect(bridge).not.toHaveBeenCalled();
  expect(values.has(journal)).toBe(false);
});

it('guest reset requires exclusion and leaves account data alone', async () => {
  const { life, events, ns, review } = await setup();
  await events.closeEventStore();
  ns.setActiveAccountId(A);
  const local = await review('account');
  await events.closeEventStore();
  ns.setActiveAccountId('anonymous');
  signedOut();
  bridge.mockResolvedValueOnce({ ok: false });
  await expect(life.resetGuestLocalState()).rejects.toThrow();
  expect(await events.loadAllRaw()).toHaveLength(1);
  await life.resetGuestLocalState();
  expect(values.has(journal)).toBe(false);
  expect(await events.loadAllRaw()).toEqual([]);
  const db = await openDB(dbName(A));
  expect(await db.getAll('events')).toEqual([local]);
  db.close();
});

it.each(['offline', 'signed out', 'held', 'outbox'])('Start fresh blocks another profile’s work while %s', async kind => {
  const { life, ns, events, fresh, access, review } = await setup();
  await events.closeEventStore();
  ns.setActiveAccountId(B);
  const local = await review('other');
  if (kind === 'held') await events.quarantineEvents([local.id], 'rejected');
  if (kind === 'outbox') {
    await events.markSynced([local.id]);
    await slot({ status: 'completed', state: { outbox: [1] } }, dbName(B));
  }
  await events.closeEventStore();
  if (kind === 'offline') { ns.setActiveAccountId(A); state.phase = 'offline'; }
  else { ns.setActiveAccountId('anonymous'); signedOut(); }
  expect(access.startFreshMode()).toBe(kind === 'offline' ? 'account' : 'device');
  const stores = fresh.browserDeviceStores();
  const run = life.startFreshOnThisDevice(stores, { ...opts, shownMode: stores.mode() });
  await expect(run).rejects.toThrow(kind === 'offline' ? life.StartFreshUnsyncedError :
    'Connect the account with unsent progress and let it sync before starting fresh.');
  expect(values.has(wipe)).toBe(false);
  expect((await indexedDB.databases()).map(x => x.name)).toContain(dbName(B));
});

it('Start fresh checks twice, refuses late work, unknown inventory and unacknowledged device-only loss', async () => {
  const { life, fresh, open } = await setup();
  await open();
  const stores = fresh.browserDeviceStores();
  const options = { ...opts, shownMode: 'account' as const };
  await expect(life.startFreshOnThisDevice(stores, options)).rejects.toThrow(life.StartFreshRefusal);
  const checks = vi.spyOn(stores, 'unbackedEvents').mockResolvedValueOnce({ pending: 0, deviceOnly: 0 })
    .mockResolvedValueOnce({ pending: 1, deviceOnly: 0 });
  await expect(life.startFreshOnThisDevice(stores, options)).rejects.toThrow(life.StartFreshUnsyncedError);
  expect(checks).toHaveBeenCalledTimes(2);
  vi.spyOn(indexedDB, 'databases').mockRejectedValue(Error('inventory'));
  await expect(life.startFreshOnThisDevice(stores, options)).rejects.toThrow(life.StartFreshRefusal);
  expect(values.has(wipe)).toBe(false);
});

it('signed-out Start fresh ignores ordinary guest uploads, requires native denial before every delete including resume', async () => {
  const { life, fresh } = await setup();
  signedOut();
  const stores = fresh.browserDeviceStores();
  const checks = vi.spyOn(stores, 'unbackedEvents');
  const del = vi.spyOn(stores, 'deleteDatabase');
  let denied = true;
  bridge.mockImplementation(async request => {
    if (request.action === 'exclusive') return { ok: true, value: { held: true } };
    expect(request).toEqual({ v: 1, action: 'signOut', generation: 'second' });
    expect(values.has(wipe)).toBe(true);
    expect(del).not.toHaveBeenCalled();
    return denied ? { ok: false } : { ok: true, value: state };
  });
  await expect(life.startFreshOnThisDevice(stores, opts)).rejects.toThrow();
  expect(checks).toHaveBeenCalledTimes(2);
  await expect(life.resumeStartFreshOnThisDevice(stores)).rejects.toThrow();
  expect(values.has(wipe)).toBe(true);
  expect(del).not.toHaveBeenCalled();
  denied = false;
  await life.resumeStartFreshOnThisDevice(stores);
  expect(del).toHaveBeenCalled();
  expect(values.has(wipe)).toBe(false);
  expect(await indexedDB.databases()).toEqual([]);
});

it('a changed hint during the initial prompt needs a new offer, with no refusal or move note', async () => {
  const { life, ns, events } = await setup();
  await rejects(life.transitionAccountLocalState(A, { prompt: () => {
    state.accountHint = 'x…@example.invalid';
    return true;
  } }), 'changed');
  expect(ns.getActiveAccountId()).toBe('anonymous');
  expect(values.has(journal)).toBe(false);
  expect(values.has(ns.anonymousClaimDismissedStorageKey(A))).toBe(false);
  expect(await events.loadAllRaw()).toHaveLength(1);
});

it('askAgain resumes a verified note without holding the lock over a question', async () => {
  const { life, events } = await setup();
  const write = storage.setItem;
  let once = true;
  vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
    if (key === real && once) { once = false; throw Error('failed'); }
    write(key, value);
  });
  const askAgain = vi.fn(async () => {
    expect(await life.installedMoveStatus()).toBe('move-failed');
    return true;
  });
  await life.transitionAccountLocalState(A, { prompt: yes, askAgain });
  expect(askAgain).toHaveBeenCalledWith('progress', true);
  expect(values.has(journal)).toBe(false);
  expect(await events.loadAllRaw()).toHaveLength(1);
});

it('a failed account database read blocks Start fresh before the marker', async () => {
  const { life, fresh } = await setup();
  signedOut();
  const db = await openDB(dbName(B), 1, { upgrade(db) { db.createObjectStore('events'); } });
  db.close();
  await expect(life.startFreshOnThisDevice(fresh.browserDeviceStores(), opts)).rejects.toThrow(life.StartFreshRefusal);
  expect(values.has(wipe)).toBe(false);
  expect((await indexedDB.databases()).map(x => x.name)).toContain(dbName(B));
});

it('a successful offline account wipe signs out before deleting even one database', async () => {
  const { life, open, fresh } = await setup(false);
  state.phase = 'offline';
  await open();
  const stores = fresh.browserDeviceStores();
  const signOut = vi.spyOn(stores, 'signOutLocally');
  const del = vi.spyOn(stores, 'deleteDatabase');
  bridge.mockImplementation(async request => {
    if (request.action === 'exclusive') return { ok: true, value: { held: true } };
    expect(values.has(wipe)).toBe(true);
    signedOut();
    return { ok: true, value: state };
  });
  await life.startFreshOnThisDevice(stores, { ...opts, shownMode: 'account' });
  expect(signOut).toHaveBeenCalledBefore(del);
  expect(values.has(wipe)).toBe(false);
});

it('rejects a namespace change during the initial lock before asking or moving', async () => {
  const { life, ns } = await setup();
  bridge.mockImplementationOnce(async () => {
    ns.setActiveAccountId(B);
    return { ok: true, value: { held: true } };
  });
  const prompt = vi.fn(yes);
  await rejects(life.transitionAccountLocalState(A, { prompt }), 'changed');
  expect(prompt).not.toHaveBeenCalled();
  expect(values.has(journal)).toBe(false);
  expect(ns.getActiveAccountId()).toBe(B);
});

it('Settings reports an owed move or broken note even without a cached selection', async () => {
  const { life, open } = await setup();
  await open();
  values.set(journal, JSON.stringify({ v: 1, begun: 'claim', account: B }));
  await rejects(life.moveInstalledGuest(A, yes), 'move-failed');
  values.set(journal, '{');
  await rejects(life.moveInstalledGuest(A, yes), 'storage');
  expect(values.get(journal)).toBe('{');
});

it.each([false, true])('opens A after an earlier No and defers the guest lesson (expired=%s)', async expired => {
  const { life, ns, events, review } = await setup();
  const refusal = ns.anonymousClaimDismissedStorageKey(A);
  await life.transitionAccountLocalState(A, { prompt: () => false });
  const earlier = storage.getItem(refusal);
  expect(earlier).not.toBeNull();
  const own = await review('account only');
  signedOut();
  await life.transitionAccountLocalState('anonymous');
  await review('new guest work');
  const before = await events.loadAllRaw();
  const checkpoint = {
    status: 'active', accountId: 'anonymous', mode: 'guided',
    expiresAt: expired ? 1 : Date.now() + 60_000, state: { outbox: [{ answer: 'waiting' }] },
  };
  await slot(checkpoint);
  Object.assign(state, { account: A, accountHint: hint, phase: 'connected', generation: 'reconnected' });
  const prompt = vi.fn(yes);
  await life.transitionAccountLocalState(A, { prompt });
  expect(ns.getActiveAccountId()).toBe(A);
  expect(await events.loadAllRaw()).toEqual([own]);
  expect(await life.installedMoveStatus()).toBe('unfinished');
  expect(prompt).not.toHaveBeenCalled();
  expect(storage.getItem(refusal)).toBe(earlier);
  expect(values.has(journal)).toBe(false);
  const db = await openDB(guest);
  try {
    expect(await db.getAll('events')).toEqual(before);
    expect(await db.get('sessionCheckpoints', 'lesson')).toStrictEqual({ key: 'lesson', checkpoint });
  } finally { db.close(); }
});
