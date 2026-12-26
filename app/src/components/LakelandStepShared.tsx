"use client";

import s from "./LakelandSteps.module.css";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { LessonMember } from "@/lib/content";
import type { AnswerModality } from "@/lib/inputModality";
import {
  affirmationForIndex,
  type SessionFeedbackOutcome,
} from "@/lib/sessionFeedback";
import { correctionAnnouncement } from "@/lib/studyPace";
import { acceptedNoteAnnouncement, type AcceptedAnswerNote } from "@/lib/typedAnswerNotes";
import { useAnswerPause } from "@/hooks/useAnswerPause";
import { ToastDock } from "@/components/ToastDock";
import { hasUsageNote, registerLabel, registerVisible, UsageNoteSlot, validUsageFrames } from "@/components/WordUsageNotes";
import { UkrainianTextRuns } from "./UkrainianTextRuns";
import shellStyles from "@/components/LakelandLesson.module.css";
import { combineLessonStyles } from "./LakelandLessonCardStyles";
import { FeedbackStatus } from "./ui/visual/FeedbackStatus";
import visualStyles from "./ui/visual/VisualPrimitives.module.css";

const lk = combineLessonStyles(shellStyles);
const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

/**
 * Pin the actions at the bottom of every step in the same order: the
 * primary's 56 px slot (Show meaning, Check, Continue), then the button under
 * it, the same on every learn step, before and after the answer. A choice not
 * yet made keeps the slot empty, so Continue arrives without moving anything.
 * `room` keeps the button's row when the button is not shown (a review step
 * after its answer, where "Already knew" is no longer offered), so Continue
 * stays at the learn steps' y. The Undo toast clears the whole control region.
 */
type ChoiceActionFeedback = {
  status: ReactNode;
  outcome: SessionFeedbackOutcome | null;
  restored: boolean;
};

/** A new card starts at the top of the page: nothing carries the last one's scroll over. */
export function useStartAtTop(card: string) {
  useLayoutEffect(function startAtTop() {
    if (typeof window !== "undefined" && window.scrollY > 0) window.scrollTo(0, 0);
  }, [card]);
}

function LearnActions({ primary, known, room = false, className, learn = false, controls, feedback }: { primary?: ReactNode; known?: ReactNode; room?: boolean; className?: string; learn?: boolean; controls?: RefObject<HTMLElement | null>; feedback?: ChoiceActionFeedback }) {
  const group = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const primarySlot = (
    <div ref={top} className={s.primarySlot} data-lk-action="">
      {primary}
    </div>
  );
  return (
    <>
      <div ref={group} className={cx(lk.actions, !primary && s.slotOpen, className)} data-lk-learn-actions="">
        {feedback ? (
          <div
            className={cx(visualStyles.scope, visualStyles.choiceBanner)}
            data-ui869-choice-banner=""
            data-ui869-choice-row=""
            data-ui869-outcome={feedback.outcome ?? undefined}
            data-ui869-restored={feedback.restored ? "" : undefined}
          >
            {feedback.status}
            {primarySlot}
          </div>
        ) : primarySlot}
        {(known || room) && <div className={cx(s.knownSlot, room && s.knownRoom)}>{known}</div>}
        {!learn && <ToastDock dock={group} actions={controls ?? top} />}
      </div>
      {learn && <ToastDock dock={group} actions={controls ?? top} />}
    </>
  );
}

/* ── Marks and the check row ───────────────────────────────────────────── */

function Mark({ kind }: { kind: SessionFeedbackOutcome }) {
  return (
    <svg className={s.mark} data-mark={kind === "correct" ? "right" : "wrong"} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {kind === "correct" ? (
        <>
          <rect width="24" height="24" rx="12" />
          <path d="M7.4 12.3l3.1 3.1 6.2-6.6" />
        </>
      ) : (
        <>
          {/* A line, not a ground: inside the 24 px with its own width. */}
          <rect x="0.6" y="0.6" width="22.8" height="22.8" rx="11.4" />
          <path d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" />
        </>
      )}
    </svg>
  );
}

/**
 * The answer's verdict and its one way on. Quick review wins inside a review
 * and stays live: a right answer moves on after its beat, with no Continue,
 * and a wrong one waits. Otherwise the step follows Pace (the duration fixed
 * when the answer lands). Announced through the page's live region.
 */
/**
 * The pause's one announcement for an answer. With `restoredNote` (look-on
 * Choose, where "Answer restored." is only visually hidden) the note follows
 * the verdict in the same message, because announce() replaces whatever the
 * live region held: a second call would drop the verdict.
 */
export function verdictAnnouncement(
  outcome: SessionFeedbackOutcome | null,
  affirmationIndex: number,
  correctText: string,
  restoredNote = false,
  typedText?: string,
  spellingNote?: AcceptedAnswerNote,
): string {
  if (outcome === "correct" && spellingNote) {
    const verdict = acceptedNoteAnnouncement(spellingNote, correctText);
    return restoredNote ? `${verdict} Answer restored.` : verdict;
  }
  if (outcome === "wrong" && typedText !== undefined) {
    return `Not quite. You typed ${typedText.trim() || "nothing"}. Correct: ${correctText.trim()}.`;
  }
  const accepted = typedText?.trim() || correctText.trim();
  const end = /[.!?]$/.test(accepted) ? "" : ".";
  const verdict = outcome === "correct"
    ? (accepted ? `${affirmationForIndex(affirmationIndex)} ${accepted}${end}` : affirmationForIndex(affirmationIndex))
    : correctionAnnouncement(correctText.trim());
  return restoredNote && outcome !== null ? `${verdict} Answer restored.` : verdict;
}

/** A respelled answer waits in Default and Manual. Fast and Very fast use the wrong-answer delay. Quick review keeps its own timing. */
export function respelledPause(
  outcome: SessionFeedbackOutcome | null, spellingNote: AcceptedAnswerNote | undefined
): { spellingShown?: boolean; quickAutoAdvance?: false } {
  return outcome === "correct" && spellingNote ? { spellingShown: true, quickAutoAdvance: false } : {};
}

function useVerdict({
  outcome,
  restored,
  affirmationIndex,
  correctText,
  modality,
  onAdvance,
  settleMs = 0,
  typing = false,
  restoredNote = false,
  typedText,
  spellingNote,
}: {
  outcome: SessionFeedbackOutcome | null;
  restored: boolean;
  affirmationIndex: number;
  correctText: string;
  modality: AnswerModality;
  onAdvance: () => void;
  settleMs?: number;
  typing?: boolean;
  /** Add " Answer restored." to the verdict's announcement (look-on Choose and the article question). */
  restoredNote?: boolean;
  typedText?: string;
  spellingNote?: AcceptedAnswerNote;
}) {
  const correct = correctText.trim();
  const announcement = verdictAnnouncement(outcome, affirmationIndex, correct, restoredNote && restored, typedText, spellingNote);
  const pause = useAnswerPause({
    outcome, restored,
    correctText: (outcome === "wrong" || (outcome === "correct" && spellingNote !== undefined)) ? correct : "",
    announcement, modality, onAdvance, settleMs, typing,
    ...respelledPause(outcome, spellingNote),
  });
  return { showContinue: outcome !== null && pause.showContinue, continueRef: pause.continueRef, resolve: pause.resolve, attrs: pause.attrs, held: pause.phase === "held" };
}

function CheckRow({
  outcome,
  affirmationIndex,
  restored,
  presentation = false,
  reduced = false,
}: {
  outcome: SessionFeedbackOutcome | null;
  affirmationIndex: number;
  restored: boolean;
  presentation?: boolean;
  reduced?: boolean;
}) {
  return (
    <p className={s.checkRow} data-lk-check-row="">
      {outcome && (
        presentation ? (
          <FeedbackStatus
            outcome={outcome}
            label={outcome === "correct" ? affirmationForIndex(affirmationIndex) : "Not quite."}
            restored={restored}
            animate={false}
            variant="row"
            className={s.verdict}
            spark={outcome === "correct" && !reduced}
          >
            {restored && <span className={s.restored}>Answer restored.</span>}
          </FeedbackStatus>
        ) : (
          <span className={s.verdict}>
            <Mark kind={outcome} />
            <span>{outcome === "correct" ? affirmationForIndex(affirmationIndex) : "Not quite."}</span>
            {restored && <span className={s.restored}>Answer restored.</span>}
          </span>
        )
      )}
    </p>
  );
}

/* ── The anchor's meta line and "Used as" ──────────────────────────────── */

const registerTitle = (label: string) => `Register: ${label.toLowerCase()} in this meaning`;

/**
 * The card's quiet line, as the See-it card's meta: a strong register from the
 * start, the rest once answered (laid out unseen before, so the line never
 * rewraps as it arrives). Never the part of speech; with
 * nothing to say it is empty and takes no room.
 */
function MetaLine({ parts = [], member, revealed }: { parts?: string[]; member: LessonMember; revealed: boolean }) {
  const register = registerLabel(member.rg);
  const early = registerVisible(member.rg, false) ? register : null;
  const late = register && !early ? register : null;
  const text = parts.filter(Boolean).join(" · ");
  const note = hasUsageNote(member);
  // "late": all of it comes with the answer, so the question stands in the middle of its half by itself.
  const comesLate = !text && !early && Boolean(late || note);
  return (
    <p className={cx(lk.meta, s.metaCompact)} data-lk-meta={comesLate ? "late" : ""}>
      {text && <span>{text}</span>}
      {early && (
        <span className={lk.register} title={registerTitle(early)}>
          {early}
        </span>
      )}
      {late && (
        <span className={cx(lk.register, !revealed && s.concealed)} aria-hidden={revealed ? undefined : true} title={registerTitle(late)}>
          {late}
        </span>
      )}
      {note && <UsageNoteSlot member={member} revealed={revealed} />}
    </p>
  );
}

function Frames({ member, lang, revealed }: { member: LessonMember; lang: string; revealed: boolean }) {
  const frames = validUsageFrames(member.fr);
  if (!frames.length) return null;
  return (
    <div className={cx(s.frames, revealed ? lk.arrive : s.concealed)} aria-hidden={revealed ? undefined : true} data-usage-frame="">
      <p className={s.framesLabel}>Used as</p>
      {frames.map((frame, index) => (
        <div key={index}>
          <p lang={lang === "uk" || lang === "ru" ? undefined : lang} className={s.frameText}>
            <UkrainianTextRuns text={frame.text} language={lang} />
          </p>
          {frame.example && <p lang={lang} className={s.frameExample}>{frame.example}</p>}
          {frame.example && frame.en && <p lang="en" className={s.frameEn}>{frame.en}</p>}
        </div>
      ))}
    </div>
  );
}

export { lk, cx, LearnActions, Mark, useVerdict, CheckRow, MetaLine, Frames };
