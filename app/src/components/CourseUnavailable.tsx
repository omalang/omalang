"use client";

import { useCallback, useEffect, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import {
  loadCourseAvailability,
  type CourseAvailability,
  type CourseUnavailableReason,
} from "@/lib/courseGatingLoader";

export function createAvailabilityCheck(
  load: (lang: LanguageCode) => Promise<CourseAvailability>
): { check(lang: LanguageCode): Promise<CourseAvailability> } {
  return {
    async check(lang) {
      try {
        return await load(lang);
      } catch {
        return { state: "course-unavailable", reason: "manifest" };
      }
    },
  };
}

export function useCourseAvailability(lang: LanguageCode | null): {
  availability: CourseAvailability | null;
  retry: () => void;
} {
  const [availability, setAvailability] = useState<CourseAvailability | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const retry = useCallback(() => setRetryToken((token) => token + 1), []);

  useEffect(() => {
    let cancelled = false;

    if (!lang) {
      setAvailability(null);
      return () => {
        cancelled = true;
      };
    }

    setAvailability(null);
    void createAvailabilityCheck(loadCourseAvailability)
      .check(lang)
      .then((next) => {
        if (!cancelled) setAvailability(next);
      });

    return () => {
      cancelled = true;
    };
  }, [lang, retryToken]);

  return { availability, retry };
}

export function CourseUnavailablePanel({
  reason,
  onRetry,
}: {
  reason: CourseUnavailableReason;
  onRetry: () => void;
}) {
  useEffect(() => {
    console.warn("course-unavailable", reason);
  }, [reason]);

  return (
    <section
      data-testid="course-unavailable"
      data-reason={reason}
      className="rounded-[28px] border border-(--color-grade-again)/30 bg-(--color-grade-again-bg) px-6 py-8"
    >
      <h2 className="text-xl font-extrabold">This course is unavailable</h2>
      <p className="mt-2 text-sm text-(--color-text-dim)">
        We couldn't load this course. Try again later.
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-5 min-h-[48px] rounded-2xl bg-(--color-surface) px-5 text-sm font-extrabold"
      >
        Try again
      </button>
    </section>
  );
}
