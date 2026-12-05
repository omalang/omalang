import { PRODUCT, type ProductConfig } from "../lib/product";

export function ProductAffiliationNotice({
  product = PRODUCT,
}: {
  product?: ProductConfig;
}) {
  if (product.id !== "ykipolku") return null;

  return (
    <p className="text-xs font-medium leading-relaxed text-(--color-text-faint)">
      YKIPolku is an independent product, not affiliated with the official YKI
      examination, the Finnish National Agency for Education, the University of
      Jyväskylä, or Yle.
    </p>
  );
}
