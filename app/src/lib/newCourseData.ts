import { PRODUCT, type ProductId } from "./product";

/**
 * A sealed YKIPolku build: it carries the new course in both languages, and keeps its progress in a store of its own.
 * next.config.ts sets POLKU_ALPHA_REQUIRED from the checked admission. A function, so that tests can set it.
 */
export function newYkipolkuCourse(): boolean {
  return PRODUCT.id === "ykipolku" && process.env.POLKU_ALPHA_REQUIRED === "1";
}

/** The history an account syncs with. With the new course YKIPolku shares Omalang's. */
export function syncInstance(): ProductId {
  return newYkipolkuCourse() ? "omalang" : PRODUCT.id;
}
