"use client";

import { useEffect, useMemo, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import {
  knownGrammarTopicCount,
  lakeContent,
  needsLakeContent,
  readGrammarTopicCount,
  type LakeContent,
} from "@/lib/lakePromises";
import { PRODUCT } from "@/lib/product";
import { isReaderEnabled } from "@/lib/reader/flag";

/**
 * What this language has to open, for lines that name these unlocks (Paja
 * 521). The grammar catalogue is read only when they name Grammar and the
 * language is not overridden; until it answers, Grammar is pending and a
 * line naming it waits. Swedish promises Grammar without that read. Grammar
 * is promised only where the product has it (the owner's preview of it is
 * no promise).
 */
export function useLakeContent(lang: LanguageCode | null, unlocks: readonly string[]): LakeContent {
  const grammarEnabled = PRODUCT.flags.grammar;
  const readerEnabled = isReaderEnabled();
  const needed = grammarEnabled && lang !== null && needsLakeContent(unlocks, lang);
  const [read, setRead] = useState<{ lang: string; count: number | null } | null>(null);
  useEffect(() => {
    if (!needed || !lang) return;
    let active = true;
    void readGrammarTopicCount(lang).then((count) => {
      if (active) setRead({ lang, count });
    });
    return () => {
      active = false;
    };
  }, [lang, needed]);
  const known = lang ? knownGrammarTopicCount(lang) : undefined;
  const grammarTopics = read && read.lang === lang ? read.count : known;
  return useMemo(
    () => lakeContent({ lang: lang ?? undefined, grammarEnabled, readerEnabled, grammarTopics }),
    [lang, grammarEnabled, readerEnabled, grammarTopics]
  );
}
