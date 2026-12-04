import assert from "node:assert/strict";
import test from "node:test";
import { createPodMediaRetention, type PodMediaFiles } from "../artifacts/field-app/lib/owned-pod-media.ts";
import { createOwnedPodQueue, QueueSessionChangedError, type QueueSession } from "../artifacts/field-app/lib/owned-pod-queue.ts";

function fixture() {
  const files = new Map<string, string>([
    ["file:///cache/delivery.jpg", "delivery-photo-bytes"],
    ["file:///cache/face.jpg", "face-photo-bytes"],
  ]);
  const data = new Map<string, string>();
  const deleted: string[] = [];
  const sent: Record<string, unknown>[] = [];
  let session: QueueSession | null = { userId: 11, token: "a" };
  let copyCount = 0;
  let failCopy = 0;
  let failWrite: "before" | "after" | null = null;
  let failDelete = false;
  let failSubmit = false;
  let copyHook = async () => {};
  let submitHook = async () => {};
  const fs: PodMediaFiles = {
    documentDirectory: "file:///documents/",
    async makeDirectoryAsync() {},
    async getInfoAsync(uri) {
      return { exists: files.has(uri), isDirectory: false, size: files.get(uri)?.length };
    },
    async copyAsync({ from, to }) {
      copyCount++;
      if (copyCount === failCopy) throw new Error("Disk full");
      assert.ok(files.has(from));
      files.set(to, files.get(from)!);
      await copyHook();
    },
    async deleteAsync(uri) {
      if (failDelete) throw new Error("Device busy");
      deleted.push(uri);
      files.delete(uri);
    },
  };
  const storage = {
    async getItem(key: string) { return data.get(key) ?? null; },
    async setItem(key: string, value: string) {
      if (failWrite === "before") throw new Error("Storage full");
      data.set(key, value);
      if (failWrite === "after") throw new Error("Result lost");
    },
  };
  const media = createPodMediaRetention(fs);
  const create = () => createOwnedPodQueue(storage, () => session, async (_token, payload, guard) => {
    guard();
    if (failSubmit) throw new Error("Network unavailable");
    // Simulate upload reading every retained photo, not a cache source.
    for (const photo of payload.pendingPhotos as Array<{ uri: string }>) assert.ok(files.has(photo.uri));
    assert.ok(files.has(String(payload.pendingFacePhotoUri)));
    sent.push(payload);
    await submitHook();
  }, () => {}, undefined, media);
  return {
    files, data, deleted, sent, media, fs, storage, create, queue: create(),
    get session() { return session; }, set session(value) { session = value; },
    set failCopy(value: number) { failCopy = value; },
    set failWrite(value: typeof failWrite) { failWrite = value; },
    set failDelete(value: boolean) { failDelete = value; },
    set failSubmit(value: boolean) { failSubmit = value; },
    set copyHook(value: typeof copyHook) { copyHook = value; },
    set submitHook(value: typeof submitHook) { submitHook = value; },
  };
}

function payload() {
  return {
    farmerId: 1, dispatchId: 2, submissionKey: "stable-key",
    photoKeys: ["already-uploaded"],
    pendingPhotos: [{ uri: "file:///cache/delivery.jpg", index: 3, label: "Delivery",
      gps: { latitude: 1, longitude: 2, capturedAt: "2026-12-03T10:00:00Z" } }],
    pendingFacePhotoUri: "file:///cache/face.jpg",
  };
}

function mediaUris(item: { payload: Record<string, unknown> }) {
  return [(item.payload.pendingPhotos as Array<{ uri: string }>)[0].uri, String(item.payload.pendingFacePhotoUri)];
}

test("enqueue atomically retains delivery and face photos; restart and cache eviction cannot lose them", async () => {
  const f = fixture();
  const original = payload();
  await f.queue.enqueue(f.session, original);
  const persisted = JSON.parse(f.data.get("@pod_queue:v2")!).items[0];
  assert.deepEqual(persisted.mediaManifest, { version: 1, files: ["delivery-0.jpg", "face.jpg"] });
  for (const uri of mediaUris(persisted)) {
    assert.ok(uri.startsWith(`file:///documents/pod-media/v1/11/${persisted.id}/`));
    assert.ok(f.files.has(uri));
  }
  assert.equal(original.pendingPhotos[0].uri, "file:///cache/delivery.jpg");
  assert.deepEqual(persisted.payload.pendingPhotos[0].gps, original.pendingPhotos[0].gps);
  assert.deepEqual(persisted.payload.photoKeys, original.photoKeys);
  f.files.delete("file:///cache/delivery.jpg");
  f.files.delete("file:///cache/face.jpg");
  const restart = f.create();
  await restart.initialize();
  await restart.syncAll(f.session, f.session!.token);
  assert.equal(f.sent.length, 1);
  assert.equal(restart.snapshot(f.session).queue.length, 0);
  assert.deepEqual(f.deleted.sort(), mediaUris(persisted).sort());
});

for (const failAt of [1, 2]) {
  test(`copy failure at image ${failAt} never commits a partial delivery or deletes camera sources`, async () => {
    const f = fixture();
    f.failCopy = failAt;
    await assert.rejects(f.queue.enqueue(f.session, payload()), /Disk full/);
    assert.equal(f.data.has("@pod_queue:v2"), false);
    assert.equal(f.queue.snapshot(f.session).queue.length, 0);
    assert.ok(f.files.has("file:///cache/delivery.jpg"));
    assert.ok(f.files.has("file:///cache/face.jpg"));
    assert.deepEqual(f.deleted, []);
  });
}

for (const failure of ["before", "after"] as const) {
  test(`failed manifest write ${failure} commit preserves all possible committed copies`, async () => {
    const f = fixture();
    f.failWrite = failure;
    await assert.rejects(f.queue.enqueue(f.session, payload()), /Storage full|Result lost/);
    assert.deepEqual(f.deleted, []);
    f.failWrite = null;
    const restart = f.create();
    await restart.initialize();
    assert.equal(restart.snapshot(f.session).queue.length, failure === "before" ? 0 : 1);
    if (failure === "after") {
      for (const uri of mediaUris(restart.snapshot(f.session).queue[0])) assert.ok(f.files.has(uri));
    }
  });
}

test("failed submission retains media across restarts and owner deletion cannot affect another officer", async () => {
  const f = fixture();
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  const aItem = f.queue.snapshot(a).queue[0];
  f.failSubmit = true;
  await f.queue.syncAll(a, a.token);
  const restart = f.create();
  await restart.initialize();
  for (const uri of mediaUris(aItem)) assert.ok(f.files.has(uri));
  f.session = { userId: 22, token: "b" };
  await restart.enqueue(f.session, payload());
  const bItem = restart.snapshot(f.session).queue[0];
  await restart.remove(f.session, aItem.id);
  assert.deepEqual(f.deleted, []);
  await restart.remove(f.session, bItem.id);
  for (const uri of mediaUris(aItem)) assert.ok(f.files.has(uri));
  for (const uri of mediaUris(bItem)) assert.ok(!f.files.has(uri));
  assert.ok(f.files.has("file:///cache/delivery.jpg"));
});

test("successful sync cleans only that delivery, retaining the other officer's unsynced media", async () => {
  const f = fixture();
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  const aItem = f.queue.snapshot(a).queue[0];
  f.session = { userId: 22, token: "b" };
  await f.queue.enqueue(f.session, payload());
  await f.queue.syncAll(f.session, f.session.token);
  for (const uri of mediaUris(aItem)) assert.ok(f.files.has(uri));
  assert.ok(f.deleted.every(uri => uri.includes("/22/")));
});

test("failed cleanup is durably retried on restart without resubmitting", async () => {
  const f = fixture();
  await f.queue.enqueue(f.session, payload());
  const item = f.queue.snapshot(f.session).queue[0];
  f.failDelete = true;
  await f.queue.syncAll(f.session, f.session!.token);
  assert.equal(f.queue.snapshot(f.session).queue.length, 0);
  assert.equal(JSON.parse(f.data.get("@pod_queue:v2")!).mediaCleanup.length, 1);
  for (const uri of mediaUris(item)) assert.ok(f.files.has(uri));
  f.failDelete = false;
  const restart = f.create();
  await restart.initialize();
  assert.equal(f.sent.length, 1);
  for (const uri of mediaUris(item)) assert.ok(!f.files.has(uri));
  assert.deepEqual(JSON.parse(f.data.get("@pod_queue:v2")!).mediaCleanup, []);
});

test("an unconfirmed request or failed acknowledgement checkpoint never authorizes cleanup", async () => {
  const f = fixture();
  await f.queue.enqueue(f.session, payload());
  const item = f.queue.snapshot(f.session).queue[0];
  f.submitHook = async () => { f.failWrite = "before"; };
  await assert.rejects(f.queue.syncAll(f.session, f.session!.token), /Storage full/);
  for (const uri of mediaUris(item)) assert.ok(f.files.has(uri));
  assert.deepEqual(f.deleted, []);
});

test("account switch during copy cannot enqueue and never deletes either account's media", async () => {
  const f = fixture();
  const a = f.session!;
  f.copyHook = async () => { f.session = { userId: 22, token: "b" }; };
  await assert.rejects(f.queue.enqueue(a, payload()), QueueSessionChangedError);
  assert.equal(f.data.has("@pod_queue:v2"), false);
  assert.deepEqual(f.deleted, []);
});

test("missing, empty, partial and malformed media fail explicitly instead of saving broken evidence", async () => {
  for (const mode of ["missing", "empty", "partial", "invalid"] as const) {
    const f = fixture();
    const p = payload();
    if (mode === "missing") f.files.delete(p.pendingFacePhotoUri);
    if (mode === "empty") f.files.set(p.pendingFacePhotoUri, "");
    if (mode === "partial") f.copyHook = async () => {
      for (const uri of f.files.keys()) if (uri.includes("/documents/")) f.files.set(uri, "x");
    };
    if (mode === "invalid") p.pendingPhotos[0].uri = "https://untrusted.test/photo";
    await assert.rejects(f.queue.enqueue(f.session, p), /missing|empty|incomplete|invalid/);
    assert.equal(f.data.has("@pod_queue:v2"), false);
  }
});

test("missing retained files stop submission and preserve the delivery for recovery", async () => {
  const f = fixture();
  await f.queue.enqueue(f.session, payload());
  const item = f.queue.snapshot(f.session).queue[0];
  f.files.delete(mediaUris(item)[0]);
  const result = await f.queue.syncAll(f.session, f.session!.token);
  assert.equal(result.failed, 1);
  assert.equal(f.sent.length, 0);
  assert.equal(f.queue.snapshot(f.session).queue.length, 1);
  assert.deepEqual(f.deleted, []);
});

test("cleanup rejects path traversal and never sweeps unknown or legacy files", async () => {
  const f = fixture();
  await assert.rejects(f.media.remove(11, "id", { version: 1, files: ["../22/face.jpg"] }), /invalid/);
  await assert.rejects(f.media.remove(11, "../22", { version: 1, files: ["face.jpg"] }), /ownership/);
  assert.deepEqual(f.deleted, []);
});

test("clearing failed items deletes only the active owner's failed photos", async () => {
  const f = fixture();
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  const aItem = f.queue.snapshot(a).queue[0];
  f.failSubmit = true;
  for (let i = 0; i < 3; i++) await f.queue.syncAll(a, a.token);
  f.session = { userId: 22, token: "b" };
  await f.queue.enqueue(f.session, payload());
  const bItem = f.queue.snapshot(f.session).queue[0];
  for (let i = 0; i < 3; i++) await f.queue.syncAll(f.session, f.session.token);
  await f.queue.remove(f.session);
  for (const uri of mediaUris(bItem)) assert.ok(!f.files.has(uri));
  for (const uri of mediaUris(aItem)) assert.ok(f.files.has(uri));
  assert.ok(f.deleted.every(uri => uri.includes("/22/")));
});

test("old owned records are copied before submission and their original source files are never deleted", async () => {
  const f = fixture();
  f.data.set("@pod_queue:v2", JSON.stringify({
    version: 2, lastSync: {}, items: [{
      id: "legacy-recovery:10", ownerUserId: 11, mediaOwnerUserId: 11,
      payload: payload(), createdAt: new Date().toISOString(), status: "pending",
    }],
  }));
  f.submitHook = async () => {
    const persisted = JSON.parse(f.data.get("@pod_queue:v2")!);
    assert.deepEqual(persisted.items[0].mediaManifest.files, ["delivery-0.jpg", "face.jpg"]);
  };
  await f.queue.syncAll(f.session, f.session!.token);
  assert.equal(f.sent.length, 1);
  assert.ok(f.files.has("file:///cache/delivery.jpg"));
  assert.ok(f.files.has("file:///cache/face.jpg"));
  assert.ok(f.deleted.every(uri => uri.includes("/documents/")));
});

test("failed owner deletion checkpoint preserves all delivery photos", async () => {
  const f = fixture();
  await f.queue.enqueue(f.session, payload());
  const item = f.queue.snapshot(f.session).queue[0];
  f.failWrite = "before";
  await assert.rejects(f.queue.remove(f.session, item.id), /Storage full/);
  for (const uri of mediaUris(item)) assert.ok(f.files.has(uri));
  assert.deepEqual(f.deleted, []);
});

test("confirmed submission after sign-out retires the original owner's media only", async () => {
  const f = fixture();
  const a = f.session!;
  await f.queue.enqueue(a, payload());
  const item = f.queue.snapshot(a).queue[0];
  f.submitHook = async () => { f.session = { userId: 22, token: "b" }; };
  await assert.rejects(f.queue.syncAll(a, a.token), QueueSessionChangedError);
  for (const uri of mediaUris(item)) assert.ok(!f.files.has(uri));
  assert.equal(JSON.parse(f.data.get("@pod_queue:v2")!).items.length, 0);
});

test("no configured filesystem fails closed for local media but allows media-free deliveries", async () => {
  const f = fixture();
  const queue = createOwnedPodQueue(f.storage, () => f.session, async () => {});
  await assert.rejects(queue.enqueue(f.session, payload()), /Durable photo storage/);
  await queue.enqueue(f.session, { farmerId: 1, dispatchId: 2 });
  assert.equal(queue.snapshot(f.session).queue.length, 1);
});
