/**
 * The inline <head> script that runs before first paint.
 *
 * It embeds the source text of resolveAppearance (resolve.ts) and the
 * product's policy as JSON, reads the stored choices and the device, and sets
 * on <html>: the `dark` class, color-scheme, data-appearance,
 * data-look-family, the two font attributes and, when scenery is off,
 * data-scenery="off". Then, each in its own try and
 * in this order (reskin spec r4 7.4): the build flag and the cleanup of its
 * retired override, the browser-bar colour, and the WebKit part.
 *
 * No network, no async, no imports. Blocked storage costs only the stored
 * choices: the device is still read.
 */
import { DEV_MARK_COLOR, devMarkOn } from "../devMark";
import { NEXT_BUILD_ATTRIBUTE, NEXT_BUILD_STORAGE_KEY } from "../nextBuild";
import {
  ADVANCED_STORAGE_KEY,
  APPEARANCES,
  APPEARANCE_STORAGE_KEY,
  COURSE_RECORD_KEY,
  FONTS_STORAGE_KEY,
  MODE_STORAGE_KEY,
  RESET_APPEARANCE_PATH,
  SCENERY_STORAGE_KEY,
  type AppearanceId,
  type Mode,
} from "./ids";
import { resolveAppearance, type AppearancePolicy } from "./resolve";

/** WebKit runs without view transitions (see lib/settings.ts for why). */
const WEBKIT_PART = `try{if(/^Apple/.test(navigator.vendor||"")||"GestureEvent"in window)document.startViewTransition=undefined}catch(e){}`;

/** The page ground of every offered appearance, per mode: the browser-bar colour. */
export function groundColors(policy: AppearancePolicy): Record<string, Record<Mode, string>> {
  const colors: Record<string, Record<Mode, string>> = {};
  for (const id of Object.keys(policy.offered) as AppearanceId[]) colors[id] = { ...APPEARANCES[id].bg };
  return colors;
}

export function buildAppearanceBootScript(policy: AppearancePolicy): string {
  const keys = JSON.stringify([
    MODE_STORAGE_KEY,
    APPEARANCE_STORAGE_KEY,
    FONTS_STORAGE_KEY,
    COURSE_RECORD_KEY,
    SCENERY_STORAGE_KEY,
    ADVANCED_STORAGE_KEY,
  ]);
  // The reset page is drawn in the product's defaults, whatever is stored.
  const safe = `(location.pathname||"").indexOf(${JSON.stringify(RESET_APPEARANCE_PATH)})===0`;
  const appearance =
    `try{var R=${resolveAppearance.toString()},P=${JSON.stringify(policy)},K=${keys},d=document.documentElement,` +
    `g=function(k){try{return localStorage.getItem(k)}catch(e){return null}},m=null;` +
    `try{m=window.matchMedia?!!window.matchMedia("(prefers-color-scheme: dark)").matches:null}catch(e){m=null}` +
    `var s=false;try{s=${safe}}catch(e){}` +
    `var r=R(P,{storedMode:g(K[0]),storedAppearance:g(K[1]),storedFonts:g(K[2]),courseLanguage:g(K[3]),` +
    `storedScenery:g(K[4]),storedAdvanced:g(K[5]),deviceDark:m,safePage:s});` +
    `d.classList.toggle("dark",r.mode==="dark");d.style.colorScheme=r.mode;` +
    `d.setAttribute("data-appearance",r.appearance);d.setAttribute("data-look-family",r.lookFamily);` +
    `d.setAttribute("data-font-target",r.fonts.target);d.setAttribute("data-font-meaning",r.fonts.meaning);` +
    `if(r.scenery)d.removeAttribute("data-scenery");else d.setAttribute("data-scenery","off")}catch(e){}`;
  const nextBuild = `try{document.documentElement.setAttribute("${NEXT_BUILD_ATTRIBUTE}","")}catch(e){}try{localStorage.removeItem("${NEXT_BUILD_STORAGE_KEY}")}catch(e){}`;
  const themeColor =
    `try{var c=${JSON.stringify(groundColors(policy))},h=document.documentElement,a=c[h.getAttribute("data-appearance")]||c[${JSON.stringify(policy.defaultAppearance)}],` +
    `t=h.classList.contains("dark")?"dark":"light",n=document.head.querySelector('meta[name="theme-color"]');` +
    `if(!n){n=document.createElement("meta");n.name="theme-color";document.head.appendChild(n)}n.content=${devMarkOn() ? JSON.stringify(DEV_MARK_COLOR) : "a[t]"}}catch(e){}`;
  return appearance + nextBuild + themeColor + WEBKIT_PART;
}
