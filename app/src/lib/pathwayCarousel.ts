export interface PathwayIdentity {
  readonly id: string;
  readonly label: string;
}

export interface PathwayCarouselWindow<T extends PathwayIdentity> {
  readonly previous: T;
  readonly selected: T;
  readonly next: T;
}

export interface ClimbingStage<T> {
  readonly number: number;
  readonly lessons: T[];
}

const SHORT_LABELS: Readonly<Record<string, string>> = {
  personal_background: "Me",
  home_housing: "Home",
  shops_services: "Shopping",
  culture: "Culture",
  travel: "Travel",
  health_wellbeing: "Health",
  work: "Work",
  environment: "Nature",
  society: "Society",
  foundations: "Foundations",
};

export const PATHWAY_STAGE_SIZE = 10;

export function shouldShowPathwayRail(pathwayCount: number): boolean {
  return pathwayCount > 1;
}

export const PATHWAY_IDENTITY_COLORS = {
  personal_background: { main: "#597887", shadow: "#405A65" },
  home_housing: { main: "#5B8C4E", shadow: "#446B3A" },
  shops_services: { main: "#B9743C", shadow: "#8C552D" },
  culture: { main: "#9A6688", shadow: "#744B66" },
  travel: { main: "#3F8390", shadow: "#2E626C" },
  health_wellbeing: { main: "#A8585F", shadow: "#7D4046" },
  work: { main: "#607187", shadow: "#465467" },
  environment: { main: "#738D4E", shadow: "#566A39" },
  society: { main: "#7D6A9E", shadow: "#5F4F7C" },
  foundations: { main: "#F2C97E", shadow: "#B58D48" },
} as const satisfies Readonly<
  Record<string, { readonly main: string; readonly shadow: string }>
>;

export function pathwayChipLabel(pathway: PathwayIdentity): string {
  return SHORT_LABELS[pathway.id] ?? pathway.label.split(" & ")[0];
}

export function resolvePathwaySelection<T extends PathwayIdentity>(
  pathways: readonly T[],
  requestedId: string | null
): string | null {
  if (pathways.length === 0) return null;
  return pathways.some(({ id }) => id === requestedId)
    ? requestedId
    : pathways[0].id;
}

export function pathwaySelectionFromSearch<T extends PathwayIdentity>(
  pathways: readonly T[],
  search: string
): string | null {
  const params = new URLSearchParams(search);
  const keys = [...params.keys()];
  const values = params.getAll("p");
  const requestedId =
    keys.every((key) => key === "p") && values.length === 1
      ? values[0]
      : null;
  return resolvePathwaySelection(pathways, requestedId);
}

export function getPathwayCarouselWindow<T extends PathwayIdentity>(
  pathways: readonly T[],
  selectedId: string | null
): PathwayCarouselWindow<T> | null {
  const resolved = resolvePathwaySelection(pathways, selectedId);
  if (!resolved) return null;
  const selectedIndex = pathways.findIndex(({ id }) => id === resolved);
  return {
    previous: pathways[(selectedIndex - 1 + pathways.length) % pathways.length],
    selected: pathways[selectedIndex],
    next: pathways[(selectedIndex + 1) % pathways.length],
  };
}

/** Reviewed order becomes ten-step stages; visual order is summit first. */
export function buildClimbingStages<T>(lessons: readonly T[]): ClimbingStage<T>[] {
  const stages: ClimbingStage<T>[] = [];
  for (let start = 0; start < lessons.length; start += PATHWAY_STAGE_SIZE) {
    stages.push({
      number: Math.floor(start / PATHWAY_STAGE_SIZE) + 1,
      lessons: lessons.slice(start, start + PATHWAY_STAGE_SIZE),
    });
  }
  return stages.reverse();
}
