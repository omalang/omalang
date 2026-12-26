import { PROGRESS_LABEL_TEXT, type ProgressLabel } from "@/lib/progressPresentation";

/** The numbers the Reader stores: 2, 3, 4 and 5 are the old Seen, Learning, Almost and Known. Never shown. */
export type KnownLevel = 0 | 1 | 2 | 3 | 4 | 5;

/** What a word is shown as: the course's four names, or a word with no taught headword. */
export type ReaderMark = ProgressLabel | "untaught";

/**
 * Each mark's own line under the word, so colour is never the only cue. Both
 * readers and both keys draw from here.
 *
 * Known and Already knew have no line, colour or fill: they look exactly like
 * plain prose, so a fluent page looks clean. The keys
 * give them one place; the word panel says which of the two it is.
 *
 * "untaught" is a word we can analyse but have no headword for. It is not
 * left bare, because it would then look exactly like Known, and it gets no
 * fill, because it cannot be marked and a fill would invite an action that
 * does not exist.
 */
export const MARK_LINE: Record<ReaderMark, string> = {
  untaught: "decoration-wavy",
  new: "decoration-solid",
  learning: "decoration-dashed",
  alreadyKnew: "",
  known: "",
};

const LINE = "underline decoration-2 underline-offset-4";
const FILL = "rounded-[5px] px-[3px] py-px";
export const MARK_STYLE: Record<ReaderMark, string> = {
  untaught: `underline decoration-1 decoration-[var(--color-text-faint)] underline-offset-4 ${MARK_LINE.untaught}`,
  new: `bg-[var(--reader-new)] ${FILL} ${LINE} decoration-current ${MARK_LINE.new}`,
  learning: `bg-[var(--reader-learning)] ${FILL} ${LINE} decoration-current ${MARK_LINE.learning}`,
  alreadyKnew: "",
  known: "",
};

/** The one place in both keys for the two bare marks. */
export const BARE_KEY_TEXT = `${PROGRESS_LABEL_TEXT.known} · ${PROGRESS_LABEL_TEXT.alreadyKnew}`;

export const MARK_TEXT: Record<ReaderMark, string> = { untaught: "No taught headword", ...PROGRESS_LABEL_TEXT };
