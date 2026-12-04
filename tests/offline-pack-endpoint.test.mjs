import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
const express = require("express");
const bundle = await build({
  stdin: {
    contents: `export { default as router } from "./artifacts/api-server/src/routes/offline-delivery.ts";
      export { signToken } from "./artifacts/api-server/src/lib/auth.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
  plugins: [{
    name: "offline-pack-database",
    setup(builder) {
      builder.onResolve({ filter: /\/supabase\.js$/ }, () => ({ path: "database", namespace: "test" }));
      builder.onLoad({ filter: /./, namespace: "test" }, () => ({
        contents: "export const supa = { from(table) { return globalThis.__offlinePackDb.from(table); } };",
      }));
    },
  }],
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(require, compiled, compiled.exports);
const { router, signToken } = compiled.exports;

function database({ beneficiaries = 600, failProofOffset = -1, invalidProofs = false } = {}) {
  const allocations = Array.from({ length: beneficiaries }, (_, i) => ({
    id: i + 1, farmer_id: i + 1, campaign_id: 7, status: "Pending",
  }));
  const expires_at = "2099-01-01T00:00:00.000Z";
  const proofs = allocations.flatMap(({ farmer_id }, i) =>
    ["offline_qr", "offline_pin"].map((method, j) => ({
      id: i * 2 + j + 1, farmer_id, token_hash: `hash-${i}-${j}`, method,
      dispatch_id: 2, expires_at, consumed_at: null, revoked_at: null,
    })));
  if (invalidProofs) {
    const base = { ...proofs[0] };
    proofs.push(
      { ...base, id: -6, dispatch_id: 99 },
      { ...base, id: -5, method: "sms_otp" },
      { ...base, id: -4, consumed_at: "2026-01-01T00:00:00Z" },
      { ...base, id: -3, revoked_at: "2026-01-01T00:00:00Z" },
      { ...base, id: -2, expires_at: "2000-01-01T00:00:00Z" },
      { ...base, id: -1, expires_at: null },
    );
  }
  // Deliberately scramble storage order; pagination must specify a unique order.
  proofs.reverse();
  const proofQueries = [];
  return {
    proofQueries,
    from(table) {
      const filters = [];
      let columns, order, range, single = false, cutoff;
      const query = {
        select(value) { columns = value; return query; },
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        in(key, values) { filters.push(row => values.includes(row[key])); return query; },
        is(key, value) { filters.push(row => row[key] === value); return query; },
        gt(key, value) {
          cutoff = value;
          filters.push(row => row[key] != null && row[key] > value);
          return query;
        },
        order(key, options) { order = { key, ascending: options?.ascending ?? true }; return query; },
        range(start, end) { range = [start, end]; return query; },
        maybeSingle() { single = true; return query; },
        then(resolve, reject) {
          const tables = {
            users: [{ id: 90, username: "manager", role: "Admin", is_active: true }],
            dispatches: [{ id: 2, campaign_id: 7, vehicle_id: 3, campaigns: {} }],
            allocations,
            pod_verification_proofs: proofs,
          };
          assert.ok(table in tables, `Unexpected table: ${table}`);
          if (table === "pod_verification_proofs") {
            proofQueries.push({ order, range, cutoff });
            if (range?.[0] === failProofOffset) {
              return Promise.resolve({ data: null, error: { message: "Proof page unavailable" } }).then(resolve, reject);
            }
          }
          let rows = tables[table].filter(row => filters.every(filter => filter(row)));
          if (order) rows.sort((a, b) => (a[order.key] - b[order.key]) * (order.ascending ? 1 : -1));
          // Emulate PostgREST's default 1,000-row response cap.
          const [start, end] = range ?? [0, 999];
          rows = rows.slice(start, Math.min(end + 1, start + 1000));
          if (columns !== "*") rows = rows.map(row =>
            Object.fromEntries(columns.split(",").map(key => [key, row[key]])));
          return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

async function download(db) {
  globalThis.__offlinePackDb = db;
  const app = express();
  app.use(router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  try {
    const token = signToken({ userId: 90, username: "manager", role: "Admin" });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/dispatch/2/offline-pack`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    delete globalThis.__offlinePackDb;
  }
}

test("large offline pack includes QR and PIN for every assigned beneficiary beyond the row cap", async () => {
  const db = database({ invalidProofs: true });
  const { status, body } = await download(db);
  assert.equal(status, 200);
  assert.equal(body.assignedFarmerIds.length, 600);
  assert.equal(body.credentials.length, 1200);
  assert.equal(new Set(body.credentials.map(proof => proof.token_hash)).size, 1200);
  for (const farmerId of body.assignedFarmerIds) {
    assert.deepEqual(body.credentials.filter(proof => proof.farmer_id === farmerId).map(proof => proof.method),
      ["offline_qr", "offline_pin"]);
  }
  assert.deepEqual(db.proofQueries.map(query => query.range), [[0, 499], [500, 999], [1000, 1499]]);
  assert.ok(db.proofQueries.every(query => query.order?.key === "id" && query.order.ascending));
  assert.equal(new Set(db.proofQueries.map(query => query.cutoff)).size, 1);
  assert.ok(Number.isFinite(Date.parse(db.proofQueries[0].cutoff)));
  assert.deepEqual(Object.keys(body.credentials[0]).sort(), ["expires_at", "farmer_id", "method", "token_hash"]);
});

test("exact-page and empty proof results terminate without losing credentials", async () => {
  for (const beneficiaries of [500, 0]) {
    const db = database({ beneficiaries });
    const { status, body } = await download(db);
    assert.equal(status, 200);
    assert.equal(body.credentials.length, beneficiaries * 2);
    assert.equal(db.proofQueries.length, beneficiaries === 500 ? 3 : 1);
  }
});

test("failure on a later proof page returns an error instead of a partial pack", async () => {
  const { status, body } = await download(database({ failProofOffset: 500 }));
  assert.equal(status, 500);
  assert.deepEqual(body, { error: "Proof page unavailable" });
});
