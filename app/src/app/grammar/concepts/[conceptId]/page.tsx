"use client";

import Link from "next/link";
import { useRouteParam } from "@/lib/routeParam";
import { GrammarCardPreviewProvider } from "@/components/GrammarCardPreview";
import { InlineMarkdown } from "@/components/GrammarInlineMarkdown";
import {
  GRAMMAR_UNAVAILABLE_TITLE,
  GrammarBackLink,
  GrammarFixtureNotice,
  GrammarPrerequisiteGuidance,
  GrammarRouteState,
  useGrammarProgress,
  useGrammarTitle,
} from "@/components/GrammarPageState";
import { useNextBuild } from "@/hooks/useNextBuild";
import { practiceAccess } from "@/lib/grammarGates";
import { guidedBuildEnabled } from "@/lib/guidedFlag";
import { ReportFlagButton } from "@/components/ReportProblem";
import { progressGates } from "@/lib/grammarSession";
import styles from "@/components/ForestGrammar.module.css";
import lk from "@/components/LakelandGrammar.module.css";
import { conceptSections } from "../conceptAnchors";
import { ConceptLessonReturn, useConceptAnchor } from "../ConceptLessonReturn";

export default function GrammarConceptPage() {
  const params = { conceptId: useRouteParam("/grammar/concepts/[conceptId]") };
  const { language, progress, state, retry } = useGrammarProgress(params.conceptId);
  const nextBuild = useNextBuild();
  const shown = useGrammarTitle();
  // Guided slice (O3a): a link can open one section, and a page opened from a
  // lesson offers the way back. Nothing of it runs in a build without the flag.
  const guided = guidedBuildEnabled();
  useConceptAnchor(guided && state === "ready" && progress ? progress.catalog : null, params.conceptId);

  if (state !== "ready" || !progress) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Grammar reference</p>
          <h1 className={styles.title}>Concept explanation</h1>
        </header>
        <GrammarRouteState
          state={state === "ready" ? "unavailable" : state}
          loadingLabel="Loading explanation…"
          unavailableTitle={GRAMMAR_UNAVAILABLE_TITLE}
          onRetry={retry}
        />
      </main>
    );
  }

  const concept = progress.catalog.concepts.find((entry) => entry.conceptId === params.conceptId);
  const summary = progress.progress.find((entry) => entry.conceptId === params.conceptId);

  if (!concept || !language) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Grammar reference</p>
          <h1 className={styles.title}>This concept is not available</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableDescription="Choose a concept from the grammar map to continue."
        />
      </main>
    );
  }

  const referenceOnly = concept.publicationForm === "reference_only" || summary?.referenceOnly === true;
  // Hidden until the concept's first lesson is finished.
  const practiceOpen = practiceAccess(progress.catalog, progressGates(progress), concept.conceptId).allowed;
  // Facet ids are internal (fi-olla-identity-l01-s1) and the catalogue carries
  // no facet titles: each lesson's first facet is headed by the lesson's title.
  const lessonHeading = new Map<string, string>();
  for (const lesson of progress.catalog.lessons) {
    const first = lesson.steps[0]?.facetId;
    if (lesson.conceptId === concept.conceptId && first && !lessonHeading.has(first)) lessonHeading.set(first, lesson.title);
  }

  // Each section names the chunks that teach it, so a chunk's link finds it.
  const sectionSteps = new Map(
    guided ? conceptSections(progress.catalog, concept.conceptId).map((section) => [section.sectionId, section.steps.map((step) => `${step.lessonId}:${step.stepId}`).join(" ")]) : []
  );

  return (
    <main className={styles.page}>
      {/* First in the page and kept at the top of the screen: the page opens at a section further down. */}
      {guided && <ConceptLessonReturn conceptId={concept.conceptId} />}
      <header className={styles.header}>
        <GrammarBackLink href="/grammar" label="Back to grammar" />
        <p className={styles.eyebrow}>Reference explanation</p>
        <h1 className={styles.title}>{shown(concept.title)}</h1>
        <p className={styles.lead}>{concept.objective}</p>
        {summary && !referenceOnly && (
          <span
            className={styles.status}
            data-lk-status={nextBuild ? (summary.covered ? (summary.due ? "due" : "covered") : summary.unlocked ? "ready" : "locked") : undefined}
          >
            {summary.covered ? (summary.due ? "Due for review" : "Covered") : summary.unlocked ? "Ready to learn" : "Locked by prerequisites"}
          </span>
        )}
        {referenceOnly && (
          <span className={styles.status} data-lk-status={nextBuild ? "reference" : undefined}>
            Reference only · no scheduled practice
          </span>
        )}
        {/* Report a problem (beta kit item 8). */}
        <ReportFlagButton
          label="Report a problem with this explanation"
          className={nextBuild ? styles.reportLink : "inline-flex min-h-[44px] items-center gap-2 self-start rounded-xl px-1 text-sm font-bold text-(--color-text-dim) hover:text-(--color-text)"}
          target={{
            screen: "grammar_explanation",
            concept: `grammar-explanation:${concept.conceptId}`,
            card: { target: concept.title, syns: [] },
            subject: <span className="font-bold text-(--color-text)">{shown(concept.title)}</span>,
          }}
        >
          Report a problem
        </ReportFlagButton>
      </header>

      <GrammarFixtureNotice catalog={progress.catalog} />
      <GrammarPrerequisiteGuidance progress={progress} conceptId={concept.conceptId} />

      <GrammarCardPreviewProvider language={language}>
        <div className={styles.stack}>
          {concept.explanation.facets.map((facet) => (
            <section
              key={facet.anchor}
              id={facet.anchor}
              className={guided ? `${styles.panel} ${lk.conceptSection}` : styles.panel}
              {...(guided ? { tabIndex: -1, "data-concept-steps": sectionSteps.get(facet.anchor) ?? "" } : {})}
            >
              {lessonHeading.has(facet.facetId) && (
                <h2 className={styles.conceptTitle}>{shown(lessonHeading.get(facet.facetId) ?? "")}</h2>
              )}
              {facet.screens.map((screen, index) => (
                <p key={`${facet.anchor}:${index}`} className={styles.prose}>
                  <InlineMarkdown text={screen} links={facet.links} language={language} />
                </p>
              ))}
            </section>
          ))}

          {!referenceOnly && practiceOpen && (
            <div className={styles.actions}>
              <Link className={styles.primaryAction} href={`/grammar/practice/${concept.conceptId}`}>
                Practise this concept
              </Link>
            </div>
          )}
        </div>
      </GrammarCardPreviewProvider>
    </main>
  );
}
