"use client";

import type { CanonicalForm } from "@/lib/content";
import { TargetText } from "./TargetText";
import { useBrowseLook } from "./BrowseLook";

/** Loading: the rows' shape, still (nothing loops). */
export function BrowseLoading({ rows }: { rows: number }) {
  const s = useBrowseLook().styles;
  return (
    <div className={s.loading} aria-label="Loading" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={s.loadingRow}>
          <span className={`${s.bar} ${s.barTitle}`} />
          <span className={`${s.bar} ${s.barLine}`} />
        </div>
      ))}
    </div>
  );
}

/** The back chevron, as the pathway screen draws it. */
export function BackChevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M14.5 6l-6 6 6 6" />
    </svg>
  );
}

/** The magnifier in the search field. */
export function SearchGlyph({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" className={className} width="20" height="20" viewBox="0 0 24 24" fill="none">
      <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2.2" />
      <path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

/** A word's forms, as the learn card lists them: the label, then the form. */
export function BrowseForms({ forms, lang }: { forms: readonly CanonicalForm[]; lang?: string }) {
  const s = useBrowseLook().styles;
  if (forms.length === 0) return null;
  return (
    <dl className={s.forms}>
      {forms.map((form, index) => (
        <div key={`${form.label}:${form.value}:${index}`} className={s.form}>
          <dt className={s.formLabel}>{form.label}</dt>
          <dd className={s.formValue}>
            <TargetText lang={lang} text={form.value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
