import type { ComponentKey } from './courseDownload';
import type { ComponentRecord, LedgerLayer } from './offlineDb';
import { CAP_FLOOR_BYTES, capBytes } from './capGuard';

export const COMPONENT_LABELS: Readonly<Record<ComponentKey, string>> = {
  lessons: 'Lessons',
  search: 'Search',
  grammar: 'Grammar',
  audio: 'Audio',
  sentences: 'Sentences (full library)',
};

export const COMPONENT_ORDER: readonly ComponentKey[] = [
  'lessons',
  'search',
  'grammar',
  'audio',
  'sentences',
];

export const STORAGE_FULL_COPY = 'Storage limit reached. Free space or raise the limit.';
export const OVER_LIMIT_BADGE = 'Over your storage limit';

export type RowAction = 'start' | 'pause' | 'resume' | 'remove';

export interface RowModel {
  prefix: string | null;
  text: string;
  action: RowAction | null;
  actionLabel: string | null;
  progress: number | null;
  refused: boolean;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 MB';
  }
  if (bytes === 0) {
    return '0 MB';
  }
  if (bytes < 1_000_000) {
    return '1 MB';
  }
  if (bytes < 1_000_000_000) {
    const megabytes = Math.round(bytes / 1_000_000);
    if (megabytes < 1000) {
      return `${megabytes} MB`;
    }
  }
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

function progressPercent(filesDone: number, filesTotal: number): number {
  if (filesTotal === 0) {
    return 0;
  }
  const percent = Math.floor((filesDone / filesTotal) * 100);
  return Math.max(0, Math.min(100, percent));
}

export function rowModel(
  component: ComponentKey,
  record: Pick<ComponentRecord, 'state' | 'filesDone' | 'filesTotal'> | undefined,
  estimate: { bytes: number | null; approximate: boolean } | undefined,
): RowModel {
  const label = COMPONENT_LABELS[component];

  if (!record || record.state === 'superseded') {
    if (!estimate || estimate.bytes === null) {
      return {
        prefix: null,
        text: `${label} · size unknown`,
        action: null,
        actionLabel: null,
        progress: null,
        refused: false,
      };
    }

    return {
      prefix: null,
      text: estimate.approximate
        ? `${label} · about ${formatBytes(estimate.bytes)}`
        : `${label} · up to ${formatBytes(estimate.bytes)}`,
      action: 'start',
      actionLabel: 'Download',
      progress: null,
      refused: false,
    };
  }

  switch (record.state) {
    case 'queued':
    case 'downloading': {
      const progress = progressPercent(record.filesDone, record.filesTotal);
      return {
        prefix: null,
        text: `${label} · ${progress}%`,
        action: 'pause',
        actionLabel: 'Pause',
        progress,
        refused: false,
      };
    }
    case 'paused':
      return {
        prefix: label,
        text: 'Paused',
        action: 'resume',
        actionLabel: 'Resume',
        progress: null,
        refused: false,
      };
    case 'waiting-network':
      return {
        prefix: label,
        text: 'Waiting for Wi-Fi',
        action: null,
        actionLabel: null,
        progress: null,
        refused: false,
      };
    case 'done':
      return {
        prefix: label,
        text: 'Downloaded',
        action: 'remove',
        actionLabel: 'Remove',
        progress: null,
        refused: false,
      };
    case 'incomplete':
      return {
        prefix: label,
        text: 'Incomplete — reconnect to repair',
        action: 'remove',
        actionLabel: 'Remove',
        progress: null,
        refused: false,
      };
    case 'unavailable':
      return {
        prefix: label,
        text: 'Some files are no longer available',
        action: 'remove',
        actionLabel: 'Remove',
        progress: null,
        refused: false,
      };
    case 'refused':
      return {
        prefix: label,
        text: STORAGE_FULL_COPY,
        action: 'start',
        actionLabel: 'Download',
        progress: null,
        refused: true,
      };
    default:
      return {
        prefix: null,
        text: `${label} · size unknown`,
        action: null,
        actionLabel: null,
        progress: null,
        refused: false,
      };
  }
}

export function layerLines(usage: Record<LedgerLayer, number>): string[] {
  const sentencesTotal =
    usage.sentences +
    usage['sentence-foreground'] +
    usage['sentence-warm'] +
    usage['sentence-mirror'];

  return [
    `App · ${formatBytes(usage.shell + usage.document + usage.meta)} (approximate)`,
    `Course files · ${formatBytes(usage.content)} (approximate)`,
    `Audio · ${formatBytes(usage.audio)} (approximate)`,
    `Sentences · ${formatBytes(sentencesTotal)} (approximate)`,
    `Reader · ${formatBytes(usage.reader)} (approximate)`,
  ];
}

export interface Readout {
  text: string;
  over: boolean;
  cap: number;
}

export function readoutModel(input: {
  estimate: { usage: number; quota: number } | undefined;
  ledgerTotal: number;
  share: number;
}): Readout {
  const { estimate, ledgerTotal, share } = input;
  const usage = estimate ? estimate.usage : ledgerTotal;
  const cap = estimate ? capBytes(estimate.quota, share) : CAP_FLOOR_BYTES;

  return {
    text: `Using about ${formatBytes(usage)} of ${formatBytes(cap)}`,
    over: usage > cap,
    cap,
  };
}

export function capAriaText(share: number, quota: number | undefined): string {
  const percent = Math.round(share * 100);
  if (quota === undefined) {
    return `${percent}%`;
  }
  return `${percent}%, ${formatBytes(capBytes(quota, share))}`;
}

export function actionErrorCopy(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown }).code
      : undefined;

  switch (code) {
    case 'course-remove-incomplete':
      return 'Couldn\'t finish removing. Reload the page and try again.';
    case 'sentence-busy':
      return 'Sentence download busy. Reload the page.';
    case 'no-discovered-release':
    case 'sentence-size-unavailable':
      return 'Can\'t download right now. Try again when online.';
    default:
      return 'That didn\'t work. Try again.';
  }
}
