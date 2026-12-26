import { closed, hex } from "./alphaWire";
import { courseList, courseRow } from "./courseLanguages.mjs";
import type { GuidedPack } from "./guidedPack";
import type { EarlierCourse } from "./simpleTreeInventory";

export interface SvTuple {
  hostId: string;
  ordinal: number;
  nodeIndex: number;
  sequenceHash: string;
  point: string;
}
interface SvRelease {
  releaseId: string;
  pointerSha256: string;
  catalogSha256: string;
  receiptSha256: string;
}
export interface SvJoin extends SvRelease {
  owner: SvTuple;
  target: SvTuple;
  lessonId: string;
  conceptId: string;
  transferIds: string[];
  p003Revision: string | number;
}

export type SvBinding = (SvRelease & { owner?: never }) | SvJoin;

const releaseFields = "releaseId pointerSha256 receiptSha256 catalogSha256";
export const validId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(id);

export function releaseOnly(sv: SvBinding): boolean {
  return closed(sv, releaseFields);
}

export const validRevision = (value: unknown): value is string | number =>
  validId(value) || (Number.isSafeInteger(value) && (value as number) > 0);

export function validateTuple(tuple: SvTuple, point: string) {
  check(tuple && closed(tuple, "hostId ordinal nodeIndex point sequenceHash") &&
    validId(tuple.hostId) && !tuple.hostId.includes(":") && hex(tuple.sequenceHash) &&
    Number.isSafeInteger(tuple.ordinal) && tuple.ordinal >= 1 && tuple.ordinal <= 200 &&
    Number.isSafeInteger(tuple.nodeIndex) && tuple.nodeIndex >= 0 && tuple.point === point);
}

export function validateSwedish(_sv: SvBinding): void {
  throw new Error("Swedish release validation needs course records that aren't in this repository");
}

export type Member = { path: string; length: number; sha256: string };
type Row = { filename: string; course_version: string; schema: string; sha256: string };
interface Alpha {
  admitted: string;
  generation: string;
  admissionSha256: string;
  mode: string;
  product: string;
  buildId: string;
  selectionSha256: string;
  inventorySha256: string;
  selected: Record<string, Row>;
  requiredPackSchema: Record<string, string>;
  members: Record<string, Member[]>;
  courses?:Record<string,Record<string,string>>;
  sv?: SvBinding;
}

export function privateGuided() {
  return process.env.POLKU_ALPHA_REQUIRED === "1" || !!process.env.POLKU_ALPHA_GUIDED;
}

export function check(value: unknown): asserts value {
  if (!value) throw new Error("Guided release unavailable");
}

// Inlined by Next from the verified build inventory, never browser storage.
export function binding(language: string) {
  const alpha: Alpha = JSON.parse(process.env.POLKU_ALPHA_GUIDED ?? "null");
  check(courseRow(language) && alpha?.mode === "private" && alpha.product === "omalang" && alpha.buildId &&
    alpha.buildId === process.env.NEXT_PUBLIC_POLKU_BUILD_ID && hex(alpha.selectionSha256) && hex(alpha.inventorySha256));
  const admitted = courseList(alpha.admitted);
  check(admitted &&
    alpha.admitted === process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES &&
    hex(alpha.admissionSha256) && typeof alpha.generation === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(alpha.generation));
  check(admitted.includes(language) && admitted.includes("sv") === !!alpha.sv);
  if (alpha.sv) validateSwedish(alpha.sv);
  for (const map of [alpha.selected, alpha.requiredPackSchema, alpha.members]) {
    check(Object.keys(map).length === admitted.length && admitted.every(lang => Object.hasOwn(map, lang)));
  }
  for (const lang of admitted) validateMembers(alpha, lang);
  const row = alpha.selected[language];
  const members = alpha.members[language];
  const generation = ["omalang-guided", alpha.buildId, alpha.admissionSha256, alpha.generation, alpha.admitted,
    language, row.course_version, alpha.inventorySha256, alpha.selectionSha256, ...members.map(m => m.sha256)].join(":");
  return { language, row, members, generation, sv: alpha.sv, course:alpha.courses?.[language] };
}

function validateMembers(alpha: Alpha, language: string) {
  const v = courseRow(language)?.pack;
  const row = alpha.selected[language];
  const members = alpha.members[language];
  const base = "/content/" + language + "/guided/";
  check(v && row?.filename === "guided-v" + v + "." + language + ".json" && row.schema === "guided-pack.v" + v &&
    alpha.requiredPackSchema[language] === row.schema && row.course_version && hex(row.sha256) &&
    members[0].sha256 === row.sha256 && members[0].path === base + row.filename &&
    members.every(m => hex(m.sha256) && Number.isSafeInteger(m.length) && m.length > 0) &&
    (language === "sv" ? alpha.sv && members.length === 2 && members[1].path === base + "card-face.sv.json" : members.length === 1));
}
export type Binding = ReturnType<typeof binding>;
const identities = new WeakMap<GuidedPack, { generation: string; earlier: readonly EarlierCourse[] }>();
/** `earlier`: the versions before this course, from its archive. A Swedish check passed in one of them still counts. */
export function rememberPack(pack: GuidedPack, verified: Binding, earlier: readonly EarlierCourse[] = []) {
  identities.set(pack, { generation: verified.generation, earlier });
  return pack;
}
/** The earlier versions of a verified pack; none for any other object. */
export function earlierOf(pack: GuidedPack): readonly EarlierCourse[] {
  return packSha256(pack) ? identities.get(pack)!.earlier : [];
}
export function packSha256(pack: GuidedPack): string | undefined {
  try {
    const current = binding(pack.language);
    if (identities.get(pack)?.generation === current.generation) return current.row.sha256;
  } catch { /* missing or superseded */ }
}

export async function sha256Hex(payload: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", payload);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifiedBytes(response: Response | undefined, member: Member) {
  check(response?.status === 200 && !response.redirected &&
    !/html/i.test(response.headers.get("content-type") ?? "") &&
    (!response.url || response.url === new URL(member.path, location.origin).href));
  const bytes = await response.arrayBuffer();
  check(bytes.byteLength === member.length && await sha256Hex(bytes) === member.sha256);
  return bytes;
}
/** The lesson pack the course itself was checked with, by language, until the first online load of the lessons takes it. */
const packBytes = new Map<string, ArrayBuffer>();
export function keepPackBytes(language: string, bytes: ArrayBuffer) {
  packBytes.set(language, bytes);
}
/** The bytes in memory if they are the asked-for file: length and sum are checked here again. Given out once. */
export async function takePackBytes(language: string, member: Member): Promise<ArrayBuffer | undefined> {
  const bytes = packBytes.get(language);
  packBytes.delete(language);
  if (bytes?.byteLength === member.length && await sha256Hex(bytes) === member.sha256) return bytes;
}
export function dropPackBytes() {
  packBytes.clear();
}
export function decode(bytes: ArrayBuffer): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export const fresh = (path: string, signal?: AbortSignal) =>
  fetch(path, { method: "GET", mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store", signal });
