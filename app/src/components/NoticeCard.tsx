"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useShownLookFamily } from "@/hooks/useAppearance";
import { LOAD_FAILED_LINE, TRY_AGAIN } from "@/lib/learnerTerms";
import { Scene } from "./scene/Scene";
import styles from "./NoticeCard.module.css";

/** A button that acts here, or one that leads to another page. */
export type NoticeAction = { label: string } & ({ onClick: () => void } | { href: string });

function ActionButton({ action, className }: { action: NoticeAction; className: string }) {
  return "href" in action ? (
    <Link href={action.href} className={className}>{action.label}</Link>
  ) : (
    <button type="button" onClick={action.onClick} className={className}>{action.label}</button>
  );
}

/**
 * The one card for a page that has nothing else to show: a small picture, a
 * title, one line, the main button and perhaps a second one. The square looks
 * frame a cut of the "end" drawing (the boat at the pier); Storybook shows its
 * boat motif.
 */
export function NoticeCard({
  title,
  line,
  primary,
  second,
  heading: Heading = "h2",
  role,
  ...data
}: {
  title: string;
  line?: string;
  primary?: NoticeAction;
  second?: NoticeAction;
  /** "h1" where the page has no heading of its own. */
  heading?: "h1" | "h2";
  role?: "alert";
  "data-testid"?: string;
  "data-reason"?: string;
  "data-settled"?: string;
  "data-read-state"?: string;
}) {
  const family = useShownLookFamily();
  return (
    <section {...data} role={role} className={styles.card} data-notice-card="">
      {family && <Scene place="notice" form={family === "retro" ? "end" : "motif-3"} className={styles.picture} />}
      <Heading className={styles.title}>{title}</Heading>
      {line && <p className={styles.line}>{line}</p>}
      {(primary || second) && (
        <div className={styles.actions}>
          {primary && <ActionButton action={primary} className={styles.primary} />}
          {second && <ActionButton action={second} className={styles.second} />}
        </div>
      )}
    </section>
  );
}

/**
 * Something couldn't load: the same words on every screen. What went wrong
 * (`reason`, often the browser's own words) goes to the console only.
 */
export function LoadFailedCard({ what, reason, onRetry, ...rest }: {
  /** What is missing, as it reads after "Couldn’t load". */
  what: string;
  reason?: string | null;
  onRetry: () => void;
  second?: NoticeAction;
  heading?: "h1" | "h2";
  "data-settled"?: string;
  "data-read-state"?: string;
}) {
  useEffect(() => {
    if (reason) console.warn("load-failed", what, reason);
  }, [what, reason]);
  return (
    <NoticeCard
      {...rest}
      role="alert"
      title={`Couldn’t load ${what}`}
      line={LOAD_FAILED_LINE}
      primary={{ label: TRY_AGAIN, onClick: onRetry }}
    />
  );
}
