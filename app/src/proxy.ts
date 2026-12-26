import { NextRequest, NextResponse } from "next/server";
import { accountsConfigured } from "@/lib/account";
import { verifyReaderSession, verifySupabaseAdmin, verifySupabaseSession } from "@/lib/account-server";
import { guestAccessEnabled } from "@/lib/guestAccess";
import { PRODUCT, OMALANG_SAMPLE_BUILD } from "@/lib/product";
import { isReaderAvailable } from "@/lib/reader/availability";
import { publicReaderPath } from "@/lib/reader/publicPaths";

const publicPaths = new Set<string>(JSON.parse(process.env.POLKU_READER_PUBLIC_PATHS ?? "[]"));

/**
 * Restrict unpublished grammar routes to admin accounts, including direct links.
 */
const UNPUBLISHED_GRAMMAR_PATHS = ["/grammar"];

function isOwnerOnlyPath(pathname: string): boolean {
  if (PRODUCT.flags.grammar) return false;
  return UNPUBLISHED_GRAMMAR_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

/**
 * Public course data. On the owner-only Lab it is not gated: the same files
 * are public on YKIPolku, and gating them would cost a Supabase round trip on
 * every lesson-chunk fetch.
 */
function isPublicContent(pathname: string): boolean {
  return pathname.startsWith("/content/");
}

/**
 * Course files of a language the
 * product does not offer answer 404. A public build already leaves those
 * folders out of what it deploys (scripts/build/host-build.mjs). Next also
 * serves a public file under its decoded path, so the path is checked both as
 * sent and decoded. Files directly under /content/ are in no language folder.
 */
function isUnofferedLanguageContent(pathname: string): boolean {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // A malformed escape is checked as sent.
  }
  return [pathname, decoded].some((path) => {
    const match = /^\/content\/([^/]+)\//.exec(path);
    return match !== null && !PRODUCT.languageAllowlist.includes(match[1]);
  });
}

function notFound(): NextResponse {
  return new NextResponse("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}

function isPrivateReaderApi(pathname: string): boolean {
  return (
    pathname === "/api/reader/library" ||
    pathname.startsWith("/api/reader/document/") ||
    pathname.startsWith("/api/reader/section/")
  );
}

export async function proxy(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  if (isUnofferedLanguageContent(pathname)) return notFound();
  const accountMode = accountsConfigured();
  // Local development without accounts stays open, but a
  // production deployment without accounts serves nothing.
  if (!accountMode) {
    if (process.env.NODE_ENV === "production") {
      return new NextResponse("accounts not configured", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return NextResponse.next();
  }

  if (isOwnerOnlyPath(pathname)) {
    if (await verifySupabaseAdmin(req)) return NextResponse.next();
    return notFound();
  }

  // Every route in the lab build needs a
  // signed-in account with profiles.is_admin. No session goes to sign-in; a
  // signed-in non-owner sees nothing. APIs answer JSON instead of redirecting.
  if (PRODUCT.id === "lab" && isPublicContent(pathname)) return NextResponse.next();
  if (PRODUCT.id === "lab") {
    const api = pathname.startsWith("/api/");
    if (!(await verifySupabaseSession(req))) {
      if (api) {
        return NextResponse.json({ error: "not signed in" }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
      }
      const url = req.nextUrl.clone();
      url.pathname = "/login";
      url.search = "";
      return NextResponse.redirect(url);
    }
    if (await verifySupabaseAdmin(req)) return NextResponse.next();
    return api
      ? NextResponse.json({ error: "forbidden" }, { status: 403, headers: { "Cache-Control": "private, no-store" } })
      : notFound();
  }

  if (isPrivateReaderApi(pathname)) {
    const result = await verifyReaderSession(req);
    if (result.kind === "verified") return NextResponse.next();
    const denied = result.kind === "denied";
    return NextResponse.json(
      denied ? {error:"not signed in", ...(pathname === "/api/reader/library" && {documents:[],signedIn:false})}
        : {error:"Reader unavailable"},
      {status:denied ? 401 : 503,headers:{"Cache-Control":"private, no-store"}}
    );
  }
  if (PRODUCT.id === "omalang" && !OMALANG_SAMPLE_BUILD && isReaderAvailable() &&
      publicReaderPath(pathname, req.method, publicPaths)) return NextResponse.next();
  if (guestAccessEnabled()) return NextResponse.next();

  if (await verifySupabaseSession(req)) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  // Guest access lets app pages through without a session. Private
  // reader APIs still require a session and return JSON 401 rather than a
  // login redirect. Lab and other modes keep the previous gate. Login, the
  // legacy login API, Next static/image resources, and the PWA install
  // surface stay excluded: browsers fetch the web manifest and its icons
  // WITHOUT credentials, so gating them serves the login page instead and
  // silently breaks Add to Home Screen on both products.
  // Browsers reject a redirected service worker script.
  matcher: [
    "/((?!login|_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|app-shell-sw\\.js|sentence-shell-sw\\.js|icon-192\\.png|icon-512\\.png|omalang-icon\\.svg|omalang-favicon-32\\.png|omalang-apple-touch-180\\.png|omalang-icon-192\\.png|omalang-icon-512\\.png).*)",
  ],
};
