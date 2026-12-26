"use client";

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import {
  cardLines,
  senseLines,
  displayTarget,
  shownQuestion,
  type LessonMember,
  type LanguageCode,
} from "@/lib/content";
import {
  PROGRESS_LABEL_TEXT,
  type ProgressLabel,
} from "@/lib/progressPresentation";
import { ProgressCaption } from "./ProgressExplain";
import { TargetText } from "@/components/TargetText";
import { CardLines } from "@/components/CardLines";
import { PosChip } from "@/components/PosChip";
import { RegisterChip, UsageNoteSlot } from "@/components/WordUsageNotes";
import { ThemeIcon } from "@/components/ThemeIcon";
import { displayGloss } from "@/lib/displayGloss";
import { englishLineMarks, englishMarks } from "@/lib/englishMarkers";
import { MarkedText } from "@/components/MarkedEnglish";
import { useBrowseLook } from "@/components/BrowseLook";

export interface NoteRow {
  member: LessonMember;
  state: ProgressLabel;
  due: boolean;
  injected: boolean;
}

/** Each state's text and class in either look. Known uses the Mature colour. */
const STATE_META: Record<ProgressLabel, { label: string; className: string }> = {
  alreadyKnew: {
    label: PROGRESS_LABEL_TEXT.alreadyKnew,
    className: "stateAlreadyKnew",
  },
  new: {
    label: PROGRESS_LABEL_TEXT.new,
    className: "stateNew",
  },
  learning: {
    label: PROGRESS_LABEL_TEXT.learning,
    className: "stateLearning",
  },
  known: {
    label: PROGRESS_LABEL_TEXT.known,
    className: "stateMature",
  },
};

/** A lesson word row with its progress state. */
export function NoteRowItem({ row, lang }: { row: NoteRow; lang: LanguageCode }) {
  useDisplayOverridesRevision();
  const { member, state, due } = row;
  const lines = senseLines(member);
  const lined = cardLines(member, lang);
  const one = lined?.length === 1;
  const meta = STATE_META[state];
  const { styles: s } = useBrowseLook();

  return (
    <li className={s.noteRow}>
      <div className={s.noteCopy}>
        <div className="flex flex-wrap items-center gap-2">
          <TargetText
            lang={lang}
            text={shownQuestion(displayTarget(member, lang), { language: lang, id: member.nid, bare: member.target })}
            className={`${s.noteTarget} text-lg font-extrabold leading-tight`}
          />
          {row.injected && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-(--color-cloudberry)/12 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-(--color-cloudberry)"
              title="Core essential"
            >
              <ThemeIcon icon="lantern" size={11} />
              Core
            </span>
          )}
          {one ? <PosChip member={member} labels={[lined[0].label]} /> : !lined && <PosChip member={member} />}
          <RegisterChip member={member} revealed />
          <UsageNoteSlot member={member} revealed />
        </div>
        {lined && <CardLines lines={lined} marks={englishLineMarks(member, lined, lang)} lang={lang} showForms labels={!one} lineClassName={s.noteGloss} subLineClassName={s.noteExtraGloss} />}
        {!lined && <p className={s.noteGloss}>
          <MarkedText text={displayGloss(lines[0])} marks={englishMarks(member, 0, displayGloss(lines[0]), lang)} />
        </p>}
        {!lined && lines.slice(1).map((line, i) => {
          const shown = displayGloss(line);
          return (
            <p key={i} className={s.noteExtraGloss}>
              <MarkedText text={shown} marks={englishMarks(member, i + 1, shown, lang)} />
            </p>
          );
        })}
        <p className="mt-1 text-xs text-(--color-text-faint)"><ProgressCaption state={state} /></p>
      </div>
      <div className={s.noteMeta}>
        <span
          className={`${s.noteState} ${s[meta.className]}`}
        >
          {meta.label}
        </span>
        {due && state !== "new" && (
          <span className={s.dueBadge}>
            Due
          </span>
        )}
      </div>
    </li>
  );
}
