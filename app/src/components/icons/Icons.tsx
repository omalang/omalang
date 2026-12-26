/**
 * The interface icon set. Every icon is a line drawing on a 24 x 24 grid in
 * currentColor: small, clean and themeable. Nothing here is traced or taken
 * from an icon library.
 *
 * The shapes are the icons (app/src/art/icons/*.svg), one
 * file per icon; Icons.test.tsx holds each component equal to its file. Plus
 * has no file and is drawn here.
 *
 * One drawing serves both look families. The look family sets the line caps
 * and joins: round in Storybook, square and mitred in Retro
 * (app/appearance/look-*.css, [data-ui-icon]).
 *
 * Icons are decoration: aria-hidden, never focusable. The control around an
 * icon carries the name.
 */
import type { ReactNode, SVGProps } from "react";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  /** Rendered width and height in px. */
  size?: number;
  /** Stroke width on the 24 grid. */
  weight?: number;
};

function Icon({ size = 22, weight = 2, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      aria-hidden="true"
      focusable="false"
      data-ui-icon=""
      {...rest}
    >
      {children}
    </svg>
  );
}

/** A house with its door. `filled` is the current tab: a solid house, the door left open. */
export function HomeIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <Icon {...props}>
      <path d="M3.500 10.500L12 3.500l8.500 7V20.500h-5.500v-6h-6v6H3.500z" fill={filled ? "currentColor" : "none"} />
    </Icon>
  );
}

/** A trail winding between two checkpoints. */
export function TrailIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 19h8.500a3.500 3.500 0 0 0 0-7h-7a3.500 3.500 0 0 1 0-7H17" />
      <path d="M4 17h3v4H4zM17 3h3v4h-3z" />
    </Icon>
  );
}

/** Four shelves of words. */
export function LibraryIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" />
    </Icon>
  );
}

/** Two sliders. */
export function SettingsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 7h9M19 7h1M4 17h3M13 17h7" />
      <path d="M13.500 4.500h5v5h-5zM7.500 14.500h5v5h-5z" />
    </Icon>
  );
}

/** An open book. */
export function ReaderIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 6.500C10.500 5 8 4.500 4 4.500v13c4 0 6.500.500 8 2 1.500-1.500 4-2 8-2v-13c-4 0-6.500.500-8 2zM12 6.500v13" />
    </Icon>
  );
}

/** A flag on its pole: report a problem. */
export function FlagIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 21V4M5 4h13l-2.500 4.500L18 13H5" />
    </Icon>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500z" />
    </Icon>
  );
}

export function SunIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 8h8v8H8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" />
    </Icon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Icon>
  );
}

/** Three marks in a row: more options. */
export function MoreIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 11h2v2H5zM11 11h2v2h-2zM17 11h2v2h-2z" />
    </Icon>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 6l6 6-6 6" />
    </Icon>
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15 6l-6 6 6 6" />
    </Icon>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 9l6 6 6-6" />
    </Icon>
  );
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Icon>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 12.500l4.500 4.500L19 7.500" />
    </Icon>
  );
}

/** Three bars of different heights: progress. */
export function ProgressIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 20v-6M12 20V6M19 20v-9" />
    </Icon>
  );
}

/** A card of text with a tail: a lesson. */
export function LessonIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 5h16v11H9.500L5.500 19.500V16H4zM8 9h8M8 12h5" />
    </Icon>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4h12v12H4zM16 16l4.500 4.500" />
    </Icon>
  );
}

/** A speaker with two waves: hear it. */
export function SpeakerIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 9.500v5h3.500L12 18V6L7.500 9.500zM15.500 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11" />
    </Icon>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.500 11h11v9h-11zM8.500 11V8a3.500 3.500 0 0 1 7 0v3" />
    </Icon>
  );
}

export function InfoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4h16v16H4zM12 11v6M12 7v1" />
    </Icon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  );
}

/** A checkpoint on the trail: a milestone set in the ground, with two lines cut in it. */
export function CheckpointIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 21V9a5 5 0 0 1 10 0v12zM4 21h16M10 12h4M10 16h4" />
    </Icon>
  );
}

/** A signpost with two arms: grammar points the way. */
export function GrammarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3v18M12 5h6l2 2-2 2h-6zM12 11H6l-2 2 2 2h6z" />
    </Icon>
  );
}

/** Every icon by name, for the dev sheet and the tests. */
export const ICONS = {
  home: HomeIcon,
  trail: TrailIcon,
  library: LibraryIcon,
  settings: SettingsIcon,
  reader: ReaderIcon,
  flag: FlagIcon,
  moon: MoonIcon,
  sun: SunIcon,
  close: CloseIcon,
  more: MoreIcon,
  chevronRight: ChevronRightIcon,
  chevronLeft: ChevronLeftIcon,
  chevronDown: ChevronDownIcon,
  arrowRight: ArrowRightIcon,
  check: CheckIcon,
  progress: ProgressIcon,
  lesson: LessonIcon,
  search: SearchIcon,
  speaker: SpeakerIcon,
  lock: LockIcon,
  info: InfoIcon,
  plus: PlusIcon,
  checkpoint: CheckpointIcon,
  grammar: GrammarIcon,
} as const;

export type IconName = keyof typeof ICONS;

/** The design file each icon is drawn from (app/src/art/icons/<file>.svg). Plus has none. */
export const ICON_FILES: Readonly<Partial<Record<IconName, string>>> = {
  home: "home",
  trail: "trail",
  library: "library",
  settings: "settings",
  reader: "reader",
  flag: "report",
  moon: "moon",
  sun: "sun",
  close: "x",
  more: "more",
  chevronRight: "chevron-right",
  chevronLeft: "chevron-left",
  chevronDown: "chevron-down",
  arrowRight: "arrow-right",
  check: "check",
  progress: "progress",
  lesson: "lesson",
  search: "search",
  speaker: "audio",
  lock: "lock",
  info: "info",
  checkpoint: "checkpoint",
  grammar: "grammar",
};
