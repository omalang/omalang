import { straightApostrophes } from "./joinedArticle";
import { foldYo } from "./yoFold";

/** Indices refer to the displayed code points, including accents. */
export function spellingDiff(typed: string, expected: string, locale?: string) {
  if (!typed || !expected || typed.length > 128 || expected.length > 128) return null;
  // Russian ё = е: never mark е/ё as the mistake. Nor a curly apostrophe for a straight one.
  // One code point in, one out, so indices hold.
  const lower = (c: string) => straightApostrophes(c).toLocaleLowerCase(locale);
  const norm = locale === "ru" ? (c: string) => foldYo(lower(c)) : lower;
  const a = Array.from(typed, norm);
  const b = Array.from(expected, norm);
  if (a.length > 64 || b.length > 64) return null;
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint8Array(b.length + 1));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      lengths[i][j] = a[i-1] === b[j-1] ? 1 + lengths[i-1][j-1]
        : Math.max(lengths[i-1][j], lengths[i][j-1]);
    }
  }
  const left = a.map(() => true);
  const right = b.map(() => true);
  const matches: [number, number][] = [];
  let i = a.length, j = b.length;
  while (i && j) {
    if (a[i-1] === b[j-1]) {
      left[--i] = right[--j] = false;
      matches.push([i, j]);
    } else if (lengths[i-1][j] >= lengths[i][j-1]) i--;
    else j--;
  }
  // Highlight the whole repeated letter, including its matched counterpart.
  for (let start = 0, end; start < b.length; start = end) {
    end = start + 1;
    while (end < b.length && b[start] === b[end]) end++;
    if (right.slice(start, end).some(Boolean)) right.fill(true, start, end);
  }
  for (const [t, e] of matches) left[t] = right[e];
  return { typed: left, expected: right };
}
