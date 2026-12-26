"use client";

import { Fragment } from "react";
import type { LessonMember } from "@/lib/content";
import { displayGloss } from "@/lib/displayGloss";
import { englishMarks, startsWithTo, type EnglishMarks } from "@/lib/englishMarkers";
import styles from "./MarkedEnglish.module.css";

/** The small grey mark class of the card side's article and "to". */
export const SMALL_GREY = styles.small;

/** One sense. `lead` is what stands before it in the same box ("· "); `first`: the line's first sense, which carries the article; `plain`: draw the mark like the word itself. */
export function MarkedSense({ sense, lead = "", marks, first = false, articleAriaHidden = false, plain = false }: { sense: string; lead?: string; marks?: EnglishMarks; first?: boolean; articleAriaHidden?: boolean; plain?: boolean }) {
  const markClass = plain ? undefined : SMALL_GREY;
  if (first && marks?.article) {
    return (
      <>
        {lead}
        <span className={markClass} data-english-article="" aria-hidden={articleAriaHidden ? "true" : undefined}>{`${marks.article} `}</span>
        {sense}
      </>
    );
  }
  if (!marks?.article && marks?.to && startsWithTo(sense)) {
    return (
      <>
        {lead}
        <span className={markClass} data-english-to="">to </span>
        {sense.slice(3)}
      </>
    );
  }
  return <>{`${lead}${sense}`}</>;
}

/** A whole line in one run of text. */
export function MarkedText({ text, marks, articleAriaHidden = false, plain = false }: { text: string; marks?: EnglishMarks; articleAriaHidden?: boolean; plain?: boolean }) {
  if (!marks) return <>{text}</>;
  const parts = text.split(/(;\n|; |, | \/ |[ \u00a0]· )/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1
          ? <Fragment key={i}>{part}</Fragment>
          : <MarkedSense key={i} sense={part} first={i === 0} marks={marks} articleAriaHidden={articleAriaHidden} plain={plain} />,
      )}
      {marks.mark && !text.endsWith(marks.mark) ? marks.mark : null}
    </>
  );
}

/** The search preview's raw text of a card without labelled lines. */
export function MarkedCard({ member, text, lang }: { member: LessonMember; text: string; lang?: string }) {
  const lines = text.split(";\n");
  return (
    <>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && ";\n"}
          <MarkedText text={line} marks={englishMarks(member, i, displayGloss(line), lang)} />
        </Fragment>
      ))}
    </>
  );
}
