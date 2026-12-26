import type { Psp1Client } from "./client";
import type { OutboxScope } from "./outbox";

export type Psp1Descriptor =
  | { type: "supabase"; url: string; anonKey: string }
  | { type: "home"; url: string }
  | { type: "relay"; url: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isAllowedUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
}

export function parseDescriptor(value: unknown): Psp1Descriptor | null {
  if (!isPlainObject(value)) return null;
  const type = value.type;
  if (type !== "supabase" && type !== "home" && type !== "relay") {
    return null;
  }
  const url = value.url;
  if (!isAllowedUrl(url)) return null;
  if (type === "supabase") {
    const anonKey = value.anonKey;
    if (typeof anonKey !== "string" || anonKey.length === 0) return null;
    return { type: "supabase", url, anonKey };
  }
  if (type === "home") return { type: "home", url };
  return { type: "relay", url };
}

export type Psp1Binding = {
  descriptor: Psp1Descriptor;
  ctx: string;
  scopes: OutboxScope[];
  client: Psp1Client;
};

let currentBinding: Psp1Binding | null = null;

export function setPsp1Binding(binding: Psp1Binding | null): void {
  if (binding !== null) {
    for (const scope of binding.scopes) {
      if (scope.ctx !== binding.ctx) {
        throw new Error("psp1 binding scope ctx mismatch");
      }
    }
  }
  currentBinding = binding;
}

export function getPsp1Binding(): Psp1Binding | null {
  return currentBinding;
}

export type Psp1SyncBackend = {
  readonly kind: "psp1";
  pull(): Promise<{ caughtUp: boolean }>;
  push(): Promise<void>;
  readonly marksSyncAfterStep: true;
  readonly stopsWhenUnconfigured: false;
};

export function makePsp1SyncBackend(binding: Psp1Binding): Psp1SyncBackend {
  async function run(): Promise<void> {
    for (const scope of binding.scopes) {
      const report = await binding.client.sync(scope);
      if (report.pull.status === "stopped") {
        throw new Error("psp1 sync stopped: " + report.pull.error);
      }
      if (report.pull.status === "backoff") {
        throw new Error("psp1 sync backoff: " + report.pull.error);
      }
      if (report.push !== null && report.push.error !== null) {
        throw new Error("psp1 push: " + report.push.error);
      }
    }
  }

  return {
    kind: "psp1",
    async pull() {
      await run();
      return { caughtUp: true };
    },
    push: run,
    marksSyncAfterStep: true,
    stopsWhenUnconfigured: false,
  };
}
