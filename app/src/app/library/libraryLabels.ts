/**
 * The Library lesson page and its tests share these labels.
 */

import { wordsCopy, familiarCopy } from "@/lib/learnerTerms";
export { learnWordsLabel, practiseFamiliarLabel, SCHEDULED_REVIEW_LINK, PRACTICE_NOTE } from "@/lib/learnerTerms";
/** "20 words · 12 new · 8 familiar"; a zero part is left out. */
export function lessonDetailStats(total: number, fresh: number, familiar: number): string {
  return [wordsCopy(total), fresh > 0 ? `${fresh} new` : null, familiar > 0 ? familiarCopy(familiar) : null].filter(Boolean).join(" · ");
}
