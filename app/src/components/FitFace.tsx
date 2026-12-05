"use client";

import { useRef, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { useCardFit } from "@/hooks/useCardFit";

/**
 * A card face that is plain text (the English cue, the meaning, the example sentence), fitted to two lines at most
 * (CARD-FIT-2LINE): the same rule and hook as the hero word, with its words measured as they are drawn. It draws the
 * one element it is given and nothing else, so the markup is as it was. `columnRef` is the element whose width is the
 * column when the face is not a block of its own (a flex item).
 */
export function FitFace({
  as: Tag,
  lang,
  className,
  fitKey,
  columnRef,
  children,
  ...rest
}: {
  as: "h2" | "p" | "span";
  lang?: string;
  className: string;
  /** The face's text: a new text fits afresh. */
  fitKey: string;
  columnRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, "className" | "children" | "lang"> &
  Record<`data-${string}`, string | undefined>) {
  const own = useRef<HTMLElement>(null);
  useCardFit(columnRef ?? own, own, fitKey);
  return (
    <Tag ref={own as never} lang={lang} className={className} {...rest}>
      {children}
    </Tag>
  );
}
