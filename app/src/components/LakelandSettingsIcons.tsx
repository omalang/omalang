/**
 * The two marks the Lakeland Settings screens share (next build): the way
 * back, the trail's chevron (lakeTrail BackToTrail), and a row's chevron
 * (Phone Home v3's rows). Decorative: the link carries the name. Their stroke
 * comes from the module that places them (LakelandSettings.module.css).
 */
export function BackChevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M14.5 6l-6 6 6 6" />
    </svg>
  );
}

export function RowChevron({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M9.5 6l6 6-6 6" />
    </svg>
  );
}
