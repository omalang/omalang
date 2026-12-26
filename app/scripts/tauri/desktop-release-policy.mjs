import { publicReleaseLanguages } from "../../hosting-rules.mjs";
import { releaseDiagnostic } from "../build/check-public-build.mjs";

const PRODUCTS = ["ykipolku", "omalang", "lab"];

/** Resolve a release policy from its own inputs, independent of the shell's environment. */
export function desktopReleasePolicy(product, setting) {
  if (!PRODUCTS.includes(product)) throw new Error(releaseDiagnostic("desktop-product-invalid"));
  const languages = publicReleaseLanguages({
    NEXT_PUBLIC_POLKU_PRODUCT: product,
    NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES: setting,
  });
  return { product, languages };
}

export function sameDesktopReleasePolicy(left, right) {
  return left.product === right.product && left.languages.length === right.languages.length &&
    left.languages.every((language, index) => language === right.languages[index]);
}

/** Read the recorded canonical set without consulting the caller's environment. */
export function recordedDesktopReleasePolicy(record) {
  if (Array.isArray(record?.languages) && record.languages.every((language) => typeof language === "string")) {
    try {
      const policy = desktopReleasePolicy(record.product, record.languages.join(","));
      if (sameDesktopReleasePolicy(policy, record)) return policy;
    } catch {
      // A receipt that cannot be resolved is invalid, regardless of the current environment.
    }
  }
  throw new Error(releaseDiagnostic("desktop-release-policy-invalid"));
}

/** Validate the public origin used by an explicitly account-enabled export. */
export function desktopAccountOrigin(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error("Invalid desktop Supabase origin"); }
  if (!(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash
      || !/^(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])$/.test(url.hostname)) {
    throw new Error("Invalid desktop Supabase origin");
  }
  return url.origin;
}

export function desktopShellPolicy(base, origin) {
  if (origin == null) return base;
  const supabase = desktopAccountOrigin(origin);
  return base.replace(/\bconnect-src 'self'(?=;|$)/, `connect-src 'self' ${supabase}`);
}
