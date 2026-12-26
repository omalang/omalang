import { createId } from "./ids";

/** Legacy imports stay under this browser profile, even after an account
 * claims progress. Account imports use an explicit account store instead. */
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
