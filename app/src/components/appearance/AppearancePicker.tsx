"use client";

import { useAppearancePick, useCourseLanguage, useShownLookFamily, useShownMode } from "@/hooks/useAppearance";
import { APPEARANCE_COPY } from "@/lib/appearance/copy";
import { APPEARANCES, LANGUAGE_THEME, type AppearanceId } from "@/lib/appearance/ids";
import { APPEARANCE_POLICY, namedColours, offeredAppearances, offersLanguageTheme } from "@/lib/appearance/policy";
import { sceneSetFor } from "@/lib/appearance/skins";
import { storeAppearance, type AppearanceChoice } from "@/lib/appearance/runtime";
import { SceneSample } from "@/components/scene/Scene";
import styles from "./AppearanceControls.module.css";
import { ChoiceGroup, type Choice } from "./ChoiceGroup";

/** An appearance's sample: its ground, with four of its colours as bars. */
function Swatch({ id, mode }: { id: AppearanceId; mode: "light" | "dark" }) {
  const info = APPEARANCES[id];
  return (
    <span aria-hidden="true" className={styles.swatch} style={{ background: info.bg[mode] }}>
      {info.swatch.map((colour, index) => (
        <span key={index} style={{ background: colour }} />
      ))}
    </span>
  );
}

/**
 * The sample of "Language theme": the first motif of the course language,
 * or, where the language has no drawing in this manner, its colours.
 */
function LanguageThemeSample({ mode }: { mode: "light" | "dark" }) {
  const course = useCourseLanguage();
  const family = useShownLookFamily();
  const palette = (course && APPEARANCE_POLICY.languageTheme[course]) || null;
  if (family && palette && !sceneSetFor(course, family)) return <Swatch id={palette} mode={mode} />;
  return <SceneSample className={styles.motif} />;
}

function card(id: AppearanceId, mode: "light" | "dark"): Choice<AppearanceChoice> {
  return { value: id, label: APPEARANCES[id].name, sample: <Swatch id={id} mode={mode} /> };
}

/**
 * The appearance picker: "Language theme" first where the product offers it
 * (its sample is the course language's first motif), then one card per
 * general appearance, each with a sample of its ground and four of its
 * colours. Choosing one applies at once, on <html> only: nothing remounts and
 * no route refreshes. The checked card is what shows now, whether the learner
 * chose it or it is the default.
 */
export function AppearancePicker() {
  const pick = useAppearancePick();
  const mode = useShownMode() ?? "light";
  const choices: Choice<AppearanceChoice>[] = offeredAppearances().map((id) => card(id, mode));
  if (offersLanguageTheme()) {
    choices.unshift({
      value: LANGUAGE_THEME,
      label: APPEARANCE_COPY.appearance.languageTheme,
      sample: <LanguageThemeSample mode={mode} />,
    });
  }

  return (
    <ChoiceGroup
      label={APPEARANCE_COPY.appearance.label}
      choices={choices}
      value={pick}
      onChange={storeAppearance}
      className={styles.grid}
      optionClassName={styles.pick}
    />
  );
}

/**
 * The advanced mode's list: the colours of a language, by name. Colours only:
 * the scenery stays with the course.
 */
export function LanguageColoursPicker() {
  const pick = useAppearancePick();
  const mode = useShownMode() ?? "light";
  const choices = namedColours().map((id) => card(id, mode));

  return (
    <ChoiceGroup
      label={APPEARANCE_COPY.advanced.coloursTitle}
      choices={choices}
      value={pick}
      onChange={storeAppearance}
      className={styles.grid}
      optionClassName={styles.pick}
    />
  );
}
