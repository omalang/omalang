import {
  AUDIO_CLIP_MAX_BYTES,
  type MaterializedPlanInput,
  type PlanCandidate,
  type PlanGroup,
  type PlanLayer,
} from './planTypes';
import type { ContentIndex, LessonMeta } from '../content';
import { cachedContentIndex } from '../content';
import { locatorFromIndex } from '../courseLocator';
import { deriveCoursePath, type PathUnit } from '../pathOrder';
import { findRecommendedLesson, type PathLessonProgress } from '../pathRecommendation';
import { resolveGrammarPublication } from '../grammarCatalog';
import { MAX_SENTENCE_OBJECT_BYTES } from '../sentenceStorageDb';
import { snapshotForBuild, selectServingRelease, getReleaseFiles } from './releaseStore';
import { grammarArtifactDigest, grammarCacheKey, needsBuildQualifiedSnapshot, pageGrammarGrant, type GrammarGrant } from './grammarIdentity';
import { contentCacheName } from '../../offline-sw/contentRoute';
import { offlineDb } from './offlineDb';
import { CAP_FLOOR_BYTES, capBytes } from './capGuard';
import { remainingReservations, usageByLayer } from './ledger';
import { readOfflineSettings } from './offlineSettings';
import { PRODUCT_LANGUAGES, SUPPORTED_LANGUAGES } from '../content';
import { PRODUCT } from '../product';
import routeFamilies from '../../offline-sw/routeFamilies.json';

export const PREFETCH_BURST_BYTES = 8 * 1024 * 1024;
export const PREFETCH_MAX_ITEMS = 64;
export const DUE_WARM_CARD_LIMIT = 50;
export const DEFAULT_CONTENT_EST_BYTES = 512 * 1024;
export const DEFAULT_DOCUMENT_EST_BYTES = 8 * 1024;

export interface PlanCourseState {
  byLesson: ReadonlyMap<string, { activeWordCount: number; knownCount: number }>;
  dueNids: ReadonlySet<string>;
}

export interface RouteFamilyRow {
  family: string;
  pattern: string;
  outcome: string;
  shellPath?: string;
}

export interface PlanSources {
  /** Parsed snapshot body for a pointer path relative to /content/<lang>/, or undefined. */
  snapshot(lang: string, path: string): Promise<unknown | undefined>;
  servingRelease(lang: string): Promise<string | undefined>;
  /** The in-memory index, else the cached index file. Never the network. */
  index(lang: string, version: string | undefined): Promise<ContentIndex | undefined>;
  /** undefined when learner state can't be read without the network. */
  courseState(lang: string): Promise<PlanCourseState | undefined>;
  releaseFiles(lang: string, release: string, component: string): Promise<unknown | undefined>;
  ledgerKeys(): Promise<string[]>;
  headroomBytes(): Promise<number>;
  otherLanguages(lang: string): Promise<string[]>;
  families: readonly RouteFamilyRow[];
}

interface ResolvedLanguage {
  lang: string;
  release?: string;
  version?: string;
  releaseTag: string;
  manifest?: Record<string, unknown>;
  grammarPointer?: {
    catalog_path?: string;
    release_receipt_path?: string;
  };
  index?: ContentIndex;
  state?: PlanCourseState;
  path: LessonMeta[];
  units: PathUnit[];
  current?: LessonMeta;
  openLesson?: LessonMeta;
  sizeByUrl: Map<string, number>;
  documentBytes: number;
  summary?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return nonEmptyString(field) ? field : undefined;
}

function stripLeadingSlash(path: string): string {
  return path.startsWith('/') ? path.slice(1) : path;
}

function contentUrl(lang: string, path: string): string {
  return `/content/${lang}/${stripLeadingSlash(path)}`;
}

function chunkUrl(lang: string, version: string, subunit: string): string {
  return contentUrl(lang, `chunks/${version}/${subunit}.json`);
}

function encodeLessonId(id: unknown): string | undefined {
  if (!nonEmptyString(id)) return undefined;
  try {
    return encodeURIComponent(id);
  } catch {
    return undefined;
  }
}

async function safeSource<T>(fn: () => T | Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

function fileRowsFrom(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw) && Array.isArray(raw.files)) return raw.files;
  return [];
}

function summaryRecord(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  if (isRecord(raw.components)) return raw;
  if (isRecord(raw.files) && isRecord(raw.files.components)) return raw.files;
  return undefined;
}

function readPerDocumentBytes(summary: Record<string, unknown> | undefined): number | undefined {
  const components = summary?.components;
  if (!isRecord(components)) return undefined;
  const lessons = components.lessons;
  if (!isRecord(lessons)) return undefined;
  const documents = lessons.documents;
  if (!isRecord(documents)) return undefined;
  const bytes = documents.perDocumentBytes;
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : undefined;
}

function readAudioCase(summary: Record<string, unknown> | undefined): string | undefined {
  const components = summary?.components;
  if (!isRecord(components)) return undefined;
  const audio = components.audio;
  if (!isRecord(audio)) return undefined;
  return stringField(audio, 'case');
}

function isUsableLesson(value: unknown): value is LessonMeta {
  if (!isRecord(value)) return false;
  if (!nonEmptyString(value.id) || !nonEmptyString(value.subunit)) return false;
  if ('unit' in value && value.unit !== undefined) {
    if (typeof value.unit !== 'number' || !Number.isFinite(value.unit)) return false;
  }
  return true;
}

function isUsableLessonArray(value: unknown): value is LessonMeta[] {
  return Array.isArray(value) && value.every(isUsableLesson);
}

function isContentIndex(value: unknown): value is ContentIndex {
  if (!isRecord(value) || !nonEmptyString(value.version) || !isUsableLessonArray(value.lessons)) {
    return false;
  }
  if (value.bonus !== undefined && !isUsableLessonArray(value.bonus)) return false;
  if (value.supplemental !== undefined && !isUsableLessonArray(value.supplemental)) return false;
  return true;
}

function normalizeCourseState(raw: unknown): PlanCourseState | undefined {
  if (!isRecord(raw)) return undefined;
  const byLesson = raw.byLesson as
    | { get?: unknown; entries?: unknown; [Symbol.iterator]?: unknown }
    | undefined;
  const dueNids = raw.dueNids as { has?: unknown; [Symbol.iterator]?: unknown } | undefined;
  if (
    typeof byLesson?.get !== 'function' ||
    typeof byLesson?.entries !== 'function' ||
    typeof byLesson?.[Symbol.iterator] !== 'function'
  ) {
    return undefined;
  }
  if (typeof dueNids?.has !== 'function' || typeof dueNids?.[Symbol.iterator] !== 'function') return undefined;
  return raw as unknown as PlanCourseState;
}

function buildProgressMap(state: PlanCourseState): Record<string, PathLessonProgress> {
  const progress: Record<string, PathLessonProgress> = {};
  for (const [id, value] of state.byLesson) {
    if (typeof id !== 'string' || !isRecord(value)) continue;
    const active = value.activeWordCount;
    const known = value.knownCount;
    progress[id] = {
      activeCount: typeof active === 'number' && Number.isFinite(active) ? active : 0,
      knownCount: typeof known === 'number' && Number.isFinite(known) ? known : 0,
    };
  }
  return progress;
}

function allLessons(index: ContentIndex): LessonMeta[] {
  return [
    ...(Array.isArray(index.lessons) ? index.lessons : []),
    ...(Array.isArray(index.bonus) ? index.bonus : []),
    ...(Array.isArray(index.supplemental) ? index.supplemental : []),
  ];
}

function estimateBytes(key: string, layer: PlanLayer, resolved: ResolvedLanguage): number {
  if (layer === 'document') return resolved.documentBytes;
  if (layer === 'sentence-warm') return MAX_SENTENCE_OBJECT_BYTES;
  if (layer === 'audio') return AUDIO_CLIP_MAX_BYTES;
  return resolved.sizeByUrl.get(key) ?? DEFAULT_CONTENT_EST_BYTES;
}

function buildCoreEntries(
  lang: string,
  resolved: ResolvedLanguage,
  group: PlanGroup,
  rankBase: number,
): PlanCandidate[] {
  const out: PlanCandidate[] = [];

  const add = (key: string, layer: PlanLayer = 'content', estBytes?: number): void => {
    out.push({
      key,
      layer,
      group,
      rank: rankBase + out.length,
      lang,
      release: resolved.releaseTag,
      estBytes: estBytes ?? estimateBytes(key, layer, resolved),
    });
  };

  add('/', 'document');
  add(contentUrl(lang, 'manifest.json'));

  if (resolved.version !== undefined) {
    add(contentUrl(lang, `index.${resolved.version}.json`));
  }

  const progress=stringField(resolved.manifest,'progress_mapping');
  if(progress!==undefined) add(contentUrl(lang,progress));
  const courseGating = stringField(resolved.manifest, 'course_gating');
  if (courseGating !== undefined) add(contentUrl(lang, courseGating));

  const lakes = stringField(resolved.manifest, 'lakes');
  if (lakes !== undefined) add(contentUrl(lang, lakes));

  add(contentUrl(lang, 'pathways.v1.json'));

  const { pointerPath } = resolveGrammarPublication(lang);
  if (pointerPath !== undefined) add(pointerPath);

  if (resolved.grammarPointer?.catalog_path !== undefined) {
    add(contentUrl(lang, `grammar/${stripLeadingSlash(resolved.grammarPointer.catalog_path)}`));
  }

  if (resolved.grammarPointer?.release_receipt_path !== undefined) {
    add(contentUrl(lang, `grammar/${stripLeadingSlash(resolved.grammarPointer.release_receipt_path)}`));
  }

  const openLessonId = encodeLessonId(resolved.openLesson?.id);
  if (openLessonId !== undefined) add(`/session/${openLessonId}`, 'document');

  return out;
}

async function resolveLanguage(lang: string, sources: PlanSources): Promise<ResolvedLanguage> {
  const releaseRaw = await safeSource(() => sources.servingRelease(lang), undefined);
  const release = nonEmptyString(releaseRaw) ? releaseRaw : undefined;

  const manifestRaw = await safeSource(() => sources.snapshot(lang, 'manifest.json'), undefined);
  const manifest = isRecord(manifestRaw) ? manifestRaw : undefined;
  const manifestVersion = stringField(manifest, 'version');

  let version = release ?? manifestVersion;
  const indexRaw = await safeSource(() => sources.index(lang, version), undefined);
  let index: ContentIndex | undefined;
  try {
    index = isContentIndex(indexRaw) ? indexRaw : undefined;
    if (index !== undefined) {
      if (version !== undefined) {
        if (index.version !== version) index = undefined;
      } else {
        version = nonEmptyString(index.version) ? index.version : undefined;
        if (version === undefined) index = undefined;
      }
    }
  } catch {
    index = undefined;
  }

  const releaseTag = release ?? version ?? '';

  const sizeByUrl = new Map<string, number>();
  for (const component of ['lessons', 'grammar'] as const) {
    const raw = await safeSource(() => sources.releaseFiles(lang, releaseTag, component), undefined);
    for (const row of fileRowsFrom(raw)) {
      if (!isRecord(row)) continue;
      const path = stringField(row, 'path');
      const bytes = row.bytes;
      if (path === undefined || typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) continue;
      sizeByUrl.set(contentUrl(lang, path), bytes);
    }
  }

  const summaryRaw = await safeSource(() => sources.releaseFiles(lang, releaseTag, 'summary'), undefined);
  const summary = summaryRecord(summaryRaw);
  const documentBytes = readPerDocumentBytes(summary) ?? DEFAULT_DOCUMENT_EST_BYTES;

  const { snapshotPath } = resolveGrammarPublication(lang);
  const grammarPointerRaw = snapshotPath === undefined
    ? undefined
    : await safeSource(() => sources.snapshot(lang, snapshotPath), undefined);
  const grammarPointer = isRecord(grammarPointerRaw)
    ? {
        catalog_path: stringField(grammarPointerRaw, 'catalog_path'),
        release_receipt_path: stringField(grammarPointerRaw, 'release_receipt_path'),
      }
    : undefined;

  let state: PlanCourseState | undefined;
  let path: LessonMeta[] = [];
  let units: PathUnit[] = [];
  let current: LessonMeta | undefined;
  let openLesson: LessonMeta | undefined;

  if (index !== undefined) {
    let derived: ReturnType<typeof deriveCoursePath>;
    try {
      derived = deriveCoursePath(index.lessons);
    } catch {
      derived = { lessons: [], units: [], affectedUnits: [] };
    }

    path = derived.lessons;
    units = derived.units;

    const stateRaw = await safeSource(() => sources.courseState(lang), undefined);

    try {
      state = normalizeCourseState(stateRaw);
      if (state !== undefined) {
        current = findRecommendedLesson(path, buildProgressMap(state));
      }
    } catch {
      state = undefined;
      current = undefined;
    }

    openLesson = current ?? path[0];
  }

  return {
    lang,
    release,
    version,
    releaseTag,
    manifest,
    grammarPointer,
    index,
    state,
    path,
    units,
    current,
    openLesson,
    sizeByUrl,
    documentBytes,
    summary,
  };
}

function emptyResolvedLanguage(lang: string): ResolvedLanguage {
  return {
    lang,
    release: undefined,
    version: undefined,
    releaseTag: '',
    manifest: undefined,
    grammarPointer: undefined,
    index: undefined,
    state: undefined,
    path: [],
    units: [],
    current: undefined,
    openLesson: undefined,
    sizeByUrl: new Map(),
    documentBytes: DEFAULT_DOCUMENT_EST_BYTES,
    summary: undefined,
  };
}

async function safeResolveLanguage(lang: string, sources: PlanSources): Promise<ResolvedLanguage> {
  try {
    return await resolveLanguage(lang, sources);
  } catch {
    return emptyResolvedLanguage(lang);
  }
}

function familiesOf(sources: PlanSources): readonly RouteFamilyRow[] {
  try {
    return Array.isArray(sources.families) ? sources.families : [];
  } catch {
    return [];
  }
}

function outcomeForPath(path: string, families: readonly RouteFamilyRow[]): string | undefined {
  for (const row of families) {
    if (!isRecord(row)) continue;
    const pattern = stringField(row, 'pattern');
    if (pattern === undefined) continue;
    let matches = false;
    try {
      matches = new RegExp(pattern).test(path);
    } catch {
      matches = false;
    }
    if (matches) return stringField(row, 'outcome');
  }
  return undefined;
}

async function collectCachedKeys(sources: PlanSources): Promise<Set<string>> {
  const rawKeys = await safeSource(() => sources.ledgerKeys(), []);
  const cached = new Set<string>();
  if (!Array.isArray(rawKeys)) return cached;

  for (const raw of rawKeys) {
    const key = String(raw);
    cached.add(key);
    try {
      const url = new URL(key);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        cached.add(`${url.pathname}${url.search}`);
      }
    } catch {
      // Not a URL; the raw key is still cached.
    }
  }

  return cached;
}

export async function collectPlanInput(
  lang: string,
  sources: PlanSources = defaultPlanSources,
): Promise<MaterializedPlanInput> {
  const grants = sources === defaultPlanSources ? new Map<string, GrammarGrant | undefined>() : undefined;
  const resolve = async (course: string) => {
    if (grants && course !== 'fi') grants.set(course, await pageGrammarGrant(course));
    return safeResolveLanguage(course, sources);
  };
  const admitsGrammar = ({ key, lang: course }: PlanCandidate) => !grants || course === 'fi' ||
    !key.startsWith(`/content/${course}/grammar/`) || grants.get(course)?.current() === true;

  const main = await resolve(lang);
  const candidates: PlanCandidate[] = [
    ...buildCoreEntries(lang, main, 'core', 0).filter(admitsGrammar),
  ];

  if (main.index !== undefined) {
    const plannedChunkIds = new Set<string>();
    const families = familiesOf(sources);

    if (main.current !== undefined) {
      const currentAt = main.path.indexOf(main.current);
      const nextLessons = currentAt >= 0 ? main.path.slice(currentAt, currentAt + 2) : [];
      let rank = 0;

      for (const lesson of nextLessons) {
        const subunit = stringField(lesson, 'subunit');
        if (subunit !== undefined) {
          const key = chunkUrl(lang, main.index.version, subunit);
          candidates.push({
            key,
            layer: 'content',
            group: 'next-lesson',
            rank: rank++,
            lang,
            release: main.releaseTag,
            estBytes: estimateBytes(key, 'content', main),
          });
          plannedChunkIds.add(subunit);
        }

        const lessonId = encodeLessonId(lesson.id);
        if (lessonId === undefined) continue;

        const sessionPath = `/session/${lessonId}`;
        if (outcomeForPath(sessionPath, families) === 'D3') {
          candidates.push({
            key: sessionPath,
            layer: 'document',
            group: 'next-lesson',
            rank: rank++,
            lang,
            release: main.releaseTag,
            estBytes: main.documentBytes,
          });
        }

        const libraryPath = `/library/${lessonId}`;
        if (outcomeForPath(libraryPath, families) === 'D3') {
          candidates.push({
            key: libraryPath,
            layer: 'document',
            group: 'next-lesson',
            rank: rank++,
            lang,
            release: main.releaseTag,
            estBytes: main.documentBytes,
          });
        }
      }
    }

    if (main.state !== undefined) {
      let locator: ReturnType<typeof locatorFromIndex> | undefined;
      try {
        locator = locatorFromIndex(main.index);
      } catch {
        locator = undefined;
      }

      if (locator !== undefined) {
        let due: string[] = [];
        try {
          due = Array.from(main.state.dueNids).filter((nid): nid is string => typeof nid === 'string');
        } catch {
          due = [];
        }
        due.sort();

        const seenChunks = new Set<string>();
        const nidsWithChunks: string[] = [];
        let rank = 0;

        for (const nid of due) {
          let chunk: string | undefined;
          try {
            chunk = locator.chunkOf(nid);
          } catch {
            chunk = undefined;
          }
          if (chunk === undefined || chunk.length === 0) continue;

          nidsWithChunks.push(nid);

          if (seenChunks.has(chunk)) continue;
          seenChunks.add(chunk);

          const key = chunkUrl(lang, main.index.version, chunk);
          candidates.push({
            key,
            layer: 'content',
            group: 'due-review',
            rank: rank++,
            lang,
            release: main.releaseTag,
            estBytes: estimateBytes(key, 'content', main),
          });
          plannedChunkIds.add(chunk);
        }

        for (let i = 0; i < nidsWithChunks.length && i < DUE_WARM_CARD_LIMIT; i++) {
          candidates.push({
            key: `card:${lang}:${nidsWithChunks[i]}`,
            layer: 'sentence-warm',
            group: 'due-review',
            rank: 100000 + i,
            lang,
            release: main.releaseTag,
            estBytes: MAX_SENTENCE_OBJECT_BYTES,
          });
        }
      }
    }

    if (main.current !== undefined) {
      const currentUnit = typeof main.current.unit === 'number' && Number.isFinite(main.current.unit)
        ? main.current.unit
        : undefined;

      if (currentUnit !== undefined) {
        const seenChunks = new Set<string>();
        let rank = 0;

        for (const unitNumber of [currentUnit, currentUnit + 1, currentUnit - 1]) {
          const unit = main.units.find((candidateUnit) => candidateUnit.unit === unitNumber);
          if (unit === undefined) continue;

          for (const lesson of unit.lessons) {
            const subunit = stringField(lesson, 'subunit');
            if (subunit === undefined || seenChunks.has(subunit)) continue;
            seenChunks.add(subunit);

            const key = chunkUrl(lang, main.index.version, subunit);
            candidates.push({
              key,
              layer: 'content',
              group: 'nearby-unit',
              rank: rank++,
              lang,
              release: main.releaseTag,
              estBytes: estimateBytes(key, 'content', main),
            });
            plannedChunkIds.add(subunit);
          }
        }
      }
    }

    if (readAudioCase(main.summary) === 'C1') {
      const audioRaw = await safeSource(
        () => sources.releaseFiles(lang, main.releaseTag, 'audio'),
        undefined,
      );
      const clips = fileRowsFrom(audioRaw);
      const lessonIds = new Set<string>();

      for (const lesson of allLessons(main.index)) {
        const subunit = stringField(lesson, 'subunit');
        const lessonId = stringField(lesson, 'id');
        if (subunit !== undefined && lessonId !== undefined && plannedChunkIds.has(subunit)) {
          lessonIds.add(lessonId);
        }
      }

      let rank = 0;
      for (const clip of clips) {
        if (!isRecord(clip)) continue;
        const url = stringField(clip, 'url');
        if (url === undefined) continue;
        const clipLessons = clip.lessons;
        if (!Array.isArray(clipLessons)) continue;
        if (!clipLessons.some((id) => typeof id === 'string' && lessonIds.has(id))) continue;

        const bytes = clip.bytes;
        const estBytes = typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0
          ? bytes
          : AUDIO_CLIP_MAX_BYTES;

        candidates.push({
          key: url,
          layer: 'audio',
          group: 'audio',
          rank: rank++,
          lang,
          release: main.releaseTag,
          estBytes,
        });
      }
    }

    const otherRaw = await safeSource(() => sources.otherLanguages(lang), []);
    let otherLanguages = Array.isArray(otherRaw)
      ? otherRaw.filter((value): value is string => nonEmptyString(value))
      : [];
    otherLanguages = otherLanguages.filter((value) => value !== lang).sort();

    for (let languagePosition = 0; languagePosition < otherLanguages.length; languagePosition++) {
      const otherLang = otherLanguages[languagePosition];
      const other = await resolve(otherLang);
      const rankBase = languagePosition * 1000;
      const otherCore = buildCoreEntries(otherLang, other, 'other-language', rankBase);
      candidates.push(...otherCore.filter(admitsGrammar));

      if (other.index !== undefined && other.current !== undefined) {
        const subunit = stringField(other.current, 'subunit');
        if (subunit !== undefined) {
          const key = chunkUrl(otherLang, other.index.version, subunit);
          candidates.push({
            key,
            layer: 'content',
            group: 'other-language',
            rank: rankBase + otherCore.length,
            lang: otherLang,
            release: other.releaseTag,
            estBytes: estimateBytes(key, 'content', other),
          });
        }
      }
    }
  }

  const cachedKeys = await collectCachedKeys(sources);
  const headroomRaw = await safeSource(() => sources.headroomBytes(), 0);
  const headroomBytes =
    typeof headroomRaw === 'number' && (Number.isFinite(headroomRaw) || headroomRaw === Infinity)
      ? Math.max(0, headroomRaw)
      : 0;

  for (const candidate of candidates) {
    const grant = grants?.get(candidate.lang);
    const digest = grammarArtifactDigest(grant?.identity, candidate.key);
    if (grant?.current() && digest && typeof location !== 'undefined') {
      const key = grammarCacheKey(new URL(candidate.key, location.origin), digest);
      if (cachedKeys.has(key)) cachedKeys.add(candidate.key);
    }
  }

  return {
    candidates: candidates.filter(admitsGrammar),
    cachedKeys,
    headroomBytes,
    burstBytes: PREFETCH_BURST_BYTES,
    maxItems: PREFETCH_MAX_ITEMS,
  };
}

export const defaultPlanSources: PlanSources = {
  async snapshot(lang: string, path: string): Promise<unknown | undefined> {
    const guarded = needsBuildQualifiedSnapshot(lang, path);
    const grant = guarded ? await pageGrammarGrant(lang) : undefined;
    if (guarded && !grant) return undefined;
    const row = await snapshotForBuild(lang, path, grant?.buildId, grant?.identity);
    if (row === undefined || (grant && !grant.current())) return undefined;
    return JSON.parse(row.body.replace(/^\uFEFF/, ''));
  },

  servingRelease: selectServingRelease,

  async index(lang: string, version: string | undefined): Promise<ContentIndex | undefined> {
    const cached = cachedContentIndex(lang);
    if (cached && (version === undefined || cached.version === version)) {
      return cached;
    }

    if (version === undefined || typeof caches === 'undefined') return undefined;

    try {
      const cache = await caches.open(contentCacheName(lang));
      const path = `/content/${lang}/index.${version}.json`;
      const response = await cache.match(path);
      if (response === undefined) return undefined;
      return (await response.json()) as ContentIndex;
    } catch {
      return undefined;
    }
  },

  async courseState(lang: string): Promise<PlanCourseState | undefined> {
    if (!cachedContentIndex(lang)) return undefined;
    const { loadCourseStateSummary } = await import('../courseState');
    return loadCourseStateSummary(lang as Parameters<typeof loadCourseStateSummary>[0]);
  },

  releaseFiles: getReleaseFiles,

  async ledgerKeys(): Promise<string[]> {
    const db = await offlineDb();
    const keys = await db.getAllKeys('ledger');
    return keys.map((key) => String(key));
  },

  async headroomBytes(): Promise<number> {
    let usage: number | undefined;
    let quota: number | undefined;

    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (storage !== undefined && typeof storage.estimate === 'function') {
      try {
        const estimate = await storage.estimate();
        if (estimate !== undefined && typeof estimate.usage === 'number' && Number.isFinite(estimate.usage)) {
          usage = estimate.usage;
        }
        if (estimate !== undefined && typeof estimate.quota === 'number' && Number.isFinite(estimate.quota)) {
          quota = estimate.quota;
        }
      } catch {
        usage = undefined;
        quota = undefined;
      }
    }

    if (usage === undefined) {
      const layers = await usageByLayer();
      usage = Object.values(layers).reduce(
        (sum, value) => sum + (typeof value === 'number' && Number.isFinite(value) ? value : 0),
        0,
      );
    }

    let cap = CAP_FLOOR_BYTES;
    if (quota !== undefined) {
      const settings = await readOfflineSettings();
      cap = capBytes(quota, settings.capShare);
    }

    const reserved = await remainingReservations();
    return Math.max(0, Math.floor(cap - usage - reserved));
  },

  async otherLanguages(lang: string): Promise<string[]> {
    const out: string[] = [];
    for (const candidate of PRODUCT.id === 'omalang' ? PRODUCT_LANGUAGES : SUPPORTED_LANGUAGES) {
      if (candidate === lang) continue;
      try {
        if ((await selectServingRelease(candidate)) !== undefined) out.push(candidate);
      } catch {
        // Ignore languages whose pin cannot be read.
      }
    }
    return out;
  },

  families: routeFamilies as unknown as readonly RouteFamilyRow[],
};
