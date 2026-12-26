import type { Psp1Store } from "./store";
import type { Reader } from "./incoming";
import { SimulatedCrash } from "./catchup";

export type SweepReport = {
  examined: number;
  committed: number;
  changed: number;
};

export async function readerUpgradeSweep(
  store: Psp1Store,
  reader: Reader,
  opts?: { crashAfter?: number },
): Promise<SweepReport> {
  const todo = (await store.records())
    .filter((e) => e.state === "preserved_skipped" && e.stamp !== reader.version)
    .sort((a, b) => a.order - b.order);

  let committed = 0;
  let changed = 0;

  for (const entry of todo) {
    const result = reader.read(JSON.parse(entry.raw), {
      ctx: entry.ctx,
      ch: entry.ch,
    });

    const tx = store.db.transaction("records", "readwrite");
    let put = false;

    try {
      const records = tx.objectStore("records");
      const cur = await records.get(entry.key);

      if (
        cur !== undefined &&
        cur.state === "preserved_skipped" &&
        cur.stamp !== reader.version
      ) {
        await records.put({ ...cur, state: result.state, stamp: result.stamp });
        put = true;
      }

      await tx.done;
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Already aborted.
      }
      await tx.done.catch(() => {});
      throw err;
    }

    if (put) {
      committed += 1;
      if (result.state !== "preserved_skipped") {
        changed += 1;
      }
      if (opts?.crashAfter === committed) {
        throw new SimulatedCrash();
      }
    }
  }

  return { examined: todo.length, committed, changed };
}
