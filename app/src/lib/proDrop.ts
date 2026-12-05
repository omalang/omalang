

export const PRO_DROP_PERSONS = ["1sg", "2sg", "1pl", "2pl"] as const;
export type ProDropPerson = (typeof PRO_DROP_PERSONS)[number];

export interface ProDropPronoun {
  /** The nominative form, lowercase. */
  form: string;
  person: ProDropPerson;
  /** Finite verb endings that carry this person (fi minä: "n", sinä: "t"). */
  endings: readonly string[];
}

export interface ProDropLanguage {
  pronouns: readonly ProDropPronoun[];
  /** Enclitics taken off a verb before its ending is read (fi: -kin, -han, ...). */
  clitics: readonly string[];
  /** Enclitics that make a question verb, which may stand before its pronoun (fi: -ko, -kö). */
  questionClitics: readonly string[];
  /** Words that end in a person ending but are not a finite verb of that person (fi: "on", 3rd person of olla;
   *  "ensin", an adverb). Never taken as the verb that licenses a drop. Optional in the table (none when absent). */
  notFinite: readonly string[];
}

export type ProDropTable = ReadonlyMap<string, ProDropLanguage>;

/** Word order of a text: "word" for a sentence as written, "free" for a token multiset. */
export type ProDropOrder = "word" | "free";

const LANGUAGE_RE = /^[a-z]{2,3}$/;
const LOWER_WORD_RE = /^\p{Ll}+$/u;
const WORD_RE = /^[\p{L}\p{M}]+$/u;
const LEAD_RE = /^[\p{P}\p{S}]*/u;
const TRAIL_RE = /[\p{P}\p{S}]*$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(value);
  return expected.every((key) => Object.hasOwn(value, key)) && keys.every((key) => expected.includes(key) || optional.includes(key));
}

function wordList(value: unknown, label: string, errors: string[], allowEmpty: boolean): string[] | null {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    errors.push(`${label}: must be a ${allowEmpty ? "" : "non-empty "}list`);
    return null;
  }
  const words: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.normalize("NFC") !== item || !LOWER_WORD_RE.test(item)) {
      errors.push(`${label}: ${JSON.stringify(item)} is not a lowercase word`);
      return null;
    }
    if (words.includes(item)) {
      errors.push(`${label}: ${JSON.stringify(item)} is listed twice`);
      return null;
    }
    words.push(item);
  }
  return words;
}

/**
 * Validate a pronoun table. A language entry with any error is left out of `table` (so it has no pro-drop, the
 * grading of before this rule) and named in `errors`; the rest of the table still loads.
 */
export function validateProDropTable(raw: unknown): { table: ProDropTable; errors: string[] } {
  const errors: string[] = [];
  const table = new Map<string, ProDropLanguage>();
  if (!isRecord(raw) || !hasExactKeys(raw, ["schema", "languages"]) || raw.schema !== 1 || !isRecord(raw.languages)) {
    return { table, errors: ["table: needs exactly schema 1 and a languages object"] };
  }
  for (const [code, entry] of Object.entries(raw.languages)) {
    const label = `languages.${code}`;
    const before = errors.length;
    if (!LANGUAGE_RE.test(code)) errors.push(`${label}: not a language code`);
    if (!isRecord(entry) || !hasExactKeys(entry, ["pronouns", "clitics", "questionClitics"], ["notFinite"])) {
      errors.push(`${label}: needs exactly pronouns, clitics and questionClitics, and optionally notFinite`);
      continue;
    }
    const clitics = wordList(entry.clitics, `${label}.clitics`, errors, true);
    const questionClitics = wordList(entry.questionClitics, `${label}.questionClitics`, errors, true);
    const notFinite = Object.hasOwn(entry, "notFinite") ? wordList(entry.notFinite, `${label}.notFinite`, errors, true) : [];
    const pronouns: ProDropPronoun[] = [];
    if (!Array.isArray(entry.pronouns)) {
      errors.push(`${label}.pronouns: must be a list`);
    } else {
      entry.pronouns.forEach((pronoun: unknown, index: number) => {
        const at = `${label}.pronouns[${index}]`;
        if (!isRecord(pronoun) || !hasExactKeys(pronoun, ["form", "person", "endings"])) {
          errors.push(`${at}: needs exactly form, person and endings`);
          return;
        }
        const form = wordList([pronoun.form], `${at}.form`, errors, false)?.[0];
        const endings = wordList(pronoun.endings, `${at}.endings`, errors, false);
        const person = PRO_DROP_PERSONS.find((each) => each === pronoun.person);
        if (!person) errors.push(`${at}.person: must be one of ${PRO_DROP_PERSONS.join(", ")}`);
        if (form && pronouns.some((each) => each.form === form)) errors.push(`${at}.form: "${form}" is listed twice`);
        else if (form && endings && person) pronouns.push({ form, person, endings });
      });
    }
    if (errors.length === before && clitics && questionClitics && notFinite && pronouns.length > 0) {
      table.set(code, { pronouns, clitics, questionClitics, notFinite });
    }
  }
  return { table, errors };
}

// This release has no language-specific pro-drop data.
export const PRO_DROP_TABLE: ProDropTable = new Map();

interface Token {
  lead: string;
  core: string;
  trail: string;
  /** r4 (B3): the linked part the token came from, when the text is several parts joined. */
  part?: number;
}

function tokenize(text: string): Token[] {
  return text
    .normalize("NFC")
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .map((raw) => {
      const lead = LEAD_RE.exec(raw)?.[0] ?? "";
      const rest = raw.slice(lead.length);
      const trail = TRAIL_RE.exec(rest)?.[0] ?? "";
      return { lead, core: rest.slice(0, rest.length - trail.length), trail };
    });
}

/** The word, then the word with up to `depth` enclitics taken off its end. */
function withoutClitics(word: string, clitics: readonly string[], depth: number): string[] {
  const forms = [word];
  let frontier = [word];
  for (let step = 0; step < depth; step++) {
    const next: string[] = [];
    for (const form of frontier) {
      for (const clitic of clitics) {
        if (form.length > clitic.length + 1 && form.endsWith(clitic)) next.push(form.slice(0, -clitic.length));
      }
    }
    forms.push(...next);
    frontier = next;
  }
  return forms;
}

function endsInPerson(form: string, pronoun: ProDropPronoun): boolean {
  return pronoun.endings.some((ending) => form.length > ending.length && form.endsWith(ending));
}

/** A word that ends in the pronoun's person ending: "olen", "olenkin", "en" for minä. Not yet a verb (see finiteFor). */
function carriesPerson(word: string, pronoun: ProDropPronoun, language: ProDropLanguage): boolean {
  return WORD_RE.test(word) && withoutClitics(word, language.clitics, 2).some((form) => endsInPerson(form, pronoun));
}

/** A word the table lists as not a finite verb ("on", "ensin"), also with enclitics on it. */
function notFinite(word: string, language: ProDropLanguage): boolean {
  return withoutClitics(word, language.clitics, 2).some((form) => language.notFinite.includes(form));
}

/** The finite verb that carries the pronoun's person (r3, B1): it ends in the person's ending and is not listed as
 *  a non-finite word. r5 (B1): a question form counts only through the questionStem check. */
function finiteFor(word: string, pronoun: ProDropPronoun, language: ProDropLanguage): boolean {
  return carriesPerson(word, pronoun, language) && !notFinite(word, language) && questionFormAgrees(word, pronoun, language);
}

/** r5 (B1): when the word, with enclitics taken off, is a question form, its stem must pass questionStem, so the -n
 *  of a trailing -han/-hän never makes "onkohan" or "ensinköhän" a verb of minä (both licensing routes use this). */
function questionFormAgrees(word: string, pronoun: ProDropPronoun, language: ProDropLanguage): boolean {
  const stems = withoutClitics(word, language.clitics, 2).flatMap((form) =>
    language.questionClitics
      .filter((clitic) => form.length > clitic.length && form.endsWith(clitic))
      .map((clitic) => form.slice(0, -clitic.length))
  );
  return stems.length === 0 || stems.some((stem) => questionStem(stem, pronoun, language));
}

/** A question verb that carries the pronoun's person: "oletko", "oletkohan" for sinä. r4 (B1): the stem left once
 *  the question enclitic is off must not be a listed non-verb ("ensinkö", "onkohan" never license a drop). */
function questionVerb(word: string, pronoun: ProDropPronoun, language: ProDropLanguage): boolean {
  if (!WORD_RE.test(word) || notFinite(word, language)) return false;
  return withoutClitics(word, language.clitics, 1).some((form) =>
    language.questionClitics.some(
      (clitic) => form.length > clitic.length && form.endsWith(clitic) && questionStem(form.slice(0, -clitic.length), pronoun, language)
    )
  );
}

/** The stem of a question verb: it carries the person and is not a listed non-verb (r4, B1). */
function questionStem(stem: string, pronoun: ProDropPronoun, language: ProDropLanguage): boolean {
  return endsInPerson(stem, pronoun) && !notFinite(stem, language);
}

type Drop = { index: number; mode: "next" | "question" | "free" };

/**
 * The pronouns of an AUTHORED text that may be left out (r3): each one's agreeing finite verb stands in the same
 * clause of this text. Called on accepted forms only, never on the learner's text.
 */
function droppable(tokens: readonly Token[], language: ProDropLanguage, code: string, order: ProDropOrder): Drop[] {
  const lower = tokens.map((token) => token.core.toLocaleLowerCase(code));
  const pronounAt = (index: number) => language.pronouns.find((pronoun) => pronoun.form === lower[index]);
  const drops: Drop[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const pronoun = pronounAt(index);
    if (!pronoun) continue;
    if (order === "free") {
      // The only listed pronoun, so it occurs once too ("minä minä opiskelen" keeps both).
      const alone = lower.every((word, at) => at === index || !pronounAt(at));
      const carried = lower.some(
        (word, at) =>
          at !== index &&
          !pronounAt(at) &&
          (finiteFor(word, pronoun, language) || questionVerb(word, pronoun, language))
      );
      if (alone && carried) drops.push({ index, mode: "free" });
      continue;
    }
    const token = tokens[index];
    if (token.trail === "" && verbInClause(tokens, lower, index, pronoun, language, pronounAt)) {
      drops.push({ index, mode: "next" });
      continue;
    }
    const previous = tokens[index - 1];
    if (token.lead === "" && previous && previous.trail === "" && !pronounAt(index - 1) && questionVerb(lower[index - 1], pronoun, language)) {
      drops.push({ index, mode: "question" });
    }
  }
  return drops;
}

/** Whether the pronoun at `index` has its agreeing finite verb after it in its clause: the first word after it that
 *  carries its person and is not listed as non-finite (words in between, such as an adverb, may stand there). The
 *  clause ends at a word with punctuation after it (that word still counts), before a word with punctuation in front
 *  of it, and before another listed pronoun. An arbitrary word outside the clause is never taken as the verb. */
function verbInClause(
  tokens: readonly Token[],
  lower: readonly string[],
  index: number,
  pronoun: ProDropPronoun,
  language: ProDropLanguage,
  pronounAt: (index: number) => ProDropPronoun | undefined
): boolean {
  for (let at = index + 1; at < tokens.length; at++) {
    if (tokens[at].lead !== "" || pronounAt(at)) return false;
    if (finiteFor(lower[at], pronoun, language)) return true;
    if (tokens[at].trail !== "") return false;
  }
  return false;
}

function startsUpper(word: string, code: string): boolean {
  const first = Array.from(word)[0] ?? "";
  return first !== "" && first !== first.toLocaleLowerCase(code);
}

function capitalise(word: string, code: string): string {
  const [first = "", ...rest] = Array.from(word);
  return first.toLocaleUpperCase(code) + rest.join("");
}

/** The text with the given pronouns left out. Edge punctuation of a dropped pronoun moves to the word that carried
 *  it, and so does a capital first letter ("Minä olen" -> "Olen"). */
function without(tokens: readonly Token[], drops: readonly Drop[], code: string): string {
  return withoutTokens(tokens, drops, code).map((token) => token.lead + token.core + token.trail).join(" ");
}

/** The tokens left once the given pronouns are left out, with the moved punctuation and capital (see `without`). */
function withoutTokens(tokens: readonly Token[], drops: readonly Drop[], code: string): Token[] {
  const out = tokens.map((token) => ({ ...token }));
  for (const drop of [...drops].sort((a, b) => b.index - a.index)) {
    const gone = out[drop.index];
    if (drop.mode === "next") {
      const next = out[drop.index + 1];
      next.lead = gone.lead + next.lead;
      if (startsUpper(gone.core, code) && !startsUpper(next.core, code)) next.core = capitalise(next.core, code);
    } else if (drop.mode === "question") {
      out[drop.index - 1].trail += gone.trail;
    }
    out.splice(drop.index, 1);
  }
  return out;
}

/**
 * `text` with every droppable subject pronoun left out; `null` when the language has no pro-drop or nothing in the
 * text is droppable.
 */
export function proDropCanonical(text: string, language: string | null | undefined, order: ProDropOrder = "word"): string | null {
  const found = authoredDrops(text, language, order);
  return found && found.drops.length > 0 ? without(found.tokens, found.drops, found.code) : null;
}

/** The tokens of an authored text and its droppable pronouns; `null` when the language has no pro-drop. */
function authoredDrops(
  text: string,
  language: string | null | undefined,
  order: ProDropOrder
): { tokens: Token[]; drops: Drop[]; code: string } | null {
  const table = language ? PRO_DROP_TABLE.get(language) : undefined;
  if (!language || !table) return null;
  const tokens = tokenize(text);
  return { tokens, drops: droppable(tokens, table, language, order), code: language };
}

/**
 * Every form of the authored `text` with one or more of its droppable pronouns left out: the subsets with fewer
 * pronouns left out first, each in text order. Empty when the language has no pro-drop or nothing is droppable.
 * ("Minä arvaan, että sinä olet valmis." -> "Arvaan, että sinä olet valmis.", "Minä arvaan, että olet valmis.",
 * "Arvaan, että olet valmis.")
 */
export function proDropVariants(text: string, language: string | null | undefined, order: ProDropOrder = "word"): string[] {
  const found = authoredDrops(text, language, order);
  if (!found) return [];
  let subsets: Drop[][] = [[]];
  for (const drop of found.drops) subsets = [...subsets, ...subsets.map((subset) => [...subset, drop])];
  return subsets
    .filter((subset) => subset.length > 0)
    .sort((a, b) => a.length - b.length)
    .map((subset) => without(found.tokens, subset, found.code));
}

/**
 * Linked parts of one authored sentence (r4, B3): every way to leave out one or more of the sentence's droppable
 * pronouns, as the text left in each part (fewer left out first). Droppability is read from the whole sentence, the
 * parts joined in order, so a pronoun in one part may be licensed by its verb in another; each token stays in its own
 * part, so a pronoun never moves between parts. Empty when the language has no pro-drop or nothing is droppable.
 */
export function proDropPartVariants(parts: readonly string[], language: string | null | undefined, order: ProDropOrder = "word"): string[][] {
  const found = authoredDrops(parts.join(" "), language, order);
  if (!found) return [];
  const owners = parts.flatMap((part, index) => tokenize(part).map(() => index));
  const tokens = found.tokens.map((token, at) => ({ ...token, part: owners[at] }));
  let subsets: Drop[][] = [[]];
  for (const drop of found.drops) subsets = [...subsets, ...subsets.map((subset) => [...subset, drop])];
  return subsets
    .filter((subset) => subset.length > 0)
    .sort((a, b) => a.length - b.length)
    .map((subset) => {
      const kept = withoutTokens(tokens, subset, found.code);
      return parts.map((_, index) =>
        kept.filter((token) => token.part === index).map((token) => token.lead + token.core + token.trail).join(" ")
      );
    });
}

/**
 * THE rule (PRODROP-GRADING r3): whether `typed` equals, under the caller's `normalize`, one of the `accepted`
 * (authored) forms with one or more of that form's droppable subject pronouns left out. Only that direction: a
 * pronoun the answer adds is never accepted here. False when the language has no pro-drop. An empty normalised
 * answer never matches. Callers check the exact forms first and keep their own normalisation, tiers and feedback; a
 * match is graded as the accepted form it matched.
 */
export function proDropMatches(
  typed: string,
  accepted: readonly string[],
  language: string | null | undefined,
  normalize: (value: string) => string,
  order: ProDropOrder = "word"
): boolean {
  if (!language || !PRO_DROP_TABLE.has(language)) return false;
  const answer = normalize(typed);
  return answer !== "" && accepted.some((form) => proDropVariants(form, language, order).some((variant) => normalize(variant) === answer));
}
