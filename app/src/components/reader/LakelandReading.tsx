"use client";

/**
 * The reading page in the Lakeland look (next build). The page is the
 * reader's own: its colour (linen, white, sepia, night) and its type stay the
 * reader's choice, and the header takes the colour (usePageGround in the
 * page). What changes is the chrome around the prose: the round-4 roles
 * (ink, ink-2, lake-ink, the line-control edge, the blue focus ring), Manrope
 * for everything the interface says, and the text's own name in its reading
 * face (tokens-v4 §2 "Reader title"). One column at every width, the width
 * prose reads well at; no art on a reading surface.
 *
 * A section that could not open sits on the page surface, as the Reader's
 * other pages do: its colour is known only once there is a section to read.
 *
 * The page owns the section, its marks and the settings
 * (app/reader/section/[sectionId]/page.tsx); this renders them, with today's
 * copy, controls and states.
 */

import Link from "next/link";
import { useRef } from "react";
import { HighlightLegend } from "@/components/reader/HighlightLegend";
import { QuietReadingButton } from "./QuietReadingButton";
import { Scene } from "@/components/scene/Scene";
import { READING_SETTINGS_ID, ReadingSettingsPanel } from "@/components/reader/ReadingSettingsPanel";
import { SectionReader, type KnownLevel, type PlaceMarks } from "@/components/reader/SectionReader";
import { isPrivateDocumentId, type DocumentManifest, type SectionEntry } from "@/lib/reader/documentManifest";
import { languageName } from "@/lib/reader/language";
import { FONT_STACK, PAGE_COLOURS, proseStyle, type ReadingSettings } from "@/lib/reader/readingSettings";
import type { SectionLoadState } from "@/lib/reader/sectionLoad";
import type { SectionProgress } from "@/lib/reader/sectionProgress";
import { AlertIcon, BackIcon, ChevronIcon } from "./lakelandIcons";
import styles from "./LakelandReader.module.css";

/** What is known about this section's recorded knowledge, including "nothing". */
export type LakelandKnowledgeStatus = "loading" | "ready" | "unavailable";

export interface LakelandReadingProps {
  visitorReadOnly?: boolean;
  state: SectionLoadState;
  documentId: string | null;
  manifest: DocumentManifest | null;
  nav: { previous: SectionEntry | null; next: SectionEntry | null; index: number };
  /** The catalogue's credit, when the manifest carries none. */
  licence: { attribution?: string | null; licence?: string | null } | null;
  persisted: boolean;
  knowledge: LakelandKnowledgeStatus;
  readyToRead?: boolean;
  /** The marks the page paints: derived rungs over local marks. */
  progress: SectionProgress;
  settings: ReadingSettings;
  quiet: boolean;
  onToggleQuiet: () => void;
  settingsOpen: boolean;
  onToggleSettings: () => void;
  onCloseSettings: () => void;
  onSettings: (next: ReadingSettings) => void;
  onMarkLemma?: (realizationId: number, level: KnownLevel, places?: PlaceMarks) => void;
  onRetry: () => void;
}

function Unopened({ children, busy = false }: { children: React.ReactNode; busy?: boolean }) {
  return (
    <main className={styles.screen} data-lk-reader="reading" aria-busy={busy || undefined}>
      <div className={styles.column}>
        <div className={styles.readingState}>{children}</div>
      </div>
    </main>
  );
}

export function LakelandReading({
  visitorReadOnly = false,
  state,
  documentId,
  manifest,
  nav,
  licence,
  persisted,
  knowledge,
  readyToRead,
  progress,
  settings,
  quiet,
  onToggleQuiet,
  settingsOpen,
  onToggleSettings,
  onCloseSettings,
  onSettings,
  onMarkLemma,
  onRetry,
}: LakelandReadingProps) {
  // The Reading settings button: closing the settings gives focus back to it.
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const contentsHref = documentId ? `/reader/document/${documentId}` : null;

  if (state.kind === "loading") {
    return (
      <Unopened busy>
        <p className={styles.status} role="status">
          Loading section…
        </p>
      </Unopened>
    );
  }
  if (state.kind === "unauthenticated") {
    // Distinct from "missing" on purpose: a lapsed session is not a missing section.
    return (
      <Unopened>
        <p className={styles.status}>Sign in to read from your own library.</p>
        <div className={styles.readingActions}>
          <Link href="/login" className={styles.primary} data-look-action="main">
            Sign in
          </Link>
        </div>
      </Unopened>
    );
  }
  if (state.kind === "failed") {
    // Not "missing": the section may well still be there, so the offer is to try again.
    return (
      <Unopened>
        <p className={styles.status}>This section couldn’t load.</p>
        <div className={styles.readingActions}>
          <button type="button" onClick={onRetry} className={styles.primary} data-look-action="main">
            Try again
          </button>
          {contentsHref ? (
            <Link href={contentsHref} className={styles.textButton}>
              Back to contents
            </Link>
          ) : null}
          <Link href="/reader/library" className={styles.textButton}>
            Back to the library
          </Link>
        </div>
      </Unopened>
    );
  }
  if (state.kind === "missing") {
    return (
      <Unopened>
        <p className={styles.status}>That section is not available.</p>
        <div className={styles.readingActions}>
          <Link href="/reader/library" className={styles.textButton}>
            Back to the library
          </Link>
        </div>
      </Unopened>
    );
  }

  const page = PAGE_COLOURS[settings.page];
  const lang = state.section.lang;
  const entry = nav.index >= 0 ? manifest?.sections[nav.index] ?? null : null;
  const sectionTitle =
    entry?.label ?? state.section.blocks.find((block) => block.k === "heading")?.t ?? "Section";
  const source = manifest?.attribution || manifest?.licence ? manifest : licence;
  const isPrivate = Boolean(documentId && isPrivateDocumentId(documentId));
  // A mark taken back with Undo stays stored as New.
  const marked = progress.instance.size > 0 || [...progress.lemma.values()].some((level) => level > 1);

  return (
    <div
      className={`min-h-screen ${styles.reading}`}
      style={{ background: page.background, color: page.text }}
      data-lk-reader="reading"
      data-lk-page={settings.page}
    >
      <div className={styles.readingColumn}>
        {/* Scenery: the course language's place, in its own area above the text. It stays in view
            behind the word lookup, which is the fifth scene place. */}
        <Scene place="reader" className={styles.scenery} />
        <nav aria-label="Reader" className={styles.readerNav}>
          {contentsHref ? (
            <Link href={contentsHref} className={styles.navLink}>
              <BackIcon />
              Contents
            </Link>
          ) : null}
          <Link href="/reader/library" className={styles.navLink}>
            Reader library
          </Link>
          {/* A failed write must be visible, not silent: the learner is still
              marking words and would otherwise assume they were kept. */}
          {persisted ? null : (
            <span className={styles.unsaved}>
              <AlertIcon />
              progress not saved
            </span>
          )}
        </nav>

        <p className={`${styles.eyebrow} ${styles.caps}`}>{isPrivate ? "YOUR LIBRARY" : "PUBLIC READING"}</p>
        {/* The text's own heading, in the face the reader reads it in. */}
        <h1 className={styles.readerTitle} lang={lang} style={{ fontFamily: FONT_STACK[settings.typeface] }}>
          {sectionTitle}
        </h1>
        {manifest ? (
          contentsHref ? (
            <Link href={contentsHref} className={styles.docLink}>
              {manifest.title}
            </Link>
          ) : (
            <p className={styles.readingMeta}>{manifest.title}</p>
          )
        ) : null}
        <p className={styles.readingMeta}>
          {languageName(lang)}
          {manifest && nav.index >= 0 ? ` · Section ${nav.index + 1} of ${manifest.sections.length}` : null}
        </p>

        {Boolean(source?.attribution || source?.licence || isPrivate || !quiet) && (
          <div className={styles.aside}>
            {source?.attribution || source?.licence ? (
              <details className={styles.disclosure}>
                <summary>
                  <ChevronIcon />
                  Source and licence
                </summary>
                {/* CC BY requires the credit wherever the work is offered, and
                    the whole supplied string is the credit. */}
                {source.attribution ? <p>{source.attribution}</p> : null}
                {source.licence ? <p>Licence: {source.licence}</p> : null}
              </details>
            ) : isPrivate ? (
              <p className={styles.small}>Private to your account.</p>
            ) : null}

            {/* What is recorded, said only about what was actually read. */}
            {!quiet && (
              <div className={styles.recorded} data-civic-ready={knowledge === "ready" ? readyToRead : undefined}>
                {knowledge === "ready" && readyToRead === true && (
                  <p><strong>Ready to read</strong></p>
                )}
                {knowledge === "loading" && !marked ? (
                  <p>Checking what is recorded for this section…</p>
                ) : marked ? (
                  <p>
                    Some words in this section have recorded knowledge.
                    {settings.highlights ? " Marked words are highlighted below." : " Turn on Highlights to see which."}
                  </p>
                ) : knowledge === "unavailable" ? (
                  <p>Word knowledge is unavailable for this section. Select a word to look it up.</p>
                ) : (
                  <p>Select a word to look it up.</p>
                )}
              </div>
            )}
          </div>
        )}

        <div className={quiet ? `${styles.tools} ${styles.toolsQuiet}` : styles.tools}>
          {!quiet && (
            <>
              {!visitorReadOnly && <button
                type="button"
                onClick={() => onSettings({ ...settings, highlights: !settings.highlights })}
                aria-pressed={settings.highlights}
                // The key is announced with the control that turned it on.
                aria-describedby={settings.highlights ? "reader-highlight-legend" : undefined}
                className={styles.secondary}
              >
                Highlights: {settings.highlights ? "on" : "off"}
              </button>}
              <button
                ref={settingsTrigger}
                type="button"
                onClick={onToggleSettings}
                aria-expanded={settingsOpen}
                aria-controls={settingsOpen ? READING_SETTINGS_ID : undefined}
                className={styles.secondary}
              >
                <span aria-hidden className={styles.aa}>
                  Aa
                </span>
                Reading settings
              </button>
            </>
          )}
          <QuietReadingButton quiet={quiet} onToggle={onToggleQuiet} className={styles.secondary} />
        </div>
        {!quiet && !visitorReadOnly && settings.highlights ? <HighlightLegend id="reader-highlight-legend" lakeland /> : null}
        {!quiet && settingsOpen ? (
          <ReadingSettingsPanel
            visitorReadOnly={visitorReadOnly}
            settings={settings}
            onChange={onSettings}
            onClose={onCloseSettings}
            trigger={settingsTrigger}
            lakeland
          />
        ) : null}

        <div className={styles.prose}>
          <SectionReader
            visitorReadOnly={visitorReadOnly}
            section={state.section}
            proseStyle={proseStyle(settings)}
            quiet={quiet}
            showHighlights={settings.highlights && !quiet}
            lemmaLevels={progress.lemma}
            instanceLevels={progress.instance}
            pageTitle={sectionTitle}
            onMarkLemma={onMarkLemma}
            lakeland
          />
        </div>

        <footer className={styles.end}>
          {manifest && nav.index >= 0 ? (
            <p className={`${styles.eyebrow} ${styles.caps}`}>
              END OF SECTION {nav.index + 1} OF {manifest.sections.length}
            </p>
          ) : null}
          {/* Named destinations, and named ends; nothing starts the next section on its own. */}
          <nav aria-label="Sections" className={styles.endNav}>
            {nav.previous ? (
              <Link href={`/reader/section/${nav.previous.id}`} className={styles.endLink}>
                <span className={`${styles.eyebrow} ${styles.caps}`}>PREVIOUS SECTION</span>
                <span className={styles.endLabel}>← {nav.previous.label}</span>
              </Link>
            ) : (
              <span className={styles.endQuiet}>{manifest ? "First section" : ""}</span>
            )}
            {nav.next ? (
              <Link href={`/reader/section/${nav.next.id}`} className={styles.endLink}>
                <span className={`${styles.eyebrow} ${styles.caps}`}>NEXT SECTION</span>
                <span className={styles.endLabel}>{nav.next.label} →</span>
              </Link>
            ) : (
              <span className={styles.endQuiet}>{manifest ? "Last section" : ""}</span>
            )}
          </nav>
          {contentsHref ? (
            <Link href={contentsHref} className={`${styles.textButton} ${styles.endBack}`}>
              Back to contents ↑
            </Link>
          ) : null}
          {!visitorReadOnly && <p className={styles.endNote}>Opening a section does not mark it as read.</p>}
        </footer>
      </div>
    </div>
  );
}
