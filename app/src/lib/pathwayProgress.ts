import type {LessonMeta,MemberTriple} from "./content";
import type {CourseStateSummary} from "./courseState";
import type {PathLessonProgress} from "./pathRecommendation";
import type {ProgressLabelCounts} from "./progressPresentation";
type Snapshot=Pick<CourseStateSummary,"byNid"|"schedulerByNid"|"dueNids"|"byLesson"|"activeNidsByLesson"|"lessonErrors">;
export type PathwayProgress=PathLessonProgress & {dueCount:number; labelCounts:ProgressLabelCounts};
const key=([nid,,card]:MemberTriple)=>nid+"\u0000"+card;

/** Project reviewed placements from the shared, filtered course snapshot.
 * An absent member can be unavailable or reported; only validated source
 * membership distinguishes those states. Shared credit stays realization-wide.
 */
export function projectPathwayProgress(lessons:readonly LessonMeta[],summary:Snapshot,sources:readonly LessonMeta[]):Record<string,PathwayProgress>{
 const membership=new Map<string,boolean>();
 for(const source of sources){
  const active=summary.activeNidsByLesson.get(source.id);
  if(summary.lessonErrors.has(source.id)||!summary.byLesson.has(source.id)||!active)continue;
  for(const triple of source.m){
   const id=key(triple);
   membership.set(id,Boolean(membership.get(id))||active.has(triple[0]));
  }
 }
 const result:Record<string,PathwayProgress>={};
 for(const lesson of lessons){
  if(summary.lessonErrors.has(lesson.id)||lesson.m.some(triple=>!membership.has(key(triple))))continue;
  const active=[...new Set(lesson.m.filter(triple=>membership.get(key(triple))).map(([nid])=>nid))];
  if(active.some(nid=>!summary.byNid.has(nid)))continue;
  result[lesson.id]={
   activeCount:active.length,
   // Gating count (not New), not the Known label: completion reads it.
   knownCount:active.filter(nid=>summary.byNid.get(nid)!=="new").length,
   dueCount:active.filter(nid=>summary.dueNids.has(nid)).length,
   labelCounts:active.reduce<ProgressLabelCounts>((counts,nid)=>{counts[summary.schedulerByNid.get(nid)?.label??"new"]++;return counts;},{known:0,learning:0,new:0,alreadyKnew:0}),
  };
 }
 return result;
}
