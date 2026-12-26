import type { SavedPartsResult } from './webSavedParts';
import type { ComponentKey, CourseDownloadApi, DownloadSize } from './courseDownload';
import type { RangeChoice } from './downloadRange';
import { PREPARE_ERROR_COPY, downloadRowModel } from './offlineDownloadRow';
import type { DownloadRowInput, DownloadRowModel } from './offlineDownloadRow';
import type { LedgerLayer } from './offlineDb';
import type { PressResult } from './webDownloadPress';
import {
  COMPONENT_LABELS,
  COMPONENT_ORDER,
  actionErrorCopy,
  capAriaText,
  layerLines,
  readoutModel,
  rowModel,
} from './offlineStorageRows';
import type { Readout, RowAction, RowModel } from './offlineStorageRows';

export interface OfflineStorageDeps {
  languages: readonly { code: string; name: string }[];
  // The download methods are optional so older callers keep working: without
  // them the Download row shows no size, no job and its actions do nothing.
  course: Pick<
    CourseDownloadApi,
    'estimate' | 'start' | 'pause' | 'resume' | 'remove' | 'display' | 'subscribe'
  > &
    Partial<
      Pick<
        CourseDownloadApi,
        'download' | 'pauseDownload' | 'resumeDownload' | 'removeDownload' | 'job' | 'downloadSize'
      >
    >;
  /** C7d3a `buildDownloadPress`. Missing: the row reads as `no-release`. */
  buildPress?: (lang: string, choice: RangeChoice, includeAudio: boolean) => Promise<PressResult>;
  /** The saved target's parts and dropped titles. Missing: none. */
  savedParts?: (
    lang: string,
  ) => Promise<{ parts: DownloadRowInput['parts']; droppedTitles: string[]; coverage?: SavedPartsResult['coverage']; unknown?: boolean }>;
  guard: { refreshEstimate(): Promise<void> };
  quota: {
    estimate(): Promise<{ usage: number; quota: number } | undefined>;
    persisted(): Promise<boolean>;
  };
  usageByLayer(): Promise<Record<LedgerLayer, number>>;
  requestPersist(): Promise<'persisted' | 'granted' | 'denied' | 'unsupported'>;
  discover(lang: string): Promise<unknown>;
  settings: {
    share(): number;
    setShare(v: number): void;
    subscribeShare(cb: () => void): () => void;
    prefetch(): boolean;
    setPrefetch(v: boolean): void;
    subscribePrefetch(cb: () => void): () => void;
    mobileData(): boolean;
    setMobileData(v: boolean): void;
    subscribeMobileData(cb: () => void): () => void;
  };
}

export interface OfflineRowState {
  lang: string;
  component: ComponentKey;
  name: string;
  model: RowModel;
  error: string | null;
  alert: boolean;
}

export interface OfflineStorageState {
  loaded: boolean;
  readout: Readout | null;
  layers: string[];
  sharePercent: number;
  capAria: string;
  prefetch: boolean;
  mobileData: boolean;
  persisted: boolean;
  persistResult: string | null;
  languages: OfflineLanguageState[];
}

export type DownloadAction = 'download' | 'pause' | 'resume' | 'remove';

export interface OfflineDownloadState {
  choice: RangeChoice;
  includeAudio: boolean;
  model: DownloadRowModel;
}

export interface OfflineLanguageState {
  code: string;
  name: string;
  rows: OfflineRowState[];
  /** Always set by the controller; optional so hand-built state literals stay valid. */
  download?: OfflineDownloadState;
}

export interface OfflineStorageController {
  state(): OfflineStorageState;
  subscribe(cb: () => void): () => void;
  start(): () => void;
  act(lang: string, component: ComponentKey, action: RowAction): void;
  setSharePercent(percent: number): void;
  setPrefetch(on: boolean): void;
  setMobileData(on: boolean): void;
  askPersist(): void;
  setDownloadChoice(lang: string, choice: RangeChoice): void;
  setIncludeAudio(lang: string, on: boolean): void;
  downloadAct(lang: string, action: DownloadAction): void;
}

type EstimateArg = Parameters<typeof rowModel>[2];
type RecordArg = Parameters<typeof rowModel>[1];

const EMPTY_USAGE: Record<LedgerLayer, number> = {
  shell: 0,
  document: 0,
  meta: 0,
  content: 0,
  audio: 0,
  reader: 0,
  sentences: 0,
  'sentence-foreground': 0,
  'sentence-warm': 0,
  'sentence-mirror': 0,
};

function rowKey(lang: string, component: ComponentKey): string {
  return `${lang}\u0000${component}`;
}

function sumUsage(usage: Record<LedgerLayer, number>): number {
  return Object.values(usage).reduce((total, value) => total + value, 0);
}

type DownloadPressArg = Extract<PressResult, { ok: true }>['press'];


function knownBytes(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function createOfflineStorageController(
  deps: OfflineStorageDeps,
): OfflineStorageController {
  const listeners = new Set<() => void>();
  const errors = new Map<string, string>();
  const estimateCache = new Map<string, NonNullable<EstimateArg>>();
  // Pending download choice per language: memory only, kept across refreshes.
  const pending = new Map<string, { choice: RangeChoice; includeAudio: boolean }>();
  const downloadErrors = new Map<string, string>();
  const downloadBase = new Map<string, DownloadRowModel>();

  let running = false;
  let dirty = false;
  let stopped = false;
  let started = false;
  let stopCurrent: (() => void) | null = null;
  let alertKey: string | null = null;
  let alertActive = false;
  // False from start until the guard refresh and discovery have settled.
  let ready = true;
  let lastEstimate: { usage: number; quota: number } | undefined;
  let lastLedgerTotal = 0;

  const state: OfflineStorageState = {
    loaded: false,
    readout: null,
    layers: [],
    sharePercent: Math.round(deps.settings.share() * 100),
    capAria: '',
    prefetch: deps.settings.prefetch(),
    mobileData: deps.settings.mobileData(),
    persisted: false,
    persistResult: null,
    languages: [],
  };

  function notify(): void {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // A throwing listener must not stop the others.
      }
    }
  }

  function findRow(lang: string, component: ComponentKey): OfflineRowState | undefined {
    for (const group of state.languages) {
      if (group.code !== lang) {
        continue;
      }
      for (const row of group.rows) {
        if (row.component === component) {
          return row;
        }
      }
    }
    return undefined;
  }

  function setRowError(lang: string, component: ComponentKey, message: string | null): void {
    const row = findRow(lang, component);
    if (row) {
      row.error = message;
    }
  }

  function applyAlerts(
    languages: { code: string; name: string; rows: OfflineRowState[] }[],
  ): void {
    if (alertKey === null) {
      outer: for (const group of languages) {
        for (const row of group.rows) {
          if (row.model.refused) {
            alertKey = rowKey(row.lang, row.component);
            alertActive = true;
            break outer;
          }
        }
      }
    } else if (alertActive) {
      let found = false;
      for (const group of languages) {
        for (const row of group.rows) {
          if (rowKey(row.lang, row.component) === alertKey) {
            found = true;
            if (!row.model.refused) {
              alertActive = false;
            }
          }
        }
      }
      if (!found) {
        alertActive = false;
      }
    }

    if (alertKey !== null && alertActive) {
      for (const group of languages) {
        for (const row of group.rows) {
          row.alert = rowKey(row.lang, row.component) === alertKey && row.model.refused;
        }
      }
    }
  }

  function pendingFor(lang: string): { choice: RangeChoice; includeAudio: boolean } {
    let entry = pending.get(lang);
    if (!entry) {
      // B.1 defaults: This checkpoint, Include audio off.
      entry = { choice: 'this', includeAudio: false };
      pending.set(lang, entry);
    }
    return entry;
  }

  function downloadView(lang: string): OfflineDownloadState {
    const entry = pendingFor(lang);
    // The fallback only satisfies the type: a language group exists in state
    // only after a refresh, and that refresh has stored its model first.
    const base =
      downloadBase.get(lang) ??
      downloadRowModel({
        prepare: 'loading', unknown: false, coverage: null, choice: entry.choice,
        size: null,
        job: undefined,
        parts: [],
        droppedTitles: [],
      });
    const stored = downloadErrors.get(lang);
    return {
      choice: entry.choice,
      includeAudio: entry.includeAudio,
      model: stored === undefined ? base : { ...base, error: stored },
    };
  }

  // Shows a changed choice or error at once, without waiting for a refresh.
  function showDownload(lang: string): void {
    if (stopped) {
      return;
    }
    let changed = false;
    const next = state.languages.map((group) => {
      if (group.code !== lang) {
        return group;
      }
      changed = true;
      return { ...group, download: downloadView(lang) };
    });
    if (changed) {
      state.languages = next;
    }
    notify();
  }

  async function loadDownload(
    lang: string,
    choice: RangeChoice,
    includeAudio: boolean,
  ): Promise<DownloadRowModel> {
    let prepare: DownloadRowInput['prepare'] = 'no-release';
    let press: DownloadPressArg | undefined;
    if (deps.buildPress) {
      try {
        const result = await deps.buildPress(lang, choice, includeAudio);
        if (result.ok) {
          prepare = 'ok';
          press = result.press;
        } else {
          prepare = result.reason;
        }
      } catch {
        prepare = 'missing-data';
      }
    }

    let size: DownloadSize | null = null;
    if (prepare === 'ok' && press !== undefined && deps.course.downloadSize) {
      try {
        size = await deps.course.downloadSize(lang, press);
      } catch {
        size = null;
      }
    }

    let job: DownloadRowInput['job'];
    if (deps.course.job) {
      try {
        job = deps.course.job(lang);
      } catch {
        job = undefined;
      }
    }

    let coverage: SavedPartsResult['coverage'] = null;
    let unknown = false;
    let parts: DownloadRowInput['parts'] = [];
    let droppedTitles: string[] = [];
    if (deps.savedParts) {
      try {
        const saved = await deps.savedParts(lang);
        parts = saved.parts;
        droppedTitles = saved.droppedTitles;
        coverage = saved.coverage ?? null;
        unknown = saved.unknown ?? false;
      } catch {
        parts = [];
        droppedTitles = [];
        unknown = true;
      }
    }

    const model = downloadRowModel({ prepare, size, job, parts, droppedTitles, coverage, unknown, choice });
    // An unknown course size offers no Download (with audio on, a known
    // course size still allows it; the audio line then reads size unknown).
    if (!knownBytes(size?.course)) {
      model.canDownload = false;
    }
    return model;
  }

  async function doRefresh(): Promise<void> {
    if (stopped) {
      return;
    }

    let usage: Record<LedgerLayer, number> = EMPTY_USAGE;
    let ledgerTotal = 0;
    let layers: string[] = [];
    try {
      usage = await deps.usageByLayer();
      ledgerTotal = sumUsage(usage);
      layers = layerLines(usage);
    } catch {
      usage = EMPTY_USAGE;
      ledgerTotal = 0;
      layers = [];
    }

    let quotaEstimate: { usage: number; quota: number } | undefined;
    try {
      quotaEstimate = await deps.quota.estimate();
    } catch {
      quotaEstimate = undefined;
    }

    let persisted = false;
    try {
      persisted = await deps.quota.persisted();
    } catch {
      persisted = false;
    }

    const languages: OfflineLanguageState[] = [];
    const bases = new Map<string, DownloadRowModel>();

    for (const language of deps.languages) {
      const rows: OfflineRowState[] = [];

      for (const component of COMPONENT_ORDER) {
        let display: { record?: RecordArg } | undefined;
        try {
          display = await deps.course.display(language.code, component);
        } catch {
          display = undefined;
        }

        const record = display?.record;
        const needsEstimate =
          !record || record.state === 'superseded' || record.state === 'refused';

        let estimate: EstimateArg;
        if (needsEstimate) {
          const key = rowKey(language.code, component);
          const cached = estimateCache.get(key);
          if (cached) {
            estimate = cached;
          } else {
            try {
              const result = await deps.course.estimate(language.code, component);
              estimate = result;
              if (result && result.bytes !== null) {
                estimateCache.set(key, result);
              }
            } catch {
              estimate = undefined;
            }
          }
        }

        const model = rowModel(component, record, estimate);

        rows.push({
          lang: language.code,
          component,
          name: COMPONENT_LABELS[component],
          model,
          error: null,
          alert: false,
        });
      }

      const { choice, includeAudio } = pendingFor(language.code);
      bases.set(language.code, await loadDownload(language.code, choice, includeAudio));

      languages.push({ code: language.code, name: language.name, rows });
    }

    if (stopped) {
      return;
    }

    applyAlerts(languages);

    // Read last: the learner may have moved the slider or cleared an error
    // while this refresh was waiting.
    for (const group of languages) {
      for (const row of group.rows) {
        row.error = errors.get(rowKey(row.lang, row.component)) ?? null;
      }
    }
    for (const [code, model] of bases) {
      downloadBase.set(code, model);
    }
    for (const group of languages) {
      group.download = downloadView(group.code);
    }
    const share = deps.settings.share();

    lastEstimate = quotaEstimate;
    lastLedgerTotal = ledgerTotal;

    state.loaded = true;
    state.readout = readoutModel({ estimate: quotaEstimate, ledgerTotal, share });
    state.layers = layers;
    state.sharePercent = Math.round(share * 100);
    state.capAria = capAriaText(share, quotaEstimate?.quota);
    state.prefetch = deps.settings.prefetch();
    state.mobileData = deps.settings.mobileData();
    state.persisted = persisted;
    state.languages = languages;

    notify();
  }

  async function refresh(): Promise<void> {
    if (stopped) {
      return;
    }
    if (!ready) {
      return;
    }
    if (running) {
      dirty = true;
      return;
    }

    running = true;
    try {
      do {
        dirty = false;
        await doRefresh();
      } while (dirty && !stopped);
    } finally {
      running = false;
    }
  }

  // The inputs are controlled, and a refresh is slow: without this a key press
  // snaps back until the refresh ends, and a second press acts on the old value.
  function showSettings(): void {
    if (stopped) {
      return;
    }
    const share = deps.settings.share();
    state.sharePercent = Math.round(share * 100);
    state.capAria = capAriaText(share, lastEstimate?.quota);
    if (state.readout) {
      state.readout = readoutModel({
        estimate: lastEstimate,
        ledgerTotal: lastLedgerTotal,
        share,
      });
    }
    state.prefetch = deps.settings.prefetch();
    state.mobileData = deps.settings.mobileData();
    notify();
  }

  function start(): () => void {
    // Stop is final: each mount of the section makes its own controller.
    if (stopped) {
      return () => {};
    }
    if (started && stopCurrent) {
      return stopCurrent;
    }

    started = true;
    ready = false;

    const subscriptions: (() => void)[] = [];
    const onChange = (): void => {
      void refresh();
    };
    const onSettings = (): void => {
      showSettings();
      void refresh();
    };

    subscriptions.push(deps.course.subscribe(onChange));
    subscriptions.push(deps.settings.subscribeShare(onSettings));
    subscriptions.push(deps.settings.subscribePrefetch(onSettings));
    subscriptions.push(deps.settings.subscribeMobileData(onSettings));

    const stop = (): void => {
      started = false;
      stopped = true;
      stopCurrent = null;
      for (const off of subscriptions) {
        try {
          off();
        } catch {
          // Ignore a throwing unsubscribe.
        }
      }
      subscriptions.length = 0;
    };

    stopCurrent = stop;

    void (async () => {
      try {
        await deps.guard.refreshEstimate();
      } catch {
        // Ignored.
      }

      await Promise.allSettled(deps.languages.map((language) => deps.discover(language.code)));

      if (!stopped) {
        ready = true;
        await refresh();
      }
    })();

    return stop;
  }

  function act(lang: string, component: ComponentKey, action: RowAction): void {
    if (stopped) {
      return;
    }
    const key = rowKey(lang, component);
    errors.delete(key);
    setRowError(lang, component, null);
    notify();

    void (async () => {
      try {
        await deps.course[action](lang, component);
        await refresh();
      } catch (error) {
        if (stopped) {
          return;
        }
        const message = actionErrorCopy(error);
        errors.set(key, message);
        setRowError(lang, component, message);
        notify();
        await refresh();
      }
    })();
  }

  function setDownloadChoice(lang: string, choice: RangeChoice): void {
    if (stopped) {
      return;
    }
    pendingFor(lang).choice = choice;
    showDownload(lang);
    void refresh();
  }

  function setIncludeAudio(lang: string, on: boolean): void {
    if (stopped) {
      return;
    }
    pendingFor(lang).includeAudio = on;
    showDownload(lang);
    void refresh();
  }

  function setDownloadError(lang: string, message: string): void {
    downloadErrors.set(lang, message);
    showDownload(lang);
  }

  function downloadAct(lang: string, action: DownloadAction): void {
    if (stopped) {
      return;
    }
    downloadErrors.delete(lang);
    showDownload(lang);

    void (async () => {
      try {
        if (action === 'download') {
          if (deps.buildPress && deps.course.download) {
            // Built at press time, so the range is the position now.
            const { choice, includeAudio } = pendingFor(lang);
            const result = await deps.buildPress(lang, choice, includeAudio);
            if (stopped) {
              return;
            }
            if (!result.ok) {
              if (result.reason === 'missing-data') {
                setDownloadError(lang, PREPARE_ERROR_COPY);
              }
            } else {
              await deps.course.download(lang, result.press);
            }
          }
        } else if (action === 'pause') {
          if (deps.course.pauseDownload) {
            await deps.course.pauseDownload(lang);
          }
        } else if (action === 'resume') {
          if (deps.course.resumeDownload) {
            await deps.course.resumeDownload(lang);
          }
        } else if (deps.course.removeDownload) {
          await deps.course.removeDownload(lang);
        }
      } catch (error) {
        if (stopped) {
          return;
        }
        setDownloadError(lang, actionErrorCopy(error));
      }
      await refresh();
    })();
  }

  function setSharePercent(percent: number): void {
    deps.settings.setShare(percent / 100);
    showSettings();

    void (async () => {
      try {
        await deps.guard.refreshEstimate();
      } catch {
        // Ignored.
      }
      await refresh();
    })();
  }

  function setPrefetch(on: boolean): void {
    deps.settings.setPrefetch(on);
    showSettings();
  }

  function setMobileData(on: boolean): void {
    deps.settings.setMobileData(on);
    showSettings();
  }

  function askPersist(): void {
    void (async () => {
      let result: string;
      try {
        const outcome = await deps.requestPersist();
        result =
          outcome === 'persisted' || outcome === 'granted'
            ? 'Browser will keep data'
            : 'Browser did not agree';
      } catch {
        result = 'Browser did not agree';
      }

      if (stopped) {
        return;
      }

      state.persistResult = result;
      await refresh();
    })();
  }

  return {
    state(): OfflineStorageState {
      // A fresh object each read: React skips a re-render when handed the same one.
      return { ...state };
    },
    subscribe(cb: () => void): () => void {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    start,
    act,
    setSharePercent,
    setPrefetch,
    setMobileData,
    askPersist,
    setDownloadChoice,
    setIncludeAudio,
    downloadAct,
  };
}
