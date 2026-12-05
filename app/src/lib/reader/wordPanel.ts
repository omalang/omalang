/**
 * What the word panel shows, in the order the reviewed design shows it.
 *
 * MEANING FIRST, then explicit headword knowledge, then form and occurrence
 * detail behind a disclosure. The old panel led with the ladder, so the first
 * thing a reader met on tapping an unknown word was a request to rate it —
 * before the panel had told them what it meant. Looking a word up and claiming
 * to know it are different acts, and the order says so.
 *
 * Computed here rather than inside the component for one reason worth stating:
 * the separations this panel exists to keep — a chosen meaning is not
 * knowledge, one occurrence is not a headword, one compound part is not the
 * compound — are decisions about data, and they can be tested as such. The
 * component renders this and adds nothing to it.
 *
 * Nothing in this module writes, schedules or credits anything.
 */

import {
  candidatesOf,
  compoundOf,
  describeMorph,
  realizationOf,
  surfaceOf,
  type CompoundPart,
  type SectionPayload,
  type SectionToken,
} from "./section";

/** The reader's own choices about ONE occurrence. Never knowledge. */
export interface WordInterpretation {
  /** A candidate the reader picked for an ambiguous word. */
  realizationId?: number;
  /** Compound positions the reader has settled, by part index. */
  parts?: Record<number, { lemma: string; realizationId: number | null }>;
}

export type MeaningView =
  | {
      kind: "gloss";
      headword: string;
      glosses: string[];
      /** True when the reader chose this reading and can choose again. */
      chosen: boolean;
    }
  | {
      kind: "candidates";
      options: { id: number; headword: string; glosses: string[] }[];
    }
  | { kind: "compound"; parts: CompoundPart[]; disputed: boolean }
  | { kind: "none"; reason: "untaught" | "unanalysed" };

export type KnowledgeView =
  /** One taught headword is in play, so the ladder applies to it. */
  | { kind: "headword"; realizationId: number; headword: string }
  /** A compound: knowledge belongs to the parts the reader has settled. */
  | {
      kind: "parts";
      chosen: { index: number; lemma: string; realizationId: number | null }[];
      /** True while some part is still an open question. */
      pending: boolean;
    }
  | { kind: "unavailable"; reason: "choose-meaning" | "no-headword" };

export interface OccurrenceView {
  available: boolean;
  /**
   * Why not, when not. `compound` is the declared D06 limitation: marking a
   * whole compound occurrence has no headword to hang on and is out of scope,
   * so it is named rather than offered as a dead control.
   */
  reason?: "compound" | "no-headword";
}

export interface WordPanelModel {
  surface: string;
  /** The taught headword behind this form, when one is settled. */
  headword: string | null;
  /** The realization every headword action applies to, or null when none is. */
  realizationId: number | null;
  meaning: MeaningView;
  knowledge: KnowledgeView;
  morphology: string[];
  occurrence: OccurrenceView;
}

export function wordPanelModel(
  section: SectionPayload,
  token: SectionToken,
  interpretation: WordInterpretation
): WordPanelModel {
  const surface = surfaceOf(section, token);
  // A resolved token owns its realization outright; an ambiguous one owns
  // whichever the reader picked, and nothing until they do.
  const realizationId =
    token.realizationId ?? interpretation.realizationId ?? null;
  const realization =
    realizationOf(section, token) ??
    (realizationId === null
      ? null
      : section.realizations[String(realizationId)] ?? null);
  const candidates = candidatesOf(section, token);
  const compound = compoundOf(section, token);
  const chosenParts = Object.entries(interpretation.parts ?? {}).map(
    ([index, part]) => ({ index: Number(index), ...part })
  );

  // A headword with no supplied gloss still names the word, but it must not
  // hide a compound's own breakdown: `vanhempainillat` is more useful shown as
  // vanhempi + ilta than as a headword with nothing to say.
  const glossFirst = Boolean(
    realization && (realization.en.length > 0 || compound.length === 0)
  );

  const meaning: MeaningView = realization && glossFirst
    ? {
        kind: "gloss",
        headword: realization.t,
        glosses: realization.en,
        chosen: interpretation.realizationId !== undefined && candidates.length > 0,
      }
    : compound.length
      ? {
          kind: "compound",
          parts: compound,
          disputed: compound.some((part) => !part.settled),
        }
      : candidates.length
        ? {
            kind: "candidates",
            options: candidates.map((candidate) => ({
              id: candidate.id,
              headword: candidate.realization.t,
              glosses: candidate.realization.en,
            })),
          }
        : { kind: "none", reason: token.lemma ? "untaught" : "unanalysed" };

  const knowledge: KnowledgeView =
    realization && realizationId !== null
      ? { kind: "headword", realizationId, headword: realization.t }
      : compound.length
        ? {
            kind: "parts",
            chosen: chosenParts,
            // Only a disputed part can be settled by the reader; a compound
            // whose parts are all settled has nothing pending.
            pending: compound.some(
              (part, index) =>
                !part.settled &&
                interpretation.parts?.[index] === undefined
            ),
          }
        : candidates.length
          ? { kind: "unavailable", reason: "choose-meaning" }
          : { kind: "unavailable", reason: "no-headword" };

  return {
    surface,
    headword: realization?.t ?? (candidates.length ? null : token.lemma),
    realizationId,
    meaning,
    knowledge,
    morphology: describeMorph(token.morph),
    occurrence:
      realizationId !== null
        ? { available: true }
        : {
            available: false,
            reason: compound.length ? "compound" : "no-headword",
          },
  };
}
