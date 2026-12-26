"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { useLakelandSteps } from "./LakelandSessionViews";

/**
 * An action a caller gives `SessionStateView` from outside its chunk: the main
 * button (`primary`) or the quiet second one (`secondary`). Their look is the
 * dock's (LakelandSteps.module.css, `data-lk-dock`), so nothing of that sheet
 * joins the lesson's first load. Without the views it is the plain underlined
 * action the lesson page had.
 */
type Tone = "primary" | "secondary";

export function StateButton({ tone, ...rest }: ComponentProps<"button"> & { tone: Tone }) {
  const { views } = useLakelandSteps();
  return views
    ? <button type="button" {...rest} data-lk-dock={tone} />
    : <button type="button" {...rest} className="min-h-[44px] self-start font-extrabold underline" />;
}

export function StateLink({ tone, ...rest }: ComponentProps<typeof Link> & { tone: Tone }) {
  const { views } = useLakelandSteps();
  return views
    ? <Link {...rest} data-lk-dock={tone} />
    : <Link {...rest} className="inline-flex min-h-[44px] items-center self-start font-extrabold underline" />;
}
