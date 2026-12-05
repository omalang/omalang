"use client";

import { useShownFontPreset, useShownFonts } from "@/hooks/useAppearance";
import { APPEARANCE_COPY } from "@/lib/appearance/copy";
import { FONT_KINDS, FONT_PRESETS, PRESET_FONTS, type FontKind, type FontPair, type FontPreset } from "@/lib/appearance/ids";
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
export function ReadingFontPicker({ sample, sampleLang }: { sample: string; sampleLang?: string }) {
  const shown = useShownFontPreset();
  const choices: Choice<FontPreset>[] = FONT_PRESETS.map((preset) => ({
    value: preset,
    label: APPEARANCE_COPY.readingFont.presets[preset],
    sample: (
      <span aria-hidden="true" lang={sampleLang} className={`${styles.letter} ${styles[PRESET_FONTS[preset].target]}`}>
        {sample}
      </span>
    ),
  }));

  return (
    <ChoiceGroup
      label={APPEARANCE_COPY.readingFont.label}
      choices={choices}
      value={shown === "none" ? null : shown}
      onChange={storeFontPreset}
      className={styles.grid}
      optionClassName={`${styles.pick} ${styles.font}`}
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
  const choices: Choice<FontKind>[] = FONT_KINDS.map((kind) => ({
    value: kind,
    label: NAMES[kind],
    sample: (
      <span aria-hidden="true" lang={sampleLang} className={`${styles.letter} ${styles[kind]}`}>
        {sample}
      </span>
    ),
  }));

  return (
    <ChoiceGroup
      label={label}
      choices={choices}
      value={fonts ? fonts[role] : null}
      onChange={(face) => storeFont(role, face)}
      className={styles.grid}
      optionClassName={`${styles.pick} ${styles.font}`}
    />
  );
}
