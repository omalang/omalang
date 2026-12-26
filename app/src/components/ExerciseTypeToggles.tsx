import {
  EXERCISE_TYPES,
  EXERCISE_TYPE_LABELS,
  canDisableExerciseType,
  withExerciseType,
  type ExerciseType,
  type ExerciseTypeSelection,
} from "@/lib/exerciseTypes";

/**
 * The Lakeland look's classes (next build), passed by the screen that draws
 * it (LakelandControls.module.css), so this shared control carries no CSS of
 * its own into the screens that load it.
 */
export interface LakelandToggleClasses {
  readonly group: string;
  readonly toggle: string;
  readonly check: string;
}

/**
 * Choose which exercise types to include.
 *
 * AXIS 2 ONLY — how items are tested. This row must never grow a "clozes
 * only" pill; that is a different question (see src/lib/exerciseTypes.ts).
 *
 * The last enabled type renders disabled rather than vanishing, so the rule
 * is visible instead of mysterious. `withExerciseType` enforces it for real —
 * this is presentation of the invariant, not the invariant itself.
 */
export function ExerciseTypeToggles({
  value,
  onChange,
  className = "",
  lakeland,
}: {
  value: ExerciseTypeSelection;
  onChange: (next: ExerciseTypeSelection) => void;
  className?: string;
  /** The Lakeland look (next build): its classes, from the screen that draws it. */
  lakeland?: LakelandToggleClasses;
}) {
  const toggle = (type: ExerciseType) => {
    const next = withExerciseType(value, type, !value[type]);
    if (next !== value) onChange(next);
  };

  // The Lakeland look: the same switches as chips, the chosen ones ringed in
  // ink with their check (always drawn, unseen until chosen).
  if (lakeland) {
    return (
      <div role="group" aria-label="Exercise types" className={[lakeland.group, className].filter(Boolean).join(" ")}>
        {EXERCISE_TYPES.map((type) => {
          const on = value[type] === true;
          const locked = on && !canDisableExerciseType(value, type);
          return (
            <button
              key={type}
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={EXERCISE_TYPE_LABELS[type]}
              aria-describedby={locked ? "exercise-type-lock-hint" : undefined}
              disabled={locked}
              onClick={() => toggle(type)}
              className={lakeland.toggle}
            >
              <span data-label={EXERCISE_TYPE_LABELS[type]}>{EXERCISE_TYPE_LABELS[type]}</span>
              <svg aria-hidden="true" viewBox="0 0 16 16" className={lakeland.check}>
                <path d="m3 8 3 3 7-7" />
              </svg>
            </button>
          );
        })}
        <span id="exercise-type-lock-hint" className="sr-only">
          At least one exercise type must stay on.
        </span>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label="Exercise types"
      className={`flex w-full max-w-xs flex-wrap items-center justify-center gap-1 ${className}`}
    >
      {EXERCISE_TYPES.map((type) => {
        const on = value[type] === true;
        const locked = on && !canDisableExerciseType(value, type);
        return (
          <button
            key={type}
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={EXERCISE_TYPE_LABELS[type]}
            aria-describedby={locked ? "exercise-type-lock-hint" : undefined}
            disabled={locked}
            onClick={() => toggle(type)}
            className={`min-h-[44px] min-w-[44px] flex-1 rounded-[11px] border px-2 text-xs font-extrabold transition-[background,color,box-shadow,transform] active:translate-y-0.5 motion-reduce:active:translate-none disabled:active:translate-y-0 ${
              on
                ? "border-transparent bg-(--color-accent) text-(--color-on-accent) shadow-(--shadow-primary)"
                : "border-(--color-border-hairline) bg-(--color-surface-raised) text-(--color-text-dim) hover:bg-(--color-surface)"
            } ${locked ? "cursor-not-allowed opacity-80" : ""}`}
          >
            <span className="inline-flex items-center justify-center gap-1">
              {EXERCISE_TYPE_LABELS[type]}
              {on && (
                <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3 shrink-0"
                  fill="none" stroke="currentColor" strokeWidth="2.5"
                  strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3 8 3 3 7-7" />
                </svg>
              )}
            </span>
          </button>
        );
      })}
      <span id="exercise-type-lock-hint" className="sr-only">
        At least one exercise type must stay on.
      </span>
    </div>
  );
}
