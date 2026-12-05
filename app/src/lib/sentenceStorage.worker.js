/// <reference lib="webworker" />
/**
 * Sentence-selection worker.
 *
 * Plain JavaScript by design: the previous TypeScript entry was emitted as a
 * raw `.ts` static asset by the production bundler, so the browser constructed
 * a Worker over TypeScript source and every selection rejected. The bundle
 * step resolves the engine imports from here.
 */
import { SentenceStorageEngine } from "./sentenceStorageEngine";
import { createAccountingBatch } from "./sentenceAccountingBatch";

const scope = self;
const paused = new Map();
let runLanguage;
const batch = createAccountingBatch({
  post: (message) => scope.postMessage(message),
  setTimer: (cb, ms) => setTimeout(cb, ms),
  clearTimer: (handle) => clearTimeout(handle),
});
const engine = new SentenceStorageEngine(fetch.bind(globalThis), undefined, {
  onObjectStored: (sha, bytes, reused, context) => batch.object(sha, bytes, reused, context),
  onMirrorRoot: (language, root) => batch.beginRun(language, root),
  onMirrorComplete: (language, root) => batch.completeRun(language, root),
});
let defer = true;
let selections = Promise.resolve();
let mirrors = Promise.resolve();

function allowed() {
  const connection = navigator.connection;
  return (
    !defer &&
    navigator.onLine &&
    !connection?.saveData &&
    connection?.type !== "cellular" &&
    !["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "")
  );
}

scope.onmessage = async (event) => {
  const { id, type, request, language } = event.data;
  try {
    if (type === "select" && request) {
      const task = selections.then(() => engine.select(request));
      selections = task.then(
        () => undefined,
        () => undefined
      );
      scope.postMessage({ id, result: await task });
    } else if (type === "mirror" && language) {
      defer = Boolean(event.data.defer);
      const task = mirrors.then(async () => {
        runLanguage = language;
        try {
          await engine.mirror(language, () => allowed() && !paused.has(language));
        } finally {
          batch.endRun();
          runLanguage = undefined;
        }
      });
      mirrors = task.then(
        () => undefined,
        () => undefined
      );
      await task;
      scope.postMessage({ id, result: true });
    } else if (type === "polku-sentence-control") {
      const action = event.data.action;
      if (action === "pause" && event.data.language && event.data.reason) {
        paused.set(event.data.language, event.data.reason);
        if (runLanguage === event.data.language) engine.pauseMirror();
        scope.postMessage({ id, result: true });
      } else if (action === "quiesce") {
        await mirrors;
        scope.postMessage({ id, result: true });
      } else if (action === "resume" && event.data.language) {
        paused.delete(event.data.language);
        scope.postMessage({ id, result: true });
      } else {
        scope.postMessage({ id, error: `Unknown sentence worker control: ${action}` });
      }
    } else if (type === "polku-sentence-roots" && language) {
      scope.postMessage({ id, result: await engine.mirrorRoots(language) });
    } else if (type === "polku-sentence-prune" && language) {
      const keepRoots = event.data.keepRoots;
      if (!Array.isArray(keepRoots) || !keepRoots.every(root => typeof root === "string")) {
        scope.postMessage({ id, error: "Invalid sentence prune keepRoots" });
      } else {
        const task = mirrors.then(() =>
          engine.pruneSentenceData(language, {
            keepRoots,
            dropActive: event.data.dropActive === true,
          })
        );
        mirrors = task.then(
          () => undefined,
          () => undefined
        );
        scope.postMessage({ id, result: await task });
      }
    } else if (type === "polku-sentence-warm" && language) {
      const cardIds = event.data.cardIds;
      if (!Array.isArray(cardIds) || !cardIds.every(card => typeof card === "string")) {
        scope.postMessage({ id, error: "Invalid sentence warm cardIds" });
      } else {
        const task = mirrors.then(() => engine.warmCards(language, cardIds));
        mirrors = task.then(
          () => undefined,
          () => undefined
        );
        scope.postMessage({ id, result: await task });
      }
    } else if (type === "prepare" && language) {
      engine.prepare(language);
      scope.postMessage({ id, result: true });
    } else if (type === "defer") {
      defer = true;
      engine.pauseMirror();
      scope.postMessage({ id, result: true });
    } else {
      // Every message gets an answer, so a page never waits on one this
      // worker does not know (an older bundle, a newer page).
      scope.postMessage({ id, error: `Unknown sentence worker message: ${type}` });
    }
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
