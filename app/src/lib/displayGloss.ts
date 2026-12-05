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
 * Normalize the separators between English gloss senses for presentation.
 * Stored content and answer-comparison values must continue using raw text.
 */
export function displayGloss(gloss: string): string {
  if (gloss.startsWith(GLOSS_VERBATIM_MARK)) return gloss.slice(GLOSS_VERBATIM_MARK.length).trim();
  return gloss
    .split(/[;,/·\n]+/)
    .map((sense) => sense.trim())
    .filter(Boolean)
    .join(" · ");
}
