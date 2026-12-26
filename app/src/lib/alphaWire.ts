import { sha256Hex } from "./psp1/envelope";
import type { ContentIndex, LessonMeta } from "./content";
import type { GatingPathway, CourseGating } from "./courseGating";
import { courseRow } from "./courseLanguages.mjs";
import { CURATED_COUNTS } from "./curatedLessons";

export const hex = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
export const hashText = (s: string) => sha256Hex(new TextEncoder().encode(s));
export const closed = (o: object, fields: string) =>
  Object.keys(o).length===fields.split(" ").length && fields.split(" ").every(k=>Object.hasOwn(o,k));
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
}

export const domains = ["personal_background","home_housing","shops_services","culture","travel",
  "health_wellbeing","work","environment","society"];

export function boundGating(raw: Record<string, unknown>, paths: GatingPathway[], index?: ContentIndex): CourseGating | null {
  if (!closed(raw, "language schema_version threshold_rule pathways unassigned content_version profile_sha256 schedule_sha256 schedule_id") ||
    !courseRow(raw.language) || typeof raw.language !== "string" ||
    raw.threshold_rule !== "completed_lessons" || !hex(raw.schedule_sha256) || !hex(raw.profile_sha256) ||
    raw.schedule_id !== raw.schedule_sha256.slice(0,16) || paths.length !== domains.length + 1 ||
    !domains.every(id => paths.some(p => p.id === id)) || !Array.isArray(raw.unassigned)) return null;
  const ids = paths.flatMap(p => p.walk).concat(raw.unassigned);
  if (new Set(ids).size !== ids.length) return null;
  for (const p of paths) {
    if (!p.walk.length || new Set(p.essentials).size !== p.essentials.length) return null;
    const essentials = new Set(p.essentials);
    if (canonical(p.walk.filter(id=>essentials.has(id))) !== canonical(p.essentials)) return null;
  }
  if (index) {
    if (raw.language !== index.language || index.profile_sha256 !== raw.profile_sha256 ||
      index.version !== raw.content_version || !index.library_tree) return null;
    const rows = new Map(index.lessons.map(row=>[row.id,row]));
    const all = [...index.lessons,...index.bonus??[],...index.supplemental??[]];
    const expected = new Set(all.map(row=>row.id));
    if (expected.size !== all.length || ids.length !== all.length || ids.some(id => !expected.has(id)) ||
        raw.unassigned.some(id=>rows.has(id))) return null;
    for (const p of paths) {
      const prefix = index.library_tree.pathways.find(path=>path.id===p.id)?.prefix;
      const counts = p.id !== "foundations" ? [1] : index.library_tree.schema_version === 3 ? CURATED_COUNTS : [30];
      // With waits, the basics lessons of a topic stand anywhere in its walk. That they stand there in this order
      // follows from the markers below: they are the walk's own `essentials`.
      const basics = p.waits && p.id !== "foundations";
      if (!prefix || (basics
        ? !prefix.length || prefix.some((entry,i)=>rows.get(entry.lesson_id)?.essentials?.ordinal!==i+1)
        : !counts.includes(prefix.length) || prefix.some((entry,i)=>entry.lesson_id!==p.walk[i]))) return null;
      const markers = prefix.filter(entry=>rows.get(entry.lesson_id)?.essentials).map(entry=>entry.lesson_id);
      if (canonical(markers)!==canonical(p.essentials)) return null;
      const front = new Set(prefix.map(entry=>entry.lesson_id));
      for (const id of basics ? p.walk.filter(id=>!front.has(id)) : p.walk.slice(prefix.length)) {
        const row = rows.get(id);
        if (row && row.library?.pathway_id !== p.id) return null;
      }
    }
  }
  return {...raw, pathways:paths} as unknown as CourseGating;
}

const seen = new Map<string,string>();
export function authenticEvents(raw: Record<string, unknown>, gating: CourseGating) {
  if (!closed(raw, "language schema_version profile revision profile_sha256 content_version schedule_id schedule_sha256 total_lessons cadence ladder lakes") ||
    raw.language !== gating.language || raw.profile_sha256 !== gating.profile_sha256 ||
    raw.schedule_sha256 !== gating.schedule_sha256 || raw.schedule_id !== gating.schedule_id ||
    !hex(raw.schedule_sha256) || typeof raw.schedule_id !== "string" ||
    raw.schedule_id !== raw.schedule_sha256.slice(0,16) ||
    ![raw.profile,raw.revision].every(s=>typeof s==="string" && s.trim()) ||
    raw.total_lessons !== gating.pathways.reduce((n,p)=>n+p.walk.length,gating.unassigned.length) ||
    !Array.isArray(raw.ladder) || !Array.isArray(raw.lakes)) return false;
  const {content_version, schedule_id, schedule_sha256, ...body} = raw;
  if (hashText(canonical(body)) !== schedule_sha256 || (seen.has(schedule_id) && seen.get(schedule_id)!==schedule_sha256)) return false;
  const {cadence,ladder,lakes,total_lessons:total} = raw;
  if (!cadence || typeof cadence!=="object" || !closed(cadence,"early late ladder_end")) return false;
  const {early,late,ladder_end} = cadence as Record<string, number>;
  if (ladder_end!==ladder.length || !Number.isSafeInteger(early*ladder_end) || early*ladder_end>total ||
    lakes.length<ladder_end || lakes.at(-1)?.at!==total) return false;
  let previous=0;
  for (const [i,event] of lakes.entries()) {
    const at = i<ladder_end ? early*(i+1) : Math.min(total,previous+late);
    const kind = at===total ? "final" : i<ladder_end ? "ladder" : "reward";
    if (!event || !closed(event,"at index kind unlocks") || event.index!==i+1 || event.at!==at ||
        event.kind!==kind || canonical(event.unlocks)!==canonical(i<ladder_end?[ladder[i]]:[])) return false;
    previous=at;
  }
  seen.set(schedule_id,schedule_sha256);
  return true;
}

/**
 * The walk of one pathway with waits, behind its first `front` lessons. A lesson has a row in `waits` exactly when an
 * earlier lesson has a higher key; the lesson it names stands before it, and none between the two has a higher key.
 * So only one order passes. The last lessons of "More words" stand after every other lesson.
 */
function waitingWalk(path: GatingPathway, front: number, rows: Map<string,LessonMeta>, joined: Set<string>) {
  // A basics lesson goes by its ID, like a joined one.
  const tie = (row: LessonMeta) => joined.has(row.id) || !row.library ? row.id : row.content_key;
  const above = (a: LessonMeta, b: LessonMeta) =>
    (a.p_mean! - b.p_mean! || a.order - b.order || a.seq - b.seq || (tie(a)! < tie(b)! ? -1 : 1)) > 0;
  const waits = path.waits!;
  let used = 0, parts = 0, last = false, highest: LessonMeta | undefined;
  for (let at = front; at < path.walk.length; at++) {
    const row = rows.get(path.walk[at])!, library = row.library;
    if (!tie(row)) return false;
    const more = !!library && row.theme === "overflow__" + path.id;
    const marks = (["float","end"] as const).filter(name=>library && Object.hasOwn(library,name));
    if (marks.length !== Number(more) || marks.some(name=>library![name] !== true)) return false;
    if (more && library.part !== ++parts) return false;
    const named = waits[used]?.[0] === row.id ? waits[used++][1] : undefined;
    if (library?.end) {
      if (named !== undefined) return false;
      last = true;
      continue;
    }
    if (last) return false;
    const late = !!highest && above(highest,row);
    if (late !== (named !== undefined)) return false;
    if (late) {
      for (let i = at-1; path.walk[i] !== named; i--) if (i <= front || above(rows.get(path.walk[i])!,row)) return false;
    } else highest = row;
  }
  return used === waits.length;
}

/** After transport authentication, compare each actual slot with the index. */
export function boundSimpleGating(raw: Record<string, unknown>, paths: GatingPathway[], index: ContentIndex) {
  if (index.library_tree?.schema_version !== 3 || !Array.isArray(raw.unassigned) || raw.unassigned.length) return null;
  const result = boundGating(raw, paths, index);
  if (!result) return null;
  const rows = new Map([...index.lessons,...index.bonus??[],...index.supplemental??[]].map(row=>[row.id,row]));
  const joined = new Set([...index.bonus??[],...index.supplemental??[]].map(row=>row.id));
  for (const [i,path] of paths.entries()) {
    const expected = index.library_tree.pathways[i];
    if (!expected || expected.id !== path.id || expected.label !== path.label) return null;
    const extras = path.walk.filter(id=>joined.has(id));
    if (extras.length ? path.id !== "foundations" || canonical(extras)!==canonical(path.joined) : path.joined !== undefined) return null;
    for (const [at,id] of path.walk.entries()) {
      const row = rows.get(id);
      if (!row || row.p_mean !== path.walk_p[at] || !Number.isFinite(row.p_mean)) return null;
      if (path.waits) continue;
      // Without the waits nothing would check an uneven part that this field marks.
      if (row.library && Object.hasOwn(row.library,"float")) return null;
      if (at <= expected.prefix.length) continue;
      const prev = rows.get(path.walk[at-1])!;
      const a = joined.has(prev.id) ? prev.id : prev.content_key;
      const b = joined.has(id) ? id : row.content_key;
      // The end lessons stand after every other lesson of the pathway, in part order.
      const ends = (prev.library?.end ? prev.library.part : 0) - (row.library?.end ? row.library.part : 0);
      if (!a || !b || (ends || prev.p_mean! - row.p_mean! || prev.order - row.order || prev.seq - row.seq ||
          (a < b ? -1 : 1)) >= 0) return null;
    }
    if (path.waits && !waitingWalk(path, path.id === "foundations" ? expected.prefix.length : 0, rows, joined)) return null;
  }
  return result;
}
