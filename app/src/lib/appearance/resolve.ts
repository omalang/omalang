/**
 * What shows: one pure function, used by the app and by the script that runs
 * before first paint (boot.ts embeds this function's source text, so there is
 * no second copy of the rules).
 *
 * Because its text runs inline in <head>, the function body is ES5 with no
 * imports and no reference to anything outside itself: var, function
 * expressions, no destructuring, spread, arrow functions or template strings.
 *
 * Order (reskin spec r4 7.2 and 8.3; plan 11 2.1, the resolution table):
 *   appearance: the stored choice, if this product offers it and it is
 *               eligible at the current settings level; "Language theme"
 *               gives the palette of the course language, where it has one;
 *               then the course language's default; then the product default.
 *               The course language is the device's record; before that
 *               record is written (a first visit), it is the course the
 *               product opens with, so the first paint and the app agree.
 *   mode:       the stored choice; the device, where the product follows it;
 *               the product's default mode.
 *   fonts:      the stored face per kind of text, where it is eligible; else
 *               the stored "Reading font" preset; else the look family's
 *               default pair.
 *   scenery:    on, unless the learner turned it off.
 * A stored value that is absent, unreadable or unknown counts as "not set".
 * Nothing is rewritten.
 *
 * Eligibility (plan 11 2.1): a language's colours by name, and a face chosen
 * per kind of text, apply only while the advanced mode is on. With it off the
 * stored values are read as "not set" and stay stored. A product with one
 * settings level (no advanced mode) has nothing to turn off: a face stored per
 * kind of text applies there, as it did before the levels existed.
 *
 * The safe page (plan 11 2.8): on the reset page the stored mode, appearance,
 * fonts and advanced mode are not read at all, so that page is always drawn
 * in the product's defaults.
 */

import type { AppearanceId, FontKind, LookFamily, Mode } from "./ids";

/** How a product offers the advanced mode: not at all, behind a switch, or always on. */
export type AdvancedLevel = "none" | "switch" | "always";

/** A product's rules, as plain data (it is serialised into the boot script). */
export interface AppearancePolicy {
  /** Appearance id -> look family, for every appearance this build offers. */
  readonly offered: Readonly<Partial<Record<AppearanceId, LookFamily>>>;
  readonly defaultAppearance: AppearanceId;
  /**
   * The course a fresh install opens with (the product's default language).
   * It stands in for the course language while the device has no record of
   * one, so the script before first paint resolves what the app resolves
   * once it has written the record.
   */
  readonly defaultCourseLanguage: string;
  readonly followDevice: boolean;
  readonly defaultMode: Mode;
  /** Course language code -> its default appearance, with nothing chosen. Entries must be offered. */
  readonly byCourseLanguage: Readonly<Record<string, AppearanceId>>;
  /**
   * Course language code -> the palette that the choice "Language theme"
   * shows. Empty where the product does not offer that choice.
   */
  readonly languageTheme: Readonly<Record<string, AppearanceId>>;
  /** Appearances that are eligible only while the advanced mode is on (a language's colours by name). */
  readonly advancedOnly: Readonly<Partial<Record<AppearanceId, true>>>;
  readonly advanced: AdvancedLevel;
  /** Look family -> default font pair. */
  readonly fonts: Readonly<Record<LookFamily, { readonly target: FontKind; readonly meaning: FontKind }>>;
  /** "Reading font" preset -> the pair it sets. */
  readonly presets: Readonly<Record<string, { readonly target: FontKind; readonly meaning: FontKind }>>;
}

export interface AppearanceInputs {
  /** Raw value of the mode key, or null. */
  readonly storedMode: string | null;
  /** Raw value of the appearance key (JSON), or null. */
  readonly storedAppearance: string | null;
  /** Raw value of the font key (JSON), or null. */
  readonly storedFonts: string | null;
  /** Raw value of the scenery key ("off"), or null. */
  readonly storedScenery?: string | null;
  /** Raw value of the advanced-mode key ("on"), or null. */
  readonly storedAdvanced?: string | null;
  /** The course language code recorded on this device, or null: then the product's default course counts. */
  readonly courseLanguage: string | null;
  /** true or false when the device states a preference; null when it gives none. */
  readonly deviceDark: boolean | null;
  /** true on the reset page: stored mode, appearance, fonts and advanced mode are not read. */
  readonly safePage?: boolean;
}

export interface AppearanceResolution {
  readonly appearance: AppearanceId;
  readonly lookFamily: LookFamily;
  readonly mode: Mode;
  readonly fonts: { readonly target: FontKind; readonly meaning: FontKind };
  /** false when the learner turned scenery off. */
  readonly scenery: boolean;
  /** true while the advanced choices apply. */
  readonly advanced: boolean;
  readonly sources: {
    readonly appearance: "explicit" | "language" | "course" | "default";
    readonly mode: "explicit" | "device" | "default";
    readonly fonts: "explicit" | "preset" | "default";
  };
}

/* eslint-disable no-var, prefer-const */
export function resolveAppearance(policy: AppearancePolicy, inputs: AppearanceInputs): AppearanceResolution {
  var offered = policy.offered as Record<string, LookFamily | undefined>;
  var has = function (map: object, key: string) {
    return Object.prototype.hasOwnProperty.call(map, key);
  };
  var parse = function (raw: string | null): Record<string, unknown> | null {
    if (!raw) return null;
    try {
      var value = JSON.parse(raw);
      return value && typeof value === "object" && value.v === 1 ? value : null;
    } catch (e) {
      return null;
    }
  };
  var safe = inputs.safePage === true;
  var advanced =
    !safe && (policy.advanced === "always" || (policy.advanced === "switch" && inputs.storedAdvanced === "on"));

  var appearance: string = policy.defaultAppearance;
  var appearanceSource: "explicit" | "language" | "course" | "default" = "default";
  var chosen = safe ? null : parse(inputs.storedAppearance);
  var chosenId = chosen && typeof chosen.id === "string" ? chosen.id : null;
  // No record yet: the course the product opens with. A recorded course
  // without a palette still falls to the product default below.
  var course = inputs.courseLanguage || policy.defaultCourseLanguage || null;
  var themed = course && has(policy.languageTheme, course) ? policy.languageTheme[course] : null;
  if (chosenId === "language" && themed && has(offered, themed)) {
    appearance = themed;
    appearanceSource = "language";
  } else if (
    chosenId &&
    chosenId !== "language" &&
    has(offered, chosenId) &&
    (advanced || !has(policy.advancedOnly, chosenId))
  ) {
    appearance = chosenId;
    appearanceSource = "explicit";
  } else if (course && has(policy.byCourseLanguage, course) && has(offered, policy.byCourseLanguage[course])) {
    appearance = policy.byCourseLanguage[course];
    appearanceSource = "course";
  }
  var lookFamily: LookFamily = offered[appearance] || "storybook";

  var mode: Mode = policy.defaultMode;
  var modeSource: "explicit" | "device" | "default" = "default";
  if (!safe && (inputs.storedMode === "light" || inputs.storedMode === "dark")) {
    mode = inputs.storedMode;
    modeSource = "explicit";
  } else if (policy.followDevice && (inputs.deviceDark === true || inputs.deviceDark === false)) {
    mode = inputs.deviceDark ? "dark" : "light";
    modeSource = "device";
  }

  // A product with one settings level has no mode to turn off: what is stored applies.
  var faces = advanced || (!safe && policy.advanced === "none");
  var isKind = function (value: unknown): value is FontKind {
    return value === "serif" || value === "sans" || value === "mono";
  };
  var defaults = policy.fonts[lookFamily];
  var storedFonts = safe ? null : parse(inputs.storedFonts);
  var target: FontKind = defaults.target;
  var meaning: FontKind = defaults.meaning;
  var fontsSource: "explicit" | "preset" | "default" = "default";
  var preset = storedFonts && typeof storedFonts.preset === "string" ? storedFonts.preset : null;
  if (preset && has(policy.presets, preset)) {
    target = policy.presets[preset].target;
    meaning = policy.presets[preset].meaning;
    fontsSource = "preset";
  }
  if (faces && storedFonts && isKind(storedFonts.target)) {
    target = storedFonts.target;
    fontsSource = "explicit";
  }
  if (faces && storedFonts && isKind(storedFonts.meaning)) {
    meaning = storedFonts.meaning;
    fontsSource = "explicit";
  }

  return {
    appearance: appearance as AppearanceId,
    lookFamily: lookFamily,
    mode: mode,
    fonts: { target: target, meaning: meaning },
    scenery: inputs.storedScenery !== "off",
    advanced: advanced,
    sources: { appearance: appearanceSource, mode: modeSource, fonts: fontsSource },
  };
}
/* eslint-enable no-var, prefer-const */

/** The mode rule alone (reskin spec r4 7.2), for callers that hold no appearance. */
export function resolveMode(
  stored: string | null,
  deviceDark: boolean | null,
  policy: Pick<AppearancePolicy, "followDevice" | "defaultMode">
): { mode: Mode; source: "explicit" | "device" | "default" } {
  if (stored === "light" || stored === "dark") return { mode: stored, source: "explicit" };
  if (policy.followDevice && deviceDark !== null) return { mode: deviceDark ? "dark" : "light", source: "device" };
  return { mode: policy.defaultMode, source: "default" };
}
