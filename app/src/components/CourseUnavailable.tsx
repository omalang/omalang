"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOnline } from "@/hooks/useOnline";
import type { LanguageCode } from "@/lib/content";
import {
  loadCourseAvailability,
  type CourseAvailability,
  type CourseUnavailableReason,
} from "@/lib/courseGatingLoader";
import { LOAD_FAILED_LINE, TRY_AGAIN } from "@/lib/learnerTerms";
import { NoticeCard, type NoticeAction } from "./NoticeCard";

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
  what = "the course",
  second,
}: {
  reason: CourseUnavailableReason;
  onRetry: () => void;
  /** What the learner opened. */
  what?: "the course" | "this lesson";
  /** Inside a lesson: the way out, under Try again. */
  second?: NoticeAction;
}) {
  useEffect(() => {
    console.warn("course-unavailable", reason);
  }, [reason]);

  // Back online, ask again by itself: once for each return, and only for a box
  // that was standing while offline. One that fails online stays as it is.
  const online = useOnline();
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) wasOffline.current = true;
    else if (wasOffline.current) {
      wasOffline.current = false;
      onRetry();
    }
  }, [online, onRetry]);

  return (
    <NoticeCard
      data-testid="course-unavailable"
      data-reason={reason}
      role="alert"
      title={online ? `Couldn’t load ${what}` : "You’re offline"}
      line={online
        ? LOAD_FAILED_LINE
        : "What you learned is saved on this device. This page comes back with the connection."}
      primary={{ label: TRY_AGAIN, onClick: onRetry }}
      second={second}
    />
  );
}
