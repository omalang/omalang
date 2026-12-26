"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { miniTrailLayout } from "@/components/LakelandLessonHeader";
import { SessionStageBar } from "@/components/SessionStageBar";
import headerStyles from "@/components/LakelandHeader.module.css";
import lk from "@/components/LakelandLesson.module.css";

/*
 * The next build's session views (redraw/session): the See-it card, the
 * choose, type and article steps, the review card, the Daily pause and the
 * session's own states. They are a chunk of their own (LakelandSteps), so
 * lesson load does not grow and a session without the flag never fetches it.
 * The session route asks for it as it mounts, alongside the lesson's content,
 * and shows its loading state until both are here; were the fetch to fail
 * (offline from the start), the session keeps today's views on the Lakeland
 * page, as the session end does.
 */
type StepsModule = typeof import("@/components/LakelandSteps");

let stepsModule: StepsModule | null = null;
let stepsLoad: Promise<StepsModule> | null = null;

export function loadLakelandSteps(): Promise<StepsModule> {
  stepsLoad ??= import("@/components/LakelandSteps").then(
    (module) => (stepsModule = module),
    (error: unknown) => {
      stepsLoad = null;
      throw error;
    },
  );
  return stepsLoad;
}

export type LakelandSteps =
  | { readonly kind: "off" | "loading" | "failed"; readonly views: null }
  | { readonly kind: "ready"; readonly views: StepsModule };

const OFF: LakelandSteps = { kind: "off", views: null };
const LOADING: LakelandSteps = { kind: "loading", views: null };
const FAILED: LakelandSteps = { kind: "failed", views: null };

const LakelandStepsContext = createContext<LakelandSteps>(OFF);

/**
 * Around a session route: fetches the views once the flag is on. `views`
 * hands it the module already loaded (unit tests render without effects).
 */
export function LakelandStepsProvider({ children, views }: { children: ReactNode; views?: StepsModule }) {
  const nextBuild = useNextBuild();
  const [loaded, setLoaded] = useState<StepsModule | "failed" | null>(() => views ?? stepsModule);
  useEffect(() => {
    if (!nextBuild) return;
    // Another page's preload may end between the first render and here.
    if (stepsModule) {
      setLoaded((have) => have ?? stepsModule);
      return;
    }
    let live = true;
    loadLakelandSteps().then(
      (module) => { if (live) setLoaded(module); },
      () => { if (live) setLoaded("failed"); },
    );
    return () => { live = false; };
  }, [nextBuild]);
  const value = useMemo<LakelandSteps>(
    () => (!nextBuild ? OFF : loaded === "failed" ? FAILED : loaded ? { kind: "ready", views: loaded } : LOADING),
    [nextBuild, loaded],
  );
  return <LakelandStepsContext.Provider value={value}>{children}</LakelandStepsContext.Provider>;
}

/** The session views in the next build, once they are here; null otherwise (today's). */
export function useLakelandSteps(): LakelandSteps {
  return useContext(LakelandStepsContext);
}

/** The header's trail before anyone knows what it counts: a set of five, nothing done, and no number. */
function WaitingTrail() {
  const { width, nodes, start, end } = miniTrailLayout(0, 5);
  return (
    <div className={headerStyles.trail} aria-hidden="true">
      <div className={headerStyles.lead}>
        <div className={headerStyles.strip}>
          <svg width={width} height="18" viewBox={`0 0 ${width} 18`} focusable="false">
            <line className={headerStyles.lineAhead} x1={start} y1="9" x2={end} y2="9" />
            {nodes?.map(({ x }) => <circle key={x} className={headerStyles.nodeAhead} cx={x} cy="9" r="3" />)}
            <circle className={headerStyles.halo} cx={start} cy="9" r="8.5" />
            <circle className={headerStyles.point} cx={start} cy="9" r="4.3" />
          </svg>
        </div>
        <span className={`${headerStyles.count} ${lk.waitCount}`} />
      </div>
    </div>
  );
}

/**
 * The next build's session while something is still on its way (the lesson,
 * its place, the views): the lesson's own frame, empty and still, which the
 * first card then fills in place; screen readers hear `text`.
 * With `card` false (what comes next is no card), or without a way out, it is
 * the page and one quiet line. Part of the route's first load.
 */
export function LakelandSessionLoading({ text, exit, card = exit !== undefined }: { text: string; exit?: ReactNode; card?: boolean }) {
  if (card) {
    return (
      <main className={`${lk.page} ${lk.waitPage}`} data-lk-page="loading" aria-busy="true">
        <header className={lk.head}>
          <SessionStageBar lakeland exit={exit} progress={<WaitingTrail />} />
        </header>
        <div className={lk.waitCard} aria-hidden="true">
          <div className={lk.waitHalf}><span className={lk.waitWord} /></div>
          <div className={lk.rule} />
          <div className={lk.waitHalf}><span className={lk.waitMeaning} /></div>
        </div>
        <div className={lk.waitDock} aria-hidden="true"><span className={lk.waitAction} /></div>
        <p className="sr-only">{text}</p>
      </main>
    );
  }
  return (
    <main className={lk.page} data-lk-page="loading" aria-busy="true">
      {exit !== undefined && (
        <header className={lk.head}>
          <SessionStageBar lakeland exit={exit} progress={null} />
        </header>
      )}
      <p className={exit !== undefined ? lk.loading : `${lk.loading} ${lk.loadingBare}`}>{text}</p>
    </main>
  );
}

/** The next build's session with a card in place of the lesson: the header with its way out, then the card. */
export function LakelandSessionNotice({ exit, children }: { exit: ReactNode; children: ReactNode }) {
  return (
    <main className={lk.page} data-lk-page="notice">
      <header className={lk.head}>
        <SessionStageBar lakeland exit={exit} progress={null} />
      </header>
      {children}
    </main>
  );
}
