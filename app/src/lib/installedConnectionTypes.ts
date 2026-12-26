import type { WireEvent } from "./events";

export type ErrorCode =
  | "bad-request" | "method" | "too-large" | "media" | "forbidden" | "unavailable"
  | "access-ended" | "proof-failed" | "used" | "expired" | "update" | "unsupported"
  | "invalid-event" | "wait" | "budget" | "paused" | "retry"
  | "offline" | "changed" | "locked" | "memory" | "remote" | "busy" | "unfinished"
  | "move-failed" | "storage";

type Failure =
  | { error: "unsupported" | "invalid-event"; index: number }
  | { error: "budget"; serverNow: string; resetAt: string }
  | { error: Exclude<ErrorCode, "unsupported" | "invalid-event" | "budget"> };

export type Row = {
  id: string;
  user_id: string;
  instance: "omalang";
  device_id: string;
  event_ulid: string;
  payload: WireEvent;
};

export type Bound = { account: string; device: string; generation: string };

type Waiting = { step: "approval" | "collection"; expires: string };
type Owner = { account: string; device: string; last: string };
type Push = { source: string; events: WireEvent[] };
type Pull = { after: string };
type Pushed = Owner & { inserted: number };
type Pulled = Owner & { rows: Row[]; through: string; more: boolean };

// A describes the native wire only. Only the data fields shared with C
// cross the page boundary. Neither a request nor a reply can carry a lease.
type ServiceRequest = { v: 1 } & (
  | { op: "start"; verifier: string }
  | { op: "collect"; request: string; secret: string; pub: string; claim: boolean }
  | { op: "renew"; device: string; pub: string; next: string; proof: string }
  | ({ op: "push"; device: string } & Push)
  | ({ op: "pull"; device: string } & Pull)
  | { op: "disconnect"; device: string }
);
type Lease = Owner & { accountHint: string | null; access: string; until: string };
type ServiceReply = { v: 1 } & (
  | { op: "start"; request: string; code: string; serverNow: string; expires: string }
  | ({ op: "collect"; serverNow: string } & Waiting)
  | ({ op: "collect" | "renew" } & Lease)
  | ({ op: "push" } & Pushed)
  | ({ op: "pull" } & Pulled)
  | { op: "disconnect"; ended: true }
  | Failure
);

type Anonymous = { account: null; device: null; last: null; accountHint: null };
type Idle = { code: null; step: null; expires: null; remainingMs: null };
type Authorized = Owner & Idle & { accountHint: string | null };
type Pending = Anonymous & Waiting & {
  phase: "pending";
  remainingMs: number;
  notice: "offline" | "paused" | "retry" | null;
} & ({ step: "approval"; code: string } | { step: "collection"; code: null });

export type State = Readonly<{
  generation: string;
  store: "system" | "memory";
  notice: ErrorCode | null;
} & (
  | (Anonymous & Idle & { phase: "guest" })
  | (Anonymous & Idle & { phase: "locked" })
  | Pending
  | (Authorized & { phase: "connected" })
  | (Authorized & { phase: "offline" })
  | (Owner & Idle & { phase: "disconnected"; accountHint: null })
)>;

type DataFields<T, Op extends "push" | "pull"> = Omit<Extract<T, { op: Op }>, "v" | "op" | "device">;
export type PushResult = Bound & DataFields<ServiceReply, "push">;
export type PullResult = Bound & DataFields<ServiceReply, "pull">;

export type Request = { v: 1 } & (
  | { action: "status" }
  | { action: "start"; generation: string }
  | { action: "cancel"; generation: string }
  | { action: "signOut"; generation: string }
  | { action: "exclusive"; generation: string }
  | { action: "poll"; generation: string; claim: boolean }
  | ({ action: "resume" } & Bound)
  | ({ action: "push" } & Bound & DataFields<ServiceRequest, "push">)
  | ({ action: "pull" } & Bound & DataFields<ServiceRequest, "pull">)
);
export type Action = Request["action"];

type Values = {
  status: State;
  start: Extract<State, { phase: "pending"; step: "approval" }>;
  poll: Extract<State, { phase: "pending" | "connected" }>;
  cancel: Extract<State, { phase: "guest" }>;
  signOut: Extract<State, { phase: "guest" }>;
  resume: Extract<State, { phase: "connected" | "offline" }>;
  push: PushResult;
  pull: PullResult;
  exclusive: { held: boolean };
};

export type Reply<A extends Action = Action> =
  | { ok: true; value: Values[A] }
  | ({ ok: false } & Failure);
