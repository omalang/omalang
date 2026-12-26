/**
 * Lesson 1 as a small file: the first card at once, the chosen course behind it.
 *
 * The build makes one small file per language and pins its bytes in
 * NEXT_PUBLIC_OMALANG_LESSON_ONE. This module reads and verifies that file, plans lesson 1 from it once, and keeps
 * the first card's sources out of content.ts's caches. Only Start arms the chosen course's read.
 */

import { decode, verifiedBytes } from "./alphaBinding";
import { parseGuidedCardFaces, type GuidedCardFaceTable } from "./guidedCardFace";
import { parseGuidedPack, type GuidedPack } from "./guidedPack";
import { useOwnKeys } from "./teaching";
import { applyDisplayOverrides, displayOverridesReady } from "./displayOverrides";
import { loadEventLog } from "./events";
import { PROGRESS_EVENT_TYPES } from "./progressBoundary";
import { getActiveAccountId } from "./localNamespace";
import { chooseGuidedLesson, defaultGuidedLessonChoiceDeps, type GuidedLessonChoice, type GuidedLessonChoiceDeps } from "./guidedLessonChoice";
import { guidedLessonIsFixed } from "./guidedSequence";
import { guidedBlockLesson, guidedCourseLessonId } from "./guidedLessons";
import { defaultGuidedLessonLoaders, loadGuidedLessonData, type GuidedLessonLoaders } from "./guidedLessonData";
import {
  COMPILED_LANGUAGES,
  PRODUCT_LANGUAGES,
  cachedContentIndex,
  lessonLinkLanguage,
  loadIndex,
  resolveSessionLesson,
  type ChunkFile,
  type ContentIndex,
  type LanguageCode,
} from "./content";
import { hydrateNids } from "./customLesson";
import { buildScopedMcPool } from "./distractors";
import { guidedLaunchLessonId } from "./guidedLaunchLessonId";
import { parseSessionNavigation } from "./sessionNavigation";
import { getProductDefaultLanguage } from "./product";
import { homeLearnHref } from "@/components/lakeTrail/lessonLaunch";
import { inventory } from "./simpleTreeInventory";

export interface LessonOnePin {
  file: string;
  length: number;
  sha256: string;
  version: string;
}

export interface LessonOneFile {
  language: LanguageCode;
  version: string;
  lesson_id: string;
  subunit: string;
  pack: GuidedPack;
  index: ContentIndex;
  chunk: ChunkFile;
  faces: GuidedCardFaceTable | null;
}

type GuidedChoice = Extract<GuidedLessonChoice, { kind: "guided" }>;

export interface LessonOneLaunch {
  language: LanguageCode;
  choice: GuidedChoice;
  courseReady: Promise<ContentIndex | undefined>;
  /** Starts the chosen course's read, which `courseReady` answers; the lesson page calls it once its own parts are here. */
  startCourse: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const HEX8 = /^[0-9a-f]{8}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** The compiled pin of one language, or null. Written out in full so Next inlines the value. */
export function lessonOnePin(language: string): LessonOnePin | null {
  const text = process.env.NEXT_PUBLIC_OMALANG_LESSON_ONE;
  if (text === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Object.hasOwn(parsed, language)) return null;
  const entry = parsed[language];
  if (!isRecord(entry)) return null;
  const keys = Object.keys(entry);
  if (keys.length !== 4 || !["file", "length", "sha256", "version"].every((key) => Object.hasOwn(entry, key))) return null;
  const { file, length, sha256, version } = entry;
  if (typeof version !== "string" || !HEX8.test(version)) return null;
  if (typeof file !== "string" || file !== language + "." + version + ".json") return null;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length <= 0) return null;
  if (typeof sha256 !== "string" || !HEX64.test(sha256)) return null;
  return { file, length, sha256, version };
}

const loaded = new Map<LanguageCode, Promise<LessonOneFile | null>>();
const warned = new Set<string>();

function refuse(language: string, code: string): null {
  const key = `${language}:${code}`;
  if (!warned.has(key)) {
    warned.add(key);
    console.warn(`Lesson one is off for ${language}: ${code}.`);
  }
  return null;
}

interface LoadOutcome {
  file: LessonOneFile | null;
  transient: boolean;
}

async function loadOne(language: LanguageCode, priority: "high" | "low" | "auto"): Promise<LoadOutcome> {
  let stage = "no-pin";
  let transient = false;
  try {
    const pin = lessonOnePin(language);
    if (!pin) return { file: refuse(language, "no-pin"), transient };
    stage = "no-course";
    let auth;
    try {
      auth = inventory(language);
    } catch {
      return { file: refuse(language, "no-course"), transient };
    }
    if (!auth) return { file: refuse(language, "no-course"), transient };
    stage = "version";
    if (pin.version !== auth.version) return { file: refuse(language, "version"), transient };
    stage = "bytes";
    let bytes: ArrayBuffer;
    try {
      const url = new URL("lesson-one/" + pin.file, location.origin).href;
      const response = await fetch(url, { priority });
      bytes = await verifiedBytes(response, { path: url, length: pin.length, sha256: pin.sha256 });
    } catch {
      transient = true;
      return { file: refuse(language, "bytes"), transient };
    }
    let raw: unknown;
    try {
      raw = decode(bytes);
    } catch {
      return { file: refuse(language, "bytes"), transient };
    }
    if (!isRecord(raw)) return { file: refuse(language, "pack"), transient };
    stage = "pack";
    const pack = parseGuidedPack(raw.pack, { firstLesson: true });
    stage = "faces";
    const faces = raw.faces === null ? null : parseGuidedCardFaces(raw.faces);
    stage = "keys";
    const index = raw.index as ContentIndex;
    const chunk = raw.chunk as ChunkFile;
    useOwnKeys(index);
    // Show the edits this device already has and keep the chunk so edits that come later reach it too.
    // The request for them waits until Start arms lesson 1 (armLessonOne).
    applyDisplayOverrides(language, chunk);
    return {
      file: {
        language,
        version: raw.version as string,
        lesson_id: raw.lesson_id as string,
        subunit: raw.subunit as string,
        pack,
        index,
        chunk,
        faces,
      },
      transient,
    };
  } catch {
    return { file: refuse(language, stage), transient };
  }
}

/**
 * Load and verify one language's lesson-one file. Kept per language for the page; never throws. A failed bytes
 * read is not kept (the next call fetches again); the warning is given once per language and code.
 */
export function loadLessonOne(
  language: LanguageCode,
  priority: "high" | "low" | "auto" = "auto",
): Promise<LessonOneFile | null> {
  const existing = loaded.get(language);
  if (existing) return existing;
  let promise!: Promise<LessonOneFile | null>;
  promise = loadOne(language, priority).then(({ file, transient }) => {
    if (file === null && transient && loaded.get(language) === promise) loaded.delete(language);
    return file;
  });
  loaded.set(language, promise);
  return promise;
}

/** Starts loading every pinned language at once; the first (or the product's default) at high priority. */
export function prefetchLessonOnes(first?: LanguageCode): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const languages = PRODUCT_LANGUAGES.filter((language) => lessonOnePin(language) !== null);
  if (languages.length === 0) return Promise.resolve();
  let firstLanguage = first;
  if (firstLanguage === undefined) {
    try {
      firstLanguage = getProductDefaultLanguage(COMPILED_LANGUAGES);
    } catch {
      firstLanguage = languages[0];
    }
  }
  const loads = languages.map((language) =>
    loadLessonOne(language, language === firstLanguage ? "high" : "low").catch(() => null));
  return Promise.all(loads).then(() => undefined);
}

/** Anybody with progress (any language) waits for the whole course; a reset counts as progress. */
export async function lessonOneAllowed(language: LanguageCode): Promise<boolean> {
  void language;
  try {
    const log = await loadEventLog();
    if (log.progressResets.length > 0) return false;
    return !log.all.some((event) => PROGRESS_EVENT_TYPES[event.type] === true);
  } catch {
    return false;
  }
}

/** The lesson choice's sources for lesson 1 from its own file: no course index or chunk request of its own. */
export function lessonOneDeps(file: LessonOneFile): GuidedLessonChoiceDeps {
  const chunkOf = (subunit: string): Promise<ChunkFile> =>
    subunit === file.subunit ? Promise.resolve(file.chunk) : Promise.reject(new Error("Lesson one has no chunk " + subunit));
  const loaders: GuidedLessonLoaders = {
    ...defaultGuidedLessonLoaders,
    loadIndex: async () => file.index,
    resolveLesson: (index, id) => resolveSessionLesson(index, id, chunkOf),
    hydrate: (index, ids, notions) => hydrateNids(index, ids, chunkOf, notions),
    mcPool: (index, id) => buildScopedMcPool(index, id, chunkOf),
    faces: async () => file.faces,
  };
  return {
    ...defaultGuidedLessonChoiceDeps,
    loadPack: async () => file.pack,
    contentVersion: async () => file.version,
    v1Failed: () => false,
    blockLesson: async (language, id) => guidedBlockLesson(file.index.lessons, language, id),
    loadData: (language, lesson, pack) => loadGuidedLessonData(language, lesson, loaders, pack),
  };
}

const readyOnes = new Map<string, { href: string; choice: GuidedChoice }>();
const readyKey = (accountId: string, language: LanguageCode) => accountId + "|" + language;

/** Plans lesson 1 from its file once per account and language; keeps the guided fixed choice for Start. */
export async function prepareLessonOne(language: LanguageCode): Promise<{ href: string } | null> {
  const accountId = getActiveAccountId();
  if (!(await lessonOneAllowed(language))) return null;
  if (getActiveAccountId() !== accountId) return null;
  const ready = readyOnes.get(readyKey(accountId, language));
  if (ready) return { href: ready.href };
  const file = await loadLessonOne(language);
  if (!file) return null;
  if (getActiveAccountId() !== accountId) return null;
  let choice: GuidedLessonChoice;
  try {
    choice = await chooseGuidedLesson(language, file.lesson_id, { mode: "learn", scope: null }, lessonOneDeps(file));
  } catch {
    return null;
  }
  if (getActiveAccountId() !== accountId) return null;
  if (choice.kind !== "guided" || !guidedLessonIsFixed(choice.lesson)) return null;
  const href = homeLearnHref({ lessonId: file.lesson_id, pathwayId: "foundations" });
  if (!href) return null;
  if (getActiveAccountId() !== accountId) return null;
  readyOnes.set(readyKey(accountId, language), { href, choice });
  return { href };
}

const chosenCourses = new Map<LanguageCode, Promise<ContentIndex | undefined>>();

/** The chosen course's read, started only behind Start; once per language. */
export function startChosenCourse(language: LanguageCode): Promise<ContentIndex | undefined> {
  const existing = chosenCourses.get(language);
  if (existing) return existing;
  const promise = loadIndex(language).catch(() => undefined);
  chosenCourses.set(language, promise);
  return promise;
}

let armed: {
  accountId: string;
  language: LanguageCode;
  choice: GuidedChoice;
  courseReady: Promise<ContentIndex | undefined>;
  startCourse: () => void;
} | null = null;

/**
 * Arms the kept lesson-1 choice for the active account. The chosen course's read waits for the lesson page: sent at the
 * tap, its 2.4 MB can leave together with the page's last small parts and hold up the first card.
 */
export function armLessonOne(language: LanguageCode): void {
  const accountId = getActiveAccountId();
  const ready = readyOnes.get(readyKey(accountId, language));
  if (!ready) return;
  void displayOverridesReady(language);
  let startCourse = () => {};
  const courseReady = new Promise<ContentIndex | undefined>((resolve) => {
    startCourse = () => resolve(startChosenCourse(language));
  });
  armed = { accountId, language, choice: ready.choice, courseReady, startCourse };
}

/**
 * The armed lesson-1 launch for a session address, or null. Once the chosen course is in memory (or for any other
 * launch), the page takes today's way.
 */
export function takeLessonOneLaunch(
  pageId: string,
  params: Pick<URLSearchParams, "get" | "getAll">,
): LessonOneLaunch | null {
  if (!armed) return null;
  if (armed.accountId !== getActiveAccountId()) return null;
  if (lessonLinkLanguage(pageId) !== armed.language) return null;
  if (guidedCourseLessonId(armed.language, guidedLaunchLessonId(pageId, params)) !== armed.choice.lesson.foundationsLessonId) {
    return null;
  }
  const navigation = parseSessionNavigation(params);
  if (navigation.mode === "review" || navigation.scope === "practice") return null;
  for (const name of ["pattern", "checked-card", "guided-prerequisite", "lesson"]) {
    if (params.get(name) !== null) return null;
  }
  if (cachedContentIndex(armed.language) !== undefined) return null;
  return { language: armed.language, choice: armed.choice, courseReady: armed.courseReady, startCourse: armed.startCourse };
}
