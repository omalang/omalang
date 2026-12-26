import { useEffect, useRef, type ReactNode } from "react";
import { LANGUAGE_NAMES, PRODUCT_LANGUAGES, type LanguageCode } from "@/lib/content";
import { wordsCopy } from "@/lib/learnerTerms";
import { PRODUCT } from "@/lib/product";
import { accountsConfigured, storedSessionAccountId } from "@/lib/account";
import type { FirstPractice } from "@/lib/cardStyle";
import type { LearnerMode } from "@/lib/learningChoices";
import type { TrailheadStatus } from "@/lib/trailheadStatus";
import { endFirstStart } from "@/lib/bootWelcome";
import { LearningModeFork, MODE_COPY } from "./LearningModeControls";
import { TRAILHEAD_NATIVE as NATIVE, TRAILHEAD_WORDS as WORDS } from "./trailheadWords";

export type { TrailheadStatus };

const STATUS_LINE: Record<TrailheadStatus, string> = {
  preparing: "",
  slow: "This is taking longer than usual.",
  failed: "Your first lesson could not be downloaded. Check your connection and try again.",
  ready: "",
  settled: "No new words to start.",
};

export interface TrailheadProps {
  language: LanguageCode;
  /** The languages to offer; every product language when absent. */
  languages?: readonly LanguageCode[];
  onLanguage: (language: LanguageCode) => void;
  status: TrailheadStatus;
  /** How many words the start button begins with: the learner's own number. */
  learnCount: number;
  firstBatch?: number;
  onStart: () => void;
  onRetry: () => void;
  onHome?: () => void;
  onCustomise?: () => void;
  onSignIn?: () => void;
  /** Current save error, shown alongside any download or delay instructions. */
  notice?: string;
  /** The Guided or Self-directed choice; shown only when `onMode` is given. */
  mode?: LearnerMode;
  onMode?: (mode: LearnerMode) => void;
  /** The first screen's typing or multiple choice; shown only when `onPractice` is given. */
  practice?: FirstPractice;
  onPractice?: (practice: FirstPractice) => void;
}

/** The dialog's classes: today's, or the next build's (the same names in its own sheet). */
export type TrailheadClasses = Record<
  "dialog" | "body" | "brand" | "copy" | "greeting" | "title" | "lead" | "languages" | "language" | "actions" | "status" | "start" | "quiet",
  string
> & Partial<Record<"mode" | "modeSummary" | "note" | "practiceTitle" | "practice" | "practiceNote", string>>;

/** The welcome dialog itself, in either look: its art, its wordmark's mark and its classes. */
export function TrailheadDialog({
  language,
  languages,
  onLanguage,
  status,
  learnCount,
  firstBatch,
  onStart,
  onRetry,
  onHome,
  onCustomise,
  onSignIn,
  notice,
  mode = "guided",
  onMode,
  practice = "typing",
  onPractice,
  classes: c,
  art,
  mark,
  lakeland = false,
}: TrailheadProps & { classes: TrailheadClasses; art: ReactNode; mark: ReactNode; lakeland?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // The still welcome in the page has done its work (BootWelcome). First, since it hides what is under it.
    endFirstStart();
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  const native = NATIVE[language];
  const languageList = languages ?? PRODUCT_LANGUAGES;
  const many = languageList.length > 4;
  const line = notice && (status === "failed" || status === "slow")
    ? `${STATUS_LINE[status]} ${notice}`
    : notice ?? STATUS_LINE[status];
  return (
    <dialog
      ref={ref}
      className={c.dialog}
      aria-modal="true"
      aria-labelledby="trailhead-title"
      data-lk-welcome={lakeland ? "" : undefined}
      data-many={many ? "" : undefined}
      data-practice-scope={onPractice ? "" : undefined}
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), summary"))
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
          <p className={c.greeting} lang={language}>{native?.hello ?? WORDS.welcome}</p>
          <h1 id="trailhead-title" tabIndex={-1} className={c.title}>{WORDS.title}</h1>
        </div>
        <div className={c.languages} role="group" aria-label="Language to learn" data-many={many ? "" : undefined}>
          {languageList.map((code) => (
            <button key={code} type="button" className={c.language} aria-pressed={code === language} onClick={() => onLanguage(code)}>
              <b>{LANGUAGE_NAMES[code]}</b>
              <small lang={code}>{NATIVE[code]?.name ?? code}</small>
            </button>
          ))}
        </div>
        {onPractice && (
          <>
            <h2 id="trailhead-practice-title" className={c.practiceTitle ?? c.title} data-practice-title="">{WORDS.practice.title}</h2>
            <div className={c.practice ?? c.languages} role="group" aria-labelledby="trailhead-practice-title" data-practice="">
              {(["typing", "choice"] as const).map((option) => (
                <button key={option} type="button" className={c.language} aria-pressed={practice === option} onClick={() => onPractice(option)}>
                  <b>{WORDS.practice[option]}</b>
                  <small>{option === "typing" ? WORDS.practice.typingDetail : WORDS.practice.choiceDetail}</small>
                </button>
              ))}
            </div>
            <p className={c.practiceNote ?? c.lead} data-practice-note="">{WORDS.practice.note}</p>
          </>
        )}
        {onMode && (
          <>
            <details className={c.mode ?? ""} data-trailhead-mode="">
              <summary className={c.modeSummary ?? ""}>{`Study mode · ${mode === "guided" ? MODE_COPY.guidedRecommended : MODE_COPY.selfDirected}`}</summary>
              <LearningModeFork mode={mode} onMode={onMode} groupClass={c.languages} optionClass={c.language} />
              <p className={c.lead}>{MODE_COPY.changeLater}</p>
            </details>
            <p className={c.note ?? c.lead} data-trailhead-mode-line="">{mode === "guided" ? MODE_COPY.guidedDetail : MODE_COPY.selfDirectedDetail}</p>
          </>
        )}
        <div className={c.actions}>
          {/* Out of flow, so it never moves the buttons; the visible line repeats it. */}
          <p className="sr-only" role="status" aria-live="polite">
            {line || (status === "ready" ? `${LANGUAGE_NAMES[language]} is ready.` : "")}
          </p>
          {line && <p className={c.status} aria-hidden="true">{line}</p>}
          {status === "failed" ? (
            <button type="button" className={c.start} data-look-action={lakeland ? "main" : undefined} onClick={onRetry}>
              Try again
            </button>
          ) : (
            <button type="button" className={c.start} data-look-action={lakeland ? "main" : undefined} disabled={status !== "ready" && status !== "settled"} onClick={onStart}>
              {status === "ready" ? `Start ${LANGUAGE_NAMES[language]} · ${wordsCopy(firstBatch && firstBatch > 0 ? firstBatch : learnCount)}`
                : status === "settled" ? "Continue"
                  : WORDS.preparing}
            </button>
          )}
          {status === "failed" && onHome && (
            <button type="button" className={c.quiet} onClick={onHome}>
              Go to Home
            </button>
          )}
          {status === "slow" && (
            <button type="button" className={c.quiet} onClick={onRetry}>
              Retry
            </button>
          )}
          {onCustomise && (
            <button type="button" className={c.quiet} onClick={onCustomise}>
              {WORDS.customise}
            </button>
          )}
          {onSignIn && accountsConfigured() && storedSessionAccountId() === null && (
            <button type="button" className={c.quiet} onClick={onSignIn}>
              {WORDS.signIn}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
