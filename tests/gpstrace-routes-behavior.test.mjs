import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
const bundle = await build({
  entryPoints: [resolve("artifacts/api-server/src/routes/gpstrace.ts")],
  bundle: true, platform: "node", format: "esm", write: false,
  define: { "process.env": JSON.stringify({ GPS_TRACE_TOKEN: "test-only-token" }) },
  plugins: [{
    name: "route-test-io",
    setup(build) {
      build.onResolve({ filter: /^express$/ }, () => ({ path: "express", namespace: "test-io" }));
      build.onResolve({ filter: /\/(supabase|logger|auth|audit)\.js$/ }, args => ({ path: args.path, namespace: "test-io" }));
      build.onLoad({ filter: /./, namespace: "test-io" }, args => {
        let contents;
        if (args.path === "express") contents = `export function Router(){
          const routes=[]; const router={routes};
          for(const method of ['get','post','delete'])router[method]=(path,...handlers)=>{routes.push({method,path,handlers});return router;};
          return router; }`;
        else if (args.path.includes("supabase")) contents = "export const supa={from(...args){return globalThis.__routeDb.from(...args)}};";
        else if (args.path.endsWith("/auth.js")) contents = "export const requireAnyAuth=(req,res,next)=>next(); export const requireRoleIfJwt=()=>requireAnyAuth;";
        else if (args.path.endsWith("/audit.js")) contents = "export async function logAudit(){}";
        else contents = "export const logger={info(){},warn(){},error(){}};";
        return { contents, loader: "js" };
      });
    },
  }],
});
const router = (await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`)).default;
const vehicles = [{ id: 1, gps_device_id: "101", last_ping: new Date().toISOString() },
  { id: 2, gps_device_id: "202", last_ping: new Date().toISOString() }];

function database({ profileDistrict = 2, insertError = null } = {}) {
  const calls = [];
  return { calls, from(table) {
    const call = { table, filters: [], columns: "", inserted: null, updated: null };
    calls.push(call);
    const chain = {
      select(columns) { call.columns = columns; return chain; },
      eq(key, value) { call.filters.push([key, value]); return chain; },
      in() { return chain; }, not() { return chain; }, neq() { return chain; },
      lte() { return chain; }, order() { return chain; }, limit() { return chain; },
      maybeSingle() { return chain; },
      insert(value) { call.inserted = value; return chain; },
      update(value) { call.updated = value; return chain; },
      then(done, rejected) {
        let data = null, error = null;
        if (table === "profiles") data = { role: "DistrictCoordinator", district_id: profileDistrict };
        else if (table === "users") throw new Error("Legacy district lookup must not be used");
        else if (table === "vehicles") data = vehicles;
        else if (table === "dispatches") data = [
          { vehicle_id: 1, field_officer_id: 10, campaign_id: 11 },
          { vehicle_id: 2, field_officer_id: 20, campaign_id: 22 },
        ];
        else if (table === "campaigns") {
          const district = call.filters.find(([key]) => key === "district_id")?.[1];
          data = district === 2 ? [{ id: 22 }] : [{ id: 11 }];
        } else if (table === "gps_track" && call.inserted) error = insertError;
        else if (table !== "gps_track") throw new Error(`Unexpected table ${table}`);
        return Promise.resolve({ data, error }).then(done, rejected);
      },
    };
    return chain;
  } };
}

async function request(path, db, { future = false } = {}) {
  const originalFetch = globalThis.fetch;
  globalThis.__routeDb = db;
  globalThis.fetch = async url => ({ ok: true, json: async () => String(url).endsWith("/provider/units")
    ? [{ id: 101, name: "District 1" }, { id: 202, name: "District 2" }]
    : {
      "position.latitude": { value: 8.5, ts: Math.floor(Date.now() / 1000) + (future ? 3600 : -60) },
      "position.longitude": { value: -12.5 },
    } });
  let status = 200, body;
  const res = { status(code) { status = code; return res; }, json(value) { body = value; return res; } };
  // Exercise the real endpoint handler and shared requester/sync code. Auth
  // middleware is isolated because this suite does not mint live credentials.
  const handler = router.routes.find(route => route.path === path).handlers.at(-1);
  try {
    await handler({ supabaseUser: { id: "profile", email: "moved@example.test", role: "Admin" } }, res);
    return { status, body };
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__routeDb;
  }
}

test("device endpoint scopes fresh and cached tracker payloads using the current profile", async () => {
  let db = database();
  let response = await request("/api/gpstrace/devices", db);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.vehicles.map(v => v.id), [2]);
  assert.deepEqual(response.body.devices.map(v => v.deviceId), ["202"]);
  assert.ok(db.calls.some(c => c.table === "profiles"));
  assert.ok(!db.calls.some(c => c.table === "users"));
  // Same cached fleet payload, but the profile has moved districts again.
  db = database({ profileDistrict: 1 });
  response = await request("/api/gpstrace/devices", db);
  assert.deepEqual(response.body.vehicles.map(v => v.id), [1]);
  assert.deepEqual(response.body.devices.map(v => v.deviceId), ["101"]);
});

test("manual sync rejects future telemetry without writing history or fleet position", async () => {
  const db = database();
  const response = await request("/api/gpstrace/sync", db, { future: true });
  assert.equal(response.status, 502);
  assert.match(response.body.error, /future/);
  assert.ok(db.calls.every(c => !c.inserted && !c.updated));
});

test("manual sync reports a failed history insert rather than publishing an orphan position", async () => {
  const db = database({ insertError: { message: "hardware trigger rejected position" } });
  const response = await request("/api/gpstrace/sync", db);
  assert.equal(response.status, 502);
  assert.match(response.body.error, /could not be saved/);
  assert.ok(db.calls.some(c => c.table === "gps_track" && c.inserted?.source === "hardware"));
  assert.ok(db.calls.every(c => !c.updated));
});

test("successful manual sync uses hardware-only history and never directly writes fleet state", async () => {
  const db = database();
  const response = await request("/api/gpstrace/sync", db);
  assert.equal(response.status, 200);
  assert.equal(response.body.synced, 2);
  assert.equal(response.body.linked, 2);
  assert.ok(db.calls.every(c => !c.updated));
});
