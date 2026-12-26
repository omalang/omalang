import type { Lake, LakeUnlock } from "@/lib/lakeSchedule";

/**
 * What a lake opens, as an emblem (tokens-v4 §7.3, Lake Sheet "Unlock
 * emblems"): the three features, the nine topic pathways by id, and the
 * pennant of a reward lake, which opens nothing new.
 */
export const UNLOCK_EMBLEM_KINDS = [
  "grammar", // signpost (viitta)
  "sentences", // stepping stones
  "reader", // open book
  "personal_background", // kuksa: Me & Everyday Life
  "work", // axe and block: Work & Working Life
  "society", // town houses: Society & Life in Finland
  "health_wellbeing", // sauna bucket and ladle: Health & Wellbeing
  "home_housing", // sofa: Home & Living
  "travel", // compass: Travel & Mobility
  "shops_services", // birch-bark basket: Shopping & Services
  "culture", // kantele: Culture & Free Time
  "environment", // blueberry sprig: Environment & Nature
  "reward", // pennant (viiri): a reward lake
] as const;

export type UnlockEmblemKind = (typeof UNLOCK_EMBLEM_KINDS)[number];

const FEATURE_KINDS: Readonly<Record<string, UnlockEmblemKind>> = {
  "feature:grammar": "grammar",
  "feature:sentences": "sentences",
  "feature:reader": "reader",
};

const PATHWAY_KINDS = new Set<string>(
  UNLOCK_EMBLEM_KINDS.filter((kind) => !["grammar", "sentences", "reader", "reward"].includes(kind))
);

export function isUnlockEmblemKind(value: string): value is UnlockEmblemKind {
  return (UNLOCK_EMBLEM_KINDS as readonly string[]).includes(value);
}

/**
 * The emblem for one unlock id ("feature:grammar", "pathway:work"), or null
 * for one without an emblem: an unknown id never borrows another's picture.
 */
export function emblemKindForUnlock(unlock: LakeUnlock | string): UnlockEmblemKind | null {
  const feature = FEATURE_KINDS[unlock];
  if (feature) return feature;
  if (unlock.startsWith("pathway:")) {
    const id = unlock.slice("pathway:".length);
    return PATHWAY_KINDS.has(id) ? (id as UnlockEmblemKind) : null;
  }
  return null;
}

/**
 * The emblems of a lake, in its unlock order. A lake that opens nothing (a
 * reward lake, the final lake) shows the pennant.
 */
export function emblemKindsForLake(lake: Pick<Lake, "unlocks">): UnlockEmblemKind[] {
  if (lake.unlocks.length === 0) return ["reward"];
  return lake.unlocks.map(emblemKindForUnlock).filter((kind): kind is UnlockEmblemKind => kind !== null);
}
