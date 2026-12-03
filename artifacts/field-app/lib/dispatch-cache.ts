import type { Dispatch } from "./api";

export class NetworkUnavailableError extends Error {}
export const DISPATCH_CACHE_PREFIX = "@dispatch_manifest:v1:";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** Session-scoped persistent cache. Only transport failures permit offline use:
 * a server denial, revocation, or deleted manifest must never return stale data.
 */
export function createDispatchLoader(storage: Storage, fetchDispatch: (id: number) => Promise<Dispatch>) {
  return async (scope: string, id: number): Promise<Dispatch> => {
    const key = `${DISPATCH_CACHE_PREFIX}${scope}:${id}`;
    let dispatch: Dispatch;
    try {
      dispatch = await fetchDispatch(id);
    } catch (error) {
      if (!(error instanceof NetworkUnavailableError)) {
        await storage.removeItem(key);
        throw error;
      }
      const raw = await storage.getItem(key);
      if (raw) {
        try {
          const cached = JSON.parse(raw);
          if (cached.dispatch?.id === id && Array.isArray(cached.dispatch.items)
            && Number.isFinite(cached.savedAt) && cached.savedAt <= Date.now()
            && Date.now() - cached.savedAt < MAX_AGE_MS) return cached.dispatch;
        } catch { /* Report the original network error for a corrupt cache. */ }
      }
      throw error;
    }
    // Persist the full manifest, not only verification hashes. Await persistence
    // so a successful offline-pack download guarantees that quantities exist.
    await storage.setItem(key, JSON.stringify({ savedAt: Date.now(), dispatch }));
    return dispatch;
  };
}
