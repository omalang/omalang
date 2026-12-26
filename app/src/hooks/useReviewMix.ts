"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { schedulingNow } from "@/lib/clock";
import { loadEventLog } from "@/lib/events";
import { getActiveAccountId } from "@/lib/localNamespace";
import { holdClozeLock } from "@/lib/offline/clozeLock";
import type { MixExtra, MixNumbers, ReviewMix } from "@/lib/reviewMix";
import { ulid } from "@/lib/ulid";

type MixModule = typeof import("@/lib/reviewMix");
type Other = { readonly grammar: number; readonly sentences: number };

export interface ReviewMixControl extends Omit<MixNumbers, "sentencesLeft"> {
  readonly ready: boolean;
  /** The mix as it is now, for the card on the screen. */
  readonly current: () => ReviewMix | null;
  readonly startedAt: number | null;
  /** The extra to show at this many finished words, or null for the word card. */
  readonly extra: (wordsFinished: number) => MixExtra | null;
  readonly commit: (id: string, counted: boolean) => void;
  readonly advance: (id: string) => void;
  readonly repeat: (id: string) => void;
  readonly serve: (occurrence: string, key: string | undefined) => void;
  readonly replaceSentence: (id: string, occurrence: string) => void;
  readonly dropSentences: () => void;
  readonly end: () => void;
}

const NO_NUMBERS: MixNumbers = { total: 0, done: 0, reviewed: { grammar: 0, sentences: 0 }, sentencesLeft: false };

async function openMix(module: MixModule, input: { language: string; contentVersion: string; other: Other; words: number; since: number | null }): Promise<ReviewMix> {
  const { language, contentVersion, other } = input;
  const account = getActiveAccountId();
  const [{ grammarPointStates, playableGrammarPoints }, { dueSentences }] = await Promise.all([
    import("@/lib/grammarPointReviews"), import("@/lib/reviewParts"),
  ]);
  // A part that can't be loaded is left out; the session goes on without it.
  const [playable, sentences] = await Promise.all([
    other.grammar > 0 ? playableGrammarPoints(language, contentVersion).catch(() => new Map<string, never>()) : new Map<string, never>(),
    other.sentences > 0 ? dueSentences(language).then(({ due }) => due).catch(() => []) : [],
  ]);
  const log = await loadEventLog();
  const nowMs = schedulingNow();
  return module.buildMix({
    ...input, account, log, playable, nowMs,
    sessionId: ulid(),
    startedAt: Date.now(),
    states: grammarPointStates(log, language, nowMs, playable),
    sentencesDue: sentences,
  });
}

/**
 * The extras of a Review, built once per opening and kept in memory only.
 * `since`: the start of the saved word session; undefined while that session isn't there yet. Not read without words.
 */
export function useReviewMix({ language, contentVersion, other, words, since }: {
  language: string;
  contentVersion: string;
  other: Other | undefined;
  words: number;
  since: number | undefined;
}): ReviewMixControl {
  const asked = other !== undefined && other.grammar + other.sentences > 0;
  const mix = useRef<ReviewMix | null>(null);
  const mixModule = useRef<MixModule | null>(null);
  const finished = useRef(0);
  // The word session this mix was built for: the same one after a failed start and Try again.
  const [builtFor, setBuiltFor] = useState<number | null>(null);
  const [, draw] = useState(0);
  const start = words > 0 ? since : 0;
  const settled = builtFor !== null && builtFor === start;

  useEffect(() => {
    if (!asked || start === undefined || settled) return;
    let live = true;
    void (async () => {
      try {
        const loaded = await import("@/lib/reviewMix");
        const next = await openMix(loaded, { language, contentVersion, other: other!, words, since: words > 0 ? start : null });
        if (!live) return;
        mixModule.current = loaded;
        mix.current = next;
      } catch {
        // Without the log or the chunk only the words are left.
      }
      if (live) setBuiltFor(start);
    })();
    return () => { live = false; };
  }, [asked, contentVersion, language, other, settled, start, words]);

  const update = useCallback((to: (mix: ReviewMix, module: MixModule) => ReviewMix) => {
    if (!mix.current || !mixModule.current) return;
    mix.current = to(mix.current, mixModule.current);
    draw((count) => count + 1);
  }, []);

  const actions = useMemo(() => ({
    current: () => mix.current,
    extra: (wordsFinished: number) => {
      finished.current = wordsFinished;
      if (!mix.current || !mixModule.current) return null;
      const extra = mixModule.current.currentExtra(mix.current, wordsFinished);
      // Kept from here on, so that an Undo that brings a word back can't take the card away.
      if (extra) mix.current = mixModule.current.openExtra(mix.current, extra.id);
      return extra;
    },
    commit: (id: string, counted: boolean) => update((now, { commitExtra }) => commitExtra(now, id, counted)),
    advance: (id: string) => update((now, { advanceExtra }) => advanceExtra(now, id)),
    repeat: (id: string) => update((now, { repeatExtra }) => repeatExtra(now, id, finished.current)),
    serve: (occurrence: string, key: string | undefined) => update((now, { serveSentence }) => serveSentence(now, occurrence, key)),
    replaceSentence: (id: string, occurrence: string) => update((now, { replaceSentenceIn }) => replaceSentenceIn(now, id, occurrence)),
    dropSentences: () => update((now, { dropSentencesFrom }) => dropSentencesFrom(now)),
    end: () => update((now, { endMixNow }) => endMixNow(now)),
  }), [update]);

  const { sentencesLeft, ...numbers } = mixModule.current ? mixModule.current.mixNumbers(mix.current) : NO_NUMBERS;
  // The sentence files stay as they are while a sentence is still to come (offline/clozeLock.ts).
  useEffect(() => (sentencesLeft ? holdClozeLock(language) : undefined), [language, sentencesLeft]);

  return { ...actions, ...numbers, ready: !asked || settled, startedAt: mix.current?.startedAt ?? null };
}
