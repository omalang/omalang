/**
 * Apply approved display-card overrides to loaded content. Match each override to the card's
 * language and realization identifier.
 */

import { accountsConfigured, getAccountClient } from "./account";

/** A card: 1-3 lines, each 1-3 entries. */
export type DisplayLines = string[][];

export const MAX_LINES = 3;
export const MAX_ENTRIES = 3;
export const MAX_ENTRY_LENGTH = 60;
const OVERRIDE_LANGS = ["fi", "sv"] as const;
const REFETCH_MS = 5 * 60 * 1000;
const FIRST_LOAD_WAIT_MS = 1000;
const STORAGE_PREFIX = "polku:display-overrides:v1:";
const TABLE = "display_card_overrides";

export interface OverrideRow {
  lang: string;
  realization_id: string;
  lines: DisplayLines;
  base_def: string;
  target: string;
  updated_at?: string;
  retired_at?: string | null;
}

export function overridesSupported(lang: string): boolean {
  return (OVERRIDE_LANGS as readonly string[]).includes(lang);
}

// ---------------------------------------------------------------- lines

/** Joined exactly as the build does (compile_content.py). */
export function joinLines(lines: readonly (readonly string[])[]): string {
  return lines.map((line) => line.join(", ")).join(";\n");
}

/** The inverse of joinLines, for a member's `def` (or its `en`). */
export function splitDef(def: string): DisplayLines {
  return def.split(";\n").map((line) => line.split(", "));
}

const FORBIDDEN = /[,;\n\r]/;

/** Messages are the same rules as the database check
 *  (display_card_lines_valid in the migration). Empty list = valid. */
export function validateLines(lines: unknown): string[] {
  const problems: string[] = [];
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > MAX_LINES) {
    return [`A card has 1 to ${MAX_LINES} lines.`];
  }
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    const label = `Line ${i + 1}`;
    if (!Array.isArray(line) || line.length < 1 || line.length > MAX_ENTRIES) {
      problems.push(`${label} needs 1 to ${MAX_ENTRIES} entries.`);
      return;
    }
    line.forEach((entry, j) => {
      const where = `${label}, entry ${j + 1}`;
      if (typeof entry !== "string") { problems.push(`${where} must be text.`); return; }
      if (entry.trim() === "") { problems.push(`${where} is empty.`); return; }
      if (entry !== entry.trim()) problems.push(`${where} has spaces at the ends.`);
      if (entry.length > MAX_ENTRY_LENGTH) problems.push(`${where} is over ${MAX_ENTRY_LENGTH} characters.`);
      if (FORBIDDEN.test(entry)) problems.push(`${where} has a comma, semicolon or line break.`);
      if (seen.has(entry)) problems.push(`${where} repeats "${entry}".`);
      seen.add(entry);
    });
  });
  return problems;
}

/** What Save sends: entries trimmed, empty entries and empty lines dropped. */
export function cleanLines(raw: readonly (readonly string[])[]): DisplayLines {
  return raw
    .map((line) => line.map((entry) => entry.trim()).filter((entry) => entry !== ""))
    .filter((line) => line.length > 0);
}

export function linesEqual(a: readonly (readonly string[])[], b: readonly (readonly string[])[]): boolean {
  return joinLines(a) === joinLines(b);
}

// ---------------------------------------------------------------- transport

export interface OverrideTransport {
  list(lang: string): Promise<OverrideRow[]>;
  upsert(row: Pick<OverrideRow, "lang" | "realization_id" | "lines" | "base_def" | "target">): Promise<void>;
  remove(lang: string, realizationId: string): Promise<void>;
}

const SELECT = "lang,realization_id,lines,base_def,target,updated_at,retired_at";

/** Local development without accounts has no Supabase: the same PostgREST
 *  paths on the app's own origin (a check stubs them; otherwise they 404 and
 *  the loader stays silent). */
const devTransport: OverrideTransport = {
  async list(lang) {
    const res = await fetch(`/rest/v1/${TABLE}?select=${SELECT}&lang=eq.${lang}&retired_at=is.null`);
    if (!res.ok) throw new Error(`overrides ${res.status}`);
    return (await res.json()) as OverrideRow[];
  },
  async upsert(row) {
    const res = await fetch(`/rest/v1/${TABLE}?on_conflict=lang,realization_id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(row),
    });
    if (!res.ok) throw new Error(`Could not save (${res.status}).`);
  },
  async remove(lang, id) {
    const res = await fetch(
      `/rest/v1/${TABLE}?lang=eq.${lang}&realization_id=eq.${encodeURIComponent(id)}`,
      { method: "DELETE", headers: { Prefer: "return=representation" } },
    );
    if (!res.ok) throw new Error(`Could not reset (${res.status}).`);
  },
};

const supabaseTransport: OverrideTransport = {
  async list(lang) {
    const client = await getAccountClient();
    const { data, error } = await client.from(TABLE).select(SELECT).eq("lang", lang).is("retired_at", null);
    if (error) throw new Error(error.message);
    return (data ?? []) as OverrideRow[];
  },
  async upsert(row) {
    const client = await getAccountClient();
    const { error } = await client.from(TABLE).upsert(row, { onConflict: "lang,realization_id" });
    if (error) throw new Error(friendly(error.message));
  },
  async remove(lang, id) {
    const client = await getAccountClient();
    const { data, error } = await client.from(TABLE).delete().eq("lang", lang).eq("realization_id", id).select("realization_id");
    if (error) throw new Error(friendly(error.message));
    // RLS hides a row from a non-admin: zero rows deleted is a refusal.
    if (!data || data.length === 0) throw new Error("Not allowed, or nothing to reset.");
  },
};

function friendly(message: string): string {
  return /row-level security|permission denied/i.test(message)
    ? "Only the admin can edit displays."
    : message;
}

let transportOverride: OverrideTransport | null = null;

/** Test hook. */
export function setOverrideTransport(transport: OverrideTransport | null): void {
  transportOverride = transport;
}

function transport(): OverrideTransport | null {
  if (transportOverride) return transportOverride;
  if (accountsConfigured()) return supabaseTransport;
  return process.env.NODE_ENV === "development" ? devTransport : null;
}

// ---------------------------------------------------------------- state

interface Chunkish {
  lessons?: Record<string, MemberLike[]>;
  class_peers?: Record<string, MemberLike[]>;
}
interface MemberLike {
  nid: string;
  en?: string;
  target?: string;
  npos?: string | null;
  def?: string;
}

const live = new Map<string, Map<string, OverrideRow>>(); // lang -> nid -> row
const shipped = new Map<string, Map<string, { base: string; target: string; en: string; npos: string | null }>>();
const baseOf = new WeakMap<object, string | undefined>();
const chunks = new Map<string, Set<WeakRef<Chunkish>>>();
const hydrated = new Set<string>();
const lastFetch = new Map<string, number>();
const completedFetch = new Set<string>();
const inflight = new Map<string, Promise<void>>();

let revision = 0;
const listeners = new Set<() => void>();
function bump(): void {
  revision += 1;
  for (const l of listeners) l();
}
export function subscribeDisplayOverrides(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function displayOverridesRevision(): number {
  return revision;
}

function rowsOf(lang: string): Map<string, OverrideRow> {
  let m = live.get(lang);
  if (!m) { m = new Map(); live.set(lang, m); }
  return m;
}

function validRow(row: unknown): row is OverrideRow {
  if (!row || typeof row !== "object") return false;
  const r = row as OverrideRow;
  return typeof r.realization_id === "string" && typeof r.base_def === "string" &&
    validateLines(r.lines).length === 0 && !r.retired_at;
}

function storage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function hydrate(lang: string): boolean {
  if (hydrated.has(lang)) return rowsOf(lang).size > 0;
  hydrated.add(lang);
  try {
    const raw = storage()?.getItem(STORAGE_PREFIX + lang);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { rows?: unknown };
    if (!Array.isArray(parsed.rows)) return false;
    const map = rowsOf(lang);
    for (const row of parsed.rows) if (validRow(row)) map.set(row.realization_id, { ...row, lang });
    return map.size > 0;
  } catch { return false; }
}

function persist(lang: string): void {
  try {
    storage()?.setItem(STORAGE_PREFIX + lang, JSON.stringify({ at: Date.now(), rows: [...rowsOf(lang).values()] }));
  } catch { /* storage unavailable: memory only */ }
}

// ---------------------------------------------------------------- applying

function applyToMember(lang: string, member: MemberLike): boolean {
  if (!baseOf.has(member)) baseOf.set(member, member.def);
  const base = baseOf.get(member);
  let map = shipped.get(lang);
  if (!map) { map = new Map(); shipped.set(lang, map); }
  if (!map.has(member.nid)) {
    map.set(member.nid, { base: base ?? "", target: member.target ?? "", en: member.en ?? "", npos: member.npos ?? null });
  }
  const row = live.get(lang)?.get(member.nid);
  const next = row ? joinLines(row.lines) : base;
  if (member.def === next) return false;
  if (next === undefined) delete member.def; else member.def = next;
  return true;
}

function applyToChunk(lang: string, chunk: Chunkish): boolean {
  let changed = false;
  for (const group of [chunk.lessons, chunk.class_peers]) {
    if (!group) continue;
    for (const members of Object.values(group)) {
      if (!Array.isArray(members)) continue;
      for (const m of members) if (m && typeof m.nid === "string" && applyToMember(lang, m)) changed = true;
    }
  }
  return changed;
}

/** The choke point: called on every chunk loaded from the network. Edits the
 *  chunk's members in place and remembers the chunk so a later override (a
 *  refetch or an admin save) reaches it. */
export function applyDisplayOverrides<T extends object>(lang: string, chunk: T): T {
  if (!overridesSupported(lang) || !chunk || typeof chunk !== "object") return chunk;
  hydrate(lang);
  let set = chunks.get(lang);
  if (!set) { set = new Set(); chunks.set(lang, set); }
  set.add(new WeakRef(chunk as Chunkish));
  applyToChunk(lang, chunk as Chunkish);
  return chunk;
}

const memberWrappers = new WeakMap<object, Chunkish>();

/** For members built by a path other than the chunk loader (the curated
 *  Essentials cards are copies): the rule is the same, a live override for
 *  (lang, nid) sets def whatever built the member. Kept live while the array is. */
export function applyDisplayOverridesToMembers<T extends MemberLike>(lang: string, members: T[]): T[] {
  if (!overridesSupported(lang)) return members;
  let wrapper = memberWrappers.get(members);
  if (!wrapper) {
    wrapper = { lessons: { members } };
    memberWrappers.set(members, wrapper);
  }
  applyDisplayOverrides(lang, wrapper);
  return members;
}

function reapplyAll(lang: string): void {
  const set = chunks.get(lang);
  let changed = false;
  if (set) {
    for (const ref of [...set]) {
      const chunk = ref.deref();
      if (!chunk) { set.delete(ref); continue; }
      if (applyToChunk(lang, chunk)) changed = true;
    }
  }
  if (changed) bump();
}

// ---------------------------------------------------------------- loading

async function fetchLive(lang: string): Promise<void> {
  const t = transport();
  if (!t) return;
  lastFetch.set(lang, Date.now()); // a failure waits out the interval too
  try {
    const rows = await t.list(lang);
    const next = new Map<string, OverrideRow>();
    for (const row of rows) if (validRow(row)) next.set(row.realization_id, { ...row, lang });
    live.set(lang, next);
    persist(lang);
    reapplyAll(lang);
    bump();
  } catch {
    /* silent: the course file shows as shipped (or the last known set) */
  }
}

/** Fetch now (at most one in flight). */
export function refreshDisplayOverrides(lang: string): Promise<void> {
  if (!overridesSupported(lang) || globalThis.navigator?.onLine === false) return Promise.resolve();
  const running = inflight.get(lang);
  if (running) return running;
  const p = fetchLive(lang).finally(() => {
    completedFetch.add(lang);
    inflight.delete(lang);
  });
  inflight.set(lang, p);
  return p;
}

/** Called before members of `lang` are loaded from chunks. Hydrates the last
 *  known set from storage; an empty stored set is stale. Until the first fetch
 *  per language completes on this page, waits up to 1 second even with stored
 *  rows. On timeout the stored set remains available and a late fetch reapplies.
 *  After completion (success or failure), calls never wait and refetch in the
 *  background at most every 5 minutes. Never rejects. */
export function displayOverridesReady(lang: string): Promise<void> {
  if (!overridesSupported(lang)) return Promise.resolve();
  hydrate(lang);
  const needsFirstFetch = !completedFetch.has(lang);
  if (needsFirstFetch || Date.now() - (lastFetch.get(lang) ?? 0) > REFETCH_MS) void refreshDisplayOverrides(lang);
  const running = inflight.get(lang);
  if (!needsFirstFetch || !running) return Promise.resolve();
  return Promise.race([
    running.catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, FIRST_LOAD_WAIT_MS)),
  ]);
}

// ---------------------------------------------------------------- reading

/** The def the course ships for a member, ignoring any override on it. Session
 *  checkpoints fingerprint this, so an override landing (or an admin saving)
 *  never makes an unfinished lesson "unable to resume". A copy of a member
 *  (spread) is recognised by its nid and an applied override's join. */
export function courseDef(member: { nid: string; def?: string }): string | undefined {
  if (baseOf.has(member)) return baseOf.get(member);
  for (const [lang, rows] of live) {
    const row = rows.get(member.nid);
    if (row && member.def === joinLines(row.lines)) {
      const base = shipped.get(lang)?.get(member.nid)?.base;
      return base ? base : undefined;
    }
  }
  return member.def;
}

export function getOverride(lang: string, nid: string): OverrideRow | undefined {
  hydrate(lang);
  return live.get(lang)?.get(nid);
}

export interface ShippedCard {
  /** The course `def` (or `en` when the word has none), before any edit. */
  base: string;
  target: string;
  npos: string | null;
}

/** What the course file ships for a word, from what has been loaded. */
export function shippedCard(lang: string, nid: string, fallback: { def?: string; en?: string; target?: string }): ShippedCard {
  const known = shipped.get(lang)?.get(nid);
  if (known) return { base: known.base || known.en, target: known.target || fallback.target || "", npos: known.npos };
  const row = getOverride(lang, nid);
  return {
    base: row?.base_def || fallback.def || fallback.en || "",
    target: row?.target || fallback.target || "",
    npos: null,
  };
}

// ---------------------------------------------------------------- writing

export async function saveDisplayOverride(input: {
  lang: string;
  realizationId: string;
  lines: DisplayLines;
  baseDef: string;
  target: string;
}): Promise<void> {
  const lines = cleanLines(input.lines);
  const problems = validateLines(lines);
  if (problems.length) throw new Error(problems[0]);
  const t = transport();
  if (!t) throw new Error("Saving is not available here.");
  const row = { lang: input.lang, realization_id: input.realizationId, lines, base_def: input.baseDef, target: input.target };
  await t.upsert(row);
  rowsOf(input.lang).set(input.realizationId, { ...row, updated_at: new Date().toISOString(), retired_at: null });
  persist(input.lang);
  reapplyAll(input.lang);
  bump();
  void refreshDisplayOverrides(input.lang);
}

export async function resetDisplayOverride(lang: string, realizationId: string): Promise<void> {
  const t = transport();
  if (!t) throw new Error("Saving is not available here.");
  await t.remove(lang, realizationId);
  rowsOf(lang).delete(realizationId);
  persist(lang);
  reapplyAll(lang);
  bump();
  void refreshDisplayOverrides(lang);
}

/** Test hook: forget everything held in memory. */
export function resetDisplayOverridesForTests(): void {
  live.clear(); shipped.clear(); chunks.clear(); hydrated.clear();
  lastFetch.clear(); completedFetch.clear(); inflight.clear();
  transportOverride = null; revision = 0;
}
