import { checkQuery } from "./verification";
import type { SupabaseClient } from "@supabase/supabase-js";
import { tokenize } from "./pipelineTokenize";
import type { SectionBlock, SectionPayload } from "./section";

/**
 * Build a section payload from prose plus the forms cache in Postgres.
 *
 * This is the request-time twin of the section compiler. The pipeline
 * resolves with Voikko against a large local database; neither exists in this
 * runtime, so resolution here is a lookup: tokenize, fetch the surfaces, and
 * assemble. That works because the cache already holds the answer for most
 * Finnish token mass.
 *
 * A surface the cache has never seen resolves to nothing rather than blocking
 * the page. It renders as an unanalysable word -- honest, and better than
 * failing to serve the section at all. The pipeline can always be run over the
 * document later to warm those entries.
 *
 * The output shape is identical to a static section, so SectionReader cannot
 * tell the two apart.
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
  realization_target: string | null;
  realization_en: string[] | null;
}

// Matches the section compiler's block rule: a short line without sentence
// punctuation reads as a heading. Presentation only -- it never affects
// tokenization or resolution, so a wrong guess costs a font size and nothing else.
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

const LOOKUP_CHUNK = 2500;

export async function buildSectionPayload({
  supabase,
  sectionId,
  language,
  prose,
  signal = new AbortController().signal,
}: {
  // MUST be a caller-scoped client, so every query below runs as the signed-in
  // user and row level security does the isolation. Passing a service-role
  // client would work and would move the security boundary out of the database
  // and into this file, where a forgotten filter is a cross-account leak
  // rather than an empty result. The type cannot express that distinction --
  // only the caller can honour it.
  supabase: SupabaseClient;
  sectionId: string;
  language: string;
  prose: string;
  signal?: AbortSignal;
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
    signal.throwIfAborted();
    const { data, error, status } = await supabase
      .rpc("reader_surface_matches_v1", {
        p_language: language,
        p_surfaces: chunk,
      })
      .abortSignal(signal);
    checkQuery(error, signal, status);
    if (!Array.isArray(data)) throw new Error("Reader unavailable");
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
          part.length === 1 ? { t: part[0], r: -1 } : { opts: part.map((option) => ({ t: option, r: -1 })) },
        );
      }

      // Seven columns, same order as the pipeline: block, start, length,
      // realization, lemma, morphology, lexical.
      tokens.push(
        blockNumber,
        token.start,
        token.length,
        realizationId,
        lemmaSlot,
        morphSlot,
        lexical ? 1 : 0,
      );
    }
  });

  const realizations: Record<string, { t: string; en: string[] }> = {};
  for (const row of surfaces.values()) {
    const id = row.realization_id;
    if (id && realizationIds.has(id) && row.realization_target != null && !realizations[id]) {
      realizations[id] = { t: row.realization_target, en: row.realization_en ?? [] };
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
