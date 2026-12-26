"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { accountCourseKnown, subscribeAccountCourse } from "@/lib/accountCourse";
import { pull } from "@/lib/sync";
import { shouldShowAppShell } from "@/lib/shellRoutes";
import { useAccountLocalAccess } from "./AccountLocalStateBoundary";
import { BootMain } from "./BootShell";
import { LoadFailedCard } from "./NoticeCard";

export function courseFreePath(pathname: string): boolean {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return path === "/language"
    || path === "/login"
    || path === "/privacy"
    || path === "/terms"
    || path === "/attributions"
    || path === "/known-issues"
    || path === "/settings"
    || path.startsWith("/settings/");
}

export function AccountCourseGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const access = useAccountLocalAccess();
  const known = useSyncExternalStore(subscribeAccountCourse, accountCourseKnown, () => true);
  const open = known || access.publicGrammarReference === true || courseFreePath(pathname);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (open) return;
    let cancelled = false;
    setFailed(false);
    void pull().then(() => {
      if (!cancelled && !accountCourseKnown()) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [open, attempt]);

  if (open) return <>{children}</>;
  if (!failed) return <BootMain pathname={pathname} />;
  return (
    <main className="mx-auto w-full max-w-md px-6 pb-8">
      <LoadFailedCard
        what="the course"
        heading="h1"
        data-settled="account-course-error"
        onRetry={() => setAttempt((n) => n + 1)}
        second={!shouldShowAppShell(pathname) ? { label: "Go to Home", href: "/" } : undefined}
      />
    </main>
  );
}
