import assert from "node:assert/strict";
import test from "node:test";
import {
  createOwnedPodQueue, QueueSessionChangedError,
  type LegacyRecoveryReceipt, type QueueSession,
} from "../artifacts/field-app/lib/owned-pod-queue.ts";

const original = {
  id: "old-id", createdAt: "2026-09-01T10:00:00.000Z", status: "failed", retryCount: 8,
  payload: {
    farmerId: 5, dispatchId: 12, farmerName: "Saved farmer",
    pendingPhotos: [{ uri: "file:///old-delivery.jpg" }], pendingFacePhotoUri: "file:///old-face.jpg",
  },
};
const evidence = "Signed capture register and direct confirmation from officer 11.";

function fixture() {
  const raw = JSON.stringify([original], null, 2);
  const data = new Map<string, string>([["@pod_queue", raw]]);
  let session: QueueSession | null = { userId: 90, token: "supervisor" };
  let fail: "before" | "after" | null = null;
  let authorized = true;
  let auditCount = 0;
  let verifyHook = async () => {};
  let writeHook = async () => {};
  let transformReceipt = (receipt: LegacyRecoveryReceipt) => receipt;
  const submissions: string[] = [];
  const storage = {
    async getItem(key: string) { return data.get(key) ?? null; },
    async setItem(key: string, value: string) {
      if (fail === "before") throw new Error("Storage full");
      data.set(key, value);
      await writeHook();
      if (fail === "after") throw new Error("Write result lost");
    },
  };
  const create = () => createOwnedPodQueue(storage, () => session,
    async token => { submissions.push(token); }, () => {}, {
      async officers() {
        if (!authorized) throw new Error("Forbidden");
        return [{ id: 11, fullName: "Verified officer" }];
      },
      async verify(token, request): Promise<LegacyRecoveryReceipt> {
        assert.equal(token, "supervisor");
        if (!authorized) throw new Error("Forbidden");
        const auditId = ++auditCount;
        await verifyHook();
        return transformReceipt({ ...request, auditId, ownerName: "Verified officer",
          verifiedAt: "2026-09-02T10:00:00.000Z", verifiedByUserId: 90 });
      },
    }, {
      // Recovery attribution tests retain immutable originals; physical copies have separate tests.
      async retain(_owner, _id, payload) { return { payload, manifest: { version: 1, files: [] } }; },
      async validate() {}, async remove() {},
    });
  const queue = create();
  const recover = (target = queue, owner = 11, confirmed = true, reason = evidence) =>
    target.recoverLegacy(session, 0, JSON.stringify(original), owner, reason, confirmed);
  return {
    data, raw, queue, create, recover, submissions,
    get session() { return session; }, set session(value) { session = value; },
    set fail(value: typeof fail) { fail = value; },
    set authorized(value: boolean) { authorized = value; },
    set verifyHook(value: typeof verifyHook) { verifyHook = value; },
    set writeHook(value: typeof writeHook) { writeHook = value; },
    set transformReceipt(value: typeof transformReceipt) { transformReceipt = value; },
    get auditCount() { return auditCount; },
  };
}

test("explicit approval imports only for verified owner; originals/media and audit survive sync and restart", async () => {
  const f = fixture();
  await f.queue.initialize();
  assert.equal((await f.queue.reviewLegacy(f.session)).records.length, 1);
  await f.recover();
  assert.equal(f.data.get("@pod_queue"), f.raw);
  assert.equal(f.queue.snapshot(f.session).queue.length, 0); // Not the supervisor's work.
  assert.equal(f.queue.snapshot(f.session).legacyCount, 0);
  f.session = { userId: 11, token: "actual-capturer" };
  const recovered = f.queue.snapshot(f.session).queue[0];
  assert.equal(recovered.ownerUserId, 11);
  assert.equal(recovered.mediaOwnerUserId, 11);
  assert.equal(recovered.retryCount, 0);
  assert.equal(recovered.createdAt, original.createdAt);
  assert.deepEqual(recovered.payload, original.payload);
  await f.queue.syncAll(f.session, f.session.token);
  assert.deepEqual(f.submissions, ["actual-capturer"]);
  f.session = { userId: 90, token: "supervisor" };
  const restart = f.create();
  await restart.initialize();
  assert.equal((await f.recover(restart)).auditId, 1);
  assert.equal(f.auditCount, 1);
  assert.equal(restart.snapshot(f.session).queue.length, 0); // No reimport after sync.
  const history = (await restart.reviewLegacy(f.session)).records[0].receipt!;
  assert.equal(history.evidence, evidence);
  assert.equal(history.verifiedByUserId, 90);
  assert.equal(f.data.get("@pod_queue"), f.raw);
});

test("verification cannot be omitted, inferred from login, or accepted without independent evidence", async () => {
  const f = fixture();
  await assert.rejects(f.recover(f.queue, NaN), /Select/);
  await assert.rejects(f.recover(f.queue, 11, false), /confirm/);
  await assert.rejects(f.recover(f.queue, 11, true, "same dispatch"), /evidence/);
  assert.equal(f.auditCount, 0);
  assert.equal(f.data.has("@pod_queue:v2"), false);
  f.authorized = false;
  await assert.rejects(f.queue.reviewLegacy(f.session), /Forbidden/);
  await assert.rejects(f.recover(), /Forbidden/);
  assert.equal(f.data.get("@pod_queue"), f.raw);
});

for (const failure of ["before", "after"] as const) {
  test(`storage failure ${failure} commit preserves originals and safely retries without duplicate import`, async () => {
    const f = fixture();
    f.fail = failure;
    await assert.rejects(f.recover(), /Storage full|Write result lost/);
    assert.equal(f.data.get("@pod_queue"), f.raw);
    f.fail = null;
    await f.recover();
    const persisted = JSON.parse(f.data.get("@pod_queue:v2")!);
    assert.equal(persisted.items.length, 1);
    assert.equal(persisted.recoveries.length, 1);
    const restart = f.create();
    await restart.initialize();
    await f.recover(restart);
    assert.equal(JSON.parse(f.data.get("@pod_queue:v2")!).items.length, 1);
    assert.equal(f.data.get("@pod_queue"), f.raw);
  });
}

test("server approval followed by interruption before local commit imports nothing; retry can recover", async () => {
  const f = fixture();
  f.verifyHook = async () => { f.session = null; };
  await assert.rejects(f.recover(), QueueSessionChangedError);
  assert.equal(f.data.has("@pod_queue:v2"), false);
  assert.equal(f.data.get("@pod_queue"), f.raw);
  f.session = { userId: 90, token: "supervisor" };
  f.verifyHook = async () => {};
  await f.recover(f.create());
  assert.equal(JSON.parse(f.data.get("@pod_queue:v2")!).items.length, 1);
});

test("interruption after local commit retains receipt and prevents reimport after restart", async () => {
  const f = fixture();
  f.writeHook = async () => { f.session = null; };
  await assert.rejects(f.recover(), QueueSessionChangedError);
  f.session = { userId: 90, token: "supervisor" };
  f.writeHook = async () => {};
  const restart = f.create();
  await restart.initialize();
  await f.recover(restart);
  assert.equal(f.auditCount, 1);
  assert.equal(JSON.parse(f.data.get("@pod_queue:v2")!).items.length, 1);
  assert.equal(f.data.get("@pod_queue"), f.raw);
});

test("concurrent recovery requests serialize to one durable import", async () => {
  const f = fixture();
  await Promise.all([f.recover(), f.recover()]);
  assert.equal(f.auditCount, 1);
  assert.equal(JSON.parse(f.data.get("@pod_queue:v2")!).items.length, 1);
});

test("lost server response leaves no imported record; later approval can safely retry", async () => {
  const f = fixture();
  f.verifyHook = async () => { throw new Error("Response lost"); };
  await assert.rejects(f.recover(), /Response lost/);
  assert.equal(f.auditCount, 1); // Server authorization may already exist.
  assert.equal(f.data.has("@pod_queue:v2"), false);
  assert.equal(f.data.get("@pod_queue"), f.raw);
  f.verifyHook = async () => {};
  const restart = f.create();
  await f.recover(restart);
  assert.equal(JSON.parse(f.data.get("@pod_queue:v2")!).items.length, 1);
  assert.equal(f.auditCount, 2); // Two authorization attempts, only one import.
});

test("mismatched audit receipts cannot authorize a different record, owner or supervisor", async () => {
  for (const change of [
    { ownerUserId: 90 }, { verifiedByUserId: 11 }, { auditId: 0 },
    { recordJson: "{}" }, { index: 1 }, { evidence: "forged" }, { verifiedAt: "invalid" },
  ]) {
    const f = fixture();
    f.transformReceipt = receipt => ({ ...receipt, ...change });
    await assert.rejects(f.recover(), /did not match/);
    assert.equal(f.data.has("@pod_queue:v2"), false);
    assert.equal(f.data.get("@pod_queue"), f.raw);
  }
});

test("review cannot disclose legacy evidence after a session changes while authorization is pending", async () => {
  let session: QueueSession | null = { userId: 90, token: "supervisor" };
  const originalSession = session;
  const queue = createOwnedPodQueue({
    async getItem() { return null; }, async setItem() {},
  }, () => session, async () => {}, () => {}, {
    async officers() { session = { userId: 11, token: "field" }; return []; },
    async verify() { throw new Error("Must not be called"); },
  });
  await assert.rejects(queue.reviewLegacy(originalSession), QueueSessionChangedError);
});

test("changed or malformed originals cannot be imported or rewritten", async () => {
  const f = fixture();
  await assert.rejects(f.queue.recoverLegacy(f.session, 0, "{}", 11, evidence, true), /changed/);
  f.data.set("@pod_queue", JSON.stringify([{ ...original, payload: null }]));
  await assert.rejects(f.recover(f.create()), /changed/);
  const next = f.create();
  await assert.rejects(next.recoverLegacy(f.session, 0, JSON.stringify({ ...original, payload: null }), 11, evidence, true), /malformed/);
  assert.equal(f.data.has("@pod_queue:v2"), false);
  assert.equal(f.auditCount, 0);
});
