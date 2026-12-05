/**
 * Appearances, look families, modes and font choices: the fixed lists.
 *
 * An appearance is a colour set (the --t-* roles, in light and dark). It names
 * its look family, which sets shape, type and motion. Ids are lowercase ASCII,
 * stable and never reused (reskin spec r4 1.1).
 */

/** The general appearances first, then the language palettes; the order Settings lists them in. */
export const APPEARANCE_IDS = [
  "storybook", "gruvbox", "everforest", "tokyo", "nord",
  "lang-fi", "lang-sv", "lang-ru", "lang-de", "lang-es", "lang-fr", "lang-it", "lang-uk",
] as const;
export type AppearanceId = (typeof APPEARANCE_IDS)[number];

export type LookFamily = "storybook" | "retro";
export type Mode = "light" | "dark";
/** A general appearance suits any course; a language palette is drawn for one course language. */
export type AppearanceKind = "general" | "language";

export interface AppearanceInfo {
  readonly id: AppearanceId;
  /** The name a learner sees in Settings. */
  readonly name: string;
  readonly family: LookFamily;
  readonly kind: AppearanceKind;
  /** The page ground per mode: the browser-bar colour, and the picker swatch. */
  readonly bg: Readonly<Record<Mode, string>>;
  /**
   * Four swatch colours for the picker: action, current, hint, wrong. Retro:
   * the dark form's accent, warning, hint and wrong. Storybook: its fills.
   */
  readonly swatch: readonly [string, string, string, string];
}

/**
 * Names, families, grounds and swatches are the design's token record
 * (app/appearance/record/token-contract.json); tokens.test.ts holds this
 * table equal to it.
 */
export const APPEARANCES: Readonly<Record<AppearanceId, AppearanceInfo>> = {
  storybook: {
    id: "storybook",
    name: "Storybook",
    family: "storybook",
    kind: "general",
    bg: { light: "#f3f6ec", dark: "#0e1a14" },
    swatch: ["#0f7f47", "#ffb627", "#1b78c2", "#c4502b"],
  },
  gruvbox: {
    id: "gruvbox",
    name: "Gruvbox",
    family: "retro",
    kind: "general",
    bg: { light: "#fbf1c7", dark: "#282828" },
    swatch: ["#bec138", "#fabd2f", "#aec5bb", "#fdaaa0"],
  },
  everforest: {
    id: "everforest",
    name: "Everforest",
    family: "retro",
    kind: "general",
    bg: { light: "#fdf6e3", dark: "#2d353b" },
    swatch: ["#a7c080", "#dfc48d", "#a5cfc9", "#f1b7b7"],
  },
  tokyo: {
    id: "tokyo",
    name: "Tokyo Night",
    family: "retro",
    kind: "general",
    bg: { light: "#e1e2e7", dark: "#1a1b26" },
    swatch: ["#9ece6a", "#e0af68", "#81a7f7", "#f88197"],
  },
  nord: {
    id: "nord",
    name: "Nord",
    family: "retro",
    kind: "general",
    bg: { light: "#eceff4", dark: "#2e3440" },
    swatch: ["#acc497", "#ebcb8b", "#b3d6e0", "#e9c7ca"],
  },
  "lang-fi": {
    id: "lang-fi",
    name: "Finnish colours",
    family: "retro",
    kind: "language",
    bg: { light: "#f1f4e8", dark: "#1e2b27" },
    swatch: ["#8fc98a", "#f2c14e", "#7fc4ec", "#eda18d"],
  },
  "lang-sv": {
    id: "lang-sv",
    name: "Swedish colours",
    family: "retro",
    kind: "language",
    bg: { light: "#eef1f2", dark: "#232b36" },
    swatch: ["#93c48b", "#ecd06a", "#8ac1e1", "#eba9a0"],
  },
  "lang-ru": {
    id: "lang-ru",
    name: "Russian colours",
    family: "retro",
    kind: "language",
    bg: { light: "#f2f1ec", dark: "#1d2233" },
    swatch: ["#a6cf7e", "#f0c36a", "#8fb5f2", "#f19080"],
  },
  "lang-de": {
    id: "lang-de",
    name: "German colours",
    family: "retro",
    kind: "language",
    bg: { light: "#f4efe2", dark: "#252421" },
    swatch: ["#8fbf86", "#eebf5a", "#7fc3c0", "#ec9985"],
  },
  "lang-es": {
    id: "lang-es",
    name: "Spanish colours",
    family: "retro",
    kind: "language",
    bg: { light: "#f7f1e4", dark: "#2a221d" },
    swatch: ["#b5c46a", "#f2bd4f", "#7fb8e6", "#f2947a"],
  },
  "lang-fr": {
    id: "lang-fr",
    name: "French colours",
    family: "retro",
    kind: "language",
    bg: { light: "#f3f0e8", dark: "#23262e" },
    swatch: ["#9cc98c", "#e8c66e", "#8fb4ea", "#ea9d90"],
  },
  "lang-it": {
    id: "lang-it",
    name: "Italian colours",
    family: "retro",
    kind: "language",
    bg: { light: "#f5f0e3", dark: "#262520" },
    swatch: ["#8fc78f", "#efb659", "#74c2d6", "#f19b80"],
  },
  "lang-uk": {
    id: "lang-uk",
    name: "Ukrainian colours",
    family: "retro",
    kind: "language",
    bg: { light: "#f6f1df", dark: "#1b2530" },
    swatch: ["#a3cf86", "#f2cb5c", "#86c0ee", "#f2988b"],
  },
};

/** Course language code -> its language palette (the id is "lang-" and the code). */
export const LANGUAGE_APPEARANCES: Readonly<Record<string, AppearanceId>> = {
  fi: "lang-fi",
  sv: "lang-sv",
  ru: "lang-ru",
  de: "lang-de",
  es: "lang-es",
  fr: "lang-fr",
  it: "lang-it",
  uk: "lang-uk",
};

export function isAppearanceId(value: unknown): value is AppearanceId {
  return typeof value === "string" && (APPEARANCE_IDS as readonly string[]).includes(value);
}

/** A font choice is a kind of face, not a file: the look family maps it to one. */
export const FONT_KINDS = ["serif", "sans", "mono"] as const;
export type FontKind = (typeof FONT_KINDS)[number];

/** The two kinds of text a learner sets apart: the course language, and meanings. */
export interface FontPair {
  readonly target: FontKind;
  readonly meaning: FontKind;
}

/** Default pair per look family (canvas pages 4 and 5). */
export const DEFAULT_FONTS: Readonly<Record<LookFamily, FontPair>> = {
  storybook: { target: "serif", meaning: "sans" },
  retro: { target: "mono", meaning: "mono" },
};

/**
 * "Reading font": one choice that sets both kinds of text (plan 11 2.4, the
 * basic level). The learner's separate faces are the advanced level's.
 */
export const FONT_PRESETS = ["book", "plain", "mono"] as const;
export type FontPreset = (typeof FONT_PRESETS)[number];

export const PRESET_FONTS: Readonly<Record<FontPreset, FontPair>> = {
  book: { target: "serif", meaning: "sans" },
  plain: { target: "sans", meaning: "sans" },
  mono: { target: "mono", meaning: "mono" },
};

/** The stored appearance choice that follows the course: the palette of the language being learned. */
export const LANGUAGE_THEME = "language";

/** The reset page: always drawn in the product's defaults, whatever is stored (plan 11 2.8). */
export const RESET_APPEARANCE_PATH = "/settings/reset-appearance";

/** Storage. The mode key is the app's existing theme key, unchanged. */
export const MODE_STORAGE_KEY = "language-app-theme";
export const APPEARANCE_STORAGE_KEY = "polku-appearance";
export const FONTS_STORAGE_KEY = "polku-fonts";
/** A device copy of the course language, for the script that runs before paint. */
export const COURSE_RECORD_KEY = "polku-course";
/** "off" when the learner turned scenery off; absent otherwise. */
export const SCENERY_STORAGE_KEY = "polku-scenery";
/** "on" while the learner has the advanced mode on; absent otherwise. */
export const ADVANCED_STORAGE_KEY = "polku-advanced";
