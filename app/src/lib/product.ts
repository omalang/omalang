import { OMALANG_LANGUAGE_ALLOWLIST, resolveOmalangLanguages } from "./productConfig";

export type ProductId = "lab" | "ykipolku" | "omalang";
export type ProductTheme = "dark" | "light";
export const OMALANG_SAMPLE_LANGUAGE = "qaa";

export interface ProductConfig {
  readonly id: ProductId;
  readonly displayName: string;
  readonly languageAllowlist: readonly string[];
  readonly defaultLanguage: string;
  readonly defaultTheme: ProductTheme;
  readonly strictManifest: boolean;
  readonly flags: Readonly<{
    pathways: boolean;
    /** Public builds can disable sign-up with NEXT_PUBLIC_POLKU_SIGN_UP=false. */
    signUp: boolean;
    /** When disabled, only the admin account sees grammar links. */
    grammar: boolean;
    /** Search engines may index the site (YKIPolku is noindex). */
    indexable: boolean;
    /** Word cards show the synonyms that also count. Off hides only the list;
     *  a typed answer still accepts every synonym (answerCheck). Off on
     *  YKIPolku and Omalang until the register filter lands. */
    synonyms: boolean;
  }>;
  /** The public feedback address (NEXT_PUBLIC_POLKU_FEEDBACK_EMAIL).
   *  Absent: no feedback link and no address are shown. The registry sets
   *  none; only a valid build-time setting adds one (resolveFeedbackEmail). */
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
    // Exclude the admin-only build from search results.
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
  // Omalang's beta allowlist defines the order used by each release.
  omalang: {
    id: "omalang",
    displayName: "Omalang",
    languageAllowlist: OMALANG_LANGUAGE_ALLOWLIST,
    defaultLanguage: "fi",
    defaultTheme: "dark",
    strictManifest: true,
    flags: { pathways: true, signUp: true, grammar: true, indexable: false, synonyms: false },
  },
} as const satisfies Record<ProductId, ProductConfig>;

/**
 * The build-time public product sign-up UI setting (NEXT_PUBLIC_POLKU_SIGN_UP).
 * Absent, empty or exactly "true" keeps sign-up open (today's behavior);
 * exactly "false" closes it. Any other value warns and keeps it open.
 * This only hides the sign-up UI. The account service's own sign-up setting
 * is configured separately and is not changed here.
 */
export function resolveSignUpOpen(value: string | undefined, productName = "YKIPolku"): boolean {
  if (value === undefined || value === "" || value === "true") return true;
  if (value === "false") return false;

  console.warn(
    `Unknown NEXT_PUBLIC_POLKU_SIGN_UP "${value}"; keeping ${productName} sign-up open.`
  );
  return true;
}

/** One ordinary address: no display name, header, query, fragment, space,
 *  percent sign, line break or second recipient. */
const FEEDBACK_EMAIL_PATTERN =
  /^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

/**
 * The build-time feedback address setting (NEXT_PUBLIC_POLKU_FEEDBACK_EMAIL).
 * Returns the value only when it is exactly one ordinary email address.
 * Anything else (absent, empty, padded, several recipients, mail headers, a
 * query or fragment) returns undefined, so no link or address is shown. The
 * supplied value is never logged and never repaired.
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

function withOmalangLanguages(product: ProductConfig, setting: string | undefined): ProductConfig {
  const languageAllowlist = resolveOmalangLanguages(setting);
  const configured = { ...product, languageAllowlist, defaultLanguage: languageAllowlist[0] };
  return Object.isFrozen(product) ? Object.freeze(configured) : configured;
}

/** The sign-up setting applies to YKIPolku and Omalang.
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
    registered.id === "lab" || resolveSignUpOpen(signUpSetting, registered.displayName)
      ? registered
      : closeSignUp(registered);
  const feedbackEmail = resolveFeedbackEmail(feedbackSetting);
  return feedbackEmail ? withFeedbackEmail(product, feedbackEmail) : product;
}

export function resolveBuildProduct(
  product: string | undefined,
  signUp?: string,
  feedback?: string,
  omalangLanguages?: string,
  publicSample = false,
): ProductConfig {
  const configured = resolveProduct(product, signUp, feedback);
  if (configured.id !== "omalang") return configured;
  if (publicSample) {
    return {
      ...configured,
      languageAllowlist: [OMALANG_SAMPLE_LANGUAGE],
      defaultLanguage: OMALANG_SAMPLE_LANGUAGE,
      flags: { ...configured.flags, signUp: false, grammar: false, synonyms: true },
    };
  }
  return withOmalangLanguages(configured, omalangLanguages);
}

/** Admitted by Next config and inlined in the application bundles. */
export const OMALANG_SAMPLE_BUILD = process.env.NEXT_PUBLIC_OMALANG_SAMPLE === "1";

/** Static public environment variables are replaced in client bundles at build time. */
export const PRODUCT = resolveBuildProduct(
  process.env.NEXT_PUBLIC_POLKU_PRODUCT,
  process.env.NEXT_PUBLIC_POLKU_SIGN_UP,
  process.env.NEXT_PUBLIC_POLKU_FEEDBACK_EMAIL,
  process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES,
  OMALANG_SAMPLE_BUILD,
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
