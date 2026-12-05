"use client";

import lk from "../LakelandSettings.module.css";

/**
 * On or off, as Settings draws every switch (LakelandSettings.module.css,
 * .switch): a track and a knob whose place says the state as well as its
 * colour. role="switch"; the label is the setting's name.
 */
export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={lk.switch}
    >
      <span aria-hidden />
      <span aria-hidden />
    </button>
  );
}
