"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AppearanceUnavailableNote } from "@/components/appearance/AppearanceNotes";
import { LanguageColoursPicker } from "@/components/appearance/AppearancePicker";
import { sampleLetters } from "@/components/appearance/AppearanceSettings";
import { FontPicker } from "@/components/appearance/FontPicker";
import { Switch } from "@/components/appearance/Switch";
import { BackChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";
import { useAdvancedApplies, useAdvancedSwitch } from "@/hooks/useAppearance";
import { APPEARANCE_COPY as COPY } from "@/lib/appearance/copy";
import { APPEARANCE_POLICY } from "@/lib/appearance/policy";
import { storeAdvancedMode } from "@/lib/appearance/runtime";
import { getStoredLanguage, type LanguageCode } from "@/lib/content";

/**
 * The advanced mode: the colours of a language by name, and a
 * face for each kind of text. Behind a switch in Omalang, always on in Lab.
 * Turning the switch off stops these choices from applying and keeps them.
 */
export default function AdvancedAppearanceClient() {
  const switchOn = useAdvancedSwitch();
  const applies = useAdvancedApplies();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  useEffect(() => setLang(getStoredLanguage()), []);
  const hasSwitch = APPEARANCE_POLICY.advanced === "switch";

  return (
    <main className={`${lk.page} ${lk.surface}`} data-lk-screen="settings">
      <div className={lk.column}>
        <Link href="/settings" className={lk.back}>
          <BackChevron />
          {COPY.advanced.back}
        </Link>
        <h1 className={lk.title}>{COPY.advanced.title}</h1>

        {hasSwitch && (
          <section className={lk.section}>
            <div className={lk.group} data-look-list="">
              <div className={lk.setting}>
                <div className={lk.settingRow}>
                  <span className={lk.label}>{COPY.advanced.label}</span>
                  <Switch checked={switchOn === true} onChange={storeAdvancedMode} label={COPY.advanced.label} />
                </div>
                <p className={lk.note}>{COPY.advanced.note}</p>
              </div>
            </div>
          </section>
        )}

        {applies === false && (
          <p className={`${lk.lead} ${lk.leadGap}`} role="status">
            {COPY.advanced.offNote}
          </p>
        )}

        {applies === true && (
          <>
            <section className={lk.section} aria-labelledby="advanced-colours">
              <h2 id="advanced-colours" className={lk.sectionTitle}>
                {COPY.advanced.coloursTitle}
              </h2>
              <div className={lk.group} data-look-list="">
                <div className={`${lk.setting} ${lk.stacked}`}>
                  <LanguageColoursPicker />
                  <p className={lk.note}>{COPY.advanced.coloursNote}</p>
                  <AppearanceUnavailableNote />
                </div>
              </div>
            </section>

            <section className={lk.section} aria-labelledby="advanced-fonts">
              <h2 id="advanced-fonts" className={lk.sectionTitle}>
                {COPY.advanced.fontsTitle}
              </h2>
              <div className={lk.group} data-look-list="">
                <div className={`${lk.setting} ${lk.stacked}`}>
                  <span className={lk.label}>{COPY.advanced.targetFont}</span>
                  <FontPicker
                    role="target"
                    label={COPY.advanced.targetFont}
                    sample={sampleLetters(lang ?? "")}
                    sampleLang={lang ?? undefined}
                  />
                </div>
                <div className={`${lk.setting} ${lk.stacked}`}>
                  <span className={lk.label}>{COPY.advanced.meaningFont}</span>
                  <FontPicker role="meaning" label={COPY.advanced.meaningFont} sample="Aa" sampleLang="en" />
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </main>
  );
}
