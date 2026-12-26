"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PRODUCT } from "@/lib/product";
import {
  getStoredLanguage,
  linkedLanguageOrDefault,
  getStoredLearnCount,
  LANGUAGE_NAMES,
  loadIndex,
  loadSearch,
  type ContentIndex,
  type LanguageCode,
  ContentVersionChangedError,
} from "@/lib/content";
import { deriveCustomList } from "@/lib/customLesson";
import { appendCustomAdd, appendCustomRemove } from "@/lib/events";
import { learnNowCounts, learnNowLaunch, learnNowHref, learnNowStageView, type LearnNowLaunch } from "@/lib/learnNowLaunch";
import { PRACTICE_NOTE, TRY_AGAIN, practiseWordsCopy, wordsCopy } from "@/lib/learnerTerms";
import { searchVisitState, useSearchOpenedFromLibrary } from "@/lib/searchOrigin";
import { buildSearchReturnTo } from "@/lib/sessionNavigation";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import {
  linkedSearchLanguage,
  resolveSearchGroups,
  searchFailureAction,
  type SearchGroup,
} from "@/lib/searchIdentity";
import { useNextBuild } from "@/hooks/useNextBuild";
import { isAnonymousGuest } from "@/lib/guestAccess";
import { GuestSignInGate } from "@/components/GuestSignInGate";
import { GUEST_SIGN_IN_GATE_COPY } from "@/components/guestSignInGateCopy";
import { useBrowseLook } from "@/components/BrowseLook";
import { BrowseLookBoundary } from "@/components/BrowseLookBoundary";
import { BackChevron, SearchGlyph } from "@/components/BrowseParts";
import { LoadFailedCard } from "@/components/NoticeCard";
import { openLessonRows, startableHere } from "./openLessonRows";
import { ResultGroup } from "./ResultGroup";

export default function SearchPage() {
  if (isAnonymousGuest()) return <SearchGuestGate />;
  return <Suspense fallback={null}><SearchPageInner /></Suspense>;
}

function SearchGuestGate() {
  const router = useRouter();
  const nextBuild = useNextBuild();
  return <GuestSignInGate nextBuild={nextBuild} message={GUEST_SIGN_IN_GATE_COPY.search} onBack={() => router.push("/")} />;
}

function SearchPageInner() {
  const router = useRouter();
  // Before the effect that rewrites the address, which keeps this visit's mark.
  const fromLibrary = useSearchOpenedFromLibrary();
  const searchParams = useSearchParams();
  const queryParam = searchParams.get("q") ?? "";
  const linkedCourse = useRef(searchParams.get("lang") ?? linkedSearchLanguage(searchParams.get("g"))).current;
  // A selection carried back from a lesson, applied once when the same
  // query's results resolve. Captured at mount so URL syncing can't lose it.
  const pendingRestoreRef = useRef<{ query: string; group: string; location: string | null } | null>(
    searchParams.get("g") ? { query: queryParam.trim(), group: searchParams.get("g")!, location: searchParams.get("l") } : null
  );
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof loadSearch>>["rows"] | null>(null);
  const [index, setIndex] = useState<ContentIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resolutionError, setResolutionError] = useState<string | null>(null);
  const [query, setQuery] = useState(queryParam);
  const [debouncedQuery, setDebouncedQuery] = useState(queryParam);
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  const [resolving, setResolving] = useState(false);
  const [customSet, setCustomSet] = useState<Set<string>>(() => new Set());
  const gatingOwnerMode = useGatingOwnerMode();
  // Unlock cascade §5.2. Nothing is startable until this state is known;
  // a null evaluation is the ungated tree.
  const { state: gatingState, error: gatingError } = useCourseGating(lang, gatingOwnerMode);
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [selectedLocationKeys, setSelectedLocationKeys] = useState<Record<string, string>>({});
  const [customError, setCustomError] = useState<string | null>(null);
  const [loadRetryNonce, setLoadRetryNonce] = useState(0);
  const versionRetryRef = useRef<string | null>(null);
  const [resolutionRetryNonce, setResolutionRetryNonce] = useState(0);
  const [scrollTargetKey, setScrollTargetKey] = useState<string | null>(null);
  const busyRef = useRef<Set<string>>(new Set());
  const currentSelectionRef = useRef<Parameters<typeof buildSearchReturnTo>[1]>({});
  const requestRef = useRef(0);
  // The next build's look (LakelandBrowse): a page, on the surface.
  const nextBuild = useNextBuild();

  // In a profiled course only words of open lessons are listed. Made once for
  // each rows and gating result, not on every letter typed.
  const evaluation = gatingState?.evaluation;
  const verified = !gatingError && gatingState?.index.version === index?.version &&
    gatingState?.lakes?.mode === "lakes" && evaluation ? evaluation : null;
  // A saved selection waits for this, and no longer: read, or failed to read.
  const accessSettled = !index?.profile_sha256 || Boolean(gatingError) || gatingState !== null;
  const visibleRows = useMemo(() => {
    if (!index || !rows || !index.profile_sha256) return rows;
    return verified ? openLessonRows(index, rows, verified) : [];
  }, [index, rows, verified]);

  useEffect(() => {
    setLang(linkedLanguageOrDefault(linkedCourse) ?? getStoredLanguage());
  }, [linkedCourse]);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    setRows(null);
    setIndex(null);
    setGroups([]);
    setExpandedGroupKey(null);
    setSelectedLocationKeys({});
    setError(null);
    Promise.all([loadSearch(lang), loadIndex(lang), deriveCustomList({ lang })])
      .then(([search, nextIndex, custom]) => {
        if (cancelled) return;
        setRows(search.rows);
        setIndex(nextIndex);
        setCustomSet(new Set(custom));
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        if (
          reason instanceof ContentVersionChangedError &&
          versionRetryRef.current !== reason.toVersion
        ) {
          // Re-shipped course: retry once against the new version.
          versionRetryRef.current = reason.toVersion;
          setLoadRetryNonce((nonce) => nonce + 1);
          return;
        }
        setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => { cancelled = true; };
  }, [lang, loadRetryNonce]);

  useEffect(() => {
    // A navigation to another query abandons a restore still waiting for the
    // old one, which would otherwise block the live URL.
    if (pendingRestoreRef.current && pendingRestoreRef.current.query !== queryParam.trim()) {
      pendingRestoreRef.current = null;
    }
    setQuery(queryParam);
    setDebouncedQuery(queryParam);
  }, [queryParam]);

  // Bring a restored group into view once it has rendered expanded.
  // A short delay lets route-change scroll handling settle first.
  useEffect(() => {
    if (!scrollTargetKey) return;
    const timer = setTimeout(() => {
      const element = document.querySelector(`[data-search-group-key="${CSS.escape(scrollTargetKey)}"]`);
      element?.scrollIntoView({ block: "start" });
      setScrollTargetKey(null);
    }, 120);
    return () => clearTimeout(timer);
  }, [scrollTargetKey, groups]);

  const routeLanguage = PRODUCT.id === "omalang" && linkedCourse != null ? lang : null;
  const currentSelection = {
    language: routeLanguage,
    group: expandedGroupKey,
    location: expandedGroupKey ? selectedLocationKeys[expandedGroupKey] ?? null : null,
  };

  // Set once the learner leaves Search from a result (Open lesson, Learn
  // now): a pending typed query must not settle then, and the address must
  // not be rewritten, because either would cancel that navigation. Set only
  // for in-app navigation (Link onNavigate), not for a new-tab open, and
  // cleared by the next keystroke.
  const leavingRef = useRef(false);

  // Typing is debounced into the settled query that the results show.
  useEffect(() => {
    if (query === debouncedQuery) return;
    const timer = setTimeout(() => {
      if (leavingRef.current) return;
      setDebouncedQuery(query);
      // A learner who edits the query before the restore lands abandons it.
      if (pendingRestoreRef.current && pendingRestoreRef.current.query !== query.trim()) pendingRestoreRef.current = null;
    }, 75);
    return () => clearTimeout(timer);
  }, [query, debouncedQuery]);

  // Keep the live URL in step with what is on screen: the settled query and
  // the selection, written at once, so browser Back restores them even when a
  // lesson is opened straight after choosing it. Keyed on the page's own
  // state, never on the URL, so an incoming same-route navigation (a new ?q=)
  // is not overwritten with stale state.
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  useEffect(() => {
    // Never rewrite the address once the learner is leaving from a result:
    // a write landing mid-navigation would pull them back to Search.
    if (pendingRestoreRef.current || leavingRef.current) return;
    const nextHref = buildSearchReturnTo(debouncedQuery, currentSelectionRef.current);
    const currentQuery = searchParamsRef.current.toString();
    const currentHref = currentQuery ? "/search?" + currentQuery : "/search";
    // Update the address synchronously so a delayed replacement cannot override a lesson the learner opens next.
    if (nextHref !== currentHref) window.history.replaceState(searchVisitState(), "", nextHref);
  }, [debouncedQuery, expandedGroupKey, selectedLocationKeys, routeLanguage]);

  useEffect(() => {
    if (!lang || !index || !visibleRows) return;
    const requestId = ++requestRef.current;
    const queryText = debouncedQuery.trim();
    if (!queryText) {
      setGroups([]);
      setResolving(false);
      setResolutionError(null);
      return;
    }
    let current = true;
    setResolving(true);
    setResolutionError(null);
    setExpandedGroupKey(null);
    setSelectedLocationKeys({});
    if (index.profile_sha256) setGroups([]);
    resolveSearchGroups({
      language: lang,
      index,
      rows: visibleRows,
      query: queryText,
      shouldContinue: () => current && requestId === requestRef.current,
    })
      .then((resolved) => {
        if (!current || requestId !== requestRef.current) return;
        if (index.profile_sha256 && verified) {
          for (const group of resolved) {
            if (!startableHere(group.placements, verified.canStart)) group.learnNow = { available:false, reason:"This lesson is locked" };
          }
        }
        setGroups(resolved);
        for (const group of resolved) if (group.error) console.warn("search-meaning-failed", group.nid, group.error);
        setResolving(false);
        const restore = pendingRestoreRef.current;
        if (restore && restore.query === queryText && accessSettled) {
          pendingRestoreRef.current = null;
          const group = resolved.find((entry) => entry.key === restore.group);
          if (group) {
            // A location that no longer exists falls back to the first one.
            const location =
              group.placements.find((placement) => placement.key === restore.location)?.key ??
              group.placements[0]?.key;
            setExpandedGroupKey(group.key);
            if (location) setSelectedLocationKeys({ [group.key]: location });
            setScrollTargetKey(group.key);
          }
        }
      })
      .catch((reason: unknown) => {
        if (!current || requestId !== requestRef.current) return;
        setGroups([]);
        const message = reason instanceof Error ? reason.message : String(reason);
        const action = searchFailureAction(reason, versionRetryRef.current);
        if (action.kind === "reload-corpus") {
          // Reload rows and index for the new version, as the initial
          // load does. `resolving` stays true, so the page shows "Loading the dictionary…"
          // and then "Finding meanings…", never a "No matches." frame.
          versionRetryRef.current = action.toVersion;
          setRows(null);
          setIndex(null);
          setLoadRetryNonce((nonce) => nonce + 1);
          return;
        }
        setResolving(false);
        if (action.kind === "show-load-error") {
          setError(message);
          return;
        }
        console.warn("search-results-failed", reason);
        setResolutionError(message);
      });
    return () => { current = false; };
  }, [debouncedQuery, index, lang, resolutionRetryNonce, visibleRows, verified, accessSettled]);

  const toggleExpand = useCallback((group: SearchGroup) => {
    setExpandedGroupKey((current) => current === group.key ? null : group.key);
    setSelectedLocationKeys((current) => ({
      ...current,
      [group.key]: current[group.key] ?? group.placements[0]?.key ?? "",
    }));
  }, []);
  const selectLocation = useCallback((groupKey: string, placementKey: string) => {
    setExpandedGroupKey(groupKey);
    setSelectedLocationKeys((current) => ({ ...current, [groupKey]: placementKey }));
  }, []);
  const toggleCustom = useCallback(async (group: SearchGroup) => {
    if (!lang || group.language !== lang || busyRef.current.has(group.nid)) return;
    const removing = customSet.has(group.nid);
    if (!removing && (group.status !== "resolved" || !group.learnNow.available)) return;
    busyRef.current.add(group.nid);
    setCustomError(null);
    try {
      if (removing) {
        await appendCustomRemove({ concept: group.nid, lang });
        setCustomSet((current) => { const next = new Set(current); next.delete(group.nid); return next; });
      } else {
        await appendCustomAdd({ concept: group.nid, lang });
        setCustomSet((current) => new Set(current).add(group.nid));
      }
    } catch (reason: unknown) {
      console.warn("learn-now-failed", reason);
      setCustomError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busyRef.current.delete(group.nid);
    }
  }, [customSet, lang]);
  currentSelectionRef.current = currentSelection;
  const learnNowBusyRef = useRef(false);
  const mountedRef = useRef(false);
  const languageRef = useRef(lang);
  languageRef.current = lang;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [stageLaunch, setStageLaunch] = useState<LearnNowLaunch | null | undefined>(undefined);
  const [stagedKnown, setStagedKnown] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let cancelled = false;
    setStageLaunch(undefined);
    setStagedKnown(new Set());
    if (!index || !customSet.size) return;
    void learnNowCounts(index, "search").then(counts => {
      if (cancelled) return;
      setStageLaunch(learnNowLaunch(counts, getStoredLearnCount()));
      setStagedKnown(counts.knownNids);
    }).catch(() => { if (!cancelled) setStageLaunch(null); });
    return () => { cancelled = true; };
  }, [index, customSet]);

  const startLearnNow = useCallback(async () => {
    if (!lang || !customSet.size || learnNowBusyRef.current) return;
    learnNowBusyRef.current = true;
    try {
      const counts = await learnNowCounts(await loadIndex(lang), "search", { exact: true });
      if (!mountedRef.current || languageRef.current !== lang) return;
      const launch = learnNowLaunch(counts, getStoredLearnCount());
      if (!launch) { setStageLaunch(null); return; }
      leavingRef.current = true;
      router.push(learnNowHref(launch, {
        lang, source: "search", origin: "search",
        returnTo: buildSearchReturnTo(debouncedQuery, currentSelectionRef.current),
      }));
    } catch {
      // Preserve the pick and let the learner retry.
    } finally {
      learnNowBusyRef.current = false;
    }
  }, [customSet, lang, debouncedQuery, router]);
  const changeQuery = useCallback((value: string) => {
    // A keystroke means the learner is still on Search.
    leavingRef.current = false;
    setQuery(value);
  }, []);
  const markLeaving = useCallback(() => { leavingRef.current = true; }, []);

  return (
    <BrowseLookBoundary nextBuild={nextBuild}>
      {lang ? (
        <SearchPageView
          fromLibrary={fromLibrary}
          lang={lang}
          query={query}
          debouncedQuery={debouncedQuery}
          rowsReady={rows !== null}
          resolving={resolving}
          groups={groups}
          customSet={customSet}
          stageLaunch={stageLaunch}
          stagedKnown={stagedKnown}
          expandedGroupKey={expandedGroupKey}
          selectedLocationKeys={selectedLocationKeys}
          error={error}
          resolutionError={resolutionError}
          customError={customError}
          gatingState={gatingState}
          gatingError={gatingError}
          onQueryChange={changeQuery}
          onStartLearnNow={startLearnNow}
          onRetryLoad={() => setLoadRetryNonce((value) => value + 1)}
          onRetryResolution={() => setResolutionRetryNonce((value) => value + 1)}
          onToggleExpand={toggleExpand}
          onSelectLocation={selectLocation}
          onToggleCustom={toggleCustom}
          onLeave={markLeaving}
        />
      ) : null}
    </BrowseLookBoundary>
  );
}

type SearchViewProps = {
  fromLibrary: boolean;
  lang: LanguageCode;
  query: string;
  debouncedQuery: string;
  rowsReady: boolean;
  resolving: boolean;
  groups: SearchGroup[];
  customSet: ReadonlySet<string>;
  stageLaunch: LearnNowLaunch | null | undefined;
  stagedKnown: ReadonlySet<string>;
  expandedGroupKey: string | null;
  selectedLocationKeys: Record<string, string>;
  error: string | null;
  resolutionError: string | null;
  customError: string | null;
  gatingState: CourseGatingState | null;
  gatingError: boolean;
  onQueryChange: (value: string) => void;
  onStartLearnNow: () => void;
  onRetryLoad: () => void;
  onRetryResolution: () => void;
  onToggleExpand: (group: SearchGroup) => void;
  onSelectLocation: (groupKey: string, placementKey: string) => void;
  onToggleCustom: (group: SearchGroup) => void;
  onLeave: () => void;
};

export function SearchPageView({
  fromLibrary, lang, query, debouncedQuery, rowsReady, resolving, groups, customSet, stageLaunch, stagedKnown, expandedGroupKey, selectedLocationKeys,
  error, resolutionError, customError, gatingState, gatingError,
  onQueryChange, onStartLearnNow, onRetryLoad, onRetryResolution, onToggleExpand, onSelectLocation, onToggleCustom, onLeave,
}: SearchViewProps) {
  const { styles: s, lakeland } = useBrowseLook();
  // lk.* is in the new look's sheet only; styles.* is in today's only.
  const lk = s;
  const styles = s;
  const stage = learnNowStageView(stageLaunch);
  const ukrainianQuery = (lang === "uk" || lang === "ru") && /\p{Script=Cyrillic}/u.test(query);
  const mixedQuery = ukrainianQuery && /\p{L}/u.test(query.replace(/[\p{Script=Cyrillic}\u02bc]/gu, ""));
  const input = (
    <input
      id="search-input"
      type="search"
      lang={ukrainianQuery && !mixedQuery ? lang : undefined}
      data-mixed-uk-query={mixedQuery || undefined}
      value={query}
      onChange={(event) => onQueryChange(event.target.value)}
      placeholder={"Search " + LANGUAGE_NAMES[lang] + " or English…"}
      autoFocus autoComplete="off" autoCapitalize="none" autoCorrect="on" spellCheck={true}
      className={s.searchInput}
    />
  );
  return (
    <main className={s.page}>
      <header className={s.pageHeader + " " + s.searchHeader}>
        {lakeland ? (
          <Link href={fromLibrary ? "/library" : "/"} className={lk.backLink}>
            <BackChevron />
            {fromLibrary ? "Library" : "Home"}
          </Link>
        ) : (
          <Link href="/" aria-label="Back" className={styles.backLink}>←</Link>
        )}
        <div className={s.headerCopy}>
          <h1 className={s.pageTitle}>Search</h1>
        </div>
      </header>
      <label htmlFor="search-input" className="sr-only">{"Search " + LANGUAGE_NAMES[lang] + " or English"}</label>
      {/* The new look draws the field as the Library's way into it. */}
      {lakeland ? (
        <div className={lk.field}>
          <SearchGlyph className={lk.fieldIcon} />
          {input}
        </div>
      ) : input}
      {customSet.size > 0 && (stage === "none" ? (
        <p className={s.stageNote} data-lk-stage-empty="">Nothing new or due in Learn now right now.</p>
      ) : (
        <>
          <button type="button" onClick={onStartLearnNow} className={s.stageButton}
            disabled={stage === "busy"} aria-busy={stage === "busy" || undefined}
            style={lakeland ? undefined : { background: "var(--color-accent-gradient)" }}>
            <span>Start Learn now</span>
            {stage !== "busy" && (
              <span className={lakeland ? lk.stageCount : "rounded-xl bg-black/15 px-2.5 py-1 text-xs tabular-nums"}>
                {stage.mode === "practice" ? practiseWordsCopy(stage.count) : wordsCopy(stage.count) + (stage.mode === "review" ? " to review" : "")}
              </span>
            )}
          </button>
          {stage !== "busy" && stage.mode === "practice" && <p className={s.stageNote} data-lk-stage-practice="">{PRACTICE_NOTE}</p>}
        </>
      ))}
      {error && <LoadFailedCard what="Search" reason={error} onRetry={onRetryLoad} />}
      {!error && (resolutionError || customError) && (
        <div className={s.notice} role="alert">
          <p>{resolutionError ? "Couldn’t resolve these search results." : "Learn now could not be updated."}</p>
          {resolutionError && <button type="button" onClick={onRetryResolution}>{TRY_AGAIN}</button>}
        </div>
      )}
      {!error && !rowsReady && <p role="status" className={s.state}>Loading the dictionary…</p>}
      {/* Use the gap above existing results so the list stays put. */}
      {!error && rowsReady && resolving && (
        <p role="status" className={lakeland && groups.length ? "text-xs leading-5 -mb-5" : "text-xs leading-5"}>Finding meanings…</p>
      )}
      {!error && rowsReady && !resolutionError && !resolving && debouncedQuery.trim() && groups.length === 0 && <p role="status" className={s.state}>No matches.</p>}
      <p role="status" className="sr-only">{!error && rowsReady && !resolving && groups.length > 0 ? `${groups.length} ${groups.length === 1 ? "result" : "results"}` : ""}</p>
      {groups.length > 0 && (
        <ul className={s.resultList} aria-busy={resolving} inert={resolving}>
          {groups.map((group) => (
            <ResultGroup
              key={group.key}
              group={group}
              lang={lang}
              query={debouncedQuery}
              inCustom={customSet.has(group.nid)}
              known={stagedKnown.has(group.nid)}
              expanded={expandedGroupKey === group.key}
              selectedLocationKey={selectedLocationKeys[group.key]}
              onToggleExpand={() => onToggleExpand(group)}
              onSelectLocation={(key) => onSelectLocation(group.key, key)}
              onToggleCustom={() => void onToggleCustom(group)}
              onRetry={onRetryResolution}
              onLeave={onLeave}
              gatingState={gatingState}
              gatingError={gatingError}
            />
          ))}
        </ul>
      )}
    </main>
  );
}
