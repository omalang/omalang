"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { LessonMember } from "@/lib/content";
import { dueNids, filterReported, knownSet, stateByNid } from "@/lib/scheduler";
import { CompletionReturnLink } from "@/components/CompletionReturnLink";
import { CompletionActionGroup } from "@/components/CompletionActionGroup";
import {
  buildSessionCompletionActions,
  type ParsedSessionNavigation,
  type SessionCompletionAction,
  type SessionReviewMode,
} from "@/lib/sessionNavigation";
import { upNextLabel } from "@/lib/upcomingLessons";
import styles from "@/components/ForestStudy.module.css";

export interface RemainingScope {
  due: number;
  fresh: number;
  /** Lesson words whose four-way label is Known. */
  known: number;
  total: number;
}

interface SessionLocation {
  assign(href: string): void;
}

export function startNextLearningBatch(
  href: string,
  location: SessionLocation = window.location
): void {
  // A completed five-word batch often points to the exact URL already open.
  // Re-enter through a document navigation so the session loader takes a new
  // event snapshot instead of Next treating the same-route Link as a no-op.
  location.assign(href);
}

export interface SessionCompletionActionsProps {
  lessonId: string;
  members: LessonMember[];
  navigation: ParsedSessionNavigation;
  nextLessonId: string | null;
  nextLessonTitle?: string | null;
  learnCount: number;
  reviewMode: SessionReviewMode;
}

export const NEXT_NAME_STYLE = {
  display: "block",
  minWidth: 0,
  maxWidth: "100%",
  overflow: "hidden",
  whiteSpace: "nowrap",
  textOverflow: "ellipsis",
} as const;

export function NonActionNextLesson({
  nextLessonId,
  nextLessonTitle,
  actions,
}: Pick<SessionCompletionActionsProps, "nextLessonId" | "nextLessonTitle"> & {
  readonly actions: readonly SessionCompletionAction[];
}) {
  const label = nextLessonId && !actions.some((action) => action.kind === "next-lesson")
    ? upNextLabel(nextLessonTitle)
    : null;
  return label ? <p style={NEXT_NAME_STYLE}>{label}</p> : null;
}

export async function loadRemainingScope(members: LessonMember[]): Promise<RemainingScope> {
  const nids = (await filterReported(members)).map((member) => member.nid);
  const [due, gating, labels] = await Promise.all([dueNids(nids), knownSet(nids), stateByNid(nids)]);
  return {
    due: due.length,
    fresh: nids.length - gating.size,
    known: nids.filter((nid) => labels.get(nid) === "known").length,
    total: nids.length,
  };
}

/**
 * A lesson session's next steps: the return action first, then more reviews,
 * more new words or the next lesson, as far as the lesson has them.
 */
export function useSessionCompletionActions({
  lessonId,
  members,
  navigation,
  nextLessonId,
  nextLessonTitle = null,
  learnCount,
  reviewMode,
}: SessionCompletionActionsProps): { remaining: RemainingScope | null; actions: SessionCompletionAction[] } {
  const [remaining, setRemaining] = useState<RemainingScope | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (navigation.scope === "practice") {
      setRemaining({ due: 0, fresh: 0, known: 0, total: 0 });
      return () => {
        cancelled = true;
      };
    }

    void loadRemainingScope(members).then((scope) => { if (!cancelled) setRemaining(scope); }).catch(() => { if (!cancelled) setRemaining({ due: 0, fresh: 0, known: 0, total: 0 }); });

    return () => {
      cancelled = true;
    };
  }, [members, navigation.scope]);

  const actions = useMemo(
    () =>
      buildSessionCompletionActions({
        lessonId,
        navigation,
        dueRemaining: remaining?.due ?? 0,
        newRemaining: remaining?.fresh ?? 0,
        nextLessonId,
        nextLessonTitle,
        learnCount,
        reviewMode,
      }),
    [
      lessonId,
      navigation,
      remaining,
      nextLessonId,
      nextLessonTitle,
      learnCount,
      reviewMode,
    ]
  );

  return { remaining, actions };
}

export function RemainingLine({ remaining }: { remaining: RemainingScope }) {
  return (
    <p className="text-sm font-medium text-(--color-text-dim)">
      <b className="text-(--color-text)">{remaining.known} of {remaining.total} words known</b>
      {" "}in this lesson
    </p>
  );
}

export function SessionCompletionActions(props: SessionCompletionActionsProps) {
  const { navigation } = props;
  const { remaining, actions } = useSessionCompletionActions(props);

  return (
    <div className={`${styles.completionActions} flex w-full flex-col gap-3`}>
      {remaining && navigation.scope !== "practice" && remaining.total > 0 && (
        <RemainingLine remaining={remaining} />
      )}
      {navigation.scope === "practice" && (
        <p className="text-sm font-semibold text-(--color-text-dim)">
          Practice complete. Your schedule is unchanged.
        </p>
      )}
      <NonActionNextLesson
        nextLessonId={props.nextLessonId}
        nextLessonTitle={props.nextLessonTitle}
        actions={actions}
      />
      <CompletionActionGroup className="completion-actions flex w-full flex-col gap-2">
        {actions.map((action) =>
          // The RETURN action is the completion CTA, whatever its
          // origin-dependent label happens to be. Enter activates it because
          // it is focused, not because anything matches on its copy.
          action.kind === "return" ? (
            <CompletionReturnLink
              key={action.kind}
              href={action.href}
              label={action.label}
              className={`${styles.completionPrimary} min-h-[44px] rounded-2xl px-5 py-2.5 text-sm font-extrabold leading-6 text-(--color-on-accent)`}
              style={{ background: "var(--color-accent-gradient)" }}
            />
          ) : action.kind === "learn-more" ? (
            <button
              key={action.kind}
              type="button"
              onClick={() => startNextLearningBatch(action.href)}
              className={`${styles.completionSecondary} min-h-[44px] rounded-2xl border border-(--color-border-hairline) bg-(--color-surface) px-5 py-2.5 text-left text-sm font-extrabold leading-6 text-(--color-text) transition-colors hover:bg-(--color-surface-raised)`}
            >
              {action.label}
            </button>
          ) : (
            <Link
              key={action.kind}
              href={action.href}
              className={`${styles.completionSecondary} min-h-[44px] rounded-2xl border border-(--color-border-hairline) bg-(--color-surface) px-5 py-2.5 text-sm font-extrabold leading-6 text-(--color-text) transition-colors hover:bg-(--color-surface-raised)`}
            >
              <span style={action.kind === "next-lesson" ? NEXT_NAME_STYLE : undefined}>{action.label}</span>
            </Link>
          )
        )}
      </CompletionActionGroup>
    </div>
  );
}
