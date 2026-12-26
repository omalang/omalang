import type { LanguageCode } from "./content";
import { accountOwnedStorageKey, getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import type { PathwayIdentity } from "./pathwayCarousel";

export interface PathwayLocation {
  lessonId: string;
  stage: number;
  view: "trail" | "lessons";
  scrollTop: number;
  /** Offset is a fraction of the viewport, so resized text and screens can restore it. */
  anchor?: { lessonId: string; offset: number };
  positions?: Partial<Record<"trail" | "lessons", {scrollTop:number;anchor?:{lessonId:string;offset:number}}>>;
}
export interface PathwayNavigationMemory {
  schema: 1;
  contentVersion: string;
  activePathwayId: string;
  locations: Record<string, PathwayLocation>;
}
type PathwayStorage = Pick<Storage, "getItem" | "setItem">;
const PATHWAY_ID = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_MEMORY_LENGTH = 65_536;

export function pathwayNavigationKey(language: LanguageCode): string {
  return accountOwnedStorageKey("polku-pathway-navigation:v1:" + PRODUCT.id + ":" + language);
}

export function pathwayNavigationStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; }
  catch { return null; }
}

export function resolvePathwayEntry(
  pathways: readonly PathwayIdentity[],
  search: string,
  rememberedId: string | null,
): string | null {
  const ids = new Set(pathways.map(pathway => pathway.id));
  const explicit = new URLSearchParams(search).getAll("p");
  if (explicit.length === 1 && ids.has(explicit[0])) return explicit[0];
  if (rememberedId && ids.has(rememberedId)) return rememberedId;
  return ids.has("foundations") ? "foundations" : pathways[0]?.id ?? null;
}

/** Keep the latest explicit lesson beneath its sheet in browser history.
 * A successor is a real browsing choice: preserve the preceding destination,
 * turn the current sheet entry into the new destination, then open its layer.
 */
export function writePathwayLessonHistory(
  history: Pick<History, "state" | "replaceState" | "pushState">,
  currentHref: string,
  nextHref: string,
): void {
  if (history.state?.polkuPathwaySheet === "lesson" && currentHref !== nextHref) {
    const { polkuPathwaySheet: _sheet, ...destinationState } = history.state;
    history.replaceState(destinationState, "", nextHref);
    history.pushState({ ...destinationState, polkuPathwaySheet: "lesson" }, "", nextHref);
  } else {
    history.replaceState(history.state, "", nextHref);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function location(value: unknown): value is PathwayLocation {
  if (!record(value)) return false;
  return typeof value.lessonId === "string" &&
    value.lessonId.length > 0 && value.lessonId.length <= 512 &&
    !CONTROL.test(value.lessonId) &&
    Number.isInteger(value.stage) && (value.stage as number) >= 1 &&
    (value.stage as number) <= 1_000_000 &&
    (value.view === "trail" || value.view === "lessons") &&
    typeof value.scrollTop === "number" && Number.isFinite(value.scrollTop) &&
    value.scrollTop >= 0 && value.scrollTop <= 10_000_000;
}

function anchor(value: unknown): value is NonNullable<PathwayLocation["anchor"]> {
  return record(value) && typeof value.lessonId === "string" &&
    value.lessonId.length > 0 && value.lessonId.length <= 512 && !CONTROL.test(value.lessonId) &&
    typeof value.offset === "number" && Number.isFinite(value.offset) && value.offset >= -2 && value.offset <= 3;
}

function positions(value: unknown): PathwayLocation["positions"] {
  if (!record(value)) return undefined;
  const entries = (["trail","lessons"] as const).flatMap(view => {
    const entry=value[view];
    if (!record(entry) || typeof entry.scrollTop!=="number" || !Number.isFinite(entry.scrollTop) || entry.scrollTop<0 || entry.scrollTop>10_000_000) return [];
    return [[view,{scrollTop:entry.scrollTop,...(anchor(entry.anchor)?{anchor:{lessonId:entry.anchor.lessonId,offset:entry.anchor.offset}}:{})}]] as const;
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function parseMemory(value: unknown, contentVersion: string): PathwayNavigationMemory | null {
  if (!record(value) || value.schema !== 1 || value.contentVersion !== contentVersion ||
      typeof value.activePathwayId !== "string" || !PATHWAY_ID.test(value.activePathwayId) ||
      !record(value.locations)) return null;
  const entries = Object.entries(value.locations);
  if (entries.length > 128) return null;
  return {
    schema: 1, contentVersion, activePathwayId: value.activePathwayId,
    locations: Object.fromEntries(entries.flatMap(([id, entry]) =>
      PATHWAY_ID.test(id) && location(entry)
        ? [[id, { lessonId: entry.lessonId, stage: entry.stage,
          view: entry.view, scrollTop: entry.scrollTop,
          ...(anchor(entry.anchor) ? {anchor: {lessonId:entry.anchor.lessonId,offset:entry.anchor.offset}} : {}),
          ...(positions(entry.positions) ? {positions:positions(entry.positions)} : {}) }]]
        : [])),
  };
}

export function readPathwayNavigation(
  storage: PathwayStorage | null,
  language: LanguageCode,
  contentVersion: string,
): PathwayNavigationMemory | null {
  try {
    const raw = storage?.getItem(pathwayNavigationKey(language));
    if (!raw || raw.length > MAX_MEMORY_LENGTH) return null;
    return parseMemory(JSON.parse(raw), contentVersion);
  } catch { return null; }
}

export function writePathwayNavigation(
  storage: PathwayStorage | null,
  language: LanguageCode,
  memory: PathwayNavigationMemory,
  ownerAccountId = getActiveAccountId(),
): boolean {
  try {
    if (!storage || ownerAccountId !== getActiveAccountId()) return false;
    const valid = parseMemory(memory, memory.contentVersion);
    if (!valid) return false;
    const raw = JSON.stringify(valid);
    if (raw.length > MAX_MEMORY_LENGTH) return false;
    storage.setItem(pathwayNavigationKey(language), raw);
    return true;
  } catch { return false; }
}

/** A stage is only a rendering window; authoritative lesson order is unchanged. */
export function resolvePathwayLocation(
  lessons: readonly {id:string}[],
  search: string,
  remembered: PathwayLocation | null,
  currentLessonId: string | null,
  stageSize = 10,
): {location: PathwayLocation | null; notice: string | null} {
  if (lessons.length === 0) return {location:null,notice:null};
  const size = Number.isInteger(stageSize) && stageSize > 0 ? stageSize : 10;
  const indices = new Map(lessons.map((lesson,i)=>[lesson.id,i]));
  const explicit = new URLSearchParams(search).getAll("lesson");
  const explicitId = explicit.length === 1 && indices.has(explicit[0]) ? explicit[0] : null;
  const rememberedId = remembered && indices.has(remembered.lessonId) ? remembered.lessonId : null;
  const lessonId = explicitId ?? rememberedId ?? (currentLessonId && indices.has(currentLessonId) ? currentLessonId : lessons[0].id);
  const stage = Math.floor(indices.get(lessonId)! / size) + 1;
  const compatible = remembered?.lessonId === lessonId ? remembered : null;
  const anchor = compatible?.anchor;
  const anchorIndex = anchor ? indices.get(anchor.lessonId) : undefined;
  const validAnchor = anchorIndex !== undefined && Math.floor(anchorIndex / size) + 1 === stage ? anchor : undefined;
  return {
    location: {
      lessonId,stage,view:remembered?.view ?? "trail",scrollTop:compatible?.scrollTop ?? 0,
      ...(validAnchor ? {anchor:validAnchor} : {}),
      ...(compatible?.positions ? {positions:compatible.positions} : {}),
    },
    notice: remembered && !rememberedId && !explicitId ? "Your saved lesson is no longer available. Showing the current lesson." : null,
  };
}
