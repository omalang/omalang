"use client";

import { useRef, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { useCardFit } from "@/hooks/useCardFit";

/**
 * Fit plain card text to at most two lines using the hero word's measurement rules. It draws the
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
