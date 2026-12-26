export type SessionOrigin =
  | "home"
  | "path"
  | "pathways"
  | "library"
  | "search"
  | "grammar"
  | "reader"
  /** The page after lessons 50 and 100 (components/CourseCheckpoint.tsx). */
  | "checkpoint";
export type SessionMode = "learn" | "review";
export type SessionCount = number | "all";
export type SessionScope = "practice";
export type SessionReviewMode = "flip" | "mc" | "typed" | "mix";

type SessionSearchParams = Pick<URLSearchParams, "get" | "getAll">;

export interface SessionLaunchOptions {
  lessonId: string;
  mode: SessionMode;
  count: SessionCount;
  scope?: SessionScope;
  rmode?: SessionReviewMode;
  /** Axis-2 exercise types (`?xt=`). Strictly more expressive than `rmode`,
   *  which cannot name subsets like {flip, typed}. When both are present the
   *  session prefers this one; `rmode` stays for older launch paths and for
   *  links already in the wild. */
  exerciseTypes?: ExerciseTypeSelection;
  origin: SessionOrigin;
  returnTo: string;
  pathwayId?: string;
}

export interface DailySessionLaunchOptions {
  language: LanguageCode;
  reviewCount: 0 | ReviewCount;
  learnCount: 0 | LearnCount;
  learnLessonId?: string;
  /** Grammar points and sentences beside the words; only with learnCount 0. */
  other?: { readonly grammar: number; readonly sentences: number };
  rmode?: SessionReviewMode;
  exerciseTypes?: ExerciseTypeSelection;
  origin: SessionOrigin;
  returnTo: string;
}

export interface ParsedSessionNavigation {
  mode: SessionMode | null;
  count: SessionCount | null;
  scope: SessionScope | null;
  rmode: SessionReviewMode | null;
  exerciseTypes: ExerciseTypeSelection | null;
  origin: SessionOrigin;
  returnTo: string;
  pathwayId?: string;
}

export interface SessionReturnTarget {
  origin: SessionOrigin;
  href: string;
  label: string;
}

export type SessionCompletionActionKind =
  | "return"
  | "continue-reviewing"
  | "learn-more"
  | "next-lesson";

export interface SessionCompletionAction {
  kind: SessionCompletionActionKind;
  label: string;
  href: string;
}

interface SessionCompletionOptions {
  lessonId: string;
  navigation: ParsedSessionNavigation;
  dueRemaining: number;
  newRemaining: number;
  nextLessonId: string | null;
  nextLessonTitle?: string | null;
  learnCount: number;
  reviewMode: SessionReviewMode;
}

export function trailOffersNextLesson(origin: SessionOrigin): boolean {
  return origin === "path" || origin === "pathways";
}

const FALLBACK_ORIGIN: SessionOrigin = "pathways";
const FALLBACK_RETURN_TO = "/pathways";
const MAX_RETURN_TO_LENGTH = 2048;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const MALFORMED_PERCENT = /%(?![0-9a-f]{2})/i;
export const PATHWAY_ID = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export const SESSION_ORIGINS: ReadonlySet<SessionOrigin> = new Set<SessionOrigin>([
  "home",
  "path",
  "pathways",
  "library",
  "search",
  "grammar",
  "reader",
  "checkpoint",
]);
const REVIEW_MODES = new Set<SessionReviewMode>(["flip", "mc", "typed", "mix"]);

import { ONE_WORD_TO_GO } from "./learnerTerms";
import { RETURN_TO_COURSE_MAP } from "./courseMapNames";

const RETURN_LABELS: Record<SessionOrigin, string> = {
  home: "Return to Home",
  path: "Return to Path",
  pathways: RETURN_TO_COURSE_MAP,
  library: "Return to Library",
  search: "Return to Search",
  grammar: "Return to Grammar",
  reader: "Return to Reader library",
  checkpoint: "Back to your summary",
};

function singleParam(params: SessionSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 ? values[0] : null;
}

function safelyDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function hasUnsafePathShape(pathname: string): boolean {
  if (
    pathname.startsWith("//") ||
    pathname.includes("\\") ||
    CONTROL_CHARACTER.test(pathname)
  ) {
    return true;
  }
  return pathname.split("/").some((segment) => segment === "." || segment === "..");
}

function classifyReturnTo(value: string | null): SessionOrigin | null {
  if (
    !value ||
    value.length > MAX_RETURN_TO_LENGTH ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    value.includes("#") ||
    CONTROL_CHARACTER.test(value) ||
    MALFORMED_PERCENT.test(value)
  ) {
    return null;
  }

  const queryIndex = value.indexOf("?");
  const pathname = queryIndex === -1 ? value : value.slice(0, queryIndex);
  const query = queryIndex === -1 ? "" : value.slice(queryIndex + 1);
  if (query.includes("?")) return null;

  let origin: SessionOrigin | null = null;
  if (pathname === "/" && query === "") origin = "home";
  else if (pathname === "/path" && query === "") origin = "path";
  else if (pathname === "/pathways") {
    const search = new URLSearchParams(query);
    const keys = [...search.keys()];
    if (keys.some((key) => key !== "p" && key !== "lesson") || search.getAll("p").length > 1 || search.getAll("lesson").length > 1) {
      return null;
    }
    const pathwayId = search.get("p");
    if (pathwayId !== null && !PATHWAY_ID.test(pathwayId)) return null;
    const lessonId = search.get("lesson");
    if (lessonId !== null && (!lessonId || lessonId.length > 512 || CONTROL_CHARACTER.test(lessonId))) return null;
    origin = "pathways";
  }
  // A pathway's own screen (lakes + new look): a session begun there returns
  // there. The segment is a pathway id as written, never encoded.
  else if (pathname.startsWith("/pathways/") && query === "" && PATHWAY_ID.test(pathname.slice("/pathways/".length))) {
    origin = "pathways";
  }
  // Exactly the two summaries: every other /lake address is a lake's screen.
  else if (pathname === "/lake" && (query === "lesson=50" || query === "lesson=100")) origin = "checkpoint";
  else if (pathname === "/reader/library" && query === "") origin = "reader";
  else if (pathname === "/library" && query === "") origin = "library";
  else if (/^\/library\/[^/]+$/.test(pathname) &&
    (query === "" || (query.startsWith("p=") && PATHWAY_ID.test(query.slice(2))))) origin = "library";
  else if (pathname === "/search") {
    const search = new URLSearchParams(query);
    const keys = [...search.keys()];
    // q plus the expanded meaning (g) and selected location (l).
    if (keys.some((key) => key !== "q" && key !== "g" && key !== "l" && key !== "lang")) return null;
    const language = search.get("lang");
    if (language !== null && !/^[a-z]{2}$/.test(language)) return null;
    for (const key of ["q", "g", "l", "lang"]) {
      if (search.getAll(key).length > 1) return null;
      const value = search.get(key);
      if (value !== null && (CONTROL_CHARACTER.test(value) || value.length > 512)) return null;
    }
    if (search.get("l") !== null && search.get("g") === null) return null;
    origin = "search";
  }
  else if (
    query === "" &&
    (pathname === "/grammar" ||
      pathname === "/grammar/review" ||
      /^\/grammar\/(?:lessons|concepts|practice)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pathname))
  ) {
    origin = "grammar";
  }
  if (!origin) return null;

  let decodedPathname = pathname;
  for (let depth = 0; depth < 3; depth++) {
    if (hasUnsafePathShape(decodedPathname)) return null;
    const decoded = safelyDecode(decodedPathname);
    if (decoded === null) return null;
    if (decoded === decodedPathname) break;
    decodedPathname = decoded;
  }
  if (hasUnsafePathShape(decodedPathname)) return null;

  if (
    origin === "library" &&
    decodedPathname !== "/library" &&
    !/^\/library\/[^/]+$/.test(decodedPathname)
  ) {
    return null;
  }

  return origin;
}

function normalizeNavigationPair(
  origin: SessionOrigin | string | null,
  returnTo: string | null
): Pick<ParsedSessionNavigation, "origin" | "returnTo"> {
  const allowedOrigin = SESSION_ORIGINS.has(origin as SessionOrigin)
    ? (origin as SessionOrigin)
    : null;
  const returnOrigin = classifyReturnTo(returnTo);
  if (!allowedOrigin || returnOrigin !== allowedOrigin || !returnTo) {
    return { origin: FALLBACK_ORIGIN, returnTo: FALLBACK_RETURN_TO };
  }
  return { origin: allowedOrigin, returnTo };
}

function parseCount(value: string | null): SessionCount | null {
  if (value === "all") return "all";
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : null;
}

export function isAllowedSessionReturnTo(value: string | null): value is string {
  return classifyReturnTo(value) !== null;
}

export interface SearchSelection {
  /** Course explicitly named by the Search link. */
  language?: LanguageCode | null;
  /** Expanded meaning group key. */
  group?: string | null;
  /** Selected location key within that group. */
  location?: string | null;
}

/**
 * Search return target: the query plus, when present, the expanded
 * meaning and selected location, so returning from a lesson restores the
 * exact choice. Oversized or control-character keys are dropped rather than
 * producing a URL the return validation would refuse.
 */
export function buildSearchReturnTo(query: string, selection: SearchSelection = {}): string {
  const base = new URLSearchParams();
  if (query.length > 0) base.set("q", query);
  if (selection.language) base.set("lang", selection.language);
  if (base.size === 0) return "/search";
  const params = new URLSearchParams(base);
  const usable = (value: string | null | undefined): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= 512 && !CONTROL_CHARACTER.test(value);
  if (query.length > 0 && usable(selection.group)) {
    params.set("g", selection.group);
    if (usable(selection.location)) params.set("l", selection.location);
  }
  const href = `/search?${params.toString()}`;
  return href.length <= MAX_RETURN_TO_LENGTH ? href : `/search?${base.toString()}`;
}

export function buildPathwaysReturnTo(pathwayId: string, lessonId?: string): string {
  if (!PATHWAY_ID.test(pathwayId)) return "/pathways";
  const search = new URLSearchParams({p:pathwayId});
  if (lessonId && lessonId.length <= 512 && !CONTROL_CHARACTER.test(lessonId)) search.set("lesson",lessonId);
  return "/pathways?" + search.toString();
}

/**
 * The Library's address for a lesson. With a pathway it keeps `?p=`, which the lesson page reads to load that
 * pathway's core words and polish: without it the word list is not the one the learner left.
 */
export function buildLibraryReturnTo(lessonId: string, pathwayId?: string | null): string {
  if (!lessonId) return "/library";
  const path = `/library/${encodeURIComponent(lessonId)}`;
  return pathwayId && PATHWAY_ID.test(pathwayId) ? `${path}?p=${encodeURIComponent(pathwayId)}` : path;
}

export function buildSessionUrl(options: SessionLaunchOptions): string {
  const navigation = normalizeNavigationPair(options.origin, options.returnTo);
  const params = new URLSearchParams();
  params.set("mode", options.mode);
  params.set("count", String(options.count));
  if (options.scope) params.set("scope", options.scope);
  if (options.rmode) params.set("rmode", options.rmode);
  if (options.exerciseTypes) {
    params.set("xt", serializeExerciseTypes(options.exerciseTypes));
  }
  if (options.pathwayId && PATHWAY_ID.test(options.pathwayId)) {
    params.set("p", options.pathwayId);
  }
  params.set("origin", navigation.origin);
  params.set("returnTo", navigation.returnTo);
  return `/session/${encodeURIComponent(options.lessonId)}?${params.toString()}`;
}

export function missedPracticeLink(
  missedId: string | null, lang: string, returnHref: string, reviewMode: SessionReviewMode,
  /** The learner's stored choices: practice keeps the kind of exercise they picked. */
  exerciseTypes?: ExerciseTypeSelection,
) {
  if (!missedId) return null;
  const parsed = parseMissedSessionId(missedId);
  const origin = classifyReturnTo(returnHref);
  if (!parsed || parsed.lang !== lang || !origin) return null;
  return {
    count: parsed.nids.length,
    href: buildSessionUrl({
      lessonId: missedId, mode: "review", scope: "practice", count: "all",
      rmode: reviewMode, exerciseTypes, origin, returnTo: returnHref,
    }),
  };
}

export function parseSessionPathwayId(params: SessionSearchParams): string | null {
  const pathwayId = singleParam(params, "p");
  return pathwayId && PATHWAY_ID.test(pathwayId) ? pathwayId : null;
}

export function buildDailySessionUrl(
  options: DailySessionLaunchOptions
): string {
  const navigation = normalizeNavigationPair(options.origin, options.returnTo);
  const params = new URLSearchParams();
  params.set("review", String(options.reviewCount));
  params.set("learn", String(options.learnCount));
  if (options.other) {
    params.set("grammar", String(options.other.grammar));
    params.set("sentences", String(options.other.sentences));
  }
  if (options.learnLessonId) params.set("lesson", options.learnLessonId);
  if (options.rmode) params.set("rmode", options.rmode);
  if (options.exerciseTypes) {
    params.set("xt", serializeExerciseTypes(options.exerciseTypes));
  }
  params.set("origin", navigation.origin);
  params.set("returnTo", navigation.returnTo);
  return (
    "/session/" +
    encodeURIComponent(dailySessionId(options.language)) +
    "?" +
    params.toString()
  );
}

/**
 * Home's review launch: the review queue, whatever is due. It takes no
 * learn count and names no lesson: the learn part is zero here, so the daily builder gives the session no new word.
 */
export function buildReviewSessionUrl(
  options: Omit<DailySessionLaunchOptions, "learnCount" | "learnLessonId" | "reviewCount"> & { reviewCount: ReviewCount }
): string {
  const { language, reviewCount, other, rmode, exerciseTypes, origin, returnTo } = options;
  return buildDailySessionUrl({ language, reviewCount, learnCount: 0, other, rmode, exerciseTypes, origin, returnTo });
}

export function parseSessionNavigation(
  params: SessionSearchParams
): ParsedSessionNavigation {
  const modeValue = singleParam(params, "mode");
  const scopeValue = singleParam(params, "scope");
  const reviewModeValue = singleParam(params, "rmode");
  const navigation = normalizeNavigationPair(
    singleParam(params, "origin"),
    singleParam(params, "returnTo")
  );

  const pathwayId = parseSessionPathwayId(params);
  return {
    mode: modeValue === "learn" || modeValue === "review" ? modeValue : null,
    count: parseCount(singleParam(params, "count")),
    scope: scopeValue === "practice" ? scopeValue : null,
    rmode: REVIEW_MODES.has(reviewModeValue as SessionReviewMode)
      ? (reviewModeValue as SessionReviewMode)
      : null,
    exerciseTypes: parseExerciseTypes(singleParam(params, "xt")),
    ...navigation,
    ...(pathwayId ? { pathwayId } : {}),
  };
}

/**
 * What the session page plays at this address, for the course gate and the page alike: Learn, Review, or null for a
 * practice link that does not say Review exactly once. Missed words play only as such a practice. A daily session has
 * its own parts and is not asked about here.
 */
export function sessionPlayMode(lessonId: string, params: SessionSearchParams): SessionMode | null {
  // Unit and milestone sessions are review-only, and unit:<n>:learn is Learn: no query input changes them.
  if (isUnitLearnSessionId(lessonId)) return "learn";
  if (isUnitSessionId(lessonId)) return "review";
  const { mode, scope } = parseSessionNavigation(params);
  const practice = scope === "practice";
  if (mode === "review") return isMissedSessionId(lessonId) && !practice ? null : "review";
  return practice || isMissedSessionId(lessonId) ? null : "learn";
}

function practiceReturnsToOrigin(id?: string): boolean {
  return id !== undefined && (isCustomSessionId(id) || isReadingSessionId(id) || isMissedSessionId(id));
}

export function sessionEndReturnLabel(target: SessionReturnTarget): string {
  return target.label;
}

export function getSessionReturnTarget(
  navigation: ParsedSessionNavigation,
  lessonId?: string
): SessionReturnTarget {
  if (navigation.scope === "practice" && navigation.origin !== "checkpoint" && !practiceReturnsToOrigin(lessonId)) {
    return {
      origin: "library",
      href: buildLibraryReturnTo(lessonId ?? "", navigation.pathwayId),
      label: RETURN_LABELS.library,
    };
  }
  return {
    origin: navigation.origin,
    href: navigation.returnTo,
    label: RETURN_LABELS[navigation.origin],
  };
}

/** Where Sentences leads to unless a summary opened it. */
export const SENTENCES_HOME: SessionReturnTarget = { origin: "home", href: "/", label: RETURN_LABELS.home };

/** The way out of Sentences, for its wait and its page alike: back to the summary after lesson 50 or 100 that opened it, else Home. */
export function sentencesReturnTarget(params: SessionSearchParams): SessionReturnTarget {
  const navigation = parseSessionNavigation(params);
  return navigation.origin === "checkpoint" ? getSessionReturnTarget(navigation) : SENTENCES_HOME;
}

export function buildSessionCompletionActions(
  options: SessionCompletionOptions
): SessionCompletionAction[] {
  const target = getSessionReturnTarget(options.navigation, options.lessonId);
  const actions: SessionCompletionAction[] = [
    { kind: "return", label: sessionEndReturnLabel(target), href: target.href },
  ];

  if (options.navigation.scope === "practice") return actions;

  const launchContext = {
    origin: target.origin,
    returnTo: target.href,
    ...(options.navigation.pathwayId
      ? { pathwayId: options.navigation.pathwayId }
      : {}),
  } as const;
  if (options.dueRemaining > 0) {
    actions.push({
      kind: "continue-reviewing",
      label: "Continue reviewing",
      href: buildSessionUrl({
        lessonId: options.lessonId,
        mode: "review",
        count: "all",
        rmode: options.reviewMode,
        ...launchContext,
      }),
    });
  }
  if (options.newRemaining > 0) {
    const count = Math.min(5, options.newRemaining);
    actions.push({
      kind: "learn-more",
      label: options.newRemaining === 1 && !isVirtualSessionId(options.lessonId)
        ? ONE_WORD_TO_GO : `Learn ${count} more`,
      href: buildSessionUrl({
        lessonId: options.lessonId,
        mode: "learn",
        count,
        ...launchContext,
      }),
    });
  }
  if (trailOffersNextLesson(target.origin) && options.nextLessonId) {
    const title = options.nextLessonTitle?.trim();
    if (title) {
      actions.push({
        kind: "next-lesson",
        label: `Up next: ${title}`,
        href: buildSessionUrl({
          lessonId: options.nextLessonId,
          mode: "learn",
          count: options.learnCount,
          ...launchContext,
        }),
      });
    }
  }
  return actions;
}
import {
  dailySessionId, parseMissedSessionId, isCustomSessionId, isReadingSessionId, isMissedSessionId, isVirtualSessionId,
  isUnitLearnSessionId, isUnitSessionId,
  type LanguageCode,
  type LearnCount,
  type ReviewCount,
} from "./content";
import {
  parseExerciseTypes,
  serializeExerciseTypes,
  type ExerciseTypeSelection,
} from "./exerciseTypes";
