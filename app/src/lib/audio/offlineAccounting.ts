import type { CapGuard } from "@/lib/offline/capGuard";
import type { AudioOfflineDeps } from "./store";

export function createAudioOffline(): AudioOfflineDeps {
  let guardPromise: Promise<CapGuard> | null = null;

  function guard(): Promise<CapGuard> {
    if (guardPromise === null) {
      guardPromise = import("@/lib/offline/capGuard").then(({ createCapGuard }) =>
        Promise.resolve(createCapGuard()),
      );
    }
    return guardPromise;
  }

  return {
    async admitWrite(bytes: number): Promise<boolean> {
      const current = await guard();
      return (await current.admitWrite("audio", bytes)).ok;
    },

    async noteWritten(
      url: string,
      bytes: number,
      lang: string,
      release: string,
    ): Promise<void> {
      const current = await guard();
      await current.noteWritten(
        "audio",
        url,
        bytes,
        [{ key: release, component: "audio" }],
        { lang },
      );
    },

    async protectedReleases(lang: string): Promise<ReadonlySet<string>> {
      const { listRecords } = await import("@/lib/offline/componentRecords");
      const { getReleaseFiles } = await import("@/lib/offline/releaseStore");
      const records = await listRecords(lang);
      const keys = new Set<string>();
      for (const record of records) {
        if (record.component === "audio" && record.state !== "superseded") {
          keys.add(record.key);
          const summary: unknown = await getReleaseFiles(lang, record.key, "summary");
          if (
            summary !== null &&
            typeof summary === "object" &&
            "components" in summary
          ) {
            const components = (summary as { components?: unknown }).components;
            if (components !== null && typeof components === "object") {
              const audio = (components as { audio?: unknown }).audio;
              if (audio !== null && typeof audio === "object") {
                const audioRelease = (audio as { audioRelease?: unknown }).audioRelease;
                if (typeof audioRelease === "string" && audioRelease.trim().length > 0) {
                  keys.add(audioRelease);
                }
              }
            }
          }
        }
      }
      return keys;
    },

    async dropRow(url: string): Promise<void> {
      const { dropRow } = await import("@/lib/offline/ledger");
      await dropRow(url);
    },
  };
}
