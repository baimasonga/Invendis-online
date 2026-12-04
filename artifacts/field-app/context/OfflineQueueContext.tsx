import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useContext, useEffect, useReducer, useState } from "react";
import { apiFetch, prepareQueuedPodMedia } from "@/lib/api";
import { createOwnedPodQueue, type QueuedPoD, type SyncResult, type LegacyRecoveryReceipt, type LegacyReactivationReceipt } from "@/lib/owned-pod-queue";
import { useAuth } from "./AuthContext";
import { nativePodMedia } from "@/lib/native-pod-media";

export type { QueuedPoD, SyncResult } from "@/lib/owned-pod-queue";

interface OfflineQueueContextType {
  queue: QueuedPoD[];
  enqueue: (payload: Record<string, unknown>) => Promise<void>;
  syncAll: (token: string) => Promise<SyncResult>;
  retryItem: (id: string, token: string) => Promise<void>;
  removeItem: (id: string) => Promise<void>;
  clearFailed: () => Promise<void>;
  isSyncing: boolean;
  lastSync: string | null;
  queueError: string | null;
  legacyCount: number;
  reviewLegacy: () => Promise<{
    officers: Array<{ id: number; fullName: string; isActive?: boolean }>;
    records: Array<{ index: number; recordJson: string; receipt: LegacyRecoveryReceipt | null }>;
  }>;
  recoverLegacy: (index: number, recordJson: string, ownerUserId: number, evidence: string, confirmed: boolean) => Promise<LegacyRecoveryReceipt>;
  reactivateLegacyOwner: (index: number, recordJson: string, ownerUserId: number, evidence: string, confirmed: boolean,
    reason: string, reactivationConfirmed: boolean) => Promise<LegacyReactivationReceipt>;
}

const OfflineQueueContext = createContext<OfflineQueueContextType | null>(null);

async function submitPod(token: string, payload: Record<string, unknown>, assertSession: () => void) {
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  if (!domain) throw new Error("EXPO_PUBLIC_DOMAIN is not configured");
  assertSession();
  const dispatchId = Number(payload.dispatchId);
  const arrivalPayload = payload.arrivalEvidencePayload;
  if (Number.isInteger(dispatchId) && dispatchId > 0 && arrivalPayload && typeof arrivalPayload === "object") {
    const arrivalRes = await fetch(`https://${domain}/api/dispatch/${dispatchId}/arrival-evidence`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(arrivalPayload),
    });
    assertSession();
    if (!arrivalRes.ok) {
      const err = await arrivalRes.json().catch(() => ({}));
      throw new Error((err as { error?: string }).error ?? `Arrival evidence error ${arrivalRes.status}`);
    }
  }
  const { arrivalEvidencePayload: _arrivalEvidencePayload, ...podPayload } = payload;
  const serverPayload = await prepareQueuedPodMedia(token, podPayload, assertSession);
  assertSession();
  const res = await fetch(`https://${domain}/api/pod/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(serverPayload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error ?? `Server error ${res.status}`);
  }
  return await res.json() as { id: number };
}

export function OfflineQueueProvider({ children }: { children: React.ReactNode }) {
  const { session, getSession } = useAuth();
  const [, refresh] = useReducer(n => n + 1, 0);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [store] = useState(() => createOwnedPodQueue(AsyncStorage, getSession, submitPod, refresh, {
    officers: token => apiFetch("/pod/legacy-recovery/officers?includeInactive=true", token),
    reactivate: (token, request) => apiFetch("/pod/legacy-recovery/reactivate", token, {
      method: "POST", body: JSON.stringify(request),
    }),
    verify: (token, request) => apiFetch("/pod/legacy-recovery", token, {
      method: "POST", body: JSON.stringify(request),
    }),
    acknowledge: (token, request) => apiFetch("/pod/legacy-recovery/acknowledge", token, {
      method: "POST", body: JSON.stringify(request),
    }),
  }, nativePodMedia));

  useEffect(() => {
    store.initialize().catch(error => setQueueError(error instanceof Error ? error.message : "Could not load saved deliveries."));
  }, [store]);

  useEffect(() => {
    if (!session) return;
    const retry = () => store.acknowledgeRecoveries(session).catch(error =>
      setQueueError(error instanceof Error ? error.message : "Recovery receipts could not be saved."));
    void retry();
    const timer = setInterval(retry, 60_000);
    return () => clearInterval(timer);
  }, [store, session]);

  return (
    <OfflineQueueContext.Provider value={{
      ...store.snapshot(session), queueError,
      enqueue: payload => store.enqueue(session, payload),
      syncAll: token => store.syncAll(session, token),
      retryItem: async (id, token) => { await store.retryItem(session, id, token); },
      removeItem: id => store.remove(session, id),
      clearFailed: () => store.remove(session),
      reviewLegacy: () => store.reviewLegacy(session),
      recoverLegacy: (index, recordJson, ownerUserId, evidence, confirmed) =>
        store.recoverLegacy(session, index, recordJson, ownerUserId, evidence, confirmed),
      reactivateLegacyOwner: (index, recordJson, ownerUserId, evidence, confirmed, reason, reactivationConfirmed) =>
        store.reactivateLegacyOwner(session, index, recordJson, ownerUserId, evidence, confirmed, reason, reactivationConfirmed),
    }}>
      {children}
    </OfflineQueueContext.Provider>
  );
}

export function useOfflineQueue() {
  const ctx = useContext(OfflineQueueContext);
  if (!ctx) throw new Error("useOfflineQueue must be used within OfflineQueueProvider");
  return ctx;
}
