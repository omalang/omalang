"use client";

/**
 * The lines of a card with several parts of speech (one card per word): one row per line, the main
 * meaning on top, each with its part of speech as a small label.
 *
 * `showForms` is off by default. The word as a line writes it ("die See") is an answer: before the
 * reveal no form of the word may be on the screen, so only a revealed card and a list turn it on.
 * "Show part of speech" off hides the labels; the lines stay. A card in learning or reviewing never
 * draws them (`labels` false): lists, the look-up and the headings of the forms do.
 * Nor does "New word" in a grammar bite (look-up only).
 */

import { Fragment, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { useCardFitLines } from "@/hooks/useCardFit";
import { watchCardFit } from "@/lib/cardFitDom";
import { canonicalForms, cardFormGroups, type CanonicalForm, type CardLine, type LessonMember } from "@/lib/content";
import { markedText, type EnglishMarks } from "@/lib/englishMarkers";
import { getStoredShowPos } from "@/lib/settings";
import { MarkedSense } from "@/components/MarkedEnglish";

/** Each expression moves to the next line whole, its separator with it. */
function LineText({ text, marks }: { text: string; marks?: EnglishMarks }) {
  const senses = text.split(" · ");
  const question = marks?.mark && !text.endsWith(marks.mark) ? marks.mark : null;
  if (senses.length < 2) return <>{<MarkedSense sense={text} marks={marks} first />}{question}</>;
  return (
    <>
      {senses.map((sense, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className="inline-block max-w-full">
            <MarkedSense lead={index > 0 ? "· " : ""} sense={sense} marks={marks} first={index === 0} />
            {index === senses.length - 1 && question}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** Lines that shrank to fit take the word under them along: it is never above 0.8 of a line's size. Runs after each fit. */
function useFormSize(block: RefObject<HTMLElement | null>, key: string, on: boolean) {
  useLayoutEffect(() => {
    const node = block.current;
    const line = on && node?.querySelector("[data-card-line-text]");
    if (!node || !line) return;
    const set = () => node.style.setProperty("--card-line-form-max", `${0.8 * parseFloat(getComputedStyle(line).fontSize)}px`);
    set();
    return watchCardFit(node, { resize: set, change: set });
  }, [block, key, on]);
}

export function CardLines({
  lines,
  lang,
  showForms = false,
  formsBelow = false,
  formClassName = "text-[min(0.56em,var(--card-line-form-max,1em))]",
  labels = true,
  as: As = "div",
  className,
  lineClassName = "",
  subLineClassName = lineClassName,
  fit = false,
  marks,
  ...rest
}: {
  lines: readonly CardLine[];
  marks?: readonly (EnglishMarks | undefined)[];
  lang?: string;
  /**
   * The word as each line writes it. Only after the reveal, and in lists. "unseen": the same text, laid out before the
   * reveal inside an answer that is itself hidden from sight and from readers, so the reveal moves nothing.
   */
  showForms?: boolean | "unseen";
  /** The word under its line, on a line kept (empty) from the start: a question that gains it on the reveal does not move. "answer": the word comes with its line, so no room is kept on top. */
  formsBelow?: boolean | "answer";
  /** The size of the word under its line. */
  formClassName?: string;
  /** The part of speech of each line. Off on every card in learning and reviewing. */
  labels?: boolean;
  as?: "h2" | "div";
  className?: string;
  /** Line 1's class, and the other lines' (default: the same). */
  lineClassName?: string;
  subLineClassName?: string;
  /** Fit the lines to the column, all at one size (the learn card's faces). */
  fit?: boolean;
} & Omit<HTMLAttributes<HTMLElement>, "className" | "children" | "lang"> &
  Record<`data-${string}`, string | undefined>) {
  const block = useRef<HTMLElement>(null);
  const showLabels = labels && getStoredShowPos();
  const fitKey = lines.map((line, index) => `${markedText(line.text, marks?.[index])}\u0000${showForms && !formsBelow ? line.form ?? "" : ""}`).join("\u0001");
  useCardFitLines(block, "[data-card-line-text]", fitKey, fit);
  useFormSize(block, fitKey, fit && formsBelow && lines.some((line) => line.form));
  return (
    <As ref={block as never} className={className} data-card-lines="" {...rest}>
      {/* Half the last line's kept room again on top, so the question stands near the middle both without and with the word. */}
      {formsBelow === true && lines.at(-1)?.form && <span aria-hidden="true" className={`block h-[0.5lh] ${formClassName}`} data-card-line-form-lead="" />}
      {lines.map((line, index) => {
        const label = showLabels ? line.label : null;
        const form = showForms ? line.form : undefined;
        const word = form && (
          <span lang={lang} data-card-line-form={showForms === "unseen" ? undefined : ""} className="target-text inline-block max-w-full font-extrabold">{form}</span>
        );
        const body = (
          <>
            {label && (
              <>
                <span data-card-line-label="" className="text-[0.8125rem] font-semibold tracking-normal">{label}</span>{" "}
              </>
            )}
            <LineText text={line.text} marks={marks?.[index]} />
            {form && !formsBelow && <>{" "}{word}</>}
          </>
        );
        const rowClass = index === 0 ? lineClassName : subLineClassName;
        // In a box of its own beside its word: the fit takes what stands next to a face for something it must not touch.
        const row = (
          <span className={`block ${fit ? "data-[fit=break]:[overflow-wrap:anywhere] " : ""}${rowClass}`} data-card-line-text={fit ? "" : undefined}>
            {body}
          </span>
        );
        return (
          <Fragment key={index}>
            {index > 0 && " "}
            {/* After a line with its word under it, a space: the word belongs to the line above it, not to the next. */}
            <span data-card-line="" className={formsBelow && index > 0 && lines[index - 1].form ? "block pt-[0.3em]" : "block"}>
              {formsBelow && line.form ? <span className="block">{row}</span> : row}
              {formsBelow && line.form && <span className={`block ${formClassName}`} data-card-line-form-room="">{word || <span className="target-text inline-block font-extrabold">{"\u00a0"}</span>}</span>}
            </span>
          </Fragment>
        );
      })}
    </As>
  );
}

/**
 * The form chips of a card, drawn by `children`: for a card with lines one group per line that has
 * forms, under its label (or, for two lines with one label, under the word as the line writes it).
 * One group alone has no heading: there is nothing to tell apart. `centered` is the headings'
 * alignment, the same as that of the forms. For every other card its one list, as it was.
 */
export function CardForms({
  member,
  lang,
  centered = true,
  children,
}: {
  member: LessonMember;
  lang?: string;
  centered?: boolean;
  children: (forms: CanonicalForm[]) => ReactNode;
}) {
  const groups = cardFormGroups(member, lang);
  if (!groups) return <>{children(canonicalForms(member))}</>;
  const showLabels = getStoredShowPos();
  return (
    <>
      {groups.map((group, index) => (
        <div key={index} data-card-form-group="">
          {groups.length > 1 && group.heading && (group.isWord || showLabels) && (
            <p lang={group.isWord ? lang : undefined} className={`mb-1 text-xs font-bold${centered ? " text-center" : ""}${group.isWord ? " target-text" : ""}`}>{group.heading}</p>
          )}
          {children(group.forms)}
        </div>
      ))}
    </>
  );
}
