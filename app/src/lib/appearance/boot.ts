/**
 * The inline <head> script that runs before first paint.
 *
 * It embeds the source text of resolveAppearance (resolve.ts) and the
 * product's policy as JSON, reads the stored choices and the device, and sets
 * on <html>: the `dark` class, color-scheme, data-appearance,
 * data-look-family, the two font attributes and, when scenery is off,
 * data-scenery="off". In Omalang with accounts it first marks a surely new device
 * (FIRST_START_PART). Then, each in its own try and
 * in this order: the build flag and the cleanup of its
 * retired override, the browser-bar colour, in the dev channel the mark of a
 * native app, and the WebKit part.
 *
 * No network, no async, no imports. Blocked storage costs only the stored
 * choices: the device is still read.
 */
import { carriesBootWelcome, FIRST_START_ATTRIBUTE, FIRST_START_LIMIT_MS } from "../bootWelcome";
import { DEV_MARK_COLOR, devMarksShown } from "../devMark";
import { isNativeShell, NATIVE_SHELL_ATTRIBUTE } from "../nativeShell";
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

/**
 * Omalang's Home only: the mark of a device that is surely new, for the still
 * welcome (components/BootWelcome.tsx). Surely new: the plain address, nothing
 * at all in either store, no sign-in cookie. A blocked store throws, and
 * whatever is in doubt sets no mark. It runs first, before the parts below
 * touch the store.
 *
 * The mark is only ever taken away again, never set anew, and that stands here
 * too, since the app's own code may be late or never arrive:
 * - another tab writes to the store (the event never tells of this tab's own
 *   writes), or a sign-in cookie appears;
 * - the page is left: the browser may keep it for "back", its timer asleep;
 * - it is seen again after being hidden, and the device is no longer new;
 * - the time is up.
 */
const FIRST_START_PART =
  `try{(function(){var L=location,F=document.documentElement,` +
  `S=function(){return/(?:^|;\\s*)sb-/.test(document.cookie)},` +
  `N=function(){try{return localStorage.length===0&&sessionStorage.length===0&&!S()}catch(e){return false}},` +
  `E=function(){F.removeAttribute("${FIRST_START_ATTRIBUTE}")};` +
  `if(L.pathname!=="/"||L.search||L.hash||!N())return;` +
  `F.setAttribute("${FIRST_START_ATTRIBUTE}","");setTimeout(E,${FIRST_START_LIMIT_MS});` +
  `addEventListener("storage",E);addEventListener("pagehide",E);` +
  `document.addEventListener("visibilitychange",function(){if(!document.hidden&&!N())E()});` +
  `if(window.cookieStore)cookieStore.addEventListener("change",function(){if(S())E()})})()}catch(e){}`;

/** The dev channel only: the mark of a native app, which shows no DEV banner (components/DevBanner.tsx). */
const NATIVE_SHELL_PART =
  `try{if((${isNativeShell.toString()})())document.documentElement.setAttribute("${NATIVE_SHELL_ATTRIBUTE}","")}catch(e){}`;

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
  // Omalang's own window on desktop Linux, as lib/desktopShell.ts tells it.
  const desktopLinux =
    `(function(){try{var l=location,n=navigator,r=n&&n.platform||"",p=l&&l.protocol,h=l&&l.host;` +
    `return r.indexOf("Linux")===0&&((p==="polku:"&&h==="localhost")||(p==="https"+":"&&h==="polku.localhost"))}catch(e){return false}})()`;
  const appearance =
    `try{var R=${resolveAppearance.toString()},P=${JSON.stringify(policy)},K=${keys},d=document.documentElement,` +
    `g=function(k){try{return localStorage.getItem(k)}catch(e){return null}},m=null;` +
    `try{m=window.matchMedia?!!window.matchMedia("(prefers-color-scheme: dark)").matches:null}catch(e){m=null}` +
    `var s=false;try{s=${safe}}catch(e){}` +
    `var r=R(P,{storedMode:g(K[0]),storedAppearance:g(K[1]),storedFonts:g(K[2]),courseLanguage:g(K[3]),` +
    `storedScenery:g(K[4]),storedAdvanced:g(K[5]),deviceDark:m,safePage:s,desktopLinux:${desktopLinux}});` +
    `d.classList.toggle("dark",r.mode==="dark");d.style.colorScheme=r.mode;` +
    `d.setAttribute("data-appearance",r.appearance);d.setAttribute("data-look-family",r.lookFamily);` +
    `d.setAttribute("data-font-target",r.fonts.target);d.setAttribute("data-font-meaning",r.fonts.meaning);` +
    `d.setAttribute("data-font-uk-text",r.ukTextFont);` +
    `if(r.scenery)d.removeAttribute("data-scenery");else d.setAttribute("data-scenery","off")}catch(e){}`;
  const nextBuild = `try{document.documentElement.setAttribute("${NEXT_BUILD_ATTRIBUTE}","")}catch(e){}try{localStorage.removeItem("${NEXT_BUILD_STORAGE_KEY}")}catch(e){}`;
  const themeColor =
    `try{var c=${JSON.stringify(groundColors(policy))},h=document.documentElement,a=c[h.getAttribute("data-appearance")]||c[${JSON.stringify(policy.defaultAppearance)}],` +
    `t=h.classList.contains("dark")?"dark":"light",n=document.head.querySelector('meta[name="theme-color"]');` +
    `if(!n){n=document.createElement("meta");n.name="theme-color";document.head.appendChild(n)}n.content=${devMarksShown() ? JSON.stringify(DEV_MARK_COLOR) : "a[t]"}}catch(e){}`;
  const nativeShell = devMarksShown() ? NATIVE_SHELL_PART : "";
  return (carriesBootWelcome() ? FIRST_START_PART : "") + appearance + nextBuild + themeColor + nativeShell + WEBKIT_PART;
}
