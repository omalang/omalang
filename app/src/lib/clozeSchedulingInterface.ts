/**
 * Declared cloze scheduling interface.
 *
 *  consumes this interface only. The implementation belongs to the
 * cloze workstream (`DEP-CLOZE-FSRS`); until it delivers, capability stays
 * `attempt_only` and no cloze scheduling state exists to read or write.
 * Grammar-rendered blanks must never invoke the outcome operation.
 */

export const CLOZE_SCHEDULING_INTERFACE_VERSION = "cloze-scheduling-interface-v1";

export type ClozeSchedulingCapability = "attempt_only" | "scheduled";

export interface ClozeSchedulingDeclaration {
  interfaceVersion: string;
  implementationVersion: string | null;
  capability: ClozeSchedulingCapability;
}

export const DECLARED_CLOZE_SCHEDULING: ClozeSchedulingDeclaration = {
  interfaceVersion: CLOZE_SCHEDULING_INTERFACE_VERSION,
  implementationVersion: null,
  capability: "attempt_only",
};

/** Read-only scheduling snapshot for isolation checks. Never mutates. */
export interface ClozeSchedulingSnapshot {
  capability: ClozeSchedulingCapability;
  interfaceVersion: string;
  implementationVersion: string | null;
  scope: { account: string; language: string; cardIds: readonly string[] };
  states: Readonly<Record<string, unknown>>;
  due: Readonly<Record<string, string>>;
}

export interface ClozeSchedulingOutcome {
  outcomeId: string;
  sessionId: string;
  language: string;
  occurrenceId: string;
  sentenceRevisionId: string;
  cardId: string;
  recordedAt: string;
  evidence: Readonly<Record<string, unknown>>;
}

export async function clozeSchedulingSnapshot(input: {
  account: string;
  language: string;
  cardIds: readonly string[];
}): Promise<ClozeSchedulingSnapshot> {
  return {
    capability: DECLARED_CLOZE_SCHEDULING.capability,
    interfaceVersion: DECLARED_CLOZE_SCHEDULING.interfaceVersion,
    implementationVersion: DECLARED_CLOZE_SCHEDULING.implementationVersion,
    scope: { account: input.account, language: input.language, cardIds: [...input.cardIds] },
    states: {},
    due: {},
  };
}

export class ClozeSchedulingUnavailableError extends Error {
  constructor() {
    super("Cloze scheduling is owned by the cloze workstream and is not implemented in WB-414");
    this.name = "ClozeSchedulingUnavailableError";
  }
}

/** The cloze workstream's idempotent outcome operation, declared but not implemented. */
export async function commitClozeSchedulingOutcome(
  _outcome: ClozeSchedulingOutcome
): Promise<never> {
  throw new ClozeSchedulingUnavailableError();
}

export function assertGrammarDoesNotScheduleCloze(source: string): void {
  if (source !== "grammar") return;
  throw new Error("Grammar-rendered blanks never invoke the cloze scheduling outcome operation");
}
