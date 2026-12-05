import { offlineDb } from './offlineDb';
import {
  OFFLINE_ENABLED_DEFAULT,
  PREFETCH_ENABLED_DEFAULT,
} from './defaults';
import {
  ALLOW_MOBILE_DATA_DEFAULT,
  OFFLINE_SETTINGS_DEFAULTS,
  OFFLINE_SETTING_KEYS,
  normalizeCapShare,
  type OfflineSettings,
} from './offlineSettingsValues';

export * from './offlineSettingsValues';

export async function writeOfflineSetting(
  key: keyof OfflineSettings,
  value: number | boolean
): Promise<void> {
  const db = await offlineDb();
  await db.put('settings', { key: OFFLINE_SETTING_KEYS[key], value });
}

export async function writeOfflineEnabled(value: boolean): Promise<void> {
  const db = await offlineDb();
  await db.put('settings', { key: OFFLINE_SETTING_KEYS.enabled, value });
}

export async function readOfflineEnabled(): Promise<boolean> {
  try {
    const db = await offlineDb();
    const tx = db.transaction('settings', 'readonly');
    const store = tx.objectStore('settings');
    const row = await store.get(OFFLINE_SETTING_KEYS.enabled);
    await tx.done;
    return typeof row?.value === 'boolean'
      ? row.value
      : OFFLINE_ENABLED_DEFAULT;
  } catch {
    return OFFLINE_ENABLED_DEFAULT;
  }
}

export async function syncOfflineSettingsToDb(
  values: OfflineSettings
): Promise<void> {
  const db = await offlineDb();
  const tx = db.transaction('settings', 'readwrite');
  const store = tx.objectStore('settings');
  await Promise.all([
    store.put({
      key: OFFLINE_SETTING_KEYS.capShare,
      value: values.capShare,
    }),
    store.put({
      key: OFFLINE_SETTING_KEYS.prefetchEnabled,
      value: values.prefetchEnabled,
    }),
    store.put({
      key: OFFLINE_SETTING_KEYS.allowMobileData,
      value: values.allowMobileData,
    }),
  ]);
  await tx.done;
}

export async function readOfflineSettings(): Promise<OfflineSettings> {
  try {
    const db = await offlineDb();
    const tx = db.transaction('settings', 'readonly');
    const store = tx.objectStore('settings');
    const [capShareRow, prefetchEnabledRow, allowMobileDataRow] =
      await Promise.all([
        store.get(OFFLINE_SETTING_KEYS.capShare),
        store.get(OFFLINE_SETTING_KEYS.prefetchEnabled),
        store.get(OFFLINE_SETTING_KEYS.allowMobileData),
      ]);
    await tx.done;

    return {
      capShare: normalizeCapShare(capShareRow?.value),
      prefetchEnabled:
        typeof prefetchEnabledRow?.value === 'boolean'
          ? prefetchEnabledRow.value
          : PREFETCH_ENABLED_DEFAULT,
      allowMobileData:
        typeof allowMobileDataRow?.value === 'boolean'
          ? allowMobileDataRow.value
          : ALLOW_MOBILE_DATA_DEFAULT,
    };
  } catch {
    return { ...OFFLINE_SETTINGS_DEFAULTS };
  }
}
