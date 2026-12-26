import { matchesGrammarResponse, needsBuildQualifiedSnapshot, type GrammarIdentityTable } from '../lib/offline/grammarIdentity';

export interface PointerDeps {
  grammar?: GrammarIdentityTable;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  recordDiscovered: (lang: string, body: string) => Promise<string>;
  recordPointer: (lang: string, path: string, body: string) => Promise<'written' | 'skipped'>;
  serving: (lang: string) => Promise<string | undefined>;
  snapshot: (lang: string, path: string) => Promise<{ body: string; release: string } | undefined>;
}

export interface PointerContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

const POINTER_FILE = /^(?:manifest\.json|grammar\/catalog\.pointer\.json|pathways\.v[0-9]+\.json)$/;

export function matchPointer(
  pathname: string,
): { lang: string; path: string } | undefined {
  const match = /^\/content\/([^/]+)\/(.+)$/.exec(pathname);
  if (!match) return undefined;

  const lang = match[1];
  const path = match[2];
  if (!POINTER_FILE.test(path)) return undefined;

  return { lang, path };
}

export async function handlePointer(
  deps: PointerDeps,
  request: Request,
  ctx: PointerContext,
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return deps.fetch(request);
  }

  const pointer = matchPointer(url.pathname);
  if (!pointer) return deps.fetch(request);

  const requiresIdentity = deps.grammar !== undefined && needsBuildQualifiedSnapshot(pointer.lang, pointer.path);
  const identity = requiresIdentity ? deps.grammar?.[pointer.lang] : undefined;
  let response: Response | undefined;
  try {
    if (!requiresIdentity) response = await deps.fetch(request);
    else if (identity) {
      const candidate = await deps.fetch(request, { cache: 'no-cache', redirect: 'error' });
      if (await matchesGrammarResponse(candidate, identity.pointerSha256, url)) response = candidate;
    }
  } catch {
    // Network failures and mismatching grammar responses use the snapshot path.
  }
  if (!response) {
    let row: { body: string; release: string } | undefined;
    try {
      row = await deps.snapshot(pointer.lang, pointer.path);
    } catch {
      row = undefined;
    }

    if (row !== undefined) {
      return new Response(row.body, {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-polku-snapshot': row.release,
        },
      });
    }

    return new Response(null, {
      status: 504,
      headers: { 'x-polku-offline': 'miss' },
    });
  }

  if (response.status === 200) {
    try {
      const recording = (async () => {
        try {
          const copy = response.clone();
          const body = requiresIdentity
            ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await copy.arrayBuffer())
            : await copy.text();
          if (pointer.path === 'manifest.json') {
            await deps.recordDiscovered(pointer.lang, body);
          } else {
            await deps.recordPointer(pointer.lang, pointer.path, body);
          }
        } catch {
          // A failed read or record must not change the response.
        }
      })();

      ctx.waitUntil(recording);
    } catch {
      // A failed waitUntil schedule must not change the response.
    }
  }

  return response;
}
