"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { PRODUCT } from "@/lib/product";
import { isDesktopShell } from "@/lib/desktopShell";
import OfflineChip, { type ChipUpdater } from "@/components/OfflineChip";
import { createOfflineShutdown } from "@/lib/offline/client/offlineShutdown";
import {
  OFFLINE_WRITER_LOCK,
  markLocalShutdownDone,
} from "@/lib/offlineShutdownState";

type NavigatorLocks = {
  request(
    name: string,
    options: { mode: "shared" },
    callback: () => Promise<void>,
  ): Promise<unknown>;
};

export default function OfflineClient() {
  const pathname = usePathname();
  const [chipUpdater, setChipUpdater] = useState<ChipUpdater | null>(null);
  const primerRef = useRef<{
    start(): Promise<void>;
    routeChanged(): void;
    stop(): void;
  } | null>(null);
  const prefetchRef = useRef<{
    start(): void;
    routeChanged(pathname: string): void;
    stop(): void;
  } | null>(null);
  const migrationStopRef = useRef<(() => void) | null>(null);
  const webStagingStopRef = useRef<(() => void) | null>(null);
  const capEnforcerStopRef = useRef<(() => void) | null>(null);
  const releaseWriterLockRef = useRef<(() => void) | null>(null);
  const firstPathname = useRef(true);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;

    let cancelled = false;
    let stopped = false;
    let started = false;
    let stopOfflineEnabled: (() => void) | undefined;
    let updaterInstance:
      | { disable(): Promise<void>; unregister(): Promise<void> }
      | null = null;
    let webDownloadsPromise:
      | Promise<{
          startWebStaging(storage: Storage): () => void;
          webReleaseDownloads(): {
            course: { pauseAllForSystem(): Promise<void> };
          };
        }>
      | undefined;
    const pendingWriters: Promise<unknown>[] = [];
    let shutdown: { run(): Promise<void> } | null = null;

    const stopProducers = () => {
      if (stopped) return;
      stopped = true;
      migrationStopRef.current?.();
      migrationStopRef.current = null;
      webStagingStopRef.current?.();
      webStagingStopRef.current = null;
      capEnforcerStopRef.current?.();
      capEnforcerStopRef.current = null;
      primerRef.current?.stop();
      primerRef.current = null;
      prefetchRef.current?.stop();
      prefetchRef.current = null;
    };

    const getShutdown = () => {
      if (!shutdown) {
        shutdown = createOfflineShutdown({
          stopProducers,
          course: async () => {
            const pending = webDownloadsPromise;
            if (!pending) return undefined;
            const module = await pending.catch(() => undefined);
            if (!module) return undefined;
            return module.webReleaseDownloads().course;
          },
          updater: () => updaterInstance,
          pending: () => pendingWriters.slice(),
          releaseWriterLock: () => {
            releaseWriterLockRef.current?.();
            releaseWriterLockRef.current = null;
          },
          onDone: markLocalShutdownDone,
          log: console.info,
        });
      }
      return shutdown;
    };

    const start = () => {
      if (cancelled || stopped || started) return;
      started = true;

      void (async () => {
        try {
          const [
            { bootOffline, debugFlags },
            { createWebIdlePort },
            { createWebUpdater },
            { createPrimer },
            { createWebPrefetchController },
            { createLegacyMigration },
            { syncOfflineSettingsToDb, writeOfflineEnabled },
            settingsModule,
          ] = await Promise.all([
            import("@/lib/offline/offlineBoot"),
            import("@/lib/offline/webAdapters"),
            import("@/lib/offline/webUpdater"),
            import("@/lib/offline/offlinePrime"),
            import("@/lib/offline/prefetchController"),
            import("@/lib/offline/legacyClozeMigration"),
            import("@/lib/offline/offlineSettings"),
            import("@/lib/settings"),
          ]);

          if (cancelled || stopped) return;

          const {
            getStoredOfflineAllowMobileData,
            getStoredOfflineCapShare,
            getStoredOfflineEnabled,
            getStoredOfflinePrefetchEnabled,
          } = settingsModule;
          const subscribeOfflineEnabled =
            "subscribeOfflineEnabled" in settingsModule
              ? settingsModule.subscribeOfflineEnabled
              : undefined;

          const shouldStop = () => {
            if (cancelled || stopped) return true;
            if (!getStoredOfflineEnabled()) {
              void getShutdown().run();
              return true;
            }
            return false;
          };

          const locks =
            typeof navigator === "undefined"
              ? undefined
              : (navigator as unknown as { locks?: NavigatorLocks }).locks;

          if (locks) {
            let releaseHeld!: () => void;
            const held = new Promise<void>((resolve) => {
              releaseHeld = resolve;
            });
            let resolveGranted!: () => void;
            let rejectGranted!: (error: unknown) => void;
            const granted = new Promise<void>((resolve, reject) => {
              resolveGranted = resolve;
              rejectGranted = reject;
            });
            let hasGrant = false;
            releaseWriterLockRef.current = () => {
              releaseHeld();
              releaseWriterLockRef.current = null;
            };

            try {
              const request = locks.request(
                OFFLINE_WRITER_LOCK,
                { mode: "shared" },
                async () => {
                  hasGrant = true;
                  resolveGranted();
                  await held;
                },
              );
              request.catch((error) => {
                if (!hasGrant) rejectGranted(error);
              });
              await granted;
            } catch {
              releaseWriterLockRef.current?.();
              releaseWriterLockRef.current = null;
              return;
            }

            if (shouldStop()) return;
          } else if (shouldStop()) {
            return;
          }

          if (typeof subscribeOfflineEnabled === "function") {
            stopOfflineEnabled = subscribeOfflineEnabled((enabled) => {
              if (!enabled) {
                void getShutdown().run();
              }
            });
          }

          if (shouldStop()) return;

          const serviceWorker =
            !isDesktopShell() && "serviceWorker" in navigator
              ? navigator.serviceWorker
              : null;

          const boot = bootOffline({
            idle: createWebIdlePort(),
            ...(serviceWorker ? { serviceWorker } : {}),
            storage: window.localStorage,
            readSettings: () => ({
              capShare: getStoredOfflineCapShare(),
              prefetchEnabled: getStoredOfflinePrefetchEnabled(),
              allowMobileData: getStoredOfflineAllowMobileData(),
            }),
            readEnabled: getStoredOfflineEnabled,
            mirrorEnabled: writeOfflineEnabled,
            syncSettings: syncOfflineSettingsToDb,
            now: () => performance.now(),
            log: console.info,
          });
          pendingWriters.push(boot);
          await boot;

          if (shouldStop()) return;

          // Read by scripts/playwright/offline-smoke.cjs, debug only: the app's own event queue
          // with its namespace, and the app's own course reader.
          if (debugFlags(window.localStorage).enabled) {
            Object.assign(window, {
              polkuEventQueue: async (watch: string[] = []) => {
                const [{ loadEventLog, loadUnsynced }, { getActiveAccountId, eventDatabaseName }] = await Promise.all([
                  import("@/lib/events"),
                  import("@/lib/localNamespace"),
                ]);
                const unsynced = (await loadUnsynced()).map((event) => event.id);
                const synced = (await loadEventLog()).all
                  .filter((event) => event.synced && watch.includes(event.id))
                  .map((event) => event.id);
                return { namespace: getActiveAccountId(), database: eventDatabaseName(), unsynced, synced };
              },
              polkuReadContent: async (lang: string, knownVersion?: string) => {
                const { clearContentCaches, loadIndex } = await import("@/lib/content");
                clearContentCaches();
                try {
                  const index = await loadIndex(lang as Parameters<typeof loadIndex>[0], knownVersion);
                  return { ok: true, version: index.version };
                } catch (error) {
                  return { ok: false, error: String(error) };
                }
              },
            });
          }

          const consentMigration = Promise.all([import("@/lib/sentenceConsent"), import("@/lib/content")])
            .then(([{ migrateSentenceConsentForLanguages }, content]) => {
              if (shouldStop()) return;
              const languages = PRODUCT.id === "omalang" ? content.PRODUCT_LANGUAGES : content.SUPPORTED_LANGUAGES;
              return migrateSentenceConsentForLanguages(languages);
            })
            .catch(() => undefined);
          pendingWriters.push(consentMigration);

          if (
            serviceWorker &&
            !debugFlags(window.localStorage).flags.has("noregister")
          ) {
            const flags = debugFlags(window.localStorage);
            const updater = createWebUpdater({
              sw: serviceWorker as unknown as Parameters<typeof createWebUpdater>[0]["sw"],
              origin: window.location.origin,
              buildId: process.env.NEXT_PUBLIC_POLKU_BUILD_ID ?? "dev",
              nsHash: () => "",
              debug: () => (flags.enabled ? [...flags.flags] : undefined),
              storage: window.sessionStorage,
              reload: () => window.location.reload(),
              createChannel: () =>
                new MessageChannel() as unknown as ReturnType<
                  Parameters<typeof createWebUpdater>[0]["createChannel"]
                >,
              setTimer: (fn, ms) => window.setTimeout(fn, ms),
              clearTimer: (handle) => window.clearTimeout(handle as number),
              now: () => performance.now(),
              delay: (ms) =>
                new Promise<void>((resolve) => {
                  window.setTimeout(resolve, ms);
                }),
            });

            updaterInstance = updater;

            if (!cancelled && !stopped) setChipUpdater(updater);

            const reconciled = import("@/lib/offline/webCapEnforcer")
              .then(async (m) => {
                if (shouldStop()) return m;
                await m.runWebCapEnforcer().catch(() => undefined);
                return m;
              })
              .catch(() => undefined);
            pendingWriters.push(reconciled);

            const migration = createLegacyMigration({
              sw: serviceWorker,
              origin: window.location.origin,
              status: () => updater.status(),
              now: () => performance.now(),
              delay: (ms) =>
                new Promise<void>((resolve) => {
                  window.setTimeout(resolve, ms);
                }),
              log: console.info,
              debug: flags.enabled,
            });
            if (shouldStop()) return;
            migrationStopRef.current = migration.start();
            const webDownloads = import("@/lib/offline/webReleaseDownloads");
            webDownloadsPromise = webDownloads;
            void webDownloads.catch(() => undefined);
            const hello = updater
              .hello()
              .then((health) => {
                if (shouldStop()) return;
                migration.run();
                if (
                  !health.missingRefs ||
                  health.missingRefs.length === 0
                ) {
                  return;
                }
                return reconciled
                  .then(async () => {
                    if (shouldStop()) return;
                    const { webReleaseDownloads } = await webDownloads;
                    if (shouldStop()) return;
                    await webReleaseDownloads().engine.handleHealth(
                      health.missingRefs,
                    );
                  })
                  .catch(() => undefined);
              })
              .catch(() => undefined);
            pendingWriters.push(hello);

            const primer = createPrimer({
              sw: serviceWorker,
              origin: window.location.origin,
              idle: createWebIdlePort(),
              location: () => window.location,
              resources: () => performance.getEntriesByType("resource"),
              setTimer: (fn, ms) => window.setTimeout(fn, ms),
              clearTimer: (handle) => window.clearTimeout(handle as number),
              now: () => performance.now(),
              delay: (ms) =>
                new Promise<void>((resolve) => {
                  window.setTimeout(resolve, ms);
                }),
            });

            primerRef.current = primer;
            void reconciled
              .then(async () => {
                if (shouldStop()) return;
                await primer.start();
              })
              .catch(() => undefined);

            const prefetch = createWebPrefetchController();
            prefetchRef.current = prefetch;
            void reconciled
              .then(() => {
                if (shouldStop()) return;
                prefetch.start();
              })
              .catch(() => undefined);

            const [webDownloadsModule] = await Promise.all([
              webDownloads,
              reconciled,
            ]);
            if (shouldStop()) return;
            const { startWebStaging } = webDownloadsModule;
            webStagingStopRef.current = startWebStaging(window.localStorage);

            const enforcer = await reconciled;
            if (shouldStop()) return;
            if (enforcer) {
              capEnforcerStopRef.current = enforcer.startWebCapEnforcer();
            }
          }
        } catch {
          // Offline boot is best-effort; never affect the page.
        }
      })();
    };

    start();

    return () => {
      cancelled = true;
      stopOfflineEnabled?.();
      stopOfflineEnabled = undefined;
      stopProducers();
      releaseWriterLockRef.current?.();
      releaseWriterLockRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (firstPathname.current) {
      firstPathname.current = false;
      return;
    }

    primerRef.current?.routeChanged();
    prefetchRef.current?.routeChanged(pathname);
  }, [pathname]);

  return <OfflineChip updater={chipUpdater} />;
}
