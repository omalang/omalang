"use client";

import { useEffect } from "react";
import { OPEN_MENU_BLOCK_SELECTOR } from "@/lib/hotkeys";
import {
  adjacentNavigationAction,
  eligibleNavigationActions,
  eligibleNumberedChoices,
  isInsideUnsupportedWidget,
  isKeyboardNavigationAction,
  isKeyboardNavigationContainer,
  isKeyboardNavigationMounted,
  isNumberedChoiceGroupVisible,
  navigationDialogForTarget,
  numberedChoiceNumber,
  type NavigationDirection,
} from "@/lib/keyboardNavigation";

const NUMBER_CODE = /^(?:Digit|Numpad)([0-9])$/;
const NUMBERED_GROUP_SELECTOR = "[data-numbered-choices]";
const NUMBERED_INSTRUCTION_SELECTOR = "[data-numbered-instruction]";

type KeyboardEventLike = Pick<
  KeyboardEvent,
  | "key"
  | "repeat"
  | "isComposing"
  | "keyCode"
  | "altKey"
  | "ctrlKey"
  | "metaKey"
  | "shiftKey"
  | "defaultPrevented"
>;

export function navigationDirectionForKey(key: string): NavigationDirection | null {
  if (key === "ArrowRight" || key === "ArrowDown") return 1;
  if (key === "ArrowLeft" || key === "ArrowUp") return -1;
  return null;
}

export function shouldIgnoreKeyboardNavigationKey(event: KeyboardEventLike): boolean {
  return (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  );
}

function eventTargetElement(event: KeyboardEvent): Element | null {
  return event.target instanceof Element ? event.target : null;
}

function isEditableOrNativeTarget(target: Element): boolean {
  if (target.closest("textarea, select, [contenteditable='true']")) return true;
  const input = target.closest("input") as HTMLInputElement | null;
  if (!input) return false;
  return input.type !== "radio";
}

function isArrowSupportedTarget(target: Element): boolean {
  if (isInsideUnsupportedWidget(target)) return false;
  const action = target.closest<HTMLElement>(
    "button, a[href], [role='button'], [role='link']",
  );
  if (action && isKeyboardNavigationAction(action)) return true;
  return isKeyboardNavigationContainer(target);
}

function groupScope(group: HTMLElement): Element | Document {
  return group.closest<HTMLElement>("dialog[open], [role='dialog']") ?? group.ownerDocument;
}

function visibleNumberedGroups(scope: Element | Document): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(NUMBERED_GROUP_SELECTOR))
    .filter(isNumberedChoiceGroupVisible);
}

export function activeNumberedGroup(
  target: Element,
  root: Document,
): HTMLElement | null {
  const modal = navigationDialogForTarget(target, root);
  if (modal && !modal.contains(target)) return null;
  if (root.querySelector(OPEN_MENU_BLOCK_SELECTOR)) return null;

  const focusedGroup = target.closest<HTMLElement>(NUMBERED_GROUP_SELECTOR);
  if (focusedGroup) {
    return isNumberedChoiceGroupVisible(focusedGroup) ? focusedGroup : null;
  }

  const scope = modal ?? root;
  const groups = visibleNumberedGroups(scope);
  return groups.length === 1 ? groups[0] ?? null : null;
}

function optionForNumber(group: ParentNode, number: number): HTMLElement | null {
  return eligibleNumberedChoices(group).find(
    (option) => numberedChoiceNumber(option) === number,
  ) ?? null;
}

export function numberedChoiceCanActivate(
  number: number | null,
  displayedNumbers: readonly number[],
): boolean {
  return number !== null && displayedNumbers.includes(number);
}

function keyNumber(event: KeyboardEvent): number | null {
  const match = NUMBER_CODE.exec(event.code);
  return match ? Number(match[1]) : null;
}

interface NumberedBuffer {
  group: HTMLElement | null;
  scope: Element | Document | null;
  value: string;
  instruction: HTMLElement | null;
  generatedInstruction: boolean;
  initialInstruction: string;
}

function createNumberedBuffer(): NumberedBuffer {
  return {
    group: null,
    scope: null,
    value: "",
    instruction: null,
    generatedInstruction: false,
    initialInstruction: "",
  };
}

function clearInstruction(buffer: NumberedBuffer): void {
  const instruction = buffer.instruction;
  if (!instruction) return;
  if (buffer.generatedInstruction) {
    instruction.remove();
  } else {
    instruction.textContent = buffer.initialInstruction;
  }
  buffer.instruction = null;
  buffer.generatedInstruction = false;
  buffer.initialInstruction = "";
}

function instructionForGroup(group: HTMLElement, buffer: NumberedBuffer): HTMLElement {
  const placeholder = group.querySelector<HTMLElement>(NUMBERED_INSTRUCTION_SELECTOR);
  if (placeholder) {
    if (buffer.instruction !== placeholder) {
      clearInstruction(buffer);
      buffer.instruction = placeholder;
      buffer.initialInstruction = placeholder.textContent ?? "";
      buffer.generatedInstruction = false;
    }
    return placeholder;
  }

  if (buffer.instruction && buffer.generatedInstruction && buffer.group === group && buffer.instruction.isConnected) {
    return buffer.instruction;
  }

  const instruction = group.ownerDocument.createElement("p");
  instruction.className = "keyboard-numbered-instruction";
  instruction.setAttribute("data-numbered-instruction", "generated");
  instruction.setAttribute("role", "status");
  instruction.setAttribute("aria-live", "polite");
  instruction.textContent = "Type a choice number, then press Enter.";
  group.appendChild(instruction);
  buffer.instruction = instruction;
  buffer.generatedInstruction = true;
  return instruction;
}

function updateInstruction(group: HTMLElement, buffer: NumberedBuffer): void {
  const instruction = instructionForGroup(group, buffer);
  instruction.textContent = `Type a choice number, then press Enter. Choice number: ${buffer.value || "—"}`;
}

function resetNumberedBuffer(buffer: NumberedBuffer): void {
  clearInstruction(buffer);
  buffer.group = null;
  buffer.scope = null;
  buffer.value = "";
}

function syncNumberedBuffer(
  buffer: NumberedBuffer,
  group: HTMLElement,
): Element | Document {
  const scope = groupScope(group);
  if (buffer.group !== group || buffer.scope !== scope) {
    resetNumberedBuffer(buffer);
    buffer.group = group;
    buffer.scope = scope;
  }
  return scope;
}

function handleNumberedKey(
  event: KeyboardEvent,
  target: Element,
  buffer: NumberedBuffer,
): boolean {
  if (isEditableOrNativeTarget(target)) return false;
  const number = keyNumber(event);
  const hasBufferCommand = event.key === "Backspace" || event.key === "Escape" ||
    event.code === "Enter" || event.code === "NumpadEnter";
  const group = activeNumberedGroup(target, document);

  if (!group) {
    if (buffer.value && hasBufferCommand) resetNumberedBuffer(buffer);
    return false;
  }

  const scope = syncNumberedBuffer(buffer, group);
  if (!scope || (buffer.scope && buffer.scope !== scope)) return false;
  const options = eligibleNumberedChoices(group);
  if (options.length <= 9 && number !== null) {
    const option = optionForNumber(group, number);
    if (!option) return false;
    event.preventDefault();
    option.click();
    resetNumberedBuffer(buffer);
    return true;
  }

  if (options.length <= 9) return false;

  if (number !== null) {
    buffer.value += String(number);
    updateInstruction(group, buffer);
    event.preventDefault();
    return true;
  }

  if (event.key === "Backspace" && buffer.value) {
    buffer.value = buffer.value.slice(0, -1);
    updateInstruction(group, buffer);
    event.preventDefault();
    return true;
  }

  if (event.key === "Escape" && buffer.value) {
    resetNumberedBuffer(buffer);
    event.preventDefault();
    return true;
  }

  if ((event.code === "Enter" || event.code === "NumpadEnter") && buffer.value) {
    const option = optionForNumber(group, Number(buffer.value));
    event.preventDefault();
    if (option) {
      option.click();
      resetNumberedBuffer(buffer);
    }
    return true;
  }

  return false;
}

function handleArrowKey(event: KeyboardEvent, target: Element): boolean {
  const direction = navigationDirectionForKey(event.key);
  if (direction === null || isEditableOrNativeTarget(target)) return false;
  if (!isArrowSupportedTarget(target)) return false;

  const dialog = navigationDialogForTarget(target, document);
  if (dialog && !dialog.contains(target)) return false;
  const scope: Element | Document = dialog ?? document;
  const actions = eligibleNavigationActions(scope);
  if (actions.length === 0) return false;

  const focusedAction = target.closest<HTMLElement>(
    "button, a[href], [role='button'], [role='link']",
  );
  const current = focusedAction && actions.includes(focusedAction)
    ? focusedAction
    : null;
  const next = current
    ? adjacentNavigationAction(current, actions, direction)
    : direction === 1
      ? actions[0]
      : actions[actions.length - 1];
  if (!next) return false;
  next.focus({ preventScroll: false });
  next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  event.preventDefault();
  return true;
}

export function KeyboardNavigation(): null {
  useEffect(() => {
    const buffer = createNumberedBuffer();
    let routeKey = window.location.href;

    const resetOnRouteChange = () => resetNumberedBuffer(buffer);
    const onFocusIn = (event: FocusEvent) => {
      if (!buffer.value) return;
      const target = event.target;
      if (!(target instanceof Element) || !buffer.scope || !buffer.group ||
        !buffer.scope.contains(target) || !buffer.group.contains(target)) {
        resetNumberedBuffer(buffer);
      }
    };
    const onWindowBlur = () => resetNumberedBuffer(buffer);
    const onKeyDown = (event: KeyboardEvent) => {
      if (window.location.href !== routeKey) {
        routeKey = window.location.href;
        resetNumberedBuffer(buffer);
      }
      if (shouldIgnoreKeyboardNavigationKey(event)) return;
      const target = eventTargetElement(event);
      if (!target) return;
      if (handleNumberedKey(event, target, buffer)) return;
      handleArrowKey(event, target);
    };

    document.documentElement.setAttribute("data-keyboard-navigation-mounted", "true");
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("popstate", resetOnRouteChange);
    window.addEventListener("hashchange", resetOnRouteChange);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("popstate", resetOnRouteChange);
      window.removeEventListener("hashchange", resetOnRouteChange);
      resetNumberedBuffer(buffer);
      document.documentElement.removeAttribute("data-keyboard-navigation-mounted");
    };
  }, []);

  // The controller is deliberately behavior-only; any large-set status is
  // rendered adjacent to its annotated choice group when it is needed.
  return null;
}

export { isKeyboardNavigationMounted };
