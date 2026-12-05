"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import styles from "@/components/ForestStudy.module.css";
import stageStyles from "@/components/SessionStage.module.css";
import lakelandStyles from "@/components/LakelandHeader.module.css";
import { LakelandCloseIcon } from "@/components/LakelandLessonHeader";

type SessionExitVariant = "full" | "bar" | "lakeland";

export function beginSessionExit({
  preventDefault,
  busy,
  onBeforeExit,
  setBusy,
  setFailed,
  navigate,
}: {
  preventDefault: () => void;
  busy: boolean;
  onBeforeExit?: () => Promise<void>;
  setBusy: (busy: boolean) => void;
  setFailed: (failed: boolean) => void;
  navigate: () => void;
}) {
  if (!onBeforeExit) return;
  preventDefault();
  if (busy) return;
  setBusy(true);
  setFailed(false);
  void onBeforeExit().then(
    () => navigate(),
    () => {
      setBusy(false);
      setFailed(true);
    },
  );
}

export function SessionExitFailure({
  target,
  variant = "full",
}: {
  target: SessionReturnTarget;
  variant?: SessionExitVariant;
}) {
  if (variant === "bar" || variant === "lakeland") {
    return (
      <span role="alert" className="sr-only">
        Couldn’t save your unfinished step. Retry Exit.
      </span>
    );
  }
  return (
    <span role="alert" className={`${styles.exitError} basis-full text-xs font-semibold text-(--color-grade-again)`}>
      Couldn’t save your unfinished step. Retry Exit, or{" "}
      <Link href={target.href} className="underline">exit anyway</Link>.
    </span>
  );
}

export function SessionExitControl({
  target,
  onBeforeExit,
  statusText,
  variant = "full",
}: {
  target: SessionReturnTarget;
  onBeforeExit?: () => Promise<void>;
  statusText?: string;
  /** "bar": the stage bar's × button; the save note goes to the ⋯ menu.
   *  "lakeland": the same button in the next build's lesson header. */
  variant?: SessionExitVariant;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const note = statusText ?? (onBeforeExit
    ? "Committed answers stay. Your unfinished step can resume."
    : "Saved answers stay. Unfinished steps restart.");
  if (variant === "bar" || variant === "lakeland") {
    const lakeland = variant === "lakeland";
    return (
      <>
        <Link
          href={target.href}
          aria-label={`Exit session. ${note}`}
          title={`Exit · ${target.label}`}
          className={lakeland ? lakelandStyles.iconButton : stageStyles.exitButton}
          aria-disabled={busy}
          onClick={(event) => {
            beginSessionExit({
              preventDefault: () => event.preventDefault(),
              busy,
              onBeforeExit,
              setBusy,
              setFailed,
              navigate: () => router.push(target.href),
            });
          }}
        >
          {lakeland ? (
            busy ? <span aria-hidden className={lakelandStyles.busy}>…</span> : <LakelandCloseIcon />
          ) : (
            <span aria-hidden>{busy ? "…" : "×"}</span>
          )}
        </Link>
        {failed && (
          <SessionExitFailure target={target} variant={variant} />
        )}
      </>
    );
  }
  return (
    <div className={`${styles.exit} flex flex-wrap items-center gap-x-2 gap-y-1 text-left`}>
      <Link
        href={target.href}
        aria-label={`Exit session. ${target.label}.`}
        title={target.label}
        className={`${styles.exitLink} header-action inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 text-sm font-extrabold text-(--color-text-dim) transition-colors hover:text-(--color-text)`}
        aria-disabled={busy}
        onClick={(event) => {
          beginSessionExit({
            preventDefault: () => event.preventDefault(),
            busy,
            onBeforeExit,
            setBusy,
            setFailed,
            navigate: () => router.push(target.href),
          });
        }}
      >
        <span aria-hidden className="text-lg leading-none">
          ×
        </span>
        <span>{busy ? "Saving…" : "Exit"}</span>
      </Link>
      <span className={`${styles.exitStatus} text-[11px] font-semibold text-(--color-text-faint)`}>
        {statusText ?? (onBeforeExit
          ? "Committed answers stay. Your unfinished step can resume."
          : "Saved answers stay. Unfinished steps restart.")}
      </span>
      {failed && (
        <SessionExitFailure target={target} variant={variant} />
      )}
    </div>
  );
}
