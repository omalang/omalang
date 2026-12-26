/** The one wording for an answer accepted but not written as we teach it: typed cards and cloze. */
import { normalizeTypedAnswer } from "./answerCheck";

export interface AcceptedAnswerNote {
  text: string;
  /** The taught form that follows the text. Shown in its own `lang`. */
  form?: string;
}

export interface AcceptedAnswer {
  /** soft: only accents or ñ missing. spelling: another accepted spelling. variant: another accepted form.
   *  polite: the polite form of the plain "you" the card teaches (lib/politeForms). */
  kind: "soft" | "spelling" | "variant" | "polite" | undefined;
  typed: string;
  /** The accepted form the answer matched, which need not be the main one. */
  matched: string;
  taught: string;
}

const TILDE = "\u0303";

const letters = (value: string): string[] =>
  Array.from(normalizeTypedAnswer(value).replace(/\s+/gu, " "));

/** Which marks of `matched` were typed bare. Compared from the end: either side may carry an article the other lacks. */
function missingMarks(typed: string, matched: string): { tilde: boolean; accent: boolean } {
  const input = letters(typed).reverse();
  const missing = { tilde: false, accent: false };
  letters(matched).reverse().forEach((letter, index) => {
    const [base, mark] = Array.from(letter.normalize("NFD"));
    if (mark === undefined || input[index] !== base) return;
    if (mark === TILDE) missing.tilde = true;
    else missing.accent = true;
  });
  return missing;
}

export function acceptedAnswerNote({ kind, typed, matched, taught }: AcceptedAnswer): AcceptedAnswerNote | undefined {
  if (kind === undefined) return undefined;
  if (kind === "polite") return { text: "Right. That’s the polite form. This card teaches", form: taught };
  if (kind !== "soft") return { text: "Accepted. We teach:", form: taught };
  const { tilde, accent } = missingMarks(typed, matched);
  const marks = tilde ? (accent ? "the ñ and the accent" : "the ñ") : "the accent";
  return { text: `Nearly right. Mind ${marks}.` };
}

/** The spoken note, with the correct form said once. */
export function acceptedNoteAnnouncement(note: AcceptedAnswerNote, correctText: string): string {
  if (note.form === undefined) return `${note.text} Correct: ${correctText.trim()}.`;
  const form = note.form.trim();
  return `${note.text} ${form}${/[.!?]$/.test(form) ? "" : "."}`;
}
