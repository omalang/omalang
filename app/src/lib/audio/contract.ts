import { audioBaseUrl } from "./flags";

export { audioBaseUrl, audioBuildEnabled } from "./flags";

export type AudioExt = "mp3" | "m4a" | "webm" | "ogg" | "wav";

export interface AudioFormat {
  ext: AudioExt;
  mime: string;
}

export interface AudioPointer {
  schema: "polku-audio-pointer-v1";
  language: string;
  release: string;
  course_version: string;
  profile: string;
  format: AudioFormat;
  kinds: string[];
  created: string;
}

export interface AudioEntry {
  n: string;
  t: string;
  c: string;
  b: number;
  d: number;
}

export interface LessonAudioManifest {
  schema: "polku-audio-lesson-v1";
  lesson: string;
  language: string;
  profile: string;
  format: AudioFormat;
  cards: AudioEntry[];
}

export type Checked<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string };

export const RUNTIME_MARKER = "polku-audio-runtime-v1";

export const EXT_MIME: Readonly<Record<AudioExt, string>> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  webm: "audio/webm",
  ogg: "audio/ogg",
  wav: "audio/wav",
};

/** Require the entire ID to match ^[A-Za-z0-9_:-]+$, then replace every ":" with ".". */
export function lessonKey(id: string): string | null {
  const match = /^[A-Za-z0-9_:-]+$/.exec(id);
  if (match === null || match[0] !== id) return null;
  return id.replace(/:/g, ".");
}

function withBase(path: string, baseUrl: string | null): string | null {
  return baseUrl ? `${baseUrl.replace(/\/+$/, "")}/${path}` : null;
}

/** An explicit base URL supports the store's injected dependencies. */
export function pointerUrl(
  lang: string,
  which: "latest" | "preview" = "latest",
  baseUrl: string | null = audioBaseUrl(),
): string | null {
  return withBase(`v1/${encodeURIComponent(lang)}/${which}.json`, baseUrl);
}

export function manifestUrl(
  lang: string,
  pointer: AudioPointer,
  lessonId: string,
  baseUrl: string | null = audioBaseUrl(),
): string | null {
  const key = lessonKey(lessonId);
  if (key === null) return null;
  return withBase(
    `v1/${encodeURIComponent(lang)}/rel/${pointer.release}/l/${key}.json`,
    baseUrl,
  );
}

export function clipUrl(
  lang: string,
  pointer: AudioPointer,
  entry: AudioEntry,
  baseUrl: string | null = audioBaseUrl(),
): string | null {
  return withBase(
    `v1/${encodeURIComponent(lang)}/c/${entry.c}.${pointer.format.ext}`,
    baseUrl,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function readFormat(value: unknown, profile: string): AudioFormat | null {
  if (
    !isRecord(value) ||
    typeof value.ext !== "string" ||
    !Object.prototype.hasOwnProperty.call(EXT_MIME, value.ext)
  ) {
    return null;
  }
  const ext = value.ext as AudioExt;
  if (value.mime !== EXT_MIME[ext]) return null;
  if (ext === "wav" && !profile.startsWith("fake-")) return null;
  return { ext, mime: EXT_MIME[ext] };
}

function failure(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

export function validatePointer(json: unknown, lang: string): Checked<AudioPointer> {
  if (!isRecord(json)) return failure("pointer must be an object");
  if (json.schema !== "polku-audio-pointer-v1") return failure("pointer schema");
  if (typeof json.language !== "string" || json.language !== lang) return failure("pointer language");
  if (!isHash(json.release)) return failure("pointer release");
  if (typeof json.course_version !== "string") return failure("pointer course_version");
  if (!isNonemptyString(json.profile)) return failure("pointer profile");
  const format = readFormat(json.format, json.profile);
  if (format === null) return failure("pointer format");
  if (!Array.isArray(json.kinds) || json.kinds.length !== 1 || json.kinds[0] !== "card") {
    return failure("pointer kinds");
  }
  if (typeof json.created !== "string") return failure("pointer created");

  return {
    ok: true,
    value: {
      schema: "polku-audio-pointer-v1",
      language: json.language,
      release: json.release,
      course_version: json.course_version,
      profile: json.profile,
      format,
      kinds: ["card"],
      created: json.created,
    },
  };
}

export function validateManifest(
  json: unknown,
  lang: string,
  lessonId: string,
  pointer: AudioPointer,
): Checked<LessonAudioManifest> {
  if (!isRecord(json)) return failure("manifest must be an object");
  if (json.schema !== "polku-audio-lesson-v1") return failure("manifest schema");
  if (typeof json.language !== "string" || json.language !== lang) return failure("manifest language");
  if (typeof json.lesson !== "string" || json.lesson !== lessonId) return failure("manifest lesson");
  if (!isNonemptyString(json.profile) || json.profile !== pointer.profile) return failure("manifest profile");
  const format = readFormat(json.format, json.profile);
  if (
    format === null ||
    format.ext !== pointer.format.ext ||
    format.mime !== pointer.format.mime
  ) {
    return failure("manifest format");
  }
  if (!Array.isArray(json.cards)) return failure("manifest cards");

  const cards: AudioEntry[] = [];
  let previous: string | null = null;
  for (const raw of json.cards as unknown[]) {
    if (!isRecord(raw)) return failure("manifest card must be an object");
    if (!isNonemptyString(raw.n)) return failure("manifest card n");
    if (previous !== null && raw.n <= previous) return failure("manifest cards must be sorted and unique");
    if (!isNonemptyString(raw.t)) return failure("manifest card t");
    if (!isHash(raw.c)) return failure("manifest card c");
    if (!isIntegerInRange(raw.b, 1, 1_048_576)) return failure("manifest card b");
    if (!isIntegerInRange(raw.d, 1, 60_000)) return failure("manifest card d");
    cards.push({ n: raw.n, t: raw.t, c: raw.c, b: raw.b, d: raw.d });
    previous = raw.n;
  }

  return {
    ok: true,
    value: {
      schema: "polku-audio-lesson-v1",
      lesson: json.lesson,
      language: json.language,
      profile: json.profile,
      format,
      cards,
    },
  };
}
