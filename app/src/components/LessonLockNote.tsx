"use client";

import Link from "next/link";
import type { BrowseLook } from "@/components/BrowseLook";
import { lockAction, lockCopy, type LockReason } from "@/lib/lockReasons";
import { invalidate } from "@/lib/scheduler";

export function LessonLockNote({
  reason,
  labels,
  lakeland,
  look,
}: {
  reason: LockReason;
  labels: ReadonlyMap<string, string>;
  lakeland: boolean;
  look: BrowseLook;
}) {
  const copy = lockCopy(reason, labels);
  const action = lockAction(reason, { labels, lakeland });
  const s = look.styles;
  return (
    <div
      className={look.lakeland ? s.lockedNote : s.notice}
      role="note"
      data-locked-note={true}
      data-lock-reason={reason.kind}
    >
      <p>{copy.line}</p>
      {copy.detail && <p>{copy.detail}</p>}
      {action?.kind === "link" && (
        <Link href={action.href} className={s.openTrail} data-lock-action>
          {action.label}
        </Link>
      )}
      {action?.kind === "retry" && (
        <button type="button" onClick={invalidate} className={s.practiceAction} data-lock-action>
          {action.label}
        </button>
      )}
    </div>
  );
}
