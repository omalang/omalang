"use client";

/**
 * The new-word screen of a grammar bite: the front, the
 * back and the sound of a card, in the chunk where the lesson first uses it,
 * shown only for a card the learner has not learned. It does the work of the
 * word session's two flip steps; the card then takes its choice and typed
 * steps in the host lesson's word session.
 *
 * Showing a card records nothing: which cards a bite introduced is derived
 * from the chunks the learner completed (wovenLesson.ts, rule 1). A card that
 * cannot be loaded never blocks the lesson: the screen says so and Continue
 * stays.
 *
 * "I already know this word": the word session no
 * longer offers it for a card met here, so this screen does. It writes the
 * same `mark_known` event as the Learn card, in the lesson's language, with
 * the same Undo (`mark_unknown`), and moves on. If the write fails the screen
 * says so and both actions stay.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cardLines, displayTarget, senseLines, shownQuestion, type LanguageCode, type LessonMember } from "../lib/content";
import { displayGloss } from "../lib/displayGloss";
import { newTextPauseMs } from "../lib/studyPace";
import { useStudyPace } from "@/hooks/useStudyPace";
import { useReadingPause } from "@/hooks/useReadingPause";
import { englishLineMarks, englishMarks } from "@/lib/englishMarkers";
import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import { MarkedText } from "@/components/MarkedEnglish";
import { appendMarkKnown, type MarkKnownEvent } from "../lib/events";
import { resolveGrammarCard } from "../lib/grammarCardPreview";
import { knownMarkedMessage } from "@/lib/alreadyKnownTiers";
import { getStoredAlreadyKnownScheduling } from "@/lib/settings";
import { undoKnownMark } from "../lib/knownUndo";
import { getActiveAccountId } from "../lib/localNamespace";
import { invalidate } from "../lib/scheduler";
import { showToast, UNDO_MIN_MS } from "../lib/toast";
import { CardAudioButton } from "./CardAudioButton";
import { CardLines } from "./CardLines";
import lk from "./LakelandGrammar.module.css";

export type GrammarNewWordStatus = "loading" | "ready" | "error";

export interface GrammarNewWordViewProps {
  language: string;
  cardId: string;
  /** 1-based place among the chunk's new-word screens. */
  position: number;
  total: number;
  status: GrammarNewWordStatus;
  member: LessonMember | null;
  /** The bite bar, as on every other screen of the lesson. */
  bar?: ReactNode;
  /** The way out of the lesson, as on every other screen of it. */
  exit: ReactNode;
  onContinue: () => void;
  /** "I already know this word"; shown once the card is on the screen. */
  onKnown?: () => void;
  known?: "idle" | "saving" | "failed";
  headingRef?: React.Ref<HTMLHeadingElement>;
}

export function GrammarNewWordView({
  language,
  cardId,
  position,
  total,
  status,
  member,
  bar,
  exit,
  onContinue,
  onKnown,
  known = "idle",
  headingRef,
}: GrammarNewWordViewProps) {
  useDisplayOverridesRevision();
  const ready = status === "ready" && member !== null;
  const lined = member ? cardLines(member, language) : null;
  const pauseText = member
    ? [
        displayTarget(member, language),
        ...(lined
          ? lined.map((line) => `${line.text}${line.form ? ` ${line.form}` : ""}`)
          : senseLines(member).map(displayGloss)),
      ].join(" ")
    : "";
  const pace = useStudyPace();
  const pause = useReadingPause({
    ms: newTextPauseMs(pace, "wordCard", pauseText),
    ready: ready && known !== "saving" && known !== "failed",
    onAdvance: onContinue,
    text: pauseText,
    sound: ready,
  });
  return (
    <section {...pause.attrs} data-bite-page={`word:${cardId}`} className={`${lk.shell} ${lk.intro}`}>
      {bar}
      <div className={lk.bar}>{exit}</div>
      <p className={lk.label}>{total > 1 ? `New word ${position} of ${total}` : "New word"}</p>
      {ready ? (
        <>
          <div className={lk.newWordRow}>
            <h2 ref={headingRef} tabIndex={-1} lang={language} className={`target-text ${lk.newWord}`}>
              {shownQuestion(displayTarget(member, language), { language, id: member.nid, bare: member.target })}
            </h2>
            <CardAudioButton
              member={member}
              step="new-word"
              targetFirst
              lang={language}
              text={displayTarget(member, language)}
              className={lk.newWordSound}
            />
          </div>
          {lined ? (
            <CardLines lines={lined} marks={englishLineMarks(member, lined, language)} lang={language} showForms labels={false} className={lk.newWordSenses} lineClassName="text-[17px] leading-6 font-medium text-(--lk-ink)" subLineClassName="text-[15px] leading-[22px] font-medium text-(--lk-ink-2)" />
          ) : (
          <div className={lk.newWordSenses}>
            {senseLines(member).map((line, index) => {
              const shown = displayGloss(line);
              return <p key={`${line}:${index}`}><MarkedText text={shown} marks={englishMarks(member, index, shown, language)} /></p>;
            })}
          </div>
          )}
          {onKnown && (
            <button
              type="button"
              data-new-word-known=""
              disabled={known === "saving"}
              onClick={onKnown}
              className={lk.helpAction}
            >
              I already know this word
            </button>
          )}
          {known === "failed" && (
            <p role="alert" className={lk.alert}>
              That couldn’t be saved. Try again, or continue.
            </p>
          )}
        </>
      ) : (
        <h2 ref={headingRef} tabIndex={-1} className={lk.lead} role={status === "error" ? "alert" : "status"}>
          {status === "error" ? "This word couldn’t be loaded. You will meet it in the lesson’s word session." : "Loading word…"}
        </h2>
      )}
      <div className={lk.dock}>
        <button ref={pause.continueRef} type="button" onClick={pause.resolve} className={lk.primary} data-look-action="main">
          Continue
        </button>
      </div>
    </section>
  );
}

/**
 * Undo belongs to the account that made the mark. The toast can
 * outlive an account change; pressed then, it writes nothing, so one account
 * never undoes a mark in another account's history.
 */
export function ownedUndo(owner: string, active: () => string, undo: () => void): () => void {
  return () => {
    if (active() === owner) undo();
  };
}

function markKnownLikeLearn(cardId: string, language: string): Promise<MarkKnownEvent> {
  // The language is passed: no word session holds the event language here.
  return appendMarkKnown({ concept: cardId, lang: language });
}

export function GrammarNewWordScreen({
  language,
  cardId,
  position,
  total,
  bar,
  exit,
  onContinue,
  resolve = resolveGrammarCard,
  markKnown = markKnownLikeLearn,
  accountId = getActiveAccountId,
}: {
  language: string;
  cardId: string;
  position: number;
  total: number;
  bar?: ReactNode;
  exit: ReactNode;
  onContinue: () => void;
  resolve?: (language: LanguageCode, cardId: string) => Promise<LessonMember>;
  /** Writes the mark-known event; the Learn card's own writer by default. */
  markKnown?: (cardId: string, language: string) => Promise<MarkKnownEvent>;
  /** The account now active; the app's own by default. */
  accountId?: () => string;
}) {
  const [loaded, setLoaded] = useState<{ cardId: string; status: GrammarNewWordStatus; member: LessonMember | null }>({
    cardId,
    status: "loading",
    member: null,
  });
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let cancelled = false;
    void resolve(language as LanguageCode, cardId).then(
      (member) => {
        if (!cancelled) setLoaded({ cardId, status: "ready", member });
      },
      () => {
        if (!cancelled) setLoaded({ cardId, status: "error", member: null });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [language, cardId, resolve]);
  // The state of an earlier card is never shown for this one.
  const current = loaded.cardId === cardId ? loaded : { cardId, status: "loading" as const, member: null };
  // One mark_known event per press, however fast the taps (as on the Learn card).
  const [known, setKnown] = useState<{ cardId: string; state: "idle" | "saving" | "failed" }>({ cardId, state: "idle" });
  const takenRef = useRef<string | null>(null);
  // The word now shown and whether the screen is still up: a slow write must
  // not act for a word the learner has already left.
  const shownRef = useRef<string | null>(cardId);
  useEffect(() => {
    shownRef.current = cardId;
    return () => {
      shownRef.current = null;
    };
  }, [cardId]);
  // One advance per word, whichever control asks first: Continue, or the
  // stored mark. A second call for the same word does nothing.
  const advancedRef = useRef<string | null>(null);
  const advance = useCallback(() => {
    if (advancedRef.current === cardId) return;
    advancedRef.current = cardId;
    onContinue();
  }, [cardId, onContinue]);
  const handleKnown = useCallback(async () => {
    if (takenRef.current === cardId) return;
    takenRef.current = cardId;
    // The account that makes the mark owns its Undo.
    const owner = accountId();
    setKnown({ cardId, state: "saving" });
    let event: MarkKnownEvent;
    try {
      event = await markKnown(cardId, language);
    } catch {
      takenRef.current = null;
      setKnown({ cardId, state: "failed" });
      return;
    }
    invalidate();
    // After an account change there is no toast: its Undo would not be this account's.
    if (accountId() !== owner) return;
    showToast({
      message: knownMarkedMessage(getStoredAlreadyKnownScheduling()),
      actionLabel: "Undo",
      durationMs: UNDO_MIN_MS,
      onAction: ownedUndo(owner, accountId, () => void undoKnownMark(event)),
    });
    // Continue may have moved on while the write was slow. The stored mark
    // advances only the word it was made on, and only if that word is still shown.
    if (shownRef.current === cardId) advance();
  }, [accountId, advance, cardId, language, markKnown]);
  // The screen takes focus on its heading: when it opens, and when its word arrives.
  useEffect(() => {
    headingRef.current?.focus();
  }, [cardId, current.status]);
  return (
    <GrammarNewWordView
      language={language}
      cardId={cardId}
      position={position}
      total={total}
      status={current.status}
      member={current.member}
      bar={bar}
      exit={exit}
      onContinue={advance}
      onKnown={() => void handleKnown()}
      known={known.cardId === cardId ? known.state : "idle"}
      headingRef={headingRef}
    />
  );
}
