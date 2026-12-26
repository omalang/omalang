import type { Metadata } from "next";
import { LegalPage } from "@/components/LegalPage";
import { accountsConfigured } from "@/lib/account";
import { alphaEntry } from "@/lib/alphaEntry";
import { privacyNotice } from "@/lib/legalText";
import { PRODUCT } from "@/lib/product";

export const metadata: Metadata = { title: `Privacy notice · ${PRODUCT.displayName}` };

/** The privacy notice. */
export default function PrivacyPage() {
  const document = privacyNotice(PRODUCT.displayName, { accountsAvailable: accountsConfigured(), codeEntry: alphaEntry() });
  return <LegalPage screen="privacy" document={document} />;
}
