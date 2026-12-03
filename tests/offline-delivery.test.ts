import assert from "node:assert/strict";
import test from "node:test";
import {
  assessArrivalEvidence,
  createOfflineVoucher,
  credentialHash,
  verifyOfflineVoucher,
} from "../artifacts/api-server/src/lib/offline-delivery.ts";
import { matchOfflineCredential, sha256, summarizeOfflineCredentials, type OfflineDispatchPack } from "../artifacts/field-app/lib/offline-delivery.ts";

const now = Date.parse("2026-12-03T10:00:00Z");
const credential = (farmerId: number, hours: number, method: "offline_pin" | "offline_qr" = "offline_pin") => ({
  farmer_id: farmerId, token_hash: sha256("87654321"), method,
  expires_at: new Date(now + hours * 3_600_000).toISOString(),
});
const packWith = (credentials: OfflineDispatchPack["credentials"], assignedFarmerIds?: number[]): OfflineDispatchPack => ({
  version: 1, generatedAt: new Date(now).toISOString(), dispatchId: 2, vehicleId: null,
  destination: null, arrivalPolicy: { minimumFixes: 3, minimumDwellSeconds: 180, maximumAccuracyM: 50 },
  credentials, assignedFarmerIds,
});

test("coverage counts unique assigned beneficiaries, not multiple QR/PIN or allocation rows", () => {
  const status = summarizeOfflineCredentials(packWith([
    credential(1, 48), credential(1, 48, "offline_qr"),
    credential(2, -1), credential(99, 1),
  ], [1, 1, 2, 3]), now);
  assert.deepEqual(status, {
    assigned: 3, covered: 1, missing: 2, usableCredentials: 2,
    expiredCredentials: 1, lastExpiredAt: now - 3_600_000,
    nextExpiry: now + 48 * 3_600_000, expiresSoon: false,
  });
});

test("empty, expired, malformed, and unrelated credentials cannot establish offline coverage", () => {
  for (const credentials of [
    [], [credential(1, -1)], [credential(1, 0)], [credential(99, 2)],
    [{ ...credential(1, 2), expires_at: "not-a-date" }],
    [{ ...credential(1, 2), token_hash: "" }],
  ]) {
    const status = summarizeOfflineCredentials(packWith(credentials, [1]), now);
    assert.equal(status.covered, 0);
    assert.equal(status.missing, 1);
    assert.equal(status.nextExpiry, null);
  }
});

test("legacy packs report unknown coverage rather than claiming complete readiness", () => {
  const status = summarizeOfflineCredentials(packWith([credential(1, 48)]), now);
  assert.equal(status.assigned, null);
  assert.equal(status.missing, null);
  assert.equal(status.covered, 1);
  assert.equal(summarizeOfflineCredentials(packWith([], []), now).assigned, 0);
});

test("expiry warning starts at 24 hours and coverage disappears at the expiry boundary", () => {
  const pack = packWith([credential(1, 24)], [1]);
  assert.equal(summarizeOfflineCredentials(pack, now - 1).expiresSoon, false);
  assert.equal(summarizeOfflineCredentials(pack, now).expiresSoon, true);
  assert.equal(summarizeOfflineCredentials(pack, now + 24 * 3_600_000 - 1).covered, 1);
  assert.equal(summarizeOfflineCredentials(pack, now + 24 * 3_600_000).covered, 0);
});

test("matching rejects expired and invalid dates and accepts only the intended beneficiary", () => {
  for (const expires_at of [new Date(0).toISOString(), new Date(Date.now() - 1).toISOString(), "invalid"]) {
    assert.equal(matchOfflineCredential(packWith([{ ...credential(1, 2), expires_at }], [1]), 1, "87654321"), null);
  }
});

test("mobile and server credential hashes agree", () => {
  assert.equal(sha256("12345678"), credentialHash("12345678"));
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("signed offline vouchers reject tampering", () => {
  const secret = "a-secure-test-secret-with-at-least-thirty-two-characters";
  const voucher = createOfflineVoucher({
    dispatchId: 7,
    farmerId: 11,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    signingSecret: secret,
  });
  assert.match(voucher, /^AVDP1\./);
  assert.equal(verifyOfflineVoucher(voucher, secret), true);
  assert.equal(verifyOfflineVoucher(voucher + "x", secret), false);
});

test("offline pack credentials are farmer-bound and expiry-aware", () => {
  const raw = "87654321";
  const pack = {
    version: 1 as const,
    generatedAt: new Date().toISOString(),
    dispatchId: 2,
    vehicleId: 3,
    destination: null,
    arrivalPolicy: { minimumFixes: 3, minimumDwellSeconds: 180, maximumAccuracyM: 50 },
    credentials: [{ farmer_id: 9, token_hash: sha256(raw), method: "offline_pin" as const, expires_at: new Date(Date.now() + 60_000).toISOString() }],
  };
  assert.equal(matchOfflineCredential(pack, 9, raw)?.method, "offline_pin");
  assert.equal(matchOfflineCredential(pack, 10, raw), null);
});

test("arrival requires three accurate in-zone fixes and three minutes dwell", () => {
  const destination = { latitude: 8.46, longitude: -11.78, geofenceRadiusM: 500 };
  const start = Date.parse("2026-09-09T10:00:00Z");
  const fixes = [0, 90, 190].map((seconds) => ({
    latitude: 8.4601,
    longitude: -11.7801,
    accuracy: 12,
    capturedAt: new Date(start + seconds * 1000).toISOString(),
  }));
  assert.equal(assessArrivalEvidence(fixes, destination).status, "GPS Verified");
  assert.equal(assessArrivalEvidence(fixes.slice(0, 2), destination).status, "Needs Review");
  assert.equal(assessArrivalEvidence(fixes.map(f => ({ ...f, accuracy: 80 })), destination).status, "Needs Review");
});
