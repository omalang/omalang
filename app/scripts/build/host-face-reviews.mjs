import { requireReview, reviewMode, withoutFaceRecords } from '../not-public.mjs';

export function reviewEnvironment(env, sample) {
  const mode = reviewMode(env, { host: true, sample });
  return { mode, setting: mode === 'strict' ? env.OMALANG_FACE_RECORDS : undefined, env: withoutFaceRecords(env) };
}

export function bindReviews(plan, review) {
  if (review.mode !== 'off') requireReview(false);
}

export function hostReviews(plan, languages, inScope) {
  if (!inScope) return null;
  requireReview(false);
}
