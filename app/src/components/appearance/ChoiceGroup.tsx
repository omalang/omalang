"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface Choice<T extends string> {
  readonly value: T;
  /** The words a learner reads. */
  readonly label: string;
  /** Decoration above or beside the label (a swatch, a letter sample). */
  readonly sample?: ReactNode;
  /** Content after the label (word and meaning). */
  readonly after?: ReactNode;
}

/**
 * One choice among a few, as a radio group: one tab stop, arrow keys move and
 * choose, Home and End jump. The chosen option is
 * told by aria-checked, never by colour alone: the styles add a ring and
 * weight. A change applies in place and focus stays on the option.
 */
export function ChoiceGroup<T extends string>({
  label,
  choices,
  value,
  onChange,
  className,
  optionClassName,
}: {
  /** The group's accessible name. */
  label: string;
  choices: readonly Choice<T>[];
  /** The chosen value; null before the stored choice is known (nothing checked). */
  value: T | null;
  onChange: (next: T) => void;
  className?: string;
  optionClassName?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const checkedIndex = choices.findIndex((choice) => choice.value === value);
  // With nothing checked, the first option takes the tab stop.
  const tabIndexOf = (index: number) => (index === (checkedIndex === -1 ? 0 : checkedIndex) ? 0 : -1);

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = choices.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = index === last ? 0 : index + 1;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = index === 0 ? last : index - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    onChange(choices[next].value);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };

  return (
    <div ref={group} role="radiogroup" aria-label={label} className={className}>
      {choices.map((choice, index) => (
        <button
          key={choice.value}
          type="button"
          role="radio"
          aria-checked={choice.value === value}
          tabIndex={tabIndexOf(index)}
          className={optionClassName}
          onClick={() => onChange(choice.value)}
          onKeyDown={(event) => move(event, index)}
        >
          {choice.sample}
          {choice.label}
          {choice.after}
        </button>
      ))}
    </div>
  );
}
