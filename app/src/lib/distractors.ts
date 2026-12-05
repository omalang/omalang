/**
 * Multiple-choice distractor selection for the MC exercises.
 *
 * Distractors are drawn from BEYOND the current lesson, but no longer from
 * the whole language file by default: the pool is
 * scoped to the lesson's SUB-UNIT — the half of its unit the lesson sits in
 * (first ceil(unitSize/2) lessons of the unit = sub-unit A, rest = B) — so
 * distractors are words the learner has plausibly met recently. If the
 * sub-unit pool is too small (< 40 entries excluding the answer) it widens
 * to the whole unit, then to neighboring units (lazy-loading era — never
 * the whole course in one fetch). See `buildScopedMcPool`.
 * Preference order within the pool:
 *  1. same POS as the answer, from SIBLING lessons of the unit (so options
 *  span the whole unit, not just the current lesson)
 *  2. same POS from the answer's own lesson — the lesson-only fallback,
 *  used only when the unit has too few other same-POS words
 *  3. fall back to form-similar (shared prefix, or close length) when the
 *  same-POS pool is too small
 *  4. never duplicate the answer itself or any of its synonyms
 * Exactly 4 options are returned (the answer + 3 distractors), in random
 * order.
 */

import type { ChunkFile, ContentIndex, LessonMeta, LessonMember } from "./content";
import {
  displayTarget,
  primarySense,
  senseLines,
  teachingCue,
  isUnitSessionId,
  isCustomSessionId,
  isDailySessionId,
  isMilestoneSessionId,
  milestoneUnits,
} from "./content";
import { filterReported } from "./scheduler";
import { buildNidLocationMap } from "./customLesson";
import type { CourseLocator } from "./courseLocator";
import { courseDef } from "./displayOverrides";
import { GLOSS_VERBATIM_MARK } from "./displayGloss";

export interface McPoolEntry {
  nid: string;
  /** Present for scoped pools. Cloze selection requires an exact language
   * match; ordinary card sessions are already language-scoped by construction. */
  lang?: string;
  /** Keep the original label for binding rolled and restored option positions. */
  en: string;
  /** Overrides edit this member in place; displayed cues read it at render. */
  member?: LessonMember;
  /** DISPLAY form of the target — carries Russian stress marks. All
   *  comparisons must go through compareKey() so acute accents never make
   *  two variants of the same word look distinct. */
  target: string;
  pos: string;
  /** Normalised part of speech (pron, prep, adv…); `pos` is often empty or
   *  coarse for function words. */
  npos?: string;
  theme: string;
  syns: string[];
}

/** Comparison key: trims, lowercases, strips combining acute accents
 *  (U+0301, the Russian stress mark carried by display forms). */
function compareKey(s: string): string {
  return s.replace(/́/g, "").replaceAll(GLOSS_VERBATIM_MARK, "").trim().toLowerCase();
}

/** English glosses are compound strings ("thanks, thank you", "hi, hello;
 *  bye"). Meaning comparison must work on the individual gloss tokens, with
 *  a bare-infinitive variant so "to thank" also collides with "thank". */
export function meaningTokens(values: readonly string[]): Set<string> {
  const tokens = new Set<string>();
  for (const value of values) {
    for (const raw of value.split(/[;,/\n]|·/)) {
      const token = compareKey(raw.replace(/\(.*?\)/g, ""));
      if (!token) continue;
      tokens.add(token);
      if (token.startsWith("to ")) tokens.add(token.slice(3));
    }
  }
  return tokens;
}

/** Build a flat pool of every member across the given lessons, tagged with
 *  its lesson's theme. Callers normally go through `buildScopedMcPool`,
 *  which picks WHICH lessons feed the pool (sub-unit -> unit -> whole file);
 *  the result is built once and reused across an entire session (see
 *  session/[lessonId]/SessionPageClient.tsx). */
export function buildMcPool(
  lessons: { theme: string; members: LessonMember[] }[],
  language?: string
): McPoolEntry[] {
  const pool: McPoolEntry[] = [];
  for (const lesson of lessons) {
    for (const member of lesson.members) {
      pool.push({
        nid: member.nid,
        lang: language,
        // MC grids show sense 1 only — a 3-line definition
        // is unusable inside a 4-option grid.
        en: teachingCue(member),
        member,
        target: displayTarget(member, language),
        pos: member.pos,
        ...(typeof member.npos === "string" && member.npos ? { npos: member.npos } : {}),
        theme: lesson.theme,
        syns: member.syns,
      });
    }
  }
  return pool;
}

/** A chunk's compiled small-class peers, as pool lessons (one per class).
 *  A peer missing a field multiple choice reads is skipped, not trusted. */
function classPeerLessons(chunk: ChunkFile | undefined): [string, LessonMember[]][] {
  const peers = chunk?.class_peers;
  if (!peers || typeof peers !== "object") return [];
  const wellFormed = (member: LessonMember) =>
    typeof member?.nid === "string" && typeof member.target === "string" &&
    typeof member.en === "string" && Array.isArray(member.syns);
  return Object.entries(peers).flatMap(([wordClass, members]): [string, LessonMember[]][] =>
    Array.isArray(members) ? [[`peers:${wordClass}`, members.filter(wellFormed)]] : []);
}

/** Minimum distractor-pool size (excluding the answer itself) before the
 *  scope widens: sub-unit -> unit -> neighboring units. */
const MIN_POOL_SIZE = 40;

function metaMemberCount(metas: LessonMeta[]): number {
  return metas.reduce((acc, l) => acc + l.m.length, 0);
}

/**
 * Build the MC distractor pool for one session (sub-unit scoped; lazy-loading rework: works from the index and
 * fetches only the chunk(s) the scope needs).
 *
 * - Real lesson ids: the scope IS the lesson's sub-unit — exactly the
 *  session's own chunk, which resolveSessionLesson already fetched (the
 *  in-memory chunk cache makes the loadChunkFn call here free). If the
 *  pool minus the answer would be under 40 entries, widen to the whole
 *  unit (fetches the sibling chunk).
 * - Virtual unit sessions ("unit:N" / "unit:N:a"): pool = the whole unit's
 *  members (both chunks — a checkpoint's answers all live in sub-unit A,
 *  but its distractors may draw unit-wide).
 * - Widen-to-language REFINEMENT (lazy-loading era): the old fallback
 *  pooled the entire language file, but that file no longer arrives in one
 *  piece and fetching every chunk for a distractor pool would defeat the
 *  lazy loading. Instead the fallback is the union of the chunks already
 *  selected above PLUS, while still under the 40 floor, the 2-3 NEAREST
 *  units by unit distance — near units are the closest match to "words
 *  the learner has plausibly met recently", and 3 extra units (~1500
 *  cards) is far past the floor in practice.
 * - Cross-lesson custom and daily sessions: pass `scopedNids` (the
 *  session's selected member nids) — the pool is the
 *  union of the sub-unit chunks those members live in (they're already
 *  fetched/cached by the session resolve), widening via nearest units
 *  (min distance to ANY member's unit) only while under the 40 floor.
 *
 * Built once per session and reused across every MC exercise in it. The
 * "excluding the answer" size check is approximated as `members - 1`: every
 * answer in the session belongs to the scope, so the pool always contains
 * exactly one entry that IS the answer.
 */
export async function buildScopedMcPool(
  index: ContentIndex,
  sessionId: string,
  loadChunkFn: (subunit: string) => Promise<ChunkFile>,
  scopedNids?: readonly string[]
): Promise<McPoolEntry[]> {
  const inUnitOf = (n: number) => index.lessons.filter((l) => l.unit === n);

  let scope: LessonMeta[];
  // Widening anchor(s): unit distance is measured to the NEAREST anchor.
  // Single-lesson and unit sessions have one anchor; a cross-lesson session has
  // one per distinct unit its members touch.
  let anchorUnits: number[] = [];
  // Any caller that supplies an explicit nid scope is a synthetic,
  // cross-lesson session. Besides custom/daily sessions this includes the
  // curated Beginner Toolkit and grammar pre-lessons. Keying this branch to
  // only two virtual-id formats left those other sessions with an empty pool,
  // so MC rendering threw while trying to build its four-option grid.
  if (scopedNids !== undefined) {
    const locations = buildNidLocationMap(index);
    const subunits = new Set(
      (scopedNids ?? [])
        .map((nid) => locations.get(nid)?.meta.subunit)
        .filter((su): su is string => su !== undefined)
    );
    scope = [
      ...index.lessons,
      ...(index.bonus ?? []),
      ...(index.supplemental ?? []),
    ].filter((lesson) => subunits.has(lesson.subunit));
    anchorUnits = [
      ...new Set(scope.map((lesson) => lesson.unit).filter((unit) => unit > 0)),
    ];
    if (anchorUnits.length === 0 && scope.length > 0) anchorUnits = [1];
  } else if (isMilestoneSessionId(sessionId)) {
    // Milestone reviews span their whole 5-unit block — the pool is those
    // units' members (all chunks the session resolve already fetched).
    const k = Number(sessionId.split(":")[1]);
    anchorUnits = milestoneUnits(index, k);
    scope = index.lessons.filter((l) => anchorUnits.includes(l.unit));
  } else if (isUnitSessionId(sessionId)) {
    const n = Number(sessionId.split(":")[1]);
    anchorUnits = [n];
    scope = inUnitOf(n);
  } else {
    const lesson = index.lessons.find((l) => l.id === sessionId);
    const bonus = lesson ? undefined : index.bonus?.find((l) => l.id === sessionId);
    if (bonus) {
      // Bonus "Culture & Untranslatables" lessons live OUTSIDE the tiered path
      // (Decision 36b: unit 0, subunit "bonus"), so the normal sub-unit anchor
      // doesn't exist — before this, `index.lessons.find` missed them, scope
      // stayed empty, and MC found no distractors at all. Seed the pool with
      // the bonus lesson itself and anchor widening at unit 1 so it fills to
      // the floor with form-similar words from the nearest real units
      // (Library-wide fallback); the answer's own synonyms/self stay excluded
      // downstream in pickDistractors.
      scope = [bonus];
      anchorUnits = [1];
    } else if (!lesson) {
      scope = [];
    } else {
      anchorUnits = [lesson.unit];
      // The session's own chunk IS the sub-unit (lessons sharing `subunit`).
      const subUnit = index.lessons.filter((l) => l.subunit === lesson.subunit);
      scope =
        metaMemberCount(subUnit) - 1 >= MIN_POOL_SIZE
          ? subUnit
          : inUnitOf(lesson.unit); // widen: sibling chunk joins the pool
    }
  }

  // Still under the floor after unit-widening: pull in the nearest units
  // (2-3 max) rather than the whole course — see the doc comment above.
  if (anchorUnits.length > 0 && metaMemberCount(scope) - 1 < MIN_POOL_SIZE) {
    const distance = (u: number) =>
      Math.min(...anchorUnits.map((a) => Math.abs(u - a)));
    const included = new Set(scope.map((l) => l.id));
    // Anchor units sort first (distance 0) — a cross-lesson scope may cover only
    // ONE sub-unit of an anchor unit, so its sibling chunk is the nearest
    // possible widening. Units already fully in scope contribute nothing
    // and don't consume the 3-extra-units budget.
    const candidateUnits = [...new Set(index.lessons.map((l) => l.unit))].sort(
      (a, b) => distance(a) - distance(b) || a - b
    );
    let added = 0;
    for (const u of candidateUnits) {
      if (added >= 3 || metaMemberCount(scope) - 1 >= MIN_POOL_SIZE) break;
      const extra = inUnitOf(u).filter((l) => !included.has(l.id));
      if (extra.length === 0) continue;
      for (const l of extra) included.add(l.id);
      scope = [...scope, ...extra];
      added++;
    }
  }

  // Fetch the scope's chunks (deduped; the session's own chunk is already
  // in the in-memory cache) and assemble the pool in index order.
  // Error-reported cards are out of the SYSTEM until resolved (
  // 2026-07-08): a reported bad card must not resurface as a distractor.
  // Filter on the raw members (fingerprints match the bare target, not the
  // stress-marked display form pool entries carry).
  const pool: McPoolEntry[] = [];
  const activeMembers = new Map<string, LessonMember>();
  const themeByNid = new Map<string, string>();
  const includedLessons = new Set<string>();
  const peersIncluded = new Set<string>();
  const appendScope = async (metas: readonly LessonMeta[]) => {
    const fresh = metas.filter((meta) => !includedLessons.has(meta.id));
    const subunits = [...new Set(fresh.map((meta) => meta.subunit))];
    const chunks = await Promise.all(subunits.map((su) => loadChunkFn(su)));
    const bySubunit = new Map(subunits.map((su, i) => [su, chunks[i]]));
    // Each chunk's compiled small-class peers join the pool once, as
    // distractors only (never session targets).
    for (const [su, chunk] of bySubunit) {
      if (peersIncluded.has(su)) continue;
      peersIncluded.add(su);
      for (const [theme, members] of classPeerLessons(chunk)) {
        pool.push(...buildMcPool([{ theme, members: await filterReported(members) }], index.language));
      }
    }
    for (const meta of fresh) {
      includedLessons.add(meta.id);
      const members = bySubunit.get(meta.subunit)?.lessons[meta.id] ?? [];
      const active = await filterReported(members);
      for (const member of active) {
        activeMembers.set(member.nid, member);
        themeByNid.set(member.nid, meta.theme);
      }
      pool.push(
        ...buildMcPool([{ theme: meta.theme, members: active }], index.language)
      );
    }
  };

  await appendScope(scope);

  const allLessons = [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ];
  const explicitLesson = allLessons.find((meta) => meta.id === sessionId);
  const targetNids = new Set(
    scopedNids ??
      (explicitLesson
        ? explicitLesson.m.map(([nid]) => nid)
        : scope.flatMap((meta) => meta.m.map(([nid]) => nid)))
  );
  const cannotFillGrid = () => [...targetNids].some((nid) => {
    const target = activeMembers.get(nid);
    const theme = themeByNid.get(nid);
    if (!target || !theme) return false;
    return (["en", "target"] as const).some(
      (field) =>
        pickDistractors(
          target,
          theme,
          pool.filter((entry) => entry.pos === target.pos),
          field,
          seededRandom(`${sessionId}:${nid}:${field}:capacity`)
        ).length < 3
    );
  });

  if (anchorUnits.length > 0 && cannotFillGrid()) {
    // A small word class (pronouns, conjunctions, postpositions) can lack
    // three same-POS peers near the lesson. Widen once more, to the nearest
    // units not yet in scope: at most MAX_CAPACITY_UNITS units (one chunk
    // each today), fetched together. Never the whole course: that escalation fetched every chunk
    // (~300 files, 7.7 MB) in the middle of a session (bug 2, 2026-09-26).
    // A remaining gap is filled by pickDistractors' form-similar fallback;
    // the structural fix is a compiled pool for the small word classes (the
    // owner's "just a set of pointers"), specified for the content build.
    const distance = (u: number) =>
      Math.min(...anchorUnits.map((a) => Math.abs(u - a)));
    const candidateUnits = [...new Set(index.lessons.map((l) => l.unit))].sort(
      (a, b) => distance(a) - distance(b) || a - b
    );
    const extra: LessonMeta[] = [];
    let units = 0;
    for (const u of candidateUnits) {
      if (units >= MAX_CAPACITY_UNITS) break;
      const fresh = inUnitOf(u).filter((l) => !includedLessons.has(l.id));
      if (fresh.length === 0) continue;
      extra.push(...fresh);
      units++;
    }
    await appendScope(extra);
  }
  return pool;
}

/** Extra units a session pool may add, once, for small word classes. */
const MAX_CAPACITY_UNITS = 3;

/** Where a sentence blank's answer choices come from: the course locator and
 *  a loader for one chunk of the locator's course version. */
export interface ClozeChoiceSource {
  locator: CourseLocator;
  loadChunk: (chunk: string) => Promise<ChunkFile>;
}

export interface ClozeChoicesInput {
  /** "target": forms that fill the blank; "english": what the word means. */
  mode: "target" | "english";
  language: string;
  sentence: ClozeMcOptionsInput["sentence"];
  occurrence: ClozeMcOptionsInput["occurrence"] & { learning_item: { nid: string } };
  seed: string;
  source: ClozeChoiceSource;
}

/** The answer's member payload and lesson, first placement in chunk order
 *  (chunk keys follow index order, so this is buildNidLocationMap's lesson). */
function findChunkMember(chunk: ChunkFile, nid: string): { member: LessonMember; lessonId: string } | undefined {
  for (const [lessonId, members] of Object.entries(chunk.lessons ?? {})) {
    const member = members.find((candidate) => candidate.nid === nid);
    if (member) return { member, lessonId };
  }
  return undefined;
}

/** Every unreported member of the chunks; each lesson id stands in for its
 *  theme (one theme is one lesson), which is all pickDistractors compares. */
async function chunkPool(chunks: readonly ChunkFile[], language: string): Promise<McPoolEntry[]> {
  const lessons = chunks.flatMap((chunk) => [...Object.entries(chunk.lessons ?? {}), ...classPeerLessons(chunk)]);
  const active = await Promise.all(lessons.map(([, members]) => filterReported(members)));
  return buildMcPool(lessons.map(([lessonId], i) => ({ theme: lessonId, members: active[i] })), language);
}

/** The blank's word as its lesson chunk has it (for its diagnostic forms),
 *  from the same chunk the answer choices load: no course index, and no
 *  extra request when the choices already loaded it. */
export async function loadClozeTarget(
  source: ClozeChoiceSource,
  nid: string
): Promise<{ member: LessonMember; lessonId: string }> {
  const home = source.locator.chunkOf(nid);
  if (!home) throw new Error("Cloze target is missing from the course");
  const found = findChunkMember(await source.loadChunk(home), nid);
  if (!found) throw new Error("Cloze target is missing from its course chunk");
  return found;
}

/**
 * The four answer choices for one sentence blank (bugs 1 and 2, 2026-09-27).
 * Distractors come from the blank's own unit: the one chunk holding its
 * lesson, so they stay level-appropriate. Only when a small word class
 * cannot fill three places with its own class does it add the two nearest
 * units, once; after that the looser coarse part of speech, then other word
 * classes, fill the grid. It never reads the course index and never loads
 * more than three chunks (the old path read the index, then every chunk
 * whenever any word of the lesson ran short).
 */
export async function buildClozeChoices({
  mode,
  language,
  sentence,
  occurrence,
  seed,
  source,
}: ClozeChoicesInput): Promise<{ options: string[]; correctIndex: number }> {
  const nid = occurrence.learning_item.nid;
  const home = source.locator.chunkOf(nid);
  if (!home) throw new Error("Cloze target is missing from the course");
  const chunks = [await source.loadChunk(home)];
  const found = findChunkMember(chunks[0], nid);
  if (!found) throw new Error("Cloze target is missing from its course chunk");
  const attempt = (pool: McPoolEntry[], wordClass: ClozeWordClass) => {
    try {
      return mode === "english"
        ? buildClozeEnglishOptions({ target: found.member, targetTheme: found.lessonId, language, pool, seed })
        : buildClozeMcOptions({ target: found.member, language, sentence, occurrence, pool, seed, wordClass });
    } catch {
      return undefined;
    }
  };
  const own = attempt(await chunkPool(chunks, language), "exact");
  if (own) return own;
  const near = await Promise.allSettled(
    source.locator.nearChunks(home, 2).map((chunk) => source.loadChunk(chunk))
  );
  for (const result of near) if (result.status === "fulfilled") chunks.push(result.value);
  const pool = await chunkPool(chunks, language);
  const widened = attempt(pool, "exact") ?? attempt(pool, "close") ?? attempt(pool, "any");
  if (!widened) throw new Error("Cloze multiple choice requires three valid distractors");
  return widened;
}

export interface ClozeMcOptionsInput {
  target: LessonMember;
  language: string;
  sentence: {
    tokens: readonly {
      token_index: number;
      display_surface: string;
    }[];
  };
  occurrence: {
    span: { token_start: number; token_end: number };
    surface_form: string;
    accepted_answers: readonly string[];
    /** Wrong forms of the answer's own word, when the release supplies them. */
    diagnostic_forms?: readonly string[];
  };
  pool: readonly McPoolEntry[];
  seed: string;
  /** Which words may fill the places: "exact", the answer's normalised part
   *  of speech only; "close" (default), topped up with the coarser `pos`
   *  match; "any", then other word classes, closest in form first
   *  (buildClozeChoices' last resort once widening is spent). */
  wordClass?: ClozeWordClass;
}

export type ClozeWordClass = "exact" | "close" | "any";

const startsUpper = (value: string) => {
  const first = Array.from(value)[0] ?? "";
  return first !== first.toLocaleLowerCase() && first === first.toLocaleUpperCase();
};

const capitalizeFirst = (value: string, language: string) => {
  const [first = "", ...rest] = Array.from(value);
  return first.toLocaleUpperCase(language) + rest.join("");
};

function clozeComparisonKey(value: string): string {
  return compareKey(value)
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function seededRandom(seed: string): () => number {
  let state = 2166136261;
  for (const scalar of Array.from(seed)) {
    state ^= scalar.codePointAt(0) ?? 0;
    state = Math.imul(state, 16777619);
  }
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle<T>(values: readonly T[], seed: string): T[] {
  const result = [...values];
  const random = seededRandom(seed);
  for (let index = result.length - 1; index > 0; index--) {
    const selected = Math.floor(random() * (index + 1));
    [result[index], result[selected]] = [result[selected], result[index]];
  }
  return result;
}

/**
 * Build the four target-language options for one cloze occurrence. The
 * supplied pool has already been difficulty-scoped by buildScopedMcPool;
 * this final filter keeps only exact language/POS peers and removes answers
 * that would be visible or otherwise accepted in this sentence.
 */
export function buildClozeMcOptions({
  target,
  language,
  sentence,
  occurrence,
  pool,
  seed,
  wordClass = "close",
}: ClozeMcOptionsInput): { options: string[]; correctIndex: number } {
  const accepted = new Set(
    [occurrence.surface_form, ...occurrence.accepted_answers].map(
      clozeComparisonKey
    )
  );
  const visibleSentence = clozeComparisonKey(
    sentence.tokens
      .filter(
        (token) =>
          token.token_index < occurrence.span.token_start ||
          token.token_index >= occurrence.span.token_end
      )
      .map((token) => token.display_surface)
      .join(" ")
  );
  const visiblePadded = " " + visibleSentence + " ";
  const seen = new Set<string>();
  // Proper nouns never stand in for an ordinary word (D2, 2026-09-26): their
  // capital letter alone marks them as wrong.
  const targetIsProper = startsUpper(target.target);
  // Compare the normalised part of speech: `pos` is empty for many function
  // words, which made every empty-`pos` word a "peer" of every other (D2).
  const targetNpos = typeof target.npos === "string" && target.npos ? target.npos : "";
  const samePos = (entry: McPoolEntry) =>
    targetNpos ? (entry.npos || entry.pos) === targetNpos : entry.pos === target.pos;
  const legacyPos = (entry: McPoolEntry) => entry.pos === target.pos;
  const eligible = (entry: McPoolEntry, posMatch: (entry: McPoolEntry) => boolean) => {
    if (entry.lang !== language || !posMatch(entry)) return false;
    if (entry.nid === target.nid) return false;
    if (!targetIsProper && startsUpper(entry.target)) return false;
    const candidate = clozeComparisonKey(entry.target);
    if (!candidate || accepted.has(candidate) || seen.has(candidate)) {
      return false;
    }
    if (visiblePadded.includes(" " + candidate + " ")) return false;
    seen.add(candidate);
    return true;
  };
  // Same normalised part of speech first; if a small class (pronouns,
  // postpositions) cannot fill three places, top up with the looser match
  // rather than failing the card.
  const strict = pool.filter((entry) => eligible(entry, samePos));
  const topUp = strict.length >= 3 || wordClass === "exact" ? [] : pool.filter((entry) => eligible(entry, legacyPos));
  const anyClass = wordClass !== "any" || strict.length + topUp.length >= 3
    ? []
    : seededShuffle(pool.filter((entry) => eligible(entry, () => true)), seed + ":any-class")
        .sort((a, b) => formSimilarity(occurrence.surface_form, b.target) - formSimilarity(occurrence.surface_form, a.target));
  // Wrong forms of the same word, when supplied, make the choice about the
  // FORM the sentence needs; other words fill the remaining places.
  const diagnostic: string[] = [];
  for (const form of occurrence.diagnostic_forms ?? []) {
    const key = clozeComparisonKey(form);
    if (!key || accepted.has(key) || seen.has(key) || visiblePadded.includes(" " + key + " ")) continue;
    seen.add(key);
    diagnostic.push(form);
  }
  const distractors = [
    ...seededShuffle(diagnostic, seed + ":forms").slice(0, 3),
    ...seededShuffle(strict, seed + ":distractors").map((entry) => entry.target),
    ...seededShuffle(topUp, seed + ":top-up").map((entry) => entry.target),
    ...anyClass.map((entry) => entry.target),
  ].slice(0, 3);
  if (distractors.length !== 3) {
    throw new Error("Cloze multiple choice requires three valid distractors");
  }
  const correct = occurrence.surface_form;
  // A blank capitalised only because it starts the sentence would be the one
  // capitalised option (D2): give every option the same initial case.
  const positionalCapital = startsUpper(correct) && !startsUpper(target.target);
  const shown = positionalCapital
    ? distractors.map((option) => capitalizeFirst(option, language))
    : distractors;
  const options = seededShuffle([correct, ...shown], seed + ":options");
  return { options, correctIndex: options.indexOf(correct) };
}

export interface ClozeEnglishOptionsInput {
  target: LessonMember;
  /** Theme of the lesson the target belongs to — pickDistractors uses it to
   *  prefer SIBLING lessons over the answer's own lesson. */
  targetTheme: string;
  language: string;
  pool: readonly McPoolEntry[];
  seed: string;
}

/**
 * English-definition multiple choice (cloze-enhance item 5): the learner picks
 * what the missing word MEANS rather than which form fills the blank.
 *
 * This is deliberately a thin wrapper over `pickDistractors(..., "en")` — the
 * same machinery the card MC grids use — rather than a parallel implementation.
 * That is the whole point of the item: the definitional-synonym exclusion added
 * for the "kiitos" report (where "thanks" and "thanks, thank you" both appeared
 * as options) lives in pickDistractors, and a second gloss-picking code path
 * would silently not have it. The only things added here are the cloze-specific
 * concerns: language scoping and seeded determinism.
 *
 * The correct option is `teachingCue(target)` — sense 1, exactly the string
 * pickDistractors excludes from the distractor set and exactly what the card MC
 * grids show. Taking the gloss from anywhere else would let a distractor
 * collide with the answer that is actually displayed.
 *
 * WHAT IS NOT FILTERED, and why: `buildClozeMcOptions` drops candidates whose
 * TARGET-language form is visible elsewhere in the sentence, because seeing a
 * word in the sentence proves it is not the blank. There is no equivalent here.
 * The English translation shown on every cloze card necessarily expresses the
 * answer's meaning, so dropping distractors whose glosses also appear there
 * would leave "pick the option I can find in the English" as a perfect winning
 * heuristic — strictly worse than leaving the pool alone. See the report note
 * on this mode's difficulty ceiling.
 */
export function buildClozeEnglishOptions({
  target,
  targetTheme,
  language,
  pool,
  seed,
}: ClozeEnglishOptionsInput): { options: string[]; correctIndex: number } {
  const scoped = pool.filter((entry) => entry.lang === language);
  const distractors = pickDistractors(
    target,
    targetTheme,
    scoped,
    "en",
    seededRandom(seed + ":english")
  );
  if (distractors.length !== 3) {
    throw new Error("Cloze meaning choice requires three valid distractors");
  }
  const correct = teachingCue(target);
  const options = seededShuffle(
    [correct, ...distractors],
    seed + ":english-options"
  );
  return { options, correctIndex: options.indexOf(correct) };
}

function shuffleInPlace<T>(arr: T[], random: () => number = Math.random): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Rough form-similarity score for fallback distractor selection: shared
 *  lowercase prefix length, penalized by absolute length difference. Higher
 *  is more similar. Diacritics participate normally (no stripping) — this
 *  is purely a "looks/feels like the same shape of word" heuristic, not a
 *  correctness check. */
function formSimilarity(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  let shared = 0;
  const max = Math.min(la.length, lb.length);
  while (shared < max && la[shared] === lb[shared]) shared++;
  const lengthPenalty = Math.abs(la.length - lb.length) * 0.5;
  return shared - lengthPenalty;
}

/**
 * Pick 3 distractors (English glosses if quizzing target->English, or
 * target-language forms if quizzing English->target) for `answer`, from the
 * language-wide `pool`, excluding the lesson the answer came from being a
 * *requirement* (distractors purely need to not BE the answer/its synonyms —
 * "beyond the lesson" is satisfied by drawing from the full pool rather than
 * a lesson-local list, per spec: "build a language-wide pool ... from all
 * lessons").
 *
 * @param answer the correct LessonMember
 * @param answerTheme the theme of the lesson `answer` belongs to
 * @param pool language-wide pool (see buildMcPool)
 * @param field which field of each pool entry to surface as an option's
 *   display text: 'en' for target->English quizzing, 'target' for
 *   English->target quizzing.
 * @param random source of randomness for the selection shuffle. Defaults to
 *   Math.random, which is what every card session uses. Cloze passes a SEEDED
 *   generator instead so one occurrence always yields the same options: a
 *   cloze card can be re-rendered mid-attempt (language or preference change
 *   re-runs the loader), and reshuffling the grid underneath the learner would
 *   move the correct option after they had aimed at it.
 */
export function pickDistractors(
  answer: LessonMember,
  answerTheme: string,
  pool: McPoolEntry[],
  field: "en" | "target",
  random: () => number = Math.random
): string[] {
  const excluded = new Set<string>(
    [answer.target, answer.en, primarySense(answer), teachingCue(answer), ...answer.syns].map(
      compareKey
    )
  );
  
  // you" appeared as two distractors): meanings must be compared as GLOSS
  // TOKENS, not whole strings. A multi-gloss like "thanks, thank you"
  // shares the token "thanks" with the answer and must die, and no two
  // options may share a gloss token with each other either.
  const answerMeaning = meaningTokens([
    answer.en,
    primarySense(answer),
    teachingCue(answer),
    ...senseLines(answer),
  ]);
  const answerForms = new Set<string>(
    [answer.target, ...answer.syns].map(compareKey)
  );
  // Also exclude the same concept (nid) and anything whose display value
  // duplicates the answer's syn set on the OTHER field (defensive — avoids
  // a same-nid dupe sneaking in from a differently-cased pool entry).
  const isExcluded = (entry: McPoolEntry): boolean => {
    if (entry.nid === answer.nid) return true;
    const value = compareKey(entry[field]);
    if (!value) return true;
    if (excluded.has(value)) return true;
    for (const syn of entry.syns) {
      if (excluded.has(compareKey(syn))) return true;
    }
    // Definitional-synonym exclusion, both directions: the candidate's
    // English gloss tokens may not overlap the answer's meaning set, and
    // its target-language forms may not overlap the answer's form set.
    for (const token of meaningTokens([entry.en])) {
      if (answerMeaning.has(token)) return true;
    }
    if (answerForms.has(compareKey(entry.target))) return true;
    for (const syn of entry.syns) {
      if (answerForms.has(compareKey(syn))) return true;
    }
    return false;
  };

  const candidates = pool.filter((e) => !isExcluded(e));

  // Dedupe by display value (case/stress-insensitive) so we never show two
  // options with the same visible text.
  const seen = new Set<string>();
  const deduped: McPoolEntry[] = [];
  for (const entry of candidates) {
    const key = compareKey(entry[field]);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
  }

  
  // current lesson): distractors draw same-POS from ACROSS the unit, SIBLING
  // lessons first, so the options visibly span the whole unit. This
  // supersedes the old "same theme + same POS first" preference (
  // doc above): because one theme ~= one lesson, that preference collapsed
  // the pool to the answer's own lesson whenever it held >=3 same-POS words
  // (the common case). Same theme now only fills the REMAINDER — i.e.
  // lesson-only is the fallback used when the unit has no (or too few) other
  // same-POS words, exactly as required. Plausibility now rests on same-POS +
  // same-language; synonym/self exclusion is enforced by isExcluded above.
  const samePos = deduped.filter((e) => e.pos === answer.pos);
  const siblingSamePos = samePos.filter((e) => e.theme !== answerTheme);
  const ownLessonSamePos = samePos.filter((e) => e.theme === answerTheme);

  const picked: McPoolEntry[] = [];
  // Pairwise distinctness: no option may share a gloss token with the shown
  // correct option or with any already-picked option ("thanks" and "thanks,
  // thank you" must never co-appear).
  const usedTokens = meaningTokens([
    field === "en" ? teachingCue(answer) : answer[field],
  ]);
  const takeIfDistinct = (entry: McPoolEntry): boolean => {
    const tokens = meaningTokens([entry[field]]);
    for (const token of tokens) {
      if (usedTokens.has(token)) return false;
    }
    for (const token of tokens) usedTokens.add(token);
    picked.push(entry);
    return true;
  };
  const pickFrom = (list: McPoolEntry[]) => {
    for (const entry of shuffleInPlace(list.slice(), random)) {
      if (picked.length >= 3) return;
      if (picked.some((p) => p.nid === entry.nid)) continue;
      takeIfDistinct(entry);
    }
  };

  pickFrom(siblingSamePos);
  if (picked.length < 3) pickFrom(ownLessonSamePos);

  if (picked.length < 3) {
    // Fallback: form-similar to the answer's own display value on `field`
    // (falls back to the target/en text of the answer itself as the
    // similarity anchor, since that's what the learner will compare against
    // visually even though `field` may differ from the anchor language).
    const anchor = field === "en" ? teachingCue(answer) : answer[field];
    const remaining = deduped.filter((e) => !picked.some((p) => p.nid === e.nid));
    const byScore = remaining
      .map((e) => ({ e, score: formSimilarity(anchor, e[field]) }))
      .sort((a, b) => b.score - a.score);
    for (const { e } of byScore) {
      if (picked.length >= 3) break;
      takeIfDistinct(e);
    }
  }

  return picked.slice(0, 3).map((e) => e[field]);
}

/** Bind immutable option positions to word identities once, then read their
 * current cues without selecting or shuffling again. Checkpoint strings remain
 * unchanged. Shipped cues also identify options restored into an updated pool. */
export function bindMcOptionLabels(
  answer: LessonMember,
  pool: readonly McPoolEntry[],
  choices: { options: readonly string[]; correctIndex: number },
  field: "en" | "target"
): () => readonly string[] {
  if (field === "target") return () => choices.options;

  const byNid = new Map(pool.map((entry) => [entry.nid, entry]));
  const optionNids = choices.options.map((option, index) => {
    if (index === choices.correctIndex) return answer.nid;
    const entry =
      pool.find((candidate) => candidate.en === option) ??
      pool.find((candidate) => candidate.member && (
        teachingCue(candidate.member) === option ||
        teachingCue({ ...candidate.member, def: courseDef(candidate.member) }) === option
      ));
    return entry?.nid;
  });

  return () => optionNids.map((nid, index) => {
    if (index === choices.correctIndex) return teachingCue(answer);
    const entry = nid === undefined ? undefined : byNid.get(nid);
    return entry?.member ? teachingCue(entry.member) : entry?.en ?? choices.options[index];
  });
}

/** Build the full 4-option MC set (answer + 3 distractors) in randomized
 *  position, returning both the display strings and the index of the
 *  correct option. */
export function buildMcOptions(
  answer: LessonMember,
  answerTheme: string,
  pool: McPoolEntry[],
  field: "en" | "target",
  seed: string = answer.nid
): { options: string[]; correctIndex: number } {
  // Target options show the DISPLAY form (Russian stress marks included),
  // matching the pool entries built by buildMcPool.
  const correctValue =
    field === "target"
      ? displayTarget(
          answer,
          pool.find((entry) => entry.nid === answer.nid)?.lang ??
            pool.find((entry) => entry.lang)?.lang
        )
      : teachingCue(answer);
  const distractors = pickDistractors(
    answer,
    answerTheme,
    pool,
    field,
    seededRandom(`${seed}:distractors`)
  );
  if (distractors.length !== 3) {
    throw new Error("Multiple choice requires three valid distractors");
  }
  const options = seededShuffle(
    [correctValue, ...distractors],
    `${seed}:options`
  );
  return { options, correctIndex: options.indexOf(correctValue) };
}
