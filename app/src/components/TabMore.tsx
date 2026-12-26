"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Tab } from "./TabBar";
import styles from "./AppNavigation.module.css";

export function tabMoreKey(key: string, open: boolean) {
  return key === "Escape" && open ? "close" : null;
}

export function TabMore({ tabs, active, pathname }: {
  tabs: readonly Tab[];
  active: Tab | null;
  pathname: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !button.current?.contains(event.target) &&
          !panel.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function keyDown(event: KeyboardEvent) {
    if (tabMoreKey(event.key, open) === "close") {
      event.preventDefault();
      close();
      button.current?.focus();
    }
  }

  return (
    <>
      <button type="button" ref={button} className={active ? `${styles.tab} ${styles.active}` : styles.tab}
        aria-expanded={open} aria-controls="tab-more-panel" data-tab-more=""
        aria-label={active ? `More: ${active.label}, current page` : `More: ${tabs.map(t => t.label).join(" and ")}`}
        onClick={() => setOpen(!open)} onKeyDown={keyDown}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          {[5, 12, 19].map(x => <circle key={x} cx={x} cy="12" r="2" />)}
        </svg>
        <span>More</span>
      </button>
      {open && (
        <ul ref={panel} id="tab-more-panel" className={styles.morePanel} data-look-panel="menu" data-tab-more-panel="" onKeyDown={keyDown}>
          {tabs.map(({ href, icon: Icon, label }) => (
            <li key={href}>
              <Link href={href} prefetch={false} aria-current={active?.href === href ? "page" : undefined}
                className={styles.moreLink} onClick={close}>
                <Icon active={active?.href === href} />
                <span>{label}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
