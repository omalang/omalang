"use client";

/**
 * The session page's choice of what its Learn session plays. With the Guided
 * switch off it is its children and nothing else: no load, no state, no
 * effect. With it on it decides once (`chooseGuidedLesson`), shows "Loading…"
 * meanwhile, and then plays either a lesson's play order in the Learn session
 * (`play`) or its children (the Learn session). A lesson of
 * the earlier pack form (no play order) plays as the Learn session too: no
 * lesson is drawn outside it.
 */

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { getStoredLanguage, lessonLinkLanguage, type LanguageCode } from "@/lib/content";
import { PRODUCT } from "@/lib/product";
import { useLearningMode } from "@/lib/courseGatingState";
import { parseDailySessionRequest } from "@/lib/dailySessionLoader";
import { guidedBuildEnabled } from "@/lib/guidedFlag";
import { guidedLaunchLessonId } from "@/lib/guidedLaunchLessonId";
import { choosePatternPlay, chooseGuidedLesson, type GuidedLessonChoice, type PatternPlayChoice } from "@/lib/guidedLessonChoice";
import { noteGuidedRoute } from "@/lib/guidedRoute";
import { showRouteStrip } from "@/lib/guidedRouteStrip";
import { patternPlayParam } from "@/lib/nonGuidedGrammar";
import { getSessionReturnTarget, parseSessionNavigation, type SessionReturnTarget } from "@/lib/sessionNavigation";
import { typingAvailableNow } from "@/lib/suspendableModalities";
import { guidedLessonIsFixed } from "@/lib/guidedSequence";
import { guidedLaunchCount } from "@/lib/guidedSitting";
import { takeLessonOneLaunch } from "@/lib/lessonOne";
import { Fi964Unavailable, nextStep, PatternClosedState } from "./Fi964Unavailable";
import { LakelandSessionLoading, useLakelandSteps } from "./LakelandSessionViews";
import type { PlayOrderLaunch } from "./PlayOrderSession";
import { SessionExitControl } from "./SessionExitControl";
import { StateButton, StateLink } from "./SessionStateAction";

export interface GuidedLessonSwitchProps {
  lessonId: string;
  params: Pick<URLSearchParams, "get" | "getAll" | "toString">;
  children: ReactNode;
  /** The session page's Learn session for a lesson with a play order. Without it such a lesson is unavailable, never a bare player. */
  play?: (launch: PlayOrderLaunch) => ReactNode;
}

export function GuidedLessonSwitch(props: GuidedLessonSwitchProps) {
  if (!guidedBuildEnabled()) return <>{props.children}</>;
  return <GuidedLessonChoiceGate {...props} />;
}

/**
 * The page of a lesson that cannot be loaded (`unavailable`): the line it had, a way back to where the learner came
 * from (the session's own return target, its strings) and "Try again", which reloads the page and so asks for the
 * lesson once more. No new state. The strings are the page's own and the lesson view's "Try again".
 */
export function GuidedLessonUnavailable({ target }: { target: SessionReturnTarget }) {
  const { views } = useLakelandSteps();
  const actions = (
    <>
      <StateButton tone="primary" onClick={() => window.location.reload()}>Try again</StateButton>
      <StateLink tone="secondary" href={target.href}>{target.label}</StateLink>
    </>
  );
  if (views) {
    return (
      <div className="contents" data-guided-lesson="unavailable">
        <views.SessionStateView
          page="error"
          exit={<SessionExitControl target={target} variant="lakeland" />}
          title="This lesson could not be loaded."
          text="Check your connection and open it again."
          actions={actions}
        />
      </div>
    );
  }
  return (
    <main data-guided-lesson="unavailable" className="flex flex-col gap-4 p-8 text-sm text-(--color-text-dim)">
      <p>This lesson could not be loaded. Check your connection and open it again.</p>
      {actions}
    </main>
  );
}

/** The page of a Pattern launch that does not play. It leads back to the page after lessons 50 and 100 when it came from there. */
export function PatternClosed({ gate, target }: {
  gate?: Extract<PatternPlayChoice, { kind: "closed" }>["gate"];
  target: SessionReturnTarget;
}) {
  const { views } = useLakelandSteps();
  if (views) {
    const back: SessionReturnTarget = target.origin === "checkpoint" ? target : { origin: "grammar", href: "/grammar", label: "Back to Grammar" };
    return <PatternClosedState views={views} next={gate ? nextStep(gate.pack, gate.block) : null} target={back} />;
  }
  return (
    <main data-pattern-closed="" className="p-8 text-sm text-(--color-text-dim)">
      {gate ? <Fi964Unavailable pack={gate.pack} block={gate.block} /> : <p>This Pattern is not open yet.</p>}
      {target.origin === "checkpoint" ? <Link href={target.href}>{target.label}</Link> : <Link href="/grammar">Back to Grammar</Link>}
    </main>
  );
}

function GuidedLessonChoiceGate({ lessonId: pageId, params, children, play }: GuidedLessonSwitchProps) {
  const [lessonOne] = useState(() => takeLessonOneLaunch(pageId, params));
  // The lesson the choice asks about: a daily launch names its lesson in `lesson` (lib/guidedLaunchLessonId.ts). The page keeps its own id.
  const lessonId = guidedLaunchLessonId(pageId, params);
  const [language] = useState<LanguageCode>(() =>
    (PRODUCT.id === "omalang" ? lessonLinkLanguage(lessonId) : null) ?? getStoredLanguage()
  );
  const [choice, setChoice] = useState<GuidedLessonChoice | PatternPlayChoice | null>(lessonOne?.choice ?? null);
  const [typing] = useState(typingAvailableNow);
  const mode = useLearningMode(language);
  const navigation = parseSessionNavigation(params);
  const pattern = patternPlayParam(params);
  // Lesson 1 straight from Start: the course's large files are asked for only once this page's own parts are here.
  const partsHere = useLakelandSteps().kind !== "loading";
  useEffect(() => {
    if (partsHere) lessonOne?.startCourse();
  }, [lessonOne, partsHere]);

  useEffect(() => {
    if (lessonOne) return;
    let cancelled = false;
    let removeStrip = () => {};
    const flags = params.getAll("guided-prerequisite");
    if (flags.length && (flags.length !== 1 || flags[0] !== "1" || !pattern || params.getAll("pattern").length !== 1 ||
        params.get("checked-card") !== null || params.get("lesson") !== null)) {
      setChoice({ kind: "closed" });
      return;
    }
    const decision = pattern
      ? choosePatternPlay(language, lessonId, pattern, undefined, { review: navigation.mode === "review", prerequisite: params.get("guided-prerequisite") === "1", checkpoint: navigation.origin === "checkpoint" })
      : chooseGuidedLesson(language, lessonId, navigation, undefined, params.get("checked-card") ?? undefined);
    void decision.then((chosen) => {
      if (cancelled) return;
      setChoice(chosen);
      // Which route it took and why (dev channel only; lib/guidedRoute.ts): a console warning for a block lesson that plays as Learn, and a strip.
      void noteGuidedRoute(language, lessonId, { ...navigation, dailyLearn: params.get("learn") }, chosen).then((line) => {
        if (!cancelled) removeStrip = showRouteStrip(line);
      });
    });
    return () => {
      cancelled = true;
      removeStrip();
    };
    // One decision per launch: the page keys this component by its address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (choice?.kind === "unavailable") return <GuidedLessonUnavailable target={getSessionReturnTarget(navigation, pageId)} />;
  if (choice?.kind === "learn") return <>{children}</>;
  if (choice?.kind === "closed") return <PatternClosed gate={choice.gate} target={getSessionReturnTarget(navigation, pageId)} />;
  if (!choice || !mode) {
    return (
      <div className="contents" data-guided-lesson="deciding">
        <LakelandSessionLoading text="Loading…" exit={<SessionExitControl target={getSessionReturnTarget(navigation, pageId)} variant="lakeland" />} />
      </div>
    );
  }
  if (guidedLessonIsFixed(choice.lesson)) {
    // One lesson player: a lesson with a play order plays in the Learn session, its Pattern cards in their slots.
    if (!play) return <GuidedLessonUnavailable target={getSessionReturnTarget(navigation, pageId)} />;
    // Use the launch count when applicable, otherwise navigation.count. Keep its source.
    const { count: pacingCount, source: pacingSource } = guidedLaunchCount(parseDailySessionRequest(pageId, language, params), lessonId, navigation.count);
    const launch: PlayOrderLaunch = { language, pack: choice.pack, lesson: choice.lesson, data: choice.data, accessMode: mode, typing, pacingCount, pacingSource, focusCheck: choice.focusCheck, courseReady: lessonOne?.courseReady, returnTarget: getSessionReturnTarget(navigation, pageId), navigation, pageId };
    return <>{play(launch)}</>;
  }
  // A lesson of the earlier pack form has no play order: it plays as the Learn session, and a Pattern of it alone is not open.
  if (pattern) return <PatternClosed target={getSessionReturnTarget(navigation, pageId)} />;
  return <>{children}</>;
}
