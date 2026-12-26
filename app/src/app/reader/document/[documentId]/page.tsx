"use client";

/**
 * A document's contents: what sections exist, and where the reader last was.
 *
 * This page fetches only the manifest, never a section, so opening a book to
 * choose a chapter costs a few kilobytes rather than the prose. Sections stay
 * independently cacheable that way, which is what keeps an already-read section
 * available offline while the rest are still on the server.
 *
 * IT DOES NOT CLAIM ANYTHING ABOUT READING. The list used to show a green tick
 * and a filled bar against every section holding a word mark, which said "read"
 * on the strength of somebody having tapped one word — and the bar's percentage
 * was computed from a different denominator than the section screen's, so the
 * same section could be 1% here and 6% there. A stored mark is a mark; nothing
 * in this app records that a section was read, so nothing here says it was.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { visitorRead } from "@/lib/reader/visitorRead";
import { loadVisitorManifest } from "@/lib/reader/visitorDocument";
import {useReaderSnapshot} from "@/hooks/useReaderSnapshot";
import {accountOwnedStorageKey} from "@/lib/localNamespace";
import {stillCurrent} from "@/lib/reader/readerAccess";
import { operation, readerManifest, readerPrivateApiServed } from "@/lib/reader/privateLibrary";
import { SHELL_PARAM,useRouteParam } from "@/lib/routeParam";
import { ReaderUnavailable } from "@/components/reader/ReaderUnavailable";
import { CARD, PrimaryAction } from "@/components/reader/ReaderChrome";
import { LakelandReaderContents } from "@/components/reader/LakelandReaderContents";
import { LAKELAND_SURFACE_GROUND } from "@/components/reader/lakelandGround";
import { useNextBuild } from "@/hooks/useNextBuild";
import { usePageGround } from "@/hooks/usePageGround";
import { admitsReaderLanguage, isReaderAvailable, languageName } from "@/lib/reader/language";
import { fetchCatalogueEntry } from "@/lib/reader/catalogue";
import {
  bookmarkEntry,
  isPrivateDocumentId,
  isPrivateReaderId,
  recallPosition,
  type DocumentManifest,
  type SectionEntry,
} from "@/lib/reader/documentManifest";

const EYEBROW =
  "text-[9.5px] font-black tracking-[.12em] text-(--color-text-faint)";

export default function ReaderDocumentContentsPage() {
  const documentId = useRouteParam("/reader/document/[documentId]");
  return <Contents key={documentId} documentId={documentId}/>;
}
function Contents({documentId}:{documentId:string}) {
  const snapshot = useReaderSnapshot(`/reader/document/${documentId}`);
  const isShell = !documentId || documentId === SHELL_PARAM;
  const privateDocument = isPrivateDocumentId(documentId);
  const ownerDocument = privateDocument && snapshot.mode.kind === "owner" && stillCurrent(snapshot);
  const blocked = !readerPrivateApiServed() && !isShell && isPrivateReaderId(documentId) && !ownerDocument;
  const stopped = isShell || blocked;
  const visitor = snapshot.mode.kind === "visitor";
  // `/reader/document/*` is the server-backed contents route. Browser-owned
  // imports use `/reader/*`, whose document component supplies the imported
  // shelf link directly.
  const libraryHref = "/reader/library";
  // The next build draws the contents on the page surface; the header takes it.
  const nextBuild = useNextBuild();
  const readerAvailable = isReaderAvailable();
  usePageGround(readerAvailable ? LAKELAND_SURFACE_GROUND : null);
  const [loadedManifest, setManifest] = useState<DocumentManifest | null | "missing">(
    null
  );
  /** The stored section id, before it has been checked against the manifest. */
  const [storedPosition, setStored] = useState<string | null>(null);
  const [loadedLicence, setLicence] = useState<{
    attribution?: string | null;
    licence?: string | null;
  } | null>(null);

  const manifest = blocked ? "missing" : isShell ? null : loadedManifest;
  const stored = stopped ? null : storedPosition;
  const licence = stopped ? null : loadedLicence;
  const isPrivate = !stopped && privateDocument;

  useEffect(() => {
    if (!readerAvailable) return;
    if (stopped) {
      setManifest(null);
      setStored(null);
      setLicence(null);
      return;
    }
    if (visitor) {
      const controller = new AbortController();
      const read = visitorRead(snapshot, controller);
      if (!read) return;
      loadVisitorManifest(documentId, read.signal, read.language).then(result => {
        if (read.current()) setManifest(result?.manifest ?? "missing");
      }).catch(() => {
        if (read.current()) setManifest("missing");
      });
      return () => controller.abort();
    }
    if (!stillCurrent(snapshot) || (isPrivate && !ownerDocument)) return;
    const controller = new AbortController();
    setManifest(null);
    setLicence(null);
    setStored(recallPosition(documentId,snapshot.accountId,accountOwnedStorageKey));
    readerManifest(operation(snapshot,controller.signal),documentId).then((value) => {
      if (stillCurrent(snapshot)&&!controller.signal.aborted) {
        setManifest(value && admitsReaderLanguage(value.lang) ? value : "missing");
      }
    });
    return () => controller.abort();
  }, [documentId, readerAvailable, isShell, blocked]);

  /** The credit, from the catalogue, when the manifest does not carry it. */
  useEffect(() => {
    if (!readerAvailable || visitor || stopped || isPrivate) return;
    if (!manifest || manifest === "missing") return;
    if (manifest.attribution || manifest.licence) return;
    const controller = new AbortController();
    fetchCatalogueEntry(documentId, controller.signal).then((entry) => {
      if (stillCurrent(snapshot)&&!controller.signal.aborted && entry) setLicence({ attribution: entry.attribution, licence: entry.licence });
    });
    return () => controller.abort();
  }, [documentId, manifest, readerAvailable, isShell, blocked]);

  if (!readerAvailable || (isPrivate && !ownerDocument)) return <ReaderUnavailable />;
  if (nextBuild) {
    const ready = manifest !== null && manifest !== "missing" ? manifest : null;
    return (
      <LakelandReaderContents
        manifest={manifest}
        isPrivate={isPrivate}
        libraryHref={libraryHref}
        resume={!visitor && ready ? bookmarkEntry(ready, stored) : null}
        source={ready && (ready.attribution || ready.licence) ? ready : licence}
      />
    );
  }
  if (manifest === null) {
    return (
      <p className="p-6 text-(--color-text-dim)" role="status">
        Loading…
      </p>
    );
  }
  if (manifest === "missing") {
    return (
      <div className="p-6">
        <p className="mb-2 text-(--color-text-dim)">
          That document is not available.
        </p>
        <Link
          href={libraryHref}
          className="inline-flex min-h-[44px] items-center text-sm font-black text-(--color-accent)"
        >
          ‹ Reader
        </Link>
      </div>
    );
  }

  /*
    A bookmark is a bare section id. It is resolved against THIS manifest, so a
    section that no longer exists produces no return link at all rather than a
    label that says one place and opens another.
  */
  const resume: SectionEntry | null = visitor ? null : bookmarkEntry(manifest, stored);
  const first = manifest.sections[0] ?? null;
  const source = manifest.attribution || manifest.licence ? manifest : licence;

  return (
    <div className="mx-auto w-full min-w-0 max-w-3xl px-4 py-6">
      <Link
        href={libraryHref}
        className="inline-flex min-h-[44px] items-center text-xs font-black text-(--color-accent)"
      >
        ‹ Reader
      </Link>

      <p className={EYEBROW}>
        {isPrivate ? "YOUR LIBRARY" : "PUBLIC READING"}
      </p>
      <h1
        className="mt-1 break-words text-(length:--text-h1) font-extrabold leading-[1.1] tracking-[-.04em]"
        lang={manifest.lang}
      >
        {manifest.title}
      </h1>
      <p className="mt-1.5 text-[12.5px] font-extrabold text-(--color-text-dim)">
        {languageName(manifest.lang)} · {manifest.sections.length} sections ·{" "}
        {manifest.tokens.toLocaleString()} words
      </p>
      {/* Attribution travels with the work, not with a footer nobody opens. */}
      {source?.attribution ? (
        <p className="mt-2 break-words text-[11px] font-bold text-(--color-text-faint)">
          {source.attribution}
        </p>
      ) : null}
      {source?.licence ? (
        <p className="mt-1 break-words text-[11px] font-bold text-(--color-text-faint)">
          Licence: {source.licence}
        </p>
      ) : null}

      {resume ? (
        <div className="mt-4">
          <Link href={`/reader/section/${resume.id}`}>
            <PrimaryAction>
              Return to section {resume.order}: {resume.label}
            </PrimaryAction>
          </Link>
          <p className="mt-1.5 text-[11px] font-bold text-(--color-text-faint)">
            Returns to the start of your last opened section; it isn’t marked read.
          </p>
        </div>
      ) : first ? (
        <div className="mt-4">
          <Link href={`/reader/section/${first.id}`}>
            {/* Named, because "Start reading" that silently opens section 1 is
                the same unnamed destination the return link had to stop being. */}
            <PrimaryAction>
              Start at section {first.order}: {first.label}
            </PrimaryAction>
          </Link>
        </div>
      ) : null}

      <ol className="mt-5 flex flex-col gap-[7px]">
        {manifest.sections.map((entry) => {
          const current = entry.id === resume?.id;
          return (
            <li key={entry.id}>
              <Link
                href={`/reader/section/${entry.id}`}
                className={`grid w-full min-w-0 grid-cols-[26px_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 py-2.5 transition-colors sm:flex sm:flex-wrap sm:items-center sm:gap-3 ${CARD} ${
                  current
                    ? "border-(--color-accent)"
                    : "hover:border-[color-mix(in_srgb,var(--color-accent)_40%,transparent)]"
                }`}
              >
                {/* The section's own number. It was a tick once, which claimed
                    a section had been read because one word in it carried a
                    mark; nothing records that a section was read. */}
                <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[9px] bg-[color-mix(in_srgb,var(--color-text)_6%,transparent)] text-[11px] font-black text-(--color-text-dim)">
                  {entry.order}
                </span>
                <span className="col-start-2 min-w-0 sm:col-auto sm:flex-1">
                  <span
                    className="block whitespace-normal break-words text-[13.5px] font-black"
                    lang={manifest.lang}
                  >
                    {entry.label}
                  </span>
                  {current ? (
                    <span className="mt-0.5 block text-[10.5px] font-black text-(--color-accent)">
                      Last opened
                    </span>
                  ) : null}
                </span>
                <span className="col-start-2 shrink-0 whitespace-nowrap text-[11px] font-extrabold text-(--color-text-faint) sm:col-auto">
                  {entry.tokens.toLocaleString()} words
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
