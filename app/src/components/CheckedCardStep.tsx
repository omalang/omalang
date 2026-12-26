"use client";

import { useEffect, useRef, useState } from "react";
import { useStudyPace } from "@/hooks/useStudyPace";
import { useReadingPause } from "@/hooks/useReadingPause";
import { plainYou } from "@/lib/displayGloss";
import { grammarAnswerPauseMs } from "@/lib/studyPace";
import type { GuidedCheckedCard } from "@/lib/guidedPack";

const action = "min-h-[44px] rounded-xl border border-(--color-border) px-4 py-2 text-start font-semibold";

export function CheckedCardStep({ card, savedOption, saveFailed, onFeedback, onFinish }: {
  card: GuidedCheckedCard;
  savedOption?: number;
  saveFailed: boolean;
  onFeedback: (choice: number) => Promise<void>;
  onFinish: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<number | null>(savedOption ?? null);
  const submitted = useRef(false);
  const restoredSaved = useRef(savedOption !== undefined).current;
  const option = card.status === "ready" && selected !== null ? card.check.options[selected] : null;
  const keyed = option?.keyed === true;
  const pace = useStudyPace();
  const pause = useReadingPause({
    ms: grammarAnswerPauseMs(pace, "correct"),
    ready: card.status === "ready" && keyed && savedOption !== undefined && !saveFailed && !restoredSaved,
    onAdvance: () => { void onFinish(); },
    text: option?.feedback ?? "",
  });
  useEffect(() => {
    if (selected === null || !keyed || savedOption !== undefined || submitted.current) return;
    submitted.current = true;
    void onFeedback(selected);
  }, [keyed, selected, savedOption, onFeedback]);

  if (card.status !== "ready") {
    return (
      <>
        <div data-checked-card-held="" />
        <button type="button" className={action} onClick={() => void onFinish()}>Continue</button>
      </>
    );
  }
  const { instruction, workedExample, check } = card;
  return (
    <article {...pause.attrs} data-checked-card="" className="flex flex-col gap-5">
      <section id={instruction.id} tabIndex={-1} className="grid gap-2">
        <h2 className="text-xl font-bold">{instruction.canDo}</h2>
        <p>{instruction.explanation}</p>
        <p>{instruction.text}</p>
      </section>
      <figure className="grid gap-1 rounded-xl border border-(--color-border) p-4">
        <p className="font-semibold" lang="fi">{workedExample.front.text}</p>
        <p>{plainYou(workedExample.back)}</p>
        <figcaption className="text-sm text-(--color-text-dim)">{workedExample.note}</figcaption>
      </figure>
      <section aria-labelledby={check.id} className="grid gap-2">
        <h3 id={check.id} className="font-bold">{check.prompt}</h3>
        <p lang="fi">{check.context.front.text}</p>
        <p>{plainYou(check.context.back)}</p>
        <p lang="fi" className="font-semibold">{check.frame.text}</p>
        <div className="grid gap-2">
          {check.options.map((entry, index) => (
            <button type="button" key={entry.text} lang="fi" className={action} aria-pressed={selected === index}
              disabled={option !== null} onClick={() => setSelected(index)}>
              {entry.text}
            </button>
          ))}
        </div>
      </section>
      {option && (
        <section className="grid gap-2">
          <p role="status">{option.feedback}</p>
          <a href={check.link} className="inline-flex min-h-[44px] items-center underline">Back to the instruction</a>
          {option.keyed ? (
            <button ref={pause.continueRef} type="button" className={action} disabled={savedOption === undefined && !saveFailed}
              onClick={() => {
                if (savedOption === undefined && selected !== null) { void onFeedback(selected); return; }
                if (savedOption !== undefined) { pause.resolve(); return; }
                void onFinish();
              }}>
              {savedOption === undefined && saveFailed ? "Retry saving" : "Continue"}
            </button>
          ) : (
            <button type="button" className={action} onClick={() => setSelected(null)}>Try again</button>
          )}
        </section>
      )}
    </article>
  );
}
