/**
 * Dedupe for standalone error overlays.
 *
 * Several sections failing with the same error (e.g. every analytics
 * section answering 403) each mounted a full-screen ErrorState, stacking
 * identical overlays whose ✕ appeared not to close anything — closing
 * one revealed the next copy. The registry lets only the first copy of a
 * given error signature show; dismissing it keeps duplicates hidden, and
 * a fresh occurrence shows again once every copy has unmounted.
 */
export type ErrorOverlayRegistry = {
  /** Register a mounted copy; true when this copy may render. */
  claim: (signature: string, id: string) => boolean;
  /** The visible copy was closed by the user; duplicates stay hidden. */
  dismiss: (signature: string, id: string) => void;
  /** A copy unmounted. */
  release: (signature: string, id: string) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createErrorOverlayRegistry(): ErrorOverlayRegistry {
  const mounted = new Map<string, Set<string>>();
  const owners = new Map<string, string>();
  const dismissed = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    claim(signature, id) {
      let copies = mounted.get(signature);
      if (!copies) {
        copies = new Set();
        mounted.set(signature, copies);
      }
      copies.add(id);
      if (dismissed.has(signature)) return false;
      const owner = owners.get(signature);
      if (!owner) {
        owners.set(signature, id);
        return true;
      }
      return owner === id;
    },
    dismiss(signature, id) {
      if (owners.get(signature) !== id) return;
      dismissed.add(signature);
      notify();
    },
    release(signature, id) {
      const copies = mounted.get(signature);
      copies?.delete(id);
      if (owners.get(signature) === id) owners.delete(signature);
      if (!copies || copies.size === 0) {
        mounted.delete(signature);
        dismissed.delete(signature);
      }
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Shared registry for every standalone ErrorState overlay. */
export const errorOverlayRegistry = createErrorOverlayRegistry();
