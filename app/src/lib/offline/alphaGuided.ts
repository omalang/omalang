import { binding, check, decode, fresh, privateGuided, verifiedBytes, type Binding } from "../alphaBinding";
import { CURATED_COUNTS } from "../curatedLessons";
import { createCapGuard, type CapGuard } from "./capGuard";
import { dropRow } from "./ledger";

type Options = {
  guard?: Pick<CapGuard, "admitWrite" | "noteWritten">;
  allowed?: () => boolean;
  signal?: AbortSignal;
};

const url = (path: string) => new URL(path, location.origin).href;
const marker = () => url("/.omalang-guided-complete");
const markerText = (b: Binding) => JSON.stringify([b.generation, b.members]);
const pending = new Map<string, Promise<unknown>>();

async function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) return await navigator.locks.request(key, work);
  const next = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  pending.set(key, next);
  return next.finally(() => { if (pending.get(key) === next) pending.delete(key); });
}

async function verify(cache: Cache, b: Binding, committed: boolean) {
  if (committed) check(await (await cache.match(marker()))?.text() === markerText(b));
  const bytes = await Promise.all(b.members.map(async m => verifiedBytes(await cache.match(url(m.path)), m)));
  // Keep the ordinary download manager independent of the lesson runtime.
  const { parseGuidedPack } = await import("../guidedPack");
  const pack = parseGuidedPack(decode(bytes[0]));
  check(pack.language === b.language && pack.courseVersion === b.row.course_version && pack.schema === b.row.schema);
  if (b.language === "sv") {
    const { parseGuidedCardFaces, resolveGuidedCardFaces } = await import("../guidedCardFace");
    const table = parseGuidedCardFaces(decode(bytes[1]));
    check(CURATED_COUNTS.includes(pack.lessons.length) && table.lessons.length === pack.lessons.length);
    pack.lessons.forEach((lesson, i) => {
      check(lesson.ordinal === i + 1 && resolveGuidedCardFaces(table, {
        language: "sv", lesson, required: true, contentVersion: pack.courseVersion,
        cardIds: [...lesson.preloadCardIds, ...lesson.glossCardIds],
      }).ok);
    });
  }
  check(binding(b.language).generation === b.generation);
  return bytes;
}

async function clear(b: Binding) {
  await caches.delete(b.generation);
  await Promise.all([...b.members.map(m => m.path), "complete"].map(path => dropRow(b.generation + path)));
}

export async function read(language: string) {
  const b = binding(language);
  return exclusive(b.generation, async () => {
    check(await caches.has(b.generation));
    return verify(await caches.open(b.generation), b, true);
  });
}

export async function install(language: string, version: string, options: Options = {}) {
  const b = binding(language);
  check(version === b.row.course_version);
  const active = () => {
    options.signal?.throwIfAborted();
    check(options.allowed?.() !== false && binding(language).generation === b.generation);
  };
  const guard = options.guard ?? createCapGuard();
  // The course can't open without its predecessor's files, so a download is complete only when this device has them too.
  const keepPredecessor = async () => {
    const { inventory, predecessorFiles, sealedFile } = await import("../simpleTreeInventory");
    const auth = inventory(language);
    for (const name of predecessorFiles(auth)) {
      active();
      check((await sealedFile(auth!, name, path => fresh(path, options.signal))).stored);
    }
  };
  await exclusive(b.generation, async () => {
    if (await caches.has(b.generation)) {
      const whole = await verify(await caches.open(b.generation), b, true).then(() => true, () => false);
      if (whole) return keepPredecessor();
      await clear(b);
    }
    active();
    const cache = await caches.open(b.generation);
    const store = async (path: string, bytes: ArrayBuffer, key: string) => {
      active();
      check((await guard.admitWrite("content", bytes.byteLength)).ok);
      await cache.put(path, new Response(bytes, { headers: { "content-type": "application/json" } }));
      await guard.noteWritten("content", b.generation + key, bytes.byteLength,
        [{ key: version, component: "lessons" }], { lang: language, group: b.generation });
    };
    try {
      for (const m of b.members) {
        active();
        const bytes = await verifiedBytes(await fresh(m.path, options.signal), m);
        await store(url(m.path), bytes, m.path);
      }
      await verify(cache, b, false);
      await keepPredecessor();
      await store(marker(), new TextEncoder().encode(markerText(b)).buffer, "complete");
      active();
      await verify(cache, b, true);
      active();
    } catch (error) {
      await clear(b);
      throw error;
    }
  });
}

export async function remove(language: string) {
  const b = binding(language);
  await exclusive(b.generation, () => clear(b));
}

export function companion(options: Options) {
  if (!privateGuided()) return;
  return {
    install: (lang: string, version: string, signal: AbortSignal) => install(lang, version, { ...options, signal }),
    remove,
    size: (lang: string, version: string) => {
      const b = binding(lang);
      check(version === b.row.course_version);
      return b.members.reduce((n, m) => n + m.length, 0);
    },
    ready: async (lang: string, version: string) => {
      try {
        if (version !== binding(lang).row.course_version || !await read(lang)) return false;
        const { inventory, predecessorStored } = await import("../simpleTreeInventory");
        return await predecessorStored(inventory(lang));
      }
      catch { return false; }
    },
  };
}
