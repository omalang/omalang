const CYRILLIC_RUN = /(\p{Script=Cyrillic}[\p{Script=Cyrillic}\p{M}]*(?:['\u2019\u02bc\u002d\u2010\u2011]\p{Script=Cyrillic}[\p{Script=Cyrillic}\p{M}]*)*)/u;

/** Leave separators and UI text in their original font around Ukrainian and Russian words. */
export function UkrainianTextRuns({ text, language }: { text: string; language?: string | null }) {
  if (language !== "uk" && language !== "ru") return text;
  return text.split(CYRILLIC_RUN).map((run, index) =>
    index % 2 === 0 ? run : <span key={index} lang={language}>{run}</span>
  );
}
