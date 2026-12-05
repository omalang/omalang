/** One signal that aborts when the first of `signals` aborts, with that
 *  signal's reason. Uses AbortSignal.any where the browser has it. Safari and
 *  iOS before 17.4, Chrome before 116 and Firefox before 124 do not (audit
 *  A-07): there an AbortController follows every input and, on the first
 *  abort, removes its listener from every input, so nothing stays attached. */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const controller = new AbortController();
  const aborted = signals.find((signal) => signal.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return controller.signal;
  }
  const onAbort = (event: Event) => {
    for (const signal of signals) signal.removeEventListener("abort", onAbort);
    controller.abort((event.target as AbortSignal).reason);
  };
  for (const signal of signals) signal.addEventListener("abort", onAbort);
  return controller.signal;
}
