import type { SchedulerCardSnapshot } from "../scheduler";
import { documentIdOf, type DocumentManifest } from "./documentManifest";
import { admitsReaderLanguage } from "./language";
import { readToken, tokenCount, type SectionPayload } from "./section";

const CIVIC_LANGUAGES: ReadonlyMap<string, "fi" | "sv"> = new Map([
  ["infofinland", "fi"],
  ["yhteiskunta-fi", "fi"],
  ["yhteiskunta-sv", "sv"],
]);

export function civicLanguage(
  sectionId: string | null,
  section: SectionPayload | null,
  manifest: DocumentManifest | null,
  navIndex: number
): "fi" | "sv" | null {
  if (!sectionId || section?.id !== sectionId || !manifest) return null;
  const documentId = documentIdOf(sectionId);
  if (!documentId || manifest.id !== documentId) return null;
  const lang = CIVIC_LANGUAGES.get(documentId);
  if (!lang || section.lang !== lang || manifest.lang !== lang || !admitsReaderLanguage(lang)) return null;
  if (!Number.isInteger(navIndex) || navIndex < 0 || !Array.isArray(manifest.sections)) return null;
  return manifest.sections[navIndex]?.id === sectionId ? lang : null;
}

export function sectionCardIds(section: SectionPayload) {
  const direct = new Set<string>();
  const total = tokenCount(section);
  for (let index = 0; index < total; index += 1) {
    const token = readToken(section, index);
    if (token.lexical && token.realizationId !== null) direct.add(String(token.realizationId));
  }
  // Ambiguity and compound options still need scheduler colours.
  const requested = new Set(Object.keys(section.realizations));
  for (const nid of direct) requested.add(nid);
  return { direct: [...direct], requested: [...requested] };
}

export function cardedIds(direct: readonly string[], membership: ReadonlySet<string>) {
  return direct.filter((nid) => membership.has(nid));
}

type CardLabels = ReadonlyMap<string, Pick<SchedulerCardSnapshot, "label">>;

export function allCardedKnown(ids: readonly string[], cards: CardLabels): boolean {
  return ids.length > 0 && ids.every((nid) => cards.get(nid)?.label === "known");
}

/** Pending and excluded sections have no verdict, including during route changes. */
export function sectionReadiness(
  language: "fi" | "sv" | null,
  section: SectionPayload | null,
  knowledge: "loading" | "ready" | "unavailable",
  membership: { section: SectionPayload; ids: readonly string[] } | null,
  snapshots: { section: SectionPayload; cards: CardLabels } | null
): boolean | undefined {
  if (!language || !section || knowledge !== "ready" ||
      membership?.section !== section || snapshots?.section !== section) return undefined;
  return allCardedKnown(membership.ids, snapshots.cards);
}
