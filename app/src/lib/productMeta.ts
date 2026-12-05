import type { ProductId } from "./product";

/** The description in each product's page metadata. */
const PAGE_DESCRIPTION: Record<ProductId, string> = {
  lab: "Personal language-learning lessons and spaced review.",
  ykipolku: "YKIPolku Finnish and Swedish language-learning lessons and spaced review.",
  omalang: "Omalang: language learning you own. Lessons and spaced review.",
};

export function pageDescription(product: ProductId): string {
  return PAGE_DESCRIPTION[product];
}
