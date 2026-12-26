export type PlanGroup =
  | 'core'
  | 'next-lesson'
  | 'due-review'
  | 'nearby-unit'
  | 'audio'
  | 'reader'
  | 'other-language';

export type PlanLayer =
  | 'content'
  | 'document'
  | 'audio'
  | 'reader'
  | 'sentence-warm';

export interface PlanCandidate {
  key: string;
  layer: PlanLayer;
  group: PlanGroup;
  rank: number;
  lang: string;
  release: string;
  estBytes: number;
}

export interface MaterializedPlanInput {
  candidates: PlanCandidate[];
  cachedKeys: ReadonlySet<string>;
  headroomBytes: number;
  burstBytes: number;
  maxItems: number;
}

export interface PlanItem extends PlanCandidate {
  order: number;
}

export const PLAN_GROUP_ORDER: readonly PlanGroup[] = [
  'core',
  'next-lesson',
  'due-review',
  'nearby-unit',
  'audio',
  'reader',
  'other-language',
];

export const AUDIO_CLIP_MAX_BYTES = 2 * 1024 * 1024;

export function neverPrefetched(key: string): boolean {
  if (key.startsWith('card:')) return false;

  let pathname: string;
  try {
    pathname = new URL(key, 'https://polku.invalid').pathname;
  } catch {
    return false;
  }

  return (
    /^\/content\/[^/]+\/search\.[^/]*\.json$/.test(pathname) ||
    /^\/content\/[^/]+\/search\//.test(pathname) ||
    /^\/content\/[^/]+\/sentences\//.test(pathname) ||
    /^\/api\/reader\//.test(pathname)
  );
}
