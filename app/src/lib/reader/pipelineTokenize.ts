/**
 * Tokenize exactly as the pipeline does.
 *
 * Tokenization must agree with the compiler character for character. A section payload addresses tokens by
 * byte offset into the prose, so a tokenizer that disagrees by one character
 * does not fail loudly -- it highlights the wrong word, glosses the wrong
 * headword, and marks the wrong lemma known. `tokenize.test.ts` checks this
 * port against cases taken from the Python suite for that reason.
 *
 * Ported rather than shared because the pipeline resolves in Python and the
 * request path cannot: serving a private section means slicing stored text and
 * looking the surfaces up in Postgres, with no Python, no Voikko and no SQLite
 * in the runtime.
 *
 * NOT to be confused with `tokenize.ts`, which belongs to the older
 * import-based reader and splits a sentence into occurrence records with their
 * own ids and ambiguity state. That one answers a different question and its
 * rules differ -- it treats a decimal separator as part of a number and knows
 * nothing about Finnish colon endings. Both are correct for their own reader.
 */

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

// Unicode letter, mark or number -- the pipeline's word-character test, which
// is category L, M or N, plus underscore.
const WORD = /[\p{L}\p{M}\p{N}_]/u;
const LETTER = /\p{L}/u;
const NUMBER = /\p{N}/u;

function isWordCharacter(character: string): boolean {
  return WORD.test(character);
}

/**
 * NFC then casefold, matching `normalize_surface`.
 *
 * `toLowerCase` is NOT casefold and the difference is not academic here: the
 * pipeline stores keys casefolded, so a surface lowercased instead would miss
 * the cache for any word where the two disagree.
 */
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
        // one-letter token. A LETTER is required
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
