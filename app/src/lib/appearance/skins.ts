/**
 * Language skins: one record per course language, naming its palette and its
 * scene sets (plan 11: PL1, PL4, PL5).
 *
 * A scene set is five drawings of one place in one manner: a wide scene,
 * three small motifs and a session-end picture. The pixel manner is drawn
 * for every language here; the Storybook manner language by language (the
 * STORYBOOK_DRAWN list below); a language without one shows no drawing. A language has one scene set per manner.
 *
 * The drawings are files (app/src/art/<manner>/<language>/); a set id is that
 * folder's path under app/src/art.
 */
import { LANGUAGE_APPEARANCES, type AppearanceId, type LookFamily } from "./ids";

/** How a scene is drawn. Retro shows the pixel manner; Storybook its own. */
export type SceneManner = "pixel" | "storybook";

export const mannerOf = (family: LookFamily): SceneManner => (family === "retro" ? "pixel" : "storybook");

export interface LanguageSkin {
  readonly language: string;
  /** The language's own palette (a Retro appearance). */
  readonly palette: AppearanceId;
  /** Scene set id per manner; null where that manner is not drawn yet. */
  readonly scenes: Readonly<Record<SceneManner, string | null>>;
}

const STORYBOOK_DRAWN: readonly string[] = ["fi", "sv", "ru", "de", "es", "fr", "it", "uk"];

export const LANGUAGE_SKINS: Readonly<Record<string, LanguageSkin>> = Object.fromEntries(
  Object.entries(LANGUAGE_APPEARANCES).map(([language, palette]) => [
    language,
    {
      language,
      palette,
      scenes: {
        pixel: `pixel/${language}`,
        storybook: STORYBOOK_DRAWN.includes(language) ? `storybook/${language}` : null,
      },
    },
  ])
);

/** The scene set a course language shows in a look family, or null: no drawing, no frame. */
export function sceneSetFor(language: string | null, family: LookFamily): string | null {
  if (!language || !Object.prototype.hasOwnProperty.call(LANGUAGE_SKINS, language)) return null;
  return LANGUAGE_SKINS[language].scenes[mannerOf(family)];
}
