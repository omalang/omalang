"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type SyntheticEvent,
} from "react";

import {
  LANGUAGE_NAMES,
  PRODUCT_LANGUAGES,
  getStoredLanguage,
  setStoredLanguage,
  type LanguageCode,
} from "@/lib/content";
import type { ExerciseTypeSelection } from "@/lib/exerciseTypes";
import { speechBuildEnabled, speechOffOnDevice } from "@/lib/audio/browserSpeech";
import { nextBuildEnabled } from "@/lib/nextBuild";
import { studyPreferencesIntakeDismissed } from "@/lib/studyPreferences";
import { useNextBuild } from "@/hooks/useNextBuild";
import { ExerciseTypeToggles } from "./ExerciseTypeToggles";

export interface PreferenceSaveFailure {
  label: string;
  message: string;
  retry: () => void | Promise<void>;
  returnFocus: HTMLElement | null;
}

function PreferenceSaveError({id,failure,onRetry}:{
  id:string;failure:PreferenceSaveFailure;onRetry:()=>void;
}) {
  const retryRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{retryRef.current?.focus();},[]);
  return (
    <div role="alert" className="mt-3 rounded-xl bg-(--color-grade-again-bg) p-3 text-sm text-(--color-text)">
      <p id={id}>{failure.message}</p>
      <button ref={retryRef} type="button" aria-label={"Retry saving "+failure.label}
        aria-describedby={id} onClick={onRetry}
        className="mt-2 min-h-[44px] rounded-xl border border-(--color-border-hairline) px-4 font-bold">
        Retry
      </button>
    </div>
  );
}

interface StudyModalityBase {
  id: string;
  /** The choice's heading. */
  title: string;
  /** Only when the choices don't say it themselves. */
  description?: string;
}

/** A yes/no preference. */
export interface BooleanStudyModality extends StudyModalityBase {
  kind: "boolean";
  enabledLabel: string;
  disabledLabel: string;
  defaultEnabled: boolean;
}

/** A preference with three or more mutually exclusive settings. Sentence
 *  practice became one when the English-meaning grid (cloze-enhance item 5)
 *  joined typing and the target-language grid: a boolean can no longer name
 *  which of three answer modes is active. */
export interface ChoiceStudyModality extends StudyModalityBase {
  kind: "choice";
  choices: readonly { value: string; label: string }[];
  defaultValue: string;
}

export type StudyModality = BooleanStudyModality | ChoiceStudyModality;

export const STUDY_MODALITIES: readonly StudyModality[] = [

  {
    kind: "boolean",
    id: "immediateReview",
    title: "Immediate review",
    description: "Extra review about 15 minutes after learning a word",
    enabledLabel: "On",
    disabledLabel: "Off",
    defaultEnabled: false,
  },
  {
    kind: "choice",
    id: "clozeAnswerMode",
    title: "Sentence practice",
    // Exclude english_definition because the translation is already visible.
    choices: [
      { value: "typed", label: "Typing" },
      { value: "multiple_choice", label: "Multiple choice" },
    ],
    defaultValue: "typed",
  },
  {
    kind: "boolean",
    id: "autoplayAudio",
    title: "Audio",
    description: "Play each word when its Listen button appears, where the browser allows",
    enabledLabel: "On",
    disabledLabel: "Off",
    defaultEnabled: false,
  },
] as const;

/** The card-audio question only where card audio can play. */
export function visibleStudyModalities(): readonly StudyModality[] {
  let audio = speechBuildEnabled();
  if (audio) {
    try { audio = !speechOffOnDevice(window.localStorage); } catch { /* blocked or no window: not off */ }
  }
  return audio ? STUDY_MODALITIES : STUDY_MODALITIES.filter((m) => m.id !== "autoplayAudio");
}

export function selectStudyLanguage(
  language: LanguageCode,
  onLanguageChange: (language: LanguageCode) => void
): void | Promise<void> {
  const write = setStoredLanguage(language);
  if (write) return write.then(() => onLanguageChange(getStoredLanguage()));
  onLanguageChange(language);
}

export interface StudyPreferencesSheetProps {
  language: LanguageCode;
  /** Current setting per modality: a boolean for yes/no modalities, the
   *  selected value for choice modalities. */
  values: Readonly<Record<string, boolean | string>>;
  exerciseTypes: ExerciseTypeSelection;
  onLanguageChange: (language: LanguageCode) => void;
  onExerciseTypesChange: (next: ExerciseTypeSelection) => void;
  onChoose: (modalityId: string, value: boolean | string) => void;
  onDismiss: (unsaved?: boolean) => void;
  onComplete?: () => void;
  dismissLabel?: string;
  /** The languages to offer; every product language when absent. */
  languages?: readonly LanguageCode[];
  /** Replaces the plain stored write, so a caller can route a pick through a rule. */
  onSelectLanguage?: (language: LanguageCode) => void | Promise<void>;
}

/**
 * The sheet's behaviour, the same in either look: a native modal dialog,
 * opened on mount with its heading focused and focus given back on close; Tab
 * kept inside; Escape or a tap outside dismisses it; each choice is saved,
 * with a retry when saving fails.
 */
export function useStudyPreferencesDialog(onDismiss: (unsaved?: boolean) => void) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [failures, setFailures] = useState<Record<string, PreferenceSaveFailure>>({});
  const perform = useCallback((key: string, label: string, action: () => void | Promise<void>) => {
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const saved = () => {
      setFailures(previous => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      return true;
    };
    const failed = () => {
      setFailures(previous => ({ ...previous, [key]: {
        label,
        message: "Couldn’t save " + label + ". Try again, or close for now.",
        retry: action,
        returnFocus: previous[key]?.returnFocus ?? returnFocus,
      } }));
      return false;
    };
    try {
      const result = action();
      return result ? result.then(saved, failed) : saved();
    } catch {
      return failed();
    }
  }, []);
  const incomplete = Object.keys(failures).some(key=>key!=="complete");
  const dismiss = () => onDismiss(Object.keys(failures).length > 0);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
    )).filter((element) => element.getClientRects().length > 0);
    const first = controls[0], last = controls[controls.length - 1];
    if (!first || !last) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first ||
        !controls.includes(document.activeElement as HTMLElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  const onCancel = (event: SyntheticEvent<HTMLDialogElement>) => { event.preventDefault(); dismiss(); };
  const onClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
  };
  return { dialogRef, failures, perform, incomplete, dismiss, onKeyDown, onCancel, onClick };
}

/**
 * The Lakeland look (next build; LakelandStudyPreferencesSheet) loads on
 * demand, so Home's first load carries none of its code or CSS: CSS that Home
 * imports joins the chunk every route loads, sessions included. A first visit,
 * whose welcome can open the sheet, warms it while the browser is idle.
 */
const loadLakelandSheet = () => import("./LakelandStudyPreferencesSheet");
const LakelandStudyPreferencesSheet = dynamic(
  () => loadLakelandSheet().then((module) => module.LakelandStudyPreferencesSheet),
  { loading: () => null }
);

if (typeof window !== "undefined") {
  try {
    if (nextBuildEnabled() && !studyPreferencesIntakeDismissed(window.localStorage)) {
      const warm = () => { void loadLakelandSheet().catch(() => undefined); };
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(warm);
      else window.setTimeout(warm, 1500);
    }
  } catch {
    // Storage unreadable: the sheet loads when it opens.
  }
}

export function StudyPreferencesSheet(props: StudyPreferencesSheetProps) {
  const nextBuild = useNextBuild();
  return nextBuild
    ? <LakelandStudyPreferencesSheet {...props} />
    : <TodayStudyPreferencesSheet {...props} />;
}

/** Today's sheet: the kill switch (NEXT_PUBLIC_POLKU_NEXT_BUILD=0). */
function TodayStudyPreferencesSheet({
  language,
  values,
  exerciseTypes,
  onLanguageChange,
  onExerciseTypesChange,
  onChoose,
  onDismiss,
  onComplete = onDismiss,
  dismissLabel = "Not now",
  languages,
  onSelectLanguage,
}: StudyPreferencesSheetProps) {
  const { dialogRef, failures, perform, incomplete, dismiss, onKeyDown, onCancel, onClick } =
    useStudyPreferencesDialog(onDismiss);

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="study-preferences-title"
      className="fixed inset-x-0 top-auto bottom-0 m-0 mx-auto max-h-[calc(100dvh-1rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-[28px] border border-(--color-border-hairline) bg-(--color-surface-elevated) p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-(--color-text) shadow-(--shadow-sheet) backdrop:bg-black/55 sm:inset-y-0 sm:my-auto sm:rounded-[28px]"
      onKeyDown={onKeyDown}
      onCancel={onCancel}
      onClick={onClick}
    >
        <div className="mx-auto mb-4 h-[5px] w-9 rounded-full bg-(--color-text-faintest) sm:hidden" />
        <h2
          id="study-preferences-title"
          tabIndex={-1}
          className="font-(family-name:--font-display) text-xl font-extrabold text-(--color-text)"
        >
          Study preferences
        </h2>
        <ul className="mt-4 flex flex-col gap-3">
          <li className="rounded-2xl bg-(--color-surface) p-4">
            <h3 className="text-base font-extrabold text-(--color-text)">
              Language
            </h3>
            <p className="mt-1 text-xs font-medium text-(--color-text-dim)">
              Choose the language for lessons and review.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {(languages ?? PRODUCT_LANGUAGES).map((code) => (
                <ChoiceButton
                  key={code}
                  selected={language === code}
                  label={LANGUAGE_NAMES[code]}
                  onClick={() => perform("language", "your language choice", () => (onSelectLanguage ? onSelectLanguage(code) : selectStudyLanguage(code, onLanguageChange)))}
                />
              ))}
            </div>
          </li>
          <li className="rounded-2xl bg-(--color-surface) p-4">
            <h3 className="text-base font-extrabold text-(--color-text)">
              Exercise types
            </h3>
            <p className="mt-1 text-xs font-medium text-(--color-text-dim)">
              This mix applies across learning and review.
            </p>
            <ExerciseTypeToggles
              value={exerciseTypes}
              onChange={(next) => perform("exerciseTypes", "your exercise choices", () => onExerciseTypesChange(next))}
              className="mt-4 max-w-none"
            />
          </li>
          {visibleStudyModalities().map((modality) => (
            <li
              key={modality.id}
              className="rounded-2xl bg-(--color-surface) p-4"
            >
              <h3 className="text-base font-extrabold text-(--color-text)">
                {modality.title}
              </h3>
              {modality.description && (
                <p className="mt-1 text-xs font-medium text-(--color-text-dim)">
                  {modality.description}
                </p>
              )}
              {modality.kind === "boolean" ? (
                <div className="mt-4 grid grid-cols-2 gap-2">
                  <ChoiceButton
                    selected={values[modality.id] === undefined
                      ? modality.defaultEnabled
                      : values[modality.id] === true}
                    label={modality.enabledLabel}
                    onClick={() => perform(modality.id, modality.title.toLowerCase(), () => onChoose(modality.id, true))}
                  />
                  <ChoiceButton
                    selected={values[modality.id] === undefined
                      ? !modality.defaultEnabled
                      : values[modality.id] !== true}
                    label={modality.disabledLabel}
                    onClick={() => perform(modality.id, modality.title.toLowerCase(), () => onChoose(modality.id, false))}
                  />
                </div>
              ) : (
                // Stacked rather than a 3-wide row: three option labels do not
                // fit side by side at phone width without truncating.
                <div className="mt-4 grid grid-cols-1 gap-2">
                  {modality.choices.map((choice) => (
                    <ChoiceButton
                      key={choice.value}
                      selected={
                        (values[modality.id] ?? modality.defaultValue) ===
                        choice.value
                      }
                      label={choice.label}
                      onClick={() => perform(modality.id, modality.title.toLowerCase(), () => onChoose(modality.id, choice.value))}
                    />
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
        {Object.entries(failures).map(([key,failure]) => (
          <PreferenceSaveError key={key} id={"study-save-"+key} failure={failure}
            onRetry={() => {
              const result = perform(key, failure.label, failure.retry);
              const restoreFocus = (saved: boolean) => {
                if (saved && failure.returnFocus?.isConnected) failure.returnFocus.focus();
              };
              if (typeof result === "boolean") restoreFocus(result);
              else void result.then(restoreFocus);
            }} />
        ))}
        <button type="button" disabled={incomplete}
          onClick={() => perform("complete", "setup completion", onComplete)}
          className="primary-action mt-4 min-h-[48px] w-full rounded-2xl px-4 py-3 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-40"
          style={{background:"var(--color-accent-gradient)"}}>
          Done
        </button>
        <button
          type="button"
          onClick={dismiss}
          className="mt-3 min-h-[44px] w-full rounded-2xl px-4 text-sm font-bold text-(--color-text-dim)"
        >
          {dismissLabel}
        </button>
    </dialog>
  );
}

function ChoiceButton({
  selected,
  label,
  onClick,
}: {
  selected: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`min-h-[52px] rounded-2xl border px-3 py-2 text-sm font-extrabold transition-colors ${
        selected
          ? "border-(--color-accent-pop)/50 bg-(--color-accent-pop)/12 text-(--color-accent-pop)"
          : "border-(--color-border-hairline) bg-(--color-surface-raised) text-(--color-text-dim)"
      }`}
    >
      {label}
      {selected && (
        <svg aria-hidden="true" viewBox="0 0 16 16"
          className="ml-1.5 inline-block h-3.5 w-3.5 align-[-2px]"
          fill="none" stroke="currentColor" strokeWidth="2.5"
          strokeLinecap="round" strokeLinejoin="round">
          <path d="m3 8 3 3 7-7" />
        </svg>
      )}
    </button>
  );
}
