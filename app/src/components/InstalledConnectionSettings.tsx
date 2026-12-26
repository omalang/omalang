"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { message, snapshot, subscribe } from "@/lib/installedConnection";
import type { ErrorCode, State } from "@/lib/installedConnectionTypes";
import lk from "./LakelandSettings.module.css";

export type Approval = {
  generation: string;
  step: "approval" | "collection";
  time: string | null;
  offline: boolean;
};

export type SettingsAction = "start" | "cancel" | "sync" | "resume" | "unlock" | "signOut";
export type ConnectionControls = {
  isCurrent: () => boolean;
  run: (action: SettingsAction, shown: State) => void;
  busy: SettingsAction | "move" | null;
  approval: Approval | null;
  notice: ErrorCode | null;
  choice: { valid: () => boolean; content: ReactNode } | null;
};

// One boundary owns the actions, even when Settings goes away mid-request.
export const ConnectionContext = createContext<ConnectionControls | null>(null);
const server = () => null;

function Waiting({ state, approval }: { state: State; approval: Approval | null }) {
  if (approval?.generation !== state.generation || approval.step !== state.step) return <>Checking approval…</>;
  if (approval.offline) return <>You’re offline. We’ll check when you’re back.</>;
  if (!approval.time) return <>Checking approval…</>;
  if (state.step === "collection") return <>Approved. Connecting within {approval.time}</>;
  return <>
    <p>Keep this app open while waiting for approval.</p>
    <p>Check all eight characters on the approval card.</p>
    <p className="select-text font-mono text-xl tracking-widest" style={{ userSelect: "text" }}>{state.code}</p>
    <p>Approve within {approval.time}</p>
  </>;
}

export function InstalledConnectionSettings() {
  const state = useSyncExternalStore(subscribe, snapshot, server);
  const controls = useContext(ConnectionContext);
  const next = useNextBuild();
  // External store updates can paint before the parent's pending render.
  if (!state || !controls?.isCurrent()) return null;
  const { phase, device, last, accountHint, store, notice } = state;
  const active = phase === "connected" || phase === "offline";
  const owner = active || phase === "disconnected";
  const notices = new Set<ErrorCode>();
  if (phase === "locked") notices.add("locked");
  if (phase === "offline") notices.add("offline");
  if (phase === "disconnected") notices.add(notice === "proof-failed" ? notice : "unavailable");
  if (notice && !(phase === "pending" && notice === "offline")) notices.add(notice);
  if (store === "memory" && (owner || phase === "pending")) notices.add("memory");
  if (controls.notice) notices.add(controls.notice);

  const button = (action: SettingsAction, label: string) => {
    // Local sign-out must still fence an outstanding renewal or sync.
    const disabled = controls.busy !== null && (action !== "signOut" || controls.busy === "move");
    return <button type="button" disabled={disabled} onClick={() => controls.run(action, state)}
      className={next ? lk.secondary : "min-h-11 rounded-xl border px-4 text-sm font-semibold"}>{label}</button>;
  };

  return (
    <section className={next ? lk.section : "flex flex-col gap-2"}>
      <h2 className={next ? lk.sectionTitle : "text-xs font-extrabold uppercase tracking-wide text-(--color-text-faint)"}>Account</h2>
      <div role="status" className={next ? lk.note : "text-sm text-(--color-text-dim)"} style={{ overflowWrap: "anywhere" }}>
        {phase === "guest" && <>
          <p>You’re learning on this device.</p>
          <p>Only approve a code you started here. A connected device can change or reset your progress.</p>
        </>}
        {phase === "pending" && <Waiting state={state} approval={controls.approval} />}
        {phase === "connected" && <p>Connected</p>}
        {active && accountHint && <p>Your account: <span>{accountHint}</span></p>}
        {owner && <>
          <p>Device: {device}</p>
          <p>Last used: <time dateTime={last}>{new Date(last).toLocaleString()}</time></p>
        </>}
        {[...notices].map(code => <p key={code}>{message(code)}</p>)}
        {phase === "disconnected" && <p>Sign out here before connecting again.</p>}
        {active && !accountHint && <p>Connect to check your sign-in address before moving progress.</p>}
        {notices.has("unfinished") && <p>Sign out to finish it here, then connect again.</p>}
      </div>
      <div className={next ? lk.actions : "flex flex-wrap gap-2"}>
        {phase === "guest" && button("start", "Connect")}
        {phase === "pending" && button("cancel", "Cancel")}
        {phase === "connected" && button("sync", "Sync now")}
        {phase === "offline" && button("resume", "Try again")}
        {phase === "locked" && button("unlock", "Try again")}
        {(owner || phase === "locked") && button("signOut", "Sign out")}
      </div>
      {active && accountHint && controls.choice?.valid() && controls.choice.content}
    </section>
  );
}
