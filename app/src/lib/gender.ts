import {
  displayBareTarget,
  infinitiveMarkerForLanguage,
  leadingGenderArticle,
  type LessonMember,
} from "./content";

type GenderMember = Pick<LessonMember, "target" | "pos" | "extras"> &
  Partial<Pick<LessonMember, "npos">>;

export interface GenderPrompt {
  answer: string;
  options: string[];
  alternates?: string[];
}

const GENDER_OPTIONS: Record<string, readonly string[]> = {
  de: ["masculine", "feminine", "neuter"],
  sv: ["common", "neuter"],
  ru: ["masculine", "feminine", "neuter"],
  es: ["masculine", "feminine"],
  fr: ["masculine", "feminine"],
  it: ["masculine", "feminine"],
  pt: ["masculine", "feminine"],
  pl: [
    "masculine-personal",
    "masculine-animate",
    "masculine-inanimate",
    "masculine",
    "feminine",
    "neuter",
  ],
};

const ARTICLE_OPTIONS: Record<string, readonly string[]> = {
  de: ["der", "die", "das"],
  sv: ["en", "ett"],
  es: ["el", "la"],
  fr: ["le", "la"],
  it: ["il", "la"],
  pt: ["o", "a"],
};

function forms(member: GenderMember): Record<string, unknown> | null {
  const value = member.extras?.["forms"];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function acceptedAlternates(
  value: unknown,
  options: readonly string[],
  answer: string
): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string =>
      typeof item === "string" && options.includes(item) && item !== answer
  );
}

export function grammaticalArticle(
  member: GenderMember,
  language?: string
): string | null {
  if ((member.npos ?? member.pos) !== "noun") return null;
  const explicit = leadingGenderArticle(member.target, language);
  if (explicit) return explicit;
  const value = forms(member)?.["article"];
  if (typeof value === "string" && value.trim()) return value.trim();
  if (!language) return null;
  return leadingGenderArticle(member.target, language);
}

export interface CardTargetParts {
  article: string | null;
  infinitiveMarker: string | null;
  value: string;
}

/** Display-only target split. Typed comparison and stored target stay bare. */
export function cardTargetParts(
  member: GenderMember,
  language?: string
): CardTargetParts {
  const value = displayBareTarget(member).trim();
  const article = grammaticalArticle(member, language);
  const infinitiveMarker = grammaticalInfinitiveMarker(member, language);
  const marker = article ?? infinitiveMarker;
  if (!marker) return { article: null, infinitiveMarker: null, value };
  const prefix = `${marker.toLocaleLowerCase()} `;
  return {
    article,
    infinitiveMarker,
    value: value.toLocaleLowerCase().startsWith(prefix)
      ? value.slice(marker.length).trimStart()
      : value,
  };
}

export function grammaticalInfinitiveMarker(
  member: GenderMember,
  language?: string
): string | null {
  if ((member.npos ?? member.pos) !== "verb") return null;
  return infinitiveMarkerForLanguage(language);
}

export function grammaticalGender(member: GenderMember): string | null {
  if ((member.npos ?? member.pos) !== "noun") return null;
  const value = forms(member)?.["gender"];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function genderPrompt(member: GenderMember, language: string): GenderPrompt | null {
  if ((member.npos ?? member.pos) !== "noun") return null;
  const metadataForms = forms(member);
  const article = grammaticalArticle(member, language);
  if (article) {
    const options = ARTICLE_OPTIONS[language];
    if (options?.includes(article)) {
      const alternates = acceptedAlternates(
        metadataForms?.["article_alternates"],
        options,
        article
      );
      return alternates.length
        ? { answer: article, options: [...options], alternates }
        : { answer: article, options: [...options] };
    }
  }

  const gender = grammaticalGender(member);
  if (!gender) return null;
  const options = GENDER_OPTIONS[language];
  if (!options?.includes(gender)) return null;
  const alternates = acceptedAlternates(
    metadataForms?.["gender_alternates"],
    options,
    gender
  );
  return alternates.length
    ? { answer: gender, options: [...options], alternates }
    : { answer: gender, options: [...options] };
}

export function isAcceptedGenderAnswer(
  prompt: GenderPrompt,
  option: string
): boolean {
  return option === prompt.answer || (prompt.alternates ?? []).includes(option);
}

export function hasGenderExercise(member: GenderMember, language: string): boolean {
  return genderPrompt(member, language) !== null;
}

export function bareTargetForTyping(member: GenderMember, language: string): string {
  const marker =
    grammaticalArticle(member, language) ??
    grammaticalInfinitiveMarker(member, language);
  if (!marker) return member.target;
  const target = member.target.trim();
  return target.toLocaleLowerCase().startsWith(`${marker.toLocaleLowerCase()} `)
    ? target.slice(marker.length).trimStart()
    : target;
}

/** Bare noun shown by the directionless gender exercise. Legacy content may
 * still store its article inside target, so using the ordinary display lemma
 * here would reveal the answer. */
export function genderQuestionTarget(member: GenderMember, language: string): string {
  return bareTargetForTyping(member, language);
}
