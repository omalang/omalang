import { companion } from './alphaGuided';
import { createCapGuard } from './capGuard';
import {
  createReleaseDownloads,
  DOWNLOAD_NAVIGATION_CACHE,
} from './releaseDownloads';
import { createCourseDownload, type CourseDownloadApi } from './courseDownload';
import { createStagingRunner } from './releaseStaging';
import { createDocumentStoreDeps } from '../../offline-sw/documentStore';
import { storeDocument as storeDocumentReal } from '../../offline-sw/navigationRoute';
import { DOWNLOAD_FETCH_HEADER } from '../../offline-sw/contentRoute';
import { debugFlags } from './offlineBoot';
import {
  getStoredOfflineAllowMobileData,
  subscribeOfflineAllowMobileData,
} from '../settings';
import {
  createWebCachePort,
  createWebIdlePort,
  createWebNetworkPort,
} from './webAdapters';
import type { NetworkPort } from './ports';

interface WebReleaseDownloads {
  engine: ReturnType<typeof createReleaseDownloads>;
  course: CourseDownloadApi;
  guard: ReturnType<typeof createCapGuard>;
}

let webDownloads: WebReleaseDownloads | undefined;
let webNetwork: NetworkPort | undefined;
let stagingStop: (() => void) | undefined;

function fetchWithDownloadHeader(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set(DOWNLOAD_FETCH_HEADER, '1');
  return globalThis.fetch(input, { ...init, headers });
}

function getWebNetwork(): NetworkPort {
  if (!webNetwork) webNetwork = createWebNetworkPort();
  return webNetwork;
}

export function webReleaseDownloads(): WebReleaseDownloads {
  if (!webDownloads) {
    const network = getWebNetwork();
    const guard = createCapGuard();
    const engine = createReleaseDownloads({
      origin: window.location.origin,
      fetch: (url, init) => fetchWithDownloadHeader(url, init),
      cache: createWebCachePort(),
      network,
      guard,
      now: Date.now,
      allowMobileData: getStoredOfflineAllowMobileData,
      subscribeAllowMobileData: (cb) =>
        subscribeOfflineAllowMobileData(() => cb()),
      storeDocument: async (cacheName, url, res, opts) => {
        if (cacheName !== DOWNLOAD_NAVIGATION_CACHE) return false;
        return storeDocumentReal(
          createDocumentStoreDeps({
            caches: globalThis.caches,
            guard: opts.guard,
          }),
          url,
          res,
          { refs: opts.refs, lang: opts.lang },
        );
      },
    });

    const course = createCourseDownload({ engine, guard, companion: companion({
      guard, allowed: () => network.online() && (network.metered() !== true || getStoredOfflineAllowMobileData()),
    }) });
    webDownloads = { engine, course, guard };
  }
  return webDownloads;
}

export function startWebStaging(
  storage: Pick<Storage, 'getItem'>,
): () => void {
  if (stagingStop) return stagingStop;

  const { engine, guard } = webReleaseDownloads();
  const network = getWebNetwork();
  const runner = createStagingRunner({
    engine,
    companion: companion({ guard, allowed: () => network.online() &&
      (network.metered() !== true || getStoredOfflineAllowMobileData()) }),
    idle: createWebIdlePort(),
    fetcher: (lang) => (path) =>
      fetchWithDownloadHeader(`/content/${lang}/${path}`),
    nostage: () => debugFlags(storage).flags.has('nostage'),
    networkAllowed: () => {
      if (!network.online()) return false;
      if (network.metered() !== true) return true;
      return getStoredOfflineAllowMobileData();
    },
  });

  const unsubscribeNetwork = network.subscribe((online) => {
    if (online) runner.wake();
  });
  const unsubscribeAllowMobileData = subscribeOfflineAllowMobileData(() => {
    runner.wake();
  });

  runner.start();

  const stop = (): void => {
    runner.stop();
    unsubscribeNetwork();
    unsubscribeAllowMobileData();
    if (stagingStop === stop) stagingStop = undefined;
  };
  stagingStop = stop;
  return stop;
}

export function resetWebReleaseDownloadsForTests(): void {
  if (stagingStop) stagingStop();
  stagingStop = undefined;
  webDownloads = undefined;
  webNetwork = undefined;
}
