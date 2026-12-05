"use client";

import { useEffect, useRef, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import type { HomeResumeInput } from "@/lib/homeRecommendation";
import { getActiveAccountId } from "@/lib/localNamespace";
import { prepareResumeLink, type ResumeCandidate } from "@/lib/sessionResumeDiscovery";
import { createResumeOpener, resolveResumeTitle, resumeTitleIds, type OpenerState, type OpenIntent, type TitleLookup } from "@/lib/resumeOpener";
import { useResumeSessions } from "@/hooks/useResumeSessions";

export interface HomeResumeView {
  input: HomeResumeInput;
  row: ResumeCandidate | null;
  busy: OpenerState["busy"];
  slotMessage: string | null;
  onOpen: (intent: OpenIntent) => void;
  onCheckAgain: () => void;
}

export interface HomeResumeActions { open: (row: ResumeCandidate, intent: OpenIntent) => void; refresh: () => void }

export function homeResumeView(
  d: { rows: ResumeCandidate[]; error: string | null; checked: boolean },
  titleLookup: TitleLookup | null,
  opener: OpenerState,
  actions: HomeResumeActions,
): HomeResumeView {
  let input: HomeResumeInput;
  let row: ResumeCandidate | null = null;
  if (!d.checked) {
    input = { status: "checking" };
  } else if (d.error !== null) {
    input = { status: "error" };
  } else if (d.rows.length > 0) {
    const first = d.rows[0];
    row = first;
    const { title, note } = resolveResumeTitle(first, titleLookup);
    input = {
      status: "saved",
      rowKey: `${first.accountId}:${first.language}:${first.lessonId}:${first.id}`,
      mode: first.mode,
      title,
      titleNote: note,
    };
  } else {
    input = { status: "none" };
  }
  return {
    input,
    row,
    busy: opener.busy,
    slotMessage: opener.notice ?? d.error,
    onOpen: (intent) => { if (row !== null) actions.open(row, intent); },
    onCheckAgain: () => actions.refresh(),
  };
}

export function useHomeResume(language: LanguageCode, onNavigate: (href: string) => void): HomeResumeView {
  const saved = useResumeSessions(language);
  const rows = saved.rows;
  const [opener, setOpener] = useState<OpenerState>({ busy: null, notice: null });
  const [titles, setTitles] = useState<{ key: string; status: "ready" | "failed"; values: Record<string, string> }>({ key: "", status: "failed", values: {} });
  const mounted = useRef(true);
  const identity = rows.map(row => `${row.accountId}:${row.language}:${row.lessonId}:${row.id}`).join("|");
  const visibleIdentity = useRef(identity);
  visibleIdentity.current = identity;
  const titleIds = rows[0]?.lessonId ?? "";
  const titleLanguage = rows[0]?.language as LanguageCode | undefined;
  const titleKey = `${titleLanguage ?? ""}|${titleIds}`;
  const titleLookup = titles.key === titleKey ? titles : null;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setOpener(s => s.busy === null ? s : { ...s, busy: null }); }, [identity]);
  useEffect(() => {
    if (!titleLanguage || !titleIds) return;
    let cancelled = false;
    void resumeTitleIds(titleLanguage, [titleIds]).then(names => {
      if (!cancelled) setTitles({ key: titleKey, status: "ready", values: names });
    }).catch(() => { if (!cancelled) setTitles({ key: titleKey, status: "failed", values: {} }); });
    return () => { cancelled = true; };
  }, [titleLanguage, titleIds, titleKey]);

  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const refreshRef = useRef(saved.refresh);
  refreshRef.current = saved.refresh;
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

  return homeResumeView(saved, titleLookup, opener, {
    open: (row, intent) => { void openerRef.current!.open(row, intent); },
    refresh: saved.refresh,
  });
}
