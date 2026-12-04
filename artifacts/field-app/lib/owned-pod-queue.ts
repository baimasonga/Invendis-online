import { hasPendingPodMedia, type PodMediaManifest, type PodMediaRetention } from "./owned-pod-media.ts";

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
  mediaManifest?: PodMediaManifest;
}

export interface SyncResult {
  success: number;
  failed: number;
  failedItems: Array<{ id: string; farmerName: string }>;
}

export interface LegacyRecoveryReceipt {
  auditId: number;
  ownerUserId: number;
  ownerName: string;
  verifiedByUserId: number;
  verifiedAt: string;
  evidence: string;
  recordJson: string;
  index: number;
}

export interface LegacyRecoveryService {
  officers(token: string): Promise<Array<{ id: number; fullName: string }>>;
  verify(token: string, request: {
    index: number; recordJson: string; ownerUserId: number; evidence: string; confirmed: boolean;
  }): Promise<LegacyRecoveryReceipt>;
}

interface RecoveryCheckpoint {
  receipt: LegacyRecoveryReceipt;
  queueItemId: string;
  importedAt: string;
}

interface QueueStore {
  version: 2;
  items: QueuedPoD[];
  lastSync: Record<string, string>;
  recoveries?: RecoveryCheckpoint[];
  mediaCleanup?: Array<{ id: string; ownerUserId: number; manifest: PodMediaManifest }>;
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
  recovery?: LegacyRecoveryService,
  media?: PodMediaRetention,
) {
  let store: QueueStore = { version: 2, items: [], lastSync: {} };
  let loaded = false;
  let legacy: unknown[] = [];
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
    const legacyRaw = await storage.getItem(LEGACY_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      if (!Array.isArray(parsed)) throw new Error("Older delivery queue cannot be read. Saved work has been preserved.");
      legacy = parsed;
    }
    if (store.recoveries !== undefined && (!Array.isArray(store.recoveries)
      || store.recoveries.some(entry => !entry?.receipt
        || !Number.isSafeInteger(entry.receipt.index) || entry.receipt.index < 0
        || typeof entry.receipt.recordJson !== "string" || !entry.queueItemId
        || !Number.isSafeInteger(entry.receipt.ownerUserId) || entry.receipt.ownerUserId <= 0
        || !Number.isSafeInteger(entry.receipt.auditId) || entry.receipt.auditId <= 0))) {
      throw new Error("Recovery history is invalid. Saved work has been preserved.");
    }
    if (store.mediaCleanup !== undefined && (!Array.isArray(store.mediaCleanup)
      || store.mediaCleanup.some(entry => !entry || typeof entry.id !== "string"
        || !Number.isSafeInteger(entry.ownerUserId) || entry.ownerUserId <= 0 || !entry.manifest))) {
      throw new Error("Saved photo cleanup history is invalid. Photos were preserved.");
    }
    loaded = true;
    await cleanupMedia();
    changed();
  }

  async function cleanupMedia() {
    if (!media) return;
    for (const entry of [...(store.mediaCleanup ?? [])]) {
      // A malformed tombstone must never authorize deletion of a live item's files.
      if (store.items.some(item => item.id === entry.id)) continue;
      try {
        await media.remove(entry.ownerUserId, entry.id, entry.manifest);
        await save({ ...store, mediaCleanup: store.mediaCleanup?.filter(value => value !== entry) });
      } catch {
        // Retry idempotently on restart/next operation. Delivery outcome is already durable.
      }
    }
  }

  function retire(items: QueuedPoD[]) {
    return {
      ...store,
      items: store.items.filter(item => !items.includes(item)),
      mediaCleanup: [...(store.mediaCleanup ?? []), ...items.flatMap(item => item.mediaManifest
        ? [{ id: item.id, ownerUserId: item.mediaOwnerUserId, manifest: item.mediaManifest }] : [])],
    };
  }

  async function retain(item: QueuedPoD): Promise<QueuedPoD> {
    if (!media) {
      if (hasPendingPodMedia(item.payload)) throw new Error("Durable photo storage is unavailable. Delivery was not saved offline.");
      return item;
    }
    const retained = await media.retain(item.mediaOwnerUserId, item.id, item.payload);
    return { ...item, payload: retained.payload, mediaManifest: retained.manifest };
  }

  async function save(next: QueueStore) {
    // Publish only after durable storage succeeds. A failed write must stop sync.
    try {
      await storage.setItem(KEY, JSON.stringify(next));
    } catch (error) {
      // Some storage failures arrive after the write committed. Reload before
      // retrying so that an ambiguous result cannot duplicate a recovered item.
      loaded = false;
      throw error;
    }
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
        for (let item of items) {
          assertSession(session);
          let updated: QueuedPoD | null = null;
          let checkpointing = false;
          try {
            // Upgrade older owned records before upload, without ever touching their sources.
            if (!item.mediaManifest && hasPendingPodMedia(item.payload)) {
              const retained = await retain(item);
              assertSession(session);
              checkpointing = true;
              await save({ ...store, items: store.items.map(value => value.id === item.id ? retained : value) });
              checkpointing = false;
              item = retained;
            }
            if (item.mediaManifest) {
              if (!media) throw new Error("Durable photo storage is unavailable.");
              await media.validate(item.mediaOwnerUserId, item.id, item.payload, item.mediaManifest);
            }
            assertSession(session);
            await submit(session.token, item.payload, () => assertSession(session));
          } catch (error) {
            if (checkpointing) throw error;
            // A session interruption is not a delivery failure and must not consume retries.
            assertSession(session);
            const retryCount = (item.retryCount ?? 0) + 1;
            updated = { ...item, retryCount, status: retryCount >= 3 ? "failed" : "pending",
              error: error instanceof Error ? error.message : "Unknown error" };
          }
          // A completed request still belongs to its original owner, even if they
          // signed out while the server was responding. Checkpoint it before stopping.
          await save(updated
            ? { ...store, items: store.items.map(existing => existing.id === item.id ? updated! : existing) }
            : retire([item]));
          await cleanupMedia();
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
        legacyCount: legacy.filter((_, index) => !(store.recoveries ?? []).some(
          entry => entry.receipt.index === index && entry.receipt.recordJson === JSON.stringify(legacy[index]),
        )).length,
      };
    },
    async reviewLegacy(session: QueueSession | null) {
      assertSession(session);
      if (!recovery) throw new Error("Verified recovery is not configured.");
      // Server authorization is required before exposing another officer's evidence.
      const officers = await recovery.officers(session.token);
      assertSession(session);
      return lock(async () => {
        await load();
        assertSession(session);
        return {
          officers,
          records: legacy.map((record, index) => ({
            index, recordJson: JSON.stringify(record),
            receipt: (store.recoveries ?? []).find(entry => entry.receipt.index === index)?.receipt ?? null,
          })),
        };
      });
    },
    async recoverLegacy(session: QueueSession | null, index: number, recordJson: string,
      ownerUserId: number, evidence: string, confirmed: boolean) {
      assertSession(session);
      if (!recovery) throw new Error("Verified recovery is not configured.");
      return lock(async () => {
        await load();
        assertSession(session);
        if (!Number.isSafeInteger(index) || index < 0 || index >= legacy.length
          || JSON.stringify(legacy[index]) !== recordJson) {
          throw new Error("The original record changed. Reload recovery before continuing.");
        }
        // Retain these tombstones even after sync/deletion, preventing re-import.
        const existing = (store.recoveries ?? []).find(entry => entry.receipt.index === index);
        if (existing) {
          if (existing.receipt.recordJson !== recordJson) throw new Error("Original record conflicts with recovery history.");
          await recovery.officers(session.token);
          assertSession(session);
          return existing.receipt;
        }
        if (!confirmed || !Number.isSafeInteger(ownerUserId) || ownerUserId <= 0 || evidence.trim().length < 20) {
          throw new Error("Select the verified capturing officer, record the evidence, and confirm ownership.");
        }
        const record = legacy[index] as Record<string, unknown> | null;
        if (!record || typeof record !== "object" || Array.isArray(record)
          || !record.payload || typeof record.payload !== "object" || Array.isArray(record.payload)
          || !["pending", "failed"].includes(String(record.status))
          || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt))) {
          throw new Error("This older record is malformed or already synced. It is preserved for support review.");
        }
        const receipt = await recovery.verify(session.token, {
          index, recordJson, ownerUserId, evidence: evidence.trim(), confirmed,
        });
        assertSession(session);
        if (!receipt || receipt.index !== index || receipt.recordJson !== recordJson
          || receipt.ownerUserId !== ownerUserId || !Number.isSafeInteger(receipt.auditId) || receipt.auditId <= 0
          || receipt.verifiedByUserId !== session.userId || !Number.isFinite(Date.parse(receipt.verifiedAt))
          || receipt.evidence !== evidence.trim()) {
          throw new Error("Recovery approval did not match this record. No delivery was imported.");
        }
        const id = `legacy-recovery:${receipt.auditId}`;
        const item: QueuedPoD = {
          id, ownerUserId, mediaOwnerUserId: ownerUserId,
          payload: JSON.parse(JSON.stringify(record.payload)), createdAt: record.createdAt,
          status: "pending", retryCount: 0,
        };
        // One atomic value contains the delivery AND receipt. Originals are never
        // rewritten or deleted, including on storage failure or process termination.
        await save({ ...store, items: [...store.items, item], recoveries: [
          ...(store.recoveries ?? []), { receipt, queueItemId: id, importedAt: new Date().toISOString() },
        ] });
        assertSession(session);
        return receipt;
      });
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
        const retained = await retain(item);
        assertSession(session);
        // One atomic value commits both the queue entry and its complete media manifest.
        // On an ambiguous write, keep copies; deleting them could destroy a committed item.
        await save({ ...store, items: [...store.items, retained] });
      });
    },
    syncAll: (session: QueueSession | null, token: string) => runSync(session, token),
    retryItem: (session: QueueSession | null, id: string, token: string) => runSync(session, token, id),
    async remove(session: QueueSession | null, id?: string) {
      assertSession(session);
      await lock(async () => {
        await load();
        assertSession(session);
        const removed = store.items.filter(item =>
          owns(item, session) && (id === undefined ? item.status === "failed" : item.id === id));
        await save(retire(removed));
        await cleanupMedia();
      });
    },
  };
}
