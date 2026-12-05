export interface SourceCredit {
  id: string;
  name: string;
  /** What in the app comes from it, in plain words. */
  use: string;
  /** The credit line required by the licence. */
  credit: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
  /** How the material was changed, when the licence asks for it. */
  modified?: string;
  /** Extra links (for example a GPL corresponding-source bundle). */
  links?: ReadonlyArray<{ label: string; href: string }>;
}

export const SOURCE_CREDITS: readonly SourceCredit[] = [
  {
    id: "taveli-sample",
    name: "Taveli sample lesson",
    use: "The synthetic vocabulary and example sentences included with Omalang.",
    credit: "Omalang contributors",
    sourceUrl: "/sample-pack/manifest.json",
    licence: "CC BY 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  },
];
