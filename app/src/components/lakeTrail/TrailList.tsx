import Link from "next/link";
import type { ReactNode } from "react";
import type { TrailSceneView } from "./LakeTrailScene";
import { TrailNode, type TrailNodeKind } from "./TrailNode";
import { aheadStepOpen, trailStepCopy } from "./trailStepCopy";
import styles from "./lakeTrail.module.css";

/**
 * One row: the map's own square in small, then the text.
 * The square is silent, the text says the same. A row's one link covers the
 * whole row (.list .stepLink). A row of one small line is centred.
 */
function Row({ item, square, open, line = false, here = false, children }: {
  item: string;
  square?: TrailNodeKind;
  open?: boolean;
  line?: boolean;
  here?: boolean;
  children: ReactNode;
}) {
  return (
    <li className={line ? `${styles.listItem} ${styles.listLine}` : styles.listItem} data-trail-list-item={item} aria-current={here ? "step" : undefined}>
      {square && <TrailNode kind={square} open={open} />}
      <div className={styles.listText}>{children}</div>
    </li>
  );
}

/** The Trail as a list, in the look's list form (data-look-list, app/appearance/look-*.css). */
export function TrailList({ view, labelledBy, lessonHref }: {
  view: TrailSceneView;
  labelledBy: string;
  lessonHref: (lessonId: string, kind: "done" | "current") => string | null;
}) {
  const { last, done, current, next } = view;
  const copy = trailStepCopy(view);
  const ahead = view.aheadTitles?.slice(0, Math.min(3, view.ahead)) ?? [];
  const more = view.ahead - ahead.filter(Boolean).length;
  const unnamed = done.filter(step => step.title === null).length;
  const firstUnnamed = done.findIndex(step => step.title === null);
  const title = (id: string | null | undefined, text: string, kind: "done" | "current") => {
    const href = id ? lessonHref(id, kind) : null;
    return (
      <p className={styles.listTitle}>
        {href ? <Link className={styles.stepLink} href={href}>{text}</Link> : text}
      </p>
    );
  };
  return (
    <ol className={styles.list} aria-labelledby={labelledBy} data-trail-list="" data-look-list="">
      {last && (
        <Row item="last" square="checkpoint">
          <p className={styles.listTitle}>Checkpoint {last.index}<span className="sr-only">, reached</span></p>
          <p className={styles.stepStatus}>{last.line}</p>
          {last.revisit && <p className={styles.listAction}><Link className={styles.stepLink} href={last.revisit}>
            Revisit<span className="sr-only"> checkpoint {last.index}</span>
          </Link></p>}
        </Row>
      )}
      {done.map((step, i) => {
        const fold = step.title === null && view.firstNumber == null;
        if (fold && i !== firstUnnamed) return null;
        return (
          <Row key={step.id} item="done" square="done" line={step.title === null}>
            {step.title !== null && title(step.id, step.title, "done")}
            <p className={styles.stepStatus}>
              {fold ? `${unnamed} ${unnamed === 1 ? "lesson" : "lessons"} done` : copy.done(i)}
            </p>
          </Row>
        );
      })}
      {current && (
        <Row item="current" square="current" here>
          {title(current.id, current.title, "current")}
          <p className={styles.stepStatus}>{copy.current}</p>
        </Row>
      )}
      {ahead.map((text, j) => text && (
        <Row key={j} item="ahead" square="ahead" open={aheadStepOpen(view, j)}>
          {title(view.aheadIds?.[j], text, "done")}
          <p className={styles.stepStatus}>{copy.ahead(done.length + (current ? 1 : 0) + j, aheadStepOpen(view, j))}</p>
        </Row>
      ))}
      {more > 0 && (
        <Row item="more" line>
          <p className={styles.stepStatus}>
            {more} more {more === 1 ? "lesson" : "lessons"} {next ? `before checkpoint ${next.index}` : "ahead"}
          </p>
        </Row>
      )}
      {next && (
        <Row item="next" square="checkpoint">
          <p className={styles.listTitle}>Checkpoint {next.index}</p>
          <p className={styles.stepStatus}>{next.remaining}</p>
          {next.unlocks.map(({ text }) => <p key={text} className={styles.stepStatus}>{text}</p>)}
        </Row>
      )}
      {view.later && (
        <Row item="later" square="checkpoint" line>
          <p className={styles.stepStatus}>{view.later}</p>
        </Row>
      )}
    </ol>
  );
}
