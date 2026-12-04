import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { AppState } from "react-native";
import { loadOfflinePack, type OfflineDispatchPack } from "@/lib/offline-delivery";
import { offlineReadiness } from "@/lib/offline-readiness";

type SavedPack = { pack: OfflineDispatchPack | null; failed: boolean };

export function useOfflineReadiness(dispatchIds: number[], session: string | null) {
  // Stable across search/filter changes and query rerenders.
  const idsKey = JSON.stringify(dispatchIds);
  const [saved, setSaved] = useState<{
    session: string | null;
    entries: Record<number, SavedPack>;
  }>({ session: null, entries: {} });
  const [now, setNow] = useState(Date.now);

  useFocusEffect(useCallback(() => {
    if (!session) return;
    let active = true;
    let generation = 0;
    const reload = async () => {
      const request = ++generation;
      const ids: number[] = JSON.parse(idsKey);
      const entries = await Promise.all(ids.map(async id => {
        try {
          return [id, { pack: await loadOfflinePack(id), failed: false }] as const;
        } catch {
          return [id, { pack: null, failed: true }] as const;
        }
      }));
      if (active && request === generation) {
        setSaved({ session, entries: Object.fromEntries(entries) });
        setNow(Date.now());
      }
    };
    void reload();
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") void reload();
    });
    // Keep expiry warnings current while the list stays open; no network calls.
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      active = false;
      subscription.remove();
      clearInterval(timer);
    };
  }, [idsKey, session]));

  return (dispatchId: number) => {
    const entry = saved.session === session ? saved.entries[dispatchId] : undefined;
    if (!entry) return { warning: true, label: "Offline: checking saved pack…" };
    if (entry.failed) return { warning: true, label: "Offline: saved pack unreadable" };
    return offlineReadiness(entry.pack, now);
  };
}
