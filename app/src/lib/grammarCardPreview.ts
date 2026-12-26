import {
  buildNidLocationMap,
  type NidLocation,
} from "./customLesson";
import {
  loadChunk,
  loadIndex,
  type ChunkFile,
  type LanguageCode,
  type LessonMember,
} from "./content";

export interface GrammarCardPreviewLoaders {
  loadIndex: (language: LanguageCode) => Promise<Parameters<typeof buildNidLocationMap>[0]>;
  loadChunk: (language: LanguageCode, subunit: string) => Promise<ChunkFile>;
}

const defaultLoaders: GrammarCardPreviewLoaders = {
  loadIndex,
  loadChunk,
};

/**
 * Resolve one grammar card through the compiled content index and its owning
 * chunk. The final member identity check is deliberate: a stale index or a
 * malformed chunk must never silently show a different card.
 */
export async function resolveGrammarCard(
  language: LanguageCode,
  cardId: string,
  loaders: GrammarCardPreviewLoaders = defaultLoaders
): Promise<LessonMember> {
  if (cardId.trim() === "") throw new Error("A card id is required");

  const index = await loaders.loadIndex(language);
  const location: NidLocation | undefined = buildNidLocationMap(index).get(cardId);
  if (!location) throw new Error(`Card ${cardId} was not found in the content index`);

  const chunk = await loaders.loadChunk(language, location.meta.subunit);
  const members = chunk.lessons[location.meta.id];
  const member = members?.find((candidate) => candidate.nid === cardId);
  if (!member) throw new Error(`Card ${cardId} was not found in its content chunk`);
  return member;
}
