/**
 * A gloss that must show exactly as written (a Guided lesson's scoped gloss, for example "zaka, zebo zibu")
 * starts with this mark: U+2063, invisible, and in no course file. `displayGloss` drops the mark and does not
 * split the rest. The mark lives only in memory (a scoped card of a Guided lesson), never in a stored file.
 */
export const GLOSS_VERBATIM_MARK = String.fromCharCode(0x2063);

export function verbatimGloss(gloss: string): string {
  return `${GLOSS_VERBATIM_MARK}${gloss}`;
}

/**
 * Singular "you" is shown as "you". Only what is drawn: stored texts and comparisons keep the raw text.
 * Plural notes stay. dig's "you (one person: I see you)" is "you" too: the typed answer check takes du and dig
 * for each other.
 */
export function plainYou(text: string): string {
  const bare = text.replace(/ \((?:to )?one person\)/g, "");
  if (bare === "you (singular)") return "you";
  if (bare === "you (one person: I see you)") return "you";
  return bare;
}

let keepingNotes = false;

/**
 * Runs `format` with the singular notes kept, for labels that are compared
 * or saved (the end of a lesson's recap). `format` must be synchronous.
 */
export function asStored<T>(format: () => T): T {
  const was = keepingNotes;
  keepingNotes = true;
  try {
    return format();
  } finally {
    keepingNotes = was;
  }
}

/** `plainYou` on each sense of a label `displayGloss` has already joined, for drawing a kept or saved label. */
export function plainSenses(label: string): string {
  return label.split(" · ").map(plainYou).join(" · ");
}

/**
 * Normalize the separators between English gloss senses for presentation.
 * Stored content and answer-comparison values must continue using raw text.
 * A slash separates senses only with a space on both sides; "he/she" and "km/h" are one expression.
 */
export function displayGloss(gloss: string): string {
  const shown = (sense: string) => (keepingNotes ? sense : plainYou(sense));
  if (gloss.startsWith(GLOSS_VERBATIM_MARK)) return shown(gloss.slice(GLOSS_VERBATIM_MARK.length).trim());
  return gloss
    .split(/[;,·\n]|\s\/(?=\s)/)
    .map((sense) => shown(sense.trim()))
    .filter(Boolean)
    .join(" · ");
}
