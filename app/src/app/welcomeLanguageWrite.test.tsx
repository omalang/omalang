import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TrailheadProps } from "@/components/Trailhead";
import { setStoredLanguage, type LanguageCode } from "@/lib/content";
import { closeEventStore } from "@/lib/events";
import { accountOwnedStorageKey, setActiveAccountId } from "@/lib/localNamespace";
import { connectSettingsTab, finishSettingWrites, SETTING_STORAGE_KEYS, type SyncedSetting } from "@/lib/syncSettings";
import DashboardPage from "./page";

const mocks = vi.hoisted(() => ({
  enterStudyLanguage: vi.fn(async (_language: LanguageCode) => ({ allowed: true })),
  welcomeLanguageTap: vi.fn<(
    language: LanguageCode,
  ) => Promise<{ chosen: true; ownWrite: LanguageCode }>>(),
  showToast: vi.fn(),
  navigate: vi.fn(),
  trailhead: vi.fn((_props: TrailheadProps) => null),
  course: {
    lessonErrors: new Map(),
    byLesson: new Map(),
    schedulerByNid: new Map(),
    totals: { activeWordCount: 1, counts: { new: 1 } },
  },
  gating: { evaluation: {}, gating: {} },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.navigate, prefetch: () => undefined }) }));
vi.mock("next/dynamic", () => ({ default: () => ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/useNextBuild", () => ({ useNextBuild: () => true }));
vi.mock("@/hooks/useRenderTick", () => ({ useRenderTick: () => 0 }));
vi.mock("@/lib/useIsOwner", () => ({ useIsOwner: () => false }));
vi.mock("@/lib/product", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/product")>();
  return { ...actual, PRODUCT: { ...actual.PRODUCT, id: "omalang" } };
});
vi.mock("@/lib/guestLanguageLock", () => ({
  readGuestLock: async () => null,
  welcomeChoice: () => ({ language: "fi", languages: ["fi", "sv"], locked: false }),
  welcomeLanguageTap: mocks.welcomeLanguageTap,
  enterStudyLanguage: mocks.enterStudyLanguage,
}));
vi.mock("@/lib/toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/components/Trailhead", () => ({ Trailhead: mocks.trailhead, preloadLakelandWelcome: vi.fn() }));
vi.mock("@/hooks/useCourseStateSummary", () => ({
  useCourseStateSummary: () => ({ summary: mocks.course, loading: false, error: null }),
}));
vi.mock("@/lib/courseGatingState", () => ({
  useGatingOwnerMode: () => false,
  useCourseGating: () => ({ state: mocks.gating }),
  gatingPathwayLabels: () => new Map(),
}));
vi.mock("@/components/CourseUnavailable", () => ({ useCourseAvailability: () => ({}) }));
vi.mock("@/lib/lakeAccess", () => ({
  useLakeAccess: () => null,
  featureGate: () => ({ state: "closed" }),
  lakeOpenNow: async () => [],
}));
vi.mock("@/lib/content", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/content")>();
  return { ...actual, loadIndex: async () => ({ version: "v1", lessons: [] }) };
});
vi.mock("@/lib/pathwayPreview", () => ({ loadPathwayPreview: async () => null }));
vi.mock("@/lib/dailyLessonSelection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dailyLessonSelection")>();
  return {
    ...actual,
    resolveGatedDailyLessonSelection: ({ language }: { language: LanguageCode }) => ({
      lessonId: `${language}-first-lesson`, lessonTitle: "First lesson", pathwayId: "foundations",
    }),
  };
});
vi.mock("@/lib/keptPlace", () => ({
  homeKeptSelection: async (selection: unknown) => ({ selection, keptPlace: false }),
}));
vi.mock("@/lib/dailySessionLoader", () => ({
  buildDailySessionCounts: () => ({ totalDue: 0, totalNew: 1, learnSize: 0 }),
}));
vi.mock("@/lib/reviewParts", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/reviewParts")>(),
  dueParts: async (_language: string, _version: string, words: number) => ({ grammar: [], words, sentences: [], later: [] }),
}));
vi.mock("@/lib/customLesson", () => ({ deriveCustomList: async () => [] }));
vi.mock("@/lib/scheduler", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/scheduler")>(),
  knownSet: async () => new Set(),
}));

let root: Root;

function welcome() {
  const props = mocks.trailhead.mock.lastCall?.[0];
  if (!props) throw new Error("The welcome did not open");
  return props;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.welcomeLanguageTap.mockReset();
  // The stub Trailhead captures its props and renders no DOM nodes.
  const document = Object.assign(new EventTarget(), { nodeType: 9, activeElement: null });
  const container = Object.assign(new EventTarget(), {
    nodeType: 1, tagName: "DIV", ownerDocument: document,
  });
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, localStorage }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => root.render(<DashboardPage />));
  expect(welcome()).toMatchObject({ language: "fi", status: "ready" });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("blocks Start on the ready old course until the language write commits", async () => {
  const write = Promise.withResolvers<{ chosen: true; ownWrite: LanguageCode }>();
  mocks.welcomeLanguageTap.mockReturnValueOnce(write.promise);
  const { onLanguage, onStart } = welcome();
  await act(async () => {
    onLanguage("sv");
    onStart(); // Exercise the ready handler before React can render "preparing".
  });
  expect(welcome()).toMatchObject({ language: "fi", status: "preparing" });
  expect(mocks.enterStudyLanguage).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();

  await act(async () => write.resolve({ chosen: true, ownWrite: "sv" }));
  expect(welcome()).toMatchObject({ language: "sv", status: "ready" });
  await act(async () => welcome().onStart());
  expect(mocks.enterStudyLanguage.mock.calls).toEqual([["sv"]]);
  expect(mocks.navigate.mock.calls).toEqual([[expect.stringContaining("sv-first-lesson")]]);
});

it("returns to ready after a rejected write and starts the language after retry", async () => {
  mocks.welcomeLanguageTap
    .mockRejectedValueOnce(new Error("Test write refusal"))
    .mockResolvedValueOnce({ chosen: true, ownWrite: "sv" });
  await act(async () => welcome().onLanguage("sv"));
  expect(mocks.showToast).not.toHaveBeenCalled();
  expect(welcome()).toMatchObject({
    language: "fi", status: "ready", notice: "Couldn’t save the language. Try again.",
  });

  await act(async () => welcome().onLanguage("sv"));
  expect(mocks.welcomeLanguageTap).toHaveBeenCalledTimes(2);
  expect(welcome()).toMatchObject({ language: "sv", status: "ready", notice: undefined });
  await act(async () => welcome().onStart());
  expect(mocks.enterStudyLanguage.mock.calls).toEqual([["sv"]]);
  expect(mocks.navigate.mock.calls).toEqual([[expect.stringContaining("sv-first-lesson")]]);
});

async function connectWelcomeTabs() {
  const channels = new Set<TestChannel>();
  const hints: (() => void)[] = [];
  class TestChannel {
    onmessage?: ({ data }: MessageEvent) => void;

    private readonly name: string;
    constructor(name: string) {
      this.name = name;
      channels.add(this);
    }

    postMessage(data: unknown) {
      for (const other of channels) {
        if (other !== this && other.name === this.name) {
          hints.push(() => other.onmessage?.({ data } as MessageEvent));
        }
      }
    }

    close() {
      channels.delete(this);
    }
  }

  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network disabled")));
  Object.assign(document, { documentElement: { classList: { toggle: vi.fn() } } });
  Object.assign(window, {
    location: { protocol: "https:", hostname: "test.invalid" },
    BroadcastChannel: TestChannel,
  });
  setActiveAccountId("home-test");
  connectSettingsTab();
  await finishSettingWrites();

  vi.resetModules();
  const writer = await import("@/lib/syncSettings");
  const writerNamespace = await import("@/lib/localNamespace");
  const writerEvents = await import("@/lib/events");
  writerNamespace.setActiveAccountId("home-test");

  return {
    publish(setting: SyncedSetting) {
      const key = writerNamespace.accountOwnedStorageKey(SETTING_STORAGE_KEYS[setting.key]);
      return writer.commitSyncedSetting(setting, () => false, () => {
        window.localStorage.setItem(key, String(setting.value));
      });
    },
    async deliver() {
      await act(async () => {
        for (const receive of hints.splice(0)) receive();
        await finishSettingWrites();
        await writer.finishSettingWrites();
      });
    },
    async close() {
      writerNamespace.setActiveAccountId("anonymous");
      setActiveAccountId("anonymous");
      writer.connectSettingsTab();
      connectSettingsTab();
      await writerEvents.closeEventStore();
      await closeEventStore();
    },
  };
}

it("updates the open Home with a sibling tab's language and Learn size", async () => {
  const tabs = await connectWelcomeTabs();
  try {
    expect(welcome()).toMatchObject({ language: "fi", learnCount: 5 });
    await tabs.publish({ key: "language", value: "sv" });
    await tabs.publish({ key: "learn_at_once", value: 15 });
    expect(welcome()).toMatchObject({ language: "fi", learnCount: 5 });
    await tabs.deliver();
    expect(welcome()).toMatchObject({ language: "sv", learnCount: 15, status: "ready" });
  } finally {
    await tabs.close();
  }
});

it("starts the committed welcome language after a sibling's double publish", async () => {
  const tabs = await connectWelcomeTabs();
  const committed = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  mocks.welcomeLanguageTap.mockImplementationOnce(async (language) => {
    await setStoredLanguage(language);
    committed.resolve();
    await resume.promise;
    return { chosen: true, ownWrite: language };
  });
  try {
    expect(welcome()).toMatchObject({ language: "fi", status: "ready" });
    await act(async () => {
      welcome().onLanguage("fi");
      await committed.promise;
    });

    await tabs.publish({ key: "language", value: "sv" });
    expect(window.localStorage.getItem(accountOwnedStorageKey(SETTING_STORAGE_KEYS.language))).toBe("sv");
    await act(async () => resume.resolve());
    const completedLanguage = welcome().language;

    await tabs.publish({ key: "language", value: "fi" });
    await tabs.deliver();
    expect(welcome()).toMatchObject({ language: "fi", status: "ready" });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await finishSettingWrites();
    });
    expect(completedLanguage).toBe("fi");
    expect(welcome()).toMatchObject({ language: "fi", status: "ready" });
    await act(async () => {
      welcome().onStart();
      await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
    });
    expect(mocks.enterStudyLanguage.mock.calls).toEqual([["fi"]]);
    expect(mocks.navigate.mock.calls).toEqual([[expect.stringContaining("fi-first-lesson")]]);
  } finally {
    resume.resolve();
    await tabs.close();
  }
});
