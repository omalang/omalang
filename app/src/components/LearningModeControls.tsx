import { useState } from "react";
import { isAnonymousGuest } from "@/lib/guestAccess";
import { openAllLearningModeUnlocks } from "@/lib/learningChoices";
import type { LanguageCode } from "@/lib/content";
import type { ReactNode } from "react";
import type { LearnerMode, LearningModeRecord, SelfDirectedControl } from "@/lib/learningChoices";

/**
 * The Guided or Self-directed choice, at first run and
 * in Settings, plus the two Self-directed controls.
 */
export const MODE_COPY = {
  question: "How do you want to learn?",
  guided: "Guided",
  guidedRecommended: "Guided (recommended)",
  guidedDetail: "Follow the course: words and grammar in a recommended order.",
  selfDirected: "Self-directed",
  selfDirectedDetail: "Choose what you learn and how you practise.",
  changeLater: "You can change this later in Settings.",
  settingsTitle: "Learning mode",
  needsAccount: "Self-directed needs an account.",
} as const;

export const SELF_DIRECTED_ROWS: readonly { readonly control: SelfDirectedControl; readonly label: string; readonly detail: string }[] = [
  { control: "patternsInLessons", label: "Grammar Patterns in lessons", detail: "Patterns come inside the lessons." },
  { control: "sentencePractice", label: "Sentence practice on Home", detail: "Home offers sentences too." },
];

const MODES: readonly LearnerMode[] = ["guided", "self_directed"];

/** The two choices; `mode` null (Settings, not chosen yet) presses neither. */
export function LearningModeFork({ mode, onMode, groupClass, optionClass }: {
  mode: LearnerMode | null;
  onMode: (mode: LearnerMode) => void;
  groupClass?: string;
  optionClass?: string;
}) {
  return (
    <div className={groupClass} role="group" aria-label={MODE_COPY.question} data-learning-mode={mode ?? "none"}>
      {MODES.map((value) => (
        <button key={value} type="button" className={optionClass} aria-pressed={mode === value} onClick={() => onMode(value)}>
          <b>{value === "guided" ? MODE_COPY.guidedRecommended : MODE_COPY.selfDirected}</b>
          <small>{value === "guided" ? MODE_COPY.guidedDetail : MODE_COPY.selfDirectedDetail}</small>
        </button>
      ))}
    </div>
  );
}

/**
 * Settings: the fork, and in Self-directed the two controls. Each look draws
 * its own rows and switches (`row`), so both looks keep their existing parts.
 * A guest has only Guided: its name and why, in the look's own classes.
 */
export function LearningModeSettings({ lang, record, onMode, onControl, controls = SELF_DIRECTED_ROWS, row, guestClasses = {} }: {
  lang?: LanguageCode | null;
  record: LearningModeRecord | null;
  onMode: (mode: LearnerMode) => void;
  onControl: (control: SelfDirectedControl, value: boolean) => void;
  controls?: readonly (typeof SELF_DIRECTED_ROWS)[number][];
  row: (props: { control: SelfDirectedControl; label: string; detail: string; checked: boolean; onChange: (value: boolean) => void }) => ReactNode;
  guestClasses?: { group?: string; name?: string; line?: string };
}) {
  if (isAnonymousGuest()) {
    return (
      <div data-learning-mode-settings="">
        <div className={guestClasses.group} data-learning-mode-guest="">
          <span className={guestClasses.name}>{MODE_COPY.guided}</span>
          <p className={guestClasses.line}>{MODE_COPY.needsAccount}</p>
        </div>
      </div>
    );
  }
  return (
    <div data-learning-mode-settings="">
      <LearningModeFork mode={record?.mode ?? null} onMode={onMode} />
      {record?.mode === "self_directed" && (
        <div data-self-directed-controls="">
          {lang && process.env.POLKU_ALPHA_REQUIRED==="1" && <OpenEverything lang={lang} record={record} />}
          {controls.map(({ control, label, detail }) => (
            <div key={control} data-self-directed-control={control}>
              {row({ control, label, detail, checked: record[control], onChange: (value) => onControl(control, value) })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
export function OpenEverything({lang,record}:{lang:LanguageCode;record:LearningModeRecord}) {
  const [status,setStatus]=useState<"idle"|"saving"|"error"|"saved">("idle");
  return <>
    <button type="button" className="my-3 inline-flex items-center justify-center px-4" data-look-action="second" disabled={status==="saving"}
      onClick={()=>{
        setStatus("saving");
        void openAllLearningModeUnlocks(lang,record).then(()=>setStatus("saved"),()=>setStatus("error"));
      }}>Open everything</button>
    {status==="error" && <p role="alert" className="mb-3">Couldn’t open everything. Try again.</p>}
    {status==="saved" && <p role="status" className="mb-3">Everything is open.</p>}
  </>;
}
