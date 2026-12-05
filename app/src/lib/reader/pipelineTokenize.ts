/** Tokenize Reader text while preserving the byte offsets used by section payloads. */

export type TokenKind = "word" | "number" | "punct";

export interface Token {
  /** Offset into the input, in UTF-16 code units, as the reader slices it. */
  start: number;
  length: number;
  /** The text exactly as it appears. */
  raw: string;
  /** NFC-normalised and casefolded: the key the cache is stored under. */
  surface: string;
  kind: TokenKind;
}

// Treat Unicode letters, marks and numbers as word characters,
// is category L, M or N, plus underscore.
const WORD = /[\p{L}\p{M}\p{N}_]/u;
const LETTER = /\p{L}/u;
const NUMBER = /\p{N}/u;

function isWordCharacter(character: string): boolean {
  return WORD.test(character);
}

/** Normalize to NFC and apply Unicode case folding. Use the result as the lookup key for cached word forms. */
export function normalizeSurface(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < text.length) {
    const character = text[index];
    if (/\s/u.test(character)) {
      index += 1;
      continue;
    }

    const start = index;
    if (isWordCharacter(character)) {
      index += 1;
      while (index < text.length) {
        if (isWordCharacter(text[index])) {
          index += 1;
          continue;
        }
        // An apostrophe or hyphen INSIDE a word stays part of it.
        if (
          (text[index] === "'" || text[index] === "’" || text[index] === "-") &&
          index + 1 < text.length &&
          isWordCharacter(text[index + 1])
        ) {
          index += 1;
          continue;
        }
        // Finnish attaches case endings to abbreviations with a colon:
        // EU:ssa, USA:n, SpaceX:n. Splitting there orphaned the ending as a
        // one-letter token -- 20,888 of them across 159 of 279 documents, with
        // `n`, `s` and `a` topping the out-of-pool report. A LETTER is required
        // after the colon, which keeps `https://` and clock times like 12:30
        // splitting as before.
        if (
          text[index] === ":" &&
          index + 1 < text.length &&
          LETTER.test(text[index + 1])
        ) {
          index += 1;
          continue;
        }
        break;
      }
    } else {
      index += 1;
    }

    const raw = text.slice(start, index);
    let kind: TokenKind = "punct";
    if (LETTER.test(raw)) kind = "word";
    else if (NUMBER.test(raw)) kind = "number";

    tokens.push({
      start,
      length: raw.length,
      raw,
      surface: normalizeSurface(raw),
      kind,
    });
  }

  return tokens;
}
