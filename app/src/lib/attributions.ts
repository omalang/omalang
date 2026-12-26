import { OMALANG_SAMPLE_BUILD } from "./product";
import sampleManifest from "../../public/sample-pack/manifest.json";

/**
 * Sources and credits shown on /attributions.
 */
export const LANGUAGES = { fi: "Finnish", sv: "Swedish" } as const;
export const PARTS = {
  words: "Words",
  sentences: "Sentences",
  grammar: "Grammar",
  themes: "Themes",
  app: "Program",
  reader: "Reader",
} as const;

export const OWN_CREDIT = "Omalang";
interface OwnPart {
  name: string;
  usedIn: readonly (keyof typeof PARTS)[];
  licence: string;
  licenceUrl: string;
}
const ALL_OWN_PARTS: readonly OwnPart[] = [
  {
    name: "Practice sentences and their translations",
    usedIn: ["sentences"],
    licence: "CC BY 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  },
  {
    name: "Word files: words, meanings, forms",
    usedIn: ["words"],
    licence: "CC BY-SA 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
  {
    name: "Grammar lessons, themes and lesson order",
    usedIn: ["grammar", "themes"],
    licence: "CC BY 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  },
  {
    name: "The program",
    usedIn: ["app"],
    licence: "AGPL-3.0",
    licenceUrl: "https://www.gnu.org/licenses/agpl-3.0.html",
  },
];
// The sample holds no course of ours, only the program.
export const OWN_PARTS: readonly OwnPart[] = OMALANG_SAMPLE_BUILD
  ? ALL_OWN_PARTS.filter((part) => part.usedIn.includes("app"))
  : ALL_OWN_PARTS;

export interface SourceCredit {
  usedIn: readonly (keyof typeof PARTS)[];
  languages: readonly (keyof typeof LANGUAGES)[];
  id: string;
  name: string;
  /** What in the app comes from it, in plain words. */
  use: string;
  /** When the course files use the source differently from the app. */
  courseUse?: string;
  /** The credit line required by the licence. */
  credit: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
  /** How the material was changed, when the licence asks for it. */
  modified?: string;
  /** App-relative links stay in the app unless marked for copying into the course archive. */
  links?: ReadonlyArray<{ label: string; href: string; courseNotice?: boolean }>;
}

const REAL_SOURCE_CREDITS: readonly SourceCredit[] = [
  {
    id: "wiktionary-dbnary",
    usedIn: ["words"],
    languages: ["fi", "sv"],
    name: "Wiktionary, via the DBnary dataset",
    use: "Word definitions and word information on cards.",
    credit: "Dbnary Dataset by Gilles Sérasset, CC BY-SA 3.0, based on a work at http://www.wiktionary.org.",
    licence: "CC BY-SA 3.0",
    licenceUrl: "https://creativecommons.org/licenses/by-sa/3.0/",
    sourceUrl: "https://kaiko.getalp.org/about-dbnary/",
    modified: "Definitions were selected, shortened and edited for learners.",
  },
  {
    id: "wiktionary-kaikki",
    usedIn: ["words"],
    languages: ["fi", "sv"],
    name: "Wiktionary, via Kaikki.org",
    use: "Word meanings and word information in the courses.",
    credit: "Wiktionary contributors, CC BY-SA 4.0. Extracted with Wiktextract by Tatu Ylonen and published at kaikki.org.",
    licence: "CC BY-SA 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    sourceUrl: "https://kaikki.org/",
    modified: "Entries were selected, shortened and edited for learners.",
  },
  {
    id: "lexin",
    usedIn: ["words"],
    languages: ["sv"],
    name: "Lexin",
    use: "Swedish–Finnish word pairs and translations.",
    credit: "Lexin, Institutet för språk och folkminnen (Isof), CC BY 4.0.",
    licence: "CC BY 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
    sourceUrl: "https://www.isof.se/",
    modified: "Entries were selected and combined with other sources.",
  },
  {
    id: "saldo",
    usedIn: ["words", "sentences"],
    languages: ["sv"],
    name: "SALDO",
    use: "Links words in Swedish practice sentences to their cards.",
    credit: "SALDO (morphology), Språkbanken Text, University of Gothenburg, CC BY 4.0.",
    licence: "CC BY 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
    sourceUrl: "https://spraakbanken.gu.se/en/resources/saldo",
    modified: "Word forms were converted into a lookup table for sentence linking.",
  },
  {
    id: "keha",
    usedIn: ["reader"],
    languages: ["fi", "sv"],
    name: "Yhteiskuntaorientaatio.fi and InfoFinland.fi (KEHA-keskus)",
    use: "Public reading texts in the Reader.",
    credit: "Source: Yhteiskuntaorientaatio.fi and InfoFinland.fi — KEHA-keskus, licensed CC BY 4.0. Text only; images excluded.",
    licence: "CC BY 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
    sourceUrl: "https://yhteiskuntaorientaatio.fi",
    modified: "Modified: text extracted, segmented into sections and linguistically annotated.",
    links: [{ label: "InfoFinland.fi", href: "https://infofinland.fi" }],
  },
  {
    id: "wordfreq",
    usedIn: ["words"],
    languages: ["fi", "sv"],
    name: "wordfreq",
    use: "Word frequency scores that help choose and order vocabulary. The app holds scores derived from it, not wordfreq's tables.",
    credit:
      "wordfreq by Robyn Speer, data under CC BY-SA 4.0. It contains data from Google Books Ngrams, the Leeds Internet Corpus, Wikipedia, ParaCrawl, OPUS OpenSubtitles 2018 (OpenSubtitles) and Twitter word statistics, and the SUBTLEX word lists by Marc Brysbaert et al., which are freely available data.",
    licence: "CC BY-SA 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    sourceUrl: "https://github.com/rspeer/wordfreq",
    modified: "Modified: frequencies were used to derive word scores.",
    links: [{ label: "Full notice", href: "/wordfreq/LICENSE-NOTICE.txt", courseNotice: true }],
  },
  {
    id: "talbanken",
    usedIn: ["sentences"],
    languages: ["sv"],
    name: "UD Swedish-Talbanken, through Stanza",
    use: "Analysis of Swedish practice sentences before they are linked to cards.",
    credit:
      "UD Swedish-Talbanken, originally created at Lund University (Einarsson 1976), CC BY-SA 4.0. Analysed with a Stanza model trained on it; Stanza by the Stanford NLP Group, Apache License 2.0.",
    licence: "CC BY-SA 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    sourceUrl: "https://github.com/UniversalDependencies/UD_Swedish-Talbanken",
    modified: "The analysis was used to link words in Swedish sentences to their cards.",
  },
  {
    id: "tatoeba",
    usedIn: ["sentences", "grammar"],
    languages: ["fi", "sv"],
    name: "Tatoeba",
    use: "Some of our sentences are also found in Tatoeba. They are listed with number and author in `TATOEBA-<language>.tsv`.",
    credit: "Tatoeba contributors, CC BY 2.0 FR.",
    licence: "CC BY 2.0 FR",
    licenceUrl: "https://creativecommons.org/licenses/by/2.0/fr/",
    sourceUrl: "https://tatoeba.org/",
    modified: "The words are the same; capitals and punctuation may differ.",
  },
  {
    id: "voikko",
    usedIn: ["words", "reader"],
    languages: ["fi"],
    name: "Voikko",
    use: "Finnish word analysis in the Reader, and the word forms in the Finnish course.",
    courseUse: "Finnish word forms were analysed with libvoikko 4.3.3 and the voikko-fi 2.6 dictionary.",
    credit: "libvoikko and voikko-fi, distributed under the GNU General Public License, version 2 or later.",
    licence: "GPL-2.0-or-later",
    licenceUrl: "https://www.gnu.org/licenses/old-licenses/gpl-2.0.html",
    sourceUrl: "https://voikko.puimula.org/",
    links: [
      { label: "Licence notice", href: "/voikko/LICENSE-NOTICE.txt" },
      // The bundle ships with the backend's Voikko source commit;
      // SOURCE-BUNDLE.txt lists its contents and hashes.
      { label: "Corresponding source", href: "/voikko/SOURCE-BUNDLE.txt" },
      { label: "Source bundle (.zip, 3.5 MB)", href: "/voikko/polku-voikko-source-bundle.zip" },
    ],
  },
];

const SAMPLE_SOURCE_CREDITS: readonly SourceCredit[] = [
  {
    id: "taveli",
    name: `${sampleManifest.title} sample pack`,
    use: "The sample lesson: words and example sentences in the Taveli language.",
    usedIn: ["words", "sentences"],
    languages: [],
    credit: `${sampleManifest.title} sample pack by ${sampleManifest.attribution}, ${sampleManifest.licence}.`,
    licence: sampleManifest.licence,
    licenceUrl: sampleManifest.licence_url,
    sourceUrl: "/sample-pack/manifest.json",
  },
  {
    id: "manrope",
    name: "Manrope",
    use: "A font used for interface text.",
    usedIn: ["app"],
    languages: [],
    credit: "Manrope by The Manrope Project Authors, under the SIL Open Font License 1.1.",
    licence: "SIL Open Font License 1.1",
    licenceUrl: "/fonts/manrope/OFL.txt",
    sourceUrl: "https://github.com/googlefonts/manrope",
  },
  {
    id: "source-serif-4",
    name: "Source Serif 4",
    use: "A font used for reading text.",
    usedIn: ["app"],
    languages: [],
    credit: "Source Serif 4 by Adobe, under the SIL Open Font License 1.1.",
    licence: "SIL Open Font License 1.1",
    licenceUrl: "/fonts/source-serif-4/LICENSE.md",
    sourceUrl: "https://github.com/adobe-fonts/source-serif",
  },
  {
    id: "jetbrains-mono",
    name: "JetBrains Mono",
    use: "A font used for code and numbers, with a narrow version for some looks.",
    usedIn: ["app"],
    languages: [],
    credit: "JetBrains Mono by The JetBrains Mono Project Authors, under the SIL Open Font License 1.1.",
    licence: "SIL Open Font License 1.1",
    licenceUrl: "/fonts/jetbrains-mono/OFL.txt",
    sourceUrl: "https://github.com/JetBrains/JetBrainsMono",
    links: [{ label: "Narrow version licence", href: "/fonts/jetbrains-mono-narrow/OFL.txt" }],
  },
];

export const SOURCE_CREDITS: readonly SourceCredit[] = OMALANG_SAMPLE_BUILD
  ? SAMPLE_SOURCE_CREDITS
  : REAL_SOURCE_CREDITS;
