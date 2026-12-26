import type { LanguageCode } from "./content";

export type CourseCheckpointAt = 50 | 100;
/** An empty list turns the page off. */
export const CAN_DO_LANGUAGES: readonly LanguageCode[] = [];
/** grammar: true when the line needs a Pattern, not only words. */
export interface CanDoLine { readonly text: string; readonly grammar?: true }
/** Each line completes "You can now …". The lines at 100 say what is new since 50. */
export const CAN_DO: Readonly<Record<CourseCheckpointAt, readonly CanDoLine[]>> = {
  50: [],
  100: [],
};
export const canDoLines = (language: string, at: CourseCheckpointAt): readonly CanDoLine[] =>
  (CAN_DO_LANGUAGES as readonly string[]).includes(language) ? CAN_DO[at] : [];
