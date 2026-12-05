"use client";

import { Fragment } from "react";
import {
  PROGRESS_LABEL_ORDER,
  PROGRESS_LABEL_TEXT,
  PROGRESS_STATE_EXPLANATIONS,
  type ProgressLabel,
} from "@/lib/progressPresentation";

export function ProgressCaption({
  state,
  className,
}: {
  state: ProgressLabel;
  className?: string;
}) {
  return (
    <span data-progress-explain={state} className={className}>{PROGRESS_STATE_EXPLANATIONS[state]}</span>
  );
}

export function ProgressDetails({ className }: { className?: string }) {
  return (
    <details data-progress-explain="all" className={className}>
      <summary>What these mean</summary>
      <dl>
        {PROGRESS_LABEL_ORDER.map((label) => (
          <Fragment key={label}>
            <dt>{PROGRESS_LABEL_TEXT[label]}</dt>
            <dd>{PROGRESS_STATE_EXPLANATIONS[label]}</dd>
          </Fragment>
        ))}
      </dl>
    </details>
  );
}
