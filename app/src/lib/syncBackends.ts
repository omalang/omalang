import { pullSupabase, pushSupabase } from "./syncSupabase";

export type AccountSyncOptions = Parameters<typeof pullSupabase>[0];

export interface LegacySyncBackend {
  readonly kind: "github" | "account";
  pull(): Promise<{ caughtUp: boolean }>;
  push(): Promise<void>;
  readonly marksSyncAfterStep: boolean;
  readonly stopsWhenUnconfigured: boolean;
}

export function makeGitHubBackend(ops: {
  pull(): Promise<void>;
  push(): Promise<void>;
}): LegacySyncBackend {
  return {
    kind: "github",
    async pull() {
      await ops.pull();
      return { caughtUp: true };
    },
    push: ops.push,
    marksSyncAfterStep: false,
    stopsWhenUnconfigured: true,
  };
}

export function makeAccountBackend(
  options: AccountSyncOptions
): LegacySyncBackend {
  return {
    kind: "account",
    async pull() {
      const result = await pullSupabase(options);
      return { caughtUp: result?.caughtUp !== false };
    },
    async push() {
      await pushSupabase(options);
    },
    marksSyncAfterStep: true,
    stopsWhenUnconfigured: false,
  };
}
