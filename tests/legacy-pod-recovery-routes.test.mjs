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
        contents: "export const supa = { from(table) { return globalThis.__recoveryDb.from(table); } };",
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

function database({ actorRole = "Admin", actorActive = true, auditFailure = false, auditThrow = false, ownerFailure = false } = {}) {
  const audit = [];
  const users = [
    { id: 90, username: "supervisor", full_name: "Supervisor", role: actorRole, is_active: actorActive },
    { id: 11, username: "capturer", full_name: "Capturing officer", role: "FieldOfficer", is_active: true },
    { id: 12, full_name: "Inactive", role: "FieldOfficer", is_active: false },
    { id: 13, full_name: "Viewer", role: "Viewer", is_active: true },
  ];
  return {
    audit,
    from(table) {
      const filters = [];
      let insert;
      const query = {
        select() { return query; }, order() { return query; },
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        in(key, values) { filters.push(row => values.includes(row[key])); return query; },
        maybeSingle() { query.singleResult = true; return query; },
        single() { query.singleResult = true; return query; },
        insert(value) { insert = value; return query; },
        then(resolve, reject) {
          if (table === "audit_logs") {
            if (auditThrow) return Promise.reject(new Error("Database disconnected")).then(resolve, reject);
            if (auditFailure) return Promise.resolve({ error: { message: "Disk full" }, data: null }).then(resolve, reject);
            audit.push(insert);
            return Promise.resolve({ data: { id: 103 }, error: null }).then(resolve, reject);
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
