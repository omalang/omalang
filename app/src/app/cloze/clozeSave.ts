import {
  buildClozeAttemptPayload, recordClozeAttempt, recordClozeReview, type ClozeResolvedAttempt,
} from "@/lib/clozeAttempt";
import type { ClozeOccurrence, ClozeSentence } from "@/lib/clozeContent";
import {
  claimClozeRecord, freezeClozeAttemptRecord, runClozeRecord,
  type ClozeRecordPayload, type ClozeRecordProgress,
} from "@/lib/clozeRecordProgress";
import type { LanguageCode } from "@/lib/content";
import { appendPreparedAttempt, buildAttemptEvent, getEventLanguage, type ReviewEvent } from "@/lib/events";
import { getActiveAccountId, type LocalAccountId } from "@/lib/localNamespace";
import { applyLocalReview, invalidate } from "@/lib/scheduler";
import type { ClozeAnswerMode } from "@/lib/studyPreferences";

interface SaveContext {
  request: number;
  setId: number;
  language: LanguageCode;
  sentence: ClozeSentence;
  occurrence: ClozeOccurrence;
  contentVersion: string;
}

type SaveInput = SaveContext & ClozeRecordPayload<ClozeResolvedAttempt, ClozeAnswerMode>;

interface ClozeSave extends SaveContext {
  progress: ClozeRecordProgress<ClozeResolvedAttempt, ClozeAnswerMode, ReviewEvent>;
}

function beginClozeSave(key: string, input: SaveInput): ClozeSave {
  const { request, setId, language, sentence, occurrence, contentVersion } = input;
  const { attempt, answerMode, responseMs, hintLevel } = input;
  return {
    request, setId, language, sentence, occurrence, contentVersion,
    progress: claimClozeRecord<ClozeResolvedAttempt, ClozeAnswerMode, ReviewEvent>(
      null, key, { attempt, answerMode, responseMs, hintLevel },
    ),
  };
}

export type ClozeSaveDescriptor = Readonly<{
  mountId: number;
  key: string;
  request: number;
  setId: number;
  run: number;
  status: "saving" | "failed";
}>;

interface Entry {
  save: ClozeSave;
  run: number;
  status: ClozeSaveDescriptor["status"];
  promise?: Promise<void>;
}

interface QueueOptions {
  accountId: LocalAccountId;
  onChange: (snapshot: readonly ClozeSaveDescriptor[]) => void;
  onCommitted: (save: ClozeSave) => void;
}

const OWNER_MISMATCH = "Sentence save owner changed";

export function createClozeSaveQueue({ accountId, onChange, onCommitted }: QueueOptions) {
  const entries = new Map<string, Entry>();
  let nextMount = 0;
  let mountId = 0;
  let lastCompletedRequest = -1;
  let hasSnapshot = false;

  function publish() {
    hasSnapshot = entries.size > 0;
    onChange(Array.from(entries, ([key, { save, run, status }]) => ({
      mountId, key, request: save.request, setId: save.setId, run, status,
    })));
  }

  function mount() {
    const id = ++nextMount;
    mountId = id;
    if (hasSnapshot) publish();
    return () => {
      if (mountId !== id) return;
      mountId = 0;
      entries.clear();
      lastCompletedRequest = -1;
    };
  }

  function isOwned(language: LanguageCode) {
    return getActiveAccountId() === accountId && getEventLanguage() === language;
  }

  function writeClozeSave({ sentence, occurrence, language, contentVersion, progress }: ClozeSave) {
    return runClozeRecord(progress, {
      review: ({ attempt, answerMode, hintLevel }) => {
        if (!isOwned(language)) throw new Error(OWNER_MISMATCH);
        return recordClozeReview({ sentence, occurrence, attempt, answerMode, hintLevel });
      },
      attempt: (payload) => {
        if (!isOwned(language)) throw new Error(OWNER_MISMATCH);
        const input = { sentence, occurrence, clozeContentVersion: contentVersion, ...payload };
        const { answerMode, attempt } = payload;
        if (answerMode === "typed" && attempt.outcome === "incorrect" &&
            attempt.answerMatch === "no_match" && attempt.softMiss !== undefined) {
          const event = freezeClozeAttemptRecord(progress, () => buildAttemptEvent({
            concept: occurrence.learning_item.nid,
            payload: buildClozeAttemptPayload(input),
          }));
          if (!isOwned(language)) throw new Error(OWNER_MISMATCH);
          return appendPreparedAttempt(event);
        }
        return recordClozeAttempt(input);
      },
    });
  }

  // Reserve synchronously so joiners see the same promise and a batch can
  // publish all its starts before the first writer runs.
  function reserve(entry: Entry) {
    const id = mountId;
    const run = ++entry.run;
    const { save } = entry;
    const { key } = save.progress;
    const live = () => mountId === id && entries.get(key) === entry && entry.run === run;
    entry.status = "saving";
    entry.promise = Promise.resolve().then(() => writeClozeSave(save)).then(
      ({ review }) => {
        const consumed = live();
        if (consumed) {
          entries.delete(key);
          lastCompletedRequest = Math.max(lastCompletedRequest, save.request);
        }
        // Persistence is final. Even after unmount, the original owner's
        // scheduler needs the review or a cold replay on its next read.
        if (review && isOwned(save.language)) {
          try {
            applyLocalReview(review);
          } catch {
            invalidate();
          }
        }
        if (consumed && mountId === id) {
          publish();
          if (mountId === id && isOwned(save.language)) onCommitted(save);
        }
      },
      (error) => {
        if (live()) {
          entry.status = "failed";
          entry.promise = undefined;
          publish();
        }
        throw error;
      },
    );
    return entry.promise;
  }

  function record(input: SaveInput, isCurrent: () => boolean, onVisit: () => void) {
    if (!mountId || !isCurrent() || input.request === lastCompletedRequest) {
      return { promise: Promise.resolve(), started: false };
    }
    if (!isOwned(input.language)) {
      return { promise: Promise.reject<void>(new Error(OWNER_MISMATCH)), started: false };
    }
    const key = `${input.occurrence.occurrence_id}:${input.request}`;
    let entry = entries.get(key);
    if (entry?.promise) return { promise: entry.promise, started: false };
    if (!entry) {
      entry = { save: beginClozeSave(key, input), run: 0, status: "saving" };
      entries.set(key, entry);
      onVisit();
    }
    const promise = reserve(entry);
    publish();
    return { promise, started: true };
  }

  function retryDetached(
    descriptors: readonly ClozeSaveDescriptor[],
    isDetached: (descriptor: ClozeSaveDescriptor) => boolean,
  ) {
    const started: Promise<void>[] = [];
    for (const descriptor of descriptors) {
      if (!mountId || descriptor.mountId !== mountId || descriptor.status !== "failed") continue;
      const entry = entries.get(descriptor.key);
      if (!entry || entry.status !== "failed" || entry.run !== descriptor.run ||
          entry.save.request !== descriptor.request || entry.save.setId !== descriptor.setId ||
          !isDetached(descriptor) || !isOwned(entry.save.language)) continue;
      started.push(reserve(entry));
    }
    if (started.length) publish();
    return Promise.allSettled(started);
  }

  return { mount, record, retryDetached };
}
