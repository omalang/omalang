"use client";

import Link from "next/link";
import { ProductAffiliationNotice } from "@/components/ProductAffiliationNotice";
import { LANGUAGES, OWN_CREDIT, OWN_PARTS, PARTS, SOURCE_CREDITS, type SourceCredit } from "@/lib/attributions";
import { PRODUCT } from "@/lib/product";
import { useNextBuild } from "@/hooks/useNextBuild";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import styles from "@/components/ForestUtility.module.css";
import lk from "@/components/LakelandSettings.module.css";

function OwnParts() {
  return (
    <section className={lk.section}>
      <h2 className={lk.sectionTitle}>Our own parts</h2>
      <p className={lk.sourceText}>Please credit: {OWN_CREDIT}</p>
      <ul className={lk.list} data-look-list="">
        {OWN_PARTS.map((part) => (
          <li key={part.name} className={lk.item}>
            <span className={lk.sourceText}>{part.name}</span>
            <span className={lk.links}>
              <a href={part.licenceUrl} rel="noopener">{part.licence}</a>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SourceUse({ source, className }: { source: SourceCredit; className: string }) {
  return (
    <>
      <p className={className}>
        {source.languages.map((language) => LANGUAGES[language]).join(", ")}
        {source.languages.length > 0 && " · "}
        {source.usedIn.map((part) => PARTS[part]).join(", ")}
      </p>
      <p className={className}>
        {source.use.split("`").map((text, i) => i % 2 ? <code key={i}>{text}</code> : text)}
      </p>
    </>
  );
}

/**
 * Credits for the open data and software the app is built on.
 * A client view so the page can follow the next-build flag (useNextBuild);
 * the page itself stays a server component for its metadata.
 */
export function AttributionsView() {
  const nextBuild = useNextBuild();

  // The Lakeland look (next build): a page behind Settings, on the surface;
  // each source a quiet block, its credit and licence word for word, its links
  // in lake-blue text.
  if (nextBuild) {
    return (
      <main className={`${lk.page} ${lk.surface}`} data-lk-screen="attributions">
        <div className={lk.column}>
          <header>
            <Link href="/settings" className={lk.back}>
              <BackChevron />
              Settings
            </Link>
            <h1 className={lk.title}>Sources and credits</h1>
            <p className={lk.lead}>
              {PRODUCT.displayName} is built on open language data and software. These are the sources, what we use them
              for, and the credit their licences ask for.
            </p>
          </header>
          <OwnParts />
          <ul className={lk.list} data-look-list="">
            {SOURCE_CREDITS.map((source) => (
              <li key={source.id} data-source-credit={source.id} className={lk.source}>
                <h2 className={lk.sourceName}>{source.name}</h2>
                <SourceUse source={source} className={lk.sourceText} />
                <p className={lk.sourceCredit}>{source.credit}</p>
                {source.modified && <p className={lk.sourceText}>{source.modified}</p>}
                <p className={lk.links}>
                  <a href={source.sourceUrl} rel="noopener">
                    Source
                  </a>
                  <a href={source.licenceUrl} rel="noopener">
                    Licence: {source.licence}
                  </a>
                  {source.links?.map((link) => (
                    <a key={link.href} href={link.href} rel="noopener">
                      {link.label}
                    </a>
                  ))}
                </p>
              </li>
            ))}
          </ul>
          <div className={lk.fine}>
            <ProductAffiliationNotice />
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className="mb-4">
        <Link href="/settings" className="inline-flex min-h-[44px] items-center text-sm font-extrabold text-(--color-accent)">
          ← Settings
        </Link>
        <p className={styles.eyebrow}>About</p>
        <h1 className={styles.pageTitle}>Sources and credits</h1>
        <p className="mt-2 max-w-prose text-sm text-(--color-text-dim)">
          {PRODUCT.displayName} is built on open language data and software. These are the sources, what we use them
          for, and the credit their licences ask for.
        </p>
      </header>
      <OwnParts />
      <ul className="flex max-w-prose flex-col gap-3">
        {SOURCE_CREDITS.map((source) => (
          <li
            key={source.id}
            data-source-credit={source.id}
            className="rounded-2xl bg-(--color-surface) p-4 text-sm text-(--color-text-dim)"
          >
            <h2 className="font-extrabold text-(--color-text)">{source.name}</h2>
            <SourceUse source={source} className="mt-1" />
            <p className="mt-2 font-bold">{source.credit}</p>
            {source.modified && <p className="mt-1">{source.modified}</p>}
            <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-extrabold">
              <a href={source.sourceUrl} className="inline-flex min-h-[44px] items-center text-(--color-accent) hover:underline" rel="noopener">
                Source
              </a>
              <a href={source.licenceUrl} className="inline-flex min-h-[44px] items-center text-(--color-accent) hover:underline" rel="noopener">
                Licence: {source.licence}
              </a>
              {source.links?.map((link) => (
                <a key={link.href} href={link.href} className="inline-flex min-h-[44px] items-center text-(--color-accent) hover:underline" rel="noopener">
                  {link.label}
                </a>
              ))}
            </p>
          </li>
        ))}
      </ul>
      <div className="mt-4 max-w-prose">
        <ProductAffiliationNotice />
      </div>
    </main>
  );
}
