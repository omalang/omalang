"use client";

/**
 * /lake: the lake moment (LAKE-CHECKPOINTS §4), under the next-build flag.
 *
 * - Flag off: Home, so today's app is unchanged.
 * - Default: the earliest batch of unseen lakes for the stored language, from
 *   the course-gating evaluation (which records lakes as they are reached).
 *   Its lakes are marked seen when the summary first renders; Continue shows
 *   the next unseen batch, if any, then Home.
 * - `?index=k`: lake k revisited from the trail, its stored reward; nothing
 *   is written.
 * - Nothing to show: Home. The route is never a dead end.
 *
 * A full-screen stage: no tab bar (lib/shellRoutes.ts).
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LakeMoment } from "@/components/lakeMoment/LakeMoment";
import { useLakeMomentData } from "@/components/lakeMoment/lakeMomentData";
import styles from "@/components/lakeMoment/LakeMoment.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import { getStoredLanguage, type LanguageCode } from "@/lib/content";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import { appendCheckpointSeen, getDeviceId } from "@/lib/events";
import {
  lakeKeysToMarkSeen,
  lakeMomentAfter,
  parseLakeMomentRequest,
  resolveLakeMoment,
  type LakeMomentRequest,
  type LakeMomentScreen,
} from "@/lib/lakeMomentScreen";
import { nextBuildEnabled } from "@/lib/nextBuild";
import { PRODUCT } from "@/lib/product";
import { isReaderEnabled } from "@/lib/reader/flag";
import { useIsOwner } from "@/lib/useIsOwner";

export default function LakeMomentPage() {
  return (
    <Suspense fallback={null}>
      <LakeMomentRequestRoute />
    </Suspense>
  );
}

function LakeMomentRequestRoute() {
  const index = useSearchParams().get("index");
  const request = useMemo(() => parseLakeMomentRequest(index), [index]);
  // A new request is a new moment: nothing carries over from the last one.
  return <LakeMomentRoute key={index ?? ""} request={request} />;
}

interface Current {
  readonly screen: LakeMomentScreen;
  /** The evaluation the screen was chosen from. */
  readonly state: CourseGatingState;
  /** Another unseen batch follows this one. */
  readonly more: boolean;
}

function LakeMomentRoute({ request }: { request: LakeMomentRequest }) {
  const router = useRouter();
  const nextBuild = useNextBuild();
  const isOwner = useIsOwner();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  useEffect(() => {
    setLang(getStoredLanguage());
    setDeviceId(getDeviceId());
  }, []);
  const owner = useGatingOwnerMode();
  const gating = useCourseGating(nextBuild ? lang : null, owner);
  const [current, setCurrent] = useState<Current | null>(null);
  const data = useLakeMomentData(current?.screen ?? null, current?.state ?? null, lang);

  // The latest evaluation, for Continue; the shown screen keeps its own.
  const latest = useRef<CourseGatingState | null>(null);
  useEffect(() => {
    latest.current = gating.state;
  }, [gating.state]);

  // Flag off (or switched off): Home, exactly as today. Read live, since the
  // device override only reaches useNextBuild after mount.
  useEffect(() => {
    if (!nextBuildEnabled()) router.replace("/");
  }, [nextBuild, router]);

  // Choose the screen once; a later evaluation never swaps it out.
  useEffect(() => {
    if (current || !lang || deviceId === null || !nextBuildEnabled()) return;
    const route = resolveLakeMoment({
      flag: true,
      lakes: gating.state ? gating.state.lakes : gating.error ? null : undefined,
      failed: gating.error,
      request,
      deviceId,
    });
    if (route.kind === "home") {
      router.replace("/");
    } else if (route.kind === "show" && gating.state?.lakes) {
      const more = lakeMomentAfter(gating.state.lakes, route.screen, new Set(), deviceId) !== null;
      setCurrent({ screen: route.screen, state: gating.state, more });
    }
  }, [current, lang, deviceId, gating.state, gating.error, request, router]);

  // Seen when the summary first renders (§4), once per lake, in order.
  const recorded = useRef(new Set<string>());
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const markSeen = useCallback((screen: LakeMomentScreen) => {
    for (const item of lakeKeysToMarkSeen(screen)) {
      if (recorded.current.has(item.lakeKey)) continue;
      recorded.current.add(item.lakeKey);
      writes.current = writes.current.then(() => appendCheckpointSeen(item)).catch(() => undefined);
    }
  }, []);

  const shown = useRef(new Set<string>());
  const leaving = useRef(false);
  const onContinue = useCallback(async () => {
    if (!current || deviceId === null || leaving.current) return;
    leaving.current = true;
    for (const reward of current.screen.view.lakes) shown.current.add(reward.key);
    await writes.current;
    const fresh = latest.current;
    const state = fresh?.lakes?.mode === "lakes" ? fresh : current.state;
    const next = state.lakes ? lakeMomentAfter(state.lakes, current.screen, shown.current, deviceId) : null;
    if (!next || !state.lakes) {
      router.replace("/");
      return;
    }
    const more = lakeMomentAfter(state.lakes, next, shown.current, deviceId) !== null;
    setCurrent({ screen: next, state, more });
    leaving.current = false;
    window.scrollTo({ top: 0 });
  }, [current, deviceId, router]);

  if (!nextBuild) return null;
  if (!current || !lang || !data) return <main className={styles.stage} aria-busy="true" aria-label="Loading" />;
  return (
    <LakeMoment
      key={current.screen.key}
      screen={current.screen}
      lang={lang}
      state={current.state}
      grammar={data.grammar}
      progress={data.progress}
      more={current.more}
      grammarEnabled={PRODUCT.flags.grammar || isOwner}
      readerEnabled={isReaderEnabled()}
      onShown={() => markSeen(current.screen)}
      onContinue={() => void onContinue()}
    />
  );
}
