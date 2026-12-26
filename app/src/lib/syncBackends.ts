import { accountPushPause, pullSupabase, pushSupabase, type InstalledSyncOptions, type SupabaseSyncOptions } from "./syncSupabase";

/** The app never sends without the learner's own token, so here it isn't optional. */
export type AccountSyncOptions = SupabaseSyncOptions & Required<Pick<SupabaseSyncOptions, "accessToken">>;

export interface LegacySyncBackend {
  readonly kind: "github" | "account";
  pull(): Promise<{ caughtUp: boolean }>;
  push(): Promise<void>;
  budgetPause?: () => ReturnType<typeof accountPushPause>;
  readonly marksSyncAfterStep: boolean;
  readonly stopsWhenUnconfigured: boolean;
}

export function makeGitHubBackend(ops: {
  pull(): Promise<void>;
  push(): Promise<void>;
  budgetPause?: () => ReturnType<typeof accountPushPause>;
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
    budgetPause: () => accountPushPause(options),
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

export function makeInstalledBackend(options: InstalledSyncOptions): LegacySyncBackend {
  return {
    kind: "account",
    budgetPause: () => accountPushPause(options),
    pull: () => pullSupabase(options),
    push: () => pushSupabase(options),
    marksSyncAfterStep: true,
    stopsWhenUnconfigured: false,
  };
}
