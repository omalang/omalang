import { createContext } from "react";
import { accountOwnedStorageKey } from "./localNamespace";
import { foldYo } from "./yoFold";

/**
 * Cloze diagnostic forms.
 *
 * The tree build puts up to six common inflected forms of each card's lemma
 * on its course-chunk entry as `df: [surface, slot][]`. (`extras.forms` is
 * already the canonical-form chip object, so the list uses its own key.)
 * Slot tags:
 * - fi nominals `<sg|pl>.<case>` (`sg.nom`, `pl.part`, `sg.iness`, ...);
 * - sv nominals `<indef|def>.<sg|pl>`;
 * - verbs and anything else: any other tag (`pres.3s`, `past`, `sup`, ...),
 *   never touched by the structural guard.
 */
export type DiagnosticForm = readonly [surface: string, slot: string];

/**
 * More cloze attempts increase the number of wrong options drawn from the same word's forms.
 * Keyed on the cloze exposure count (answered cloze attempts on the card),
 * not FSRS state: every word has one, including words never scheduled in the
 * cloze lane, and it only grows. Tune here.
 *
 *   exposures before this one | encounter | same-word forms
 *   0                         | 1st       | 0 (meaning only)
 *   1–2                       | 2nd–3rd   | 1
 *   3–5                       | 4th–6th   | 2
 *   6+                        | 7th+      | 3 (a pure form choice)
 */
export const CLOZE_FORM_RAMP: readonly { readonly fromExposures: number; readonly forms: number }[] = [
  { fromExposures: 0, forms: 0 },
  { fromExposures: 1, forms: 1 },
  { fromExposures: 3, forms: 2 },
  { fromExposures: 6, forms: 3 },
];

export function formCountForExposures(exposures: number): number {
  let forms = 0;
  for (const step of CLOZE_FORM_RAMP) if (exposures >= step.fromExposures) forms = step.forms;
  return forms;
}

/**
 * Enabled by default. Set localStorage `polku-cloze-diagnostic-forms` to `off` to opt out.
 */
export const CLOZE_DIAGNOSTIC_FORMS_DEFAULT_ON = true;
const ENABLE_KEY = "polku-cloze-diagnostic-forms";
export function clozeDiagnosticFormsEnabled(): boolean {
  try {
    const value = window.localStorage.getItem(accountOwnedStorageKey(ENABLE_KEY)) ?? window.localStorage.getItem(ENABLE_KEY);
    if (value === "on") return true;
    if (value === "off") return false;
  } catch {
    // Default below.
  }
  return CLOZE_DIAGNOSTIC_FORMS_DEFAULT_ON;
}

/** The member's form list, dropping malformed entries. */
export function memberDiagnosticForms(member: { df?: unknown }): DiagnosticForm[] {
  if (!Array.isArray(member.df)) return [];
  return member.df.filter((entry): entry is DiagnosticForm =>
    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && entry[0].trim() !== "" && typeof entry[1] === "string");
}

const FI_NOMINAL = /^(sg|pl)\.([a-z]+)$/;
const FI_STRUCTURAL_CASES = new Set(["nom", "gen", "part"]);
/** fi local cases: the inner and the outer series, each a static, a source and a goal case. */
const FI_LOCAL: Readonly<Record<string, readonly ["inner" | "outer", "static" | "source" | "goal"]>> = {
  iness: ["inner", "static"], elat: ["inner", "source"], ill: ["inner", "goal"],
  adess: ["outer", "static"], abl: ["outer", "source"], all: ["outer", "goal"],
};
const SV_NOMINAL = /^(indef|def)\.(sg|pl)$/;

const key = (value: string) => value.normalize("NFC").trim().toLocaleLowerCase();

/** The per-language form key: ru adds ё = е, so an ё/е twin of the answer is never a wrong option. */
const formKey = (language: string): ((value: string) => string) =>
  language === "ru" ? (value) => foldYo(key(value)) : key;

/**
 * Exact forms never offered as same-word distractors: each
 * is a real form of another word or degree (comparative, superlative, archaic
 * variant, homonym) and so can be a correct answer in an ordinary sentence.
 * Per language, exact on the form (NFC, trimmed, lower-case). Only removes a
 * form from the distractor list: it stays a valid answer wherever it is right.
 */
type DiagnosticFormDenylist = Readonly<Record<string, ReadonlySet<string>>>;
export const ClozeDenylistContext = createContext<DiagnosticFormDenylist | undefined>(undefined);

export function createDiagnosticFormDenylist(forms: Readonly<Record<string, readonly string[]>>): DiagnosticFormDenylist {
  return Object.fromEntries(Object.entries(forms).map(([language, forms]) => [language, new Set(forms.map(formKey(language)))]));
}

export function isDeniedDiagnosticForm(language: string, form: string, denylist?: DiagnosticFormDenylist): boolean {
  return denylist?.[language]?.has(formKey(language)(form)) ?? false;
}

/**
 * The local case of a fi answer: from its slot when the form list has it,
 * else from its ending (a guess only ever withholds a choice).
 */
function fiAnswerLocalCase(answerSlot: string | undefined, answerSurface: string | undefined): string | undefined {
  if (answerSlot !== undefined) {
    const answer = FI_NOMINAL.exec(answerSlot);
    return answer && FI_LOCAL[answer[2]] ? answer[2] : undefined;
  }
  if (answerSurface === undefined) return undefined;
  const surface = key(answerSurface);
  if (surface.endsWith("lle")) return "all";
  if (/ll[aä]$/.test(surface)) return "adess";
  if (/lt[aä]$/.test(surface)) return "abl";
  if (/ss[aä]$/.test(surface)) return "iness";
  if (/st[aä]$/.test(surface)) return "elat";
  // Illative: a long vowel + n (taloon), -hVn (maahan), -seen/-siin (huoneeseen).
  if (/(seen|siin|h[aeiouyäö]n|aan|een|iin|oon|uun|yyn|ään|öön)$/.test(surface)) return "ill";
  return undefined;
}

/**
 * Structural-case guard: a form that may also be
 * grammatical in the slot is never offered as wrong. fi: nominal forms that
 * differ from the answer only among nom/gen/part of the same number (object
 * case, existential partitive). sv: forms that differ only in definiteness.
 * When the slot is unknown, withhold Finnish nominative, genitive and partitive forms. Swedish passes through.
 * For Finnish local cases, static and directional forms can both fit. Exclude the partner in either number, keeping source and goal distinct.
 */
export function structurallyAmbiguous(language: string, answerSlot: string | undefined, formSlot: string, answerSurface?: string): boolean {
  if (language === "fi") {
    const form = FI_NOMINAL.exec(formSlot);
    if (!form) return false;
    const local = FI_LOCAL[form[2]];
    if (local !== undefined) {
      const answerCase = fiAnswerLocalCase(answerSlot, answerSurface);
      const answer = answerCase === undefined ? undefined : FI_LOCAL[answerCase];
      return Boolean(answer && answer[0] === local[0] && answer[1] !== local[1] && (answer[1] === "static" || local[1] === "static"));
    }
    if (!FI_STRUCTURAL_CASES.has(form[2])) return false;
    if (answerSlot === undefined) return true;
    const answer = FI_NOMINAL.exec(answerSlot);
    return Boolean(answer && answer[1] === form[1] && FI_STRUCTURAL_CASES.has(answer[2]));
  }
  if (language === "sv") {
    const form = SV_NOMINAL.exec(formSlot);
    if (!form || answerSlot === undefined) return false;
    const answer = SV_NOMINAL.exec(answerSlot);
    return Boolean(answer && answer[2] === form[2] && answer[1] !== form[1]);
  }
  return false;
}

/**
 * The word's wrong forms usable for this gap, in list order: not the answer,
 * not an accepted answer, not shown elsewhere in the sentence, not on the
 * supplied denylist, and not structurally ambiguous with the answer.
 */
export function usableDiagnosticForms(input: {
  readonly forms: readonly DiagnosticForm[];
  readonly language: string;
  readonly surface: string;
  readonly accepted: readonly string[];
  readonly visibleTokens: readonly string[];
}, denylist?: DiagnosticFormDenylist): string[] {
  const key = formKey(input.language);
  const excluded = new Set([input.surface, ...input.accepted, ...input.visibleTokens].map(key));
  const answerSlot = input.forms.find(([surface]) => key(surface) === key(input.surface))?.[1];
  const seen = new Set<string>();
  const usable: string[] = [];
  for (const [surface, slot] of input.forms) {
    const k = key(surface);
    if (!k || excluded.has(k) || seen.has(k) || isDeniedDiagnosticForm(input.language, surface, denylist)) continue;
    if (structurallyAmbiguous(input.language, answerSlot, slot, input.surface)) continue;
    seen.add(k);
    usable.push(surface);
  }
  return usable;
}

/**
 * The same-word wrong forms for one cloze item: the ramp's count for the
 * learner's exposures, capped by what the guard leaves (the MC builder fills
 * the remaining places from other words).
 */
export function pickDiagnosticForms(usable: readonly string[], exposures: number): string[] {
  return usable.slice(0, Math.min(3, formCountForExposures(exposures)));
}
