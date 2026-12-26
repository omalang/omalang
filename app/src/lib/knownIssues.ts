/**
 * Known issues: a list kept in the repo
 * at public/known-issues.json, so testers can see what is already known
 * before they report it. Edited by hand; published with each deploy.
 */
export type KnownIssueStatus = "open" | "fixing" | "fixed";

export interface KnownIssue {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly status: KnownIssueStatus;
  readonly since: string;
}

export interface KnownIssues {
  readonly updated: string;
  readonly issues: readonly KnownIssue[];
}

const STATUSES = new Set<KnownIssueStatus>(["open", "fixing", "fixed"]);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= max;

/** The list, keeping only well-formed entries; null when the file is unusable. */
export function parseKnownIssues(value: unknown): KnownIssues | null {
  if (typeof value !== "object" || value === null) return null;
  const doc = value as Record<string, unknown>;
  if (doc.schema !== 1 || !isText(doc.updated, 32) || !Array.isArray(doc.issues)) return null;
  const issues = doc.issues.filter((entry): entry is KnownIssue => {
    if (typeof entry !== "object" || entry === null) return false;
    const issue = entry as Record<string, unknown>;
    return isText(issue.id, 80) && isText(issue.title, 160) && isText(issue.detail, 600) &&
      STATUSES.has(issue.status as KnownIssueStatus) && isText(issue.since, 32);
  });
  return { updated: doc.updated, issues };
}

export async function loadKnownIssues(fetcher: typeof fetch = fetch): Promise<KnownIssues | null> {
  const response = await fetcher("/known-issues.json", { cache: "no-store" });
  if (!response.ok) return null;
  return parseKnownIssues(await response.json());
}

export const KNOWN_ISSUE_STATUS_LABEL: Readonly<Record<KnownIssueStatus, string>> = {
  open: "Known",
  fixing: "Being fixed",
  fixed: "Fixed",
};
