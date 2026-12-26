/**
 * The route line of a lesson launch (lib/guidedRoute.ts) as one small strip in the top right corner of the page: "Guided v1",
 * "Learn: separate style on". It is added to the document and not to the React tree, so the lesson switch returns exactly what it
 * returned before; it is fixed in place and takes no touch, so it moves nothing and covers no control. It is only ever asked for
 * in the dev channel (`noteGuidedRoute` returns no line elsewhere). Returns the function that takes it away again.
 */
export function showRouteStrip(line: string | null): () => void {
  if (typeof document === "undefined" || !line) return () => undefined;
  const strip = document.createElement("p");
  strip.setAttribute("data-guided-route", "");
  strip.setAttribute("title", line);
  strip.setAttribute(
    "style",
    "position:fixed;top:0;right:0;z-index:60;max-width:42vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 8px;border-bottom-left-radius:4px;background:#000;color:#fff;font:800 10px/22px system-ui,sans-serif;pointer-events:none"
  );
  strip.textContent = line;
  document.body.appendChild(strip);
  return () => strip.remove();
}
