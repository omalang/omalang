import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { tokenize } from "./pipelineTokenize";
import type { SectionBlock, SectionPayload } from "./section";

/**
 * Resolve tokens in a Reader section using the word-form cache. Build the payload the reading
 * view needs from those results.
 */

/**
 * An embedded relation arrives as an object or as a one-element array
 * depending on how PostgREST resolves the relationship, and the generated
 * types say array. Reading it as an object alone silently produced no lemma
 * and no morphology for every token -- a section that renders but explains
 * nothing. Both shapes are accepted rather than guessed at.
 */
type Embedded<T> = T | T[] | null;

function one<T>(value: Embedded<T>): T | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

interface SurfaceRow {
  surface: string;
  realization_id: number | null;
  compound: string[][] | null;
  reader_lemmas: Embedded<{ lemma: string }>;
  reader_morphs: Embedded<{ pos: string | null; features: Record<string, unknown> }>;
}

interface RealizationRow {
  id: number;
  target: string;
  en: string[];
}

// Matches _blocks() in section.py: a short line without sentence punctuation
// reads as a heading. Presentation only -- it never affects tokenization or
// resolution, so a wrong guess costs a font size and nothing else.
function toBlocks(prose: string): SectionBlock[] {
  const blocks: SectionBlock[] = [];
  for (const line of prose.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    const heading = text.length < 60 && !/[.!?:;]$/.test(text);
    blocks.push({ k: heading ? "heading" : "paragraph", t: text });
  }
  return blocks;
}

/** PostgREST caps a URL; surfaces are fetched in chunks that stay under it. */
const LOOKUP_CHUNK = 300;

export async function buildSectionPayload({
  supabase,
  sectionId,
  language,
  prose,
}: {
  // MUST be a cookie-scoped client, so every query below runs as the signed-in
  // user and row level security does the isolation. Passing a service-role
  // client would work and would move the security boundary out of the database
  // and into this file, where a forgotten filter is a cross-account leak
  // rather than an empty result. The type cannot express that distinction --
  // only the caller can honour it.
  supabase: SupabaseClient;
  sectionId: string;
  language: string;
  prose: string;
}): Promise<SectionPayload> {
  const blocks = toBlocks(prose);

  // Offsets are per block, and the reader slices each block's own text, so the
  // walk is per block rather than over the joined prose.
  const perBlock = blocks.map((block) => tokenize(block.t));
  const wanted = new Set<string>();
  for (const tokens of perBlock) {
    for (const token of tokens) {
      if (token.kind === "word") wanted.add(token.surface);
    }
  }

  const surfaces = new Map<string, SurfaceRow>();
  const all = [...wanted];
  for (let index = 0; index < all.length; index += LOOKUP_CHUNK) {
    const chunk = all.slice(index, index + LOOKUP_CHUNK);
    const { data, error } = await supabase
      .from("reader_surfaces")
      .select(
        "surface,realization_id,compound,reader_lemmas(lemma),reader_morphs(pos,features)"
      )
      .eq("language", language)
      .in("surface", chunk);
    if (error) throw new Error(String((error as { message?: string }).message ?? error));
    for (const row of (data ?? []) as unknown as SurfaceRow[]) {
      surfaces.set(row.surface, row);
    }
  }

  const lemmas: string[] = [];
  const lemmaIndex = new Map<string, number>();
  const morphs: { p: string | null; f: Record<string, unknown> }[] = [];
  const morphIndex = new Map<string, number>();
  const realizationIds = new Set<number>();
  const tokens: number[] = [];
  const compounds: Record<string, unknown> = {};

  perBlock.forEach((blockTokens, blockNumber) => {
    for (const token of blockTokens) {
      const row = token.kind === "word" ? surfaces.get(token.surface) : undefined;
      const lexical = token.kind === "word" && Boolean(row);

      let lemmaSlot = -1;
      const lemma = one(row?.reader_lemmas ?? null)?.lemma;
      if (lemma) {
        if (!lemmaIndex.has(lemma)) {
          lemmaIndex.set(lemma, lemmas.length);
          lemmas.push(lemma);
        }
        lemmaSlot = lemmaIndex.get(lemma)!;
      }

      let morphSlot = -1;
      const morph = one(row?.reader_morphs ?? null);
      if (morph) {
        const key = JSON.stringify([morph.pos, morph.features ?? {}]);
        if (!morphIndex.has(key)) {
          morphIndex.set(key, morphs.length);
          morphs.push({
            p: morph.pos,
            f: (morph.features ?? {}) as Record<string, unknown>,
          });
        }
        morphSlot = morphIndex.get(key)!;
      }

      const realizationId = row?.realization_id ?? -1;
      if (realizationId > 0) realizationIds.add(realizationId);

      const tokenNumber = tokens.length / 7;
      if (row?.compound) {
        compounds[String(tokenNumber)] = row.compound.map((part) =>
          part.length === 1
            ? { t: part[0], r: -1 }
            : { opts: part.map((option) => ({ t: option, r: -1 })) }
        );
      }

      // Write the token row in the order expected by the Reader.
      // realization, lemma, morphology, lexical.
      tokens.push(
        blockNumber,
        token.start,
        token.length,
        realizationId,
        lemmaSlot,
        morphSlot,
        lexical ? 1 : 0
      );
    }
  });

  const realizations: Record<string, { t: string; en: string[] }> = {};
  const ids = [...realizationIds];
  for (let index = 0; index < ids.length; index += LOOKUP_CHUNK) {
    const chunk = ids.slice(index, index + LOOKUP_CHUNK);
    const { data, error } = await supabase
      .from("reader_realizations")
      .select("id,target,en")
      .eq("language", language)
      .in("id", chunk);
    if (error) throw new Error(String((error as { message?: string }).message ?? error));
    for (const row of (data ?? []) as unknown as RealizationRow[]) {
      realizations[String(row.id)] = { t: row.target, en: row.en ?? [] };
    }
  }

  const payload: SectionPayload = {
    v: 1,
    id: sectionId,
    lang: language,
    blocks,
    stride: 7,
    tokens,
    lemmas,
    morphs: morphs as SectionPayload["morphs"],
    realizations,
  };
  if (Object.keys(compounds).length > 0) {
    payload.compounds = compounds as SectionPayload["compounds"];
  }
  return payload;
}
