import { CHOOSE_A_LESSON, LIBRARY_NAME } from "./courseMapNames";
import { HOME_KEPT_PLACE_LEARN, type HomePresentation } from "./homePresentation";
import { resumeModeLabel, type ResumeMode } from "./sessionResumeDiscovery";

export type HomeGlyph = "review" | "lesson";

export type HomeResumeInput =
  | { status: "checking" }
  | { status: "none" }
  | { status: "error" }
  | {
      status: "saved";
      rowKey: string;
      mode: ResumeMode;
      title: string;
      titleNote: string | null;
    };

export interface HomeRecommendationInput {
  presentation: HomePresentation;
  hasData: boolean;
  ready: boolean;
  totalDue: number;
  learnSize: number;
  /** The named lesson is a kept place: Learn with no new word. Left out, false. */
  keptPlace?: boolean;
  resume: HomeResumeInput;
}

export type HomeAction =
  | { kind: "resume" }
  | { kind: "fresh" }
  | { kind: "review" }
  | { kind: "learn" }
  | { kind: "link"; href: "/pathways" | "/library" }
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
  reviewPrimary: "Review",
  reviewsDue,
  reviewAria: (n: number) => `${reviewsDue(n)}. Review`,
  learnWords: (n: number) => `Learn ${n} new ${n === 1 ? "word" : "words"}`,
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
    caughtUpLibrary: false,
  };
}

export function homeRecommendation(input: HomeRecommendationInput): HomeRecommendation {
  const { presentation, hasData, ready, totalDue, learnSize, keptPlace, resume } = input;

  if (resume.status === "checking") {
    return placeholderRecommendation(presentation);
  }

  if (resume.status === "saved") {
    return {
      kind: "resume",
      glyph: resume.mode === "review" ? "review" : "lesson",
      title: resume.title,
      detail: resume.titleNote ?? HOME_RECOMMENDATION_COPY.savedDetail,
      primary: {
        label: `Resume ${resumeModeLabel(resume.mode).toLowerCase()}`,
        action: { kind: "resume" },
        enabled: true,
        ariaLabel: null,
      },
      quiet: [
        {
          label: "Start fresh",
          action: { kind: "fresh" },
          enabled: true,
          ariaLabel: null,
        },
        chooseItem,
        reviewStatusItem(presentation),
      ],
      caughtUpLibrary: false,
    };
  }

  if (!hasData) {
    return placeholderRecommendation(presentation);
  }

  if (totalDue > 0) {
    const quiet: HomeActionItem[] = [chooseItem];
    if (learnSize > 0 || keptPlace === true) {
      quiet.push({
        label: learnSize > 0 ? HOME_RECOMMENDATION_COPY.learnWords(learnSize) : HOME_KEPT_PLACE_LEARN,
        action: { kind: "learn" },
        enabled: ready,
        ariaLabel: null,
      });
    }
    return {
      kind: "review",
      glyph: "review",
      title: HOME_RECOMMENDATION_COPY.reviewsDue(totalDue),
      detail: null,
      primary: {
        label: HOME_RECOMMENDATION_COPY.reviewPrimary,
        action: { kind: "review" },
        enabled: ready,
        ariaLabel: HOME_RECOMMENDATION_COPY.reviewAria(totalDue),
      },
      quiet,
      caughtUpLibrary: false,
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

  return {
    kind,
    glyph: kind === "trail" ? null : "lesson",
    title: presentation.title,
    detail: presentation.detail,
    primary,
    quiet: [chooseItem, reviewStatusItem(presentation)],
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

  const quiet: ProjectionItem[] = [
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

  if (kind === "trail") {
    quiet.push(libraryProjection);
  }

  return { kind, title: p.title, detail: p.detail, primary, quiet };
}
