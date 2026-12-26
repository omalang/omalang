import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export const LEDGER_LAYERS = [
  'shell',
  'document',
  'content',
  'reader',
  'audio',
  'sentences',
  'meta',
  'sentence-foreground',
  'sentence-warm',
  'sentence-mirror',
] as const;
export type LedgerLayer = (typeof LEDGER_LAYERS)[number];

export const OFFLINE_STORES = [
  'ledger',
  'pins',
  'reservations',
  'shellClients',
  'snapshots',
  'releaseFiles',
  'components',
  'settings',
  'targets',
] as const;
export type OfflineStoreName = (typeof OFFLINE_STORES)[number];

export interface LedgerRef {
  key: string;
  component: string;
}

export interface LedgerRow {
  key: string;
  layer: LedgerLayer;
  lang: string;
  refs: LedgerRef[];
  bytes: number;
  lastUsed: number;
  group?: string;
}

export interface Reservation {
  id: string;
  lang: string;
  key: string;
  component: string;
  purpose: string;
  reservedBytes: number;
  remainingBytes: number;
}

export type FileComponent = 'lessons' | 'search' | 'grammar' | 'audio';

export interface DownloadTarget {
  /** Language code this target belongs to. */
  lang: string;
  /** Release identifier this target belongs to. */
  release: string;
  /** Target schema version. */
  version: 1;
  /** Whole-course target or a checkpoint range target. */
  scope: 'whole' | 'range';
  /** Source lesson IDs in this target, sorted and unique. */
  lessonIds: string[];
  /** File keys by component, sorted and unique per component. */
  fileKeys: Partial<Record<FileComponent, string[]>>;
  /** Source lesson IDs whose audio is in this target, sorted and unique. */
  audioLessonIds: string[];
  /** Saved lessons the successor release does not have; shown in the row. */
  droppedLessonIds?: string[];
  /** Titles of droppedLessonIds from the retained release's index (same order; untitled skipped). */
  droppedLessonTitles?: string[];
  /** Creation timestamp in milliseconds. */
  createdAt: number;
  /** Last extension timestamp in milliseconds. */
  updatedAt: number;
}

export interface DownloadIntent {
  components: FileComponent[];
  updatedAt: number;
}

export type ComponentPurpose = 'download' | 'staging';
export type ComponentState =
  | 'queued'
  | 'waiting-network'
  | 'downloading'
  | 'paused'
  | 'incomplete'
  | 'done'
  | 'refused'
  | 'unavailable'
  | 'superseded';

export interface ComponentRecord {
  lang: string;
  key: string;
  component: string;
  purpose: ComponentPurpose;
  state: ComponentState;
  /** Set only while state === 'paused'. */
  pausedBy?: 'user' | 'system';
  filesDone: number;
  filesTotal: number;
  reservationId?: string;
  updatedAt: number;
}

export interface SnapshotRow {
  lang: string;
  release: string;
  path: string;
  body: string;
  etag?: string;
  fetchedAt: number;
  validated: boolean;
  frozen: boolean;
}

export interface ReleaseFilesRow {
  lang: string;
  release: string;
  component: string;
  files: unknown;
}

export interface ShellClientRow {
  clientId: string;
  [key: string]: unknown;
}

export interface SettingsRow {
  key: string;
  value?: unknown;
}

export interface OfflineDbSchema extends DBSchema {
  ledger: {
    key: string;
    value: LedgerRow;
    indexes: {
      layer: LedgerLayer;
      lang: string;
    };
  };
  pins: {
    key: string;
    value: unknown;
  };
  reservations: {
    key: string;
    value: Reservation;
  };
  shellClients: {
    key: string;
    value: ShellClientRow;
  };
  snapshots: {
    key: [string, string, string];
    value: SnapshotRow;
  };
  releaseFiles: {
    key: [string, string, string];
    value: ReleaseFilesRow;
  };
  components: {
    key: [string, string, string];
    value: ComponentRecord;
  };
  settings: {
    key: string;
    value: SettingsRow;
  };
  targets: {
    key: [string, string];
    value: DownloadTarget;
  };
}

let opening: Promise<IDBPDatabase<OfflineDbSchema>> | undefined;

export function offlineDb(): Promise<IDBPDatabase<OfflineDbSchema>> {
  return opening ??= openDB<OfflineDbSchema>('polku-offline-v1', 2, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const ledger = db.createObjectStore('ledger', { keyPath: 'key' });
        ledger.createIndex('layer', 'layer');
        ledger.createIndex('lang', 'lang');
        db.createObjectStore('pins');
        db.createObjectStore('reservations', { keyPath: 'id' });
        db.createObjectStore('shellClients', { keyPath: 'clientId' });
        db.createObjectStore('snapshots', { keyPath: ['lang', 'release', 'path'] });
        db.createObjectStore('releaseFiles', { keyPath: ['lang', 'release', 'component'] });
        db.createObjectStore('components', { keyPath: ['lang', 'key', 'component'] });
        db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (oldVersion < 2) {
        db.createObjectStore('targets', { keyPath: ['lang', 'release'] });
      }
    },
    terminated() { opening = undefined; },
    blocking() { void opening?.then(db => db.close()); opening = undefined; },
  }).catch(error => { opening = undefined; throw error; });
}

export async function resetOfflineDbForTests(): Promise<void> {
  const current = opening;
  opening = undefined;
  if (!current) return;
  try {
    const db = await current;
    db.close();
  } catch {
    // The open failed; there is nothing left to close.
  }
}
