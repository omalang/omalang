// S9: port interfaces for the offline app.
// Offline logic (cap guard, prefetch, downloads, service worker) depends only
// on these, so a native (Capacitor) build can swap the implementations.

/** Storage quota and persistence (web: navigator.storage). */
export interface QuotaPort {
  estimate(): Promise<{ usage: number; quota: number } | undefined>;
  persist(): Promise<boolean>;
  persisted(): Promise<boolean>;
}

/** Connectivity and connection cost (web: navigator.onLine and navigator.connection). */
export interface NetworkPort {
  online(): boolean;
  saveData(): boolean;
  effectiveType(): string | undefined;
  metered(): boolean | undefined;
  subscribe(cb: (online: boolean) => void): () => void;
}

/** Idle-time scheduling with numeric handles (web: requestIdleCallback or a timer fallback). */
export interface IdlePort {
  request(cb: () => void, opts?: { timeoutMs?: number }): number;
  cancel(h: number): void;
}

/** Battery level and charging state (web: navigator.getBattery). */
export interface BatteryPort {
  level(): Promise<number | undefined>;
  charging(): Promise<boolean | undefined>;
}

/** URL-keyed named response caches (web: CacheStorage). */
export interface CachePort {
  put(cache: string, url: string, res: Response): Promise<void>;
  match(url: string, cache?: string): Promise<Response | undefined>;
  deleteEntry(cache: string, url: string): Promise<boolean>;
  delete(cache: string): Promise<boolean>;
  keys(prefix: string): Promise<string[]>; // cache names
  entries(cache: string): Promise<string[]>; // urls
}

/** State of the installed app shell root reported by the updater. */
export interface RootStatus {
  buildId: string;
  markerOk: boolean;
  precacheComplete: boolean;
  healthOk: boolean;
  legacyCleanupDone: boolean;
  prepared: boolean;
}

/** Shell install and update control (web: the service worker, implemented by S12/S20). */
export interface UpdaterPort {
  registerShell(scriptUrl: string, scope: string): Promise<void>;
  status(): Promise<RootStatus | undefined>;
  hello(): Promise<{ ok: boolean; repairedShell: number; missingRefs: unknown[]; refused: unknown[] }>;
  prime(url: string, resources: string[]): Promise<{ ok: boolean; reason?: string }>;
  onUpdateReady(cb: () => void): () => void;
  applyUpdate(): void;
  /** Resolves after updater-owned writes are quiescent. */
  disable(): Promise<void>;
  /** Removes the web registration; a harmless no-op natively. */
  unregister(): Promise<void>;
}

/** Per-language sentence mirror control and accounting (implemented by S27). */
export interface SentenceMirrorPort {
  start(lang: string): Promise<void>;
  pause(lang: string, reason: 'user' | 'cap' | 'network' | 'system'): void;
  quiesce?(): Promise<void>;
  resume(lang: string): Promise<void>;
  warmCards(lang: string, cardIds: string[]): Promise<{ stored: number; bytes: number }>;
  prune(lang: string, o: { keepRoots: string[]; dropActive: boolean }): Promise<{ freedBytes: number; objects: number }>;
  roots(lang: string): Promise<{ active?: string; complete: string[] }>;
  onAccounting(cb: (e: { lang: string; root: string; deltaBytes: number; deltaObjects: number; complete: boolean }) => void): () => void;
}
