"use client";

import { selectLearnCount } from "@/components/LearnCountSelector";
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type FocusEvent,type ReactNode,type RefObject} from "react";
import Link from "next/link";
import type {LanguageCode,LearnCount,LessonMeta,ReviewCount} from "@/lib/content";
import {LEARN_COUNT_OPTIONS,lessonLinkLanguage} from "@/lib/content";
import { UkrainianTextRuns } from "./UkrainianTextRuns";
import type {PathwayDefinition} from "@/lib/pathwayPreview";
import {getPathwayCarouselWindow,type PathwayCarouselWindow} from "@/lib/pathwayCarousel";
import {installPathwaySwipe,type SwipeDirection} from "@/lib/pathwaySwipe";
import {resolvePathwayLocation,writePathwayLessonHistory,type PathwayLocation} from "@/lib/pathwayNavigation";
import {anchorAt,contentHeight,DEFAULT_ANCHOR_OFFSET,markerY,routeSegments,rowTop,sceneryTiles,scrollTopForAnchor,trailGeometry,visibleRange,type TrailGeometry,type TrailView} from "@/lib/pathwayTrailLayout";
import {buildPathwaysReturnTo} from "@/lib/sessionNavigation";
import {findRecommendedLesson,isPathLessonComplete} from "@/lib/pathRecommendation";
import type {PathwayLessonStats} from "@/lib/pathwaySweep";
import {ForestScenery} from "./ForestScenery";
import {ProgressDetails} from "./ProgressExplain";
import {Fireflies} from "./Fireflies";
import {useResumeSessions} from "@/hooks/useResumeSessions";
import {ResumeSessions} from "./ResumeSessions";
import styles from "./ForestPathway.module.css";
import {ForestCategoryIcon,ForestLessonArtwork} from "./ForestCategoryArtwork";

export interface ForestPathwayOption {pathway:PathwayDefinition;lessons:readonly LessonMeta[]}
export interface ForestPathwayProps {
 language:LanguageCode;
 pathway:PathwayDefinition;
 pathways:readonly ForestPathwayOption[];
 lessons:readonly LessonMeta[];
 stats:Readonly<Record<string,PathwayLessonStats|undefined>>;
 initialLocation:PathwayLocation|null;
 /** Saved places on every pathway, so a neighbour's preview opens where it will. */
 storedLocations?:Readonly<Record<string,PathwayLocation>>;
 learnCount:LearnCount;
 reviewCount:ReviewCount;
 onLearnCountChange:(count:LearnCount)=>void;
 onPathwayChange:(id:string,replace:boolean)=>void;
 onLocationChange:(location:PathwayLocation)=>boolean;
 onResume?:(href:string,replace:boolean)=>void;
 onLaunch:(lesson:LessonMeta,mode:"learn"|"review",practice:boolean,replace:boolean)=>void;
 extra?:ReactNode;
 /** False when `extra` holds pathway options but no unit sessions. */
 extraHasUnits?:boolean;
 /** Unlock cascade §1.3/§5.1: absent on an ungated tree (every lesson starts). */
 canStart?:(lessonId:string)=>boolean;
 progressError?:string|null;
 onRetryProgress?:()=>void;
}

type Stats=Readonly<Record<string,PathwayLessonStats|undefined>>;
interface TrailFrame {first:number;last:number;tiles:readonly {tile:number;top:number}[];width:number;height:number}
/** Before the first measurement (and on the server): a phone-sized viewport. */
const ESTIMATE={width:390,height:640};
const TERRAIN_MAX=950;
const SLIDE_MS=320;
const reducedMotion=()=>typeof window!=="undefined"&&window.matchMedia?.("(prefers-reduced-motion: reduce)").matches===true;
/** Rows are sized in rem, so the geometry follows the root font size (1 = 16 px). */
const rootScale=()=>{
 if(typeof window==="undefined")return 1;
 const size=parseFloat(getComputedStyle(document.documentElement).fontSize);
 return Number.isFinite(size)&&size>0?size/16:1;
};
/** Focus to hand to the next pathway's scene once it has mounted. */
let pendingFocus:{pathwayId:string;selector:string;at:number}|null=null;
/** A stage is only a rendering window now: the whole pathway is one scroll. */
const oneStage=(lessons:readonly unknown[])=>Math.max(1,lessons.length);

function frameAt(g:TrailGeometry,top:number,width:number,height:number,overscan?:number):TrailFrame {
 return {...visibleRange(g,top,height,overscan),tiles:g.view==="trail"?sceneryTiles(g,top,height):[],width:Math.min(width,TERRAIN_MAX),height};
}
function sameFrame(a:TrailFrame,b:TrailFrame) {
 return a.first===b.first&&a.last===b.last&&a.width===b.width&&a.height===b.height&&a.tiles.length===b.tiles.length&&a.tiles.every((tile,i)=>tile.tile===b.tiles[i].tile);
}
/** Where a saved place puts the scroll: its anchor lesson, else its lesson, at the saved offset. */
function restoreTop(g:TrailGeometry,lessons:readonly LessonMeta[],location:PathwayLocation,height:number) {
 const anchor=location.anchor,index=lessons.findIndex(l=>l.id===(anchor?.lessonId??location.lessonId));
 if(index<0)return Math.min(location.scrollTop,Math.max(0,contentHeight(g)-height));
 return scrollTopForAnchor(g,index,anchor?.offset??DEFAULT_ANCHOR_OFFSET,height);
}
function learnedCount(lessons:readonly LessonMeta[],stats:Stats) {
 return lessons.every(l=>stats[l.id]!==undefined)?lessons.filter(l=>isPathLessonComplete(stats[l.id]!)).length:null;
}

/**
 * The rows and scenery tiles meeting a scroller's viewport. Scrolling only
 * re-renders when a row or tile enters or leaves, not on every frame.
 */
function useTrailFrame(scroller:RefObject<HTMLDivElement|null>,g:TrailGeometry,estimateTop:number,overscan?:number) {
 const [frame,setFrame]=useState(()=>frameAt(g,estimateTop,ESTIMATE.width,ESTIMATE.height,overscan));
 const refresh=useCallback((top?:number)=>{
  const host=scroller.current;if(!host)return;
  const next=frameAt(g,top??host.scrollTop,host.clientWidth||ESTIMATE.width,host.clientHeight||ESTIMATE.height,overscan);
  setFrame(previous=>sameFrame(previous,next)?previous:next);
 },[scroller,g,overscan]);
 // A passive effect, not a layout one: the live trail's scroller belongs to the
 // parent, whose ref is attached only after this child's layout effects run.
 // refresh(top) restores the first frame before paint.
 useEffect(()=>{
  const host=scroller.current;if(!host)return;
  let raf=0;
  const scroll=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;refresh();});};
  const observer=new ResizeObserver(()=>refresh());
  observer.observe(host);host.addEventListener("scroll",scroll,{passive:true});
  refresh();
  return()=>{cancelAnimationFrame(raf);observer.disconnect();host.removeEventListener("scroll",scroll);};
 },[scroller,refresh]);
 return {frame,refresh};
}

export function ForestPathwayExperience(props:ForestPathwayProps) {
 const {pathway,pathways,lessons,stats,language,learnCount,reviewCount,onLearnCountChange,onLaunch,onPathwayChange,onLocationChange,extra}=props;
 const canStart=props.canStart;
 const startable=useMemo(()=>canStart?lessons.filter(l=>canStart(l.id)):lessons,[canStart,lessons]);
 // The front: the first incomplete lesson that can be started (§1.4).
 const current=findRecommendedLesson(startable,stats);
 const locked=(lesson:LessonMeta)=>Boolean(canStart&&!canStart(lesson.id));
 const resolve=useCallback((stored:PathwayLocation|null,search:string)=>
  resolvePathwayLocation(lessons,search,stored,current?.id??null,oneStage(lessons)),[lessons,current?.id]);
 const [initial]=useState(()=>resolve(props.initialLocation,typeof window==="undefined"?"":window.location.search));
 const [location,setLocation]=useState<PathwayLocation|null>(initial.location);
 const locationRef=useRef(location);
 const [notice,setNotice]=useState(initial.notice);
 const [modal,setModal]=useState<"lesson"|"pathway"|null>(null);
 const [memoryFailed,setMemoryFailed]=useState(false);
 const scroller=useRef<HTMLDivElement>(null);
 const stage=useRef<HTMLDivElement>(null);
 const track=useRef<HTMLDivElement>(null);
 const settling=useRef(false);
 const mounted=useRef(true);
 const settleTimer=useRef<number|undefined>(undefined);
 /** Where the track sits now, so a settle that is already there finishes at once. */
 const offsetRef=useRef(0);
 const refreshRef=useRef<((top?:number)=>void)|null>(null);
 const restoreRequested=useRef(true);
 const interacted=useRef(Boolean(props.initialLocation) || (typeof window!=="undefined"&&new URLSearchParams(window.location.search).has("lesson")));
 const [sizeRevision,setSizeRevision]=useState(0);
 const persistRef=useRef(onLocationChange);
 persistRef.current=onLocationChange;
 const neighbors=pathways.length>1?getPathwayCarouselWindow(pathways.map(option=>option.pathway),pathway.id):null;
 const nextId=neighbors?.next.id,previousId=neighbors?.previous.id;
 const choosePathRef=useRef<(id:string)=>void>(()=>{});
 useLayoutEffect(()=>{
  const focus=pendingFocus;
  if(!focus||focus.pathwayId!==pathway.id)return;
  pendingFocus=null;
  if(Date.now()-focus.at>2000)return;
  document.querySelector<HTMLElement>("[data-forest-pathway] [data-live-panel] "+focus.selector)?.focus({preventScroll:true});
 },[pathway.id]);
 const view:TrailView=location?.view??"trail";
 const [scale]=useState(rootScale);
 const g=useMemo(()=>trailGeometry(view,lessons.length,scale),[view,lessons.length,scale]);
 // The rendered window lives in LiveTrail, so crossing a row re-renders only the trail.
 const refresh=useCallback((top?:number)=>refreshRef.current?.(top),[]);
 const gRef=useRef(g);gRef.current=g;
 const lessonsRef=useRef(lessons);lessonsRef.current=lessons;
 const [previews,setPreviews]=useState(false);
 const selected=lessons.find(l=>l.id===location?.lessonId);
 const savedSessions=useResumeSessions(language,selected?.id,modal??"panel");
 const learned=learnedCount(lessons,stats);

 // Reads the geometry through refs: a stable capture keeps the save-on-unmount
 // below from re-subscribing (and saving the old view's anchor) on a view switch.
 const capture=useCallback(():PathwayLocation|null=>{
  const value=locationRef.current,host=scroller.current;
  if(!value||!host)return value;
  const geometry=gRef.current,list=lessonsRef.current;
  const anchor=anchorAt(geometry,host.scrollTop,host.clientHeight||ESTIMATE.height);
  const position={scrollTop:host.scrollTop,...(anchor&&list[anchor.index]?{anchor:{lessonId:list[anchor.index].id,offset:anchor.offset}}:{})};
  return {...value,...position,positions:{...value.positions,[value.view]:position}};
 },[]);
 const persist=useCallback((value:PathwayLocation|null)=>{
  if(!value)return;
  locationRef.current=value;
  setMemoryFailed(!persistRef.current(value));
 },[]);
 const change=useCallback((next:PathwayLocation,restore=false)=>{
  interacted.current=true;
  restoreRequested.current=restore;
  locationRef.current=next;setLocation(next);persist(next);
 },[persist]);

 useEffect(()=>{
  if(!interacted.current&&current){
   interacted.current=true;
   const next=resolve(null,"").location;
   if(next){restoreRequested.current=true;locationRef.current=next;setLocation(next);}
  }
 },[current,resolve]);

 useLayoutEffect(()=>{
  const host=scroller.current;
  if(!host||!location||!restoreRequested.current)return;
  restoreRequested.current=false;
  const top=restoreTop(g,lessons,location,host.clientHeight||ESTIMATE.height);
  host.scrollTop=top;refresh(top);
  persist(capture());
 },[location,g,lessons,sizeRevision,refresh,capture,persist]);

 useEffect(()=>{
  const host=scroller.current;
  if(!host)return;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const save=()=>persist(capture());
  const scroll=()=>{clearTimeout(timer);timer=setTimeout(save,120);};
  // Re-anchor to where the learner is now (kept fresh by the scroll save), not
  // to the last lesson they selected.
  const resize=()=>{restoreRequested.current=true;const latest=capture()??locationRef.current;if(latest){locationRef.current=latest;setLocation(latest);}setSizeRevision(v=>v+1);};
  host.addEventListener("scroll",scroll,{passive:true});
  window.addEventListener("pagehide",save);window.addEventListener("resize",resize);
  return()=>{clearTimeout(timer);save();host.removeEventListener("scroll",scroll);window.removeEventListener("pagehide",save);window.removeEventListener("resize",resize);};
 },[capture,persist]);

 const syncUrl=(lessonId:string)=>writePathwayLessonHistory(window.history,window.location.pathname+window.location.search,buildPathwaysReturnTo(pathway.id,lessonId));
 const openModal=(kind:"lesson"|"pathway")=>{
  if(modal)return;
  window.history.pushState({...window.history.state,polkuPathwaySheet:kind},"",window.location.href);
  setModal(kind);
 };
 const closeModal=useCallback(()=>{
  if(window.history.state?.polkuPathwaySheet)window.history.back();
  else setModal(null);
 },[]);
 useEffect(()=>{
  const pop=()=>{
   setModal(window.history.state?.polkuPathwaySheet??null);
   const result=resolve(locationRef.current,window.location.search);
   if(result.location){
    restoreRequested.current=true;locationRef.current=result.location;setLocation(result.location);setNotice(result.notice);
   }
  };
  window.addEventListener("popstate",pop);
  const resize=()=>{if(window.innerWidth>=900&&modal==="lesson")closeModal();};
  window.addEventListener("resize",resize);
  return()=>{window.removeEventListener("popstate",pop);window.removeEventListener("resize",resize);};
 },[resolve,modal,closeModal]);

 /** Glide to a lesson; a long way is covered in one jump and the last screens glide. */
 const scrollToLesson=(index:number)=>{
  const host=scroller.current;if(!host)return;
  const height=host.clientHeight||ESTIMATE.height,top=scrollTopForAnchor(g,index,DEFAULT_ANCHOR_OFFSET,height);
  if(reducedMotion()){host.scrollTop=top;return;}
  const far=height*3;
  if(Math.abs(top-host.scrollTop)>far)host.scrollTop=top+(top>host.scrollTop?-far:far);
  host.scrollTo({top,behavior:"smooth"});
 };
 const selectLesson=(lesson:LessonMeta,open=true,scroll=false)=>{
  const index=lessons.findIndex(l=>l.id===lesson.id);
  if(index<0)return;
  const previous=capture()??location;
  const base:PathwayLocation={...(previous??{view:"trail" as const,scrollTop:0}),lessonId:lesson.id,stage:1};
  if(scroll){
   // Save the destination, so a restore during or after the glide lands there.
   const top=scrollTopForAnchor(g,index,DEFAULT_ANCHOR_OFFSET,scroller.current?.clientHeight||ESTIMATE.height);
   const anchor={lessonId:lesson.id,offset:DEFAULT_ANCHOR_OFFSET};
   change({...base,scrollTop:top,anchor,positions:{...base.positions,[base.view]:{scrollTop:top,anchor}}});
  } else change(base);
  syncUrl(lesson.id);
  if(scroll)scrollToLesson(index);
  if(open&&window.innerWidth<900)openModal("lesson");
 };

 // The whole scene follows a sideways drag and settles on the neighbouring
 // pathway, whose preview is already drawn where that pathway will open.
 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;window.clearTimeout(settleTimer.current);};
 },[]);
 const settle=useCallback((direction:SwipeDirection)=>{
  const t=track.current,host=stage.current;
  const target=direction===1?nextId:direction===-1?previousId:undefined;
  window.clearTimeout(settleTimer.current);
  let done=false;
  const reset=()=>{
   settling.current=false;offsetRef.current=0;
   if(t){t.style.transition="";t.style.transform="";t.style.willChange="";}
  };
  const finish=()=>{
   // Never act for a scene that has gone (another pathway, another tab).
   if(done||!mounted.current)return;done=true;
   t?.removeEventListener("transitionend",ended);
   window.clearTimeout(settleTimer.current);
   if(target){
    choosePathRef.current(target);
    // A switch replaces this scene; if none happened, release the stage.
    settleTimer.current=window.setTimeout(()=>{if(mounted.current)reset();},600);
    return;
   }
   reset();
  };
  const ended=(event:TransitionEvent)=>{if(event.target===t&&event.propertyName==="transform")finish();};
  if(!t||!host||reducedMotion()){finish();return;}
  settling.current=true;
  const destination=target?-direction*host.clientWidth:0;
  // Already there (a full-width drag, or released at rest): no transition will run.
  if(Math.abs(offsetRef.current-destination)<0.5){finish();return;}
  t.style.willChange="transform";
  t.style.transition="transform "+SLIDE_MS+"ms var(--ease-arrive, cubic-bezier(0.22, 1, 0.36, 1))";
  t.style.transform="translate3d("+destination+"px,0,0)";
  offsetRef.current=destination;
  t.addEventListener("transitionend",ended);
  settleTimer.current=window.setTimeout(finish,SLIDE_MS+100);
 },[nextId,previousId]);
 useEffect(()=>{
  const host=stage.current;
  if(!host||!nextId||!previousId)return;
  return installPathwaySwipe(host,()=>host.clientWidth,{
   prepare:()=>setPreviews(true),
   move:offset=>{
    const t=track.current;if(!t||settling.current)return;
    offsetRef.current=offset;
    t.style.transition="none";t.style.willChange="transform";t.style.transform="translate3d("+offset+"px,0,0)";
   },
   end:direction=>{if(!settling.current)settle(direction);},
  });
 },[nextId,previousId,settle]);
 // Draw the neighbours in idle time after the page has settled, so loading
 // never waits on them; a touch or an arrow draws them at once if sooner.
 useEffect(()=>{
  if(!nextId)return;
  const idle=window as Window&{requestIdleCallback?:(cb:()=>void,options?:{timeout:number})=>number;cancelIdleCallback?:(id:number)=>void};
  if(idle.requestIdleCallback){const id=idle.requestIdleCallback(()=>setPreviews(true),{timeout:4000});return()=>idle.cancelIdleCallback?.(id);}
  const id=window.setTimeout(()=>setPreviews(true),1500);return()=>window.clearTimeout(id);
 },[nextId]);
 /** The arrows move the scene the same way a swipe does. */
 const slide=(direction:1|-1)=>{
  const target=direction===1?nextId:previousId;
  if(!target||settling.current)return;
  if(reducedMotion()){choosePath(target);return;}
  // Claimed now, so a second press or a drag in the next two frames waits.
  settling.current=true;
  setPreviews(true);
  requestAnimationFrame(()=>requestAnimationFrame(()=>{if(mounted.current)settle(direction);}));
 };

 const choosePath=(id:string)=>{
  if(id===pathway.id){closeModal();return;}
  persist(capture());
  const replace=Boolean(window.history.state?.polkuPathwaySheet);
  setModal(null);
  const focused=document.activeElement;
  const focusSelector=focused?.hasAttribute("data-pathway-next")?"[data-pathway-next]":focused?.hasAttribute("data-pathway-previous")?"[data-pathway-previous]":modal==="pathway"?"h1 button":null;
  // The chosen pathway mounts a new scene (after a slide, not within this
  // click), so it takes the focus back when it arrives.
  pendingFocus=focusSelector?{pathwayId:id,selector:focusSelector,at:Date.now()}:null;
  onPathwayChange(id,replace);
 };
 choosePathRef.current=choosePath;
 const switchView=(next:TrailView)=>{
  const previous=capture();if(!previous)return;
  const saved=previous.positions?.[next];
  change({...previous,view:next,scrollTop:saved?.scrollTop??0,anchor:saved?.anchor??{lessonId:previous.lessonId,offset:DEFAULT_ANCHOR_OFFSET}},true);
 };
 const launch=(lesson:LessonMeta,mode:"learn"|"review",practice=false)=>{
  if(mode==="learn"&&locked(lesson))return;
  persist(capture());
  onLaunch(lesson,mode,practice,Boolean(window.history.state?.polkuPathwaySheet));
 };
 const pathChoices=()=>pathways.map(option=>{
  const complete=option.lessons.every(l=>stats[l.id]!==undefined);
  const count=complete?option.lessons.filter(l=>isPathLessonComplete(stats[l.id]!)).length:null;
  return <button key={option.pathway.id} className={styles.pathChoice} aria-pressed={option.pathway.id===pathway.id} onClick={()=>choosePath(option.pathway.id)}>
   <ForestCategoryIcon pathwayId={option.pathway.id}/><span><b>{option.pathway.label}</b><small>{count===null?option.lessons.length+" lessons":count+" of "+option.lessons.length+" lessons learned"}</small></span>
  </button>;
 });
 const detail=(lesson:LessonMeta)=>{
  const state=stats[lesson.id],ordinal=lessons.findIndex(l=>l.id===lesson.id),next=lessons[ordinal+1];
  const complete=state?isPathLessonComplete(state):false;
  const remaining=state?Math.max(0,state.activeCount-state.knownCount):null;
  const reviewBatch=state?(reviewCount==="all"?state.dueCount:Math.min(reviewCount,state.dueCount)):0;
  const count=state?.activeCount??lesson.m.length;
  const percent=state?(count?Math.round(state.labelCounts.known/count*100):0):null;
  return <>
   <div className={styles.detailMeta}><span>Lesson {ordinal+1} of {lessons.length}</span><span>{state?(complete?"✓ Learned":state.knownCount?"In progress":"Not started"):"Progress unknown"}</span></div>
   <ForestLessonArtwork pathwayId={pathway.id}/>
   <h2 className={styles.lessonTitle} tabIndex={-1} data-lesson-heading><UkrainianTextRuns text={lesson.title} language={lessonLinkLanguage(lesson.id) ?? language} /></h2>
   <p className={styles.description}>{pathway.label}<br/>{count} words in this lesson</p>
   {state?<><div className={styles.progressLabel}><b>{state.labelCounts.known} of {count} known · {state.labelCounts.learning} learning</b><span>{percent}%</span></div><progress className={styles.meter} max={100} value={percent??0} aria-label="Words known"/><p className={styles.help}>{count===0?"This lesson has no active vocabulary.":complete?"Lesson complete.":remaining+(remaining===1?" word left in this lesson":" words left in this lesson")}</p><ProgressDetails className={styles.help}/></>:<p className={styles.help}>Progress unavailable.</p>}
   {props.onResume&&<ResumeSessions {...savedSessions} lessonTitle={lesson.title} onNavigate={href=>{persist(capture());props.onResume?.(href,Boolean(window.history.state?.polkuPathwaySheet));}}/>}
   {complete&&next?<button className={styles.primary} onClick={()=>selectLesson(next,false,true)}><span>Next: <UkrainianTextRuns text={next.title} language={lessonLinkLanguage(next.id) ?? language} />{" \u2192"}</span></button>:!complete&&locked(lesson)?<p className={styles.help} data-locked-note>Finish earlier lessons to unlock.</p>:!complete?<button className={styles.primary} disabled={!state||remaining===0} onClick={()=>launch(lesson,"learn")}>{state?.knownCount?"Continue lesson":"Start lesson"}{" \u2192"}</button>:<p className={styles.help}>{learned===lessons.length?"You have learned every lesson on this pathway.":"End of the path."}</p>}
   {!complete&&!locked(lesson)&&<label className={styles.batch}><span>{remaining===null?"New words per session":Math.min(learnCount,remaining)+" new words this session"}</span><select value={learnCount} aria-label="New words per session" onChange={event=>{const count=Number(event.target.value) as LearnCount;selectLearnCount(count,onLearnCountChange);}}>{LEARN_COUNT_OPTIONS.map(count=><option key={count} value={count}>{count}</option>)}</select></label>}
   {state&&state.dueCount>0?<button className={styles.secondary} onClick={()=>launch(lesson,"review")}>Review {reviewBatch} {reviewBatch===1?"word":"words"}</button>:state&&state.knownCount>0?<button className={styles.secondary} onClick={()=>launch(lesson,"review",true)}>Practice learned words</button>:null}
   <details className={styles.vocabulary}><summary>Vocabulary · {lesson.m.length} words</summary><div className={styles.words}>{lesson.m.map(([nid,word],i)=><span key={nid+":"+i} lang={language}>{word}</span>)}</div><Link href={"/library/"+encodeURIComponent(lesson.id)+"?p="+encodeURIComponent(pathway.id)}>Open vocabulary and meanings</Link></details>
   {!complete&&next&&<div className={styles.next}>Next on this path<button onClick={()=>selectLesson(next,false,true)}><UkrainianTextRuns text={next.title} language={lessonLinkLanguage(next.id) ?? language} />{" \u2197"}</button></div>}
  </>;
 };
 const extraLabel=props.extraHasUnits===false?"Pathway options":"Unit sessions and pathway options";
 const optionOf=(id:string|undefined)=>pathways.find(option=>option.pathway.id===id);
 const neighbourPanel=(side:"previous"|"next",id:string|undefined)=>{
  const option=optionOf(id);
  return option?<NeighbourPanel side={side} option={option} pathways={pathways} stats={stats} stored={props.storedLocations?.[option.pathway.id]??null} language={language} progressError={props.progressError??null} scale={scale} canStart={canStart}/>:null;
 };
 return <main className={styles.experience} data-forest-pathway={pathway.id}>
  <aside className={styles.rail}><p className={styles.eyebrow}>Your pathways</p><nav aria-label="Choose a pathway">{pathChoices()}</nav></aside>
  <div ref={stage} className={styles.stage}>
   <div ref={track} className={styles.track}>
    {previews&&neighbors&&neighbourPanel("previous",previousId)}
    <section className={styles.body} aria-label="Pathway trail" data-live-panel>
     <TrailHeader pathway={pathway} neighbors={neighbors} language={language} learned={learned} total={lessons.length} view={view} progressError={props.progressError??null} pickerOpen={modal==="pathway"} hasCurrent={Boolean(current)}
      on={{previous:()=>slide(-1),next:()=>slide(1),picker:()=>openModal("pathway"),view:switchView,current:()=>{if(current)selectLesson(current,false,true);}}}/>
     {(notice||memoryFailed)&&<p className={styles.notice} role="status">{memoryFailed?"Your position could not be saved on this device.":notice}</p>}
     {props.progressError&&<p className={styles.notice} role="status"><span>Progress could not load. Try again.</span>{props.onRetryProgress&&<button type="button" className={styles.retry} onClick={props.onRetryProgress}>Retry</button>}</p>}
     <div ref={scroller} className={styles.scroller} data-trail-scroller tabIndex={0} role="region"
      aria-label={view==="trail"?pathway.label+" trail, "+lessons.length+" lessons, the first at the bottom":pathway.label+" lessons, "+lessons.length+" in order"}>
      <LiveTrail scroller={scroller} g={g} estimateTop={location?restoreTop(g,lessons,location,ESTIMATE.height):0} refreshRef={refreshRef}
       lessons={lessons} stats={stats} pathwayId={pathway.id} currentId={current?.id??null} selectedId={selected?.id??null} onSelect={lesson=>selectLesson(lesson)} canStart={canStart}/>
      {lessons.length===0&&<p className={styles.empty}>There are no lessons on this pathway yet.</p>}
     </div>
    </section>
    {previews&&neighbors&&neighbourPanel("next",nextId)}
   </div>
  </div>
  <aside className={styles.inspector} aria-label="Selected lesson">{selected?detail(selected):<p>Select a lesson to explore it.</p>}{extra&&<details className={styles.extra}><summary>{extraLabel}</summary>{extra}</details>}</aside>
  {selected&&<div className={styles.dock} data-lesson-dock><div><small>Selected lesson</small><b><UkrainianTextRuns text={selected.title} language={lessonLinkLanguage(selected.id) ?? language} /></b><small data-lesson-progress>{stats[selected.id]?`${stats[selected.id]!.labelCounts.known}/${stats[selected.id]!.activeCount} known \u00b7 ${stats[selected.id]!.dueCount} due`:"Progress unknown"}</small></div><button onClick={()=>openModal("lesson")}>Open lesson</button></div>}
  {modal&&<ForestDialog title={modal==="pathway"?"Choose a pathway":"Selected lesson"} onClose={closeModal}>{modal==="pathway"?<>{pathChoices()}{extra&&<details className={styles.extra}><summary>{extraLabel}</summary>{extra}</details>}</>:selected&&detail(selected)}</ForestDialog>}
 </main>;
}

type HeaderActions={previous:()=>void;next:()=>void;picker:()=>void;view:(view:TrailView)=>void;current:()=>void};

/** The pathway heading. A neighbour's preview draws the same header without actions. */
function TrailHeader({pathway,neighbors,language,learned,total,view,progressError,pickerOpen=false,hasCurrent,on}:{
 pathway:PathwayDefinition;neighbors:PathwayCarouselWindow<PathwayDefinition>|null;language:LanguageCode;learned:number|null;total:number;
 view:TrailView;progressError:string|null;pickerOpen?:boolean;hasCurrent:boolean;on?:HeaderActions;
}) {
 return <header className={styles.trailhead}>
  <div className={styles.trailMeta}><p className={styles.eyebrow}>Your learning path</p><div className={styles.utilities}><Link href="/language" aria-label="Change language">{language.toUpperCase()}</Link><Link href="/settings" aria-label="Settings">⚙</Link></div></div>
  <div className={styles.headingRow}>
   {neighbors&&<button className={styles.pathArrow} data-pathway-previous aria-label={"Previous pathway: "+neighbors.previous.label} title={neighbors.previous.label} onClick={on?.previous}><Chevron direction="left"/></button>}
   <h1>{neighbors?<button className={styles.pickerButton} aria-label={"Choose a pathway: "+pathway.label} aria-haspopup="dialog" aria-expanded={pickerOpen} onClick={on?.picker}><span>{pathway.label}</span><Chevron direction="down"/></button>:pathway.label}</h1>
   {neighbors&&<button className={styles.pathArrow} data-pathway-next aria-label={"Next pathway: "+neighbors.next.label} title={neighbors.next.label} onClick={on?.next}><Chevron direction="right"/></button>}
  </div>
  <p className={styles.subtitle}>{learned===null?(progressError?"Progress unavailable":"Loading progress"):learned+" of "+total+" lessons learned"}</p>
  <div className={styles.tools}><div className={styles.segments} aria-label="Pathway view"><button aria-pressed={view==="trail"} onClick={on?()=>on.view("trail"):undefined}>Trail</button><button aria-pressed={view==="lessons"} onClick={on?()=>on.view("lessons"):undefined}>Lessons</button></div>
   <button className={styles.current} disabled={!hasCurrent} onClick={on?.current}>◎ Current</button>
  </div>
 </header>;
}

/**
 * The forest for the rendered window: scenery tiles, the route, and the lesson
 * markers climbing from the first lesson at the bottom. Positions are
 * arithmetic, so a 765-lesson pathway renders about a dozen rows.
 */
type ListFocus={pinned?:number|null;onFocus?:(event:FocusEvent<HTMLOListElement>)=>void;onBlur?:(event:FocusEvent<HTMLOListElement>)=>void};
/** The window's rows, plus a focused row that has scrolled out of it. */
function windowRows(frame:TrailFrame,pinned:number|null|undefined,descending:boolean) {
 const rows:number[]=[];
 for(let i=frame.first;i<=frame.last;i++)rows.push(i);
 if(pinned!=null&&(pinned<frame.first||pinned>frame.last))rows.push(pinned);
 rows.sort((a,b)=>a-b);
 return descending?rows.reverse():rows;
}

function TrailScene({g,frame,lessons,stats,pathwayId,currentId,selectedId,onSelect,canStart,pinned,onFocus,onBlur}:{
 g:TrailGeometry;frame:TrailFrame;lessons:readonly LessonMeta[];stats:Stats;pathwayId:string;currentId:string|null;selectedId:string|null;onSelect?:(lesson:LessonMeta)=>void;canStart?:(lessonId:string)=>boolean;
}&ListFocus) {
 const rows=windowRows(frame,pinned,true).filter(i=>lessons[i]);
 const segments=routeSegments(g,frame.first,frame.last,frame.width);
 const top=frame.last<g.count-1?markerY(g,frame.last+1)-160:0;
 const bottom=frame.first>0?markerY(g,frame.first-1)+160:contentHeight(g);
 const height=Math.max(1,bottom-top);
 return <div className={styles.terrain} style={{height:contentHeight(g)}}>
  {frame.tiles.map(tile=><ForestScenery key={tile.tile} tile={tile.tile} className={styles.sceneTile} style={{top:tile.top}}/>)}
  {/* Fireflies in the dark forest (elevate): a few per tile, dark theme only. */}
  {frame.tiles.map(tile=><span key={"flies"+tile.tile} className={styles.flies} style={{top:tile.top}}><Fireflies count={4}/></span>)}
  {segments.length>0&&<svg className={styles.route} style={{top,height}} width={frame.width} height={height} viewBox={"0 "+top+" "+frame.width+" "+height} aria-hidden="true">
   <g fill="none" stroke="var(--f-route)" strokeWidth="25" strokeLinecap="round" opacity=".55">{segments.map(s=><path key={s.key} d={s.d}/>)}</g>
   <g fill="none" stroke="var(--f-green)" strokeWidth="2" strokeDasharray="3 13" opacity=".5">{segments.map(s=><path key={s.key} d={s.d}/>)}</g>
  </svg>}
  {g.count>0&&<p className={styles.sign}>End of the trail</p>}
  <ol className={styles.rows} onFocus={onFocus} onBlur={onBlur}>{rows.map(i=>{
   const lesson=lessons[i],state=stats[lesson.id],complete=state?isPathLessonComplete(state):false;
   const locked=!complete&&Boolean(canStart&&!canStart(lesson.id));
   return <li key={lesson.id} style={{top:rowTop(g,i)}} aria-posinset={i+1} aria-setsize={g.count}><button className={styles.node} data-lesson-id={lesson.id} data-side={(i+1)%2?"right":"left"} data-learned={complete} data-locked={locked} data-current={currentId===lesson.id} aria-pressed={selectedId===lesson.id} onClick={onSelect?()=>onSelect(lesson):undefined}>
    <span data-marker className={styles.disc} aria-hidden="true">{complete?"\u2713":<ForestCategoryIcon pathwayId={pathwayId}/>}</span><span className={styles.copy}>{currentId===lesson.id&&<small className={styles.tag}>{state?.knownCount?"IN PROGRESS":"CURRENT LESSON"}</small>}<b><UkrainianTextRuns text={lesson.title} language={lessonLinkLanguage(lesson.id)} /></b><small>{locked?"Opens as you progress":state?(complete?"Learned":state.knownCount?state.labelCounts.known+"/"+state.activeCount+" known":state.activeCount+" words"):lesson.m.length+" words \u00b7 progress unknown"}{state&&state.dueCount>0&&<span className={styles.due}>{" \u00b7 "}{state.dueCount} due</span>}</small></span>
   </button></li>;
  })}</ol>
  {g.count>0&&<p className={styles.sign+" "+styles.start}>The path begins</p>}
 </div>;
}

/** The same lessons as a list in reading order, windowed the same way. */
function LessonList({g,frame,lessons,stats,selectedId,onSelect,canStart,pinned,onFocus,onBlur}:{
 g:TrailGeometry;frame:TrailFrame;lessons:readonly LessonMeta[];stats:Stats;selectedId:string|null;onSelect?:(lesson:LessonMeta)=>void;canStart?:(lessonId:string)=>boolean;
}&ListFocus) {
 const rows=windowRows(frame,pinned,false).filter(i=>lessons[i]);
 return <ol className={styles.list} style={{height:contentHeight(g)}} onFocus={onFocus} onBlur={onBlur}>{rows.map(i=>{
  const lesson=lessons[i],state=stats[lesson.id];
  const locked=!(state&&isPathLessonComplete(state))&&Boolean(canStart&&!canStart(lesson.id));
  return <li key={lesson.id} style={{top:rowTop(g,i)}} aria-posinset={i+1} aria-setsize={g.count}><button data-lesson-id={lesson.id} data-locked={locked} aria-pressed={selectedId===lesson.id} onClick={onSelect?()=>onSelect(lesson):undefined}><span className={styles.disc} aria-hidden="true">{state&&isPathLessonComplete(state)?"\u2713":i+1}</span><span><b><UkrainianTextRuns text={lesson.title} language={lessonLinkLanguage(lesson.id)} /></b><small>{locked?"Opens as you progress":state?state.labelCounts.known+"/"+state.activeCount+" known":lesson.m.length+" words \u00b7 progress unknown"}{state&&state.dueCount>0&&<span className={styles.due}>{" \u00b7 "}{state.dueCount} due</span>}</small></span></button></li>;
 })}</ol>;
}

/**
 * The live pathway's rows. It owns the rendered window, so scrolling past a
 * row re-renders the trail alone, and it keeps a keyboard-focused row mounted
 * while it scrolls out of view (PageUp/PageDown, Tab), so focus is not lost.
 */
function LiveTrail({scroller,g,estimateTop,refreshRef,lessons,stats,pathwayId,currentId,selectedId,onSelect,canStart}:{
 scroller:RefObject<HTMLDivElement|null>;g:TrailGeometry;estimateTop:number;refreshRef:RefObject<((top?:number)=>void)|null>;
 lessons:readonly LessonMeta[];stats:Stats;pathwayId:string;currentId:string|null;selectedId:string|null;onSelect:(lesson:LessonMeta)=>void;canStart?:(lessonId:string)=>boolean;
}) {
 const {frame,refresh}=useTrailFrame(scroller,g,estimateTop);
 useLayoutEffect(()=>{
  refreshRef.current=refresh;
  return()=>{if(refreshRef.current===refresh)refreshRef.current=null;};
 },[refresh,refreshRef]);
 const [pinned,setPinned]=useState<number|null>(null);
 const onFocus=(event:FocusEvent<HTMLOListElement>)=>{
  const position=Number((event.target as HTMLElement).closest("li")?.getAttribute("aria-posinset"));
  setPinned(Number.isInteger(position)&&position>0?position-1:null);
 };
 const onBlur=(event:FocusEvent<HTMLOListElement>)=>{
  if(!event.currentTarget.contains(event.relatedTarget as Node|null))setPinned(null);
 };
 return g.view==="trail"
  ?<TrailScene g={g} frame={frame} lessons={lessons} stats={stats} pathwayId={pathwayId} currentId={currentId} selectedId={selectedId} onSelect={onSelect} canStart={canStart} pinned={pinned} onFocus={onFocus} onBlur={onBlur}/>
  :<LessonList g={g} frame={frame} lessons={lessons} stats={stats} selectedId={selectedId} onSelect={onSelect} canStart={canStart} pinned={pinned} onFocus={onFocus} onBlur={onBlur}/>;
}

/**
 * A neighbouring pathway beside the scene, drawn exactly where it will open
 * (its saved place, else its current lesson) so a swipe lands without a jump.
 * Inert: it is only ever seen mid-swipe.
 */
const NeighbourPanel=memo(function NeighbourPanel({side,option,pathways,stats,stored,language,progressError,scale,canStart}:{
 side:"previous"|"next";option:ForestPathwayOption;pathways:readonly ForestPathwayOption[];stats:Stats;stored:PathwayLocation|null;language:LanguageCode;progressError:string|null;scale:number;canStart?:(lessonId:string)=>boolean;
}) {
 const lessons=option.lessons;
 // The same front as the live panel: the first incomplete lesson that can start.
 const current=useMemo(()=>findRecommendedLesson(canStart?lessons.filter(l=>canStart(l.id)):lessons,stats),[canStart,lessons,stats]);
 const location=useMemo(()=>resolvePathwayLocation(lessons,"",stored,current?.id??null,oneStage(lessons)).location,[lessons,stored,current?.id]);
 const view:TrailView=location?.view??"trail";
 const g=useMemo(()=>trailGeometry(view,lessons.length,scale),[view,lessons.length,scale]);
 const scroller=useRef<HTMLDivElement>(null);
 // Only what a swipe can reveal: the rows in view, no overscan.
 const {frame,refresh}=useTrailFrame(scroller,g,location?restoreTop(g,lessons,location,ESTIMATE.height):0,0);
 useLayoutEffect(()=>{
  const host=scroller.current;if(!host||!location)return;
  const top=restoreTop(g,lessons,location,host.clientHeight||ESTIMATE.height);
  host.scrollTop=top;refresh(top);
 },[g,lessons,location,refresh]);
 const neighbors=pathways.length>1?getPathwayCarouselWindow(pathways.map(p=>p.pathway),option.pathway.id):null;
 return <section className={styles.body+" "+styles.neighbour} data-side={side} aria-hidden="true" inert>
  <TrailHeader pathway={option.pathway} neighbors={neighbors} language={language} learned={learnedCount(lessons,stats)} total={lessons.length} view={view} progressError={progressError} hasCurrent={Boolean(current)}/>
  {progressError&&<p className={styles.notice}><span>Progress could not load. Try again.</span></p>}
  <div ref={scroller} className={styles.scroller}>
   {view==="trail"
    ?<TrailScene g={g} frame={frame} lessons={lessons} stats={stats} pathwayId={option.pathway.id} currentId={current?.id??null} selectedId={location?.lessonId??null} canStart={canStart}/>
    :<LessonList g={g} frame={frame} lessons={lessons} stats={stats} selectedId={location?.lessonId??null} canStart={canStart}/>}
  </div>
 </section>;
},(a,b)=>a.side===b.side&&a.option.pathway.id===b.option.pathway.id&&a.option.lessons===b.option.lessons&&a.pathways.length===b.pathways.length
 &&a.stats===b.stats&&a.language===b.language&&a.progressError===b.progressError&&a.scale===b.scale&&a.canStart===b.canStart&&JSON.stringify(a.stored)===JSON.stringify(b.stored));

function Chevron({direction}:{direction:"left"|"right"|"down"}) {
 return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d={direction==="left"?"m12 4-6 6 6 6":direction==="right"?"m8 4 6 6-6 6":"m4 7 6 6 6-6"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}

function ForestDialog({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}) {
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const dialog=ref.current;if(!dialog)return;
  const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const host=dialog.closest("[data-forest-pathway]");
  dialog.showModal();
  (dialog.querySelector<HTMLElement>("[data-lesson-heading]")??dialog.querySelector<HTMLElement>("[data-dialog-heading]"))?.focus({preventScroll:true});
  return()=>{
   dialog.close();
   // A non-focusing tap may leave BODY active, and in-sheet navigation can
   // leave the original node connected after another lesson is selected.
   const previousLesson=previous?.closest("[data-lesson-id]");
   const invoker=previous&&host?.contains(previous)&&(!previousLesson||previousLesson.getAttribute("aria-pressed")==="true")?previous:null;
   // Only the live panel: a neighbour's preview is inert and cannot take focus.
   const candidates=[invoker,host?.querySelector<HTMLElement>('aside[aria-label="Selected lesson"] [data-lesson-heading]'),host?.querySelector<HTMLElement>('[data-live-panel] [data-lesson-id][aria-pressed="true"]'),host?.querySelector<HTMLElement>('[data-live-panel] h1 button')];
   const target=candidates.find(element=>element?.isConnected&&element.getClientRects().length>0);
   target?.focus({preventScroll:true});
  };
 },[]);
 return <dialog ref={ref} className={styles.dialog} data-look-panel="sheet" aria-label={title} onCancel={event=>{event.preventDefault();onClose();}}
  onClick={event=>{if(event.target!==event.currentTarget)return;const r=event.currentTarget.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)onClose();}}
  onKeyDown={event=>{
   if(event.key!=="Tab")return;
   const controls=Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled),a[href],select:not(:disabled),summary")).filter(el=>el.getClientRects().length>0);
   const first=controls[0],last=controls[controls.length-1];
   if(event.shiftKey&&(document.activeElement===first||document.activeElement?.hasAttribute("data-lesson-heading")||document.activeElement?.hasAttribute("data-dialog-heading"))){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  }}>
  <div className={styles.dialogHeader}><p data-dialog-heading tabIndex={-1}>{title}</p><button onClick={onClose}>Close</button></div><div className={styles.dialogBody}>{children}</div>
 </dialog>;
}
