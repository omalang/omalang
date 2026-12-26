/**
 * How much larger the browser draws a size than the one that is set: 1, or more with the phone's text scaling
 * (`text-size-adjust`, the text size of Chrome on Android). There a computed font size is already multiplied, so it must
 * be divided by this before it is written back, else the text grows.
 *
 * `seen` is the node's computed size in px. It is set on the node for a moment and read back; nothing is painted between.
 */
export function textScale(node: HTMLElement, seen: number): number {
  const was = node.style.fontSize;
  node.style.fontSize = `${seen}px`;
  const scale = parseFloat(getComputedStyle(node).fontSize) / seen;
  node.style.fontSize = was;
  return scale > 0 && Number.isFinite(scale) ? scale : 1;
}
