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
import { accountsConfigured } from "@/lib/account";
import { guestAccessEnabled, isAnonymousGuest } from "@/lib/guestAccess";
import {useReaderSnapshot} from "@/hooks/useReaderSnapshot";
import {retryPending} from "@/lib/reader/accountImport";
import {listPending,readerStore} from "@/lib/reader/repository";
import {stillCurrent} from "@/lib/reader/readerAccess";
import { accountOwnedStorageKey } from "@/lib/localNamespace";
import { PRODUCT } from "@/lib/product";
import { admitsReaderLanguage, isReaderAvailable, languageName } from "@/lib/reader/language";
import { visitorRead } from "@/lib/reader/visitorRead";
import { loadVisitorCatalogue, type CatalogueEntry } from "@/lib/reader/catalogue";
import {
  isPrivateReaderId,
  resolveStoredBookmark,
  type SectionEntry,
} from "@/lib/reader/documentManifest";
import {
  fetchPrivateLibrary,accountShelf,operation,readerManifest,
  readerPrivateApiServed,
  type PrivateEntry,
  type PrivateLibraryResult,
} from "@/lib/reader/privateLibrary";

type PrivateLibraryState = { kind: "pending" } | PrivateLibraryResult;

const EYEBROW =
  "text-(length:--text-micro) font-extrabold uppercase tracking-[.14em] text-(--forest-green)";
/** One card, one link: the title's link covers the card, so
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
  return !isAnonymousGuest() && readerPrivateApiServed();
}

export default function ReaderLibraryPage() {
  const access = useAccountLocalAccess();
  const snapshot = useReaderSnapshot("/reader/library");
  const visitor = snapshot.mode.kind === "visitor";
  const identity=JSON.stringify([access.accountId,access.generation]);
  const [pendingCount,setPendingCount]=useState(0);
  const [resultKey,setResultKey]=useState("");
  const [returnKey,setReturnKey]=useState("");
  // The next build draws the shelf on the canvas, and the header takes it.
  const nextBuild = useNextBuild();
  const readerAvailable = isReaderAvailable();
  usePageGround(readerAvailable ? LAKELAND_CANVAS_GROUND : null);
  const [entries, setEntries] = useState<CatalogueEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [storedReturns, setReturns] = useState<Record<string, SectionEntry>>({});
  const [language, setLanguage] = useState<string>("all");
  const [result, setPrivateLibrary] = useState<PrivateLibraryState>({
    kind: "pending",
  });

  const privateLibrary:PrivateLibraryState=resultKey===identity?result:{kind:"pending"};
  const returns=!visitor && returnKey===identity?storedReturns:EMPTY_RETURNS;
  const localOmalang = PRODUCT.id === "omalang" && snapshot.mode.kind==="local";
  const guestLocal = guestAccessEnabled() && snapshot.mode.kind==="local";
  const verifiedProfile=snapshot.mode.kind==="owner" && stillCurrent(snapshot);
  const privateVisible=verifiedProfile && privateLibrary.kind==="authorized" &&
    privateLibrary.configured && privateLibrary.accountId===snapshot.accountId;
  const privateApiServed=readerPrivateApiServed();
  const loginUnavailable = !privateApiServed && !accountsConfigured();
  const privateUnavailable =
    access.status === "authorized" &&
    privateLibrary.kind === "unavailable" &&
    (verifiedProfile ||
      // Legacy: an identity the server itself confirmed (never null === null).
      (snapshot.mode.kind==="local" && privateLibrary.accountId !== null && privateLibrary.accountId === access.accountId));
  const legacyLocalVisible =
    snapshot.mode.kind==="local" && access.status === "authorized" &&
    privateLibrary.kind === "authorized" &&
    !privateLibrary.configured &&
    privateLibrary.accountId === access.accountId;
  const localDataReady =
    access.status === "authorized" &&
    (localOmalang || guestLocal || privateVisible || legacyLocalVisible ||
      privateUnavailable);
  const accessPending =
    snapshot.mode.kind==="pending" ||
    (!localOmalang && !guestLocal && privateLibrary.kind === "pending" &&
      (verifiedProfile || (privateApiServed && snapshot.mode.kind === "local")));
  const mine = privateVisible ? privateLibrary.entries : EMPTY_PRIVATE_ENTRIES;

  useEffect(() => {
    if (!readerAvailable) return;
    const controller = new AbortController();
    const publicId = (entry: CatalogueEntry) =>
      privateApiServed || (typeof entry?.id === "string" && !isPrivateReaderId(entry.id));
    if (visitor) {
      const read = visitorRead(snapshot, controller);
      if (!read) return;
      loadVisitorCatalogue(read.signal, read.language).then(({ documents }) => {
        if (!read.current()) return;
        setEntries(documents.filter(publicId));
        setFailed(false);
      }).catch(() => {
        if (!read.current()) return;
        setEntries([]);
        setFailed(true);
      });
      return () => controller.abort();
    }
    fetch("/sections/catalogue.json", { signal: controller.signal })
      .then((response) => {
        if (response.status === 404) return { documents: [] };
        if (!response.ok) throw new Error(String(response.status));
        return response.json();
      })
      .then((payload: { documents?: CatalogueEntry[] } | null) => {
        if(controller.signal.aborted)return;
        setEntries((payload?.documents ?? []).filter((entry) => publicId(entry) && admitsReaderLanguage(entry.lang)));
        // This request succeeded: an earlier request's failure no longer applies.
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setEntries([]);
          setFailed(true);
        }
      });

    const read=operation(snapshot,controller.signal);
    let seq=0;
    async function refresh(){
      if(!stillCurrent(read))return;
      const request=++seq;
      const reply=verifiedProfile ? await accountShelf(read) :
        (!guestLocal && !localOmalang && privateApiServed && !accountsConfigured()
          ? await fetchPrivateLibrary(access.accountId,read.signal) : null);
      if(!reply || controller.signal.aborted || request!==seq)return;
      if(reply.kind!=="signedOut"&&!stillCurrent(read))return;
      setPrivateLibrary(reply);
      setResultKey(identity);
      if(verifiedProfile && stillCurrent(read)){
        try {
          const pending=await listPending(readerStore(read,"account"));
          if(stillCurrent(read)&&request===seq)setPendingCount(pending.length);
        } catch { /* Device storage may be unavailable. */ }
      }
    }
    void refresh().then(()=>{
      if(verifiedProfile&&stillCurrent(read))return retryPending(read);
    }).catch(()=>{});
    const update=()=>{void refresh();};
    if(typeof window!=="undefined")window.addEventListener("reader-save",update);
    return ()=>{
      controller.abort();
      if(typeof window!=="undefined")window.removeEventListener("reader-save",update);
    };
  }, [identity, snapshot, guestLocal,localOmalang,readerAvailable]);

  const shelved = useMemo(
    () =>
      localDataReady ? [
        ...(entries ?? []).map(({ id }) => ({ id, shelf: "public" as const })),
        ...mine.map(({ id }) => ({ id, shelf: "account" as const })),
      ] : [],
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
    const read=operation(snapshot,controller.signal);
    if(!stillCurrent(read))return;
    const load = (id: string) => readerManifest(read, id);
    let cancelled = false;
    Promise.all(
      shelved.map(
        async ({ id, shelf }) =>
          [id, await resolveStoredBookmark(id, read.accountId, accountOwnedStorageKey, load, shelf)] as const
      )
    )
      .then((pairs) => {
        if (cancelled||!stillCurrent(read)) return;
        setReturnKey(identity);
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

  // Public reading: open for a verified profile unless the private API says
  // signed out (pending, unavailable and static export included).
  const canReadPublic =
    visitor || localOmalang || guestLocal ||
    privateVisible || legacyLocalVisible || privateUnavailable ||
    (verifiedProfile && privateLibrary.kind !== "signedOut");

  if (!readerAvailable) return <ReaderUnavailable />;
  if (nextBuild) {
    return (
      <LakelandReaderLibrary
        entries={entries}
        failed={failed}
        language={language}
        onLanguage={setLanguage}
        returns={returns}
        snapshot={snapshot}
        pendingCount={resultKey===identity?pendingCount:0}
        localDataReady={localDataReady}
        accessPending={accessPending}
        canReadPublic={canReadPublic}
        loginUnavailable={loginUnavailable}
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

  const unavailable = !canReadPublic && loginUnavailable;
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
              {unavailable ? entry.title : (
                <Link href={canReadPublic ? `/reader/document/${entry.id}` : "/login"} className={SHELF_LINK}>
                  {entry.title}
                </Link>
              )}
            </h2>
            <p className="mt-1 text-(length:--text-caption) font-bold text-(--ink-muted)">
              {entry.sections} {entry.sections === 1 ? "section" : "sections"} · {entry.tokens.toLocaleString()} words
              {canReadPublic ? null : unavailable ? " · Unavailable here" : " · Sign in to read"}
            </p>
            {entry.attribution ? (
              <p className="mt-2 wrap-anywhere text-[11px] font-semibold text-(--ink-soft)" title={entry.attribution}>{entry.attribution}</p>
            ) : null}
            {entry.licence && <p className="mt-1 text-[11px] font-semibold text-(--ink-soft)">Licence: {entry.licence}</p>}
            {!unavailable && returns[entry.id] ? <div className="relative z-10 mt-1">{returnLink(entry.id)}</div> : null}
          </li>
        ))}
      </ul>

      {localDataReady && !privateVisible ? (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
          <Link href="/reader/import" className={RETURN_LINK}>Import text</Link>
          <Link href={LOCAL_IMPORTS_HREF} className={RETURN_LINK}>Texts on this device{pendingCount>0 && resultKey===identity ? ` (${pendingCount} pending)`:""}</Link>
        </div>
      ) : null}

      {privateVisible ? (
        <>
          <h2 className={`mt-8 ${SECTION_LABEL}`}>YOUR LIBRARY</h2>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <Link href="/reader/import" className={RETURN_LINK}>Import text</Link>
            <Link href={LOCAL_IMPORTS_HREF} className={RETURN_LINK}>Texts on this device{pendingCount>0 && resultKey===identity ? ` (${pendingCount} pending)`:""}</Link>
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
