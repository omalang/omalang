import type { Metadata } from "next";
import { LegalPage } from "@/components/LegalPage";
import { accountsConfigured } from "@/lib/account";
import { termsOfUse } from "@/lib/legalText";
import { PRODUCT } from "@/lib/product";

export const metadata: Metadata = { title: `Terms of use · ${PRODUCT.displayName}` };

/** The terms of use (AP-4); their final text is owner item L1. */
export default function TermsPage() {
  const signUpOpen = accountsConfigured() && PRODUCT.flags.signUp;
  return <LegalPage screen="terms" document={termsOfUse(PRODUCT.displayName, { signUpOpen })} />;
}
