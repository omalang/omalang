/**
 * Typing off: the drawn line of a marked pack as a choice, on the same blank (typing is optional, every typed item has
 * a choice). The wrong options are the taught forms of the same Pattern and of the Patterns before it, nearest first,
 * so none needs later knowledge. `validatePairProduction` refuses every option that typing would accept. Undefined for
 * a line that is a choice already or has no production.
 */
import type { GuidedItemPair, GuidedPack } from "./guidedPack";
import { validatePairProduction, type PatternProduction } from "./patternProduction";

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const words = (value: string): string[] => value.match(WORD) ?? [];
// The blank starts the line or a later sentence in it. After "t.ex." or "…" the answer has no capital, so no sentence starts.
const startsLine = ({ frame, accepted }: PatternProduction) => words(frame.before).length === 0 ||
  (/[.!?…][^\p{L}\p{M}\p{N}]*$/u.test(frame.before) && /^\p{Lu}/u.test(accepted[0]));

export function typingOffChoice(pack: Pick<GuidedPack, "language" | "lessons">, itemId: string, pair: GuidedItemPair): PatternProduction | undefined {
  const typed = pair.production;
  if (typed?.mode !== "type") return undefined;
  const { span, accepted, frame } = typed;
  const capital = (word: string) => word.slice(0, 1).toLocaleUpperCase(pack.language) + word.slice(1);
  const build = (wrong: readonly string[]) => {
    // Sorted, so the answer has no fixed place and a resumed step shows the same order.
    const options = [accepted[0], ...wrong].sort();
    const result = validatePairProduction(pack.language, { text: pair.front.text, back: pair.back },
      { mode: "choice", span, accepted, choice: { options, correct: options.indexOf(accepted[0]) } });
    return result.ok ? result.production : undefined;
  };
  const wrong: string[] = [];
  const take = (form: string) => {
    if (wrong.length < 3 && build([...wrong, form])) wrong.push(form);
  };
  const patterns = pack.lessons.flatMap((lesson) => lesson.items ?? []).filter((item) => item.kind === "pattern");
  const own = patterns.findIndex((item) => item.itemId === itemId);
  for (const item of patterns.slice(0, own + 1).reverse()) {
    for (const other of [item.firstExample, ...item.examples]) {
      // A line that waits for a later card may use a word the learner hasn't met.
      if (!other.production || other.availableAfterCard !== undefined) continue;
      const form = other.production.accepted[0];
      if (words(form).length !== 1) continue;
      // A capital letter must not give the answer away, and a form from the start of a line may have one of its own.
      if (startsLine(typed)) take(capital(form));
      else if (!startsLine(other.production)) take(form);
    }
  }
  // Only on the first Patterns of a course: no other form is taught yet, so the line's own words are the wrong options.
  // The same rule for capitals: all of them at the start of a line, else none that only marks the start of a sentence.
  if (wrong.length === 0) {
    const names = new Set(pair.front.parts.filter((part) => part.status === "name").flatMap((part) => words(part.surface)));
    for (const { 0: word, index } of frame.text.matchAll(WORD)) {
      if (index === span.start) continue;
      const startsSentence = /(?:^|[.!?…])[^\p{L}\p{M}\p{N}]*$/u.test(frame.text.slice(0, index));
      if (startsLine(typed)) take(capital(word));
      else take(startsSentence && !names.has(word) ? word.slice(0, 1).toLocaleLowerCase(pack.language) + word.slice(1) : word);
    }
  }
  return wrong.length > 0 ? build(wrong) : undefined;
}
