"use client";

import { buildLabel } from "@/lib/build";
import { PRODUCT } from "@/lib/product";
import { FeedbackLink } from "@/components/FeedbackLink";
import { StartFreshDangerZone } from "./StartFreshDangerZone";
import { CONFIRM_WORD, ResetConfirmDialog } from "./ResetConfirmDialog";
import { confirmProgressReset } from "./progressReset";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  LANGUAGE_NAMES,
  getStoredLanguage,
  getStoredLearnCount,
  getStoredReviewCount,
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
import { autoAdvanceAvailable } from "@/lib/studyPace";
import {
  DEFAULT_EXERCISE_TYPES,
  getStoredExerciseTypes,
  setStoredExerciseTypes,
  type ExerciseTypeSelection,
} from "@/lib/exerciseTypes";
import {
  getDeviceId,
  loadQuarantined,
  discardQuarantined,
  type AnyEvent,
} from "@/lib/events";
import { ModalitySuspensionControl } from "@/components/ModalitySuspensionControl";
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
import { PacePicker } from "@/components/PacePicker";
import { AccountSettings } from "@/components/AccountSettings";
import { isAnonymousGuest } from "@/lib/guestAccess";
import { GuestResetDangerZone } from "./GuestResetDangerZone";
import { SyncBackendDetails } from "@/components/SyncBackendDetails";
import { useIsOwner } from "@/lib/useIsOwner";
import { readOwnerWholeCourse, writeOwnerWholeCourse } from "@/lib/courseGatingState";
import { accountsConfigured } from "@/lib/account";
import { learningModeToggleShown } from "@/lib/learningMode";
import { getStoredLearningMode, switchStoredLearningMode, updateStoredLearningMode, type LearnerMode, type LearningModeRecord, type SelfDirectedControl } from "@/lib/learningChoices";
import { lakeOpenNow } from "@/lib/lakeAccess";
import { LearningModeSettings, MODE_COPY, SELF_DIRECTED_ROWS } from "@/components/LearningModeControls";
import styles from "@/components/ForestSettings.module.css";
import { useNextBuild } from "@/hooks/useNextBuild";
import { selectLearnCount } from "@/components/LearnCountSelector";
import { BackChevron, RowChevron } from "@/components/LakelandSettingsIcons";
import lk from "@/components/LakelandSettings.module.css";
import controls from "@/components/LakelandControls.module.css";
import { storageFallbackActive, subscribeStorageFallback } from "@/lib/safeStorage";
import { StorageNotice } from "./StorageNotice";
import { OfflineStorageSection } from "./OfflineStorageSection";

/** The exercise-type chips in the Lakeland look (ExerciseTypeToggles). */
const LAKELAND_TOGGLES = { group: controls.chips, toggle: controls.chip, check: controls.check };

/**
 * Settings page (Task 19). Bundle B nav rework: Settings now lives behind the
 * header gear (SettingsButton) on every top-level page, and still on the
 * session-end screen — it is no longer a bottom tab.
 *
 * Sections:
 * - Language: reuses the existing sv/fi switcher (same storage key as
 *   page.tsx/library/home, so changing it here changes it everywhere).
 * - Session defaults: reuses the existing learn/review count pickers
 *   (same storage keys as the session-start sheet).
 * - Study preferences: pace, exercise types, sentence-practice mode, immediate
 *   review, and the owner-ruled "Forgiving case" typing tolerance. Pace is
 *   hidden when auto-advance is off. Typed answers match case-insensitively
 *   when ON (default; phone keyboards auto-capitalize). Diacritics stay
 *   strict either way (answerCheck.ts).
 * - Scheduler: desired-retention slider, wired into ts-fsrs via
 *   generatorParameters({request_retention}) in src/lib/scheduler.ts. On
 *   change, scheduler.ts's invalidate() drops the FSRS instance and the
 *   replay cache, so the very next dueNids/getState/etc. call fully
 *   re-replays the whole event log under the new retention — there is no
 *   incremental update for a scheduling-parameter change.
 * - Device: read-only Device ID + sync status (src/lib/sync.ts).
 * - Beta testing: the build, Known issues, and (TB2) the optional feedback
 *   mail link with its address, only when the product has one.
 */
export default function SettingsPage() {
  const isOwner = useIsOwner();
  const nextBuild = useNextBuild();
  const [wholeCourse, setWholeCourse] = useState(false);
  useEffect(() => { setWholeCourse(readOwnerWholeCourse()); }, [isOwner]);
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [learnCount, setLearnCount] = useState<LearnCount>(5);
  const [reviewCount, setReviewCount] = useState<ReviewCount>(20);
  const [retention, setRetention] = useState(0.9);
  const [alreadyKnownScheduling, setAlreadyKnownScheduling] =
    useState<AlreadyKnownScheduling>("90");
  const [forgivingCase, setForgivingCase] = useState(true);
  const [showPos, setShowPos] = useState(true);
  // The theme on <html>, subscribed: the header's button and the Reader's
  // page colour change it too, and "Light mode" follows (F10).
  const theme = useTheme();
  const [exerciseTypes, setExerciseTypes] = useState<ExerciseTypeSelection>(
    DEFAULT_EXERCISE_TYPES
  );
  const [typingAvailable, setTypingAvailable] = useState(true);
  const [immediateReview, setImmediateReview] = useState(false);
  const [separateStyle, setSeparateStyle] = useState(false);
  const [nonGuided, setNonGuided] = useState(false);
  const [learningMode, setLearningMode] = useState<LearningModeRecord | null>(null);
  const [clozeAnswerMode, setClozeAnswerMode] =
    useState<ClozeAnswerMode>("typed");
  const [autoplayAudio, setAutoplayAudio] = useState(false);
  const [audioAvailable, setAudioAvailable] = useState(false);
  const [deviceId, setDeviceId] = useState("");
  const [clockOffsetDays, setClockOffsetDaysState] = useState(0);
  const [parked, setParked] = useState<AnyEvent[]>([]);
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
    setLang(getStoredLanguage());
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

  // storage refused or full, so changes here last for this page only.
  const [storageLimited, setStorageLimited] = useState(false);
  useEffect(() => {
    setStorageLimited(storageFallbackActive());
    return subscribeStorageFallback(() => setStorageLimited(true));
  }, []);

  // r5: the test line's "Turn off" opens /settings#owner. The page
  // renders only after its first effect, so the browser cannot scroll there
  // itself. Scrolling only; nothing here decides access.
  // The mounts only once the owner lookup has answered, so scroll
  // again when it appears.
  const ownerCardShown = learningModeToggleShown(isOwner, accountsConfigured());
  useEffect(() => {
    if (lang && ownerCardShown && window.location.hash === "#owner") document.getElementById("owner")?.scrollIntoView();
  }, [lang, ownerCardShown]);

  // Re-read after every sync: a push can park a new event, and the previous
  // notice gave no way to see which one.
  useEffect(() => {
    void loadQuarantined().then(setParked).catch(() => setParked([]));
  }, [syncState.lastSyncAt, syncState.notice]);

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
    setStoredForgivingCase(next);
    setForgivingCase(next);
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

  const handleThemeChange = useCallback(() => {
    toggleTheme();
  }, []);

  const handleImmediateReviewChange = useCallback((next: boolean) => {
    setStoredImmediateReviewEnabled(next);
    setImmediateReview(next);
  }, []);

  // F3: the lesson style of a Guided language (Copy SL-45, SL-46); shown only where Guided lessons exist.
  const guidedStyleShown = lang !== null && guidedBuildEnabled() && GUIDED_LANGUAGES.includes(lang);
  const patternsShown = guidedStyleShown;
  const handleSeparateStyleChange = useCallback((next: boolean) => {
    if (!lang) return;
    setStoredGuidedSeparateStyle(lang, next);
    setSeparateStyle(next);
  }, [lang]);
  // the row reads "Grammar Patterns in lessons", on by default; off is non-guided mode (nonGuidedMode.ts).
  const handlePatternsChange = useCallback((next: boolean) => {
    if (!lang) return;
    setStoredNonGuidedMode(lang, !next);
    setNonGuided(!next);
  }, [lang]);

  // the mode choice keeps everything open now; pressing the mode
  // already chosen changes nothing (before the access read); a control changes one field.
  const handleLearningMode = useCallback((mode: LearnerMode) => {
    if (!lang) return;
    void switchStoredLearningMode(lang, mode, () => lakeOpenNow(lang)).then(setLearningMode, () => undefined);
  }, [lang]);
  const handleLearningModeControl = useCallback((control: SelfDirectedControl, value: boolean) => {
    if (!lang) return;
    setLearningMode(updateStoredLearningMode(lang, control, value));
  }, [lang]);
  // A9: both looks show all three Self-directed controls, whatever patternsShown is.
  const learningModeControls = SELF_DIRECTED_ROWS;

  const handleClozeAnswerModeChange = useCallback((next: ClozeAnswerMode) => {
    setStoredClozeAnswerMode(next);
    setClozeAnswerMode(next);
  }, []);

  const handleAutoplayAudioChange = useCallback((next: boolean) => {
    setStoredAudioAutoplay(next);
    setAutoplayAudio(next);
  }, []);

  const changeExerciseTypes = useCallback((next: ExerciseTypeSelection) => {
    setExerciseTypes(setStoredExerciseTypes(next));
    setTypingAvailable(getStoredTypingExercisesEnabled());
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

  // The Lakeland look: the
  // same settings, data and actions as below, as quiet rows on the canvas.
  // Today's page follows unchanged for the kill switch.
  if (nextBuild) {
    const retentionShare = (retention - MIN_RETENTION) / (MAX_RETENTION - MIN_RETENTION);
    return (
      <main className={lk.page} data-lk-screen="settings">
        <div className={lk.column}>
          <Link href="/" aria-label="Back" className={lk.back}>
            <BackChevron />
          </Link>
          <h1 className={lk.title}>Settings</h1>
          <StorageNotice shown={storageLimited} lakeland />

          <AccountSettings />

          <LakelandSection title="Language">
            <div className={lk.group}>
              <Link href="/language" className={`${lk.setting} ${lk.link}`}>
                <span className={lk.label}>Current language</span>
                <span className={`${lk.value} ${lk.upper}`}>{lang}</span>
                <RowChevron className={lk.chevron} />
              </Link>
            </div>
          </LakelandSection>

          <LakelandSection title="Appearance">
            <AppearanceSettings lang={lang} />
          </LakelandSection>

          <LakelandSection title="Session defaults">
            <div className={lk.group}>
              <div className={`${lk.setting} ${lk.stacked}`}>
                <span className={lk.label}>Review count</span>
                <CountPicker
                  options={REVIEW_COUNT_OPTIONS}
                  value={reviewCount}
                  onChange={handleReviewCountChange}
                  formatLabel={(o) => (o === "all" ? "All" : String(o))}
                  lakeland
                />
              </div>
              <div className={`${lk.setting} ${lk.stacked}`}>
                <span className={lk.label}>Learn count</span>
                <LakelandLearnCount value={learnCount} onChange={setLearnCount} />
              </div>
            </div>
          </LakelandSection>

          <LakelandSection id="learning-mode" title={MODE_COPY.settingsTitle}>
            <div className={lk.group}>
              <LearningModeSettings
                record={learningMode}
                onMode={handleLearningMode}
                onControl={handleLearningModeControl}
                controls={learningModeControls}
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
            </div>
          </LakelandSection>

          <LakelandSection id="study-preferences" title="Study preferences">
            <div className={lk.group}>
              {autoAdvanceAvailable() && (
                <div className={`${lk.setting} ${lk.stacked}`}>
                  <span className={lk.label}>Pace</span>
                  <PacePicker helpClassName={lk.note} look="lakeland" />
                </div>
              )}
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
                  scheduled review still happens 8 hours after graduation.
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
          </LakelandSection>

          {/* The suspension row is the sessions' own control; it takes the
              settings' look here (LakelandSettings.module.css .break). */}
          <LakelandSection title="Take a break">
            <div className={lk.break}>
              <ModalitySuspensionControl />
            </div>
          </LakelandSection>

          <LakelandSection title="Cards">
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
            </div>
          </LakelandSection>

          <LakelandSection title="Scheduler">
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
          </LakelandSection>

          <KnownTermsSection
            lang={lang}
            scheduling={alreadyKnownScheduling}
            onSchedulingChange={handleAlreadyKnownSchedulingChange}
            lakeland
          />


          <LakelandSection title="Device">
            <div className={lk.group}>
              <div className={lk.setting}>
                <div className={lk.settingRow}>
                  <span className={lk.label}>Device ID</span>
                  <span className={lk.code}>{deviceId}</span>
                </div>
              </div>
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
                {syncState.notice && <p className={lk.syncNotice}>{syncState.notice}</p>}
                {syncState.lastError && <p className={lk.syncError}>{syncState.lastError}</p>}
                {syncState.lastSyncAt && (
                  <p className={lk.note}>
                    Last synced {new Date(syncState.lastSyncAt).toLocaleString()}
                  </p>
                )}
              </div>
              {parked.length > 0 && (
                <div className={lk.setAside}>
                  <span className={lk.label}>Set aside · {parked.length}</span>
                  <p className={`${lk.note} ${lk.noteAfterLabel}`}>
                    The server rejected these. They stay on this device and are never
                    retried; everything else syncs normally.
                  </p>
                  <ul className={lk.setAsideList}>
                    {parked.map((event) => (
                      <li key={event.id}>
                        <b>{event.type}</b>{" "}
                        <span>{new Date(event.ts).toLocaleString()}</span>
                        <br />
                        <span>{event.quarantined?.reason ?? "no reason recorded"}</span>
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
          </LakelandSection>

          <LakelandSection id="offline" title="Offline">
            <div className={lk.group}><OfflineStorageSection guest={isAnonymousGuest()} lakeland /></div>
          </LakelandSection>

          <LakelandSection title="Beta testing">
            <div className={lk.group}>
              <div className={lk.setting}>
                <div className={lk.settingRow}>
                  <span className={lk.label}>Build</span>
                  <span className={lk.code}>{buildLabel()}</span>
                </div>
              </div>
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


          <DangerZoneSection lakeland />

          {isOwner && (
            <section id="testing" className={`${lk.section} ${lk.testing}`}>
              <h2 className={lk.sectionTitle}>Testing</h2>
              <div className={lk.group}>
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

          {/*
           * r5: the owner's Test view, the last
           * card. Same stored preference as before (unlock cascade §5.4):
           * every pathway and lesson can start, and it writes no unlock
           * events; the learning mode reads it (learningMode.ts).
           */}
          {learningModeToggleShown(isOwner, accountsConfigured()) && (
            <LakelandSection id="owner" title="Owner">
              <div className={lk.group}>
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
          <LearningModeSettings
            record={learningMode}
            onMode={handleLearningMode}
            onControl={handleLearningModeControl}
            controls={learningModeControls}
            row={({ label, detail, checked, onChange }) => (
              <>
                <Row label={label}>
                  <ToggleSwitch checked={checked} onChange={onChange} ariaLabel={label} />
                </Row>
                <p className={styles.description}>{detail}</p>
              </>
            )}
          />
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
            scheduled review still happens 8 hours after graduation.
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
      <Section title="Take a break">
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


      <Section title="Device">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <Row label="Device ID">
            <span className={`${styles.statusText} max-w-[60%] truncate text-right text-xs font-semibold tabular-nums text-(--color-text-dim)`}>
              {deviceId}
            </span>
          </Row>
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
          {/* Manual retry (sync wiring, 2026-07-08): sync's "unconfigured"
              latch is sticky for the app's lifetime, so a server fixed
              AFTER launch looks permanently off without this. Also the
              only surface that shows the REAL failure text on error. */}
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
              {syncState.notice}
            </p>
          )}
          {syncState.lastError && (
            <p className={`${styles.description} break-words text-(--color-grade-again)`}>
              {syncState.lastError}
            </p>
          )}
          {syncState.lastSyncAt && (
            <p className={styles.description}>
              Last synced {new Date(syncState.lastSyncAt).toLocaleString()}
            </p>
          )}
          {/* Set-aside events were previously invisible: the notice said some
              existed and offered nothing to look at or act on, so a single
              malformed event nagged forever. loadQuarantined() had been written
              for this and was only ever called by tests. */}
          {parked.length > 0 && (
            <div className={styles.quarantine}>
              <p className={styles.quarantineTitle}>
                Set aside · {parked.length}
              </p>
              <p className={styles.description}>
                The server rejected these. They stay on this device and are never
                retried; everything else syncs normally.
              </p>
              <ul className={styles.quarantineList}>
                {parked.map((event) => (
                  <li key={event.id}>
                    <span className="font-black">{event.type}</span>{" "}
                    <span className="text-(--color-text-dim)">
                      {new Date(event.ts).toLocaleString()}
                    </span>
                    <br />
                    <span className="break-words text-(--color-text-faint)">
                      {event.quarantined?.reason ?? "no reason recorded"}
                    </span>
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

      <Section id="offline" title="Offline">
        <div className={`${styles.panel} ${styles.panelCompact}`}><OfflineStorageSection guest={isAnonymousGuest()} /></div>
      </Section>

      {/*
       * Beta kit: the build a tester is on, and
       * what is already known before they report it.
       */}
      <Section title="Beta testing">
        <div className={`${styles.panel} ${styles.panelCompact}`}>
          <Row label="Build">
            <span className={`${styles.statusText} text-right text-xs font-semibold tabular-nums text-(--color-text-dim)`}>
              {buildLabel()}
            </span>
          </Row>
        </div>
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


      <DangerZoneSection />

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

      {/*
       * r5: the owner's Test view, the last card (as in the
       * Lakeland look above). Learning in it is ordinary progress, so turning
       * it off may unlock pathways by the ordinary rule.
       */}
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
    </main>
  );
}

/**
 * Danger zone — "Reset all progress" (progress_reset event).
 *
 * Emits a global, langless progress_reset event: the scheduler's replay
 * treats the latest such event's timestamp as a progress epoch, so every
 * pre-reset review/known/staging event is ignored and learned/known/due
 * state starts fresh across ALL languages. It is NOT a data wipe — the
 * append-only log is untouched, nothing is deleted, and it syncs to every
 * device like any other event (a push is triggered right after).
 *
 * Guardrail: a typed-word confirmation ("RESET"), the deliberate friction
 * this destructive-looking action warrants. There is NO in-app undo by
 * design — the dialog states that history is retained and a developer can
 * revert it (by removing the event line in the progress repo).
 */
function DangerZoneSection({ lakeland = false }: { lakeland?: boolean }) {
  if (isAnonymousGuest()) {
    if (lakeland) {
      return (
        <LakelandSection title="Danger zone">
          <div className={lk.group}>
            <GuestResetDangerZone />
            <StartFreshDangerZone signedIn={false} />
          </div>
        </LakelandSection>
      );
    }
    return (
      <Section title="Danger zone">
        <GuestResetDangerZone />
        <StartFreshDangerZone signedIn={false} />
      </Section>
    );
  }
  return <SignedInDangerZone lakeland={lakeland} />;
}

function SignedInDangerZone({ lakeland = false }: { lakeland?: boolean }) {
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
      }),
    [typed]
  );

  // The confirmation, in either look: a native modal dialog (ResetConfirmDialog).
  const dialog = open ? (
    <ResetConfirmDialog
      label="Reset all progress"
      title="Reset all progress?"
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
          This resets learning progress, Already knew marks, and due dates
          for every card in every language. Your review history is kept and a
          developer can revert this — but there is no undo in the app. Type{" "}
          <span className={lk.dialogWord}>{CONFIRM_WORD}</span>{" "}
          to confirm.
        </p>
      ) : (
        <p className="text-sm font-medium text-(--color-text-dim)">
          This resets learning progress, Already knew marks, and due dates
          for every card in every language. Your review history is kept and a
          developer can revert this — but there is no undo in the app. Type{" "}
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
        <div className={lk.group}>
          <div className={`${lk.setting} ${lk.stacked}`}>
            <span className={lk.label}>Reset all progress</span>
            <p className={`${lk.note} ${lk.noteAfterLabel}`}>
              Clears learning progress, Already knew marks, and due dates for every
              language. Your review history is retained
              (nothing is deleted) and this syncs to your other devices. There is
              no undo in the app.
            </p>
            <button ref={trigger} type="button" onClick={() => setOpen(true)} className={lk.danger}>
              Reset all progress…
            </button>
          </div>

          {dialog}
          <StartFreshDangerZone signedIn={true} />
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
            Clears learning progress, Already knew marks, and due dates for every
            language. Your review history is retained
            (nothing is deleted) and this syncs to your other devices. There is
            no undo in the app.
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
      <StartFreshDangerZone signedIn={true} />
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
    knownMarkedSet()
      .then((known) => {
        if (!cancelled) setKnownCount(known.size);
      })
      .catch(() => {
        if (!cancelled) setKnownCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  // Each label names the interval the scheduler seeds ("10 years", never
  // "Never"), and its help says the same.
  const tiers = ALREADY_KNOWN_TIERS;

  if (lakeland) {
    return (
      <LakelandSection title="Already knew">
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
              Changes apply retroactively to every Already knew mark. All tiers
              keep those words eligible for sentence practice.
            </p>
          </div>
          <Link href="/known-words" className={`${lk.setting} ${lk.link} ${lk.linkPlain}`}>
            <span className={lk.label}>Manage Already knew words</span>
            <span className={lk.value}>
              {knownCount === null ? "Open →" : `${knownCount} marked →`}
            </span>
          </Link>
        </div>
      </LakelandSection>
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
            Changes apply retroactively to every Already knew mark. All tiers
            keep those words eligible for sentence practice.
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

/** Simple on/off switch (Typing section's "Forgiving case"). Renders as a
 *  pill with a sliding knob; role="switch" for assistive tech. */
function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  lakeland = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  /** The Lakeland look (next build): LakelandSettings.module.css (.switch). */
  lakeland?: boolean;
}) {
  return (
    <button
      type="button"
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
  const label =
    state.status === "off"
      ? "Not configured"
      : state.status === "syncing"
        ? "Syncing…"
        : state.status === "error"
          ? "Error"
          : state.status === "offline"
            ? "Offline"
            : state.status === "needs-sign-in"
              ? "Sign in to sync"
              : state.lastSyncAt
                ? "Synced"
                : "Idle";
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
    <div className={lakeland ? controls.segmented : styles.picker} role="group" aria-label="Reviews per session">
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
