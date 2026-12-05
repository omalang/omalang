/**
 * A reader section: everything one screen needs, resolved server-side.
 *
 * The client must colour, click and mark without a network round trip, so the
 * payload carries its own answers rather than the means to compute them. This
 * replaces the earlier client path, which hydrated every shipped course chunk to
 * build a surface index and then ran Voikko per token in the browser.
 *
 * The wire format is column arrays and deduplicated tables, not one object per
 * token: repeating `{lemma, pos, features}` for every occurrence of `ja` is what
 * makes a naive payload an order of magnitude larger than the prose it
 * describes. Measured on 34KB of Finnish prose: 3,541 tokens, 851 lemmas, 167
 * morphology entries, 53KB gzipped -- 1.56x the raw text.
 */

export type SectionBlockKind = "heading" | "paragraph";

export interface SectionBlock {
  /** Block kind, presentation only. */
  k: SectionBlockKind;
  /** Display text. Token offsets index into this string. */
  t: string;
}

export interface SectionMorph {
  /** Universal POS tag. */
  p: string | null;
  /** Display-worthy morphology only; analyzer machinery is stripped server-side. */
  f: Record<string, string | string[]>;
}

export interface SectionRealization {
  /** The taught headword. */
  t: string;
  /** English glosses, capped server-side. */
  en: string[];
}

export interface SectionMwe {
  lemma: string;
  pos: string;
  meaning_en: string;
  /** Payload token indices, in reading order; may be discontinuous. */
  tokens: number[];
}

export interface SectionPayload {
  v: 1;
  id: string;
  lang: string;
  blocks: SectionBlock[];
  /** Columns per token in `tokens`. */
  stride: number;
  /** Flat columns: block, start, length, realizationId, lemmaIdx, morphIdx, lexical. */
  tokens: number[];
  lemmas: string[];
  morphs: SectionMorph[];
  /**
   * Token index to compound structure, sparse. Separate from `candidates`
   * because a compound is a fact about the word, not a question for the reader.
   * A part is either settled (`t`/`r`) or disputed (`opts`).
   */
  compounds?: Record<
    string,
    ({ t: string; r: number } | { opts: { t: string; r: number }[] })[]
  >;
  /**
   * Token index (as a string key) to the taught realizations that could own it.
   * Sparse: only tokens with more than one candidate appear.
   *
   * An ambiguous word is NOT an out-of-pool word. `kodin` is the genitive of
   * `koti`, which the course teaches; the resolver simply cannot tell it from
   * `kota` on the surface alone. Treating the two cases alike told learners
   * that ordinary vocabulary was untaught.
   */
  candidates?: Record<string, number[]>;
  realizations: Record<string, SectionRealization>;
  /**
   * Multiword units such as `ottaa mukaan`, possibly discontinuous. Each
   * unit's `tokens` are payload token indices. Absent when there are none.
   */
  mwes?: SectionMwe[];
  /**
   * Spoken block index (as a string key) to the index of its appended
   * "standard wording" block. Standard blocks are appended after the normal
   * flow. Absent when the section has no spoken/standard toggle.
   */
  alt?: Record<string, number>;
}

/** One token, materialised only when the panel actually needs it. */
export interface SectionToken {
  index: number;
  blockIndex: number;
  start: number;
  length: number;
  realizationId: number | null;
  lemma: string | null;
  morph: SectionMorph | null;
  lexical: boolean;
}

export const TOKEN_COLUMNS = {
  block: 0,
  start: 1,
  length: 2,
  realization: 3,
  lemma: 4,
  morph: 5,
  lexical: 6,
} as const;

export function tokenCount(section: SectionPayload): number {
  return Math.floor(section.tokens.length / section.stride);
}

/**
 * A lowercase word linked to a capitalised proper-noun card is a spelling
 * collision, not a match: `oman` (genitive of oma, "own") linked to Oman the
 * country, `maltan` to Malta, `palauta` to Palau (audit G-8). Acting on such a
 * link would stage or seed the wrong card in the learner's course, so the
 * reader treats the word as unlinked instead. All-caps headwords (WC, CV) are
 * abbreviations that running text writes in lowercase too, and stay linked.
 */
export function isCaseCollision(
  section: SectionPayload,
  surface: string,
  realizationId: number
): boolean {
  const headword = section.realizations[String(realizationId)]?.t;
  if (!headword || !startsLower(surface)) return false;
  return startsUpper(headword) && headword !== headword.toUpperCase();
}

function startsLower(text: string): boolean {
  const first = text.charAt(0);
  return first !== first.toUpperCase() && first === first.toLowerCase();
}

function startsUpper(text: string): boolean {
  const first = text.charAt(0);
  return first !== first.toLowerCase() && first === first.toUpperCase();
}

/**
 * Read one token. Deliberately not a precomputed array of objects: a chapter
 * runs to tens of thousands of tokens, and materialising them all costs memory
 * and a long first paint for data only the clicked word ever needs.
 */
export function readToken(section: SectionPayload, index: number): SectionToken {
  const base = index * section.stride;
  const columns = section.tokens;
  const lemmaIndex = columns[base + TOKEN_COLUMNS.lemma];
  const morphIndex = columns[base + TOKEN_COLUMNS.morph];
  const realizationId = columns[base + TOKEN_COLUMNS.realization];
  const blockIndex = columns[base + TOKEN_COLUMNS.block];
  const start = columns[base + TOKEN_COLUMNS.start];
  const length = columns[base + TOKEN_COLUMNS.length];
  const surface = section.blocks[blockIndex]?.t.slice(start, start + length) ?? "";
  return {
    index,
    blockIndex,
    start,
    length,
    realizationId:
      realizationId > 0 && !isCaseCollision(section, surface, realizationId)
        ? realizationId
        : null,
    lemma: lemmaIndex >= 0 ? section.lemmas[lemmaIndex] ?? null : null,
    morph: morphIndex >= 0 ? section.morphs[morphIndex] ?? null : null,
    lexical: columns[base + TOKEN_COLUMNS.lexical] === 1,
  };
}

/** Token indices belonging to each block, in reading order. */
export function tokensByBlock(section: SectionPayload): number[][] {
  const grouped: number[][] = section.blocks.map(() => []);
  const total = tokenCount(section);
  for (let index = 0; index < total; index += 1) {
    const block = section.tokens[index * section.stride + TOKEN_COLUMNS.block];
    grouped[block]?.push(index);
  }
  return grouped;
}

export function surfaceOf(section: SectionPayload, token: SectionToken): string {
  return section.blocks[token.blockIndex].t.slice(
    token.start,
    token.start + token.length
  );
}

/** Taught realizations that could own this token, when more than one could. */
/**
 * One position in a compound word.
 *
 * `options` carries every lemma the analyses proposed for this position. One
 * option is settled; more than one means this part alone is in dispute, which
 * is the only honest question to ask about a word like `erillishauissa`
 * (erillis + haku/hauki).
 */
export interface CompoundPart {
  options: { lemma: string; realizationId: number | null }[];
  settled: boolean;
}

/**
 * The parts of a compound, or an empty array when the token is not one.
 *
 * A compound is NOT an ambiguity. `vanhempainillat` is vanhempi AND ilta --
 * "parents' evenings" -- so asking a learner to choose between them is a
 * multiple-choice with no correct answer. Measured on the Finnish cache, 84% of
 * the tokens the reader flagged as ambiguous were actually compounds.
 */
export function compoundOf(
  section: SectionPayload,
  token: SectionToken
): CompoundPart[] {
  const raw = section.compounds?.[String(token.index)];
  if (!raw) return [];
  return raw.map((part) => {
    const options = ("opts" in part ? part.opts : [part]).map((option) => ({
      lemma: option.t,
      realizationId:
        option.r > 0 && !isCaseCollision(section, option.t, option.r) ? option.r : null,
    }));
    return { options, settled: options.length === 1 };
  });
}

export function candidatesOf(
  section: SectionPayload,
  token: SectionToken
): { id: number; realization: SectionRealization }[] {
  const ids = section.candidates?.[String(token.index)];
  if (!ids) return [];
  const surface = surfaceOf(section, token);
  return ids
    .filter((id) => !isCaseCollision(section, surface, id))
    .map((id) => ({ id, realization: section.realizations[String(id)] }))
    .filter((entry) => Boolean(entry.realization));
}

export function realizationOf(
  section: SectionPayload,
  token: SectionToken
): SectionRealization | null {
  if (token.realizationId === null) return null;
  return section.realizations[String(token.realizationId)] ?? null;
}

/**
 * Readable morphology for the word panel.
 *
 * Voikko's own vocabulary is Finnish grammatical terminology (`sisaeronto`),
 * which is precise and useless to a learner reading in English. Unmapped values
 * pass through rather than being hidden, so a gap shows up as a raw term instead
 * of silently vanishing.
 */
const CASE_NAMES: Record<string, string> = {
  nimento: "nominative",
  omanto: "genitive",
  osanto: "partitive",
  olento: "essive",
  tulento: "translative",
  sisaolento: "inessive",
  sisaeronto: "elative",
  sisatulento: "illative",
  ulkoolento: "adessive",
  ulkoeronto: "ablative",
  ulkotulento: "allative",
  vajanto: "abessive",
  seuranto: "comitative",
  keinonto: "instructive",
  kerronto: "instructive",
};

const FEATURE_LABELS: Record<string, string> = {
  sijamuoto: "case",
  number: "number",
  person: "person",
  tense: "tense",
  mood: "mood",
  participle: "participle",
  comparison: "comparison",
  possessive: "possessive",
  clitic: "clitic",
  negative: "negative",
  focus: "focus",
};

export function describeMorph(morph: SectionMorph | null): string[] {
  if (!morph) return [];
  const parts: string[] = [];
  // `X` is the universal POS tag for "unknown". Rendering it lowercased put a
  // bare `x` in the panel beside the gloss, which reads as noise rather than
  // as information the learner can use.
  if (morph.p && morph.p !== "X") parts.push(morph.p.toLowerCase());
  for (const [key, raw] of Object.entries(morph.f)) {
    const value = Array.isArray(raw) ? raw.join(", ") : raw;
    const readable = key === "sijamuoto" ? CASE_NAMES[value] ?? value : value;
    parts.push(`${FEATURE_LABELS[key] ?? key} ${String(readable).replace(/_/g, " ")}`);
  }
  return parts;
}

/**
 * The multiword unit that owns this token, or null. A discontinuous unit is
 * found from any of its tokens. When units overlap, the first listed wins.
 */
export function mweOf(
  section: SectionPayload,
  tokenIndex: number
): SectionMwe | null {
  for (const unit of section.mwes ?? []) {
    if (unit.tokens.includes(tokenIndex)) return unit;
  }
  return null;
}

/** True when the section has a spoken/standard toggle. */
export function hasAlt(section: SectionPayload): boolean {
  return Object.keys(section.alt ?? {}).length > 0;
}

/** Standard block indices: the values of `alt`. Empty without `alt`. */
export function altTargets(section: SectionPayload): Set<number> {
  const alt: Record<string, number> = section.alt ?? {};
  return new Set(Object.values(alt));
}

/**
 * Block indices to render, in order. Standard blocks are kept out of the
 * normal flow; in standard mode each spoken block is replaced by its standard
 * block. A standard block shared by several spoken blocks renders once, at the
 * place of the first of them, so no block index is ever returned twice.
 */
export function displayBlocks(
  section: SectionPayload,
  standard: boolean
): number[] {
  const alt: Record<string, number> = section.alt ?? {};
  const targets = altTargets(section);
  const shown: number[] = [];
  const emitted = new Set<number>();
  for (let index = 0; index < section.blocks.length; index += 1) {
    if (targets.has(index)) continue;
    const swap = standard ? alt[String(index)] : undefined;
    const block = swap ?? index;
    if (emitted.has(block)) continue;
    emitted.add(block);
    shown.push(block);
  }
  return shown;
}

/**
 * `shown` without the section's leading heading block when the page already
 * prints that heading as its title (exact text, trimmed). The left-out entry is
 * the first one, and only when it is block 0 or block 0's standard wording.
 */
export function withoutRepeatedTitle(
  section: SectionPayload,
  shown: number[],
  pageTitle?: string
): number[] {
  if (pageTitle === undefined || shown.length === 0) return shown;
  const first = section.blocks[0];
  if (!first || first.k !== "heading") return shown;
  if (first.t.trim() !== pageTitle.trim()) return shown;
  const alt: Record<string, number> = section.alt ?? {};
  if (shown[0] === 0 || shown[0] === alt["0"]) return shown.slice(1);
  return shown;
}
