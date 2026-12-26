import type { PrivateSentence, TokenOccurrence } from "./types";

export type TokenKind = "word" | "number" | "punctuation";
export type TokenizedOccurrence = TokenOccurrence & { kind: TokenKind };

export interface TokenizeOptions {
  createOccurrenceId: (tokenIndex: number, sentence: PrivateSentence) => string;
}

const LETTER_PATTERN = /^\p{Letter}$/u;
const MARK_PATTERN = /^\p{Mark}$/u;
const NUMBER_PATTERN = /^\p{Number}$/u;
const CONNECTORS = new Set(["-", "‐", "‑", "'", "’"]);
const DECIMAL_SEPARATORS = new Set([",", "."]);

function isLetterPart(value: string | undefined): boolean {
  return value !== undefined && (LETTER_PATTERN.test(value) || MARK_PATTERN.test(value));
}

export function tokenizeSentence(
  sentence: PrivateSentence,
  options: TokenizeOptions
): TokenizedOccurrence[] {
  const scalars = Array.from(sentence.normalizedText);
  const tokens: TokenizedOccurrence[] = [];
  let index = 0;

  while (index < scalars.length) {
    if (/^\s$/u.test(scalars[index])) {
      index += 1;
      continue;
    }

    const start = index;
    let kind: TokenKind;
    if (LETTER_PATTERN.test(scalars[index])) {
      kind = "word";
      index += 1;
      while (index < scalars.length) {
        if (isLetterPart(scalars[index])) {
          index += 1;
          continue;
        }
        if (
          CONNECTORS.has(scalars[index]) &&
          isLetterPart(scalars[index - 1]) &&
          LETTER_PATTERN.test(scalars[index + 1] ?? "")
        ) {
          index += 1;
          continue;
        }
        break;
      }
    } else if (NUMBER_PATTERN.test(scalars[index])) {
      kind = "number";
      index += 1;
      while (index < scalars.length) {
        if (NUMBER_PATTERN.test(scalars[index])) {
          index += 1;
          continue;
        }
        if (
          DECIMAL_SEPARATORS.has(scalars[index]) &&
          NUMBER_PATTERN.test(scalars[index - 1]) &&
          NUMBER_PATTERN.test(scalars[index + 1] ?? "")
        ) {
          index += 1;
          continue;
        }
        break;
      }
    } else {
      kind = "punctuation";
      index += 1;
    }

    const tokenIndex = tokens.length;
    tokens.push({
      id: options.createOccurrenceId(tokenIndex, sentence),
      sentenceId: sentence.id,
      surface: scalars.slice(start, index).join(""),
      tokenStart: tokenIndex,
      tokenEnd: tokenIndex + 1,
      charStartScalar: start,
      charEndScalar: index,
      readings: [],
      ambiguity: "unresolved",
      linkEvidence: [],
      kind,
    });
  }
  return tokens;
}
