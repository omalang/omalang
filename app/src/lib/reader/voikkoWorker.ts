import type { AnalyzerResult, LemmaAnalyzer } from "./lemmaLinking";

export interface VoikkoMetrics {
  startupMs: number;
  analysisMs: number;
  tokenCount: number;
  wasmMemoryBytes: number;
  peakWorkerMemoryBytes: number;
}

type WorkerResultMessage = {
  type: "result";
  requestId: number;
  results: AnalyzerResult[];
  metrics: VoikkoMetrics;
};

type WorkerErrorMessage = {
  type: "error";
  requestId: number;
  message: string;
};

type WorkerResponse = WorkerResultMessage | WorkerErrorMessage;

export interface VoikkoWorkerLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export interface VoikkoWorkerClient {
  analyze: LemmaAnalyzer;
  dispose(): void;
}

const DEFAULT_IDLE_MS = 5 * 60_000;
/**
 * A request with no answer by then rejects, and the worker is replaced: a
 *  worker stalled while loading its assets never answers.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

function isWorkerResponse(value: unknown): value is WorkerResponse {
  if (!value || typeof value !== "object") return false;
  const message = value as Partial<WorkerResponse>;
  return (
    Number.isInteger(message.requestId) &&
    (message.type === "result" || message.type === "error")
  );
}

function defaultWorkerFactory(): VoikkoWorkerLike {
  return new Worker("/voikko/voikkoWorker.mjs", {
    type: "module",
    name: "polku-voikko",
  });
}

export function createVoikkoWorkerClient(
  createWorker: () => VoikkoWorkerLike = defaultWorkerFactory,
  idleMs = DEFAULT_IDLE_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
): VoikkoWorkerClient {
  let worker: VoikkoWorkerLike | null = null;
  let nextRequestId = 1;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<
    number,
    {
      resolve(results: AnalyzerResult[]): void;
      reject(error: Error): void;
      deadline: ReturnType<typeof setTimeout>;
    }
  >();

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  /** Stop the worker and reject every outstanding request with `error`. */
  const reset = (error: Error) => {
    clearIdleTimer();
    worker?.terminate();
    worker = null;
    for (const request of pending.values()) {
      clearTimeout(request.deadline);
      request.reject(error);
    }
    pending.clear();
  };

  const dispose = () => reset(new Error("Voikko worker was disposed"));

  const scheduleIdleDisposal = () => {
    clearIdleTimer();
    if (pending.size > 0 || !worker) return;
    idleTimer = setTimeout(dispose, idleMs);
  };

  const getWorker = (): VoikkoWorkerLike => {
    if (worker) return worker;
    worker = createWorker();
    worker.onmessage = (event) => {
      if (!isWorkerResponse(event.data)) return;
      const request = pending.get(event.data.requestId);
      if (!request) return;
      pending.delete(event.data.requestId);
      clearTimeout(request.deadline);
      if (event.data.type === "error") {
        request.reject(new Error(event.data.message));
      } else {
        if (process.env.NODE_ENV !== "production") {
          const metrics = event.data.metrics;
          console.debug(
            `[reader:voikko] startup=${metrics.startupMs.toFixed(1)}ms ` +
              `analysis=${metrics.analysisMs.toFixed(1)}ms ` +
              `tokens=${metrics.tokenCount} ` +
              `wasm=${(metrics.wasmMemoryBytes / 1048576).toFixed(1)}MiB ` +
              `peak=${(metrics.peakWorkerMemoryBytes / 1048576).toFixed(1)}MiB`
          );
        }
        request.resolve(event.data.results);
      }
      scheduleIdleDisposal();
    };
    const owner = worker;
    worker.onerror = (event) => {
      // A replaced worker's late error must not tear down its successor.
      if (worker !== owner) return;
      reset(new Error(event.message || "Voikko worker failed"));
    };
    return worker;
  };

  return {
    analyze(tokens) {
      clearIdleTimer();
      const requestId = nextRequestId++;
      const activeWorker = getWorker();
      return new Promise<AnalyzerResult[]>((resolve, reject) => {
        const deadline = setTimeout(
          () => reset(new Error("Voikko analysis timed out")),
          requestTimeoutMs
        );
        pending.set(requestId, { resolve, reject, deadline });
        activeWorker.postMessage({
          type: "analyze",
          requestId,
          tokens: [...tokens],
        });
      });
    },
    dispose,
  };
}

let sharedClient: VoikkoWorkerClient | undefined;

export const analyzeWithVoikko: LemmaAnalyzer = (tokens) => {
  sharedClient ??= createVoikkoWorkerClient();
  return sharedClient.analyze(tokens);
};

export function disposeVoikkoWorker(): void {
  sharedClient?.dispose();
  sharedClient = undefined;
}
