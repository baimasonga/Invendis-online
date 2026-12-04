import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
const built = await build({
  stdin: {
    contents: `export { offlineReadiness } from "./artifacts/field-app/lib/offline-readiness";
      export { useOfflineReadiness } from "./artifacts/field-app/hooks/useOfflineReadiness";`,
    resolveDir: resolve("."),
  },
  bundle: true, platform: "node", format: "esm", write: false, metafile: true,
  plugins: [{
    name: "local-readiness-harness",
    setup(builder) {
      builder.onResolve({ filter: /^(react|react-native|expo-router|@react-native-async-storage\/async-storage)$/ }, args => ({
        path: args.path, namespace: "harness",
      }));
      builder.onLoad({ filter: /.*/, namespace: "harness" }, args => ({
        contents: {
          react: `export const useCallback = cb => cb;
            export const useState = initial => globalThis.harness.useState(initial);`,
          "expo-router": `export const useFocusEffect = cb => { globalThis.harness.focus = cb; };`,
          "react-native": `export const AppState = { addEventListener: (event, cb) => {
            globalThis.harness.resume = cb;
            return { remove: () => { globalThis.harness.resume = null; } };
          } };`,
          "@react-native-async-storage/async-storage": `export default {
            getItem: async key => globalThis.harness.read(key),
          };`,
        }[args.path],
      }));
    },
  }],
});
const { offlineReadiness, useOfflineReadiness } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);
const now = Date.parse("2026-12-04T10:00:00Z");
const hour = 3_600_000;
const credential = (id, hours) => ({
  farmer_id: id, method: "offline_pin", token_hash: "a".repeat(64),
  expires_at: new Date(now + hours * hour).toISOString(),
});
const pack = (credentials = [], assignedFarmerIds = [1]) => ({
  version: 1, dispatchId: 2, generatedAt: new Date(now).toISOString(),
  credentials, assignedFarmerIds,
});

test("readiness distinguishes missing, legacy, incomplete, empty-assignment and ready packs", () => {
  assert.match(offlineReadiness(null, now).label, /pack missing/);
  const legacy = pack([credential(1, 48)]);
  delete legacy.assignedFarmerIds;
  assert.deepEqual(offlineReadiness(legacy, now), { warning: true, label: "Offline: coverage unknown" });
  for (const credentials of [[], [credential(1, -1)], [credential(99, 48)], [{ ...credential(1, 48), token_hash: "" }]]) {
    assert.deepEqual(offlineReadiness(pack(credentials), now), {
      warning: true, label: "Offline: incomplete (0/1 covered)",
    });
  }
  assert.equal(offlineReadiness(pack([], []), now).label, "Offline: no assigned beneficiaries");
  assert.deepEqual(offlineReadiness(pack([credential(1, 48), credential(1, 48)], [1, 1]), now), {
    warning: false, label: "Offline: ready (1/1 covered)",
  });
});

test("24-hour warnings coexist with incomplete and unknown coverage and expire on time", () => {
  const saved = pack([credential(1, 24)]);
  assert.equal(offlineReadiness(saved, now - 1).warning, false);
  assert.match(offlineReadiness(saved, now).label, /expires within 24h/);
  assert.match(offlineReadiness(saved, now + 24 * hour).label, /incomplete \(0\/1 covered\)/);
  assert.match(offlineReadiness(pack([credential(1, 1)], [1, 2]), now).label, /incomplete.*expires within 24h/);
  const legacy = pack([credential(1, 1)]);
  delete legacy.assignedFarmerIds;
  assert.match(offlineReadiness(legacy, now).label, /coverage unknown.*expires within 24h/);
});

test("focus, resume and visible-list clock updates use local storage only and clean up listeners", async () => {
  const originalNow = Date.now;
  const originalInterval = globalThis.setInterval;
  const originalClear = globalThis.clearInterval;
  let clock = now;
  let tick;
  let cleared = false;
  let reads = 0;
  let stored = pack([credential(1, 25)]);
  let readFails = false;
  const states = [];
  let cursor = 0;
  const harness = globalThis.harness = {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], value => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
    },
    async read() {
      reads++;
      if (readFails) throw new Error("Storage inaccessible");
      return stored ? JSON.stringify(stored) : null;
    },
  };
  const render = (session = "test-session") => {
    cursor = 0;
    return useOfflineReadiness([2], session)(2);
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  Date.now = () => clock;
  globalThis.setInterval = cb => { tick = cb; return 1; };
  globalThis.clearInterval = () => { cleared = true; };
  try {
    assert.match(render().label, /checking/);
    let blur = harness.focus();
    await settle();
    assert.equal(render().warning, false);
    clock += hour;
    tick();
    assert.match(render().label, /expires within 24h/);
    assert.equal(reads, 1, "clock updates do not reread or download packs");
    stored = pack([credential(1, 72)]);
    harness.resume("active");
    await settle();
    assert.equal(render().warning, false);
    assert.equal(reads, 2);
    blur();
    assert.equal(harness.resume, null);
    assert.equal(cleared, true);
    stored = null;
    render();
    blur = harness.focus();
    await settle();
    assert.match(render().label, /pack missing/);
    readFails = true;
    harness.resume("active");
    await settle();
    assert.match(render().label, /unreadable/);
    assert.match(render("different-session").label, /checking/, "do not show the previous session's result");
    blur();
    assert.ok(!Object.keys(built.metafile.inputs).some(path => path.endsWith("/api.ts")), "no download API dependency");
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClear;
    delete globalThis.harness;
  }
});

test("readiness action targets detail refresh controls without triggering list downloads", async () => {
  const list = await readFile("artifacts/field-app/app/(tabs)/distributions.tsx", "utf8");
  const detail = await readFile("artifacts/field-app/app/distribution/[id].tsx", "utf8");
  assert.match(list, /pathname: "\/distribution\/\[id\]".*section: "offline"/);
  assert.doesNotMatch(list, /getOfflineDispatchPack/);
  assert.match(detail, /section === "offline"/);
  assert.match(detail, /scrollRef\.current\?\.scrollTo/);
  assert.match(detail, /Refresh offline pack/);
});
