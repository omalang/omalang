export const MARKED_ALREADY_KNEW = "marked “Already knew”";

export function markedAlreadyKnewLine(n: number): string {
  return `${n} ${MARKED_ALREADY_KNEW}`;
}

export function rightThisSession(n: number): string {
  return `${n} right this session`;
}

export const SESSION_COPY = {
  markedAlreadyKnew: MARKED_ALREADY_KNEW,
  rightThisSession: "{n} right this session",
} as const;
