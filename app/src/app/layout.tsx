import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./lakeland.css";
import "./appearance/roles-storybook.css";
import "./appearance/roles-retro.css";
import "./appearance/bridge.css";
import "./appearance/fonts.css";
import "./appearance/look-record.css";
import "./appearance/look-storybook.css";
import "./appearance/look-retro.css";
import { AppBootstrap } from "@/components/AppBootstrap";
import { AppShell } from "@/components/AppShell";
import { DevBanner } from "@/components/DevBanner";
import { Toaster } from "@/components/Toaster";
import { devRootTitle, devViewport } from "@/lib/devMark";
import { PRODUCT } from "@/lib/product";
import { pageDescription } from "@/lib/productMeta";
import { buildAppearanceBootScript } from "@/lib/appearance/boot";
import { APPEARANCE_POLICY } from "@/lib/appearance/policy";
import { resolveAppearance } from "@/lib/appearance/resolve";
import { KeyboardNavigation } from "@/components/KeyboardNavigation";
import { AccountLocalStateBoundary } from "@/components/AccountLocalStateBoundary";
import OfflineBootLoader from "@/components/OfflineBootLoader";

/** What the static markup shows: the policy with nothing stored and no device. */
const SERVER_APPEARANCE = resolveAppearance(APPEARANCE_POLICY, {
  storedMode: null,
  storedAppearance: null,
  storedFonts: null,
  courseLanguage: null,
  deviceDark: null,
});

export const metadata: Metadata = {
  title: devRootTitle(PRODUCT.displayName),
  // D1 (2026-09-23): YKIPolku stays out of search engines until Gate 7.
  ...(PRODUCT.flags.indexable ? {} : { robots: { index: false, follow: false } }),
  description: pageDescription(PRODUCT.id),
};

/** The browser bar colour: one static theme-color meta in the dev channel (devMark.ts), nothing in any other build. */
export const viewport: Viewport = devViewport();

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`h-full antialiased${SERVER_APPEARANCE.mode === "dark" ? " dark" : ""}`}
      data-next-build=""
      data-appearance={SERVER_APPEARANCE.appearance}
      data-look-family={SERVER_APPEARANCE.lookFamily}
      data-font-target={SERVER_APPEARANCE.fonts.target}
      data-font-meaning={SERVER_APPEARANCE.fonts.meaning}
    >
      <head>
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
        {/* The server markup carries the product's defaults: appearance, look
            family, fonts and mode with nothing stored and no device known.
            This script runs before first paint and corrects them from the
            learner's stored choices and the device (lib/appearance), so no
            other appearance, mode or font choice flashes. It also keeps
            data-next-build present, removes any stale device override and
            sets the browser-bar colour. suppressHydrationWarning covers the
            class and attribute differences on <html>. */}
        <script
          dangerouslySetInnerHTML={{
            __html: buildAppearanceBootScript(APPEARANCE_POLICY),
          }}
        />
      </head>
      <body className="flex min-h-full flex-col bg-(--color-bg) text-(--color-text)">
        <DevBanner />
        <OfflineBootLoader />
        <AccountLocalStateBoundary>
        <KeyboardNavigation />
          <AppBootstrap />
          <AppShell>{children}</AppShell>
          <Toaster />
        </AccountLocalStateBoundary>
      </body>
    </html>
  );
}
