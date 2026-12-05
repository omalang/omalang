import {
  CAP_SHARE_DEFAULT,
  PREFETCH_ENABLED_DEFAULT,
  PREFETCH_NETWORK_POLICY,
} from './defaults';

// Kept apart from offlineSettings.ts so settings.ts doesn't bring the offline database into first load.
export const OFFLINE_SETTING_KEYS = {
  capShare: 'offline-cap-share',
  prefetchEnabled: 'offline-prefetch-enabled',
  allowMobileData: 'offline-allow-mobile-data',
  enabled: 'offline-enabled',
} as const;

export const CAP_SHARE_MIN = 0.05;
export const CAP_SHARE_MAX = 0.75;
export const CAP_SHARE_STEP = 0.05;

export const ALLOW_MOBILE_DATA_DEFAULT =
  PREFETCH_NETWORK_POLICY !== 'unmetered-only';

export interface OfflineSettings {
  capShare: number;
  prefetchEnabled: boolean;
  allowMobileData: boolean;
}

export const OFFLINE_SETTINGS_DEFAULTS: OfflineSettings = {
  capShare: CAP_SHARE_DEFAULT,
  prefetchEnabled: PREFETCH_ENABLED_DEFAULT,
  allowMobileData: ALLOW_MOBILE_DATA_DEFAULT,
};

export function normalizeCapShare(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return CAP_SHARE_DEFAULT;
  }
  const clamped = Math.min(CAP_SHARE_MAX, Math.max(CAP_SHARE_MIN, value));
  const snapped = Math.round(clamped / CAP_SHARE_STEP) * CAP_SHARE_STEP;
  return Number(snapped.toFixed(2));
}
