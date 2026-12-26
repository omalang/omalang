/**
 * Checkpoint numbers and card titles come from the screen's existing values,
 * from the stored reward (wordsLine) or the lesson's own heading (LakeRecap).
 */
import type { LakeRecap } from "@/lib/lakeRecap";
import { wordsLine, type LakeMomentScreen } from "@/lib/lakeMomentScreen";
import { sessionEndHeading } from "@/lib/sessionEndLakes";

export interface MomentNumber {
  readonly value: number;
  readonly label: string;
}

export interface MomentNumbers {
  /** Said in words where no word was learned: "No new words yet." */
  readonly line: string | null;
  /** At most two, side by side. */
  readonly numbers: readonly MomentNumber[];
  /** The lesson's heading where none of the numbers says it. */
  readonly lesson: string | null;
}

/**
 * The one number of a lesson's heading ("Five new words", "20 words you already
 * knew"), or null for a heading that says more or something else. A heading is
 * recognised by writing it again, so its words live in one place.
 */
function lessonNumber(heading: string): MomentNumber | null {
  const figure = /^\d+/.exec(heading);
  const tries = figure ? [Number(figure[0])] : Array.from({ length: 10 }, (_, i) => i + 1);
  const none = { learned: 0, knew: 0, reviewed: 0, practice: false };
  for (const value of tries) {
    if (heading === sessionEndHeading({ ...none, learned: value })) {
      return { value, label: `new ${value === 1 ? "word" : "words"} in this lesson` };
    }
    if (heading === sessionEndHeading({ ...none, knew: value })) return { value, label: "in this lesson you already knew" };
  }
  return null;
}

const label = (tail: string) => tail.trim().replace(/\.$/, "");

export function momentNumbers(screen: LakeMomentScreen, recap: LakeRecap | null): MomentNumbers {
  const { lead, words, tail, total } = wordsLine(screen);
  const numbers: MomentNumber[] = words === null ? [] : [{ value: words, label: label(tail) }];
  if (total) {
    const by = total.tail.trim();
    numbers.push({ value: total.value, label: `${total.value === 1 ? "word" : "words"} ${by}` });
  }
  // Only the first checkpoint has room for the lesson beside its count.
  const lesson = recap && !total ? lessonNumber(recap.heading) : null;
  if (lesson) numbers.push(lesson);
  return { line: words === null ? lead : null, numbers, lesson: recap && !lesson ? recap.heading : null };
}

/** "Work is open", "Sentences are open". */
export function openTitle(unlock: string, title: string): string {
  return `${title} ${unlock === "feature:sentences" ? "are" : "is"} open`;
}
