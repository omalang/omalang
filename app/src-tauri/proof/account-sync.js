// Proof build only. Compiled only into the proof binary. The local fixture runs through the
// packaged pages with the production connect-src enforced.
((credentials) => {
  const origin = "http://127.0.0.1:55421";
  const unrelated = "http://127.0.0.1:55436";
  const post = (phase, ok) => window.__polkuProof?.post("account-sync", { phase, ok });
  const originalFetch = window.fetch.bind(window);
  let uploaded = false;

  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    const response = await originalFetch(input, init);
    if (url.origin === origin && url.pathname === "/auth/v1/token" && response.ok) {
      post("loopback-sign-in", true);
    }
    if (url.origin === origin && url.pathname === "/rest/v1/rpc/ingest_events_v1" && response.ok) {
      uploaded = true;
    }
    return response;
  };

  async function waitFor(read) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const result = read();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Proof condition timed out");
  }

  window.addEventListener("load", async () => {
    if (location.pathname === "/login") {
      try {
        const email = await waitFor(() => document.querySelector("input[type=email]"));
        const password = await waitFor(() => document.querySelector("input[type=password]"));
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        for (const [input, value] of [[email, credentials.email], [password, credentials.password]]) {
          set.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        email.form.requestSubmit();
        await waitFor(() => location.pathname !== "/login");
        location.href = "/settings";
      } catch {
        post("loopback-sign-in", false);
      }
    } else if (location.pathname === "/settings") {
      try {
        await waitFor(() => document.body.innerText.includes(credentials.email));
        const learn = await waitFor(() => document.querySelector('button[aria-label="Learn 15 new words"]'));
        learn.click();
        await waitFor(() => uploaded && learn.getAttribute("aria-pressed") === "true");
        post("queued-push", true);
      } catch {
        post("queued-push", false);
      }

      let refused = false;
      const record = (event) => {
        if (event.effectiveDirective === "connect-src" && event.disposition === "enforce" &&
            event.blockedURI.startsWith(unrelated)) refused = true;
      };
      document.addEventListener("securitypolicyviolation", record);
      try {
        await originalFetch(unrelated + "/probe", { redirect: "error" });
        post("unrelated-origin-blocked", false);
      } catch {
        await waitFor(() => refused).catch(() => undefined);
        post("unrelated-origin-blocked", refused);
      } finally {
        document.removeEventListener("securitypolicyviolation", record);
      }
    }
  });
})
