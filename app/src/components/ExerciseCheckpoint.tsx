"use client";

import {
  createContext, useCallback, useContext, useLayoutEffect, useRef, useState,
  type ReactNode,
} from "react";
import {
  restoreExerciseSnapshot, type ExerciseKind, type ExerciseSnapshot,
  type ExerciseSnapshotContext, type SnapshotFor,
} from "@/lib/exerciseCheckpoint";

export interface ExerciseCheckpointPort {
  /** A provider and its exercise must remount for each queue appearance. */
  appearanceId: string;
  initial?: unknown;
  /** Synchronously capture the whole state. The session owner persists it. */
  onChange: (state: ExerciseSnapshot) => void;
}
const ExerciseCheckpointContext = createContext<ExerciseCheckpointPort | null>(null);

/** Exercise renderers may use the saved immutable choice order while building
 * their validation context. The value remains opaque until their normal
 * restore validator accepts it. */
export function useExerciseCheckpointInitial(): unknown {
  return useContext(ExerciseCheckpointContext)?.initial;
}

export function ExerciseCheckpointProvider({
  port, children,
}: {port: ExerciseCheckpointPort; children: ReactNode}) {
  return <ExerciseCheckpointContext.Provider value={port}>{children}</ExerciseCheckpointContext.Provider>;
}

/** Keeps related fields together so Exit cannot capture half of an answer.
 * No provider means ordinary local component state; no storage or event writes
 * occur here. Invalid restoration propagates to the session recovery boundary. */
export function useExerciseCheckpoint<K extends ExerciseKind>(
  context: ExerciseSnapshotContext & {kind: K},
  create: () => SnapshotFor<K>,
) {
  const port = useContext(ExerciseCheckpointContext);
  const binding = useRef(port);
  const currentContext = useRef(context);
  if (binding.current?.appearanceId !== port?.appearanceId ||
      currentContext.current.kind !== context.kind ||
      currentContext.current.nid !== context.nid ||
      ("forward" in currentContext.current && "forward" in context &&
        currentContext.current.forward !== context.forward)) {
    throw new Error("An exercise checkpoint must remount for each appearance.");
  }
  const [restored] = useState(() => port?.initial !== undefined);
  const [state, setState] = useState<SnapshotFor<K>>(() =>
    port?.initial === undefined ? create() : restoreExerciseSnapshot<K>(port.initial, context));
  const latest = useRef(state);
  const mounted = useRef(true);
  const update = useCallback((transition: (previous: SnapshotFor<K>) => SnapshotFor<K>) => {
    if (!mounted.current) return;
    const next = transition(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setState(next);
    binding.current?.onChange(structuredClone(next));
  }, []);
  useLayoutEffect(() => {
    mounted.current = true;
    binding.current?.onChange(structuredClone(latest.current));
    return () => { mounted.current = false; };
  }, []);
  return {state, update, restored};
}
