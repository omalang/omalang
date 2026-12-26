import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { LessonMember } from "@/lib/content";
import { ExerciseCheckpointProvider } from "./ExerciseCheckpoint";
import { GenderExercise } from "./GauntletCard";
import { ArticleView, type ArticleViewProps } from "./LakelandSteps";

const noop = () => {};

const barock: LessonMember = {
  nid: "barock",
  en: "baroque",
  target: "Barock",
  pos: "noun",
  syns: [],
  extras: {},
  gender_note_en: "also das Barock",
};

function articleElement(overrides: Partial<ArticleViewProps> = {}) {
  return (
    <ArticleView
      member={barock}
      lang="de"
      question="Barock"
      options={["der", "die", "das"]}
      answer="der"
      alternates={["das"]}
      selected={null}
      result={null}
      restored={false}
      affirmationIndex={0}
      label="Choose the article"
      groupLabel="Article choices"
      onChoose={noop}
      onAdvance={noop}
      {...overrides}
    />
  );
}

function renderArticle(overrides: Partial<ArticleViewProps> = {}) {
  return renderToStaticMarkup(articleElement(overrides));
}

function choiceMarkup(markup: string, number: number): string {
  const match = markup.match(new RegExp(`<button[^>]*data-choice-number="${number}"[^>]*>`));
  if (!match) throw new Error(`choice ${number} was not rendered`);
  return match[0];
}

function renderClassicGender(
  result: { correct: boolean; selectedOption: string; responseMs: number } | null,
) {
  const member: LessonMember = {
    ...barock,
    extras: { forms: { article: "der", article_alternates: ["das"] } },
  };
  return renderToStaticMarkup(
    <ExerciseCheckpointProvider
      port={{
        appearanceId: result ? "gender-note-answered" : "gender-note-unanswered",
        initial: {
          schema: 1,
          kind: "gender",
          nid: member.nid,
          result,
        },
        onChange: () => undefined,
      }}
    >
      <GenderExercise member={member} language="de" onResult={noop} />
    </ExerciseCheckpointProvider>,
  );
}

describe("Gender note", () => {
  it("reserves a slot with no button or note text before the answer", () => {
    const markup = renderArticle();
    expect(markup).toContain("data-usage-note-slot");
    expect(markup).not.toContain('aria-label="Usage note"');
    expect(markup).not.toContain("also das Barock");
  });

  it("renders the button but keeps the note out of the card face after the answer", () => {
    const markup = renderArticle({
      selected: "das",
      result: { correct: true },
      restored: true,
    });
    expect(markup).toContain('aria-label="Usage note"');
    expect(markup).not.toContain("also das Barock");
  });

  it("keeps no room when the note is absent or blank", () => {
    for (const gender_note_en of [undefined, "  "]) {
      const markup = renderArticle({ member: { ...barock, gender_note_en } });
      expect(markup).toMatch(/<p class="[^"]*" data-lk-meta=""><\/p>/);
      expect(markup).not.toContain("data-usage-note-slot");
      expect(markup).not.toContain('aria-label="Usage note"');
    }
  });

  it("holds article answers even in a note that omits the noun", () => {
    const member = { ...barock, gender_note_en: "Also das." };
    expect(renderArticle({ member })).not.toContain('aria-label="Usage note"');
    expect(renderArticle({ member, selected: "das", result: { correct: true }, restored: true }))
      .toContain('aria-label="Usage note"');
  });

  it("shows a picked alternate as correct and leaves an unpicked alternate other", () => {
    const markup = renderArticle({
      selected: "das",
      result: { correct: true },
      restored: true,
    });
    expect(choiceMarkup(markup, 1)).toContain('data-reveal="correct"');
    expect(choiceMarkup(markup, 2)).toContain('data-reveal="other"');
    expect(choiceMarkup(markup, 3)).toContain('data-reveal="correct"');
  });

  it("keeps a wrong pick picked and an unpicked alternate other", () => {
    const markup = renderArticle({
      selected: "die",
      result: { correct: false },
      restored: true,
    });
    expect(choiceMarkup(markup, 1)).toContain('data-reveal="correct"');
    expect(choiceMarkup(markup, 2)).toContain('data-reveal="picked"');
    expect(choiceMarkup(markup, 3)).toContain('data-reveal="other"');
  });

  it("offers the same tap-only note after the answer on the classic card", () => {
    const before = renderClassicGender(null);
    expect(before).not.toContain('aria-label="Usage note"');
    expect(before).not.toContain("also das Barock");

    const after = renderClassicGender({ correct: false, selectedOption: "die", responseMs: 0 });
    expect(after).toContain('aria-label="Usage note"');
    expect(after).not.toContain("also das Barock");
  });
});
