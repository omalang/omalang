// Proof build only. Runs in every page of the window before the page's own
// scripts. It reports to the shell's local report address: policy violations,
// script errors, and what the page looks like shortly after loading.
// It changes nothing in the page.
(() => {
  if (window.__polkuProof || window.top !== window) return;
  const violations = [];
  const errors = [];
  const post = (kind, data) => {
    try {
      fetch("/__proof/report", {
        method: "POST",
        keepalive: true,
        body: JSON.stringify({ kind, href: location.href, at: Date.now(), data }),
      }).catch(() => {});
    } catch (_) {
      /* reporting must never break the page */
    }
  };
  window.__polkuProof = { post, violations, errors };

  document.addEventListener("securitypolicyviolation", (event) => {
    const item = {
      directive: event.effectiveDirective,
      violated: event.violatedDirective,
      blocked: event.blockedURI,
      disposition: event.disposition,
      source: event.sourceFile,
      line: event.lineNumber,
      sample: (event.sample || "").slice(0, 80),
    };
    violations.push(item);
    post("csp-violation", item);
  });
  window.addEventListener("error", (event) => {
    const item = { message: String(event.message || "resource error").slice(0, 300), source: event.filename, line: event.lineno };
    errors.push(item);
    post("error", item);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const item = { message: `unhandled rejection: ${String(event.reason && event.reason.message ? event.reason.message : event.reason).slice(0, 300)}` };
    errors.push(item);
    post("error", item);
  });

  post("page-start", {
    origin: location.origin,
    protocol: location.protocol,
    secureContext: window.isSecureContext,
    referrer: document.referrer,
  });

  // Reported twice after loading (seq 1 and 2): a page that fetches its data
  // or moves on by itself is judged by the later report. The verdict checks
  // the address the page ended on, its headings and its text against the
  // outcome expected for that route.
  const loaded = async (seq) => {
    const text = (node) => (node && node.textContent ? node.textContent.trim().replace(/\s+/g, " ").slice(0, 80) : null);
    let workers = null;
    try {
      const registrations = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : null;
      workers = registrations ? registrations.map((r) => r.scope) : "no serviceWorker object";
    } catch (error) {
      workers = `error: ${error.message}`;
    }
    let databases = null;
    try {
      databases = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : "no databases()";
    } catch (error) {
      databases = `error: ${error.message}`;
    }
    post("page-loaded", {
      seq,
      path: location.pathname,
      title: document.title.slice(0, 80),
      heading: text(document.querySelector("h1")),
      headings: Array.from(document.querySelectorAll("h1, h2")).slice(0, 8).map(text),
      text: document.body ? document.body.innerText.trim().replace(/\s+/g, " ").slice(0, 1200) : "",
      bodyChars: document.body ? document.body.innerText.length : 0,
      elements: document.querySelectorAll("*").length,
      scripts: document.querySelectorAll("script[src]").length,
      inlineScripts: document.querySelectorAll("script:not([src])").length,
      styleSheets: document.styleSheets.length,
      styleElements: document.querySelectorAll("style").length,
      styleAttributes: document.querySelectorAll("[style]").length,
      images: document.images.length,
      brokenImages: Array.from(document.images).filter((img) => img.complete && img.naturalWidth === 0).length,
      nextVersion: window.next && window.next.version ? window.next.version : null,
      fonts: document.fonts ? Array.from(document.fonts).filter((f) => f.status === "loaded").map((f) => f.family).slice(0, 8) : null,
      serviceWorkers: workers,
      serviceWorkerController: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
      databases,
      localStorageKeys: (() => {
        try {
          return localStorage.length;
        } catch (error) {
          return `error: ${error.message}`;
        }
      })(),
      violations: violations.length,
      errors: errors.length,
    });
  };
  window.addEventListener("load", () => {
    setTimeout(() => loaded(1), 2500);
    setTimeout(() => loaded(2), 5000);
  });
})();
