"use client";
import { useRef, useState, type JSX } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { useNextBuild } from "@/hooks/useNextBuild";

export type LeaveState = { phase: "idle" | "saving" | "failed" };
export const SETTINGS_LEAVE_FAILED = "Couldn’t save your unfinished step. Try again.";

export function createSettingsLeave(deps: {
  onBeforeLeave?: () => Promise<void>;
  navigate: (href: "/settings") => void;
  set: (s: LeaveState) => void;
}): { activate(): Promise<void> } {
  let saving = false;
  return {
    async activate() {
      if (saving) return;
      saving = true;
      deps.set({ phase: "saving" });
      const hook = deps.onBeforeLeave;
      if (hook) {
        try {
          await hook();
        } catch {
          saving = false;
          deps.set({ phase: "failed" });
          return;
        }
      }
      saving = false;
      deps.navigate("/settings");
    },
  };
}

export function SessionSettingsMenuItemView(props: {
  phase: LeaveState["phase"];
  onActivate: () => void;
}): JSX.Element {
  return (
    <>
      <Button tone="quiet" aria-disabled={props.phase === "saving" ? true : undefined} onClick={props.onActivate}>{props.phase === "saving" ? "Saving…" : "Settings"}</Button>
      {props.phase === "failed" && <p role="alert">{SETTINGS_LEAVE_FAILED}</p>}
    </>
  );
}

export function SessionSettingsMenuItem(props: { onBeforeLeave?: () => Promise<void> }): JSX.Element | null {
  const enabled = useNextBuild();
  const router = useRouter();
  const [state, setState] = useState<LeaveState>({ phase: "idle" });
  const hookRef = useRef(props.onBeforeLeave);
  hookRef.current = props.onBeforeLeave;
  const routerRef = useRef(router);
  routerRef.current = router;
  const leaveRef = useRef<ReturnType<typeof createSettingsLeave> | null>(null);
  if (!leaveRef.current) {
    leaveRef.current = createSettingsLeave({
      get onBeforeLeave() {
        return hookRef.current;
      },
      navigate: (href) => routerRef.current.push(href),
      set: setState,
    });
  }
  const activate = () => leaveRef.current!.activate();
  if (!enabled) return null;
  return <SessionSettingsMenuItemView phase={state.phase} onActivate={() => void activate()} />;
}
