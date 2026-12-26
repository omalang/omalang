import { parseGrammarReferenceCatalog, type GrammarReferenceCatalog } from "./grammarReferenceData";
import { referenceIdentity, sameGrammarIdentity } from "./grammarReferenceLinks";
import { grammarDigest, pageGrammarGrant, type GrammarGrant, type GrammarIdentity } from "./offline/grammarIdentity";

export type ReferenceResult =
  | { state: "ready"; catalog: GrammarReferenceCatalog }
  | { state: "unavailable" | "offline" | "error" };

const unavailable = { state: "unavailable" } as const;
const memo = new Map<string, {
  identity: GrammarIdentity;
  grant?: GrammarGrant;
  promise: Promise<ReferenceResult>;
}>();

function responseFailure(response: Response, path: string): ReferenceResult | null {
  if (response.redirected) return unavailable;
  const { status } = response;
  if (status === 504 && response.headers.get("x-polku-offline") === "miss") return { state: "offline" };
  if (status === 408 || status === 429 || status >= 500) return { state: "error" };
  if (status !== 200 || !response.url) return unavailable;
  try {
    const actual = new URL(response.url);
    return actual.origin === location.origin && actual.pathname === path ? null : unavailable;
  } catch {
    return unavailable;
  }
}

async function fetchProjection(code: string, identity: GrammarIdentity): Promise<ReferenceResult> {
  const options = { cache: "no-cache", redirect: "error" } as const;
  let buffers: ArrayBuffer[];
  try {
    const [receipt, catalog] = await Promise.all([
      fetch(identity.receiptPath, options),
      fetch(identity.catalogPath, options),
    ]);
    const failure = responseFailure(receipt, identity.receiptPath) ?? responseFailure(catalog, identity.catalogPath);
    if (failure) return failure;
    buffers = await Promise.all([receipt.arrayBuffer(), catalog.arrayBuffer()]);
  } catch {
    return { state: typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "error" };
  }
  try {
    const [receiptHash, catalogHash] = await Promise.all(buffers.map(grammarDigest));
    if (receiptHash !== identity.receiptSha256 || catalogHash !== identity.catalogSha256) return unavailable;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const [receipt, raw] = buffers.map((bytes) => JSON.parse(decoder.decode(bytes)));
    const catalog = parseGrammarReferenceCatalog(code, identity, receipt, raw);
    return catalog ? { state: "ready", catalog } : unavailable;
  } catch {
    return unavailable;
  }
}

export async function loadGrammarReference(code: string): Promise<ReferenceResult> {
  const admitted = referenceIdentity(code);
  if (!admitted) return unavailable;
  const previous = memo.get(code);
  let grant: GrammarGrant | undefined;
  if (code !== "fi") {
    grant = await pageGrammarGrant(code, true).catch(() => undefined);
    if (!grant?.current() || !sameGrammarIdentity(admitted, grant.identity)) {
      if (memo.get(code) === previous) memo.delete(code);
      return unavailable;
    }
  }

  const identity = grant?.identity ?? admitted;
  let entry = memo.get(code);
  if (!entry || entry.grant?.controller !== grant?.controller || !sameGrammarIdentity(identity, entry.identity)) {
    entry = { identity, grant, promise: fetchProjection(code, identity) };
    memo.set(code, entry);
  }
  const result = await entry.promise;
  const current = (!grant || grant.current()) && sameGrammarIdentity(identity, referenceIdentity(code) ?? undefined);
  if ((!current || result.state !== "ready") && memo.get(code) === entry) memo.delete(code);
  return current ? result : unavailable;
}
