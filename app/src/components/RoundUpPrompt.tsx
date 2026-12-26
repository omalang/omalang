"use client";

import type { RoundUpOffer } from "@/lib/roundUp";
import { useLakelandSteps } from "./LakelandSessionViews";

export function RoundUpPrompt({
  offer,
  onAccept,
  onDecline,
}: {
  offer: RoundUpOffer;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const { views } = useLakelandSteps();
  // The next build: the session's state layout, the primary first as the
  // session end's actions are.
  if (views) return <views.RoundUpView {...offer} onAccept={onAccept} onDecline={onDecline} />;
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-5 px-4 py-8 text-center">
      <section className="chunky-card w-full rounded-[24px] border border-(--color-border-hairline) bg-(--color-surface) px-5 py-6 shadow-(--shadow-sheet)">
        <p className="text-xs font-extrabold uppercase tracking-[0.16em] text-(--color-accent-pop)">
          Round up?
        </p>
        <h1 className="mt-2 font-(family-name:--font-display) text-2xl font-extrabold tracking-tight">
          Round up to {offer.roundUpTo}?
        </h1>
        <p className="mx-auto mt-2 max-w-xs text-sm font-semibold leading-relaxed text-(--color-text-dim)">
          Only {offer.remaining} left in this {offer.groupLabel} after this
          session.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onDecline}
            className="chunky-card min-h-[48px] rounded-2xl px-4 text-sm font-extrabold text-(--color-text-dim)"
          >
            Keep {offer.standardSize}
          </button>
          <button
            type="button"
            onClick={onAccept}
            className="primary-action min-h-[48px] rounded-2xl px-4 text-sm font-extrabold text-(--color-on-accent)"
            style={{ background: "var(--color-accent-gradient)" }}
          >
            Round up
          </button>
        </div>
      </section>
    </main>
  );
}
