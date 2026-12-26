"use client";

import Link from "next/link";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { LakeMarker } from "@/components/lakeland/LakeMarker";
import { LakeVignette } from "@/components/lakeland/LakeVignette";
import { UnlockEmblem } from "@/components/lakeland/UnlockEmblem";
import type { UnlockEmblemKind } from "@/components/lakeland/emblemKinds";
import { Scene } from "@/components/scene/Scene";
import {
  LAKE_LABEL_X,
  MARKER,
  MOTIF,
  SQUARE_LOOKS_LAKE,
  STORYBOOK_LAKE,
  TRAIL_WIDTH,
  trailLayout,
  trailMotifs,
  type LabelHeights,
} from "./trailLayout";
import { aheadStepOpen, trailStepCopy } from "./trailStepCopy";
import { TrailNode } from "./TrailNode";
import { useShownLookFamily } from "@/hooks/useAppearance";
import styles from "./lakeTrail.module.css";

/** What the trail shows, already worded from the learner's data. */
export interface TrailSceneView {
  readonly firstNumber?: number | null;
  /** The last lake reached, heading the stretch. */
  readonly last: { readonly index: number; readonly line: string; readonly revisit: string | null } | null;
  /** Lessons completed since that lake, oldest first; a null title is drawn unlabelled. */
  readonly done: readonly { readonly id: string; readonly title: string | null }[];
  /** No summary row: meta is null and the label is only "you are here". */
  readonly current: { readonly id: string; readonly title: string; readonly meta: string | null } | null;
  /** Steps between the current lesson and the next lake. */
  readonly ahead: number;
  /** Titles for the first three steps; null leaves a position unlabelled. */
  readonly aheadTitles?: readonly (string | null)[];
  /** The lessons ahead can be started already: no padlock, and their names open them. */
  readonly aheadOpen?: boolean;
  /** Ids for the first three steps, when they are open. */
  readonly aheadIds?: readonly (string | null)[];
  /** The current lesson's pathway by name; null in Foundations. */
  readonly pathway?: string | null;
  readonly next: {
    readonly index: number;
    /** "3 lessons to the lake". */
    readonly remaining: string;
    readonly unlocks: readonly { readonly kind: UnlockEmblemKind | null; readonly text: string }[];
  } | null;
  /** "Lake 4 · at 20 lessons". */
  readonly later: string | null;
}

/**
 * Label heights in the frame's units, measured after every render: text
 * keeps its size while the drawing scales, and a long title may wrap.
 */
function useMeasuredLabels(box: RefObject<HTMLDivElement | null>): LabelHeights {
  const [heights, setHeights] = useState<Record<string, number>>({});
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const labels = [...root.querySelectorAll<HTMLElement>("[data-trail-label]")];
    const measure = () => {
      const width = root.getBoundingClientRect().width;
      if (!width) return;
      const scale = TRAIL_WIDTH / width;
      const next: Record<string, number> = {};
      for (const label of labels) next[label.dataset.trailLabel!] = Math.ceil(label.getBoundingClientRect().height * scale);
      setHeights((previous) => {
        const keys = Object.keys(next);
        return keys.length === Object.keys(previous).length && keys.every((key) => previous[key] === next[key]) ? previous : next;
      });
    };
    let active = true;
    measure();
    if (document.fonts && document.fonts.status !== "loaded") {
      void document.fonts.ready.then(() => { if (active) measure(); });
    }
    if (typeof ResizeObserver === "undefined") return () => { active = false; };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const label of labels) observer.observe(label);
    return () => { active = false; observer.disconnect(); };
  });
  return heights;
}

/** Where "you are here" sits when the trail opens: this far down the viewport, in its lower middle. */
export const HERE_AT = 0.6;

/**
 * The trail climbs from the foot of the page, so it opens with the learner's
 * place in view: the page is put where "you are here" is at HERE_AT of the
 * viewport, in the layout pass that makes the trail's final layout, so the
 * first paint already has it (a jump, never an animation: nothing to reduce,
 * nothing to shift). The place is held while the labels settle, until the
 * learner scrolls, touches or presses a key; after that the page is theirs.
 */
function useOpenAtHere(box: RefObject<HTMLDivElement | null>, hereY: number | null, height: number, ready: boolean) {
  const following = useRef(true);
  useEffect(() => {
    const stop = () => {
      following.current = false;
    };
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const type of events) window.addEventListener(type, stop, { passive: true });
    return () => {
      for (const type of events) window.removeEventListener(type, stop);
    };
  }, []);
  useLayoutEffect(() => {
    const root = box.current;
    if (!ready || hereY === null || !root) return;
    const place = () => {
      if (!following.current) return;
      const rect = root.getBoundingClientRect();
      const delta = rect.top + (hereY / height) * rect.height - window.innerHeight * HERE_AT;
      if (Math.abs(delta) >= 1) window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
    };
    place();
    // The router scrolls a new page to its top when it mounts, just after this pass if the trail came with the page
    // (progress already known). Once more before the frame is painted, so the first paint is still in place.
    const frame = requestAnimationFrame(place);
    return () => cancelAnimationFrame(frame);
  });
}


/**
 * The trail with its lakes (frame 3m): the last lake reached, the lessons
 * since, the one the learner is on, a step for each lesson still to the next
 * lake, and the lake after it. Art is decorative; the labels are the list.
 */
export function LakeTrailScene({ view, labelledBy, lessonHref }: {
  view: TrailSceneView;
  labelledBy?: string;
  /** Where a step opens; null leaves it unlinked. An open lesson ahead opens as a done one: its page has the Learn button. */
  lessonHref?: (lessonId: string, kind: "done" | "current") => string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const measured = useMeasuredLabels(box);
  const aheadLabels = Array.from(
    { length: Math.min(3, view.ahead) },
    (_, i) => view.aheadTitles?.[i] ?? null,
  );
  const copy = trailStepCopy(view);
  const lake = useShownLookFamily() === "storybook" ? STORYBOOK_LAKE : SQUARE_LOOKS_LAKE;
  const layout = trailLayout(
    {
      last: view.last !== null,
      done: view.done.length,
      current: view.current !== null,
      ahead: view.ahead,
      aheadLabels: aheadLabels.map(Boolean),
      next: view.next !== null,
      later: view.later !== null,
    },
    measured,
    lake
  );
  const height = layout.height;
  // The place to show: the current lesson, else the furthest step made, else the lake it began at.
  const here = layout.steps.find((step) => step.kind === "current") ?? layout.steps[layout.steps.length - 1];
  useOpenAtHere(box, here?.y ?? layout.next?.y ?? layout.last?.y ?? null, height, Object.keys(measured).length > 0);
  const at = (x: number, y: number): CSSProperties => ({ left: `${(x / TRAIL_WIDTH) * 100}%`, top: `${(y / height) * 100}%` });
  const wide = (width: number): CSSProperties => ({ width: `${(width / TRAIL_WIDTH) * 100}%` });
  const hrefOf = (id: string | null | undefined, kind: "done" | "current") => (id && lessonHref ? lessonHref(id, kind) : null);
  const motifs = trailMotifs(layout.steps);
  /** A label on a motif's row stops short of the motif (lakeTrail.module.css). */
  const withMotif = (step: number) => (motifs.some((motif) => motif.step === step) ? "" : undefined);

  return (
    <div ref={box} className={styles.trail} style={{ aspectRatio: `${TRAIL_WIDTH} / ${height}` }} data-lake-trail>
      {/* Drawn in order: the footpath, then the lakes over its ends: the reached lake hides where the path starts behind its far shore, the next lake takes the path in at its inlet. */}
      <svg className={`lk-art ${styles.art}`} viewBox={`0 0 ${TRAIL_WIDTH} ${height}`} aria-hidden="true" focusable="false">
        {layout.ribbon && (
          <>
            <path d={layout.ribbon} className={styles.pathEdge} />
            <path d={layout.ribbon} className={styles.pathBody} />
          </>
        )}
        {layout.walked && <path d={layout.walked} className={styles.walked} />}
        {layout.remaining && <path d={layout.remaining} className={styles.remaining} />}

      </svg>
      {layout.last && view.last && (view.last.revisit ? (
        <Link href={view.last.revisit} tabIndex={-1} aria-hidden="true" className={styles.vignette} style={{ ...at(layout.last.x, layout.last.y), ...wide(lake.width) }} data-trail-lake={view.last.index}>
          <LakeVignette state="reached" width="100%" />
        </Link>
      ) : (
        <div className={styles.vignette} style={{ ...at(layout.last.x, layout.last.y), ...wide(lake.width) }} data-trail-lake={view.last.index}>
          <LakeVignette state="reached" width="100%" />
        </div>
      ))}
      {layout.next && view.next && (
        <div className={styles.vignette} style={{ ...at(layout.next.x, layout.next.y), ...wide(lake.width) }} data-trail-lake={view.next.index}>
          <LakeVignette state="ahead" fx={!view.last} width="100%" />
        </div>
      )}
      {layout.later && (
        <>
          <svg className={styles.art} viewBox={`0 0 ${TRAIL_WIDTH} ${height}`} aria-hidden="true" focusable="false">
            <path d={layout.onward} className={styles.onward} />
            <path d={layout.onwardFromSquare} className={`${styles.onward} ${styles.onwardFromSquare}`} />
          </svg>
          <LakeMarker state="ahead" className={styles.marker} style={{ ...at(layout.later.x, layout.later.y), ...wide(MARKER.width) }} />
        </>
      )}

      {/* Motifs of the course language's place, at the end of every other row. Decoration. */}
      {motifs.map((motif) => (
        <Scene
          key={motif.n}
          place="trail"
          form={`motif-${motif.n}`}
          className={styles.motif}
          style={{ ...at(motif.x, motif.y), ...wide(MOTIF.size) }}
        />
      ))}

      {layout.steps.map((step, i) => {
        const ahead = i - view.done.length - (view.current ? 1 : 0);
        const opens = step.kind === "done" ? hrefOf(view.done[i]?.id, "done") : step.kind === "current" ? hrefOf(view.current?.id, "current")
          : hrefOf(view.aheadIds?.[ahead], "done");
        return (
          <Fragment key={i}>
            <TrailNode kind={step.kind} open={step.kind === "ahead" && aheadStepOpen(view, ahead)} style={at(step.x, step.y)} />
            {/* The art's tap target; the label's link below is the one in the tab order. */}
            {opens && (
              <Link href={opens} tabIndex={-1} aria-hidden="true" className={`${styles.nodeLink} ${step.kind === "current" ? styles.nodeLinkHere : ""}`} style={at(step.x, step.y)} data-trail-node-link={step.kind} />
            )}
          </Fragment>
        );
      })}
      {layout.next && (
        // LakeShape.entry in trailLayout.ts: where the path meets the next lake.
        <TrailNode kind="checkpoint" style={at(layout.next.x + lake.entry.dx, layout.next.y + lake.entry.dy)} />
      )}
      {/* The square looks hide the lakes: the reached checkpoint and the later one have a square instead. */}
      {layout.last && <TrailNode kind="reached" style={at(layout.last.x + 100, layout.last.y + 40)} />}
      {layout.later && <TrailNode kind="later" style={at(layout.later.x + 24, layout.later.y + 12)} />}

      <ol className={styles.labels} aria-labelledby={labelledBy}>
        {layout.last && view.last && (
          <li className={styles.label} style={at(LAKE_LABEL_X, layout.last.y + lake.labelDy)} data-trail-label="last">
            <p className={styles.lakeName}>Checkpoint {view.last.index}</p>
            <p className={styles.lakeLine}>{view.last.line}</p>
            {view.last.revisit && (
              <Link href={view.last.revisit} className={`${styles.textButton} ${styles.revisit}`}>
                Revisit<span className="sr-only"> checkpoint {view.last.index}</span>
              </Link>
            )}
          </li>
        )}
        {view.done.map((lesson, i) => {
          const step = layout.steps[i];
          const opens = hrefOf(lesson.id, "done");
          return step?.label && lesson.title !== null ? (
            <li key={lesson.id} className={styles.label} style={at(step.label.x, step.label.y)} data-trail-label={`step:${i}`} data-trail-motif-row={withMotif(i)}>
              <p className={styles.stepTitle}>
                {opens ? <Link href={opens} className={styles.stepLink}>{lesson.title}</Link> : lesson.title}
                <span className="sr-only">, done</span>
              </p>
              <p className={styles.stepStatus}>{copy.done(i)}</p>
            </li>
          ) : null;
        })}
        {view.current && layout.steps[view.done.length]?.label && (
          <li
            className={styles.label}
            style={at(layout.steps[view.done.length].label!.x, layout.steps[view.done.length].label!.y)}
            data-trail-label={`step:${view.done.length}`}
            data-trail-motif-row={withMotif(view.done.length)}
            aria-current="step"
          >
            <p className={styles.hereTitle}>
              {hrefOf(view.current.id, "current") ? <Link href={hrefOf(view.current.id, "current")!} className={styles.stepLink} data-trail-here-link>{view.current.title}</Link> : view.current.title}
            </p>
            <p className={styles.hereMeta}>{copy.current}</p>
          </li>
        )}
        {aheadLabels.map((title, i) => {
          if (title === null) return null;
          const index = view.done.length + (view.current ? 1 : 0) + i;
          const step = layout.steps[index];
          const opens = hrefOf(view.aheadIds?.[i], "done");
          return step?.label ? (
            <li key={`ahead:${i}`} className={styles.label}
              style={at(step.label.x, step.label.y)} data-ahead-label="" data-trail-label={`step:${index}`} data-trail-motif-row={withMotif(index)}>
              <p className={styles.stepTitle}>{opens ? <Link href={opens} className={styles.stepLink}>{title}</Link> : title}</p>
              <p className={styles.stepStatus}>{copy.ahead(index, aheadStepOpen(view, i))}</p>
            </li>
          ) : null;
        })}
        {layout.next && view.next && (
          <li className={styles.label} style={at(LAKE_LABEL_X, layout.next.y + lake.labelDy)} data-trail-label="next">
            <p className={styles.lakeName}>Checkpoint {view.next.index}</p>
            <p className={styles.lakeRemaining}>{view.next.remaining}</p>
            {view.next.unlocks.map((unlock) => (
              <p key={unlock.text} className={styles.opens}>
                {unlock.kind && <UnlockEmblem kind={unlock.kind} silhouette size={26} />}
                <span>{unlock.text}</span>
              </p>
            ))}
          </li>
        )}
        {layout.later && view.later && (
          <li className={styles.label} data-trail-label="later" style={at(MARKER.labelX, layout.later.y + MARKER.labelDy)}>
            <p className={styles.laterLine}>{view.later}</p>
          </li>
        )}
      </ol>
    </div>
  );
}
