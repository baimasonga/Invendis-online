import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
const bundle = await build({
  entryPoints: [resolve("artifacts/field-app/lib/api.ts")],
  bundle: true, platform: "node", format: "esm", write: false,
  plugins: [{
    name: "in-memory-storage",
    setup(builder) {
      builder.onResolve({ filter: /^@react-native-async-storage\/async-storage$/ }, () => ({ path: "storage", namespace: "test" }));
      builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
        contents: `export default {
          getItem: async key => globalThis.testStorage.get(key) ?? null,
          removeItem: async key => { globalThis.testStorage.delete(key); },
          setItem: async (key, value) => {
            if (globalThis.failStorage) throw new Error("Device storage full");
            globalThis.testStorage.set(key, value);
          },
        };`,
      }));
    },
  }],
});
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("pack download persists a reopenable manifest and credentials; refresh failures do not replace saved credentials", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.testStorage = new Map();
  const packKey = "@offline_dispatch_pack:2";
  const pack = { version: 1, dispatchId: 2, credentials: [], assignedFarmerIds: [1] };
  let failure = null;
  globalThis.fetch = async url => {
    if (failure === "network") throw new Error("No connection");
    const isPack = String(url).endsWith("/offline-pack");
    if (failure === "server" && isPack) return { ok: false, status: 503, json: async () => ({ error: "Credential service unavailable" }) };
    return { ok: true, status: 200, json: async () => isPack ? pack : { id: 2, items: [] } };
  };
  try {
    assert.deepEqual(await api.getOfflineDispatchPack("officer", 2), pack);
    assert.deepEqual(JSON.parse(globalThis.testStorage.get(packKey)), pack);
    assert.equal([...globalThis.testStorage.keys()].some(key => key.startsWith("@dispatch_manifest:v1:")), true);
    for (const [mode, message] of [["network", /Network unavailable/], ["server", /Credential service unavailable/]]) {
      failure = mode;
      await assert.rejects(api.getOfflineDispatchPack("officer", 2), message);
      assert.deepEqual(JSON.parse(globalThis.testStorage.get(packKey)), pack);
    }
    failure = null;
    globalThis.failStorage = true;
    await assert.rejects(api.getOfflineDispatchPack("officer", 2), /Device storage full/);
    assert.deepEqual(JSON.parse(globalThis.testStorage.get(packKey)), pack);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.testStorage;
    delete globalThis.failStorage;
  }
});
