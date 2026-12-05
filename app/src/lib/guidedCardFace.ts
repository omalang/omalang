/**
 * Lesson-scoped card faces of a Guided lesson (SV-CARD-FACE, atoms S2a and S2b).
 *
 * The table is a per-lesson list of rows, written by Course as `card-face.<lang>.json` beside the Guided
 * pack (docs/guided-card-face.v0.md is its format). A card row changes what the lesson shows of a card
 * (its meaning, its synonyms, its extra senses, its form) and pins its notion and realization; a token row
 * changes what one tapped word shows. Nothing here reads the network or a store; the loader does, in S2b.
 */
import { senseLines, teachingCue, type LessonMember } from "./content";
import { GLOSS_VERBATIM_MARK, verbatimGloss } from "./displayGloss";
import type { McPoolEntry } from "./distractors";
import { guidedBuildEnabled } from "./guidedFlag";
import { guidedCourseLessonId } from "./guidedLessons";
import type { GuidedLesson } from "./guidedPack";

export const GUIDED_CARD_FACE_SCHEMA = "guided-card-face.v0";

/**
 * The languages whose Guided lessons play only with a table that lists the lesson (fail closed). Empty until the
 * data atom S6 adds the language. fi is never listed: it fetches no table and its lessons are never scoped.
 */
export const GUIDED_CARD_FACE_LANGUAGES: readonly string[] = ["sv"];

/** One card of one lesson. A field left out means "as signed". */
export interface GuidedCardRow {
  cardId: string;
  notionId?: string;
  realizationId?: string;
  gloss?: string;
  hideSynonyms: boolean;
  hideSenses: boolean;
  showSurface: boolean;
}

/** One word as a fragment or a practice item draws it. Exactly one of `unlink` and `gloss`. */
export interface GuidedTokenRow {
  cardId: string;
  surface: string;
  pointId?: string;
  unlink: boolean;
  gloss?: string;
}

export interface GuidedLessonFaceRows {
  foundationsLessonId: string;
  cards: GuidedCardRow[];
  tokens: GuidedTokenRow[];
}

export interface GuidedCardFaceTable {
  schema: typeof GUIDED_CARD_FACE_SCHEMA;
  language: string;
  courseVersion: string;
  lessons: GuidedLessonFaceRows[];
}

type Raw = Record<string, unknown>;

function fail(detail: string): never {
  throw new Error(`Invalid card-face table: ${detail}`);
}

function record(value: unknown, where: string, keys: readonly string[], optional: readonly string[] = []): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${where} is not an object`);
  const raw = value as Raw;
  for (const key of keys) {
    if (!(key in raw)) fail(`${where} has no ${key}`);
  }
  for (const key of Object.keys(raw)) {
    if (!keys.includes(key) && !optional.includes(key)) fail(`${where} has an unknown field ${key}`);
  }
  return raw;
}

function list(value: unknown, where: string, min = 0): unknown[] {
  if (!Array.isArray(value)) fail(`${where} is not a list`);
  if (value.length < min) fail(`${where} has ${value.length} entries`);
  return value;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const POINT_ID = /^[a-z]{2}[0-9]{3}[a-z]?$/;
const GLOSS_MAX = 80;
const SURFACE_MAX = 40;

function idOf(value: unknown, where: string): string {
  if (typeof value !== "string" || !ID.test(value)) fail(`${where} is not an id`);
  return value;
}

function flagOf(value: unknown, where: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") fail(`${where} is not true or false`);
  return value;
}

function glossOf(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim() || value.length > GLOSS_MAX) {
    fail(`${where} is not a trimmed text of 1 to ${GLOSS_MAX} characters`);
  }
  if (/[\r\n]/.test(value) || value.includes(GLOSS_VERBATIM_MARK)) fail(`${where} holds a line break or the verbatim mark`);
  return value;
}

function parseCard(value: unknown, where: string): GuidedCardRow {
  const raw = record(value, where, ["card_id"], ["notion_id", "realization_id", "gloss", "hide_synonyms", "hide_senses", "show_surface"]);
  const row: GuidedCardRow = {
    cardId: idOf(raw.card_id, `${where}.card_id`),
    ...(raw.notion_id === undefined ? {} : { notionId: idOf(raw.notion_id, `${where}.notion_id`) }),
    ...(raw.realization_id === undefined ? {} : { realizationId: idOf(raw.realization_id, `${where}.realization_id`) }),
    ...(raw.gloss === undefined ? {} : { gloss: glossOf(raw.gloss, `${where}.gloss`) }),
    hideSynonyms: flagOf(raw.hide_synonyms, `${where}.hide_synonyms`),
    hideSenses: flagOf(raw.hide_senses, `${where}.hide_senses`),
    showSurface: flagOf(raw.show_surface, `${where}.show_surface`),
  };
  if (row.gloss !== undefined && row.hideSenses) fail(`${where} sets gloss and hide_senses: the gloss already replaces every sense`);
  const changes =
    row.notionId !== undefined || row.realizationId !== undefined || row.gloss !== undefined || row.hideSynonyms || row.hideSenses || row.showSurface;
  if (!changes) fail(`${where} changes nothing`);
  return row;
}

function parseToken(value: unknown, where: string): GuidedTokenRow {
  const raw = record(value, where, ["card_id", "surface"], ["point_id", "unlink", "gloss"]);
  const surface = raw.surface;
  if (typeof surface !== "string" || surface.trim() === "" || surface !== surface.trim() || surface.length > SURFACE_MAX) {
    fail(`${where}.surface is not a text`);
  }
  const pointId = raw.point_id;
  if (pointId !== undefined && (typeof pointId !== "string" || !POINT_ID.test(pointId))) fail(`${where}.point_id is not a point id`);
  const unlink = flagOf(raw.unlink, `${where}.unlink`);
  const gloss = raw.gloss === undefined ? undefined : glossOf(raw.gloss, `${where}.gloss`);
  if (unlink === (gloss !== undefined)) fail(`${where} needs exactly one of unlink and gloss`);
  return {
    cardId: idOf(raw.card_id, `${where}.card_id`),
    surface,
    ...(pointId === undefined ? {} : { pointId }),
    unlink,
    ...(gloss === undefined ? {} : { gloss }),
  };
}

function parseLessonRows(value: unknown, where: string): GuidedLessonFaceRows {
  const raw = record(value, where, ["foundations_lesson_id", "cards"], ["tokens"]);
  const id = raw.foundations_lesson_id;
  if (typeof id !== "string" || id.trim() === "") fail(`${where}.foundations_lesson_id is not a text`);
  const cards = list(raw.cards, `${where}.cards`).map((entry, index) => parseCard(entry, `${where}.cards[${index}]`));
  const seenCards = new Set<string>();
  for (const card of cards) {
    if (seenCards.has(card.cardId)) fail(`${where}.cards names card ${card.cardId} twice`);
    seenCards.add(card.cardId);
  }
  const tokens = raw.tokens === undefined ? [] : list(raw.tokens, `${where}.tokens`).map((entry, index) => parseToken(entry, `${where}.tokens[${index}]`));
  const seenTokens = new Set<string>();
  for (const token of tokens) {
    const key = `${token.cardId}|${token.surface.toLowerCase()}|${token.pointId ?? ""}`;
    if (seenTokens.has(key)) fail(`${where}.tokens names card ${token.cardId}, surface ${token.surface.toLowerCase()} twice`);
    seenTokens.add(key);
  }
  return { foundationsLessonId: id, cards, tokens };
}

/** Reads a `guided-card-face.v0` object. Throws on one that does not match docs/guided-card-face.v0.md. */
export function parseGuidedCardFaces(value: unknown): GuidedCardFaceTable {
  const raw = record(value, "the table", ["schema", "language", "course_version", "lessons"]);
  if (raw.schema !== GUIDED_CARD_FACE_SCHEMA) fail(`the schema is ${String(raw.schema)}, not ${GUIDED_CARD_FACE_SCHEMA}`);
  const language = raw.language;
  if (typeof language !== "string" || !/^[a-z]{2}$/.test(language)) fail("language is not a language code");
  const courseVersion = raw.course_version;
  if (typeof courseVersion !== "string" || courseVersion.trim() === "") fail("course_version is not a text");
  const lessons = list(raw.lessons, "lessons", 1).map((entry, index) => parseLessonRows(entry, `lessons[${index}]`));
  const seen = new Set<string>();
  for (const lesson of lessons) {
    const id = guidedCourseLessonId(language, lesson.foundationsLessonId);
    if (seen.has(id)) fail(`lessons names ${id} twice`);
    seen.add(id);
  }
  return { schema: GUIDED_CARD_FACE_SCHEMA, language, courseVersion, lessons };
}

/** A table that cannot be applied to the loaded cards (a pin that does not match). The lesson then plays as Learn. */
export class GuidedCardFaceError extends Error {}

/** One lesson's faces: what to change in a loaded card, a pool entry and a tapped word. */
export interface GuidedLessonFaces {
  /** No row at all: every function below returns its input and the lesson is drawn as it always was. */
  readonly empty: boolean;
  /** Card id to the notion id its row pins: the fourth argument of `hydrateNids`. */
  readonly notions: ReadonlyMap<string, string>;
  /** The card as the lesson shows it: the same object when it has no row or its row only pins; else a copy. Throws GuidedCardFaceError on a pin that does not match. */
  member(member: LessonMember): LessonMember;
  /** The choice-pool entry of a card as the lesson shows it; an entry of another notion or realization stays as it is. */
  poolEntry(entry: McPoolEntry): McPoolEntry;
  /** The token row for a word, if any: the row of the point beats one without a point. */
  token(cardId: string, surface: string, pointId?: string): GuidedTokenRow | undefined;
  /** The card's row asks for the form as used in a fragment. */
  showSurface(cardId: string): boolean;
}

function facesOf(rows: GuidedLessonFaceRows): GuidedLessonFaces {
  const cards = new Map(rows.cards.map((row) => [row.cardId, row] as const));
  const notions = new Map(rows.cards.flatMap((row) => (row.notionId === undefined ? [] : [[row.cardId, row.notionId] as const])));

  /** One loaded object has one scoped copy, so the card and its choice-pool entry show the same object. */
  const copies = new WeakMap<LessonMember, LessonMember>();

  const member = (loaded: LessonMember): LessonMember => {
    const row = cards.get(loaded.nid);
    if (!row) return loaded;
    if (row.notionId !== undefined && loaded.notion_id !== row.notionId) {
      throw new GuidedCardFaceError(`card ${loaded.nid}: the loaded notion is ${String(loaded.notion_id)}, the table pins ${row.notionId}`);
    }
    if (row.realizationId !== undefined && loaded.realization_id !== row.realizationId) {
      throw new GuidedCardFaceError(`card ${loaded.nid}: the loaded realization is ${String(loaded.realization_id)}, the table pins ${row.realizationId}`);
    }
    if (row.gloss === undefined && !row.hideSynonyms && !row.hideSenses) return loaded;
    const known = copies.get(loaded);
    if (known) return known;
    const next: LessonMember = { ...loaded };
    if (row.gloss !== undefined) {
      const line = verbatimGloss(row.gloss);
      next.en = row.gloss;
      next.def = line;
      next.teaching_cue_en = line;
    } else if (row.hideSenses && loaded.def !== undefined) {
      next.def = senseLines(loaded)[0];
    }
    if (row.hideSynonyms) next.syns = [];
    copies.set(loaded, next);
    return next;
  };

  const poolEntry = (entry: McPoolEntry): McPoolEntry => {
    const row = cards.get(entry.nid);
    if (!row) return entry;
    if (!entry.member) return row.gloss === undefined ? entry : { ...entry, en: verbatimGloss(row.gloss) };
    let scoped: LessonMember;
    try {
      scoped = member(entry.member);
    } catch (error) {
      if (error instanceof GuidedCardFaceError) return entry;
      throw error;
    }
    if (scoped === entry.member) return entry;
    return { ...entry, en: teachingCue(scoped), member: scoped, syns: scoped.syns };
  };

  const token = (cardId: string, surface: string, pointId?: string): GuidedTokenRow | undefined => {
    const word = surface.toLowerCase();
    const matches = rows.tokens.filter(
      (row) => row.cardId === cardId && row.surface.toLowerCase() === word && (row.pointId === undefined || row.pointId === pointId)
    );
    return matches.find((row) => row.pointId !== undefined) ?? matches[0];
  };

  return {
    empty: rows.cards.length === 0 && rows.tokens.length === 0,
    notions,
    member,
    poolEntry,
    token,
    showSurface: (cardId) => cards.get(cardId)?.showSurface === true,
  };
}

/** The faces of a lesson with no row: the shared value fi and every unlisted lesson get. */
export const NO_GUIDED_CARD_FACES: GuidedLessonFaces = facesOf({ foundationsLessonId: "", cards: [], tokens: [] });

export type GuidedFacesResult = { ok: true; faces: GuidedLessonFaces } | { ok: false; reason: string };

export interface GuidedFacesInput {
  language: string;
  lesson: GuidedLesson;
  /** The live course version (the content index's). */
  contentVersion: string;
  /** The cards the lesson loads (`guidedCardsToLoad`). */
  cardIds: readonly string[];
  /** Default: whether the language is in GUIDED_CARD_FACE_LANGUAGES. */
  required?: boolean;
}

/**
 * The lesson's faces from a table. For a language that requires a table every gap is a refusal; otherwise a gap
 * means no faces. A row for a card the lesson does not load is a refusal in both cases.
 */
export function resolveGuidedCardFaces(table: GuidedCardFaceTable | null, input: GuidedFacesInput): GuidedFacesResult {
  const required = input.required ?? GUIDED_CARD_FACE_LANGUAGES.includes(input.language);
  const off = (reason: string): GuidedFacesResult => (required ? { ok: false, reason } : { ok: true, faces: NO_GUIDED_CARD_FACES });
  if (!table) return off(`there is no card-face table for ${input.language}`);
  if (table.language !== input.language) return off(`the card-face table is for ${table.language}, not ${input.language}`);
  if (table.courseVersion !== input.contentVersion) {
    return off(`the card-face table is for course version ${table.courseVersion}, the live course is ${input.contentVersion}`);
  }
  const id = guidedCourseLessonId(input.language, input.lesson.foundationsLessonId);
  const rows = table.lessons.find((entry) => guidedCourseLessonId(input.language, entry.foundationsLessonId) === id);
  if (!rows) return off(`the card-face table does not list lesson ${id}`);
  const known = new Set(input.cardIds);
  const stray = [...rows.cards.map((row) => row.cardId), ...rows.tokens.map((row) => row.cardId)].find((cardId) => !known.has(cardId));
  if (stray !== undefined) return { ok: false, reason: `the card-face table names card ${stray}, which lesson ${id} does not load` };
  return { ok: true, faces: facesOf(rows) };
}

/** Where the app reads a language's card-face table. */
export function guidedCardFacePath(language: string): string {
  return `/content/${language}/guided/card-face.${language}.json`;
}

const loaded = new Map<string, GuidedCardFaceTable>();
const warned = new Set<string>();

/**
 * The language's table, or null. With the Guided switch off, or for a language that does not require a table,
 * it asks for nothing. A missing, unreadable or invalid file gives null and one warning; it is asked for again
 * next time. A table that parsed is kept for the page's life.
 */
export async function loadGuidedCardFaces(
  language: string,
  fetchFile: (path: string) => Promise<Response> = (path) => fetch(path),
  warn: (message: string) => void = (message) => console.warn(message)
): Promise<GuidedCardFaceTable | null> {
  if (!guidedBuildEnabled() || !GUIDED_CARD_FACE_LANGUAGES.includes(language)) return null;
  const kept = loaded.get(language);
  if (kept) return kept;
  const path = guidedCardFacePath(language);
  try {
    const response = await fetchFile(path);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const table = parseGuidedCardFaces(await response.json());
    loaded.set(language, table);
    return table;
  } catch (error) {
    if (!warned.has(language)) {
      warned.add(language);
      warn(`Guided card faces are off for ${language}: ${path} could not be read (${String(error)}).`);
    }
    return null;
  }
}

/** For tests: forget the loaded tables and the warnings already given. */
export function resetGuidedCardFaces(): void {
  loaded.clear();
  warned.clear();
}
