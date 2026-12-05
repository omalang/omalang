/**
 * Every word a learner reads in the appearance settings, in one table.
 *
 * The strings are the design hand-off's (design-fable-v1/mock/screens:
 * settings, settings-advanced, reset). Several are proposals that wait for
 *  ("Language theme", the ". colours" names in the token
 * record, "Book", "Plain", "Mono"), so a name changes here and nowhere else.
 * The names of the appearances themselves come from the token record
 * (lib/appearance/ids.ts).
 */
import type { FontKind, FontPreset } from "./ids";

export const APPEARANCE_COPY = {
  section: "Appearance",

  mode: {
    label: "Mode",
    light: "Light",
    dark: "Dark",
    device: "Follow the device",
  },

  appearance: {
    label: "Appearance",
    languageTheme: "Language theme",
    /** Under the list, where the product offers "Language theme". `{language}` is the course language's name. */
    languageThemeNote: "Language theme: the colours of the language you are learning. Now: {language}.",
    /** Under the list in YKIPolku. */
    storybookNote: "Storybook follows the device’s light or dark setting.",
    useDefault: "Use the default",
    /** One line when the stored appearance is not one this version has (plan 11, row A11). */
    unavailable: "The appearance you chose is not available in this version.",
  },

  scenery: {
    label: "Scenery",
    note: "Drawings of the place your language comes from.",
  },

  readingFont: {
    label: "Reading font",
    presets: { book: "Book", plain: "Plain", mono: "Mono" } satisfies Record<FontPreset, string>,
  },

  reset: {
    link: "Reset appearance",
    title: "Reset appearance",
    intro:
      "This page always uses the default colours and the bundled font, whatever is stored. Use it when the app is hard to read.",
    resetsTitle: "This resets",
    resets: [
      "Light or dark mode",
      "The appearance you picked",
      "Fonts",
      "Advanced choices",
    ],
    /** The last line, where the product's advanced mode has a switch (Omalang). */
    switchesWithAdvanced: "Scenery goes back on; advanced mode goes off",
    /** The last line elsewhere: Lab always shows the advanced mode, YKIPolku has none. */
    switches: "Scenery goes back on",
    staysTitle: "This stays",
    stays: ["Your course and all progress", "Your account"],
    action: "Reset appearance",
    cancel: "Cancel",
    done: "Appearance reset.",
    back: "Settings",
  },

  advanced: {
    label: "Advanced mode",
    rowNote: "More choices for colours and fonts",
    title: "Advanced mode",
    back: "Settings",
    note: "Turn this off and these choices stop applying. They are kept, and come back when you turn it on again.",
    /** Shown in place of the choices while the mode is off. */
    offNote: "Advanced mode is off. Your advanced choices are kept and do not apply.",
    coloursTitle: "Colours of a language",
    coloursNote: "Colours only. The scenery stays with your course.",
    fontsTitle: "Fonts",
    targetFont: "Target-language text",
    meaningFont: "Meanings",
    faces: { serif: "Serif", sans: "Sans", mono: "Mono" } satisfies Record<FontKind, string>,
  },
} as const;
