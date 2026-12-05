"use client";

/** The public Reader shelf plus account-backed documents and device-local text. */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useAccountLocalAccess } from "@/components/AccountLocalStateBoundary";
import { ReadingQueueCard } from "@/components/reader/ReadingQueueCard";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { SECTION_LABEL, Treeline } from "@/components/reader/ReaderChrome";
import { LakelandReaderLibrary } from "@/components/reader/LakelandReaderLibrary";
import { LAKELAND_CANVAS_GROUND } from "@/components/reader/lakelandGround";
import { useNextBuild } from "@/hooks/useNextBuild";
import { usePageGround } from "@/hooks/usePageGround";
import { guestAccessEnabled, isAnonymousGuest } from "@/lib/guestAccess";
import { isReaderEnabled } from "@/lib/reader/flag";
import { languageName } from "@/lib/reader/language";
import type { CatalogueEntry } from "@/lib/reader/catalogue";
import {
  resolveStoredBookmark,
  type SectionEntry,
} from "@/lib/reader/documentManifest";

interface PrivateEntry {
  id: string;
  title: string;
  lang: string;
  bytes: number;
  sections: number;
}

type PrivateLibraryState =
  | { kind: "pending" }
  | { kind: "signedOut" }
  | {
      kind: "authorized";
      entries: PrivateEntry[];
      accountId: string | null;
      configured: boolean;
    }
  | { kind: "unavailable"; accountId: string | null; configured: boolean };

type LibraryApiPayload = {
  documents?: unknown;
  signedIn?: unknown;
  configured?: unknown;
  accountId?: unknown;
};

const EYEBROW =
  "text-(length:--text-micro) font-extrabold uppercase tracking-[.14em] text-(--forest-green)";
/** One card, one link (design pass 2): the title's link covers the card, so
 *  the whole card opens the document; the return link sits above it. */
const SHELF_CARD =
  "relative rounded-(--radius-lg) border border-(--line) bg-(--surface-2) px-4 py-4 shadow-(--elev-1) " +
  "transition-[border-color] duration-(--dur-quick) hover:border-(--line-strong) focus-within:border-(--line-strong)";
const SHELF_LINK =
  "after:absolute after:inset-0 after:rounded-(--radius-lg) after:content-[''] focus-visible:outline-none " +
  "focus-visible:after:outline-3 focus-visible:after:outline-offset-2 focus-visible:after:outline-(--forest-amber)";
const RETURN_LINK =
  "inline-flex min-h-[44px] items-center text-[12px] font-black text-(--color-accent) underline";
const EMPTY_PRIVATE_ENTRIES: PrivateEntry[] = [];
const EMPTY_RETURNS: Record<string, SectionEntry> = {};

export const LOCAL_IMPORTS_HREF = "/reader/imported";

/** Kept as a small policy seam for the upstream guest-mode regression suite. */
export function shouldFetchPrivateLibrary(): boolean {
  return !isAnonymousGuest();
}

export default function ReaderLibraryPage() {
  const access = useAccountLocalAccess();
  // The next build draws the shelf on the canvas, and the header takes it.
  const nextBuild = useNextBuild();
  usePageGround(isReaderEnabled() ? LAKELAND_CANVAS_GROUND : null);
  const [entries, setEntries] = useState<CatalogueEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [returns, setReturns] = useState<Record<string, SectionEntry>>({});
  const [language, setLanguage] = useState<string>("all");
  const [privateLibrary, setPrivateLibrary] = useState<PrivateLibraryState>({
    kind: "pending",
  });

  const guestLocal =
    guestAccessEnabled() &&
    access.status === "authorized" &&
    access.accountId === "anonymous";
  const privateVisible =
    access.status === "authorized" &&
    privateLibrary.kind === "authorized" &&
    privateLibrary.configured &&
    privateLibrary.accountId === access.accountId;
  const privateUnavailable =
    access.status === "authorized" &&
    privateLibrary.kind === "unavailable" &&
    privateLibrary.configured &&
    privateLibrary.accountId === access.accountId;
  const legacyLocalVisible =
    access.status === "authorized" &&
    privateLibrary.kind === "authorized" &&
    !privateLibrary.configured &&
    privateLibrary.accountId === access.accountId;
  const localDataReady =
    access.status === "authorized" &&
    (guestLocal || privateVisible || legacyLocalVisible);
  // The account's access is still being checked (the next build's shelf holds
  // its ways back into texts until it knows).
  const accessPending =
    access.status !== "authorized" || (!guestLocal && privateLibrary.kind === "pending");
  const mine = privateVisible ? privateLibrary.entries : EMPTY_PRIVATE_ENTRIES;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/sections/catalogue.json", { signal: controller.signal })
      .then((response) => {
        if (response.status === 404) return { documents: [] };
        if (!response.ok) throw new Error(String(response.status));
        return response.json();
      })
      .then((payload: { documents?: CatalogueEntry[] } | null) => {
        setEntries(payload?.documents ?? []);
        // This request succeeded: an earlier request's failure no longer applies.
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setEntries([]);
          setFailed(true);
        }
      });

    // Guests use the browser-owned namespace. Account documents are fetched
    // only after that account namespace is established, and all responses are
    // discarded by this effect's abort when the account changes.
    const shouldQueryAccount =
      access.status === "authorized" && !guestLocal;
    if (!shouldQueryAccount) {
      setPrivateLibrary({ kind: guestLocal ? "signedOut" : "pending" });
      return () => controller.abort();
    }

    fetch("/api/reader/library", { signal: controller.signal })
      .then(async (response) => {
        let payload: LibraryApiPayload | null = null;
        try {
          payload = (await response.json()) as LibraryApiPayload;
        } catch {
          payload = null;
        }
        if (controller.signal.aborted) return;
        if (!payload || payload.signedIn !== true) {
          setPrivateLibrary({ kind: "signedOut" });
          return;
        }
        const accountId =
          typeof payload.accountId === "string" ? payload.accountId : null;
        if (!response.ok || !Array.isArray(payload.documents)) {
          setPrivateLibrary({
            kind: "unavailable",
            accountId,
            configured: payload.configured !== false,
          });
          return;
        }
        // Account mode must identify the same verified user that established
        // the local namespace. Legacy mode has no account-backed shelf, but a
        // verified HMAC still authorizes device-local Reader actions.
        if (payload.configured === false) {
          setPrivateLibrary({
            kind: "authorized",
            entries: payload.documents as PrivateEntry[],
            accountId: access.accountId,
            configured: false,
          });
          return;
        }
        if (accountId === null || accountId !== access.accountId) {
          setPrivateLibrary({ kind: "signedOut" });
          return;
        }
        setPrivateLibrary({
          kind: "authorized",
          entries: payload.documents as PrivateEntry[],
          accountId,
          configured: true,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setPrivateLibrary({ kind: "signedOut" });
      });

    return () => controller.abort();
  }, [access.accountId, access.generation, access.status, guestLocal]);

  const shelved = useMemo(
    () =>
      (localDataReady ? [...(entries ?? []), ...mine] : []).map(
        (entry) => entry.id
      ),
    [entries, localDataReady, mine]
  );

  useEffect(() => {
    if (!localDataReady || shelved.length === 0) {
      setReturns((previous) =>
        Object.keys(previous).length === 0 ? previous : EMPTY_RETURNS
      );
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    Promise.all(
      shelved.map(
        async (id) =>
          [id, await resolveStoredBookmark(id, controller.signal)] as const
      )
    )
      .then((pairs) => {
        if (cancelled) return;
        setReturns(
          Object.fromEntries(
            pairs.filter((pair): pair is [string, SectionEntry] =>
              Boolean(pair[1])
            )
          )
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [access.generation, localDataReady, shelved]);

  // Guest public reading is a shipped product capability. Other modes only
  // expose public reading after their private API/session is established.
  const canReadPublic =
    guestAccessEnabled() ||
    privateVisible ||
    privateUnavailable ||
    legacyLocalVisible;

  if (!isReaderEnabled()) return <ReaderUnavailable />;
  if (nextBuild) {
    return (
      <LakelandReaderLibrary
        entries={entries}
        failed={failed}
        language={language}
        onLanguage={setLanguage}
        returns={returns}
        localDataReady={localDataReady}
        accessPending={accessPending}
        canReadPublic={canReadPublic}
        privateVisible={privateVisible}
        privateUnavailable={privateUnavailable}
        mine={mine}
        localImportsHref={LOCAL_IMPORTS_HREF}
      />
    );
  }
  if (entries === null) {
    return (
      <p className="p-6 text-(--color-text-dim)" role="status">
        Loading…
      </p>
    );
  }

  const languages = [...new Set(entries.map((entry) => entry.lang))].sort();
  const filters = [
    { id: "all", label: "All languages" },
    ...languages.map((lang) => ({ id: lang, label: languageName(lang) })),
  ];
  const shown = entries.filter(
    (entry) => language === "all" || entry.lang === language
  );

  const returnLink = (documentId: string) => {
    if (!localDataReady) return null;
    const entry = returns[documentId];
    if (!entry) return null;
    return (
      <Link href={`/reader/section/${entry.id}`} className={RETURN_LINK}>
        Return to section {entry.order}: {entry.label}
      </Link>
    );
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-(length:--text-h1) font-extrabold leading-[1.1] tracking-[-.04em]">Public texts</h1>
        {languages.length > 1 ? (
          <div role="group" aria-label="Text language" className="flex flex-wrap gap-1.5">
            {filters.map((filter) => (
              <button
                key={filter.id}
                onClick={() => setLanguage(filter.id)}
                aria-pressed={language === filter.id}
                className={`min-h-[44px] rounded-[11px] border-2 px-3 text-[12px] font-black ${
                  language === filter.id
                    ? "border-(--color-accent) bg-[color-mix(in_srgb,var(--color-accent)_8%,transparent)] text-(--color-accent)"
                    : "border-(--color-border-hairline) text-(--color-text-dim)"
                }`}
              >
                {filter.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {failed ? (
        <p className="mt-3 text-sm font-extrabold text-(--color-cloudberry)">
          The library index could not be loaded.
        </p>
      ) : null}
      {entries.length === 0 && !failed ? (
        <p className="mt-2 text-sm font-extrabold text-(--color-text-dim)">
          No public texts available yet.
        </p>
      ) : null}

      <ul className="mt-3 flex flex-col gap-2.5">
        {shown.map((entry) => (
          <li key={entry.id} className={SHELF_CARD}>
            <p className={EYEBROW}>{languageName(entry.lang)}</p>
            <h2 className="mt-1 text-(length:--text-lead) font-extrabold leading-snug tracking-[-.015em]" lang={entry.lang}>
              <Link href={canReadPublic ? `/reader/document/${entry.id}` : "/login"} className={SHELF_LINK}>
                {entry.title}
              </Link>
            </h2>
            <p className="mt-1 text-(length:--text-caption) font-bold text-(--ink-muted)">
              {entry.sections} {entry.sections === 1 ? "section" : "sections"} · {entry.tokens.toLocaleString()} words
              {canReadPublic ? null : " · Sign in to read"}
            </p>
            {entry.attribution ? (
              <p className="mt-2 line-clamp-1 text-[11px] font-semibold text-(--ink-soft)" title={entry.attribution}>{entry.attribution}</p>
            ) : null}
            {returns[entry.id] ? <div className="relative z-10 mt-1">{returnLink(entry.id)}</div> : null}
          </li>
        ))}
      </ul>

      {localDataReady && !privateVisible ? (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
          <Link href="/reader/import" className={RETURN_LINK}>Import text</Link>
          <Link href={LOCAL_IMPORTS_HREF} className={RETURN_LINK}>Texts on this device</Link>
        </div>
      ) : null}

      {privateVisible ? (
        <>
          <h2 className={`mt-8 ${SECTION_LABEL}`}>YOUR LIBRARY</h2>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <Link href="/reader/import" className={RETURN_LINK}>Import text</Link>
            <Link href={LOCAL_IMPORTS_HREF} className={RETURN_LINK}>Texts on this device</Link>
          </div>
          {mine.length === 0 ? (
            <div className="relative mt-2.5 overflow-hidden rounded-2xl border-2 border-dashed border-(--color-border-hairline) bg-(--color-surface) px-4 py-6 text-center">
              <Treeline />
              <p className="relative text-[13px] font-black">Nothing here yet</p>
              <p className="relative mt-0.5 text-[11.5px] font-extrabold text-(--color-text-faint)">
                Documents saved to your account appear here; device-local texts stay on this device.
              </p>
            </div>
          ) : (
            <ul className="mt-2.5 flex flex-col gap-2.5">
              {mine.map((entry) => (
                <li key={entry.id} className={SHELF_CARD}>
                  <p className={EYEBROW}>{languageName(entry.lang)}</p>
                  <h3 className="mt-1 text-(length:--text-lead) font-extrabold leading-snug tracking-[-.015em]" lang={entry.lang}>
                    <Link href={`/reader/document/${entry.id}`} className={SHELF_LINK}>{entry.title}</Link>
                  </h3>
                  <p className="mt-1 text-(length:--text-caption) font-bold text-(--ink-muted)">
                    {entry.sections} {entry.sections === 1 ? "section" : "sections"} · {Math.round(entry.bytes / 1024).toLocaleString()} KB
                  </p>
                  {returns[entry.id] ? <div className="relative z-10 mt-1">{returnLink(entry.id)}</div> : null}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : privateUnavailable ? (
        <p className="mt-8 text-sm font-extrabold text-(--color-cloudberry)" role="status">
          Your private library is temporarily unavailable. Public texts remain available.
        </p>
      ) : null}

      {localDataReady ? <ReadingQueueCard /> : null}
    </div>
  );
}
