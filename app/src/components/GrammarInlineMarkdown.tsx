/**
 * Inline Markdown for grammar explanation prose.
 *
 * Authoring uses a restricted Markdown subset; emphasis is rendered as real
 * elements instead of raw asterisks. No HTML is accepted or injected.
 */

import type { ReactNode } from "react";
import { GrammarProse } from "./GrammarProse";
export { parseInlineMarkdown, type InlineMarkdownToken } from "./GrammarProse";
import type { GrammarSurfaceLink } from "../lib/grammarExercises";
import { GrammarCardLookupButton } from "./GrammarCardPreview";

interface AuthoredLink {
  surface: string;
  cardId: string;
}

function normalized(value: string, language?: string): string {
  return value.normalize("NFC").toLocaleLowerCase(language ?? "fi");
}

function authoredLinkMap(links: readonly GrammarSurfaceLink[], language?: string): Map<string, AuthoredLink | null> {
  const grouped = new Map<string, AuthoredLink[]>();
  for (const link of links) {
    if (!link.surface || !link.cardId) continue;
    const key = normalized(link.surface, language);
    const entries = grouped.get(key) ?? [];
    if (!entries.some((entry) => entry.cardId === link.cardId)) {
      entries.push({ surface: link.surface, cardId: link.cardId });
    }
    grouped.set(key, entries);
  }
  return new Map(
    [...grouped.entries()].map(([key, entries]) => [key, entries.length === 1 ? entries[0] : null]),
  );
}

function isWordCharacter(value: string | undefined): boolean {
  return value !== undefined && /[\p{L}\p{M}\p{N}_]/u.test(value);
}

function hasWordBoundaries(text: readonly string[], start: number, end: number, surface: string): boolean {
  const surfaceScalars = Array.from(surface);
  if (isWordCharacter(surfaceScalars[0]) && isWordCharacter(text[start - 1])) return false;
  if (isWordCharacter(surfaceScalars[surfaceScalars.length - 1]) && isWordCharacter(text[end])) return false;
  return true;
}

interface SurfaceMatch {
  length: number;
  link: AuthoredLink;
}

function matchSurfaceAt(
  text: readonly string[],
  start: number,
  surfaces: readonly { key: string; link: AuthoredLink }[],
  language: string,
): SurfaceMatch | undefined {
  for (const candidate of surfaces) {
    const expectedLength = Array.from(candidate.link.surface).length;
    // NFC can collapse a decomposed sequence or expand a case-folded scalar;
    // compare normalized candidates while retaining the source scalar count.
    for (let length = Math.max(1, expectedLength - 1); length <= expectedLength + 4; length += 1) {
      const end = Math.min(text.length, start + length);
      if (end <= start) continue;
      const value = text.slice(start, end).join("");
      if (
        normalized(value, language) === candidate.key &&
        hasWordBoundaries(text, start, end, candidate.link.surface)
      ) {
        return { length: end - start, link: candidate.link };
      }
    }
  }
  return undefined;
}

/**
 * Link only surfaces declared by the grammar author. Matching is
 * case-insensitive so sentence-initial words still use their authored link;
 * the rendered text remains byte-for-byte unchanged.
 */
function linkedText(
  text: string,
  links: readonly GrammarSurfaceLink[] | undefined,
  keyPrefix: string,
  language?: string,
): ReactNode[] {
  if (!links?.length) return [text];
  const linkMap = authoredLinkMap(links, language);
  const surfaces = [...linkMap.entries()]
    .filter(([, link]) => link !== null)
    .map(([key, link]) => ({ key, link: link as AuthoredLink }))
    .sort((left, right) => right.key.length - left.key.length);
  if (!surfaces.length) return [text];

  const output: ReactNode[] = [];
  const scalars = Array.from(text);
  let cursor = 0;
  let keyIndex = 0;
  while (cursor < scalars.length) {
    const match = matchSurfaceAt(scalars, cursor, surfaces, language ?? "fi");
    if (!match) {
      output.push(scalars[cursor]);
      cursor += 1;
      continue;
    }
    const visible = scalars.slice(cursor, cursor + match.length).join("");
    output.push(
      <GrammarCardLookupButton
        key={`${keyPrefix}-lookup-${keyIndex++}`}
        cardId={match.link.cardId}
        label={visible}
      />,
    );
    cursor += match.length;
  }
  return output;
}

export function InlineMarkdown({
  text,
  links,
  language = "fi",
}: {
  text: string;
  links?: readonly GrammarSurfaceLink[];
  language?: string;
}): ReactNode {
  return <GrammarProse text={text} renderToken={(value, key) => linkedText(value, links, key, language)} />;
}
