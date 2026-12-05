"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  customSessionId,
  getStoredLanguage,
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
import { buildSearchReturnTo, buildSessionUrl } from "@/lib/sessionNavigation";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import {
  resolveSearchGroups,
  type SearchGroup,
} from "@/lib/searchIdentity";
import { useNextBuild } from "@/hooks/useNextBuild";
import { isAnonymousGuest } from "@/lib/guestAccess";
import { GuestSignInGate } from "@/components/GuestSignInGate";
import { GUEST_SIGN_IN_GATE_COPY } from "@/components/guestSignInGateCopy";
import { useBrowseLook } from "@/components/BrowseLook";
import { BrowseLookBoundary } from "@/components/BrowseLookBoundary";
import { BackChevron, SearchGlyph } from "@/components/BrowseParts";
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
  const searchParams = useSearchParams();
  const queryParam = searchParams.get("q") ?? "";
  // a selection carried back from a lesson, applied once when the same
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
  const currentSelectionRef = useRef<{ group?: string | null; location?: string | null }>({});
  const requestRef = useRef(0);
  // The next build's look (LakelandBrowse): a page, on the surface.
  const nextBuild = useNextBuild();

  useEffect(() => { setLang(getStoredLanguage()); }, []);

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
    // old one; left in place it would block the live URL for good (
    // closure check 2, sol6_high 2026-09-25).
    if (pendingRestoreRef.current && pendingRestoreRef.current.query !== queryParam.trim()) {
      pendingRestoreRef.current = null;
    }
    setQuery(queryParam);
    setDebouncedQuery(queryParam);
  }, [queryParam]);

  // bring a restored group into view once it has rendered expanded.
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

  const currentSelection = expandedGroupKey
    ? { group: expandedGroupKey, location: selectedLocationKeys[expandedGroupKey] ?? null }
    : {};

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
    }, 150);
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
    // The native history API updates the address at once; Next.js syncs it
    // into useSearchParams. router.replace waited on a server round trip, so
    // on production a lesson opened in that window was overtaken by the late
    // replace, which pulled the page back to Search.
    if (nextHref !== currentHref) window.history.replaceState(null, "", nextHref);
  }, [debouncedQuery, expandedGroupKey, selectedLocationKeys]);

  useEffect(() => {
    if (!lang || !index || !rows) return;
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
    setGroups([]);
    setExpandedGroupKey(null);
    setSelectedLocationKeys({});
    resolveSearchGroups({
      language: lang,
      index,
      rows,
      query: queryText,
      shouldContinue: () => current && requestId === requestRef.current,
    })
      .then((resolved) => {
        if (!current || requestId !== requestRef.current) return;
        setGroups(resolved);
        setResolving(false);
        const restore = pendingRestoreRef.current;
        if (restore && restore.query === queryText) {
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
        setResolutionError(reason instanceof Error ? reason.message : String(reason));
        setResolving(false);
      });
    return () => { current = false; };
  }, [debouncedQuery, index, lang, resolutionRetryNonce, rows]);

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
    if (busyRef.current.has(group.nid)) return;
    const removing = customSet.has(group.nid);
    if (!removing && (group.status !== "resolved" || !group.learnNow.available)) return;
    busyRef.current.add(group.nid);
    setCustomError(null);
    try {
      if (removing) {
        await appendCustomRemove({ concept: group.nid });
        setCustomSet((current) => { const next = new Set(current); next.delete(group.nid); return next; });
      } else {
        await appendCustomAdd({ concept: group.nid });
        setCustomSet((current) => new Set(current).add(group.nid));
      }
    } catch (reason: unknown) {
      setCustomError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busyRef.current.delete(group.nid);
    }
  }, [customSet]);
  currentSelectionRef.current = currentSelection;
  const startLearnNow = useCallback(() => {
    leavingRef.current = true;
    if (!lang || customSet.size === 0) return;
    router.push(buildSessionUrl({
      lessonId: customSessionId(lang),
      mode: "learn",
      count: getStoredLearnCount(),
      origin: "search",
      returnTo: buildSearchReturnTo(debouncedQuery, currentSelectionRef.current),
    }));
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
          lang={lang}
          query={query}
          debouncedQuery={debouncedQuery}
          rowsReady={rows !== null}
          resolving={resolving}
          groups={groups}
          customSet={customSet}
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
  lang: LanguageCode;
  query: string;
  debouncedQuery: string;
  rowsReady: boolean;
  resolving: boolean;
  groups: SearchGroup[];
  customSet: ReadonlySet<string>;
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

function SearchPageView({
  lang, query, debouncedQuery, rowsReady, resolving, groups, customSet, expandedGroupKey, selectedLocationKeys,
  error, resolutionError, customError, gatingState, gatingError,
  onQueryChange, onStartLearnNow, onRetryLoad, onRetryResolution, onToggleExpand, onSelectLocation, onToggleCustom, onLeave,
}: SearchViewProps) {
  const { styles: s, lakeland } = useBrowseLook();
  // lk.* is in the new look's sheet only; styles.* is in today's only.
  const lk = s;
  const styles = s;
  const input = (
    <input
      id="search-input"
      type="search"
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
          <Link href="/" aria-label="Back" className={lk.backLink}><BackChevron /></Link>
        ) : (
          <Link href="/" aria-label="Back" className={styles.backLink}>←</Link>
        )}
        <div className={s.headerCopy}>
          <p className={s.eyebrow}>Explore the course</p>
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
      {customSet.size > 0 && (lakeland ? (
        <button type="button" onClick={onStartLearnNow} className={lk.stageButton}>
          <span>Start Learn now</span>
          <span className={lk.stageCount}>{customSet.size} {customSet.size === 1 ? "word" : "words"}</span>
        </button>
      ) : (
        <button type="button" onClick={onStartLearnNow} className={styles.stageButton} style={{ background: "var(--color-accent-gradient)" }}>
          <span>Start Learn now</span>
          <span className="rounded-xl bg-black/15 px-2.5 py-1 text-xs tabular-nums">{customSet.size} {customSet.size === 1 ? "word" : "words"}</span>
        </button>
      ))}
      {(error || resolutionError || customError) && (
        <div className={s.notice} role="alert">
          <p>{error ? "Failed to load search data: " + error : resolutionError ? "Couldn’t resolve these search results: " + resolutionError : "Learn now could not be updated: " + customError}</p>
          {error && <button type="button" onClick={onRetryLoad}>Retry</button>}
          {resolutionError && <button type="button" onClick={onRetryResolution}>Retry</button>}
        </div>
      )}
      {!error && !rowsReady && <p role="status" className={s.state}>Loading the dictionary…</p>}
      {!error && rowsReady && resolving && <p role="status" className={s.state}>Finding meanings…</p>}
      {!error && rowsReady && !resolving && debouncedQuery.trim() && groups.length === 0 && <p role="status" className={s.state}>No matches.</p>}
      <p role="status" className="sr-only">{!error && rowsReady && !resolving && groups.length > 0 ? `${groups.length} ${groups.length === 1 ? "result" : "results"}` : ""}</p>
      {groups.length > 0 && (
        <ul className={s.resultList}>
          {groups.map((group) => (
            <ResultGroup
              key={group.key}
              group={group}
              lang={lang}
              query={debouncedQuery}
              inCustom={customSet.has(group.nid)}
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
