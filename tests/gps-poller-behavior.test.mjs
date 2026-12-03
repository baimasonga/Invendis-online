import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
// Bundle the actual poller with in-memory I/O, never with live credentials or a
// live Supabase client. The ingestion and control flow are the production code.
const bundle = await build({
  entryPoints: [resolve("artifacts/api-server/src/lib/gpstrace.ts")],
  bundle: true, platform: "node", format: "esm", write: false,
  define: { "process.env": JSON.stringify({ GPS_TRACE_TOKEN: "unit-test-token" }) },
  plugins: [{
    name: "isolated-poller-io",
    setup(build) {
      build.onResolve({ filter: /\/(supabase|logger)\.js$/ }, args => ({ path: args.path, namespace: "test-io" }));
      build.onLoad({ filter: /./, namespace: "test-io" }, args => ({
        contents: args.path.includes("supabase")
          ? "export const supa={from(...args){return globalThis.__pollerDatabase.from(...args)}};"
          : "export const logger={info(){},warn(){},error(){}};",
        loader: "js",
      }));
    },
  }],
});
const { syncAllVehicles } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

function fakeDatabase({ watermark = null, failWatermark = false } = {}) {
  const queries = [];
  const inserted = [];
  return {
    queries, inserted,
    from(table) {
      const query = { table, filters: [], columns: "", insert: null };
      queries.push(query);
      const chain = {
        select(value) { query.columns = value; return chain; },
        not() { return chain; }, neq() { return chain; },
        eq(key, value) { query.filters.push([key, value]); return chain; },
        lte() { return chain; }, order() { return chain; }, limit() { return chain; },
        maybeSingle() { return chain; },
        insert(value) { query.insert = value; inserted.push(value); return chain; },
        then(done, reject) {
          let response;
          if (table === "vehicles") {
            response = { data: [{ id: 7, gps_device_id: "123", last_ping: new Date().toISOString() }], error: null };
          } else if (table === "gps_track" && query.insert) {
            response = { error: null };
          } else if (table === "gps_track") {
            response = { data: watermark ? { recorded_at: watermark } : null,
              error: failWatermark ? { message: "store unavailable" } : null };
          } else throw new Error(`Unexpected table access ${table}`);
          return Promise.resolve(response).then(done, reject);
        },
      };
      return chain;
    },
  };
}

async function runPoller(db, ts) {
  const savedFetch = globalThis.fetch;
  globalThis.__pollerDatabase = db;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    "position.latitude": { value: 8.5, ts },
    "position.longitude": { value: -12.5, ts },
  }) });
  try {
    const result = await syncAllVehicles();
    await new Promise(resolve => setImmediate(resolve));
    return result;
  } finally {
    globalThis.fetch = savedFetch;
    delete globalThis.__pollerDatabase;
  }
}

test("actual poller ingests delayed hardware despite a newer phone timestamp", async () => {
  const ts = Math.floor(Date.now() / 1000) - 90;
  const db = fakeDatabase({ watermark: new Date((ts - 30) * 1000).toISOString() });
  assert.equal((await runPoller(db, ts)).synced, 1);
  assert.equal(db.inserted[0].source, "hardware");
  assert.equal(db.inserted[0].recorded_at, new Date(ts * 1000).toISOString());
  assert.ok(db.queries.some(q => q.table === "gps_track"
    && q.filters.some(([key, value]) => key === "source" && value === "hardware")));
  assert.ok(!db.queries.some(q => q.table === "dispatches"));
  assert.ok(!db.queries.some(q => q.table === "vehicles" && q.columns.includes("last_ping")));
});

test("actual poller does not independently promote a stale in-zone point", async () => {
  const db = fakeDatabase();
  assert.equal((await runPoller(db, Math.floor(Date.now() / 1000) - 3600)).synced, 1);
  // A stale point is stored for review; only the database can assess arrival.
  assert.ok(db.queries.every(q => q.table !== "dispatches"));
});

test("actual poller skips duplicate hardware and fails closed on watermark errors", async () => {
  const ts = Math.floor(Date.now() / 1000) - 60;
  for (const db of [
    fakeDatabase({ watermark: new Date(ts * 1000).toISOString() }),
    fakeDatabase({ failWatermark: true }),
  ]) {
    assert.equal((await runPoller(db, ts)).skipped, 1);
    assert.equal(db.inserted.length, 0);
  }
});
