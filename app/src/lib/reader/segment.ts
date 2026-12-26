import { normalizeForAnalysis } from "./normalize";
import type { DocumentBlock, Lang, PrivateSentence } from "./types";

export interface SegmentPasteOptions {
  revisionId: string;
  language: Lang;
  createBlockId: (order: number) => string;
  createSentenceId: (order: number, block: DocumentBlock) => string;
}

export interface SegmentedPaste {
  blocks: DocumentBlock[];
  sentences: PrivateSentence[];
}

const BLANK_LINE_PATTERN = /(?:\r\n|\r|\n)[\t \u00a0]*(?:(?:\r\n|\r|\n)[\t \u00a0]*)+/g;
const TERMINAL_PATTERN = /^[.!?]$/;
const CLOSURE_PATTERN = /^["'”’»›)\]}]$/;
const ABBREVIATIONS = ["esim.", "t.ex.", "bl.a.", "ns.", "dvs.", "ym.", "jne.", "s.k."];

interface SourceSpan {
  start: number;
  end: number;
}

function sourceBlocks(input: string): SourceSpan[] {
  const spans: SourceSpan[] = [];
  let start = 0;
  for (const match of input.matchAll(BLANK_LINE_PATTERN)) {
    const separatorStart = match.index;
    if (separatorStart > start) spans.push({ start, end: separatorStart });
    start = separatorStart + match[0].length;
  }
  if (start < input.length) spans.push({ start, end: input.length });
  return spans.filter(({ start: from, end }) => end > from);
}

function isHeading(text: string, hasFollowingBlock: boolean): boolean {
  const scalars = Array.from(text);
  return (
    hasFollowingBlock &&
    !/[\r\n]/.test(text) &&
    scalars.length > 0 &&
    scalars.length <= 80 &&
    !/[.!?…:;]["'”’»›)\]}]*\s*$/u.test(text)
  );
}

function isAbbreviationAt(scalars: string[], periodIndex: number): boolean {
  const preceding = scalars.slice(Math.max(0, periodIndex - 7), periodIndex + 1).join("").toLocaleLowerCase();
  return ABBREVIATIONS.some((abbreviation) => preceding.endsWith(abbreviation));
}

function sentenceSpans(text: string): Array<{ start: number; end: number }> {
  const scalars = Array.from(text);
  const spans: Array<{ start: number; end: number }> = [];
  let start = 0;
  while (start < scalars.length && /^\s$/u.test(scalars[start])) start += 1;

  for (let index = start; index < scalars.length; index += 1) {
    if (!TERMINAL_PATTERN.test(scalars[index])) continue;
    if (scalars[index] === "." && isAbbreviationAt(scalars, index)) continue;

    let end = index + 1;
    if (scalars[index] === ".") {
      while (scalars[end] === ".") end += 1;
    }
    while (end < scalars.length && CLOSURE_PATTERN.test(scalars[end])) end += 1;
    while (end < scalars.length && TERMINAL_PATTERN.test(scalars[end])) {
      end += 1;
      while (end < scalars.length && CLOSURE_PATTERN.test(scalars[end])) end += 1;
    }
    if (end < scalars.length && !/^\s$/u.test(scalars[end])) continue;

    spans.push({ start, end });
    start = end;
    while (start < scalars.length && /^\s$/u.test(scalars[start])) start += 1;
    index = start - 1;
  }
  if (start < scalars.length) spans.push({ start, end: scalars.length });
  return spans;
}

export function segmentPasteInput(input: string, options: SegmentPasteOptions): SegmentedPaste {
  const rawBlocks = sourceBlocks(input);
  const blocks = rawBlocks.map(({ start, end }, order): DocumentBlock => {
    const displayText = input.slice(start, end);
    return {
      id: options.createBlockId(order),
      revisionId: options.revisionId,
      order,
      type: isHeading(displayText, order < rawBlocks.length - 1) ? "heading" : "paragraph",
      displayText,
      analysisText: normalizeForAnalysis(displayText).analysisText,
      sourceStart: start,
      sourceEnd: end,
    };
  });

  const sentences: PrivateSentence[] = [];
  for (const block of blocks) {
    for (const span of sentenceSpans(block.displayText)) {
      const displayText = Array.from(block.displayText).slice(span.start, span.end).join("");
      const order = sentences.length;
      sentences.push({
        id: options.createSentenceId(order, block),
        revisionId: options.revisionId,
        blockId: block.id,
        order,
        displayText,
        normalizedText: normalizeForAnalysis(displayText).analysisText,
        charStartScalar: span.start,
        charEndScalar: span.end,
        language: options.language,
        variety: "unknown",
        analysisStatus: "pending",
        pedagogicalStatus: "unassessed",
      });
    }
  }
  return { blocks, sentences };
}
