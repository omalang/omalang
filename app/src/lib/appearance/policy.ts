/**
 * What each product offers and defaults to. A product configures appearances;
 * it does not fork screens (reskin spec r4 1.2, 1.3). The rules live here and
 * not on ProductConfig, so the product registry's own contract is unchanged.
 *
 * | Product | Offered | Default | Mode with nothing stored |
 * | YKIPolku | the five general appearances | storybook | the device; else light |
 * | Lab | every appearance | storybook | dark (never the device) |
 * | Omalang | every appearance | the course's palette; | the device; else dark |
 * | | | else everforest | |
 *
 * "The course" is the device's record of the course language. On a first
 * visit there is no record yet, and the product's default language stands in
 * (`defaultCourseLanguage`): a fresh Omalang opens in Finnish colours from the
 * first paint, not in Everforest. Everforest is for a course with no palette.
 *
 *  of (card answers, relayed by the master
 * coordinator): YKIPolku offers all five general appearances and keeps
 * Storybook as its default; Omalang opens each course in its own language
 * palette, and Everforest stays in the list.
 *
 * `byCourseLanguage` carries the per-language default (r4 6.4; plan 11): it
 * sits below a learner's explicit choice and above the product default.
 *
 * Settings levels (plan 11 2.4): YKIPolku has one level, the small set.
 * Omalang has a basic level and an advanced mode behind a switch. Lab shows
 * everything. "Language theme" is a choice in Omalang and Lab; a language's
 * colours by name belong to the advanced mode.
 */
import { PRODUCT, PRODUCT_REGISTRY, type ProductId } from "../product";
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
  },
  omalang: {
    offered: offer(APPEARANCE_IDS),
    defaultAppearance: "everforest",
    defaultCourseLanguage: PRODUCT_REGISTRY.omalang.defaultLanguage,
    followDevice: true,
    defaultMode: "dark",
    byCourseLanguage: LANGUAGE_APPEARANCES,
    languageTheme: LANGUAGE_APPEARANCES,
    advancedOnly: NAMED_COLOURS,
    advanced: "switch",
    fonts: DEFAULT_FONTS,
    presets: PRESET_FONTS,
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
