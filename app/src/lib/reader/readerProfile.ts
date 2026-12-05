import { createId } from "./ids";

/**
 * Local owner-profile identity for reader documents.
 *
 * Reader documents are device/account-scoped user data, not synced progress
 * events, so ownership is a local concern. Until the Supabase account
 * substrate lands (plan §3), the "account" is a stable per-profile id
 * persisted in localStorage — mirroring `events.getDeviceId()`. Every stored
 * document carries this `ownerProfileId`, and the library listing filters by
 * it, so two profiles on one device never see each other's documents. The
 * repository namespace-isolation test drives this directly with two explicit
 * owner ids.
 */
const OWNER_PROFILE_KEY = "polku-reader-owner-profile-id";

export function getReaderOwnerProfileId(): string {
  if (typeof window === "undefined") return "server";
  let id: string | null = null;
  try {
    id = window.localStorage.getItem(OWNER_PROFILE_KEY);
  } catch {
    return "server";
  }
  if (!id) {
    // Real wall-clock id: the admin fast-forward must never seed stored
    // identity (see TIMEKEEPING RULE). createId defaults to the scheduling
    // clock, so pass a real one explicitly.
    id = createId("prof_", undefined, undefined, () => Date.now());
    try {
      window.localStorage.setItem(OWNER_PROFILE_KEY, id);
    } catch {
      /* Storage unavailable (private mode); the ephemeral id still isolates. */
    }
  }
  return id;
}
