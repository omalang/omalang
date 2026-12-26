import type { ClozeAttributionFile, ClozeOccurrence, ClozeSentence } from './clozeContent';
import { courseRow } from './courseLanguages.mjs';

/** [occurrence_id, blank token_start, card nid, revision-free cloze_item_key].
 *  The fourth element is absent on packs published before the scheduling lane. */
export type OccurrenceMeta = [id: string, token: number, card: string, clozeItemKey?: string];
export type SentenceMeta = [revision: string, cards: string[], shard: string, occurrences: OccurrenceMeta[], sourceRevision: string | null, pools: string[], gates: string[], sentenceId: string | null, fingerprints?: [string,string][]];
export interface SentenceRoot {
  body_schema_version?: 1 | 2;
  schema_version: 3; language: string; course_version: string; inventory_sha256: string;
  policy: string; count: number; postings: string | Directory; metadata: string | Directory; shards: string;
  /** Hash of the release's card→quantized-P table (exposure ranking). Releases
   *  published before the weights table simply omit it. */
  weights?: string;
  /** Hash of the release's card→path-rank table,
   *  pinned to `weights`. The worker reads it only to place a learner the page
   *  could not. Releases published before it omit it. */
  ranks?: string;
  /** Beginner bootstrap index. Optional; older roots omit it. */
  bootstrap?: BootstrapField;
  /** 1 when every sentence lists the grammar points it needs (`point:` entries of
   *  its gates). Releases without the list omit it, and the order ignores grammar. */
  grammar_points?: 1;
}
/** [page hash, k_min, k_max (half-open), row count]. */
export type BootstrapPageEntry = [hash: string, kMin: number, kMax: number, rows: number];
export interface BootstrapField { key: string; course_version: string; lessons: number; head: BootstrapPageEntry[]; rest?: string }
/** A bootstrap page: [K, metadata ordinal, metadata row], sorted (K, ordinal). */
export interface BootstrapPage { kind: 'bootstrap'; k: [number, number]; rows: [number, number, SentenceMeta][] }
export interface BootstrapDirectory { kind: 'bootstrap-directory'; pages: BootstrapPageEntry[] }
export interface Directory { kind: 'directory'; depth: number; bits?: 1 | 5 | 6 | 7 | 8; children: Record<string, string> }
export interface Rows<T> { kind: string; rows: Record<string, T> }
/** [occurrence_id, first token, card nid, lemma, end]. The end stands there only when
 *  the gap is longer than one token (a whole phrase); otherwise it is the first token + 1. */
export type CompactGap = [string | null, number, string, string, number?, string[]?];
export type CompactSentence = [string | number, string, string | null, string, string, string, string, string[],
  [string, number, number, string, string | 0 | 1, string | null, string | null][], CompactGap[], Record<string, unknown> | [string, string] | null, string?];
export interface StorageRequest {
  language: string; account: string; session: string; membership: string[];
  attempts: { occurrence: string; revision: string; card: string; sentence: string }[]; visited: string[];
  blockedCards: string[];
  /** The learner's grammar points, for the order of new sentences only (known
   *  grammar first), never for which sentences are open. */
  learnedPoints?: string[];
  /** Learn: rank tier 1 ahead of tier 0 for this selection. */
  preferNew?: boolean;
  /** serve due reviews only. */
  dueOnly?: boolean;
  reportedHashes?: [string,string[]][];
  /** The course tree version the page believes it is serving. Accepted for
   *  wire compatibility and deliberately ignored: a difference from the
   *  release's `course_version` is not an error, warning or special state. */
  courseVersion?: string;
  /** Occurrences this learner has flagged as defective (`defective_item`,
   *  learner-sourced). The engine never selects one in either tier: a broken
   *  blank is our bug, and serving it again would only ask the learner to
   *  report it twice. Keyed by `occurrence_id` on purpose — it is
   *  revision-specific, so a fixed and republished sentence gets a new id and
   *  is offered again, while the broken revision stays suppressed. Part of the
   *  candidateOrder scope hash. */
  defectiveOccurrences?: string[];
  /** Cloze lane delivery input: every scheduled cloze_item_key with its FSRS
   *  due instant (ISO). A key at or before `clozeNow` is due and ranks first,
   *  earliest due first; a key after it is excluded until then; occurrences
   *  with no entry fall back to the existing attempt-count rule. Part of the
   *  candidateOrder scope hash, so a changed due set never reuses a stale
   *  order. */
  clozeDue?: [string, string][];
  /** The selection instant `clozeDue` is compared against (ISO). Defaults to
   *  the worker's current time when absent. */
  clozeNow?: string;
  /** Learner position r: every card of path rank
   *  < r is in `membership`. Absent when the page holds no course index; the
   *  engine then keeps its postings walk. Part of the candidateOrder scope. */
  bootstrapRank?: number;
  /** The course version the ranks were computed on. */
  bootstrapRankVersion?: string;
  /** Highest path rank among the membership, when every member card is ranked.
   *  With bootstrapRankVersion equal to the index's course_version, every
   *  eligible sentence has K <= this, so the index alone is complete: its scan
   *  stops past this rank and an index with no candidate means exhausted. */
  bootstrapMaxRank?: number;
}
export interface StorageSelection {
  status: 'selected' | 'searching' | 'exhausted'; mode: 'global' | 'bootstrap' | 'index'; root: string;
  sentence?: ClozeSentence; occurrence?: ClozeOccurrence; attribution?: ClozeAttributionFile;
  fingerprints?: [string,string][];
  guidedGates?: string[];
  /** Set only with status 'exhausted': an eligible, unvisited, non-defective
   *  occurrence was held back because it is scheduled and not yet due, or
   *  because it is new under `dueOnly`. */
  waiting?: boolean;
  /** Page side only, never set by the worker: the course version this practice
   *  session read from the manifest (undefined offline), so answer choices
   *  need not read the manifest again. */
  courseVersion?: string;
}
export function guidedGatesSatisfied(gates: unknown, membership: ReadonlySet<string>, blocked: ReadonlySet<string>): boolean {
  if (!Array.isArray(gates)) return false;
  for (const gate of gates) {
    if (typeof gate !== 'string') return false;
    if (/^point:[a-z]{2,3}[0-9]{3}[a-z]?$/.test(gate)) {
      continue;
    } else if (/^phrase:[0-9]+$/.test(gate)) {
      const card = gate.slice(7);
      if (!membership.has(card) || blocked.has(card)) return false;
    } else return false;
  }
  return true;
}

export function sentenceEligible(meta: SentenceMeta, membership: ReadonlySet<string>, blocked: ReadonlySet<string>): boolean {
  return meta[1].length > 0 && meta[1].every(id => membership.has(id) && !blocked.has(id))
    && guidedGatesSatisfied(meta[6], membership, blocked);
}
export const NUMBER_FREE_POLICY = 'card-only/bootstrap-64-16-v3';

/** The saved name of a sentence in a release without sentence numbers. */
export function savedSentenceId(language: string, position: string | number): string {
  return `sent_p.${language}.${position}`;
}

export function expandSentence(row: CompactSentence, language: string, root: string, metadata: OccurrenceMeta[] = [], bodySchemaVersion: number = 1, numberFree = false) {
  const [id, revision, sourceId, text, english, grade, rights, cards, tokenRows, occurrenceRows, attribution] = row;
  if (numberFree && (typeof row[0] !== 'number' || !Number.isInteger(row[0]) || row[0] < 0 || row[2] !== null || row[10] !== null)) {
    throw new Error('Invalid sentence row');
  }
  const sentenceId = numberFree ? savedSentenceId(language, row[0] as number) : id as string;
  const sourceSentenceId = numberFree ? sentenceId : sourceId as string;
  const reviewed = courseRow(language) !== null;
  // Schema 1 (also the default for older roots) stores the original in slot 4.
  // Schema 2 reserves that slot as empty, even on rows without a reviewed tail.
  const legacyEnglish = reviewed && bodySchemaVersion === 1 && row.length === 11 &&
    typeof english === 'string' && english.trim() !== '' ? english : '';
  const tokens = tokenRows.map((t, i) => ({ token_index: i, display_surface: t[0], normalized_surface: t[6] ?? t[0],
    char_start: t[1], char_end: t[2], whitespace_after: t[3], token_kind: t[4] === 0 ? 'word' : t[4] === 1 ? 'punctuation' : t[4], requires_card: t[4] === 0 || t[4] === 'word', exemption_id: t[5] }));
  const sentence: ClozeSentence = { sentence_id: sentenceId, sentence_revision_id: revision, source_sentence_id: sourceSentenceId,
    display_text: text, english_text: reviewed ? legacyEnglish : english, grade, rights_record_id: rights, required_card_ids: cards,
    spoken_text: null, variety: 'unknown', tokens };
  // Only a schema-2 body with an empty legacy slot can carry reviewed English.
  if (reviewed && bodySchemaVersion === 2 && row.length === 12 && english === '' &&
      typeof row[11] === 'string' && row[11].trim() !== '') {
    sentence.reviewed_english = row[11];
  }
  const occurrences: ClozeOccurrence[] = occurrenceRows.map((gap) => {
    const [oid, index, card, lemma] = gap;
    const places = gap.length;
    const long = places > 4;
    const end = long ? gap[4] : index + 1;
    if (end === undefined || (long && (places > 6 || (!numberFree && places > 5) ||
        !Number.isInteger(end) || end > tokens.length ||
        (places === 5 && end <= index + 1) || (places === 6 && (!numberFree || end <= index))))) {
      throw new Error('Invalid sentence gap');
    }
    // Places in the text count whole signs, as the publisher does.
    const surface = long
      ? Array.from(text).slice(tokens[index].char_start, tokens[end - 1].char_end).join('')
      : tokens[index].display_surface;
    let furtherAnswers: string[] = [];
    if (numberFree && places === 6) {
      const further = gap[5];
      if (!Array.isArray(further) || further.length < 1 || further.length > 8 ||
          further.some((form) => typeof form !== 'string' || form.length === 0 || form.trim() !== form) ||
          new Set(further).size !== further.length || further.includes(surface)) {
        throw new Error('Invalid sentence gap');
      }
      furtherAnswers = further;
    }
    const verified = metadata.find(([,token,nid])=>token===index && nid===card);
    const identity = oid ?? verified?.[0];
    if (!identity) throw new Error('Missing verified occurrence identity');
    return {
    occurrence_id: identity, sentence_id: sentenceId, sentence_revision_id: revision,
    span: { token_start: index, token_end: end }, learning_item: { lang: language, nid: card }, lemma,
    surface_form: surface, accepted_answers: [surface, ...furtherAnswers], diagnostic_forms: [], morphology: {},
    ...(verified?.[3] ? { cloze_item_key: verified[3] } : {}),
  }; });
  const expandedAttribution = numberFree ? {
    bank_record_id: sentenceId, covers: ['target', 'english'], display_label: 'Polku original example',
    rights_identifier: 'LicenseRef-Polku-Original', rights_profile_id: 'polku-original-examples-v1',
    rights_record_id: rights, sentence_id: sentenceId, sentence_revision_id: revision,
    source_id: 'parallel', source_kind: 'in_house_original', source_release: 'library',
  } : Array.isArray(attribution) ? {
    bank_record_id: sourceSentenceId, covers: ['target', 'english'], display_label: 'Polku original example',
    rights_identifier: 'LicenseRef-Polku-Original', rights_profile_id: 'polku-original-examples-v1',
    rights_record_id: rights, sentence_id: sentenceId, sentence_revision_id: revision,
    source_id: attribution[0], source_kind: 'in_house_original', source_release: attribution[1],
  } : attribution as Record<string, unknown>;
  return { sentence, occurrences, attribution: { version: root, language, attributions: [expandedAttribution] } };
}
