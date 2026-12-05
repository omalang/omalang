export function isResumeDeadEnd(inspection: { kind: string }): boolean {
  return inspection.kind !== "resume";
}

export async function startFreshOnce(
  onStartFresh: () => Promise<void>,
  started: { current: boolean },
): Promise<"started" | "skipped" | "failed"> {
  if (started.current) return "skipped";
  started.current = true;
  try {
    await onStartFresh();
    return "started";
  } catch {
    return "failed";
  }
}
