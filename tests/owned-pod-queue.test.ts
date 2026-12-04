import assert from "node:assert/strict";
import test from "node:test";
import {
  createOwnedPodQueue, QueueSessionChangedError, type QueueSession,
} from "../artifacts/field-app/lib/owned-pod-queue.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(submit?: (token: string, payload: Record<string, unknown>, guard: () => void) => Promise<void>) {
  const data = new Map<string, string>();
  const writes: string[] = [];
  let failWrites = false;
  let session: QueueSession | null = { userId: 11, token: "officer-a" };
  const calls: Array<{ token: string; payload: Record<string, unknown> }> = [];
  const storage = {
    async getItem(key: string) { return data.get(key) ?? null; },
    async setItem(key: string, value: string) {
      if (failWrites) throw new Error("Storage full");
      data.set(key, value); writes.push(value);
    },
  };
  const send = submit ?? (async (token, payload, guard) => { guard(); calls.push({ token, payload }); });
  // Ownership tests isolate media IO; real retention and failures are tested separately.
  const create = () => createOwnedPodQueue(storage, () => session, send, () => {}, undefined, {
    async retain(_owner, _id, payload) { return { payload, manifest: { version: 1, files: [] } }; },
    async validate() {}, async remove() {},
  });
  return {
    data, writes, storage, calls, create, queue: create(),
    get session() { return session; },
    set session(value) { session = value; },
    failStorage() { failWrites = true; },
  };
}

const payload = (farmerId = 1) => ({
  farmerId, dispatchId: 4, farmerName: `Farmer ${farmerId}`,
  pendingPhotos: [{ uri: "file:///officer-a/photo.jpg", index: 0, label: "Delivery" }],
  pendingFacePhotoUri: "file:///officer-a/face.jpg",
});

test("account switch hides A's payloads/media and B can neither retry nor delete them", async () => {
  const f = fixture();
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  const id = f.queue.snapshot(a).queue[0].id;
  f.session = { userId: 22, token: "officer-b" };
  const b = f.session;
  assert.deepEqual(f.queue.snapshot(b).queue, []);
  await f.queue.retryItem(b, id, b.token);
  await f.queue.remove(b, id);
  await f.queue.remove(b);
  await f.queue.syncAll(b, b.token);
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.queue.syncAll(b, a.token), QueueSessionChangedError);
  f.session = { userId: 11, token: "officer-a-new" };
  const restored = f.create();
  await restored.initialize();
  assert.equal(restored.snapshot(f.session).queue[0].ownerUserId, 11);
  assert.equal(restored.snapshot(f.session).queue[0].mediaOwnerUserId, 11);
  assert.deepEqual(restored.snapshot(f.session).queue[0].payload, payload());
  await restored.syncAll(f.session, f.session.token);
  assert.equal(f.calls[0].token, "officer-a-new");
  assert.equal(restored.snapshot(f.session).queue.length, 0);
});

test("sign-out preserves work and stale callbacks cannot enqueue, sync, retry, or delete", async () => {
  const f = fixture();
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  const before = f.data.get("@pod_queue:v2");
  f.session = null;
  assert.deepEqual(f.queue.snapshot(null).queue, []);
  await assert.rejects(f.queue.enqueue(a, payload(2)), QueueSessionChangedError);
  await assert.rejects(f.queue.syncAll(a, a.token), QueueSessionChangedError);
  await assert.rejects(f.queue.retryItem(a, "any", a.token), QueueSessionChangedError);
  await assert.rejects(f.queue.remove(a), QueueSessionChangedError);
  assert.equal(f.data.get("@pod_queue:v2"), before);
  // Reusing an old token or signing back into the same ID cannot revive a callback.
  f.session = { ...a };
  await assert.rejects(f.queue.enqueue(a, payload()), QueueSessionChangedError);
});

test("legacy ownerless work remains byte-for-byte intact and is never adopted by A or B", async () => {
  const f = fixture();
  const legacy = JSON.stringify([{ id: "old", payload: payload(), status: "pending" }]);
  f.data.set("@pod_queue", legacy);
  await f.queue.initialize();
  assert.equal(f.queue.snapshot(f.session).legacyCount, 1);
  await f.queue.syncAll(f.session, f.session!.token);
  f.session = { userId: 22, token: "b" };
  await f.queue.syncAll(f.session, f.session.token);
  assert.equal(f.calls.length, 0);
  assert.equal(f.data.get("@pod_queue"), legacy);
});

test("cold-start hydration is serialized ahead of enqueue and preserves existing owners", async () => {
  const f = fixture();
  await f.queue.enqueue(f.session, payload());
  const second = f.create();
  await Promise.all([second.initialize(), second.enqueue(f.session, payload(2))]);
  assert.equal(second.snapshot(f.session).queue.length, 2);
  f.session = { userId: 22, token: "b" };
  await second.enqueue(f.session, payload(3));
  await second.syncAll(f.session, f.session.token);
  f.session = { userId: 11, token: "a2" };
  assert.equal(second.snapshot(f.session).queue.length, 2);
  assert.equal(second.snapshot(f.session).lastSync, null);
});

test("switch during media preparation stops all later steps without consuming a retry", async () => {
  const started = deferred(), release = deferred();
  const steps: string[] = [];
  const f = fixture(async (token, _payload, guard) => {
    guard(); steps.push(`media:${token}`); started.resolve();
    await release.promise;
    guard(); steps.push("pod");
  });
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  const syncing = f.queue.syncAll(a, a.token);
  await started.promise;
  f.session = { userId: 22, token: "b" };
  release.resolve();
  await assert.rejects(syncing, QueueSessionChangedError);
  assert.deepEqual(steps, ["media:officer-a"]);
  assert.equal(f.queue.snapshot(f.session).isSyncing, false);
  f.session = { userId: 11, token: "a2" };
  const restored = f.create();
  await restored.initialize();
  assert.equal(restored.snapshot(f.session).queue[0].retryCount, 0);
  assert.deepEqual(restored.snapshot(f.session).queue[0].payload, payload());
});

test("a completed submission checkpoints its original owner before stopping after sign-out", async () => {
  const started = deferred(), release = deferred();
  const calls: string[] = [];
  const f = fixture(async token => {
    calls.push(token); started.resolve(); await release.promise;
  });
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  await f.queue.enqueue(a, payload(2));
  const syncing = f.queue.syncAll(a, a.token);
  await started.promise;
  f.session = null;
  release.resolve();
  await assert.rejects(syncing, QueueSessionChangedError);
  assert.deepEqual(calls, [a.token]);
  f.session = { userId: 11, token: "a2" };
  const restored = f.create();
  await restored.initialize();
  assert.deepEqual(restored.snapshot(f.session).queue.map(item => item.payload.farmerId), [2]);
});

test("batch progress and failures are durable before the next submission starts", async () => {
  let count = 0;
  const f = fixture(async () => {
    count++;
    if (count === 2) {
      const persisted = JSON.parse(f.data.get("@pod_queue:v2")!);
      assert.deepEqual(persisted.items.map((item: any) => item.payload.farmerId), [2, 3]);
      throw new Error("Network unavailable");
    }
    if (count === 3) {
      const persisted = JSON.parse(f.data.get("@pod_queue:v2")!);
      assert.equal(persisted.items[0].retryCount, 1);
    }
  });
  for (const id of [1, 2, 3]) await f.queue.enqueue(f.session, payload(id));
  assert.deepEqual(await f.queue.syncAll(f.session, f.session!.token), {
    success: 2, failed: 1, failedItems: [{ id: f.queue.snapshot(f.session).queue[0].id, farmerName: "Farmer 2" }],
  });
  const restored = f.create();
  await restored.initialize();
  assert.equal(restored.snapshot(f.session).queue[0].retryCount, 1);
  assert.equal(restored.snapshot(f.session).queue[0].payload.farmerId, 2);
});

test("failed storage checkpoint stops the batch without falsely dropping unsynced work", async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; f.failStorage(); });
  await f.queue.enqueue(f.session, payload());
  await f.queue.enqueue(f.session, payload(2));
  await assert.rejects(f.queue.syncAll(f.session, f.session!.token), /Storage full/);
  assert.equal(calls, 1);
  assert.equal(f.queue.snapshot(f.session).queue.length, 2);
  const restored = f.create();
  await restored.initialize();
  assert.equal(restored.snapshot(f.session).queue.length, 2);
});

test("simultaneous sync and retry requests cannot submit the same item twice", async () => {
  const f = fixture();
  await f.queue.enqueue(f.session, payload());
  const id = f.queue.snapshot(f.session).queue[0].id;
  await Promise.all([
    f.queue.syncAll(f.session, f.session!.token),
    f.queue.retryItem(f.session, id, f.session!.token),
  ]);
  assert.equal(f.calls.length, 1);
});

test("payload/media are copied at capture, corrupt storage is preserved and rejected", async () => {
  const f = fixture();
  const original = payload();
  const enqueuing = f.queue.enqueue(f.session, original);
  original.pendingPhotos[0].uri = "file:///other.jpg";
  await enqueuing;
  assert.equal((f.queue.snapshot(f.session).queue[0].payload.pendingPhotos as any)[0].uri, "file:///officer-a/photo.jpg");
  const raw = '{"version":2,"items":[{"ownerUserId":11,"mediaOwnerUserId":22}],"lastSync":{}}';
  f.data.set("@pod_queue:v2", raw);
  const restored = f.create();
  await assert.rejects(restored.initialize(), /invalid/);
  assert.equal(f.data.get("@pod_queue:v2"), raw);
});
