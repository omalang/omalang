// Minimal ULID generator (Crockford base32, 48-bit time + 80-bit randomness).
// Not a full spec implementation (no monotonicity guarantees within the same
// millisecond), but sufficient for stable, sortable, unique event IDs on-device.

const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32, no I L O U
const ENCODING_LEN = ENCODING.length;
const TIME_LEN = 10;
const RANDOM_LEN = 16;

function encodeTime(now: number): string {
  let mut = now;
  let str = "";
  for (let i = TIME_LEN - 1; i >= 0; i--) {
    const mod = mut % ENCODING_LEN;
    str = ENCODING.charAt(mod) + str;
    mut = (mut - mod) / ENCODING_LEN;
  }
  return str;
}

function encodeRandom(): string {
  let str = "";
  for (let i = 0; i < RANDOM_LEN; i++) {
    const rand = Math.floor(Math.random() * ENCODING_LEN);
    str += ENCODING.charAt(rand);
  }
  return str;
}

/** Generate a ULID string: 26 chars, lexicographically sortable by time.
 *
 *  Always REAL time. An id is provenance, not a schedule: minting it from the
 *  admin fast-forward offset produced future-dated, unsyncable event ids (see
 *  clock.ts). The offset is a review-selection lens only. */
export function ulid(now: number = Date.now()): string {
  return encodeTime(now) + encodeRandom();
}
