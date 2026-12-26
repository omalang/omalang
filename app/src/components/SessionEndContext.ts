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
  /**
   * How many Foundations lessons in a row were finished when this session
   * started, or null when that is unknown. The end links to the page after
   * lesson 50 or 100 only when this session finished that lesson.
   */
  readonly frontierAtStart: number | null;
}

export const SessionEndContext = createContext<SessionEndContextValue>({
  nextBuild: false,
  unseenLakesAtStart: null,
  frontierAtStart: null,
});

export function useSessionEndContext(): SessionEndContextValue {
  return useContext(SessionEndContext);
}
