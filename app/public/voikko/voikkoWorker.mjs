const MAX_BATCH_TOKENS = 10_000;
const MAX_TOKEN_LENGTH = 512;
const ASSET_ROOT = "/voikko/";

let startupPromise;
let peakWorkerMemoryBytes = 0;

function isAnalyzeRequest(value) {
  if (!value || typeof value !== "object") return false;
  return (
    value.type === "analyze" &&
    Number.isInteger(value.requestId) &&
    Array.isArray(value.tokens) &&
    value.tokens.length <= MAX_BATCH_TOKENS &&
    value.tokens.every(
      (token) =>
        typeof token === "string" &&
        token.length <= MAX_TOKEN_LENGTH &&
        !token.includes("\0")
    )
  );
}

function assetUrl(fileName) {
  return new URL(`${ASSET_ROOT}${fileName}`, self.location.origin).href;
}

async function initializeVoikko() {
  if (startupPromise) return startupPromise;
  startupPromise = (async () => {
    const started = performance.now();
    const { default: createLibvoikko } = await import(
      assetUrl("libvoikko.mjs")
    );
    const module = await createLibvoikko({ locateFile: assetUrl });
    const voikko = module.init("fi", "/");
    return { module, voikko, startupMs: performance.now() - started };
  })();
  return startupPromise;
}

function currentWorkerMemoryBytes(wasmMemoryBytes) {
  const jsHeapBytes = performance.memory?.usedJSHeapSize ?? 0;
  peakWorkerMemoryBytes = Math.max(
    peakWorkerMemoryBytes,
    wasmMemoryBytes + jsHeapBytes
  );
  return peakWorkerMemoryBytes;
}

self.onmessage = (event) => {
  const requestId =
    event.data && typeof event.data === "object"
      ? Number(event.data.requestId) || 0
      : 0;
  if (!isAnalyzeRequest(event.data)) {
    self.postMessage({
      type: "error",
      requestId,
      message: "Invalid Voikko analysis batch",
    });
    return;
  }
  const request = event.data;

  void (async () => {
    try {
      const { module, voikko, startupMs } = await initializeVoikko();
      const started = performance.now();
      const results = request.tokens.map((token) => {
        const lemmas = [
          ...new Set(
            voikko
              .analyze(token)
              .map((analysis) => analysis.BASEFORM)
              .filter((lemma) => typeof lemma === "string")
          ),
        ];
        return { token, lemmas };
      });
      const wasmMemoryBytes = module.HEAPU8.buffer.byteLength;
      self.postMessage({
        type: "result",
        requestId: request.requestId,
        results,
        metrics: {
          startupMs,
          analysisMs: performance.now() - started,
          tokenCount: request.tokens.length,
          wasmMemoryBytes,
          peakWorkerMemoryBytes: currentWorkerMemoryBytes(wasmMemoryBytes),
        },
      });
    } catch (error) {
      self.postMessage({
        type: "error",
        requestId: request.requestId,
        message: error instanceof Error ? error.message : "Voikko analysis failed",
      });
    }
  })();
};
