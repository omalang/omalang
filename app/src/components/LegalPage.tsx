import Link from "next/link";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import { ProductAffiliationNotice } from "@/components/ProductAffiliationNotice";
import { LEGAL_CONTACT_ADDRESS, LEGAL_OPERATOR_NAME } from "@/lib/legal";
import type { LegalDocument } from "@/lib/legalText";
import { PRODUCT } from "@/lib/product";
import lk from "@/components/LakelandSettings.module.css";

export type LegalScreen = "privacy" | "terms";

const OTHER: Record<LegalScreen, { href: string; label: string }> = {
  privacy: { href: "/terms", label: "Terms of use" },
  terms: { href: "/privacy", label: "Privacy notice" },
};

/**
 * One legal page (AP-4): the privacy notice or the terms of use, in the
 * Lakeland look of the pages behind Settings (as Sources and credits). A
 * server component: the text is in the page's HTML, and no client bundle
 * carries it. The text comes from src/lib/legalText.ts; the operator and
 * contact from src/lib/legal.ts, in the elements marked data-legal-operator
 * and data-legal-contact, which the release guard reads in the built page.
 */
export function LegalPage({ screen, document }: { screen: LegalScreen; document: LegalDocument }) {
  const other = OTHER[screen];
  return (
    <main className={`${lk.page} ${lk.surface}`} data-lk-screen={screen}>
      <div className={lk.column}>
        <header>
          <Link href="/settings" className={lk.back}>
            <BackChevron />
            Settings
          </Link>
          <p className={lk.eyebrow}>About</p>
          <h1 className={lk.title}>{document.title}</h1>
          <p className={lk.lead}>{document.lead}</p>
        </header>
        <ul className={lk.list}>
          <li className={lk.source}>
            <h2 className={lk.sourceName}>Who runs it</h2>
            <p className={lk.sourceText}>
              {PRODUCT.displayName} is run by <span data-legal-operator="">{LEGAL_OPERATOR_NAME}</span>. Write to{" "}
              <span data-legal-contact="">{LEGAL_CONTACT_ADDRESS}</span> with any question about it.
            </p>
          </li>
          {document.sections.map((section) => (
            <li key={section.heading} className={lk.source}>
              <h2 className={lk.sourceName}>{section.heading}</h2>
              {section.paragraphs.map((paragraph, index) => (
                <p key={index} className={lk.sourceText}>
                  {paragraph}
                </p>
              ))}
            </li>
          ))}
        </ul>
        <p className={lk.links}>
          <Link href={other.href} prefetch={false}>
            {other.label}
          </Link>
          <Link href="/attributions" prefetch={false}>
            Sources and credits
          </Link>
        </p>
        <div className={lk.fine}>
          <ProductAffiliationNotice />
        </div>
      </div>
    </main>
  );
}
