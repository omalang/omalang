"use client";

import { SPRITE_DEFS } from "./art.generated";
import styles from "./lakeland.module.css";
import { useSpriteKeeper } from "./spriteOwnership";

const SPRITE_SVG = `<svg width="0" height="0" focusable="false" aria-hidden="true"><defs>${SPRITE_DEFS}</defs></svg>`;

/**
 * The 19 woodland and water symbols (tokens-v4 §5) that scenes and vignettes
 * draw with <use href="#lk-…">. The scene components render it themselves, so
 * it exists only on threshold screens: never place it in AppShell. However
 * many are rendered, one page keeps a single copy (see spriteOwnership.ts).
 */
export function LakelandSprite() {
  if (!useSpriteKeeper()) return null;
  return (
    <div
      className={`lk-art ${styles.sprite}`}
      aria-hidden="true"
      data-lk-sprite=""
      dangerouslySetInnerHTML={{ __html: SPRITE_SVG }}
    />
  );
}
