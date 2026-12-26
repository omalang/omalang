/*
 * What each route of the web app must show in a proof run, and the judge
 * that compares one observed page with it.
 *
 * A proof run starts with an EMPTY profile (a new learner, no account). The
 * table below says, route by route, which screen that learner must reach:
 * the address the window ends on, the file that answered, the heading, and
 * for some routes a line of text. A page is not "fine" because it has many
 * elements and no error; it is fine when it is the intended screen.
 *
 * Kinds of outcome:
 *   screen   the route's own screen
 *   redirect the route moves the window on to another route's screen
 *   closed   the route's own "not open yet" screen for a new learner (a lake
 *            or pathway that opens at a later checkpoint)
 *   missing  an intentional probe of a record that does not exist: the
 *            family's own "no such record" screen must show
 *   policy   a route the product switches off: the not-found screen
 */

const proofLessons = {};

export function requireProofLessons() {
  if (!Object.keys(proofLessons).length) {
    throw new Error("Desktop proof needs course records that aren't in this repository");
  }
}

/** Per product: the course language and the strings that depend on it. */
export const PRODUCTS = {
  ykipolku: {
    name: "YKIPolku",
    // lib/daypart.ts:20-27, by the learner's clock.
    greeting: /^(Hyvää huomenta|Hyvää päivää|Hyvää iltaa)\.$/,
    lesson: proofLessons.ykipolku,
    // lib/appearance/policy.ts: advanced "none" -> app/settings/advanced calls notFound().
    advanced: false,
  },
  omalang: {
    name: "Omalang",
    greeting: /^(Hyvää huomenta|Hyvää päivää|Hyvää iltaa)\.$/,
    lesson: proofLessons.omalang,
    advanced: true,
  },
  lab: {
    name: "Polku",
    greeting: /^(God morgon|God dag|God kväll)\.$/,
    lesson: proofLessons.lab,
    advanced: true,
  },
};

// Headings and lines that mean "this is an error or a not-found screen".
// A route of kind screen, redirect or closed must show none of them.
export const TROUBLE = [
  /Page unavailable/, // app/not-found.tsx:5
  /This page could not load/, // app/error.tsx:23
  /Something went wrong/, // app/error.tsx:23
  /The app could not start/, // app/global-error.tsx:36
  /Pathway unavailable/, // components/lakeTrail/PathwayScreen.tsx:185
  /Couldn.t load /, // components/CourseUnavailable.tsx, components/NoticeCard.tsx
  /Lesson not found/, // app/library/[lessonId]/LibraryLessonPageClient.tsx:176
  /This session couldn.t load/, // app/session/[lessonId]/SessionPageClient.tsx:1256
  /is not available/, // grammar and reader "This ... is not available"
  /isn.t available/, // components/GrammarPageState.tsx:331
  /Document not found/, // components/reader/ReaderKnowledgeDocument.tsx:606
  /Sentence practice unavailable/, // app/cloze/page.tsx:608
  /Queue unavailable/, // unavailable screen
  /Calibration pool is unavailable/, // unavailable screen
  /Couldn.t check whether/, // components/LakeFeatureGate.tsx:144 (gate state unknown)
  /Grammar couldn.t load/, // components/GrammarPageState.tsx:461
  /^Loading/, // a page still loading 5 s after it opened
];

// The lake gate (components/LakeFeatureGate.tsx:17-38,162-172): for a new
// learner these features are closed, and the gate replaces the whole page,
// for real and made-up ids alike.
const gate = (heading) => ({ kind: "closed", heading, text: /Opens at checkpoint \d+\./ });

/** The routes of a proof run for one product, in visiting order. */
export function routesFor(product) {
  const p = PRODUCTS[product];
  if (!p) throw new Error(`no route expectations for product "${product}"`);
  if (!p.lesson) throw new Error(`no proof lesson configured for product "${product}"`);
  const lesson = encodeURIComponent(p.lesson.id);
  const home = { endsOn: "/", heading: p.greeting }; // components/LakelandHome.tsx:291
  const trail = { endsOn: "/pathways", heading: "Trail" }; // lib/courseMapNames.ts:1
  const routes = [
    { route: "/", kind: "screen", file: "/index.html", ...home },
    { route: "/home", kind: "redirect", file: "/home.html", ...home }, // app/home/page.tsx redirect("/")
    { route: "/lake", kind: "redirect", file: "/lake.html", ...home }, // app/lake/page.tsx:100 router.replace("/")
    { route: "/library", kind: "screen", file: "/library.html", heading: "Library" }, // app/library/LibraryPageClient.tsx:261
    { route: `/library/${lesson}`, kind: "screen", file: "/library/__shell.html", heading: p.lesson.title }, // a real lesson: its title
    // LibraryLessonPageClient.tsx:379-381 (heading "…") and :176 (the alert).
    { route: "/library/proof-no-such-lesson", kind: "missing", file: "/library/__shell.html", heading: "…", text: /Lesson not found: proof-no-such-lesson/ },
    // components/SessionCourseGate.tsx:79: a lesson a new learner may not start yet sends the window Home.
    { route: `/session/${lesson}`, kind: "redirect", file: "/session/__shell.html", ...home },
    { route: "/pathways", kind: "screen", file: "/pathways.html", ...trail },
    // The open pathway of a new learner: lib/lakeTrail.ts:222 "Foundations: 0 of N lessons".
    { route: "/pathways/foundations", kind: "screen", file: "/pathways/__shell.html", heading: /^Foundations: \d+ of \d+ lessons$/ },
    // A pathway that opens later: components/lakeTrail/PathwayScreen.tsx:162-170.
    { route: "/pathways/personal_background", kind: "closed", file: "/pathways/__shell.html", heading: "Me & Everyday Life", text: /This pathway opens at checkpoint \d+\./ },
    // PathwayScreen.tsx:185-186.
    { route: "/pathways/proof-no-such-pathway", kind: "missing", file: "/pathways/__shell.html", heading: "Pathway unavailable", text: /That pathway is not part of the current pathway map\./ },
    // B1: an exported page below the /pathways/* family. app/pathways/browse/page.tsx: router.replace("/pathways").
    { route: "/pathways/browse", kind: "redirect", file: "/pathways/browse.html", ...trail },
    { route: "/path", kind: "redirect", file: "/path.html", ...trail }, // app/path/page.tsx router.replace("/pathways")
    { route: "/search", kind: "screen", file: "/search.html", heading: "Search" }, // app/search/page.tsx:360
    // Public exports omit these routes.
    { route: "/review", kind: "missing", status: 404, file: "/404.html", heading: "Page unavailable" },
    { route: "/curate", kind: "missing", status: 404, file: "/404.html", heading: "Page unavailable" },
    { route: "/grammar", file: "/grammar.html", ...gate("Grammar") },
    { route: "/grammar/review", file: "/grammar/review.html", ...gate("Grammar") },
    // The sample grammar routes are closed to new learners.
    { route: "/grammar/lessons/fi-sample-l01", file: "/grammar/lessons/__shell.html", ...gate("Grammar") },
    { route: "/grammar/concepts/fi-sample", file: "/grammar/concepts/__shell.html", ...gate("Grammar") },
    { route: "/grammar/practice/fi-sample", file: "/grammar/practice/__shell.html", ...gate("Grammar") },
    { route: "/grammar/checks/proof-no-such-record", file: "/grammar/checks/__shell.html", ...gate("Grammar") },
    // The host rule: /reader -> /reader/library, 302. Then the gate.
    { route: "/reader", status: 302, startsOn: "/reader/library", endsOn: "/reader/library", ...gate("Reader") },
    { route: "/reader/library", file: "/reader/library.html", ...gate("Reader") },
    { route: "/reader/import", file: "/reader/import.html", ...gate("Reader") },
    { route: "/reader/imported", file: "/reader/imported.html", ...gate("Reader") },
    // The Reader routes are also closed.
    { route: "/reader/document/sample-fi", file: "/reader/document/__shell.html", ...gate("Reader") },
    { route: "/reader/document/proof-no-such-document", file: "/reader/document/__shell.html", ...gate("Reader") },
    { route: "/reader/section/sample-fi-001", file: "/reader/section/__shell.html", ...gate("Reader") },
    { route: "/cloze", file: "/cloze.html", ...gate("Sentences") },
    { route: "/known-words", kind: "screen", file: "/known-words.html", heading: "Already knew" }, // app/known-words/page.tsx:106
    { route: "/language", kind: "screen", file: "/language.html", heading: "Language" }, // app/language/LanguagePageView.tsx:29
    { route: "/calibrate", kind: "missing", status: 404, file: "/404.html", heading: "Page unavailable" }, // CF-A1, as /review
    { route: "/settings", kind: "screen", file: "/settings.html", heading: "Settings" }, // app/settings/SettingsPageClient.tsx:284
    p.advanced
      ? { route: "/settings/advanced", kind: "screen", file: "/settings/advanced.html", heading: "Advanced mode" } // lib/appearance/copy.ts:69
      : { route: "/settings/advanced", kind: "policy", file: "/settings/advanced.html", heading: "Page unavailable" }, // app/not-found.tsx:5
    { route: "/settings/reset-appearance", kind: "screen", file: "/settings/reset-appearance.html", heading: "Reset appearance" }, // lib/appearance/copy.ts:47
    { route: "/attributions", kind: "screen", file: "/attributions.html", heading: "Sources and credits" }, // app/attributions/AttributionsView.tsx:33
    { route: "/known-issues", kind: "screen", file: "/known-issues.html", heading: "Known issues" }, // app/known-issues/page.tsx:43
    { route: "/reports", kind: "screen", file: "/reports.html", heading: "Reported errors" }, // app/reports/page.tsx:253
    { route: "/login", kind: "screen", file: "/login.html", heading: p.name }, // app/login/page.tsx:152
    // A page that does not exist: the host answers 404 with the not-found page.
    { route: "/proof-no-such-page", kind: "missing", status: 404, file: "/404.html", heading: "Page unavailable" },
  ];
  return routes.map((entry) => ({ status: 200, startsOn: entry.route, endsOn: entry.route, ...entry }));
}

const decoded = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
const fits = (pattern, value) => typeof value === "string" && (pattern instanceof RegExp ? pattern.test(value) : value === pattern);

/**
 * Compares what one route did with what it must do.
 *   expected   an entry of routesFor()
 *   observed   {
 *     answer:     the request log's line for the route's own address in this
 *                 route's time ({ status, resolved }), or null
 *     starts:     the addresses (pathnames) at which a document started in
 *                 this route's time, in order (the page's own report)
 *     loaded:     the LAST "page-loaded" report of this route's time
 *                 ({ path, heading, headings, text }), or null
 *     violations, errors: lists of this route's time
 *   }
 * Returns { pass, problems }.
 */
export function judgeRoute(expected, observed) {
  const problems = [];
  const { answer, starts = [], loaded, violations = [], errors = [] } = observed;

  if (!answer) problems.push(`the app never asked for ${expected.route}: the navigation did not happen`);
  else {
    if (answer.status !== expected.status) problems.push(`${expected.route} was answered ${answer.status}, expected ${expected.status}`);
    if (expected.file && answer.resolved !== expected.file) problems.push(`${expected.route} was answered by ${answer.resolved || "no file"}, expected ${expected.file}`);
  }
  // The document of this route must have started in this route's time. It
  // rules out a navigation that failed and left the page before on screen.
  if (!starts.map(decoded).includes(decoded(expected.startsOn))) problems.push(`no document started at ${expected.startsOn} (started: ${starts.join(", ") || "none"})`);

  if (!loaded) problems.push("the page never reported what it shows");
  else {
    if (decoded(loaded.path ?? "") !== decoded(expected.endsOn)) problems.push(`the window ended on ${loaded.path}, expected ${expected.endsOn}`);
    if (!fits(expected.heading, loaded.heading)) problems.push(`the heading is ${JSON.stringify(loaded.heading)}, expected ${expected.heading}`);
    const shown = [...(loaded.headings ?? []), loaded.text ?? ""].filter((part) => typeof part === "string");
    if (expected.text && !shown.some((part) => expected.text.test(part))) problems.push(`the text ${expected.text} is not on the page`);
    if (expected.kind !== "missing" && expected.kind !== "policy") {
      for (const sign of TROUBLE) {
        const hit = shown.find((part) => sign.test(part));
        if (hit) problems.push(`the page shows a trouble sign ${sign}: ${JSON.stringify(hit.slice(0, 80))}`);
      }
    }
  }
  if (violations.length) problems.push(`${violations.length} policy violation(s): ${violations[0]}`);
  if (errors.length) problems.push(`${errors.length} script error(s): ${errors[0]}`);
  return { pass: problems.length === 0, problems };
}
