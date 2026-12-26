"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
  exit,
  target,
  onBeforeExit,
  statusText,
  variant = "full",
}: {
  target: SessionReturnTarget;
  onBeforeExit?: () => Promise<void>;
  statusText?: string;
  exit?: SessionExitState;
  /** "bar": the stage bar's × button; the save note goes to the ⋯ menu.
   *  "lakeland": the same button in the next build's lesson header. */
  variant?: SessionExitVariant;
}) {
  const router = useRouter();
  const [internalBusy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = exit?.busy ?? internalBusy;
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
            if (exit) { event.preventDefault(); exit.start(); return; }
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
        {!exit && failed && (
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
          if (exit) { event.preventDefault(); exit.start(); return; }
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
      {!exit && failed && (
        <SessionExitFailure target={target} variant={variant} />
      )}
    </div>
  );
}

export interface SessionExitState { busy: boolean; failed: boolean; failures: number; start(): void; dismiss(): void; }

type ExitStatus = Pick<SessionExitState, "busy" | "failed" | "failures">;

export function createSessionExitController(deps: {
  onBeforeExit: (() => Promise<void>) | undefined;
  navigate: () => void;
  onChange: (state: ExitStatus) => void;
}) {
  let state: ExitStatus = { busy: false, failed: false, failures: 0 };
  let disposed = false;
  let attempt = 0;
  function change(update: Partial<ExitStatus>) {
    state = { ...state, ...update };
    deps.onChange(state);
  }
  async function save(id: number, before: () => Promise<void>) {
    try {
      await before();
    } catch {
      if (!disposed) change(id === attempt
        ? { busy: false, failed: true, failures: state.failures + 1 }
        : { busy: false });
      return;
    }
    if (disposed) return;
    if (id === attempt) deps.navigate();
    else change({ busy: false });
  }
  return {
    start() {
      if (disposed || state.busy) return;
      if (!deps.onBeforeExit) return deps.navigate();
      change({ busy: true });
      void save(++attempt, deps.onBeforeExit);
    },
    dismiss() {
      if (disposed) return;
      attempt++;
      change({ failed: false });
    },
    dispose() { disposed = true; },
  };
}

export function useSessionExit(onBeforeExit: (() => Promise<void>) | undefined, navigate: () => void): SessionExitState {
  const [status, setStatus] = useState({ busy: false, failed: false, failures: 0 });
  const latest = useRef({ onBeforeExit, navigate });
  latest.current = { onBeforeExit, navigate };
  const controller = useRef<ReturnType<typeof createSessionExitController> | null>(null);
  useEffect(() => {
    const current = createSessionExitController({
      get onBeforeExit() { return latest.current.onBeforeExit; },
      navigate: () => latest.current.navigate(),
      onChange: setStatus,
    });
    controller.current = current;
    return () => { current.dispose(); controller.current = null; };
  }, []);
  return { ...status, start: () => controller.current?.start(), dismiss: () => controller.current?.dismiss() };
}

export function SessionExitFailureAlert({ exit }: { exit: SessionExitState }) {
  function keepStudying() {
    exit.dismiss();
    const prompt = document.querySelector<HTMLElement>('main [data-lk-prompt], main h2, main h1[tabindex="-1"]');
    if (prompt && !prompt.hasAttribute("tabindex")) prompt.tabIndex = -1;
    prompt?.focus({ preventScroll: true });
  }
  if (!exit.failed) return null;
  return (
    <div role="alert" className={lakelandStyles.exitAlert} data-lk-exit-failure="">
      <p className={lakelandStyles.exitAlertTitle}>Couldn’t save this step</p>
      <p>Answers you already checked are saved. This step is still here.</p>
      {exit.failures > 1 && <p>Still not saved.</p>}
      <div className={lakelandStyles.exitAlertActions}>
        <button type="button" data-look-action="main" onClick={exit.start} aria-disabled={exit.busy || undefined}>{exit.busy ? "Saving…" : "Retry save and exit"}</button>
        <button type="button" data-look-action="second" onClick={keepStudying}>Keep studying</button>
      </div>
    </div>
  );
}
