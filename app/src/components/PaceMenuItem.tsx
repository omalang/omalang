"use client";

import { PacePicker } from "@/components/PacePicker";
import { autoAdvanceAvailable } from "@/lib/studyPace";

export function PaceMenuItem({ className }: { className?: string }) {
  if (!autoAdvanceAvailable()) return null;

  return (
    <div className={className} data-pace-menu="">
      <span aria-hidden="true">Pace</span>
      <PacePicker compact />
    </div>
  );
}
