"use client";

import { buildLabel, versionLine } from "@/lib/build";
import { PRODUCT } from "@/lib/product";
import { desktopMediaStatus, isDesktopShell, type DesktopMediaStatus } from "@/lib/desktopShell";
import { FeedbackLink } from "@/components/FeedbackLink";
import { StartFreshDangerZone } from "./StartFreshDangerZone";
import { CONFIRM_WORD, ResetConfirmDialog } from "./ResetConfirmDialog";
import { confirmProgressReset, progressResetName, progressResetTitle, progressResetText, progressResetNote } from "./progressReset";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  LANGUAGE_NAMES,
  getStoredLanguage,
  getStoredLearnCount,
  getStoredReviewCount,
  loadIndex,
  setStoredReviewCount,
  LEARN_COUNT_OPTIONS,
  REVIEW_COUNT_OPTIONS,
  type LanguageCode,
  type LearnCount,
  type ReviewCount,
} from "@/lib/content";
import {
  getStoredRetention,
  setStoredRetention,
  getStoredAlreadyKnownScheduling,
  setStoredAlreadyKnownScheduling,
  getStoredForgivingCase,
  setStoredForgivingCase,
  getStoredShowPos,
  setStoredShowPos,
  toggleTheme,
  MIN_RETENTION,
  MAX_RETENTION,
  type AlreadyKnownScheduling,
} from "@/lib/settings";
import { useTheme } from "@/hooks/useTheme";
import { AppearanceSettings } from "@/components/appearance/AppearanceSettings";
import { guidedBuildEnabled } from "@/lib/guidedFlag";
import { GUIDED_LANGUAGES } from "@/lib/guidedLessons";
import { GUIDED_STYLE_RESET_EVENT } from "@/lib/guidedStyleReset";
import { getStoredGuidedSeparateStyle, setStoredGuidedSeparateStyle } from "@/lib/guidedStyle";
import { getStoredNonGuidedMode, setStoredNonGuidedMode } from "@/lib/nonGuidedMode";
import {
  getStoredClozeAnswerMode,
  getStoredImmediateReviewEnabled,
  getStoredTypingExercisesEnabled,
  setStoredClozeAnswerMode,
  setStoredImmediateReviewEnabled,
  type ClozeAnswerMode,
} from "@/lib/studyPreferences";
import {
  getStoredAudioAutoplay,
  setStoredAudioAutoplay,
} from "@/lib/audio/autoplayPreference";
import { speechBuildEnabled, speechOffOnDevice } from "@/lib/audio/browserSpeech";
import { useStoredStudyPace, useQuickReviewActive } from "@/hooks/useStudyPace";
import { useQuickReviewChange } from "@/components/QuickReviewOverrideConfirm";
import { reviewTimingNote } from "@/lib/reviewTiming";
import { autoAdvanceAvailable } from "@/lib/studyPace";
import {
  DEFAULT_EXERCISE_TYPES,
  getStoredExerciseTypes,
  serializeExerciseTypes,
  setStoredExerciseTypes,
  type ExerciseTypeSelection,
} from "@/lib/exerciseTypes";
import { sendPracticeChoice } from "@/lib/syncSettings";
import {
  getDeviceId,
  loadReportErrors,
  loadQuarantined,
  countDeferredSyncEvents,
  discardQuarantined,
  type AnyEvent,
} from "@/lib/events";
import { ModalitySuspensionControl } from "@/components/ModalitySuspensionControl";
import { markedWords } from "@/lib/markedWords";
import { knownMarkedSet, invalidate } from "@/lib/scheduler";
import { ALREADY_KNOWN_TIERS } from "@/lib/alreadyKnownTiers";
import {
  clearSyncNotice,
  getSyncState,
  subscribeSyncStatus,
  syncNow,
  type SyncState,
} from "@/lib/sync";
import { showToast } from "@/lib/toast";
import { getClockOffsetDays, resetClock, schedulingToday, setClockOffsetDays } from "@/lib/clock";
import { ProductAffiliationNotice } from "@/components/ProductAffiliationNotice";
import { LegalLinks } from "@/components/LegalLinks";
import { LearnCountSelector } from "@/components/LearnCountSelector";
import { ExerciseTypeToggles } from "@/components/ExerciseTypeToggles";
import { CardStyleChoice, CARD_STYLE_COPY } from "@/components/CardStyleChoice";
import { SentencePracticeModePicker } from "@/components/SentencePracticeModePicker";
import { useDueTotal } from "@/hooks/useDueTotal";
import { studyPlanLines } from "@/lib/learnerTerms";
import { SettingsRow } from "./SettingsRow";
import { SETTINGS_COPY, joinSummary, retentionSummary, revealSettingsTarget, settingsHashId, studyPlanSummary, syncStatusLabel } from "./settingsRows";
import { appearanceCaption } from "@/lib/appearance/previewSample";
import { useShownAppearance, useShownMode } from "@/hooks/useAppearance";
import { cardStyleOf } from "@/lib/cardStyle";
import { PACE_LABELS, PacePicker } from "@/components/PacePicker";
import { AccountSettings } from "@/components/AccountSettings";
import { subscribeAccountCourse } from "@/lib/accountCourse";
import { isAnonymousGuest, startFreshMode } from "@/lib/guestAccess";
import { GuestResetDangerZone } from "./GuestResetDangerZone";
import { SetAsideReason, SyncFailureLines, syncNoticeText } from "@/components/SyncErrorNotice";
import { SyncBackendDetails } from "@/components/SyncBackendDetails";
import { VoikkoLicenseNotice } from "@/components/VoikkoLicenseNotice";
import { useIsOwner } from "@/lib/useIsOwner";
import { readOwnerWholeCourse, writeOwnerWholeCourse } from "@/lib/courseGatingState";
import { accountsConfigured } from "@/lib/account";
import { learningModeToggleShown } from "@/lib/learningMode";
import { LEARNING_MODE_CHANGE_EVENT, getPersistedLearningMode, getStoredLearningMode, switchStoredLearningMode, updatePersistedLearningMode, updateStoredLearningMode, type LearnerMode, type LearningModeRecord, type SelfDirectedControl } from "@/lib/learningChoices";
import { lakeOpenNow } from "@/lib/lakeAccess";
import { LearningModeSettings, MODE_COPY, SELF_DIRECTED_ROWS } from "@/components/LearningModeControls";
import styles from "@/components/ForestSettings.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import { useOfflineOn } from "@/hooks/useOfflineOn";
import { selectLearnCount } from "@/components/LearnCountSelector";
import { BackChevron, RowChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";
import controls from "@/components/LakelandControls.module.css";
import { storageFallbackActive, subscribeStorageFallback } from "@/lib/safeStorage";
import { StorageNotice } from "./StorageNotice";
import { OfflineStorageSection } from "./OfflineStorageSection";
import { AndroidVoiceNotice } from "./AndroidVoiceNotice";
import { AndroidUpdateSettings } from "@/components/AndroidUpdate";
import { settingsAudioCopy } from "./audioCopy";

function DesktopMediaStatusNotice({ status, noteClass }: { status: DesktopMediaStatus; noteClass: string }) {
  if (!status) return null;
  const copy = settingsAudioCopy(document.documentElement.lang);
  return <p className={noteClass}>{status === "ready" ? copy.mediaReady : copy.mediaLimited}</p>;
}

/** The exercise-type chips in the Lakeland look (ExerciseTypeToggles). */
const LAKELAND_TOGGLES = { group: controls.chips, toggle: controls.chip, check: controls.check };

/**
 * The header gear and the session-end screen both link to Settings.
 *
 * Sections:
 * - Language: reuses the existing sv/fi switcher (same storage key as
 *   page.tsx/library/home, so changing it here changes it everywhere).
 * - Session defaults: reuses the existing learn/review count pickers
 *   (same storage keys as the session-start sheet).
 * - Study preferences: pace, exercise types, sentence-practice mode, immediate
 *   review, and the "Forgiving case" typing tolerance. Pace is
 *   hidden when auto-advance is off. Typed answers match case-insensitively
 *   when ON (default; phone keyboards auto-capitalize). Diacritics strict,
 *   except per-language rules (answerCheck.ts).
 * - Scheduler: desired-retention slider, wired into ts-fsrs via
 *   generatorParameters({request_retention}) in src/lib/scheduler.ts. On
 *   change, scheduler.ts's invalidate() drops the FSRS instance and the
 *   replay cache, so the very next dueNids/getState/etc. call fully
 *   re-replays the whole event log under the new retention — there is no
 *   incremental update for a scheduling-parameter change.
 * - Device: read-only Device ID + sync status (src/lib/sync.ts).
 * - Beta testing: the build, Known issues, and the optional feedback
 *   mail link with its address, only when the product has one.
 */
export default function SettingsPage() {
  const isOwner = useIsOwner();
  const nextBuild = useNextBuild();
  const [wholeCourse, setWholeCourse] = useState(false);
  useEffect(() => { setWholeCourse(readOwnerWholeCourse()); }, [isOwner]);
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [mediaStatus, setMediaStatus] = useState<DesktopMediaStatus>(null);
  const [desktopShell, setDesktopShell] = useState(false);
  // The offline part shows only while offline use is on.
  const offlineOn = useOfflineOn();
  const [learnCount, setLearnCount] = useState<LearnCount>(5);
  const [reviewCount, setReviewCount] = useState<ReviewCount>(20);
  const [retention, setRetention] = useState(0.9);
  const [alreadyKnownScheduling, setAlreadyKnownScheduling] =
    useState<AlreadyKnownScheduling>("90");
  const [forgivingCase, setForgivingCase] = useState(true);
  const [showPos, setShowPos] = useState(true);
  // The theme on <html>, subscribed: the header's button and the Reader's
  // page colour change it too, and "Light mode" follows.
  const theme = useTheme();
  const [exerciseTypes, setExerciseTypes] = useState<ExerciseTypeSelection>(
    DEFAULT_EXERCISE_TYPES
  );
  const [typingAvailable, setTypingAvailable] = useState(true);
  const [immediateReview, setImmediateReview] = useState(false);
  const [separateStyle, setSeparateStyle] = useState(false);
  const [nonGuided, setNonGuided] = useState(false);
  const [learningMode, setLearningMode] = useState<LearningModeRecord | null>(null);
  const [failedLearningMode, setFailedLearningMode] = useState<LearnerMode | null>(null);
  const [learningModePending, setLearningModePending] = useState(false);
  const courseShown = useRef<LanguageCode | null>(null);
  const switchingLearningMode = useRef<object | null>(null);
  const learningModeFromPersisted = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const focusModeAfterRetry = useRef(false);
  const [clozeAnswerMode, setClozeAnswerMode] =
    useState<ClozeAnswerMode>("typed");
  const [autoplayAudio, setAutoplayAudio] = useState(false);
  const [audioAvailable, setAudioAvailable] = useState(false);
  const [deviceId, setDeviceId] = useState("");
  const [clockOffsetDays, setClockOffsetDaysState] = useState(0);
  const [parked, setParked] = useState<AnyEvent[]>([]);
  const [pendingDeferred, setPendingDeferred] = useState(0);
  const [syncState, setSyncState] = useState<SyncState>({
    status: "idle",
    backend: "github",
    accountEmail: null,
    lastSyncAt: null,
    lastError: null,
    detail: null,
    notice: null,
  });

  useEffect(() => {
    setDesktopShell(isDesktopShell());
    setMediaStatus(desktopMediaStatus());
    const shown = getStoredLanguage();
    courseShown.current = shown;
    setLang(shown);
    setLearnCount(getStoredLearnCount());
    setReviewCount(getStoredReviewCount());
    setRetention(getStoredRetention());
    setAlreadyKnownScheduling(getStoredAlreadyKnownScheduling());
    setForgivingCase(getStoredForgivingCase());
    setShowPos(getStoredShowPos());
    setExerciseTypes(getStoredExerciseTypes());
    setTypingAvailable(getStoredTypingExercisesEnabled());
    setImmediateReview(getStoredImmediateReviewEnabled());
    setSeparateStyle(getStoredGuidedSeparateStyle(getStoredLanguage()));
    setNonGuided(getStoredNonGuidedMode(getStoredLanguage()));
    setLearningMode(getStoredLearningMode(getStoredLanguage()));
    setClozeAnswerMode(getStoredClozeAnswerMode());
    setDeviceId(getDeviceId());
    setClockOffsetDaysState(getClockOffsetDays());
    setAutoplayAudio(getStoredAudioAutoplay());
    let off = false;
    try {
      off = speechOffOnDevice(window.localStorage);
    } catch {
      /* not off */
    }
    setAudioAvailable(speechBuildEnabled() && !off);
  }, []);

  useEffect(() => subscribeSyncStatus(setSyncState), []);
  useEffect(() => subscribeAccountCourse(() => {
    const next = getStoredLanguage();
    setLang(next);
    setLearnCount(getStoredLearnCount());
    setForgivingCase(getStoredForgivingCase());
    setExerciseTypes(getStoredExerciseTypes());
    setTypingAvailable(getStoredTypingExercisesEnabled());
    setClozeAnswerMode(getStoredClozeAnswerMode());
    if (switchingLearningMode.current === null && !learningModeFromPersisted.current) {
      setLearningMode(getStoredLearningMode(next));
    }
    if (next === courseShown.current) return;
    courseShown.current = next;
    setSeparateStyle(getStoredGuidedSeparateStyle(next));
    setNonGuided(getStoredNonGuidedMode(next));
    setLearningMode(getStoredLearningMode(next));
    setFailedLearningMode(null);
    setLearningModePending(false);
    learningModeFromPersisted.current = false;
    focusModeAfterRetry.current = false;
    switchingLearningMode.current = null;
  }), []);

  // Storage refused or full, so changes here last for this page only.
  const [storageLimited, setStorageLimited] = useState(false);
  useEffect(() => {
    setStorageLimited(storageFallbackActive());
    return subscribeStorageFallback(() => setStorageLimited(true));
  }, []);

  // The Owner card mounts after its lookup, so revisit #owner when it appears.
  const ownerCardShown = learningModeToggleShown(isOwner, accountsConfigured());
  // A link to a Settings id (#study-preferences, #offline, #learning-mode,
  // #owner, #testing) opens the rows around it and scrolls there. The page
  // renders only after its first effect, so the browser cannot do it itself.
  // Scrolling and opening only; nothing here decides access.
  useEffect(() => {
    if (!lang) return;
    const reveal = () => revealSettingsTarget(settingsHashId(window.location.hash));
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, [lang, ownerCardShown]);

  // Re-read after every sync: a push can park a new event, and the previous
  // notice gave no way to see which one.
  useEffect(() => {
    let current = true;
    void loadQuarantined().then((items) => {
      if (current) setParked(items);
    }).catch(() => undefined);
    if (syncState.backend === "account") {
      void countDeferredSyncEvents().then((count) => {
        if (current) setPendingDeferred(count);
      }).catch(() => undefined);
    } else {
      setPendingDeferred(0);
    }
    return () => { current = false; };
  }, [syncState.backend, syncState.lastSyncAt, syncState.notice, syncState.quarantineRevision]);

  const discardParked = useCallback(async () => {
    const removed = await discardQuarantined(parked.map((event) => event.id));
    setParked(await loadQuarantined());
    clearSyncNotice();
    showToast({
      message:
        removed === 1 ? "1 set-aside event discarded" : `${removed} set-aside events discarded`,
    });
  }, [parked]);

  const handleReviewCountChange = useCallback((next: ReviewCount) => {
    setStoredReviewCount(next);
    setReviewCount(next);
  }, []);

  const handleRetentionChange = useCallback((next: number) => {
    setStoredRetention(next);
    setRetention(next);
  }, []);

  const handleAlreadyKnownSchedulingChange = useCallback(
    (next: AlreadyKnownScheduling) => {
      setStoredAlreadyKnownScheduling(next);
      setAlreadyKnownScheduling(next);
    },
    []
  );

  const handleForgivingCaseChange = useCallback((next: boolean) => {
    const write = setStoredForgivingCase(next);
    if (!write) {
      setForgivingCase(next);
      return;
    }
    void write.then(() => setForgivingCase(getStoredForgivingCase())).catch(() => {
      showToast({ message: "Couldn’t save Forgiving case. Try again." });
    });
  }, []);

  const handleShowPosChange = useCallback((next: boolean) => {
    setStoredShowPos(next);
    setShowPos(next);
  }, []);

  // A reset puts the two lesson style choices back to their defaults (guidedStyleReset.ts): read them again.
  useEffect(() => {
    const reread = () => {
      setSeparateStyle(getStoredGuidedSeparateStyle(getStoredLanguage()));
      setNonGuided(getStoredNonGuidedMode(getStoredLanguage()));
    };
    window.addEventListener(GUIDED_STYLE_RESET_EVENT, reread);
    return () => window.removeEventListener(GUIDED_STYLE_RESET_EVENT, reread);
  }, []);

  // Reset all progress (here, or synced from another device) removes the mode choice: show no mode, and drop a failed choice's Retry.
  useEffect(() => {
    const forgetClearedMode = () => {
      if (getStoredLearningMode(getStoredLanguage()) !== null) return;
      learningModeFromPersisted.current = false;
      setLearningMode(null);
      setFailedLearningMode(null);
    };
    window.addEventListener(LEARNING_MODE_CHANGE_EVENT, forgetClearedMode);
    return () => window.removeEventListener(LEARNING_MODE_CHANGE_EVENT, forgetClearedMode);
  }, []);

  const handleThemeChange = useCallback(() => {
    toggleTheme();
  }, []);

  const handleImmediateReviewChange = useCallback((next: boolean) => {
    setStoredImmediateReviewEnabled(next);
    setImmediateReview(next);
  }, []);

  // Show lesson style only for languages with Guided lessons.
  // Not for a guest, who has only Guided: the two older switches would do nothing.
  const guidedStyleShown = lang !== null && guidedBuildEnabled() && GUIDED_LANGUAGES.includes(lang) && !isAnonymousGuest();
  const patternsShown = guidedStyleShown;
  const handleSeparateStyleChange = useCallback((next: boolean) => {
    if (!lang) return;
    setStoredGuidedSeparateStyle(lang, next);
    setSeparateStyle(next);
  }, [lang]);
  // The row reads "Grammar Patterns in lessons", on by default; off is non-guided mode (nonGuidedMode.ts).
  const handlePatternsChange = useCallback((next: boolean) => {
    if (!lang) return;
    setStoredNonGuidedMode(lang, !next);
    setNonGuided(!next);
  }, [lang]);

  // The mode choice keeps everything open now; pressing the mode
  // already chosen changes nothing (before the access read); a control changes one field.
  const handleLearningMode = useCallback((mode: LearnerMode) => {
    if (!lang || switchingLearningMode.current !== null) return;
    const turn = {};
    switchingLearningMode.current = turn;
    setLearningModePending(true);
    let rejected = false;
    void switchStoredLearningMode(lang, mode, () => lakeOpenNow(lang)).then((next) => {
      if (switchingLearningMode.current !== turn) return;
      setLearningMode(next);
    }, () => {
      if (switchingLearningMode.current !== turn) return;
      rejected = true;
      const committed = getPersistedLearningMode(lang);
      if (committed !== undefined) {
        learningModeFromPersisted.current = true;
        setLearningMode(committed);
      }
      setFailedLearningMode(mode);
    }).finally(() => {
      if (switchingLearningMode.current !== turn) return;
      if (!rejected) {
        learningModeFromPersisted.current = false;
        // Retry stays mounted until a success; then focus returns to the selected mode.
        focusModeAfterRetry.current = retryButton.current !== null && document.activeElement === retryButton.current;
        setFailedLearningMode(null);
      }
      setLearningModePending(false);
      switchingLearningMode.current = null;
    });
  }, [lang]);
  useEffect(() => {
    if (failedLearningMode || !focusModeAfterRetry.current) return;
    focusModeAfterRetry.current = false;
    document.querySelector<HTMLElement>('#learning-mode [data-learning-mode] [aria-pressed="true"]')?.focus();
  }, [failedLearningMode]);
  const handleLearningModeControl = useCallback((control: SelfDirectedControl, value: boolean) => {
    if (!lang) return;
    if (learningModeFromPersisted.current) {
      const next = updatePersistedLearningMode(lang, control, value);
      if (next !== undefined) setLearningMode(next);
      return;
    }
    setLearningMode(updateStoredLearningMode(lang, control, value));
  }, [lang]);
  // Both looks show all three Self-directed controls, whatever patternsShown is.
  const learningModeControls = SELF_DIRECTED_ROWS;

  const handleClozeAnswerModeChange = useCallback((next: ClozeAnswerMode) => {
    setStoredClozeAnswerMode(next);
    setClozeAnswerMode(next);
    sendPracticeChoice({
      key: "sentence_practice",
      value: next === "english_definition" ? "multiple_choice" : next,
    });
  }, []);

  const handleAutoplayAudioChange = useCallback((next: boolean) => {
    setStoredAudioAutoplay(next);
    setAutoplayAudio(next);
  }, []);

  const pace = useStoredStudyPace();
  const quickActive = useQuickReviewActive();
  const quickChange = useQuickReviewChange();
  const shownAppearance = useShownAppearance();
  const shownMode = useShownMode();
  const changeExerciseTypes = useCallback((next: ExerciseTypeSelection) => {
    const stored = setStoredExerciseTypes(next);
    setExerciseTypes(stored);
    setTypingAvailable(getStoredTypingExercisesEnabled());
    sendPracticeChoice({ key: "exercise_types", value: serializeExerciseTypes(stored) });
  }, []);

  const advanceClock = useCallback(() => {
    const nextOffset = setClockOffsetDays(clockOffsetDays + 1);
    setClockOffsetDaysState(nextOffset);
    invalidate();
  }, [clockOffsetDays]);

  const restoreRealTime = useCallback(() => {
    resetClock();
    setClockOffsetDaysState(0);
    invalidate();
  }, []);
  if (!lang) return null;

  const appVersion = process.env.NEXT_PUBLIC_APP_VERSION;
  const versionLineText = PRODUCT.id === "omalang" && appVersion !== undefined
    ? versionLine(PRODUCT.displayName, appVersion, process.env.NEXT_PUBLIC_RELEASE_NAME ?? "")
    : null;

  // Nobody is signed in, so there is nothing to sync with. Someone whose sign-in has run out keeps the sync rows
  // and their "Sign in to sync"; Lab syncs through GitHub without an account.
  const noAccount = PRODUCT.id !== "lab" && startFreshMode() !== "account" && syncState.status !== "needs-sign-in";

  const learningModeFailure = failedLearningMode && (
    <div className={nextBuild ? `${lk.setting} ${lk.stacked}` : styles.panelCompact}>
      <p className={nextBuild ? lk.note : styles.description} role="alert">
        {learningModePending ? "Saving learning mode." : "Learning mode did not save."}
      </p>
      <button
        ref={retryButton}
        type="button"
        className={nextBuild ? lk.secondary : styles.testingSecondary}
        onClick={() => handleLearningMode(failedLearningMode)}
      >
        Retry
      </button>
    </div>
  );

  // Group Settings by task into Learning, Display & device and
  // Advanced settings rows, with Account first and the Danger zone last.
  if (nextBuild) {
    const retentionShare = (retention - MIN_RETENTION) / (MAX_RETENTION - MIN_RETENTION);
    const modeLabel = isAnonymousGuest() ? MODE_COPY.guided
      : learningMode ? (learningMode.mode === "guided" ? MODE_COPY.guided : MODE_COPY.selfDirected) : null;
    const cardStyle = cardStyleOf(exerciseTypes, typingAvailable);
    const paceValue = joinSummary(
      autoAdvanceAvailable() && PACE_LABELS[pace],
      quickActive && SETTINGS_COPY.quickReview,
      cardStyle === "custom" ? SETTINGS_COPY.customStyle : CARD_STYLE_COPY[cardStyle],
    );
    return (
      <main className={lk.page} data-lk-screen="settings">
        <div className={lk.column}>
          <Link href="/" className={lk.back}>
            <BackChevron />
            Home
          </Link>
          <h1 className={lk.title}>Settings</h1>
          <StorageNotice shown={storageLimited} lakeland />

          <AccountSettings />

          <LakelandSection id="learning" title={SETTINGS_COPY.groups.learning}>
            <div className={lk.group} data-look-list="" data-settings-group="learning">
              <div className={lk.row}>
                <Link href="/language" className={lk.rowSummary}>
                  <span className={lk.label}>{SETTINGS_COPY.rows.language}</span>
                  <span className={lk.value}>{LANGUAGE_NAMES[lang]}</span>
                  <RowChevron className={lk.rowChevron} />
                </Link>
              </div>
              <SettingsRow id="study-plan" title={SETTINGS_COPY.rows.studyPlan} value={studyPlanSummary(modeLabel, learnCount, reviewCount)}>
                <div className={lk.group} data-study-plan="">
                  <div className={`${lk.setting} ${lk.stacked}`} data-study-plan-counts="">
                    <span className={lk.label}>{SETTINGS_COPY.counts.learn}</span>
                    <LakelandLearnCount value={learnCount} onChange={setLearnCount} />
                  </div>
                  <div className={`${lk.setting} ${lk.stacked}`} data-study-plan-counts="">
                    <span className={lk.label}>{SETTINGS_COPY.counts.review}</span>
                    <CountPicker options={REVIEW_COUNT_OPTIONS} value={reviewCount} onChange={handleReviewCountChange}
                      formatLabel={(o) => (o === "all" ? "All" : String(o))} lakeland />
                  </div>
                  <StudyPlanPreview lang={lang} learnCount={learnCount} reviewCount={reviewCount} />
                  <div id="learning-mode" className={lk.anchor}>
                    <LearningModeSettings lang={lang}
                      record={learningMode}
                      onMode={handleLearningMode}
                      onControl={handleLearningModeControl}
                      controls={learningModeControls}
                      guestClasses={{ group: lk.setting, name: lk.label, line: lk.note }}
                      row={({ label, detail, checked, onChange }) => (
                        <div className={lk.setting}>
                          <div className={lk.settingRow}>
                            <span className={lk.label}>{label}</span>
                            <ToggleSwitch checked={checked} onChange={onChange} ariaLabel={label} lakeland />
                          </div>
                          <p className={lk.note}>{detail}</p>
                        </div>
                      )}
                    />
                    {learningModeFailure}
                  </div>
                </div>
              </SettingsRow>
              <SettingsRow id="study-preferences" title={SETTINGS_COPY.rows.pace} value={paceValue}>
                <div className={lk.group}>
                  {autoAdvanceAvailable() && (
                    <div className={`${lk.setting} ${lk.stacked}`} data-pace-setting="">
                      <span className={lk.label}>Pace</span>
                      <PacePicker helpClassName={lk.note} look="lakeland" />
                    </div>
                  )}
                  <div className={lk.setting} data-quick-review-setting="">
                    <div className={lk.settingRow}>
                      <span className={lk.label}>Quick review</span>
                      <ToggleSwitch checked={quickActive} onChange={quickChange.onChange} buttonRef={quickChange.switchRef} ariaLabel="Quick review" lakeland />
                    </div>
                    <p className={lk.note}>{reviewTimingNote(pace, quickActive)}</p>
                  </div>
                  {quickChange.dialog}
                  <div className={`${lk.setting} ${lk.stacked}`} data-card-style-setting="">
                    <span className={lk.label}>{CARD_STYLE_COPY.title}</span>
                    <CardStyleChoice value={exerciseTypes} typingAvailable={typingAvailable} onChange={changeExerciseTypes} groupClass={controls.chips} optionClass={controls.chip} noteClass={lk.note} />
                  </div>
                  <div className={`${lk.setting} ${lk.stacked}`}>
                    <span className={lk.label}>Exercise types</span>
                    <ExerciseTypeToggles value={exerciseTypes} onChange={changeExerciseTypes} lakeland={LAKELAND_TOGGLES} />
                  </div>
                  <div className={`${lk.setting} ${lk.stacked}`}>
                    <span className={lk.label}>Sentence practice</span>
                    <SentencePracticeModePicker value={clozeAnswerMode} onChange={handleClozeAnswerModeChange} />
                  </div>
                  <div className={lk.setting}>
                    <div className={lk.settingRow}>
                      <span className={lk.label}>Immediate review</span>
                      <ToggleSwitch checked={immediateReview} onChange={handleImmediateReviewChange} ariaLabel="Immediate review" lakeland />
                    </div>
                    <p className={lk.note}>
                      Add a short review about 15 minutes after learning. The first
                      review comes after 8 hours.
                    </p>
                  </div>
                  {guidedStyleShown && lang && !learningMode && (
                    <div className={lk.setting} data-guided-style="">
                      <div className={lk.settingRow}>
                        <span className={lk.label}>Separate words, sentences, and grammar</span>
                        <ToggleSwitch checked={separateStyle} onChange={handleSeparateStyleChange} ariaLabel="Separate words, sentences, and grammar" lakeland />
                      </div>
                      <p className={lk.note}>
                        When on, {LANGUAGE_NAMES[lang]} word lessons, sentence practice, and the Grammar tab stay separate. When off, each lesson mixes all three in one session.
                      </p>
                    </div>
                  )}
                  {patternsShown && lang && !learningMode && (
                    <div className={lk.setting} data-guided-patterns="">
                      <div className={lk.settingRow}>
                        <span className={lk.label}>Grammar Patterns in lessons</span>
                        <ToggleSwitch checked={!nonGuided} onChange={handlePatternsChange} ariaLabel="Grammar Patterns in lessons" lakeland />
                      </div>
                      <p className={lk.note}>
                        When off, {LANGUAGE_NAMES[lang]} lessons teach the same words and phrases in the same order, and the grammar Patterns open in Grammar instead. Your progress stays the same either way.
                      </p>
                    </div>
                  )}
                  <div className={lk.setting}>
                    <div className={lk.settingRow}>
                      <span className={lk.label}>Forgiving case</span>
                      <ToggleSwitch checked={forgivingCase} onChange={handleForgivingCaseChange} ariaLabel="Forgiving case" lakeland />
                    </div>
                    <p className={lk.note}>
                      Ignore capitalization in typed answers. Accents and diacritics
                      still need to match.
                    </p>
                  </div>
                </div>
              </SettingsRow>
              <KnownTermsSection
                lang={lang}
                scheduling={alreadyKnownScheduling}
                onSchedulingChange={handleAlreadyKnownSchedulingChange}
                lakeland
              />
              <SettingsRow id="take-a-break" title={SETTINGS_COPY.rows.takeBreak}>
                {/* The suspension row is the sessions' own control; it takes the
                    settings' look here (LakelandSettings.module.css .break). */}
                <div className={lk.break}>
                  <ModalitySuspensionControl />
                </div>
              </SettingsRow>
            </div>
          </LakelandSection>

          <LakelandSection id="display" title={SETTINGS_COPY.groups.display}>
            <div className={lk.group} data-look-list="" data-settings-group="display">
              <SettingsRow id="appearance" title={SETTINGS_COPY.rows.appearance}
                value={shownAppearance && shownMode ? appearanceCaption(shownAppearance, shownMode) : null}>
                <AppearanceSettings lang={lang} />
              </SettingsRow>
              <SettingsRow id="cards" title={SETTINGS_COPY.rows.cards}>
                <div className={lk.group}>
                  <div className={lk.setting}>
                    <div className={lk.settingRow}>
                      <span className={lk.label}>Show part of speech</span>
                      <ToggleSwitch checked={showPos} onChange={handleShowPosChange} ariaLabel="Show part of speech" lakeland />
                    </div>
                    <p className={lk.note}>
                      Shows a noun/verb/adjective chip from the next card.
                    </p>
                  </div>
                  {audioAvailable && (
                    <div className={lk.setting}>
                      <div className={lk.settingRow}>
                        <span className={lk.label}>Play audio automatically</span>
                        <ToggleSwitch checked={autoplayAudio} onChange={handleAutoplayAudioChange} ariaLabel="Play audio automatically" lakeland />
                      </div>
                      <p className={lk.note}>Plays the word when its Listen button appears, if your browser allows it.</p>
                    </div>
                  )}
                  <AndroidVoiceNotice language={lang} noteClass={lk.note} buttonClass={lk.secondary} />
                  <DesktopMediaStatusNotice status={mediaStatus} noteClass={lk.note} />
                </div>
              </SettingsRow>
              {offlineOn && !desktopShell && (
                <SettingsRow id="offline" title={SETTINGS_COPY.rows.offline}>
                  <div className={lk.group}><OfflineStorageSection guest={isAnonymousGuest()} lakeland /></div>
                </SettingsRow>
              )}
              <SettingsRow id="sync" title={SETTINGS_COPY.rows.sync} value={noAccount ? SETTINGS_COPY.noAccount : syncStatusLabel(syncState)}>
                <div className={lk.group}>
                  <div className={lk.setting}>
                    <div className={lk.settingRow}>
                      <span className={lk.label}>Device ID</span>
                      <span className={lk.code}>{deviceId}</span>
                    </div>
                  </div>
                  {!noAccount && (<>
                  <div className={lk.setting}>
                    <div className={lk.settingRow}>
                      <span className={lk.label}>Sync backend</span>
                      <span className={lk.syncValue}>
                        <SyncBackendDetails
                          backend={syncState.backend}
                          accountEmail={syncState.accountEmail}
                          localOnly={isAnonymousGuest()}
                        />
                      </span>
                    </div>
                  </div>
                  <div className={lk.setting}>
                    <div className={lk.settingRow}>
                      <span className={lk.label}>Sync status</span>
                      <SyncStatusBadge state={syncState} lakeland />
                    </div>
                    {!isAnonymousGuest() ? (
                      <button
                        type="button"
                        disabled={syncState.status === "syncing"}
                        onClick={() => void syncNow()}
                        className={lk.textAction}
                      >
                        {syncState.status === "syncing" ? "Syncing…" : "Sync now"}
                      </button>
                    ) : null}
                    {syncState.notice && <p className={lk.syncNotice}>{syncNoticeText(syncState.notice)}</p>}
                    <SyncFailureLines state={syncState} className={lk.syncError} />
                    {syncState.lastSyncAt && (
                      <p className={lk.note}>
                        Last synced {new Date(syncState.lastSyncAt).toLocaleString()}
                      </p>
                    )}
                  </div>
                  </>)}
                  {pendingDeferred > 0 && (
                    <p className={lk.note}>{pendingDeferred} {pendingDeferred === 1 ? "item needs" : "items need"} a newer app version</p>
                  )}
                  {parked.length > 0 && (
                    <div className={lk.setAside}>
                      <span className={lk.label}>{parked.length} {parked.length === 1 ? "item" : "items"} not synced</span>
                      <p className={`${lk.note} ${lk.noteAfterLabel}`}>
                        The server rejected these. They stay on this device and are never
                        retried automatically.
                      </p>
                      <ul className={lk.setAsideList}>
                        {parked.map((event) => (
                          <li key={event.id}>
                            <b>{event.type}</b>{" "}
                            <span>{new Date(event.ts).toLocaleString()}</span>
                            <SetAsideReason reason={event.quarantined?.reason} />
                          </li>
                        ))}
                      </ul>
                      <div className={lk.actions}>
                        <button type="button" onClick={() => void discardParked()} className={lk.secondary}>
                          Discard them
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </SettingsRow>
            </div>
          </LakelandSection>

          <LakelandSection id="advanced" title={SETTINGS_COPY.groups.advanced}>
            <div className={lk.group} data-look-list="" data-settings-group="advanced">
              <SettingsRow id="scheduler" title={SETTINGS_COPY.rows.scheduler} value={retentionSummary(retention)}>
                <div className={lk.group}>
                  <div className={`${lk.setting} ${lk.stacked}`}>
                    <div className={lk.rangeHead}>
                      <span className={lk.label}>Desired retention</span>
                      <span className={lk.rangeValue}>{Math.round(retention * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={MIN_RETENTION}
                      max={MAX_RETENTION}
                      step={0.01}
                      value={retention}
                      onChange={(e) => handleRetentionChange(Number(e.target.value))}
                      aria-label="Desired retention"
                      className={lk.range}
                      style={{ "--lk-range": `${Math.round(retentionShare * 1000) / 10}%` } as React.CSSProperties}
                    />
                    <div className={lk.rangeScale}>
                      <span>{Math.round(MIN_RETENTION * 100)}%</span>
                      <span>{Math.round(MAX_RETENTION * 100)}%</span>
                    </div>
                    <p className={lk.note}>
                      Higher retention shortens review intervals; lower retention
                      lengthens them. Changes recalculate schedules from your review
                      history when you next open a session.
                    </p>
                  </div>
                </div>
              </SettingsRow>
            </div>
          </LakelandSection>

          <ReportedErrorsSection lang={lang} lakeland />

          <LakelandSection title="Beta testing">
            <div className={lk.group} data-look-list="">
              <div className={lk.setting}>
                <div className={lk.settingRow}>
                  <span className={lk.label}>Build</span>
                  <span className={lk.code}>{buildLabel()}</span>
                </div>
              </div>
              <AndroidUpdateSettings
                look="lakeland"
                classes={{ container: lk.setting, row: lk.settingRow, label: lk.label, note: lk.note, switch: lk.switch, button: lk.secondary }}
              />
              <Link href="/known-issues" className={`${lk.setting} ${lk.link}`}>
                <span className={lk.label}>Known issues</span>
                <span />
                <RowChevron className={lk.chevron} />
              </Link>
              <FeedbackLink
                email={PRODUCT.feedbackEmail}
                build={buildLabel()}
                language={lang}
                languages={PRODUCT.languageAllowlist}
                look="lakeland"
                route="settings"
              />
            </div>
          </LakelandSection>

          <div className={lk.fine}>
            <ProductAffiliationNotice />
            <LegalLinks className={lk.links} />
          </div>

          <VoikkoLicenseNotice />

          <DangerZoneSection lang={lang} lakeland />

          {isOwner && (
            <section id="testing" className={`${lk.section} ${lk.testing}`}>
              <h2 className={lk.sectionTitle}>Testing</h2>
              <div className={lk.group} data-look-list="">
                <div className={`${lk.setting} ${lk.stacked}`}>
                  <div className={lk.testingHead}>
                    <div>
                      <p className={lk.eyebrow}>Effective date</p>
                      <p className={lk.testingDate}>
                        {schedulingToday().toLocaleDateString(undefined, {
                          weekday: "long",
                          year: "numeric",
                          month: "long",
                          day: "numeric",
                        })}
                      </p>
                    </div>
                    <span className={lk.offset}>+{clockOffsetDays}d</span>
                  </div>
                  <div className={lk.actions}>
                    <button
                      type="button"
                      disabled={clockOffsetDays >= 365}
                      onClick={advanceClock}
                      className={lk.secondary}
                    >
                      Advance one day
                    </button>
                    <button
                      type="button"
                      disabled={clockOffsetDays === 0}
                      onClick={restoreRealTime}
                      className={lk.secondary}
                    >
                      Reset to real time
                    </button>
                  </div>
                  <p className={lk.note}>
                    Advancing time affects scheduling and recorded reviews on this device and pauses sync until reset. Recommended on test profiles.
                  </p>
                </div>
              </div>
            </section>
          )}

          {/* Test view lets the account holder start any pathway or lesson without writing unlock events. */}
          {learningModeToggleShown(isOwner, accountsConfigured()) && (
            <LakelandSection id="owner" title="Owner">
              <div className={lk.group} data-look-list="">
                <div className={lk.setting}>
                  <div className={lk.settingRow}>
                    <span className={lk.label}>Test view</span>
                    <ToggleSwitch
                      checked={wholeCourse}
                      onChange={(next) => { writeOwnerWholeCourse(next); setWholeCourse(next); }}
                      ariaLabel="Test view"
                      lakeland
                    />
                  </div>
                  <p className={lk.note}>
                    Opens every pathway, lesson and feature on this device. Lessons you learn here count as normal progress.
                  </p>
                </div>
              </div>
              <p className={lk.note}>Only the owner account sees this section.</p>
            </LakelandSection>
          )}
        </div>
        {versionLineText !== null && (
          <p data-version-line="" className={lk.versionLine}>{versionLineText}</p>
        )}
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link
          href="/"
          aria-label="Back"
          className={styles.backLink}
        >
          ←
        </Link>
        <h1 className={styles.pageTitle}>
          Settings
        </h1>
      </header>
      <StorageNotice shown={storageLimited} />

      <AccountSettings />

      <Section title="Language">
        {/* Language selection moved to its own page (plan step 2) — this is
            the same compact button Home/Path/Library carry. */}
        <Link
          href="/language"
          className={styles.linkRow}
        >
          <span className={styles.rowLabel}>
            Current language
          </span>
          <span className={styles.linkValue}>
            {lang}
            <span aria-hidden>
              ▸
            </span>
          </span>
        </Link>
      </Section>

      <Section title="Appearance">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <Row label="Light mode">
            <ToggleSwitch
              checked={theme === "light"}
              onChange={handleThemeChange}
              ariaLabel="Light mode"
            />
          </Row>
        </div>
      </Section>

      <Section title="Session defaults">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <Row label="Review count">
            <CountPicker
              options={REVIEW_COUNT_OPTIONS}
              value={reviewCount}
              onChange={handleReviewCountChange}
              formatLabel={(o) => (o === "all" ? "All" : String(o))}
            />
          </Row>
          <Row label="Learn count">
            <LearnCountSelector
              value={learnCount}
              onChange={setLearnCount}
            />
          </Row>
        </div>
      </Section>

      <Section id="learning-mode" title={MODE_COPY.settingsTitle}>
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <LearningModeSettings lang={lang}
            record={learningMode}
            onMode={handleLearningMode}
            onControl={handleLearningModeControl}
            controls={learningModeControls}
            guestClasses={{ name: styles.rowLabel, line: styles.description }}
            row={({ label, detail, checked, onChange }) => (
              <>
                <Row label={label}>
                  <ToggleSwitch checked={checked} onChange={onChange} ariaLabel={label} />
                </Row>
                <p className={styles.description}>{detail}</p>
              </>
            )}
          />
          {learningModeFailure}
        </div>
      </Section>

      <Section id="study-preferences" title="Study preferences">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          {autoAdvanceAvailable() && (
            <>
              <div className={styles.panelCompact}>
                <span className={styles.rowLabel}>
                  Pace
                </span>
                <PacePicker helpClassName={styles.description} look="off" />
              </div>
              <div className={styles.divider} />
            </>
          )}
          <div className={styles.panelCompact} data-card-style-setting="">
            <span className={styles.rowLabel}>{CARD_STYLE_COPY.title}</span>
            <CardStyleChoice value={exerciseTypes} typingAvailable={typingAvailable} onChange={changeExerciseTypes} noteClass={styles.description} />
          </div>
          <div className={styles.divider} />
          <div className={styles.panelCompact}>
            <span className={styles.rowLabel}>
              Exercise types
            </span>
            <ExerciseTypeToggles
              value={exerciseTypes}
              onChange={changeExerciseTypes}
              className="max-w-none"
            />
          </div>
          <div className={styles.divider} />
          <div className={styles.panelCompact}>
            <span className={styles.rowLabel}>
              Sentence practice
            </span>
            <SentencePracticeModePicker
              value={clozeAnswerMode}
              onChange={handleClozeAnswerModeChange}
            />
          </div>
          <div className={styles.divider} />
          <Row label="Immediate review">
            <ToggleSwitch
              checked={immediateReview}
              onChange={handleImmediateReviewChange}
              ariaLabel="Immediate review"
            />
          </Row>
          <p className={styles.description}>
            Add a short review about 15 minutes after learning. The first
            review comes after 8 hours.
          </p>
          {guidedStyleShown && lang && !learningMode && (
            <div data-guided-style="">
              <div className={styles.divider} />
              <Row label="Separate words, sentences, and grammar">
                <ToggleSwitch checked={separateStyle} onChange={handleSeparateStyleChange} ariaLabel="Separate words, sentences, and grammar" />
              </Row>
              <p className={styles.description}>
                When on, {LANGUAGE_NAMES[lang]} word lessons, sentence practice, and the Grammar tab stay separate. When off, each lesson mixes all three in one session.
              </p>
            </div>
          )}
          {patternsShown && lang && !learningMode && (
            <div data-guided-patterns="">
              <div className={styles.divider} />
              <Row label="Grammar Patterns in lessons">
                <ToggleSwitch checked={!nonGuided} onChange={handlePatternsChange} ariaLabel="Grammar Patterns in lessons" />
              </Row>
              <p className={styles.description}>
                When off, {LANGUAGE_NAMES[lang]} lessons teach the same words and phrases in the same order, and the grammar Patterns open in Grammar instead. Your progress stays the same either way.
              </p>
            </div>
          )}
          <div className={styles.divider} />
          <Row label="Forgiving case">
            <ToggleSwitch
              checked={forgivingCase}
              onChange={handleForgivingCaseChange}
              ariaLabel="Forgiving case"
            />
          </Row>
          <p className={styles.description}>
            Ignore capitalization in typed answers. Accents and diacritics
            still need to match.
          </p>
        </div>
      </Section>

      {/* Generic over the modality registry, so this section grows a row when
          audio registers rather than needing a second bespoke control. Rows
          for modalities that are already switched off render nothing. */}
      <Section title={SETTINGS_COPY.rows.takeBreak}>
        <ModalitySuspensionControl />
      </Section>

      <Section title="Cards">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <Row label="Show part of speech">
            <ToggleSwitch
              checked={showPos}
              onChange={handleShowPosChange}
              ariaLabel="Show part of speech"
            />
          </Row>
          <p className={styles.description}>
            Shows a noun/verb/adjective chip from the next card.
          </p>
          {audioAvailable && (
            <>
              <div className={styles.divider} />
              <Row label="Play audio automatically">
                <ToggleSwitch
                  checked={autoplayAudio}
                  onChange={handleAutoplayAudioChange}
                  ariaLabel="Play audio automatically"
                />
              </Row>
              <p className={styles.description}>
                Plays the word when its Listen button appears, if your browser allows it.
              </p>
            </>
          )}
          <AndroidVoiceNotice language={lang} noteClass={styles.description} buttonClass={styles.secondaryButton} />
          <DesktopMediaStatusNotice status={mediaStatus} noteClass={styles.description} />
        </div>
      </Section>

      <Section title="Scheduler">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <div className={styles.rangeHeader}>
            <span>Desired retention</span>
            <span className={styles.rangeValue}>
              {Math.round(retention * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={MIN_RETENTION}
            max={MAX_RETENTION}
            step={0.01}
            value={retention}
            onChange={(e) => handleRetentionChange(Number(e.target.value))}
            aria-label="Desired retention"
            className={styles.range}
          />
          <div className={styles.rangeScale}>
            <span>{Math.round(MIN_RETENTION * 100)}%</span>
            <span>{Math.round(MAX_RETENTION * 100)}%</span>
          </div>
          <p className={styles.description}>
            Higher retention shortens review intervals; lower retention
            lengthens them. Changes recalculate schedules from your review
            history when you next open a session.
          </p>
        </div>
      </Section>

      <KnownTermsSection
        lang={lang}
        scheduling={alreadyKnownScheduling}
        onSchedulingChange={handleAlreadyKnownSchedulingChange}
      />

      <ReportedErrorsSection lang={lang} />

      <Section title="Device">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <Row label="Device ID">
            <span className={`${styles.statusText} max-w-[60%] truncate text-right text-xs font-semibold tabular-nums text-(--color-text-dim)`}>
              {deviceId}
            </span>
          </Row>
          {noAccount ? <p className={styles.description}>{SETTINGS_COPY.noAccount}</p> : (<>
          <Row label="Sync backend">
            <SyncBackendDetails
              backend={syncState.backend}
              accountEmail={syncState.accountEmail}
              localOnly={isAnonymousGuest()}
            />
          </Row>
          <Row label="Sync status">
            <SyncStatusBadge state={syncState} />
          </Row>
          {/* Manual retry: sync's "unconfigured"
              latch is sticky for the app's lifetime, so a server fixed
              AFTER launch looks permanently off without this. Also the
              place where a failed sync can be tried again. */}
{!isAnonymousGuest() ? (
          <button
            type="button"
            disabled={syncState.status === "syncing"}
            onClick={() => void syncNow()}
            className={styles.syncButton}
          >
            {syncState.status === "syncing" ? "Syncing…" : "Sync now"}
          </button>
          ) : null}
          {syncState.notice && (
            <p className={`${styles.description} break-words font-bold text-(--color-cloudberry)`}>
              {syncNoticeText(syncState.notice)}
            </p>
          )}
          <SyncFailureLines state={syncState} className={`${styles.description} break-words text-(--color-grade-again)`} />
          {syncState.lastSyncAt && (
            <p className={styles.description}>
              Last synced {new Date(syncState.lastSyncAt).toLocaleString()}
            </p>
          )}
          </>)}
          {pendingDeferred > 0 && (
            <p className={styles.description}>{pendingDeferred} {pendingDeferred === 1 ? "item needs" : "items need"} a newer app version</p>
          )}
          {/* Set-aside events were previously invisible: the notice said some
              existed and offered nothing to look at or act on, so a single
              malformed event nagged forever. loadQuarantined() had been written
              for this and was only ever called by tests. */}
          {parked.length > 0 && (
            <div className={styles.quarantine}>
              <p className={styles.quarantineTitle}>
                {parked.length} {parked.length === 1 ? "item" : "items"} not synced
              </p>
              <p className={styles.description}>
                The server rejected these. They stay on this device and are never
                retried automatically.
              </p>
              <ul className={styles.quarantineList}>
                {parked.map((event) => (
                  <li key={event.id}>
                    <span className="font-black">{event.type}</span>{" "}
                    <span className="text-(--color-text-dim)">
                      {new Date(event.ts).toLocaleString()}
                    </span>
                    <SetAsideReason reason={event.quarantined?.reason} className="break-words text-(--color-text-faint)" />
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => void discardParked()}
                className={styles.secondaryButton}
              >
                Discard them
              </button>
            </div>
          )}
        </div>
      </Section>

      {offlineOn && !desktopShell && (
        <Section id="offline" title="Offline">
          <div className={`${styles.panel} ${styles.panelCompact}`}><OfflineStorageSection guest={isAnonymousGuest()} /></div>
        </Section>
      )}

      {/* Show the build and known issues before a tester files a report. */}
      <Section title="Beta testing">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <Row label="Build">
            <span className={`${styles.statusText} text-right text-xs font-semibold tabular-nums text-(--color-text-dim)`}>
              {buildLabel()}
            </span>
          </Row>
        </div>
        <AndroidUpdateSettings
          look="classic"
          classes={{ container: `${styles.panel} ${styles.panelCompact}`, row: styles.row, label: styles.rowLabel, note: styles.description, switch: styles.toggle, button: styles.secondaryButton }}
        />
        <Link href="/known-issues" className={styles.linkRow}>
          <span className="text-sm font-bold text-(--color-text)">Known issues</span>
          <span aria-hidden className="text-(--color-text-faint)">▸</span>
        </Link>
        <FeedbackLink
          email={PRODUCT.feedbackEmail}
          build={buildLabel()}
          language={lang}
          languages={PRODUCT.languageAllowlist}
          look="forest"
          route="settings"
        />
      </Section>

      <ProductAffiliationNotice />
      <LegalLinks
        className="flex flex-wrap gap-x-4 text-xs font-extrabold"
        linkClassName="inline-flex min-h-[44px] items-center text-(--color-accent) hover:underline"
      />

      <VoikkoLicenseNotice />

      <DangerZoneSection lang={lang} />

      {isOwner && (
      <div id="testing" className={styles.testing}>
        <Section title="Testing">
          <div className={styles.testingPanel}>
            <div className={styles.testingHeader}>
              <div>
                <span className={styles.testingLabel}>
                  Effective date
                </span>
                <span className={styles.testingDate}>
                  {schedulingToday().toLocaleDateString(undefined, {
                    weekday: "long",
                    year: "numeric",
                    month: "long",
                    day: "numeric",
                  })}
                </span>
              </div>
              <span className={styles.testingOffset}>
                +{clockOffsetDays}d
              </span>
            </div>
            <div className={styles.testingActions}>
              <button
                type="button"
                disabled={clockOffsetDays >= 365}
                onClick={advanceClock}
                className={styles.testingPrimary}
              >
                Advance one day
              </button>
              <button
                type="button"
                disabled={clockOffsetDays === 0}
                onClick={restoreRealTime}
                className={styles.testingSecondary}
              >
                Reset to real time
              </button>
            </div>
            <p className={styles.description}>
              Advancing time affects scheduling and recorded reviews on this device and pauses sync until reset. Recommended on test profiles.
            </p>
          </div>
        </Section>
      </div>
      )}

      {/* Progress in Test view counts toward pathway unlocks when it is turned off. */}
      {learningModeToggleShown(isOwner, accountsConfigured()) && (
        <Section id="owner" title="Owner">
          <div className={`${styles.panel} ${styles.panelCompact}`}>
            <Row label="Test view">
              <ToggleSwitch
                checked={wholeCourse}
                onChange={(next) => { writeOwnerWholeCourse(next); setWholeCourse(next); }}
                ariaLabel="Test view"
              />
            </Row>
            <p className={styles.description}>
              Opens every pathway, lesson and feature on this device. Lessons you learn here count as normal progress.
            </p>
          </div>
          <p className={styles.description}>Only the owner account sees this section.</p>
        </Section>
      )}
      {versionLineText !== null && (
        <p data-version-line="" className={styles.versionLine}>{versionLineText}</p>
      )}
    </main>
  );
}

/** New markers reset this language. Legacy langless markers still reset all languages. */
function DangerZoneSection({ lang, lakeland = false }: { lang: LanguageCode; lakeland?: boolean }) {
  if (isAnonymousGuest()) {
    if (lakeland) {
      return (
        <LakelandSection title="Danger zone">
          <div className={lk.group} data-look-list="">
            <div className={lk.dialogRow}><GuestResetDangerZone /></div>
            <div className={lk.dialogRow}><StartFreshDangerZone mode={startFreshMode()} /></div>
          </div>
        </LakelandSection>
      );
    }
    return (
      <Section title="Danger zone">
        <GuestResetDangerZone />
        <StartFreshDangerZone mode={startFreshMode()} />
      </Section>
    );
  }
  return <SignedInDangerZone key={lang} lang={lang} lakeland={lakeland} />;
}

export function SignedInDangerZone({ lang, lakeland = false }: { lang: LanguageCode; lakeland?: boolean }) {
  const name = progressResetName(lang);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const close = useCallback(() => {
    if (busy) return;
    setOpen(false);
    setTyped("");
    setError("");
  }, [busy]);

  // The press (progressReset.ts): a failed save shows its line and the dialog stays open.
  const confirmReset = useCallback(
    () =>
      confirmProgressReset(typed, {
        setBusy,
        setError,
        done: () => {
          setOpen(false);
          setTyped("");
        },
      }, lang),
    [typed, lang]
  );

  // The confirmation, in either look: a native modal dialog (ResetConfirmDialog).
  const dialog = open ? (
    <ResetConfirmDialog
      label="Reset all progress"
      title={progressResetTitle(name)}
      error={error}
      typed={typed}
      onTypedChange={setTyped}
      confirmLabel="Reset everything"
      busyLabel="Resetting…"
      busy={busy}
      onConfirm={() => void confirmReset()}
      onClose={close}
      returnFocus={trigger}
      lakeland={lakeland}
    >
      {lakeland ? (
        <p className={lk.dialogText}>
          {progressResetText(name)} Type{" "}
          <span className={lk.dialogWord}>{CONFIRM_WORD}</span>{" "}
          to confirm.
        </p>
      ) : (
        <p className="text-sm font-medium text-(--color-text-dim)">
          {progressResetText(name)} Type{" "}
          <span className="font-extrabold text-(--color-text)">
            {CONFIRM_WORD}
          </span>{" "}
          to confirm.
        </p>
      )}
    </ResetConfirmDialog>
  ) : null;

  if (lakeland) {
    return (
      <LakelandSection title="Danger zone">
        <div className={lk.group} data-look-list="">
          <div className={lk.dialogRow}>
            <div className={`${lk.setting} ${lk.stacked}`}>
              <span className={lk.label}>Reset all progress</span>
              <p className={`${lk.note} ${lk.noteAfterLabel}`}>
                {progressResetNote(name, startFreshMode() === "account")}
              </p>
              <button ref={trigger} type="button" onClick={() => setOpen(true)} className={lk.danger}>
                Reset all progress…
              </button>
            </div>
            {dialog}
          </div>
          <div className={lk.dialogRow}><StartFreshDangerZone mode={startFreshMode()} /></div>
        </div>
      </LakelandSection>
    );
  }

  return (
    <Section title="Danger zone">
      <div className={styles.dangerPanel}>
        <div className={styles.panelCompact}>
          <span className={styles.rowLabel}>
            Reset all progress
          </span>
          <p className={styles.description}>
            {progressResetNote(name, startFreshMode() === "account")}
          </p>
        </div>
        <button
          ref={trigger}
          type="button"
          onClick={() => setOpen(true)}
          className={styles.dangerButton}
        >
          Reset all progress…
        </button>
      </div>

      {dialog}
      <StartFreshDangerZone mode={startFreshMode()} />
    </Section>
  );
}

/** Already-known scheduling stays in Settings. The potentially long inventory
 *  and its per-word controls live on /known-words. */
function KnownTermsSection({
  lang,
  scheduling,
  onSchedulingChange,
  lakeland = false,
}: {
  lang: LanguageCode;
  scheduling: AlreadyKnownScheduling;
  onSchedulingChange: (next: AlreadyKnownScheduling) => void;
  lakeland?: boolean;
}) {
  const [knownCount, setKnownCount] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    // The same words as /known-words lists, so no number until the course is known.
    Promise.all([knownMarkedSet(lang), loadIndex(lang)])
      .then(([known, index]) => {
        if (!cancelled) setKnownCount(markedWords(known, index).length);
      })
      .catch(() => {
        if (!cancelled) setKnownCount(null);
      });
    return () => {
      cancelled = true;
      setKnownCount(null); // Another language has its own number.
    };
  }, [lang]);

  // Each label names the interval the scheduler seeds ("10 years", never
  // "Never"), and its help says the same.
  const tiers = ALREADY_KNOWN_TIERS;

  if (lakeland) {
    return (
      <SettingsRow id="already-knew" title={SETTINGS_COPY.rows.alreadyKnew} value={knownCount === null ? null : `${knownCount} marked`}>
        <div className={lk.group}>
          <div className={`${lk.setting} ${lk.stacked}`}>
            <span className={lk.label}>Already-known scheduling</span>
            <div className={lk.choices} role="radiogroup" aria-label="Already-known scheduling">
              {tiers.map((tier) => (
                <button
                  key={tier.value}
                  type="button"
                  role="radio"
                  aria-checked={scheduling === tier.value}
                  onClick={() => onSchedulingChange(tier.value)}
                  className={lk.choice}
                >
                  <span aria-hidden className={lk.radio} />
                  <span className={lk.choiceText}>
                    <span className={lk.choiceLabel}>{tier.label}</span>
                    <span className={lk.choiceNote}>{tier.consequence}</span>
                  </span>
                </button>
              ))}
            </div>
            <p className={lk.note}>
              This also changes the words you marked before.
            </p>
          </div>
          <Link href="/known-words" className={`${lk.setting} ${lk.link} ${lk.linkPlain}`}>
            <span className={lk.label}>Manage Already knew words</span>
            <span className={lk.value}>
              {knownCount === null ? "Open →" : `${knownCount} marked →`}
            </span>
          </Link>
        </div>
      </SettingsRow>
    );
  }

  return (
    <Section title="Already knew">
      <div className={styles.panel}>
        <div className={styles.panelCompact}>
          <span className={styles.rowLabel}>
            Already-known scheduling
          </span>
          <div className={styles.radioGroup} role="radiogroup" aria-label="Already-known scheduling">
            {tiers.map((tier) => {
              const selected = scheduling === tier.value;
              return (
                <button
                  key={tier.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onSchedulingChange(tier.value)}
                  className={`flex min-h-[58px] items-center gap-3 rounded-xl border-2 px-3 py-2 text-left transition-colors ${
                    selected
                      ? "border-(--color-accent) bg-(--color-surface-raised)"
                      : "border-transparent bg-(--color-surface-sunken-alt) hover:border-(--color-card-border)"
                  }`}
                >
                  <span
                    aria-hidden
                    className={`h-4 w-4 shrink-0 rounded-full border-2 ${
                      selected
                        ? "border-(--color-accent) bg-(--color-accent) shadow-[inset_0_0_0_3px_var(--color-surface-raised)]"
                        : "border-(--color-text-faint)"
                    }`}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-extrabold text-(--color-text)">
                      {tier.label}
                    </span>
                    <span className="text-xs font-medium text-(--color-text-dim)">
                      {tier.consequence}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <p className={styles.description}>
            This also changes the words you marked before.
          </p>
        </div>

        <Link
          href="/known-words"
          className={styles.radioLink}
        >
          <span className={styles.rowLabel}>
            Manage Already knew words
          </span>
          <span className="text-xs font-semibold text-(--color-text-dim)">
            {knownCount === null ? "Open →" : `${knownCount} marked →`}
          </span>
        </Link>
      </div>
    </Section>
  );
}

/** Link to /reports with a count of the current language's report events.
 *  Hidden entirely at count 0. */
function ReportedErrorsSection({ lang, lakeland = false }: { lang: LanguageCode; lakeland?: boolean }) {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadReportErrors()
      .then((evs) => {
        if (!cancelled) {
          setCount(evs.filter((ev) => (ev.lang ?? null) === lang).length);
        }
      })
      .catch(() => {
        if (!cancelled) setCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  if (count === 0) return null;

  if (lakeland) {
    return (
      <LakelandSection title="Reports">
        <div className={lk.group} data-look-list="">
          <Link href="/reports" className={`${lk.setting} ${lk.link}`}>
            <span className={lk.label}>Reported errors</span>
            <span className={lk.value}>{count}</span>
            <RowChevron className={lk.chevron} />
          </Link>
        </div>
      </LakelandSection>
    );
  }

  return (
    <Section title="Reports">
      <Link
        href="/reports"
        className={styles.linkRow}
      >
        <span className="text-sm font-bold text-(--color-text)">
          Reported errors
        </span>
        <span className="flex items-center gap-2 text-sm">
          <span className="rounded-full bg-(--color-surface-raised) px-2 py-0.5 text-xs font-extrabold tabular-nums text-(--color-grade-hard)">
            {count}
          </span>
          <span aria-hidden className="text-(--color-text-faint)">
            ▸
          </span>
        </span>
      </Link>
    </Section>
  );
}

/** Simple on/off switch (Typing section's "Forgiving case"). Renders as a
 *  pill with a sliding knob; role="switch" for assistive tech. */
function ToggleSwitch({
  buttonRef,
  checked,
  onChange,
  ariaLabel,
  lakeland = false,
}: {
  buttonRef?: React.Ref<HTMLButtonElement>;
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  /** The Lakeland look (next build): LakelandSettings.module.css (.switch). */
  lakeland?: boolean;
}) {
  return (
    <button
      type="button"
      ref={buttonRef}
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className={lakeland ? lk.switch : styles.toggle}
    >
      {/* Track and knob are drawn by ForestSettings.module.css (.toggle). */}
      <span aria-hidden />
      <span aria-hidden />
    </button>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className={styles.section}>
      <h2 className={styles.sectionTitle}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      {children}
    </div>
  );
}

/** A section of the Lakeland Settings (next build): the trail's section
 *  title over its group of rows. */
function LakelandSection({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className={lk.section}>
      <h2 className={lk.sectionTitle}>{title}</h2>
      {children}
    </section>
  );
}

/** What the two limits do with today's due words. Reads only. */
function StudyPlanPreview({ lang, learnCount, reviewCount }: { lang: LanguageCode; learnCount: LearnCount; reviewCount: ReviewCount }) {
  const totalDue = useDueTotal(lang);
  return (
    <div className={`${lk.setting} ${lk.stacked} ${lk.planLines}`} data-study-plan-preview="" aria-live="polite">
      {studyPlanLines(learnCount, reviewCount, totalDue).map((line) => (
        <p key={line} className={lk.note}>{line}</p>
      ))}
    </div>
  );
}

/** LearnCountSelector's choice in the Lakeland look (next build): the same
 *  options, labels and store (selectLearnCount), as a segmented control. */
function LakelandLearnCount({
  value,
  onChange,
}: {
  value: LearnCount;
  onChange: (next: LearnCount) => void;
}) {
  return (
    <div role="group" aria-label="New words per session" className={controls.segmented}>
      {LEARN_COUNT_OPTIONS.map((count) => (
        <button
          key={count}
          type="button"
          aria-label={`Learn ${count} new words`}
          aria-pressed={count === value}
          onClick={() => selectLearnCount(count, onChange)}
          className={controls.segment}
        >
          {count}
        </button>
      ))}
    </div>
  );
}

function SyncStatusBadge({ state, lakeland = false }: { state: SyncState; lakeland?: boolean }) {
  const label = syncStatusLabel(state);
  if (state.status === "paused") return <span role="status">{label}</span>;
  // The Lakeland look (next build): a still dot, the words in ink-2, lake-blue
  // while syncing, the danger colour on an error.
  if (lakeland) {
    const tone =
      state.status === "error" ? lk.statusError : state.status === "syncing" ? lk.statusBusy : "";
    return <span className={`${lk.status} ${tone}`}>{label}</span>;
  }
  const color =
    state.status === "error"
      ? "var(--color-grade-again)"
      : state.status === "syncing"
        ? "var(--color-accent-pop)"
        : "var(--color-text-dim)";
  return (
    <span className={styles.statusText} style={{ color }}>
      <span
        aria-hidden
        className={`h-[7px] w-[7px] rounded-full ${state.status === "syncing" ? "animate-pulse" : ""}`}
        style={{ background: color }}
      />
      {label}
    </span>
  );
}

/** Segmented count-picker chip row — copied from src/app/page.tsx's
 *  CountPicker (same "Pulse" design language) so /settings doesn't import
 *  a component from the route another concurrent task owns. */
function CountPicker<T extends string | number>({
  options,
  value,
  onChange,
  formatLabel,
  lakeland = false,
}: {
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
  formatLabel: (option: T) => string;
  /** The Lakeland look (next build): a segmented control. */
  lakeland?: boolean;
}) {
  return (
    <div className={lakeland ? `${controls.segmented} ${controls.segmentedSix}` : styles.picker} role="group" aria-label="Reviews per session">
      {options.map((option) => {
        const selected = option === value;
        return (
          <button
            key={String(option)}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option)}
            className={lakeland ? controls.segment : styles.pickerOption}
            data-selected={selected}
          >
            {formatLabel(option)}
          </button>
        );
      })}
    </div>
  );
}
