"use client";

import { useEffect, useRef } from "react";
import { LANGUAGE_NAMES, PRODUCT_LANGUAGES } from "@/lib/content";
import { ExerciseTypeToggles } from "./ExerciseTypeToggles";
import {
  visibleStudyModalities,
  selectStudyLanguage,
  useStudyPreferencesDialog,
  type PreferenceSaveFailure,
  type StudyPreferencesSheetProps,
} from "./StudyPreferencesSheet";
import controls from "./LakelandControls.module.css";
import sh from "./LakelandSheet.module.css";

/** The exercise-type chips in the Lakeland look (ExerciseTypeToggles). */
const TOGGLES = { group: controls.chips, toggle: controls.chip, check: controls.check };

/**
 * The Lakeland study preferences sheet opens from the first-run welcome's
 * "Choose how you practise". The same choices, saves, errors and ways out as
 * today's sheet (StudyPreferencesSheet, whose behaviour it shares): a
 * --lk-sheet sheet, each preference a quiet section between hairlines, its
 * choices a segmented control with a check, Done the 56 px primary. Loaded on
 * demand by StudyPreferencesSheet.
 */
export function LakelandStudyPreferencesSheet({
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
  // Only the first-run welcome hands over its own language rule.
  const fromWelcome = onSelectLanguage !== undefined;
  const { dialogRef, failures, perform, incomplete, dismiss, onKeyDown, onCancel, onClick } =
    useStudyPreferencesDialog(onDismiss);

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="study-preferences-title"
      className={sh.sheet}
      data-lk-sheet="study-preferences"
      data-look-panel="sheet"
      onKeyDown={onKeyDown}
      onCancel={onCancel}
      onClick={onClick}
    >
      <div className={sh.grabber} />
      <h2 id="study-preferences-title" tabIndex={-1} className={sh.title}>
        Study preferences
      </h2>
      <ul className={sh.prefs}>
        {/* The welcome asked for the language on the screen before. */}
        {!fromWelcome && (
          <li className={sh.pref}>
            <h3 className={sh.prefTitle}>Language</h3>
            <p className={sh.prefNote}>Choose the language for lessons and review.</p>
            <div className={`${controls.segmented} ${sh.control}`}>
              {(languages ?? PRODUCT_LANGUAGES).map((code) => (
                <ChoiceButton
                  key={code}
                  selected={language === code}
                  label={LANGUAGE_NAMES[code]}
                  onClick={() => perform("language", "your language choice", () => selectStudyLanguage(code, onLanguageChange))}
                />
              ))}
            </div>
          </li>
        )}
        <li className={sh.pref}>
          <h3 className={sh.prefTitle}>Exercise types</h3>
          <p className={sh.prefNote}>This mix applies across learning and review.</p>
          <ExerciseTypeToggles
            value={exerciseTypes}
            onChange={(next) => perform("exerciseTypes", "your exercise choices", () => onExerciseTypesChange(next))}
            className={sh.control}
            lakeland={TOGGLES}
          />
        </li>
        {visibleStudyModalities().map((modality) => (
          <li key={modality.id} className={sh.pref}>
            <h3 className={sh.prefTitle}>{modality.title}</h3>
            {modality.description && (
              <p className={sh.prefNote}>{modality.description}</p>
            )}
            <div className={`${controls.segmented} ${sh.control}`}>
              {modality.kind === "boolean" ? (
                <>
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
                </>
              ) : (
                // A long label takes a line of its own rather than truncating.
                modality.choices.map((choice) => (
                  <ChoiceButton
                    key={choice.value}
                    selected={
                      (values[modality.id] ?? modality.defaultValue) ===
                      choice.value
                    }
                    label={choice.label}
                    onClick={() => perform(modality.id, modality.title.toLowerCase(), () => onChoose(modality.id, choice.value))}
                  />
                ))
              )}
            </div>
          </li>
        ))}
      </ul>
      {Object.entries(failures).map(([key, failure]) => (
        <PreferenceSaveError key={key} id={"study-save-" + key} failure={failure}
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
        className={sh.primary} data-look-action="main">
        Done
      </button>
      {/* Every tap is saved at once, so from the welcome Done is the one way on
          (#714). While a choice is not saved, Done waits: then "Close" leaves. */}
      {(!fromWelcome || incomplete) && (
        <button type="button" onClick={dismiss} className={sh.quiet}>
          {fromWelcome ? "Close" : dismissLabel}
        </button>
      )}
    </dialog>
  );
}

/** A choice: a segment; its check is always drawn and unseen until chosen (LakelandControls). */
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
      className={`${controls.segment} ${controls.segmentWide}`}
    >
      <span data-label={label}>{label}</span>
      <svg aria-hidden="true" viewBox="0 0 16 16" className={controls.check}>
        <path d="m3 8 3 3 7-7" />
      </svg>
    </button>
  );
}

/** A choice that could not be saved: the message, and Retry, which takes focus. */
function PreferenceSaveError({ id, failure, onRetry }: {
  id: string; failure: PreferenceSaveFailure; onRetry: () => void;
}) {
  const retryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { retryRef.current?.focus(); }, []);
  return (
    <div role="alert" className={sh.error}>
      <p id={id}>{failure.message}</p>
      <button ref={retryRef} type="button" aria-label={"Retry saving " + failure.label}
        aria-describedby={id} onClick={onRetry} className={sh.retry} data-look-action="second">
        Retry
      </button>
    </div>
  );
}
