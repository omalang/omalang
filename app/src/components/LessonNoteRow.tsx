"use client";

import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import {
  senseLines,
  displayTarget,
  type LessonMember,
  type LanguageCode,
} from "@/lib/content";
import {
  PROGRESS_LABEL_TEXT,
  type ProgressLabel,
} from "@/lib/progressPresentation";
import { ProgressCaption } from "./ProgressExplain";
import { TargetText } from "@/components/TargetText";
import { PosChip } from "@/components/PosChip";
import { RegisterChip } from "@/components/WordUsageNotes";
import { ThemeIcon } from "@/components/ThemeIcon";
import { displayGloss } from "@/lib/displayGloss";
import { useBrowseLook } from "@/components/BrowseLook";

export interface NoteRow {
  member: LessonMember;
  state: ProgressLabel;
  due: boolean;
  injected: boolean;
}

/** Each state's words, and its class in either look (browseLook). */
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

/**
 * A lesson word row with its progress state, lifted from `app/library/[lessonId]/LibraryLessonPageClient.tsx`.
 */
export function NoteRowItem({ row, lang }: { row: NoteRow; lang: LanguageCode }) {
  useDisplayOverridesRevision();
  const { member, state, due } = row;
  const lines = senseLines(member);
  const meta = STATE_META[state];
  const { styles: s } = useBrowseLook();

  return (
    <li className={s.noteRow}>
      <div className={s.noteCopy}>
        <div className="flex flex-wrap items-center gap-2">
          <TargetText
            lang={lang}
            text={displayTarget(member, lang)}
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
          <PosChip member={member} />
          <RegisterChip member={member} revealed />
        </div>
        <p className={s.noteGloss}>
          {displayGloss(lines[0])}
        </p>
        {lines.slice(1).map((line, i) => (
          <p key={i} className={s.noteExtraGloss}>
            {displayGloss(line)}
          </p>
        ))}
        <p className="mt-1 text-xs text-(--color-text-faint)"><ProgressCaption state={state} /></p>
      </div>
      <div className={s.noteMeta}>
        <span
          className={`${s.noteState} ${s[meta.className]}`}
        >
          {meta.label}
        </span>
        {due && state !== "new" && state !== "alreadyKnew" && (
          <span className={s.dueBadge}>
            Due
          </span>
        )}
      </div>
    </li>
  );
}
