/** Pure editing operations for the display card editor (no React). The rows
 *  of the form are DisplayLines; every operation returns a new array. */

import { MAX_ENTRIES, MAX_LINES, cleanLines, linesEqual, splitDef, validateLines, type DisplayLines } from "./displayOverrides";

export function initialLines(def: string | undefined, en: string): DisplayLines {
  const lines = splitDef((def && def.trim()) || en || "");
  return lines.slice(0, MAX_LINES).length > 0 ? lines : [[""]];
}

export function setEntry(lines: DisplayLines, line: number, entry: number, value: string): DisplayLines {
  return lines.map((l, i) => (i === line ? l.map((e, j) => (j === entry ? value : e)) : l));
}

export function addEntry(lines: DisplayLines, line: number): DisplayLines {
  return lines.map((l, i) => (i === line && l.length < MAX_ENTRIES ? [...l, ""] : l));
}

/** Removing a line's last entry leaves one empty field, not a hole. */
export function removeEntry(lines: DisplayLines, line: number, entry: number): DisplayLines {
  return lines.map((l, i) => {
    if (i !== line) return l;
    const next = l.filter((_, j) => j !== entry);
    return next.length ? next : [""];
  });
}

export function addLine(lines: DisplayLines): DisplayLines {
  return lines.length < MAX_LINES ? [...lines, [""]] : lines;
}

export function removeLine(lines: DisplayLines, line: number): DisplayLines {
  const next = lines.filter((_, i) => i !== line);
  return next.length ? next : [[""]];
}

export function moveLine(lines: DisplayLines, line: number, delta: -1 | 1): DisplayLines {
  const to = line + delta;
  if (to < 0 || to >= lines.length) return lines;
  const next = [...lines];
  [next[line], next[to]] = [next[to], next[line]];
  return next;
}

export interface EditorStatus {
  /** What Save would send (trimmed, empties dropped). */
  cleaned: DisplayLines;
  problems: string[];
  changed: boolean;
  canSave: boolean;
}

/** `current` is what the card shows now (the live override or the course). */
export function editorStatus(lines: DisplayLines, current: DisplayLines): EditorStatus {
  // Raw rows are checked for the ends-of-string rule after trimming: typing a
  // trailing space is fine, Save sends it trimmed.
  const cleaned = cleanLines(lines);
  const problems = cleaned.length === 0 ? ["Add at least one meaning."] : validateLines(cleaned);
  const changed = !linesEqual(cleaned, current);
  return { cleaned, problems, changed, canSave: problems.length === 0 && changed };
}

/** The reveal's text for one line: entries joined by " · ". */
export function previewLine(entries: readonly string[]): string {
  return entries.map((e) => e.trim()).filter(Boolean).join(" · ");
}
