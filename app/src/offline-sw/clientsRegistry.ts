import type { ShellClientRow } from '../lib/offline/offlineDb';

export interface HelloMessage {
  buildId: string;
  legacyClozeRegistered: boolean;
  nsHash: string;
  noclaim: boolean;
}

export interface HealthReply {
  type: 'polku-health';
  ok: boolean;
  repairedShell: number;
  missingRefs: unknown[];
  refused: unknown[];
}

export interface RegistryDeps {
  activeBuildId: string;
  rows(): Promise<ShellClientRow[]>;
  put(row: ShellClientRow): Promise<void>;
  remove(clientId: string): Promise<void>;
  liveClientIds(): Promise<string[]>;
  updatePending(): boolean;
  readMarker(): Promise<{ buildId: string; order: string[] } | undefined>;
  prune(order: readonly string[], liveBuildIds: readonly string[]): Promise<void>;
  legacy(): Promise<unknown>;
  health(): Promise<Pick<HealthReply, 'ok' | 'repairedShell' | 'missingRefs' | 'refused'>>;
  now(): number;
}

export const MAX_BUILD_ID_LENGTH = 128;

export function parseHello(data: unknown): HelloMessage | undefined {
  if (!data || typeof data !== 'object') return undefined;

  const input = data as {
    buildId?: unknown;
    legacyClozeRegistered?: unknown;
    nsHash?: unknown;
    debug?: unknown;
  };

  if (
    typeof input.buildId !== 'string'
    || input.buildId.length === 0
    || input.buildId.length > MAX_BUILD_ID_LENGTH
  ) {
    return undefined;
  }

  return {
    buildId: input.buildId,
    legacyClozeRegistered: input.legacyClozeRegistered === true,
    nsHash: typeof input.nsHash === 'string' ? input.nsHash : '',
    noclaim: Array.isArray(input.debug) && input.debug.includes('noclaim'),
  };
}

export async function liveGenerations(
  deps: Pick<RegistryDeps, 'rows' | 'remove' | 'liveClientIds'>,
): Promise<{ liveBuildIds: string[]; unknownClient: boolean }> {
  try {
    const [rows, liveClientIds] = await Promise.all([
      deps.rows(),
      deps.liveClientIds(),
    ]);

    const liveSet = new Set(liveClientIds);
    const rowIds = new Set(rows.map((row) => row.clientId));
    let unknownClient = false;

    for (const id of liveClientIds) {
      if (!rowIds.has(id)) {
        unknownClient = true;
        break;
      }
    }

    const remaining: ShellClientRow[] = [];
    let removalFailed = false;
    for (const row of rows) {
      if (!liveSet.has(row.clientId)) {
        try {
          await deps.remove(row.clientId);
        } catch {
          // One failed removal must not stop the others, but pruning must stop.
          removalFailed = true;
        }
      } else {
        remaining.push(row);
      }
    }

    if (removalFailed) {
      return { liveBuildIds: [], unknownClient: true };
    }

    const liveBuildIds: string[] = [];
    for (const row of remaining) {
      const buildId = row.buildId;
      if (typeof buildId === 'string' && !liveBuildIds.includes(buildId)) {
        liveBuildIds.push(buildId);
      }
    }

    return { liveBuildIds, unknownClient };
  } catch {
    return { liveBuildIds: [], unknownClient: true };
  }
}

export async function handleHello(
  deps: RegistryDeps,
  clientId: string | undefined,
  hello: HelloMessage,
): Promise<HealthReply> {
  if (clientId !== undefined) {
    try {
      const row = {
        clientId,
        buildId: hello.buildId,
        legacyClozeRegistered: hello.legacyClozeRegistered,
        nsHash: hello.nsHash,
        seenAt: deps.now(),
        noclaim: hello.noclaim,
      };
      await deps.put(row);
    } catch {
      // A failed write still lets the page get a health reply.
    }
  }

  try {
    const live = await liveGenerations(deps);
    let marker: { buildId: string; order: string[] } | undefined;

    try {
      marker = await deps.readMarker();
    } catch {
      marker = undefined;
    }

    if (marker && !live.unknownClient && marker.buildId === deps.activeBuildId) {
      try {
        if (!deps.updatePending()) {
          await deps.prune(marker.order, live.liveBuildIds);
        }
      } catch {
        // Pruning is best-effort.
      }
    }
  } catch {
    // Live generation inspection is best-effort.
  }

  try {
    await deps.legacy();
  } catch {
    // Legacy cleanup is best-effort.
  }

  try {
    const result = await deps.health();
    return { type: 'polku-health', ...result };
  } catch {
    return {
      type: 'polku-health',
      ok: false,
      repairedShell: 0,
      missingRefs: [],
      refused: [],
    };
  }
}
