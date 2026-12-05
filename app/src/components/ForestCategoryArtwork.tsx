import { useId, type ReactNode } from "react";
import { ForestMark } from "./ForestScenery";
import styles from "./ForestPathway.module.css";

// Static vectors and published IDs from the owner-accepted pathway concept.
const categoryIcons = new Map<string, ReactNode>([
  ["personal_background", <><circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v3"/></>],
  ["home_housing", <><path d="m3 10 9-7 9 7v11H3zM9 21v-8h6v8"/></>],
  ["shops_services", <><path d="M4 7h16l1 14H3L4 7zm4 0V5a4 4 0 0 1 8 0v2"/></>],
  ["culture", <><path d="m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3z"/></>],
  ["travel", <><circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5z"/></>],
  ["health_wellbeing", <><path d="M12 21 3 12C-2 4 7-1 12 6c5-7 14-2 9 6z"/></>],
  ["work", <><rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V3h8v4M3 13h18"/></>],
  ["environment", <><path d="M4 20C-2 9 10 2 22 2c0 13-5 22-16 18M2 23 17 7"/></>],
  ["society", <><path d="M3 8 12 2l9 6H3zm2 2v10m7-10v10m7-10v10M2 22h20"/></>],
  ["foundations", <><path d="m2 7 10-5 10 5-10 5L2 7zm0 5 10 5 10-5M2 17l10 5 10-5"/></>],
]);

export function ForestCategoryIcon({pathwayId}:{pathwayId:string}) {
  const icon=categoryIcons.get(pathwayId);
  if(!icon)return <ForestMark/>;
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{icon}</svg>;
}

export function ForestLessonArtwork({pathwayId}:{pathwayId:string}) {
  const id=useId();
  return <div className={styles.art} aria-hidden="true">
    <svg className={styles.artTrees} viewBox="0 0 300 110" focusable="false">
      <defs>
        <symbol id={id+"pine"} viewBox="0 0 100 180"><path d="M48 0 33 30l9-3-21 37 15-4-24 40 17-4L2 142l42-5v43h9v-43l44 5-29-45 17 3-25-40 16 4-22-37 10 3z"/></symbol>
        <symbol id={id+"fir"} viewBox="0 0 100 180"><path d="M50 0 40 27l-8 10 11-3-21 38 13-4-17 29-9 8 19-4-21 33-6 11 44-9v44h9v-44l43 9-25-44 19 4-12-10-15-27 13 4-21-38 12 3-9-12z"/></symbol>
      </defs>
      <use href={"#"+id+"pine"} x="-10" y="0" width="85" height="150" fill="currentColor"/>
      <use href={"#"+id+"fir"} x="210" y="-30" width="100" height="180" fill="currentColor"/>
      <use href={"#"+id+"pine"} x="45" y="35" width="60" height="110" fill="currentColor"/>
    </svg>
    <span className={styles.artIcon}><ForestCategoryIcon pathwayId={pathwayId}/></span>
  </div>;
}
