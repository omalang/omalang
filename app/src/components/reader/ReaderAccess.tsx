"use client";

import { Fragment, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { clearVisitorSession, subscribeVisitor, visitorGeneration } from "@/lib/reader/catalogue";
import { admittedReaderLanguages, languageName } from "@/lib/reader/language";
import { guestReaderLanguage } from "@/lib/reader/visitorRead";
import { ReaderUnavailable } from "./ReaderUnavailable";
import { useReaderSnapshot } from "@/hooks/useReaderSnapshot";
import { retryPending, saveMessage, type SaveOutcome } from "@/lib/reader/accountImport";
import { showToast } from "@/lib/toast";
import { stillCurrent } from "@/lib/reader/readerAccess";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { useAccountLocalAccess } from "@/components/AccountLocalStateBoundary";
import { LakeFeatureGate } from "@/components/LakeFeatureGate";
import { accountsConfigured } from "@/lib/account";
import { guestAccessEnabled } from "@/lib/guestAccess";
import { observeDenials, readerMode } from "@/lib/reader/readerAccess";

export function ReaderAccess({ children }: { children: ReactNode }) {
  const access = useAccountLocalAccess();
  const [, refresh] = useState(0);
  const pathname = usePathname();
  const mode = readerMode(access, { pathname, configured: accountsConfigured(), guest: guestAccessEnabled() });
  useLayoutEffect(() => {
    const unsubscribe = observeDenials(() => refresh((n) => n + 1));
    function mask() {
      // Also cover portals outside the route and never restore frozen data.
      document.documentElement.style.visibility = "hidden";
      document.querySelectorAll("dialog[open]").forEach((node) => (node as HTMLDialogElement).close());
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) {
        mask();
        window.location.reload();
      }
    }
    window.addEventListener("pagehide", mask);
    window.addEventListener("pageshow", restore);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", mask);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  if (mode.kind === "pending") return <p role="status">Loading…</p>;
  if (mode.kind === "visitor") {
    return <VisitorSession key={access.generation} pathname={pathname}>{children}</VisitorSession>;
  }
  if (mode.kind !== "owner" && mode.kind !== "local") return null;
  return (
    <LakeFeatureGate key={mode.accountId + ":" + access.generation} feature="feature:reader">
      <Reconnect />
      {children}
    </LakeFeatureGate>
  );
}

function VisitorSession({ children, pathname }: { children: ReactNode; pathname: string }) {
  const access = useAccountLocalAccess();
  const generation = useSyncExternalStore(subscribeVisitor, visitorGeneration, visitorGeneration);
  const language = guestReaderLanguage();
  useLayoutEffect(() => {
    const workers = navigator.serviceWorker;
    const change = () => clearVisitorSession();
    const storage = () => {
      if (language !== guestReaderLanguage()) change();
    };
    const stop = access.onInvalidate?.(change);
    workers?.addEventListener("controllerchange", change);
    window.addEventListener("storage", storage);
    window.addEventListener("pagehide", change);
    return () => {
      stop?.();
      workers?.removeEventListener("controllerchange", change);
      window.removeEventListener("storage", storage);
      window.removeEventListener("pagehide", change);
      change();
    };
  }, [access, language]);
  if (!language) return <ReaderUnavailable languages={admittedReaderLanguages().map(languageName)} />;
  return <Fragment key={JSON.stringify([generation, language, pathname])}>{children}</Fragment>;
}

function Reconnect() {
  const snapshot = useReaderSnapshot();
  useEffect(() => {
    if (snapshot.mode.kind !== "owner") return;
    const online = () => {
      void retryPending(snapshot).catch(() => {});
    };
    const notify = (event: Event) => {
      if (!stillCurrent(snapshot)) return;
      const message = saveMessage((event as CustomEvent<SaveOutcome>).detail);
      if (message) showToast({ message });
    };
    window.addEventListener("online", online);
    window.addEventListener("reader-save", notify);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("reader-save", notify);
    };
  }, [snapshot]);
  return null;
}
