export type ArrivalEvidence = {
  source?: string;
  verification_status?: string;
} | null;

/** Phone GNSS corroborates the officer, not the independently tracked vehicle. */
export function syncVerificationStatus(method: string, evidence: ArrivalEvidence): string {
  if (method === "supervisor_exception") return "Needs Review";
  if (method === "offline_qr" || method === "offline_pin") {
    return evidence?.source === "hardware_tracker" && evidence.verification_status === "GPS Verified"
      ? "Verified After Sync"
      : "Needs Review";
  }
  return "Verified Online";
}
