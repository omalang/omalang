import type { LanguageCode } from "@/lib/content";

/** The welcome's words that the dialog (TrailheadDialog) and its still picture (BootWelcome) both show. */
export const TRAILHEAD_NATIVE: Partial<Record<LanguageCode, { name: string; hello?: string }>> = {
  de: { name: "Deutsch" },
  es: { name: "español" },
  fr: { name: "français" },
  it: { name: "italiano" },
  ru: { name: "русский" },
  uk: { name: "українська" },
  fi: { name: "suomi", hello: "Tervetuloa" },
  sv: { name: "svenska", hello: "Välkommen" },
};

export const TRAILHEAD_WORDS = {
  welcome: "Welcome",
  title: "What would you like to learn?",
  preparing: "Preparing your first lesson…",
  customise: "Choose how you practise",
  signIn: "Sign in",
  practice: {
    title: "How do you want to practise?",
    typing: "Typing",
    typingDetail: "Slower and harder, but you remember more.",
    choice: "Multiple choice",
    choiceDetail: "Quicker and easier.",
    note: "You can change this in Settings.",
  },
} as const;
