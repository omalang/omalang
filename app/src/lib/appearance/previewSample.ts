import { APPEARANCES, type AppearanceId, type Mode } from "./ids";
import { APPEARANCE_COPY } from "./copy";
import { displayTarget, findLessonMeta, loadIndex, resolveSessionLesson, type LanguageCode, type LessonMember } from "@/lib/content";
import { cardGloss } from "@/lib/learnerGloss";
import { primaryExample } from "@/lib/cardExample";
import { readDailyLessonSelection } from "@/lib/dailyLessonSelection";
import { localStore } from "@/lib/safeStorage";

export interface PreviewSample { word: string; meaning: string; example: string | null; lang: LanguageCode }

/** Two letters of the course language, for the font samples. */
export function sampleLetters(lang: string): string {
  if (lang === "ru") return "Яя";
  if (lang === "uk") return "Її";
  if (lang === "sv") return "Åå";
  return "Ää";
}

export function appearanceCaption(id: AppearanceId, mode: Mode): string {
  return `${APPEARANCES[id].name} · ${APPEARANCE_COPY.mode[mode]}`;
}

/** The first member of the learner's lesson with a word and a meaning; its own example or none. */
export function previewSampleFrom(members: readonly LessonMember[], lang: LanguageCode): PreviewSample | null {
  for (const m of members) {
    const word = displayTarget(m, lang).trim();
    const meaning = cardGloss(m).trim();
    if (word && meaning) return { word, meaning, example: primaryExample(m)?.text ?? null, lang };
  }
  return null;
}

/** A word from the learner's current lesson (Home's stored selection), or from the course's first lesson when none is stored or it is stale. Read only. */
export async function loadPreviewSample(lang: LanguageCode): Promise<PreviewSample | null> {
  const index = await loadIndex(lang);
  const selection = readDailyLessonSelection(localStore(), lang);
  const stored = selection && selection.contentVersion === index.version && findLessonMeta(index, selection.lessonId)
    ? selection.lessonId : null;
  // Home's lesson when it is stored and current; else the course's first lesson (real data, already in the index).
  const lessonId = stored ?? index.lessons[0]?.id;
  if (!lessonId) return null;
  const lesson = await resolveSessionLesson(index, lessonId);
  return lesson ? previewSampleFrom(lesson.members, lang) : null;
}
