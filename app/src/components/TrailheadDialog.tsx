import { useEffect, useRef, type ReactNode } from "react";
import { LANGUAGE_NAMES, PRODUCT_LANGUAGES, type LanguageCode } from "@/lib/content";
import { PRODUCT } from "@/lib/product";
import type { LearnerMode } from "@/lib/learningChoices";
import { LearningModeFork, MODE_COPY } from "./LearningModeControls";

const NATIVE: Partial<Record<LanguageCode, { name: string; hello: string }>> = {
  fi: { name: "suomi", hello: "Tervetuloa" },
  sv: { name: "svenska", hello: "Välkommen" },
};

/** Where the first lesson's download stands. */
export type TrailheadStatus = "preparing" | "slow" | "failed" | "ready";

const STATUS_LINE: Record<TrailheadStatus, string> = {
  preparing: "",
  slow: "This is taking longer than usual.",
  failed: "Your first lesson could not be downloaded. Check your connection and try again.",
  ready: "",
};

export interface TrailheadProps {
  language: LanguageCode;
  /** The languages to offer; every product language when absent. */
  languages?: readonly LanguageCode[];
  onLanguage: (language: LanguageCode) => void;
  status: TrailheadStatus;
  /** How many words the start button begins with: the learner's own number. */
  learnCount: number;
  onStart: () => void;
  onRetry: () => void;
  onCustomise: () => void;
  /** the Guided or Self-directed choice; shown only when `onMode` is given. */
  mode?: LearnerMode;
  onMode?: (mode: LearnerMode) => void;
}

/** The dialog's classes: today's, or the next build's (the same names in its own sheet). */
export type TrailheadClasses = Record<
  "dialog" | "body" | "brand" | "copy" | "greeting" | "title" | "lead" | "languages" | "language" | "actions" | "status" | "start" | "quiet",
  string
>;

/** The welcome dialog itself, in either look: its art, its wordmark's mark and its classes. */
export function TrailheadDialog({
  language,
  languages,
  onLanguage,
  status,
  learnCount,
  onStart,
  onRetry,
  onCustomise,
  mode = "guided",
  onMode,
  classes: c,
  art,
  mark,
  lakeland = false,
}: TrailheadProps & { classes: TrailheadClasses; art: ReactNode; mark: ReactNode; lakeland?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  const native = NATIVE[language];
  const line = STATUS_LINE[status];
  return (
    <dialog
      ref={ref}
      className={c.dialog}
      aria-modal="true"
      aria-labelledby="trailhead-title"
      data-lk-welcome={lakeland ? "" : undefined}
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)"))
          .filter((element) => element.getClientRects().length > 0);
        const first = controls[0], last = controls[controls.length - 1];
        if (!first || !last) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement as HTMLElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      {art}
      <div className={c.body}>
        <p className={c.brand}>
          {mark}
          {PRODUCT.displayName}
        </p>
        <div className={c.copy}>
          <p className={c.greeting} lang={language}>{native?.hello ?? "Welcome"}</p>
          <h1 id="trailhead-title" tabIndex={-1} className={c.title}>Start learning</h1>
          <p className={c.lead}>
            Sentences open as you learn words.
          </p>
        </div>
        {onMode && (
          <>
            <p className={c.lead}>{MODE_COPY.question}</p>
            <LearningModeFork mode={mode} onMode={onMode} groupClass={c.languages} optionClass={c.language} />
            <p className={c.lead}>{MODE_COPY.changeLater}</p>
          </>
        )}
        <div className={c.languages} role="group" aria-label="Language to learn">
          {(languages ?? PRODUCT_LANGUAGES).map((code) => (
            <button key={code} type="button" className={c.language} aria-pressed={code === language} onClick={() => onLanguage(code)}>
              <b>{LANGUAGE_NAMES[code]}</b>
              <small lang={code}>{NATIVE[code]?.name ?? code}</small>
            </button>
          ))}
        </div>
        <div className={c.actions}>
          {/* Out of flow, so it never moves the buttons; the visible line repeats it. */}
          <p className="sr-only" role="status" aria-live="polite">
            {line || (status === "ready" ? "Your first lesson is ready." : "")}
          </p>
          {line && <p className={c.status} aria-hidden="true">{line}</p>}
          {status === "failed" ? (
            <button type="button" className={c.start} onClick={onRetry}>
              Try again
            </button>
          ) : (
            <button type="button" className={c.start} disabled={status !== "ready"} onClick={onStart}>
              {status === "ready" ? `Start with ${learnCount === 5 ? "five" : learnCount} words` : "Preparing your first lesson…"}
            </button>
          )}
          {status === "slow" && (
            <button type="button" className={c.quiet} onClick={onRetry}>
              Retry
            </button>
          )}
          <button type="button" className={c.quiet} onClick={onCustomise}>
            Choose how you practise
          </button>
        </div>
      </div>
    </dialog>
  );
}
