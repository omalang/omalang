/**
 * Turns a learner's download choice (This checkpoint / Next 3 checkpoints /
 * Whole course, Include audio) into a download request.
 *
 * The course position is the one Home and the Trail use:
 * `evaluateCourseGatingState(lang)` without owner mode. A press
 * carries no per-lesson session/library documents, and with Include
 * audio off it carries no audio keys and `includeAudio: false`.
 *
 * Never throws: any loader error gives `missing-data`. The builder's only
 * storage write of its own is the release's file lists, when none are stored
 * yet (`listsForPress`); `evaluateCourseGatingState` may record lake and
 * unlock events exactly as it does for Home (noted exception).
 */
import type { ContentIndex, LanguageCode } from '@/lib/content';
import {
  evaluateCourseGatingState,
  progressView,
  type CourseGatingState,
} from '@/lib/courseGatingState';
import { loadCourseStateSummary, type CourseStateSummary } from '@/lib/courseState';
import { loadEventLog, unlockedPathwaySet } from '@/lib/events';
import { accessPathways, cachedLegacyStartedLessons } from '@/lib/lakeGating';
import { afterCurated } from '@/lib/lastPathway';
import { getStoredLearningMode, type LearnerMode } from '@/lib/learningChoices';
import { getActiveAccountId } from '@/lib/localNamespace';
import { deriveCoursePath } from '@/lib/pathOrder';
import { rangeFiles } from './downloadFiles';
import { rangeLessons, type RangeChoice, type RangeInput } from './downloadRange';
import type { DownloadPress } from './downloadTargets';
import { offlineDb } from './offlineDb';
import { captureBundle, getReleaseFiles, pinKey, releaseLists, type ReleaseLists } from './releaseStore';
import { hasAudioList, readAudioRows } from './successorTarget';
import { createWebNetworkPort } from './webAdapters';
import { getStoredOfflineAllowMobileData, getStoredOfflineEnabled } from '../settings';
import { DOWNLOAD_FETCH_HEADER } from '../../offline-sw/contentRoute';

export type PressResult =
  | { ok: true; release: string; press: DownloadPress }
  | { ok: false; reason: 'no-release' | 'missing-data' };

/** The part of Home's gating state the press reads. */
export type PressGatingState = Pick<CourseGatingState, 'index' | 'gating' | 'lakes' | 'completedLessonIds'> &
  Partial<Pick<CourseGatingState, 'evaluation'>>;

/** Home's legacy-started input, without the account (the default fills it in). */
export type PressLegacyStartedInput = Omit<
  Parameters<typeof cachedLegacyStartedLessons>[0],
  'owner'
>;

export interface PressDeps {
  /** The `discovered` release pin, or undefined when there is none. */
  discovered: (lang: string) => Promise<string | undefined>;
  /** The same evaluation Home and the Trail use (not owner mode). */
  gatingState: (lang: string) => Promise<PressGatingState>;
  summary: (lang: string) => Promise<CourseStateSummary>;
  /** The cascade's unlocked pathways from the event log (lakes inactive). */
  unlocked: (lang: string) => Promise<ReadonlySet<string>>;
  /** Home's `legacyStarted` (lakes active). */
  legacyStarted: (input: PressLegacyStartedInput) => ReadonlySet<string>;
  /** The learner's chosen learning mode (tree-3 courses only). */
  learnerMode: (lang: string) => LearnerMode | undefined;
  lists: (lang: string, release: string) => Promise<ReleaseLists | undefined>;
  /** The release summary; it says whether the release declares an audio list. */
  releaseSummary: (lang: string, release: string) => Promise<unknown>;
  /** The release's raw audio rows (read only when an audio list is declared). */
  audioFiles: (lang: string, release: string) => Promise<unknown>;
}

/**
 * The release's file lists. A fresh browser has none, and a download cannot be
 * offered or sized without them, so they are fetched here by the download's own
 * capture: the same version checks, and all of it or nothing is stored. No
 * course file is fetched. With offline use turned off, off line, or on mobile
 * data the learner has not allowed, nothing is fetched either.
 */
async function listsForPress(lang: string, release: string): Promise<ReleaseLists | undefined> {
  const stored = await releaseLists(lang, release);
  if (stored !== undefined) return stored;

  const network = createWebNetworkPort();
  if (!getStoredOfflineEnabled() || !network.online() || (network.metered() === true && !getStoredOfflineAllowMobileData())) return undefined;
  await captureBundle(lang, release, async (path) => {
    // The lists name each other's paths, so a path must not lead out of the language's folder.
    const folder = `/content/${lang}/`;
    const url = new URL(folder + path, 'https://local.invalid');
    if (!url.pathname.startsWith(folder)) throw new Error(`Release resource failed: ${path}`);
    // A redirect is refused before it is followed: it could lead to another host.
    const res = await fetch(url.pathname + url.search, { headers: { [DOWNLOAD_FETCH_HEADER]: '1' }, redirect: 'error' });
    if (res.redirected) throw new Error(`Release resource failed: ${path}`);
    return res;
  });
  return releaseLists(lang, release);
}

const defaultDeps: PressDeps = {
  discovered: async (lang) => {
    const db = await offlineDb();
    const value: unknown = await db.get('pins', pinKey(lang, 'discovered'));
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  },
  gatingState: (lang) => evaluateCourseGatingState(lang as LanguageCode),
  summary: (lang) => loadCourseStateSummary(lang as LanguageCode),
  unlocked: async (lang) => unlockedPathwaySet(await loadEventLog(), lang),
  legacyStarted: (input) => cachedLegacyStartedLessons({ owner: getActiveAccountId(), ...input }),
  learnerMode: (lang) => getStoredLearningMode(lang)?.mode,
  lists: listsForPress,
  releaseSummary: (lang, release) => getReleaseFiles(lang, release, 'summary'),
  audioFiles: (lang, release) => getReleaseFiles(lang, release, 'audio'),
};

const MISSING: PressResult = { ok: false, reason: 'missing-data' };

function allIndexLessons(index: ContentIndex) {
  return [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])];
}

export async function buildDownloadPress(
  lang: string,
  choice: RangeChoice,
  includeAudio: boolean,
  deps?: Partial<PressDeps>
): Promise<PressResult> {
  const d: PressDeps = { ...defaultDeps, ...(deps ?? {}) };
  try {
    const release = await d.discovered(lang);
    if (!release) return { ok: false, reason: 'no-release' };

    const { index, gating, lakes, completedLessonIds, evaluation } = await d.gatingState(lang);
    const summary = await d.summary(lang);
    const progress = progressView(summary, index, completedLessonIds);

    const everyLesson = allIndexLessons(index);
    const coursePath = deriveCoursePath(index.lessons).lessons.map((lesson) => lesson.id);
    const allLessons = everyLesson.map((lesson) => lesson.id);

    let input: RangeInput;
    if (lakes && gating) {
      input = {
        choice,
        gating,
        schedule: lakes.schedule,
        progress,
        unlocked: accessPathways(lakes.access),
        n: lakes.n,
        coursePath,
        allLessons,
        lakeAccess: lakes.access,
        legacyStarted: d.legacyStarted({
          epoch: lakes.epoch,
          index,
          gating,
          access: lakes.access,
          legacyCards: lakes.legacyCards,
        }),
        afterCurated: afterCurated(index, lang, lakes.epoch),
        ...(evaluation?.freshHead !== undefined && { freshStart: true }),
        ...(index.library_tree?.schema_version === 3 && { learnerMode: d.learnerMode(lang) }),
      };
    } else {
      input = {
        choice,
        gating,
        schedule: null,
        progress,
        unlocked: await d.unlocked(lang),
        n: 0,
        coursePath,
        allLessons,
      };
    }

    const range = rangeLessons(input);
    if (!range.ok) return MISSING;

    const lists = await d.lists(lang, release);
    if (lists === undefined) return MISSING;

    let audioRows: ReturnType<typeof readAudioRows>;
    if (includeAudio) {
      const releaseSummary = await d.releaseSummary(lang, release);
      if (hasAudioList(releaseSummary)) {
        // Declared list: absent, null or unreadable rows are missing data.
        audioRows = readAudioRows(await d.audioFiles(lang, release));
        if (audioRows === undefined) return MISSING;
      }
    }

    const files = rangeFiles({
      whole: choice === 'whole',
      lessonIds: range.lessonIds,
      lessons: everyLesson,
      version: index.version,
      lists,
      includeAudio,
      audioRows,
    });
    if (!files.ok) return MISSING;

    const press: DownloadPress = {
      scope: choice === 'whole' ? 'whole' : 'range',
      lessonIds: range.lessonIds,
      fileKeys: files.fileKeys,
      includeAudio,
    };
    return { ok: true, release, press };
  } catch {
    return MISSING;
  }
}
