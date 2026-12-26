import type { ReactNode } from "react";
import styles from "@/components/ForestGrammar.module.css";
import lk from "@/components/LakelandGrammar.module.css";

interface ExplanationFacet {
  facetId: string;
  anchor: string;
  screens: readonly string[];
}

export function ConceptExplanation<T extends ExplanationFacet>({
  facets, lessonHeading, shown, guided, sectionSteps, renderScreen,
}: {
  facets: readonly T[];
  lessonHeading: ReadonlyMap<string, string>;
  shown: (title: string) => string;
  guided: boolean;
  sectionSteps: ReadonlyMap<string, string>;
  renderScreen: (screen: string, facet: T) => ReactNode;
}) {
  return facets.map((facet) => (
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
          {renderScreen(screen, facet)}
        </p>
      ))}
    </section>
  ));
}
