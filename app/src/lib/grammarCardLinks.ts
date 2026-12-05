/**
 * E09 card-link audit: every displayed target-language surface must have a
 * usable realization card link.
 *
 * Covers explanation links, prompts, options including the wrong ones,
 * feedback and supplied chunks, plus every word token of every exercise
 * sentence. The audit is deterministic and returns named identities so tests
 * can assert positive counts instead of emptiness.
 */

import { isValidCardId } from "./grammarContracts";
import type { GrammarCatalog } from "./grammarCatalog";

export interface GrammarCardLinkAudit {
  errors: string[];
  checked: number;
  sentenceTokens: number;
  options: number;
  explanationLinks: number;
  suppliedTokens: number;
  surfaceLinks: number;
}

const WORD_RE = /[\p{L}\p{M}\p{N}]+(?:[-'’\u2010][\p{L}\p{M}\p{N}]+)*/gu;

function words(value: string): string[] {
  return value.match(WORD_RE) ?? [];
}

export function auditGrammarCardLinks(catalog: GrammarCatalog): GrammarCardLinkAudit {
  const audit: GrammarCardLinkAudit = {
    errors: [],
    checked: 0,
    sentenceTokens: 0,
    options: 0,
    explanationLinks: 0,
    suppliedTokens: 0,
    surfaceLinks: 0,
  };
  const linkFor = (surface: string): string | undefined => catalog.cardLinks[surface.toLocaleLowerCase("fi")]?.[0];

  for (const surface of Object.keys(catalog.cardLinks)) {
    const cards = catalog.cardLinks[surface];
    audit.surfaceLinks += 1;
    if (!cards.length || cards.some((card) => !isValidCardId(card))) {
      audit.errors.push(`card link ${surface}: not a realization card id`);
    }
  }

  for (const [sentenceId, sentence] of Object.entries(catalog.sentences)) {
    for (const token of sentence.tokens) {
      if (!token.requiresCard || token.tokenKind === "punctuation") continue;
      audit.sentenceTokens += 1;
      audit.checked += 1;
      if (!token.cardId || !isValidCardId(token.cardId)) {
        audit.errors.push(`${sentenceId}#${token.tokenIndex} ${token.displaySurface}: missing card link`);
      } else if (!linkFor(token.displaySurface)) {
        audit.errors.push(`${sentenceId}#${token.tokenIndex} ${token.displaySurface}: card link is not registered`);
      }
    }
  }

  for (const [instanceId, instance] of Object.entries(catalog.exerciseInstances)) {
    for (const option of instance.options ?? []) {
      const target = option.language === undefined || option.language === catalog.language;
      if (!target) continue;
      audit.options += 1;
      audit.checked += 1;
      if (!option.cardId || !isValidCardId(option.cardId)) {
        audit.errors.push(`${instanceId} option ${option.optionId} ${option.label}: missing card link`);
      }
    }
    for (const link of instance.prompt.links ?? []) {
      audit.checked += 1;
      if (!isValidCardId(link.cardId)) {
        audit.errors.push(`${instanceId} prompt link ${link.surface}: not a realization card id`);
      }
    }
    if (instance.prompt.language === catalog.language) {
      for (const word of words(instance.prompt.text)) {
        audit.checked += 1;
        if (!linkFor(word) && !instance.prompt.links?.some((link) => link.surface === word)) {
          audit.errors.push(`${instanceId} prompt ${word}: missing card link`);
        }
      }
    }
    for (const link of instance.feedback.links ?? []) {
      audit.checked += 1;
      if (!isValidCardId(link.cardId)) {
        audit.errors.push(`${instanceId} feedback link ${link.surface}: not a realization card id`);
      }
    }
    const correction = instance.feedback.correction;
    if (correction) {
      for (const word of words(correction)) {
        audit.checked += 1;
        if (!linkFor(word) && !instance.feedback.links?.some((link) => link.surface === word)) {
          audit.errors.push(`${instanceId} feedback ${word}: missing card link`);
        }
      }
    }
  }

  for (const concept of catalog.concepts) {
    for (const facet of concept.explanation.facets) {
      const screens = facet.screens.join(" ").toLocaleLowerCase("fi");
      for (const link of facet.links) {
        audit.explanationLinks += 1;
        audit.checked += 1;
        if (!isValidCardId(link.cardId)) {
          audit.errors.push(`${concept.conceptId}#${facet.anchor} link ${link.surface}: not a realization card id`);
        } else if (!screens.includes(link.surface.toLocaleLowerCase("fi"))) {
          audit.errors.push(`${concept.conceptId}#${facet.anchor} link ${link.surface}: surface is not displayed`);
        } else if (!linkFor(link.surface)) {
          audit.errors.push(`${concept.conceptId}#${facet.anchor} link ${link.surface}: card link is not registered`);
        }
      }
    }
  }

  for (const chunk of catalog.suppliedChunks) {
    for (const token of chunk.tokens) {
      audit.suppliedTokens += 1;
      audit.checked += 1;
      if (!isValidCardId(token.cardId)) {
        audit.errors.push(`${chunk.chunkId} supplied ${token.surface}: not a realization card id`);
      } else if (!linkFor(token.surface)) {
        audit.errors.push(`${chunk.chunkId} supplied ${token.surface}: card link is not registered`);
      }
    }
  }

  return audit;
}
