"use client";

import { useParams, usePathname } from "next/navigation";

export const SHELL_PARAM = "__shell";
export type RouteIdFamily =
  | "/session/[lessonId]"
  | "/library/[lessonId]"
  | "/pathways/[pathwayId]";

function familyParts(family: RouteIdFamily): {
  segments: string[];
  paramName: string;
  paramIndex: number;
} {
  const segments = family.split("/");
  const paramIndex = segments.findIndex(
    (segment) => segment.startsWith("[") && segment.endsWith("]"),
  );
  const paramSegment = segments[paramIndex] ?? "";
  return { segments, paramName: paramSegment.slice(1, -1), paramIndex };
}

export function routeIdFrom(
  family: RouteIdFamily,
  param: string | undefined,
  pathname: string | undefined,
): string {
  const { segments, paramIndex } = familyParts(family);

  if (param !== undefined && param !== SHELL_PARAM) {
    return param;
  }

  if (pathname === undefined) {
    return SHELL_PARAM;
  }

  // Static hosts may keep one trailing slash on a rewritten shell URL.
  const path =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  const pathSegments = path.split("/");
  if (pathSegments.length !== segments.length) {
    return SHELL_PARAM;
  }

  for (let index = 0; index < segments.length; index += 1) {
    if (index === paramIndex) {
      continue;
    }
    if (pathSegments[index] !== segments[index]) {
      return SHELL_PARAM;
    }
  }

  const routeId = pathSegments[paramIndex];
  return routeId === undefined ? SHELL_PARAM : routeId;
}

export function useRouteId(family: RouteIdFamily): string {
  const params = useParams() as Record<
    string,
    string | string[] | undefined
  >;
  const { paramName } = familyParts(family);
  const rawParam = params[paramName];
  const param = typeof rawParam === "string" ? rawParam : undefined;
  // The router's address, not the browser's (F3-FIX1): after a client
  // navigation the page renders before Next writes the new address to
  // history (in an insertion effect), so window.location still holds the
  // previous page then, and a shell route would read as __shell.
  const routerPathname = usePathname();
  const pathname =
    routerPathname ??
    (typeof window === "undefined" ? undefined : window.location.pathname);
  return routeIdFrom(family, param, pathname);
}
