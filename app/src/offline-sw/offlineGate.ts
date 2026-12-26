import { OFFLINE_SETTING_KEYS } from '../lib/offline/offlineSettingsValues';

export async function swOfflineEnabled(
  db: () => Promise<{ get(store: 'settings', key: string): Promise<unknown> }>
): Promise<boolean> {
  try {
    const database = await db();
    const row = await database.get('settings', OFFLINE_SETTING_KEYS.enabled);
    return Boolean(row && typeof row === 'object' && (row as { value?: unknown }).value === true);
  } catch {
    return false;
  }
}

export async function passThrough(
  request: Request,
  preload: Promise<Response | undefined> | undefined,
  fetchFn: (request: Request) => Promise<Response>
): Promise<Response> {
  if (preload) {
    try {
      const response = await preload;
      if (response) return response;
    } catch {
      // A failed preload falls back to the network below.
    }
  }

  return fetchFn(request);
}
