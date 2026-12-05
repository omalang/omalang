"use client";

import { useState } from "react";
import pw from "./PasswordInput.module.css";

/**
 * A password field with a show/hide button. The button is a toggle: its name stays "Show password" and
 * aria-pressed says whether the password is shown; it controls the field by
 * id, so the field's own <label htmlFor> must sit outside this component (a
 * button inside the label would join the field's accessible name). A 44 px
 * target inside the field's right edge; the page's own focus ring applies
 * (Lakeland's blue ring, or today's with the kill switch).
 */
export function PasswordInput({
  id,
  value,
  onChange,
  autoComplete,
  placeholder,
  invalid = false,
  describedBy,
  inputClassName,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  placeholder?: string;
  invalid?: boolean;
  describedBy?: string;
  inputClassName: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className={pw.wrap}>
      <input
        id={id}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        className={`${inputClassName} ${pw.input}`}
      />
      <button
        type="button"
        data-password-toggle
        aria-label="Show password"
        aria-pressed={visible}
        aria-controls={id}
        onClick={() => setVisible((shown) => !shown)}
        className={pw.toggle}
      >
        {visible ? <EyeClosedIcon /> : <EyeIcon />}
      </button>
    </div>
  );
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeClosedIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
      <path d="M4 4l16 16" />
    </svg>
  );
}
