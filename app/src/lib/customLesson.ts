/**
 * "Learn now" custom lesson: a
 * per-language staging queue OUTSIDE the curriculum tree, fed from search
 * hits. Event-sourced like everything else — custom_add / custom_remove
 * events in the append-only log (src/lib/events.ts), derived here by replay.
 *
 * Replay rule (plan revision 10): events in (ts, id) order, LAST event per
 * nid wins; the derived ordered list is the insertion order of the WINNING
 * adds (a re-add after a remove moves the nid to the end). NEVER
 * alphabetized — insertion order is the display and session order.
 *
 * Auto-leave (plan revision 2): a nid ALSO leaves the derived list when it
 * has a REPLAYABLE review event (scheduler.ts isReplayableEvent — no
 * gauntlet-step flag, valid grade) with ts AFTER its latest custom_add.
 * Graduating a member out of a Learn session (or reviewing it anywhere)
 * empties it out of the queue; mere prior exposure BEFORE the add does not
 * evict. The lesson is a staging queue, not a permanent home — concepts
 * keep living in their tree lessons for review history.
 *
 * FSRS identity: nids are shared with tree lessons, so custom sessions read
 * and write the exact same per-(nid, lang) scheduling state by construction.
 */

import { ownedTriples, teachingKey, senseKey, playerMember } from "./teaching";
import {
  loadAll,
  loadCustomEvents,
  getEventLanguage,
  type CustomAddSource,
} from "./events";
import { isLegacyNotionKey, isReplayableEvent, progressEpoch, retiredLegacyKeysSettled } from "./scheduler";
import {
  loadChunk,
  customSessionId,
  readingSessionId,
  parseMissedSessionId,
  type ContentIndex,
  type ChunkFile,
  type LanguageCode,
  type Lesson,
  type LessonMeta,
  type LessonMember,
  type MemberTriple,
} from "./content";

/** Where a nid lives in the content tree, resolved from index m-triples
 *  (plan revision 4: search.json is NOT needed to start a session). */
export interface NidLocation {
  meta: LessonMeta;
  triple: MemberTriple;
}

export type LearnNowIdentity =
  | {
      basis: "explicit";
      language: string;
      version: string;
      nid: string;
      notionId: string;
      en: string;
      npos: string;
    }
  | {
      basis: "fallback";
      language: string;
      version: string;
      nid: string;
      en: string;
      npos: string;
    };

export interface NidHydrationCheck {
  ok: boolean;
  reason?: string;
  member?: LessonMember;
}

/**
 * Verify the actual nid-based queue hydration path against the selected
 * display identity. This intentionally calls hydrateNids unchanged: the
 * check protects Search's availability claim without changing event bytes or
 * queue semantics.
 */
export async function checkNidHydrationIdentity(
  index: ContentIndex,
  nid: string,
  expected: LearnNowIdentity,
  loadChunkFn?: (subunit: string) => Promise<ChunkFile>
): Promise<NidHydrationCheck> {
  if (
    expected.language !== index.language ||
    expected.version !== index.version ||
    expected.nid !== nid
  ) {
    return { ok: false, reason: "content identity changed" };
  }
  let members: LessonMember[];
  try {
    // An explicit identity names its meaning, which the queue stores with the
    // add (custom_add.notion), so hydration can pick that placement.
    const notions =
      expected.basis === "explicit"
        ? new Map([[nid, expected.notionId]])
        : undefined;
    members = await hydrateNids(index, [nid], loadChunkFn, notions);
  } catch {
    return { ok: false, reason: "Learn now hydration failed" };
  }
  const member = members.length === 1 ? members[0] : undefined;
  if (!member) return { ok: false, reason: "Learn now placement unavailable" };
  if (member.nid !== nid || member.en !== expected.en) {
    return { ok: false, reason: "Learn now cannot retain this meaning" };
  }
  if (expected.basis === "explicit") {
    if (
      typeof member.notion_id !== "string" ||
      member.notion_id.length === 0 ||
      member.notion_id !== expected.notionId ||
      typeof member.realization_id !== "string" ||
      member.realization_id !== nid ||
      (typeof member.npos === "string" ? member.npos : member.npos ?? "") !==
        expected.npos
    ) {
      return { ok: false, reason: "Learn now cannot retain this meaning" };
    }
  } else {
    const memberNpos =
      typeof member.npos === "string" ? member.npos : member.npos == null ? "" : null;
    if (memberNpos === null || memberNpos !== expected.npos) {
      return { ok: false, reason: "Learn now cannot retain this meaning" };
    }
  }
  return { ok: true, member };
}

const locationCache = new WeakMap<ContentIndex, Map<string, NidLocation>>();

/** nid -> (lesson meta, m-triple) map over the whole index. First lesson
 *  containing the nid wins (nids can repeat across overlapping lessons —
 *  any location resolves to the same chunk member content). */
export function buildNidLocationMap(index: ContentIndex): Map<string, NidLocation> {
  const cached = locationCache.get(index);
  if (cached) return cached;
  const map = new Map<string, NidLocation>();
  for (const meta of [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ]) {
    for (const triple of ownedTriples(meta)) {
      const key = teachingKey(index,triple);
      if (!map.has(key)) map.set(key, { meta, triple });
    }
  }
  locationCache.set(index, map);
  return map;
}

/** Every lesson placing each nid, in index order (bonus and supplemental
 *  last). A word with several meanings sits in different lessons, and each
 *  placement's chunk member carries its own notion_id. */
function buildNidPlacementsMap(index: ContentIndex): Map<string, LessonMeta[]> {
  const map = new Map<string, LessonMeta[]>();
  for (const meta of [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ]) {
    for (const triple of meta.m) {
      const list = map.get(triple[0]);
      if (!list) map.set(triple[0], [meta]);
      else if (list[list.length - 1] !== meta) list.push(meta);
    }
  }
  return map;
}

/**
 * Resolve an ordered nid selection through the versioned chunk path.
 * Only sub-units containing requested, still-indexed nids are loaded; missing
 * members are skipped so a stale preview cannot crash after a content deploy.
 *
 * `notions` (optional) asks for a particular meaning of a nid: the first
 * placement whose member carries that notion_id. Only those nids load any
 * further sub-units, and only until the meaning is found; a meaning no longer
 * placed falls back to the first placement, as a nid without one does.
 */
export async function hydrateNids(
  index: ContentIndex,
  nids: readonly string[],
  loadChunkFn: (subunit: string) => Promise<ChunkFile> = (subunit) =>
    loadChunk(index.language as LanguageCode, subunit),
  notions?: ReadonlyMap<string, string>
): Promise<LessonMember[]> {
  const locations = buildNidLocationMap(index);
  if (index.library_tree) {
    const loaded=new Map<string,Promise<ChunkFile>>();
    const results=await Promise.all(nids.map(async nid=>{
      const meaning=notions?.get(nid);
      const hit=locations.get(nid) ?? (meaning ? locations.get(senseKey(index.language,meaning)) : undefined);
      if (!hit || (meaning && hit.triple[0]!==nid)) return;
      const {meta,triple}=hit;
      if (!loaded.has(meta.subunit)) loaded.set(meta.subunit,loadChunkFn(meta.subunit));
      const member=(await loaded.get(meta.subunit))?.lessons[meta.id]?.find(m=>m.nid===triple[0]);
      // Tree 3: a card is the same everywhere, so its number alone finds it.
      if (!member || (meaning && index.library_tree?.schema_version!==3 && member.notion_id!==meaning)) return;
      return meaning ? member : playerMember(index,meta,member);
    }));
    return results.filter((m): m is LessonMember=>!!m);
  }
  const present = nids.filter((nid) => locations.has(nid));
  const subunits = [
    ...new Set(present.map((nid) => locations.get(nid)!.meta.subunit)),
  ];
  const chunks = await Promise.all(subunits.map(loadChunkFn));
  const bySubunit = new Map(subunits.map((subunit, index) => [subunit, chunks[index]]));
  const memberIn = (chunk: ChunkFile | undefined, meta: LessonMeta, nid: string) =>
    chunk?.lessons[meta.id]?.find((candidate) => candidate.nid === nid);

  const chosen = new Map<string, LessonMember>();
  const wanted = notions ? present.filter((nid) => notions.has(nid)) : [];
  if (notions && wanted.length > 0) {
    const placements = buildNidPlacementsMap(index);
    const chunkFor = async (subunit: string): Promise<ChunkFile> => {
      const cached = bySubunit.get(subunit);
      if (cached) return cached;
      const loaded = await loadChunkFn(subunit);
      bySubunit.set(subunit, loaded);
      return loaded;
    };
    await Promise.all(
      wanted.map(async (nid) => {
        const notion = notions.get(nid);
        for (const meta of placements.get(nid) ?? []) {
          const member = memberIn(await chunkFor(meta.subunit), meta, nid);
          if (member && member.notion_id === notion) {
            chosen.set(nid, member);
            return;
          }
        }
      })
    );
  }

  const members: LessonMember[] = [];
  for (const nid of present) {
    const { meta } = locations.get(nid)!;
    const member = chosen.get(nid) ?? memberIn(bySubunit.get(meta.subunit), meta, nid);
    if (member) members.push(member);
  }
  return members;
}

/**
 * Derive the current language's "Learn now" list: ordered nids (insertion
 * order of winning adds, auto-leave applied). Reads the event log fresh on
 * every call — callers (Path/Home/Search mount, session resolve) are
 * infrequent relative to the log size, and staleness bugs cost more than
 * the read.
 */
export async function deriveCustomList(options?: {
  /**
   * Restrict to concepts staged from one place.
   *
   * The source is a property of the WINNING add, never of the whole nid's
   * history: a word found by search, dropped, and later met while reading
   * belongs to the reading list, because that is the add that put it back.
   * Removes carry no source and do not need one -- they delete the entry
   * whichever list it was in.
   *
   * Omit to get every staged concept. Learn now counts use learnNowCounts(index, "search").
   */
  source?: CustomAddSource;
  /**
   * Which language's staging list to derive. Defaults to the app's current
   * language, which is right for the Home and Search surfaces.
   *
   * It is NOT right for anything addressed by language. `reading:fi` names its
   * language in the id, and the reader files events under the SECTION's
   * language — so a Finnish word staged while the app sat on Swedish was
   * written correctly as `fi` and then never read back, leaving it in the log
   * with no way to reach it. The write path was given an explicit language and
   * the read path was not, which is exactly half a fix.
   */
  lang?: string;
}): Promise<string[]> {
  return (await deriveCustomStaging(options)).map(({ nid }) => nid);
}

/** A staged Learn now word and, when chosen in Search, its meaning. */
export interface CustomStagedEntry {
  nid: string;
  notion?: string;
}

/** deriveCustomList with each winning add's chosen meaning (custom_add.notion). */
export async function deriveCustomStaging(
  options?: Parameters<typeof deriveCustomList>[0]
): Promise<CustomStagedEntry[]> {
  const lang = options?.lang ?? getEventLanguage();
  const [events, epoch] = await Promise.all([
    loadCustomEvents(), // already (ts, id) sorted
    progressEpoch(lang),
  ]);

  // Last event per nid wins; Map insertion order = order of winning adds.
  // A re-add is delete+set so the nid moves to the END (fresh staging).
  // Pre-reset staging is cleared too: a
  // "Reset all progress" starts the "Learn now" queue empty like everything
  // else.
  const winningAddTs = new Map<string, string>();
  const winningAddSource = new Map<string, CustomAddSource>();
  const winningAddNotion = new Map<string, string>();
  for (const ev of events) {
    if ((ev.lang ?? null) !== lang) continue;
    if (ev.ts < epoch) continue;
    if (ev.type === "custom_add") {
      winningAddTs.delete(ev.concept);
      winningAddTs.set(ev.concept, ev.ts);
      // Treat entries written without a source as search results.
      winningAddSource.set(ev.concept, ev.source ?? "search");
      if (typeof ev.notion === "string" && ev.notion.length > 0) {
        winningAddNotion.set(ev.concept, ev.notion);
      } else winningAddNotion.delete(ev.concept);
    } else {
      winningAddTs.delete(ev.concept);
      winningAddSource.delete(ev.concept);
      winningAddNotion.delete(ev.concept);
    }
  }
  // On a v2 de/ru course a retired notion-ULID add names no card, so it is not staged.
  // The course format is asked for only when a staged key has that shape (lazy, as in the scheduler).
  if ((lang === "de" || lang === "ru") && [...winningAddTs.keys()].some(isLegacyNotionKey)) {
    const settled = retiredLegacyKeysSettled(lang);
    if (typeof settled === "boolean" ? settled : await settled) {
      for (const concept of [...winningAddTs.keys()]) {
        if (!isLegacyNotionKey(concept)) continue;
        winningAddTs.delete(concept);
        winningAddSource.delete(concept);
        winningAddNotion.delete(concept);
      }
    }
  }
  if (winningAddTs.size === 0) return [];

  // Auto-leave: any replayable review event AFTER the winning add evicts.
  const reviews = await loadAll();
  const left = new Set<string>();
  for (const ev of reviews) {
    const addTs = winningAddTs.get(ev.concept);
    if (addTs === undefined || ev.ts <= addTs) continue;
    if ((ev.lang ?? null) !== lang) continue;
    if (!isReplayableEvent(ev)) continue;
    left.add(ev.concept);
  }
  return [...winningAddTs.keys()]
    .filter(
      (nid) =>
        !left.has(nid) &&
        (!options?.source || winningAddSource.get(nid) === options.source)
    )
    .map((nid) => {
      const notion = winningAddNotion.get(nid);
      return notion ? { nid, notion } : { nid };
    });
}

/**
 * Resolve the virtual "custom:<lang>" session id to a full Lesson: derived
 * nid list -> index m-triples locate each nid's lesson/sub-unit -> chunk
 * fetches (deduped per sub-unit) -> members in derived-list order (NEVER
 * re-sorted). Returns undefined for an id that doesn't match the index's
 * language (e.g. a stale link after a language switch).
 *
 * theme uses the "__unit__" sentinel so the card chrome shows the session
 * TITLE ("Learn now") instead of a theme key — members span many themes,
 * exactly like unit sessions (see ReviewCard/GauntletCard).
 */
export async function resolveCustomSessionLesson(
  index: ContentIndex,
  id: string
): Promise<Lesson | undefined> {
  // The source distinguishes the two sessions. "custom:" keeps search-staged words.
  const staged =
    id === customSessionId(index.language)
      ? { source: "search" as const, title: "Learn now" }
      : id === readingSessionId(index.language)
        ? { source: "reader" as const, title: "Words from Reading" }
        : null;
  if (!staged) return undefined;

  // The INDEX's language, not the app's: the session id names its language
  // and must resolve to that language's list however the app is set.
  const entries = await deriveCustomStaging({
    source: staged.source,
    lang: index.language,
  });
  const notions = new Map<string, string>();
  for (const { nid, notion } of entries) if (notion) notions.set(nid, notion);
  const members = await hydrateNids(
    index,
    entries.map(({ nid }) => nid),
    undefined,
    notions.size > 0 ? notions : undefined
  );

  return {
    id,
    title: staged.title,
    theme: "__unit__",
    r: 0,
    c: 0,
    order: 0,
    seq: 0,
    members,
  };
}

/**
 * How many words are waiting in Words from Reading, and how many of them the
 * session can actually show.
 *
 * These differ, and the gap is the point. `hydrateNids` resolves a nid only if
 * it appears in the shipped content index and silently skips it otherwise, so
 * a staged word with no lesson placement produces an event that surfaces
 * nowhere. Few headwords are affected, but they include very common words,
 * exactly the kind a learner reaches for. Surfacing the difference is what
 * stops it being a silent loss.
 */
export async function readingQueueCounts(
  index: ContentIndex
): Promise<{ staged: number; ready: number }> {
  const nids = await deriveCustomList({
    source: "reader",
    lang: index.language,
  });
  const locations = buildNidLocationMap(index);
  return {
    staged: nids.length,
    ready: nids.filter((nid) => locations.has(nid)).length,
  };
}

export async function resolveMissedSessionLesson(index: ContentIndex, id: string): Promise<Lesson | undefined> {
  const parsed = parseMissedSessionId(id);
  if (!parsed || parsed.lang !== index.language) return undefined;
  const members = await hydrateNids(index, parsed.nids);
  return { id, title: "Words to practise", theme: "__unit__", r: 0, c: 0, order: 0, seq: 0, members };
}
