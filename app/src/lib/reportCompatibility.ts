export const REPORT_SYNC_PROTOCOL = "tb2-reports-v1";
export const REPORT_SYNC_PROTOCOL_HEADER = "X-Polku-Report-Protocol";
export const REPORT_SYNC_INGEST_RPC = "ingest_events_v1";
export const REPORT_SYNC_PULL_RPC = "pull_events_v1";
export const REPORT_SYNC_EXPORT_RPC = "export_events_v1";

const REPORT_UPDATE_REQUIRED_MESSAGE =
  "Report sync needs a compatible app and server version. Update the app, and contact support if this continues.";

export class ReportUpdateRequiredError extends Error {
  readonly code = "report_update_required" as const;
  readonly retryable = false as const;

  readonly reason: "protocol" | "server";
  constructor(reason: "protocol" | "server") {
    super(REPORT_UPDATE_REQUIRED_MESSAGE);
    this.reason = reason;
    this.name = "ReportUpdateRequiredError";
  }
}

export function asReportUpdateRequired(
  error: unknown,
  rpcName: string
): ReportUpdateRequiredError | null {
  if (
    rpcName !== REPORT_SYNC_INGEST_RPC &&
    rpcName !== REPORT_SYNC_PULL_RPC &&
    rpcName !== REPORT_SYNC_EXPORT_RPC
  ) {
    return null;
  }
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  if (code === "P4U01") return new ReportUpdateRequiredError("protocol");
  if (code === "PGRST202") return new ReportUpdateRequiredError("server");
  return null;
}

export function isReportUpdateRequiredError(
  error: unknown
): error is ReportUpdateRequiredError {
  return error instanceof ReportUpdateRequiredError;
}
