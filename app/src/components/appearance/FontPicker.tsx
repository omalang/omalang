"use client";

import { useShownFontPreset, useShownFonts, useShownLookFamily } from "@/hooks/useAppearance";
import { APPEARANCE_COPY } from "@/lib/appearance/copy";
import { COURSE_FONT_SUBSTITUTIONS, offeredCourseFonts } from "@/lib/appearance/fontCoverage";
import { FONT_KINDS, FONT_PRESETS, PRESET_FONTS, type FontKind, type FontPair, type FontPreset } from "@/lib/appearance/ids";
import type { PreviewSample } from "@/lib/appearance/previewSample";
import { storeFont, storeFontPreset } from "@/lib/appearance/runtime";
import styles from "./AppearanceControls.module.css";
import { ChoiceGroup, type Choice } from "./ChoiceGroup";

const NAMES: Readonly<Record<FontKind, string>> = APPEARANCE_COPY.advanced.faces;

/**
 * "Reading font": one choice that sets both kinds of text. Each option shows
 * two letters of the course language in the face it gives that text. The
 * checked option is the pair that shows now; none is checked while the faces
 * were picked one by one (the advanced mode).
 */
export function ReadingFontPicker({ sample, sampleLang, card }: { sample: string; sampleLang?: string; card?: PreviewSample | null }) {
  const shown = useShownFontPreset();
  const look = useShownLookFamily() ?? "storybook";
  const substitutes = sampleLang ? COURSE_FONT_SUBSTITUTIONS[sampleLang]?.[look] : undefined;
  const choices: Choice<FontPreset>[] = FONT_PRESETS.map((preset) => {
    const pair = PRESET_FONTS[preset];
    const targetFace = substitutes?.[pair.target] ?? pair.target;
    return {
      value: preset,
      label: APPEARANCE_COPY.readingFont.presets[preset],
      sample: (
        <span aria-hidden="true" lang={sampleLang} data-font-preview className={`${styles.letter} ${styles[targetFace]}`}>
          {sample}
        </span>
      ),
      after: card && (
        <span aria-hidden="true" className={styles.fontLines} data-font-sample="">
          <span lang={card.lang} className={`${styles.fontWord} ${styles[targetFace]}`} data-font-sample-word="">{card.word}</span>
          <span className={`${styles.fontMeaning} ${styles[pair.meaning]}`} data-font-sample-meaning="">{card.meaning}</span>
          {card.example && <span lang={card.lang} className={`${styles.fontExample} ${styles[targetFace]}`} data-font-sample-example="">{card.example}</span>}
        </span>
      ),
    };
  });

  return (
    <ChoiceGroup
      label={APPEARANCE_COPY.readingFont.label}
      choices={choices}
      value={shown === "none" ? null : shown}
      onChange={storeFontPreset}
      className={card ? styles.fontList : styles.grid}
      optionClassName={card ? `${styles.pick} ${styles.font} ${styles.fontRow}` : `${styles.pick} ${styles.font}`}
    />
  );
}

/**
 * One of the two font choices of the advanced mode: the face for text in the course language
 * ("target") or for meanings ("meaning"). They are chosen separately and kept
 * across every theme and mode. Each option shows two letters in its face.
 */
export function FontPicker({
  role,
  label,
  sample,
  sampleLang,
}: {
  role: keyof FontPair;
  /** The group's name: "Finnish text", "English text". */
  label: string;
  /** Two letters to show in each face: "Ää", "Aa", "Яя". */
  sample: string;
  sampleLang?: string;
}) {
  const fonts = useShownFonts();
  const look = useShownLookFamily();
  const substitutes = role === "target" && sampleLang && look ? COURSE_FONT_SUBSTITUTIONS[sampleLang]?.[look] : undefined;
  const requested = fonts?.[role];
  const kinds = role === "target" ? offeredCourseFonts(sampleLang) : FONT_KINDS;
  const choices: Choice<FontKind>[] = kinds.map((kind) => ({
    value: kind,
    label: NAMES[kind],
    sample: (
      <span aria-hidden="true" lang={sampleLang} data-font-preview className={`${styles.letter} ${styles[kind]}`}>
        {sample}
      </span>
    ),
  }));

  return (
    <ChoiceGroup
      label={label}
      choices={choices}
      value={requested ? substitutes?.[requested] ?? requested : null}
      onChange={(face) => storeFont(role, face)}
      className={styles.grid}
      optionClassName={`${styles.pick} ${styles.font}`}
    />
  );
}
