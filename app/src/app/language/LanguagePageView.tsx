"use client";

import { referenceHref } from "@/lib/grammarReferenceLinks";
import Link from "next/link";
import {
  PRODUCT_LANGUAGES,
  LANGUAGE_NAMES,
  type LanguageCode,
} from "@/lib/content";
import {
  languageProgressLabel,
  type LanguageProgress,
} from "@/lib/languageProgress";
import styles from "@/components/ForestSettings.module.css";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";
import { ProgressDetails } from "@/components/ProgressExplain";

function ReferenceLink({ code }: { code: LanguageCode }) {
  const href = referenceHref(code);
  return href ? (
    <a className="inline-block px-4 py-2 text-sm font-semibold underline underline-offset-4" href={href}>
      {LANGUAGE_NAMES[code]} grammar reference
    </a>
  ) : null;
}

export function LanguagePageView({ lang, stat, nextBuild, onSelect }: { lang: LanguageCode; stat: LanguageProgress | null; nextBuild: boolean; onSelect: (code: LanguageCode) => void }) {
  // The Lakeland look (next build): a page behind Settings, on the surface;
  // each language a choice (§3, 58 px and up), the current one edged in ink
  // with a check. The same choices and the same step.
  if (nextBuild) {
    return (
      <main className={`${lk.page} ${lk.surface}`} data-lk-screen="language">
        <div className={lk.column}>
          <Link href="/settings" className={lk.back}>
            <BackChevron />
            Settings
          </Link>
          <h1 className={lk.title}>Language</h1>
          <ul className={lk.options}>
            {PRODUCT_LANGUAGES.map((code) => {
              const current = code === lang;
              return (
                <li key={code}>
                  <button
                    type="button"
                    onClick={() => onSelect(code)}
                    aria-pressed={current}
                    className={lk.choice}
                  >
                    <span className={lk.optionName}>
                      {LANGUAGE_NAMES[code]}
                      {current && (
                        <span className={lk.choiceNote}>
                          {stat
                            ? languageProgressLabel(stat)
                            : "Current language"}
                        </span>
                      )}
                    </span>
                    <span className={lk.optionCode}>{code}</span>
                    <svg aria-hidden="true" viewBox="0 0 24 24" className={lk.optionCheck} data-current={current || undefined}>
                      {current && <path d="M5 12.5l4.5 4.5L19 7.5" />}
                    </svg>
                  </button>
                  <ReferenceLink code={code} />
                </li>
              );
            })}
          </ul>
          <ProgressDetails className={lk.choiceNote} />
        </div>
      </main>
    );
  }

  return (
    <main className={[styles.page, styles.languagePage].join(" ")} data-language-page>
      <header className={styles.languageHeader}>
        <Link href="/settings" aria-label="Back" className={styles.backLink}>
          ←
        </Link>
        <div className={styles.languageHeaderCopy}>
          <h1 className={styles.pageTitle}>
            Language
          </h1>
        </div>
      </header>

      <ul className={styles.languageList}>
        {PRODUCT_LANGUAGES.map((code) => {
          const current = code === lang;
          return (
            <li key={code}>
              <button
                type="button"
                onClick={() => onSelect(code)}
                aria-pressed={current}
                className={`flex min-h-[64px] w-full items-center justify-between gap-3 rounded-2xl px-4 py-3.5 text-left transition-colors ${
                  current
                    ? "bg-(--color-surface-raised) ring-2 ring-(--color-accent)"
                    : "bg-(--color-surface) hover:bg-(--color-surface-raised)"
                }`}
              >
                <span className={styles.languageName}>
                  {LANGUAGE_NAMES[code]}
                  {current && (
                    <span className={styles.languageMeta}>
                      {stat
                        ? languageProgressLabel(stat)
                        : "Current language"}
                    </span>
                  )}
                </span>
                <span
                  className={`rounded-lg px-2.5 py-1 text-sm font-extrabold uppercase ${
                    current
                      ? "bg-(--color-accent) text-(--color-on-accent)"
                      : "bg-(--color-surface-raised) text-(--color-text-dim)"
                  }`}
                >
                  {code}
                </span>
              </button>
              <ReferenceLink code={code} />
            </li>
          );
        })}
      </ul>
      <ProgressDetails className={styles.languageMeta} />
    </main>
  );
}
