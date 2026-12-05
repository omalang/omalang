import type { Metadata } from "next";
import { LegalPage } from "@/components/LegalPage";
import { accountsConfigured } from "@/lib/account";
import { privacyNotice } from "@/lib/legalText";
import { PRODUCT } from "@/lib/product";

export const metadata: Metadata = { title: `Privacy notice · ${PRODUCT.displayName}` };

/** The privacy notice (AP-4); its final text is owner item L1. */
export default function PrivacyPage() {
  const document = privacyNotice(PRODUCT.displayName, { accountsAvailable: accountsConfigured() });
  return <LegalPage screen="privacy" document={document} />;
}
