"use client";

import { useEffect } from "react";
import { RouteErrorView } from "@/components/RouteErrorView";

/**
 * Route-level error boundary. Without it any render
 * error fell through to Next's generic crash screen. Learning events are
 * written as they happen, so a crash here never discards saved progress.
 */
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Route error", error);
  }, [error]);
  return (
    <RouteErrorView
      eyebrow="Something went wrong"
      title="This page could not load"
      message="Your saved progress is safe. Try again, or go back to Home."
      onRetry={reset}
    />
  );
}
