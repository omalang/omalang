import type { SavedPartsResult } from './webSavedParts';
import type { RangeChoice } from './downloadRange';
import type { DownloadSize } from './courseDownload';
import type { ComponentState, ComponentRecord, FileComponent } from './offlineDb';
import { STORAGE_FULL_COPY, formatBytes, rowModel } from './offlineStorageRows';

export const PREPARE_ERROR_COPY = 'Couldn\'t prepare this download. Try again later.';

export type PartReadiness = 'saved' | 'in-progress' | 'paused' | 'waiting' | 'incomplete' | 'full' | 'out-of-date' | 'none' | 'unknown';
export const READINESS_TEXT: Record<PartReadiness, string> = {
  saved: 'Saved on this device', 'in-progress': 'Downloading', paused: 'Paused', waiting: 'Waiting for a connection',
  incomplete: 'Not fully saved', full: 'Device storage is full', 'out-of-date': 'Out of date: download again', none: 'Not saved', unknown: 'Couldn’t check',
};
export function partReadiness(state: ComponentState | undefined, listed: boolean, job: DownloadRowInput['job'], unknown: boolean): PartReadiness {
  if (unknown) return 'unknown';
  if (!listed) return 'none';
  if (state === 'done') return 'saved';
  if (job) return 'in-progress';
  switch (state) {
    case 'queued': case 'downloading': return 'in-progress';
    case 'paused': return 'paused';
    case 'waiting-network': return 'waiting';
    case 'incomplete': case 'unavailable': return 'incomplete';
    case 'refused': return 'full';
    case 'superseded': return 'out-of-date';
    case undefined: return 'none';
  }
}

const AUDIO_SCOPE: Record<RangeChoice, string> = { this: 'this checkpoint', next3: 'the next 3 checkpoints', whole: 'the whole course' };
export function audioLabel(choice: RangeChoice, sizeText: string): string { return `Include audio for ${AUDIO_SCOPE[choice]} · ${sizeText}`; }

export interface DownloadRowInput {
  coverage?: SavedPartsResult['coverage'];
  unknown?: boolean;
  choice?: RangeChoice;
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
  audioSizeText: string;
  readiness: { words: PartReadiness; audio: PartReadiness; audioLessons: number | null; coverage: SavedPartsResult['coverage'] };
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
  const audioSizeText = knownBytes(audio) ? `about ${formatBytes(audio)}` : 'size unknown';
  const audioText = audioLabel(input.choice ?? 'this', audioSizeText);
  const readinessOf = (component: FileComponent) => {
    const part = parts.find(p => p.component === component);
    return partReadiness(part?.record?.state, !!part, job, input.unknown ?? false);
  };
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
    audioText, audioSizeText,
    readiness: {
      words: readinessOf('lessons'), audio: readinessOf('audio'),
      audioLessons: input.coverage?.audioLessonIds.length ?? null, coverage: input.coverage ?? null,
    },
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
