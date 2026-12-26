"use client";

import { useEffect, useState } from "react";
import { formatRemaining } from "@/lib/modalityOverride";
import {
  resume,
  suspend,
  SUSPENDABLE_MODALITIES,
  type SuspendableModality,
} from "@/lib/suspendableModalities";
import { useModalitySuspension } from "@/lib/useModalitySuspension";

/**
 * "Turn off <modality> for an hour", and while it is off, how long is left
 * plus a way back.
 *
 * GENERIC OVER THE REGISTRY on purpose (owner: "just like there should be a
 * 'turn off audio temporarily' button if audio lessons are turned on"). A new
 * modality appears here by registering in SUSPENDABLE_MODALITIES; no copy of
 * this component is made, and the copy is generated from `noun`.
 *
 * Show a suspension control only when the corresponding modality is enabled.
 */
function ModalityRow({
  modality,
  compact,
}: {
  modality: SuspendableModality;
  compact: boolean;
}) {
  const { active, remainingMs } = useModalitySuspension(modality);

  // The standing preference is device state, so it is unknown during the
  // server render. Deferring to an effect keeps the markup identical on both
  // sides and avoids a hydration mismatch.
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    setEnabled(modality.isEnabled());
  }, [modality, active]);

  if (enabled !== true) return null;

  if (active) {
    return (
      <div
        className={
          compact
            ? "flex flex-wrap items-center gap-x-2 gap-y-1"
            : "flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-(--color-surface) p-4"
        }
      >
        <span
          aria-live="polite"
          className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-(--color-text-faint)"
        >
          {modality.noun} off · {formatRemaining(remainingMs)} left
        </span>
        <button
          type="button"
          onClick={() => resume(modality)}
          className="header-action min-h-[44px] rounded-xl px-3 text-sm font-extrabold text-(--color-accent-pop)"
        >
          Resume {modality.noun}
        </button>
      </div>
    );
  }

  return (
    <div
      className={
        compact
          ? "flex items-center"
          : "flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-(--color-surface) p-4"
      }
    >
      {!compact && (
        <span className="text-sm font-semibold text-(--color-text-dim)">
          Your {modality.noun} setting stays as it is.
        </span>
      )}
      <button
        type="button"
        onClick={() => suspend(modality)}
        className="header-action min-h-[44px] rounded-xl px-3 text-sm font-extrabold text-(--color-text-dim) transition-colors hover:text-(--color-text)"
      >
        Turn off {modality.noun} for an hour
      </button>
    </div>
  );
}

export function ModalitySuspensionControl({
  compact = false,
}: {
  /** In-session chrome uses the compact form; settings uses the full row. */
  compact?: boolean;
}) {
  return (
    <>
      {SUSPENDABLE_MODALITIES.map((modality) => (
        <ModalityRow key={modality.id} modality={modality} compact={compact} />
      ))}
    </>
  );
}
