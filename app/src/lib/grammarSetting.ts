/**
 * The grammar setting an evaluation of a tree-3 course counts lessons by, and
 * the one rule for how long it may.
 *
 * The setting belongs to the account it was read for, and to the progress it
 * was read in: a reset takes the learner back to Guided. When the account was
 * away in between, a run may have read another account's progress, so the
 * setting is lost then too. Checkpoints can't be taken back once recorded. So
 * the course evaluation (courseGatingState.ts) and the checkpoint evaluation
 * (lakeEvaluation.ts) both read it here on entry, and ask settingLost right
 * before they count, record or answer by it.
 */
import { keepsGrammarSeparate } from "./grammarSeparate";
import { accountChanges, getActiveAccountId } from "./localNamespace";
import { replayedProgressResets } from "./scheduler";

export interface GrammarSetting {
  /** keepsGrammarSeparate: lessons are finished on their words. */
  readonly separate: boolean;
  readonly account: string;
  /** accountChanges when the setting was read. */
  readonly changes: number;
  /** replayedProgressResets when the setting was read. */
  readonly resets: number;
  /** Set by the run once it knows its course. Only a tree-3 course counts by the setting, so no other can lose it. */
  tree3?: boolean;
}

/** The setting as it is now. `separate`: a value the caller has just read and checked. */
export const readGrammarSetting = (lang: string, separate = keepsGrammarSeparate(lang)): GrammarSetting =>
  ({ separate, account: getActiveAccountId(), changes: accountChanges(), resets: replayedProgressResets(lang) });

/**
 * Why a run lost its setting.
 * "account": another account is active now. The run is not this account's.
 * "reset": the same account is active, and the run must start again, for one of two reasons: its progress was reset, or
 * the account was away in between (A, B, A), so the run may have read the other account's progress.
 */
export type SettingLoss = "account" | "reset";

/** What took the setting from a run since it was read, if anything: another account, a reset, or a time away. */
export function settingLost(setting: GrammarSetting, lang: string): SettingLoss | null {
  if (!setting.tree3) return null;
  if (getActiveAccountId() !== setting.account) return "account";
  const same = accountChanges() === setting.changes && replayedProgressResets(lang) === setting.resets;
  return same ? null : "reset";
}
