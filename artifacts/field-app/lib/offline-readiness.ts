import { summarizeOfflineCredentials, type OfflineDispatchPack } from "./offline-delivery";

/** Readiness describes saved credentials only, not arrival or delivery permission. */
export function offlineReadiness(pack: OfflineDispatchPack | null, now = Date.now()) {
  if (!pack) return { warning: true, label: "Offline: pack missing" };
  const status = summarizeOfflineCredentials(pack, now);
  const expiry = status.expiresSoon ? " · expires within 24h" : "";
  if (status.assigned === null) {
    return { warning: true, label: `Offline: coverage unknown${expiry}` };
  }
  if (status.assigned === 0) {
    return { warning: true, label: "Offline: no assigned beneficiaries" };
  }
  if (status.missing) {
    return {
      warning: true,
      label: `Offline: incomplete (${status.covered}/${status.assigned} covered)${expiry}`,
    };
  }
  return {
    warning: status.expiresSoon,
    label: status.expiresSoon
      ? `Offline: ${status.covered}/${status.assigned} covered${expiry}`
      : `Offline: ready (${status.covered}/${status.assigned} covered)`,
  };
}
