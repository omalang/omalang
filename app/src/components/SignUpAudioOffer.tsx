"use client";

export function SignUpAudioOffer({ checked, onChange, className, inputClassName }: {
  checked: boolean;
  onChange: (next: boolean) => void;
  className: string;
  inputClassName?: string;
}) {
  return (
    <label className={className}>
      <input
        type="checkbox"
        className={inputClassName}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>Play audio automatically</span>
    </label>
  );
}
