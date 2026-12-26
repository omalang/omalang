/**
 * The trail uses a 390-unit width, with y increasing down from the
 * top of the trail. The screen scales the drawing to its width; text keeps
 * its size, so labels are measured and the rows make room for them.
 *
 * The trail climbs.
 * The design drew it running down the page; the same pieces, with the same
 * spacing, now run up it. Top to bottom on the screen: the lake after the
 * next as a marker, the next lake (its inlet, at the bottom of the picture,
 * is where the path arrives), a step for each lesson still to go, the one
 * the learner is on, the lessons done since the last lake, and that lake at
 * the foot, the path leaving from behind its far shore. Steps are indexed in
 * the order they are walked, so step 0 is the lowest one and y falls as it
 * goes on.
 */

export const TRAIL_WIDTH = 390;
/** The square looks' lake, not shown: its box (220 x 70 at x 10) still places their squares. The label column beside it. */
export const VIGNETTE = { x: 10, width: 220, height: 69.9 } as const;
export const LAKE_LABEL_X = 240;
/** The marker of the lake after the next (48 x 24), its label, and the gap the dotted way crosses to the lake below it. */
export const MARKER = { x: 30, width: 48, height: 24, labelX: 88, labelDy: 2, gap: 56 } as const;

/** Step centres in the order they are walked; the design's five, then more of the same. */
const MEANDER = [92, 136, 104, 144, 112, 140, 98, 134, 108, 146, 96, 138];
/** Curve handles between steps, as the design draws them (dx, dy along the way on). */
const TURNS = [
  { c1: [6, 22], c2: [-4, -20] },
  { c1: [4, 22], c2: [0, -22] },
  { c1: [0, 24], c2: [-2, -20] },
  { c1: [2, 22], c2: [0, -20] },
] as const;
const STEP = 88;
/**
 * Where the path leaves the reached lake (behind its far shore, the ridge and
 * trees along the top of the picture) and where it meets the next one (the
 * inlet at the foot of the picture, between the two near shores).
 */
const EXIT = { dx: 100, dy: 8 };
export const ENTRY = { dx: 112, dy: 64 } as const;
/** From the topmost step up to the next lake's foot, and from the lowest step down to the reached lake's top. */
const TO_NEXT = 80;
const FROM_LAST = 64;

/** A lake's picture, where the path leaves and meets it, and its label's top below the picture's. */
export interface LakeShape {
  readonly x: number;
  readonly width: number;
  readonly height: number;
  readonly exit: { readonly dx: number; readonly dy: number };
  readonly entry: { readonly dx: number; readonly dy: number };
  readonly labelDy: number;
  /** From the next lake's label down to the middle of the row below, at least: half that row's square or motif. */
  readonly rowBelow: number;
}
export const SQUARE_LOOKS_LAKE: LakeShape = { ...VIGNETTE, exit: EXIT, entry: ENTRY, labelDy: 8, rowBelow: 0 };
/** Storybook's lake runs from edge to edge, and the checkpoint lies on its near shore. */
export const STORYBOOK_LAKE: LakeShape = {
  x: 0, width: TRAIL_WIDTH, height: 124, exit: { dx: 110, dy: 14 }, entry: { dx: 122, dy: 110 }, labelDy: 54, rowBelow: 22,
};
/**
 * A label's top above its step's centre, and its gap from the one before: the
 * name just above the middle of its square, the second line just below it.
 */
const LABEL_TOP = { done: 22, current: 22, ahead: 0 } as const;
const AHEAD_LABEL_TOP = 22;
const LABEL_GAP = 4;
/** Room below the drawing. */
const BOTTOM = 16;

export type StepKind = keyof typeof LABEL_TOP;

export interface TrailShape {
  readonly last: boolean;
  readonly done: number;
  readonly current: boolean;
  readonly ahead: number;
  readonly aheadLabels?: readonly boolean[];
  readonly next: boolean;
  readonly later: boolean;
}

/** Label heights in frame units, by key: "last", "next", "later", "step:<i>". */
export type LabelHeights = Readonly<Record<string, number | undefined>>;

/** Before the first measurement: the design's own labels. */
export const ESTIMATED_LABEL_HEIGHTS = { last: 94, next: 82, done: 20, current: 38 } as const;

export interface TrailPoint {
  readonly x: number;
  readonly y: number;
}

export interface TrailStep extends TrailPoint {
  readonly kind: StepKind;
  /** The label's top-left, when the step has one. */
  readonly label: TrailPoint | null;
}

export interface TrailLayout {
  readonly height: number;
  /** The reached lake at the foot of the stretch: the vignette's top-left. */
  readonly last: TrailPoint | null;
  /** In the order walked: the first is the lowest. */
  readonly steps: readonly TrailStep[];
  readonly next: TrailPoint | null;
  /** The marker's top-left, above the next lake. */
  readonly later: TrailPoint | null;
  /** The footpath from the reached lake up to the next one. */
  readonly ribbon: string;
  /** The walked part, lake blue: up to the current lesson. */
  readonly walked: string;
  /** The part ahead, dotted: from the current lesson up to the next lake. */
  readonly remaining: string;
  /** The faint dotted way on, up from the next lake to the one after it. */
  readonly onward: string;
  /** The same way for the square looks, which draw no lake: it leaves from the middle of the next checkpoint's square. */
  readonly onwardFromSquare: string;
}

const n = (value: number) => Math.round(value * 100) / 100;
const curve = (c1: TrailPoint, c2: TrailPoint, b: TrailPoint) => `C${n(c1.x)} ${n(c1.y)} ${n(c2.x)} ${n(c2.y)} ${n(b.x)} ${n(b.y)}`;

/** The curve from one point of the path to the next one up. Handles run along the way on, so upward. */
function leg(from: TrailPoint, to: TrailPoint, kind: "exit" | "turn" | "entry" | "direct", turn: number): string {
  const at = (p: TrailPoint, dx: number, dy: number): TrailPoint => ({ x: p.x + dx, y: p.y - dy });
  if (kind === "exit") return curve(at(from, -6, 20), at(to, -6, -18), to);
  if (kind === "entry") return curve(at(from, 0, 16), at(to, 0, -14), to);
  if (kind === "direct") return curve(at(from, -6, 20), at(to, 0, -14), to);
  const t = TURNS[turn % TURNS.length];
  return curve(at(from, t.c1[0], t.c1[1]), at(to, t.c2[0], t.c2[1]), to);
}

/** A path through points: [lake exit?, ...steps, lake entry?]. */
function pathThrough(points: readonly { point: TrailPoint; role: "exit" | "step" | "entry"; turn: number }[]): string {
  if (points.length < 2) return "";
  let d = `M${n(points[0].point.x)} ${n(points[0].point.y)}`;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1], to = points[i];
    const kind = from.role === "exit" && to.role === "entry" ? "direct"
      : from.role === "exit" ? "exit"
      : to.role === "entry" ? "entry"
      : "turn";
    d += leg(from.point, to.point, kind, from.turn);
  }
  return d;
}

export function trailLayout(shape: TrailShape, measured: LabelHeights = {}, lake: LakeShape = SQUARE_LOOKS_LAKE): TrailLayout {
  const height = (key: string, fallback: number) => measured[key] ?? fallback;
  const kinds: StepKind[] = [
    ...Array<StepKind>(shape.done).fill("done"),
    ...(shape.current ? (["current"] as StepKind[]) : []),
    ...Array<StepKind>(shape.ahead).fill("ahead"),
  ];
  const aheadStart = shape.done + (shape.current ? 1 : 0);
  const labelled = (i: number) => kinds[i] !== "ahead" || shape.aheadLabels?.[i - aheadStart] === true;
  const labelHeight = (i: number) =>
    !labelled(i) ? 0 : height(`step:${i}`, kinds[i] === "current" ? ESTIMATED_LABEL_HEIGHTS.current : ESTIMATED_LABEL_HEIGHTS.done);

  // Top of the page first: the lake after the next, then the next lake.
  const later = shape.next && shape.later ? { x: MARKER.x, y: 0 } : null;
  // At large text sizes the later checkpoint can wrap beyond the marker gap.
  const nextY = later ? Math.max(MARKER.height + MARKER.gap, MARKER.labelDy + height("later", 0) + LABEL_GAP) : 0;
  const next = shape.next ? { x: lake.x, y: nextY } : null;
  let bottom = later ? later.y + MARKER.height : 0;
  if (next) bottom = Math.max(bottom, next.y + lake.height, next.y + lake.labelDy + height("next", ESTIMATED_LABEL_HEIGHTS.next));

  // The steps, the furthest first, each below the one before and clear of its label.
  const steps: TrailStep[] = new Array(kinds.length);
  let y = 0;
  for (let i = kinds.length - 1; i >= 0; i--) {
    const kind = kinds[i];
    const top = kind === "ahead" && labelled(i) ? AHEAD_LABEL_TOP : LABEL_TOP[kind];
    if (i === kinds.length - 1) {
      y = next ? Math.max(next.y + lake.height + TO_NEXT, bottom + LABEL_GAP + Math.max(top, lake.rowBelow)) : Math.max(top, 11) + 2;
    } else {
      y = Math.max(y + STEP, bottom + LABEL_GAP + top);
    }
    const x = MEANDER[i % MEANDER.length];
    const label = !labelled(i) ? null : { x: x + (kind === "current" ? 48 : 40), y: y - top };
    steps[i] = { x, y, kind, label };
    if (label) bottom = Math.max(bottom, label.y + labelHeight(i));
    else bottom = Math.max(bottom, y + 6);
  }

  // The reached lake at the foot, its label clear of the lowest step's.
  const lowest = steps[0];
  let last: TrailPoint | null = null;
  if (shape.last) {
    last = { x: lake.x, y: Math.max(lowest ? lowest.y + FROM_LAST : 0, bottom + LABEL_GAP - 8) };
    bottom = Math.max(bottom, last.y + lake.height, last.y + lake.labelDy + height("last", ESTIMATED_LABEL_HEIGHTS.last));
  }

  const exit = last ? { x: last.x + lake.exit.dx, y: last.y + lake.exit.dy } : null;
  const entry = next ? { x: next.x + lake.entry.dx, y: next.y + lake.entry.dy } : null;
  const route = [
    ...(exit ? [{ point: exit, role: "exit" as const, turn: 0 }] : []),
    ...steps.map((step, i) => ({ point: step as TrailPoint, role: "step" as const, turn: i })),
    ...(entry ? [{ point: entry, role: "entry" as const, turn: 0 }] : []),
  ];
  // The walked part ends at the current lesson (or the last one done).
  const here = steps.findIndex((step) => step.kind === "current");
  const walkedEnd = (exit ? 1 : 0) + (here >= 0 ? here : shape.done - 1);
  const walked = walkedEnd >= 1 ? pathThrough(route.slice(0, walkedEnd + 1)) : "";
  const remaining = pathThrough(route.slice(Math.max(0, walkedEnd)));
  // On from the lake's far shore, up to the marker.
  const wayOn = next && later
    ? `${n(next.x + 100)} ${n(next.y - 2)}C${n(next.x + 92)} ${n(next.y - 26)} ${n(later.x + 42)} ${n(later.y + MARKER.height + 24)} ${n(later.x + 32)} ${n(later.y + MARKER.height + 2)}`
    : "";
  const onward = wayOn && `M${wayOn}`;
  // The square stands at the inlet, below that shore: from its middle to where the way above begins, then the same way.
  const onwardFromSquare = next && entry && wayOn
    ? `M${n(entry.x)} ${n(entry.y)}C${n(entry.x)} ${n(entry.y - 26)} ${n(next.x + 106)} ${n(next.y + 16)} ${wayOn}`
    : "";

  return {
    height: Math.ceil(bottom + BOTTOM),
    last,
    steps,
    next,
    later,
    ribbon: pathThrough(route),
    walked,
    remaining,
    onward,
    onwardFromSquare,
  };
}

/**
 * Motifs: small drawings of the course language's place on the trail, as the
 * design draws them: one at the
 * end of every other row, three in all, the first on the row of the lesson
 * the learner is on. A row's end is the right edge of the trail, level with
 * the row's step; the row's label stops short of it (`room`). Rows ahead of
 * the learner come first, then every other row behind.
 */
const MOTIF_SIZE = 40;
/** From the trail's right edge to the motif: what a label keeps (lakeTrail.module.css, .label). */
const MOTIF_EDGE = 12;
/** Between a row's label and its motif. */
const MOTIF_GAP = 12;
export const MOTIF = {
  size: MOTIF_SIZE,
  count: 3,
  /** Every other row. */
  every: 2,
  /** The motif's centre. */
  x: TRAIL_WIDTH - MOTIF_EDGE - MOTIF_SIZE / 2,
  /** What a label on a motif's row leaves free at the right: edge, motif and gap. */
  room: MOTIF_EDGE + MOTIF_SIZE + MOTIF_GAP,
} as const;

export interface TrailMotif extends TrailPoint {
  /** 1 to 3: which of the language's three motifs. */
  readonly n: 1 | 2 | 3;
  /** The index of the step whose row it ends. */
  readonly step: number;
}

export function trailMotifs(steps: readonly TrailStep[]): TrailMotif[] {
  const here = steps.findIndex((step) => step.kind === "current");
  const from = here === -1 ? 0 : here;
  const rows: number[] = [];
  for (let i = from; i < steps.length; i += MOTIF.every) rows.push(i);
  for (let i = from - MOTIF.every; i >= 0; i -= MOTIF.every) rows.push(i);
  return rows
    .slice(0, MOTIF.count)
    .map((step, i) => ({ x: MOTIF.x, y: steps[step].y, n: (i + 1) as 1 | 2 | 3, step }));
}
