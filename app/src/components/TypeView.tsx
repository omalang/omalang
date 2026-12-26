"use client";

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import s from "./LakelandSteps.module.css";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { cardLines, teachingCue, shownQuestion, type LessonMember } from "@/lib/content";
import { displayGloss } from "@/lib/displayGloss";
import { englishLineMarks, englishMarks, markedText } from "@/lib/englishMarkers";
import { recallPromptLines } from "@/lib/recallPrompt";
import { cardTargetParts } from "@/lib/gender";
import { afterJoinedArticle, isJoinedArticle, joinMarker } from "@/lib/joinedArticle";
import { announce } from "@/lib/announce";
import { heroWordLayout, HERO_WORD_BASE, HERO_WORD_STEPS } from "@/lib/heroWord";
import { textScale } from "@/lib/textScale";
import { ANDROID_IME_INSET_EVENT } from "@/lib/androidShell";
import type { AnswerModality } from "@/lib/inputModality";
import type { SessionFeedbackOutcome } from "@/lib/sessionFeedback";
import { useMarkBeat } from "@/hooks/useMarkBeat";
import { spellingDiff } from "@/lib/spellingDiff";
import { acceptedAnswerNote } from "@/lib/typedAnswerNotes";
import { withinMarkGuard, MARK_EASE_MS } from "@/lib/markBeat";
import { watchCardFit } from "@/lib/cardFitDom";
import { RaisedAction } from "@/components/ui/visual/RaisedAction";
import { CardLines } from "@/components/CardLines";
import { FitFace } from "@/components/FitFace";
import { typedStepCopy } from "./patternProductionCopy";
import { FragmentLine, type FragmentPrompt } from "@/components/FragmentLine";
import { FlashFrame, HeroWord, SenseText } from "@/components/LakelandLesson";
import { CardAudioButton } from "@/components/CardAudioButton";
import { lk, cx, LearnActions, Mark, useVerdict, CheckRow, MetaLine, Frames, useStartAtTop } from "./LakelandStepShared";

/**
 * The on-screen keyboard's height, while one is open, as --lk-kb on the root
 * (LakelandLesson.module.css ends the page there and pins the actions to it):
 * Type it's Check or Continue rides just above the keyboard, in its slot.
 * Chosen over the viewport meta's `interactive-widget=resizes-content`, which
 * only Chrome on Android honours (iOS Safari ignores it) and which would change
 * every screen; window.visualViewport reports the keyboard on both, and where a
 * browser does resize the layout itself the inset reads zero and this steps aside.
 */
function useKeyboardInset(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const update = () => {
      // A pinch-zoom shrinks the visual viewport too; a bar sliding away is under 100 px.
      const viewportInset = root.clientHeight - viewport.height - viewport.offsetTop;
      const inset = viewport.scale > 1.01 ? 0 : Math.max(viewportInset, window.__omalangImeInset ?? 0);
      const height = inset >= 100 ? Math.round(inset) : 0;
      if (height > 0) {
        root.style.setProperty("--lk-kb", `${height}px`);
        root.setAttribute("data-lk-keyboard", "");
      } else {
        root.style.removeProperty("--lk-kb");
        root.removeAttribute("data-lk-keyboard");
      }
      setOpen(height > 0);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    window.addEventListener(ANDROID_IME_INSET_EVENT, update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      window.removeEventListener(ANDROID_IME_INSET_EVENT, update);
      root.style.removeProperty("--lk-kb");
      root.removeAttribute("data-lk-keyboard");
    };
  }, []);
  return open;
}

/* ── Type it ───────────────────────────────────────────────────────────── */

/**
 * The typed word starts at the field's maximum size (46 px or less in mono) and shrinks to fit
 * (lib/heroWord.ts, whose widths are at HERO_WORD_BASE: the measured copy is
 * scaled to it); no size of its own while it has the ceiling. The line box
 * stays 64 px, so nothing under it moves while typing. All sizes here are as
 * the learner sees them; with text scaling the browser multiplies the one that
 * is set, so it is divided first, rounded down so the word still fits.
 */
function useTypedSize(value: string) {
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<number | null>(null);
  useLayoutEffect(() => {
    const boxNode = box.current;
    const measureNode = measure.current;
    if (!boxNode || !measureNode) return;
    const base = parseFloat(getComputedStyle(measureNode).fontSize);
    if (!(base > 0)) return;
    const steps = [base, ...HERO_WORD_STEPS.filter((step) => step < base)];
    const atBase = (measureNode.getBoundingClientRect().width * HERO_WORD_BASE) / base;
    const next = value ? Math.min(base, heroWordLayout({ width: atBase, longest: atBase, available: boxNode.clientWidth - 4, steps }).size) : base;
    if (!(next < base)) return setSize(null);
    const scale = textScale(measureNode, base);
    setSize(scale === 1 ? next : Math.floor((next / scale) * 100) / 100);
  }, [value]);
  return { box, measure, size };
}

function marked(text: string, marks?: boolean[]) {
  if (!marks) return text;
  const chars = Array.from(text);
  const runs: ReactNode[] = [];
  for (let start = 0, end; start < chars.length; start = end) {
    end = start + 1;
    while (end < chars.length && marks[start] === marks[end]) end++;
    const run = chars.slice(start, end).join("");
    runs.push(marks[start] ? <mark key={start} className={s.diff}>{run}</mark> : run);
  }
  return runs;
}

/**
 * The answer's height, kept in the field from the start, so an answer of two lines makes it no higher when it lands.
 * The answer is drawn unseen only to be measured: before paint it is taken out again and the height stays, so the page
 * never holds it where a screen reader, a search or a copy could find it. Measured again whenever a face is fitted again.
 */
function AnswerRoom({ member, lang }: { member: LessonMember; lang: string }) {
  const room = useRef<HTMLDivElement>(null);
  const [measuring, setMeasuring] = useState(false);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const node = room.current;
    if (!node) return;
    let width = -1;
    const measure = (force: boolean) => {
      if (!force && node.clientWidth === width) return;
      width = node.clientWidth;
      setMeasuring(true);
    };
    measure(true);
    return watchCardFit(node, { resize: () => measure(false), change: () => measure(true) });
  }, []);
  useLayoutEffect(() => {
    // HeroWord has fitted itself by now (a child's effects run first).
    if (!measuring) return;
    setHeight(room.current?.firstElementChild?.getBoundingClientRect().height);
    setMeasuring(false);
  }, [measuring]);
  return (
    <div ref={room} className={s.fieldRoom} style={{ minHeight: height }} data-lk-field-room="" aria-hidden="true" inert>
      {measuring && <HeroWord member={member} lang={lang} shown={false} appear={false} heading={false} />}
    </div>
  );
}

export interface TypeViewProps {
  /** Correct with a spelling or accent correction. */
  spelling?: "spelling" | "soft";
  /** The accepted synonym when it differs from the primary. */
  spellingText?: string;
  /** The polite form of the plain "you" the card teaches: one note, and only the card's own word is shown and spoken. */
  polite?: boolean;
  /** Show, speak and announce the target on a correct hidden answer. */
  preferTarget?: boolean;
  omitComparison?: boolean;
  clearRetryOnCorrect?: boolean | ((value: string) => boolean);
  checkRetry?: (value: string) => boolean;
  onReveal: () => void;
  hintsLeft: number;
  member: LessonMember;
  lang: string;
  value: string;
  result: { correct: boolean } | null;
  /** The parent accepted this answer after the typed quiet grace. */
  autoAccepted?: boolean;
  hintUsed: boolean;
  restored: boolean;
  affirmationIndex: number;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  onSubmit: (event?: FormEvent) => void;
  onHint: () => void;
  onAdvance: () => void;
  flag?: ReactNode;
  known?: ReactNode;
  /** A lesson's learn step: `known` stays, pinned where the other steps have it (LearnActions). */
  learn?: boolean;
  /** Captured with the answer. Pointer unless a key gave it. */
  modality?: AnswerModality;
  /** FRAGMENT-TYPING: the line around the field and the step's own words; `member` is the part alone. */
  prompt?: FragmentPrompt;
  standaloneFragment?: boolean;
}

export function TypeView({
  spelling,
  spellingText,
  polite = false,
  preferTarget = false,
  omitComparison = false,
  clearRetryOnCorrect = false,
  checkRetry,
  onReveal,
  hintsLeft,
  member,
  lang,
  value,
  result,
  autoAccepted = false,
  hintUsed,
  restored,
  affirmationIndex,
  inputRef,
  onChange,
  onSubmit,
  onHint,
  onAdvance,
  flag,
  known,
  learn = false,
  modality = "pointer",
  prompt,
  standaloneFragment = false,
}: TypeViewProps) {
  const copy = typedStepCopy(prompt, standaloneFragment);
  const controls = useRef<HTMLFormElement>(null);
  const promptId = useId();
  useStartAtTop(member.nid);
  useDisplayOverridesRevision();
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restored || autoAccepted });
  const revealed = shown !== null;
  const outcome: SessionFeedbackOutcome | null = shown ? (shown.correct ? "correct" : "wrong") : null;
  // A card with lines shows them all, and no form of the word is shown in the prompt.
  const lined = cardLines(member, lang);
  // The prompt stacks the meaning lines, labelled or not.
  const meanings = recallPromptLines(member);
  const cueLines = lined ?? (meanings.length > 1 ? meanings.map((text) => ({ label: null, text })) : null);
  const cue = displayGloss(teachingCue(member));
  const cueMarks = englishMarks(member, 0, cue, lang);
  const parts = cardTargetParts(member, lang);
  const correctText = joinMarker(parts.article ?? parts.infinitiveMarker, parts.value);
  const spellingNote = outcome === "correct" ? acceptedAnswerNote({
    kind: spelling, typed: value, matched: spellingText || member.target, taught: spellingText || correctText,
  }) : undefined;
  const respelled = spellingNote !== undefined;
  const note = spellingNote ?? (outcome === "correct" && polite
    ? acceptedAnswerNote({ kind: "polite", typed: value, matched: correctText, taught: correctText }) : undefined);
  const showTyped = Boolean(shown?.correct && !note && !preferTarget);
  const shownCorrect = respelled && spellingText ? spellingText : correctText;
  const verdict = useVerdict({
    outcome, restored, affirmationIndex, correctText: shownCorrect, modality, onAdvance,
    settleMs: reduced ? 0 : MARK_EASE_MS, typing: true, typedText: preferTarget ? undefined : value,
    spellingNote: note,
  });
  const showCompare = (outcome === "wrong" && !omitComparison) || respelled;
  const typedShown = value.trim().normalize("NFC");
  const marker = parts.article ?? parts.infinitiveMarker;
  const prefix = !marker ? "" : isJoinedArticle(marker) ? marker : `${marker} `;
  const full = prefix && (/\s/.test(typedShown) || afterJoinedArticle(typedShown, marker!) !== null);
  const expected = (respelled && spellingText ? spellingText : full ? correctText : parts.value).normalize("NFC");
  const expectedShown = shownQuestion(expected, { language: lang, id: member.nid, bare: member.target });
  const diff = showCompare ? spellingDiff(typedShown, expected, lang) : null;
  const [retry, setRetry] = useState<{ value: string; verdict: "correct" | "wrong" | null } | null>(null);
  const [confirmHint, setConfirmHint] = useState(false);
  const committed = useRef(false);
  const openedAt = useRef<number | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (result === null) {
      setRetry(null);
      setConfirmHint(false);
      committed.current = false;
    }
  }, [result, member.nid]);
  useLayoutEffect(() => {
    if (confirmHint) cancelRef.current?.focus();
  }, [confirmHint]);
  function cancel() {
    setConfirmHint(false);
    inputRef.current?.focus();
  }
  function proceed() {
    if (committed.current || result || withinMarkGuard(openedAt.current, Date.now())) return;
    committed.current = true;
    onReveal();
    setConfirmHint(false);
  }
  const typed = useTypedSize(value);
  const keyboard = useKeyboardInset();
  // Check lives in the pinned slot, outside the form: it submits it by id.
  const formId = useId();
  const field = (
    <form ref={controls} id={formId} onSubmit={(event) => { if (result === null) onSubmit(event); else event.preventDefault(); }} className={s.form} data-toast-controls="">
        <div ref={typed.box} className={s.fieldBox} data-lk-field="" data-answered={revealed ? "" : undefined}>
          {revealed ? (
            // The answer written into place: what was typed when it was
            // right, the word itself when it was not.
            <>
              <span className="sr-only">{showTyped ? "Your answer" : "Correct response"}</span>
              <HeroWord member={member} lang={lang} shown appear={false} heading={false} text={showTyped ? value || undefined : spellingText} />
            </>
          ) : (
            <>
              <input
                ref={inputRef}
                type="text"
                lang={lang}
                aria-label={copy.field}
                aria-describedby={prompt ? `${promptId}-cue ${promptId}-line` : undefined}
                inputMode="text"
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={4096}
                value={value}
                readOnly={pending}
                onChange={(event) => { if (result === null) onChange(event.target.value); }}
                placeholder={pending && preferTarget ? "" : "Type here…"}
                className={s.field}
                style={typed.size === null ? undefined : { fontSize: `${typed.size}px` }}
              />
              <span aria-hidden="true" className={s.fieldMeasureBox}>
                <span ref={typed.measure} className={s.fieldMeasure} lang={lang}>{value}</span>
              </span>
            </>
          )}
          <AnswerRoom key={member.target} member={member} lang={lang} />
        </div>
    </form>
  );
  return (
    <div className={s.step} data-lk-step="type" data-lk-retry-open={retry ? "" : undefined} style={style} data-lk-restored={restored ? "" : undefined} {...verdict.attrs}>
      <CardAudioButton member={member} step="type" targetFirst={false} answered={revealed} lang={lang} text={showTyped && value.trim() ? value : shownCorrect} className={s.audio} restored={restored} />
      {flag}
      {/* The flashcard frame, as See it and Recall it have: the English cue
          is the prompt in the top half, the field the answer in the bottom. */}
      <FlashFrame
        revealed={revealed}
        prompt={
          <>
            {cueLines ? (
              <CardLines lines={cueLines} marks={englishLineMarks(member, cueLines, lang)} lang={lang} as="h2" className={lk.cue} labels={false} lineClassName={cueLines.length >= 3 ? "lk-lines-long" : ""} fit data-lk-prompt="" id={prompt ? `${promptId}-cue` : undefined} />
            ) : (
            <FitFace as="h2" className={lk.cue} fitKey={markedText(cue, cueMarks)} data-lk-prompt="" id={prompt ? `${promptId}-cue` : undefined}>
              <SenseText text={cue} marks={cueMarks} />
            </FitFace>
            )}
            {prompt && <FragmentLine prompt={prompt} lang={lang} id={`${promptId}-line`} className={s.label} />}
          </>
        }
        meta={<MetaLine parts={[copy.instruction]} member={member} revealed={revealed} />}
        answer={field}
        more={
          <div className={s.typeMore}>
            <div data-lk-type-above="">
            <p className={cx(s.answerLine, showCompare && s.answerLineCompare)} data-lk-answer-line="">
              {showCompare && (
                <span className={s.compare} data-lk-compare="">
                  <span className={s.compareRow}>
                    <span className={s.compareLabel}>You typed</span>
                    <span lang={lang} className={s.compareValue}>{typedShown ? marked(typedShown, diff?.typed) : "No answer"}</span>
                  </span>
                  <span className={s.compareRow}>
                    <span className={s.compareLabel}>Correct</span>
                    <span lang={lang} className={s.compareValue}>{!full && !spellingText && prefix}{marked(expected, diff?.expected)}{expectedShown.slice(expected.length)}</span>
                  </span>
                </span>
              )}
            </p>
            {/* In the room a miss's lines will take, so a hint makes the card no higher. */}
            {hintUsed && !revealed && (
              <p id={`${formId}-hint`} className={s.hintNote} data-lk-hint-note="">
                {hintsLeft > 0 ? "One hint used. Another hint gives one more letter." : "Two hints used. Show answer counts as a miss."}
              </p>
            )}
            {note && (
              <p className={s.hintNote} data-lk-spelling-note={spelling} data-lk-polite-note={!respelled ? "" : undefined}>
                {note.text}{note.form !== undefined && <>{" "}<span lang={lang}>{note.form}</span></>}
              </p>
            )}
            </div>
            <div className={s.typeUnder} data-lk-type-under="">
            {outcome === "wrong" && checkRetry && (retry ? (
              <form data-lk-retry-form="" data-lk-pause-guard="" className={s.retryForm} onSubmit={event => {
                event.preventDefault();
                if (!retry.value.trim()) return;
                const correct = checkRetry(retry.value);
                const clear = correct && (typeof clearRetryOnCorrect === "function"
                  ? clearRetryOnCorrect(retry.value) : clearRetryOnCorrect);
                setRetry({ value: clear ? "" : retry.value, verdict: correct ? "correct" : "wrong" });
                announce(correct ? "Correct" : "Not quite.");
              }}>
                <input autoFocus aria-label={copy.retryLabel}
                  aria-describedby={prompt ? `${promptId}-cue ${promptId}-line` : undefined}
                  type="text" lang={lang} inputMode="text"
                  autoCapitalize="none" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={4096}
                  className={s.retryField} value={retry.value}
                  onChange={event => setRetry({ value: event.target.value, verdict: null })} />
                <button type="submit" className={s.quiet} disabled={!retry.value.trim()}>Check</button>
                {retry.verdict && <span className={s.retryVerdict}><Mark kind={retry.verdict} />{retry.verdict === "correct" ? "Correct" : "Not quite."}</span>}
                <p className={s.hintLine}>Practice only. Your first answer stays as it was.</p>
              </form>
            ) : (
              <button type="button" className={s.quiet} data-lk-retry=""
                onClick={() => {
                  setRetry({ value: "", verdict: null });
                  announce(copy.retryLabel);
                }}>Try once more</button>
            ))}
              <div className={cx(s.typeHint, revealed && s.concealed)} aria-hidden={revealed || undefined} inert={revealed || undefined}>
                {!hintUsed ? (
                  <button type="button" onClick={() => { if (!result) onHint(); }} disabled={pending} className={s.quiet}>Hint</button>
                ) : !revealed && (hintsLeft > 0 ? (
                  <button type="button" className={s.quiet} aria-describedby={`${formId}-hint`}
                    onClick={() => { if (!result) onHint(); }} data-lk-hint-more="">Hint</button>
                ) : (
                  <>
                    {confirmHint ? (
                      <div role="group" aria-labelledby={`${formId}-hint`} className={s.hintConfirm} data-lk-hint-confirm=""
                        onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } }}>
                        <button type="button" ref={cancelRef} className={s.quiet} onClick={cancel}>Cancel</button>
                        <button type="button" className={s.quietStrong} onClick={proceed}>Show answer and count as a miss</button>
                      </div>
                    ) : (
                      <button type="button" className={s.quiet} aria-describedby={`${formId}-hint`} data-lk-hint-reveal=""
                        onClick={() => { openedAt.current = Date.now(); setConfirmHint(true); }}>Show answer</button>
                    )}
                  </>
                ))}
              </div>
              <Frames member={member} lang={lang} revealed={revealed} />
            </div>
          </div>
        }
      />
      {/* Check, then Continue, in the pinned slot every step has, riding above
          the keyboard while it is open (useKeyboardInset); "I already know this
          word" waits under it, and stays out of the keyboard's way. */}
      <LearnActions
        learn={learn}
        primary={
          pending ? null : revealed ? (
            verdict.showContinue && (
              <RaisedAction ref={verdict.continueRef} type="button" className={`${s.primary} ${s.verdictAction}`} onClick={verdict.resolve} data-lk-held={verdict.held ? "" : undefined} tone={outcome === "wrong" ? "wrong" : "primary"}>
                Continue
              </RaisedAction>
            )
          ) : (
            <RaisedAction type="submit" form={formId} disabled={!value.trim()} className={`${s.primary} ${s.verdictAction}`}>
              Check
            </RaisedAction>
          )
        }
        known={keyboard || (revealed && !learn) ? null : known}
        room={!keyboard}
        controls={controls}
        // The verdict and Continue as choosing draws them: one look and one place, however the answer was given.
        feedback={{
          status: <CheckRow outcome={outcome} affirmationIndex={affirmationIndex} restored={restored} presentation reduced={reduced} />,
          outcome,
          restored,
        }}
      />
    </div>
  );
}
