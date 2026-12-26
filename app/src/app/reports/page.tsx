"use client";

import { useCallback, useContext, useEffect, useState } from "react";
import Link from "next/link";
import {
  loadIndex,
  loadCardHashes,
  memberCardHash,
  getStoredLanguage,
  LANGUAGE_NAMES,
  type LanguageCode,
} from "@/lib/content";
import { displayOverridesReady, subscribeDisplayOverrides } from "@/lib/displayOverrides";
import { reportCardHashes, reportedEnglish } from "@/lib/schedulerReports";
import {
  loadReportErrors,
  loadReportRetracts,
  appendReportRetract,
  type ReportErrorEvent,
} from "@/lib/events";
import { REPORTS_LOAD_FAILED, RETRY, UNREPORT_FAILED } from "@/lib/learnerTerms";
import { showToast } from "@/lib/toast";
import { invalidate } from "@/lib/scheduler";
import { TargetText } from "@/components/TargetText";
import { displayGloss } from "@/lib/displayGloss";
import { reasonLabel, reportStatusOf } from "@/lib/reportReasons";
import { reportConceptKeys, retractCancelledConcepts } from "@/lib/reportPrivacy";
import { useIsOwner } from "@/lib/useIsOwner";
import { ReportDisplayAction } from "@/components/ReportProblem";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";

/**
 * Reported errors page: reports live on their own
 * page reachable from Settings "so it doesn't clutter if there are a lot of
 * reported issues", and every report gets an Unreport action.
 *
 * One row per report_error event for the CURRENT language, newest first
 * ((ts,id) descending — NEVER alphabetized). Each row carries a status chip
 * computed against the current content index:
 *  - "hiding":    a current triple's hash for the nid matches the report's
 *                 stored-card hash — the card is unchanged and still hidden.
 *  - "resolved":  the nid exists but every current hash differs — content
 *                 was fixed, the card is already back in the system.
 *  - "retracted": a later report_retract for the concept+lang cancels this
 *                 report (see events.ts ReportRetractEvent semantics).
 *  - "gone":      the nid is absent from the current index entirely.
 *  - "sent":      a report that hides no card: a sentence, the Reader,
 *                 grammar or the app.
 * hiding/resolved/sent rows get an Unreport button: appendReportRetract (a NEW
 * append-only event, never a mutation) + scheduler invalidate() so the next
 * stats/session read rebuilds without the cancelled report, + an optimistic
 * flip of the concept's rows to "retracted".
 */

type ReportStatus = "hiding" | "resolved" | "retracted" | "gone" | "sent";

interface ReportRow {
  ev: ReportErrorEvent;
  status: ReportStatus;
  /** Stress-marked display form from the current index triple when the
   *  current card still matches the report (stored card.target is bare). */
  displayTarget: string;
  /** The current course version, for the face a report shows. */
  version: string;
}

const KIND_LABEL: Record<string, string> = {
  wrong_translation: "Wrong translation",
  wrong_synonym: "Wrong synonym",
  too_early: "Too early",
  bad_notion: "Not a good notion",
  wrong_pos: "Wrong part of speech",
  other: "Other",
};

/** Report a problem: what a report without a card was about. */
const SCREEN_LABEL: Record<string, string> = {
  sentence: "Sentence",
  grammar_exercise: "Grammar exercise",
  grammar_explanation: "Grammar explanation",
  reader: "Reader",
  app: "App problem",
};

const STATUS_LABEL: Record<ReportStatus, string> = {
  // A report that hides no card (sentence, Reader, grammar, app): sent.
  sent: "Sent",
  hiding: "Removed",
  resolved: "Resolved",
  retracted: "Retracted",
  gone: "Gone",
};

/** The Lakeland look (next build): a hairline pill; in force in ink, done in
 *  lake-blue (progress), the rest quiet. The word says which. */
const LAKELAND_STATUS_CLASS: Record<ReportStatus, string> = {
  sent: `${lk.chip} ${lk.chipDone}`,
  hiding: `${lk.chip} ${lk.chipHiding}`,
  resolved: `${lk.chip} ${lk.chipDone}`,
  retracted: lk.chip,
  gone: lk.chip,
};

/** A report still in force can be unreported: one hiding a card, one whose
 *  card was since fixed, and one that hid nothing. */
function canUnreport(status: ReportStatus): boolean {
  return status === "hiding" || status === "resolved" || status === "sent";
}

export default function ReportsPage() {
  const isOwner = useIsOwner();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [rows, setRows] = useState<ReportRow[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<Set<string>>(new Set());

  useEffect(() => {
    setLang(getStoredLanguage());
  }, []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    Promise.all([loadReportErrors(), loadReportRetracts(), loadIndex(lang), loadCardHashes(lang), displayOverridesReady(lang)])
      .then(([reports, retracts, index, cardHashes]) => {
        if (cancelled) return;

        // Current index: nid -> every triple hash it appears under, plus a
        // stress-marked display lemma (a nid can sit in several lessons).
        const hashesByNid = new Map<string, Set<string>>();
        const lemmaByNid = new Map<string, string>();
        for (const lesson of index.lessons) {
          for (const triple of lesson.m) {
            const [nid, lemma] = triple;
            const hash = memberCardHash(triple, cardHashes);
            const set = hashesByNid.get(nid) ?? new Set<string>();
            if (hash !== undefined) set.add(hash);
            hashesByNid.set(nid, set);
            if (!lemmaByNid.has(nid)) lemmaByNid.set(nid, lemma);
          }
        }

        // Latest retract per concept for this language ((ts,id) order —
        // loadReportRetracts is ascending, so later entries win).
        const latestRetract = new Map<string, { ts: string; id: string }>();
        // TB2 B: a synced Reader retract also names, in `cancels`, the opaque
        // per-report concepts it cancels.
        for (const r of retracts) {
          if ((r.lang ?? null) !== lang) continue;
          for (const concept of retractCancelledConcepts(r)) {
            latestRetract.set(concept, { ts: r.ts, id: r.id });
          }
        }

        const built: ReportRow[] = reports
          .filter((ev) => (ev.lang ?? null) === lang)
          .map((ev) => {
            // A local Reader report keeps its raw concept; a retract from
            // another device names it by its opaque per-report concept.
            const retracted = reportConceptKeys(ev).some((key) => {
              const retract = latestRetract.get(key);
              return !!retract && (ev.ts !== retract.ts ? ev.ts < retract.ts : ev.id < retract.id);
            });
            const currentHashes = hashesByNid.get(ev.concept);
            const matchesCurrent =
              !!currentHashes && reportCardHashes(ev, lang, index.version).some((h) => currentHashes.has(h));
            const status: ReportStatus = reportStatusOf({
              event: ev,
              retracted,
              inCourse: !!currentHashes,
              matchesCurrent,
            });
            return {
              ev,
              status,
              // The stored card.target is bare; when the current card still
              // matches the report, the index triple's lemma is the same
              // card in its stress-marked display form — prefer it.
              displayTarget: matchesCurrent
                ? (lemmaByNid.get(ev.concept) ?? ev.card.target)
                : ev.card.target,
              version: index.version,
            };
          })
          // Newest first, (ts,id) descending. NEVER alphabetize.
          .sort((a, b) => {
            if (a.ev.ts !== b.ev.ts) return a.ev.ts < b.ev.ts ? 1 : -1;
            return a.ev.id < b.ev.id ? 1 : a.ev.id > b.ev.id ? -1 : 0;
          });
        setRows(built);
      })
      .catch(() => {
        if (!cancelled) setReadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [lang, attempt]);

  const retry = useCallback(() => {
    setReadFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => subscribeDisplayOverrides(retry), [retry]);

  const handleUnreport = useCallback((concept: string) => {
    if (!lang) return;
    setPending((prev) => new Set(prev).add(concept));
    void appendReportRetract({ concept, lang })
      .then(() => {
        invalidate(); // next stats/session read rebuilds without this report
        // Optimistic: the new retract follows every listed report for this
        // concept in (ts,id) order, so they all flip to retracted.
        setRows((prev) =>
          prev
            ? prev.map((row) =>
                row.ev.concept === concept && (row.ev.lang ?? null) === lang && canUnreport(row.status)
                  ? { ...row, status: "retracted" }
                  : row
              )
            : prev
        );
      })
      .catch(() => {
        showToast({ message: UNREPORT_FAILED });
      })
      .finally(() => {
        setPending((prev) => {
          const next = new Set(prev);
          next.delete(concept);
          return next;
        });
      });
  }, [lang]);

  if (!lang) return null;

  // The Lakeland look (next build): a page behind Settings, on the surface;
  // each report a quiet row with its state in a hairline pill and Unreport in
  // lake-blue text. Keep the same order and show account tools in two rows.
  return (
    <main className={`${lk.page} ${lk.surface}`} data-lk-screen="reports">
      <div className={lk.column}>
        <Link href="/settings" aria-label="Back to Settings" className={lk.back}>
          <BackChevron />
          Settings
        </Link>
        <p className={lk.eyebrow}>{isOwner ? "Owner desk" : "Your reports"} · {LANGUAGE_NAMES[lang] ?? lang.toUpperCase()}</p>
        <h1 className={lk.title}>Reported errors</h1>
        <p className={lk.lead}>
          A word you report stays out of lessons until its card changes or you unreport it.
        </p>

        {rows === null && readFailed ? (
          <section className={lk.state} data-read-state="failed">
            <p className={lk.stateTitle} role="status" aria-live="polite">{REPORTS_LOAD_FAILED}</p>
            <button type="button" className={lk.textAction} onClick={retry}>{RETRY}</button>
          </section>
        ) : rows === null ? (
          <section className={lk.state} aria-live="polite">
            <p className={lk.stateTitle}>Loading reports</p>
            <p className={lk.stateText}>Checking the current language and report log…</p>
          </section>
        ) : rows.length === 0 ? (
          <section className={lk.state}>
            <p className={lk.stateTitle}>No open entries</p>
            <p className={lk.stateText}>No reported errors for {LANGUAGE_NAMES[lang] ?? lang.toUpperCase()}.</p>
          </section>
        ) : (
          <>
            <ul className={lk.list} data-look-list="">
              {rows.map((row) => (
                <ReportRowItem
                  key={row.ev.id}
                  row={row}
                  lang={lang}
                  pending={pending.has(row.ev.concept)}
                  onUnreport={handleUnreport}
                />
              ))}
            </ul>
            <p className={lk.fineNote}>
              Removed: the word is out of your lessons, card unchanged. Resolved:
              the content was fixed and the card is back. Sent: the report hides
              nothing. Unreport brings a card back without waiting for a fix.
            </p>
          </>
        )}
      </div>
    </main>
  );
}

function ReportRowItem({
  row,
  lang,
  pending,
  onUnreport,
}: {
  row: ReportRow;
  lang: LanguageCode;
  pending: boolean;
  onUnreport: (concept: string) => void;
}) {
  const DisplayAction = useContext(ReportDisplayAction);
  const { ev, status } = row;
  const english = reportedEnglish(ev, lang, row.version);
  // "Edit display" on a vocabulary report (admins only: the button hides itself).
  const editSubject =
    ev.screen === "vocab_card" || ev.screen === undefined
      ? { nid: ev.concept, target: ev.card.target, en: ev.card.en, def: ev.card.def }
      : null;
  return (
    <li className={lk.report} data-report-status={status}>
      <div className={lk.reportTop}>
        <span className={lk.reportSubject}>
          {ev.screen && SCREEN_LABEL[ev.screen] && (
            <span className={lk.gloss}>{SCREEN_LABEL[ev.screen]}</span>
          )}
          {row.displayTarget && <TargetText text={row.displayTarget} lang={lang} className={lk.word} />}
          {english !== undefined && (
            <span className={lk.gloss}>
              {displayGloss(english)}
            </span>
          )}
        </span>
        <span className={LAKELAND_STATUS_CLASS[status]}>
          {STATUS_LABEL[status]}
        </span>
      </div>
      <div className={lk.reportMeta}>
        <span className={lk.reportKind}>
          <span className={lk.kindLabel}>
            {ev.reasons?.length
              ? ev.reasons.map((code) => reasonLabel(code, LANGUAGE_NAMES[lang] ?? lang)).join(" · ")
              : (KIND_LABEL[ev.kind] ?? ev.kind)}
          </span>
          {ev.note ? ` · ${ev.note}` : ""}
        </span>
        <time className={lk.reportDate} dateTime={ev.ts}>
          {new Date(ev.ts).toLocaleDateString()}
        </time>
      </div>
      {editSubject && DisplayAction && (
        <DisplayAction subject={editSubject} className={lk.textAction} />
      )}
      {canUnreport(status) && (
        <button
          type="button"
          disabled={pending}
          onClick={() => onUnreport(ev.concept)}
          className={lk.textAction}
          aria-busy={pending}
        >
          {pending ? "Unreporting…" : "Unreport"}
        </button>
      )}
    </li>
  );
}
