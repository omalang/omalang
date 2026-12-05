import type { DownloadSize } from './courseDownload';
import type { ComponentRecord, FileComponent } from './offlineDb';
import { STORAGE_FULL_COPY, formatBytes, rowModel } from './offlineStorageRows';

export const PREPARE_ERROR_COPY = 'Couldn\'t prepare this download. Try again later.';

export interface DownloadRowInput {
  prepare: 'ok' | 'missing-data' | 'no-release' | 'loading';
  size: DownloadSize | null;
  job: 'queued' | 'running' | undefined;
  parts: readonly {
    component: FileComponent;
    record: Pick<ComponentRecord, 'state' | 'filesDone' | 'filesTotal'> | undefined;
  }[];
  droppedTitles: readonly string[];
}

export interface DownloadPartLine {
  component: FileComponent;
  label: string | null;
  text: string;
  progress: number | null;
}

export interface DownloadRowModel {
  sizeText: string;
  audioText: string;
  extendText: string | null;
  status: string | null;
  partLines: DownloadPartLine[];
  error: string | null;
  refused: boolean;
  droppedText: string | null;
  canDownload: boolean;
  canPause: boolean;
  canResume: boolean;
  canRemove: boolean;
}

type DownloadPart = DownloadRowInput['parts'][number];

function knownBytes(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function partLine(part: DownloadPart): DownloadPartLine {
  const model = rowModel(part.component, part.record, undefined);
  return {
    component: part.component,
    label: model.prefix,
    text: model.text,
    progress: model.progress,
  };
}

function isDone(part: DownloadPart): boolean {
  return part.record?.state === 'done';
}

function droppedLine(titles: readonly string[]): string | null {
  if (titles.length === 0) {
    return null;
  }
  const list =
    titles.length > 3
      ? `${titles.slice(0, 3).join(', ')} and ${titles.length - 3} more`
      : titles.join(', ');
  return `Removed in the latest update: ${list}`;
}

export function downloadRowModel(input: DownloadRowInput): DownloadRowModel {
  const { prepare, size, job, parts } = input;

  const course = size?.course ?? null;
  const audio = size?.audio ?? null;
  const saved = size?.saved ?? null;
  const adds = size?.adds ?? null;

  const sizeText = knownBytes(course) ? `about ${formatBytes(course)}` : 'size unknown';
  const audioText = knownBytes(audio)
    ? `Include audio · about ${formatBytes(audio)}`
    : 'Include audio · size unknown';
  const extendText =
    knownBytes(saved) && saved > 0 && knownBytes(adds)
      ? `Saved: about ${formatBytes(saved)} · this adds about ${formatBytes(adds)}`
      : null;

  let status: string | null = null;
  let partLines: DownloadPartLine[] = [];
  let error: string | null = null;
  let refused = false;
  let canPause = false;
  let canResume = false;

  if (job === 'queued') {
    status = 'Queued';
    canPause = true;
  } else if (job === 'running') {
    partLines = parts.map(partLine);
    canPause = true;
  } else {
    const allDone = parts.length > 0 && parts.every(isDone);
    const anyRefused = parts.some(part => part.record?.state === 'refused');
    if (allDone && prepare !== 'missing-data') {
      status = 'Downloaded';
    }
    partLines = parts.filter(part => !isDone(part)).map(partLine);
    canResume = parts.some(part => !isDone(part)) && !anyRefused;
    if (anyRefused) {
      refused = true;
      error = STORAGE_FULL_COPY;
    }
  }

  if (prepare === 'missing-data') {
    error = PREPARE_ERROR_COPY;
  }

  return {
    sizeText,
    audioText,
    extendText,
    status,
    partLines,
    error,
    refused,
    droppedText: droppedLine(input.droppedTitles),
    canDownload: prepare === 'ok' && job === undefined,
    canPause,
    canResume,
    canRemove: parts.length > 0,
  };
}
