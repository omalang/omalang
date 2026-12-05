/**
 * Theme -> icon mapping for the Turn-7b tree path ( late ruling:
 * "circular icon based"). Deterministic keyword match over the lesson's
 * theme key (fallback: its title), so every lesson in a ~178-theme
 * curriculum gets a topical glyph without hand-curating per theme. The
 * icon set mirrors the design mock's stroke language: 24-viewBox, stroke-2,
 * round caps, currentColor.
 */

const STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** Icon bodies (inside a 24x24 viewBox). Order matters below — first
 *  matching rule wins, so specific domains precede generic ones. */
const ICONS: Record<string, React.ReactNode> = {
  chat: (
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2s0-2 1.5-2h2a4 4 0 0 0 4-4c0-5-4-10-9-10z" />
      <circle cx="8" cy="10" r="1" fill="currentColor" />
      <circle cx="12" cy="7.5" r="1" fill="currentColor" />
      <circle cx="16" cy="10" r="1" fill="currentColor" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M4 20c0-3 2-5 5-5s5 2 5 5" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M15.5 15.2c2.5 0 4 1.8 4 4" />
    </>
  ),
  home: (
    <>
      <path d="M3 11l9-7 9 7" />
      <path d="M5 10v10h14V10" />
    </>
  ),
  face: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8" />
      <circle cx="9" cy="10" r="1" fill="currentColor" />
      <circle cx="15" cy="10" r="1" fill="currentColor" />
    </>
  ),
  coin: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v8M9.5 10.5h3.5a1.75 1.75 0 1 1 0 3.5H9.5" />
    </>
  ),
  cup: (
    <>
      <path d="M5 8h12v3a6 6 0 0 1-12 0z" />
      <path d="M17 9h2a2 2 0 0 1 0 4h-2.3" />
      <path d="M8 3.5c0 1 1 1 1 2M12 3.5c0 1 1 1 1 2" />
    </>
  ),
  plane: (
    <path d="M10.5 13.5 3 11l1.5-1.5L10 10l4-5.5L16 3l-.5 3.5 4.5 1 1.5 1.5-6 1.5-1 5.5-2 2-1-4.5-3 2z" />
  ),
  hash: <path d="M9 4L7 20M17 4l-2 16M4 9h17M3 15h17" />,
  paw: (
    <>
      <circle cx="7" cy="9" r="1.6" />
      <circle cx="11" cy="6.5" r="1.6" />
      <circle cx="15.5" cy="7.5" r="1.6" />
      <circle cx="18" cy="11.5" r="1.6" />
      <path d="M7.5 17.5c0-2.5 2-5 5-5s5 2.5 5 5-2.2 3-5 3-5-.5-5-3z" />
    </>
  ),
  heart: (
    <path d="M12 20s-7-4.5-9-9c-1.2-2.8.6-6 3.7-6 2 0 3.5 1.2 4.3 2.6h2C13.8 6.2 15.3 5 17.3 5c3.1 0 4.9 3.2 3.7 6-2 4.5-9 9-9 9z" />
  ),
  cloud: (
    <path d="M6 18a4 4 0 0 1-.5-8A6 6 0 0 1 17 8.5 4.5 4.5 0 0 1 17 18z" />
  ),
  leaf: (
    <>
      <path d="M5 20c0-9 5-14 14-15 1 9-4 14-13 14" />
      <path d="M5 20c3-5 7-9 11-11" />
    </>
  ),
  briefcase: (
    <>
      <rect x="4" y="8" width="16" height="11" rx="2" />
      <path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M4 13h16" />
    </>
  ),
  shirt: (
    <path d="M8 4 4.5 7.5 7 10v10h10V10l2.5-2.5L16 4l-2 2h-4z" />
  ),
  book: (
    <>
      <path d="M5 4.5h4.5A2.5 2.5 0 0 1 12 7v13a2 2 0 0 0-2-1.5H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1Z" />
      <path d="M19 4.5h-4.5A2.5 2.5 0 0 0 12 7v13a2 2 0 0 1 2-1.5h5a1 1 0 0 0 1-1V5.5a1 1 0 0 0-1-1Z" />
    </>
  ),
  landmark: (
    <>
      <path d="M3 9l9-5 9 5" />
      <path d="M5 9v8M9.5 9v8M14.5 9v8M19 9v8M3 20h18" />
    </>
  ),
  bolt: <path d="M13 3 5 13.5h5L10.5 21 19 10.5h-5z" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.7 2.6 4 5.6 4 9s-1.3 6.4-4 9c-2.7-2.6-4-5.6-4-9s1.3-6.4 4-9z" />
    </>
  ),
  music: (
    <>
      <path d="M9 18V6l10-2v12" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="16.5" cy="16" r="2.5" />
    </>
  ),
  flask: (
    <>
      <path d="M10 3v6L4.5 18a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 9V3" />
      <path d="M8.5 3h7M7.5 14.5h9" />
    </>
  ),
  wrench: (
    <path d="M14.5 6.5a4 4 0 0 0-5.6 4.6L4 16l-1 4 4-1 4.9-4.9a4 4 0 0 0 4.6-5.6L13 12l-1-1z" />
  ),
  car: (
    <>
      <path d="M5 15l1.5-5A2 2 0 0 1 8.4 8.5h7.2a2 2 0 0 1 1.9 1.5L19 15" />
      <rect x="4" y="14" width="16" height="4.5" rx="1.5" />
      <circle cx="7.5" cy="18.5" r="1" fill="currentColor" />
      <circle cx="16.5" cy="18.5" r="1" fill="currentColor" />
    </>
  ),
  sparkle: (
    <path d="M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8z" />
  ),
  star: (
    <path
      d="M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6-5.4-2.9-5.4 2.9 1.1-6L3.2 9.4l6.1-.8z"
      fill="currentColor"
      stroke="none"
    />
  ),
  lantern: (
    <>
      <path d="M9 3h6M8 7h8l1.5 13h-11z" />
      <path d="M9 7c0-2 1.2-3 3-3s3 1 3 3M9 11h6v6H9z" />
      <path d="M12 12.5v3" />
    </>
  ),
};

/** First match wins; keys are tested against `theme` then `title`,
 *  lowercased. Specific before generic. */
const RULES: [RegExp, keyof typeof ICONS][] = [
  [/foundations?/, "lantern"],
  [/greeting|phrase|convers|polite|courtesy|small_talk/, "chat"],
  [/time|date|calendar|week|month|season|day/, "clock"],
  [/colou?r/, "palette"],
  [/family|people|person|relation|friend/, "people"],
  [/home|house|room|furnit|kitchen|household/, "home"],
  [/emotion|feeling|mood|personality|character/, "face"],
  [/money|financ|tax|econom|shop|commerce|bank|price/, "coin"],
  [/food|drink|meal|eat|cook|fruit|vegetable|restaurant/, "cup"],
  [/travel|holiday|airport|tourism/, "plane"],
  [/transport|vehicle|traffic|driving|road/, "car"],
  [/number|quantit|measure|math|count/, "hash"],
  [/animal|pet|bird|fish|insect|wildlife/, "paw"],
  [/body|health|medic|illness|doctor|hygiene|anatomy/, "heart"],
  [/weather|climate|sky|astro/, "cloud"],
  [/nature|plant|tree|flower|environment|geograph|landscape/, "leaf"],
  [/work|job|profession|business|office|career|industry/, "briefcase"],
  [/cloth|fashion|wear|dress/, "shirt"],
  [/language|grammar|school|educat|study|read|writ|book/, "book"],
  [/politic|government|law|legal|society|justice|military|war|crime/, "landmark"],
  [/verb|action|motion|activit/, "bolt"],
  [/countr|city|world|nation|place|direction|location/, "globe"],
  [/music|art|entertain|hobby|hobbies|sport|game|culture|media|film/, "music"],
  [/science|technolog|computer|internet|energy|physic|chemi/, "flask"],
  [/tool|material|build|construct|repair|object/, "wrench"],
];

/** Pathway ids map explicitly; the regex below is for lesson themes. */
const PATHWAY_ICONS: Readonly<Record<string, keyof typeof ICONS>> = {
  foundations: "lantern",
  personal_background: "people",
  home_housing: "home",
  shops_services: "coin",
  travel: "plane",
  health_wellbeing: "heart",
  work: "briefcase",
  society: "landmark",
  environment: "leaf",
  culture: "music",
};

export function themeIconKey(theme: string, title?: string): string {
  const pathwayIcon = PATHWAY_ICONS[theme];
  if (pathwayIcon) return pathwayIcon;
  const hay = `${theme} ${title ?? ""}`.toLowerCase();
  for (const [re, key] of RULES) {
    if (re.test(hay)) return key;
  }
  return "sparkle";
}

/** Topical glyph for a lesson/unit. `icon` accepts a precomputed key (the
 *  milestone star uses "star" directly); otherwise pass theme/title. */
export function ThemeIcon({
  theme,
  title,
  icon,
  size = 20,
}: {
  theme?: string;
  title?: string;
  icon?: string;
  size?: number;
}) {
  const key = icon ?? themeIconKey(theme ?? "", title);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...STROKE} aria-hidden>
      {ICONS[key] ?? ICONS.sparkle}
    </svg>
  );
}
