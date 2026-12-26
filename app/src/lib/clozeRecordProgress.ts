/** Everything one sentence's record writes, frozen when writing begins. */
export interface ClozeRecordPayload<A, M> { attempt: A; answerMode: M; responseMs: number; hintLevel: number }
/** One sentence's record, in its two writes; a retry resumes after the last one that landed. */
export interface ClozeRecordProgress<A, M, R> {
  key: string; payload: ClozeRecordPayload<A, M>;
  reviewDone: boolean; review: R | null; attemptDone: boolean;
  attemptRecord?: unknown;
}
/** The same key resumes with its frozen payload (the new payload is ignored); a new key starts over. */
export function claimClozeRecord<A, M, R>(current: ClozeRecordProgress<A, M, R> | null, key: string, payload: ClozeRecordPayload<A, M>): ClozeRecordProgress<A, M, R> {
  return current && current.key === key ? current : { key, payload, reviewDone: false, review: null, attemptDone: false };
}

/** Prepare one attempt event per claimed record, including across retries. */
export function freezeClozeAttemptRecord<A, M, R, E extends object>(
  progress: ClozeRecordProgress<A, M, R>,
  create: (payload: ClozeRecordPayload<A, M>) => E,
): E {
  if (progress.attemptRecord === undefined) {
    progress.attemptRecord = create(progress.payload);
  }
  return progress.attemptRecord as E;
}
export async function runClozeRecord<A, M, R>(
  progress: ClozeRecordProgress<A, M, R>,
  steps: { review: (payload: ClozeRecordPayload<A, M>) => Promise<R | null>; attempt: (payload: ClozeRecordPayload<A, M>) => Promise<unknown> },
): Promise<ClozeRecordProgress<A, M, R>> {
  if (!progress.reviewDone) { progress.review = await steps.review(progress.payload); progress.reviewDone = true; }
  if (!progress.attemptDone) { await steps.attempt(progress.payload); progress.attemptDone = true; }
  return progress;
}
