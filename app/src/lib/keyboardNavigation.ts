export const KEYBOARD_NAVIGATION_ACTION_SELECTOR =
  "button, a[href], [role='button'], [role='link']";

export type NavigationDirection = -1 | 1;

const WIDGET_SEMANTICS_SELECTOR =
  "[role='menu'], [role='listbox'], [role='tablist'], [role='tree'], [role='grid']";

function attributeIsTrue(element: Element, name: string): boolean {
  return element.getAttribute(name) === "true";
}

function isHiddenByAttribute(element: Element): boolean {
  return (
    element.hasAttribute("hidden") ||
    attributeIsTrue(element, "aria-hidden") ||
    element.hasAttribute("inert") ||
    Boolean(element.closest("[hidden], [aria-hidden='true'], [inert]"))
  );
}

function isHiddenByStyle(element: Element): boolean {
  const view = element.ownerDocument?.defaultView;
  if (!view) return false;
  let current: Element | null = element;
  while (current) {
    if (current.tagName.toLowerCase() === "dialog" && !current.hasAttribute("open")) {
      return true;
    }
    const style = view.getComputedStyle(current);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}
function isInUnsupportedWidget(element: Element): boolean {
  return Boolean(element.closest(WIDGET_SEMANTICS_SELECTOR));
}

function isDisabled(element: Element): boolean {
  if (
    element.hasAttribute("disabled") ||
    attributeIsTrue(element, "aria-disabled")
  ) {
    return true;
  }

  const candidate = element as HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  return "disabled" in candidate && candidate.disabled === true;
}

/** Whether an element is a visible, enabled arrow-navigation action. */
export function isKeyboardNavigationAction(element: Element): element is HTMLElement {
  if (!isActionShape(element)) return false;
  if (typeof (element as HTMLElement).isConnected === "boolean" && !(element as HTMLElement).isConnected) {
    return false;
  }
  if (isHiddenByAttribute(element) || isHiddenByStyle(element) || isDisabled(element)) {
    return false;
  }
  if (isInUnsupportedWidget(element)) return false;

  const tabIndex = (element as HTMLElement).tabIndex;
  return typeof tabIndex !== "number" || tabIndex >= 0;
}

/** Whether a page/dialog element can receive an arrow-navigation entry. */
export function isKeyboardNavigationContainer(element: Element): element is HTMLElement {
  if (isHiddenByAttribute(element) || isHiddenByStyle(element) || isInUnsupportedWidget(element)) {
    return false;
  }

  const tagName = element.tagName.toLowerCase();
  const role = element.getAttribute("role");
  const isPage = tagName === "main" || tagName === "body" || role === "main";
  const isDialog =
    role === "dialog" ||
    (tagName === "dialog" && element.hasAttribute("open"));
  if (!isPage && !isDialog && !element.hasAttribute("data-keyboard-navigation")) {
    return false;
  }

  return true;
}

/** Return the next action in DOM order, wrapping at either end. */
export function adjacentNavigationAction(
  current: HTMLElement,
  actions: readonly HTMLElement[],
  direction: NavigationDirection,
): HTMLElement | null {
  const index = actions.indexOf(current);
  if (index < 0 || actions.length === 0) return null;
  return actions[(index + direction + actions.length) % actions.length] ?? null;
}

/** Build the current visible action list; query order is document order. */
export function eligibleNavigationActions(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(KEYBOARD_NAVIGATION_ACTION_SELECTOR))
    .filter(isKeyboardNavigationAction);
}

/** Parse a one-based numeric-choice attribute. */
export function numberedChoiceNumber(element: Element): number | null {
  const raw = element.getAttribute("data-choice-number");
  if (!raw || !/^\d+$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** Return the current usable options in display/DOM order. */
export function eligibleNumberedChoices(group: ParentNode): HTMLElement[] {
  return Array.from(group.querySelectorAll<HTMLElement>("[data-choice-number]"))
    .filter((element) => {
      if (isHiddenByAttribute(element) || isHiddenByStyle(element) || isDisabled(element)) {
        return false;
      }
      return numberedChoiceNumber(element) !== null;
    });
}

export function isNumberedChoiceGroupVisible(group: Element): group is HTMLElement {
  return !isHiddenByAttribute(group) && !isHiddenByStyle(group) && eligibleNumberedChoices(group).length > 0;
}

/** Find a containing modal, or the focused non-modal dialog, for arrow scope. */
export function navigationDialogForTarget(
  target: Element,
  root: Document,
): HTMLElement | null {
  const modalDialogs = Array.from(
    root.querySelectorAll<HTMLElement>(
      "dialog[open], [role='dialog'][aria-modal='true']",
    ),
  ).filter((dialog) => !isHiddenByAttribute(dialog) && !isHiddenByStyle(dialog));

  if (modalDialogs.length > 0) {
    const containing = modalDialogs.find((dialog) => dialog.contains(target));
    return containing ?? modalDialogs[modalDialogs.length - 1] ?? null;
  }

  return target.closest<HTMLElement>("dialog[open], [role='dialog']");
}

export function isInsideUnsupportedWidget(target: Element): boolean {
  return isInUnsupportedWidget(target);
}

export function isKeyboardNavigationMounted(): boolean {
  return typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-keyboard-navigation-mounted");
}

function isActionShape(element: Element): boolean {
  const tagName = element.tagName.toLowerCase();
  return (
    tagName === "button" ||
    (tagName === "a" && element.hasAttribute("href")) ||
    element.getAttribute("role") === "button" ||
    element.getAttribute("role") === "link"
  );
}
