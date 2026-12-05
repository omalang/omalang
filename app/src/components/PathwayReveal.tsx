"use client";

import Link from "next/link";
import { useState } from "react";
import type { ContentIndex } from "@/lib/content";
import type { CourseGatingState } from "@/lib/courseGatingState";
import { gatingPathwayLabels } from "@/lib/courseGatingState";
import { appendPathwayRevealSeen } from "@/lib/events";
import { buildPathwaysReturnTo } from "@/lib/sessionNavigation";
import styles from "./PathwayReveal.module.css";

/** At most this many pathways are named; the rest read "+N more". */
const MAX_NAMED = 5;

/**
 * Unlock cascade reveal, performance-first default.
 * One card, never a blocking overlay. Option A (design pass): it is the
 * last beat of the completion screen, and the same card waits on Home for a
 * learner who left before acting on it:
 * - a frontier unlock names the pathway and its burst (the lessons it opens);
 * - several unlocks from one evaluation reveal as one staged card, in queue order.
 *
 * CSS-only motion on transform/opacity, off under prefers-reduced-motion.
 * A pathway counts as revealed (synced pathway_reveal_seen) once the learner
 * acts on the card, so a reload before that shows it again.
 */
export function PathwayReveal({
  language,
  state,
  index,
  variant = "home",
}: {
  language: string;
  state: CourseGatingState;
  index: Pick<ContentIndex, "lessons">;
  /** "completion": arrives after the completion screen's own beats. */
  variant?: "home" | "completion";
}) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const { evaluation, gating } = state;
  if (!evaluation || !gating) return null;
  const labels = gatingPathwayLabels(gating);
  const frontier = state.revealPending.filter((id) => !hidden.has(id));
  const shown = frontier;
  if (shown.length === 0) return null;
  const titles = new Map(index.lessons.map((lesson) => [lesson.id, lesson.title]));
  const cardClass = styles.card + (variant === "completion" ? " " + styles.completion : "");
  const more = (count: number) =>
    count > MAX_NAMED ? <p className={styles.more}>+{count - MAX_NAMED} more</p> : null;
  const markSeen = () => {
    setHidden((previous) => new Set([...previous, ...shown]));
    for (const pathwayId of shown) void appendPathwayRevealSeen({ lang: language, pathwayId }).catch(() => {});
  };

  const first = frontier[0];
  return (
    <section className={cardClass + " " + styles.hero} aria-labelledby="pathway-reveal-title" data-pathway-reveal={frontier.length > 1 ? "batch" : "single"}>
      <h2 id="pathway-reveal-title" className={styles.title}>
        {frontier.length > 1 ? `${frontier.length} pathways just opened` : `${labels.get(first) ?? first} is open`}
      </h2>
      <ul className={styles.list}>
        {frontier.slice(0, MAX_NAMED).map((pathwayId, i) => {
          const burst = evaluation.burst(pathwayId).slice(0, 2).map((id) => titles.get(id) ?? id);
          return (
            <li key={pathwayId} className={styles.item} style={{ ["--i" as string]: i }}>
              {frontier.length > 1 && <b>{labels.get(pathwayId) ?? pathwayId}</b>}
              {burst.length > 0 && <span className={styles.burst}>Starts with {burst.join(" and ")}</span>}
            </li>
          );
        })}
      </ul>
      {more(frontier.length)}
      <div className={styles.actions}>
        <Link href={buildPathwaysReturnTo(first)} className={styles.primary} onClick={markSeen}>
          {frontier.length > 1 ? "Explore" : "Explore pathway"}
        </Link>
        <button type="button" className={styles.secondary} onClick={markSeen}>Later</button>
      </div>
    </section>
  );
}
