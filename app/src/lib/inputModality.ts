// src/lib/inputModality.ts
type Doc = Pick<Document, "addEventListener" | "removeEventListener">;
export type AnswerModality = "pointer" | "nonPointer";
let lastPointerAt = Number.NEGATIVE_INFINITY;
let last: "pointer" | "keyboard" | "assistive" = "pointer";
const installed = new WeakSet<object>();

export function noteInputEvent(event: { type: string; key?: string; keyCode?: number; detail?: number }, now: number): void {
  if (event.type === "pointerdown") { last = "pointer"; lastPointerAt = now; return; }
  if (event.type === "keydown") { if (event.key !== "Unidentified" && event.keyCode !== 229) last = "keyboard"; return; }
  if (event.type === "click" && event.detail === 0 && now - lastPointerAt > 1000) last = "assistive";
}
/** Document capture listeners run before React's root listeners, so an answer handler reads the event that caused it. */
export function installInputModality(doc: Doc, now: () => number = () => performance.now()): void {
  if (installed.has(doc)) return;
  installed.add(doc);
  const note = (event: Event) => noteInputEvent(event as unknown as Parameters<typeof noteInputEvent>[0], now());
  for (const type of ["pointerdown", "keydown", "click"]) doc.addEventListener(type, note, true);
}
/** Call synchronously in the answer's own event handler, and keep the value with the answer. */
export function captureAnswerModality(): AnswerModality {
  return last === "pointer" ? "pointer" : "nonPointer";
}
export function resetInputModality(): void { last = "pointer"; lastPointerAt = Number.NEGATIVE_INFINITY; }
