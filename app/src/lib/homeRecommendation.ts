import { reviewWordsTitle } from "./learnerTerms";
import { CHOOSE_A_LESSON, LIBRARY_NAME } from "./courseMapNames";
import { homeLessonLabel, type HomePresentation } from "./homePresentation";
import { PRACTICE_NOTE, restartLabel, RESUME_SESSION, resumeWordsLabel, savedProgressCopy } from "./learnerTerms";
import type { SavedProgress } from "./savedSessionProgress";
import type { ResumeMode } from "./sessionResumeDiscovery";

export type HomeGlyph = "review" | "lesson";

export type HomeResumeInput =
  | { status: "checking" }
  | { status: "none" }
  | { status: "error" }
  | {
      status: "saved";
      rowKey: string;
      progress: SavedProgress | null | undefined;
      mode: ResumeMode;
      title: string;
      titleNote: string | null;
    };

export interface HomeRecommendationInput {
  presentation: HomePresentation;
  hasData: boolean;
  ready: boolean;
  totalDue: number;
  reviewBatch?: number;
  learnSize: number;
  /** The named lesson is a kept place: Learn with no new word. Left out, false. */
  keptPlace?: boolean;
  /** The named lesson has only grammar left (homePresentation's grammarLeft). Left out, false. */
  grammarLeft?: boolean;
  /** After the curated lessons: the next lesson in another pathway, offered beside Learn. */
  suggestion?: { readonly label: string; readonly href: string } | null;
  familiar?: boolean;
  resume: HomeResumeInput;
}

export type HomeAction =
  | { kind: "resume" }
  | { kind: "fresh" }
  | { kind: "review" }
  | { kind: "learn" }
  | { kind: "link"; href: string }
  | { kind: "none" };

export interface HomeActionItem {
  label: string;
  action: HomeAction;
  enabled: boolean;
  ariaLabel: string | null;
}

export interface HomeRecommendation {
  kind: "placeholder" | "resume" | "review" | "learn" | "choose" | "trail";
  glyph: HomeGlyph | null;
  title: string | null;
  detail: string | null;
  primary: HomeActionItem | null;
  quiet: HomeActionItem[];
  caughtUpLibrary: boolean;
  familiar: boolean;
}

export interface ProjectionItem {
  label: string;
  actionKind: HomeAction["kind"];
  href: string | null;
  enabled: boolean;
}

export interface Projection {
  kind: HomeRecommendation["kind"] | "placeholder";
  title: string | null;
  detail: string | null;
  primary: ProjectionItem | null;
  quiet: ProjectionItem[];
}

const reviewsDue = (n: number) => `${n} ${n === 1 ? "review" : "reviews"} due`;

export const HOME_RECOMMENDATION_COPY = {
  savedDetail: "Saved in this browser",
  reviewPrimary: "Start review",
  reviewsDue,
  reviewAria: (n: number) => `${reviewsDue(n)}. Review`,
} as const;

const chooseItem: HomeActionItem = {
  label: CHOOSE_A_LESSON,
  action: { kind: "link", href: "/pathways" },
  enabled: true,
  ariaLabel: null,
};

function reviewStatusItem(p: HomePresentation): HomeActionItem {
  if (p.review.kind === "due") {
    return {
      label: p.review.label!,
      action: { kind: "review" },
      enabled: p.review.enabled,
      ariaLabel: p.review.actionLabel,
    };
  }
  return {
    label: p.review.label ?? "",
    action: { kind: "none" },
    enabled: false,
    ariaLabel: null,
  };
}

function placeholderRecommendation(p: HomePresentation): HomeRecommendation {
  return {
    kind: "placeholder",
    glyph: null,
    title: null,
    detail: null,
    primary: null,
    quiet: [chooseItem, reviewStatusItem(p)],
    caughtUpLibrary: false, familiar: false,
  };
}

export function homeRecommendation(input: HomeRecommendationInput): HomeRecommendation {
  const { presentation, hasData, ready, totalDue, learnSize, keptPlace, grammarLeft, resume } = input;

  if (resume.status === "checking") {
    return placeholderRecommendation(presentation);
  }

  if (resume.status === "saved") {
    const { progress, mode } = resume;
    const activity = progress?.activity ?? null;
    // Of a mixed Review only the words' numbers are known here, so it shows none.
    const known = progress?.mixed ? null : progress;
    const base = resume.titleNote ?? (known
      ? `${savedProgressCopy(known)} · ${HOME_RECOMMENDATION_COPY.savedDetail}`
      : HOME_RECOMMENDATION_COPY.savedDetail);
    const practice = mode === "practice" || activity === "practice";
    return {
      kind: "resume",
      glyph: practice || mode === "review" || activity === "review" ? "review" : "lesson",
      title: resume.title,
      detail: practice ? (base ? `${base.replace(/\.?$/, ".")} ${PRACTICE_NOTE}` : PRACTICE_NOTE) : base,
      primary: {
        label: known && known.total > known.done ? resumeWordsLabel(known.total - known.done) : RESUME_SESSION,
        action: { kind: "resume" },
        enabled: true,
        ariaLabel: null,
      },
      quiet: [
        {
          label: restartLabel(activity),
          action: { kind: "fresh" },
          enabled: true,
          ariaLabel: null,
        },
        chooseItem,
        reviewStatusItem(presentation),
      ],
      caughtUpLibrary: false, familiar: false,
    };
  }

  if (!hasData) {
    return placeholderRecommendation(presentation);
  }

  if (totalDue > 0) {
    const reviewBatch = input.reviewBatch ?? totalDue;
    const quiet: HomeActionItem[] = [chooseItem];
    if (learnSize > 0 || keptPlace === true || grammarLeft === true) {
      quiet.push({
        label: homeLessonLabel({ kept: keptPlace === true, learnSize, coverage: presentation.coverage }),
        action: { kind: "learn" },
        enabled: ready,
        ariaLabel: null,
      });
    }
    return {
      kind: "review",
      glyph: "review",
      title: reviewWordsTitle(reviewBatch),
      detail: null,
      primary: {
        label: HOME_RECOMMENDATION_COPY.reviewPrimary,
        action: { kind: "review" },
        enabled: ready,
        ariaLabel: reviewBatch < totalDue
          ? `Review ${reviewBatch} of ${totalDue} items. Start review`
          : `${reviewWordsTitle(reviewBatch)}. Start review`,
      },
      quiet,
      caughtUpLibrary: false, familiar: false,
    };
  }

  if (presentation.primary.kind === "placeholder") {
    return placeholderRecommendation(presentation);
  }

  const kind = presentation.primary.kind;
  const primary: HomeActionItem = kind === "learn"
    ? {
        label: presentation.primary.label!,
        action: { kind: "learn" },
        enabled: presentation.primary.enabled,
        ariaLabel: null,
      }
    : {
        label: presentation.primary.label!,
        action: { kind: "link", href: "/pathways" },
        enabled: true,
        ariaLabel: null,
      };
  const suggested: HomeActionItem[] = kind === "learn" && input.suggestion
    ? [{
        label: input.suggestion.label,
        action: { kind: "link", href: input.suggestion.href },
        enabled: true,
        ariaLabel: null,
      }]
    : [];

  return {
    kind,
    glyph: kind === "trail" ? null : "lesson",
    title: presentation.title,
    detail: presentation.detail,
    primary,
    quiet: kind === "trail" ? [] : [chooseItem, ...suggested, reviewStatusItem(presentation)],
    familiar: kind === "trail" && input.familiar === true,
    caughtUpLibrary: kind === "trail",
  };
}

function itemProjection(item: HomeActionItem): ProjectionItem {
  return {
    label: item.label,
    actionKind: item.action.kind,
    href: item.action.kind === "link" ? item.action.href : null,
    enabled: item.enabled,
  };
}

const libraryProjection: ProjectionItem = {
  label: LIBRARY_NAME,
  actionKind: "link",
  href: "/library",
  enabled: true,
};

export function preservationProjection(recommendation: HomeRecommendation): Projection {
  return {
    kind: recommendation.kind,
    title: recommendation.title,
    detail: recommendation.detail,
    primary: recommendation.primary && itemProjection(recommendation.primary),
    quiet: [
      ...recommendation.quiet.map(itemProjection),
      ...(recommendation.caughtUpLibrary ? [libraryProjection] : []),
    ],
  };
}

export function projectionFromPresentation(p: HomePresentation, ready: boolean): Projection {
  void ready;
  const kind = p.primary.kind;
  const primary: ProjectionItem | null = kind === "placeholder"
    ? null
    : kind === "learn"
      ? {
          label: p.primary.label!,
          actionKind: "learn",
          href: null,
          enabled: p.primary.enabled,
        }
      : {
          label: p.primary.label!,
          actionKind: "link",
          href: "/pathways",
          enabled: true,
        };

  const quiet: ProjectionItem[] = kind === "trail" ? [libraryProjection] : [
    {
      label: CHOOSE_A_LESSON,
      actionKind: "link",
      href: "/pathways",
      enabled: true,
    },
    p.review.kind === "due"
      ? {
          label: p.review.label ?? "",
          actionKind: "review",
          href: null,
          enabled: p.review.enabled,
        }
      : {
          label: p.review.label ?? "",
          actionKind: "none",
          href: null,
          enabled: false,
        },
  ];

  return { kind, title: p.title, detail: p.detail, primary, quiet };
}
