"use client";

import { createContext, useContext } from "react";

/**
 * What a session's end needs from the moment the session began. The session
 * gate provides it, since it is mounted with the page and evaluates the course
 * before the session starts (SessionCourseGate).
 */
export interface SessionEndContextValue {
  /**
   * useNextBuild(), as the page has it. A session end mounts long after the
   * page: read here, a device override is already applied, so the end screen
   * never shows a frame of the other look.
   */
  readonly nextBuild: boolean;
  /**
   * The lakes (lake_key) no device had shown when this session started, or
   * null when that is unknown. A lake unseen at the end but not in this set
   * was recorded during the session: the lake moment follows the session end.
   */
  readonly unseenLakesAtStart: ReadonlySet<string> | null;
}

export const SessionEndContext = createContext<SessionEndContextValue>({
  nextBuild: false,
  unseenLakesAtStart: null,
});

export function useSessionEndContext(): SessionEndContextValue {
  return useContext(SessionEndContext);
}
