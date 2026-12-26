"use client";

/**
 * The card flag opens the shared "Report a problem" sheet (ReportProblem.tsx):
 * the screen's own options, an app-problem switch and a comment. A vocabulary
 * report hides the word everywhere until its card content changes, and
 * advances the session past the card via onReported, only when it asks to
 * remove the word (r3); otherwise the word and the session are untouched.
 */

import { useEffect, useState } from "react";
import { appendReportError, getEventLanguage, type ReportErrorEvent } from "@/lib/events";
import { shownQuestion, type LessonMember } from "@/lib/content";
import { displayGloss } from "@/lib/displayGloss";
import { cardEnglish } from "@/lib/displayOverrides";
import { CardTargetText } from "@/components/CardTargetText";
import { reportHidesCard } from "@/lib/reportReasons";
import { ReportFlagButton } from "@/components/ReportProblem";
import {
  accountsConfigured,
  getProfile,
  getSession,
  onAuthStateChange,
  type AccountProfile,
} from "@/lib/account";

interface ReportAdminDependencies {
  accountsConfigured: () => boolean;
  getSession: () => Promise<{ user: { id: string } } | null>;
  getProfile: (userId: string) => Promise<AccountProfile | null>;
}

const reportAdminDependencies: ReportAdminDependencies = {
  accountsConfigured,
  getSession,
  getProfile,
};

/** Resolve the existing profile flag and fail closed on missing auth/config. */
export async function resolveReportIsAdmin(
  dependencies: ReportAdminDependencies = reportAdminDependencies
): Promise<boolean> {
  if (!dependencies.accountsConfigured()) return false;
  try {
    const session = await dependencies.getSession();
    if (!session) return false;
    return (await dependencies.getProfile(session.user.id))?.is_admin === true;
  } catch {
    return false;
  }
}

function useReportIsAdmin(): boolean {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    if (!accountsConfigured()) return;
    let active = true;
    const refresh = () => {
      void resolveReportIsAdmin().then((allowed) => {
        if (active) setIsAdmin(allowed);
      });
    };
    refresh();
    const subscription = onAuthStateChange(refresh);
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);
  return isAdmin;
}

const CARD_FLAG_CLASS =
  "header-action absolute right-3 top-3 z-10 flex h-[44px] w-[44px] items-center justify-center rounded-xl text-(--color-text-faint) transition-colors hover:text-(--color-grade-again)";

export function ReportErrorButton({
  member,
  onReported,
  reportWriter,
  className,
}: {
  member: LessonMember;
  onReported: (event?: ReportErrorEvent) => void;
  reportWriter?: typeof appendReportError;
  /** Replaces the card corner placement (the Lakeland learn card sets its own). */
  className?: string;
}) {
  const isAdmin = useReportIsAdmin();
  const lang = getEventLanguage();
  const english = cardEnglish(member)
    .split(";\n")
    .map((line, index) => shownQuestion(displayGloss(line), { language: lang, id: member.nid, bare: member.target, line: index + 1 }))
    .filter(Boolean)
    .join(" · ");
  return (
    <ReportFlagButton
      label="Report a problem with this card"
      className={className ?? CARD_FLAG_CLASS}
      isAdmin={isAdmin}
      writer={reportWriter}
      target={{
        screen: "vocab_card",
        concept: member.nid,
        card: {
          target: member.target,
          syns: member.syns,
          en: member.en,
          ...(member.def ? { def: member.def } : {}),
          ...(member.teaching_cue_en ? { teaching_cue_en: member.teaching_cue_en } : {}),
        },
        subject: (
          <>
            <CardTargetText member={member} lang={lang} className="font-bold text-(--color-text)" />
            {" — "}
            {english}
          </>
        ),
      }}
      // Only a report that asks to remove the word takes the card out of the
      // session (r3); any other report, and an app problem, changes nothing.
      onSent={(sent) => { if (sent.aboutItem && reportHidesCard(sent.event)) onReported(sent.event); }}
    />
  );
}
