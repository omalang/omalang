"use client";

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import { UkrainianTextRuns } from "./UkrainianTextRuns";
import { Fragment, useRef, type ReactNode } from "react";
import type { Lesson, LessonMember } from "@/lib/content";
import type { CardExample } from "@/lib/cardExample";
import { canonicalForms, cardFormGroups, cardLines, senseLines, teachingCue, shownQuestion } from "@/lib/content";
import { CardForms, CardLines } from "@/components/CardLines";
import { FitFace } from "@/components/FitFace";
import { useCardFit } from "@/hooks/useCardFit";
import { displayGloss, plainYou } from "@/lib/displayGloss";
import { englishLineMarks, englishMarks, markedText, type EnglishMarks } from "@/lib/englishMarkers";
import { MarkedSense } from "@/components/MarkedEnglish";
import { cardGloss } from "@/lib/learnerGloss";
import { recallPromptLines } from "@/lib/recallPrompt";
import { cardTargetParts } from "@/lib/gender";
import { isJoinedArticle } from "@/lib/joinedArticle";
import { PRODUCT } from "@/lib/product";
import { hasUsageNote, registerLabel, registerVisible, UsageNoteSlot, validUsageFrames } from "@/components/WordUsageNotes";
import shellStyles from "./LakelandLesson.module.css";
import { combineLessonStyles } from "./LakelandLessonCardStyles";

const styles = combineLessonStyles(shellStyles);

/**
 * The Lakeland learn card: See it and Recall it in the next build (Phone
 * Lesson v3, frames 3c and 3d; tokens-v4 §2–§4). FlipStep in GauntletCard
 * keeps the state, the keys, the flag and the actions; this draws a
 * flashcard. The space between
 * the step label and the pinned actions is two equal halves split by a quiet
 * hairline. The prompt (the word, or Recall it's English cue) sits centred in
 * the top half with the meta line under it; the answer sits centred in the
 * bottom half, its details (forms, "Used as", the example) following.
 *
 * Nothing moves on the reveal: the whole answer is laid out from the start
 * and only shown on the reveal, so every box already has its height. Where
 * the details outgrow their half the halves give way and the step scrolls in
 * its column; nothing is clipped.
 */

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

interface HeroUnits {
  /** "ett", "att": shown with the first word, smaller. */
  prefix: string | null;
  /** The target's words; the first carries the prefix. */
  words: string[];
  article: boolean;
}

/**
 * The word's text in units: the first word with its article or infinitive
 * marker, then each further word. Real spaces between
 * them, so "ett namn" reads as two words; none after an article with an
 * apostrophe ("l'arbre").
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
              data-joined={isJoinedArticle(units.prefix) ? "" : undefined}
            >
              {units.prefix}
            </span>
            {!isJoinedArticle(units.prefix) && " "}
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
  front = false,
}: {
  member: LessonMember;
  lang: string;
  shown: boolean;
  appear: boolean;
  text?: string;
  heading?: boolean;
  /** The larger display word of "See it". */
  display?: boolean;
  /** The learned word on the front of a choosing or article card (the front size). */
  front?: boolean;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLHeadingElement & HTMLParagraphElement>(null);
  const plain = text?.split(/\s+/).filter(Boolean);
  const parts = plain?.length ? null : cardTargetParts(member, lang);
  const source = plain?.length ? plain.join(" ") : parts!.value;
  const shownText = shownQuestion(source, { language: lang, id: member.nid, bare: member.target });
  const words = shownText.split(/\s+/).filter(Boolean);
  const units: HeroUnits = plain?.length
    ? { prefix: null, words: words.length > 0 ? words : [shownText], article: false }
    : { prefix: parts!.article ?? parts!.infinitiveMarker, words: words.length > 0 ? words : [shownText], article: parts!.article !== null };
  useCardFit(slot, word, `${units.prefix ?? ""}\u0000${units.words.join(" ")}`);
  const Tag = shown && heading ? "h2" : "p";
  return (
    <div ref={slot} className={styles.wordSlot} data-lk-word="" data-lk-word-display={display ? "" : undefined}>
      <Tag
        lang={lang}
        aria-hidden={shown ? undefined : true}
        ref={word}
        data-lk-word-front={front ? "" : undefined}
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
export function SenseText({ text, marks }: { text: string; marks?: EnglishMarks }) {
  const senses = text.split(" · ");
  const question = marks?.mark && !text.endsWith(marks.mark) ? marks.mark : null;
  if (senses.length < 2) return <>{<MarkedSense sense={text} marks={marks} first />}{question}</>;
  return (
    <>
      {senses.map((sense, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className={styles.senseUnit}>
            <MarkedSense lead={index > 0 ? "· " : ""} sense={sense} marks={marks} first={index === 0} />
            {index === senses.length - 1 && question}
          </span>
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
export function frameClickAdvances(target: { closest?: (selector: string) => unknown } | null): boolean {
  return !target?.closest?.("button, a, summary, input, [data-lk-no-advance]");
}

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
    <div className={cx(styles.anchor, className)} onClick={onClick && ((event) => { if (frameClickAdvances(event.target as Element)) onClick(); })} data-revealed={revealed} data-lk-frame="">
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
  example: CardExample | null;
  /** A tap on the card does what the button does, as on today's card. */
  onAdvance: () => void;
  /**
   * A review of a word already learned: the reveal adds the synonyms that
   * also count, as today's review card.
   */
  review?: boolean;
}

/** The "i" of "More about this word", in the line style of the loudspeaker and the flag. */
function InfoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 11v5.5M12 7.6v.1"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** "More about this word" opens downwards, out of sight: bring it up clear of the pinned buttons. */
export function showOpenedMore(more: HTMLDetailsElement) {
  if (!more.open) return;
  const bar = document.querySelector<HTMLElement>("[data-lk-learn-actions], [data-lk-review-actions]");
  more.style.scrollMarginBottom = `${bar?.offsetHeight ?? 0}px`;
  more.scrollIntoView({ block: "nearest" });
}

export function LakelandFlipCard({
  member,
  lang,
  forward,
  revealed,
  example,
  onAdvance,
  review = false,
}: LakelandFlipCardProps) {
  useDisplayOverridesRevision(); // an admin edit lands without leaving the card
  const meaningSlot = useRef<HTMLParagraphElement>(null);
  // The meaning line is the word's card gloss, which the session's recap reuses (learnerGloss).
  const lines = [cardGloss(member), ...senseLines(member).slice(1).map(displayGloss)];
  // A card with lines shows them all, none under "More about this word", and the word as a line
  // writes it only once revealed. No part of speech on the card.
  const lined = cardLines(member, lang);
  // The answer shows every meaning line, stacked, the first on top: a learner meets all of them
  // before being asked. A card with one line per part of speech brings its own.
  const stacked = lined ?? (lines.length > 1 ? lines.map((text) => ({ label: null, text })) : null);
  const cue = displayGloss(teachingCue(member));
  const meaningMarks = englishMarks(member, 0, lines[0], lang);
  const cueMarks = englishMarks(member, 0, cue, lang);
  // Recall it stacks the meaning lines, labelled or not.
  const meanings = recallPromptLines(member);
  const cueLines = lined ?? (meanings.length > 1 ? meanings.map((text) => ({ label: null, text })) : null);
  const register = registerLabel(member.rg);
  // A register strong enough to know before producing the word shows from the
  // start, in the meta line; the rest arrive with the meaning (WordUsageNotes).
  const earlyRegister = registerVisible(member.rg, false) ? register : null;
  const meaningRegister = register && !earlyRegister ? register : null;
  const note = hasUsageNote(member);
  const synonyms = review && PRODUCT.flags.synonyms ? member.syns : [];
  const forms = lined ? (cardFormGroups(member, lang) ?? []).flatMap((group) => group.forms) : canonicalForms(member);
  const frames = validUsageFrames(member.fr);
  const registerTitle = (label: string) => `Register: ${label.toLowerCase()} in this meaning`;
  const meaningBody = (
    <div
      className={revealed ? styles.arrive : styles.concealed}
      aria-hidden={revealed ? undefined : true}
      data-lk-meaning-body=""
      inert={!revealed}
    >
      {stacked ? (
        <div className={styles.meaningLine}>
          <CardLines lines={stacked} marks={englishLineMarks(member, stacked, lang)} lang={lang} labels={false} showForms={revealed ? true : "unseen"} formsBelow="answer" className={cx(styles.meaningText, "w-full")} lineClassName={stacked.length >= 3 ? "lk-lines-long" : ""} fit />
          {meaningRegister && (
            <span className={styles.register} title={registerTitle(meaningRegister)}>
              {meaningRegister}
            </span>
          )}
        </div>
      ) : (
      <p ref={meaningSlot} className={styles.meaningLine}>
        <FitFace as="span" columnRef={meaningSlot} className={styles.meaningText} fitKey={markedText(lines[0], meaningMarks)}>
          <SenseText text={lines[0]} marks={meaningMarks} />
        </FitFace>
        {meaningRegister && (
          <span className={styles.register} title={registerTitle(meaningRegister)}>
            {meaningRegister}
          </span>
        )}
      </p>
      )}
    </div>
  );

  return (
    <FlashFrame
      onClick={onAdvance}
      revealed={revealed}
      prompt={
        forward ? (
          <HeroWord member={member} lang={lang} shown appear={false} display />
        ) : cueLines ? (
          <CardLines lines={cueLines} marks={englishLineMarks(member, cueLines, lang)} lang={lang} labels={false} showForms={revealed} formsBelow as="h2" className={styles.cue} lineClassName={cueLines.length >= 3 ? "lk-lines-long" : ""} fit data-lk-cue="" />
        ) : (
          // Recall it's prompt: the English cue, at the word's scale. It stays
          // after the reveal, as a flashcard's front does.
          <FitFace as="h2" className={styles.cue} fitKey={markedText(cue, cueMarks)} data-lk-cue="">
            <SenseText text={cue} marks={cueMarks} />
          </FitFace>
        )
      }
      meta={
        <p className={styles.meta} data-lk-meta={note && !earlyRegister ? "late" : ""}>
          {earlyRegister && (
            <span className={styles.register} title={registerTitle(earlyRegister)}>
              {earlyRegister}
            </span>
          )}
          {note && <UsageNoteSlot member={member} revealed={revealed} />}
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
          inert={!revealed}
          data-lk-details=""
        >
          {example && (
            <div data-lk-example="" className={styles.exampleBlock}>
              <FitFace as="p" lang={lang} className={styles.example} fitKey={example.text}>
                {emphasize(example.text, [cardTargetParts(member, lang).value, ...forms.map(form => form.value)])}
              </FitFace>
              {example.en && <p lang="en" className={styles.exampleEn}>{plainYou(example.en)}</p>}
            </div>
          )}
          {(forms.length > 0 || synonyms.length > 0 || frames.length > 0) && (
            <details key={`${member.nid}:${forward}`} className={styles.moreDetails} data-lk-more="" onToggle={(event) => showOpenedMore(event.currentTarget)}>
              <summary className={styles.moreSummary} aria-label="More about this word" title="More about this word"><InfoIcon /></summary>
              {forms.length > 0 && (
                <CardForms member={member} lang={lang}>{(shown) => (
                <dl className={styles.forms}>
                  {shown.map((form, index) => (
                    <div key={`${form.label}:${form.value}:${index}`} className={styles.form}>
                      <dt className={styles.formLabel}>{form.label}</dt>
                      <dd lang={lang} className={styles.formValue}>
                        <span className="target-text">{form.value}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
                )}</CardForms>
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
                      <p lang={lang === "uk" || lang === "ru" ? undefined : lang} className={styles.frameText}>
                        <UkrainianTextRuns text={frame.text} language={lang} />
                      </p>
                      {index !== example?.frameIndex && frame.example && (
                        <p lang={lang} className={styles.frameExample}>
                          {frame.example}
                        </p>
                      )}
                      {index !== example?.frameIndex && frame.example && frame.en && (
                        <p lang="en" className={styles.frameEn}>
                          {frame.en}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </details>
          )}
        </div>
      }
    />
  );
}
