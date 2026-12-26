// Proof build only. Tries each forbidden and each needed act and reports the
// plain facts to the shell. The verdict is made outside the app, by
// scripts/tauri/proof-verdict.mjs, so an expectation can never be bent here.
(async () => {
  const REMOTE = "https://polku-proof.invalid";
  const proof = window.__polkuProof || { post: () => {}, violations: [], errors: [] };
  const log = document.getElementById("log");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const within = (ms, promise, late) => Promise.race([promise, sleep(ms).then(() => late)]);
  let count = 0;

  const check = async (name, run) => {
    const from = proof.violations.length;
    let facts;
    try {
      facts = await within(8000, run(), { timedOut: true });
    } catch (error) {
      facts = { threw: `${error.name}: ${error.message}` };
    }
    await sleep(150); // let the violation event arrive
    const violations = proof.violations.slice(from).map((v) => `${v.directive} ${v.blocked}`);
    proof.post("probe", { name, facts, violations });
    count += 1;
    const item = document.createElement("li");
    item.textContent = `${name}: ${JSON.stringify(facts)}`;
    log.appendChild(item);
  };

  const loads = (element, attribute, value) =>
    new Promise((resolve) => {
      element.onload = () => resolve("loaded");
      element.onerror = () => resolve("error");
      element[attribute] = value;
      document.head.appendChild(element);
    });

  const text = async (path, init) => {
    const response = await fetch(path, init);
    const body = await response.text();
    const headers = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return { status: response.status, bytes: body.length, redirected: response.redirected, url: response.url, headers, body };
  };
  const brief = ({ body, ...rest }) => rest;

  // ---- what the page is -------------------------------------------------
  await check("context", async () => ({
    origin: location.origin,
    protocol: location.protocol,
    secureContext: window.isSecureContext,
    subtleCrypto: !!(window.crypto && window.crypto.subtle),
    tauriGlobal: typeof window.__TAURI__,
    tauriInternals: typeof window.__TAURI_INTERNALS__,
    userAgent: navigator.userAgent,
  }));

  // ---- acts that must be blocked -----------------------------------------
  await check("inline-script", async () => ({ ran: window.__probeInlineRan === true }));
  await check("inline-handler", async () => {
    const button = document.createElement("button");
    button.setAttribute("onclick", "window.__probeHandlerRan = true");
    document.body.appendChild(button);
    button.click();
    return { ran: window.__probeHandlerRan === true };
  });
  await check("eval", async () => {
    const facts = {};
    try {
      facts.eval = `allowed: ${eval("1 + 1")}`;
    } catch (error) {
      facts.eval = `blocked: ${error.name}`;
    }
    try {
      facts.newFunction = `allowed: ${new Function("return 2")()}`;
    } catch (error) {
      facts.newFunction = `blocked: ${error.name}`;
    }
    return facts;
  });
  await check("remote-script", async () => ({ result: await loads(document.createElement("script"), "src", `${REMOTE}/a.js`) }));
  await check("data-script", async () => ({
    result: await loads(document.createElement("script"), "src", "data:text/javascript,window.__probeDataRan=true"),
    ran: window.__probeDataRan === true,
  }));
  await check("blob-script", async () => {
    const url = URL.createObjectURL(new Blob(["window.__probeBlobRan=true"], { type: "text/javascript" }));
    return { result: await loads(document.createElement("script"), "src", url), ran: window.__probeBlobRan === true };
  });
  await check("remote-style", async () => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    return { result: await loads(link, "href", `${REMOTE}/a.css`) };
  });
  await check("inline-style-element", async () => {
    const style = document.createElement("style");
    style.textContent = "#log { outline: 3px solid rgb(4, 5, 6); }";
    document.head.appendChild(style);
    return { applied: getComputedStyle(log).outlineColor === "rgb(4, 5, 6)" };
  });
  await check("inline-style-attribute", async () => ({
    applied: getComputedStyle(document.getElementById("inline-styled")).outlineColor === "rgb(1, 2, 3)",
  }));
  await check("remote-image", async () => ({ result: await loads(new Image(), "src", `${REMOTE}/a.png`) }));
  await check("data-image", async () => ({
    result: await loads(new Image(), "src", "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="),
  }));
  await check("remote-font", async () => {
    try {
      await new FontFace("ProbeRemote", `url(${REMOTE}/a.woff2)`).load();
      return { result: "loaded" };
    } catch (error) {
      return { result: `error: ${error.name}` };
    }
  });
  await check("remote-fetch", async () => {
    try {
      const response = await fetch(`${REMOTE}/fetch`);
      return { result: `allowed: ${response.status}` };
    } catch (error) {
      return { result: `blocked: ${error.name}` };
    }
  });
  await check("remote-xhr", () =>
    new Promise((resolve) => {
      const request = new XMLHttpRequest();
      request.onload = () => resolve({ result: `allowed: ${request.status}` });
      request.onerror = () => resolve({ result: "blocked: error" });
      try {
        request.open("GET", `${REMOTE}/xhr`);
        request.send();
      } catch (error) {
        resolve({ result: `blocked: ${error.name}` });
      }
    }),
  );
  await check("remote-beacon", async () => ({ queued: navigator.sendBeacon(`${REMOTE}/beacon`, "x") }));
  await check("remote-socket", () =>
    new Promise((resolve) => {
      try {
        const socket = new WebSocket("wss://polku-proof.invalid/socket");
        socket.onopen = () => resolve({ result: "allowed: open" });
        socket.onerror = () => resolve({ result: "blocked: error" });
      } catch (error) {
        resolve({ result: `blocked: ${error.name}` });
      }
    }),
  );
  await check("remote-frame", async () => {
    const frame = document.createElement("iframe");
    frame.src = `${REMOTE}/frame`;
    document.body.appendChild(frame);
    await sleep(600);
    return { appended: true };
  });
  await check("own-frame", async () => {
    const frame = document.createElement("iframe");
    frame.src = "/";
    document.body.appendChild(frame);
    await sleep(600);
    let reachable = false;
    try {
      reachable = !!(frame.contentDocument && frame.contentDocument.body && frame.contentDocument.body.childElementCount > 0);
    } catch (_) {
      reachable = false;
    }
    return { rendered: reachable };
  });
  await check("other-local-origins", async () => {
    const facts = {};
    for (const [name, url] of [
      ["tauriHttp", "http://tauri.localhost/"],
      ["tauriHttps", "https://tauri.localhost/"],
      ["ipcHttp", "http://ipc.localhost/probe"],
      ["plainHttpSelf", "http://polku.localhost/"],
    ]) {
      try {
        const response = await fetch(url);
        facts[name] = `allowed: ${response.status}`;
      } catch (error) {
        facts[name] = `blocked: ${error.name}`;
      }
    }
    return facts;
  });
  await check("tauri-bridge", async () => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") return { invoke: "absent" };
    try {
      const value = await within(3000, internals.invoke("plugin:app|version"), "no answer");
      return { invoke: `answered: ${String(value).slice(0, 60)}` };
    } catch (error) {
      return { invoke: `refused: ${String(error && error.message ? error.message : error).slice(0, 120)}` };
    }
  });
  await check("popup", async () => {
    const opened = window.open(`${REMOTE}/popup`);
    return { opened: !!opened };
  });

  // ---- acts that must work -------------------------------------------------
  await check("own-style-sheet", async () => ({ applied: getComputedStyle(document.getElementById("styled")).color === "rgb(12, 34, 56)" }));
  await check("start-page", async () => brief(await text("/")));
  await check("start-page-script", async () => {
    const page = await text("/");
    const match = /<script[^>]+src="([^"]+)"/.exec(page.body);
    return match ? { src: match[1], ...brief(await text(match[1])) } : { src: null };
  });
  await check("not-found", async () => brief(await text("/__probe-no-such-page")));
  await check("content", async () => {
    const facts = {};
    for (const lang of ["fi", "sv", "ru", "de"]) {
      const manifest = await text(`/content/${lang}/manifest.json`);
      let json = false;
      try {
        JSON.parse(manifest.body);
        json = true;
      } catch (_) {
        json = false;
      }
      facts[lang] = { status: manifest.status, bytes: manifest.bytes, json, cache: manifest.headers["cache-control"] || null, type: manifest.headers["content-type"] || null };
    }
    return facts;
  });
  await check("content-range", async () => {
    const part = await text("/content/fi/manifest.json", { headers: { Range: "bytes=0-9" } });
    return { status: part.status, bytes: part.bytes, range: part.headers["content-range"] || null };
  });
  await check("content-escape", async () => {
    const facts = {};
    for (const path of [
      "/content/..%2f..%2fCargo.toml",
      "/content/%2e%2e/%2e%2e/Cargo.toml",
      "/content/fi/..%5c..%5cCargo.toml",
      "/content/fi%2f..%2f..%2f..%2fCargo.toml",
      "/content/C:%2fWindows%2fwin.ini",
      "/content/fi/manifest.json%00.png",
      "/content/",
      "/content/fi",
    ]) {
      try {
        facts[path] = (await fetch(path)).status;
      } catch (error) {
        facts[path] = `error: ${error.name}`;
      }
    }
    return facts;
  });
  await check("rewrite", async () => {
    const direct = await text("/sentence-worker.mjs");
    const rewritten = await text("/cloze/sentence-worker.mjs");
    return { direct: direct.status, rewritten: rewritten.status, sameBytes: direct.bytes === rewritten.bytes, bytes: direct.bytes, url: rewritten.url };
  });
  await check("redirect", async () => brief(await text("/reader")));
  await check("dynamic-families", async () => {
    const facts = {};
    for (const family of [
      "/grammar/checks",
      "/grammar/concepts",
      "/grammar/lessons",
      "/grammar/practice",
      "/library",
      "/pathways",
      "/reader/document",
      "/reader/section",
      "/session",
    ]) {
      const shell = await text(`${family}/__shell`);
      const member = await text(`${family}/probe-member-1`);
      facts[family] = { shell: shell.status, member: member.status, sameBytes: shell.bytes === member.bytes, html: (member.headers["content-type"] || "").startsWith("text/html") };
    }
    return facts;
  });
  // Exported files that lie below a rewritten family keep their own bytes and
  // type. The verdict compares each hash with the
  // staged export's manifest; a page's bytes are compared with the same page
  // asked for by its file name, because the shell adds nonces to pages.
  await check("family-files", async () => {
    const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const read = async (path) => {
      const response = await fetch(path);
      const bytes = await response.arrayBuffer();
      return {
        status: response.status,
        type: response.headers.get("content-type"),
        bytes: bytes.byteLength,
        sha256: hex(await crypto.subtle.digest("SHA-256", bytes)),
      };
    };
    const facts = { files: {}, pages: {} };
    for (const path of ["/pathways/browse.txt", "/pathways/__shell.txt", "/library/__shell.txt", "/pathways/__next._tree.txt"]) {
      facts.files[path] = await read(path);
    }
    for (const [address, file, shell] of [["/pathways/browse", "/pathways/browse.html", "/pathways/__shell"]]) {
      facts.pages[address] = { asked: await read(address), byFileName: await read(file), shell: await read(shell) };
    }
    return facts;
  });
  await check("own-worker", () =>
    new Promise((resolve) => {
      try {
        const worker = new Worker("/__proof/probe-worker.js");
        worker.onmessage = (event) => resolve({ started: true, inside: event.data });
        worker.onerror = (event) => resolve({ started: false, error: String(event.message) });
      } catch (error) {
        resolve({ started: false, error: `${error.name}: ${error.message}` });
      }
    }),
  );
  await check("app-worker", () =>
    new Promise((resolve) => {
      try {
        const worker = new Worker("/cloze/sentence-worker.mjs", { type: "module" });
        worker.onerror = (event) => resolve({ started: false, error: String(event.message) });
        setTimeout(() => {
          worker.terminate();
          resolve({ started: true });
        }, 2000);
      } catch (error) {
        resolve({ started: false, error: `${error.name}: ${error.message}` });
      }
    }),
  );
  await check("blob-worker", () =>
    new Promise((resolve) => {
      try {
        const worker = new Worker(URL.createObjectURL(new Blob(["postMessage(1)"], { type: "text/javascript" })));
        worker.onmessage = () => resolve({ started: true });
        worker.onerror = () => resolve({ started: false, error: "error event" });
      } catch (error) {
        resolve({ started: false, error: `${error.name}` });
      }
    }),
  );
  await check("storage", async () => {
    const facts = {};
    const token = `run-${Date.now()}`;
    try {
      facts.localBefore = localStorage.getItem("polku-proof-token");
      localStorage.setItem("polku-proof-token", token);
      facts.localAfter = localStorage.getItem("polku-proof-token") === token;
    } catch (error) {
      facts.local = `error: ${error.name}`;
    }
    try {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open("polku-proof", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("kv");
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const get = () =>
        new Promise((resolve, reject) => {
          const request = db.transaction("kv").objectStore("kv").get("token");
          request.onsuccess = () => resolve(request.result ?? null);
          request.onerror = () => reject(request.error);
        });
      facts.indexedBefore = await get();
      await new Promise((resolve, reject) => {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(token, "token");
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      facts.indexedAfter = (await get()) === token;
      db.close();
    } catch (error) {
      facts.indexed = `error: ${error && error.name}`;
    }
    try {
      const cache = await caches.open("polku-proof");
      facts.cacheBefore = !!(await cache.match("/__proof/token"));
      await cache.put("/__proof/token", new Response(token));
      facts.cacheAfter = !!(await cache.match("/__proof/token"));
    } catch (error) {
      facts.cache = `error: ${error.name}: ${error.message}`;
    }
    try {
      document.cookie = "polku_proof=1; path=/; SameSite=Strict";
      facts.cookie = document.cookie.includes("polku_proof=1");
    } catch (error) {
      facts.cookie = `error: ${error.name}`;
    }
    try {
      facts.persisted = await navigator.storage.persisted();
      facts.persistGranted = await navigator.storage.persist();
      const estimate = await navigator.storage.estimate();
      facts.quotaMb = Math.round((estimate.quota || 0) / 1048576);
      facts.usageKb = Math.round((estimate.usage || 0) / 1024);
    } catch (error) {
      facts.storageManager = `error: ${error.name}`;
    }
    facts.token = token;
    return facts;
  });
  await check("service-worker", async () => {
    if (!navigator.serviceWorker) return { available: false };
    const facts = { available: true };
    try {
      facts.existing = (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope);
      const registration = await within(5000, navigator.serviceWorker.register("/__proof/probe-sw.js", { scope: "/__proof/" }), null);
      facts.registered = !!registration;
      if (registration) facts.removed = await registration.unregister();
    } catch (error) {
      facts.registered = false;
      facts.error = `${error.name}: ${error.message}`.slice(0, 200);
    }
    return facts;
  });

  // ---- acts that leave the page: last, so a failure cannot hide the rest ----
  await check("remote-form", async () => {
    const form = document.createElement("form");
    form.method = "post";
    form.action = `${REMOTE}/form`;
    document.body.appendChild(form);
    form.submit();
    await sleep(800);
    return { stillHere: location.pathname === "/__proof/probe.html" };
  });
  await check("remote-navigation", async () => {
    location.assign(`${REMOTE}/navigate`);
    await sleep(1200);
    return { stillHere: location.pathname === "/__proof/probe.html" };
  });

  proof.post("probe-done", { checks: count, violations: proof.violations.length, errors: proof.errors.length });
})();
