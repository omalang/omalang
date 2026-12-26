/**
 * Allowed fields in outgoing reports.
 *
 * report_error and report_retract leave the device only as a COPY built here,
 * at the transport boundary (events.toWireFormat / toWireBatch, used by the
 * GitHub and Supabase pushes). The stored record is never rewritten, so local
 * hiding, withholding, /reports and Unreport keep working on the original, and
 * acknowledgements still name the original id.
 *
 * A report_error copy carries:
 *  - the envelope as stored: id, device, ts, type;
 *  - report content: concept (public course ids; Reader below), lang, kind,
 *    the learner's note and reasons, remove, the card as seen (known text keys
 *    only), a grammar report's context, and a sentence report's public
 *    sentence/occurrence ids;
 *  - automatic metadata from closed lists only: build, look and a screen
 *    category (feedback.ts). A value that fails its check is left out, never
 *    echoed; a missing value stays missing (nothing is read from the current
 *    browser for an old report).
 * Everything else, including viewport, user agent, raw path, Reader document
 * and section ids, unknown keys and nested bags, is dropped.
 *
 * Reader identity. A Reader report's concept names the occurrence
 * (`reader:<section>:<token>`), so the copy uses `reader:r:<event id>`: derived
 * only from the report's own opaque id (already on the wire), stable across
 * retries, distinct per report, and never a hash of a document or section.
 * A Reader retract cancels every earlier report with its raw concept and
 * language. Its copy takes the opaque concept of the latest report it cancels,
 * so the existing (concept, lang, (ts,id)) rule cancels that report on every
 * client, and lists all of them in `cancels` when there are several. A retract
 * this device cannot map gets an opaque concept of its own and cancels nothing
 * remotely; it never carries the raw concept.
 *
 * A retract that is already a copy (its concept is opaque, e.g. one pulled from
 * another device and offered again by an initial upload) keeps its concept and
 * the opaque Reader entries it already lists in `cancels`, merged with any the
 * history newly maps, in a fixed order with its concept last. So converting a
 * copy again is byte-identical whatever history (none, pulled, mixed) is
 * given. Entries of any other shape are dropped; non-Reader retracts never
 * take `cancels` from their input.
 */
import {
  FEEDBACK_LOOKS,
  feedbackRouteCategory,
  isFeedbackRoute,
  type FeedbackLook,
  type FeedbackRoute,
} from "./feedback";
import { GRAMMAR_SENTENCE_ID_RE } from "./grammarContracts";

type Bag = Record<string, unknown>;

const ENVELOPE_KEYS = ["id", "device", "ts", "type"] as const;

/** Every key a report_error copy may carry. */
export const REPORT_ERROR_WIRE_KEYS: ReadonlySet<string> = new Set([
  "id", "device", "ts", "type", "concept", "lang", "kind", "note", "grammar", "card",
  "screen", "reasons", "remove", "sentence_id", "sentence_revision_id", "occurrence_id",
  "build", "look", "route",
]);

/** Every key a report_retract copy may carry. */
export const REPORT_RETRACT_WIRE_KEYS: ReadonlySet<string> = new Set([
  "id", "device", "ts", "type", "concept", "lang", "cancels",
]);

/** The card as the learner saw it: known text keys only. */
export const REPORT_CARD_WIRE_KEYS: ReadonlySet<string> = new Set([
  "target", "syns", "en", "def", "teaching_cue_en",
]);

/** @deprecated Retracts are now bounded by the complete serialized envelope,
 *  not by an association count. Kept for source compatibility. */
export const MAX_RETRACT_CANCELS = 100;

/** The inclusive UTF-8 byte limit for one serialized sync event envelope. */
const RETRACT_EVENT_MAX_BYTES = 8192;

/** A fixed, caller-safe failure for a retract that cannot fit one envelope. */
const RETRACT_TOO_LARGE_MESSAGE = "report retract exceeds the 8192-byte sync event limit";

const SCREENS: ReadonlySet<string> = new Set([
  "vocab_card", "sentence", "grammar_exercise", "grammar_explanation", "reader", "app",
]);
/** Screens whose report names a public course sentence. */
const SENTENCE_SCREENS: ReadonlySet<string> = new Set([
  "sentence", "grammar_exercise", "grammar_explanation",
]);
const GRAMMAR_SENTENCE_SCREENS: ReadonlySet<string> = new Set([
  "grammar_exercise", "grammar_explanation",
]);
const KINDS: ReadonlySet<string> = new Set([
  "wrong_translation", "wrong_synonym", "too_early", "bad_notion", "wrong_pos", "other",
]);
const CARD_TEXT_KEYS = ["en", "def", "teaching_cue_en"] as const;
const REASON_RE = /^[a-z_]+[.][a-z_]+$/;
const BUILD_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,39}$/;
const LANGUAGE_RE = /^[a-z]{2,3}$/;
const OPAQUE_READER_RE = /^reader:r:[0-9A-HJKMNP-TV-Z]{26}$/;
const SENTENCE_ID_RE = /^sen[t]_[A-Za-z0-9._:-]{1,120}$/;
const MAX_GRAMMAR_SENTENCE_ID_LENGTH = 125;
const SENTENCE_REVISION_ID_RE = /^srev_[A-Za-z0-9._:-]{1,120}$/;
const OCCURRENCE_ID_RE = /^occ_[A-Za-z0-9._:-]{1,120}$/;

function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** A Reader occurrence concept (`reader:<section>:<token>`), or its opaque copy. */
export function isPrivateReaderConcept(concept: unknown): boolean {
  return isString(concept) && concept.toLowerCase().startsWith("reader:");
}

/** The opaque per-report form, `reader:r:<report ULID>`. */
export function isOpaqueReaderConcept(value: unknown): value is string {
  return isString(value) && OPAQUE_READER_RE.test(value);
}

/** A report made in the Reader, including older ones made before screens. */
export function isReaderReport(event: { readonly screen?: unknown; readonly concept?: unknown }): boolean {
  return event.screen === "reader" || isPrivateReaderConcept(event.concept);
}

/** A Reader report's identity on the wire: its own id, nothing about the text. */
export function opaqueReaderConcept(reportId: string): string {
  return `reader:r:${reportId}`;
}

export function safeReportBuild(value: unknown): string | undefined {
  return isString(value) && BUILD_RE.test(value) ? value : undefined;
}

export function safeReportLook(value: unknown): FeedbackLook | undefined {
  return isString(value) && (FEEDBACK_LOOKS as readonly string[]).includes(value)
    ? (value as FeedbackLook)
    : undefined;
}

/** A stored route as its closed category: a category stays, a path is mapped
 *  (a Reader path with ids, a query or a fragment is just "reader"; anything
 *  unrecognised is "other"), and a missing route stays missing. */
export function reportRouteCategory(route: unknown): FeedbackRoute | undefined {
  if (route === undefined || route === null || route === "") return undefined;
  return isFeedbackRoute(route) ? route : feedbackRouteCategory(route);
}

/** An app report's concept with a closed category in place of its path segment. */
export function safeAppConcept(concept: string): string {
  const segment = concept.slice("app:".length);
  return `app:${isFeedbackRoute(segment) ? segment : feedbackRouteCategory(`/${segment}`)}`;
}

/** The shared raw/canonical identity policy for app concepts. A raw route
 *  (app:learn/app:session, or any path that sanitizes to a closed category)
 *  and its canonical app:lesson copy are the same report/retract identity.
 *  Reader and course concepts keep their own exact identity. */
export function canonicalReportConcept(concept: string): string {
  return concept.startsWith("app:") ? safeAppConcept(concept) : concept;
}

/** Every spelling under which one concept answers to the same identity. The
 *  original spelling stays first; non-app concepts have exactly one. */
function conceptIdentityKeys(concept: string): string[] {
  const canonical = canonicalReportConcept(concept);
  return canonical === concept ? [concept] : [concept, canonical];
}

/** The keys a report answers to: its own spelling, its canonical app identity,
 *  plus the opaque per-report concept for a Reader report (how another
 *  device's retract names it). */
export function reportConceptKeys(event: { readonly id: string; readonly concept: string; readonly screen?: unknown }): string[] {
  const keys = conceptIdentityKeys(event.concept);
  if (isReaderReport(event)) {
    const opaque = opaqueReaderConcept(event.id);
    if (!keys.includes(opaque)) keys.push(opaque);
  }
  return keys;
}

/** The concepts a retract cancels: its own spelling, its canonical app
 *  identity, plus the opaque Reader concepts in `cancels` (anything else in
 *  that list is ignored). */
export function retractCancelledConcepts(retract: { readonly concept: string; readonly cancels?: unknown }): string[] {
  const keys = conceptIdentityKeys(retract.concept);
  const listed = Array.isArray(retract.cancels) ? retract.cancels.filter(isOpaqueReaderConcept) : [];
  return [...keys, ...listed.filter((concept) => !keys.includes(concept))];
}

function compareEventKey(a: Bag, b: Bag): number {
  const at = String(a.ts);
  const bt = String(b.ts);
  if (at !== bt) return at < bt ? -1 : 1;
  const ai = String(a.id);
  const bi = String(b.id);
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

function copyEnvelope(event: Bag): Bag {
  const out: Bag = {};
  for (const key of ENVELOPE_KEYS) if (event[key] !== undefined) out[key] = event[key];
  return out;
}

/** The exact UTF-8 bytes of the complete serialized event as it will leave. */
function serializedEventBytes(event: Bag): number {
  return new TextEncoder().encode(JSON.stringify(event)).length;
}

/** The shared envelope-fit policy for derived and preserved retracts. The
 *  complete final event, including JSON punctuation and escaping, must fit
 *  inclusively in 8192 UTF-8 bytes. Anything larger fails closed. */
function assertRetractFits(event: Bag): void {
  if (serializedEventBytes(event) > RETRACT_EVENT_MAX_BYTES) {
    throw new Error(RETRACT_TOO_LARGE_MESSAGE);
  }
}

function sanitizeCard(value: unknown, grammarCard: boolean): Bag {
  const card: Bag = isBag(value) ? value : {};
  const out: Bag = {
    target: isString(card.target) ? card.target : "",
    syns: Array.isArray(card.syns) ? card.syns.filter(isString) : [],
  };
  if (!grammarCard) {
    for (const key of CARD_TEXT_KEYS) if (isString(card[key])) out[key] = card[key];
  }
  return out;
}

function sanitizeGrammar(value: unknown): Bag | undefined {
  if (!isBag(value)) return undefined;
  const grammar: Bag = {};
  if (isString(value.lesson_id)) grammar.lesson_id = value.lesson_id;
  if (typeof value.exercise_index === "number") grammar.exercise_index = value.exercise_index;
  if (isString(value.exercise_type)) grammar.exercise_type = value.exercise_type;
  if (isString(value.sentence)) grammar.sentence = value.sentence;
  return grammar;
}

/** The copy of one report_error. Never mutates its input. */
export function sanitizeReportError(event: Bag): Bag {
  const out = copyEnvelope(event);
  const screen =
    event.screen === undefined
      ? undefined
      : isString(event.screen) && SCREENS.has(event.screen)
        ? event.screen
        : "app";
  const concept = event.concept;
  const readerReport = isReaderReport({ screen, concept });
  if (readerReport) out.concept = opaqueReaderConcept(String(event.id));
  else if (isString(concept)) out.concept = concept.startsWith("app:") ? safeAppConcept(concept) : concept;
  if (isString(event.lang) && LANGUAGE_RE.test(event.lang)) out.lang = event.lang;
  out.kind = isString(event.kind) && KINDS.has(event.kind) ? event.kind : "other";
  if (isString(event.note)) out.note = event.note;
  const grammar = sanitizeGrammar(event.grammar);
  if (grammar) out.grammar = grammar;
  out.card = sanitizeCard(event.card, grammar !== undefined || (isString(concept) && concept.startsWith("grammar:")));
  if (screen !== undefined) out.screen = screen;
  if (Array.isArray(event.reasons)) {
    const reasons = [
      ...new Set(event.reasons.filter((code): code is string => isString(code) && REASON_RE.test(code))),
    ].slice(0, 10);
    if (reasons.length > 0) out.reasons = reasons;
  }
  if (event.remove === true) out.remove = true;
  if (!readerReport && screen !== undefined && SENTENCE_SCREENS.has(screen)) {
    const sentenceId = event.sentence_id;
    if (isString(sentenceId)) {
      const valid = GRAMMAR_SENTENCE_SCREENS.has(screen)
        ? sentenceId.length <= MAX_GRAMMAR_SENTENCE_ID_LENGTH && GRAMMAR_SENTENCE_ID_RE.test(sentenceId)
        : SENTENCE_ID_RE.test(sentenceId);
      if (valid) out.sentence_id = sentenceId;
    }
    if (isString(event.sentence_revision_id) && SENTENCE_REVISION_ID_RE.test(event.sentence_revision_id)) {
      out.sentence_revision_id = event.sentence_revision_id;
    }
    if (isString(event.occurrence_id) && OCCURRENCE_ID_RE.test(event.occurrence_id)) out.occurrence_id = event.occurrence_id;
  }
  const build = safeReportBuild(event.build);
  if (build) out.build = build;
  const look = safeReportLook(event.look);
  if (look) out.look = look;
  const route = reportRouteCategory(event.route);
  if (route) out.route = route;
  return out;
}

/** The opaque Reader entries an already-copied retract lists in `cancels`;
 *  any other value or entry shape is dropped. */
function listedOpaqueCancels(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isOpaqueReaderConcept) : [];
}

/** The copy of one report_retract. `history` is the stored report_error log of
 *  the same namespace. Never mutates its inputs. */
export function sanitizeReportRetract(event: Bag, history: readonly Bag[] = []): Bag {
  const out = copyEnvelope(event);
  const concept = event.concept;
  if (isString(concept)) {
    const lang = event.lang ?? null;
    const cancelled = history
      .filter(
        (report) =>
          report.type === "report_error" &&
          isString(report.id) &&
          report.concept === concept &&
          (report.lang ?? null) === lang &&
          isReaderReport(report) &&
          compareEventKey(report, event) < 0
      )
      .sort(compareEventKey)
      .map((report) => opaqueReaderConcept(report.id as string));
    const opaque = [...new Set(cancelled)];
    if (isOpaqueReaderConcept(concept)) {
      // Already a copy: keep every opaque report it already names, add any the
      // history newly maps, concept last. No association-count ceiling: the
      // complete serialized envelope decides whether this retract may leave.
      const others = [...new Set([...listedOpaqueCancels(event.cancels), ...cancelled])]
        .filter((entry) => entry !== concept);
      const kept = [...others, concept];
      out.concept = concept;
      if (kept.length > 1) out.cancels = kept;
    } else if (isPrivateReaderConcept(concept)) {
      if (opaque.length > 0) {
        out.concept = opaque[opaque.length - 1];
        if (opaque.length > 1) out.cancels = opaque;
      } else {
        out.concept = opaqueReaderConcept(String(event.id));
      }
    } else {
      out.concept = (concept as string).startsWith("app:") ? safeAppConcept(concept) : concept;
      if (opaque.length > 0) out.cancels = opaque;
    }
  }
  if (isString(event.lang) && LANGUAGE_RE.test(event.lang)) out.lang = event.lang;
  assertRetractFits(out);
  return out;
}

/** The outbound form of one already-stripped wire event: reports become copies,
 *  every other event type is returned untouched. */
export function sanitizeOutboundEvent(event: Bag, history: readonly Bag[] = []): Bag {
  if (event.type === "report_error") return sanitizeReportError(event);
  if (event.type === "report_retract") return sanitizeReportRetract(event, history);
  return event;
}

export function sanitizeOutboundBatch(events: readonly Bag[], history: readonly Bag[] = []): Bag[] {
  return events.map((event) => sanitizeOutboundEvent(event, history));
}
