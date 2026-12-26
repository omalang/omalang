import { memo, useId, type CSSProperties } from "react";

/**
 * Vector scene from the accepted pathway concept, with instance-local SVG IDs.
 * The continuous trail stacks it as tiles: `tile` reseeds the trees so
 * neighbouring tiles differ (tile 0 is the original forest), and a tiled scene
 * leaves the ground colour to its container, so trees that cross a tile edge
 * are drawn whole over the next tile instead of being cut off.
 */
export const ForestScenery = memo(function ForestScenery({ className, style, tile }: {className?: string; style?: CSSProperties; tile?: number}) {
 const id=useId().replaceAll(":","");
 let seed=431+(tile??0)*7919;
 const random=()=>{seed=seed*16807%2147483647;return(seed-1)/2147483646;};
 const trees=([
  ["far",50,75,155,.9],["mid",30,135,255,.8],["near",18,165,315,.75],
 ] as const).flatMap(([layer,count,min,max,opacity])=>Array.from({length:count},(_,i)=>{
  const x=random()<.5?random()*127:593+random()*127,y=random()*1680,h=min+random()*(max-min);
  return <use key={layer+i} href={"#"+id+(i%2?"pine":"fir")} x={x-h*.25} y={y-h} width={h*.56} height={h} fill={"var(--f-"+layer+")"} opacity={opacity}/>;
 }));
 // Tiles after the first move their clearing light so the climb does not repeat.
 const glow=tile?200+random()*320:412;
 return <svg className={className} style={style} viewBox="0 0 720 1660" preserveAspectRatio="none" aria-hidden="true">
  <defs>
   <symbol id={id+"pine"} viewBox="0 0 100 180"><path d="M48 0 33 30l9-3-21 37 15-4-24 40 17-4L2 142l42-5v43h9v-43l44 5-29-45 17 3-25-40 16 4-22-37 10 3z"/></symbol>
   <symbol id={id+"fir"} viewBox="0 0 100 180"><path d="M50 0 40 27l-8 10 11-3-21 38 13-4-17 29-9 8 19-4-21 33-6 11 44-9v44h9v-44l43 9-25-44 19 4-12-10-15-27 13 4-21-38 12 3-9-12z"/></symbol>
   <radialGradient id={id+"glade"}><stop stopColor="var(--f-fog)" stopOpacity=".18"/><stop offset="1" stopColor="var(--f-map)" stopOpacity="0"/></radialGradient>
   <linearGradient id={id+"haze"} x2="0" y2="1"><stop stopColor="var(--f-fog)" stopOpacity="0"/><stop offset=".5" stopColor="var(--f-fog)" stopOpacity=".14"/><stop offset="1" stopColor="var(--f-fog)" stopOpacity="0"/></linearGradient>
  </defs>
  {tile===undefined&&<rect width="720" height="1660" fill="var(--f-map)"/>}
  <ellipse cx="370" cy="1050" rx="370" ry="570" fill={"url(#"+id+"glade)"}/>
  <path d="M0 690Q170 560 360 660T720 660V800Q470 720 280 760T0 800Z" fill="var(--f-far)" opacity=".3"/>
  {trees}
  <circle cx={glow} cy="875" r="17" fill="#e9e8c7" opacity=".9"/>
  <circle cx={glow} cy="875" r="80" fill={"url(#"+id+"glade)"}/>
  <path d="M0 962Q160 925 320 960T720 925V1040Q470 995 270 1030T0 1050Z" fill={"url(#"+id+"haze)"}/>
  <rect y="1160" width="720" height="190" fill={"url(#"+id+"haze)"}/>
  <g stroke="var(--f-green)" fill="none" strokeWidth=".7" opacity=".13"><path d="M0 1420q130-100 280-20t440-70M0 1440q130-100 280-20t440-70M0 1455q130-100 280-20t440-70M0 780q190-80 350-30t370-50M0 793q190-80 350-30t370-50"/></g>
  <g fill="var(--f-amber)" opacity=".6"><circle cx="145" cy="970" r="2"/><circle cx="580" cy="1280" r="2"/><circle cx="160" cy="1390" r="1.5"/><circle cx="550" cy="846" r="1.5"/></g>
 </svg>;
}, (a, b) => a.tile === b.tile && a.className === b.className && a.style?.top === b.style?.top);

export function ForestMark() {
 return <svg viewBox="0 0 40 48" fill="none" aria-hidden="true"><path d="M20 2 7 21h8L3 37h14v9h6v-9h14L25 21h8L20 2Z" fill="currentColor"/></svg>;
}
