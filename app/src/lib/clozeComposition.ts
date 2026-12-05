export interface ClozeCompositionState {
  active: boolean;
  /** The input after compositionend may still be finalized by a trailing input event. */
  pendingCommitInput: boolean;
  /** The complete value observed at compositionend, if any. */
  evaluatedCommitValue: string | null;
  /** The controlled value before this composition began. */
  valueBeforeComposition: string | null;
  /** Suppresses the Enter that confirms the just-committed candidate. */
  suppressEnter: boolean;
  /** A cancelled composition may still be followed by compositionend. */
  cancelled: boolean;
}

export interface ClozeCompositionEventResult {
  state: ClozeCompositionState;
  evaluateValue: string | null;
}

export function createClozeCompositionState(): ClozeCompositionState {
  return {
    active: false,
    pendingCommitInput: false,
    evaluatedCommitValue: null,
    valueBeforeComposition: null,
    suppressEnter: false,
    cancelled: false,
  };
}

export function startClozeComposition(
  state: ClozeCompositionState,
  valueBeforeComposition: string
): ClozeCompositionState {
  return {
    ...state,
    active: true,
    pendingCommitInput: false,
    evaluatedCommitValue: null,
    valueBeforeComposition,
    suppressEnter: false,
    cancelled: false,
  };
}

export function endClozeComposition(
  state: ClozeCompositionState,
  completeValue: string,
  cancelled = false
): ClozeCompositionEventResult {
  const value = completeValue;
  if (state.cancelled) {
    return {
      state: createClozeCompositionState(),
      evaluateValue: null,
    };
  }
  if (cancelled) {
    return {
      state: {
        ...state,
        active: false,
        pendingCommitInput: false,
        evaluatedCommitValue: null,
        valueBeforeComposition: null,
        suppressEnter: false,
        cancelled: false,
      },
      evaluateValue: null,
    };
  }
  return {
    state: {
      ...state,
      active: false,
      pendingCommitInput: true,
      evaluatedCommitValue: value === "" ? null : value,
      valueBeforeComposition: null,
      suppressEnter: true,
      cancelled: false,
    },
    // CompositionEvent.data is only the inserted segment. The caller supplies
    // the complete controlled input value here.
    evaluateValue: value === "" ? null : value,
  };
}

export function isCancelledClozeComposition(
  state: ClozeCompositionState,
  completeValue: string,
  compositionData: string
): boolean {
  return (
    state.active &&
    compositionData === "" &&
    state.valueBeforeComposition !== null &&
    state.valueBeforeComposition === completeValue
  );
}

export function handleClozeCompositionInput(
  state: ClozeCompositionState,
  completeValue: string,
  nativeIsComposing: boolean
): ClozeCompositionEventResult {
  if (state.active || nativeIsComposing) {
    return { state, evaluateValue: null };
  }
  if (state.cancelled) {
    return {
      state: { ...state, cancelled: false },
      evaluateValue: completeValue,
    };
  }

  if (state.pendingCommitInput) {
    const isTrailingCommitInput =
      state.evaluatedCommitValue === null ||
      state.evaluatedCommitValue !== completeValue;
    return {
      state: {
        ...state,
        pendingCommitInput: false,
        evaluatedCommitValue: isTrailingCommitInput
          ? completeValue
          : state.evaluatedCommitValue,
        // The browser may report the final composition input with an empty
        // inputType. Event order is the reliable signal: the first input
        // after compositionend is still the commit; a later ordinary keydown
        // releases this one-shot guard before its input event.
        suppressEnter: true,
      },
      evaluateValue: isTrailingCommitInput ? completeValue : null,
    };
  }

  return {
    state: { ...state, suppressEnter: false },
    evaluateValue: completeValue,
  };
}

export function cancelClozeComposition(
  state: ClozeCompositionState
): ClozeCompositionState {
  return {
    ...state,
    active: false,
    pendingCommitInput: false,
    evaluatedCommitValue: null,
    suppressEnter: false,
    cancelled: true,
  };
}

export function shouldSuppressClozeEnter(
  state: ClozeCompositionState,
  event: { isComposing?: boolean; keyCode?: number }
): boolean {
  return (
    state.active ||
    state.suppressEnter ||
    event.isComposing === true ||
    event.keyCode === 229
  );
}

export function consumeClozeSubmitGuard(
  state: ClozeCompositionState
): { state: ClozeCompositionState; suppressed: boolean } {
  if (!state.active && !state.suppressEnter) {
    return { state, suppressed: false };
  }
  return {
    state: { ...state, suppressEnter: false },
    suppressed: true,
  };
}

export function releaseClozeEnterGuard(
  state: ClozeCompositionState
): ClozeCompositionState {
  return state.suppressEnter ? { ...state, suppressEnter: false } : state;
}

export function resetClozeCompositionState(): ClozeCompositionState {
  return createClozeCompositionState();
}
