/**
 * Lakeland artwork.
 *
 * Threshold screens only (Home, trail, session end, lake moment); never on a
 * lesson, review, sentence, grammar or Reader page. Every piece is decorative
 * (aria-hidden) and themed by the tokens in app/lakeland.css.
 *
 * Bundle note: the scene and vignette art is about 100 KB of markup (10 KB
 * gzipped); markers are 3 KB and the emblems 24 KB (3 KB gzipped). Inside the
 * lesson route (session end, lake moment), import the light pieces from their
 * own modules (./LessonSteps, ./LakeMarker, ./UnlockEmblem) rather than this
 * index, and load LakeScene with next/dynamic, so lesson load does not grow.
 */
export { LakeScene, type LakeSceneProps, type LakeSceneVariant } from "./LakeScene";
export { LakeVignette, type LakeVignetteProps } from "./LakeVignette";
export { LakeMarker, type LakeMarkerProps, type LakeState } from "./LakeMarker";
export { UnlockEmblem, type UnlockEmblemProps } from "./UnlockEmblem";
export { LessonSteps, type LessonStepsProps } from "./LessonSteps";
export { LakelandSprite } from "./LakelandSprite";
export {
  UNLOCK_EMBLEM_KINDS,
  emblemKindForUnlock,
  emblemKindsForLake,
  isUnlockEmblemKind,
  type UnlockEmblemKind,
} from "./emblemKinds";
export { lessonStepsLayout, type LessonStepsLayout, type LessonStepSegment, type LessonStepState } from "./stepsLayout";
