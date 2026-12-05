/**
 * Who runs the app and how to reach them: the one place for these values
 * (AP-4). The privacy notice and the terms of use (src/lib/legalText.ts) read
 * them here.
 *
 * Owner item L1: both values are set, from Luke's answers Q1 (the operator)
 * and Q2 (the contact address). The contact address is the one for
 * the YKIPolku alpha pages. scripts/build/check-legal-text.mjs still refuses
 * every public export and every hosted build if a marked placeholder in square
 * brackets comes back here, in the page text or in the built pages. Replace
 * each value whole; keep no square brackets in this file.
 */
export const LEGAL_OPERATOR_NAME: string = "Pseudofinn Enterprises Oy";
export const LEGAL_CONTACT_ADDRESS: string = "privacy@ykipolku.com";
