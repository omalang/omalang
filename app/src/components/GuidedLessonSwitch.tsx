"use client";

/**
 * The session page's choice of what its Learn session plays. With the Guided
 * switch off it is its children and nothing else: no load, no state, no
 * effect. With it on it decides once (`chooseGuidedLesson`), shows "Loading…"
 * meanwhile, and then plays either a lesson's play order in the Learn session
 *  or its children (the Learn session, unchanged). A lesson of
 * the earlier pack form (no play order) plays as the Learn session too: no
 * lesson is drawn outside it.
 */

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { getStoredLanguage, type LanguageCode } from "@/lib/content";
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
import type { PlayOrderLaunch } from "./PlayOrderSession";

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
  return (
    <main data-guided-lesson="unavailable" className="flex flex-col gap-4 p-8 text-sm text-(--color-text-dim)">
      <p>This lesson could not be loaded. Check your connection and open it again.</p>
      <button type="button" className="min-h-[44px] self-start font-extrabold underline" onClick={() => window.location.reload()}>
        Try again
      </button>
      <Link href={target.href} className="inline-flex min-h-[44px] items-center self-start font-extrabold underline">
        {target.label}
      </Link>
    </main>
  );
}

/** The page of a Pattern launch that does not play. */
function PatternClosed() {
  return (
    <main data-pattern-closed="" className="p-8 text-sm text-(--color-text-dim)">
      <p>This Pattern is not open yet.</p>
      <Link href="/grammar">Back to Grammar</Link>
    </main>
  );
}

function GuidedLessonChoiceGate({ lessonId: pageId, params, children, play }: GuidedLessonSwitchProps) {
  // The lesson the choice asks about: a daily launch names its lesson in `lesson` (lib/guidedLaunchLessonId.ts). The page keeps its own id.
  const lessonId = guidedLaunchLessonId(pageId, params);
  const [language] = useState<LanguageCode>(() => getStoredLanguage());
  const [choice, setChoice] = useState<GuidedLessonChoice | PatternPlayChoice | null>(null);
  const [typing] = useState(typingAvailableNow);
  const mode = useLearningMode(language);
  const navigation = parseSessionNavigation(params);
  const pattern = patternPlayParam(params);

  useEffect(() => {
    let cancelled = false;
    let removeStrip = () => {};
    void (pattern ? choosePatternPlay(language, lessonId, pattern) : chooseGuidedLesson(language, lessonId, navigation)).then((chosen) => {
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
  if (choice?.kind === "closed") return <PatternClosed />;
  if (!choice || !mode) return <p data-guided-lesson="deciding" className="p-8 text-sm text-(--color-text-dim)">Loading…</p>;
  if (guidedLessonIsFixed(choice.lesson)) {
    // One lesson player: a lesson with a play order plays in the Learn session, its Pattern cards in their slots.
    if (!play) return <GuidedLessonUnavailable target={getSessionReturnTarget(navigation, pageId)} />;
    // The count under its conditions, else navigation.count, with where it came from.
    const { count: pacingCount, source: pacingSource } = guidedLaunchCount(parseDailySessionRequest(pageId, language, params), lessonId, navigation.count);
    const launch: PlayOrderLaunch = { language, pack: choice.pack, lesson: choice.lesson, data: choice.data, accessMode: mode, typing, pacingCount, pacingSource, returnTarget: getSessionReturnTarget(navigation, pageId), navigation, pageId };
    return <>{play(launch)}</>;
  }
  // A lesson of the earlier pack form has no play order: it plays as the Learn session, and a Pattern of it alone is not open.
  if (pattern) return <PatternClosed />;
  return <>{children}</>;
}
