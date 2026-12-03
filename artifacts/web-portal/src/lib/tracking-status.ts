export type ArrivalStatus =
  | "arrived" | "near_destination" | "en_route" | "signal_lost" | "no_destination"
  | "no_signal" | "setup_required" | "idle" | "dormant";

export function getSignalTier(lastPing: string | null | undefined, now = Date.now()): "live" | "recent" | "stale" | "dormant" | "offline" {
  const ms = lastPing ? Date.parse(lastPing) : NaN;
  if (!Number.isFinite(ms) || ms > now) return "offline";
  const mins = (now - ms) / 60000;
  if (mins < 5) return "live";
  if (mins < 30) return "recent";
  if (mins < 7 * 24 * 60) return "stale";
  return "dormant";
}

/** Proximity is not a persisted arrival, and stale proximity is not current. */
export function getArrivalStatus(v: {
  lastPing?: string | null; lastLatitude?: number | null;
  hasActiveDispatch?: boolean; hasTracker?: boolean; arrivedAt?: string | null;
  withinGeofence?: boolean | null; hasDestination?: boolean;
}, now = Date.now()): ArrivalStatus {
  const tier = getSignalTier(v.lastPing, now);
  if (v.hasActiveDispatch === false) {
    if (v.hasTracker === false) return "setup_required";
    return tier === "dormant" ? "dormant" : "idle";
  }
  if (v.arrivedAt) return "arrived";
  if (tier === "offline" || v.lastLatitude == null) return "no_signal";
  if (tier === "stale" || tier === "dormant") return "signal_lost";
  if (!v.hasDestination) return "no_destination";
  if (v.withinGeofence === true) return "near_destination";
  return "en_route";
}
