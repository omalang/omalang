import {
  displayTarget,
  findLessonMeta,
  type ContentIndex,
  type LessonMember,
} from "../content";
import type { AudioEntry, LessonAudioManifest } from "./contract";

export function audioKey(lang: string, member: LessonMember): string {
  return `${lang}\u0000${member.nid}\u0000${displayTarget(member, lang)}`;
}

export interface CardLessonResolver {
  lessonFor(sessionId: string, nid: string): string | null;
}

const resolvers = new WeakMap<ContentIndex, CardLessonResolver>();

export function cardLessonResolver(index: ContentIndex): CardLessonResolver {
  const cached = resolvers.get(index);
  if (cached) return cached;

  // Preserve canonical index order, as buildNidLocationMap does.
  const firstLessons = new Map<string, string>();
  for (const meta of [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ]) {
    for (const [nid] of meta.m) {
      if (!firstLessons.has(nid)) firstLessons.set(nid, meta.id);
    }
  }

  const resolver: CardLessonResolver = {
    lessonFor(sessionId: string, nid: string): string | null {
      const ownLesson = findLessonMeta(index, sessionId);
      if (ownLesson?.m.some((triple) => triple[0] === nid)) {
        return ownLesson.id;
      }
      return firstLessons.get(nid) ?? null;
    },
  };
  resolvers.set(index, resolver);
  return resolver;
}

export function matchEntry(
  m: LessonAudioManifest,
  member: LessonMember,
  lang: string,
): AudioEntry | null {
  const target = displayTarget(member, lang);
  return m.cards.find((entry) => entry.n === member.nid && entry.t === target) ?? null;
}
