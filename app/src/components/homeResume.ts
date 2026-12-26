"use client";

import { useEffect, useRef, useState } from "react";
import { CONTINUE_REVIEW } from "@/lib/learnerTerms";
import { hasSavedWork, readSavedProgress, type SavedProgress } from "@/lib/savedSessionProgress";
import { isUnitSessionId, loadIndex, type LanguageCode } from "@/lib/content";
import type { HomeResumeInput } from "@/lib/homeRecommendation";
import { isFullCuratedCourse } from "@/lib/lastPathway";
import { getActiveAccountId } from "@/lib/localNamespace";
import { PRODUCT } from "@/lib/product";
import { inventory } from "@/lib/simpleTreeInventory";
import { chooseResumeCandidate, prepareResumeLink, type ResumeCandidate } from "@/lib/sessionResumeDiscovery";
import { createResumeOpener, resolveResumeTitle, resumeTitleIds, type OpenerState, type OpenIntent, type TitleLookup } from "@/lib/resumeOpener";
import { useResumeSessions } from "@/hooks/useResumeSessions";

export interface HomeResumeView {
  input: HomeResumeInput;
  row: ResumeCandidate | null;
  busy: OpenerState["busy"];
  slotMessage: string | null;
  confirming: boolean;
  onRequestRestart: () => void;
  onCancelRestart: () => void;
  onOpen: (intent: OpenIntent) => void;
  onCheckAgain: () => void;
}

export interface HomeResumeActions {
  open: (row: ResumeCandidate, intent: OpenIntent) => void;
  refresh: () => void;
  requestRestart: () => void;
  cancelRestart: () => void;
}

const rowKey = (row: ResumeCandidate) => `${row.accountId}:${row.language}:${row.lessonId}:${row.id}`;

export function homeResumeView(
  d: { rows: ResumeCandidate[]; error: string | null; checked: boolean },
  titleLookup: TitleLookup | null,
  opener: OpenerState,
  progress: SavedProgress | null | undefined,
  confirming: boolean,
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
      rowKey: rowKey(first),
      progress,
      mode: first.mode,
      title: first.mode === "daily" && progress?.activity === "review" && !note ? CONTINUE_REVIEW : title,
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
    confirming: input.status === "saved" && confirming,
    onRequestRestart: actions.requestRestart,
    onCancelRestart: actions.cancelRestart,
    onOpen: (intent) => { if (row !== null) actions.open(row, intent); },
    onCheckAgain: () => actions.refresh(),
  };
}

type SavedSessions = { rows: ResumeCandidate[]; error: string | null; checked: boolean };

/** Whether this is the 100-lesson course; "unread" when looking it up failed, undefined before that. */
type FullCourse = boolean | "unread" | undefined;

/**
 * The saved sessions Home may offer. The 100-lesson course has no units, so a unit or milestone session saved on
 * an older course is passed over there; its saved record stays. When the course can't be read (offline), units are
 * passed over too, unless one is the newest: that one waits for the course. Before that they are all here.
 */
function offeredRows(rows: ResumeCandidate[], fullCourse: FullCourse): ResumeCandidate[] {
  const withoutUnits = fullCourse === true || (fullCourse === "unread" && rows.length > 0 && !isUnitSessionId(rows[0].lessonId));
  return withoutUnits ? rows.filter(row => !isUnitSessionId(row.lessonId)) : rows;
}

/**
 * What Home shows: the one session chosen among `rows`, or still checking until it is. The course matters only when
 * the chosen one is a unit, so only then is Home still checking until the course is known.
 */
function offeredSession(saved: SavedSessions, rows: ResumeCandidate[], chosen: ResumeCandidate | undefined, fullCourse: FullCourse): SavedSessions {
  if (rows.length === 0) return { ...saved, rows };
  if (!chosen || (typeof fullCourse !== "boolean" && isUnitSessionId(chosen.lessonId))) return { ...saved, rows: [], checked: false };
  return { ...saved, rows: [chosen] };
}

/**
 * `keptPlace`: whether a Guided lesson is half done (LakelandHomeData.keptPlace or halfDone), undefined until that is known.
 * With one, a save in which nothing was done is not offered: Home shows what it shows with nothing saved. The
 * save stays stored. Until it is known, no save is offered, one with work in it neither: Home is checking.
 */
export function useHomeResume(language: LanguageCode, onNavigate: (href: string) => void, keptPlace: boolean | undefined): HomeResumeView {
  const saved = useResumeSessions(language);
  const [course, setCourse] = useState<{ language: LanguageCode; full: boolean | "unread" } | null>(null);
  const courseLanguage = useRef(language);
  courseLanguage.current = language;
  // Older saves stay on the phone, but cannot resume in the first Russian course.
  const installed = PRODUCT.id === "omalang" && language === "ru" ? inventory(language) : undefined;
  const courseRows = installed?.predecessor === null
    ? saved.rows.filter(row => row.contentVersion === installed.version)
    : saved.rows;
  const needsCourse = courseRows.some(row => isUnitSessionId(row.lessonId));
  useEffect(() => {
    if (!needsCourse) return;
    // Read again at each check of the saved sessions. An answer that comes after the next check still counts, and a
    // failure never replaces what is known: what Home offers stays until the course is.
    const learned = (full: boolean | "unread") => {
      if (courseLanguage.current !== language) return;
      setCourse(now => full === "unread" && now?.language === language ? now : { language, full });
    };
    void loadIndex(language).then(index => learned(isFullCuratedCourse(index))).catch(() => learned("unread"));
  }, [language, needsCourse, saved.rows]);
  const fullCourse = course?.language === language ? course.full : undefined;
  const candidates = offeredRows(courseRows, fullCourse);
  // One save alone needs no choice, and is read only where a kept place may come before it. The list is read again every few seconds; the choice is made anew only when it changed.
  const candidatesKey = candidates.map(row => `${rowKey(row)}:${row.mode}:${row.revision}:${row.updatedAt}`).join("|");
  const [choice, setChoice] = useState<{ key: string; index: number; worked: boolean } | null>(null);
  const needsChoice = candidates.length > 1 || (candidates.length === 1 && keptPlace !== false);
  useEffect(() => {
    if (!needsChoice) return;
    let cancelled = false;
    let worked = false;
    const hasWork = async (row: ResumeCandidate) => (worked = await hasSavedWork(row));
    const choosing = candidates.length > 1 ? chooseResumeCandidate(candidates, hasWork) : hasWork(candidates[0]).then(() => candidates[0]);
    void choosing.then(row => {
      if (!cancelled) setChoice({ key: candidatesKey, index: candidates.indexOf(row!), worked });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the rows
  }, [candidatesKey, needsChoice]);
  const made = choice?.key === candidatesKey ? choice : null;
  const untouched = needsChoice && made !== null && !made.worked;
  const chosen = keptPlace === undefined ? undefined : !needsChoice ? candidates[0] : made === null ? undefined : candidates[made.index];
  const offered = offeredSession(saved, untouched && keptPlace === true ? [] : candidates, chosen, fullCourse);
  const rows = offered.rows;
  const [progress, setProgress] = useState<{ key: string; value: SavedProgress | null } | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const top = rows[0];
  const key = top ? rowKey(top) : null;
  const progressKey = top ? `${key}:${top.updatedAt}` : null;
  useEffect(() => {
    if (!progressKey) return;
    let cancelled = false;
    void readSavedProgress(top).then(value => {
      if (!cancelled) setProgress({ key: progressKey, value });
    });
    return () => { cancelled = true; };
  }, [progressKey]);

  const [opener, setOpener] = useState<OpenerState>({ busy: null, notice: null });
  const [titles, setTitles] = useState<{ key: string; status: "ready" | "failed"; values: Record<string, string> }>({ key: "", status: "failed", values: {} });
  const mounted = useRef(true);
  const identity = candidates.map(row => `${row.accountId}:${row.language}:${row.lessonId}:${row.id}`).join("|");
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

  const current = progress?.key === progressKey ? progress.value : undefined;
  return homeResumeView(offered, titleLookup, opener, current, key !== null && confirmKey === key, {
    requestRestart: () => setConfirmKey(key),
    cancelRestart: () => setConfirmKey(null),
    open: (row, intent) => {
      if (intent === "fresh") setConfirmKey(null);
      void openerRef.current!.open(row, intent);
    },
    refresh: saved.refresh,
  });
}
