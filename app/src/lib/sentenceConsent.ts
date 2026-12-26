import type { ComponentRecord } from './offline/offlineDb';

export interface SentenceConsentState {
  complete: string[];
  deferred: boolean;
  partial: boolean;
}

export interface SentenceConsentDecision {
  enabled: false;
  doneRoots: string[];
  keepPartial: boolean;
}

export function decideSentenceConsent(state: SentenceConsentState): SentenceConsentDecision {
  const doneRoots = Array.from(new Set(state.complete)).sort();
  return {
    enabled: false,
    doneRoots,
    keepPartial: state.partial,
  };
}

export const SENTENCE_CONSENT_MIGRATED_PREFIX = 'sentence-consent-migrated:';

export interface SentenceConsentDeps {
  roots(lang: string): Promise<{ active?: string; complete: string[] }>;
  deferred(): boolean;
  setEnabled(lang: string, on: boolean): void;
}

const SENTENCES_COMPONENT = 'sentences';

function sentenceKey(root: string): string {
  return `sentences:${root}`;
}

export async function migrateSentenceConsent(
  lang: string,
  deps: Partial<SentenceConsentDeps> = {},
): Promise<boolean> {
  const { offlineDb } = await import('./offline/offlineDb');
  const db = await offlineDb();
  const markerKey = `${SENTENCE_CONSENT_MIGRATED_PREFIX}${lang}`;
  const marker = await db.get('settings', markerKey);
  if (marker !== undefined) return false;

  const roots = deps.roots ?? (async (language: string) => {
    const { createSentenceBridge } = await import('./sentenceBridge');
    return createSentenceBridge().roots(language);
  });

  const result = await roots(lang);

  const deferred = deps.deferred ?? (await import('./sentenceStorage')).sentenceDownloadsDeferred;
  const decision = decideSentenceConsent({
    complete: result.complete,
    deferred: deferred(),
    partial: false,
  });

  const { getRecord, putRecord } = await import('./offline/componentRecords');

  for (const root of decision.doneRoots) {
    const key = sentenceKey(root);
    const existing = await getRecord(lang, key, SENTENCES_COMPONENT);
    if (existing) continue;

    const record: ComponentRecord = {
      lang,
      key,
      component: SENTENCES_COMPONENT,
      purpose: 'download',
      state: 'done',
      filesDone: 0,
      filesTotal: 0,
      updatedAt: Date.now(),
    };
    await putRecord(record);
  }

  const {
    getStoredSentenceMirrorEnabled,
    persistSentenceMirrorEnabled,
    setStoredSentenceMirrorEnabled,
  } = await import('./settings');

  const wasEnabled = getStoredSentenceMirrorEnabled(lang);
  if (wasEnabled) {
    const setEnabled = deps.setEnabled ?? setStoredSentenceMirrorEnabled;
    setEnabled(lang, false);
  }
  await persistSentenceMirrorEnabled(lang, false);

  await db.put('settings', { key: markerKey, value: true });
  return true;
}

export async function migrateSentenceConsentForLanguages(
  languages: readonly string[],
  migrate: (lang: string) => Promise<boolean> = migrateSentenceConsent,
): Promise<void> {
  for (const lang of languages) {
    try {
      await migrate(lang);
    } catch {
      // A language that fails has no marker, so it retries at the next load.
    }
  }
}
