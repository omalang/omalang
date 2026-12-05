"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { SURFACE_GROUND, usePageGround } from "@/hooks/usePageGround";
import { getStoredLanguage, type LanguageCode } from "@/lib/content";
import { useLakeOwnerMode } from "@/lib/courseGatingState";
import { guidedFeatureGate, useGuidedPointRecords } from "@/lib/guidedGrammarAccess";
import { featureGate, useLakeAccess, type FeatureGate } from "@/lib/lakeAccess";
import type { Lake, LakeFeature } from "@/lib/lakeSchedule";
import { LOCK_COPY } from "@/lib/lockReasons";
import { OpenItNow } from "./OpenItNow";
import { invalidate } from "@/lib/scheduler";
import { lakelandGround, shouldShowAppShell } from "@/lib/shellRoutes";
import styles from "./LakeFeatureGate.module.css";

const TITLES: Record<LakeFeature, string> = {
  "feature:grammar": "Grammar",
  "feature:sentences": "Sentences",
  "feature:reader": "Reader",
};

/** The couldn't-check line says "the Reader"; the heading stays "Reader". */
function featureCheckName(feature: LakeFeature): string {
  return feature === "feature:reader" ? "the Reader" : TITLES[feature];
}

/**
 * "Opens at lake k" in its two parts: the lake, and the lessons still to go
 * (null when none are left, or no lake can be named).
 */
export function lakeOpensParts(lake: Lake | null, lessonsRemaining: number | null): { opens: string; rest: string | null } {
  if (!lake) return { opens: LOCK_COPY.notScheduled, rest: null };
  return {
    opens: `Opens at checkpoint ${lake.index}.`,
    rest: lessonsRemaining && lessonsRemaining > 0
      ? `${lessonsRemaining} more ${lessonsRemaining === 1 ? "lesson" : "lessons"} to go.`
      : null,
  };
}

/** "Opens at lake k" (LAKE-CHECKPOINTS §3), with the lessons still to go. */
export function lakeOpensCopy(lake: Lake | null, lessonsRemaining: number | null): string {
  const { opens, rest } = lakeOpensParts(lake, lessonsRemaining);
  return rest ? `${opens} ${rest}` : opens;
}

/** Which page a feature gate renders. Grammar before its lake stays the lake lock. */
export function lakeGateView(input: { feature: LakeFeature; gate: FeatureGate }): "children" | "pending" | "closed" | "unknown" {
  switch (input.gate.state) {
    case "open":
      return "children";
    case "pending":
      return "pending";
    case "unknown":
      return "unknown";
    case "closed":
      return "closed";
  }
}

/**
 * A feature route (Grammar, Sentences, the Reader) before its lake: the page
 * says which lake opens it instead of rendering. Without lakes it renders as
 * before.
 *
 * Under the next build the closed gate is a Lakeland page on the page surface
 * on all three routes, published so the header and guest line take it too
 * (usePageGround); while pending it keeps the route's own ground, so nothing
 * changes under the header until the gate knows. With the flag off it is
 * today's gate (and lakes don't gate, so it is never shown).
 */
export function LakeFeatureGate({ feature, children }: { feature: LakeFeature; children: ReactNode }) {
  const [lang, setLang] = useState<LanguageCode | null>(null);
  useEffect(() => {
    setLang(getStoredLanguage());
  }, []);
  // A Guided build opens Grammar to a learner who has met a point (F3); every other gate is the lake's own.
  const records = useGuidedPointRecords(feature, lang);
  const gate = guidedFeatureGate(feature, lang, featureGate(useLakeAccess(lang, useLakeOwnerMode(), feature), feature), records);
  const nextBuild = useNextBuild();
  const pathname = usePathname();
  const view = lakeGateView({ feature, gate });
  // Published under the next build only (usePageGround writes nothing without it).
  usePageGround(view === "closed" || view === "unknown" ? SURFACE_GROUND : null);
  if (view === "children") return <>{children}</>;
  if (!nextBuild) {
    if (gate.state === "pending") return <p className="p-8 text-sm text-(--color-text-dim)">Loading…</p>;
    if (gate.state === "unknown") {
      return (
        <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-8">
          <section
            data-lake-unknown={feature}
            className="rounded-[26px] border border-(--color-border-hairline) bg-(--color-surface) px-5 py-8 text-center"
          >
            <h1 className="font-(family-name:--font-display) text-xl font-extrabold">{TITLES[feature]}</h1>
            <p className="mt-2 text-sm text-(--color-text-dim)">{LOCK_COPY.featureUnknown(featureCheckName(feature))}</p>
            <button
              type="button"
              className="mt-5 inline-flex min-h-[44px] items-center rounded-2xl bg-(--color-surface-raised) px-5 text-sm font-extrabold text-(--color-text)"
              onClick={invalidate}
              data-lock-action
            >
              {LOCK_COPY.tryAgain}
            </button>
            <Link
              href="/"
              className="mt-5 inline-flex min-h-[44px] items-center rounded-2xl bg-(--color-surface-raised) px-5 text-sm font-extrabold text-(--color-text)"
            >
              Back to Home
            </Link>
          </section>
        </main>
      );
    }
    if (gate.state !== "closed") return <>{children}</>;
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-8">
        <section
          data-lake-closed={feature}
          className="rounded-[26px] border border-(--color-border-hairline) bg-(--color-surface) px-5 py-8 text-center"
        >
          <h1 className="font-(family-name:--font-display) text-xl font-extrabold">{TITLES[feature]}</h1>
          <p className="mt-2 text-sm text-(--color-text-dim)">{lakeOpensCopy(gate.lake, gate.lessonsRemaining)}</p>
          <OpenItNow lang={lang} unlock={feature} className="mt-5 inline-flex min-h-[44px] items-center rounded-2xl bg-(--color-accent-pop) px-5 text-sm font-extrabold text-(--color-on-accent)" />
          <Link
            href="/"
            className="mt-5 inline-flex min-h-[44px] items-center rounded-2xl bg-(--color-surface-raised) px-5 text-sm font-extrabold text-(--color-text)"
          >
            Back to Home
          </Link>
        </section>
      </main>
    );
  }
  // Sentence practice is a stage without the app shell.
  const stage = shouldShowAppShell(pathname) ? "" : ` ${styles.stage}`;
  if (gate.state === "pending") {
    return (
      <main className={styles.pending + stage} data-lk-ground={lakelandGround(pathname)} aria-busy="true">
        <div className={styles.column}>
          <p className={styles.loading}>Loading…</p>
        </div>
      </main>
    );
  }
  if (gate.state === "unknown") {
    return (
      <main className={styles.gate + stage} data-lake-unknown={feature}>
        <div className={styles.column}>
          <h1 className={styles.title}>{TITLES[feature]}</h1>
          <p className={styles.opens}>{LOCK_COPY.featureUnknown(featureCheckName(feature))}</p>
          <button type="button" className={styles.retry} onClick={invalidate} data-lock-action>
            {LOCK_COPY.tryAgain}
          </button>
          <Link href="/" className={styles.home}>
            Back to Home
          </Link>
        </div>
      </main>
    );
  }
  if (gate.state !== "closed") return <>{children}</>;
  const { opens, rest } = lakeOpensParts(gate.lake, gate.lessonsRemaining);
  return (
    <main className={styles.gate + stage} data-lake-closed={feature}>
      <div className={styles.column}>
        <h1 className={styles.title}>{TITLES[feature]}</h1>
        <p className={styles.opens}>{opens}</p>
        {rest && <p className={styles.remaining}>{rest}</p>}
        <OpenItNow lang={lang} unlock={feature} className={styles.home} />
        <Link href="/" className={styles.home}>
          Back to Home
        </Link>
      </div>
    </main>
  );
}
