"use client";

import Link from "next/link";
import { PRODUCT } from "@/lib/product";
import {
  GRAMMAR_UNAVAILABLE_TITLE,
  GrammarBackLink,
  GrammarFixtureNotice,
  GrammarPrerequisiteGuidance,
  GrammarReviewBadge,
  GrammarRouteState,
  grammarHomeGuidance,
  useGrammarProgress,
  useGrammarTitle,
} from "@/components/GrammarPageState";
import { NonGuidedPatterns } from "@/components/NonGuidedPatterns";
import { useNextBuild } from "@/hooks/useNextBuild";
import { lessonUnreviewed, recommendedNextLesson } from "@/lib/grammarCatalog";
import { grammarCheckCards, availableRecords, lessonAccess, practiceAccess } from "@/lib/grammarGates";
import { progressGates } from "@/lib/grammarSession";
import styles from "@/components/ForestGrammar.module.css";

type ConceptStatusKey = "reference" | "due" | "covered" | "ready" | "locked";

function conceptStatusKey(entry: {
  referenceOnly: boolean;
  covered: boolean;
  due: boolean;
  unlocked: boolean;
}): ConceptStatusKey {
  if (entry.referenceOnly) return "reference";
  if (entry.covered) return entry.due ? "due" : "covered";
  return entry.unlocked ? "ready" : "locked";
}

const STATUS_LABELS: Record<ConceptStatusKey, string> = {
  reference: "Reference",
  due: "Due",
  covered: "Covered",
  ready: "Ready",
  locked: "Locked",
};

export default function GrammarHomePage() {
  const { progress, state, retry } = useGrammarProgress();
  const nextBuild = useNextBuild();
  const shown = useGrammarTitle();

  if (state !== "ready" || !progress) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/" label="Home" />
          <h1 className={styles.title}>Grammar</h1>
        </header>
        <GrammarRouteState
          state={state === "ready" ? "unavailable" : state}
          loadingLabel="Loading grammar…"
          unavailableTitle={GRAMMAR_UNAVAILABLE_TITLE}
          onRetry={retry}
          backHref="/"
          backLabel="Return home"
        />
      </main>
    );
  }

  const gates = progressGates(progress);
  const nextLesson = recommendedNextLesson(
    progress.catalog,
    progress.progress,
    (lesson) => lessonAccess(progress.catalog, gates, lesson).allowed
  );
  const guidance = grammarHomeGuidance(progress, nextLesson);
  // Zero-Y continuation checks that are placed and unlocked now.
  const readyChecks = availableRecords(progress.catalog, gates);
  const checkCards = grammarCheckCards(progress.catalog, readyChecks, shown);

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <GrammarBackLink href="/" label="Home" />
        <h1 className={styles.title}>Grammar</h1>
      </header>

      <GrammarFixtureNotice catalog={progress.catalog} />

      <NonGuidedPatterns />

      <section className={styles.panel} aria-labelledby="grammar-next-title">
        <p className={styles.sectionTitle}>Your next step</p>
        <h2 id="grammar-next-title" className={styles.conceptTitle}>
          {shown(guidance.title)}
        </h2>
        {guidance.description && (
          <p className={styles.prose}>
            {guidance.description}
          </p>
        )}
        <div className={styles.actions}>
          {nextLesson ? (
            <Link className={styles.primaryAction} data-look-action="main" href={`/grammar/lessons/${nextLesson.lessonId}`}>
              Start lesson
            </Link>
          ) : guidance.dueCount > 0 ? (
            <Link className={styles.primaryAction} data-look-action="main" href="/grammar/review">
              Review due grammar
            </Link>
          ) : guidance.showPracticeAction ? (
            <Link className={styles.primaryAction} data-look-action="main" href="/grammar/review">
              Practise covered grammar
            </Link>
          ) : null}
          {nextLesson && (
            <Link className={styles.textAction} href="/grammar/review">
              {guidance.dueCount > 0 ? `Review due (${guidance.dueCount})` : "Review grammar"}
            </Link>
          )}
        </div>
      </section>

      {readyChecks.length > 0 && (
        <section className={styles.section} aria-labelledby="grammar-checks-title">
          <p className={styles.sectionTitle}>Checks</p>
          <h2 id="grammar-checks-title" className={styles.conceptTitle}>
            Ready to check
          </h2>
          <ul className={styles.conceptList} data-look-list="">
            {checkCards.map((card) => (
              <li key={card.recordId} className={styles.concept} data-grammar-check={card.recordId}>
                <h3 className={styles.conceptTitle}>{card.title}{card.sequence && ` · ${card.sequence}`}</h3>
                <p className={styles.lead}>{card.task}</p>
                <div className={styles.conceptActions}>
                  <Link aria-label={card.accessibleName} className={styles.textAction} href={PRODUCT.id === "omalang"
                    ? `/grammar/checks/${encodeURIComponent(card.recordId)}?${new URLSearchParams({ lang: progress.catalog.language })}`
                    : `/grammar/checks/${card.recordId}`}>
                    Start check
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* A preview catalogue lists every lesson with its review badge. */}
      {progress.catalog.preview && (
        <section className={styles.section} aria-labelledby="grammar-lessons-title">
          <p className={styles.sectionTitle}>Preview</p>
          <h2 id="grammar-lessons-title" className={styles.conceptTitle}>
            All lessons ({progress.catalog.lessons.length})
          </h2>
          <ul className={styles.conceptList} data-look-list={progress.catalog.lessons.length > 0 ? "" : undefined}>
            {progress.catalog.lessons.map((lesson) => (
              <li key={lesson.lessonId} className={styles.concept}>
                <div className={styles.conceptHeader}>
                  <Link className={styles.textAction} href={`/grammar/lessons/${lesson.lessonId}`}>
                    {lesson.sequence}. {shown(lesson.title)}
                  </Link>
                  <GrammarReviewBadge unreviewed={lessonUnreviewed(progress.catalog, lesson)} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {progress.progress.length > 0 && (
        <section className={styles.section} aria-labelledby="grammar-concepts-title">
          <h2 id="grammar-concepts-title" className={styles.conceptTitle}>
            Your grammar map
          </h2>
          <ul className={styles.conceptList} data-look-list="">
            {progress.progress.map((entry) => (
              <li key={entry.conceptId} className={styles.concept}>
                <div className={styles.conceptHeader}>
                  <h3 className={styles.conceptTitle}>{shown(entry.title)}</h3>
                  <span className={styles.status} data-lk-status={nextBuild ? conceptStatusKey(entry) : undefined}>
                    {STATUS_LABELS[conceptStatusKey(entry)]}
                  </span>
                </div>
                <div className={styles.conceptActions}>
                  <Link className={styles.textAction} href={`/grammar/concepts/${entry.conceptId}`}>
                    Read explanation
                  </Link>
                  {/* Hidden until the concept's first lesson is finished. */}
                  {practiceAccess(progress.catalog, gates, entry.conceptId).allowed && (
                    <Link className={styles.textAction} href={`/grammar/practice/${entry.conceptId}`}>
                      Practise now
                    </Link>
                  )}
                </div>
                {!entry.referenceOnly && !entry.covered && !entry.unlocked && (
                  <GrammarPrerequisiteGuidance progress={progress} conceptId={entry.conceptId} />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
