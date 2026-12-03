import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("migration secures offline proof and arrival evidence tables", () => {
  const sql = read("supabase/migrations/20260910120000_offline_delivery_verification.sql");
  assert.match(sql, /ALTER TABLE public\.pod_verification_proofs ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.dispatch_arrival_evidence/i);
  assert.match(sql, /ALTER TABLE public\.dispatch_arrival_evidence ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /REVOKE ALL ON public\.dispatch_arrival_evidence FROM PUBLIC, anon, authenticated/i);
  assert.match(sql, /beneficiary_verification_method/i);
  assert.match(sql, /sync_verification_status/i);
  assert.match(sql, /issue_offline_verification_proofs/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.issue_offline_verification_proofs/i);
});

test("server and mobile expose the offline-first contract", () => {
  const route = read("artifacts/api-server/src/routes/offline-delivery.ts");
  const mobile = read("artifacts/field-app/app/confirm-pod.tsx");
  const queue = read("artifacts/field-app/context/OfflineQueueContext.tsx");
  assert.match(route, /offline-credentials\/issue/);
  assert.match(route, /offline-pack/);
  assert.match(route, /arrival-evidence/);
  assert.match(route, /precise distribution-site coordinate is required/);
  assert.match(mobile, /Offline beneficiary verification/);
  assert.match(mobile, /No cellular coverage is required/);
  assert.match(queue, /arrivalEvidencePayload/);
  assert.match(queue, /prepareQueuedPodMedia/);
  assert.match(mobile, /pendingFacePhotoUri/);
});

test("pack coverage uses all deliverable campaign beneficiaries and exposes refresh errors", () => {
  const route = read("artifacts/api-server/src/routes/offline-delivery.ts");
  const screen = read("artifacts/field-app/app/distribution/[id].tsx");
  assert.match(route, /assignedFarmerIds: \[\.\.\.assignedFarmerIds\]/);
  assert.match(route, /\.range\(offset, offset \+ pageSize - 1\)/);
  assert.match(route, /\.in\("status", DELIVERABLE_ALLOCATION_STATUSES\)/);
  assert.match(screen, /Refresh offline pack/);
  assert.match(screen, /Download offline pack/);
  assert.match(screen, /offlinePackQ\.isError/);
  assert.match(screen, /previously saved pack is still shown/);
  assert.match(screen, /has no usable credentials/);
  assert.match(screen, /within 24 hours/);
  assert.match(screen, /AppState\.addEventListener/);
});

test("hardware tracking is the authoritative arrival source", () => {
  const migration = read("supabase/migrations/20260910130000_hardware_arrival_corroboration.sql");
  const gps = read("artifacts/api-server/src/routes/gps.ts");
  const offlineRoute = read("artifacts/api-server/src/routes/offline-delivery.ts");
  const podRoute = read("artifacts/api-server/src/routes/pod.ts");

  assert.match(migration, /record_hardware_arrival_evidence/i);
  assert.match(migration, /NEW\.source IS DISTINCT FROM 'hardware'/i);
  assert.match(migration, /'hardware_tracker'/i);
  assert.match(migration, /distribution_sites/i);
  assert.match(migration, /recorded_at <= now\(\)/i);
  assert.match(migration, /v_age_seconds/i);
  assert.match(migration, /v_distance_m <= v_geofence_radius/i);
  assert.match(migration, /ON CONFLICT \(evidence_key\) DO NOTHING/i);
  assert.match(migration, /UPDATE public\.dispatches/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.record_hardware_arrival_evidence/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.record_hardware_arrival_evidence\(\)\s+TO service_role/i);
  assert.match(gps, /GPS positions may only be submitted for your assigned dispatch/i);
  assert.match(gps, /eq\("gps_device_id", deviceId\)/i);
  assert.match(gps, /in\("status", \["In Transit", "Arrived"\]\)/i);
  assert.match(gps, /dispatch_id:\s+\(activeDispatch as any\)\?\.id/i);
  assert.match(gps, /source:\s+"hardware"/i);
  assert.doesNotMatch(gps, /update\(\{ arrived_at: new Date\(\)\.toISOString\(\), status: "Arrived"/i);
  assert.doesNotMatch(offlineRoute, /update\(\{ status: "Arrived", arrived_at:/i);
  assert.match(podRoute, /source", "hardware_tracker"/i);
});
