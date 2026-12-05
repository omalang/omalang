import type { ClozeAttributionFile, ClozeOccurrence, ClozeSentence } from './clozeContent';

/** [occurrence_id, blank token_start, card nid, revision-free cloze_item_key].
 *  The fourth element is absent on packs published before the scheduling lane. */
export type OccurrenceMeta = [id: string, token: number, card: string, clozeItemKey?: string];
export type SentenceMeta = [revision: string, cards: string[], shard: string, occurrences: OccurrenceMeta[], sourceRevision: string, pools: string[], gates: string[], sentenceId: string, fingerprints?: [string,string][]];
export interface SentenceRoot {
  schema_version: 3; language: string; course_version: string; inventory_sha256: string;
  policy: string; count: number; postings: string | Directory; metadata: string | Directory; shards: string;
  /** Hash of the release's card→quantized-P table (exposure ranking). Releases
   *  published before the weights table simply omit it. */
  weights?: string;
  /**
   * Hash of the release's card→path-rank table,
   *  pinned to `weights`. The worker reads it only to place a learner the page
   *  could not. Releases published before it omit it.
   */
  ranks?: string;
  /** Beginner bootstrap index (spec r2 §3.4). Optional; older roots omit it. */
  bootstrap?: BootstrapField;
}
/** [page hash, k_min, k_max (half-open), row count]. */
export type BootstrapPageEntry = [hash: string, kMin: number, kMax: number, rows: number];
export interface BootstrapField { key: string; course_version: string; lessons: number; head: BootstrapPageEntry[]; rest?: string }
/** A bootstrap page: [K, metadata ordinal, metadata row], sorted (K, ordinal). */
export interface BootstrapPage { kind: 'bootstrap'; k: [number, number]; rows: [number, number, SentenceMeta][] }
export interface BootstrapDirectory { kind: 'bootstrap-directory'; pages: BootstrapPageEntry[] }
export interface Directory { kind: 'directory'; depth: number; bits?: 1 | 5 | 6 | 7 | 8; children: Record<string, string> }
export interface Rows<T> { kind: string; rows: Record<string, T> }
export type CompactSentence = [string, string, string, string, string, string, string, string[],
  [string, number, number, string, string | 0 | 1, string | null, string | null][], [string | null, number, string, string][], Record<string, unknown> | [string, string]];
export interface StorageRequest {
  language: string; account: string; session: string; membership: string[];
  attempts: { occurrence: string; revision: string; card: string; sentence: string }[]; visited: string[];
  blockedCards: string[];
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
  /** Learner position r (bootstrap index spec r2 §2): every card of path rank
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
  /** Page side only, never set by the worker: the course version this practice
   *  session read from the manifest (undefined offline), so answer choices
   *  need not read the manifest again. */
  courseVersion?: string;
}
/** Future gates attach here; v1 has only exact card membership. */
export function sentenceEligible(meta: SentenceMeta, membership: ReadonlySet<string>, blocked: ReadonlySet<string>): boolean {
  return meta[1].length > 0 && meta[6].length === 0 && meta[1].every(id => membership.has(id) && !blocked.has(id));
}
export function expandSentence(row: CompactSentence, language: string, root: string, metadata: OccurrenceMeta[] = []) {
  const [id, revision, sourceId, text, english, grade, rights, cards, tokenRows, occurrenceRows, attribution] = row;
  const tokens = tokenRows.map((t, i) => ({ token_index: i, display_surface: t[0], normalized_surface: t[6] ?? t[0],
    char_start: t[1], char_end: t[2], whitespace_after: t[3], token_kind: t[4] === 0 ? 'word' : t[4] === 1 ? 'punctuation' : t[4], requires_card: t[4] === 0 || t[4] === 'word', exemption_id: t[5] }));
  const sentence: ClozeSentence = { sentence_id: id, sentence_revision_id: revision, source_sentence_id: sourceId,
    display_text: text, english_text: english, grade, rights_record_id: rights, required_card_ids: cards,
    spoken_text: null, variety: 'unknown', tokens };
  const occurrences: ClozeOccurrence[] = occurrenceRows.map(([oid, index, card, lemma]) => {
    const verified = metadata.find(([,token,nid])=>token===index && nid===card);
    const identity = oid ?? verified?.[0];
    if (!identity) throw new Error('Missing verified occurrence identity');
    return {
    occurrence_id: identity, sentence_id: id, sentence_revision_id: revision,
    span: { token_start: index, token_end: index + 1 }, learning_item: { lang: language, nid: card }, lemma,
    surface_form: tokens[index].display_surface, accepted_answers: [tokens[index].display_surface], diagnostic_forms: [], morphology: {},
    ...(verified?.[3] ? { cloze_item_key: verified[3] } : {}),
  }; });
  const expandedAttribution = Array.isArray(attribution) ? {
    bank_record_id: sourceId, covers: ['target', 'english'], display_label: 'Polku original example',
    rights_identifier: 'LicenseRef-Polku-Original', rights_profile_id: 'polku-original-examples-v1',
    rights_record_id: rights, sentence_id: id, sentence_revision_id: revision,
    source_id: attribution[0], source_kind: 'in_house_original', source_release: attribution[1],
  } : attribution;
  return { sentence, occurrences, attribution: { version: root, language, attributions: [expandedAttribution] } };
}
