export interface NormalizedText {
  displayText: string;
  analysisText: string;
  /** Analysis scalar boundary -> display scalar boundary. */
  offsetMap: number[];
}

const MARK_PATTERN = /^\p{Mark}$/u;
const WHITESPACE_PATTERN = /^\p{White_Space}$/u;

function appendNormalizedGroup(
  group: string[],
  displayStart: number,
  analysis: string[],
  offsetMap: number[]
): void {
  const normalized = Array.from(group.join("").normalize("NFC"));
  analysis.push(...normalized);
  for (let outputBoundary = 1; outputBoundary <= normalized.length; outputBoundary += 1) {
    let displayBoundary = group.length;
    for (let prefixLength = 1; prefixLength <= group.length; prefixLength += 1) {
      if (Array.from(group.slice(0, prefixLength).join("").normalize("NFC")).length >= outputBoundary) {
        displayBoundary = prefixLength;
        break;
      }
    }
    if (outputBoundary === normalized.length) displayBoundary = group.length;
    offsetMap.push(displayStart + displayBoundary);
  }
}

export function normalizeForAnalysis(input: string): NormalizedText {
  const display = Array.from(input);
  const analysis: string[] = [];
  const offsetMap = [0];
  let index = 0;

  while (index < display.length) {
    if (WHITESPACE_PATTERN.test(display[index])) {
      const start = index;
      while (index < display.length && WHITESPACE_PATTERN.test(display[index])) index += 1;
      analysis.push(" ");
      offsetMap.push(index);
      continue;
    }

    const start = index;
    index += 1;
    while (index < display.length && MARK_PATTERN.test(display[index])) index += 1;
    appendNormalizedGroup(display.slice(start, index), start, analysis, offsetMap);
  }

  return {
    displayText: input,
    analysisText: analysis.join(""),
    offsetMap,
  };
}
