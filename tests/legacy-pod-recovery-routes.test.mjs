import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
const express = require("express");
const bundle = await build({
  stdin: {
    contents: `export { default as router } from "./artifacts/api-server/src/routes/legacy-pod-recovery.ts";
      export { signToken } from "./artifacts/api-server/src/lib/auth.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
  plugins: [{
    name: "recovery-database",
    setup(builder) {
      builder.onResolve({ filter: /\/supabase\.js$/ }, () => ({ path: "database", namespace: "test" }));
      builder.onLoad({ filter: /./, namespace: "test" }, () => ({
        contents: "export const supa = { from(table) { return globalThis.__recoveryDb.from(table); }, rpc(name,args) { return globalThis.__recoveryDb.rpc(name,args); } };",
      }));
    },
  }],
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(require, compiled, compiled.exports);
const { router, signToken } = compiled.exports;
const original = {
  id: "old", status: "pending", createdAt: "2026-09-01T10:00:00Z",
  payload: { dispatchId: 7, farmerId: 8, pendingFacePhotoUri: "file:///saved-face.jpg" },
};
const body = () => ({
  index: 0, recordJson: JSON.stringify(original), ownerUserId: 11,
  evidence: "Verified signed register and confirmed capture directly with officer.", confirmed: true,
});

function database({ actorRole = "Admin", actorActive = true, auditFailure = false, auditThrow = false, ownerFailure = false,
  approvals = [], imports = [], ackError = null, profiles = [] } = {}) {
  const audit = [];
  const users = [
    { id: 90, username: "supervisor", full_name: "Supervisor", role: actorRole, is_active: actorActive },
    { id: 11, username: "capturer", email: "officer@example.test", full_name: "Capturing officer", role: "FieldOfficer", is_active: true },
    { id: 12, email: "inactive@example.test", full_name: "Inactive", role: "FieldOfficer", is_active: false },
    { id: 13, full_name: "Viewer", role: "Viewer", is_active: true },
  ];
  return {
    audit,
    rpcCalls: [],
    async rpc(name, args) {
      this.rpcCalls.push({ name, args });
      return { data: ackError ? null : { audit_id: args.p_audit_id, device_id: args.p_device_id }, error: ackError };
    },
    from(table) {
      const filters = [];
      let insert;
      let start = 0, end = Infinity;
      const query = {
        select() { return query; }, order() { return query; },
        range(a, b) { start = a; end = b; return query; },
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        in(key, values) { filters.push(row => values.includes(row[key])); return query; },
        maybeSingle() { query.singleResult = true; return query; },
        single() { query.singleResult = true; return query; },
        insert(value) { insert = value; return query; },
        then(resolve, reject) {
          if (table === "audit_logs") {
            if (auditThrow) return Promise.reject(new Error("Database disconnected")).then(resolve, reject);
            if (auditFailure) return Promise.resolve({ error: { message: "Disk full" }, data: null }).then(resolve, reject);
            if (!insert) {
              const rows = approvals.filter(row => filters.every(filter => filter(row)));
              return Promise.resolve({ data: rows.slice(start, end + 1), count: rows.length, error: null }).then(resolve, reject);
            }
            audit.push(insert);
            return Promise.resolve({ data: { id: 103 }, error: null }).then(resolve, reject);
          }
          if (table === "legacy_pod_recovery_imports") {
            return Promise.resolve({ data: imports.filter(row => filters.every(filter => filter(row))), error: null }).then(resolve, reject);
          }
          if (table === "profiles") {
            return Promise.resolve({ data: profiles.filter(row => filters.every(filter => filter(row))), error: null }).then(resolve, reject);
          }
          assert.equal(table, "users"); // No dispatch lookup may establish identity.
          const rows = users.filter(row => filters.every(filter => filter(row)));
          const ownerLookup = query.singleResult && rows[0]?.id === 11;
          return Promise.resolve(ownerFailure && ownerLookup
            ? { error: { message: "Unavailable" }, data: null }
            : { data: query.singleResult ? rows[0] ?? null : rows, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

async function request(db, { method = "POST", data = body(), auth = true, path = "/api/pod/legacy-recovery" } = {}) {
  globalThis.__recoveryDb = db;
  const app = express();
  app.use(express.json());
  app.use(router);
  app.use((_error, _req, res, _next) => res.status(500).json({ error: "Server unavailable" }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  try {
    const token = signToken({ userId: 90, username: "supervisor", role: "Admin" });
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { "Content-Type": "application/json", ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
      ...(method === "POST" ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    delete globalThis.__recoveryDb;
  }
}

test("only freshly authorized global supervisors can review or authorize legacy recovery", async () => {
  for (const method of ["GET", "POST"]) {
    const path = `/api/pod/legacy-recovery${method === "GET" ? "/officers" : ""}`;
    assert.equal((await request(database(), { method, path, auth: false })).status, 401);
    for (const actorRole of ["FieldOfficer", "Viewer", "DistrictCoordinator", "WarehouseManager"]) {
      const db = database({ actorRole });
      assert.equal((await request(db, { method, path })).status, 403);
      assert.equal(db.audit.length, 0);
    }
    assert.equal((await request(database({ actorActive: false }), { method, path })).status, 403);
    assert.ok((await request(database({ actorRole: "ProjectManager" }), { method, path })).status < 300);
  }
});

test("server audit binds exact original, verified actor, selected owner, media ownership and evidence", async () => {
  const db = database();
  const result = await request(db, { data: { ...body(), verifiedByUserId: 999, verifiedAt: "forged", auditId: 999 } });
  assert.equal(result.status, 201);
  assert.equal(result.body.auditId, 103);
  assert.equal(result.body.ownerUserId, 11); // Not logged-in user 90.
  assert.equal(result.body.verifiedByUserId, 90);
  assert.notEqual(result.body.verifiedAt, "forged");
  assert.equal(result.body.recordJson, body().recordJson);
  assert.equal(db.audit.length, 1);
  const metadata = JSON.parse(db.audit[0].metadata);
  assert.equal(db.audit[0].user_id, 90);
  assert.equal(db.audit[0].action, "AUTHORIZE_LEGACY_RECOVERY");
  assert.equal(metadata.source, "@pod_queue");
  assert.equal(metadata.mediaOwnerUserId, 11);
  assert.equal(metadata.evidence, body().evidence);
  assert.equal(metadata.recordSha256, createHash("sha256").update(body().recordJson).digest("hex"));
});

test("approval fails closed on audit write failure, thrown database failure or officer verification failure", async () => {
  for (const options of [{ auditFailure: true }, { auditThrow: true }, { ownerFailure: true }]) {
    const db = database(options);
    const result = await request(db);
    assert.ok(result.status >= 500);
    assert.equal(result.body.auditId, undefined);
    assert.equal(db.audit.length, 0);
  }
});

test("explicit confirmation, evidence, an active selected owner and intact unsynced original are mandatory", async () => {
  for (const change of [
    { confirmed: false }, { confirmed: undefined }, { evidence: "assigned" }, { ownerUserId: undefined },
    { ownerUserId: 12 }, { ownerUserId: 13 }, { ownerUserId: 999 },
    { recordJson: "broken" }, { recordJson: "{}" }, { recordJson: "null" },
    { recordJson: JSON.stringify({ ...original, status: "synced" }) },
    { recordJson: JSON.stringify({ ...original, createdAt: null }) },
  ]) {
    const db = database();
    const result = await request(db, { data: { ...body(), ...change } });
    assert.equal(result.status, 400);
    assert.equal(db.audit.length, 0);
  }
});

test("officer review lists active operational users, without using current assignment as a default", async () => {
  const result = await request(database(), { method: "GET", path: "/api/pod/legacy-recovery/officers" });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, [{ id: 90, fullName: "Supervisor" }, { id: 11, fullName: "Capturing officer" }]);
});

test("status is global-supervisor-only and keeps approval, per-device import and confirmed sync distinct", async () => {
  const path = "/api/pod/legacy-recovery/status";
  for (const actorRole of ["FieldOfficer", "DistrictCoordinator", "WarehouseManager", "Viewer"]) {
    assert.equal((await request(database({ actorRole }), { method: "GET", path })).status, 403);
  }
  const approvals = [1, 2, 3].map(id => ({
    id, action: "AUTHORIZE_LEGACY_RECOVERY", user_id: 90, created_at: "2026-09-01T00:00:00Z",
    metadata: JSON.stringify({ ...body(), recordSha256: "abc", ownerName: "Officer" }),
  }));
  const imports = [
    { audit_id: 2, device_id: "device-installation-0001", imported_at: "now", pod_id: null, synced_at: null },
    { audit_id: 3, device_id: "device-installation-0001", imported_at: "now", pod_id: 501, synced_at: "now" },
    { audit_id: 3, device_id: "device-installation-0002", imported_at: "now", pod_id: null, synced_at: null },
  ];
  const db = database({ approvals, imports });
  const result = await request(db, { method: "GET", path });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.map(row => row.status), ["approval_only", "imported", "synced"]);
  assert.equal(result.body.data[2].imports.length, 2);
  assert.equal(result.body.data[0].recordJson, undefined);
  assert.equal(result.body.total, 3);
  const second = await request(db, { method: "GET", path: `${path}?page=2&limit=1` });
  assert.equal(second.body.data[0].auditId, 2);
  assert.equal(second.body.total, 3);
  assert.equal((await request(db, { method: "GET", path: `${path}?limit=1000` })).status, 400);
});

test("acknowledgement binds authenticated actor and delegates durable validation to transaction", async () => {
  const path = "/api/pod/legacy-recovery/acknowledge";
  const data = { auditId: 103, deviceId: "device-installation-0001", podId: 501 };
  const db = database();
  const result = await request(db, { path, data });
  assert.equal(result.status, 200);
  assert.deepEqual(db.rpcCalls, [{ name: "acknowledge_legacy_pod_recovery", args: {
    p_audit_id: 103, p_device_id: data.deviceId, p_actor_id: 90, p_pod_id: 501,
  } }]);
  assert.equal((await request(db, { path, data, auth: false })).status, 401);
  assert.equal((await request(db, { path, data: { ...data, p_actor_id: 11 } })).status, 400);
  for (const [message, status] of [
    ["Forbidden recovery acknowledgement", 403], ["PoD does not match recovery approval", 409],
    ["Import acknowledgement required before sync", 409], ["database disconnected", 503],
  ]) {
    assert.equal((await request(database({ ackError: { message } }), { path, data })).status, status);
  }
});

const reactivationBody = () => ({
  ...body(), ownerUserId: 12, reason: "Approved by account security review to restore personal access.",
  reactivationConfirmed: true,
});
const reactivationPath = "/api/pod/legacy-recovery/reactivate";

test("reactivation requires a currently active Admin, not an ordinary recovery supervisor", async () => {
  for (const actorRole of ["ProjectManager", "DistrictCoordinator", "WarehouseManager", "FieldOfficer", "Viewer"]) {
    const db = database({ actorRole });
    assert.equal((await request(db, { path: reactivationPath, data: reactivationBody() })).status, 403);
    assert.equal(db.rpcCalls.length, 0);
  }
  for (const options of [{ auth: false }, {}]) {
    const db = database({ actorActive: false });
    assert.ok((await request(db, { ...options, path: reactivationPath, data: reactivationBody() })).status >= 401);
    assert.equal(db.rpcCalls.length, 0);
  }
});

test("reactivation binds actor to authenticated Admin and never returns a login token or import receipt", async () => {
  const db = database();
  const result = await request(db, { path: reactivationPath, data: reactivationBody() });
  assert.equal(result.status, 200);
  assert.deepEqual(db.rpcCalls, [{ name: "reactivate_legacy_pod_owner", args: {
    p_actor_id: 90, p_owner_id: 12, p_index: 0, p_record_json: body().recordJson,
    p_evidence: body().evidence, p_reason: reactivationBody().reason,
  } }]);
  assert.equal(result.body.token, undefined);
  assert.equal(result.body.recordJson, undefined);
  assert.equal(db.audit.length, 0); // RPC, not a best-effort audit then update.
  for (const change of [
    { reactivationConfirmed: false }, { confirmed: false }, { reason: "do it" }, { evidence: "assigned" },
    { verifiedByUserId: 11 }, { p_actor_id: 11 }, { recordJson: "{}" },
    { recordJson: JSON.stringify({ ...original, status: "synced" }) },
  ]) {
    const invalid = database();
    assert.equal((await request(invalid, { path: reactivationPath, data: { ...reactivationBody(), ...change } })).status, 400);
    assert.equal(invalid.rpcCalls.length, 0);
  }
  for (const [message, status] of [
    ["Forbidden account reactivation", 403], ["Cannot reactivate: identity mismatch", 409],
    ["Account already active", 409], ["audit failure", 503],
  ]) {
    const result = await request(database({ ackError: { message } }), { path: reactivationPath, data: reactivationBody() });
    assert.equal(result.status, status);
    assert.equal(result.body.auditId, undefined);
  }
});

test("explicit account review lists inactive owners and detects profile-only deactivation", async () => {
  const path = "/api/pod/legacy-recovery/officers?includeInactive=true";
  const db = database({ profiles: [
    { email: "officer@example.test", role: "FieldOfficer", is_active: false },
    { email: "inactive@example.test", role: "FieldOfficer", is_active: true },
  ] });
  const result = await request(db, { method: "GET", path });
  assert.equal(result.status, 200);
  assert.equal(result.body.find(officer => officer.id === 11).isActive, false);
  assert.equal(result.body.find(officer => officer.id === 12).isActive, false);
  assert.equal(result.body.some(officer => officer.id === 13), false);
});
