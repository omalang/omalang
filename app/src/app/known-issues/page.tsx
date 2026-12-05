"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { buildLabel } from "@/lib/build";
import { getStoredLanguage } from "@/lib/content";
import {
  KNOWN_ISSUE_STATUS_LABEL,
  loadKnownIssues,
  type KnownIssues,
} from "@/lib/knownIssues";
import { PRODUCT } from "@/lib/product";
import styles from "@/components/ForestSettings.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import { FeedbackLink } from "@/components/FeedbackLink";
import lk from "@/components/LakelandSettings.module.css";

/** The known issues page lists reported problems and can show the configured feedback address. */
export default function KnownIssuesPage() {
  const nextBuild = useNextBuild();
  const [state, setState] = useState<KnownIssues | null | "loading">("loading");
  const [language, setLanguage] = useState<string>(PRODUCT.defaultLanguage);

  useEffect(() => {
    let live = true;
    loadKnownIssues()
      .then((issues) => { if (live) setState(issues); })
      .catch(() => { if (live) setState(null); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    try {
      setLanguage(getStoredLanguage());
    } catch {
      // Keep the product default.
    }
  }, []);

  // The Lakeland look (next build): a page behind Settings, on the surface;
  // each issue a quiet row with its state in a hairline pill. The same list
  // and the same states.
  if (nextBuild) {
    return (
      <main className={`${lk.page} ${lk.surface}`} data-lk-screen="known-issues">
        <div className={lk.column}>
          <Link href="/settings" aria-label="Back" className={lk.back}>
            <BackChevron />
          </Link>
          <h1 className={lk.title}>Known issues</h1>
          <p className={lk.lead}>
            Already known; no need to report. Build <span className={lk.nowrap}>{buildLabel()}</span>.
          </p>

          {state === "loading" && (
            <p className={`${lk.lead} ${lk.leadGap}`} aria-live="polite">Loading…</p>
          )}
          {state === null && (
            <p className={lk.alert} role="alert">
              The list could not be loaded. Check your connection and try again.
            </p>
          )}
          {state !== "loading" && state !== null && (
            <section className={lk.listSection} aria-labelledby="known-issues-list">
              <h2 id="known-issues-list" className={lk.smallTitle}>
                Updated {state.updated}
              </h2>
              {state.issues.length === 0 ? (
                <p className={lk.lead}>Nothing known right now.</p>
              ) : (
                <ul className={lk.list}>
                  {state.issues.map((issue) => (
                    <li key={issue.id} className={lk.issue}>
                      <p className={lk.issueHead}>
                        <span className={lk.issueTitle}>{issue.title}</span>
                        <span className={lk.chip}>
                          {KNOWN_ISSUE_STATUS_LABEL[issue.status]}
                        </span>
                      </p>
                      <p className={lk.issueDetail}>{issue.detail}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {PRODUCT.feedbackEmail ? (
            <section className={lk.listSection} aria-label="Feedback">
              <div className={lk.group}>
                <FeedbackLink
                  email={PRODUCT.feedbackEmail}
                  build={buildLabel()}
                  language={language}
                  languages={PRODUCT.languageAllowlist}
                  look="lakeland"
                  route="settings"
                />
              </div>
            </section>
          ) : null}
        </div>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link href="/settings" aria-label="Back" className={styles.backLink}>
          ←
        </Link>
        <h1 className={styles.pageTitle}>Known issues</h1>
      </header>

      <section className={styles.section}>
        <p className={styles.description}>
          Already known; no need to report. Build {buildLabel()}.
        </p>
      </section>

      {state === "loading" && (
        <p className={styles.description} aria-live="polite">Loading…</p>
      )}
      {state === null && (
        <p className={styles.description} role="alert">
          The list could not be loaded. Check your connection and try again.
        </p>
      )}
      {state !== "loading" && state !== null && (
        <section className={styles.section} aria-labelledby="known-issues-list">
          <h2 id="known-issues-list" className={styles.sectionTitle}>
            Updated {state.updated}
          </h2>
          {state.issues.length === 0 ? (
            <p className={styles.description}>Nothing known right now.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {state.issues.map((issue) => (
                <li key={issue.id} className={`${styles.panel} ${styles.panelCompact}`}>
                  <p className="flex items-baseline justify-between gap-3">
                    <span className="font-extrabold">{issue.title}</span>
                    <span className="shrink-0 rounded-full border border-(--color-border-hairline) px-2 py-0.5 text-xs font-bold text-(--color-text-dim)">
                      {KNOWN_ISSUE_STATUS_LABEL[issue.status]}
                    </span>
                  </p>
                  <p className={styles.description}>{issue.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {PRODUCT.feedbackEmail ? (
        <section className={styles.section} aria-label="Feedback">
          <FeedbackLink
            email={PRODUCT.feedbackEmail}
            build={buildLabel()}
            language={language}
            languages={PRODUCT.languageAllowlist}
            look="forest"
            route="settings"
          />
        </section>
      ) : null}
    </main>
  );
}
