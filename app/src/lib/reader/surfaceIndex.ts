import {
  loadChunk,
  loadIndex,
  type LanguageCode,
  type LessonMember,
} from "../content";
import { cardEnglish, courseCard } from "../displayOverrides";
import { foldYo } from "../yoFold";

export interface SurfaceNotionMatch {
  nid: string;
  lemma: string;
  english: string;
  /** Compiled frequency score; LOWER is more frequent. Ranks ambiguous matches. */
  fStar?: number;
  /** Only the card's second or third line gives this form (one card per word). */
  laterLine?: true;
}

export type SurfaceFormIndex = Map<string, SurfaceNotionMatch[]>;

type ForwardCompatibleMember = LessonMember & {
  normalized_target?: unknown;
  typing_accepts?: unknown;
};

function normalizedSurface(value: string): string {
  return value.normalize("NFC").trim().toLocaleLowerCase("fi-FI");
}

function collectStrings(value: unknown, output: string[]): void {
  if (typeof value === "string") {
    if (value.trim()) output.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, output);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectStrings(item, output);
    }
  }
}

/**
 * `extras.forms` keys that describe a word rather than spell one of its forms:
 * the sv/de article, ru/de gender, ru aspect (and the aspect PARTNER, which is
 * a different verb) and de number. Indexing them made the surface "en" match
 * every Swedish en-noun, so the reader glossed the article as "gång".
 */
const NON_FORM_KEYS: ReadonlySet<string> = new Set(["article", "gender", "aspect", "aspect_partner", "number"]);

function inflectedForms(forms: unknown, output: string[]): void {
  if (!forms || typeof forms !== "object" || Array.isArray(forms)) {
    collectStrings(forms, output);
    return;
  }
  for (const [key, value] of Object.entries(forms as Record<string, unknown>)) {
    if (!NON_FORM_KEYS.has(key)) collectStrings(value, output);
  }
}

function memberForms(member: LessonMember): string[] {
  const compatible = member as ForwardCompatibleMember;
  const forms: string[] = [member.target];
  collectStrings(
    compatible.normalized_target ?? member.extras?.normalized_target,
    forms
  );
  collectStrings(
    compatible.typing_accepts ?? member.extras?.typing_accepts,
    forms
  );
  inflectedForms(member.extras?.forms, forms);
  inflectedForms(courseCard(member).lines?.[0]?.forms, forms);
  return forms;
}

/** The forms of a card's second and third line, also of a line that has left its face (cardFaces.ts). */
function laterLineForms(member: LessonMember): string[] {
  const forms: string[] = [];
  for (const line of courseCard(member).lines?.slice(1) ?? []) inflectedForms(line.forms, forms);
  return forms;
}

/**
 * Phase-1 exact surface index. This intentionally performs no stemming or
 * morphological analysis: an inflection absent from shipped course forms is
 * unmatched (level 0) until the later Voikko analysis worker lands.
 */
export function buildSurfaceFormIndex(
  members: readonly LessonMember[]
): SurfaceFormIndex {
  const result: SurfaceFormIndex = new Map();
  const headwordOf = new Map<SurfaceNotionMatch, string>();
  for (const member of members) {
    const fStar = (member as LessonMember & { f_star?: unknown }).f_star;
    const entry: SurfaceNotionMatch = {
      nid: member.nid,
      lemma: member.target,
      english: cardEnglish(member),
      ...(typeof fStar === "number" && Number.isFinite(fStar) ? { fStar } : {}),
    };
    const add = (forms: readonly string[], match: SurfaceNotionMatch) => {
      headwordOf.set(match, normalizedSurface(member.target));
      for (const form of new Set(forms.map(normalizedSurface))) {
        if (!form) continue;
        const matches = result.get(form) ?? [];
        if (!matches.some((candidate) => candidate.nid === member.nid)) {
          matches.push(match);
          result.set(form, matches);
        }
      }
    };
    add(memberForms(member), entry);
    // Second, so a form that line 1 gives too is not marked.
    add(laterLineForms(member), { ...entry, laterLine: true });
  }
  // Rank each surface's matches: the word whose own headword IS this surface
  // first, then the more frequent word. Stable, so ties keep course order.
  for (const [form, matches] of result) {
    if (matches.length < 2) continue;
    matches.sort(
      (a, b) =>
        Number(headwordOf.get(b) === form) - Number(headwordOf.get(a) === form) ||
        compareFrequency(a, b)
    );
  }
  return result;
}

/** Lower fStar is more frequent; a missing score sorts after any score. */
export function compareFrequency(a: SurfaceNotionMatch, b: SurfaceNotionMatch): number {
  return (a.fStar ?? Number.POSITIVE_INFINITY) - (b.fStar ?? Number.POSITIVE_INFINITY) || 0;
}

/**
 * ё = е fallback keys: each index key that holds ё, under its е spelling, unless that е spelling is
 * itself a key (an exact course form always wins, so все never reads as всё). Built once per index, on the first miss.
 */
const yoFallbacks = new WeakMap<SurfaceFormIndex, Map<string, SurfaceNotionMatch[]>>();

function yoFallback(index: SurfaceFormIndex): Map<string, SurfaceNotionMatch[]> {
  const cached = yoFallbacks.get(index);
  if (cached) return cached;
  const fallback = new Map<string, SurfaceNotionMatch[]>();
  for (const [form, matches] of index) {
    const folded = foldYo(form);
    if (folded === form || index.has(folded)) continue;
    const merged = fallback.get(folded);
    if (!merged) { fallback.set(folded, matches); continue; }
    // A card in both lists stands once, and counts as a later line's only when both forms are.
    const next = [
      ...merged.map((seen) => (seen.laterLine && matches.find((match) => match.nid === seen.nid && !match.laterLine)) || seen),
      ...matches.filter((match) => !merged.some((seen) => seen.nid === match.nid)),
    ];
    // Same order as buildSurfaceFormIndex: the word whose own headword folds to this key first, then frequency.
    const own = (match: SurfaceNotionMatch) => Number(foldYo(normalizedSurface(match.lemma)) === folded);
    fallback.set(folded, next.sort((a, b) => own(b) - own(a) || compareFrequency(a, b)));
  }
  yoFallbacks.set(index, fallback);
  return fallback;
}

/** Every card the surface matches, best first; empty when none does. */
export function matchSurfaceForms(
  index: SurfaceFormIndex,
  surface: string
): readonly SurfaceNotionMatch[] {
  const key = normalizedSurface(surface);
  const exact = index.get(key);
  if (exact?.length) return exact;
  const folded = foldYo(key);
  // Every fallback key holds Cyrillic е, so any other miss ends here without building the fallback map.
  if (!folded.includes("\u0435")) return [];
  // Text with ё and a course form with е; then a course form with ё (also when both spell some ё, not the same ones).
  return (folded !== key ? index.get(folded) : undefined) ?? yoFallback(index).get(folded) ?? [];
}

export function matchSurfaceForm(
  index: SurfaceFormIndex,
  surface: string
): SurfaceNotionMatch | undefined {
  return matchSurfaceForms(index, surface)[0];
}

export function applySurfacePicks(
  index: SurfaceFormIndex,
  picks: Record<string, string> | undefined
): SurfaceFormIndex {
  if (!picks) return index;
  for (const [surface, nid] of Object.entries(picks)) {
    const matches = index.get(normalizedSurface(surface));
    if (!matches) continue;
    const pickIndex = matches.findIndex((match) => match.nid === nid);
    if (pickIndex <= 0) continue;
    const [picked] = matches.splice(pickIndex, 1);
    if (picked) matches.unshift(picked);
  }
  yoFallbacks.delete(index); // a merged fallback list would miss the new pick order; rebuilt on the next miss
  return index;
}

/** Hydrate every shipped course chunk once, then build the client index. */
export async function loadSurfaceFormIndex(
  language: LanguageCode
): Promise<SurfaceFormIndex> {
  const index = await loadIndex(language);
  const lessons = [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ];
  const subunits = [...new Set(lessons.map((lesson) => lesson.subunit))];
  const chunks = await Promise.all(
    subunits.map((subunit) => loadChunk(language, subunit))
  );
  const members = chunks.flatMap((chunk) => Object.values(chunk.lessons).flat());
  return applySurfacePicks(buildSurfaceFormIndex(members), index.surface_picks);
}
