"use client";

import Link from "next/link";
import { ThemeIcon } from "@/components/ThemeIcon";
import { UkrainianTextRuns } from "./UkrainianTextRuns";
import {
  getStoredLearnCount,
  getStoredReviewCount,
  lessonLinkLanguage,
  type LessonMeta,
} from "@/lib/content";
import type { LessonCourseState } from "@/lib/courseState";
import {
  secondaryPathwaysForTheme,
  type PathwayPreview,
} from "@/lib/pathwayPreview";
import { buildSessionUrl } from "@/lib/sessionNavigation";
import { getStoredReviewMode } from "@/lib/settings";

/** A lesson row on a pathway page. */
export function LessonRow({
  lesson,
  preview,
  state,
  returnTo,
  canStart,
}: {
  lesson: LessonMeta;
  preview: PathwayPreview;
  state: LessonCourseState | undefined;
  returnTo: string;
  canStart: boolean;
}) {
  const secondary = secondaryPathwaysForTheme(preview, lesson.theme);
  const newCount = state ? state.labelCounts.new : 0;
  const learnCount = Math.min(getStoredLearnCount(), newCount);
  const storedReviewCount = getStoredReviewCount();
  const reviewCount =
    storedReviewCount === "all"
      ? "all"
      : Math.min(storedReviewCount, state?.dueCount ?? 0);
  const detailHref = `/library/${encodeURIComponent(lesson.id)}`;

  return (
    <li className="rounded-[22px] border border-(--color-border-hairline) bg-(--color-surface) p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-(--color-surface-raised) text-(--color-text-dim)">
          <ThemeIcon theme={lesson.theme} title={lesson.title} size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <Link href={detailHref} className="font-extrabold leading-tight text-(--color-text) hover:text-(--color-accent)">
            <UkrainianTextRuns text={lesson.title} language={lessonLinkLanguage(lesson.id)} />
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-(--color-text-faint)">
            <span>{state ? `${state.activeWordCount} words` : `${lesson.m.length} words`}</span>
            {state && <span>{state.labelCounts.known} known</span>}
            {secondary.length > 0 && (
              <span className="rounded-full bg-(--color-surface-raised) px-2 py-0.5 text-(--color-text-dim)">
                also in {secondary.map((pathway) => pathway.label).join(", ")}
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2 pl-13">
        <Link
          href={detailHref}
          className="inline-flex min-h-[44px] items-center rounded-xl px-3 text-xs font-bold text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)"
        >
          Lesson details
        </Link>
        {learnCount > 0 && !canStart && (
          <span className="inline-flex min-h-[44px] items-center px-3 text-xs font-semibold text-(--color-text-faint)">
            Opens as you progress
          </span>
        )}
        {learnCount > 0 && canStart && (
          <Link
            href={buildSessionUrl({
              lessonId: lesson.id,
              mode: "learn",
              count: learnCount,
              origin: "pathways",
              returnTo,
            })}
            className="inline-flex min-h-[44px] items-center rounded-xl bg-(--color-surface-raised) px-3 text-xs font-extrabold text-(--color-text)"
          >
            Learn {learnCount} new
          </Link>
        )}
        {state && state.dueCount > 0 && (
          <Link
            href={buildSessionUrl({
              lessonId: lesson.id,
              mode: "review",
              count: reviewCount,
              rmode: getStoredReviewMode(),
              origin: "pathways",
              returnTo,
            })}
            className="inline-flex min-h-[44px] items-center rounded-xl px-3 text-xs font-extrabold text-(--color-on-accent)"
            style={{ background: "var(--color-accent-gradient)" }}
          >
            Review {reviewCount === "all" ? state.dueCount : reviewCount} due
          </Link>
        )}
      </div>
    </li>
  );
}
