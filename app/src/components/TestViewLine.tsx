"use client";

import Link from "next/link";
import { useLearningMode } from "@/lib/courseGatingState";
import { testViewLine } from "@/lib/learningMode";
import { previewBuild } from "@/lib/previewBuild";

/**
 * The test line under the top bar. One status element: "Preview build: not the public app" on every
 * preview build, and "Test view: everything is open · Turn off" while the
 * learning mode is unrestricted. "Turn off" opens Settings'.
 * Nothing renders when neither applies.
 */
export function TestViewLine() {
  const line = testViewLine(useLearningMode(), previewBuild());
  if (!line.preview && !line.testView) return null;
  return (
    <div role="status" data-test-view-line="" className="px-4 py-1 text-center text-xs font-bold text-(--color-text-dim)">
      {line.preview && <p>Preview build: not the public app</p>}
      {line.testView && (
        <p>
          Test view: everything is open ·{" "}
          <Link href="/settings#owner" prefetch={false} className="underline">
            Turn off
          </Link>
        </p>
      )}
    </div>
  );
}
