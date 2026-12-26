import type { Metadata } from "next";
import { LegalPage } from "@/components/LegalPage";
import { accountsConfigured } from "@/lib/account";
import { alphaEntry } from "@/lib/alphaEntry";
import { termsOfUse } from "@/lib/legalText";
import { PRODUCT } from "@/lib/product";

export const metadata: Metadata = { title: `Terms of use · ${PRODUCT.displayName}` };

/** The terms of use. */
export default function TermsPage() {
  // The private alpha is by invitation: its login is no open sign-up.
  const codeEntry = alphaEntry();
  const signUpOpen = accountsConfigured() && PRODUCT.flags.signUp && !codeEntry;
  return <LegalPage screen="terms" document={termsOfUse(PRODUCT.displayName, { signUpOpen, codeEntry })} />;
}
