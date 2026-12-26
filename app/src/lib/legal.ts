/**
 * The privacy notice and terms use these operator and contact details. Keep each value on one line without square brackets.
 */
import type { ProductId } from "./product";

export const LEGAL_OPERATOR_NAME: string = "Pseudofinn Enterprises Oy";
export const LEGAL_CONTACT_ADDRESS: string = "privacy@ykipolku.com";

/** Contact address for Omalang. */
export const LEGAL_CONTACT_ADDRESS_OMALANG: string = "privacy@omalang.com";

/** The contact each product shows: Omalang its own, YKIPolku and the lab build the YKIPolku address. */
export function legalContactAddress(product: ProductId): string {
  return product === "omalang" ? LEGAL_CONTACT_ADDRESS_OMALANG : LEGAL_CONTACT_ADDRESS;
}
