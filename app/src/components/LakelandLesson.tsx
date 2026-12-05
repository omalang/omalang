"use client";

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import { Fragment, useRef, type ReactNode } from "react";
import type { Lesson, LessonMember } from "@/lib/content";
import { canonicalForms, senseLines, teachingCue } from "@/lib/content";
import { FitFace } from "@/components/FitFace";
import { useCardFit } from "@/hooks/useCardFit";
import { displayGloss } from "@/lib/displayGloss";
import { cardGloss } from "@/lib/learnerGloss";
import { cardTargetParts } from "@/lib/gender";
import { getStoredShowPos } from "@/lib/settings";
import { PRODUCT } from "@/lib/product";
import { posLabel } from "@/components/PosChip";
import { registerLabel, registerVisible, validUsageFrames } from "@/components/WordUsageNotes";
import shellStyles from "./LakelandLesson.module.css";
import { combineLessonStyles } from "./LakelandLessonCardStyles";

const styles = combineLessonStyles(shellStyles);

/** Render the Lakeland flashcard. The flip step supplies its state, shortcuts and actions. */

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

interface HeroUnits {
  /** "ett", "att": shown with the first word, smaller. */
  prefix: string | null;
  /** The target's words; the first carries the prefix. */
  words: string[];
  article: boolean;
}

function heroUnits(member: LessonMember, lang: string): HeroUnits {
  const parts = cardTargetParts(member, lang);
  const words = parts.value.split(/\s+/).filter(Boolean);
  return {
    prefix: parts.article ?? parts.infinitiveMarker,
    words: words.length > 0 ? words : [parts.value],
    article: parts.article !== null,
  };
}

/**
 * The word's text in units: the first word with its article or infinitive
 * marker, then each further word. Real spaces between
 * them, so "ett namn" reads as two words.
 */
function HeroWordText({ units }: { units: HeroUnits }) {
  const [first, ...rest] = units.words;
  return (
    <>
      <span className={styles.unit} data-hero-unit="">
        {units.prefix && (
          <>
            <span
              className={styles.prefix}
              data-card-article={units.article ? "true" : undefined}
              data-card-infinitive-marker={units.article ? undefined : "true"}
            >
              {units.prefix}
            </span>{" "}
          </>
        )}
        <span className="target-text">{first}</span>
      </span>
      {rest.map((word, index) => (
        <Fragment key={index}>
          {" "}
          <span className={cx("target-text", styles.unit)} data-hero-unit="">
            {word}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/**
 * The hero word wraps at its mode's breakpoint size. It can be the heading
 * or the answer, which already takes up space while it waits for the Recall
 * it reveal. `text` sets plain words instead of the member's
 * target (the article question asks about the bare noun); `heading` false
 * keeps it a paragraph where another heading is the prompt.
 */
export function HeroWord({
  member,
  lang,
  shown,
  appear,
  text,
  heading = true,
  display = false,
}: {
  member: LessonMember;
  lang: string;
  shown: boolean;
  appear: boolean;
  text?: string;
  heading?: boolean;
  /** The larger display word of "See it". */
  display?: boolean;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLHeadingElement & HTMLParagraphElement>(null);
  const plain = text?.split(/\s+/).filter(Boolean);
  const units = plain?.length ? { prefix: null, words: plain, article: false } : heroUnits(member, lang);
  useCardFit(slot, word, `${units.prefix ?? ""}\u0000${units.words.join(" ")}`);
  const Tag = shown && heading ? "h2" : "p";
  return (
    <div ref={slot} className={styles.wordSlot} data-lk-word="" data-lk-word-display={display ? "" : undefined}>
      <Tag
        lang={lang}
        aria-hidden={shown ? undefined : true}
        ref={word}
        data-lk-word-size={display ? "display" : "card"}
        className={cx(styles.word, !shown && styles.concealed, appear && styles.appear)}
      >
        <HeroWordText units={units} />
      </Tag>
    </div>
  );
}

/** Bold the word where the example uses it (the target or one of its forms). */
function emphasize(sentence: string, terms: readonly string[]): ReactNode[] {
  const lower = sentence.toLowerCase();
  const letter = /[\p{L}\p{M}]/u;
  const wanted = [...new Set(terms.map((term) => term.trim().toLowerCase()).filter((term) => term.length > 1))]
    .sort((a, b) => b.length - a.length);
  if (lower.length !== sentence.length || wanted.length === 0) return [sentence];
  const ranges: [number, number][] = [];
  for (const term of wanted) {
    for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + 1)) {
      const end = at + term.length;
      const bounded = (at === 0 || !letter.test(lower[at - 1])) && (end === lower.length || !letter.test(lower[end]));
      if (bounded && !ranges.some(([from, to]) => at < to && end > from)) ranges.push([at, end]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const out: ReactNode[] = [];
  let last = 0;
  for (const [from, to] of ranges) {
    if (from > last) out.push(sentence.slice(last, from));
    out.push(<b key={from}>{sentence.slice(from, to)}</b>);
    last = to;
  }
  if (last < sentence.length) out.push(sentence.slice(last));
  return out;
}

/**
 * A meaning that names several senses ("to work · to function"), each sense
 * kept whole: a sense that fits moves to the next line as a unit, and the
 * separator goes with the sense that follows it, so a line never ends on " · ".
 * A sense wider than the column still wraps inside itself.
 */
export function SenseText({ text }: { text: string }) {
  const senses = text.split(" · ");
  if (senses.length < 2) return <>{text}</>;
  return (
    <>
      {senses.map((sense, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className={styles.senseUnit}>{index > 0 ? `· ${sense}` : sense}</span>
        </Fragment>
      ))}
    </>
  );
}

/**
 * The flashcard frame: the prompt half, the hairline, the answer half. Each
 * learn card with a prompt and an answer draws it (See it, Recall it, Type
 * it, the review flip), so the halves, the rule and the centring are one
 * thing. `answer` is the main line, centred in its half; `more` follows it,
 * still centred, and is laid out (unseen) before the reveal.
 */
export function FlashFrame({
  prompt,
  meta,
  answer,
  more,
  onClick,
  revealed,
  className,
}: {
  prompt: ReactNode;
  meta?: ReactNode;
  answer: ReactNode;
  more?: ReactNode;
  onClick?: () => void;
  revealed: boolean;
  className?: string;
}) {
  return (
    <div className={cx(styles.anchor, className)} onClick={onClick} data-revealed={revealed} data-lk-frame="">
      <div className={cx(styles.half, styles.promptHalf)} data-lk-half="prompt">
        {prompt}
        {meta}
      </div>
      <div className={styles.rule} aria-hidden="true" data-lk-rule="" />
      <div className={cx(styles.half, styles.answerHalf)} data-lk-half="answer">
        <div className={styles.answerMain} data-lk-meaning="">
          {answer}
        </div>
        <div className={styles.answerMore} data-lk-rest="">
          {more}
        </div>
      </div>
    </div>
  );
}

export interface LakelandFlipCardProps {
  member: LessonMember;
  lesson: Lesson;
  lang: string;
  /** See it (the word first) or Recall it (the meaning first). */
  forward: boolean;
  revealed: boolean;
  exampleSentence: string | null;
  /** A tap on the card does what the button does, as on today's card. */
  onAdvance: () => void;
  /**
   * A review of a word already learned: the reveal adds the synonyms that
   * also count, as today's review card.
   */
  review?: boolean;
}

export function LakelandFlipCard({
  member,
  lang,
  forward,
  revealed,
  exampleSentence,
  onAdvance,
  review = false,
}: LakelandFlipCardProps) {
  useDisplayOverridesRevision(); // an admin edit lands without leaving the card
  const meaningSlot = useRef<HTMLParagraphElement>(null);
  // The meaning line is the word's card gloss, which the session's recap reuses (learnerGloss).
  const lines = [cardGloss(member), ...senseLines(member).slice(1).map(displayGloss)];
  const cue = displayGloss(teachingCue(member));
  const register = registerLabel(member.rg);
  // A register strong enough to know before producing the word shows from the
  // start, in the meta line; the rest arrive with the meaning (WordUsageNotes).
  const earlyRegister = registerVisible(member.rg, false) ? register : null;
  const meaningRegister = register && !earlyRegister ? register : null;
  const pos = getStoredShowPos() ? posLabel(member.npos) : null;
  const meta = pos;
  const synonyms = review && PRODUCT.flags.synonyms ? member.syns : [];
  const forms = canonicalForms(member);
  const frames = validUsageFrames(member.fr);
  const registerTitle = (label: string) => `Register: ${label.toLowerCase()} in this meaning`;
  const meaningBody = (
    <div
      className={revealed ? styles.arrive : styles.concealed}
      aria-hidden={revealed ? undefined : true}
      data-lk-meaning-body=""
    >
      <p ref={meaningSlot} className={styles.meaningLine}>
        <FitFace as="span" columnRef={meaningSlot} className={styles.meaningText} fitKey={lines[0]}>
          <SenseText text={lines[0]} />
        </FitFace>
        {meaningRegister && (
          <span className={styles.register} title={registerTitle(meaningRegister)}>
            {meaningRegister}
          </span>
        )}
      </p>
      {lines.slice(1).map((line, index) => (
        <p key={index} className={styles.sense}>
          {line}
        </p>
      ))}
    </div>
  );

  return (
    <FlashFrame
      onClick={onAdvance}
      revealed={revealed}
      prompt={
        forward ? (
          <HeroWord member={member} lang={lang} shown appear={false} display />
        ) : (
          // Recall it's prompt: the English cue, at the word's scale. It stays
          // after the reveal, as a flashcard's front does.
          <FitFace as="h2" className={styles.cue} fitKey={cue} data-lk-cue="">
            <SenseText text={cue} />
          </FitFace>
        )
      }
      meta={
        <p className={styles.meta} data-lk-meta="">
          <span>{meta}</span>
          {earlyRegister && (
            <span className={styles.register} title={registerTitle(earlyRegister)}>
              {earlyRegister}
            </span>
          )}
        </p>
      }
      answer={
        forward ? (
          meaningBody
        ) : (
          <HeroWord member={member} lang={lang} shown={revealed} appear={revealed} heading={false} />
        )
      }
      more={
        <div
          className={revealed ? styles.arrive : styles.concealed}
          aria-hidden={revealed ? undefined : true}
          data-lk-details=""
        >
          {forms.length > 0 && (
            <dl className={styles.forms}>
              {forms.map((form, index) => (
                <div key={`${form.label}:${form.value}:${index}`} className={styles.form}>
                  <dt className={styles.formLabel}>{form.label}</dt>
                  <dd lang={lang} className={styles.formValue}>
                    <span className="target-text">{form.value}</span>
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {synonyms.length > 0 && (
            <div className={styles.usedAs} data-lk-synonyms="">
              <p className={styles.usedAsLabel}>Also counts</p>
              <p lang={lang} className={styles.frameText}>
                {synonyms.join(", ")}
              </p>
            </div>
          )}
          {frames.length > 0 && (
            <div className={styles.usedAs} data-usage-frame="">
              <p className={styles.usedAsLabel}>Used as</p>
              {frames.map((frame, index) => (
                <div key={index} className={styles.frame}>
                  <p lang={lang} className={styles.frameText}>
                    {frame.text}
                  </p>
                  {frame.example && (
                    <p lang={lang} className={styles.frameExample}>
                      {frame.example}
                    </p>
                  )}
                  {frame.example && frame.en && (
                    <p lang="en" className={styles.frameEn}>
                      {frame.en}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          {exampleSentence && (
            <FitFace as="p" lang={lang} className={styles.example} fitKey={exampleSentence} data-lk-example="">
              {emphasize(exampleSentence, [cardTargetParts(member, lang).value, ...forms.map((form) => form.value)])}
            </FitFace>
          )}
        </div>
      }
    />
  );
}
