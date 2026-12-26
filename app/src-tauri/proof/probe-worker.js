// Proof build only. A worker takes its policy from its own script's answer,
// so the probe checks the forbidden acts from inside a worker too.
const REMOTE = "https://polku-proof.invalid";
(async () => {
  const facts = {};
  try {
    const own = await fetch("/__proof/probe.css");
    facts.ownFetch = own.status;
  } catch (error) {
    facts.ownFetch = `error: ${error.message}`;
  }
  try {
    await fetch(`${REMOTE}/worker-fetch`);
    facts.remoteFetch = "allowed";
  } catch (error) {
    facts.remoteFetch = `blocked: ${error.message}`;
  }
  try {
    importScripts(`${REMOTE}/worker-import.js`);
    facts.remoteImport = "allowed";
  } catch (error) {
    facts.remoteImport = `blocked: ${error.name}`;
  }
  try {
    facts.eval = `allowed: ${eval("1 + 1")}`;
  } catch (error) {
    facts.eval = `blocked: ${error.name}`;
  }
  facts.origin = self.location.origin;
  facts.secureContext = self.isSecureContext;
  postMessage(facts);
})();
