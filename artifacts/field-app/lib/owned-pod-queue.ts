/** Device storage keeps all owners' work; only the active session can access its own. */
export interface QueueSession {
  userId: number;
  token: string;
}

export interface QueuedPoD {
  id: string;
  ownerUserId: number;
  mediaOwnerUserId: number;
  payload: Record<string, unknown>;
  createdAt: string;
  status: "pending" | "failed" | "synced";
  error?: string;
  retryCount?: number;
}

export interface SyncResult {
  success: number;
  failed: number;
  failedItems: Array<{ id: string; farmerName: string }>;
}

interface QueueStore {
  version: 2;
  items: QueuedPoD[];
  lastSync: Record<string, string>;
}

interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
}

export class QueueSessionChangedError extends Error {
  constructor() {
    super("Account changed. Unsynced deliveries are saved for their capturing officer.");
  }
}

const KEY = "@pod_queue:v2";
const LEGACY_KEY = "@pod_queue";

export function createOwnedPodQueue(
  storage: Storage,
  currentSession: () => QueueSession | null,
  submit: (token: string, payload: Record<string, unknown>, assertSession: () => void) => Promise<void>,
  changed: () => void = () => {},
) {
  let store: QueueStore = { version: 2, items: [], lastSync: {} };
  let loaded = false;
  let legacyCount = 0;
  let chain: Promise<unknown> = Promise.resolve();
  let syncingSession: QueueSession | null = null;

  function assertSession(session: QueueSession | null): asserts session is QueueSession {
    // Object identity deliberately invalidates an old login, even for the same user.
    if (!session || currentSession() !== session
      || !Number.isSafeInteger(session.userId) || session.userId <= 0) {
      throw new QueueSessionChangedError();
    }
  }

  function lock<T>(operation: () => Promise<T>): Promise<T> {
    const next = chain.then(operation, operation);
    chain = next.catch(() => undefined);
    return next;
  }

  async function load() {
    if (loaded) return;
    const raw = await storage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.version !== 2 || !Array.isArray(parsed.items)
        || !parsed.lastSync || typeof parsed.lastSync !== "object"
        || parsed.items.some((item: QueuedPoD) => !item
          || !Number.isSafeInteger(item.ownerUserId) || item.ownerUserId <= 0
          || item.mediaOwnerUserId !== item.ownerUserId || !item.payload || typeof item.payload !== "object")) {
        throw new Error("Saved delivery queue is invalid. It has been preserved; contact support before syncing.");
      }
      store = parsed;
    }
    // Never infer legacy ownership from the next login, dispatch assignment, or a token.
    // The original key (including payloads and media URIs) is retained unchanged.
    const legacy = await storage.getItem(LEGACY_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (!Array.isArray(parsed)) throw new Error("Older delivery queue cannot be read. Saved work has been preserved.");
      legacyCount = parsed.length;
    }
    loaded = true;
    changed();
  }

  async function save(next: QueueStore) {
    // Publish only after durable storage succeeds. A failed write must stop sync.
    await storage.setItem(KEY, JSON.stringify(next));
    store = next;
    changed();
  }

  const owns = (item: QueuedPoD, session: QueueSession) =>
    item.ownerUserId === session.userId && item.mediaOwnerUserId === session.userId;

  async function runSync(session: QueueSession | null, token: string, id?: string): Promise<SyncResult> {
    assertSession(session);
    if (token !== session.token) throw new QueueSessionChangedError();
    return lock(async () => {
      await load();
      assertSession(session);
      syncingSession = session;
      changed();
      const result: SyncResult = { success: 0, failed: 0, failedItems: [] };
      try {
        const items = store.items.filter(item => owns(item, session) && item.status !== "synced"
          && (id === undefined || item.id === id));
        for (const item of items) {
          assertSession(session);
          let updated: QueuedPoD | null = null;
          try {
            await submit(session.token, item.payload, () => assertSession(session));
          } catch (error) {
            // A session interruption is not a delivery failure and must not consume retries.
            assertSession(session);
            const retryCount = (item.retryCount ?? 0) + 1;
            updated = { ...item, retryCount, status: retryCount >= 3 ? "failed" : "pending",
              error: error instanceof Error ? error.message : "Unknown error" };
          }
          // A completed request still belongs to its original owner, even if they
          // signed out while the server was responding. Checkpoint it before stopping.
          await save({ ...store, items: updated
            ? store.items.map(existing => existing.id === item.id ? updated! : existing)
            : store.items.filter(existing => existing.id !== item.id) });
          if (updated) {
            result.failed++;
            result.failedItems.push({ id: item.id,
              farmerName: String(item.payload.farmerName ?? `Farmer #${item.payload.farmerId ?? "—"}`) });
          } else result.success++;
          assertSession(session);
        }
        const now = new Date().toISOString();
        await save({ ...store, lastSync: { ...store.lastSync, [session.userId]: now } });
        return result;
      } finally {
        syncingSession = null;
        changed();
      }
    });
  }

  return {
    initialize: () => lock(load),
    snapshot(session: QueueSession | null) {
      return {
        queue: session ? store.items.filter(item => owns(item, session)) : [],
        lastSync: session ? store.lastSync[session.userId] ?? null : null,
        isSyncing: session !== null && syncingSession === session,
        legacyCount,
      };
    },
    async enqueue(session: QueueSession | null, payload: Record<string, unknown>) {
      assertSession(session);
      // Copy immediately so later caller mutations cannot change payload/media ownership.
      const copy = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
      await lock(async () => {
        await load();
        assertSession(session);
        const item: QueuedPoD = {
          id: Date.now().toString() + Math.random().toString(36).slice(2, 10),
          ownerUserId: session.userId, mediaOwnerUserId: session.userId,
          payload: copy, createdAt: new Date().toISOString(), status: "pending", retryCount: 0,
        };
        await save({ ...store, items: [...store.items, item] });
      });
    },
    syncAll: (session: QueueSession | null, token: string) => runSync(session, token),
    retryItem: (session: QueueSession | null, id: string, token: string) => runSync(session, token, id),
    async remove(session: QueueSession | null, id?: string) {
      assertSession(session);
      await lock(async () => {
        await load();
        assertSession(session);
        await save({ ...store, items: store.items.filter(item =>
          !owns(item, session) || (id === undefined ? item.status !== "failed" : item.id !== id)) });
      });
    },
  };
}
