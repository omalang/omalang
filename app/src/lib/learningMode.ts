/**
 * The learning mode: the one switch
 * every gate reads.
 *
 * "unrestricted" only when the owner Settings toggle ("Test view", stored
 * per account) is on AND either a confirmed owner account is
 * signed in (profiles.is_admin) or the build is a preview build (which has no
 * account). In a public build, no account means no owner. Otherwise
 * "guided": today's gates. The grammar lesson gate takes it as grammarPools'
 * "power" mode (pacedMode); the course and lakes take it as their owner flag
 * (wholeCourseOpen). Screens call useLearningMode (courseGatingState.ts),
 * which runs watchLearningMode with the real toggle, accounts and lookup.
 *
 * Deciding the mode reads and writes nothing itself: watchLearningMode reads
 * only the sources it is given. No URL, query or tab flag opens anything
 */
import type { LanguageCode } from "./content";
import type { GrammarGateContext } from "./grammarGates";
import type { PacedMode } from "./grammarPools";
import { previewBuild } from "./previewBuild";

export type LearningMode = "guided" | "unrestricted";

export interface LearningModeInputs {
  /** The stored owner toggle, "Test view" in Settings (readOwnerWholeCourse). */
  toggle: boolean;
  /**
   * A confirmed owner account: signed in, and the admin lookup answered true.
   * Never true for an unconfigured account service, a signed-out user or a
   * failed lookup (spec C5).
   */
  owner: boolean;
}

/** What watchLearningMode reads. useLearningMode passes the real ones; tests pass fakes. */
export interface LearningModeSources {
  /** The stored toggle (readOwnerWholeCourse). */
  readToggle(): boolean;
  /** Whether this build has an account service (account.ts accountsConfigured). */
  accountsConfigured(): boolean;
  /** The signed-in account's profiles.is_admin; false when signed out (resolveReportIsAdmin). */
  resolveIsAdmin(): Promise<boolean>;
  /** Calls the listener on each sign-in change (account.ts onAuthStateChange). */
  onAuthChange(listener: () => void): { unsubscribe(): void };
  /** Calls the listener when the toggle is written; returns the function that stops it. */
  onToggleChange(listener: () => void): () => void;
}

/**
 * The learning mode for a course language. The toggle is per account today,
 * so every language gets the same mode; `lang` keeps the roadmap's signature.
 */
export function learningMode(lang: LanguageCode | null, inputs: LearningModeInputs): LearningMode {
  void lang;
  return inputs.toggle && (inputs.owner || previewBuild()) ? "unrestricted" : "guided";
}

/**
 * Watch the learning mode: decide it now and again on every sign-in change or
 * toggle write, calling onMode with each decision. Returns the function that
 * stops watching. useLearningMode runs it in an effect.
 *
 * - Toggle off, or a preview build: decided at once, with no lookup. A preview
 *   build has no account (spec C8); the build itself opens the mode.
 * - Public build without accounts: "guided" at once. No owner account can
 *   exist, so nobody is the owner (spec C5).
 * - Public build with accounts and the toggle on: onMode(null) first, then
 *   the admin lookup. Every recheck clears the previous decision the same way,
 *   so a gated screen shows its loading state and never keeps an earlier
 *   account's result. A signed-out viewer (false) or a failed lookup
 *   (rejected) is not the owner. Only the latest lookup's answer counts.
 */
export function watchLearningMode(
  lang: LanguageCode | null,
  sources: LearningModeSources,
  onMode: (mode: LearningMode | null) => void
): () => void {
  let active = true;
  let latest = 0;
  let auth: { unsubscribe(): void } | null = null;
  const refresh = () => {
    const run = ++latest;
    const toggle = sources.readToggle();
    if (!toggle || previewBuild() || !sources.accountsConfigured()) {
      onMode(learningMode(lang, { toggle, owner: false }));
      return;
    }
    onMode(null);
    auth ??= sources.onAuthChange(refresh);
    const decide = (owner: boolean) => {
      if (active && run === latest) onMode(learningMode(lang, { toggle, owner }));
    };
    void sources.resolveIsAdmin().then(
      (owner) => decide(owner === true),
      () => decide(false)
    );
  };
  refresh();
  const stopToggle = sources.onToggleChange(refresh);
  return () => {
    active = false;
    auth?.unsubscribe();
    stopToggle();
  };
}

/**
 * Whether Settings shows its with "Test view" (r5): in every
 * preview build (no account), and in a public build for Settings' owner view
 * (useIsOwner) when accounts are configured. A public build without accounts
 * has no owner account, so the switch could not work there and the card is
 * hidden. This decides only what renders: in a public build the mode still
 * needs a confirmed owner account (learningMode).
 */
export function learningModeToggleShown(ownerView: boolean, accounts: boolean): boolean {
  return previewBuild() || (ownerView && accounts);
}

/** The grammar gates' mode (grammarPools PacedMode): unrestricted is "power". */
export function pacedMode(mode: LearningMode): PacedMode {
  return mode === "unrestricted" ? "power" : "paced";
}

/** The course and lake evaluators' owner flag: on only when unrestricted (null: not decided yet). */
export function wholeCourseOpen(mode: LearningMode | null): boolean {
  return mode === "unrestricted";
}

/**
 * Owner mode for the lake-gated surfaces (the Grammar, Sentences and Reader
 * routes and the Reader tab; useLakeOwnerMode, r5): on only when lakes run
 * and the mode is unrestricted. Without lakes they are not lake-gated.
 */
export function lakeOwnerMode(lakes: boolean, mode: LearningMode | null): boolean {
  return lakes && wholeCourseOpen(mode);
}

/**
 * What a course lesson session evaluates (SessionCourseGate, r5): nothing
 * (lang null) until the mode is decided, so a session is never refused and
 * sent Home before an owner's test view is known; then its language, with
 * owner mode on when unrestricted.
 */
export function courseSessionGating(
  lang: LanguageCode,
  mode: LearningMode | null
): { lang: LanguageCode | null; owner: boolean } {
  return { lang: mode === null ? null : lang, owner: wholeCourseOpen(mode) };
}

/**
 * A grammar route's gate context under the mode (useGrammarProgress, r5).
 * Unrestricted gives a copy marked "power", which opens practice, checks and
 * practice items (grammarGates); guided or undecided gives the context
 * itself. The loaded context is never changed.
 */
export function grammarGatesFor(ctx: GrammarGateContext, mode: LearningMode | null): GrammarGateContext {
  return mode === "unrestricted" ? { ...ctx, mode: "power" } : ctx;
}

/**
 * The test line under the top bar: the
 * preview line on every preview build, the test-view line while the mode is
 * unrestricted. Each is a fixed text, shown or not.
 */
export function testViewLine(mode: LearningMode | null, preview: boolean): { preview: boolean; testView: boolean } {
  return { preview, testView: mode === "unrestricted" };
}
