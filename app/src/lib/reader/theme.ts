/**
 * Reader design tokens, from the forest-palette redesign.
 *
 * Kept as named tokens rather than inline hex so the two palettes stay in
 * step: every colour here has a night counterpart, and a value hard-coded in a
 * component is the one that will be forgotten when dark mode is checked.
 *
 * THE HIGHLIGHT LADDER IS NOT DECORATION. It encodes how well a learner knows
 * a word, and two of its rungs carry meaning that a purely visual choice would
 * destroy:
 *
 *   KNOWN is plain prose with no fill. That is the fluency reward -- a page
 *   you can read looks like a page, not like a highlighter accident.
 *
 *   NOT IN COURSE is a dotted underline, never a fill. These words cannot be
 *   marked known, so a colour that invites marking sets up an action that does
 *   not exist. Leaving them unstyled is worse still: they then render exactly
 *   like KNOWN, which is backwards for the words needing the most help.
 *
 * Reading text is a serif and everything else is not. The serif marks "this is
 * the book" against "this is the app".
 */

export const READER_FONT_TEXT = "'Source Serif 4', Georgia, serif";
export const READER_FONT_UI = "'Nunito', system-ui, sans-serif";

export interface ReaderPalette {
  /** Page behind the cards. */
  canvas: string;
  /** Card and panel surfaces. */
  surface: string;
  /** Header strip, slightly off the surface. */
  surfaceRaised: string;
  text: string;
  textMuted: string;
  textFaint: string;
  /** Primary action; the deeper tone is its dropped shadow. */
  accent: string;
  accentShadow: string;
  accentSoft: string;
  /** Progress and the "known" state. */
  known: string;
  border: string;
  borderStrong: string;
  /** Chunky offset shadow that gives the cards their weight. */
  shadow: string;
}

export const LIGHT: ReaderPalette = {
  canvas: "#F1F0E4",
  surface: "#FBFAF0",
  surfaceRaised: "#F8F7EC",
  text: "#26332E",
  textMuted: "#7E8B80",
  textFaint: "#93A096",
  accent: "#2E7D6E",
  accentShadow: "#1F5A4E",
  accentSoft: "rgba(46,125,110,.1)",
  known: "#5B8C4E",
  border: "rgba(38,51,46,.1)",
  borderStrong: "rgba(38,51,46,.14)",
  shadow: "rgba(38,51,46,.06)",
};

export const NIGHT: ReaderPalette = {
  canvas: "#131B17",
  surface: "#1D2822",
  surfaceRaised: "#17201B",
  text: "#E8EFE8",
  textMuted: "#A7B4AA",
  textFaint: "#75837A",
  accent: "#35937F",
  accentShadow: "#1F5A4E",
  accentSoft: "rgba(69,163,140,.14)",
  known: "#8FBF6A",
  border: "rgba(232,239,232,.14)",
  borderStrong: "rgba(232,239,232,.2)",
  shadow: "rgba(0,0,0,.35)",
};

/**
 * Knowledge levels, in the order a learner climbs them.
 *
 * `fill` is what a word wears in running text; `swatch` is the denser version
 * used in the legend, where a nine-pixel square needs more saturation to read
 * as the same colour.
 */
export interface LevelStyle {
  label: string;
  fill: string | null;
  swatch: string;
  /** Text colour for the level chip in the word panel. */
  chip: string;
}

export const LEVELS: Record<0 | 1 | 2 | 3 | 4, LevelStyle> = {
  // Level 0 is a word we can analyse but have no headword for.
  0: { label: "Not in course", fill: null, swatch: "transparent", chip: "#7E8B80" },
  1: {
    label: "New",
    fill: "rgba(99,158,180,.28)",
    swatch: "rgba(99,158,180,.55)",
    chip: "#3D6B7D",
  },
  2: {
    label: "Seen",
    fill: "rgba(224,150,74,.22)",
    swatch: "rgba(224,150,74,.35)",
    chip: "#8A6238",
  },
  3: {
    label: "Learning",
    fill: "rgba(224,150,74,.42)",
    swatch: "rgba(224,150,74,.6)",
    chip: "#7A4E22",
  },
  4: {
    // No fill: known words are plain prose. See the ladder note above.
    label: "Known",
    fill: null,
    swatch: "rgba(91,140,78,.16)",
    chip: "#5B8C4E",
  },
};

/** The fourth rung, shown between Learning and Known in the panel. */
export const ALMOST: LevelStyle = {
  label: "Almost",
  fill: "rgba(196,113,48,.45)",
  swatch: "rgba(196,113,48,.65)",
  chip: "#6E421C",
};
