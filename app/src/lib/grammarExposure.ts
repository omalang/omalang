/**
 * Grammar exposure ledger and visibility-boundary emission.
 *
 * Exposure is recorded when a sentence becomes visible, not when fetched or
 * reserved. Cloze emits the same evidence independently of attempts and of any
 * scheduling capability. Derived IndexedDB rows keep advance-time work bounded:
 * the module never replays the exposure log.
 */

import { openDB, type IDBPDatabase } from "idb";
import {
  appendSentenceExposed,
  type SentenceExposedEvent,
  type SentenceExposureSource,
} from "./events";
import { noveltyKey } from "./grammarContracts";

export const GRAMMAR_STATE_DB = "polku-grammar-state-v1";

export interface ExposureInput {
  language: string;
  sessionId: string;
  presentationId: string;
  sentenceId: string;
  sentenceRevisionId: string;
  displayText?: string;
  sourceMode: SentenceExposureSource;
  conceptIds?: string[];
  facetIds?: string[];
}

export interface ExposureRecord {
  language: string;
  sessionId: string;
  presentationId: string;
  sentenceId: string;
  sentenceRevisionId: string;
  noveltyKey: string;
  sourceMode: SentenceExposureSource;
  exposedAt: string;
}

export interface ConceptCycleState {
  cycle: number;
  served: string[];
}

let opening: Promise<IDBPDatabase> | undefined;

export function grammarStateDb(): Promise<IDBPDatabase> {
  return (opening ??= openDB(GRAMMAR_STATE_DB, 1, {
    upgrade(db) {
      for (const name of ["exposures", "novelty", "repeatCycles", "reservations", "conceptState"]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    },
    terminated() {
      opening = undefined;
    },
    blocking() {
      void opening?.then((db) => db.close());
      opening = undefined;
    },
  }).catch((error) => {
    opening = undefined;
    throw error;
  }));
}

export async function resetGrammarState(): Promise<void> {
  const db = await grammarStateDb();
  for (const name of db.objectStoreNames) await db.clear(name);
}

function exposureKey(input: { language: string; presentationId: string }): string {
  return `${input.language}:${input.presentationId}`;
}

export async function hasExposure(language: string, presentationId: string): Promise<boolean> {
  const db = await grammarStateDb();
  return (await db.get("exposures", exposureKey({ language, presentationId }))) !== undefined;
}

export async function isNovel(language: string, key: string): Promise<boolean> {
  const db = await grammarStateDb();
  return (await db.get("novelty", `${language}:${key}`)) === undefined;
}

/**
 * Record exposure and append `sentence_exposed` exactly once per presentation.
 * Returns the appended event, or null when the presentation was already
 * recorded (resume and double renders share one presentation ID).
 */
export async function emitSentenceExposed(input: ExposureInput): Promise<SentenceExposedEvent | null> {
  const db = await grammarStateDb();
  const key = exposureKey(input);
  const existing = await db.get("exposures", key);
  if (existing) return null;
  const keyValue = await noveltyKey(input.displayText ?? `${input.sentenceId}:${input.sentenceRevisionId}`);
  const exposedAt = new Date().toISOString();
  const record: ExposureRecord = {
    language: input.language,
    sessionId: input.sessionId,
    presentationId: input.presentationId,
    sentenceId: input.sentenceId,
    sentenceRevisionId: input.sentenceRevisionId,
    noveltyKey: keyValue,
    sourceMode: input.sourceMode,
    exposedAt,
  };
  const event = await appendSentenceExposed({
    sessionId: input.sessionId,
    presentationId: input.presentationId,
    sentenceId: input.sentenceId,
    sentenceRevisionId: input.sentenceRevisionId,
    noveltyKey: keyValue,
    sourceMode: input.sourceMode,
    conceptIds: input.conceptIds,
    facetIds: input.facetIds,
    lang: input.language,
  });
  const tx = db.transaction(["exposures", "novelty"], "readwrite");
  await tx.objectStore("exposures").put(record, key);
  const noveltyRow = await tx.objectStore("novelty").get(`${input.language}:${keyValue}`);
  if (!noveltyRow) {
    await tx.objectStore("novelty").put(
      { sentenceId: input.sentenceId, sentenceRevisionId: input.sentenceRevisionId, firstAt: exposedAt },
      `${input.language}:${keyValue}`
    );
  }
  await tx.done;
  return event;
}

export async function lifetimeNoveltyKeys(language: string): Promise<Set<string>> {
  const db = await grammarStateDb();
  const keys = await db.getAllKeys("novelty");
  return new Set(
    keys
      .map(String)
      .filter((key) => key.startsWith(`${language}:`))
      .map((key) => key.slice(language.length + 1))
  );
}

export async function conceptCycle(language: string, conceptId: string): Promise<ConceptCycleState> {
  const db = await grammarStateDb();
  const state = (await db.get("repeatCycles", `${language}:${conceptId}`)) as ConceptCycleState | undefined;
  return state ?? { cycle: 0, served: [] };
}

export async function advanceConceptCycle(
  language: string,
  conceptId: string,
  served: readonly string[]
): Promise<ConceptCycleState> {
  const db = await grammarStateDb();
  const key = `${language}:${conceptId}`;
  const current = await conceptCycle(language, conceptId);
  const next: ConceptCycleState = { cycle: current.cycle + 1, served: [...new Set(served)].sort() };
  await db.put("repeatCycles", next, key);
  return next;
}
