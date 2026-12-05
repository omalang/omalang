"use client";

import { useId } from "react";
import Link from "next/link";
import {
  displayTarget,
  getStoredLearnCount,
  type LanguageCode,
  type LessonMember,
} from "@/lib/content";
import { TargetText } from "@/components/TargetText";
import { PosChip } from "@/components/PosChip";
import { getCanonicalForms } from "@/components/ReviewCard";
import { FormChips } from "@/components/FormChips";
import { buildSearchReturnTo, buildSessionUrl } from "@/lib/sessionNavigation";
import { gatingPathwayLabels, type CourseGatingState } from "@/lib/courseGatingState";
import type { SearchGroup, SearchPlacement } from "@/lib/searchIdentity";
import { useNextBuild } from "@/hooks/useNextBuild";
import { useBrowseLook } from "@/components/BrowseLook";
import { BrowseForms } from "@/components/BrowseParts";
import { lakelandRouteActive } from "@/lib/courseMapLinks";
import {
  lessonLockReason,
  lockAction,
  lockCopy,
  searchResultLock,
  type LockReason,
} from "@/lib/lockReasons";
import { invalidate } from "@/lib/scheduler";
import { PRODUCT } from "@/lib/product";

const ACTION_STYLE = { minHeight: 44, minWidth: 44, display: "inline-flex", alignItems: "center", justifyContent: "center" } as const;

export function ResultGroup({
  group, lang, query, inCustom, expanded, selectedLocationKey,
  onToggleExpand, onSelectLocation, onToggleCustom, onRetry, onLeave, gatingState, gatingError,
}: {
  group: SearchGroup; lang: LanguageCode; query: string; inCustom: boolean;
  expanded: boolean; selectedLocationKey?: string; onToggleExpand: () => void;
  onSelectLocation: (key: string) => void; onToggleCustom: () => void; onRetry: () => void;
  onLeave: () => void; gatingState: CourseGatingState | null; gatingError: boolean;
}) {
  const reasonId = useId();
  const nextBuild = useNextBuild();
  const failed = gatingError;
  const evaluation = gatingState?.evaluation ?? null;
  // Visible lessons are listed only once gating is known. A null evaluation is
  // the ungated tree and keeps every placement.
  const placements = gatingState === null
    ? []
    : evaluation
      ? group.placements.filter((placement) => placement.meta !== undefined && evaluation.isVisible(placement.meta.id))
      : group.placements;
  const later = gatingState !== null && evaluation !== null && group.status === "resolved" && placements.length === 0;
  const lock = searchResultLock({ group, inCustom, state: gatingState, failed });
  const labels = gatingPathwayLabels(gatingState?.gating ?? null);
  const routeLakeland = lakelandRouteActive(nextBuild, gatingState);
  const copy = lock ? lockCopy(lock, labels) : null;
  const action = lock ? lockAction(lock, { labels, lakeland: routeLakeland }) : null;
  const selected = placements.find((placement) => placement.key === selectedLocationKey) ?? placements[0] ?? group.placements[0];
  const canAdd = group.status === "resolved" && group.learnNow.available && lock === null;
  const target = selected?.member ? displayTarget(selected.member, lang) : selected?.row[6] || selected?.row[2] || group.title;
  const selectedLock = selected?.meta
    ? lessonLockReason({ state: gatingState, failed, lessonId: selected.meta.id })
    : null;
  const showPlacement = selected && selectedLock
    ? placements.find((placement) => {
      if (placement.key === selected.key) return false;
      const lessonId = placement.meta?.id;
      return lessonId != null && lessonLockReason({ state: gatingState, failed, lessonId }) === null;
    }) ?? null
    : null;
  const { styles: s, lakeland } = useBrowseLook();
  const describedBy = lock ? reasonId : undefined;
  return (
    <li className={s.resultCard} data-search-group-key={group.key}>
      <div className={s.resultHeader}>
        <button type="button" className={s.resultTrigger} aria-expanded={expanded} aria-label={(expanded ? "Collapse " : "Expand ") + group.english} aria-describedby={describedBy} onClick={onToggleExpand}>
          <span className={s.resultCopy}>
            <span className={s.resultTarget}>
              <TargetText lang={lang} text={target} className="font-bold" />
              {group.npos && <PosChip member={{ npos: group.npos }} />}
            </span>
            <span className={s.resultGloss}>{group.english}{placements.length > 0 ? " · " + placements.length + " " + (placements.length === 1 ? "lesson" : "lessons") : ""}</span>
          </span>
          <svg aria-hidden="true" className={s.groupChevron} width="18" height="18" viewBox="0 0 24 24" fill="none" style={{ transform: expanded ? "rotate(180deg)" : undefined }}>
            <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {!later && <button
          type="button"
          aria-pressed={inCustom}
          disabled={!inCustom && !canAdd}
          aria-label={inCustom ? "Remove from Learn now" : "Add to Learn now"}
          aria-describedby={describedBy}
          onClick={onToggleCustom}
          className={s.learnToggle + (inCustom ? " " + s.learnToggleActive : "")}
        >
          {inCustom ? "✓ Remove" : "+ Learn now"}
        </button>}
      </div>
      {lock && copy && (
        <p id={reasonId} className={s.lockLine} data-lock-reason={lock.kind}>
          {copy.short}
          {action && <> · <LockActionControl reason={lock} action={action} onLeave={onLeave} onRetry={onRetry} /></>}
        </p>
      )}
      {expanded && (
        <div className={s.preview}>
          {group.status === "error" && (lakeland
            ? <div className={s.groupError}><p>{group.error ?? "Couldn’t resolve this meaning."}</p><button type="button" onClick={onRetry} className={s.removeAction}>Retry</button></div>
            : <div className="text-sm text-(--color-grade-again)"><p>{group.error ?? "Couldn’t resolve this meaning."}</p><button type="button" onClick={onRetry} className={s.removeAction}>Retry</button></div>)}
          {group.status === "unavailable" && (lakeland
            ? <p className={s.locationMeta}>Meaning resolution is unavailable for this content version.</p>
            : <p className="text-sm text-(--color-text-dim)">Meaning resolution is unavailable for this content version.</p>)}
          {later && (
            <div className={s.previewCard} data-later-in-course>
              <TargetText as="p" lang={lang} text={target} className={s.previewTarget + " text-2xl font-extrabold leading-tight"} />
              <p className={s.previewGloss}>{group.english}</p>
              {copy && <p className={s.locationMeta}>{copy.line}</p>}
              {copy?.detail && <p className={s.locationMeta}>{copy.detail}</p>}
            </div>
          )}
          {gatingState !== null && !later && group.status === "resolved" && selected && (
            <>
              {!group.learnNow.available && (
                <p className={s.learnUnavailableNote}>
                  Open a lesson below to study this word.
                </p>
              )}
              <div className={s.locationList} aria-label="Lesson locations">
                {placements.map((placement) => <LocationButton key={placement.key} placement={placement} selected={placement.key === selected.key} onSelect={() => onSelectLocation(placement.key)} />)}
              </div>
              {selected.member && (
                <PreviewCard
                  member={selected.member}
                  sampleMembers={selected.sampleMembers ?? [selected.member]}
                  meta={selected.meta}
                  lang={lang}
                  query={query}
                  groupKey={group.key}
                  locationKey={selected.key}
                  onLeave={onLeave}
                  onRetry={onRetry}
                  onSelectLocation={onSelectLocation}
                  lock={selectedLock}
                  line={selectedLock ? lockCopy(selectedLock, labels).line : null}
                  action={selectedLock && !showPlacement ? lockAction(selectedLock, { labels, lakeland: routeLakeland }) : null}
                  showPlacement={showPlacement}
                />
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

function LockActionControl({
  reason, action, onLeave, onRetry,
}: {
  reason: LockReason;
  action: NonNullable<ReturnType<typeof lockAction>>;
  onLeave: () => void;
  onRetry: () => void;
}) {
  if (action.kind === "link") {
    return (
      <Link href={action.href} data-lock-action onNavigate={onLeave} style={ACTION_STYLE}>
        {action.label}
      </Link>
    );
  }
  return (
    <button
      type="button"
      data-lock-action
      style={ACTION_STYLE}
      onClick={() => {
        if (reason.kind === "check-failed") invalidate();
        else onRetry();
      }}
    >
      {action.label}
    </button>
  );
}

function LocationButton({ placement, selected, onSelect }: { placement: SearchPlacement; selected: boolean; onSelect: () => void }) {
  const { styles: s } = useBrowseLook();
  return (
    <button type="button" data-search-location-key={placement.key} aria-pressed={selected} onClick={onSelect} className={s.locationButton + (selected ? " " + s.locationButtonSelected : "")}>
      <span>{placement.meta?.title ?? "Lesson unavailable"}</span>
    </button>
  );
}

function PreviewCard({
  member, sampleMembers, meta, lang, query, groupKey, locationKey, onLeave, onRetry, onSelectLocation,
  lock, line, action, showPlacement,
}: {
  member: LessonMember; sampleMembers: LessonMember[]; meta?: SearchPlacement["meta"];
  lang: LanguageCode; query: string; groupKey: string; locationKey: string; onLeave: () => void;
  onRetry: () => void; onSelectLocation: (key: string) => void;
  lock: LockReason | null; line: string | null;
  action: ReturnType<typeof lockAction>; showPlacement: SearchPlacement | null;
}) {
  const sample = [...new Map(sampleMembers.map((item) => [item.nid, item])).values()].slice(0, 3);
  const { styles: s, lakeland } = useBrowseLook();
  return (
    <div className={s.previewCard}>
      <TargetText as="p" lang={lang} text={displayTarget(member, lang)} className={s.previewTarget + " text-2xl font-extrabold leading-tight"} />
      <p className={s.previewGloss}>{member.en}</p>
      <p className={s.locationMeta}>{meta?.title ?? "Selected lesson"}</p>
      <p className={s.locationMeta}>Vocabulary from this lesson: {sample.map((item) => item.target).join(", ")}</p>
      {/* The new look lists the forms as the learn card does. */}
      {lakeland
        ? <BrowseForms forms={getCanonicalForms(member)} lang={lang} />
        : <FormChips forms={getCanonicalForms(member)} lang={lang} centered={false} />}
      {PRODUCT.flags.synonyms && member.syns.length > 0 && (lakeland
        ? <p className={s.also}><span className={s.alsoLabel}>ALSO</span><span className={s.alsoValue}>{member.syns.join(", ")}</span></p>
        : <p className="text-sm"><span className="mr-1.5 text-[10px] font-extrabold tracking-[0.14em] text-(--color-text-faint)">ALSO</span><span className="font-extrabold text-(--color-accent-pop)">{member.syns.join(", ")}</span></p>)}
      {lock === null
        ? <Link href={buildSessionUrl({ lessonId: meta?.id ?? "", mode: "learn", count: getStoredLearnCount(), origin: "search", returnTo: buildSearchReturnTo(query, { group: groupKey, location: locationKey }) })} onNavigate={onLeave} className={s.openTrail}>Open lesson</Link>
        : <>
          <p className={s.locationMeta} data-lock-reason={lock.kind}>{line}</p>
          {showPlacement && showPlacement.meta
            ? <button type="button" data-lock-action onClick={() => onSelectLocation(showPlacement.key)} style={ACTION_STYLE}>{"Show " + showPlacement.meta.title}</button>
            : action?.kind === "link"
              ? <Link href={action.href} data-lock-action onNavigate={onLeave} style={ACTION_STYLE}>{action.label}</Link>
              : action?.kind === "retry"
                ? <button type="button" data-lock-action style={ACTION_STYLE} onClick={() => { if (lock.kind === "check-failed") invalidate(); else onRetry(); }}>{action.label}</button>
                : null}
        </>}
    </div>
  );
}
