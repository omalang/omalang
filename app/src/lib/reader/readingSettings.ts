import { accountOwnedStorageKey } from "../localNamespace";
import { applyTheme, setStoredTheme } from "../settings";

/**
 * How the reader looks while reading: typeface, size, spacing, page colour.
 *
 * These are comfort settings, not preferences about content, and they belong
 * to the person rather than the document — someone who needs larger text needs
 * it in every book. So they are stored once, account-scoped, and applied
 * everywhere prose is rendered.
 *
 * PAGE COLOUR AND THE APP THEME ARE THE SAME SWITCH at the night end. Choosing
 * the night page is choosing dark mode; leaving night is leaving it. Keeping
 * two independent controls that both dim the screen produces the state nobody
 * wants — a dark page inside a light app — and there is no reading position
 * that state serves.
 *
 * Persistence is best-effort, like the learner's marks. Private browsing and a
 * full quota both throw, and someone who has just made the text bigger must
 * still see it get bigger even when the choice cannot be kept.
 */

export type ReaderTypeface = "serif" | "sans" | "mono";
export type ReaderSpacing = "tight" | "normal" | "loose";
export type ReaderPage = "linen" | "white" | "sepia" | "night";

export interface ReadingSettings {
  /** Multiplier on the base reading size, not an absolute px value. */
  size: number;
  typeface: ReaderTypeface;
  spacing: ReaderSpacing;
  page: ReaderPage;
  /**
   * The knowledge ladder can be switched off entirely. A page of colour is
   * how you study; plain prose is how you read, and someone who has learnt a
   * text wants to enjoy it without the scaffolding. Words stay tappable —
   * this hides the marks, it does not disable the reader.
   *
   * Keep highlights off by default to leave the prose clear. Word lookup works in either mode.
   */
  highlights: boolean;
}

export const DEFAULT_SETTINGS: ReadingSettings = {
  size: 1,
  typeface: "serif",
  spacing: "normal",
  page: "linen",
  highlights: false,
};

const STORAGE_KEY = "polku.reader.settings";

// Bounds rather than free numbers: below ~0.85 the highlight padding starts
// colliding with the line above, and above ~1.6 a phone fits too few words per
// line to read comfortably.
export const MIN_SIZE = 0.85;
export const MAX_SIZE = 1.6;

export function clampSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.size;
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, value));
}

const TYPEFACES: ReaderTypeface[] = ["serif", "sans", "mono"];
const SPACINGS: ReaderSpacing[] = ["tight", "normal", "loose"];
const PAGES: ReaderPage[] = ["linen", "white", "sepia", "night"];

export function loadSettings(accountId:string): ReadingSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(accountOwnedStorageKey(STORAGE_KEY,accountId));
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ReadingSettings>;
    return {
      // Each field is validated separately so one bad value — a hand-edited
      // key, an older schema — costs that field and not the whole set.
      size: clampSize(Number(parsed.size ?? DEFAULT_SETTINGS.size)),
      typeface: TYPEFACES.includes(parsed.typeface as ReaderTypeface)
        ? (parsed.typeface as ReaderTypeface)
        : DEFAULT_SETTINGS.typeface,
      spacing: SPACINGS.includes(parsed.spacing as ReaderSpacing)
        ? (parsed.spacing as ReaderSpacing)
        : DEFAULT_SETTINGS.spacing,
      page: PAGES.includes(parsed.page as ReaderPage)
        ? (parsed.page as ReaderPage)
        : DEFAULT_SETTINGS.page,
      // A SAVED preference is honoured exactly, in both directions; anything
      // else takes the default. `!== false` was not a validation: it turned a
      // missing or hand-edited field into "on", so the new plain-prose default
      // would have survived only until the first unrelated setting was saved.
      highlights:
        typeof parsed.highlights === "boolean"
          ? parsed.highlights
          : DEFAULT_SETTINGS.highlights,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: ReadingSettings,accountId:string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      accountOwnedStorageKey(STORAGE_KEY,accountId),
      JSON.stringify(settings)
    );
  } catch {
    // Best-effort by design; see the module note.
  }
}

/** Line height per spacing step. Generous throughout: highlighted words carry
 *  padding, and tight leading makes a marked-up page look bricked-in. */
export const LINE_HEIGHT: Record<ReaderSpacing, number> = {
  tight: 1.75,
  normal: 2.05,
  loose: 2.45,
};

export const FONT_STACK: Record<ReaderTypeface, string> = {
  serif: "var(--font-reader-text), Georgia, 'Times New Roman', serif",
  sans: "var(--font-manrope), system-ui, sans-serif",
  // Monospace earns its place here: it makes every character the same width,
  // which is what some dyslexic readers and anyone comparing inflected endings
  // letter by letter actually want.
  mono: "ui-monospace, 'Cascadia Mono', Menlo, Consolas, monospace",
};

export interface PageColours {
  background: string;
  text: string;
  /** True when this page implies the app's dark theme. */
  dark: boolean;
}

/**
 * "Linen" and "Night" are the look's own page, light and dark, so the text
 * stands on the same ground as the bars around it. "White"
 * and "Sepia" are papers of their own, the same in every look. The names are
 * what is stored, and stay.
 */
export const PAGE_COLOURS: Record<ReaderPage, PageColours> = {
  linen: { background: "var(--t-bg)", text: "var(--t-text)", dark: false },
  white: { background: "#FFFFFF", text: "#26332E", dark: false },
  sepia: { background: "#F4EDDC", text: "#3A3226", dark: false },
  night: { background: "var(--t-bg)", text: "var(--t-text)", dark: true },
};

/** Apply a Reader page colour through the shared app theme contract.
 *
 * Reader settings are best-effort: a private browsing session or a full
 * storage quota must not stop a page colour from applying to the current
 * document. The shared setter persists before toggling the DOM, so retain a
 * narrow fallback for that failure mode rather than weakening the global
 * theme contract used by the rest of the app. Either way the change is
 * announced, so the header's theme button follows the page (useTheme).
 */
export function applyReaderPageTheme(page: ReaderPage): void {
  const dark = PAGE_COLOURS[page].dark;
  try {
    setStoredTheme(dark ? "dark" : "light");
  } catch {
    applyTheme(dark ? "dark" : "light");
  }
}

/** CSS custom properties for the prose container. */
export function proseStyle(settings: ReadingSettings): React.CSSProperties {
  const page = PAGE_COLOURS[settings.page];
  return {
    fontFamily: FONT_STACK[settings.typeface],
    fontSize: `${settings.size}rem`,
    lineHeight: LINE_HEIGHT[settings.spacing],
    color: page.text,
  };
}
