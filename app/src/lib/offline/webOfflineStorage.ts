import { LANGUAGE_NAMES, PRODUCT_LANGUAGES } from "@/lib/content";
import { requestPersistentStorage } from "@/lib/persistentStorage";
import {
  getStoredOfflineAllowMobileData,
  getStoredOfflineCapShare,
  getStoredOfflinePrefetchEnabled,
  setStoredOfflineAllowMobileData,
  setStoredOfflineCapShare,
  setStoredOfflinePrefetchEnabled,
  subscribeOfflineAllowMobileData,
  subscribeOfflineCapShare,
  subscribeOfflinePrefetchEnabled,
} from "@/lib/settings";
import { usageByLayer } from "./ledger";
import {
  createOfflineStorageController,
  type OfflineStorageController,
} from "./offlineStorageController";
import { createWebQuotaPort } from "./webAdapters";
import { buildDownloadPress } from "./webDownloadPress";
import { webReleaseDownloads } from "./webReleaseDownloads";
import { savedParts } from "./webSavedParts";

export function createWebOfflineStorage(): OfflineStorageController {
  const { course, guard } = webReleaseDownloads();
  return createOfflineStorageController({
    languages: PRODUCT_LANGUAGES.map((code) => ({
      code,
      name: LANGUAGE_NAMES[code],
    })),
    course,
    buildPress: (lang, choice, includeAudio) =>
      buildDownloadPress(lang, choice, includeAudio),
    savedParts: (lang) => savedParts(lang),
    guard,
    quota: createWebQuotaPort(),
    usageByLayer,
    requestPersist: () => requestPersistentStorage(),
    discover: (lang) => fetch(`/content/${lang}/manifest.json`),
    settings: {
      share: getStoredOfflineCapShare,
      setShare: setStoredOfflineCapShare,
      subscribeShare: (cb) => subscribeOfflineCapShare(() => cb()),
      prefetch: getStoredOfflinePrefetchEnabled,
      setPrefetch: setStoredOfflinePrefetchEnabled,
      subscribePrefetch: (cb) => subscribeOfflinePrefetchEnabled(() => cb()),
      mobileData: getStoredOfflineAllowMobileData,
      setMobileData: setStoredOfflineAllowMobileData,
      subscribeMobileData: (cb) => subscribeOfflineAllowMobileData(() => cb()),
    },
  });
}
