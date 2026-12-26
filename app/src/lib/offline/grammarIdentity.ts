export interface GrammarIdentity {
  pointerSha256: string;
  releaseId: string;
  catalogPath: string;
  receiptPath: string;
  catalogSha256: string;
  receiptSha256: string;
}

export type GrammarIdentityTable = Readonly<Partial<Record<string, GrammarIdentity>>>;

export const GRAMMAR_POINTER = 'grammar/catalog.pointer.json';
export const GRAMMAR_IDENTITY_MESSAGE = 'polku-grammar-identity';
export const GRAMMAR_IDENTITY_VERSION = 1;

export function needsBuildQualifiedSnapshot(lang: string, path: string): boolean {
  return lang !== 'fi' && path === GRAMMAR_POINTER;
}

export function isGrammarDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function isGrammarBuildId(value: unknown): value is string {
  return typeof value === 'string' && value !== 'dev' && /^[A-Za-z0-9._-]{1,64}$/.test(value);
}

export async function grammarDigest(bytes: BufferSource): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function matchesGrammarText(body: string, expected: string): Promise<boolean> {
  return await grammarDigest(new TextEncoder().encode(body)) === expected;
}

export async function matchesGrammarResponse(response: Response, expected: string, url?: URL): Promise<boolean> {
  if (response.status !== 200 || response.redirected) return false;
  if (url && response.url) {
    const actual = new URL(response.url);
    if (actual.origin !== url.origin || actual.pathname !== url.pathname) return false;
  }
  try {
    return await grammarDigest(await response.clone().arrayBuffer()) === expected;
  } catch {
    return false;
  }
}

/** Recognize aliases too, so they cannot fall through to a generic cache route. */
export function grammarRequest(path: string): { lang: string; canonical: boolean; pointer: boolean } | undefined {
  const decoded = path.replace(/%(?:25)*([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const normalized = new URL('https://grammar.invalid' + decoded.replace(/[/\\]+/g, '/')).pathname;
  const match = /^\/content\/([^/]+)\/grammar\/(catalog\.pointer\.json$|releases(?:\/|$))/i.exec(normalized);
  if (!match || match[1].toLowerCase() === 'fi') return undefined;
  return { lang: match[1], canonical: path === normalized && !path.includes('%'), pointer: match[2].toLowerCase() === 'catalog.pointer.json' };
}

export function grammarArtifactDigest(identity: GrammarIdentity | undefined, path: string): string | undefined {
  if (!identity) return undefined;
  if (path === identity.catalogPath) return identity.catalogSha256;
  if (path === identity.receiptPath) return identity.receiptSha256;
  return undefined;
}

export function grammarCacheKey(url: URL, digest: string): string {
  return `${url.origin}${url.pathname}?__polku_grammar_sha256=${digest}`;
}

export async function matchGrammarAsset(
  match: (key: string) => Promise<Response | undefined>, url: URL, digest: string,
): Promise<{ key: string; response: Response } | undefined> {
  for (const key of [grammarCacheKey(url, digest), url.origin + url.pathname]) {
    const response = await match(key);
    if (response && await matchesGrammarResponse(response, digest, url)) return { key, response };
  }
  return undefined;
}

type Peer = Pick<ServiceWorker, 'postMessage'>;
type Reply = { version: 1; buildId: string; pointerSha256?: string };
const replies = new WeakMap<Peer, Map<string | undefined, Reply>>();

export async function grammarPeer(peer: Peer, lang?: string): Promise<Reply | undefined> {
  const cached = replies.get(peer)?.get(lang);
  if (cached) return cached;
  const reply = await new Promise<Reply | undefined>((resolve) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => finish(), 700);
    function finish(value?: Reply) {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(value);
    }
    channel.port1.onmessage = ({ data }) => {
      if (data?.version === GRAMMAR_IDENTITY_VERSION && isGrammarBuildId(data.buildId) &&
          (data.pointerSha256 === undefined || isGrammarDigest(data.pointerSha256))) finish(data);
      else finish();
    };
    try { peer.postMessage({ type: GRAMMAR_IDENTITY_MESSAGE, lang }, [channel.port2]); }
    catch { channel.port2.close(); finish(); }
  });
  if (reply) {
    const byLanguage = replies.get(peer) ?? new Map<string | undefined, Reply>();
    byLanguage.set(lang, reply);
    replies.set(peer, byLanguage);
  }
  return reply;
}

export interface GrammarGrant {
  buildId: string;
  identity: GrammarIdentity;
  controller: Peer | null;
  current(): boolean;
}

function controllerForPage(): Peer | null {
  return typeof navigator === 'undefined' ? null : navigator.serviceWorker?.controller ?? null;
}

export function compiledGrammarIdentity(lang: string): GrammarIdentity | undefined {
  try {
    const table: GrammarIdentityTable = JSON.parse(process.env.NEXT_PUBLIC_POLKU_GRAMMAR_IDENTITIES ?? '{}');
    return Object.hasOwn(table, lang) ? table[lang] : undefined;
  } catch {
    return undefined;
  }
}

export async function pageGrammarGrant(lang: string, allowUncontrolled = false): Promise<GrammarGrant | undefined> {
  const buildId = process.env.NEXT_PUBLIC_POLKU_BUILD_ID;
  const identity = compiledGrammarIdentity(lang);
  if (!isGrammarBuildId(buildId) || !identity || !isGrammarDigest(identity.pointerSha256)) return undefined;
  const controller = controllerForPage();
  const current = () => controllerForPage() === controller;
  if (controller) {
    const reply = await grammarPeer(controller, lang);
    if (!current() || reply?.buildId !== buildId || reply.pointerSha256 !== identity.pointerSha256) return undefined;
  } else if (!allowUncontrolled || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return undefined;
  }
  return { buildId, identity, controller, current };
}

export function isGrammarReferencePath(pathname: string): boolean {
  return /^\/grammar(?:\/concepts\/[^/]+)?\/?$/.test(pathname);
}

export function isPublicGrammarReferenceLocation(pathname: string, search: { has(name: string): boolean }): boolean {
  return isGrammarReferencePath(pathname) && search.has("reference");
}
