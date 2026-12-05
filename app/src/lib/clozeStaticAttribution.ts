/**
 * Attribution resolution for static sentence releases.
 *
 * The shared cloze card owns the canonical attribution union and renderer
 * The adapter keeps the route-facing discriminant for the static
 * storage lane; the in-house branch renders the fixed "Polku original example"
 * label and never invents a source or licence link, and its label is typed as
 * the literal so it cannot drift from the component's contract.
 */

import {
  attributionForSentence,
  type ClozeAttribution,
} from "../components/ClozeCard";
import type { ClozeAttributionFile, ClozeSentence } from "./clozeContent";

export const IN_HOUSE_RIGHTS_PROFILE = "polku-original-examples-v1";
export const IN_HOUSE_RIGHTS_IDENTIFIER = "LicenseRef-Polku-Original";
export const IN_HOUSE_DISPLAY_LABEL = "Polku original example";

export type RenderableClozeAttribution =
  | { kind: "external"; attribution: ClozeAttribution }
  | {
      kind: "in_house";
      label: typeof IN_HOUSE_DISPLAY_LABEL;
      sentenceId: string;
      sentenceRevisionId: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inHouseEntry(
  file: ClozeAttributionFile,
  sentence: ClozeSentence
): Record<string, unknown> | undefined {
  if (!Array.isArray(file.attributions)) return undefined;
  return file.attributions.find(
    (value): value is Record<string, unknown> =>
      isRecord(value) &&
      value.sentence_id === sentence.sentence_id &&
      value.sentence_revision_id === sentence.sentence_revision_id &&
      value.source_kind === "in_house_original"
  );
}

function isPublishedInHouseEntry(
  file: ClozeAttributionFile,
  sentence: ClozeSentence,
  entry: Record<string, unknown>
): boolean {
  if (file.language !== "fi" && file.language !== "sv") return false;
  const sourceIds = new Set([
    `polku-examples-${file.language}`,
    `polku-grammar-examples-${file.language}`,
    `polku-commissioned-${file.language}`,
  ]);
  return (
    !("side" in entry) &&
    entry.sentence_revision_id === sentence.sentence_revision_id &&
    entry.rights_record_id === sentence.rights_record_id &&
    entry.rights_profile_id === IN_HOUSE_RIGHTS_PROFILE &&
    entry.rights_identifier === IN_HOUSE_RIGHTS_IDENTIFIER &&
    entry.source_kind === "in_house_original" &&
    entry.display_label === IN_HOUSE_DISPLAY_LABEL &&
    typeof entry.source_id === "string" &&
    sourceIds.has(entry.source_id) &&
    entry.bank_record_id === sentence.source_sentence_id &&
    Array.isArray(entry.covers) &&
    entry.covers.length === 2 &&
    entry.covers[0] === "target" &&
    entry.covers[1] === "english" &&
    typeof entry.source_release === "string" &&
    /^[a-f0-9]{40}$/.test(entry.source_release)
  );
}

export function resolveClozeAttribution(
  file: ClozeAttributionFile,
  sentence: ClozeSentence
): RenderableClozeAttribution | null {
  const canonical = attributionForSentence(file, sentence);
  if (canonical) {
    if (canonical.kind === "in_house") {
      return {
        kind: "in_house",
        label: IN_HOUSE_DISPLAY_LABEL,
        sentenceId: sentence.sentence_id,
        sentenceRevisionId: sentence.sentence_revision_id,
      };
    }
    return { kind: "external", attribution: canonical };
  }

  // The published sentence storage lane currently emits the original source
  // release as a bare 40-hex digest and has two source IDs. Keep this adapter
  // strict while the shared card's canonical validator still expects the v2
  // sourceId@64-hex form.
  const entry = inHouseEntry(file, sentence);
  if (entry && isPublishedInHouseEntry(file, sentence, entry)) {
    return {
      kind: "in_house",
      label: IN_HOUSE_DISPLAY_LABEL,
      sentenceId: sentence.sentence_id,
      sentenceRevisionId: sentence.sentence_revision_id,
    };
  }
  return null;
}
