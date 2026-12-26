"use client";
import { useShownAppearance, useShownMode } from "@/hooks/useAppearance";
import { APPEARANCE_COPY as COPY } from "@/lib/appearance/copy";
import { appearanceCaption, sampleLetters, type PreviewSample } from "@/lib/appearance/previewSample";
import type { LanguageCode } from "@/lib/content";
import { Scene } from "../scene/Scene";
import styles from "./AppearanceControls.module.css";

/** The whole look at once, as the learner sees it: the scene, a card and an action. It follows every pick live. Decoration apart from its text; nothing in it is focusable. */
export function AppearancePreview({ lang, sample }: { lang: LanguageCode; sample: PreviewSample | null }) {
  const id = useShownAppearance();
  const mode = useShownMode();
  return (
    <div role="group" aria-label={COPY.preview.label} className={styles.preview} data-appearance-preview="">
      <Scene place="preview" course={lang} />
      <div className={styles.previewCard}>
        {id && mode && <p className={styles.previewCaption} data-preview-caption="">{appearanceCaption(id, mode)}</p>}
        <p className={styles.previewMeaning} data-preview-meaning="">{sample?.meaning ?? ""}</p>
        <p className={`target-text ${styles.previewWord}`} lang={lang} data-preview-word="">{sample?.word ?? sampleLetters(lang)}</p>
        {sample?.example && <p className={`target-text ${styles.previewExample}`} lang={lang} data-preview-example="">{sample.example}</p>}
        <span aria-hidden="true" className={`${styles.action} ${styles.previewAction}`} data-preview-action="">{COPY.preview.action}</span>
      </div>
    </div>
  );
}
