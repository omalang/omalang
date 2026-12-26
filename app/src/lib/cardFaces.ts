/**
 * New English faces for cards of today's course (a bridge: the next course version brings them itself).
 *
 * Each list names one course version and applies to no other, so it stops by itself. A row applies only while its old
 * face is exactly the card's text. A damaged list or row does not apply; it never stops the app. The lists are written
 * by a build tool, never by hand, and displayOverrides.ts puts them on the cards. Whoever puts
 * in a new course empties them: the dev release check refuses a list that names another version.
 */
// With the extension: the scripts that load this folder (app-ts-hooks.mjs) take ".fi" for one.
import fi from "./cardFaces.fi.ts";
import sv from "./cardFaces.sv.ts";

/** One card's or Pattern's asking text: the bare text it is for, and the 1-based lines of its English that ask. */
export type QuestionRow = readonly [string, readonly number[]];

/** By card number: the face now, the face after, and on a card with labelled lines which of its lines stay (from 1). */
export type FaceList = {
  language: string;
  course_version: string;
  faces: Readonly<Record<string, readonly [string, string] | readonly [string, string, readonly number[]]>>;
  questions: Readonly<Record<string, QuestionRow>>;
};

const SHIPPED: readonly FaceList[] = [fi, sv];
let lists: readonly unknown[] = SHIPPED;

/** Both lists, for the dev release check. */
export function faceLists(): readonly FaceList[] {
  return lists as readonly FaceList[];
}

/** Test hook: other lists, damaged ones too; null gives the app's own back. */
export function setFaceListsForTests(next: readonly unknown[] | null): void {
  lists = next ?? SHIPPED;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** A usable question row's English lines, or undefined: a damaged row does nothing. */
function questionLines(row: unknown, bare?: string): readonly number[] | undefined {
  if (!Array.isArray(row) || row.length !== 2) return undefined;
  const [text, lines] = row as unknown[];
  if (typeof text !== "string" || text === "" || (bare !== undefined && text !== bare)) return undefined;
  if (!Array.isArray(lines) || lines.length === 0) return undefined;
  if (!lines.every((line, index) => Number.isInteger(line) && (line as number) >= 1 && (index === 0 || (line as number) > (lines[index - 1] as number)))) return undefined;
  return lines as readonly number[];
}

/** The English lines that ask for this card or Pattern item, or undefined: another version, another text, or a damaged row. */
export function listedQuestion(
  language: string, version: string | undefined, id: string | undefined, bare?: string,
): readonly number[] | undefined {
  if (!version || !language) return undefined;
  const list = lists.find((one) => isObject(one) && one.language === language);
  if (!isObject(list) || list.course_version !== version || !isObject(list.questions)) return undefined;
  if (id !== undefined && id !== "") {
    if (!Object.hasOwn(list.questions, id)) return undefined;
    return questionLines(list.questions[id], bare);
  }
  if (bare === undefined || bare === "") return undefined;
  const matching = Object.entries(list.questions).filter(([, row]) => Array.isArray(row) && row[0] === bare);
  if (matching.length !== 1) return undefined;
  return questionLines(matching[0][1], bare);
}

/** The new face of a card, or undefined: another version, another text on the card, or a damaged row. */
export function listedFace(
  language: string, version: string | undefined, nid: string, now: string | undefined, lineCount: number,
): { text: string; kept?: readonly number[] } | undefined {
  if (!version || !now) return undefined;
  const list = lists.find((one) => isObject(one) && one.language === language);
  if (!isObject(list) || list.course_version !== version || !isObject(list.faces) || !Object.hasOwn(list.faces, nid)) return undefined;
  const row = list.faces[nid];
  if (!Array.isArray(row)) return undefined;
  const [before, text, kept] = row as unknown[];
  if (before !== now || typeof text !== "string") return undefined;
  const lines = text.split(";\n");
  if (lines.some((line) => line.trim() === "")) return undefined;
  if (lineCount === 0) return row.length === 2 ? { text } : undefined;
  if (row.length !== 3 || !Array.isArray(kept) || kept.length !== lines.length || kept[0] !== 1) return undefined;
  const rising = kept.every((n, i) => Number.isInteger(n) && n <= lineCount && (i === 0 || n > kept[i - 1]));
  return rising ? { text, kept } : undefined;
}

/** The row of the list for that language and version, only if it gives a face; a damaged row gives undefined. */
export function listedRow(
  language: string, version: string | undefined, nid: string,
): { before: string; after: string } | undefined {
  if (!version) return undefined;
  const list = lists.find((one) => isObject(one) && one.language === language);
  if (!isObject(list) || list.course_version !== version || !isObject(list.faces) || !Object.hasOwn(list.faces, nid)) return undefined;
  const row = list.faces[nid];
  if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "string") return undefined;
  let lineCount = 0;
  if (row.length === 3) {
    const kept = row[2];
    if (!Array.isArray(kept) || kept.length === 0 || !kept.every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
    lineCount = Math.max(...kept);
  }
  const face = listedFace(language, version, nid, row[0], lineCount);
  return face ? { before: row[0], after: face.text } : undefined;
}
