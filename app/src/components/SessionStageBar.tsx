"use client";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "./SessionStage.module.css";
import lakelandStyles from "./LakelandHeader.module.css";
import { LakelandMoreIcon } from "./LakelandLessonHeader";

/**
 * The lesson stage bar (design pass): one 48 px row — exit on the left, the
 * single session progress in the middle, a ⋯ menu on the right holding the
 * secondary controls (typing pause, downloads, the save note). It replaces
 * the stacked Exit + note + "Turn off typing" + two progress bars that pushed
 * the prompt to y≈390 on a phone (visual audit F1–F3, UX F-03/F-04).
 *
 * `lakeland` draws the next build's lesson header: a 56 px row
 * in the role tokens, with the same controls and behaviour.
 */
export function SessionStageBar({
  exit,
  progress,
  menu,
  lakeland = false,
}: {
  exit: ReactNode;
  progress: ReactNode;
  menu?: ReactNode;
  lakeland?: boolean;
}) {
  const classes = lakeland ? lakelandStyles : styles;
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent | KeyboardEvent) => {
      const el = details.current;
      if (!el?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        el.open = false;
        el.querySelector("summary")?.focus();
        return;
      }
      if (!el.contains(event.target as Node)) el.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <div className={classes.bar} data-stage-bar>
      <div className={classes.exit}>{exit}</div>
      <div className={classes.progress}>{progress}</div>
      {menu ? (
        <details ref={details} className={classes.menu}>
          <summary aria-label="More options" title="More options">
            {lakeland ? <LakelandMoreIcon /> : <span aria-hidden>⋯</span>}
          </summary>
          <div className={classes.menuPanel} role="group" aria-label="Session options">
            {menu}
          </div>
        </details>
      ) : (
        <span aria-hidden className={classes.spacer} />
      )}
    </div>
  );
}
