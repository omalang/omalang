// defaults.ts: named defaults, each a one-line change
export const CAP_SHARE_DEFAULT = 0.20;                             // Q1
export const UPDATE_APPLY_POLICY = 'on-user-action' as const;      // Q2
export const PREFETCH_NETWORK_POLICY = 'unmetered-only' as const;  // Q3
export const GUEST_PERSIST_PROMPT = true;                          // Q4
export const PREFETCH_ENABLED_DEFAULT = true;                      // master framing
export const OFFLINE_ENABLED_DEFAULT = false;                     // r9 A.1: offline is opt-in (Luke 11-07)
