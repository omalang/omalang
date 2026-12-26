/** Keyboard controls for cards: number row AND
 *  numpad 1-4 pick MC options / SRS grades, 5 = Known, Enter/Space flips.
 *  Every listener must ignore keys typed into a text field (the typed
 *  exercise's answer box, the report modal's note), native button/link
 *  activation, and an open modal sheet. Known's key is no activation key, so
 *  a focused button doesn't stop it (knownShortcutShouldIgnore). */

export function isTextTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" ||
                 t.isContentEditable);
}

export function isOpenModalTarget(
  e: KeyboardEvent,
  root: { querySelector(selector: string): { closest?: unknown } | null } | null = typeof document === "undefined" ? null : document,
): boolean {
  if (
    root?.querySelector("dialog[open]") ||
    root?.querySelector('[role="dialog"][aria-modal="true"]')
  ) {
    return true;
  }
  const t = e.target as HTMLElement | null;
  return !!t && !!(t.closest("dialog[open]") || t.closest('[role="dialog"]'));
}

export function isUsageNoteTarget(target: EventTarget | null): boolean {
  return !!(target as Element | null)?.closest?.("[data-usage-note-button]");
}

export function isNativeControlTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  if (t.closest(".review-word-card")) return false;
  return !!t.closest("button, a, [href], [role='button'], summary");
}

/** An open menu (the lesson's ⋯, a <details> disclosure) holds the target. */
export function isOpenMenuTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && typeof t.closest === "function" && !!t.closest("details[open]");
}

/** The lesson ⋯ menu (SessionStageBar): while it is open, no card shortcut or numbered choice acts. */
export const OPEN_MENU_BLOCK_SELECTOR = "details[open][data-numbered-block]";
export function isOpenBlockingMenu(
  root: { querySelector(selector: string): unknown } | null = typeof document === "undefined" ? null : document,
): boolean {
  return Boolean(root?.querySelector(OPEN_MENU_BLOCK_SELECTOR));
}

function takenOrModified(e: KeyboardEvent): boolean {
  return (
    e.defaultPrevented ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.repeat ||
    e.isComposing ||
    e.keyCode === 229
  );
}

export function cardShortcutShouldIgnore(
  e: KeyboardEvent,
  root?: { querySelector(selector: string): { closest?: unknown } | null } | null,
): boolean {
  return (
    takenOrModified(e) ||
    isTextTarget(e) ||
    isOpenModalTarget(e, root) ||
    isNativeControlTarget(e) ||
    isOpenBlockingMenu(root)
  );
}

/**
 * 5 (or K) = Known: no focused button or link acts on that key itself, so
 * one with focus doesn't stop it. After an answer Continue has focus, and the
 * word can still be marked known there. Typing, an open
 * modal and an open menu still do.
 */
export function knownShortcutShouldIgnore(
  e: KeyboardEvent,
  root?: { querySelector(selector: string): { closest?: unknown } | null } | null,
): boolean {
  return takenOrModified(e) || isTextTarget(e) || isOpenModalTarget(e, root) || isOpenMenuTarget(e) || isOpenBlockingMenu(root);
}

/** "More about this word" is a disclosure on the card, not a menu. */
function isCardMoreTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && typeof t.closest === "function" && !!t.closest("[data-lk-more]");
}

/** A review card: digits (1-4 grade, 5 Already knew) are not activation keys, so a focused
 *  button does not stop them, and an open "More about this word" does not either.
 *  Enter/Space still stand down for native controls. */
export function reviewShortcutShouldIgnore(e: KeyboardEvent, root?: Parameters<typeof cardShortcutShouldIgnore>[1]): boolean {
  if (keyNumber(e) === null) return cardShortcutShouldIgnore(e, root);
  return takenOrModified(e) || isTextTarget(e) || isOpenModalTarget(e, root) ||
    (isOpenMenuTarget(e) && !isCardMoreTarget(e)) || isOpenBlockingMenu(root);
}

/** 1-5 from Digit1-5/Numpad1-5, else null. */
export function keyNumber(e: KeyboardEvent): number | null {
  const m = /^(?:Digit|Numpad)([1-5])$/.exec(e.code);
  return m ? Number(m[1]) : null;
}

export function isConfirmKey(e: KeyboardEvent): boolean {
  return e.code === "Space" || e.code === "Enter" || e.code === "NumpadEnter";
}
