import { normalizeForAnalysis } from "./normalize";
import type {
  DocumentBlock,
  PrivateSentence,
  TokenOccurrence,
} from "./types";

export interface ReaderDocumentRun {
  text: string;
  occurrence?: TokenOccurrence;
}

const WORD_SURFACE = /^\p{Letter}[\p{Letter}\p{Mark}\-'’‐‑]*$/u;

export function isWordSurface(surface: string): boolean {
  return WORD_SURFACE.test(surface);
}

/** Convert analysis-text token boundaries back to original display offsets. */
export function buildBlockRuns(
  block: DocumentBlock,
  sentences: readonly PrivateSentence[],
  occurrences: readonly TokenOccurrence[]
): ReaderDocumentRun[] {
  const sentenceById = new Map(
    sentences
      .filter((sentence) => sentence.blockId === block.id)
      .map((sentence) => [sentence.id, sentence])
  );
  // One offset map per sentence, not per word: a long sentence was normalized
  // again for every occurrence in it.
  const offsetMapBySentence = new Map<string, number[]>();
  const tokens = occurrences.flatMap((occurrence) => {
    if (!isWordSurface(occurrence.surface)) return [];
    const sentence = sentenceById.get(occurrence.sentenceId);
    if (!sentence) return [];
    let offsetMap = offsetMapBySentence.get(sentence.id);
    if (!offsetMap) {
      offsetMap = normalizeForAnalysis(sentence.displayText).offsetMap;
      offsetMapBySentence.set(sentence.id, offsetMap);
    }
    const localStart = offsetMap[occurrence.charStartScalar];
    const localEnd = offsetMap[occurrence.charEndScalar];
    if (localStart === undefined || localEnd === undefined) return [];
    return [{
      occurrence,
      start: sentence.charStartScalar + localStart,
      end: sentence.charStartScalar + localEnd,
    }];
  }).sort((a, b) => a.start - b.start);

  const scalars = Array.from(block.displayText);
  const runs: ReaderDocumentRun[] = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor || token.end > scalars.length) continue;
    if (token.start > cursor) {
      runs.push({ text: scalars.slice(cursor, token.start).join("") });
    }
    runs.push({
      text: scalars.slice(token.start, token.end).join(""),
      occurrence: token.occurrence,
    });
    cursor = token.end;
  }
  if (cursor < scalars.length) runs.push({ text: scalars.slice(cursor).join("") });
  return runs;
}
