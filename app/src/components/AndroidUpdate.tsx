"use client";

import { useEffect, useSyncExternalStore, type CSSProperties } from "react";
import {
  ANDROID_UPDATE_TEXT,
  androidUpdateMessage,
  checkAndroidUpdates,
  dismissAndroidUpdate,
  getAndroidUpdateServerSnapshot,
  getAndroidUpdateSnapshot,
  markAndroidUpdateOpened,
  openAndroidDownloadPage,
  setAndroidUpdateEnabled,
  setAndroidUpdateScreenActive,
  subscribeAndroidUpdate,
  type AndroidUpdateSnapshot,
} from "@/lib/androidUpdate";

export function useAndroidUpdate(): AndroidUpdateSnapshot {
  return useSyncExternalStore(
    subscribeAndroidUpdate,
    getAndroidUpdateSnapshot,
    getAndroidUpdateServerSnapshot,
  );
}

/** A null effect that records a successful Learn; reviews never count. */
export function AndroidUpdateLearnOpened({ reviewMode }: { reviewMode: boolean }) {
  useEffect(() => {
    if (!reviewMode) markAndroidUpdateOpened();
  }, [reviewMode]);
  return null;
}

export interface AndroidUpdateSettingsClasses {
  readonly container?: string;
  readonly row?: string;
  readonly label?: string;
  readonly note?: string;
  readonly switch?: string;
  readonly button?: string;
}

const wrapText: CSSProperties = { minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" };
const buttonBase: CSSProperties = {
  minWidth: 44,
  minHeight: 44,
  maxWidth: "100%",
  whiteSpace: "normal",
  overflowWrap: "anywhere",
  lineHeight: 1.3,
};

function StatusLine({
  message,
  actionMessage,
  className,
}: {
  message: string | null;
  actionMessage: string | null;
  className?: string;
}) {
  return (
    <p role="status" aria-live="polite" data-android-update-status="" className={className}
      style={{ ...wrapText, margin: 0 }}>
      {actionMessage !== null && <span>{actionMessage}</span>}
      {actionMessage !== null && message !== null && <br />}
      {message !== null && <span>{message}</span>}
    </p>
  );
}

export function AndroidUpdateSettingsView({
  snapshot,
  look,
  classes = {},
}: {
  snapshot: AndroidUpdateSnapshot;
  look: "lakeland" | "classic";
  classes?: AndroidUpdateSettingsClasses;
}) {
  if (!snapshot.available) return null;
  const noticeCode = snapshot.manualCode;
  return (
    <div className={classes.container} data-android-update-settings={look}
      style={{ display: "flex", flexDirection: "column", gap: "0.5rem", minWidth: 0, maxWidth: "100%" }}>
      <div className={classes.row} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.5rem 1rem", minWidth: 0 }}>
        <span className={classes.label} style={wrapText}>{ANDROID_UPDATE_TEXT.weekly}</span>
        <button
          type="button"
          role="switch"
          aria-checked={snapshot.on}
          aria-label={ANDROID_UPDATE_TEXT.weekly}
          className={classes.switch}
          style={{ minWidth: 44, minHeight: 44, flex: "none" }}
          onClick={() => setAndroidUpdateEnabled(!snapshot.on)}
        >
          <span aria-hidden="true" />
          <span aria-hidden="true" />
        </button>
      </div>
      <p className={classes.note} style={{ ...wrapText, margin: 0, lineHeight: 1.4 }}>{ANDROID_UPDATE_TEXT.detail}</p>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem 0.75rem", minWidth: 0 }}>
        <button
          type="button"
          className={classes.button}
          disabled={snapshot.manualBusy}
          aria-busy={snapshot.manualBusy ? true : undefined}
          style={buttonBase}
          onClick={() => checkAndroidUpdates()}
        >
          {ANDROID_UPDATE_TEXT.check}
        </button>
      </div>
      <StatusLine message={snapshot.manualMessage} actionMessage={snapshot.actionMessage} className={classes.note} />
      {noticeCode !== null && (
        <div data-android-update-notice={noticeCode}
          style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem 0.75rem", minWidth: 0 }}>
          <button
            type="button"
            className={classes.button}
            style={buttonBase}
            onClick={() => { void openAndroidDownloadPage(); }}
          >
            {ANDROID_UPDATE_TEXT.openDownload}
          </button>
          <button
            type="button"
            className={classes.button}
            style={buttonBase}
            onClick={() => dismissAndroidUpdate(noticeCode)}
          >
            {ANDROID_UPDATE_TEXT.later}
          </button>
        </div>
      )}
    </div>
  );
}

export function AndroidUpdateSettings({
  look,
  classes = {},
}: {
  look: "lakeland" | "classic";
  classes?: AndroidUpdateSettingsClasses;
}) {
  const snapshot = useAndroidUpdate();
  useEffect(() => {
    if (!snapshot.available) return;
    setAndroidUpdateScreenActive("settings", true);
    return () => setAndroidUpdateScreenActive("settings", false);
  }, [snapshot.available]);
  return <AndroidUpdateSettingsView snapshot={snapshot} look={look} classes={classes} />;
}

export interface AndroidUpdateHomeClasses {
  readonly notice?: string;
  readonly noticeActions?: string;
  readonly noticeAction?: string;
}

export function AndroidUpdateHomeView({
  snapshot,
  current,
  classes = {},
}: {
  snapshot: AndroidUpdateSnapshot;
  current: boolean;
  classes?: AndroidUpdateHomeClasses;
}) {
  if (!snapshot.available || !current || !snapshot.on) return null;
  const code = snapshot.offerCode;
  const installed = snapshot.installedCode;
  if (code === null || installed === null || code <= installed || code === snapshot.dismissedCode) return null;
  const message = androidUpdateMessage(installed, code);
  return (
    <div className={classes.notice} data-home-android-update={code}
      style={{ minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }}>
      <StatusLine message={message} actionMessage={snapshot.actionMessage} />
      <div className={classes.noticeActions}
        style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem 1.25rem", minWidth: 0 }}>
        <button
          type="button"
          className={classes.noticeAction}
          style={buttonBase}
          onClick={() => { void openAndroidDownloadPage(); }}
        >
          {ANDROID_UPDATE_TEXT.openDownload}
        </button>
        <button
          type="button"
          className={classes.noticeAction}
          style={buttonBase}
          onClick={() => dismissAndroidUpdate(code)}
        >
          {ANDROID_UPDATE_TEXT.later}
        </button>
      </div>
    </div>
  );
}

export function AndroidUpdateHome({
  current,
  classes = {},
}: {
  current: boolean;
  classes?: AndroidUpdateHomeClasses;
}) {
  const snapshot = useAndroidUpdate();
  useEffect(() => {
    if (!snapshot.available) return;
    setAndroidUpdateScreenActive("home", true);
    return () => setAndroidUpdateScreenActive("home", false);
  }, [snapshot.available]);
  return <AndroidUpdateHomeView snapshot={snapshot} current={current} classes={classes} />;
}
