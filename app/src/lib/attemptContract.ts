/**
 * Client/server cloze-attempt contract.
 *
 * The server's `public.event_attempt_payload_is_valid` is a hand-maintained
 * mirror of the client's attempt validator. The two drifted for two months
 * (hint_used, hint_level, optional_affix_variant, english_definition) because
 * nothing compared them. This module parses the allowlists and explicitly
 * marked optional keys out of the latest migration that defines the function,
 * so a test can fail the moment either side moves alone.
 *
 * Value-shape rules stay in the two validators.
 */

export interface AttemptContract {
  clozeKeys: string[];
  ordinaryKeys: string[];
  answerMatches: string[];
  choiceModes: string[];
}

export interface ClientAttemptContract {
  clozeKeys: ReadonlySet<string>;
  ordinaryKeys: ReadonlySet<string>;
  answerMatches: ReadonlySet<string>;
  choiceModes: ReadonlySet<string>;
}

const FUNCTION_MARKER = "function public.event_attempt_payload_is_valid(";

function quotedStrings(block: string): string[] {
  return [...block.matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1]);
}

/** Parse the key allowlists, answer matches and choice modes out of one
 *  definition of `event_attempt_payload_is_valid`. */
export function attemptContractFromSql(sql: string): AttemptContract {
  if (!sql.includes(FUNCTION_MARKER)) throw new Error("Not an attempt payload validator migration");
  const keyBlocks = [...sql.matchAll(/key_name <> all\s*\(\s*array\[([^\]]*)\]\s*\)/g)]
    .map((match) => quotedStrings(match[1]));
  const clozeKeys = keyBlocks.find((keys) => keys.includes("sentence_id"));
  const ordinaryKeys = keyBlocks.find(
    (keys) => keys.includes("context") && !keys.includes("sentence_id")
  );
  if (!clozeKeys || !ordinaryKeys) throw new Error("Attempt key allowlists not found");
  if (sql.includes("-- contract-optional-cloze-key: soft_miss")) {
    clozeKeys.push("soft_miss");
  }
  const answerBlock = sql.match(/answer_match' = any\s*\(\s*array\[([^\]]*)\]/);
  if (!answerBlock) throw new Error("Answer match allowlist not found");
  const choiceAny = sql.match(/v_\w*choice\w*\s*:=\s*p_payload ->> 'mode' = any\s*\(\s*array\[([^\]]*)\]\s*\)/);
  // The pre-#456 definition named a single choice mode with `=` rather than an
  // `= any (array[...])` allowlist.
  const choiceEquals = choiceAny ? undefined : sql.match(/v_\w*choice\w*\s*:=\s*p_payload ->> 'mode'\s*=\s*'([^']*)'/);
  if (!choiceAny && !choiceEquals) throw new Error("Choice mode allowlist not found");
  return {
    clozeKeys,
    ordinaryKeys,
    answerMatches: quotedStrings(answerBlock[1]),
    choiceModes: choiceAny ? quotedStrings(choiceAny[1]) : [choiceEquals![1]],
  };
}

/** The latest migration (by filename) that defines the validator function. */
export function latestAttemptMigration<T extends { name: string; sql: string }>(
  files: readonly T[]
): T | undefined {
  return files
    .filter((file) => file.sql.includes(FUNCTION_MARKER))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .at(-1);
}

function listDiff(server: readonly string[], client: ReadonlySet<string>): { clientOnly: string[]; serverOnly: string[] } {
  const serverSet = new Set(server);
  return {
    clientOnly: [...client].filter((value) => !serverSet.has(value)).sort(),
    serverOnly: [...serverSet].filter((value) => !client.has(value)).sort(),
  };
}

/** Human-readable drift between one server definition and the client's
 *  validators. An empty list means the two contracts agree. */
export function attemptContractDrift(
  server: AttemptContract,
  client: ClientAttemptContract
): string[] {
  const drift: string[] = [];
  for (const [label, values, expected] of [
    ["cloze keys", server.clozeKeys, client.clozeKeys],
    ["ordinary keys", server.ordinaryKeys, client.ordinaryKeys],
    ["answer matches", server.answerMatches, client.answerMatches],
    ["choice modes", server.choiceModes, client.choiceModes],
  ] as const) {
    const { clientOnly, serverOnly } = listDiff(values, expected);
    if (clientOnly.length) drift.push(`${label}: client has [${clientOnly.join(", ")}] not on the server`);
    if (serverOnly.length) drift.push(`${label}: server has [${serverOnly.join(", ")}] not in the client`);
  }
  return drift;
}
