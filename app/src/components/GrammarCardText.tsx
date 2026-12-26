"use client";

import type { GrammarExerciseInstance, GrammarTargetSpan } from "../lib/grammarExercises";
import type { GrammarSentence, GrammarSentenceToken } from "../lib/grammarCatalog";
import { GrammarCardLookupButton, GrammarCardLookupMark } from "./GrammarCardPreview";
import { useNextBuild } from "../hooks/useNextBuild";
import lk from "./LakelandGrammar.module.css";

export type GrammarCardLinks = Record<string, readonly string[]>;

export interface GrammarCardTextProps {
  sentence: GrammarSentence;
  language: string;
  cardLinks?: GrammarCardLinks;
  targetSpans?: readonly GrammarTargetSpan[];
  /** Keep tested target spans out of the learner-visible sentence. */
  hideTargets?: boolean;
  /** Mark tested target spans while keeping their exact sentence text visible. */
  highlightTargets?: boolean;
}

interface TokenRange {
  start: number;
  end: number;
}

function tokenRanges(spans: readonly GrammarTargetSpan[]): TokenRange[] {
  const sorted = [...spans]
    .filter((span) => Number.isInteger(span.tokenStart) && span.tokenEnd > span.tokenStart)
    .map((span) => ({ start: span.tokenStart, end: span.tokenEnd }))
    .sort((left, right) => left.start - right.start);
  const merged: TokenRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/** Resolve a surface only when the catalog gives one unambiguous card id. */
export function cardIdForSurface(surface: string, cardLinks?: GrammarCardLinks): string | undefined {
  const exact = cardLinks?.[surface] ?? cardLinks?.[surface.normalize("NFC")];
  const candidates = exact ?? Object.entries(cardLinks ?? {})
    .filter(([key]) => key.normalize("NFC").toLocaleLowerCase() === surface.normalize("NFC").toLocaleLowerCase())
    .flatMap(([, ids]) => ids);
  if (!candidates?.length) return undefined;
  const unique = [...new Set(candidates.filter(Boolean))];
  return unique.length === 1 ? unique[0] : undefined;
}

function spanForToken(tokenIndex: number, spans: readonly GrammarTargetSpan[]): GrammarTargetSpan | undefined {
  return spans.find((span) => span.tokenStart <= tokenIndex && tokenIndex < span.tokenEnd);
}

function tokenCardId(
  token: GrammarSentenceToken,
  targetSpans: readonly GrammarTargetSpan[],
  cardLinks?: GrammarCardLinks,
): string | undefined {
  // Sentence token identity wins over any broad surface or span fallback.
  if (token.cardId) return token.cardId;
  const span = spanForToken(token.tokenIndex, targetSpans);
  if (span?.cardId) return span.cardId;
  return cardIdForSurface(token.displaySurface, cardLinks);
}

function tokenIsHidden(tokenIndex: number, ranges: readonly TokenRange[]): boolean {
  return ranges.some((range) => range.start <= tokenIndex && tokenIndex < range.end);
}

function tokenStartsHiddenRange(tokenIndex: number, ranges: readonly TokenRange[]): TokenRange | undefined {
  return ranges.find((range) => range.start === tokenIndex);
}

function appendPlain(
  output: React.ReactNode[],
  scalars: string[],
  start: number,
  end: number,
  key: string,
): void {
  if (end > start) output.push(<span key={key}>{scalars.slice(start, end).join("")}</span>);
}

function tokenNode(
  token: GrammarSentenceToken,
  surface: string,
  targetSpans: readonly GrammarTargetSpan[],
  cardLinks: GrammarCardLinks | undefined,
  highlightTargets: boolean,
  key: string,
  nextBuild: boolean,
): React.ReactNode {
  const cardId = tokenCardId(token, targetSpans, cardLinks);
  const child = cardId ? (
    <GrammarCardLookupButton cardId={cardId} label={surface} />
  ) : (
    surface
  );
  if (!highlightTargets || !spanForToken(token.tokenIndex, targetSpans)) return <span key={key}>{child}</span>;
  if (cardId) {
    return <GrammarCardLookupMark key={key} cardId={cardId} label={surface} />;
  }
  return (
    <mark key={key} data-tested-span="true" aria-label="Tested words" className={nextBuild ? lk.tested : "rounded-lg bg-(--color-accent-pop)/15 px-1 text-(--color-accent-pop)"}>
      {child}
    </mark>
  );
}

/**
 * Render one catalog sentence from its scalar offsets. Hidden ranges are
 * replaced independently, so a disjoint pair of tested spans never reveals
 * the words between them or collapses them into one oversized blank.
 */
export function GrammarCardText({
  sentence,
  language,
  cardLinks,
  targetSpans = [],
  hideTargets = false,
  highlightTargets = false,
}: GrammarCardTextProps) {
  const nextBuild = useNextBuild();
  const scalars = Array.from(sentence.displayText);
  const ranges = tokenRanges(targetSpans);
  const output: React.ReactNode[] = [];
  let cursor = 0;

  for (let tokenIndex = 0; tokenIndex < sentence.tokens.length; tokenIndex += 1) {
    const token = sentence.tokens[tokenIndex];
    const tokenStart = Math.max(0, Math.min(scalars.length, token.charStart));
    const tokenEnd = Math.max(tokenStart, Math.min(scalars.length, token.charEnd));
    if (hideTargets) {
      const hiddenRange = tokenStartsHiddenRange(token.tokenIndex, ranges);
      if (hiddenRange) {
        const last = sentence.tokens.find((candidate) => candidate.tokenIndex === hiddenRange.end - 1);
        if (!last) continue;
        const blankStart = Math.max(cursor, tokenStart);
        appendPlain(output, scalars, cursor, blankStart, `gap-${tokenIndex}`);
        output.push(
          <span
            key={`blank-${tokenIndex}`}
            aria-label="Missing words"
            className={nextBuild ? lk.blank : "mx-1 inline-block rounded-lg border-b-2 border-(--color-accent-pop) bg-(--color-accent-pop)/8 px-2 py-0.5 text-(--color-accent-pop)"}
          >
            ______
          </span>,
        );
        cursor = Math.max(cursor, last.charEnd);
        continue;
      }
      if (tokenIsHidden(token.tokenIndex, ranges)) continue;
    }

    appendPlain(output, scalars, cursor, tokenStart, `gap-${tokenIndex}`);
    const surface = scalars.slice(tokenStart, tokenEnd).join("");
    output.push(tokenNode(token, surface, targetSpans, cardLinks, highlightTargets, `token-${tokenIndex}`, nextBuild));
    cursor = Math.max(cursor, tokenEnd);
  }

  appendPlain(output, scalars, cursor, scalars.length, "tail");
  const accessibleText = hideTargets
    ? (() => {
        const hidden = new Set<number>();
        for (const range of ranges) {
          for (let index = range.start; index < range.end; index += 1) hidden.add(index);
        }
        return sentence.tokens
          .map((token) => hidden.has(token.tokenIndex) ? "______" : scalars.slice(token.charStart, token.charEnd).join(""))
          .join(" ");
      })()
    : sentence.displayText;
  return <span lang={language} aria-label={accessibleText} className="target-text">{output}</span>;
}

export function GrammarSentenceText({
  sentence,
  language,
  cardLinks,
}: {
  sentence: GrammarSentence;
  language: string;
  cardLinks?: GrammarCardLinks;
}) {
  return <GrammarCardText sentence={sentence} language={language} cardLinks={cardLinks} />;
}

export function GrammarExerciseSentenceText({
  sentence,
  language,
  instance,
  cardLinks,
  hideTargets,
}: {
  sentence: GrammarSentence;
  language: string;
  instance: Pick<GrammarExerciseInstance, "targetSpans">;
  cardLinks?: GrammarCardLinks;
  hideTargets: boolean;
}) {
  return (
    <GrammarCardText
      sentence={sentence}
      language={language}
      targetSpans={instance.targetSpans}
      cardLinks={cardLinks}
      hideTargets={hideTargets}
      highlightTargets={!hideTargets}
    />
  );
}
