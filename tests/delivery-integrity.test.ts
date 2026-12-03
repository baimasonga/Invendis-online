import assert from "node:assert/strict";
import test from "node:test";
import { parseHardwareTimestamp } from "../artifacts/api-server/src/lib/gps-ingestion.ts";
import { syncVerificationStatus } from "../artifacts/api-server/src/lib/sync-verification.ts";
import { resolveDispatchRequester } from "../artifacts/api-server/src/lib/dispatch-requester.ts";
import { getArrivalStatus } from "../artifacts/web-portal/src/lib/tracking-status.ts";
import { createDispatchLoader, NetworkUnavailableError, DISPATCH_CACHE_PREFIX } from "../artifacts/field-app/lib/dispatch-cache.ts";
import type { Dispatch } from "../artifacts/field-app/lib/api.ts";

test("hardware ingestion never fabricates fresh timestamps", () => {
  const now = Date.parse("2026-09-10T12:00:00Z");
  for (const value of [null, undefined, "", "bad", false, Infinity, now + 1, "2026-09-11T00:00:00Z"]) {
    assert.equal(parseHardwareTimestamp(value, now), null);
  }
  assert.equal(parseHardwareTimestamp(now / 1000, now), new Date(now).toISOString());
  assert.equal(parseHardwareTimestamp(now, now), new Date(now).toISOString());
  assert.equal(parseHardwareTimestamp("2026-09-10T11:59:00Z", now), "2026-09-10T11:59:00.000Z");
});

test("offline PoD verification requires independent verified hardware", () => {
  for (const method of ["offline_pin", "offline_qr"]) {
    for (const source of ["mobile_gnss", "reconciled", "manual_exception", undefined]) {
      assert.equal(syncVerificationStatus(method, { source, verification_status: "GPS Verified" }), "Needs Review");
    }
    assert.equal(syncVerificationStatus(method, null), "Needs Review");
    assert.equal(syncVerificationStatus(method, { source: "hardware_tracker", verification_status: "Needs Review" }), "Needs Review");
    assert.equal(syncVerificationStatus(method, { source: "hardware_tracker", verification_status: "GPS Verified" }), "Verified After Sync");
  }
  assert.equal(syncVerificationStatus("supervisor_exception", { source: "hardware_tracker", verification_status: "GPS Verified" }), "Needs Review");
  assert.equal(syncVerificationStatus("online_otp", null), "Verified Online");
});

test("GPS and dispatch identity follows profile district, never legacy assignments", async () => {
  const req = { supabaseUser: { id: "profile-id", email: "coordinator@example.test", role: "Admin" } };
  let legacyReads = 0;
  const lookups = {
    profile: async () => ({ role: "DistrictCoordinator", district_id: 2 }),
    operationalUserId: async () => { legacyReads++; return 9; },
  };
  assert.deepEqual(await resolveDispatchRequester(req, lookups), { role: "districtcoordinator", districtId: 2, userId: null });
  assert.equal(legacyReads, 0);
  assert.deepEqual(await resolveDispatchRequester(req, { ...lookups, profile: async () => null }),
    { role: "", districtId: null, userId: null });
  assert.deepEqual(await resolveDispatchRequester(req, { ...lookups, profile: async () => ({ role: "FieldOfficer", district_id: 3 }) }),
    { role: "fieldofficer", districtId: 3, userId: 9 });
});

test("fresh proximity is not arrival; stale, missing and future points cannot imply arrival", () => {
  const now = Date.parse("2026-09-10T12:00:00Z");
  const vehicle = { withinGeofence: true, hasActiveDispatch: true, hasDestination: true, lastLatitude: 8.5, lastPing: new Date(now).toISOString() };
  assert.equal(getArrivalStatus(vehicle, now), "near_destination");
  assert.equal(getArrivalStatus({ ...vehicle, lastPing: new Date(now - 3600000).toISOString() }, now), "signal_lost");
  assert.equal(getArrivalStatus({ ...vehicle, lastPing: null }, now), "no_signal");
  assert.equal(getArrivalStatus({ ...vehicle, lastPing: new Date(now + 1000).toISOString() }, now), "no_signal");
  assert.equal(getArrivalStatus({ ...vehicle, arrivedAt: new Date(now).toISOString(), lastPing: null }, now), "arrived");
  assert.equal(getArrivalStatus({ ...vehicle, withinGeofence: false }, now), "en_route");
});

function memoryStorage() {
  const data = new Map<string, string>();
  return { data, getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => { data.set(key, value); },
    removeItem: async (key: string) => { data.delete(key); } };
}
const manifest = { id: 7, manifestCode: "TEST-7", status: "In Transit", items: [
  { id: 1, inputItemId: 42, inputItemName: "Rice", quantityLoaded: 12, unit: "bag" },
] } as Dispatch;

test("a new app instance reopens a complete manifest offline, isolated by session", async () => {
  const storage = memoryStorage();
  await createDispatchLoader(storage, async () => manifest)("session-a", 7);
  const offline = createDispatchLoader(storage, async () => { throw new NetworkUnavailableError("offline"); });
  assert.deepEqual(await offline("session-a", 7), manifest);
  await assert.rejects(offline("session-b", 7), /offline/);
  await assert.rejects(offline("session-a", 8), /offline/);
});

test("server denial or deletion invalidates cached access rather than falling back", async () => {
  for (const status of [401, 403, 404, 500]) {
    const storage = memoryStorage();
    await createDispatchLoader(storage, async () => manifest)("session-a", 7);
    const denied = createDispatchLoader(storage, async () => { throw new Error(`HTTP ${status}`); });
    await assert.rejects(denied("session-a", 7), new RegExp(`HTTP ${status}`));
    assert.equal(storage.data.size, 0);
  }
});

test("corrupt and expired manifests fail explicitly instead of inventing quantities", async () => {
  const storage = memoryStorage();
  const offline = createDispatchLoader(storage, async () => { throw new NetworkUnavailableError("offline"); });
  for (const value of ["bad json", JSON.stringify({ savedAt: 0, dispatch: manifest }),
    JSON.stringify({ savedAt: Date.now(), dispatch: { ...manifest, items: undefined } })]) {
    storage.data.set(`${DISPATCH_CACHE_PREFIX}scope:7`, value);
    await assert.rejects(offline("scope", 7), /offline/);
  }
});
