"use client";

/**
 * Report a problem.
 *
 * One sheet for every screen: the screen's own options (multi-select), a
 * switch to report an app problem instead, and a comment. Reports need an
 * account: a guest sees how to sign in instead of the form.
 *
 * TB2 copy: the guest branch has no form and no send action, so it saves
 * and sends nothing; it says so, says that reports already on this device
 * reach an account only if the person accepts the move-progress prompt after
 * signing in, and names other channels as optional. The signed-in form says a
 * report is saved on this device first and goes with the progress sync.
 */

import Link from "next/link";
import { createContext, useContext, useState, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BottomSheet } from "@/components/BottomSheet";
import { Button } from "@/components/ui/Button";
import { useNextBuild } from "@/hooks/useNextBuild";
import { BUILD_COMMIT } from "@/lib/build";
import { getStoredLanguage, LANGUAGE_NAMES, type LanguageCode } from "@/lib/content";
import {
  appendReportError,
  type ReportDetails,
  type ReportErrorEvent,
} from "@/lib/events";
import type { FeedbackLook } from "@/lib/feedback";
import { isAnonymousGuest } from "@/lib/guestAccess";
import {
  appReportConceptForRoute,
  legacyReportKind,
  normalizedReasons,
  OWNER_VOCAB_REASONS,
  reasonLabel,
  REPORT_REASONS,
  REPORT_SCREEN_TITLES,
  reportContext,
  type ReportScreen,
} from "@/lib/reportReasons";
import { OMALANG_SAMPLE_BUILD, PRODUCT } from "@/lib/product";
import { invalidate } from "@/lib/scheduler";
import { push } from "@/lib/sync";
import { showToast } from "@/lib/toast";

type ReportCard = Parameters<typeof appendReportError>[0]["card"];

/** What a report is about. `app` needs nothing else. */
export type ReportTarget =
  | { screen: "app" }
  | {
      screen: "vocab_card" | "sentence" | "reader" | "grammar_exercise" | "grammar_explanation";
      concept: string;
      card: ReportCard;
      /** Ids that name the item (sentence, document, section). */
      ids?: ReportDetails;
      /** Shown under the title: the word, the sentence, the topic. */
      subject?: ReactNode;
    };

/** A content report the screen records itself (a session removes the card). */
export type ContentReportWriter = (input: Parameters<typeof appendReportError>[0]) => Promise<ReportErrorEvent>;

export interface ReportSent {
  readonly event: ReportErrorEvent;
  /** False for an app problem: nothing about the item changes. */
  readonly aboutItem: boolean;
}

function languageName(): string {
  const code = getStoredLanguage() as LanguageCode;
  return LANGUAGE_NAMES[code] ?? "the language";
}

export async function sendReport(input: {
  target: ReportTarget;
  appProblem: boolean;
  reasons: string[];
  note: string;
  remove?: boolean;
  writer?: ContentReportWriter;
  /** TB2 B: the look in force (useNextBuild); absent when unknown. */
  look?: FeedbackLook;
}): Promise<ReportSent> {
  const { target } = input;
  // TB2 B: build, look and a closed screen category only; no path, viewport or user agent.
  const context = reportContext(BUILD_COMMIT, input.look);
  const note = input.note.trim();
  const reasons = normalizedReasons(input.reasons);
  if (input.appProblem || target.screen === "app") {
    // TB2 B: an app problem names only a closed screen category; the item's
    // ids (a Reader section or document, a sentence) are not part of it.
    const event = await appendReportError({
      concept: appReportConceptForRoute(context.route),
      kind: "other",
      ...(note ? { note } : {}),
      card: { target: "", syns: [] },
      details: { screen: "app", reasons, ...context },
    });
    return { event, aboutItem: false };
  }
  const report = {
    concept: target.concept,
    kind: target.screen === "vocab_card" ? legacyReportKind(reasons) : ("other" as const),
    ...(note ? { note } : {}),
    card: target.card,
    details: {
      ...target.ids,
      screen: target.screen,
      reasons,
      // r3: only a vocabulary content report can ask to remove the word.
      ...(target.screen === "vocab_card" && input.remove === true ? { remove: true } : {}),
      ...context,
    },
  };
  const event = await (input.writer ?? appendReportError)(report);
  return { event, aboutItem: true };
}

/** The line under the remove switch. */
export function removeLine(remove: boolean): string {
  return remove ? "The word leaves your lessons until it's fixed." : "The word stays in your lessons.";
}

/** Sending needs something to say; removing the word needs a ticked reason,
 *  because the hiding rule wants a vocab.* one. */
export function canSendReport(input: { busy: boolean; removing: boolean; reasons: number; note: string }): boolean {
  if (input.busy) return false;
  return input.removing ? input.reasons > 0 : input.reasons > 0 || input.note.trim() !== "";
}

/** Turning "This is an app problem" on or off clears the reasons and the remove switch. */
export function afterAppProblemToggle(appProblem: boolean): { appProblem: boolean; reasons: ReadonlySet<string>; remove: boolean } {
  return { appProblem: !appProblem, reasons: new Set(), remove: false };
}

export const ReportDisplayAction = createContext<ComponentType<{
  subject: { nid: string; target: string; en?: string; def?: string };
  className?: string;
  onSaved?: () => void;
}> | null>(null);

export function ReportProblemSheet({
  target,
  isAdmin = false,
  writer,
  onClose,
  onSent,
}: {
  target: ReportTarget;
  isAdmin?: boolean;
  writer?: ContentReportWriter;
  onClose: () => void;
  onSent?: (sent: ReportSent) => void;
}) {
  const DisplayAction = useContext(ReportDisplayAction);
  const [appProblem, setAppProblem] = useState(target.screen === "app");
  const [reasons, setReasons] = useState<ReadonlySet<string>>(() => new Set());
  const [note, setNote] = useState("");
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // TB2 B: the current look from the existing next-build source; no new storage.
  const nextBuild: unknown = useNextBuild();
  const look: FeedbackLook | undefined = nextBuild === true ? "lakeland" : nextBuild === false ? "forest" : undefined;
  const guest = isAnonymousGuest();
  const screen: ReportScreen = appProblem ? "app" : target.screen;
  const options = [
    ...REPORT_REASONS[screen],
    ...(screen === "vocab_card" && isAdmin ? OWNER_VOCAB_REASONS : []),
  ];
  const lang = languageName();
  const removing = remove && screen === "vocab_card";
  // Removing the word needs a ticked reason: the hiding rule wants a vocab.* one.
  const canSend = canSendReport({ busy, removing, reasons: reasons.size, note });

  const toggle = (code: string) => setReasons((current) => {
    const next = new Set(current);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  });

  const submit = async () => {
    if (!canSend) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await sendReport({ target, appProblem, reasons: [...reasons], note, remove: removing, writer, look });
      invalidate();
      void push();
      showToast({ message: "Report saved." });
      onSent?.(sent);
      onClose();
    } catch {
      // An integrated writer has already shown Retry/Exit at the route; the
      // sheet steps aside so those controls are reachable.
      if (writer && !appProblem) { onClose(); return; }
      setError("Could not send the report. Try again.");
      setBusy(false);
    }
  };

  // The sheet is portaled to <body>, and React still bubbles its events to the
  // component that opened it. They are not stopped here: document listeners
  // (numbered choices, the session menu's Escape) must still see them, so a
  // parent that acts on bubbled events checks they came from its own element.
  return (
    <BottomSheet
      titleId="report-problem-title"
      title={REPORT_SCREEN_TITLES[screen]}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}
    >
      {guest ? (
        <>
          <p className="mt-2 text-sm font-medium text-(--color-text-dim)">
            Sign in so we can follow up on your report.
          </p>
          {/* TB2: this branch has no form and no send action. */}
          <p className="mt-2 text-sm font-medium text-(--color-text-dim)">
            While you are signed out, this sheet does not save or send a report.
          </p>
          <p className="mt-2 text-xs font-semibold text-(--color-text-dim)">
            Reports already saved on this device are uploaded only if you sign in and agree to move what you saved on this device to your account.
          </p>
          <p className="mt-2 text-xs font-semibold text-(--color-text-dim)">
            You can also tell us another way if that is easier.
          </p>
          {/* The main one stands first here: where both don't fit on one line it must stay the upper one. */}
          <div className="mt-4" data-look-actions="" style={{ flexWrap: "wrap" }}>
            <Link href="/login" className="inline-flex items-center justify-center px-4" data-look-action="main">
              Sign in
            </Link>
            {PRODUCT.flags.signUp ? (
              <Link href="/login?mode=signUp" className="inline-flex items-center justify-center px-4 text-(--color-text)" data-look-action="second">
                Create account
              </Link>
            ) : null}
          </div>
          <button type="button" onClick={onClose} className="mt-2 min-h-[44px] w-full rounded-2xl text-sm font-bold text-(--color-text-dim)">
            Not now
          </button>
        </>
      ) : (
        <>
          {target.screen !== "app" && target.subject && !appProblem && (
            <div className="mt-2 rounded-2xl bg-(--color-surface-raised) px-4 py-3 text-sm">{target.subject}</div>
          )}
          {target.screen !== "app" && (
            <button
              type="button"
              role="switch"
              aria-checked={appProblem}
              onClick={() => { const next = afterAppProblemToggle(appProblem); setAppProblem(next.appProblem); setReasons(next.reasons); setRemove(next.remove); }}
              className="mt-3 flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm font-bold text-(--color-text-dim)"
            >
              This is an app problem
              <span aria-hidden="true" className={`relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border ${appProblem ? "border-(--color-moss) bg-(--color-moss)" : "border-(--color-border-hairline) bg-(--color-surface)"}`}>
                <span className={`absolute h-3 w-3 rounded-full ${appProblem ? "left-[14px] bg-(--color-on-accent)" : "left-[3px] bg-(--color-text-dim)"}`} />
              </span>
            </button>
          )}
          {DisplayAction && target.screen === "vocab_card" && !appProblem && (
            <div className="mt-3">
              <DisplayAction
                subject={{ nid: target.concept, target: target.card.target, en: target.card.en, def: target.card.def }}
                className="chunky-card inline-flex min-h-[48px] w-full items-center justify-center rounded-2xl px-4 text-sm font-bold text-(--color-text)"
                onSaved={onClose}
              />
            </div>
          )}
          <fieldset className="mt-3 flex flex-col gap-2" data-numbered-choices="true">
            <legend className="mb-2 text-sm font-extrabold">What is wrong? Choose any that fit.</legend>
            {options.map((option, index) => (
              <label key={option.code} className="flex min-h-[48px] cursor-pointer items-center gap-3 rounded-2xl bg-(--color-surface-raised) px-4 py-2.5 text-sm font-bold">
                <input
                  type="checkbox"
                  checked={reasons.has(option.code)}
                  onChange={() => toggle(option.code)}
                  data-choice-number={index + 1}
                  aria-keyshortcuts={String(index + 1)}
                  className="h-4 w-4 shrink-0 accent-(--color-accent-pop)"
                />
                {reasonLabel(option.code, lang)}
              </label>
            ))}
          </fieldset>
          <label htmlFor="report-problem-note" className="mt-4 block text-sm font-extrabold">
            Anything else? <span className="font-semibold text-(--color-text-dim)">(optional)</span>
          </label>
          <textarea
            id="report-problem-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            maxLength={2000}
            className="mt-2 w-full rounded-2xl border-2 border-(--color-card-border) bg-(--color-surface-raised) px-4 py-3 text-sm text-(--color-text) placeholder:text-(--color-text-faint) focus:outline-none"
          />
          {screen === "vocab_card" && (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={remove}
                onClick={() => setRemove((value) => !value)}
                className="mt-3 flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm font-bold text-(--color-text-dim)"
              >
                Remove this word from my lessons
                <span aria-hidden="true" className={`relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border ${remove ? "border-(--color-moss) bg-(--color-moss)" : "border-(--color-border-hairline) bg-(--color-surface)"}`}>
                  <span className={`absolute h-3 w-3 rounded-full ${remove ? "left-[14px] bg-(--color-on-accent)" : "left-[3px] bg-(--color-text-dim)"}`} />
                </span>
              </button>
              <p className="text-xs font-semibold text-(--color-text-dim)">
                {removeLine(remove)}
              </p>
              {remove && reasons.size === 0 && (
                <p data-testid="report-remove-hint" className="mt-1 text-xs font-semibold text-(--color-text-dim)">
                  Choose what is wrong to remove the word.
                </p>
              )}
            </>
          )}
          {/* TB2: where a signed-in report goes (the event log, then sync). */}
          <p className="mt-3 text-xs font-semibold text-(--color-text-dim)">
            {OMALANG_SAMPLE_BUILD
              ? "Your report is saved on this device."
              : "Your report is saved on this device first. It is sent to your account when your progress syncs."}
          </p>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-(--color-grade-again)">{error}</p>}
          <div className="mt-4" data-look-actions="">
            <button type="button" onClick={onClose} disabled={busy} className="px-4 text-(--color-text-dim)" data-look-action="second">
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSend}
              onClick={() => void submit()}
              className="px-4 disabled:cursor-not-allowed"
              data-look-action="main"
            >
              {busy ? "Sending…" : "Send report"}
            </button>
          </div>
        </>
      )}
    </BottomSheet>
  );
}

/** A flag that opens the sheet for one item (card, sentence, exercise, word). */
export function ReportFlagButton({
  target,
  label,
  className,
  isAdmin,
  writer,
  onSent,
  children,
}: {
  target: ReportTarget;
  label: string;
  className?: string;
  isAdmin?: boolean;
  writer?: ContentReportWriter;
  onSent?: (sent: ReportSent) => void;
  /** Visible text beside the flag, where an icon alone would be unclear. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // A report that kept the word on screen (r3) leaves the flag marked as sent.
  const [sentKept, setSentKept] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        data-report-sent={sentKept ? "true" : undefined}
        onClick={(event) => { event.stopPropagation(); setOpen(true); }}
        className={className ?? "header-action flex h-[44px] w-[44px] items-center justify-center rounded-xl text-(--color-text-faint) transition-colors hover:text-(--color-grade-again)"}
        style={sentKept ? { color: "var(--color-moss)" } : undefined}
      >
        <FlagIcon />
        {children}
      </button>
      {open && createPortal(
        <ReportProblemSheet target={target} isAdmin={isAdmin} writer={writer} onSent={(sent) => { if (sent.aboutItem) setSentKept(true); onSent?.(sent); }} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </>
  );
}

/** "Report a problem" for the app, from the header or a session menu. */
export function ReportAppProblemButton({ className, children }: { className?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label="Report a problem"
        title="Report a problem"
        onClick={() => setOpen(true)}
        className={className}
      >
        {children ?? <FlagIcon />}
      </button>
      {open && createPortal(<ReportProblemSheet target={{ screen: "app" }} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

/** "Report a problem" as an item of a session's ⋯ menu. The sheet renders
 *  outside the menu, which closes on an outside tap. */
export function ReportAppProblemMenuItem() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button tone="quiet" onClick={() => setOpen(true)}>Report a problem</Button>
      {open && createPortal(<ReportProblemSheet target={{ screen: "app" }} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

export function FlagIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M5 21V4.5M5 4.5c4-2.5 7 2 12 0v9.5c-5 2-8-2.5-12 0"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
