/**
 * Report a problem.
 *
 * Every report names its screen and carries stable reason codes: the back end
 * groups reports by code, so a code never changes meaning. The display text may
 * be reworded freely. `{lang}` in a label is the course language's name.
 */
import { feedbackRouteCategory, isFeedbackRoute, type FeedbackLook, type FeedbackRoute } from "./feedback";

export type ReportScreen =
  | "vocab_card"
  | "sentence"
  | "grammar_exercise"
  | "grammar_explanation"
  | "reader"
  | "app";

export interface ReportReasonOption {
  readonly code: string;
  readonly label: string;
}

export const REPORT_REASONS: Readonly<Record<ReportScreen, readonly ReportReasonOption[]>> = {
  vocab_card: [
    { code: "vocab.wrong_meaning", label: "Wrong meaning or translation" },
    { code: "vocab.wrong_form", label: "Wrong form or spelling (including inflection or gender)" },
    { code: "vocab.answer_rejected", label: "My answer should have been accepted" },
    { code: "vocab.wrong_lesson", label: "Wrong word for this lesson, or a duplicate card" },
  ],
  sentence: [
    { code: "sentence.unnatural_target", label: "Not natural {lang}" },
    { code: "sentence.unnatural_translation", label: "Not a natural translation" },
    { code: "sentence.more_than_one_answer", label: "My answer also fits the blank" },
    { code: "sentence.wrong_link", label: "Wrong word linked or wrong hint" },
    { code: "sentence.too_hard", label: "Too hard for this point in the course" },
  ],
  grammar_exercise: [
    { code: "grammar.unnatural_target", label: "Not natural {lang}" },
    { code: "grammar.prompt_unclear", label: "English prompt or translation is unclear or wrong" },
    { code: "grammar.answer_rejected", label: "My answer should have been accepted" },
    { code: "grammar.feedback_wrong", label: "Feedback or explanation is wrong or confusing" },
    { code: "grammar.not_taught", label: "Tests something the lesson hasn't taught yet" },
  ],
  grammar_explanation: [
    { code: "explanation.wrong", label: "The explanation is wrong" },
    { code: "explanation.unclear", label: "Unclear, or uses a term that wasn't explained" },
    { code: "explanation.example_unnatural", label: "An example isn't natural {lang}" },
    { code: "explanation.example_translation", label: "An example's translation is wrong" },
    { code: "explanation.wrong_link", label: "A word is linked to the wrong card" },
  ],
  reader: [
    { code: "reader.wrong_gloss", label: "Wrong gloss or translation for a word" },
    { code: "reader.wrong_link", label: "Word linked to the wrong card" },
    { code: "reader.text_error", label: "Typo or unnatural text" },
    { code: "reader.too_hard", label: "Too hard for my level" },
  ],
  app: [
    { code: "app.broken", label: "Something is broken or didn't work" },
    { code: "app.slow", label: "Didn't load or was very slow" },
    { code: "app.looks_wrong", label: "Looks wrong (layout, text cut off, dark mode)" },
    { code: "app.progress", label: "Lost progress or wrong progress" },
    { code: "app.confusing", label: "Confusing: I didn't know what to do" },
  ],
};

/** The owner's pacing report on a vocabulary card (legacy kind too_early). */
export const OWNER_VOCAB_REASONS: readonly ReportReasonOption[] = [
  { code: "vocab.too_early", label: "Too early in the course" },
];

const ALL_REASONS = new Map(
  [...Object.values(REPORT_REASONS).flat(), ...OWNER_VOCAB_REASONS].map((option) => [option.code, option.label]),
);

export const REPORT_SCREEN_TITLES: Readonly<Record<ReportScreen, string>> = {
  vocab_card: "Report a problem with this word",
  sentence: "Report a problem with this sentence",
  grammar_exercise: "Report a problem with this exercise",
  grammar_explanation: "Report a problem with this explanation",
  reader: "Report a problem with this word",
  app: "Report a problem with the app",
};

/** A reason's display text, or the code itself for a code this build doesn't know. */
export function reasonLabel(code: string, languageName: string): string {
  return (ALL_REASONS.get(code) ?? code).replaceAll("{lang}", languageName);
}

const REASON_CODE = /^[a-z_]+\.[a-z_]+$/;
/** Reason codes as sent: known shape, deduplicated, at most 10. */
export function normalizedReasons(codes: readonly string[]): string[] {
  return [...new Set(codes.filter((code) => REASON_CODE.test(code)))].slice(0, 10);
}

interface ReportShape {
  readonly screen?: unknown;
  readonly reasons?: unknown;
  readonly remove?: unknown;
  readonly occurrence_id?: unknown;
}
const reasonList = (event: ReportShape): string[] =>
  Array.isArray(event.reasons) ? event.reasons.filter((code): code is string => typeof code === "string") : [];

/**
 * Whether a report hides its word's card (spec: the hiding rule). Older
 * reports, made before screens existed, keep hiding as they always did; a new
 * report hides only from a vocabulary card with a vocabulary reason AND
 * `remove: true` (r3: the reporter asked to remove the word). A report about a
 * sentence, the Reader, grammar or the app never hides a word's card.
 */
export function reportHidesCard(event: ReportShape): boolean {
  if (event.screen === undefined) return true;
  return event.screen === "vocab_card" && event.remove === true && reasonList(event).some((code) => code.startsWith("vocab."));
}

export type ReportStatusKind = "sent" | "hiding" | "resolved" | "retracted" | "gone";

/** A report's status on /reports (spec r3): "hiding" (shown as "Removed") only
 *  for a report that hides its word; every other report is "sent". */
export function reportStatusOf(input: {
  event: ReportShape;
  retracted: boolean;
  /** Whether the word is still in the course (its nid has a current card). */
  inCourse: boolean;
  /** Whether the reported card is still the current card. */
  matchesCurrent: boolean;
}): ReportStatusKind {
  if (input.retracted) return "retracted";
  if (!reportHidesCard(input.event)) return "sent";
  if (!input.inCourse) return "gone";
  return input.matchesCurrent ? "hiding" : "resolved";
}

/** The sentence occurrence a sentence content report withholds, if any. */
export function reportWithheldOccurrence(event: ReportShape): string | null {
  return event.screen === "sentence" &&
    typeof event.occurrence_id === "string" &&
    reasonList(event).some((code) => code.startsWith("sentence."))
    ? event.occurrence_id
    : null;
}

interface ReportIdentity {
  readonly id: string;
  readonly ts: string;
  readonly concept: string;
  readonly lang?: string;
}
const before = (a: ReportIdentity, b: ReportIdentity) => a.ts !== b.ts ? a.ts < b.ts : a.id < b.id;

/**
 * The sentence occurrences this language's sentence reports withhold. A later
 * Unreport (report_retract, same concept and language) cancels the reports
 * before it, as it does for cards.
 */
export function withheldSentenceOccurrences(
  reports: readonly (ReportIdentity & ReportShape)[],
  retracts: readonly ReportIdentity[],
  language: string,
): string[] {
  const latest = new Map<string, ReportIdentity>();
  for (const retract of retracts) {
    if (retract.lang !== language) continue;
    const previous = latest.get(retract.concept);
    if (!previous || before(previous, retract)) latest.set(retract.concept, retract);
  }
  const withheld = new Set<string>();
  for (const report of reports) {
    if (report.lang !== language) continue;
    const occurrence = reportWithheldOccurrence(report);
    if (!occurrence) continue;
    const retract = latest.get(report.concept);
    if (retract && before(report, retract)) continue;
    withheld.add(occurrence);
  }
  return [...withheld];
}

/** The legacy `kind`, kept for older readers of report_error. */
export function legacyReportKind(reasons: readonly string[]): "wrong_translation" | "too_early" | "other" {
  if (reasons.includes("vocab.wrong_meaning")) return "wrong_translation";
  if (reasons.includes("vocab.too_early")) return "too_early";
  return "other";
}

/** Where a report was made (TB2 B): the build, the look in force and a CLOSED
 *  screen category. Never the path, query, fragment, document or section id,
 *  viewport or user agent. */
export interface ReportContext {
  readonly build: string;
  readonly route?: FeedbackRoute;
  readonly look?: FeedbackLook;
}

export function reportContext(build: string, look?: FeedbackLook): ReportContext {
  const lookPart = look === "forest" || look === "lakeland" ? { look } : {};
  if (typeof window === "undefined") return { build, ...lookPart };
  return { build, route: feedbackRouteCategory(window.location?.pathname), ...lookPart };
}

/** The server's per-event limit is 8,192 bytes; keep a margin for the envelope. */
export const REPORT_EVENT_MAX_BYTES = 7_900;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** Shorten the note (the only free-length field) until the event fits. */
export function fitReportNote<T extends { note?: string }>(event: T): T {
  if (bytes(event) <= REPORT_EVENT_MAX_BYTES || event.note === undefined) return event;
  let note = event.note;
  while (note.length > 0 && bytes({ ...event, note }) > REPORT_EVENT_MAX_BYTES) {
    note = note.slice(0, Math.floor(note.length * 0.9));
  }
  return { ...event, note };
}

/** The route key of an app report's concept: "app:home", "app:session", ... */
export function appReportConcept(pathname: string): string {
  const first = pathname.split("/").filter(Boolean)[0] ?? "home";
  return `app:${first.replace(/[^a-z0-9-]/gi, "").toLowerCase() || "home"}`;
}

/** TB2 B: an app report's concept from a closed screen category (never a path):
 *  "app:home", "app:reader", ... and "app:other" when unknown. */
export function appReportConceptForRoute(route: unknown): string {
  return `app:${isFeedbackRoute(route) ? route : "other"}`;
}
