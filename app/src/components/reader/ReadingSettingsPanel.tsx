"use client";

import { useEffect, useRef, type RefObject } from "react";
import { useShownAppearance } from "@/hooks/useAppearance";
import { APPEARANCES, type AppearanceId } from "@/lib/appearance/ids";
import {
  FONT_STACK,
  MAX_SIZE,
  MIN_SIZE,
  PAGE_COLOURS,
  clampSize,
  type ReaderPage,
  type ReaderSpacing,
  type ReaderTypeface,
  type ReadingSettings,
} from "@/lib/reader/readingSettings";
import { CheckIcon, CloseIcon } from "./lakelandIcons";
import styles from "./LakelandReader.module.css";

/**
 * The Aa panel: text size, typeface, line spacing, page colour, highlights.
 *
 * Every control previews itself. The typeface buttons are set in the face they
 * choose, the spacing buttons draw lines at the spacing they apply, and the
 * page swatches are painted in the colour they produce — so the choice is
 * visible before it is made, and nobody has to change a setting to find out
 * what it does.
 *
 * Changes apply immediately with no confirm step. These are comfort settings a
 * reader adjusts while looking at the page, and a panel that made you press
 * "apply" to see the text get bigger would be answering the wrong question.
 */

const TYPEFACES: { value: ReaderTypeface; label: string }[] = [
  { value: "serif", label: "SERIF" },
  { value: "sans", label: "SANS" },
  { value: "mono", label: "MONO" },
];

const SPACINGS: { value: ReaderSpacing; gap: number }[] = [
  { value: "tight", gap: 4 },
  { value: "normal", gap: 5 },
  { value: "loose", gap: 6 },
];

const PAGES: { value: ReaderPage; label: string }[] = [
  { value: "linen", label: "Linen" },
  { value: "white", label: "White" },
  { value: "sepia", label: "Sepia" },
  { value: "night", label: "Night" },
];

/**
 * A color button's own paint. All four show at once, whichever mode is on, so
 * the two pages that follow the look can't use its live role here: both would
 * turn light or dark together. They take the look's light and dark ground.
 */
export function pageSwatch(page: ReaderPage, look: AppearanceId | null): { background: string; color: string } {
  const { bg } = APPEARANCES[look ?? "storybook"];
  if (page === "linen") return { background: bg.light, color: "#26332E" };
  if (page === "night") return { background: bg.dark, color: "#E8EFE8" };
  return { background: PAGE_COLOURS[page].background, color: PAGE_COLOURS[page].text };
}

/** The panel's id: the Reading settings button names it in aria-controls while it is open. */
export const READING_SETTINGS_ID = "reading-settings";

/** Where focus is, or what was pressed: in the panel, on its button, elsewhere, or (focus) nowhere. */
type Place = "panel" | "trigger" | "elsewhere" | "lost";

/**
 * How a dismissal of the reading settings ends.
 * - Escape: the panel closes, and focus goes back to the button that opened
 *   it when focus was in the panel (its control is about to go) or already
 *   lost; focus elsewhere on the page stays where it is.
 * - Close: the panel closes and focus goes back to the button.
 * - A press outside: the panel closes and whatever was pressed keeps focus.
 *   A press on the button itself is left to the button, whose click toggles
 *   the panel shut (closing here first let that click open it again); a press
 *   inside the panel is not a dismissal.
 */
export function readingSettingsDismissal(
  via: "escape" | "close" | "pointer",
  where: { focus?: Place; pressed?: Place } = {}
): { close: boolean; restoreFocus: boolean } {
  if (via === "escape") return { close: true, restoreFocus: where.focus === "panel" || where.focus === "lost" };
  if (via === "close") return { close: true, restoreFocus: true };
  return { close: where.pressed !== "panel" && where.pressed !== "trigger", restoreFocus: false };
}

export function ReadingSettingsPanel({
  settings,
  onChange,
  onClose,
  trigger,
  id = READING_SETTINGS_ID,
  visitorReadOnly = false,
  lakeland = false,
}: {
  settings: ReadingSettings;
  onChange: (next: ReadingSettings) => void;
  onClose: () => void;
  /** The Reading settings button: focus goes back to it, and a press on it is its own. */
  trigger?: RefObject<HTMLElement | null>;
  id?: string;
  /**
   * The next build's look: a --lk-sheet sheet from the bottom on a phone
   * (above the tab bar, clear of the header), a card below the header on a
   * wider screen; the same controls, previews and behaviour.
   */
  visitorReadOnly?: boolean;
  lakeland?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const look = useShownAppearance();

  // Escape closes, and a click outside closes. A settings panel that traps you
  // is worse than one that is slightly too easy to dismiss.
  useEffect(() => {
    const placeOf = (node: Node | null): Place => {
      if (!node || node === document.body) return "lost";
      if (panel.current?.contains(node)) return "panel";
      return trigger?.current?.contains(node) ? "trigger" : "elsewhere";
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (readingSettingsDismissal("escape", { focus: placeOf(document.activeElement) }).restoreFocus) {
        // The page stays where it was read to.
        trigger?.current?.focus({ preventScroll: true });
      }
      onClose();
    };
    const onPointer = (event: MouseEvent) => {
      if (!panel.current) return;
      if (readingSettingsDismissal("pointer", { pressed: placeOf(event.target as Node) }).close) onClose();
    };
    window.addEventListener("keydown", onKey);
    // Deferred: without this the click that OPENED the panel closes it again.
    const timer = window.setTimeout(
      () => window.addEventListener("mousedown", onPointer),
      0
    );
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
      window.clearTimeout(timer);
    };
  }, [onClose, trigger]);

  // Close: focus goes back to the button before this one goes.
  const close = () => {
    if (readingSettingsDismissal("close").restoreFocus) trigger?.current?.focus({ preventScroll: true });
    onClose();
  };

  const set = (patch: Partial<ReadingSettings>) =>
    onChange({ ...settings, ...patch });

  if (lakeland) {
    return (
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-label="Reading settings"
        className={`${styles.sheet} ${styles.settingsSheet} ${styles.sheetEnter}`}
        data-lk-reading-settings=""
        data-look-panel="sheet"
      >
        <div aria-hidden className={styles.handle} />
        <div className={styles.settingsHead}>
          <div className={styles.settingsTitle}>Reading settings</div>
          <button
            type="button"
            onClick={close}
            aria-label="Close reading settings"
            className={styles.iconButton}
          >
            <CloseIcon />
          </button>
        </div>

        <div className={`${styles.settingLabel} ${styles.caps}`}>TEXT SIZE</div>
        <div className={styles.sizeRow}>
          <span className={styles.sizeSmall}>A</span>
          <input
            type="range"
            min={MIN_SIZE}
            max={MAX_SIZE}
            step={0.05}
            value={settings.size}
            onChange={(event) => set({ size: clampSize(Number(event.target.value)) })}
            aria-label="Text size"
            className={styles.range}
          />
          <span className={styles.sizeLarge}>A</span>
        </div>

        <div className={`${styles.settingLabel} ${styles.caps}`}>TYPEFACE</div>
        <div className={`${styles.optionGrid} ${styles.threeUp}`}>
          {TYPEFACES.map((face) => (
            <button
              key={face.value}
              type="button"
              onClick={() => set({ typeface: face.value })}
              aria-pressed={settings.typeface === face.value}
              className={styles.option}
            >
              {/* Each button is set in the face it selects. */}
              <div className={styles.optionFace} style={{ fontFamily: FONT_STACK[face.value] }}>
                Ag
              </div>
              <div className={`${styles.optionLabel} ${styles.caps}`}>{face.label}</div>
            </button>
          ))}
        </div>

        <div className={`${styles.settingLabel} ${styles.caps}`}>LINE SPACING</div>
        <div className={`${styles.optionGrid} ${styles.threeUp}`}>
          {SPACINGS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => set({ spacing: option.value })}
              aria-pressed={settings.spacing === option.value}
              aria-label={`${option.value} line spacing`}
              className={styles.option}
            >
              {/* Lines drawn at the spacing they apply. */}
              <svg width="18" height={option.gap * 3} viewBox={`0 0 18 ${option.gap * 3}`} aria-hidden>
                {[0, 1, 2].map((line) => (
                  <path
                    key={line}
                    d={`M1 ${line * option.gap + 2}h16`}
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                ))}
              </svg>
            </button>
          ))}
        </div>

        <div className={`${styles.settingLabel} ${styles.caps}`}>PAGE COLOR</div>
        <div className={`${styles.optionGrid} ${styles.fourUp}`}>
          {PAGES.map((option) => {
            const chosen = settings.page === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => set({ page: option.value })}
                aria-pressed={chosen}
                aria-label={`${option.label} page`}
                title={option.label}
                className={styles.swatchOption}
                style={pageSwatch(option.value, look)}
              >
                {chosen ? <CheckIcon /> : null}
              </button>
            );
          })}
        </div>

        {!visitorReadOnly && <>
          <div className={styles.switchRow}>
            <div className={styles.switchLabel}>Highlights</div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.highlights}
              aria-label="Show knowledge highlights"
              onClick={() => set({ highlights: !settings.highlights })}
              className={styles.switch}
            />
          </div>
          <p className={styles.small}>Turn off highlights; words stay tappable.</p>
        </>}
      </div>
    );
  }

  const chip = (active: boolean) =>
    [
      "min-h-[44px] min-w-[44px] rounded-[10px] border-2 py-2 transition-colors",
      active
        ? "border-(--color-accent) bg-[color-mix(in_srgb,var(--color-accent)_7%,transparent)]"
        : "border-(--color-border-hairline) hover:border-[color-mix(in_srgb,var(--color-accent)_40%,transparent)]",
    ].join(" ");

  const heading =
    "text-[9.5px] font-black tracking-[.12em] text-(--color-text-faint)";

  return (
    <div
      ref={panel}
      id={id}
      role="dialog"
      aria-label="Reading settings"
      className="fixed right-4 top-4 z-30 max-h-[calc(100dvh-var(--app-navigation-height,72px)-32px)] w-[288px] max-w-[calc(100vw-32px)] overflow-y-auto overscroll-contain rounded-[18px] sm:right-[max(16px,calc((100vw-768px)/2+16px))] sm:top-[calc(var(--app-navigation-height,49px)+16px)] border-2 border-(--color-border-hairline) bg-(--color-surface) p-4 shadow-[0_8px_0_rgba(38,51,46,.08),0_16px_32px_rgba(38,51,46,.14)]"
    >
      <div className="mb-3 flex items-center">
        <div className="text-[13px] font-black">Reading settings</div>
        <button
          onClick={close}
          aria-label="Close reading settings"
          className="ml-auto grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--color-text)_6%,transparent)] text-(--color-text-dim)"
        >
          ×
        </button>
      </div>

      <div className={heading}>TEXT SIZE</div>
      <div className="mt-1.5 flex items-center gap-2.5">
        <span className="text-xs font-black text-(--color-text-dim)">A</span>
        <input
          type="range"
          min={MIN_SIZE}
          max={MAX_SIZE}
          step={0.05}
          value={settings.size}
          onChange={(event) => set({ size: clampSize(Number(event.target.value)) })}
          aria-label="Text size"
          className="min-h-[44px] min-w-0 flex-1 cursor-pointer accent-(--color-accent)"
        />
        <span className="text-lg font-black">A</span>
      </div>

      <div className={`${heading} mt-3.5`}>TYPEFACE</div>
      <div className="mt-1.5 grid grid-cols-3 gap-1.5">
        {TYPEFACES.map((face) => (
          <button
            key={face.value}
            onClick={() => set({ typeface: face.value })}
            aria-pressed={settings.typeface === face.value}
            className={chip(settings.typeface === face.value)}
          >
            {/* Each button is set in the face it selects. */}
            <div
              className="text-[15px] font-bold"
              style={{ fontFamily: FONT_STACK[face.value] }}
            >
              Ag
            </div>
            <div
              className={`text-[9px] font-black ${
                settings.typeface === face.value
                  ? "text-(--color-accent)"
                  : "text-(--color-text-faint)"
              }`}
            >
              {face.label}
            </div>
          </button>
        ))}
      </div>

      <div className={`${heading} mt-3.5`}>LINE SPACING</div>
      <div className="mt-1.5 grid grid-cols-3 gap-1.5">
        {SPACINGS.map((option) => (
          <button
            key={option.value}
            onClick={() => set({ spacing: option.value })}
            aria-pressed={settings.spacing === option.value}
            aria-label={`${option.value} line spacing`}
            className={`${chip(settings.spacing === option.value)} grid place-items-center`}
          >
            {/* Lines drawn at the spacing they apply. */}
            <svg width="18" height={option.gap * 3} viewBox={`0 0 18 ${option.gap * 3}`} aria-hidden>
              {[0, 1, 2].map((line) => (
                <path
                  key={line}
                  d={`M1 ${line * option.gap + 2}h16`}
                  stroke={
                    settings.spacing === option.value
                      ? "var(--color-accent)"
                      : "var(--color-text-dim)"
                  }
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              ))}
            </svg>
          </button>
        ))}
      </div>

      <div className={`${heading} mt-3.5`}>PAGE COLOR</div>
      <div className="mt-1.5 grid grid-cols-4 gap-1.5">
        {PAGES.map((option) => (
          <button
            key={option.value}
            onClick={() => set({ page: option.value })}
            aria-pressed={settings.page === option.value}
            aria-label={`${option.label} page`}
            title={option.label}
            className={`min-h-[44px] min-w-[44px] rounded-[10px] border-2 ${
              settings.page === option.value
                ? "border-(--color-accent) shadow-[0_2px_0_color-mix(in_srgb,var(--color-accent)_25%,transparent)]"
                : "border-(--color-border-hairline)"
            }`}
            style={{ background: pageSwatch(option.value, look).background }}
          />
        ))}
      </div>

      {!visitorReadOnly && <>
        <div className="mt-3.5 flex items-center gap-2 border-t border-(--color-border-hairline) pt-3">
          <div className="flex-1 text-[11.5px] font-black">Highlights</div>
          <button
            role="switch"
            aria-checked={settings.highlights}
            aria-label="Show knowledge highlights"
            onClick={() => set({ highlights: !settings.highlights })}
            className={`relative my-1 min-h-[44px] min-w-[44px] shrink-0 rounded-full border-y-[11px] border-transparent bg-clip-padding transition-colors ${
              settings.highlights
                ? "bg-(--color-accent)"
                : "bg-[color-mix(in_srgb,var(--color-text)_18%,transparent)]"
            }`}
          >
            <span
              className={`pointer-events-none absolute left-[3px] top-[3px] h-4 w-4 rounded-full bg-white transition-transform ${
                settings.highlights ? "translate-x-[22px]" : ""
              }`}
            />
          </button>
        </div>
        <div className="mt-1 text-[10px] font-extrabold text-(--color-text-faint)">
          Turn off highlights; words stay tappable.
        </div>
      </>}
    </div>
  );
}
