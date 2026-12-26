"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { curlyQuotes } from "@/lib/curlyQuotes";
import { LOAD_FAILED_LINE, TRY_AGAIN } from "@/lib/learnerTerms";
import { NoticeCard } from "./NoticeCard";
import styles from "./ForestGrammar.module.css";

const asAuthored = (title: string) => title;

/**
 * How a grammar title displays: under the next build with curly quotes, by
 * the lake card's rule ('minä' shows as ‘minä’); today's as authored. The
 * content keeps its straight quotes.
 */
export function useGrammarTitle(): (title: string) => string {
  return useNextBuild() ? curlyQuotes : asAuthored;
}

function BackChevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M14.5 6l-6 6 6 6" />
    </svg>
  );
}

/**
 * The way back at the top of a grammar screen. Today's reads "← label"; the
 * next build's is a pathway screen's: a chevron, then the label.
 */
export function GrammarBackLink({ href, label }: { href: string; label: string }) {
  const nextBuild = useNextBuild();
  return (
    <Link className={styles.backLink} href={href}>
      {nextBuild ? (
        <>
          <BackChevron />
          {label}
        </>
      ) : (
        `← ${label}`
      )}
    </Link>
  );
}

export type GrammarRouteState = "loading" | "ready" | "unavailable" | "error" | "offline";

/** What every grammar route says when the language has no grammar catalogue. */
export const GRAMMAR_UNAVAILABLE_TITLE = "Grammar isn’t available for this language yet";

interface GrammarRouteStateProps {
  state: Exclude<GrammarRouteState, "ready">;
  loadingLabel: string;
  /** Left out when the page's heading already says it. */
  unavailableTitle?: string;
  unavailableDescription?: string;
  errorTitle?: string;
  errorDescription?: string;
  offlineTitle?: string;
  offlineDescription?: string;
  /** Offered only after a failed load: it can't bring what doesn't exist. */
  onRetry?: () => void;
  backHref?: string;
  backLabel?: string;
  /** An action that leads the actions, before the way back, where there is no such page. */
  children?: ReactNode;
}

export function GrammarRouteState({
  state,
  loadingLabel,
  unavailableTitle,
  unavailableDescription,
  errorTitle = "Grammar couldn’t load",
  errorDescription = LOAD_FAILED_LINE,
  offlineTitle = "You’re offline",
  offlineDescription = "Previously loaded grammar stays usable. Reconnect to load this page.",
  onRetry,
  backHref = "/grammar",
  backLabel = "Back to grammar",
  children,
}: GrammarRouteStateProps) {
  if (state === "loading") {
    return (
      <p role="status" aria-live="polite" className={styles.state}>
        {loadingLabel}
      </p>
    );
  }

  if (state !== "unavailable") {
    const offline = state === "offline";
    const back = { label: backLabel, href: backHref };
    return (
      <NoticeCard
        role="alert"
        data-settled="grammar-state"
        title={offline ? offlineTitle : errorTitle}
        line={offline ? offlineDescription : errorDescription}
        primary={onRetry ? { label: TRY_AGAIN, onClick: onRetry } : back}
        second={onRetry ? back : undefined}
      />
    );
  }

  return (
    <section className={styles.statePanel} aria-live="polite" data-settled="grammar-state">
      {unavailableTitle && (
        <>
          <p className={styles.eyebrow}>Not available</p>
          <h2 className={styles.title}>{unavailableTitle}</h2>
        </>
      )}
      {unavailableDescription && <p className={styles.lead}>{unavailableDescription}</p>}
      <div className={styles.actions}>
        {children}
        {/* A way back that is the only action is the main one. */}
        <Link className={styles.secondaryAction} data-look-action={children ? "second" : "main"} href={backHref}>
          {backLabel}
        </Link>
      </div>
    </section>
  );
}
