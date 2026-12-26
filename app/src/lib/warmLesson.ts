import { loadIndex, resolveSessionLesson, type LanguageCode } from "./content";
import { guidedPlayOrderLaunch } from "./guidedLessonChoice";

/**
 * Reads what a lesson asks for when it opens, so that it is in memory by then. It decides nothing: the lesson makes
 * its own choice again. It writes nothing, as long as the caller holds the card edits (holdDisplayOverrides).
 * A failure is silent here, because no failure is kept: the lesson asks again, and says itself what is wrong.
 */
export async function warmLesson(language: LanguageCode, lessonId: string): Promise<void> {
  try {
    if (await guidedPlayOrderLaunch(language, lessonId)) return;
    await resolveSessionLesson(await loadIndex(language), lessonId);
  } catch {
    // The lesson asks again.
  }
}
