"use client";

export function QuietReadingButton({ quiet, onToggle, className }: {
  quiet: boolean;
  onToggle: () => void;
  className: string;
}) {
  return (
    <button type="button" className={className} data-reader-quiet="" onClick={onToggle}>
      {quiet ? "Exit quiet reading" : "Quiet reading"}
    </button>
  );
}
