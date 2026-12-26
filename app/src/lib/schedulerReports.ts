import { reportHidesCard } from "./reportReasons";
import { getEventLanguage, loadReportErrors, loadReportRetracts, type ReportErrorEvent } from "./events";
import {
  cardHash, legacyFingerprint, loadCardHashes, loadIndex, memberCardHash, memberFingerprint,
  type ContentIndex, type LanguageCode, type LessonMember, type MemberTriple,
} from "./content";
import { courseTextBehind, displayOverridesRevision } from "./displayOverrides";
import { teachingKey } from "./teaching";
import { eventLang } from "./schedulerReplay";

// nid -> reported card fingerprints (error reports, current language)
const reportedCacheByLang = new Map<string, Map<string, Set<string>>>();
const reportedPromiseByLang = new Map<string, Promise<Map<string, Set<string>>>>();
// nid -> reported card fingerprint HASHES (index/lite path — see
// filterReportedLite). Derived from the same report_error events.
const reportedHashCacheByLang = new Map<string, Map<string, Set<string>>>();
const reportedHashPromiseByLang = new Map<string, Promise<Map<string, Set<string>>>>();

export function clearReportCaches(): void {
  reportedCacheByLang.clear();
  reportedPromiseByLang.clear();
  reportedHashCacheByLang.clear();
  reportedHashPromiseByLang.clear();
}

/**
 * Retract awareness: a report_retract
 * cancels every report_error for the same concept+lang that PRECEDES it in
 * (ts, id) replay order — a new report filed after the retract re-hides
 * normally because it follows the retract in that order. Returns, per
 * concept, the (ts, id) of that concept's LATEST retract for `lang`; a
 * report is cancelled iff it sorts before that marker. Loaded fresh inside
 * each reported-cache build, so invalidate() (which clears those caches)
 * also picks up new retracts.
 */
async function latestRetracts(
  lang: string
): Promise<Map<string, { ts: string; id: string }>> {
  const retracts = await loadReportRetracts();
  const latest = new Map<string, { ts: string; id: string }>();
  for (const ev of retracts) {
    if (eventLang(ev) !== lang) continue;
    // loadReportRetracts is (ts,id)-ordered, so later entries always win.
    latest.set(ev.concept, { ts: ev.ts, id: ev.id });
  }
  return latest;
}

/** True if this report_error is cancelled by a later retract (same
 *  concept+lang, report before retract in (ts, id) order). */
function isRetracted(
  ev: { concept: string; ts: string; id: string },
  retracts: Map<string, { ts: string; id: string }>
): boolean {
  const r = retracts.get(ev.concept);
  if (!r) return false;
  if (ev.ts !== r.ts) return ev.ts < r.ts;
  return ev.id < r.id;
}

async function getReported(
  lang: string = getEventLanguage()
): Promise<Map<string, Set<string>>> {
  const cached = reportedCacheByLang.get(lang);
  if (cached) return cached;
  let promise = reportedPromiseByLang.get(lang);
  if (!promise) {
    promise = Promise.all([loadReportErrors(), latestRetracts(lang)])
      .then(([events, retracts]) => {
        const map = new Map<string, Set<string>>();
        for (const ev of events) {
          if (eventLang(ev) !== lang) continue;
          if (isRetracted(ev, retracts)) continue; // unreported — card is back
          // Only a vocabulary-card report (or an older one) hides the card;
          // a report about a sentence, the Reader, grammar or the app never does.
          if (!reportHidesCard(ev)) continue;
          // ONE shape per report: full (en|target|syns) when the report
          // carried the English side — so an en-only fix un-hides — or
          // legacy (target|syns) for pre-en reports, which keep hiding
          // until target/syns change. The shapes can't collide (pipe count
          // differs), so filterReported can probe both safely.
          const fp = ev.card.en !== undefined
            ? memberFingerprint(ev.card)
            : legacyFingerprint(ev.card);
          const set = map.get(ev.concept) ?? new Set<string>();
          set.add(fp);
          map.set(ev.concept, set);
        }
        if (reportedPromiseByLang.get(lang) === promise) reportedCacheByLang.set(lang, map);
        return map;
      })
      .catch((err) => {
        if (reportedPromiseByLang.get(lang) === promise) reportedPromiseByLang.delete(lang);
        throw err;
      });
    reportedPromiseByLang.set(lang, promise);
  }
  return promise;
}

/** The four hashes a report's stored card can correspond to, using the course's own text. */
export function reportCardHashes(ev: ReportErrorEvent, lang: string, version: string | undefined): string[] {
  const en = ev.card.en ?? "";
  const { target, syns } = ev.card;
  const four = (def: string, cue: string): string[] => [
    cardHash(en, target, syns, def, cue),
    cardHash(en, target, syns, def),
    cardHash(en, target, syns),
    cardHash("", target, syns),
  ];
  if (ev.card.def === undefined) return four("", ev.card.teaching_cue_en ?? "");
  const course = courseTextBehind(lang, version, ev.concept, ev.card.def);
  if (course === null) return [];
  const cue = ev.card.teaching_cue_en === ev.card.def ? course : (ev.card.teaching_cue_en ?? "");
  return four(course, cue);
}

/** The English of a report as the page shows it: the reported face if the course's text behind it is the card's en. */
export function reportedEnglish(ev: ReportErrorEvent, lang: string, version: string | undefined): string | undefined {
  if (ev.card.def !== undefined) {
    const course = courseTextBehind(lang, version, ev.concept, ev.card.def);
    if (course !== null && course !== ev.card.def && course === ev.card.en) return ev.card.def;
  }
  return ev.card.en;
}

/** Hash-form twin of getReported for the index/lite path: nid -> the set
 *  of fingerprint HASHES a report could correspond to. Per reported card we
 *  store BOTH possible hashes (plan step 1b):
 *  - the full-shape hash cardHash(en, target, syns) when the report carried
 *    the English side — this equals the index triple's h exactly, so stats
 *    keep exact fingerprint semantics (revision 5);
 *  - the legacy-shape hash cardHash("", target, syns) — mirrors the
 *    pre-en report shape. A legacy report's true en is unknowable, so its
 *    hash can only match a member whose en is empty; those reports may
 *    under-hide in STATS until a session (which filters exactly on full
 *    members via filterReported). Accepted, documented drift.
 */
async function getReportedHashes(
  lang: string = getEventLanguage()
): Promise<Map<string, Set<string>>> {
  const key = `${lang}:${displayOverridesRevision()}`;
  const cached = reportedHashCacheByLang.get(key);
  if (cached) return cached;
  let promise = reportedHashPromiseByLang.get(key);
  if (!promise) {
    promise = Promise.all([loadReportErrors(), latestRetracts(lang)])
      .then(async ([events, retracts]) => {
        const hiding: ReportErrorEvent[] = [];
        for (const ev of events) {
          if (eventLang(ev) !== lang) continue;
          if (isRetracted(ev, retracts)) continue; // unreported — card is back
          // Only a vocabulary-card report (or an older one) hides the card;
          // a report about a sentence, the Reader, grammar or the app never does.
          if (!reportHidesCard(ev)) continue;
          hiding.push(ev);
        }
        let version: string | undefined;
        let versionFailed = false;
        if (hiding.some((ev) => ev.card.def !== undefined)) {
          try {
            version = (await loadIndex(lang as LanguageCode)).version;
          } catch {
            version = undefined;
            versionFailed = true;
          }
        }
        const map = new Map<string, Set<string>>();
        for (const ev of hiding) {
          const hashes = reportCardHashes(ev, lang, version);
          if (hashes.length === 0) continue;
          const set = map.get(ev.concept) ?? new Set<string>();
          for (const hash of hashes) set.add(hash);
          map.set(ev.concept, set);
        }
        if (!versionFailed && reportedHashPromiseByLang.get(key) === promise) reportedHashCacheByLang.set(key, map);
        if (versionFailed && reportedHashPromiseByLang.get(key) === promise) reportedHashPromiseByLang.delete(key);
        return map;
      })
      .catch((err) => {
        if (reportedHashPromiseByLang.get(key) === promise) reportedHashPromiseByLang.delete(key);
        throw err;
      });
    reportedHashPromiseByLang.set(key, promise);
  }
  return promise;
}

/** Read-only fingerprint snapshot for the sentence worker; no scheduler replay mutation. */
export async function sentenceReportedHashes(language: string): Promise<[string, string[]][]> {
  return [...await getReportedHashes(language)].map(([id, hashes]) => [id, [...hashes]]);
}

// Reports may use either identity. Keep the original triple for variant lookup.
function teachingReports(
  reported: ReadonlyMap<string, ReadonlySet<string>>,
  triple: MemberTriple,
  index?: ContentIndex
) {
  const key = index && teachingKey(index, triple);
  return key && key !== triple[0] ? reported.get(key) : undefined;
}

/** Pure core of filterReportedLite, for either member format. */
export function filterTriplesByReportedHashes(
  triples: MemberTriple[],
  reported: ReadonlyMap<string, ReadonlySet<string>>,
  cardHashes: ReadonlyMap<string, readonly string[]> | null,
  index?: ContentIndex
): MemberTriple[] {
  return triples.filter((t) => {
    const hashes = reported.get(t[0]);
    const teachingHashes = teachingReports(reported, t, index);
    if (!hashes && !teachingHashes) return true;
    const hash = memberCardHash(t, cardHashes);
    // An unresolvable variant of a reported nid stays hidden: the report is
    // honoured rather than silently dropped.
    return hash !== undefined && !hashes?.has(hash) && !teachingHashes?.has(hash);
  });
}

/** Lite (index-path) reported filter: drops m-triples whose fingerprint
 *  HASH matches a reported card's stored hash. Used by Path/Library/Home
 *  stats loops, which only have [nid, lemma, hash] triples — sessions keep
 *  the exact full-member path (filterReported below). */
export async function filterReportedLite(
  triples: MemberTriple[],
  lang: string = getEventLanguage(),
  index?: ContentIndex
): Promise<MemberTriple[]> {
  const reported = await getReportedHashes(lang);
  if (reported.size === 0) return triples;
  // Variant-format triples resolve their hash only now, and only for
  // reported nids; learners without reports never load card hashes.
  const needsHashes = triples.some((t) =>
    typeof t[2] === "number" && (reported.has(t[0]) || teachingReports(reported, t, index))
  );
  const cardHashes = needsHashes ? await loadCardHashes(lang as LanguageCode) : null;
  return filterTriplesByReportedHashes(triples, reported, cardHashes, index);
}

/** Drop members whose CURRENT card matches a reported-error fingerprint —
 *  "reporting an error removes the note from the system until resolved."
 *  A shipped content fix changes the fingerprint and restores the term. */
export async function filterReported<T extends LessonMember>(
  members: T[],
  lang: string = getEventLanguage()
): Promise<T[]> {
  const reported = await getReported(lang);
  if (reported.size === 0) return members;
  return members.filter((m) => {
    const fps = reported.get(m.nid);
    const wire = m.realization_id && m.realization_id !== m.nid ? reported.get(m.realization_id) : undefined;
    if (!fps && !wire) return true;
    // Hidden if EITHER shape matches: a legacy report (no en) must keep
    // hiding the card until target/syns change; a full report un-hides on
    // any change including the English side.
    const full = memberFingerprint(m);
    const legacy = legacyFingerprint(m);
    return !fps?.has(full) && !fps?.has(legacy) && !wire?.has(full) && !wire?.has(legacy);
  });
}
