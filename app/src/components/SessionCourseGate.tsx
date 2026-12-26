"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  getStoredLanguage,
  isCustomSessionId,
  isDailySessionId,
  isReadingSessionId,
  isUnitLearnSessionId,
  isUnitSessionId,
  isVirtualSessionId,
  lessonLinkLanguage,
  type LanguageCode,
} from "@/lib/content";
import { gatingPathwayLabels, useCourseGating, useLearningMode, type CourseGatingState } from "@/lib/courseGatingState";
import { guidedBuildEnabled } from "@/lib/guidedFlag";
import { guidedLaunchLessonId } from "@/lib/guidedLaunchLessonId";
import { PRODUCT } from "@/lib/product";
import { guidedGateLessonId } from "@/lib/guidedLessonChoice";
import { courseSessionGating } from "@/lib/learningMode";
import { sessionAllowedByGating } from "@/lib/courseGatingSession";
import type { GatingEvaluation } from "@/lib/courseGating";
import { writeLastPathway } from "@/lib/lastPathway";
import { lessonLockReason, lockCopy } from "@/lib/lockReasons";
import { useNextBuild } from "@/hooks/useNextBuild";
import { patternPlayParam } from "@/lib/nonGuidedGrammar";
import { hasSavedPlace } from "@/lib/sessionCheckpointRuntime";
import {
  getSessionReturnTarget,
  parseSessionNavigation,
  type SessionReturnTarget,
} from "@/lib/sessionNavigation";
import { takeLessonOneLaunch } from "@/lib/lessonOne";
import { CourseUnavailablePanel, useCourseAvailability } from "./CourseUnavailable";
import { GuestStudyEntry } from "./GuestStudyEntry";
import { LakelandSessionLoading, LakelandSessionNotice } from "./LakelandSessionViews";
import { SavedPlaceOffline } from "./SavedPlaceOffline";
import { SessionExitControl } from "./SessionExitControl";
import { SessionEndContext, type SessionEndContextValue } from "./SessionEndContext";

export function savedPlaceCheckNeeded(input: {
  availability: { state: string } | null;
  online: boolean;
}): boolean {
  return input.availability?.state === "course-unavailable" && !input.online;
}

/** The pathway of a session that opens one lesson to learn; undefined for every other session. */
export function learnedPathway(input: {
  lessonId: string;
  gateLessonId: string;
  params: Pick<URLSearchParams, "get" | "getAll">;
  state: Pick<CourseGatingState, "gating" | "evaluation">;
}): string | undefined {
  const { lessonId, gateLessonId, params, state } = input;
  if (patternPlayParam(params) !== null || params.get("mode") === "review" || params.get("scope") === "practice") return;
  if (isDailySessionId(lessonId) || isUnitSessionId(lessonId) || isUnitLearnSessionId(lessonId) ||
    isCustomSessionId(lessonId) || isReadingSessionId(lessonId)) return;
  const named = parseSessionNavigation(params).pathwayId;
  return state.gating?.pathways.some((pathway) => pathway.id === named && pathway.walk.includes(gateLessonId))
    ? named
    : state.evaluation?.pathwayOf?.(gateLessonId);
}

const HOME: SessionReturnTarget = { origin: "home", href: "/", label: "Return to Home" };

/** Where a session that has not begun leads back to: the way out of every wait here. */
export function sessionWaitTarget(lessonId: string, params: Pick<URLSearchParams, "get" | "getAll">): SessionReturnTarget {
  return isDailySessionId(lessonId)
    ? HOME
    : getSessionReturnTarget(parseSessionNavigation(params), lessonId);
}

/** A lesson that can't load: the lesson's header with its ×, then the card. */
function SessionUnavailable({ target, nextBuild, children }: { target: SessionReturnTarget; nextBuild: boolean; children: ReactNode }) {
  if (nextBuild) {
    return <LakelandSessionNotice exit={<SessionExitControl target={target} variant="lakeland" />}>{children}</LakelandSessionNotice>;
  }
  return (
    <main className="mx-auto w-full max-w-md px-4 py-8">
      <SessionExitControl target={target} />
      {children}
    </main>
  );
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
  const [language] = useState(() => lessonLinkLanguage(lessonId) ?? getStoredLanguage());
  const { availability, retry: retryCourse } = useCourseAvailability(language);
  // Try again asks anew what may start, too: the failed answer from the first try would send the learner Home.
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setAttempt((n) => n + 1);
    retryCourse();
  };
  // The learning mode sets owner mode. Until it is decided
  // nothing is evaluated (lang null), so a session is never refused and sent
  // Home before an owner's test view is known; it shows "Loading…" meanwhile.
  const gatingInput = courseSessionGating(language, useLearningMode(language));
  const nextBuild = useNextBuild();
  const sessionKey = `${lessonId}?${params.toString()}`;
  // Decided once per session URL: no re-evaluation of the whole course after each step's
  // events, and a fresh one when a client navigation opens another session.
  const { state, error } = useCourseGating(gatingInput.lang, gatingInput.owner, { once: true, session: attempt ? `${sessionKey}#${attempt}` : sessionKey });
  const [savedPlace, setSavedPlace] = useState<"checking" | "saved" | "none">("none");
  // A launch that names a Pattern has that Pattern's slot as its saved place, and no other.
  const pattern = patternPlayParam(params);
  const [decision, setDecision] = useState<
    { key: string; allowed: boolean; unseenLakes: ReadonlySet<string> | null; frontierAtStart: number | null } | null
  >(null);
  // A Guided lesson's bare deep link is decided on under the course's id, as its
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
      frontierAtStart: state?.evaluation?.frontierIndex ?? null,
    });
    const pathwayId = allowed && state ? learnedPathway({ lessonId, gateLessonId, params, state }) : undefined;
    if (pathwayId) writeLastPathway(language, pathwayId);
    if (!allowed) router.replace("/");
  }, [availability, decision, error, gateLessonId, language, lessonId, params, router, sessionKey, state]);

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
  const frontierAtStart = decision?.key === sessionKey ? decision.frontierAtStart : null;
  const sessionEnd = useMemo<SessionEndContextValue>(
    () => ({ nextBuild, unseenLakesAtStart: unseenLakes, frontierAtStart }),
    [nextBuild, unseenLakes, frontierAtStart]
  );

  if (savedPlace === "saved") {
    return <SavedPlaceOffline target={sessionWaitTarget(lessonId, params)} />;
  }

  if (savedPlace === "checking") {
    if (nextBuild) return <LakelandSessionLoading text="Loading…" exit={<SessionExitControl target={sessionWaitTarget(lessonId, params)} variant="lakeland" />} />;
    return <p className="p-8 text-sm text-(--color-text-dim)">Loading…</p>;
  }

  if (availability?.state === "course-unavailable") {
    const navigation = parseSessionNavigation(params);
    const back = navigation.origin === "checkpoint" ? getSessionReturnTarget(navigation, lessonId) : HOME;
    return (
      <SessionUnavailable target={back} nextBuild={nextBuild}>
        <CourseUnavailablePanel reason={availability.reason} onRetry={retry}
          what={isVirtualSessionId(lessonId) ? "the course" : "this lesson"} second={{ label: back.label, href: back.href }} />
      </SessionUnavailable>
    );
  }

  if (decision?.key !== sessionKey) {
    if (nextBuild) return <LakelandSessionLoading text="Loading…" exit={<SessionExitControl target={sessionWaitTarget(lessonId, params)} variant="lakeland" />} />;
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

export function sessionStudyEntry(lessonId: string, params: Pick<URLSearchParams, "get" | "getAll">) {
  const requested = lessonLinkLanguage(lessonId);
  let conflict = false;
  if (PRODUCT.id === "omalang" && guidedBuildEnabled()) {
    const launch = lessonLinkLanguage(guidedLaunchLessonId(lessonId, params));
    conflict = requested !== null && launch !== null && requested !== launch;
  }
  return { requested, conflict };
}

function LessonOneGate({ language, children }: { language: LanguageCode; children: ReactNode }) {
  useEffect(() => {
    writeLastPathway(language, "foundations");
  }, [language]);
  const nextBuild = useNextBuild();
  return (
    <SessionEndContext.Provider value={{ nextBuild, unseenLakesAtStart: null, frontierAtStart: 0 }}>
      {children}
    </SessionEndContext.Provider>
  );
}

export function SessionCourseGate(props: { lessonId: string; params: Pick<URLSearchParams, "get" | "getAll" | "toString">; children: ReactNode }) {
  const [lessonOne] = useState(() => takeLessonOneLaunch(props.lessonId, props.params));
  return (
    <GuestStudyEntry entry={`session:${props.lessonId}?${props.params.toString()}`} {...sessionStudyEntry(props.lessonId, props.params)} exitTarget={sessionWaitTarget(props.lessonId, props.params)}>
      {lessonOne ? (
        <LessonOneGate language={lessonOne.language}>{props.children}</LessonOneGate>
      ) : (
        <SessionCourseGateInner {...props} />
      )}
    </GuestStudyEntry>
  );
}
