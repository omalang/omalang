"use client";

import { useParams } from "next/navigation";
import { useSyncExternalStore } from "react";

export const SHELL_PARAM = "__shell";

function subscribeNoop(): () => void {
  return () => {};
}

export function routeParamFrom(
  family: string,
  param: string | undefined,
  pathname: string | undefined,
): string {
  if (param !== undefined && param !== SHELL_PARAM) return param;
  if (pathname === undefined) return SHELL_PARAM;

  let path = pathname;
  if (path.endsWith("/")) path = path.slice(0, -1);

  const familySegments = family.split("/");
  const pathSegments = path.split("/");
  if (familySegments.length !== pathSegments.length) return SHELL_PARAM;

  let bracketIndex = -1;
  for (let i = 0; i < familySegments.length; i += 1) {
    const segment = familySegments[i];
    if (segment.startsWith("[") && segment.endsWith("]")) {
      bracketIndex = i;
      continue;
    }
    if (segment !== pathSegments[i]) return SHELL_PARAM;
  }
  if (bracketIndex === -1) return SHELL_PARAM;

  const rawSegment = pathSegments[bracketIndex];
  if (rawSegment === undefined || rawSegment === "") return SHELL_PARAM;
  try {
    return decodeURIComponent(rawSegment);
  } catch {
    return rawSegment;
  }
}

export function useRouteParam(family: string): string {
  const params = useParams() as Record<string, string | string[] | undefined>;
  const match = family.match(/\[([^\]]+)\]/);
  const name = match ? match[1] : "";
  const value = params[name];
  const raw = typeof value === "string" ? value : undefined;
  const pathname = useSyncExternalStore<string | undefined>(
    subscribeNoop,
    () => window.location.pathname,
    () => undefined,
  );
  return routeParamFrom(family, raw, pathname);
}
