/**
 * An article that ends in an apostrophe (French and Italian l') is joined to its word, with nothing between them; every
 * other article or infinitive marker stands before it with a space. The look goes by that last character, never by
 * language. The library writes the straight apostrophe; the three curly ones count as the same.
 */
const CURLY_APOSTROPHES = /[\u2018\u2019\u02bc]/gu;

/** Straight and curly apostrophes count the same. U+2018, U+2019, U+02BC. */
export const straightApostrophes = (value: string): string => value.replace(CURLY_APOSTROPHES, "'");

export function isJoinedArticle(marker: string): boolean {
  return straightApostrophes(marker).endsWith("'");
}

/** What follows the joined article `marker` in `value`, whatever its capitals and apostrophe; null when it isn't there. */
export function afterJoinedArticle(value: string, marker: string): string | null {
  const key = (text: string) => straightApostrophes(text).toLocaleLowerCase();
  return isJoinedArticle(marker) && key(value).startsWith(key(marker)) ? value.slice(marker.length) : null;
}

/** Article or infinitive marker and word as one text; the word alone when there is no marker. */
export function joinMarker(marker: string | null, value: string): string {
  return [marker, value].filter(Boolean).join(marker && isJoinedArticle(marker) ? "" : " ");
}
