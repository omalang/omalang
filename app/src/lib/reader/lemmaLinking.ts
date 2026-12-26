import {
  compareFrequency,
  matchSurfaceForms,
  type SurfaceFormIndex,
  type SurfaceNotionMatch,
} from "./surfaceIndex";

export interface AnalyzerResult {
  token: string;
  lemmas: string[];
}

export type LemmaAnalyzer = (
  tokens: readonly string[]
) => Promise<AnalyzerResult[]>;

export interface ReaderLinkToken {
  id: string;
  surface: string;
}

export type ReaderLemmaMatch = SurfaceNotionMatch & {
  analyzer?: "voikko";
  /** The other cards of this form, in order: only when a card's second or third line gives the form. */
  others?: readonly SurfaceNotionMatch[];
};

export interface LemmaLinkingOptions {
  enabled: boolean;
  analyzer: LemmaAnalyzer;
}

function normalizeLemma(value: string): string {
  return value.normalize("NFC").trim().toLocaleLowerCase("fi-FI");
}

function buildLemmaInventory(
  index: SurfaceFormIndex
): Map<string, SurfaceNotionMatch> {
  const inventory = new Map<string, SurfaceNotionMatch>();
  for (const matches of index.values()) {
    for (const match of matches) {
      const lemma = normalizeLemma(match.lemma);
      if (lemma && !inventory.has(lemma)) inventory.set(lemma, match);
    }
  }
  return inventory;
}

function pickInventoryMatch(
  lemmas: readonly string[],
  inventory: ReadonlyMap<string, SurfaceNotionMatch>
): ReaderLemmaMatch | undefined {
  // Among the analyser's lemmas that the course teaches, prefer the more
  // frequent word; "torilta" is both tori (market, sg) and tora (quarrel, pl),
  // and alphabetical order used to pick the rare one.
  const candidates = [...new Set(lemmas.map(normalizeLemma))]
    .filter((lemma) => inventory.has(lemma))
    .sort(
      (left, right) =>
        compareFrequency(inventory.get(left)!, inventory.get(right)!) ||
        left.length - right.length ||
        left.localeCompare(right, "fi-FI")
    );
  const match = candidates[0] ? inventory.get(candidates[0]) : undefined;
  return match ? { ...match, analyzer: "voikko" } : undefined;
}

/**
 * Preserve exact course-form links and use morphology only to extend recall.
 * Analyzer output never becomes a link unless its lemma exists in the course.
 */
export async function linkReaderTokens(
  tokens: readonly ReaderLinkToken[],
  index: SurfaceFormIndex,
  options: LemmaLinkingOptions
): Promise<Map<string, ReaderLemmaMatch>> {
  const exactStarted = performance.now();
  const links = new Map<string, ReaderLemmaMatch>();
  const misses: ReaderLinkToken[] = [];

  for (const token of tokens) {
    const matches = matchSurfaceForms(index, token.surface);
    const [exact, ...others] = matches;
    if (!exact) misses.push(token);
    else links.set(token.id, others.length > 0 && matches.some((match) => match.laterLine) ? { ...exact, others } : exact);
  }

  const exactMs = performance.now() - exactStarted;
  if (!options.enabled || misses.length === 0) return links;

  const surfaces = [...new Set(misses.map((token) => token.surface))];
  const analyses = await options.analyzer(surfaces);
  const lemmasBySurface = new Map(
    analyses.map((analysis) => [analysis.token, analysis.lemmas] as const)
  );
  const mergeStarted = performance.now();
  const inventory = buildLemmaInventory(index);

  for (const token of misses) {
    const match = pickInventoryMatch(
      lemmasBySurface.get(token.surface) ?? [],
      inventory
    );
    if (match) links.set(token.id, match);
  }

  if (process.env.NODE_ENV === "development") {
    console.debug(
      `[reader:voikko] mainExact=${exactMs.toFixed(1)}ms ` +
        `mainMerge=${(performance.now() - mergeStarted).toFixed(1)}ms ` +
        `linked=${links.size}`
    );
  }
  return links;
}
