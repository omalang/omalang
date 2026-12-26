"use client";
import { useCallback, useEffect, useState } from "react";
import {
  START_FRESH_FINISHING,
  START_FRESH_TRY_AGAIN,
  START_FRESH_UNFINISHED_ERROR,
  START_FRESH_UNFINISHED_OTHER,
} from "@/lib/startFreshCopy";

/** Shown instead of the app while a confirmed Start fresh is unfinished. */
export function StartFreshResume() {
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async () => {
    setError(null);
    try {
      const { resumeStartFresh } = await import("@/lib/startFresh");
      await resumeStartFresh(); // reloads at "/" when done
    } catch (caught) {
      // Report another tab only if it held the database open.
      setError(caught instanceof Error && caught.message === START_FRESH_UNFINISHED_ERROR
        ? START_FRESH_UNFINISHED_ERROR
        : START_FRESH_UNFINISHED_OTHER);
    }
  }, []);
  useEffect(() => { void run(); }, [run]);
  const blocked = error !== null;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-sm font-semibold" aria-busy={!blocked}>
      <p role={blocked ? "alert" : undefined}>{error ?? START_FRESH_FINISHING}</p>
      {blocked ? (
        <button type="button" onClick={() => void run()} className="rounded border px-4 py-2">
          {START_FRESH_TRY_AGAIN}
        </button>
      ) : null}
    </main>
  );
}
