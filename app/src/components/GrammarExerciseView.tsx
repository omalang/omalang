"use client";

/**
 * Grammar exercise renderer. Pure interaction: it returns an outcome and never
 * touches a scheduler or the event log. Word order and matching have non-drag
 * alternatives; every control is keyboard reachable.
 *
 * Presentation follows the capability: typed/choice blanks show the sentence
 * with the target blanked; J2-family items (meaning discrimination, form
 * identification, whole-sentence choice) keep the whole sentence visible and
 * highlight the target the learner is answering about.
 */

import { useMemo, useRef, useState } from "react";
import {
  orderingTilePool,
  type GrammarExerciseInstance,
  type GrammarExerciseOption,
  type GrammarResponse,
} from "../lib/grammarExercises";
import type { GrammarSentence } from "../lib/grammarCatalog";
import { cardIdForSurface, GrammarExerciseSentenceText, type GrammarCardLinks } from "./GrammarCardText";
import { GrammarCardLookupButton } from "./GrammarCardPreview";
import { InlineMarkdown } from "./GrammarInlineMarkdown";
import { FeedbackMark } from "./ui/visual/FeedbackMark";
import { useNextBuild } from "../hooks/useNextBuild";
import lk from "./LakelandGrammar.module.css";

export interface GrammarOption {
  optionId: string;
  label: string;
  language?: string;
  cardId?: string;
  cardIds?: readonly string[];
}

export interface GrammarExerciseViewProps {
  instance: GrammarExerciseInstance;
  language: string;
  disabled?: boolean;
  /** The answer was submitted or shown: meaning-identification items may now show the meaning. */
  answered?: boolean;
  sentence?: GrammarSentence;
  options?: readonly GrammarOption[];
  /** UI-only catalog surface links; grading never reads this metadata. */
  cardLinks?: GrammarCardLinks;
  /** Per-presentation seed; a new presentation reorders the options. */
  presentationSeed?: string;
  onSubmit: (response: GrammarResponse) => void;
}

export const CLOZE_BLANK = "______";

export const FULL_SENTENCE_CAPABILITIES = new Set([
  "meaning_discrimination",
  "form_identification",
  "whole_sentence_mc",
]);

export function isFullSentenceCapability(capability: string): boolean {
  return FULL_SENTENCE_CAPABILITIES.has(capability);
}

/**
 * The English line above the sentence (the authored meaning constraint, else
 * the sentence's translation) is decided by what the exercise asks:
 *
 * - `meaning_discrimination` (J2/M): the learner picks what the sentence
 *   means, and the options are English meanings. The translation is the
 *   answer, so it stays hidden until the answer is submitted (or shown).
 * - `form_identification`: the learner names the form (person, number, case)
 *   from the target-language sentence. The translation gives the person and
 *   number away, so it waits for the answer too.
 * - `typed_blank`, `choice_blank`, `ending_selection`, `linked_blanks`: the
 *   learner produces or picks the missing form. The meaning is the context
 *   that makes one form right, so it shows before the answer.
 * - `whole_sentence_mc`: one correct option "under visible pre-answer
 *   context"; the meaning is that context.
 * - `constrained_transformation`: the meaning constraint is the task itself.
 * - `word_order`: the meaning says which sentence to build from the tiles.
 *
 * After the answer, right or wrong, every type shows the meaning.
 */
export const MEANING_IDENTIFICATION_CAPABILITIES: ReadonlySet<string> = new Set([
  "meaning_discrimination",
  "form_identification",
]);

export function exerciseMeaningLine(
  instance: Pick<GrammarExerciseInstance, "capability" | "prompt">,
  sentence: Pick<GrammarSentence, "englishText"> | undefined,
  answered: boolean
): string | null {
  if (!answered && MEANING_IDENTIFICATION_CAPABILITIES.has(instance.capability)) return null;
  return instance.prompt.meaningConstraint || sentence?.englishText || null;
}

function seedHash(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic per-presentation option order.
 *
 * The seed mixes the exercise instance id with the presentation seed, so the
 * order is stable across re-renders inside one attempt and changes for a new
 * presentation. The authored order is never privileged: options are sorted by
 * id first and then shuffled, so a correct option authored first does not stay
 * first. Grading always uses option ids, never positions.
 */
export function shuffledOptions<T extends GrammarOption>(
  instanceId: string,
  options: readonly T[],
  presentationSeed = ""
): T[] {
  const ordered = [...options].sort((left, right) => left.optionId.localeCompare(right.optionId));
  const random = mulberry32(seedHash(`${instanceId}\u0000${presentationSeed}`));
  for (let index = ordered.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [ordered[index], ordered[swap]] = [ordered[swap], ordered[index]];
  }
  return ordered;
}

function mergedTokenRanges(
  sentence: GrammarSentence,
  spans: GrammarExerciseInstance["targetSpans"]
): Array<[number, number]> {
  const sorted = [...spans]
    .filter((span) => Number.isInteger(span.tokenStart) && span.tokenEnd > span.tokenStart)
    .sort((a, b) => a.tokenStart - b.tokenStart);
  const merged: Array<[number, number]> = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.tokenStart <= last[1]) {
      last[1] = Math.max(last[1], span.tokenEnd);
    } else {
      merged.push([span.tokenStart, span.tokenEnd]);
    }
  }
  return merged;
}

/** Split the sentence around the tested span so the learner sees the frame. */
export function blankedSentence(
  sentence: GrammarSentence,
  spans: GrammarExerciseInstance["targetSpans"]
): { before: string; blank: string; after: string } | null {
  const merged = mergedTokenRanges(sentence, spans);
  if (!merged.length) return null;
  const first = sentence.tokens.find((token) => token.tokenIndex === merged[0][0]);
  const last = sentence.tokens.find((token) => token.tokenIndex === merged[merged.length - 1][1] - 1);
  if (!first || !last) return null;
  const scalars = Array.from(sentence.displayText);
  return {
    before: scalars.slice(0, first.charStart).join(""),
    blank: CLOZE_BLANK,
    after: scalars.slice(last.charEnd).join(""),
  };
}

/** What stays of a prompt whose two quotes stand right under it. */
export const SHORT_GAP_PROMPT = "Choose the word that fills the gap.";

const GAP_PROMPT = /^This (?:Finnish|Swedish) (?:sentence|question) should mean '(.+)' Choose the word that fills the gap: '(.+)'$/u;

/**
 * True when the prompt only repeats the lines under it: its first quote is the
 * meaning line and its second the sentence with its gaps. Any other prompt, or
 * a quote that differs from its line, is shown whole.
 */
export function promptRepeatsLines(
  prompt: string,
  meaning: string | null,
  sentence: GrammarSentence | undefined,
  spans: GrammarExerciseInstance["targetSpans"]
): boolean {
  const quotes = GAP_PROMPT.exec(prompt);
  if (!quotes || !sentence || meaning === null) return false;
  const pieces = highlightedSentence(sentence, spans);
  if (!pieces) return false;
  const gapped = pieces.map((piece) => (piece.highlighted ? "___" : piece.text)).join("");
  return quotes[1].normalize("NFC") === meaning.normalize("NFC") && quotes[2].normalize("NFC") === gapped.normalize("NFC");
}

export interface SentenceSegment {
  text: string;
  highlighted: boolean;
}

/**
 * The full-sentence J2 presentation: the sentence stays intact and the target
 * span is highlighted.
 */
export function highlightedSentence(
  sentence: GrammarSentence,
  spans: GrammarExerciseInstance["targetSpans"]
): SentenceSegment[] | null {
  const merged = mergedTokenRanges(sentence, spans);
  if (!merged.length) return null;
  const scalars = Array.from(sentence.displayText);
  const segments: SentenceSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    const first = sentence.tokens.find((token) => token.tokenIndex === start);
    const last = sentence.tokens.find((token) => token.tokenIndex === end - 1);
    if (!first || !last) return null;
    if (first.charStart > cursor) {
      segments.push({ text: scalars.slice(cursor, first.charStart).join(""), highlighted: false });
    }
    segments.push({ text: scalars.slice(first.charStart, last.charEnd).join(""), highlighted: true });
    cursor = last.charEnd;
  }
  if (cursor < scalars.length) {
    segments.push({ text: scalars.slice(cursor).join(""), highlighted: false });
  }
  return segments;
}

interface ViewTile {
  tileId: string;
  text: string;
  lookups: Array<{ cardId: string; label: string }>;
}

function tileWords(tile: string): string[] {
  // Keep punctuation in the rendered tile/option label, but resolve lookup
  // surfaces only from Unicode word tokens (for example, "opiskelen." ->
  // "opiskelen"). This avoids making punctuation part of a catalog key.
  return [...tile.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((match) => match[0]);
}

function sameSurface(left: string, right: string): boolean {
  return left.normalize("NFC").toLocaleLowerCase() === right.normalize("NFC").toLocaleLowerCase();
}

function tilePoolFor(
  instance: GrammarExerciseInstance,
  sentence?: GrammarSentence,
  cardLinks?: GrammarCardLinks,
): ViewTile[] {
  if (instance.contract.kind !== "licensed_order") return [];
  const tokens = sentence?.tokens.filter((token) => token.tokenKind === "word") ?? [];
  const usedTokenIndexes = new Set<number>();
  return orderingTilePool(instance.contract).map((text, index) => {
    const words = tileWords(text);
    // The pool is shuffled by multiplicity, so a single cursor would assign
    // the first repeated surface to the wrong tile. Reserve each exact token
    // occurrence as it is assigned, including every word in a grouped tile.
    const start = tokens.findIndex((_, tokenIndex) =>
      words.every((word, offset) => {
        const candidateIndex = tokenIndex + offset;
        const candidate = tokens[candidateIndex];
        return Boolean(candidate) && !usedTokenIndexes.has(candidateIndex) && sameSurface(candidate.displaySurface, word);
      }),
    );
    const matched = start >= 0 ? tokens.slice(start, start + words.length) : [];
    if (matched.length === words.length) {
      for (let offset = 0; offset < words.length; offset++) usedTokenIndexes.add(start + offset);
    }
    const wordLookups = matched.length === words.length
      ? matched.flatMap((token, tokenIndex) => {
          const cardId = token.cardId ?? cardIdForSurface(token.displaySurface, cardLinks);
          return cardId ? [{ cardId, label: words[tokenIndex] }] : [];
        })
      : [];
    const phraseCardId = cardIdForSurface(text, cardLinks);
    const hasExactTokenIdentity = matched.some((token) => Boolean(token.cardId));
    const allowPhraseFallback = words.length > 1 || !hasExactTokenIdentity;
    const lookups = phraseCardId && allowPhraseFallback && !wordLookups.some((lookup) => lookup.cardId === phraseCardId && lookup.label === text)
      ? [...wordLookups, { cardId: phraseCardId, label: text }]
      : wordLookups;
    return {
      tileId: `tile_${index}`,
      text,
      lookups,
    };
  });
}

function optionLookups(option: GrammarOption, cardLinks?: GrammarCardLinks): Array<{ cardId: string; label: string }> {
  const words = tileWords(option.label);
  const ids = option.cardIds && option.cardIds.length === words.length
    ? option.cardIds
    : words.map((word) => cardIdForSurface(word, cardLinks));
  const perWord = ids.length === words.length
    ? ids.flatMap((cardId, index) => cardId ? [{ cardId, label: words[index] }] : [])
    : [];
  const phrase = option.cardId ? [{ cardId: option.cardId, label: option.label }] : [];
  return [...phrase, ...perWord.filter((lookup) => !phrase.some((item) => item.cardId === lookup.cardId && item.label === lookup.label))];
}

/**
 * Ending selection: the stem is fixed on the screen and the field takes
 * the ending only. What the learner typed is the ending, with a leading hyphen
 * (as endings are written in explanations: "-ssa") and outer spaces dropped.
 */
export function endingSelectionEnding(typed: string): string {
  return typed.trim().replace(/^[-\u2010\u2011\u2012\u2013\u2014]\s*/u, "");
}

/** The whole form the grader reads: the fixed stem plus the typed ending. */
export function endingSelectionAnswer(stem: string, typed: string): string {
  return `${stem}${endingSelectionEnding(typed)}`;
}

export function GrammarExerciseView({
  instance,
  language,
  disabled = false,
  answered = false,
  sentence,
  options = [],
  cardLinks,
  presentationSeed = "",
  onSubmit,
}: GrammarExerciseViewProps) {
  const fullSentence = isFullSentenceCapability(instance.capability);
  const authoredOptions: readonly GrammarExerciseOption[] = options.length ? options : instance.options ?? [];
  const effectiveOptions = useMemo(
    () => shuffledOptions(instance.exerciseInstanceId, authoredOptions, presentationSeed),
    [instance.exerciseInstanceId, authoredOptions, presentationSeed]
  );
  const choicesRef = useRef<HTMLFieldSetElement>(null);
  const [value, setValue] = useState("");
  const [values, setValues] = useState<string[]>(
    instance.contract.kind === "joint_answer" ? instance.contract.parts.map(() => "") : []
  );
  const [tiles, setTiles] = useState<ViewTile[]>([]);
  // The option the learner chose, marked once it is answered. Drawing only: the grade is the shell's.
  const [chosen, setChosen] = useState<string | null>(null);
  const [pool] = useState<ViewTile[]>(() => tilePoolFor(instance, sentence, cardLinks));
  // The Lakeland look (next build); with the flag off, today's classes.
  const next = useNextBuild();
  const fieldClass = next ? lk.field : "min-h-[48px] rounded-2xl border border-(--color-border) bg-(--color-surface-elevated) px-4 text-lg font-semibold";
  const lookupClass = next ? lk.optionLookup : "min-h-[44px] min-w-[44px] justify-center";
  const tileGroupClass = next ? lk.tileGroup : "flex items-center gap-1";

  const submitButton = (label: string, action: () => void) => (
    <button
      type="button"
      onClick={action}
      disabled={disabled}
      data-look-action="main"
      className={next ? lk.primary : "min-h-[48px] rounded-2xl bg-(--color-accent-pop) px-5 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-40"}
    >
      {label}
    </button>
  );

  const usedTileIds = new Set(tiles.map((tile) => tile.tileId));
  const meaning = exerciseMeaningLine(instance, sentence, answered);
  const shortPrompt =
    !fullSentence &&
    instance.capability !== "word_order" &&
    promptRepeatsLines(instance.prompt.text, meaning, sentence, instance.targetSpans);

  // The lesson's card: the English above, the sentence below. Where the English is what is
  // asked, the sentence stands above and the lower half waits, empty, for the answer. A half that fills
  // only with the answer is there from the start, so nothing moves.
  const meaningLine = meaning && (
      <p lang="en" className={next ? lk.meaning : "text-base font-bold text-(--color-text-dim)"}>
        {meaning}
      </p>
    );
  const sentenceLine = sentence && instance.capability !== "word_order" && (
      <p
        lang={instance.language}
        className={next ? `target-text ${lk.sentence}` : "target-text text-xl font-extrabold leading-snug"}
      >
        <GrammarExerciseSentenceText
          sentence={sentence}
          language={instance.language}
          instance={instance}
          cardLinks={cardLinks}
          hideTargets={!fullSentence}
        />
      </p>
    );
  const asksMeaning = MEANING_IDENTIFICATION_CAPABILITIES.has(instance.capability);
  const twoHalves =
    instance.capability !== "word_order" &&
    (Boolean(sentence) || instance.capability === "whole_sentence_mc") &&
    exerciseMeaningLine(instance, sentence, true) !== null;
  return (
    <section className={next ? lk.exercise : "flex flex-col gap-4"}>
      {twoHalves ? (
        <div data-grammar-card="halves" data-grammar-later={asksMeaning || instance.capability === "whole_sentence_mc" ? "" : undefined} className={lk.card}>
          <div className={lk.half}>{asksMeaning ? sentenceLine : meaningLine}</div>
          <div className={lk.rule} />
          <div className={lk.half}>{asksMeaning ? meaningLine : sentenceLine}</div>
        </div>
      ) : meaningLine || sentenceLine ? (
        <div data-grammar-card="one" className={lk.card}>
          <div className={lk.half}>{meaningLine || sentenceLine}</div>
        </div>
      ) : null}
      <p data-short={shortPrompt ? "" : undefined} className={next ? lk.prompt : "text-sm font-bold text-(--color-text)"}>
        {shortPrompt ? (
          <>
            <span aria-hidden="true">{SHORT_GAP_PROMPT}</span>
            <span className="sr-only">{instance.prompt.text}</span>
          </>
        ) : (
          <InlineMarkdown text={instance.prompt.text} links={instance.prompt.links} language={language} />
        )}
      </p>

      {(instance.contract.kind === "accepted_surfaces" ||
        instance.contract.kind === "verified_output" ||
        instance.contract.kind === "feature_label" ||
        instance.contract.kind === "token_multiset") && (
        <form
          className={next ? lk.form : "flex flex-col gap-3"}
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim() !== "") onSubmit({ kind: "text", value });
          }}
        >
          <input
            aria-label={instance.prompt.text}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            disabled={disabled}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="on"
            spellCheck={true}
            className={fieldClass}
          />
          {submitButton("Check answer", () => {
            if (value.trim() !== "") onSubmit({ kind: "text", value });
          })}
        </form>
      )}

      {instance.contract.kind === "licensed_surface" && (
        // Ending selection: the stem stays as it is and only the ending is typed.
        <form
          data-ending-selection=""
          className={next ? lk.form : "flex flex-col gap-3"}
          onSubmit={(event) => {
            event.preventDefault();
            if (instance.contract.kind === "licensed_surface" && endingSelectionEnding(value) !== "") {
              onSubmit({ kind: "text", value: endingSelectionAnswer(instance.contract.stem, value) });
            }
          }}
        >
          <div className={next ? lk.endingRow : "flex items-baseline gap-1"}>
            <span
              data-ending-stem=""
              lang={instance.language}
              className={next ? `target-text ${lk.endingStem}` : "target-text text-xl font-extrabold"}
            >
              {instance.contract.stem}
            </span>
            <input
              aria-label={`${instance.prompt.text} Type the ending after ${instance.contract.stem}`}
              lang={instance.language}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              disabled={disabled}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className={next ? `target-text ${lk.field} ${lk.endingField}` : `target-text ${fieldClass} min-w-0 flex-1`}
            />
          </div>
          {submitButton("Check answer", () => {
            if (instance.contract.kind === "licensed_surface" && endingSelectionEnding(value) !== "") {
              onSubmit({ kind: "text", value: endingSelectionAnswer(instance.contract.stem, value) });
            }
          })}
        </form>
      )}

      {instance.contract.kind === "joint_answer" && (
        <form
          className={next ? lk.form : "flex flex-col gap-3"}
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit({ kind: "texts", values });
          }}
        >
          {instance.contract.parts.map((part, index) => (
            <input
              key={`${part.span.tokenStart}-${part.span.tokenEnd}`}
              aria-label={`${instance.prompt.text} (${index + 1})`}
              value={values[index] ?? ""}
              onChange={(event) =>
                setValues((current) => current.map((entry, at) => (at === index ? event.target.value : entry)))
              }
              disabled={disabled}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="on"
              spellCheck={true}
              className={fieldClass}
            />
          ))}
          {submitButton("Check answer", () => onSubmit({ kind: "texts", values }))}
        </form>
      )}

      {instance.contract.kind === "option_ids" && (
        <fieldset ref={choicesRef} data-grammar-choices="true" data-numbered-choices="true" className={next ? lk.choices : "flex flex-col gap-2"}>
          {effectiveOptions.length > 9 && <p data-numbered-instruction="static" role="status" aria-live="polite" className="keyboard-numbered-instruction">Type a choice number, then press Enter.</p>}
          <legend className="sr-only">{instance.prompt.text}</legend>
          {effectiveOptions.map((option, optionIndex) => {
            // A link names its word again, so it waits for the answer. The stylesheet puts them in
            // one row under the answers, so no answer moves when they come.
            const lookups = answered ? optionLookups(option, cardLinks) : [];
            const correct = instance.contract.kind === "option_ids" && instance.contract.correctOptionIds.includes(option.optionId);
            const reveal = answered ? (correct ? "correct" : option.optionId === chosen ? "picked" : "other") : undefined;
            return (
              <div key={option.optionId} className={next ? lk.choiceRow : "flex min-w-0 flex-col items-stretch gap-0"}>
                <button
                  type="button"
                  data-choice-number={optionIndex + 1}
                  data-grammar-correct-choice={answered && correct ? "true" : undefined}
                  data-reveal={reveal}
                  aria-keyshortcuts={String(optionIndex + 1)}
                  disabled={disabled}
                  onClick={() => {
                    setChosen(option.optionId);
                    onSubmit({ kind: "option", optionId: option.optionId });
                  }}
                  lang={option.language ?? language}
                  className={next ? lk.choice : "relative min-h-[48px] flex-1 rounded-2xl border border-(--color-border) bg-(--color-surface-elevated) pl-10 pr-12 text-left text-base font-bold disabled:opacity-40"}
                >
                  {option.label}
                  {reveal === "correct" && <span className="sr-only">, Correct response</span>}
                  {reveal === "picked" && <span className="sr-only">, Your answer</span>}
                  <span aria-hidden="true" className={next ? lk.choiceNumber : "absolute left-4 top-1/2 -translate-y-1/2 font-extrabold"}>{optionIndex + 1}</span>
                  {(reveal === "correct" || reveal === "picked") && (
                    <span aria-hidden="true" className={next ? lk.choiceMark : "absolute right-3 top-1/2 -translate-y-1/2"}>
                      <FeedbackMark outcome={reveal === "correct" ? "correct" : "wrong"} />
                    </span>
                  )}
                </button>
                {lookups.length > 0 && (
                  <div data-grammar-choice-lookups="true" className={next ? lk.choiceLookups : "flex min-w-0 flex-wrap gap-1"}>
                    {lookups.map((lookup) => (
                      <GrammarCardLookupButton key={`${lookup.cardId}:${lookup.label}`} cardId={lookup.cardId} label={lookup.label} className={lookupClass} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </fieldset>
      )}

      {instance.contract.kind === "licensed_order" && (
        <div className={next ? lk.order : "flex flex-col gap-3"}>
          <div
            aria-label="Your order"
            className={next ? lk.orderLine : "flex min-h-[56px] flex-wrap items-center gap-2 rounded-2xl border border-dashed border-(--color-border) bg-(--color-surface-elevated) px-3 py-2"}
          >
            {tiles.map((tile) => (
              <div key={tile.tileId} className={tileGroupClass}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setTiles((current) => current.filter((entry) => entry.tileId !== tile.tileId))}
                  className={next ? `${lk.tile} ${lk.placed}` : "min-h-[44px] rounded-xl bg-(--color-surface-raised) px-3 text-sm font-bold"}
                >
                  {tile.text}
                </button>
                {answered && tile.lookups.map((lookup) => (
                  <GrammarCardLookupButton key={`${tile.tileId}:${lookup.cardId}:${lookup.label}`} cardId={lookup.cardId} label={lookup.label} className={lookupClass} />
                ))}
              </div>
            ))}
          </div>
          <div className={next ? lk.tiles : "flex flex-wrap gap-2"}>
            {pool
              .filter((tile) => !usedTileIds.has(tile.tileId))
              .map((tile) => (
                <div key={tile.tileId} className={tileGroupClass}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setTiles((current) => [...current, tile])}
                    className={next ? lk.tile : "min-h-[44px] rounded-xl border border-(--color-border) px-3 text-sm font-bold"}
                  >
                    {tile.text}
                  </button>
                  {answered && tile.lookups.map((lookup) => (
                    <GrammarCardLookupButton key={`${tile.tileId}:${lookup.cardId}:${lookup.label}`} cardId={lookup.cardId} label={lookup.label} className={lookupClass} />
                  ))}
                </div>
              ))}
          </div>
          {submitButton("Check order", () => onSubmit({ kind: "order", tiles: tiles.map((tile) => tile.text) }))}
        </div>
      )}
    </section>
  );
}
