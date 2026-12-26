/**
 * TB2 feedback mail, shared by Settings and Known issues.
 *
 * A mailto link to the product's optional feedback address
 * (PRODUCT.feedbackEmail), prefilled with exactly four facts: the build, the
 * course language, the current look and a fixed screen category. Nothing
 * else is ever added: no path, query, fragment, document or section id,
 * browser, screen size, device or account identifier, and no other value a
 * caller passes. Each fact is checked against a closed list; anything it
 * cannot vouch for is written as "unknown" (or "other" for the screen),
 * never echoed.
 */
import { resolveFeedbackEmail } from "./product";

export const FEEDBACK_ROUTES = [
  "home",
  "lesson",
  "review",
  "reader",
  "library",
  "settings",
  "account",
  "other",
] as const;
export type FeedbackRoute = (typeof FEEDBACK_ROUTES)[number];

export const FEEDBACK_LOOKS = ["forest", "lakeland"] as const;
export type FeedbackLook = (typeof FEEDBACK_LOOKS)[number];

export const FEEDBACK_SUBJECT = "Feedback";
export const FEEDBACK_FIELD_SEPARATOR = "--- Added automatically. You can delete it. ---";
export const FEEDBACK_FIELD_NAMES = ["Build", "Language", "Look", "Screen"] as const;
export const FEEDBACK_UNKNOWN = "unknown";

/** The first path segment to its category. A Map, so no inherited key matches. */
const FIRST_SEGMENT_ROUTES: ReadonlyMap<string, FeedbackRoute> = new Map<string, FeedbackRoute>([
  ["learn", "lesson"],
  ["lesson", "lesson"],
  ["lessons", "lesson"],
  ["session", "lesson"],
  ["review", "review"],
  ["reader", "reader"],
  ["read", "reader"],
  ["library", "library"],
  ["settings", "settings"],
  ["language", "settings"],
  ["known-words", "settings"],
  ["known-issues", "settings"],
  ["reports", "settings"],
  ["attributions", "settings"],
  ["account", "account"],
  ["login", "account"],
]);

export function isFeedbackRoute(value: unknown): value is FeedbackRoute {
  return typeof value === "string" && (FEEDBACK_ROUTES as readonly string[]).includes(value);
}

/** A path's fixed category. Every Reader document or section route is just
 *  "reader"; anything unrecognised is "other". The path itself is never kept. */
export function feedbackRouteCategory(pathname: unknown): FeedbackRoute {
  if (typeof pathname !== "string" || !pathname.startsWith("/") || pathname.startsWith("//")) {
    return "other";
  }
  const path = pathname.split(/[?#]/, 1)[0];
  const first = path.split("/").find((segment) => segment !== "");
  if (first === undefined) return "home";
  return FIRST_SEGMENT_ROUTES.get(first.toLowerCase()) ?? "other";
}

const BUILD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._:\u00b7-]{0,63}$/;
const LANGUAGE_PATTERN = /^[a-z]{2,3}$/;

function safeBuild(build: unknown): string {
  return typeof build === "string" && BUILD_PATTERN.test(build) ? build : FEEDBACK_UNKNOWN;
}

function safeLanguage(language: unknown, languages: readonly string[]): string {
  return typeof language === "string" && LANGUAGE_PATTERN.test(language) && languages.includes(language)
    ? language
    : FEEDBACK_UNKNOWN;
}

function safeLook(look: unknown): string {
  return typeof look === "string" && (FEEDBACK_LOOKS as readonly string[]).includes(look)
    ? look
    : FEEDBACK_UNKNOWN;
}

export interface FeedbackMailInput {
  readonly to: string | null | undefined;
  /** buildLabel() / BUILD_COMMIT. */
  readonly build: string;
  /** The course language; checked against `languages`. */
  readonly language: string | null;
  /** The product's languages (PRODUCT.languageAllowlist). */
  readonly languages: readonly string[];
  readonly look: FeedbackLook;
  readonly route: FeedbackRoute;
}

/** The four prefilled facts, in order. */
export function feedbackFields(
  input: Omit<FeedbackMailInput, "to">
): ReadonlyArray<readonly [string, string]> {
  return [
    ["Build", safeBuild(input.build)],
    ["Language", safeLanguage(input.language, input.languages)],
    ["Look", safeLook(input.look)],
    ["Screen", isFeedbackRoute(input.route) ? input.route : "other"],
  ];
}

/** The mailto link, or null when there is no valid recipient. */
export function feedbackMailto(input: FeedbackMailInput): string | null {
  const to = resolveFeedbackEmail(input.to);
  if (!to) return null;
  const fields = feedbackFields({
    build: input.build,
    language: input.language,
    languages: input.languages,
    look: input.look,
    route: input.route,
  });
  const body = ["", "", FEEDBACK_FIELD_SEPARATOR, ...fields.map(([name, value]) => `${name}: ${value}`)].join("\r\n");
  return `mailto:${to}?subject=${encodeURIComponent(FEEDBACK_SUBJECT)}&body=${encodeURIComponent(body)}`;
}
