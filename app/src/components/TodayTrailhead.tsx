"use client";

import { ForestScenery } from "./ForestScenery";
import { Fireflies } from "./Fireflies";
import styles from "./Atmosphere.module.css";
import {
  TrailheadDialog,
  type TrailheadClasses,
  type TrailheadProps,
} from "./TrailheadDialog";

const TODAY: TrailheadClasses = {
  dialog: styles.trailhead,
  body: styles.trailheadBody,
  brand: styles.trailheadBrand,
  copy: styles.trailheadCopy,
  greeting: styles.trailheadGreeting,
  title: styles.trailheadTitle,
  lead: styles.trailheadLead,
  languages: styles.trailheadLanguages,
  language: styles.language,
  actions: styles.trailheadActions,
  status: styles.trailheadStatus,
  start: styles.trailheadStart,
  quiet: styles.trailheadQuiet,
};

export function TodayTrailhead(props: TrailheadProps) {
  return (
    <TrailheadDialog
      {...props}
      classes={TODAY}
      art={
        <>
          <ForestScenery className={styles.trailheadScene} />
          <span className={styles.trailheadLight} aria-hidden="true" />
          <span className={styles.trailheadSky} aria-hidden="true"><Fireflies count={4} /></span>
        </>
      }
      mark={<svg viewBox="0 0 20 26" fill="currentColor" aria-hidden="true"><path d="M10 1 2 12h4L1 19h6v6h6v-6h6l-5-7h4L10 1Z" /></svg>}
    />
  );
}
