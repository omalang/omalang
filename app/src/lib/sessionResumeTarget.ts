const SESSION_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** A Resume URL names one existing checkpoint, never permission to start a batch. */
export function matchesResumeTarget(target: string | null, inspection: {kind: string; envelope?: {id: string}}, startingFresh = false): boolean {
  if (target === null || startingFresh) return true;
  return SESSION_ID.test(target) && inspection.kind !== "fresh" && inspection.envelope?.id === target;
}

/**
 * What a session's route does with a saved session before asking "Resume
 * this lesson?". Home's Resume
 * (`?resume=<id>`) opens it at once, and its Start fresh (`?fresh=<id>`)
 * discards it and starts again, when the id names this very save and the save
 * still resumes as it is. A conflict (expired, progress or content changed,
 * another owner, unreadable), a link that names another save or none, and
 * both at once all ask, as before.
 */
export function resumeLaunch(
  targets: {resume: string | null; fresh: string | null},
  inspection: {kind: string; envelope?: {id: string}},
): "ask" | "resume" | "fresh" {
  if (inspection.kind !== "resume") return "ask";
  const id = inspection.envelope?.id;
  if (!id || !SESSION_ID.test(id)) return "ask";
  const {resume, fresh} = targets;
  if (resume !== null && fresh !== null) return "ask";
  if (resume === id) return "resume";
  if (fresh === id) return "fresh";
  return "ask";
}
