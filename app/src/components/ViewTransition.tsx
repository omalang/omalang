import * as React from "react";
import type { ViewTransitionProps } from "react";

/**
 * React's <ViewTransition>, from the React canary that Next's App Router
 * bundles (enabled by experimental.viewTransition). Outside Next -- vitest
 * runs npm's stable React, which does not export it -- it renders its
 * children unchanged, which is also what browsers without the View
 * Transitions API get.
 */
const Native = (React as { ViewTransition?: React.ComponentType<ViewTransitionProps> }).ViewTransition;

export function ViewTransition(props: ViewTransitionProps) {
  if (Native) return <Native {...props} />;
  return <>{props.children}</>;
}
