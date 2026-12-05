/**
 * Turns a learner's download choice (This checkpoint / Next 3 checkpoints /
 * Whole course, Include audio) into the exact download press.
 *
 * The course position is the one Home and the Trail use:
 * `evaluateCourseGatingState(lang)` without owner mode (ruling R3). A press
 * carries no per-lesson session/library documents (R1), and with Include
 * audio off it carries no audio keys and `includeAudio: false` (R2).
 *
 * Never throws: any loader error gives `missing-data`. The builder adds no
 * storage writes of its own; `evaluateCourseGatingState` may record lake and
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
import { getActiveAccountId } from '@/lib/localNamespace';
import { deriveCoursePath } from '@/lib/pathOrder';
import { rangeFiles } from './downloadFiles';
import { rangeLessons, type RangeChoice, type RangeInput } from './downloadRange';
import type { DownloadPress } from './downloadTargets';
import { offlineDb } from './offlineDb';
import { getReleaseFiles, pinKey, releaseLists, type ReleaseLists } from './releaseStore';
import { hasAudioList, readAudioRows } from './successorTarget';

export type PressResult =
  | { ok: true; release: string; press: DownloadPress }
  | { ok: false; reason: 'no-release' | 'missing-data' };

/** The part of Home's gating state the press reads. */
export type PressGatingState = Pick<CourseGatingState, 'index' | 'gating' | 'lakes'>;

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
  lists: (lang: string, release: string) => Promise<ReleaseLists | undefined>;
  /** The release summary; it says whether the release declares an audio list. */
  releaseSummary: (lang: string, release: string) => Promise<unknown>;
  /** The release's raw audio rows (read only when an audio list is declared). */
  audioFiles: (lang: string, release: string) => Promise<unknown>;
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
  lists: (lang, release) => releaseLists(lang, release),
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

    const { index, gating, lakes } = await d.gatingState(lang);
    const summary = await d.summary(lang);
    const progress = progressView(summary, index);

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
