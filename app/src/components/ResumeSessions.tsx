"use client";

import { useEffect, useRef, useState } from "react";
import { LANGUAGE_NAMES, type LanguageCode } from "@/lib/content";
import { getActiveAccountId } from "@/lib/localNamespace";
import { prepareResumeLink, resumeModeLabel, type ResumeCandidate } from "@/lib/sessionResumeDiscovery";
import { createResumeOpener, resolveResumeTitle, resumeTitleIds, type OpenerState, type OpenIntent } from "@/lib/resumeOpener";
import { useResumeSessions } from "@/hooks/useResumeSessions";
import styles from "./ResumeSessions.module.css";

export function ResumeSessions({rows, error, refresh, lessonTitle, onNavigate, home = false}: {
  rows: ResumeCandidate[]; error: string | null; refresh: () => void;
  lessonTitle?: string; onNavigate: (href: string) => void; home?: boolean;
}) {
  const [opener, setOpener] = useState<OpenerState>({ busy: null, notice: null });
  const [titles, setTitles] = useState<{key: string; status: "ready" | "failed"; values: Record<string, string>}>({key: "", status: "failed", values: {}});
  const mounted = useRef(true);
  const identity = rows.map(row => `${row.accountId}:${row.language}:${row.lessonId}:${row.id}`).join("|");
  const visibleIdentity = useRef(identity);
  visibleIdentity.current = identity;
  const displayed = home ? rows.slice(0, 1) : rows;
  const titleIds = displayed.map(row => row.lessonId).join("|");
  const language = displayed[0]?.language as LanguageCode | undefined;
  const titleKey = `${language ?? ""}|${titleIds}`;
  const titleLookup = titles.key === titleKey ? titles : null;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setOpener(s => s.busy === null ? s : { ...s, busy: null }); }, [identity]);
  useEffect(() => {
    if (lessonTitle || !language || !titleIds) return;
    let cancelled = false;
    const ids = titleIds.split("|");
    void resumeTitleIds(language, ids).then(names => {
      if (!cancelled) setTitles({key: titleKey, status: "ready", values: names});
    }).catch(() => { if (!cancelled) setTitles({key: titleKey, status: "failed", values: {}}); });
    return () => { cancelled = true; };
  }, [language, titleIds, lessonTitle, titleKey]);

  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const openerRef = useRef<ReturnType<typeof createResumeOpener> | null>(null);
  if (!openerRef.current) openerRef.current = createResumeOpener({
    prepare: (row, intent) => prepareResumeLink(row, {}, intent),
    owner: getActiveAccountId,
    identity: () => visibleIdentity.current,
    alive: () => mounted.current,
    navigate: href => navigateRef.current(href),
    refresh: () => refreshRef.current(),
    set: setOpener,
  });
  const open = (row: ResumeCandidate, intent: OpenIntent) => { void openerRef.current!.open(row, intent); };

  if (!rows.length && !error && !opener.notice) return null;
  return <section className={styles.card} aria-label={home ? "Resume a saved session" : "Saved sessions for this lesson"}>
    {home && <p className={styles.heading}>Pick up where you left off</p>}
    <p className={styles.local}>Saved in this browser.</p>
    {displayed.map(row => {
      const heading = resolveResumeTitle(row, titleLookup, lessonTitle);
      return <div key={row.id + row.mode} className={styles.row}>
      <div><strong>{heading.title}</strong>
        {heading.note && <small>{heading.note}</small>}
        <small>{LANGUAGE_NAMES[row.language as LanguageCode] ?? row.language} · {resumeModeLabel(row.mode)}</small></div>
      {/*
       * Resume opens the session where it was left; Start fresh, beside it,
       * discards it and starts again. A save that no longer matches starts fresh without a
       * screen.
       */}
      <div className={styles.actions}>
        <button type="button" disabled={opener.busy !== null} onClick={() => open(row, "resume")}>
          {opener.busy?.rowId === row.id && opener.busy.intent === "resume" ? "Checking…" : `Resume ${resumeModeLabel(row.mode).toLowerCase()}`}
        </button>
        <button type="button" className={styles.fresh} data-resume-fresh="" disabled={opener.busy !== null} onClick={() => open(row, "fresh")}>
          {opener.busy?.rowId === row.id && opener.busy.intent === "fresh" ? "Checking…" : "Start fresh"}
        </button>
      </div>
    </div>;})}
    {(error || opener.notice) && <p role="status" className={styles.notice}>{error ?? opener.notice}</p>}
    {(error || opener.notice) && <button type="button" className={styles.retry} onClick={refresh}>Check again</button>}
  </section>;
}

export function HomeResumeSession({language, onNavigate}: {language: LanguageCode; onNavigate: (href: string) => void}) {
  const saved = useResumeSessions(language);
  return <ResumeSessions {...saved} home onNavigate={onNavigate}/>;
}
