"use client";

import Link from "next/link";
import {
  useAdvancedSwitch,
  useAppearanceChoice,
  useAppearanceUnavailable,
  useSceneryOn,
  useStoredFontPreset,
} from "@/hooks/useAppearance";
import { usePreviewSample } from "@/hooks/usePreviewSample";
import { storeFollowSystemTheme, useFollowSystemTheme } from "@/hooks/useDesktopTheme";
import { APPEARANCE_COPY as COPY } from "@/lib/appearance/copy";
import { sampleLetters } from "@/lib/appearance/previewSample";
import { RESET_APPEARANCE_PATH } from "@/lib/appearance/ids";
import { APPEARANCE_POLICY, offersLanguageTheme } from "@/lib/appearance/policy";
import { clearFontPreset, clearStoredAppearance, storeAdvancedMode, storeScenery } from "@/lib/appearance/runtime";
import { LANGUAGE_NAMES, type LanguageCode } from "@/lib/content";
import { RowChevron } from "../LakelandSettingsIcons";
import lk from "../LakelandSettings.module.css";
import styles from "./AppearanceControls.module.css";
import { AppearancePreview } from "./AppearancePreview";
import { AppearancePicker } from "./AppearancePicker";
import { ReadingFontPicker } from "./FontPicker";
import { ModeControl } from "./ModeControl";
import { Switch } from "./Switch";

/** The address of the advanced mode's page. */
export const ADVANCED_APPEARANCE_PATH = "/settings/advanced";

export { sampleLetters } from "@/lib/appearance/previewSample";

/**
 * The Appearance rows of Settings: mode,
 * appearance, scenery, reading font, the advanced mode (where the product has
 * one) and the way to the reset page. The product's policy decides which
 * choices exist; every word is in lib/appearance/copy.ts.
 */
export function AppearanceSettings({ lang }: { lang: LanguageCode }) {
  const storedPreset = useStoredFontPreset();
  const sample = usePreviewSample(lang);
  const followSystemTheme = useFollowSystemTheme();
  const choice = useAppearanceChoice();
  const unavailable = useAppearanceUnavailable();
  const scenery = useSceneryOn();
  const advancedOn = useAdvancedSwitch();
  const languageTheme = offersLanguageTheme();
  const advanced = APPEARANCE_POLICY.advanced;

  return (
    <div className={lk.group}>
      <div className={lk.setting}><AppearancePreview lang={lang} sample={sample} /></div>
      {followSystemTheme !== null && (
        <div className={lk.setting}>
          <div className={lk.settingRow}>
            <span className={lk.label}>{COPY.appearance.followSystemTheme}</span>
            <Switch
              checked={followSystemTheme}
              onChange={storeFollowSystemTheme}
              label={COPY.appearance.followSystemTheme}
            />
          </div>
        </div>
      )}

      <div className={`${lk.setting} ${lk.stacked}`}>
        <span className={lk.label}>{COPY.mode.label}</span>
        <ModeControl />
      </div>

      <div className={`${lk.setting} ${lk.stacked}`}>
        <span className={lk.label}>{COPY.appearance.label}</span>
        <AppearancePicker />
        {languageTheme ? (
          <p className={lk.note}>{COPY.appearance.languageThemeNote.replace("{language}", LANGUAGE_NAMES[lang])}</p>
        ) : (
          APPEARANCE_POLICY.followDevice && <p className={lk.note}>{COPY.appearance.storybookNote}</p>
        )}
        {unavailable && (
          <p className={lk.note} role="status">
            {COPY.appearance.unavailable}
          </p>
        )}
        {languageTheme && (
          <button
            type="button"
            className={`${lk.secondary} ${styles.quiet}`}
            disabled={!unavailable && (choice === null || choice === "default")}
            onClick={clearStoredAppearance}
          >
            {COPY.appearance.useDefault}
          </button>
        )}
      </div>

      <div className={lk.setting}>
        <div className={lk.settingRow}>
          <span className={lk.label}>{COPY.scenery.label}</span>
          <Switch checked={scenery !== false} onChange={storeScenery} label={COPY.scenery.label} />
        </div>
        <p className={lk.note}>{COPY.scenery.note}</p>
      </div>

      <div className={`${lk.setting} ${lk.stacked}`}>
        <span className={lk.label}>{COPY.readingFont.label}</span>
        <ReadingFontPicker sample={sampleLetters(lang)} sampleLang={lang} card={sample} />
        <button type="button" className={`${lk.secondary} ${styles.quiet}`} data-font-reset="" disabled={storedPreset === null} onClick={clearFontPreset}>
          {COPY.readingFont.useTheme}
        </button>
        <p className={lk.note}>{COPY.readingFont.useThemeNote}</p>
      </div>

      {advanced !== "none" && (
        <div className={lk.setting}>
          <div className={lk.settingRow}>
            <Link href={ADVANCED_APPEARANCE_PATH} className={`${lk.label} ${styles.rowLink}`}>
              {COPY.advanced.label}
            </Link>
            {advanced === "switch" && (
              <Switch checked={advancedOn === true} onChange={storeAdvancedMode} label={COPY.advanced.label} />
            )}
          </div>
          <p className={lk.note}>{COPY.advanced.rowNote}</p>
        </div>
      )}

      <Link href={RESET_APPEARANCE_PATH} className={`${lk.setting} ${lk.link}`}>
        <span className={lk.label}>{COPY.reset.link}</span>
        <span />
        <RowChevron className={lk.chevron} />
      </Link>
    </div>
  );
}
