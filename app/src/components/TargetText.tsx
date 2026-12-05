/**
 * Centralized renderer for target-language text.
 *
 * Russian stress (live since ru enablement): concepts store a ready
 * combining-acute form in extras.stress; call sites pass it via
 * displayTarget(member) from lib/content — always displayed, no toggle,
 * never required in typed input (typed checks compare the bare target).
 * This component therefore renders text as-is; the earlier
 * capitalized-stress conversion was for a convention the data never
 * adopted, and it mangled legitimately capitalized Cyrillic (Россия).
 *
 * The shared font class keeps target text visually distinguishable from
 * English/UI text.
 */

export interface TargetTextProps {
  text: string;
  /** Language code, e.g. 'sv' | 'fi' | 'ru'. Drives future per-language rendering rules. */
  lang?: string;
  className?: string;
  as?: keyof React.JSX.IntrinsicElements;
}

export function TargetText({
  text,
  lang,
  className,
  as: Tag = "span",
}: TargetTextProps) {
  return (
    <Tag lang={lang} className={`target-text${className ? ` ${className}` : ""}`}>
      {text}
    </Tag>
  );
}
