"use client";

import { readDailyLessonSelection } from "@/lib/dailyLessonSelection";
import { localStore } from "@/lib/safeStorage";
import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";
import { READINESS_TEXT, audioLabel } from "@/lib/offline/offlineDownloadRow";
import type { LanguageCode } from "@/lib/content";
import { useMemo, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import styles from "@/components/ForestSettings.module.css";
import lk from "@/components/LakelandSettings.module.css";
import type {
  DownloadAction,
  OfflineLanguageState,
  OfflineStorageController,
  OfflineStorageState,
} from "@/lib/offline/offlineStorageController";
import type { ComponentKey } from "@/lib/offline/courseDownload";
import type { RangeChoice } from "@/lib/offline/downloadRange";
import { COMPONENT_LABELS } from "@/lib/offline/offlineStorageRows";
import type { RowAction } from "@/lib/offline/offlineStorageRows";

const noop = () => {};

const RANGE_CHOICES: readonly { value: RangeChoice; label: string }[] = [
  { value: "this", label: "This checkpoint" },
  { value: "next3", label: "Next 3 checkpoints" },
  { value: "whole", label: "Whole course" },
];

const DOWNLOAD_ACTIONS: readonly {
  action: DownloadAction;
  label: string;
  flag: "canDownload" | "canPause" | "canResume" | "canRemove";
}[] = [
  { action: "download", label: "Download", flag: "canDownload" },
  { action: "pause", label: "Pause", flag: "canPause" },
  { action: "resume", label: "Resume", flag: "canResume" },
  { action: "remove", label: "Remove", flag: "canRemove" },
];

function languageHeadingId(code: string): string {
  return `offline-lang-${code}`;
}

function DownloadBlock(props: {
  language: OfflineLanguageState;
  lakeland: boolean;
  onDownloadChoice: (lang: string, choice: RangeChoice) => void;
  onIncludeAudio: (lang: string, on: boolean) => void;
  onDownloadAct: (lang: string, action: DownloadAction) => void;
}) {
  const { language, lakeland } = props;
  const selection = useMemo(() => readDailyLessonSelection(localStore(), language.code as LanguageCode), [language.code]);
  const [moreOpen, setMoreOpen] = useState<boolean | null>(null);
  const download = language.download;
  if (!download) return null;
  const model = download.model;
  const textClass = lakeland ? lk.note : styles.description;
  const r = model.readiness;
  const open = moreOpen ?? (!r.coverage && r.words !== "unknown");

  return (
    <div className={lakeland ? lk.setting : undefined}>
      <dl data-offline-readiness="">
        <div className={lakeland ? lk.settingRow : styles.row}>
          <dt className={lakeland ? lk.label : styles.rowLabel}>Words</dt>
          <dd className={lakeland ? lk.value : undefined}>{READINESS_TEXT[r.words]}</dd>
        </div>
        <div className={lakeland ? lk.settingRow : styles.row}>
          <dt className={lakeland ? lk.label : styles.rowLabel}>Audio</dt>
          <dd className={lakeland ? lk.value : undefined}>{r.audio === "saved" && r.audioLessons
            ? `Saved for ${r.audioLessons} ${r.audioLessons === 1 ? "lesson" : "lessons"}` : READINESS_TEXT[r.audio]}</dd>
        </div>
      </dl>
      {selection && r.words === "saved" && r.coverage && (
        <p className={textClass} data-offline-next="">
          {r.coverage.release !== selection.contentVersion ? "Saved lessons are from an earlier course version." : (
            <><UkrainianTextRuns text={selection.lessonTitle} language={language.code as LanguageCode} />
              {r.coverage.scope === "whole" || r.coverage.lessonIds.includes(selection.lessonId)
                ? " is saved for offline use." : " is not in this download."}</>
          )}
        </p>
      )}
      {model.status ? <p className={textClass}>{model.status}</p> : null}
      {model.partLines.map((line) => (
        <div
          key={line.component}
          className={lakeland ? lk.settingRow : styles.row}
        >
          <span className={lakeland ? lk.label : styles.rowLabel}>
            {line.label ? (
              <span style={{ display: "block" }}>{line.label}</span>
            ) : null}
            <span
              style={
                line.label ? { display: "block", fontWeight: 400 } : undefined
              }
            >
              {line.text}
            </span>
          </span>
          {line.progress !== null ? (
            <div
              role="progressbar"
              aria-label={`${COMPONENT_LABELS[line.component]}, ${language.name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={line.progress}
            />
          ) : null}
        </div>
      ))}
      {DOWNLOAD_ACTIONS.filter((entry) => model[entry.flag]).map((entry) => (
        <button
          key={entry.action}
          type="button"
          className={lakeland ? lk.textAction : styles.syncButton}
          aria-label={`${entry.label}, ${language.name}`}
          onClick={() => props.onDownloadAct(language.code, entry.action)}
        >
          {entry.label}
        </button>
      ))}
      <details data-offline-more="" open={open} onToggle={e => {
        // Setting the default also fires toggle. Only a change from the
        // rendered state should override future readiness updates.
        if (e.currentTarget.open !== open) setMoreOpen(e.currentTarget.open);
      }}>
        <summary className={lakeland ? lk.moreSummary : styles.rowLabel}>Download more lessons</summary>
        <div
          role="radiogroup"
          aria-labelledby={languageHeadingId(language.code)}
        >
          {RANGE_CHOICES.map((option) => (
            <label
              key={option.value}
              className={lakeland ? lk.settingRow : styles.row}
            >
              <span className={lakeland ? lk.label : styles.rowLabel}>
                {option.label}
              </span>
              <input
                type="radio"
                name={`offline-download-${language.code}`}
                value={option.value}
                checked={download.choice === option.value}
                onChange={() =>
                  props.onDownloadChoice(language.code, option.value)
                }
              />
            </label>
          ))}
        </div>
        <label className={lakeland ? lk.settingRow : styles.row}>
          <span className={lakeland ? lk.label : styles.rowLabel}>
            {audioLabel(download.choice, model.audioSizeText)}
          </span>
          <input
            type="checkbox"
            checked={download.includeAudio}
            onChange={(e) =>
              props.onIncludeAudio(language.code, e.target.checked)
            }
          />
        </label>
        <p className={textClass}>{model.sizeText}</p>
        {model.extendText ? <p className={textClass}>{model.extendText}</p> : null}
      </details>
      {model.error ? (
        <p role="alert" className={textClass}>{model.error}</p>
      ) : null}
      {model.droppedText ? <p className={textClass}>{model.droppedText}</p> : null}
    </div>
  );
}

export function OfflineStorageView(props: {
  state: OfflineStorageState;
  guest: boolean;
  lakeland?: boolean;
  onAct: (lang: string, component: ComponentKey, action: RowAction) => void;
  onSharePercent: (percent: number) => void;
  onPrefetch: (on: boolean) => void;
  onMobileData: (on: boolean) => void;
  onPersist: () => void;
  onDownloadChoice?: (lang: string, choice: RangeChoice) => void;
  onIncludeAudio?: (lang: string, on: boolean) => void;
  onDownloadAct?: (lang: string, action: DownloadAction) => void;
}) {
  const {
    state,
    guest,
    lakeland = false,
    onDownloadChoice = noop,
    onIncludeAudio = noop,
    onDownloadAct = noop,
  } = props;
  const rangeFill = ((state.sharePercent - 5) / 70) * 100;

  return (
    <div>
      <div className={lakeland ? lk.setting : undefined}>
        <p className={lakeland ? lk.label : styles.description}>
          {state.readout?.text}
        </p>
        {state.readout?.over ? (
          <p className={lakeland ? lk.label : styles.description}>Over your storage limit</p>
        ) : null}
        {state.layers.map((line, index) => (
          <p
            key={index}
            className={lakeland ? lk.note : styles.description}
          >
            {line}
          </p>
        ))}
      </div>

      {lakeland ? (
        <div className={`${lk.setting} ${lk.stacked}`}>
          <div className={lk.rangeHead}>
            <span className={lk.label}>Offline storage limit</span>
            <span className={lk.rangeValue}>{state.sharePercent}%</span>
          </div>
          <input
            type="range"
            min={5}
            max={75}
            step={5}
            value={state.sharePercent}
            aria-label="Offline storage limit"
            aria-valuetext={state.capAria}
            onChange={(e) => props.onSharePercent(Number(e.target.value))}
            className={lk.range}
            style={{ "--lk-range": `${rangeFill}%` } as CSSProperties}
          />
          <div className={lk.rangeScale}>
            <span>5%</span>
            <span>75%</span>
          </div>
        </div>
      ) : (
        <div>
          <div className={styles.rangeHeader}>
            <span>Offline storage limit</span>
            <span className={styles.rangeValue}>{state.sharePercent}%</span>
          </div>
          <input
            type="range"
            min={5}
            max={75}
            step={5}
            value={state.sharePercent}
            aria-label="Offline storage limit"
            aria-valuetext={state.capAria}
            onChange={(e) => props.onSharePercent(Number(e.target.value))}
            className={styles.range}
          />
          <div className={styles.rangeScale}>
            <span>5%</span>
            <span>75%</span>
          </div>
        </div>
      )}

      <div className={lakeland ? lk.setting : undefined}>
        <label className={lakeland ? lk.settingRow : styles.row}>
          <span className={lakeland ? lk.label : styles.rowLabel}>Save upcoming lessons automatically</span>
          <input
            type="checkbox"
            checked={state.prefetch}
            onChange={(e) => props.onPrefetch(e.target.checked)}
          />
        </label>
      </div>
      <div className={lakeland ? lk.setting : undefined}>
        <label className={lakeland ? lk.settingRow : styles.row}>
          <span className={lakeland ? lk.label : styles.rowLabel}>Allow on mobile data</span>
          <input
            type="checkbox"
            checked={state.mobileData}
            onChange={(e) => props.onMobileData(e.target.checked)}
          />
        </label>
      </div>

      <div className={lakeland ? lk.setting : undefined}>
        <button
          type="button"
          className={lakeland ? lk.textAction : styles.syncButton}
          onClick={props.onPersist}
        >
          Keep data on this device
        </button>
        <p role="status" className={lakeland ? lk.note : styles.description}>{state.persistResult ?? ""}</p>
      </div>

      {guest && !state.persisted ? (
        <p className={lakeland ? lk.note : styles.description}>
          Progress is stored only on this device. Your browser may clear it.
        </p>
      ) : null}

      {state.languages.map((language) => (
        <div
          key={language.code}
          role="group"
          aria-label={language.name}
          className={lakeland ? lk.setting : undefined}
        >
          <h3
            id={
              language.download ? languageHeadingId(language.code) : undefined
            }
            className={lakeland ? lk.label : styles.rowLabel}
          >
            {language.name}
          </h3>
          {language.download ? (
            <DownloadBlock
              language={language}
              lakeland={lakeland}
              onDownloadChoice={onDownloadChoice}
              onIncludeAudio={onIncludeAudio}
              onDownloadAct={onDownloadAct}
            />
          ) : null}
          {(language.download
            ? language.rows.filter(
                (row) => (row.component as string) === "sentences",
              )
            : language.rows
          ).map((row) => {
            const model = row.model;
            return (
              <div key={row.component} className={lakeland ? lk.setting : undefined}>
                <div className={lakeland ? lk.settingRow : styles.row}>
                <span className={lakeland ? lk.label : styles.rowLabel}>
                {model.prefix ? <span style={{ display: "block" }}>{model.prefix}</span> : null}
                <span
                  role={row.alert ? "alert" : undefined}
                  style={model.prefix ? { display: "block", fontWeight: 400 } : undefined}
                >
                  {model.text}
                </span>
                </span>
                {model.progress !== null ? (
                  <div
                    role="progressbar"
                    aria-label={`${row.name}, ${language.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={model.progress}
                  />
                ) : null}
                {model.action ? (
                  <button
                    type="button"
                    className={lakeland ? lk.textAction : styles.syncButton}
                    aria-label={`${model.actionLabel} ${row.name}, ${language.name}`}
                    onClick={() =>
                      props.onAct(
                        row.lang,
                        row.component,
                        model.action as RowAction,
                      )
                    }
                  >
                    {model.actionLabel}
                  </button>
                ) : null}
                </div>
                {row.error ? (
                  <p role="alert" className={lakeland ? lk.note : styles.description}>{row.error}</p>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function OfflineStorageSection({
  guest,
  lakeland = false,
}: {
  guest: boolean;
  lakeland?: boolean;
}) {
  const [controller, setController] =
    useState<OfflineStorageController | null>(null);
  const [state, setState] = useState<OfflineStorageState | null>(null);
  const scrolled = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;

    void import("@/lib/offline/webOfflineStorage").then(
      ({ createWebOfflineStorage }) => {
        if (cancelled) return;
        const next = createWebOfflineStorage();
        setController(next);
        setState(next.state());
        unsubscribe = next.subscribe(() => setState(next.state()));
        stop = next.start();
      },
    );

    return () => {
      cancelled = true;
      stop?.();
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (scrolled.current) return;
    if (!state?.loaded) return;
    if (typeof window === "undefined" || window.location.hash !== "#offline") {
      return;
    }
    scrolled.current = true;
    document.getElementById("offline")?.scrollIntoView();
  }, [state]);

  if (!state || !state.loaded) return null;

  return (
    <OfflineStorageView
      state={state}
      guest={guest}
      lakeland={lakeland}
      onAct={(lang, component, action) =>
        controller?.act(lang, component, action)
      }
      onSharePercent={(percent) => controller?.setSharePercent(percent)}
      onPrefetch={(on) => controller?.setPrefetch(on)}
      onMobileData={(on) => controller?.setMobileData(on)}
      onPersist={() => controller?.askPersist()}
      onDownloadChoice={(lang, choice) =>
        controller?.setDownloadChoice(lang, choice)
      }
      onIncludeAudio={(lang, on) => controller?.setIncludeAudio(lang, on)}
      onDownloadAct={(lang, action) => controller?.downloadAct(lang, action)}
    />
  );
}
