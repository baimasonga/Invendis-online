import assert from "node:assert/strict";
import test from "node:test";
import { createOwnedPodQueue, QueueSessionChangedError, type QueueSession } from "../artifacts/field-app/lib/owned-pod-queue.ts";

const record = { status: "pending", createdAt: "2026-09-01T10:00:00Z",
  payload: { farmerId: 8, dispatchId: 7, pendingFacePhotoUri: "file:///original.jpg" } };
const evidence = "Capture register independently verified for the original officer.";
const reason = "Account security review approved restoring personal account access.";

function fixture() {
  const raw = JSON.stringify([record]);
  const storage = new Map([["@pod_queue", raw]]);
  let session: QueueSession | null = { userId: 90, token: "admin" };
  let calls = 0;
  let hook = async () => {};
  const queue = createOwnedPodQueue({
    async getItem(key) { return storage.get(key) ?? null; },
    async setItem(key, value) { storage.set(key, value); },
  }, () => session, async () => { throw new Error("Cannot submit as Admin"); }, () => {}, {
    async officers() { return [{ id: 11, fullName: "Original officer", isActive: false }]; },
    async verify() { throw new Error("No import authorized"); },
    async reactivate(token, request) {
      calls++;
      assert.equal(token, "admin");
      assert.equal(request.ownerUserId, 11);
      assert.equal(request.recordJson, JSON.stringify(record));
      await hook();
      return { auditId: 301, ownerUserId: 11, reactivatedByUserId: 90,
        reactivatedAt: "2026-12-04T10:00:00Z", importAuthorized: false };
    },
  });
  return { queue, storage, raw, get calls() { return calls; },
    get session() { return session; }, set session(value) { session = value; },
    set hook(value: typeof hook) { hook = value; },
    reactivate: (confirmed = true, accessConfirmed = true, why = reason) =>
      queue.reactivateLegacyOwner(session, 0, JSON.stringify(record), 11, evidence, confirmed, why, accessConfirmed),
  };
}

test("account reactivation leaves historical queue, capture attribution, media and import history untouched", async () => {
  const f = fixture();
  const result = await f.reactivate();
  assert.equal(result.ownerUserId, 11);
  assert.equal(result.importAuthorized, false);
  assert.equal(f.storage.get("@pod_queue"), f.raw);
  const persisted = f.storage.get("@pod_queue:v2");
  if (persisted) {
    assert.equal(JSON.parse(persisted).items.length, 0);
    assert.equal((JSON.parse(persisted).recoveries ?? []).length, 0);
  }
  assert.equal(f.queue.snapshot(f.session).queue.length, 0);
  assert.equal(f.queue.snapshot(f.session).legacyCount, 1);
  assert.equal((await f.queue.reviewLegacy(f.session)).records[0].receipt, null);
  // Even a caller attempting import after reactivation needs a new server approval.
  await assert.rejects(f.queue.recoverLegacy(f.session, 0, JSON.stringify(record), 11, evidence, true), /No import/);
  assert.equal(f.queue.snapshot(f.session).queue.length, 0);
});

test("reactivation requires independent confirmations and rejects changed records without contacting server", async () => {
  const f = fixture();
  await assert.rejects(f.reactivate(false), /Verify ownership/);
  await assert.rejects(f.reactivate(true, false), /Verify ownership/);
  await assert.rejects(f.reactivate(true, true, "short"), /Verify ownership/);
  await assert.rejects(f.queue.reactivateLegacyOwner(f.session, 0, "{}", 11, evidence, true, reason, true), /changed/);
  assert.equal(f.calls, 0);
  assert.equal(f.storage.get("@pod_queue"), f.raw);
});

test("switching accounts during reactivation cannot import or reveal a receipt to the next login", async () => {
  const f = fixture();
  f.hook = async () => { f.session = { userId: 12, token: "another-officer" }; };
  await assert.rejects(f.reactivate(), QueueSessionChangedError);
  assert.equal(f.queue.snapshot(f.session).queue.length, 0);
  assert.equal(f.storage.get("@pod_queue"), f.raw);
});

test("lost reactivation response cannot produce a local ownership or submission grant", async () => {
  const f = fixture();
  f.hook = async () => { throw new Error("Response lost"); };
  await assert.rejects(f.reactivate(), /Response lost/);
  assert.equal(f.queue.snapshot(f.session).legacyCount, 1);
  assert.equal(f.queue.snapshot(f.session).queue.length, 0);
  assert.equal(f.storage.get("@pod_queue"), f.raw);
});
