/**
 * The Reader's small glyphs in the Lakeland look (next build): the round-4
 * line icons (one 1.6-1.8 px stroke in currentColor, round caps), as the
 * built screens draw them. Decorative: each sits beside its label.
 */

interface IconProps {
  className?: string;
}

function Icon({ className, strokeWidth = 1.8, children }: IconProps & { strokeWidth?: number; children: React.ReactNode }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export function ChevronIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M9.5 6l6 6-6 6" /></Icon>;
}

export function BackIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M14.5 6l-6 6 6 6" /></Icon>;
}

export function CheckIcon({ className }: IconProps) {
  return <Icon className={className} strokeWidth={2}><path d="M5.5 12.5l4.2 4.2 8.8-9.4" /></Icon>;
}

export function CloseIcon({ className }: IconProps) {
  return <Icon className={className} strokeWidth={1.6}><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" /></Icon>;
}

/** Hear it: the cards' loudspeaker (CardAudioButtonView). */
export function SoundIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M11 5 6 9H3v6h3l5 4V5Z" /><path d="M15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14" /></Icon>;
}

/** A text brought in from elsewhere: a page with a plus. */
export function ImportIcon({ className }: IconProps) {
  return (
    <Icon className={className} strokeWidth={1.6}>
      <path d="M13.5 3.5H7a1.5 1.5 0 0 0-1.5 1.5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5z" />
      <path d="M13.5 3.5v5h5M12 11.5v6M9 14.5h6" />
    </Icon>
  );
}

/** Texts kept on this device: a phone. */
export function DeviceIcon({ className }: IconProps) {
  return (
    <Icon className={className} strokeWidth={1.6}>
      <rect x="6.5" y="3" width="11" height="18" rx="2.5" />
      <path d="M10.5 17.5h3" />
    </Icon>
  );
}

/** Words staged from reading, waiting to be studied (Home's "Learn now" glyph). */
export function StagedIcon({ className }: IconProps) {
  return <Icon className={className} strokeWidth={1.6}><path d="M4.5 7h10M4.5 12h10M4.5 17h6M18 14v6M15 17h6" /></Icon>;
}

/** Something that did not work: a notice's mark, beside its words. */
export function AlertIcon({ className }: IconProps) {
  return (
    <Icon className={className} strokeWidth={1.6}>
      <path d="M12 4.5l8.5 15h-17z" />
      <path d="M12 10v4.2M12 17.2v.1" />
    </Icon>
  );
}
