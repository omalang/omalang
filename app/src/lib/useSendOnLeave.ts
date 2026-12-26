import { useCallback, useEffect, useRef } from "react";
import { push } from "./sync";

/**
 * Sends what a practice page saved when the page is hidden, closed or left, and at an end the page names with `send`.
 * Every send waits for the writes given to `track`. A failed send stays silent: the records keep for the next one.
 */
export function useSendOnLeave() {
  const running = useRef(new Set<Promise<unknown>>());
  const send = useCallback(() => {
    void Promise.allSettled([...running.current]).then(() => push()).catch(() => undefined);
  }, []);
  const track = useCallback(<T>(write: Promise<T>): Promise<T> => {
    const done = () => { running.current.delete(write); };
    running.current.add(write);
    write.then(done, done);
    return write;
  }, []);
  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === "hidden") send(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", send);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", send);
      send();
    };
  }, [send]);
  return { track, send };
}
