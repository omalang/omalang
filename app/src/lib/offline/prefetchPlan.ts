import {
  AUDIO_CLIP_MAX_BYTES,
  PLAN_GROUP_ORDER,
  neverPrefetched,
  type MaterializedPlanInput,
  type PlanCandidate,
  type PlanGroup,
  type PlanItem,
} from './planTypes';

const GROUP_ORDER = new Map<PlanGroup, number>(
  PLAN_GROUP_ORDER.map((group, index): [PlanGroup, number] => [group, index]),
);

function groupRank(group: PlanGroup): number {
  return GROUP_ORDER.get(group) ?? PLAN_GROUP_ORDER.length;
}

function normalizeCandidate(candidate: PlanCandidate): PlanCandidate | null {
  if (candidate.layer === 'audio') {
    if (!Number.isFinite(candidate.estBytes) || candidate.estBytes <= 0) {
      return { ...candidate, estBytes: AUDIO_CLIP_MAX_BYTES };
    }
    return { ...candidate };
  }

  if (!Number.isFinite(candidate.estBytes) || candidate.estBytes < 0) {
    return null;
  }

  return { ...candidate };
}

function compareCandidates(a: PlanCandidate, b: PlanCandidate): number {
  const groupDiff = groupRank(a.group) - groupRank(b.group);
  if (groupDiff !== 0) return groupDiff;

  if (a.rank !== b.rank) return a.rank - b.rank;

  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}

export function computePlan(input: MaterializedPlanInput): PlanItem[] {
  const byKey = new Map<string, PlanCandidate>();

  for (const candidate of input.candidates) {
    if (input.cachedKeys.has(candidate.key)) continue;
    if (neverPrefetched(candidate.key)) continue;

    const normalized = normalizeCandidate(candidate);
    if (!normalized) continue;

    const existing = byKey.get(normalized.key);
    if (!existing) {
      byKey.set(normalized.key, normalized);
      continue;
    }

    const existingGroupRank = groupRank(existing.group);
    const nextGroupRank = groupRank(normalized.group);

    if (nextGroupRank < existingGroupRank) {
      byKey.set(normalized.key, normalized);
    } else if (
      nextGroupRank === existingGroupRank &&
      normalized.rank < existing.rank
    ) {
      byKey.set(normalized.key, normalized);
    }
  }

  const sorted = Array.from(byKey.values()).sort(compareCandidates);
  const byteCap = Math.min(input.headroomBytes, input.burstBytes);
  const maxItems = Number.isFinite(input.maxItems)
    ? Math.max(0, Math.floor(input.maxItems))
    : input.maxItems === Infinity
      ? Infinity
      : 0;

  const planned: PlanCandidate[] = [];
  let totalBytes = 0;

  for (const candidate of sorted) {
    if (planned.length >= maxItems) break;

    const nextTotal = totalBytes + candidate.estBytes;
    if (nextTotal > byteCap) break;

    planned.push(candidate);
    totalBytes = nextTotal;
  }

  return planned.map((candidate, order) => ({ ...candidate, order }));
}
