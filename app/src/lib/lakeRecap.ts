import { missedSessionId, parseMissedSessionId, type LessonMember } from "./content";
import { isAllowedSessionReturnTo } from "./sessionNavigation";
import { accountOwnedStorageKey } from "./localNamespace";

export interface LakeRecap {
  readonly v: 1;
  readonly lang: string;
  /** Lakes this session recorded: unseen now, not unseen at the session's start. */
  readonly lakeKeys: readonly string[];
  /** sessionEndHeading(counts), e.g. "Five new words". */
  readonly heading: string;
  readonly words: readonly { readonly target: string; readonly gloss: string }[];
  /** Words before the cap. */
  readonly total: number;
  readonly retry?: { readonly missedId: string; readonly target: string; readonly gloss: string };
  readonly returnHref: string;
  /** sessionEndReturnLabel(returnTarget). */
  readonly returnLabel: string;
  readonly at: number;
}
export const LAKE_RECAP_KEY = "polku-lake-recap";
export const LAKE_RECAP_MAX_WORDS = 40;
export const LAKE_RECAP_TTL_MS = 10 * 60_000;
/** Clock skew allowed between the write and the read (a recap "from the future" beyond this is refused). */
export const LAKE_RECAP_SKEW_MS = 60_000;

export function recapLakeKeys(unseen: readonly { key: string }[], unseenAtStart: ReadonlySet<string>) {
  return unseen.map(r => r.key).filter(key => !unseenAtStart.has(key));
}

export function buildLakeRecap(input: Pick<LakeRecap, "lang" | "lakeKeys" | "heading" | "returnHref" | "returnLabel"> & {
  members: readonly LessonMember[];
  again?: readonly LessonMember[];
  glossOf: (m: LessonMember) => string;
  reported: ReadonlySet<string>;
  now: number;
}): LakeRecap {
  const { lang, lakeKeys, heading, returnHref, returnLabel, now } = input;
  const seen = new Set(input.reported);
  const words = [];
  for (const m of input.members) {
    if (seen.has(m.nid)) continue;
    seen.add(m.nid);
    words.push({ target: m.target, gloss: input.glossOf(m) });
  }
  const ids = (input.again ?? []).map(m => m.nid).filter(id => seen.has(id) && !input.reported.has(id));
  const missedId = missedSessionId(lang, ids);
  const firstId = missedId && parseMissedSessionId(missedId)?.nids[0];
  const first = firstId && input.members.find(m => m.nid === firstId);
  const retry = missedId && first ? { missedId, target: first.target, gloss: input.glossOf(first) } : undefined;
  return { ...(retry && { retry }), v: 1, lang, lakeKeys, heading, returnHref, returnLabel, at: now,
    total: words.length, words: words.slice(0, LAKE_RECAP_MAX_WORDS) };
}

export function parseLakeRecap(raw: string | null): LakeRecap | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw);
    const valid = r?.v === 1 && typeof r.lang === "string" && typeof r.heading === "string" &&
      typeof r.returnLabel === "string" && typeof r.returnHref === "string" &&
      isAllowedSessionReturnTo(r.returnHref) &&
      Array.isArray(r.lakeKeys) && r.lakeKeys.every((k: unknown) => typeof k === "string") &&
      Array.isArray(r.words) && r.words.every((w: { target?: unknown; gloss?: unknown } | null) =>
        typeof w?.target === "string" && typeof w.gloss === "string") &&
      Number.isFinite(r.total) && Number.isFinite(r.at);
    if (!valid) return null;
    const { retry, ...base } = r;
    if (typeof retry?.missedId !== "string" || typeof retry.target !== "string" ||
        typeof retry.gloss !== "string") return base;
    const { missedId, target, gloss } = retry;
    const parsed = parseMissedSessionId(missedId);
    if (!parsed || parsed.lang !== r.lang || missedSessionId(r.lang, parsed.nids) !== missedId) return base;
    return { ...base, retry: { missedId, target, gloss } };
  } catch { return null; }
}

export function recapFor(recap: LakeRecap | null, screen: { revisit: boolean; view: { otherDevice: boolean; lakes: readonly { key: string }[] } }, lang: string, takenAt: number): LakeRecap | null {
  if (!recap || screen.revisit || screen.view.otherDevice || recap.lang !== lang) return null;
  const age = takenAt - recap.at;
  return age >= -LAKE_RECAP_SKEW_MS && age <= LAKE_RECAP_TTL_MS &&
    screen.view.lakes.some(r => recap.lakeKeys.includes(r.key)) ? recap : null;
}

export function writeLakeRecap(recap: LakeRecap): void {
  try {
    window.sessionStorage.setItem(accountOwnedStorageKey(LAKE_RECAP_KEY), JSON.stringify(recap));
  } catch { /* Optional when tab storage is unavailable. */ }
}

export function takeLakeRecap(): LakeRecap | null {
  try {
    const key = accountOwnedStorageKey(LAKE_RECAP_KEY);
    const raw = window.sessionStorage.getItem(key);
    window.sessionStorage.removeItem(key);
    return parseLakeRecap(raw);
  } catch { return null; }
}
