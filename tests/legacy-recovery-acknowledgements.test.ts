import assert from "node:assert/strict";
import test from "node:test";
import { createOwnedPodQueue, type QueueSession } from "../artifacts/field-app/lib/owned-pod-queue.ts";

function fixture() {
  const original = { status: "pending", createdAt: "2026-09-01T00:00:00Z", payload: { dispatchId: 7, farmerId: 8 } };
  const raw = JSON.stringify([original]);
  const values = new Map([["@pod_queue", raw]]);
  let session: QueueSession | null = { userId: 90, token: "supervisor" };
  let offline = false;
  let failWrite: "before" | "after" | null = null;
  let submitted = 0;
  const calls: Array<{ auditId: number; deviceId: string; podId?: number }> = [];
  const events = new Set<string>();
  const create = () => createOwnedPodQueue({
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) {
      if (failWrite === "before") throw new Error("disk full");
      values.set(key, value);
      if (failWrite === "after") throw new Error("write response lost");
    },
  }, () => session, async (_token, payload) => {
    assert.equal(payload.submissionKey, "legacy-recovery:103");
    submitted++;
    return { id: 501 };
  }, () => {}, {
    async officers() { return [{ id: 11, fullName: "Officer" }]; },
    async verify(_token, request) {
      return { ...request, auditId: 103, ownerName: "Officer", verifiedByUserId: 90, verifiedAt: "2026-09-02T00:00:00Z" };
    },
    async acknowledge(_token, request) {
      // Must have committed the import or successful sync locally BEFORE sending.
      const checkpoint = JSON.parse(values.get("@pod_queue:v2")!).recoveries[0];
      assert.equal(checkpoint.deviceId, request.deviceId);
      if (request.podId) assert.equal(checkpoint.syncedPodId, request.podId);
      calls.push(request);
      if (offline) throw new Error("offline");
      events.add(`${request.auditId}:${request.deviceId}:${request.podId ?? "import"}`);
    },
  });
  const queue = create();
  return {
    values, raw, queue, create, calls, events,
    get submitted() { return submitted; },
    get session() { return session; },
    set session(value) { session = value; },
    set offline(value: boolean) { offline = value; },
    set failWrite(value: typeof failWrite) { failWrite = value; },
    recover: () => queue.recoverLegacy(session, 0, JSON.stringify(original), 11, "Verified against original register.", true),
  };
}

test("durable import acknowledgements retry after restart; sync receipts survive retirement without resubmission", async () => {
  const f = fixture();
  f.offline = true;
  await f.recover();
  assert.equal(f.calls.length, 1);
  assert.equal(f.events.size, 0);
  assert.equal(f.values.get("@pod_queue"), f.raw);
  const device = f.calls[0].deviceId;
  f.session = { userId: 11, token: "owner" };
  const restarted = f.create();
  await restarted.initialize();
  await restarted.syncAll(f.session, "owner");
  assert.equal(f.submitted, 1);
  assert.equal(restarted.snapshot(f.session).queue.length, 0);
  assert.equal(f.events.size, 0);
  f.offline = false;
  const afterSync = f.create();
  await afterSync.initialize();
  await afterSync.acknowledgeRecoveries(f.session);
  assert.equal(f.events.size, 2);
  assert.ok(f.calls.every(call => call.deviceId === device));
  assert.equal(f.calls.at(-1)?.podId, 501);
  await afterSync.syncAll(f.session, "owner");
  assert.equal(f.submitted, 1);
  assert.equal(f.events.size, 2);
  assert.equal(f.values.get("@pod_queue"), f.raw);
});

test("an unrelated login cannot acknowledge receipts, and deleting an import never claims sync", async () => {
  const f = fixture();
  await f.recover();
  assert.equal(f.events.size, 1);
  f.session = { userId: 12, token: "other" };
  await f.queue.acknowledgeRecoveries(f.session);
  assert.equal(f.calls.length, 1);
  f.session = { userId: 11, token: "owner" };
  await f.queue.remove(f.session);
  await f.queue.remove(f.session, "legacy-recovery:103");
  await f.queue.acknowledgeRecoveries(f.session);
  assert.equal(f.submitted, 0);
  assert.ok(f.calls.every(call => call.podId === undefined));
});

for (const failure of ["before", "after"] as const) {
  test(`ambiguous ${failure}-commit receipt flag failure retries idempotently`, async () => {
    const f = fixture();
    f.offline = true;
    await f.recover();
    f.offline = false;
    f.failWrite = failure;
    await assert.rejects(f.queue.acknowledgeRecoveries(f.session!), /disk full|response lost/);
    assert.equal(f.events.size, 1);
    f.failWrite = null;
    const restarted = f.create();
    await restarted.acknowledgeRecoveries(f.session!);
    assert.equal(f.events.size, 1);
    assert.equal(restarted.snapshot(f.session).legacyCount, 0);
    assert.equal(f.values.get("@pod_queue"), f.raw);
  });
}

test("old import receipts upgrade without claiming a missing item was synced", async () => {
  const f = fixture();
  f.offline = true;
  await f.recover();
  const stored = JSON.parse(f.values.get("@pod_queue:v2")!);
  delete stored.recoveries[0].deviceId;
  delete stored.recoveryDeviceId;
  stored.items = [];
  f.values.set("@pod_queue:v2", JSON.stringify(stored));
  f.offline = false;
  const restarted = f.create();
  await restarted.acknowledgeRecoveries(f.session!);
  assert.equal(f.events.size, 1);
  assert.equal(f.submitted, 0);
  assert.equal(f.calls.at(-1)?.podId, undefined);
});

for (const failure of ["before", "after"] as const) {
  test(`successful submission followed by ${failure}-commit retirement failure preserves the sync receipt or stable retry key`, async () => {
    const f = fixture();
    await f.recover();
    f.session = { userId: 11, token: "owner" };
    f.failWrite = failure;
    await assert.rejects(f.queue.syncAll(f.session, "owner"), /disk full|response lost/);
    assert.equal(f.submitted, 1);
    f.failWrite = null;
    const restarted = f.create();
    await restarted.syncAll(f.session, "owner");
    assert.equal(f.submitted, failure === "before" ? 2 : 1);
    // Every request used the same stable submission key (asserted by fixture).
    assert.equal(restarted.snapshot(f.session).queue.length, 0);
    assert.equal(f.calls.at(-1)?.podId, 501);
    assert.equal(f.events.size, 2);
    assert.equal(f.values.get("@pod_queue"), f.raw);
  });
}
