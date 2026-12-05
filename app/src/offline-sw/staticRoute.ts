import {
  generationBuildIds,
  generationCacheName,
  type CacheStorageLike,
  type ShellEntry,
} from './shellCache';

export interface StaticRouteDeps {
  caches: CacheStorageLike;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  buildId: string;
  extraFallback?: (url: string) => Response | undefined | Promise<Response | undefined>;
  postToClient: (clientId: string, message: unknown) => void | Promise<void>;
}

/**
 * Pathnames of precached shell entries that are not documents: the manifest,
 *  its icons, the /cloze sentence worker and the static assets.
 */
export function shellFilePaths(entries: readonly ShellEntry[]): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== 'document') paths.add(entry.url);
  }
  return paths;
}

async function matchGeneration(
  caches: CacheStorageLike,
  buildId: string,
  url: string,
): Promise<Response | undefined> {
  const cache = await caches.open(generationCacheName(buildId));
  return cache.match(url);
}

async function postMissing(
  deps: StaticRouteDeps,
  clientId: string,
  url: string,
): Promise<void> {
  if (!clientId) return;

  try {
    await deps.postToClient(clientId, { type: 'polku-asset-missing', url });
  } catch {
    // Notifications must not change the response.
  }
}

export async function handleStatic(
  deps: StaticRouteDeps,
  request: Request,
  clientId: string,
): Promise<Response> {
  const url = request.url;

  try {
    const active = await matchGeneration(deps.caches, deps.buildId, url);
    if (active) return active;

    const names = await deps.caches.keys();
    const otherIds = generationBuildIds(names).filter((id) => id !== deps.buildId);

    for (const id of otherIds) {
      const cached = await matchGeneration(deps.caches, id, url);
      if (cached) return cached;
    }
  } catch {
    // Cache failures fall through to the fallback and network.
  }

  if (deps.extraFallback) {
    const fallback = await deps.extraFallback(url);
    if (fallback) return fallback;
  }

  let response: Response;
  try {
    response = await deps.fetch(request);
  } catch {
    await postMissing(deps, clientId, url);
    return Response.error();
  }

  if (response.ok && !response.redirected) {
    try {
      const cache = await deps.caches.open(generationCacheName(deps.buildId));
      await cache.put(url, response.clone());
    } catch {
      // A failed put still returns the network response.
    }
    return response;
  }

  if (response.status === 404) {
    await postMissing(deps, clientId, url);
  }

  return response;
}
