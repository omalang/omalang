import { validHiddenAnswers } from "@/lib/answerCheck";
import type { ClozeWordCard } from "@/lib/clozeAttempt";
import { clozeChoiceSource } from "@/lib/clozeChoiceSource";
import type { ClozeOccurrence, ClozeSentence } from "@/lib/clozeContent";
import { clozeLemmaExposures } from "@/lib/clozeExposure";
import { clozeDiagnosticFormsEnabled, memberDiagnosticForms, pickDiagnosticForms, usableDiagnosticForms } from "@/lib/clozeForms";
import type { LanguageCode } from "@/lib/content";
import { buildClozeChoices, loadClozeTarget } from "@/lib/distractors";

/** The choices and forms of a sentence's blank, for the Sentences page and for a sentence in Review (ReviewExtraCard). */
export interface ChoiceCard {
  readonly language: LanguageCode;
  readonly sentence: ClozeSentence;
  readonly occurrence: ClozeOccurrence;
  readonly courseVersion?: string;
}

export type Denylist = Parameters<typeof usableDiagnosticForms>[1];

function usableFormsFor(
  language: LanguageCode, sentence: ClozeSentence, occurrence: ClozeOccurrence,
  member: Parameters<typeof memberDiagnosticForms>[0], denylist: Denylist,
) {
  return usableDiagnosticForms({
    forms: memberDiagnosticForms(member),
    language,
    surface: occurrence.surface_form,
    accepted: occurrence.accepted_answers,
    visibleTokens: sentence.tokens
      .filter((token) => token.token_index < occurrence.span.token_start || token.token_index >= occurrence.span.token_end)
      .map((token) => token.display_surface),
  }, denylist);
}

/** What a typed card gets from its word's card, after it is on the screen: hidden answers and diagnostic forms.
 *  Undefined at once where the device has the forms switched off: the card isn't loaded there. */
export function typedCardExtras(card: ChoiceCard, denylist: Denylist): Promise<TypedCardExtras> | undefined {
  return clozeDiagnosticFormsEnabled() ? loadTypedCardExtras(card, denylist) : undefined;
}

export interface TypedCardExtras { readonly wordCard: ClozeWordCard; readonly forms: string[] }

/** The typed card with what came, or, without extras, after the load failed. Either way nothing is pending. */
export function withTypedCardExtras<Card extends { occurrence: ClozeOccurrence }>(card: Card, extras?: TypedCardExtras) {
  if (!extras) return { ...card, wordCardPending: false };
  const { wordCard, forms } = extras;
  const occurrence = forms.length > 0 ? { ...card.occurrence, diagnostic_forms: forms } : card.occurrence;
  return { ...card, wordCard, wordCardPending: false, occurrence };
}

async function loadTypedCardExtras(card: ChoiceCard, denylist: Denylist): Promise<TypedCardExtras> {
  const { language, sentence, occurrence } = card;
  const { member } = await loadClozeTarget(await clozeChoiceSource(language, card.courseVersion), occurrence.learning_item.nid);
  const { nid, target, hidden_answers, hidden_in_sentences }: ClozeWordCard = member;
  return {
    wordCard: { nid, target, hidden_answers, hidden_in_sentences },
    forms: usableFormsFor(language, sentence, occurrence, member, denylist),
  };
}

/** Use the blank's own lesson chunk, including the stored locator offline. */
export async function prepareChoices(card: ChoiceCard, mode: "target" | "english", denylist: Denylist) {
  const { language, sentence } = card;
  const sourcePromise = clozeChoiceSource(language, card.courseVersion);
  let source: Awaited<typeof sourcePromise>;
  let occurrence = card.occurrence;
  let optionOccurrence = occurrence;
  if (clozeDiagnosticFormsEnabled()) {
    const { nid } = occurrence.learning_item;
    const [target, exposures] = await Promise.all([
      sourcePromise.then(async (source) => {
        const { member } = await loadClozeTarget(source, nid);
        return { source, member };
      }),
      clozeLemmaExposures(language, nid),
    ]);
    source = target.source;
    const { member } = target;
    const usable = usableFormsFor(language, sentence, occurrence, member, denylist);
    // Grade against all usable forms. Only the options follow the exposure ramp.
    occurrence = { ...occurrence, diagnostic_forms: usable };
    optionOccurrence = {
      ...occurrence, diagnostic_forms: pickDiagnosticForms(usable, exposures),
      // Only for the options: a hidden answer of the word is never offered as a wrong choice.
      accepted_answers: [...occurrence.accepted_answers, ...validHiddenAnswers(member.hidden_answers)],
    };
  } else {
    source = await sourcePromise;
  }
  const mcOptions = await buildClozeChoices({
    mode, language, sentence, occurrence: optionOccurrence, seed: occurrence.occurrence_id, source,
  });
  return { occurrence, mcOptions };
}
