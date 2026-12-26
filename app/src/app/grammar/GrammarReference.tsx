"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { GRAMMAR_UNAVAILABLE_TITLE, GrammarRouteState, useGrammarTitle } from "@/components/GrammarRouteState";
import { GrammarProse } from "@/components/GrammarProse";
import styles from "@/components/ForestGrammar.module.css";
import { devTitle } from "@/lib/devMark";
import { loadGrammarReference, type ReferenceResult } from "@/lib/grammarReferenceCatalog";
import type { GrammarReferenceCatalog } from "@/lib/grammarReferenceData";
import { referenceBuildEnabled, referenceHref, referenceLanguage } from "@/lib/grammarReferenceLinks";
import { isPublicGrammarReferenceLocation } from "@/lib/offline/grammarIdentity";
import { PRODUCT } from "@/lib/product";
import { LANGUAGE_NAMES, type LanguageCode } from "@/lib/productConfig";
import { SHELL_PARAM, useRouteParam } from "@/lib/routeParam";
import { ConceptExplanation } from "./concepts/ConceptExplanation";
import { conceptReferenceHref } from "./concepts/conceptAnchors";

export function GrammarEntry({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  if (!referenceBuildEnabled() || !isPublicGrammarReferenceLocation(pathname, search)) return children;
  const markers = search.getAll("reference");
  const language = markers.length === 1 ? referenceLanguage(markers[0]) : null;
  if (!language) return <ReferenceStatus state="unavailable" />;
  return <GrammarReference key={language + pathname} code={language} detail={pathname.startsWith("/grammar/concepts/")} />;
}

function ReferenceStatus({ state, retry }: {
  state: Exclude<GrammarRouteState, "ready">;
  retry?: () => void;
}) {
  return (
    <main className={styles.page}>
      <GrammarRouteState state={state} loadingLabel="Loading grammar…" unavailableTitle={GRAMMAR_UNAVAILABLE_TITLE}
        backHref="/" backLabel="Return home" onRetry={state === "offline" || state === "error" ? retry : undefined} />
    </main>
  );
}

function useReferenceCatalog(code: LanguageCode) {
  const [result, setResult] = useState<ReferenceResult | { state: "loading" }>({ state: "loading" });
  const request = useRef(0);
  const retry = useCallback(() => {
    const token = ++request.current;
    setResult({ state: "loading" });
    void loadGrammarReference(code).then((next) => {
      if (request.current === token) setResult(next);
    });
  }, [code]);

  useEffect(() => {
    const workers = code !== "fi" ? navigator.serviceWorker : undefined;
    workers?.addEventListener("controllerchange", retry);
    retry();
    return () => {
      request.current++;
      workers?.removeEventListener("controllerchange", retry);
    };
  }, [code, retry]);
  return { result, retry };
}

function useReferenceTitle(title: string | null) {
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    const current = devTitle(`${title} · ${PRODUCT.displayName}`);
    document.title = current;
    return () => {
      if (document.title === current) document.title = previous;
    };
  }, [title]);
}

interface ReferenceProps {
  code: LanguageCode;
  catalog: GrammarReferenceCatalog;
  heading: string;
}

function GrammarReference({ code, detail }: { code: LanguageCode; detail: boolean }) {
  const { result, retry } = useReferenceCatalog(code);
  if (result.state !== "ready") return <ReferenceStatus state={result.state} retry={retry} />;
  const props = { code, catalog: result.catalog, heading: `${LANGUAGE_NAMES[code]} grammar reference` };
  return detail ? <ReferenceDetail {...props} /> : <ReferenceList {...props} />;
}

function ReferenceList({ code, catalog, heading }: ReferenceProps) {
  const shown = useGrammarTitle();
  useReferenceTitle(heading);
  return (
    <main className={styles.page}>
      <h1 className={styles.title} id="reference-title">{heading}</h1>
      <ol aria-labelledby="reference-title" className={styles.conceptList} data-grammar-reference-ready="">
        {catalog.concepts.map(({ conceptId, title }) => (
          <li key={conceptId} className={styles.concept}>
            <a className={styles.conceptTitle} href={conceptReferenceHref(conceptId, "") + "?reference=" + code}>
              {shown(title)}
            </a>
          </li>
        ))}
      </ol>
    </main>
  );
}

function ReferenceDetail({ code, catalog, heading }: ReferenceProps) {
  const id = useRouteParam("/grammar/concepts/[conceptId]");
  const shown = useGrammarTitle();
  const concept = id === SHELL_PARAM ? undefined : catalog.concepts.find((item) => item.conceptId === id);
  const back = referenceHref(code);
  useReferenceTitle(concept && back ? `${shown(concept.title)} · ${heading}` : null);
  if (!concept || !back) return <ReferenceStatus state="unavailable" />;
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <a className={styles.backLink} href={back}>← {heading}</a>
        <h1 className={styles.title}>{shown(concept.title)}</h1>
        <p className={styles.lead}>{concept.objective}</p>
      </header>
      <div className={styles.stack}>
        <ConceptExplanation
          facets={concept.explanation.facets}
          lessonHeading={catalog.lessonHeadings.get(id) ?? new Map()}
          shown={shown}
          guided={false}
          sectionSteps={new Map()}
          renderScreen={(screen) => <GrammarProse text={screen} />}
        />
      </div>
    </main>
  );
}
