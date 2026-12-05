/** The five drawings of a set. */
export const SCENE_FORMS = ["scene", "motif-1", "motif-2", "motif-3", "end"] as const;
export type SceneForm = (typeof SCENE_FORMS)[number];
export type SceneSet = Readonly<Record<SceneForm, string>>;

type Loader = () => Promise<{ default: SceneSet }>;

const LOADERS: Readonly<Record<string, Loader>> = {};

export const SCENE_SET_IDS = Object.keys(LOADERS);

const loaded = new Map<string, SceneSet>();
const pending = new Map<string, Promise<SceneSet | null>>();
const listeners = new Set<() => void>();

/** A set that has loaded, or null. Never starts a load. */
export function loadedSceneSet(id: string | null): SceneSet | null {
  return id ? loaded.get(id) ?? null : null;
}

/** Load a set once. An unknown id or a failed load gives null: no drawing, no frame. */
export function loadSceneSet(id: string): Promise<SceneSet | null> {
  const known = loaded.get(id);
  if (known) return Promise.resolve(known);
  const running = pending.get(id);
  if (running) return running;
  const loader = Object.prototype.hasOwnProperty.call(LOADERS, id) ? LOADERS[id] : null;
  if (!loader) return Promise.resolve(null);
  const next = loader().then(
    (module) => {
      loaded.set(id, module.default);
      pending.delete(id);
      for (const notify of listeners) notify();
      return module.default;
    },
    () => {
      pending.delete(id);
      return null;
    }
  );
  pending.set(id, next);
  return next;
}

/** useSyncExternalStore's subscribe: runs when a set finishes loading. */
export function subscribeSceneSets(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}
