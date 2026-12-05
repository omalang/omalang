export const ACTIVITY_KINDS = [
  "people",
  "food",
  "lesson",
  "flashcards",
  "grammar",
  "reader",
  "review",
  "checkpoint",
] as const;

export type ActivityKind = typeof ACTIVITY_KINDS[number];

export type GlyphShape =
  | { readonly tag: "path"; readonly d: string }
  | {
      readonly tag: "circle";
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
    }
  | {
      readonly tag: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx: number;
    };

export const GLYPH_VIEWBOX = "0 0 52 52";
export const BADGE_VIEWBOX = "0 0 24 24";

export const GLYPH_PATHS = {
  people: [
    { tag: "circle", cx: 20, cy: 17, r: 7 },
    { tag: "path", d: "M8 43v-7c0-7 5-11 12-11s12 4 12 11v7" },
    { tag: "path", d: "M35 10a7 7 0 0 1 0 14m3 5c5 2 7 6 7 12v2" },
  ],
  food: [
    { tag: "path", d: "M9 8v14c0 5 10 5 10 0V8M14 8v36M39 44V8c-8 3-11 13-10 20h10" },
  ],
  lesson: [
    { tag: "path", d: "M9 10h34v24H25L14 43v-9H9Z" },
    { tag: "path", d: "M17 19h18M17 26h11" },
  ],
  flashcards: [
    { tag: "rect", x: 8, y: 8, width: 29, height: 31, rx: 4 },
    { tag: "rect", x: 15, y: 14, width: 29, height: 31, rx: 4 },
    { tag: "path", d: "M22 24h15M22 32h10" },
  ],
  grammar: [
    { tag: "path", d: "M26 13c-7-5-13-5-19-3v30c7-2 13-2 19 3 6-5 12-5 19-3V10c-6-2-12-2-19 3Zm0 0v30M13 18h7M13 25h7M33 18h6M33 25h6" },
  ],
  reader: [
    { tag: "path", d: "M26 13c-7-5-13-5-19-3v30c7-2 13-2 19 3 6-5 12-5 19-3V10c-6-2-12-2-19 3Zm0 0v30" },
  ],
  review: [
    { tag: "path", d: "M14 18a16 16 0 1 1-3 17M14 8v10H4" },
  ],
  checkpoint: [
    { tag: "path", d: "M16 44V19a10 10 0 0 1 20 0v25Z" },
    { tag: "path", d: "M8 44h36" },
    { tag: "path", d: "M22 26h8M22 35h8" },
  ],
} as const satisfies Record<ActivityKind, readonly GlyphShape[]>;

export const BADGE_PATHS = {
  check: [
    { tag: "path", d: "m5 12 5 5 9-10" },
  ],
  arrow: [
    { tag: "path", d: "M5 12h13M13 6l6 6-6 6" },
  ],
  lock: [
    { tag: "rect", x: 6, y: 11, width: 12, height: 9, rx: 2 },
    { tag: "path", d: "M9 11V8a3 3 0 0 1 6 0v3" },
  ],
} as const satisfies Record<"check" | "arrow" | "lock", readonly GlyphShape[]>;
