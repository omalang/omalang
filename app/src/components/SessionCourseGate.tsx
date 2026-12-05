"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { getStoredLanguage, isDailySessionId, sessionLanguageOf } from "@/lib/content";
import { gatingPathwayLabels, useCourseGating, useLearningMode } from "@/lib/courseGatingState";
import { guidedBuildEnabled } from "@/lib/guidedFlag";
import { guidedGateLessonId } from "@/lib/guidedLessonChoice";
import { courseSessionGating } from "@/lib/learningMode";
import { sessionAllowedByGating } from "@/lib/courseGatingSession";
import type { GatingEvaluation } from "@/lib/courseGating";
import { lessonLockReason, lockCopy } from "@/lib/lockReasons";
import { useNextBuild } from "@/hooks/useNextBuild";
import { patternPlayParam } from "@/lib/nonGuidedGrammar";
import { hasSavedPlace } from "@/lib/sessionCheckpointRuntime";
import {
  getSessionReturnTarget,
  parseSessionNavigation,
  type SessionReturnTarget,
} from "@/lib/sessionNavigation";
import { CourseUnavailablePanel, useCourseAvailability } from "./CourseUnavailable";
import { GuestStudyEntry } from "./GuestStudyEntry";
import { LakelandSessionLoading } from "./LakelandSessionViews";
import { SavedPlaceOffline } from "./SavedPlaceOffline";
import { SessionEndContext, type SessionEndContextValue } from "./SessionEndContext";

export function savedPlaceCheckNeeded(input: {
  availability: { state: string } | null;
  online: boolean;
}): boolean {
  return input.availability?.state === "course-unavailable" && !input.online;
}

/** Used when the gating state cannot be read: reviews run, learning does not. */
const NOTHING_STARTABLE = { canStart: () => false } as unknown as GatingEvaluation;

/**
 * Unlock cascade §5.1: a learn session whose lesson cannot be started
 * redirects to Home. The decision is taken once per session URL, so progress
 * made inside the session never ends it.
 *
 * The same evaluation fixes the lakes no device had shown when the session
 * began (SessionEndContext): only a lake recorded after that hands the session
 * end over to the lake moment.
 */
export function SessionCourseGateInner({
  lessonId,
  params,
  children,
}: {
  lessonId: string;
  params: Pick<URLSearchParams, "get" | "getAll" | "toString">;
  children: ReactNode;
}) {
  const router = useRouter();
  const [language] = useState(() => sessionLanguageOf(lessonId) ?? getStoredLanguage());
  const { availability, retry } = useCourseAvailability(language);
  // r5: the learning mode sets owner mode. Until it is decided
  // nothing is evaluated (lang null), so a session is never refused and sent
  // Home before an owner's test view is known; it shows "Loading…" meanwhile.
  const gatingInput = courseSessionGating(language, useLearningMode(language));
  const nextBuild = useNextBuild();
  const sessionKey = `${lessonId}?${params.toString()}`;
  // Decided once per session URL: no re-evaluation of the whole course after each step's
  // events, and a fresh one when a client navigation opens another session (B-01).
  const { state, error } = useCourseGating(gatingInput.lang, gatingInput.owner, { once: true, session: sessionKey });
  const [savedPlace, setSavedPlace] = useState<"checking" | "saved" | "none">("none");
  // A launch that names a Pattern has that Pattern's slot as its saved place, and no other.
  const pattern = patternPlayParam(params);
  const [decision, setDecision] = useState<
    { key: string; allowed: boolean; unseenLakes: ReadonlySet<string> | null } | null
  >(null);
  // F3-5b: a Guided lesson's bare deep link is decided on under the course's id, as its
  // qualified link is. With the Guided switch off the route's id is decided on, as before.
  const [guidedGate, setGuidedGate] = useState<{ key: string; id: string } | null>(null);
  useEffect(() => {
    if (!guidedBuildEnabled() || guidedGate?.key === sessionKey) return;
    let cancelled = false;
    void guidedGateLessonId(language, lessonId, parseSessionNavigation(params)).then((id) => {
      if (!cancelled) setGuidedGate({ key: sessionKey, id });
    });
    return () => {
      cancelled = true;
    };
  }, [guidedGate, language, lessonId, params, sessionKey]);
  const gateLessonId = !guidedBuildEnabled() ? lessonId : guidedGate?.key === sessionKey ? guidedGate.id : null;

  useEffect(() => {
    if (decision?.key === sessionKey) return;
    if (gateLessonId === null) return;
    if (!availability) return;
    if (availability.state === "course-unavailable") return;
    if (!state && !error) return;
    const allowed = sessionAllowedByGating({
      lessonId: gateLessonId,
      params,
      evaluation: state ? state.evaluation : NOTHING_STARTABLE,
      index: state?.index ?? { lessons: [] },
    });
    setDecision({
      key: sessionKey,
      allowed,
      unseenLakes: state ? new Set((state.lakes?.unseen ?? []).map((reward) => reward.key)) : null,
    });
    if (!allowed) router.replace("/");
  }, [availability, decision, error, gateLessonId, params, router, sessionKey, state]);

  useEffect(() => {
    let cancelled = false;
    if (!savedPlaceCheckNeeded({ availability, online: navigator.onLine })) {
      setSavedPlace("none");
      return () => {
        cancelled = true;
      };
    }
    setSavedPlace("checking");
    void hasSavedPlace({ language, lessonId, pattern }).then((saved) => {
      if (!cancelled) setSavedPlace(saved ? "saved" : "none");
    });
    return () => {
      cancelled = true;
    };
  }, [availability, language, lessonId, pattern]);

  const unseenLakes = decision?.key === sessionKey ? decision.unseenLakes : null;
  const sessionEnd = useMemo<SessionEndContextValue>(
    () => ({ nextBuild, unseenLakesAtStart: unseenLakes }),
    [nextBuild, unseenLakes]
  );

  if (savedPlace === "saved") {
    const target: SessionReturnTarget = isDailySessionId(lessonId)
      ? { origin: "home", href: "/", label: "Return to Home" }
      : getSessionReturnTarget(parseSessionNavigation(params), lessonId);
    return <SavedPlaceOffline target={target} />;
  }

  if (savedPlace === "checking") {
    if (nextBuild) return <LakelandSessionLoading text="Loading…" />;
    return <p className="p-8 text-sm text-(--color-text-dim)">Loading…</p>;
  }

  if (availability?.state === "course-unavailable") {
    return (
      <main className="mx-auto w-full max-w-md px-4 py-8">
        <CourseUnavailablePanel reason={availability.reason} onRetry={retry} />
      </main>
    );
  }

  if (decision?.key !== sessionKey) {
    if (nextBuild) return <LakelandSessionLoading text="Loading…" />;
    return <p className="p-8 text-sm text-(--color-text-dim)">Loading…</p>;
  }
  if (!decision.allowed) {
    const labels = gatingPathwayLabels(state?.gating ?? null);
    const opens = lockCopy(
      lessonLockReason({ state, failed: error, lessonId: gateLessonId ?? lessonId }) ?? { kind: "not-scheduled" },
      labels,
    ).line;
    if (nextBuild) return <LakelandSessionLoading text={`${opens} Returning Home…`} />;
    return (
      <p className="p-8 text-sm text-(--color-text-dim)">
        {opens} Returning Home…
      </p>
    );
  }
  return <SessionEndContext.Provider value={sessionEnd}>{children}</SessionEndContext.Provider>;
}

export function SessionCourseGate(props: { lessonId: string; params: Pick<URLSearchParams, "get" | "getAll" | "toString">; children: ReactNode }) {
  return (
    <GuestStudyEntry entry={`session:${props.lessonId}?${props.params.toString()}`} requested={sessionLanguageOf(props.lessonId)}>
      <SessionCourseGateInner {...props} />
    </GuestStudyEntry>
  );
}
