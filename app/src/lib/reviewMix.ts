/**
 * The mixed order of a Review. The word session keeps its engine, its order and its saved
 * place; everything else is an extra, a grammar point or one place for a sentence, and comes between two word cards.
 *
 * Nothing about the extras is stored. Every answer is in the log at once: what was answered is no longer due, what
 * wasn't still is. So a mix lives in memory, and a Review opened again builds it anew from the log. Pure.
 */

import type { EventLogSnapshot } from "./events";
import {
  dueGrammarPoints, pointsReviewedSince,
  type GrammarAnswerBasis, type GrammarPointState, type PlayableGrammarPoint,
} from "./grammarPointReviews";
import { resetEpochFor } from "./progressBoundary";
import type { DueSentence } from "./reviewUnservable";
import { beforeEpoch, eventLang, isReplayableClozeEvent } from "./schedulerReplay";

export type ExtraKind = "grammar" | "sentence";

export interface MixPlace {
  readonly id: string;
  readonly kind: ExtraKind;
  /** How many words must be finished before it comes. */
  readonly after: number;
}

export interface MixExtra extends MixPlace {
  /** The point of a grammar place; none when an earlier opening of this session did it. */
  readonly pointId?: string;
  readonly done: boolean;
  /** Its answer counts as a review at the end. */
  readonly counted: boolean;
  /** The second card of a point after Again: no event, and not in the numbers. */
  readonly again?: true;
  /** How many sentences this place gave up unanswered (reported). */
  readonly turn: number;
}

export interface ReviewMix extends GrammarAnswerBasis {
  readonly playable: ReadonlyMap<string, PlayableGrammarPoint>;
  readonly states: ReadonlyMap<string, GrammarPointState>;
  readonly startedAt: number;
  readonly words: number;
  /** Each point's number of reviews when the mix was built. */
  readonly baseRevisions: ReadonlyMap<string, number>;
  /** The due sentences when the mix was built, with their due times. */
  readonly dueAtStart: readonly DueSentence[];
  /** Occurrences that don't come again in this session, and the keys of those answered. */
  readonly visited: ReadonlySet<string>;
  readonly served: ReadonlySet<string>;
  readonly extras: readonly MixExtra[];
  /** The extra on the screen; it stays there until `advance`. */
  readonly open: string | null;
}

/** The places of the extras. Within a kind, item i of n stands at (i + 0.5) / n; ties go to grammar. */
export function mixOrder(words: number, grammar: number, sentences: number): MixPlace[] {
  const row = (kind: ExtraKind, of: number) =>
    Array.from({ length: of }, (_, index) => ({ id: `${kind}-${index}`, kind, at: 2 * index + 1, of }));
  const all = [...row("grammar", grammar), ...row("sentence", sentences)]
    // Whole numbers, so equal places are equal. The sort is stable: grammar was first.
    .sort((a, b) => a.at * b.of - b.at * a.of);
  return all.map(({ id, kind }, index) => ({
    id, kind,
    after: words === 0 ? 0 : Math.min(words - 1, Math.floor(((2 * index + 1) * words) / (2 * all.length))),
  }));
}

/** The different sentences reviewed in this language since `sinceMs`, by the events the schedule takes. */
function sentencesReviewedSince(log: Pick<EventLogSnapshot, "reviews">, language: string, epoch: string, sinceMs: number): Set<string> {
  return new Set(log.reviews.flatMap((event) =>
    isReplayableClozeEvent(event) && eventLang(event) === language && !beforeEpoch(event, epoch) && Date.parse(event.ts) >= sinceMs
      ? [event.concept] : []));
}

export interface MixInput {
  readonly language: string;
  readonly contentVersion: string;
  readonly account: string;
  readonly sessionId: string;
  readonly startedAt: number;
  readonly words: number;
  readonly other: { readonly grammar: number; readonly sentences: number };
  /** The start of the saved word session, in milliseconds. Null without words: nothing was done before. */
  readonly since: number | null;
  readonly log: Pick<EventLogSnapshot, "all" | "reviews" | "progressResets">;
  readonly states: ReadonlyMap<string, GrammarPointState>;
  readonly sentencesDue: readonly DueSentence[];
  readonly playable: ReadonlyMap<string, PlayableGrammarPoint>;
  readonly nowMs: number;
}

/** Once per opening. What was done since the session began keeps its places, so the rest stand where they stood. */
export function buildMix(input: MixInput): ReviewMix {
  const { language, words, other, since, log, states, sentencesDue, playable } = input;
  const epoch = resetEpochFor(log.progressResets, language);
  const due = dueGrammarPoints(states, input.nowMs, playable);
  const before = {
    grammar: since === null ? 0 : Math.min(other.grammar, pointsReviewedSince(log, language, since).size),
    sentence: since === null ? 0 : Math.min(other.sentences, sentencesReviewedSince(log, language, epoch, since).size),
  };
  const place = { grammar: 0, sentence: 0 };
  const extras = mixOrder(
    words,
    Math.min(other.grammar, before.grammar + due.length),
    Math.min(other.sentences, before.sentence + sentencesDue.length),
  ).map((entry): MixExtra => {
    const index = place[entry.kind]++;
    const done = index < before[entry.kind];
    return {
      ...entry, done, counted: done, turn: 0,
      ...(entry.kind === "grammar" && !done ? { pointId: due[index - before.grammar] } : {}),
    };
  });
  return {
    language, words, epoch, playable, states, extras,
    sessionId: input.sessionId,
    startedAt: input.startedAt,
    account: input.account,
    contentVersion: input.contentVersion,
    baseRevisions: new Map([...states].map(([pointId, state]) => [pointId, state.reviewCount])),
    dueAtStart: sentencesDue,
    visited: new Set(),
    served: new Set(),
    open: null,
  };
}

/** The extra on the screen until it is taken away; else the first one whose turn has come. */
export function currentExtra(mix: ReviewMix, wordsFinished: number): MixExtra | null {
  const open = mix.open === null ? undefined : mix.extras.find(({ id }) => id === mix.open);
  return open ?? mix.extras.find(({ done, after }) => !done && after <= wordsFinished) ?? null;
}

const change = (mix: ReviewMix, id: string, to: (extra: MixExtra) => MixExtra): ReviewMix =>
  ({ ...mix, extras: mix.extras.map((extra) => (extra.id === id ? to(extra) : extra)) });

/** Its card is on the screen now. */
export const openExtra = (mix: ReviewMix, id: string): ReviewMix => (mix.open === id ? mix : { ...mix, open: id });

/** Its answer is saved (or it needs none any more: `counted` false). Its card stays. */
export const commitExtra = (mix: ReviewMix, id: string, counted: boolean): ReviewMix =>
  change(mix, id, (extra) => (extra.done ? extra : { ...extra, done: true, counted }));

/** Its card goes. Only an extra that is done leaves the list of those to come. */
export const advanceExtra = (mix: ReviewMix, id: string): ReviewMix => (mix.open === id ? { ...mix, open: null } : mix);

/** After Again: the point comes once more, two words later, or at the end without words. */
export function repeatExtra(mix: ReviewMix, id: string, wordsFinished: number): ReviewMix {
  const first = mix.extras.find((extra) => extra.id === id);
  const again = `${id}-again`;
  if (!first?.pointId || first.again || mix.extras.some((extra) => extra.id === again)) return mix;
  const after = mix.words === 0 ? 0 : Math.max(0, Math.min(mix.words - 1, wordsFinished + 2));
  const later = mix.words === 0 ? -1 : mix.extras.findIndex((extra) => extra.after > after);
  const at = later === -1 ? mix.extras.length : later;
  const card: MixExtra = { id: again, kind: "grammar", after, pointId: first.pointId, done: false, counted: false, again: true, turn: 0 };
  return { ...mix, extras: [...mix.extras.slice(0, at), card, ...mix.extras.slice(at)] };
}

/** A sentence was answered: neither it nor its key comes again in this session. */
export const serveSentence = (mix: ReviewMix, occurrence: string, key: string | undefined): ReviewMix =>
  ({ ...mix, visited: new Set(mix.visited).add(occurrence), served: key === undefined ? mix.served : new Set(mix.served).add(key) });

/** The sentence was reported before an answer: the same place asks for another. */
export const replaceSentenceIn = (mix: ReviewMix, id: string, occurrence: string): ReviewMix =>
  change({ ...mix, visited: new Set(mix.visited).add(occurrence) }, id, (extra) => ({ ...extra, turn: extra.turn + 1 }));

/** No sentence can be shown any more: the places still to come go. */
export function dropSentencesFrom(mix: ReviewMix): ReviewMix {
  const extras = mix.extras.filter(({ kind, done }) => kind !== "sentence" || done);
  return { ...mix, extras, open: extras.some(({ id }) => id === mix.open) ? mix.open : null };
}

/** The language was reset, or the account is another one: every place still to come goes, and the card on the screen. */
export const endMixNow = (mix: ReviewMix): ReviewMix => ({ ...mix, extras: mix.extras.filter(({ done }) => done), open: null });

export interface MixNumbers {
  readonly total: number;
  /** Without the one on the screen: the progress moves when its card goes. */
  readonly done: number;
  readonly reviewed: { readonly grammar: number; readonly sentences: number };
  /** A place for a sentence is still to come. */
  readonly sentencesLeft: boolean;
}

export function mixNumbers(mix: ReviewMix | null): MixNumbers {
  const places = mix?.extras.filter(({ again }) => !again) ?? [];
  const counted = (kind: ExtraKind) => places.filter((extra) => extra.kind === kind && extra.counted).length;
  return {
    total: places.length,
    done: places.filter(({ done, id }) => done && id !== mix?.open).length,
    reviewed: { grammar: counted("grammar"), sentences: counted("sentence") },
    sentencesLeft: places.some(({ kind, done }) => kind === "sentence" && !done),
  };
}
