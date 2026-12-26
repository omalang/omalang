import { bound, call, current, installedPlatform, message, snapshot } from "./installedConnection";
import type { Bound, ErrorCode, PullResult, Reply } from "./installedConnectionTypes";
import { readPath } from "./installedNetwork";
import { accountChanges, getActiveAccountId } from "./localNamespace";
import { ReportUpdateRequiredError } from "./reportCompatibility";
import { validateSyncPayload } from "./syncValidation";
import type { WireEvent } from "./events";

export type Direction = "push" | "pull";

export class InstalledFailure extends Error {
  readonly code: ErrorCode;
  readonly index?: number;
  constructor(code: ErrorCode, index?: number) {
    super(message(code));
    this.code = code;
    this.index = index;
  }
}

export function installedOwner(): Bound | null {
  const b = bound();
  const phase = snapshot().phase;
  return b && b.account === getActiveAccountId() && (phase === "connected" || phase === "offline") ? b : null;
}

// A namespace alone cannot distinguish leaving A and returning to A.
export function bindingStamp(): string | null {
  const b = installedOwner();
  return b && JSON.stringify([accountChanges(), b.account, b.device, b.generation]);
}

export function installedFence(binding: Bound): () => void {
  const change = accountChanges();
  const page = window.document;
  const shell = window;
  return () => {
    if (shell !== window || page !== window.document || change !== accountChanges() ||
        !current(binding) || !installedOwner()) throw new InstalledFailure("changed");
  };
}

export function mobileRoute(): boolean {
  const platform = installedPlatform();
  return platform === "ios" || platform === "android";
}

// Only the current binding can consume an opening failure or an idle path drop.
// A service refusal waits for the trigger's backoff, even across a path change.
let recovery: string | null = null;
let paused: string | null = null;
export function needRecovery() { recovery = bindingStamp(); }
export function recoveryPending() { return recovery !== null && recovery === bindingStamp(); }
export function recoveryScheduled() { recovery = null; }
export function servicePaused() { return paused !== null && paused === bindingStamp(); }
export function retryService() { paused = null; }

export async function checkInstalledPath(check: () => void): Promise<void> {
  check();
  if (servicePaused()) throw new InstalledFailure("paused");
  const down = mobileRoute() ? (await readPath()) === "down" : globalThis.navigator?.onLine === false;
  check();
  if (down) {
    needRecovery();
    throw new InstalledFailure("offline");
  }
}

export interface InstalledDispatch {
  binding: Bound;
  check(): void;
  before(direction: Direction): void;
  budget(direction: Direction, delay: number): never;
}

function result<A extends Direction>(dispatch: InstalledDispatch, direction: A, reply: Reply<A>) {
  dispatch.check();
  if (reply.ok) return reply.value;
  switch (reply.error) {
    case "budget": return dispatch.budget(direction, Date.parse(reply.resetAt) - Date.parse(reply.serverNow));
    case "update": throw new ReportUpdateRequiredError("protocol");
    case "paused": paused = bindingStamp(); break;
    case "retry": case "offline": needRecovery(); break;
  }
  throw new InstalledFailure(reply.error, "index" in reply ? reply.index : undefined);
}

// call() validates the exact C envelope, identity, dates, cursor bounds, row
// identities and sizes and refreshes the snapshot before returning a receipt.
export async function sendInstalled(dispatch: InstalledDispatch, source: string, events: WireEvent[]) {
  await checkInstalledPath(dispatch.check);
  dispatch.before("push");
  const reply = await call({ v: 1, action: "push", ...dispatch.binding, source, events });
  const { inserted } = result(dispatch, "push", reply);
  if (!Number.isInteger(inserted) || inserted < 0 || inserted > events.length) throw new InstalledFailure("retry");
}

export async function readInstalled(dispatch: InstalledDispatch, after: string): Promise<PullResult> {
  await checkInstalledPath(dispatch.check);
  dispatch.before("pull");
  const reply = await call({ v: 1, action: "pull", ...dispatch.binding, after });
  const page = result(dispatch, "pull", reply);
  if (page.rows.some(row => prohibited(row.payload))) throw new InstalledFailure("forbidden");
  return page;
}

// This is the v1 intersection, deliberately independent of additions to the
// website allowlist. Future learning data may still arrive for deferral.
const kinds = new Set([
  "setting_changed", "review", "attempt", "set_relevance", "set_personal_adjustment",
  "mark_known", "mark_unknown", "report_error", "report_retract", "custom_add", "custom_remove",
  "progress_reset", "grammar_lesson_completed", "grammar_step_completed", "grammar_attempt",
  "grammar_lesson_completed_v2", "grammar_concept_review_completed", "grammar_record_completed",
  "pathway_unlock", "pathway_reveal_seen", "lesson_reached", "checkpoint_reached", "checkpoint_seen",
  "checkpoint_words", "checkpoint_sentences", "sentence_exposed", "sentence_practice",
  "grammar_point_met", "grammar_point_learned", "guided_checked_card_completed",
]);
const settings = new Set(["language", "learn_at_once", "forgiving_case", "exercise_types", "sentence_practice"]);

export function prohibited(event: WireEvent): boolean {
  return event.type === "pedagogy_judgment" || event.type === "curation_decision" ||
    ["clock_offset_days", "user_id", "account", "owner"].some(key => Object.hasOwn(event, key));
}

// The shared validator deliberately leaves several legacy website records
// open-ended. The installed v1 service accepts only these fields on them.
function legacyShape(event: WireEvent): boolean {
  const only = (value: object, ...keys: string[]) => Object.keys(value).every(key => keys.includes(key));
  const fields = (...keys: string[]) => only(event, "id", "type", "device", "ts", ...keys);
  const concept = () => "concept" in event && typeof event.concept === "string" && !!event.concept;
  switch (event.type) {
    case "review": {
      const p = event.payload;
      return fields("concept", "lang", "mode", "rating", "cloze_item_key", "occurrence_id",
        "sentence_id", "sentence_revision_id", "payload") && concept() &&
        ["flip_fwd", "flip_back", "mc", "typed", "cloze_typed", "cloze_mc"].includes(event.mode) &&
        [1, 2, 3, 4].includes(event.rating) &&
        [event.cloze_item_key, event.occurrence_id, event.sentence_id, event.sentence_revision_id]
          .every(v => v === undefined || typeof v === "string") &&
        (p === undefined || (!!p && typeof p === "object" && !Array.isArray(p) &&
          only(p, "step", "learning_step", "immediate_review") &&
          (p.step === undefined || typeof p.step === "boolean") &&
          (p.immediate_review === undefined || typeof p.immediate_review === "boolean") &&
          (p.learning_step === undefined || p.learning_step === "graduation" || p.learning_step === "immediate_review")));
    }
    case "mark_known": case "mark_unknown": case "custom_remove":
      return fields("concept", "lang") && concept();
    case "custom_add":
      return fields("concept", "lang", "source", "notion") && concept() &&
        (event.source === undefined || event.source === "reader" || event.source === "search") &&
        (event.notion === undefined || typeof event.notion === "string");
    case "set_relevance": {
      const p = event.payload;
      return fields("payload") && !!p && only(p, "lesson", "theme", "r") &&
        typeof p.lesson === "string" && typeof p.theme === "string" && typeof p.r === "number";
    }
    case "set_personal_adjustment": return fields("payload");
    case "report_error": case "report_retract": return concept();
    default: return true;
  }
}

export function installedRejection(event: WireEvent, now?: number): ErrorCode | null {
  if (prohibited(event)) return "forbidden";
  if (!kinds.has(event.type)) return "unsupported";
  if (event.type === "setting_changed") {
    const key = event.payload?.key;
    if (typeof key === "string" && !settings.has(key) && !key.startsWith("learning_mode:")) return "unsupported";
  }
  if (!legacyShape(event)) return "invalid-event";
  if (typeof event.device !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(event.device)) return "invalid-event";
  try {
    const text = JSON.stringify({ device: event.device, events: [event] }, (_, value) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error();
      if (typeof value === "string" && /[\u0000\uD800-\uDFFF]/u.test(value)) throw new Error();
      return value;
    });
    if (validateSyncPayload(text, now).ok && new Date(event.ts).toISOString() === event.ts) return null;
  } catch { /* An unrepresentable record stays in the queue. */ }
  return "invalid-event";
}
