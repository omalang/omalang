import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PROGRESS_EPOCH_FLOOR } from './progressBoundary';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const guest = 'language-app-events';
const dbName = (account: string) => guest + ':omalang:' + account;
const journal = 'polku-guest-move-v1:omalang';
const claimed = 'polku-anonymous-events-claimed:omalang';
const path = 'polku-last-pathway:fi';
const course = 'omalang-course-continuity';
const lang = 'language-app-language';
const suffix = ':omalang:' + A;
const state = { account: A, accountHint: 'a…@example.invalid' as string | null, phase: 'offline', device: 'device', generation: 'first' };
vi.mock('./installedConnection', () => ({
  isInstalled: () => true, subscribe: vi.fn(), snapshot: () => state, bound: () => ({ ...state }),
  current: (b: typeof state) => b.account === state.account && b.generation === state.generation,
  message: (code: string) => code, call: async () => ({ ok: true, value: { held: true } }),
}));

const id = (n: number) => String(n).padStart(26, '0');
const review = { type: 'review', id: id(3), device: 'origin', lang: 'fi', concept: 'after', mode: 'typed', rating: 3,
  ts: '2026-12-03T00:00:00.000Z', synced: true };
const reset = { type: 'progress_reset', lang: 'fi', id: id(2), device: 'origin', ts: '2026-12-02T00:00:00.000Z' };
const hidden = { ...review, id: id(1), ts: '2026-12-01T00:00:00.000Z' };
const saved = { type: 'report_error', device: 'origin', id: id(4), ts: review.ts,
  payload: { reason: 'wrong', details: { local: 'private' } } };
const stale = { ...review, id: id(5), type: 'checkpoint_seen', lake_key: 'fi|old|one' };
const goal = { ...stale, id: id(6), lake_key: 'fi|' + reset.ts + '|two' };
const remote = { ...reset, id: id(7), device: 'remote', ts: '2026-12-04T00:00:00.000Z', synced: true };
const slot = { key: 'finished', checkpoint: { status: 'completed', state: { outbox: [] }, accountId: 'anonymous' } };
const old = { key: 'quarantine:old:one', quarantinedFrom: 'old', quarantined: { keep: true } };
const proof = { owner: 'anonymous', evidence: [1, 2] };
const proofKey = ['omalang', 'anonymous', 'epoch'];
const history = JSON.stringify(['anonymous', 'fi', 'epoch']);
const waiting = { key: 'waiting', checkpoint: { status: 'active', state: { outbox: [{ answer: 'pending' }] } } };
const values = new Map<string, string>();
let stop = '';
let dead = false;
let writes: string[] = [];
function live() { if (dead) throw Error('process stopped'); }
function committed(label: string) {
  writes.push(label);
  if (label === stop) dead = true;
}
const storage = {
  clear: () => values.clear(), get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null,
  getItem(key: string) { live(); return values.get(key) ?? null; },
  setItem(key: string, value: string) {
    live();
    values.set(key, value);
    committed('put ' + key);
  },
  removeItem(key: string) {
    live();
    if (values.delete(key)) committed('remove ' + key);
  },
};

async function load() {
  const life = await import('./accountLocalState');
  const events = await import('./events');
  const ns = await import('./localNamespace');
  return { life, events, ns };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_POLKU_PRODUCT', 'omalang');
  vi.stubEnv('NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES', 'fi,sv');
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('window', { localStorage: storage });
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('network'); }));
  const original = IDBDatabase.prototype.transaction;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function(this: IDBDatabase, ...args) {
    live();
    const tx = original.apply(this, args);
    if (tx.mode === 'readwrite') tx.addEventListener('complete', () => committed('commit ' + this.name));
    return tx;
  });
});

afterEach(async () => {
  dead = false;
  await (await import('./events')).closeEventStore();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function using(name: string, fn: (db: Awaited<ReturnType<typeof openDB>>) => Promise<void>) {
  const db = await openDB(name);
  try { await fn(db); } finally { db.close(); }
}

async function setup(savedOnly = false) {
  vi.stubGlobal('indexedDB', new IDBFactory());
  values.clear();
  stop = '';
  dead = false;
  Object.assign(state, { account: A, accountHint: 'a…@example.invalid', generation: 'first' });
  const api = await load();
  const { ns, events } = api;
  for (const owner of ['anonymous', A, B]) {
    ns.setActiveAccountId(owner);
    await events.loadAllRaw();
    await events.closeEventStore();
  }
  await using(guest, async db => {
    for (const event of savedOnly ? [hidden, reset, saved] : [hidden, reset, review, saved, stale, goal]) await db.add('events', event);
    for (const row of [slot, old, ...(savedOnly ? [waiting] : [])]) await db.add('sessionCheckpoints', row);
    await db.add('svCheckedProofs', proof, proofKey);
    await db.put('syncCursor', '45', 'local');
    await db.put('syncDeferred', { instance: 'omalang', ulid: 'local' });
  });
  await using(dbName(A), async db => { await db.add('events', remote); });
  await using(dbName(B), async db => {
    await db.add('events', { ...review, id: id(8), device: 'B', synced: false });
    await db.add('sessionCheckpoints', waiting);
  });
  const db = await openDB(course, 1, { upgrade(db) { db.createObjectStore('history'); } });
  await db.put('history', 'guest history', history);
  db.close();
  values.set(path, 'one');
  values.set('language-app-device-id', 'origin');
  values.set('beginner-path-state', 'guest');
  values.set('beginner-path-state' + suffix, 'existing');
  ns.setActiveAccountId(A);
  expect(await api.life.installedMoveStatus()).toBe(savedOnly ? 'saved' : 'progress');
  writes = [];
  return api;
}

async function assertStores(savedOnly: boolean, copied: boolean, retired: boolean, cleaned: boolean) {
  await using(guest, async db => {
    expect(db.version).toBe(6);
    expect(db.objectStoreNames.length).toBe(5);
    expect(await db.getAll('events')).toEqual(savedOnly ? [hidden, reset, ...(!retired ? [saved] : [])]
      : retired ? [] : [hidden, reset, review, saved, stale, goal]);
    const slots = await db.getAll('sessionCheckpoints');
    expect(slots).toContainEqual(old);
    expect(slots).toContainEqual(retired && !savedOnly
      ? { key: expect.stringMatching(/^quarantine:finished:/), quarantinedFrom: slot.key, quarantined: slot } : slot);
    expect(slots).toHaveLength(savedOnly ? 3 : 2);
    if (savedOnly) expect(slots).toContainEqual(waiting);
    expect(await db.getAllKeys('svCheckedProofs')).toEqual([retired && !savedOnly ? ['retired-v1', ...proofKey] : proofKey]);
    expect(await db.getAll('svCheckedProofs')).toEqual([proof]);
    expect(await db.getAll('syncCursor')).toEqual(['45']);
    expect(await db.count('syncDeferred')).toBe(1);
  });
  await using(dbName(A), async db => {
    const moved = savedOnly ? [saved] : [review, saved, { ...goal, lake_key: 'fi|' + PROGRESS_EPOCH_FLOOR + '|two' }];
    expect(await db.getAll('events')).toEqual([...(copied ? moved.map(ev => ({ ...ev, synced: false })) : []), remote]);
    for (const store of ['syncCursor', 'syncDeferred', 'svCheckedProofs', 'sessionCheckpoints']) expect(await db.count(store)).toBe(0);
  });
  await using(dbName(B), async db => {
    expect(await db.getAll('events')).toEqual([{ ...review, id: id(8), device: 'B', synced: false }]);
    expect(await db.getAll('sessionCheckpoints')).toEqual([waiting]);
  });
  await using(course, async db => { expect(await db.get('history', history)).toBe(cleaned ? undefined : 'guest history'); });
  expect(values.get('language-app-device-id')).toBe('origin');
  expect(values.get('beginner-path-state' + suffix)).toBe('existing');
}

for (const savedOnly of [false, true]) {
  const stages = ['put ' + journal, 'put ' + lang, 'put language-app-course-state' + suffix, 'put ' + lang + suffix,
    'put ' + path + suffix, 'commit ' + dbName(A), 'commit ' + guest,
    ...savedOnly ? [] : ['commit ' + course, 'put ' + claimed, 'remove ' + path], 'remove ' + journal];
  it.each([A, B])('death after each durable write (' + (savedOnly ? 'saved only' : 'full') + '), reopen twice as %s', async account => {
    for (const stage of stages) {
      const { life } = await setup(savedOnly);
      stop = stage;
      await life.moveInstalledGuest(A, () => true).catch(error => expect(error).toBeInstanceOf(life.InstalledMoveError));
      expect(writes, stage).toEqual(stages.slice(0, stages.indexOf(stage) + 1));
      expect(dead).toBe(true);
      dead = false;
      stop = '';
      expect(values.has(journal)).toBe(stage !== 'remove ' + journal);
      if (values.has(journal)) expect(JSON.parse(values.get(journal)!)).toEqual(savedOnly
        ? { v: 1, begun: 'claim-only', account: A, only: [saved.id] } : { v: 1, begun: 'claim', account: A });
      await assertStores(savedOnly, writes.includes('commit ' + dbName(A)), writes.includes('commit ' + guest), writes.includes('commit ' + course));
      expect(values.has(path)).toBe(!writes.includes('remove ' + path));
      for (let turn = 0; turn < 2; turn++) {
        vi.resetModules();
        Object.assign(state, { account, accountHint: null, generation: 'reopened-' + turn });
        const reopened = await load();
        await reopened.life.transitionAccountLocalState(account);
        await assertStores(savedOnly, true, true, !savedOnly);
        expect(values.has(journal)).toBe(false);
        expect(values.has(claimed)).toBe(!savedOnly);
        expect(values.has(path)).toBe(savedOnly);
        expect(values.get(path + suffix)).toBe('one');
        expect(reopened.ns.getActiveAccountId()).toBe(account);
        await reopened.events.closeEventStore();
      }
    }
  }, 30000);
}

it('keeps equal duplicates with their flags and compares private nested data before deleting', async () => {
  const { life, events } = await setup();
  const duplicate = { ...saved, synced: true, quarantined: { reason: 'held' },
    payload: { details: { local: 'private' }, reason: 'wrong' } };
  await using(dbName(A), async db => { await db.add('events', duplicate); });
  await life.moveInstalledGuest(A, () => true);
  expect((await events.loadAllRaw()).find(ev => ev.id === saved.id)).toEqual(duplicate);
  expect((await events.loadEventLog()).progressResets).toEqual([remote]);
  expect((await events.loadUnsynced()).map(ev => ev.id)).not.toContain(saved.id);
});

it.each([false, true])('aborts on a different logical duplicate, saved only=%s', async savedOnly => {
  const { life } = await setup(savedOnly);
  await using(dbName(A), async db => {
    await db.add('events', { ...saved, payload: { ...saved.payload, details: { local: 'different' } } });
  });
  await expect(life.moveInstalledGuest(A, () => true)).rejects.toMatchObject({ code: 'move-failed' });
  expect(values.has(journal)).toBe(true);
  await using(guest, async db => { expect(await db.get('events', saved.id)).toEqual(saved); });
  await using(dbName(A), async db => { expect(await db.get('events', review.id)).toBeUndefined(); });
});

it.each(['quota', 'readback', 'changed snapshot', 'owner lost'])('retains the source on %s', async failure => {
  const { life } = await setup();
  const add = IDBObjectStore.prototype.add;
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function(this: IDBObjectStore, ...args) {
    if (failure === 'quota' && this.transaction.db.name === dbName(A)) throw new DOMException('full', 'QuotaExceededError');
    return add.apply(this, args);
  });
  const get = IDBObjectStore.prototype.get;
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function(this: IDBObjectStore, key) {
    if (this.transaction.db.name === dbName(A) && this.transaction.mode === 'readonly') {
      if (failure === 'readback') return get.call(this, 'missing');
      if (failure === 'owner lost') state.generation = 'lost';
    }
    return get.call(this, key);
  });
  const getAll = IDBObjectStore.prototype.getAll;
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function(this: IDBObjectStore, ...args) {
    if (failure === 'changed snapshot' && this.transaction.mode === 'readwrite' && this.name === 'events') return getAll.call(this, 'none');
    return getAll.apply(this, args);
  });
  await expect(life.moveInstalledGuest(A, () => true)).rejects.toMatchObject({ code: failure === 'owner lost' ? 'changed' : 'move-failed' });
  await using(guest, async db => { expect(await db.get('events', review.id)).toEqual(review); });
  expect(values.has(journal)).toBe(true);
  expect(values.has(path)).toBe(true);
});

it.each([A, B])('first account database creation and registry interruption recover twice as %s', async account => {
  const registry = 'polku-event-databases-v1';
  for (const stage of ['put ' + registry, 'created target']) {
    const { life } = await setup();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(dbName(A));
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    values.set(registry, JSON.stringify([guest, dbName(B)]));
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
      live();
      const request = open(name, version);
      if (name === dbName(A)) request.addEventListener('upgradeneeded', () => {
        request.transaction!.addEventListener('complete', () => committed('created target'));
      });
      return request;
    });
    stop = stage;
    await expect(life.moveInstalledGuest(A, () => true)).rejects.toBeInstanceOf(life.InstalledMoveError);
    expect(dead).toBe(true);
    dead = false;
    stop = '';
    expect(values.has(journal)).toBe(true);
    expect(JSON.parse(values.get(registry)!)).toContain(dbName(A));
    expect((await indexedDB.databases()).some(db => db.name === dbName(A))).toBe(stage === 'created target');
    await using(guest, async db => {
      expect(await db.count('events')).toBe(6);
      expect(await db.get('sessionCheckpoints', slot.key)).toEqual(slot);
      expect(await db.get('svCheckedProofs', proofKey)).toEqual(proof);
    });
    expect(values.get(path)).toBe('one');
    for (let turn = 0; turn < 2; turn++) {
      vi.resetModules();
      Object.assign(state, { account, accountHint: null, generation: 'cold-' + turn });
      const reopened = await load();
      await reopened.life.transitionAccountLocalState(account);
      await using(dbName(A), async db => {
        const events = await db.getAll('events');
        expect(events.map(ev => ev.id)).toEqual([review.id, saved.id, goal.id]);
        expect(events.every(ev => ev.synced === false)).toBe(true);
        expect(await db.count('sessionCheckpoints')).toBe(0);
      });
      await using(dbName(B), async db => {
        expect(await db.getAllKeys('events')).toEqual([id(8)]);
        expect(await db.get('sessionCheckpoints', waiting.key)).toEqual(waiting);
      });
      await using(guest, async db => {
        expect(await db.count('events')).toBe(0);
        expect(await db.get('svCheckedProofs', ['retired-v1', ...proofKey])).toEqual(proof);
      });
      expect(values.has(path)).toBe(false);
      expect(values.has(journal)).toBe(false);
      await reopened.events.closeEventStore();
    }
  }
});

const nextProof = { owner: 'anonymous', evidence: [3, 4] };
const nextReview = { ...review, id: id(9), lang: 'sv', concept: 'second guest', synced: false };
const retiredKey = ['retired-v1', ...proofKey];

function identify(account: string, generation: string, consent = false) {
  Object.assign(state, {
    generation, account: account === 'anonymous' ? null : account,
    phase: account === 'anonymous' ? 'guest' : 'offline',
    accountHint: consent ? (account === A ? 'a…@example.invalid' : 'b…@example.invalid') : null,
  });
}

async function secondRound(target: string) {
  identify(A, 'first', true);
  const api = await setup();
  await api.life.moveInstalledGuest(A, () => true);
  identify('anonymous', 'signed-out');
  await api.life.transitionAccountLocalState('anonymous');
  await using(guest, async db => {
    expect(await db.get('svCheckedProofs', retiredKey)).toEqual(proof);
    await db.add('svCheckedProofs', nextProof, proofKey);
    await db.add('events', nextReview);
    await db.add('sessionCheckpoints', slot);
  });
  await using(course, async db => { await db.put('history', 'second history', history); });
  values.set(path, 'two');
  identify(target, 'second', true);
  writes = [];
  return api;
}

async function checkSecond(target: string, copied: boolean, retired: boolean, cleaned: boolean) {
  await using(guest, async db => {
    expect(await db.getAll('events')).toEqual(retired ? [] : [nextReview]);
    const keys = await db.getAllKeys('svCheckedProofs');
    expect(keys).toHaveLength(2);
    expect(await db.get('svCheckedProofs', retiredKey)).toEqual(proof);
    if (retired) {
      expect(keys[0]).toEqual(retiredKey);
      expect(keys[1]).toEqual([...retiredKey, expect.any(String)]);
      expect(await db.get('svCheckedProofs', proofKey)).toBeUndefined();
      expect(await db.get('svCheckedProofs', keys[1])).toEqual(nextProof);
    } else {
      expect(await db.get('svCheckedProofs', proofKey)).toEqual(nextProof);
    }
    const rows = await db.getAll('sessionCheckpoints');
    expect(rows).toContainEqual(old);
    expect(rows).toHaveLength(3);
    expect(rows.filter(row => row.quarantinedFrom === slot.key)).toHaveLength(retired ? 2 : 1);
    expect(await db.get('sessionCheckpoints', slot.key)).toEqual(retired ? undefined : slot);
  });
  for (const owner of [A, B]) {
    await using(dbName(owner), async db => {
      const first = owner === A ? [review.id, saved.id, goal.id, remote.id] : [id(8)];
      const received = copied && owner === target;
      expect(await db.getAllKeys('events')).toEqual(received ? [...first, nextReview.id] : first);
      expect(await db.get('events', nextReview.id)).toEqual(received ? nextReview : undefined);
      expect(await db.count('svCheckedProofs')).toBe(0);
      expect(await db.getAll('sessionCheckpoints')).toEqual(owner === B ? [waiting] : []);
    });
  }
  await using(course, async db => {
    expect(await db.get('history', history)).toBe(cleaned ? undefined : 'second history');
  });
}

async function checkAllOpen(api: Awaited<ReturnType<typeof load>>, target: string) {
  for (const account of [A, B, 'anonymous']) {
    identify(account, 'open-' + account);
    await api.life.transitionAccountLocalState(account);
    expect(api.ns.getActiveAccountId()).toBe(account);
    expect((await api.events.loadAllRaw()).some(ev => ev.id === nextReview.id)).toBe(account === target);
    expect(values.has(journal)).toBe(false);
  }
  await api.events.closeEventStore();
}

for (const target of [A, B]) {
  const route = target === A ? 'A then A' : 'A then B';
  const stages = [
    'put ' + journal,
    ...(target === A ? [] : ['language-app-course-state', lang, 'beginner-path-state', path].map(k => 'put ' + k + ':omalang:' + B)),
    'commit ' + dbName(target), 'commit ' + guest, 'commit ' + course, 'put ' + claimed, 'remove ' + path, 'remove ' + journal,
  ];

  it('repeated proof key survives two guest moves, ' + route, async () => {
    const api = await secondRound(target);
    await api.life.transitionAccountLocalState(target, { prompt: () => true });
    expect(writes).toEqual(stages);
    await checkSecond(target, true, true, true);
    await checkAllOpen(api, target);
  });

  it.each([A, B, 'anonymous'])('repeated proof key, ' + route + ', death after each second move write, reopen twice as %s', async account => {
    for (const stage of stages) {
      const { life } = await secondRound(target);
      stop = stage;
      await life.transitionAccountLocalState(target, { prompt: () => true })
        .catch(error => expect(error).toBeInstanceOf(life.InstalledMoveError));
      expect(writes, stage).toEqual(stages.slice(0, stages.indexOf(stage) + 1));
      expect(dead).toBe(true);
      dead = false;
      stop = '';
      expect(values.has(journal)).toBe(stage !== 'remove ' + journal);
      if (values.has(journal)) expect(JSON.parse(values.get(journal)!)).toEqual({ v: 1, begun: 'claim', account: target });
      expect(values.has(path)).toBe(!writes.includes('remove ' + path));
      await checkSecond(target, writes.includes('commit ' + dbName(target)), writes.includes('commit ' + guest), writes.includes('commit ' + course));
      for (let turn = 0; turn < 2; turn++) {
        vi.resetModules();
        identify(account, 'reopen-' + turn);
        const api = await load();
        await api.life.transitionAccountLocalState(account);
        expect(api.ns.getActiveAccountId()).toBe(account);
        expect(values.has(journal)).toBe(false);
        expect(values.has(path)).toBe(false);
        await checkSecond(target, true, true, true);
        await api.events.closeEventStore();
      }
    }
  }, 30000);
}

it('repeated proof key recovers the old locked state on an ordinary signed-out boot', async () => {
  await secondRound(B);
  // The target already committed, then the duplicate key aborted the entire source transaction.
  values.set(journal, JSON.stringify({ v: 1, begun: 'claim', account: B }));
  await using(dbName(B), async db => { await db.add('events', nextReview); });
  await checkSecond(B, true, false, false);
  vi.resetModules();
  identify('anonymous', 'cold');
  const api = await load();
  await api.life.transitionAccountLocalState('anonymous');
  expect(values.has(journal)).toBe(false);
  await checkSecond(B, true, true, true);
  await checkAllOpen(api, B);
});
