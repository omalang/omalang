import { familyCovers, offeredCourseFontFamilies } from "./appearance/courseFonts.mjs";
import { courseList } from "./courseLanguages.mjs";

export const OMALANG_LANGUAGE_ALLOWLIST = ["fi", "sv", "de", "es", "fr", "it", "ru", "uk"] as const;

function omalangLanguageAdmissionError(message: string): Error {
  return Object.defineProperty(new Error(message), "code", { value: "OMALANG_LANGUAGE_ADMISSION" });
}

/** Shared admission for the app and public packaging, using the supplied build setting. */
export function resolveOmalangLanguages(setting: string | undefined) {
  if (process.env.POLKU_ALPHA_REQUIRED === "1" &&
      (!courseList(setting) ||
        setting !== process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES)) {
    throw omalangLanguageAdmissionError("Private course admission differs.");
  }
  const requested = new Set(setting?.split(",").map((code) => code.trim()));
  const languageAllowlist = OMALANG_LANGUAGE_ALLOWLIST.filter((code) => requested.has(code));
  if (languageAllowlist.length === 0 || languageAllowlist.length !== requested.size) {
    throw omalangLanguageAdmissionError("NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES must list admitted Omalang codes.");
  }
  if (languageAllowlist.some((code) =>
    offeredCourseFontFamilies(code).some((family) => !familyCovers(family, code))
  )) {
    throw omalangLanguageAdmissionError(
      "NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES lists a course with a font coverage gap in an offered family."
    );
  }
  return languageAllowlist;
}

export const LANGUAGE_NAMES = {
  fi: "Finnish",
  sv: "Swedish",
  ru: "Russian",
  de: "German",
  es: "Spanish",
  fr: "French",
  it: "Italian",
  uk: "Ukrainian",
  qaa: "Taveli (sample)",
} as const;

export type LanguageCode = keyof typeof LANGUAGE_NAMES;
