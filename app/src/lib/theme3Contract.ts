import { opener, teachingProblem } from "./teaching";
import type { ContentIndex, LessonMeta, Theme3Pathway, Theme3Placement, Theme3PrefixEntry } from "./content";
import { guidedBlockTheme } from "./guidedLessons";

const PATHWAY_IDS = [
  "personal_background",
  "home_housing",
  "shops_services",
  "culture",
  "travel",
  "health_wellbeing",
  "work",
  "environment",
  "society",
  "foundations",
] as const;

export type Theme3PathwayId = (typeof PATHWAY_IDS)[number];
export type Theme3FoldedLesson = LessonMeta & { library: Theme3Placement };

export interface Theme3PrefixLesson {
  readonly kind: Theme3PrefixEntry["kind"];
  readonly lesson: LessonMeta;
}

export interface Theme3Library {
  mode: "v2";
  pathways: readonly Theme3Pathway[];
  owners: ReadonlyMap<string, Theme3PathwayId>;
  foldedByPath: ReadonlyMap<Theme3PathwayId, readonly Theme3FoldedLesson[]>;
  readonly prefixByPath: ReadonlyMap<Theme3PathwayId, readonly Theme3PrefixLesson[]>;
  readonly bonus: readonly LessonMeta[];
  readonly supplemental: readonly LessonMeta[];
}

export type Theme3LibrarySelection =
  | { mode: "legacy"; reason: "off" | "absent" | "refused" }
  | Theme3Library;

type Theme3ContractSelection =
  | { mode: "legacy"; reason: "off" | "absent" }
  | { mode: "legacy"; reason: "refused"; detail: string }
  | { mode: "content-error"; detail: string }
  | Theme3Library;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPathwayId(value: unknown): value is Theme3PathwayId {
  return PATHWAY_IDS.some((id) => id === value);
}

function carriesExtension(index: ContentIndex): boolean {
  const hasLibrary = (row: unknown) => isRecord(row) && (Object.hasOwn(row, "library") || Object.hasOwn(row,"teaching"));
  return Object.hasOwn(index,"profile_sha256") || Object.hasOwn(index, "library_tree") ||
    [index.lessons, index.bonus, index.supplemental].some((shelf) =>
      Array.isArray(shelf) ? shelf.some(hasLibrary) : hasLibrary(shelf),
    );
}

function readableMember(triple: unknown, usesVariants: boolean): boolean {
  if (
    !Array.isArray(triple) || triple.length !== 3 ||
    !nonblank(triple[0]) || typeof triple[1] !== "string"
  ) return false;
  const card = triple[2];
  return usesVariants
    ? typeof card === "number" && Number.isInteger(card) && card >= 0
    : typeof card === "string" && /^[0-9a-f]{8}$/.test(card);
}

function checkBaseRows(index: ContentIndex): string | undefined {
  const ids = new Set<string>();
  const usesVariants = index.member_format === "nid-lemma-variant";
  const shelfNames = ["lessons", "bonus", "supplemental"] as const;
  for (const name of shelfNames) {
    if (name !== "lessons" && !Object.hasOwn(index, name)) continue;
    const shelf = index[name];
    if (!Array.isArray(shelf)) return "invalid " + name + " shelf";
    for (const row of shelf) {
      if (
        !isRecord(row) || !nonblank(row.id) || !nonblank(row.title) ||
        typeof row.theme !== "string" || !Array.isArray(row.m)
      ) return "unreadable lesson row in " + name;
      if (ids.has(row.id)) return "duplicate lesson ID " + row.id;
      ids.add(row.id);
      for (const triple of row.m) {
        if (!readableMember(triple, usesVariants)) return "unreadable member triple in " + row.id;
      }
    }
  }
}

function checkCatalog(pathways: unknown): string | undefined {
  if (!Array.isArray(pathways) || pathways.length !== PATHWAY_IDS.length) return "invalid pathway catalog";
  for (const [order, id] of PATHWAY_IDS.entries()) {
    const path: unknown = pathways[order];
    if (!isRecord(path) || path.id !== id) return "invalid pathway catalog at " + id;
    if (!nonblank(path.label)) return "invalid pathway label at " + id;
    if (!Array.isArray(path.prefix)) return "invalid prefix at " + id;
    for (const entry of path.prefix) {
      if (
        !isRecord(entry) || !nonblank(entry.lesson_id) ||
        (entry.kind !== "essentials" && entry.kind !== "guided_foundations")
      ) return "invalid prefix entry at " + id;
    }
  }
}

const RESERVED_FOLDED_STORAGE = /^theme3_(?:leaf|pool)__/;
const ESSENTIALS_STORAGE_PATH = /^essentials__([a-z][a-z0-9]*(?:_[a-z0-9]+)*)(?:__0?[1-9][0-9]*)?$/;

function checkPrefixes(
  lessons: readonly LessonMeta[],
  pathways: readonly Theme3Pathway[],
  owners: Map<string, Theme3PathwayId>,
  prefixByPath: Map<Theme3PathwayId, Theme3PrefixLesson[]>,
): string | undefined {
  const ordinary = new Map(lessons.map((row) => [row.id, row]));
  const guided = new Set<string>();
  for (const row of lessons) {
    if (guidedBlockTheme(row.theme)) guided.add(row.id);
    if (!Object.hasOwn(row, "essentials")) continue;
    const marker = row.essentials;
    if (!isRecord(marker) || !Number.isInteger(marker.ordinal) || marker.ordinal <= 0) {
      return "invalid Essentials marker in " + row.id;
    }
    if (Object.hasOwn(marker, "pathway") && !isPathwayId(marker.pathway)) {
      return "invalid Essentials pathway in " + row.id;
    }
  }

  for (const path of pathways) {
    const prefix: Theme3PrefixLesson[] = [];
    for (const entry of path.prefix) {
      const row = ordinary.get(entry.lesson_id);
      if (!row) return "dangling prefix entry " + entry.lesson_id;
      if (!row.m.length) return "empty prefix lesson " + row.id;
      if (owners.has(row.id)) return "duplicate prefix entry " + row.id;
      const isGuided = guided.has(row.id);
      const marker = row.essentials;
      const kind = isGuided ? "guided_foundations" : marker && "essentials";
      if (entry.kind !== kind) return "incorrect prefix kind for " + row.id;
      if (!Object.hasOwn(row, "library") || row.library !== null) return "prefix requires explicit null for " + row.id;
      if (isGuided && path.id !== "foundations") return "incorrect guided Foundations owner for " + row.id;

      if (!isGuided && marker?.ordinal === 1) {
        const expected = path.id === "foundations" ? undefined : path.id;
        if (marker.pathway !== expected) return "incorrect ordinal-1 Essentials pathway for " + row.id;
      } else if (marker?.pathway !== undefined && marker.pathway !== path.id) {
        return "incorrect Essentials pathway for " + row.id;
      }
      const storagePath = ESSENTIALS_STORAGE_PATH.exec(row.theme)?.[1];
      if (storagePath !== undefined && storagePath !== path.id) {
        return "incorrect Essentials storage owner for " + row.id;
      }
      owners.set(row.id, path.id);
      prefix.push({ kind: entry.kind, lesson: { ...row } });
    }
    prefixByPath.set(path.id, prefix);
  }

  for (const row of lessons) {
    if ((guided.has(row.id) || row.essentials) && !owners.has(row.id)) {
      return "protected lesson missing from prefix: " + row.id;
    }
  }
}

function positiveSafeInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isPlacement(value: unknown, simple: boolean): value is Theme3Placement {
  return isRecord(value) &&
    isPathwayId(value.pathway_id) && nonblank(value.theme_key) && nonblank(value.theme_title) &&
    (value.subtheme_key === null || typeof value.subtheme_key === "string") &&
    nonblank(value.subtheme_name) &&
    (value.is_leftover === "none" || value.is_leftover === "theme" || value.is_leftover === "pathway") &&
    positiveSafeInteger(value.part) && positiveSafeInteger(value.part_count) &&
    positiveSafeInteger(value.order) && (!Object.hasOwn(value, "end") || (simple && value.end === true)) &&
    (!Object.hasOwn(value, "float") || (simple && value.float === true && !Object.hasOwn(value, "end"))) && (simple
      ? !Object.hasOwn(value, "meaning_count") && positiveSafeInteger(value.card_count)
      : !Object.hasOwn(value, "card_count") && positiveSafeInteger(value.meaning_count));
}

function isWellFormedUtf16(value: string): boolean {
  for (let position = 0; position < value.length; position++) {
    const unit = value.charCodeAt(position);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      position++;
      const next = value.charCodeAt(position);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function utf8Hex(key: string): string {
  let hex = "";
  for (const byte of new TextEncoder().encode(key)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function checkPlacement(row: Theme3FoldedLesson): string | undefined {
  const placement = row.library;
  const {
    pathway_id: path, theme_key: parent, theme_title: parentTitle, subtheme_key: leaf,
    subtheme_name: name, part, part_count: partCount, is_leftover: kind,
  } = placement;
  // TextEncoder replaces lone surrogates, which can make distinct keys collide.
  if (!isWellFormedUtf16(parent)) return "unpaired surrogate in theme_key in " + row.id;
  if (leaf !== null && !isWellFormedUtf16(leaf)) return "unpaired surrogate in subtheme_key in " + row.id;

  let storageTheme: string;
  if (kind === "pathway") {
    if (parent !== "@path" || parentTitle !== "More in this pathway" || leaf !== null || name !== "More words") {
      return "invalid pathway bucket in " + row.id;
    }
    storageTheme = "overflow__" + path;
  } else {
    if (!parent.startsWith("t/") || !nonblank(parent.slice(2))) return "invalid parent key in " + row.id;
    if (kind === "theme") {
      if (leaf !== null || name !== "More in this theme") return "invalid theme bucket in " + row.id;
      storageTheme = "theme3_pool__" + utf8Hex(parent);
    } else {
      if (!nonblank(leaf)) return "invalid leaf key in " + row.id;
      storageTheme = "theme3_leaf__" + utf8Hex(leaf);
    }
  }
  if (row.theme !== storageTheme) return "incorrect storage projection in " + row.id;
  const title = partCount === 1 ? name : name + " (Part " + part + " of " + partCount + ")";
  if (row.title !== title) return "incorrect lesson title in " + row.id;
  const size = placement.card_count ?? placement.meaning_count!;
  if (placement.card_count !== undefined && size !== row.m.length) return "invalid card count in " + row.id;
  if (placement.end && kind !== "pathway") return "end lesson outside the pathway bucket: " + row.id;
  if (placement.float && kind !== "pathway") return "floating lesson outside the pathway bucket: " + row.id;
  // Only the very last lesson of a pathway may be shorter.
  if ((size < 10 && !(placement.end && part === partCount)) || size > row.m.length) return "invalid meaning count in " + row.id;
}

function checkSeries(rows: readonly Theme3FoldedLesson[]): string | undefined {
  const { subtheme_name: name, part_count: count } = rows[0].library;
  for (const [position, row] of rows.entries()) {
    if (row.library.subtheme_name !== name) return "inconsistent series name in " + row.id;
    if (row.library.part_count !== count) return "inconsistent series part count in " + row.id;
    if (row.library.part !== position + 1) return "incorrect part order in " + row.id;
  }
  const id = rows[0].id;
  if (rows.length !== count) return "incorrect series part count at " + id;
  const simple = rows[0].library.card_count !== undefined;
  if (simple) {
    const ids = new Set<string>();
    for (const row of rows) for (const [rid] of row.m) {
      if (ids.has(rid)) return "duplicate card in " + row.id;
      ids.add(rid);
    }
  }
  // The end lessons follow the ordinary parts. They were filled one by one, not split evenly.
  const firstEnd = rows.findIndex((row) => row.library.end);
  const ordinary = firstEnd < 0 ? rows : rows.slice(0, firstEnd);
  for (const row of rows.slice(ordinary.length)) {
    if (!row.library.end) return "ordinary part after an end lesson: " + row.id;
    if (row.library.card_count! > 30) return "incorrect end lesson size in " + row.id;
  }
  if (!ordinary.length) return;
  // Floating lessons were filled one by one too. The check of the walk asks for them together with the waits.
  if (ordinary.some((row) => row.library.float)) {
    for (const row of ordinary) {
      if (!row.library.float) return "ordinary part among floating lessons: " + row.id;
      if (row.library.card_count! > 30) return "incorrect floating lesson size in " + row.id;
    }
    return;
  }
  const total = ordinary.reduce((sum, row) => sum + (row.library.card_count ?? row.library.meaning_count!), 0);
  const parts = simple && total <= 30 ? 1 : Math.max(1, Math.floor((total + 10) / 20));
  if (ordinary.length !== parts) return "incorrect split count at " + id;
  const baseSize = Math.floor(total / parts);
  const largerParts = total % parts;
  for (const [position, row] of ordinary.entries()) {
    const size = baseSize + (position < largerParts ? 1 : 0);
    if ((row.library.card_count ?? row.library.meaning_count) !== size) return "incorrect split size in " + row.id;
  }
}

function checkParent(rows: readonly Theme3FoldedLesson[]): string | undefined {
  const { theme_key: parent, theme_title: title } = rows[0].library;
  const seriesByLeaf = new Map<string | null, Theme3FoldedLesson[]>();
  let previousLeaf: string | null | undefined;
  for (const row of rows) {
    const { subtheme_key: leaf, theme_title: rowTitle } = row.library;
    if (rowTitle !== title) return "inconsistent parent title in " + row.id;
    const series = seriesByLeaf.get(leaf);
    if (series && previousLeaf !== leaf) return "noncontiguous series in " + row.id;
    if (series) series.push(row);
    else seriesByLeaf.set(leaf, [row]);
    previousLeaf = leaf;
  }
  const hasBucket = seriesByLeaf.has(null);
  if (hasBucket && previousLeaf !== null) return "theme bucket must be last in " + parent;

  let total = 0;
  for (const series of seriesByLeaf.values()) {
    const size = series.reduce((sum, row) => sum + (row.library.card_count ?? row.library.meaning_count!), 0);
    const error = checkSeries(series);
    if (error) return error;
    total += size;
  }
  // With no theme bucket, up to nine meanings may have gone to the pathway bucket.
  if (rows[0].library.card_count === undefined && parent !== "@path" && total + (hasBucket ? 0 : 9) < 30) return "impossible retained parent " + parent;
}

function checkPathOrder(rows: Theme3FoldedLesson[], path: Theme3PathwayId): string | undefined {
  rows.sort((a, b) => a.library.order - b.library.order);
  const rowsByParent = new Map<string, Theme3FoldedLesson[]>();
  let previousParent: string | undefined;
  for (const [position, row] of rows.entries()) {
    if (row.library.order !== position + 1) return "expected dense pathway order in " + path;
    const parent = row.library.theme_key;
    const parentRows = rowsByParent.get(parent);
    if (parentRows && parent !== previousParent) return "noncontiguous parent in " + row.id;
    if (parentRows) parentRows.push(row);
    else rowsByParent.set(parent, [row]);
    previousParent = parent;
  }
  if (rowsByParent.has("@path") && previousParent !== "@path") return "pathway bucket must be last in " + path;
  for (const parentRows of rowsByParent.values()) {
    const error = checkParent(parentRows);
    if (error) return error;
  }
}

function refused(detail: string): Theme3ContractSelection {
  return { mode: "legacy", reason: "refused", detail };
}

/**
 * Validate the full index after the base content loader has accepted its header. `cards` false leaves out the check of
 * every card row of a tree-3 index: only for a released file, whose cards the release has checked.
 */
export function validateTheme3Contract(index: ContentIndex, expected?: 2 | 3, cards = true): Theme3ContractSelection {
  const version = index.library_tree?.schema_version;
  if (expected !== undefined && expected !== version) return {mode:"content-error", detail:"library_tree binding mismatch"};
  if (version === 3 && !/^[0-9a-f]{64}$/.test(index.profile_sha256 ?? "")) {
    return {mode:"content-error", detail:"missing library_tree profile"};
  }
  if (version !== undefined && version !== 2 && version !== 3) {
    return {mode:"content-error", detail:"unsupported library_tree"};
  }
  const result = validateStructure(index, version === 3, cards);
  if ((expected || version === 3 || index.profile_sha256) && result.mode === "legacy") {
    return {mode:"content-error", detail:result.reason === "refused" ? result.detail : "missing library_tree"};
  }
  return result;
}

function validateStructure(index: ContentIndex, simple: boolean, cards: boolean): Theme3ContractSelection {
  if (!carriesExtension(index)) return { mode: "legacy", reason: "absent" };
  const unreadable = checkBaseRows(index);
  if (unreadable) return { mode: "content-error", detail: unreadable };

  if(opener(index)) return {mode:'content-error',detail:'retired course_opener'};
  const tree = index.library_tree;
  if (!isRecord(tree) || tree.schema_version !== (simple ? 3 : 2)) return refused("invalid library_tree schema");
  const catalogError = checkCatalog(tree.pathways);
  if (catalogError) return refused(catalogError);
  const pathways = tree.pathways;
  const owners = new Map<string, Theme3PathwayId>();
  const prefixByPath = new Map<Theme3PathwayId, Theme3PrefixLesson[]>();
  const prefixError = checkPrefixes(index.lessons, pathways, owners, prefixByPath);
  if (prefixError) return refused(prefixError);

  const nonFoldedThemes = new Set<string>();
  for (const row of [...(index.bonus ?? []), ...(index.supplemental ?? [])]) {
    if (!row.m.length) return refused("empty shelf lesson " + row.id);
    if (Object.hasOwn(row, "library")) return refused("shelf carries library field in " + row.id);
    if (RESERVED_FOLDED_STORAGE.test(row.theme)) return refused("shelf uses reserved folded storage: " + row.id);
    nonFoldedThemes.add(row.theme);
  }
  for (const row of index.lessons) {
    if (!owners.has(row.id)) continue;
    if (RESERVED_FOLDED_STORAGE.test(row.theme)) return refused("prefix uses reserved folded storage: " + row.id);
    nonFoldedThemes.add(row.theme);
  }

  const foldedByPath = new Map(pathways.map((path) => [path.id, [] as Theme3FoldedLesson[]]));
  const pathByParent = new Map<string, Theme3PathwayId>();
  const parentByLeaf = new Map<string, string>();
  for (const row of index.lessons) {
    if (owners.has(row.id)) continue;
    const placement = row.library;
    if (!Object.hasOwn(row, "library") || !isPlacement(placement, simple)) return refused("invalid placement in " + row.id);
    const folded = row as Theme3FoldedLesson;
    const error = checkPlacement(folded);
    if (error) return refused(error);
    if (nonFoldedThemes.has(row.theme)) return refused("folded storage key collision in " + row.id);

    const { pathway_id: path, theme_key: parent, subtheme_key: leaf } = placement;
    if (parent !== "@path") {
      const existingPath = pathByParent.get(parent);
      if (existingPath && existingPath !== path) return refused("parent under two pathways: " + parent);
      pathByParent.set(parent, path);
    }
    if (leaf !== null) {
      const existingParent = parentByLeaf.get(leaf);
      if (existingParent && existingParent !== parent) return refused("leaf under two parents: " + leaf);
      parentByLeaf.set(leaf, parent);
    }
    foldedByPath.get(path)!.push({ ...folded, library: { ...placement } });
    owners.set(row.id, path);
  }

  for (const [path, rows] of foldedByPath) {
    const error = checkPathOrder(rows, path);
    if (error) return refused(error);
  }
  const invalid = cards || !simple ? teachingProblem(index) : undefined;
  if (invalid) return {mode:"content-error",detail:invalid};
  // Older replay indexes omit the count. When present it excludes both shelves.
  if (Object.hasOwn(index, "lessonCount") && index.lessonCount !== index.lessons.length) {
    return refused("incorrect ordinary lesson count");
  }
  return {
    mode: "v2",
    pathways,
    owners,
    foldedByPath,
    prefixByPath,
    bonus: (index.bonus ?? []).map((row) => ({ ...row })),
    supplemental: (index.supplemental ?? []).map((row) => ({ ...row })),
  };
}

export function selectTheme3Contract(index: ContentIndex, enabled: boolean, cards = true): Theme3ContractSelection {
  const result = validateTheme3Contract(index, undefined, cards);
  if (result.mode==="legacy" && result.reason==="refused" && index.profile_sha256) return {mode:"content-error",detail:result.detail};
  return enabled || result.mode==="content-error" ? result : { mode: "legacy", reason: "off" };
}
