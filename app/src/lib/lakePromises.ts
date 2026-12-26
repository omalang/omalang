/**
 * What a lake may promise: only unlocks with something to open in
 * this language, except Grammar for a language in
 * PROMISE_GRAMMAR_BEFORE_PUBLICATION_LANGS. Lakes
 * promise Grammar wherever the product has it, even before a published topic
 * (Swedish until its grammar ships). That reverses the promise rule for
 * Grammar only in those languages; other unlocks stay content-aware, and so
 * does Grammar in every other language. The lake moment still says Grammar
 * opens once its first topic is published.
 *
 * The source of truth for the Reader, and for Grammar once the override is
 * reverted, is the published catalogue's topics (loadGrammarCatalog; no
 * catalogue is 0) and the product flags that decide whether Grammar and the
 * Reader exist at all. While the override applies to the language, no line
 * waits on or reads the catalogue for a Grammar promise.
 */
import type { LanguageCode } from "./content";
import { guidedBuildEnabled } from "./guidedFlag";
import { GUIDED_LANGUAGES } from "./guidedLessons";
import type { Lake, LakeFeature } from "./lakeSchedule";

/**
 * Lakes promise Grammar wherever
 * the product has Grammar, even before the language has a published topic
 * (Swedish until its grammar ships). Reverses the promise rule for Grammar
 * only; other unlocks stay content-aware. Revert this commit to undo.
 */
export const PROMISE_GRAMMAR_BEFORE_PUBLICATION_LANGS: ReadonlySet<string> = new Set(["sv"]);

export interface LakeContent {
  /** Features with nothing to open in this language: no lake promises them. */
  readonly unpublished: ReadonlySet<LakeFeature>;
  /** Features whose content is still being read: a line naming one waits. */
  readonly pending: ReadonlySet<LakeFeature>;
}

/**
 * Whether these unlocks name a feature that depends on published content.
 * False for an override language: no line waits on, or reads, the catalogue
 * for a Grammar promise in that language. Every other language still does
 * when the line names Grammar.
 */
export function needsLakeContent(unlocks: readonly string[], lang?: string): boolean {
  return unlocks.includes("feature:grammar") && !PROMISE_GRAMMAR_BEFORE_PUBLICATION_LANGS.has(lang ?? "") && !grammarInLessons(lang);
}

/**
 * Whether the grammar Patterns are taught inside the lessons: the language is a Guided language and the Guided switch is
 * on (the rule of `guidedGateApplies`, read here without React). A lake then promises no Grammar to come:
 * the Patterns are in the lessons already, so "Grammar opens" would announce what the learner has been playing. The Grammar
 * tab is still opened by the lake, so a line about a lake already reached ("Grammar opened") stays as it is.
 */
export function grammarInLessons(lang: string | undefined): boolean {
  return lang !== undefined && guidedBuildEnabled() && GUIDED_LANGUAGES.includes(lang);
}

/**
 * What a language has to open. `grammarTopics`: the published topics;
 * undefined while they are read; null when the catalogue couldn't be read.
 * For an override language, Grammar is unpublished only when it is off; it
 * is never pending, and topics never make it unpublished. Every other
 * language follows the rule: pending while the topics are read, unpublished
 * when the count is 0 or null. The Reader rule is unchanged.
 */
export function lakeContent(input: {
  readonly lang?: string;
  readonly grammarEnabled: boolean;
  readonly readerEnabled: boolean;
  readonly grammarTopics: number | null | undefined;
}): LakeContent {
  const unpublished = new Set<LakeFeature>();
  const pending = new Set<LakeFeature>();
  if (!input.grammarEnabled || grammarInLessons(input.lang)) unpublished.add("feature:grammar");
  else if (!PROMISE_GRAMMAR_BEFORE_PUBLICATION_LANGS.has(input.lang ?? "")) {
    if (input.grammarTopics === undefined) pending.add("feature:grammar");
    else if (input.grammarTopics === null || input.grammarTopics <= 0) unpublished.add("feature:grammar");
  }
  if (!input.readerEnabled) unpublished.add("feature:reader");
  return { unpublished, pending };
}

/**
 * The unlocks a line may name: those with something to open. Null while one
 * of them is still being read, so the line waits instead of changing.
 */
export function promisedUnlocks<U extends string>(unlocks: readonly U[], content: LakeContent): readonly U[] | null {
  if (unlocks.some((unlock) => content.pending.has(unlock as LakeFeature))) return null;
  const kept = unlocks.filter((unlock) => !content.unpublished.has(unlock as LakeFeature));
  return kept.length === unlocks.length ? unlocks : kept;
}

/** A lake as a line may promise it (its unlocks narrowed); null while unknown. */
export function promisedLake<L extends Pick<Lake, "unlocks">>(lake: L, content: LakeContent): L | null {
  const unlocks = promisedUnlocks(lake.unlocks, content);
  if (unlocks === null) return null;
  return unlocks === lake.unlocks ? lake : { ...lake, unlocks };
}

// ── Reading the topics ──────────────────────────────────────────────────────

/** Published grammar topics by language, once read in this page's lifetime. */
const knownGrammarTopics = new Map<string, number>();

/** The topics already read for a language in this page's lifetime. */
export function knownGrammarTopicCount(lang: string): number | undefined {
  return knownGrammarTopics.get(lang);
}

/** The published catalogue, loaded on demand so no page bundles it for a line. */
async function loadCatalog(lang: LanguageCode) {
  const { loadGrammarCatalog } = await import("./grammarCatalog");
  return loadGrammarCatalog(lang);
}

/** How long a promise waits for the catalogue before it goes without. */
export const GRAMMAR_TOPICS_WAIT_MS = 1500;

/**
 * The published grammar topics (0: no catalogue published); on a failed or
 * late read (past `waitMs`; null waits for it), what was known, else null,
 * so nothing waits on a stalled request. The catalogue is memoised per
 * language, so Home, the trail and a session end share one read, and a late
 * one still lands there.
 */
export async function readGrammarTopicCount(
  lang: LanguageCode,
  waitMs: number | null = GRAMMAR_TOPICS_WAIT_MS,
  load: (lang: LanguageCode) => Promise<{ readonly concepts: readonly unknown[] } | null> = loadCatalog
): Promise<number | null> {
  const read = (async () => {
    const catalog = await load(lang);
    const count = catalog ? catalog.concepts.length : 0;
    knownGrammarTopics.set(lang, count);
    return count;
  })();
  read.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    if (waitMs !== null) timer = setTimeout(() => resolve(null), waitMs);
  });
  try {
    const count = await Promise.race([read, late]);
    return count ?? knownGrammarTopics.get(lang) ?? null;
  } catch {
    return knownGrammarTopics.get(lang) ?? null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The content for lines naming these unlocks, reading the grammar catalogue
 * only when they name Grammar in a language that is not overridden. For an
 * override language, nothing reads the catalogue for a promise, and the
 * result is settled (Grammar is not pending).
 */
export async function readLakeContent(
  lang: LanguageCode,
  unlocks: readonly string[],
  flags: { readonly grammarEnabled: boolean; readonly readerEnabled: boolean },
  waitMs = GRAMMAR_TOPICS_WAIT_MS
): Promise<LakeContent> {
  const grammarTopics = flags.grammarEnabled && needsLakeContent(unlocks, lang)
    ? await readGrammarTopicCount(lang, waitMs)
    : knownGrammarTopics.get(lang) ?? null;
  return lakeContent({ ...flags, lang, grammarTopics });
}
