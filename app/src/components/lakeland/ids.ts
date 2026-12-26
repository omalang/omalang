import { LK_ID_PLACEHOLDER } from "./art.generated";

/**
 * A scene's own ids (its water clipPath) must be unique per instance, or two
 * scenes on one screen would clip each other's water. The generated markup
 * spells them "__LK__-<name>"; each instance swaps in a prefix built from
 * React's useId, which is stable between the server and hydration.
 */
export function instanceIdPrefix(reactId: string): string {
  return `lk${reactId.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/** Give every instance-scoped id, and every reference to it, this prefix. */
export function scopeIds(markup: string, prefix: string): string {
  return markup.split(LK_ID_PLACEHOLDER).join(prefix);
}
