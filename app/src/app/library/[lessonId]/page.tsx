import LibraryLessonPageClient from "./LibraryLessonPageClient";

// One prerendered "__shell" page; the client reads the real id from the URL.
// Unknown ids: the server build keeps Next's default (dynamic params on), so any
// lesson renders on request. An explicit `dynamicParams = true` export is not
// supported by the Cloudflare static export, and route segment config must be
// statically analyzable, so it is left at the default rather than gated.
export function generateStaticParams() {
  return [{ lessonId: "__shell" }];
}

export default function LibraryRoutePage() {
  return <LibraryLessonPageClient />;
}
