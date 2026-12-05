"use client";

/**
 * Compact header actions.
 *
 * - LanguageButton: shows the CURRENT code ("FI ▸") and links to /language.
 *  Replaces the old inline sv/fi/ru toggle rows on Home/Path/Library and
 *  the Settings "Language" section.
 * - SearchButton: magnifier icon linking to /search (Home and Library
 *  headers).
 * - SettingsButton: gear icon linking to /settings (Bundle B nav rework —
 *  Settings moved OUT of the bottom tab bar into this header slot, present on
 *  every top-level page's header).
 */

import { LANGUAGE_NAMES, type LanguageCode } from "@/lib/content";
import Link from "next/link";
import { toggleTheme, type Theme } from "@/lib/settings";
import { useTheme } from "@/hooks/useTheme";

export function LanguageButton({ lang }: { lang: string }) {
  const languageName = LANGUAGE_NAMES[lang as LanguageCode] ?? lang.toUpperCase();
  return (
    <Link
      href="/language"
      aria-label="Change language"
      className="header-action flex min-h-[44px] items-center gap-1 rounded-xl px-3 text-sm font-bold text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)"
    >
      {languageName}
      <span aria-hidden className="text-(--color-text-faint)">
        ▾
      </span>
    </Link>
  );
}

/** Home's compact language control; the shell reserves its target before hydration. */
export function HomeLanguageButton({
  lang,
  lakeland,
  className,
}: {
  lang: LanguageCode | null;
  lakeland: boolean;
  className: string;
}) {
  if (!lang) return <span className={className} aria-hidden="true" />;

  const languageName = LANGUAGE_NAMES[lang];
  return (
    <Link
      href="/language"
      prefetch={false}
      aria-label={lakeland ? `${languageName} , change language` : "Change language"}
      className={`header-action ${className} rounded-xl text-sm font-bold text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)`}
    >
      {lang.toUpperCase()}
      <span aria-hidden className="text-(--color-text-faint)">
        ▾
      </span>
    </Link>
  );
}

export function SearchButton() {
  return (
    <Link
      href="/search"
      aria-label="Search"
      title="Search"
      className="header-action flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 text-sm font-bold text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)"
    >
      <SearchIcon />
      <span>Search</span>
    </Link>
  );
}

export function getThemeTogglePresentation(theme: Theme): {
  icon: "sun" | "moon";
  label: "Switch to light theme" | "Switch to dark theme";
} {
  return theme === "dark"
    ? { icon: "sun", label: "Switch to light theme" }
    : { icon: "moon", label: "Switch to dark theme" };
}

export function ThemeToggleButton() {
  // The theme on <html>, subscribed: Settings, the Reader's page colour and
  // other tabs change it too, and the icon and name follow (F10). Unknown
  // (neutral) until hydration ends, as the server rendered it.
  const theme = useTheme();

  const presentation = theme ? getThemeTogglePresentation(theme) : null;

  return (
    <button
      type="button"
      aria-label={presentation?.label ?? "Toggle theme"}
      title={presentation?.label ?? "Toggle theme"}
      onClick={() => toggleTheme()}
      className="header-action flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)"
    >
      {presentation?.icon === "sun" ? (
        <SunIcon />
      ) : presentation?.icon === "moon" ? (
        <MoonIcon />
      ) : (
        <span aria-hidden className="size-5" />
      )}
    </button>
  );
}

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth={2.2} />
      <path
        d="m16 16 4.5 4.5"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SettingsButton() {
  return (
    <Link
      href="/settings"
      aria-label="Settings"
      title="Settings"
      className="header-action flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 text-sm font-bold text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)"
    >
      <WrenchIcon />
      <span>Settings</span>
    </Link>
  );
}

function WrenchIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      data-icon="wrench"
    >
      <path
        d="M20.7 6.3a5 5 0 0 1-6.6 6.6L7 20a2.1 2.1 0 0 1-3-3l7.1-7.1a5 5 0 0 1 6.6-6.6l-3.2 3.2 2.9 2.9 3.3-3.1Z"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      data-icon="sun"
    >
      <circle cx="12" cy="12" r="3.5" stroke="currentColor" strokeWidth={2} />
      <path
        d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
      />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      data-icon="moon"
    >
      <path
        d="M20 15.4A8.3 8.3 0 0 1 8.6 4a8.4 8.4 0 1 0 11.4 11.4Z"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
