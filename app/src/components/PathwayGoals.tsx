import type { ComponentType, ReactNode } from "react";
import type { LanguageCode } from "@/lib/content";
import { pathwayGoals } from "@/lib/lakeGating";
import type { LakeSchedule } from "@/lib/lakeSchedule";
import { getStoredLearningMode } from "@/lib/learningChoices";
import { OpenItNow } from "./OpenItNow";
import type { PathwayRowProps } from "./PathwayRow";

/** Words only, for a page without the app's styles (scripts/build/foundationsBrowser.tsx). */
function PlainRow({ label, meta, children }: PathwayRowProps) {
  return <><span>{label}</span> <span>{meta}</span>{children}</>;
}

export function PathwayGoals({schedule,visible,lang,labels,renderOpen,className,ready=true,row:Row=PlainRow}: {
  schedule:LakeSchedule;
  visible:ReadonlySet<string>;
  lang:LanguageCode;
  labels?:ReadonlyMap<string,string>;
  renderOpen:(id:string)=>ReactNode;
  className?:string;
  ready?:boolean;
  /** The screens pass PathwayRow. It isn't imported here: this file stays free of style files. */
  row?:ComponentType<PathwayRowProps>;
}) {
  const access=new Set([...visible].map(id=>`pathway:${id}` as const));
  const self=ready && getStoredLearningMode(lang)?.mode==="self_directed";
  return pathwayGoals(schedule,access,labels).map(({id,label,at,open})=>open ? renderOpen(id) : (
    <li key={id} className={className} data-pathway-row={id} data-mode-closed="">
      <Row id={id} label={label} open={false} meta={<>Opens after {at} completed lessons</>}>
        {self && <OpenItNow lang={lang} unlock={`pathway:${id}`} />}
      </Row>
    </li>
  ));
}
