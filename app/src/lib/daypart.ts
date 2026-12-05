import type { LanguageCode } from "./content";

/** The learner's part of the day, from their own clock. */
export type Daypart = "dawn" | "day" | "dusk" | "night";

export function daypartAt(hour: number): Daypart {
  if (hour >= 5 && hour < 10) return "dawn";
  if (hour >= 10 && hour < 17) return "day";
  if (hour >= 17 && hour < 22) return "dusk";
  return "night";
}

const GREETINGS: Partial<Record<LanguageCode, Record<"morning" | "day" | "evening", string>>> = {
  fi: { morning: "Hyvää huomenta", day: "Hyvää päivää", evening: "Hyvää iltaa" },
  sv: { morning: "God morgon", day: "God dag", evening: "God kväll" },
};
const ENGLISH = { morning: "Good morning", day: "Good afternoon", evening: "Good evening" };

/**
 * Home's greeting in the language being learned, with its English beside it.
 * Late night still says good evening: "good night" is a farewell.
 */
export function greetingFor(language: LanguageCode, hour: number): { native: string | null; english: string } {
  const part = hour >= 5 && hour < 10 ? "morning" : hour >= 10 && hour < 17 ? "day" : "evening";
  return { native: GREETINGS[language]?.[part] ?? null, english: ENGLISH[part] };
}
