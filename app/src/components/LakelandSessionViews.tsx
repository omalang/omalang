"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { SessionStageBar } from "@/components/SessionStageBar";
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

function loadLakelandSteps(): Promise<StepsModule> {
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
    if (!nextBuild || stepsModule) return;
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

/**
 * The next build's session while something is still on its way (the lesson,
 * its place, the views): the Lakeland page and header, and one quiet line
 * where the step label will stand. Part of the route's first load.
 */
export function LakelandSessionLoading({ text, exit }: { text: string; exit?: ReactNode }) {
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
