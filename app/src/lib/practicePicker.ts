export interface PickCandidate {
  id: string;          // occurrence id or exercise instance id; the caller's handle
  wordKey: string;     // card id of the blank
  formKey: string;     // card id + normalized surface of the blank
  sentenceKey: string; // sentence id
  bucketKey: string;   // sentences: "new" | "settling" | "solid"; grammar: the facet id
  dueAt?: number;      // epoch ms; due when dueAt <= now
  weight: number;      // finite and > 0 (today's weightOf for sentences)
}
export interface PickRecord {
  sessionId: string; wordKey: string; formKey: string; sentenceKey: string; bucketKey: string;
  retry?: boolean;     // the caller's re-serve after a miss; ignored by every rule
}
export interface PickRequest<T extends PickCandidate = PickCandidate> {
  candidates: readonly T[];
  history: readonly PickRecord[];  // newest first; sentences and grammar share one history
  sessionId: string;
  now: number;
  seed: string;                    // pickSeed(dailySeed, sessionNumber, pickNumber)
  wordCooldown?: boolean;          // default true; false in a grammar batch for one concept
  shares?: Readonly<Record<string, number>>; // bucket target shares; absent = equal shares
}
export interface PickResult<T extends PickCandidate = PickCandidate> {
  item: T; relaxLevel: number; due: boolean;
}
export const PICKER_SETTINGS = {
  historyLength: 100, formCooldown: 20, wordCooldown: 10,
  bucketFloor: 1e-6, unseenSentenceBoost: 2,
  dueWindow: 20, deadlineFormCooldown: 19, deadlineWordCooldown: 9,
} as const;
/** Step 5 levels 0..5; level RELAX_LEVELS.length (6) drops every filter. */
export const RELAX_LEVELS: readonly { word: number; form: number; sentenceMax: number }[] = [
  { word: PICKER_SETTINGS.wordCooldown, form: PICKER_SETTINGS.formCooldown, sentenceMax: 1 },
  { word: 5, form: PICKER_SETTINGS.formCooldown, sentenceMax: 1 },
  { word: 0, form: PICKER_SETTINGS.formCooldown, sentenceMax: 1 },
  { word: 0, form: 10, sentenceMax: 1 },
  { word: 0, form: 4, sentenceMax: 1 },
  { word: 0, form: 4, sentenceMax: 2 },
];
export const FINAL_RELAX_LEVEL = RELAX_LEVELS.length; // 6
export const SENTENCE_BUCKET_SHARES = { new: 0.4, settling: 0.4, solid: 0.2 } as const;

export function pickSeed(dailySeed: string, sessionNumber: number, pickNumber: number): string {
  return `${dailySeed}:${sessionNumber}:${pickNumber}`;
}
export function recordOf(item: PickCandidate, sessionId: string, retry = false): PickRecord {
  return { sessionId, wordKey: item.wordKey, formKey: item.formKey, sentenceKey: item.sentenceKey,
    bucketKey: item.bucketKey, ...(retry ? { retry: true } : {}) };
}
export function seededRandom(seed: string): () => number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function filterCandidates<T extends PickCandidate>(request: PickRequest<T>, level: number): T[] {
  const { candidates, history, now, sessionId } = request;
  if (level >= FINAL_RELAX_LEVEL) return [...candidates];

  const limits = RELAX_LEVELS[level]!;
  const wordCooldown = request.wordCooldown !== false;
  const recent = history.filter(record => !record.retry).slice(0, PICKER_SETTINGS.historyLength);
  const isDue = (item: T) => item.dueAt !== undefined && item.dueAt <= now;

  let sessionPicks = 0;
  const sentenceUses = new Map<string, number>();
  for (const record of recent) {
    if (record.sessionId !== sessionId) continue;
    sessionPicks++;
    sentenceUses.set(record.sentenceKey, (sentenceUses.get(record.sentenceKey) ?? 0) + 1);
  }

  let dueCount = 0;
  const forms = new Set<string>();
  const words = new Set<string>();
  const heldSentences = new Set<string>();
  const heldWords = new Set<string>();
  for (const item of candidates) {
    forms.add(item.formKey);
    words.add(item.wordKey);
    if (!isDue(item)) continue;
    dueCount++;
    heldSentences.add(item.sentenceKey);
    if (wordCooldown) heldWords.add(item.wordKey);
  }

  const urgent = dueCount > 0 && sessionPicks + dueCount >= PICKER_SETTINGS.dueWindow;
  const formWindow = Math.min(limits.form, Math.max(0, forms.size - 1));
  const wordWindow = wordCooldown ? Math.min(limits.word, Math.max(0, words.size - 1)) : 0;
  const dueFormWindow = urgent ? Math.min(formWindow, PICKER_SETTINGS.deadlineFormCooldown) : formWindow;
  const dueWordWindow = urgent ? Math.min(wordWindow, PICKER_SETTINGS.deadlineWordCooldown) : wordWindow;

  const blockedForms = new Set(recent.slice(0, formWindow).map(record => record.formKey));
  const blockedWords = new Set(recent.slice(0, wordWindow).map(record => record.wordKey));
  const dueBlockedForms = dueFormWindow === formWindow
    ? blockedForms
    : new Set(recent.slice(0, dueFormWindow).map(record => record.formKey));
  const dueBlockedWords = dueWordWindow === wordWindow
    ? blockedWords
    : new Set(recent.slice(0, dueWordWindow).map(record => record.wordKey));

  return candidates.filter(item => {
    const due = isDue(item);
    const formsInWindow = due ? dueBlockedForms : blockedForms;
    const wordsInWindow = due ? dueBlockedWords : blockedWords;
    return (sentenceUses.get(item.sentenceKey) ?? 0) < limits.sentenceMax
      && !formsInWindow.has(item.formKey)
      && !wordsInWindow.has(item.wordKey)
      && (due || (!heldSentences.has(item.sentenceKey) && !heldWords.has(item.wordKey)));
  });
}
export function pickNext<T extends PickCandidate>(request: PickRequest<T>): PickResult<T> | null {
  const { candidates, history, now, seed, sessionId, shares } = request;
  if (candidates.length === 0) return null;

  let level = 0;
  let pool = filterCandidates(request, level);
  while (pool.length === 0) {
    level++;
    pool = filterCandidates(request, level);
  }

  let earliestDue: { item: T; dueAt: number } | undefined;
  for (const item of pool) {
    const { dueAt } = item;
    if (dueAt !== undefined && dueAt <= now
      && (earliestDue === undefined || dueAt < earliestDue.dueAt)) {
      earliestDue = { item, dueAt };
    }
  }
  if (earliestDue !== undefined) {
    return { item: earliestDue.item, relaxLevel: level, due: true };
  }

  const rng = seededRandom(seed);
  function weightedDraw<U>(items: readonly U[], weights: readonly number[]): U {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let remaining = rng() * total;
    for (let index = 0; index < items.length; index++) {
      remaining -= weights[index]!;
      if (remaining < 0) return items[index]!;
    }
    return items[items.length - 1]!;
  }

  const recent = history.filter(record => !record.retry).slice(0, PICKER_SETTINGS.historyLength);
  const servedByBucket = new Map<string, number>();
  const formCounts = new Map<string, number>();
  const seenSentences = new Set<string>();
  let sessionPicks = 0;
  for (const record of recent) {
    formCounts.set(record.formKey, (formCounts.get(record.formKey) ?? 0) + 1);
    seenSentences.add(record.sentenceKey);
    if (record.sessionId === sessionId) {
      sessionPicks++;
      servedByBucket.set(record.bucketKey, (servedByBucket.get(record.bucketKey) ?? 0) + 1);
    }
  }

  const itemsByBucket = new Map<string, T[]>();
  for (const item of pool) {
    const bucket = itemsByBucket.get(item.bucketKey);
    if (bucket === undefined) {
      itemsByBucket.set(item.bucketKey, [item]);
    } else {
      bucket.push(item);
    }
  }
  const buckets = [...itemsByBucket.keys()];
  const bucketCount = new Set(candidates.map(item => item.bucketKey)).size;
  const bucketWeights = buckets.map(bucket => {
    const target = shares ? (shares[bucket] ?? 0) : 1 / bucketCount;
    const served = servedByBucket.get(bucket) ?? 0;
    const servedShare = sessionPicks > 0 ? served / sessionPicks : 0;
    return Math.max(target - servedShare, PICKER_SETTINGS.bucketFloor);
  });

  const bucket = weightedDraw(buckets, bucketWeights);
  const items = itemsByBucket.get(bucket)!;
  const itemWeights = items.map(item => {
    const weight = item.weight / (1 + (formCounts.get(item.formKey) ?? 0));
    return seenSentences.has(item.sentenceKey) ? weight : weight * PICKER_SETTINGS.unseenSentenceBoost;
  });
  return { item: weightedDraw(items, itemWeights), relaxLevel: level, due: false };
}
