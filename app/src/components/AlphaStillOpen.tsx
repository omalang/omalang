"use client";

import { useState } from "react";
import { leaveForAlphaLogout } from "@/lib/alphaEntry";
import lg from "./LakelandLogin.module.css";

/** Signed out here, but Cloudflare couldn't be reached. Part of the page that is open: nothing has to be loaded for it. */
export function AlphaStillOpen() {
  const [busy, setBusy] = useState(false);
  const finish = async () => {
    setBusy(true);
    if (!(await leaveForAlphaLogout())) setBusy(false);
  };
  return (
    <>
      <p role="alert" className={lg.text}>You’re signed out, but your login on this device is still open. Check your connection and try again.</p>
      <button id="alpha-finish" type="button" disabled={busy} onClick={() => void finish()} className={lg.primary}>Try again</button>
    </>
  );
}
