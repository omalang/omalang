export type ProductId = "lab" | "ykipolku" | "omalang";
export type ProductTheme = "dark" | "light";

export interface ProductConfig {
  readonly id: ProductId;
  readonly displayName: string;
  readonly languageAllowlist: readonly string[];
  readonly defaultLanguage: string;
  readonly defaultTheme: ProductTheme;
  readonly strictManifest: boolean;
  readonly flags: Readonly<{
    pathways: boolean;
    /**
     * Show the sign-up UI when enabled. YKIPolku can hide it with
     * NEXT_PUBLIC_POLKU_SIGN_UP=false. The account service enforces its
     * own sign-up policy.
     */
    signUp: boolean;
    /**
     * Show grammar entry points to learners. When disabled, grammar routes
     * require administrator access.
     */
    grammar: boolean;
    /** Whether search engines may index the site. */
    indexable: boolean;
    /**
     * Word cards show the synonyms that also count. Off hides only the list;
     *  a typed answer still accepts every synonym (answerCheck). Off on
     *  YKIPolku until the register filter lands.
     */
    synonyms: boolean;
  }>;
  /** Feedback address from NEXT_PUBLIC_POLKU_FEEDBACK_EMAIL.
   * Without a valid address, the app hides the feedback link. */
  readonly feedbackEmail?: string;
}

export const PRODUCT_REGISTRY = {
  lab: {
    id: "lab",
    displayName: "Polku",
    languageAllowlist: ["sv", "fi", "ru", "de"],
    defaultLanguage: "sv",
    defaultTheme: "dark",
    strictManifest: false,
    // Owner-only since: kept out of search engines.
    flags: { pathways: true, signUp: true, grammar: true, indexable: false, synonyms: true },
  },
  ykipolku: {
    id: "ykipolku",
    displayName: "YKIPolku",
    languageAllowlist: ["fi", "sv"],
    defaultLanguage: "fi",
    defaultTheme: "light",
    strictManifest: true,
    flags: { pathways: true, signUp: true, grammar: true, indexable: false, synonyms: false },
  },
  // Omalang: the open-source product. This entry exists so the appearance
  // policy (lib/appearance/policy.ts: Retro family, Everforest by default) has
  // a product to belong to. Its languages follow the first-release list and
  // are filtered by what a build compiles. Accounts, sync and access for
  // Omalang are the product-split plan's work and are not designed here.
  omalang: {
    id: "omalang",
    displayName: "Omalang",
    languageAllowlist: ["qaa"],
    defaultLanguage: "qaa",
    defaultTheme: "dark",
    strictManifest: true,
    flags: { pathways: true, signUp: false, grammar: false, indexable: false, synonyms: true },
  },
} as const satisfies Record<ProductId, ProductConfig>;

/**
 * Read the YKIPolku sign-up UI setting. An unset, empty or literal true
 * value leaves sign-up visible. A literal false hides it. Unrecognized
 * values leave it visible and log a warning.
 * The account service has a separate sign-up policy.
 */
export function resolveSignUpOpen(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "true") return true;
  if (value === "false") return false;

  console.warn(
    `Unknown NEXT_PUBLIC_POLKU_SIGN_UP "${value}"; keeping YKIPolku sign-up open.`
  );
  return true;
}

/** One ordinary address: no display name, header, query, fragment, space,
 *  percent sign, line break or second recipient. */
const FEEDBACK_EMAIL_PATTERN =
  /^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

/**
 * Read the feedback address from NEXT_PUBLIC_POLKU_FEEDBACK_EMAIL.
 * Accept a single valid address. Invalid or absent values leave the
 * feedback link hidden.
 */
export function resolveFeedbackEmail(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 254) return undefined;
  if (!FEEDBACK_EMAIL_PATTERN.test(value)) return undefined;
  if (value.indexOf("@") > 64) return undefined;
  return value;
}

function closeSignUp(product: ProductConfig): ProductConfig {
  return Object.freeze({
    ...product,
    flags: Object.freeze({ ...product.flags, signUp: false }),
  });
}

function withFeedbackEmail(product: ProductConfig, feedbackEmail: string): ProductConfig {
  return Object.freeze({
    ...product,
    flags: Object.freeze({ ...product.flags }),
    feedbackEmail,
  });
}

function resolveRegisteredProduct(value: string | undefined): ProductConfig {
  if (!value) return PRODUCT_REGISTRY.lab;
  if (value === "lab" || value === "ykipolku" || value === "omalang") {
    return PRODUCT_REGISTRY[value];
  }

  console.warn(
    `Unknown NEXT_PUBLIC_POLKU_PRODUCT "${value}"; falling back to "lab".`
  );
  return PRODUCT_REGISTRY.lab;
}

/** The sign-up setting applies to YKIPolku only; Lab is never changed by it.
 *  The feedback setting applies to either product; when it is unset or
 *  invalid the same object as before is returned (the registry entry, or the
 *  AC4 closed copy). */
export function resolveProduct(
  value: string | undefined,
  signUpSetting?: string,
  feedbackSetting?: string
): ProductConfig {
  const registered = resolveRegisteredProduct(value);
  const product =
    registered.id !== "ykipolku" || resolveSignUpOpen(signUpSetting)
      ? registered
      : closeSignUp(registered);
  const feedbackEmail = resolveFeedbackEmail(feedbackSetting);
  return feedbackEmail ? withFeedbackEmail(product, feedbackEmail) : product;
}

/** Static public environment variables are replaced in client bundles at build time. */
export const PRODUCT = resolveProduct(
  process.env.NEXT_PUBLIC_POLKU_PRODUCT,
  process.env.NEXT_PUBLIC_POLKU_SIGN_UP,
  process.env.NEXT_PUBLIC_POLKU_FEEDBACK_EMAIL
);

export function filterProductLanguages<T extends string>(
  compiledLanguages: readonly T[],
  product: ProductConfig = PRODUCT
): T[] {
  return product.languageAllowlist.filter((language): language is T =>
    compiledLanguages.includes(language as T)
  );
}

export function assertProductLanguage<T extends string>(
  language: string,
  compiledLanguages: readonly T[],
  product: ProductConfig = PRODUCT
): asserts language is T {
  if (!filterProductLanguages(compiledLanguages, product).includes(language as T)) {
    throw new Error(`Language "${language}" is not available for ${product.displayName}.`);
  }
}

export function getProductDefaultLanguage<T extends string>(
  compiledLanguages: readonly T[],
  product: ProductConfig = PRODUCT
): T {
  assertProductLanguage(product.defaultLanguage, compiledLanguages, product);
  return product.defaultLanguage;
}
