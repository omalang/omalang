import { isMissedSessionId, findLessonMeta, loadIndex, type LanguageCode } from "@/lib/content";
import type { PreparedResumeLink, ResumeCandidate } from "@/lib/sessionResumeDiscovery";

export type OpenIntent = "resume" | "fresh";

export interface OpenerState { busy: { rowId: string; intent: OpenIntent } | null; notice: string | null }

export interface OpenerDeps {
  prepare: (row: ResumeCandidate, intent: OpenIntent) => Promise<PreparedResumeLink>;
  owner: () => string;
  identity: () => string;
  alive: () => boolean;
  navigate: (href: string) => void;
  refresh: () => void;
  set: (s: OpenerState) => void;
}

export const OPEN_FAILED = "Couldn’t open the saved session. Retry, or choose recovery from its lesson.";

export type TitleLookup = { status: "ready" | "failed"; values: Record<string, string> };

export function createResumeOpener(deps: OpenerDeps): { open(row: ResumeCandidate, intent: OpenIntent): Promise<void> } {
  let state: OpenerState = { busy: null, notice: null };
  return {
    async open(row, intent) {
      if (state.busy !== null) return;
      const owner0 = deps.owner();
      const identity0 = deps.identity();
      state = { busy: { rowId: row.id, intent }, notice: null };
      deps.set(state);
      try {
        const result = await deps.prepare(row, intent);
        if (!deps.alive() || deps.owner() !== owner0 || deps.identity() !== identity0) return;
        if (result.kind === "ready") deps.navigate(result.href);
        else {
          state = { ...state, notice: result.message };
          deps.set(state);
          deps.refresh();
        }
      } catch {
        if (deps.alive() && deps.identity() === identity0) {
          state = { ...state, notice: OPEN_FAILED };
          deps.set(state);
        }
      } finally {
        state = { ...state, busy: null };
        if (deps.alive()) deps.set(state);
      }
    },
  };
}

export function resolveResumeTitle(row: ResumeCandidate, lookup: TitleLookup | null, lessonTitle?: string): { title: string; note: string | null } {
  const value = lookup?.values[row.lessonId];
  const title = lessonTitle ?? value ?? (lookup?.status === "ready" ? "Saved lesson · content needs recovery" : "Saved lesson");
  let note: string | null = null;
  if (!lessonTitle) {
    if (lookup?.status === "ready" && !value) note = "Content unavailable. Check recovery; this session remains saved.";
    else if (lookup?.status === "failed") note = "Title unavailable. Try opening the saved session.";
  }
  return { title, note };
}

export async function resumeTitleIds(language: LanguageCode, ids: string[]): Promise<Record<string, string>> {
  const index = await loadIndex(language);
  const names: Record<string, string> = {};
  for (const id of ids) {
    const meta = findLessonMeta(index, id);
    if (meta) names[id] = meta.title;
    else if (id === `daily:${language}`) names[id] = "Today's session";
    else if (id === `reading:${language}`) names[id] = "Words from Reading";
    else if (id === `custom:${language}`) names[id] = "Learn now";
    else if (isMissedSessionId(id)) names[id] = "Words to practise";
    else if (/^unit:\d+(?::(?:learn|a))?$/.test(id)) names[id] = `Unit ${id.split(":")[1]}`;
    else if (/^milestone:\d+$/.test(id)) names[id] = `Milestone ${id.split(":")[1]}`;
  }
  if (ids.some(id => /^beginner_[1-5]$/.test(id))) {
    const { loadBeginnerPath } = await import("@/lib/beginnerPath");
    const beginner = await loadBeginnerPath(language, index.version);
    for (const lesson of beginner?.lessons ?? []) names[lesson.id] = lesson.title;
  }
  return names;
}
