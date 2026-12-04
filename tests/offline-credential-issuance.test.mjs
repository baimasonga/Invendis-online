import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
const express = require("express");
const bundle = await build({
  stdin: {
    contents: `export { default as router } from "./artifacts/api-server/src/routes/offline-delivery.ts";
      export { signToken } from "./artifacts/api-server/src/lib/auth.ts";
      export { DELIVERABLE_ALLOCATION_STATUSES } from "./artifacts/api-server/src/lib/entitlement-rules.ts";`,
    resolveDir: process.cwd(),
  },
  bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
  // Compile in test-only keys; never read or mutate workspace secrets.
  define: {
    "process.env.SESSION_SECRET": JSON.stringify("issuance-regression-test-session-key-only"),
    "process.env.OFFLINE_VOUCHER_SIGNING_SECRET": JSON.stringify("issuance-regression-test-voucher-key-only"),
  },
  plugins: [{
    name: "offline-issuance-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /\/supabase\.js$/ }, () => ({ path: "database", namespace: "test" }));
      builder.onResolve({ filter: /\/audit\.js$/ }, () => ({ path: "audit", namespace: "test" }));
      builder.onResolve({ filter: /^qrcode$/ }, () => ({ path: "qrcode", namespace: "test" }));
      builder.onLoad({ filter: /./, namespace: "test" }, ({ path }) => ({
        contents: path === "database"
          ? `export const supa = {
              from(table) { return globalThis.__issuanceDb.from(table); },
              rpc(name, args) { return globalThis.__issuanceDb.rpc(name, args); }
            };`
          : path === "audit"
            ? "export async function logAudit(...args) { globalThis.__issuanceDb.audits.push(args); }"
            : `export default { async toDataURL(voucher, options) {
                globalThis.__issuanceDb.qrCalls.push({ voucher, options });
                return "data:image/png;base64," + Buffer.from(voucher).toString("base64");
              } };`,
      }));
    },
  }],
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(require, compiled, compiled.exports);
const { router, signToken, DELIVERABLE_ALLOCATION_STATUSES } = compiled.exports;
const hash = value => createHash("sha256").update(value.trim()).digest("hex");

function database({ beneficiaries = 1205, copies = 2, failOffset = -1, failRpc = false, extras = false } = {}) {
  const allocations = [];
  for (let copy = 0; copy < copies; copy++) {
    for (let i = 1; i <= beneficiaries; i++) {
      allocations.push({
        id: allocations.length + 1, campaign_id: 7, farmer_id: i,
        status: DELIVERABLE_ALLOCATION_STATUSES[(i - 1) % DELIVERABLE_ALLOCATION_STATUSES.length],
        farmers: { id: i, farmer_code: `F-${i}`, first_name: "Test", last_name: `${i}`, beneficiary_type: "individual" },
      });
    }
  }
  if (extras) {
    const base = { ...allocations[0], farmer_id: 90000, farmers: { ...allocations[0].farmers, id: 90000 } };
    allocations.push(
      { ...base, id: 90001, status: "Cancelled" },
      { ...base, id: 90002, status: "Delivered" },
      { ...base, id: 90003, campaign_id: 99 },
      { ...base, id: 90004, farmers: null },
    );
  }
  // Deliberately reverse storage order: the endpoint must request a stable PK order.
  allocations.reverse();
  const db = {
    allocationQueries: [], rpcCalls: [], audits: [], qrCalls: [],
    async rpc(name, args) {
      db.rpcCalls.push({ name, args });
      return { data: failRpc ? null : args.p_proofs.length, error: failRpc ? { message: "Issuance transaction failed" } : null };
    },
    from(table) {
      const filters = [];
      let order, range, single = false;
      const query = {
        select() { return query; },
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        in(key, values) { filters.push(row => values.includes(row[key])); return query; },
        order(key, options) { order = { key, ascending: options?.ascending ?? true }; return query; },
        range(start, end) { range = [start, end]; return query; },
        maybeSingle() { single = true; return query; },
        then(resolve, reject) {
          const tables = {
            users: [{ id: 90, username: "manager", role: "Admin", is_active: true }],
            dispatches: [{ id: 2, campaign_id: 7, vehicle_id: 3, campaigns: {} }],
            allocations,
          };
          assert.ok(table in tables, `Unexpected table: ${table}`);
          if (table === "allocations") {
            db.allocationQueries.push({ order, range });
            if (range?.[0] === failOffset) {
              return Promise.resolve({ data: null, error: { message: "Allocation page unavailable" } }).then(resolve, reject);
            }
          }
          let rows = tables[table].filter(row => filters.every(filter => filter(row)));
          if (order) rows.sort((a, b) => (a[order.key] - b[order.key]) * (order.ascending ? 1 : -1));
          // Match PostgREST's cap, even when no explicit range was requested.
          const [start, end] = range ?? [0, 999];
          rows = rows.slice(start, Math.min(end + 1, start + 1000));
          return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  return db;
}

async function issue(db) {
  globalThis.__issuanceDb = db;
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  try {
    const token = signToken({ userId: 90, username: "manager", role: "Admin" });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/dispatch/2/offline-credentials/issue`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ validDays: 14 }),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    delete globalThis.__issuanceDb;
  }
}

test("issuance covers every beneficiary beyond the row cap, with one QR/PIN pair despite allocation duplicates", async () => {
  const db = database({ extras: true });
  const { status, body } = await issue(db);
  assert.equal(status, 200);
  assert.equal(body.credentials.length, 1205);
  assert.deepEqual(body.credentials.map(row => row.farmerId), Array.from({ length: 1205 }, (_, i) => i + 1));
  assert.equal(db.qrCalls.length, 1205, "duplicate allocations must not generate extra QR codes");
  assert.equal(db.rpcCalls.length, 1, "all proofs must be committed atomically");
  const { name, args } = db.rpcCalls[0];
  assert.equal(name, "issue_offline_verification_proofs");
  assert.equal(args.p_dispatch_id, 2);
  assert.equal(args.p_issued_by, 90);
  assert.equal(args.p_proofs.length, 2410);
  const proofsByFarmer = new Map();
  for (const proof of args.p_proofs) {
    const proofs = proofsByFarmer.get(proof.farmer_id) ?? [];
    proofs.push(proof);
    proofsByFarmer.set(proof.farmer_id, proofs);
  }
  assert.equal(proofsByFarmer.size, 1205);
  for (const credential of body.credentials) {
    assert.match(credential.voucher, /^AVDP1\./);
    assert.match(credential.pin, /^\d{8}$/);
    assert.match(credential.voucherQrDataUrl, /^data:image\/png;base64,/);
    assert.equal(credential.expiresAt, body.expiresAt);
    assert.deepEqual(proofsByFarmer.get(credential.farmerId), [
      { token_hash: hash(credential.voucher), method: "offline_qr", farmer_id: credential.farmerId, expires_at: body.expiresAt },
      { token_hash: hash(credential.pin), method: "offline_pin", farmer_id: credential.farmerId, expires_at: body.expiresAt },
    ]);
  }
  assert.deepEqual(db.allocationQueries.map(query => query.range), [
    [0, 499], [500, 999], [1000, 1499], [1500, 1999], [2000, 2499],
  ]);
  assert.ok(db.allocationQueries.every(query => query.order?.key === "id" && query.order.ascending));
  assert.equal(db.audits.length, 1);
  assert.deepEqual(db.audits[0].at(-1), { count: 1205, expiresAt: body.expiresAt });
});

test("exact-page issuance reads the final empty page and empty campaigns do not issue proofs", async () => {
  for (const beneficiaries of [0, 500, 1000]) {
    const db = database({ beneficiaries, copies: 1 });
    const { status, body } = await issue(db);
    assert.equal(db.allocationQueries.length, beneficiaries / 500 + 1);
    assert.equal(status, beneficiaries ? 200 : 422);
    assert.equal(db.rpcCalls.length, beneficiaries ? 1 : 0);
    assert.equal(db.qrCalls.length, beneficiaries);
    assert.equal(db.audits.length, beneficiaries ? 1 : 0);
    if (beneficiaries) assert.equal(body.credentials.length, beneficiaries);
    else assert.deepEqual(body, { error: "This dispatch has no deliverable beneficiaries" });
  }
});

test("failure on a later allocation page generates no credentials and never replaces existing proofs", async () => {
  for (const failOffset of [0, 500, 1000]) {
    const db = database({ failOffset });
    const { status, body } = await issue(db);
    assert.equal(status, 500);
    assert.deepEqual(body, { error: "Allocation page unavailable" });
    assert.equal(db.rpcCalls.length, 0);
    assert.equal(db.qrCalls.length, 0);
    assert.equal(db.audits.length, 0);
  }
});

test("failed issuance transaction returns an error, not credentials or a success audit", async () => {
  const db = database({ beneficiaries: 2, failRpc: true });
  const { status, body } = await issue(db);
  assert.equal(status, 500);
  assert.deepEqual(body, { error: "Issuance transaction failed" });
  assert.equal(db.rpcCalls.length, 1);
  assert.equal(db.rpcCalls[0].args.p_proofs.length, 4);
  assert.equal(db.audits.length, 0);
});
