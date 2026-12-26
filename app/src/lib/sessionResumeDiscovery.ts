import {
  PRODUCT_LANGUAGES,
  dailySessionId,
  getStoredLanguage,
  getStoredLearnCount,
  isUnitLearnSessionId,
  isUnitSessionId,
  sessionLanguageOf,
  type LanguageCode,
} from "./content";
import { assessCheckpointCompatibility, checkpointKey } from "./checkpointIdentity";
import type { CheckpointSlotHeader, createCheckpointStore } from "./checkpointStore";
import { parseDailySessionRequest } from "./dailySessionLoader";
import { getSessionCheckpointStore } from "./events";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import {
  canonicalJson,
  fingerprintDailyPlan,
  fingerprintFrozenPlan,
  validateSessionCheckpointState,
} from "./sessionCheckpointState";
import { buildDailySessionUrl, buildSessionUrl, parseSessionNavigation } from "./sessionNavigation";

export type ResumeMode = "learn" | "review" | "practice" | "daily";
export type ResumeCandidate = CheckpointSlotHeader & { mode: ResumeMode };
type Owner = { product: string; accountId: string };

/** Only the store's read API is exposed to discovery and link construction. */
export interface ResumeDiscoveryDependencies {
  store?: Pick<ReturnType<typeof createCheckpointStore>, "listSlotHeaders" | "inspectSlot">;
  owner?: () => Owner;
  language?: () => string;
  now?: () => number;
  learnCount?: () => number;
}

export type PreparedResumeLink =
  | { kind: "ready"; href: string }
  | { kind: "changed" | "unavailable"; message: string };

const changed = (): PreparedResumeLink => ({
  kind: "changed",
  message: "This saved session or its language changed. Refresh the saved sessions and choose again.",
});
const unavailable = (): PreparedResumeLink => ({
  kind: "unavailable",
  message: "This saved session couldn’t be opened in this browser. Retry, or reopen its lesson to check recovery options. Your saved session is unchanged.",
});
const defaultOwner = (): Owner => ({ product: PRODUCT.id, accountId: getActiveAccountId() });
const sameOwner = (left: Owner, right: Owner) => left.product === right.product && left.accountId === right.accountId;
const isMode = (value: string): value is ResumeMode => ["learn", "review", "practice", "daily"].includes(value);
const isLanguage = (value: string): value is LanguageCode => PRODUCT_LANGUAGES.includes(value as LanguageCode);
const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

export function resumeModeLabel(mode: ResumeMode): string {
  return { learn: "Learn", review: "Review", practice: "Practice", daily: "Session" }[mode];
}

/** A header is a local saved-session candidate, never proof of engine compatibility. */
export async function listResumeCandidates(
  language: LanguageCode,
  dependencies: ResumeDiscoveryDependencies = {},
): Promise<ResumeCandidate[]> {
  const ownerNow = dependencies.owner ?? defaultOwner;
  const owner = { ...ownerNow() };
  const store = dependencies.store ?? getSessionCheckpointStore();
  const headers = await store.listSlotHeaders({ ...owner, language });
  if (!sameOwner(owner, ownerNow())) throw new Error("The saved-session account changed. Retry.");
  const now = (dependencies.now ?? Date.now)();
  return headers.filter((header): header is ResumeCandidate =>
    sameOwner(header, owner) && header.language === language &&
    isMode(header.mode) && header.status === "active" && header.expiresAt > now,
  ).sort((left, right) => right.updatedAt - left.updatedAt ||
    compareText(checkpointKey(left), checkpointKey(right)) || compareText(left.id, right.id));
}

/**
 * The saved session Home offers: the newest one in which something was done, else the newest. `rows` stand
 * newest first, as listed; they are read one after the other, up to the first that fits. A choice of what to show:
 * the ones passed over stay stored.
 */
export async function chooseResumeCandidate(
  rows: readonly ResumeCandidate[],
  hasWork: (row: ResumeCandidate) => Promise<boolean>,
): Promise<ResumeCandidate | null> {
  if (rows.length > 1) {
    for (const row of rows) if (await hasWork(row)) return row;
  }
  return rows[0] ?? null;
}

/**
 * Read exactly one selected slot and recover only its saved launch request.
 * The session route still performs current-content, member, progress and
 * exercise validation. The link names the save as "resume" (Resume: the
 * route opens it at once) or "fresh" (Start fresh: the route discards it and
 * starts again); when the save no longer matches, the route asks instead.
 */
export async function prepareResumeLink(
  header: CheckpointSlotHeader,
  dependencies: ResumeDiscoveryDependencies = {},
  intent: "resume" | "fresh" = "resume",
): Promise<PreparedResumeLink> {
  const ownerNow = dependencies.owner ?? defaultOwner;
  const languageNow = dependencies.language ?? getStoredLanguage;
  const now = dependencies.now ?? Date.now;
  const owner = { ...ownerNow() };
  const namedLanguage = sessionLanguageOf(header.lessonId);
  const isLanguageQualified = /^(reading|custom|daily):/.test(header.lessonId);
  const contextStillCurrent = () => sameOwner(owner, ownerNow()) &&
    (namedLanguage !== null || languageNow() === header.language);

  try {
    if (!sameOwner(header, owner) || !contextStillCurrent()) return changed();
    if (!isMode(header.mode) || !isLanguage(header.language) ||
        (isLanguageQualified && (namedLanguage !== header.language || header.lessonId !== header.lessonId.split(":")[0] + ":" + header.language))) return unavailable();
    if (header.status !== "active" || header.expiresAt <= now()) return changed();
    const store = dependencies.store ?? getSessionCheckpointStore();
    const inspected = await store.inspectSlot(header);
    if (!contextStillCurrent()) return changed();
    if (inspected.kind === "empty") return changed();
    if (inspected.kind !== "record") return unavailable();
    const envelope = inspected.envelope;
    if (envelope.id !== header.id || checkpointKey(envelope) !== checkpointKey(header) ||
        envelope.contentVersion !== header.contentVersion || envelope.planFingerprint !== header.planFingerprint ||
        envelope.status !== "active" || envelope.expiresAt <= now()) return changed();
    // inspectSlot deliberately returns expired/retired records for recovery;
    // assess the current envelope before constructing an active Resume link.
    if (assessCheckpointCompatibility(envelope, envelope, now()).kind !== "compatible") return unavailable();

    const mode = header.mode === "practice" ? "review" : header.mode;
    const decoded = validateSessionCheckpointState(envelope.state, {
      language: envelope.language, lessonId: envelope.lessonId, mode,
      contentVersion: envelope.contentVersion,
    });
    if (decoded.kind !== "valid") return unavailable();
    const state = decoded.state;
    let href: string;
    if (state.kind === "daily") {
      if (header.mode !== "daily" || envelope.lessonId !== dailySessionId(header.language)) return unavailable();
      const { request, reviewPlan, learnPlan } = state.engine;
      if (await fingerprintDailyPlan(request, reviewPlan, learnPlan) !== envelope.planFingerprint) return unavailable();
      if (!contextStillCurrent()) return changed();
      const plan = state.engine.segment === "learn" ? learnPlan : reviewPlan;
      href = buildDailySessionUrl({ language: header.language, ...request,
        exerciseTypes: plan.exerciseTypes, origin: plan.origin, returnTo: plan.returnTo });
      const dailyUrl = new URL(href, "https://polku.invalid");
      if (plan.pathwayId) dailyUrl.searchParams.set("p", plan.pathwayId);
      const params = dailyUrl.searchParams;
      const parsed = parseDailySessionRequest(envelope.lessonId, header.language, params);
      const navigation = parseSessionNavigation(params);
      if (!parsed || canonicalJson(parsed) !== canonicalJson(request) ||
          navigation.origin !== plan.origin || navigation.returnTo !== plan.returnTo || navigation.pathwayId !== plan.pathwayId) return unavailable();
      href = dailyUrl.pathname + dailyUrl.search;
    } else {
      if (state.kind !== mode || state.plan.practice !== (header.mode === "practice") ||
          (isUnitLearnSessionId(envelope.lessonId) && state.kind !== "learn") ||
          (!isUnitLearnSessionId(envelope.lessonId) && isUnitSessionId(envelope.lessonId) && state.kind !== "review")) return unavailable();
      const plan = state.plan;
      if (await fingerprintFrozenPlan(plan, state.kind) !== envelope.planFingerprint) return unavailable();
      if (!contextStillCurrent()) return changed();
      href = buildSessionUrl({ lessonId: envelope.lessonId, mode: state.kind,
        count: plan.requestedCount, ...(plan.practice ? { scope: "practice" as const } : {}),
        exerciseTypes: plan.exerciseTypes, pathwayId: plan.pathwayId,
        origin: plan.origin, returnTo: plan.returnTo });
      const navigation = parseSessionNavigation(new URL(href, "https://polku.invalid").searchParams);
      if (navigation.count !== plan.requestedCount || navigation.origin !== plan.origin ||
          navigation.returnTo !== plan.returnTo || navigation.pathwayId !== plan.pathwayId) return unavailable();
    }
    if (!contextStillCurrent() || envelope.expiresAt <= now()) return changed();
    const url = new URL(href, "https://polku.invalid");
    url.searchParams.set(intent, envelope.id);
    // Start fresh is a new session, so it takes the learner's number now, not the one saved.
    if (intent === "fresh") {
      const chosen = String((dependencies.learnCount ?? getStoredLearnCount)());
      if (header.mode === "learn" && !isUnitLearnSessionId(envelope.lessonId)) url.searchParams.set("count", chosen);
      else if (header.mode === "daily" && url.searchParams.get("learn") !== "0") url.searchParams.set("learn", chosen);
    }
    return { kind: "ready", href: url.pathname + url.search };
  } catch {
    // A denied localStorage read must also remain an availability result.
    try { return contextStillCurrent() ? unavailable() : changed(); }
    catch { return unavailable(); }
  }
}
