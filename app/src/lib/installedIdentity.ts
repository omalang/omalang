import * as hosted from "./installedConnection";
import type { State } from "./installedConnectionTypes";
import { parseOwnId } from "./localNamespace";
import { personalPort } from "./ownConnection";

type Kind = "hosted" | "own";
export type LocalOwner<K extends Kind = Kind> = Readonly<{
  kind: K;
  account: string;
  device: string;
  generation: string;
}>;
export type LocalSnapshot<K extends Kind = Kind> = Readonly<{
  kind: K;
  generation: string;
  phase: State["phase"];
  owner: LocalOwner<K> | null;
  hint: string | null;
}>;

// One stable port for the selected document. A cold or lost proof has no
// snapshot. A lost lifetime lock must invalidate the generation immediately.
export interface PersonalPort {
  snapshot(): LocalSnapshot<"own"> | null;
  subscribe(fn: () => void): () => void;
  status(): Promise<LocalSnapshot<"own">>;
  exclusive(generation: string): Promise<boolean>;
  signOut(generation: string): Promise<LocalSnapshot<"own">>;
}

const cold = "00000000-0000-0000-0000-000000000000";
const unavailable = () => new Error("Local identity unavailable");

export function localInstalled(): boolean {
  return personalPort() !== null || hosted.isInstalled();
}

function selected(): PersonalPort | null {
  const port = personalPort();
  if (port && hosted.isInstalled()) throw unavailable();
  return port;
}

export function validTarget(id: string): boolean {
  return selected() ? parseOwnId(id) !== null :
    hosted.isInstalled() && typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
}

/** Opening a namespace and writing to one already open require the same exact v1 journal. */
export function validInstalledJournal(raw: string): boolean {
  if (raw === '{"v":1,"begun":"reset"}' || raw === '{"v":1,"begun":"ended"}') return true;
  try {
    const { begun, account, only } = JSON.parse(raw);
    if (!validTarget(account)) return false;
    if (begun === "claim") return raw === JSON.stringify({ v: 1, begun, account });
    return begun === "claim-only" && Array.isArray(only) && only.length > 0 &&
      only.every(id => typeof id === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) &&
      new Set(only).size === only.length && raw === JSON.stringify({ v: 1, begun, account, only });
  } catch {
    return false;
  }
}

export function localSnapshot(): LocalSnapshot | null {
  const port = selected();
  if (port) {
    const state = port.snapshot();
    if (!state || state.kind !== "own") throw unavailable();
    const { phase, generation, owner, hint } = state;
    if (!generation || generation === cold || (owner && (owner.kind !== "own" || !owner.device ||
        owner.generation !== generation || !parseOwnId(owner.account))) ||
        (owner ? !["connected", "offline", "disconnected"].includes(phase) : phase !== "guest")) throw unavailable();
    return Object.freeze({ kind: "own", generation, phase,
      owner: owner && Object.freeze({ kind: owner.kind, account: owner.account, device: owner.device, generation }),
      hint: owner && phase !== "disconnected" ? hint : null });
  }
  if (!hosted.isInstalled()) return null;
  const { phase, generation, accountHint } = hosted.snapshot();
  const binding = hosted.bound();
  const owner = binding && Object.freeze({ kind: "hosted" as const, account: binding.account, device: binding.device,
    generation: binding.generation });
  return Object.freeze({ kind: "hosted", generation, phase, owner, hint: owner ? accountHint : null });
}

export function localCurrent(owner: LocalOwner): boolean {
  try {
    const port = selected();
    if (owner.kind !== (port ? "own" : "hosted")) return false;
    const active = port ? localSnapshot()?.owner : hosted.isInstalled() && hosted.bound();
    if (!active || active.generation !== owner.generation ||
        active.account !== owner.account || active.device !== owner.device) return false;
    // Keep the original hosted Bound intact, including its revocation check.
    return !!port || hosted.current(active);
  } catch {
    return false;
  }
}

export function subscribeLocal(fn: () => void): () => void {
  const port = selected();
  if (port) return port.subscribe(fn);
  return hosted.isInstalled() ? hosted.subscribe(fn) : () => {};
}

export async function requireExclusive(): Promise<void> {
  const port = selected();
  if (port) {
    const { generation } = port.snapshot() ?? await port.status();
    if (selected() !== port || localSnapshot()?.generation !== generation ||
        await port.exclusive(generation) !== true || selected() !== port ||
        localSnapshot()?.generation !== generation) throw unavailable();
    return;
  }
  if (!hosted.isInstalled()) throw unavailable();
  const state = hosted.snapshot();
  const { generation } = state.generation === cold ? await hosted.refresh() : state;
  if (selected() || !hosted.isInstalled() || hosted.snapshot().generation !== generation) throw unavailable();
  const reply = await hosted.call({ v: 1, action: "exclusive", generation });
  if (!reply.ok || !reply.value.held || selected() || !hosted.isInstalled() ||
      hosted.snapshot().generation !== generation) throw unavailable();
}

export async function denyLocal(): Promise<void> {
  const port = selected();
  if (port) {
    const { generation } = await port.status();
    if (selected() !== port || localSnapshot()?.generation !== generation) throw unavailable();
    const result = await port.signOut(generation);
    if (selected() !== port) throw unavailable();
    const committed = localSnapshot();
    if (result.kind !== "own" || result.phase !== "guest" || result.owner !== null ||
        result.generation === generation || committed?.generation !== result.generation ||
        committed.phase !== "guest") throw unavailable();
    return;
  }
  if (!hosted.isInstalled()) throw unavailable();
  const { generation } = await hosted.refresh();
  if (selected() || !hosted.isInstalled() || hosted.snapshot().generation !== generation) throw unavailable();
  const reply = await hosted.call({ v: 1, action: "signOut", generation });
  if (!reply.ok || reply.value.phase !== "guest" || selected() || !hosted.isInstalled()) throw unavailable();
}
