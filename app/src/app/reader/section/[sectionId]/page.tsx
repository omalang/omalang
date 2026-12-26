"use client";

/**
 * Read one section.
 *
 * The section is fetched once as a static JSON file and then the page is
 * self-sufficient: colouring, the word panel and both mark actions run against
 * the payload and local state, with no further requests. That is what lets a
 * served section keep working on a train, and it is why resolution happens in
 * the pipeline rather than in the browser.
 *
 * The manifest supplies navigation, the section name and civic eligibility.
 * Public reading never waits for the manifest or course membership.
 *
 * THE READING COLUMN IS THE PAGE. Everything that is not prose — where you are,
 * where the text came from, what is recorded about it — sits beside the reading
 * rather than above it, and the two controls a reader actually reaches for
 * while reading (Highlights, Reading settings) stay visible instead of hiding
 * behind an icon. Nothing here reports a percentage: the document and section
 * figures are computed from different units against different thresholds, so
 * until that contract is reconciled the honest number is no number.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { visitorRead } from "@/lib/reader/visitorRead";
import { loadVisitorSection } from "@/lib/reader/visitorDocument";
import { clearVisitorSession } from "@/lib/reader/catalogue";
import {useReaderSnapshot} from "@/hooks/useReaderSnapshot";
import {accountOwnedStorageKey, ANONYMOUS_ACCOUNT_ID} from "@/lib/localNamespace";
import {currentVisitor, stillCurrent} from "@/lib/reader/readerAccess";
import { accountsConfigured } from "@/lib/previewBuild";
import { operation, readerManifest, readerSection, readerPrivateApiServed } from "@/lib/reader/privateLibrary";
import { SHELL_PARAM,useRouteParam } from "@/lib/routeParam";
import {
  SectionReader,
  type KnownLevel,
  type PlaceMarks,
} from "@/components/reader/SectionReader";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { HighlightLegend } from "@/components/reader/HighlightLegend";
import { LakelandReading } from "@/components/reader/LakelandReading";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { useNextBuild } from "@/hooks/useNextBuild";
import { usePageGround } from "@/hooks/usePageGround";
import { useTheme } from "@/hooks/useTheme";
import {
  documentIdOf,
  isPrivateDocumentId,
  isPrivateReaderId,
  neighbours,
  rememberPosition,
  type DocumentManifest,
} from "@/lib/reader/documentManifest";
import {
  emptyProgress,
  loadProgress,
  saveProgress,
  type SectionProgress,
} from "@/lib/reader/sectionProgress";
import { markFromReading } from "@/lib/reader/actions";
import { mergeDerived } from "@/lib/reader/derivedLevel";
import {
  invalidate,
  schedulerStateByNid,
  subscribeDerivationRevision,
  type SchedulerCardSnapshot,
} from "@/lib/scheduler";
import type { SectionPayload } from "@/lib/reader/section";
import { loadCourseCardIds } from "@/lib/content";
import { cardedIds, civicLanguage, sectionCardIds, sectionReadiness } from "@/lib/reader/civicReadiness";
import { parsePrivateSectionId, isPrivateSectionId } from "@/lib/reader/sectionSource";
import { fetchCatalogueEntry } from "@/lib/reader/catalogue";
import { admitsReaderLanguage, isReaderAvailable, languageName } from "@/lib/reader/language";
import {
  bookmarkAfterLoad,
  ownsResult,
  stateForRejection,
  stateForResult,
  type SectionLoadState,
} from "@/lib/reader/sectionLoad";
import { READING_SETTINGS_ID, ReadingSettingsPanel } from "@/components/reader/ReadingSettingsPanel";
import {
  applyReaderPageTheme,
  DEFAULT_SETTINGS,
  PAGE_COLOURS,
  loadSettings,
  proseStyle,
  saveSettings,
  type ReadingSettings,
} from "@/lib/reader/readingSettings";

/** What is known about this section's recorded knowledge, including "nothing". */
type KnowledgeStatus = "loading" | "ready" | "unavailable";

const EMPTY_PROGRESS = emptyProgress();
const EMPTY_CARDS = new Map<string, SchedulerCardSnapshot>();

const EYEBROW =
  "text-[9.5px] font-black tracking-[.12em] text-(--color-text-faint)";
const QUIET_LINK =
  "inline-flex min-h-[44px] items-center text-[13px] font-black text-(--color-accent) underline";

export default function ReaderSectionPage() {
  const sectionId = useRouteParam("/reader/section/[sectionId]");
  return <Reading key={sectionId} sectionId={sectionId}/>;
}
function Reading({sectionId}:{sectionId:string}) {
  const snapshot = useReaderSnapshot(`/reader/section/${sectionId}`);
  const visitorReadOnly = snapshot.mode.kind === "visitor";
  const settingsOwner = visitorReadOnly ? ANONYMOUS_ACCOUNT_ID : snapshot.accountId;
  const isShell = !sectionId || sectionId === SHELL_PARAM;
  const privateSection = parsePrivateSectionId(sectionId);
  const ownerSection = privateSection !== null && snapshot.mode.kind === "owner" && stillCurrent(snapshot);
  const staticExport = !readerPrivateApiServed();
  const blocked = staticExport && !isShell && isPrivateReaderId(sectionId) && !ownerSection;
  const stopped = isShell || blocked;
  const readerAvailable = isReaderAvailable() && (blocked || !isPrivateSectionId(sectionId) || ownerSection);
  const nextBuild = useNextBuild();
  const [loadedState, setState] = useState<SectionLoadState>({ kind: "loading" });
  const [loadedManifest, setManifest] = useState<DocumentManifest | null>(null);
  const [loadedLicence, setLicence] = useState<{
    attribution?: string | null;
    licence?: string | null;
  } | null>(null);
  const [loadedProgress, setProgress] = useState<SectionProgress>(emptyProgress);
  const [persisted, setPersisted] = useState(true);
  const [loadedKnowledge, setKnowledge] = useState<KnowledgeStatus>("loading");
  /** Bumped by Retry, which is a new attempt at the same address. */
  const [attempt, setAttempt] = useState(0);
  // Card state per realization id, keyed as the scheduler keys it (string nid).
  const [loadedCardsState, setCardsState] = useState<{
    section: SectionPayload;
    cards: Map<string, SchedulerCardSnapshot>;
  } | null>(null);
  const [loadedMembershipState, setMembershipState] = useState<{
    section: SectionPayload;
    ids: readonly string[];
  } | null>(null);

  // Hide the previous route synchronously, before its effects are cleaned up.
  const state: SectionLoadState = blocked ? { kind: "missing" } : isShell ? { kind: "loading" } : loadedState;
  const documentId = stopped ? null : privateSection?.documentId ?? documentIdOf(sectionId);
  const manifest = stopped ? null : loadedManifest;
  const licence = stopped ? null : loadedLicence;
  const progress = stopped ? EMPTY_PROGRESS : loadedProgress;
  const knowledge = stopped ? "loading" : loadedKnowledge;
  const cardsState = stopped ? null : loadedCardsState;
  const membershipState = stopped ? null : loadedMembershipState;
  const [settings, setSettings] = useState<ReadingSettings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quietSectionId, setQuietSectionId] = useState<string | null>(null);
  const quiet = sectionId !== null && quietSectionId === sectionId;
  function onToggleQuiet() {
    if (quiet) {
      setQuietSectionId(null);
      return;
    }
    setSettingsOpen(false);
    setQuietSectionId(sectionId);
  }
  // Today's Reading settings button: closing the settings gives focus back to it.
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const lastLightPage = useRef<ReadingSettings["page"]>("linen");

  /**
   * Which request the page belongs to.
   *
   * A reader who taps through three sections in a second has three requests in
   * flight, and the slowest may answer last. The route it was made for and the
   * attempt number are both recorded, so a response that outlived its route --
   * or an earlier retry of the SAME route -- is discarded rather than allowed
   * to repaint the section now on screen or write its address as the position.
   */
  const routeRef = useRef<{ sectionId: string | null; sequence: number }>({
    sectionId: null,
    sequence: 0,
  });

  // Read once on mount rather than during render: localStorage is unavailable
  // on the server, and reading it in render would make the first paint differ
  // between server and client.
  useEffect(() => {
    if (!readerAvailable || stopped || !(visitorReadOnly ? currentVisitor(snapshot) : stillCurrent(snapshot))) return;
    const loaded = loadSettings(settingsOwner);
    setSettings(loaded);
    if (loaded.page !== "night") lastLightPage.current = loaded.page;
  }, []);

  // Keep the last light subtype across a Night detour, including when Night
  // was selected in this panel and the global header is used to leave it.
  useEffect(() => {
    if (settings.page !== "night") lastLightPage.current = settings.page;
  }, [settings.page]);

  /**
   * Keep the page colour and the app theme agreed.
   *
   * They are two faces of one switch, and the header toggle can move one of
   * them without going through the reading-settings panel. Left unwatched that
   * produces a light page inside a dark app -- the exact state the shared
   * switch exists to prevent -- so the theme is followed (useTheme, the one
   * subscription every theme control reads) and the page follows it.
   *
   * Only the night/not-night distinction is mirrored. Someone who chose sepia
   * and then turns the lights off should come back to sepia, not to linen, so
   * leaving night restores the last light page rather than a default.
   */
  const theme = useTheme();
  useEffect(() => {
    // Unknown until hydration ends; the class the boot script set arrives next.
    if (theme === null) return;
    const dark = theme === "dark";
    setSettings((current) => {
      const isNight = current.page === "night";
      if (dark) {
        if (!isNight) lastLightPage.current = current.page;
        return isNight ? current : { ...current, page: "night" };
      }
      return isNight
        ? { ...current, page: lastLightPage.current }
        : current;
    });
  }, [theme]);

  const pageRef = useRef(settings.page);
  useEffect(() => { pageRef.current = settings.page; }, [settings.page]);

  const applySettings = useCallback((next: ReadingSettings) => {
    if (!(visitorReadOnly ? currentVisitor(snapshot) : stillCurrent(snapshot))) return;
    const darkChanged = PAGE_COLOURS[next.page].dark !== PAGE_COLOURS[pageRef.current].dark;
    pageRef.current = next.page;
    if (next.page !== "night") lastLightPage.current = next.page;
    setSettings(next);
    saveSettings(next, settingsOwner);
    // The night page IS the app's dark theme. Two switches that both dim the
    // screen would let you land on a dark page inside a light app, and no
    // reading position is served by that state.
    // Only crossing into or out of night changes the app theme. Keep Follow device otherwise.
    if (darkChanged) applyReaderPageTheme(next.page);
  }, []);

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  useEffect(() => {
    setQuietSectionId(previous => previous === sectionId ? previous : null);
    if (!readerAvailable) return;
    const request = {
      sectionId,
      sequence: routeRef.current.sequence + 1,
    };
    routeRef.current = request;
    setState({ kind: "loading" });
    setManifest(null);
    setLicence(null);
    setKnowledge("loading");
    setCardsState(null);
    setMembershipState(null);
    if (stopped) {
      setProgress(emptyProgress());
      return;
    }
    if (!visitorReadOnly && !stillCurrent(snapshot)) return;
    const controller = new AbortController();
    if (visitorReadOnly) {
      const read = visitorRead(snapshot, controller);
      if (!read) return;
      const owns = () => read.current() && ownsResult(request, routeRef.current, read.signal);
      loadVisitorSection(sectionId, read.signal, read.language).then(result => {
        if (!owns()) return;
        if (!result) {
          setState({ kind: "missing" });
          return;
        }
        // One React commit for the verified body, owner and credit.
        setManifest(result.manifest);
        setKnowledge("ready");
        setState({ kind: "ready", section: result.section });
      }).catch(error => {
        if (owns() && stateForRejection(error, read.signal)) setState({ kind: "failed" });
      });
      return () => controller.abort();
    }
    const owns = () => stillCurrent(snapshot)&&ownsResult(request, routeRef.current, controller.signal);

    setProgress(loadProgress(sectionId,snapshot.accountId));

    // A public section is a static file; a private one is derived per request
    // from the account's own text. `fetchSection` picks by id shape, so the
    // page does not need to know which kind it is showing.
    const read=operation(snapshot,controller.signal);
    const contents=documentId?readerManifest(read,documentId):Promise.resolve(null);
    void contents.then(value=>{
      if(!owns())return;
      setManifest(value && Array.isArray(value.sections) &&
        value.sections.every(entry=>typeof entry?.id==="string") ? value : null);
    });
    const payload = privateSection ? contents.then(value=>readerSection(read,sectionId,value))
      : readerSection(read,sectionId,null);
    payload
      .then((result) => {
        if (!owns()) return;
        const invalid = result.kind === "ready" &&
          (result.section.id !== sectionId || !admitsReaderLanguage(result.section.lang));
        const loginUnavailable = result.kind === "unauthenticated" && staticExport && !accountsConfigured();
        const next = stateForResult(invalid || loginUnavailable ? { kind: "missing" } : result);
        setState(next);
        /*
          THE POSITION IS WRITTEN HERE AND NOWHERE ELSE. Writing it on
          navigation meant a mistyped address, a signed-out private section or
          a failed fetch all became "where you left off", so returning to the
          book reopened the one thing that had just refused to open.
        */
        const bookmark = bookmarkAfterLoad(next, sectionId, documentId);
        if (bookmark) rememberPosition(bookmark.documentId, bookmark.sectionId,snapshot.accountId,accountOwnedStorageKey);
      })
      .catch((error: unknown) => {
        // An abort is the reader moving on, not a failure to report.
        const next = stateForRejection(error, controller.signal);
        if (next && owns()) setState(next);
      });

    return () => controller.abort();
  }, [sectionId, documentId, attempt, readerAvailable, isShell, blocked]);

  /**
   * The licence to print, from the catalogue, when the manifest has none.
   *
   * CC BY requires the credit wherever the work is offered, and the reading
   * screen is where it is offered. Only public documents, only when the
   * manifest did not carry it, and never in place of a real attribution.
   */
  useEffect(() => {
    if (!readerAvailable || visitorReadOnly || !documentId || isPrivateDocumentId(documentId)) return;
    if (manifest?.attribution || manifest?.licence || licence) return;
    if (state.kind !== "ready") return;
    const controller = new AbortController();
    fetchCatalogueEntry(documentId, controller.signal).then((entry) => {
      if (stillCurrent(snapshot)&&!controller.signal.aborted && entry) setLicence({ attribution: entry.attribution, licence: entry.licence });
    });
    return () => controller.abort();
  }, [documentId, manifest, licence, state, readerAvailable]);

  const loadedSection = state.kind === "ready" ? state.section : null;
  const ids = useMemo(() => !visitorReadOnly && loadedSection ? sectionCardIds(loadedSection) : null, [loadedSection, visitorReadOnly]);
  const cards = cardsState?.section === loadedSection ? cardsState.cards : EMPTY_CARDS;

  // Card state for every headword in this section. The card
  // decides the colour wherever there is one; `progress` is the fallback for
  // words the course has never scheduled.
  //
  // Re-read whenever the scheduler's derivation changes, so studying a word in
  // a session and coming back to the page shows the new rung rather than a
  // snapshot from page load.
  useEffect(() => {
    if (!loadedSection || !ids) return;
    const section = loadedSection;
    let cancelled = false;
    let readSequence = 0;

    const read = () => {
      if(!stillCurrent(snapshot))return;
      const sequence = ++readSequence;
      // The SECTION's language again, not the app's: a Finnish document read
      // while the app is set to Swedish must not colour its words from the
      // Swedish schedule.
      schedulerStateByNid(ids.requested, undefined, section.lang)
        .then((snapshots) => {
          if (!stillCurrent(snapshot)||cancelled || sequence !== readSequence) return;
          setCardsState({ section, cards: snapshots });
          setKnowledge("ready");
        })
        // A scheduler failure must leave the page readable; the words simply
        // keep whatever the local marks say. It must NOT leave the page
        // claiming nothing is recorded, which is a statement about data we
        // just failed to read.
        .catch(() => {
          if (stillCurrent(snapshot)&&!cancelled && sequence === readSequence) setKnowledge("unavailable");
        });
    };

    read();
    const unsubscribe = subscribeDerivationRevision(read);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [loadedSection, ids]);

  // What the reader actually paints: derived rungs laid over local marks.
  const effective = useMemo<SectionProgress>(
    () => ({
      lemma: mergeDerived(progress.lemma, cards),
      instance: progress.instance,
    }),
    [progress, cards]
  );

  /**
   * Apply a change to the stored marks.
   *
   * Takes an updater rather than a finished value so it reads the CURRENT
   * marks, not whatever the callback closed over. Two taps in one tick used to
   * build their new map from the same stale `progress` and the second silently
   * dropped the first.
   */
  const commit = useCallback(
    (update: (current: SectionProgress) => SectionProgress) => {
      setProgress((current) => {
        if (stopped || !stillCurrent(snapshot)) return current;
        const next = update(current);
        setPersisted(saveProgress(sectionId, next,snapshot.accountId));
        return next;
      });
    },
    [sectionId, stopped, snapshot]
  );

  const onMarkLemma = useCallback(
    (realizationId: number, level: KnownLevel, places?: PlaceMarks) => {
      commit((current) => {
        const lemma = new Map(current.lemma);
        lemma.set(realizationId, level);
        if (!places?.size) return { lemma, instance: current.instance };
        // The word's old marks of single places go with the tap, and come back with its Undo.
        const instance = new Map(current.instance);
        for (const [index, old] of places) {
          if (old === undefined) instance.delete(index);
          else instance.set(index, old);
        }
        return { lemma, instance };
      });

      // The mark is also a request to the course: Learning
      // stages the word in Words from Reading, Known seeds it at the
      // already-known interval, and dropping below Known takes that seed back.
      //
      // The local mark is NOT the display source -- a card outranks it
      // wherever one exists (see `effective`). It is the fallback for words
      // the course has never scheduled, which is most of a page.
      //
      // Deliberately not awaited: a learner tapping a rung must see it change
      // instantly, and IndexedDB is slower than a tap. A failure here loses
      // the staging, not the mark.
      //
      // The SECTION's language, never the app's: the reader can have the app
      // set to Swedish with a Finnish document open, and realization ids are
      // language-scoped.
      const lang = state.kind === "ready" ? state.section.lang : null;
      if (lang && stillCurrent(snapshot) && state.kind==="ready" && state.section.realizations[String(realizationId)]) {
        void markFromReading({
          currentReader:()=>stillCurrent(snapshot),
          realizationId,
          level,
          lang,
          // What the word shows now, card included -- so dropping a word the
          // course calls known can take that back. Read from `effective`
          // rather than the stored marks, because the card is what the learner
          // is actually looking at.
          current: effective.lemma.get(realizationId),
          markedKnown: cards.get(String(realizationId))?.markedKnown === true,
        })
          // Refresh after writes settle, including a partially successful action.
          .finally(()=>{if(stillCurrent(snapshot))invalidate();})
          .catch(() => {});
      }
    },
    [commit, state, effective, cards]
  );

  const nav = useMemo(
    () => neighbours(manifest, sectionId ?? ""),
    [manifest, sectionId]
  );

  const language = readerAvailable && !stopped && !visitorReadOnly ? civicLanguage(sectionId, loadedSection, manifest, nav.index) : null;
  useEffect(() => {
    setMembershipState(null);
    if (!stillCurrent(snapshot)||!language || !loadedSection || !ids?.direct.length) return;
    let cancelled = false;
    loadCourseCardIds(language)
      .then((membership) => {
        if (!cancelled && stillCurrent(snapshot)) setMembershipState({ section: loadedSection, ids: cardedIds(ids.direct, membership) });
      })
      .catch(() => {
        if (!cancelled && stillCurrent(snapshot)) setMembershipState({ section: loadedSection, ids: [] });
      });
    return () => { cancelled = true; };
  }, [language, loadedSection, ids]);

  const readyToRead = sectionReadiness(language, loadedSection, knowledge, membershipState, cardsState);

  // This screen's own ground: the reading page's colour once the section is
  // ready, the page surface before (the next build draws those states on
  // it). Under the next build's header chrome the header takes it too, so the
  // two meet unbroken; with the flag off nothing is published.
  usePageGround(
    !readerAvailable ? null : state.kind === "ready" ? PAGE_COLOURS[settings.page].background : LAKELAND_SURFACE_GROUND
  );

  if (!readerAvailable) return <ReaderUnavailable />;

  const retry = visitorReadOnly ? clearVisitorSession : () => setAttempt((count) => count + 1);
  if (nextBuild) {
    return (
      <LakelandReading
        visitorReadOnly={visitorReadOnly}
        state={state}
        documentId={documentId}
        manifest={manifest}
        nav={nav}
        licence={licence}
        persisted={persisted}
        knowledge={knowledge}
        readyToRead={readyToRead}
        progress={effective}
        settings={settings}
        quiet={quiet}
        onToggleQuiet={onToggleQuiet}
        settingsOpen={settingsOpen}
        onToggleSettings={() => setSettingsOpen((open) => !open)}
        onCloseSettings={closeSettings}
        onSettings={applySettings}
        onMarkLemma={visitorReadOnly ? undefined : onMarkLemma}
        onRetry={retry}
      />
    );
  }

  const contentsHref = documentId ? `/reader/document/${documentId}` : null;

  if (state.kind === "loading") {
    return (
      <p className="p-6 text-(--color-text-dim)" role="status">
        Loading section…
      </p>
    );
  }
  if (state.kind === "unauthenticated") {
    // Distinct from "missing" on purpose. A private document is unreachable
    // when the session lapses, and calling that a missing section sends the
    // reader hunting for a problem with their library instead of signing in.
    return (
      <div className="p-6">
        <p className="mb-2 text-(--color-text-mid)">
          Sign in to read from your own library.
        </p>
        <Link href="/login" className={QUIET_LINK}>
          Sign in
        </Link>
      </div>
    );
  }
  if (state.kind === "failed") {
    /*
      Not "missing". The request went wrong -- offline, a server error, an
      unreadable body -- and the section may well still be there, so the offer
      is to try again rather than to give up on it. A 404 gets the other state.
    */
    return (
      <div className="p-6">
        <p className="mb-2 text-(--color-text-mid)">
          This section couldn’t load.
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <button
            onClick={retry}
            className="min-h-[44px] rounded-xl bg-(--color-accent) px-5 text-[13px] font-black text-(--color-on-accent) shadow-[0_3px_0_color-mix(in_srgb,var(--color-accent)_55%,black)]"
          >
            Try again
          </button>
          {contentsHref ? (
            <Link href={contentsHref} className={QUIET_LINK}>
              Back to contents
            </Link>
          ) : null}
          <Link href="/reader/library" className={QUIET_LINK}>
            Back to the library
          </Link>
        </div>
      </div>
    );
  }
  if (state.kind === "missing") {
    return (
      <div className="p-6">
        <p className="mb-2 text-(--color-text-mid)">
          That section is not available.
        </p>
        <Link href="/reader/library" className={QUIET_LINK}>
          Back to the library
        </Link>
      </div>
    );
  }

  const page = PAGE_COLOURS[settings.page];
  const entry = nav.index >= 0 ? manifest?.sections[nav.index] ?? null : null;
  const sectionTitle =
    entry?.label ??
    state.section.blocks.find((block) => block.k === "heading")?.t ??
    "Section";
  const source = manifest?.attribution || manifest?.licence ? manifest : licence;
  const isPrivate = Boolean(documentId && isPrivateDocumentId(documentId));
  const marked = effective.lemma.size > 0 || effective.instance.size > 0;

  return (
    <div
      className="min-h-screen"
      style={{ background: page.background, color: page.text }}
    >
      <div className="mx-auto max-w-5xl px-4 py-6">
        <nav
          aria-label="Reader"
          className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm"
        >
          {contentsHref ? (
            <Link href={contentsHref} className={QUIET_LINK}>
              ‹ Contents
            </Link>
          ) : null}
          <Link href="/reader/library" className={QUIET_LINK}>
            Reader library
          </Link>
          {/* A failed write must be visible, not silent: the learner is still
              marking words and would otherwise assume they were kept. */}
          {persisted ? null : (
            <span className="text-[13px] font-black text-(--color-cloudberry)">
              progress not saved
            </span>
          )}
        </nav>

        <div className="md:grid md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] md:gap-10">
          <aside className="mb-7 md:mb-0">
            <p className={EYEBROW}>
              {isPrivate ? "YOUR LIBRARY" : "PUBLIC READING"}
            </p>
            <h1
              className="mt-1 text-[1.6rem] font-black leading-tight tracking-[-.01em]"
              lang={state.section.lang}
            >
              {sectionTitle}
            </h1>
            {manifest ? (
              <p className="mt-1.5 text-[13px] font-extrabold text-(--color-text-dim)">
                {contentsHref ? (
                  <Link href={contentsHref} className="underline">
                    {manifest.title}
                  </Link>
                ) : (
                  manifest.title
                )}
              </p>
            ) : null}
            <p className="mt-1 text-[12px] font-extrabold text-(--color-text-dim)">
              {languageName(state.section.lang)}
              {manifest && nav.index >= 0
                ? ` · Section ${nav.index + 1} of ${manifest.sections.length}`
                : null}
            </p>

            {source?.attribution || source?.licence ? (
              <details className="mt-3 border-t border-(--color-border-hairline) pt-1">
                <summary className="inline-flex min-h-[44px] cursor-pointer items-center text-[12px] font-black text-(--color-accent)">
                  Source and licence
                </summary>
                {/* CC BY requires the credit wherever the work is offered, and
                    the whole supplied string is the credit: it names the site,
                    the licence and the modifications made in extraction. */}
                {source.attribution ? (
                  <p className="text-[11.5px] font-bold text-(--color-text-dim)">
                    {source.attribution}
                  </p>
                ) : null}
                {source.licence ? (
                  <p className="mt-1 text-[11.5px] font-bold text-(--color-text-dim)">
                    Licence: {source.licence}
                  </p>
                ) : null}
              </details>
            ) : isPrivate ? (
              <p className="mt-3 border-t border-(--color-border-hairline) pt-3 text-[11.5px] font-bold text-(--color-text-dim)">
                Private to your account.
              </p>
            ) : null}

            {/*
              What is recorded, said only about what was actually read. An empty
              answer from a failed read is not an empty state, and saying "no
              knowledge" on the strength of one is a claim about the learner
              made out of our own error.
            */}
            <div className="mt-3 border-t border-(--color-border-hairline) pt-3 text-[11.5px] font-bold text-(--color-text-dim)">
              {knowledge === "loading" && !marked ? (
                <p>Checking what is recorded for this section…</p>
              ) : marked ? (
                <p>
                  Some words in this section have recorded knowledge.
                  {settings.highlights
                    ? " Marked words are highlighted below."
                    : " Turn on Highlights to see which."}
                </p>
              ) : knowledge === "unavailable" ? (
                <p>
                  Word knowledge is unavailable for this section. Select a word
                  to look it up.
                </p>
              ) : (
                <p>
                  Select a word to look it up.
                </p>
              )}
            </div>
          </aside>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {!visitorReadOnly && <button
                onClick={() =>
                  applySettings({ ...settings, highlights: !settings.highlights })
                }
                aria-pressed={settings.highlights}
                // The legend describes the toggle while it is showing, so the
                // key is announced with the control that turned it on rather
                // than being a stray line of colour names.
                aria-describedby={
                  settings.highlights ? "reader-highlight-legend" : undefined
                }
                className="min-h-[44px] rounded-[11px] border-2 border-(--color-border-hairline) px-3.5 text-[12px] font-black text-(--color-text-mid)"
              >
                Highlights: {settings.highlights ? "on" : "off"}
              </button>}
              <button
                ref={settingsTrigger}
                onClick={() => setSettingsOpen((open) => !open)}
                aria-expanded={settingsOpen}
                aria-controls={settingsOpen ? READING_SETTINGS_ID : undefined}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-[11px] border-2 border-(--color-accent) px-3.5 text-[12px] font-black text-(--color-accent) shadow-[0_2px_0_color-mix(in_srgb,var(--color-accent)_25%,transparent)]"
              >
                <span aria-hidden className="text-[13px]">
                  Aa
                </span>
                Reading settings
              </button>
            </div>
            {!visitorReadOnly && settings.highlights ? (
              <HighlightLegend id="reader-highlight-legend" />
            ) : null}
            {settingsOpen ? (
              <ReadingSettingsPanel
                visitorReadOnly={visitorReadOnly}
                settings={settings}
                onChange={applySettings}
                onClose={() => setSettingsOpen(false)}
                trigger={settingsTrigger}
              />
            ) : null}

            <div className="mt-5">
              <SectionReader
                visitorReadOnly={visitorReadOnly}
                section={state.section}
                proseStyle={proseStyle(settings)}
                showHighlights={!visitorReadOnly && settings.highlights}
                lemmaLevels={effective.lemma}
                instanceLevels={effective.instance}
                pageTitle={sectionTitle}
                onMarkLemma={visitorReadOnly ? undefined : onMarkLemma}
              />
            </div>

            <footer className="mt-10 border-t border-(--color-border-hairline) pt-4">
              {manifest && nav.index >= 0 ? (
                <p className={EYEBROW}>
                  END OF SECTION {nav.index + 1} OF {manifest.sections.length}
                </p>
              ) : null}
              {/* Named destinations, and named ends. "Next →" tells a reader
                  nothing about where they are going, and silence at the last
                  section reads as a broken control rather than as the end of
                  the book. Nothing starts the next section on its own. */}
              <nav
                aria-label="Sections"
                className="mt-2 flex flex-wrap items-start justify-between gap-4 text-sm"
              >
                {nav.previous ? (
                  <Link
                    href={`/reader/section/${nav.previous.id}`}
                    className="max-w-[45%] min-w-0"
                  >
                    <span className={`block ${EYEBROW}`}>PREVIOUS SECTION</span>
                    <span className="mt-0.5 inline-flex min-h-[44px] items-center text-[13px] font-black text-(--color-accent) underline">
                      ← {nav.previous.label}
                    </span>
                  </Link>
                ) : (
                  <span className="text-[12px] font-extrabold text-(--color-text-faint)">
                    {manifest ? "First section" : ""}
                  </span>
                )}
                {nav.next ? (
                  <Link
                    href={`/reader/section/${nav.next.id}`}
                    className="max-w-[45%] min-w-0 text-right"
                  >
                    <span className={`block ${EYEBROW}`}>NEXT SECTION</span>
                    <span className="mt-0.5 inline-flex min-h-[44px] items-center text-[13px] font-black text-(--color-accent) underline">
                      {nav.next.label} →
                    </span>
                  </Link>
                ) : (
                  <span className="text-[12px] font-extrabold text-(--color-text-faint)">
                    {manifest ? "Last section" : ""}
                  </span>
                )}
              </nav>
              {contentsHref ? (
                <Link href={contentsHref} className={`mt-2 ${QUIET_LINK}`}>
                  Back to contents ↑
                </Link>
              ) : null}
              {!visitorReadOnly && <p className="mt-1 text-[11px] font-bold text-(--color-text-faint)">
                Opening a section does not mark it as read.
              </p>}
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
