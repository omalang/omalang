import { useState } from "react";
import { LANGUAGE_NAMES, PRODUCT_LANGUAGES, type LanguageCode } from "@/lib/content";
import { getProductDefaultLanguage, PRODUCT } from "@/lib/product";
import type { SceneSet } from "./scene/sceneSets";
import { TRAILHEAD_NATIVE, TRAILHEAD_WORDS } from "./trailheadWords";

/*
 * The drawing goes into the page, not into the code: this branch is dropped
 * from the browser's bundle. A new device shows its course's own (square)
 * look, so the pixel drawings are enough.
 */
const DRAWINGS: Partial<Record<LanguageCode, () => { default: SceneSet }>> | null =
  typeof window === "undefined"
    ? {
        de: () => require("./scene/sets/pixel-de.ts"),
        es: () => require("./scene/sets/pixel-es.ts"),
        fi: () => require("./scene/sets/pixel-fi.ts"),
        fr: () => require("./scene/sets/pixel-fr.ts"),
        it: () => require("./scene/sets/pixel-it.ts"),
        ru: () => require("./scene/sets/pixel-ru.ts"),
        sv: () => require("./scene/sets/pixel-sv.ts"),
        uk: () => require("./scene/sets/pixel-uk.ts"),
      }
    : null;

let kept = "";

/** On the server the drawing's text; in the browser, the one the page already carries. */
function drawing(language: LanguageCode): string {
  if (DRAWINGS) return DRAWINGS[language]?.().default.scene ?? "";
  return (kept ||= document.querySelector("[data-boot-welcome] > [data-scene-slot]")?.innerHTML ?? "");
}

/**
 * A still picture of the welcome (LakelandWelcome) in the page itself, so that
 * a new visitor reads it before any code runs. It shows only under the mark of
 * a surely new device (lib/bootWelcome.ts; app/globals.css, "Still welcome").
 *
 * Nothing in it is a control. The same practice block stands between the
 * languages and the actions, with Typing drawn as chosen, and the place of
 * "Sign in" is kept free, so that nothing moves when the real one opens.
 * Screen readers skip it: the real welcome says its title. The boot shell
 * exists only in a build with accounts, where a guest has no study mode to
 * choose: no place is kept for one.
 */
export function BootWelcome() {
  const language = getProductDefaultLanguage(PRODUCT_LANGUAGES);
  const [scene] = useState(() => drawing(language));
  const many = PRODUCT_LANGUAGES.length > 4;
  return (
    <div className="boot-welcome" data-boot-welcome="" aria-hidden="true" data-many={many ? "" : undefined}>
      <div
        className="boot-welcome-scene"
        data-scene-slot="home"
        data-scene-form="scene"
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: scene }}
      />
      <div className="boot-welcome-body">
        <p className="boot-welcome-brand">
          <svg className="lk-art" viewBox="0 0 20 26" aria-hidden="true">
            <path d="M8.8 21.5h2.4V25h-2.4z" style={{ fill: "var(--bark)" }} />
            <path d="M10 1l5.6 8.2h-2.8l4.8 6.6h-3.9l5.3 6.4H1l5.3-6.4H2.4l4.8-6.6H4.4z" style={{ fill: "var(--mark-pine-a)" }} />
            <path d="M10 1l5.6 8.2h-2.8l4.8 6.6h-3.9l5.3 6.4H10z" style={{ fill: "var(--mark-pine-b)" }} />
          </svg>
          {PRODUCT.displayName}
        </p>
        <div className="boot-welcome-copy">
          <p className="boot-welcome-greeting" lang={language}>{TRAILHEAD_NATIVE[language]?.hello ?? TRAILHEAD_WORDS.welcome}</p>
          <p className="boot-welcome-title">{TRAILHEAD_WORDS.title}</p>
        </div>
        <div className="boot-welcome-languages" data-many={many ? "" : undefined}>
          {PRODUCT_LANGUAGES.map((code) => (
            <div key={code} className="boot-welcome-language" data-chosen={code === language ? "" : undefined}>
              <b>{LANGUAGE_NAMES[code]}</b>
              <small lang={code}>{TRAILHEAD_NATIVE[code]?.name ?? code}</small>
            </div>
          ))}
        </div>
        <p className="boot-welcome-practice-title">{TRAILHEAD_WORDS.practice.title}</p>
        <div className="boot-welcome-practice">
          <div className="boot-welcome-language boot-welcome-practice-choice" data-chosen="">
            <b>{TRAILHEAD_WORDS.practice.typing}</b>
            <small>{TRAILHEAD_WORDS.practice.typingDetail}</small>
          </div>
          <div className="boot-welcome-language boot-welcome-practice-choice">
            <b>{TRAILHEAD_WORDS.practice.choice}</b>
            <small>{TRAILHEAD_WORDS.practice.choiceDetail}</small>
          </div>
        </div>
        <p className="boot-welcome-practice-note">{TRAILHEAD_WORDS.practice.note}</p>
        <div className="boot-welcome-actions">
          <div className="boot-welcome-start" data-look-action="main" aria-disabled="true">{TRAILHEAD_WORDS.preparing}</div>
          <div className="boot-welcome-quiet">{TRAILHEAD_WORDS.signIn}</div>
        </div>
      </div>
    </div>
  );
}
