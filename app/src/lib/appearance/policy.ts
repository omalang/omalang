/**
 * What each product offers and defaults to. A product configures appearances;
 * it does not fork screens. The rules live here and
 * not on ProductConfig, so the product registry's own contract is unchanged.
 *
 * | Product  | Offered                      | Default                        | Mode with nothing stored |
 * | YKIPolku | the five general appearances | storybook                      | the device; else light   |
 * | Lab      | every appearance             | storybook                      | dark (never the device)  |
 * | Omalang  | every appearance             | storybook; in its own window   | the device; else dark    |
 * |          |                              | on desktop Linux the course's  |                          |
 * |          |                              | palette; else everforest       |                          |
 *
 * "The course" is the device's record of the course language. On a first
 * visit there is no record yet, and the product's default language stands in
 * (`defaultCourseLanguage`): a fresh Omalang opens in Storybook's colours from
 * the first paint, like every product. In Omalang's own window on desktop
 * Linux the older rule applies (`onDesktopLinux`): the release default
 * course's colours from the first paint, and Everforest for a course with no
 * palette.
 *
 * YKIPolku and Omalang default to Storybook. The Omalang Linux desktop window keeps the course palette and offers Everforest.
 *
 * `byCourseLanguage` carries the per-language default: it
 * sits below a learner's explicit choice and above the product default.
 * `onDesktopLinux` carries the default and per-language defaults that apply
 * only in Omalang's own window on desktop Linux.
 *
 * Settings levels: YKIPolku has one level, the small set.
 * Omalang has a basic level and an advanced mode behind a switch. Lab shows
 * everything. "Language theme" is a choice in Omalang and Lab; a language's
 * colours by name belong to the advanced mode.
 */
import { PRODUCT, PRODUCT_REGISTRY, type ProductId } from "../product";
import { COURSE_FONT_SUBSTITUTIONS } from "./fontCoverage";
import {
  APPEARANCES,
  APPEARANCE_IDS,
  DEFAULT_FONTS,
  LANGUAGE_APPEARANCES,
  PRESET_FONTS,
  type AppearanceId,
  type LookFamily,
} from "./ids";
import type { AppearancePolicy } from "./resolve";

function offer(ids: readonly AppearanceId[]): Partial<Record<AppearanceId, LookFamily>> {
  const offered: Partial<Record<AppearanceId, LookFamily>> = {};
  for (const id of ids) offered[id] = APPEARANCES[id].family;
  return offered;
}

const GENERAL_IDS = APPEARANCE_IDS.filter((id) => APPEARANCES[id].kind === "general");

/** A language's colours by name: eligible only while the advanced mode is on. */
const NAMED_COLOURS: Partial<Record<AppearanceId, true>> = {};
for (const id of APPEARANCE_IDS) if (APPEARANCES[id].kind === "language") NAMED_COLOURS[id] = true;

export const APPEARANCE_POLICIES: Readonly<Record<ProductId, AppearancePolicy>> = {
  ykipolku: {
    offered: offer(GENERAL_IDS),
    defaultAppearance: "storybook",
    defaultCourseLanguage: PRODUCT_REGISTRY.ykipolku.defaultLanguage,
    followDevice: true,
    defaultMode: "light",
    byCourseLanguage: {},
    languageTheme: {},
    advancedOnly: {},
    advanced: "none",
    fonts: DEFAULT_FONTS,
    presets: PRESET_FONTS,
    courseFontSubstitutions: COURSE_FONT_SUBSTITUTIONS,
  },
  lab: {
    offered: offer(APPEARANCE_IDS),
    defaultAppearance: "storybook",
    defaultCourseLanguage: PRODUCT_REGISTRY.lab.defaultLanguage,
    followDevice: false,
    defaultMode: "dark",
    byCourseLanguage: {},
    languageTheme: LANGUAGE_APPEARANCES,
    advancedOnly: NAMED_COLOURS,
    advanced: "always",
    fonts: DEFAULT_FONTS,
    presets: PRESET_FONTS,
    courseFontSubstitutions: COURSE_FONT_SUBSTITUTIONS,
  },
  omalang: {
    offered: offer(APPEARANCE_IDS),
    defaultAppearance: "storybook",
    onDesktopLinux: {
      defaultAppearance: "everforest",
      byCourseLanguage: LANGUAGE_APPEARANCES,
    },
    defaultCourseLanguage: PRODUCT.id === "omalang" ? PRODUCT.defaultLanguage : PRODUCT_REGISTRY.omalang.defaultLanguage,
    admittedCourseLanguages: PRODUCT.id === "omalang" ? PRODUCT.languageAllowlist : undefined,
    followDevice: true,
    defaultMode: "dark",
    byCourseLanguage: {},
    languageTheme: LANGUAGE_APPEARANCES,
    advancedOnly: NAMED_COLOURS,
    advanced: "switch",
    fonts: DEFAULT_FONTS,
    presets: PRESET_FONTS,
    courseFontSubstitutions: COURSE_FONT_SUBSTITUTIONS,
  },
};

/**
 * A policy is build-time data: a default that is not offered, or a course
 * default that is not offered, is a build error, not a runtime fallback.
 */
export function assertAppearancePolicy(policy: AppearancePolicy, label: string): void {
  if (!(policy.defaultAppearance in policy.offered)) {
    throw new Error(`${label}: the default appearance "${policy.defaultAppearance}" is not offered.`);
  }
  for (const [language, id] of Object.entries(policy.byCourseLanguage)) {
    if (!(id in policy.offered)) {
      throw new Error(`${label}: the default for course "${language}" ("${id}") is not offered.`);
    }
  }
  for (const [language, id] of Object.entries(policy.languageTheme)) {
    if (!(id in policy.offered)) {
      throw new Error(`${label}: the language theme for course "${language}" ("${id}") is not offered.`);
    }
  }
  if (policy.onDesktopLinux) {
    if (!(policy.onDesktopLinux.defaultAppearance in policy.offered)) {
      throw new Error(`${label}: the desktop Linux default appearance "${policy.onDesktopLinux.defaultAppearance}" is not offered.`);
    }
    for (const [language, id] of Object.entries(policy.onDesktopLinux.byCourseLanguage)) {
      if (!(id in policy.offered)) {
        throw new Error(`${label}: the desktop Linux default for course "${language}" ("${id}") is not offered.`);
      }
    }
  }
  if (policy.advanced === "none" && Object.keys(policy.advancedOnly).some((id) => id in policy.offered)) {
    throw new Error(`${label}: an appearance needs the advanced mode, which this product does not have.`);
  }
}

for (const [id, policy] of Object.entries(APPEARANCE_POLICIES)) assertAppearancePolicy(policy, id);

export const APPEARANCE_POLICY: AppearancePolicy = APPEARANCE_POLICIES[PRODUCT.id];

/** The general appearances this product's Settings lists, in the fixed order. */
export function offeredAppearances(policy: AppearancePolicy = APPEARANCE_POLICY): AppearanceId[] {
  return APPEARANCE_IDS.filter((id) => id in policy.offered && !(id in policy.advancedOnly));
}

/** A language's colours by name, for the advanced mode's list, in the fixed order. */
export function namedColours(policy: AppearancePolicy = APPEARANCE_POLICY): AppearanceId[] {
  return APPEARANCE_IDS.filter((id) => id in policy.offered && id in policy.advancedOnly);
}

/** Whether this product offers the choice "Language theme". */
export function offersLanguageTheme(policy: AppearancePolicy = APPEARANCE_POLICY): boolean {
  return Object.keys(policy.languageTheme).length > 0;
}
