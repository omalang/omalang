"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { signInWithAlphaToken, storedSessionAccountId } from "@/lib/account";
import {
  AlphaEntryError, alphaEntryText, alphaLogoutHref, alphaLogoutOwed, askAlpha, leaveForAlphaLogout, onAlphaLogoutChange,
  settleAlphaLogout,
} from "@/lib/alphaEntry";
import { PRODUCT } from "@/lib/product";
import { markerStorage, startFreshPending } from "@/lib/startFreshMarker";
import { AlphaStillOpen } from "./AlphaStillOpen";
import lg from "./LakelandLogin.module.css";

type State = "looking" | "known" | "login-over" | "failed" | "signed-out";

/** The private alpha's sign-in: the address Cloudflare has just confirmed, and one tap. */
export function AlphaEntry() {
  const router = useRouter();
  const [state, setState] = useState<State>("looking");
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** Counts up with every new look and when the page goes: an answer to an older one changes nothing. */
  const turn = useRef(0);
  useEffect(() => () => { turn.current += 1; }, []);

  /** Somebody is signed in on this device, perhaps since a moment ago in another tab: they stay, and this page is not for them. */
  const leaveIfSignedIn = useCallback(() => {
    if (storedSessionAccountId() === null) return false;
    router.replace("/");
    return true;
  }, [router]);

  const fail = useCallback((failure: unknown, otherwise: State) => {
    if (failure instanceof AlphaEntryError && failure.code === "login-over") return setState("login-over");
    setError(alphaEntryText(failure));
    setState(otherwise);
  }, []);

  const look = useCallback(async (tapped = false) => {
    const mine = ++turn.current;
    if (leaveIfSignedIn()) return;
    setState("looking");
    setError("");
    try {
      const to = await settleAlphaLogout();
      if (turn.current !== mine) return;
      if (to === null) {
        // Two codes by itself at most. A tap may ask for one more.
        if (!tapped && (alphaLogoutOwed()?.tries ?? 0) >= 2) throw new AlphaEntryError("wait");
        if (!(await leaveForAlphaLogout()) && turn.current === mine) setState("signed-out");
        return;
      }
      if (to === "/") return router.replace("/");
      const { address: found } = await askAlpha("look");
      if (turn.current !== mine || leaveIfSignedIn()) return;
      setAddress(found);
      setState("known");
    } catch (failure) {
      if (turn.current === mine) fail(failure, "failed");
    }
  }, [fail, leaveIfSignedIn, router]);

  useEffect(() => { void look(); }, [look]);

  useEffect(() => onAlphaLogoutChange(() => {
    if (!alphaLogoutOwed()) return void look();
    // Signed out in another tab: that one leaves for the logout. Here nobody gets in meanwhile.
    turn.current += 1;
    setError("");
    setState("signed-out");
  }), [look]);

  async function enter() {
    const mine = turn.current;
    const here = () => turn.current === mine;
    const may = () => here() && storedSessionAccountId() === null && !alphaLogoutOwed() && !startFreshPending(markerStorage());
    if (!may()) return look();
    setBusy(true);
    setError("");
    try {
      const entered = await askAlpha("enter");
      if (may()) {
        // Somebody logged in with another address since: show it, and let them tap again.
        if (entered.address !== address) return setAddress(entered.address);
        if (await signInWithAlphaToken(entered.token_hash ?? "", may)) {
          router.replace("/");
          return router.refresh();
        }
      }
      // Something came first: another tab, "Sign out" or "Start fresh". Look at what is true now.
      if (here()) await look();
    } catch (failure) {
      if (here()) fail(failure, "known");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={lg.form} data-alpha-entry data-state={state} aria-busy={state === "looking" || busy}>
      <h1 className={lg.title}>{PRODUCT.displayName}</h1>
      {state === "known" && (
        <>
          <p className={lg.text}>You’re here as <strong data-alpha-address style={{ overflowWrap: "anywhere" }}>{address}</strong></p>
          <button id="alpha-continue" type="button" disabled={busy} onClick={() => void enter()} className={lg.primary}>Continue</button>
          <a id="alpha-other-address" href={alphaLogoutHref("/login")} className={lg.quiet}>Use another address</a>
        </>
      )}
      {state === "login-over" && (
        <>
          <p className={lg.text}>Your login has run out.</p>
          <button id="alpha-login-again" type="button" onClick={() => window.location.reload()} className={lg.primary}>Log in again</button>
        </>
      )}
      {state === "signed-out" && <AlphaStillOpen />}
      {error && <p role="alert" className={lg.formError}>{error}</p>}
      {state === "failed" && (
        <button id="alpha-try-again" type="button" onClick={() => void look(true)} className={lg.primary}>Try again</button>
      )}
    </div>
  );
}
