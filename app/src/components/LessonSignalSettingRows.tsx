"use client";

import lk from "./LakelandSettings.module.css";

/**
 * The two settings rows for a lesson's sound and haptics (PLAYER.md section 3,
 * item 11). Presentational only: it holds no state and reads no storage. The
 * Settings page places it inside one of its groups and passes the values of
 * `getStoredLessonSoundEnabled` and `getStoredLessonHapticsEnabled`
 * (lib/studyPreferences).
 */
export function LessonSignalSettingRows({
  sound,
  haptics,
  onSoundChange,
  onHapticsChange,
  hapticsAvailable = true,
}: {
  sound: boolean;
  haptics: boolean;
  onSoundChange: (on: boolean) => void;
  onHapticsChange: (on: boolean) => void;
  /** False on a device that cannot vibrate: the haptics row is then left out. */
  hapticsAvailable?: boolean;
}) {
  // Copy, PL-14 to PL-17.
  return (
    <>
      <div className={lk.setting} data-lesson-signal="sound">
        <div className={lk.settingRow}>
          <span className={lk.label}>Sound effects</span>
          <SignalSwitch checked={sound} onChange={onSoundChange} label="Sound effects" />
        </div>
        <p className={lk.note}>
          Plays short tones for answers, runs, and finished lessons, except when your device is in silent mode.
        </p>
      </div>
      {hapticsAvailable && (
        <div className={lk.setting} data-lesson-signal="haptics">
          <div className={lk.settingRow}>
            <span className={lk.label}>Haptics</span>
            <SignalSwitch checked={haptics} onChange={onHapticsChange} label="Haptics" />
          </div>
          <p className={lk.note}>Adds a light vibration on phones, except when reduced motion is on.</p>
        </div>
      )}
    </>
  );
}

function SignalSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={lk.switch}
    >
      {/* Track and knob are drawn by LakelandSettings.module.css (.switch). */}
      <span aria-hidden />
      <span aria-hidden />
    </button>
  );
}
