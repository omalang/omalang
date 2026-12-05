"use client";
import { useEffect, useMemo, useState } from 'react';
import { loadIndex, LANGUAGE_NAMES, type LanguageCode } from '@/lib/content';
import { getSessionCheckpointStore } from '@/lib/events';
import { getActiveAccountId } from '@/lib/localNamespace';
import { PRODUCT } from '@/lib/product';
import { checkpointChoiceLabels, createCheckpointStorageRecovery, type DiscardableCheckpoint } from '@/lib/checkpointStorageRecovery';

export function CheckpointStorageRecovery({ language, lessonId, mode, onRetry }: {
  language: string; lessonId: string; mode: string; onRetry: () => void | Promise<void>;
}) {
  const [owner] = useState(() => ({ product: PRODUCT.id, accountId: getActiveAccountId() }));
  const recovery = useMemo(() => createCheckpointStorageRecovery({
    store: getSessionCheckpointStore(),
    owner: () => ({ product: PRODUCT.id, accountId: getActiveAccountId() }),
  }), []);
  const [choice, setChoice] = useState<{ candidate: DiscardableCheckpoint; title: string; mode: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true); setChoice(null);
    void (async () => {
      try {
        const candidate = await recovery.oldest({ ...owner, language }, { lessonId, mode });
        if (!candidate) return;
        const index = await loadIndex(candidate.envelope.language as LanguageCode);
        if (owner.product !== PRODUCT.id || owner.accountId !== getActiveAccountId()) throw Error('Checkpoint owner changed');
        const { title, mode: modeLabel } = checkpointChoiceLabels(candidate.envelope, [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])]);
        if (live) setChoice({ candidate, title, mode: modeLabel });
      } catch {
        if (live) setError('Could not check other unfinished sessions. Reload to try again.');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [language, lessonId, mode, owner, recovery, refresh]);
  if (loading) return <p className="text-xs text-(--color-text-dim)">Checking saved sessions…</p>;
  return <div className="flex flex-col gap-2 text-sm">
    {error && <p role="alert">{error}</p>}
    {choice ? <>
      <p>The oldest unfinished session is “{choice.title}” ({LANGUAGE_NAMES[choice.candidate.envelope.language as LanguageCode] ?? choice.candidate.envelope.language} · {choice.mode}), saved {new Date(choice.candidate.envelope.updatedAt).toLocaleString()}. Discard its unfinished steps to make room. Saved answers stay.</p>
      <button type="button" disabled={busy} className="chunky-card min-h-[48px] rounded-xl px-3 py-2 font-extrabold" onClick={() => {
        setBusy(true); setError(null);
        void (async () => {
          try {
            const result = await recovery.discard(choice.candidate);
            if (result.kind !== 'retired') {
              setError('That session changed in another tab. Check the updated choice before discarding.');
              return;
            }
            await onRetry();
          } catch {
            setError('Could not discard that unfinished session. Saved answers stay.');
          } finally {
            setBusy(false); setRefresh(value => value + 1);
          }
        })();
      }}>{busy ? 'Making room…' : `Discard “${choice.title}” and retry`}</button>
    </> : <p>No other session to discard. Exit and try later; saved answers remain.</p>}
  </div>;
}
