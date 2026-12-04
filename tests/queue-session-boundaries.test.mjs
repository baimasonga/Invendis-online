import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");

async function loadModule(entry, mocks) {
  const result = await build({
    entryPoints: [resolve(entry)], bundle: true, platform: "node", format: "esm", write: false,
    jsx: "transform",
    plugins: [{
      name: "boundary-test-io",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args =>
          Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: "test" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "test" }, args => ({ contents: mocks[args.path], loader: "js" }));
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}

const api = await loadModule("artifacts/field-app/lib/api.ts", {
  "@react-native-async-storage/async-storage": "export default {};",
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const mediaPayload = {
  farmerId: 1, dispatchId: 2,
  pendingPhotos: [
    { uri: "file:///delivery-one", index: 0, label: "One" },
    { uri: "file:///delivery-two", index: 1, label: "Two" },
  ],
  pendingFacePhotoUri: "file:///face",
};

test("unreadable or empty local photos cannot be uploaded as delivery evidence", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const empty of [false, true]) {
      const calls = [];
      globalThis.fetch = async url => {
        calls.push(String(url));
        return { ok: empty, blob: async () => new Blob([]) };
      };
      await assert.rejects(api.uploadPhotoToS3("https://s3.test/upload", "file:///missing"), /Could not read|empty/);
      assert.deepEqual(calls, ["file:///missing"]);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("malformed pending photos fail instead of silently submitting without evidence", async () => {
  await assert.rejects(api.prepareQueuedPodMedia("owner-token", {
    farmerId: 1, dispatchId: 2, pendingPhotos: [{ index: 0 }],
  }), /saved delivery photo is invalid/);
});

for (const interruptAt of ["presign", "blob", "put", "face-presign", "face-put", "compare"]) {
  test(`real media preparation stops after an account switch at ${interruptAt}`, async () => {
    const originalFetch = globalThis.fetch;
    let active = true;
    const calls = [];
    const guard = () => { if (!active) throw new Error("Account changed"); };
    globalThis.fetch = async (url, options) => {
      const path = String(url);
      const face = path.includes("/face/");
      let step;
      if (path.includes("/photo-upload-url")) step = "presign";
      else if (path.includes("/face/upload-url")) step = "face-presign";
      else if (path.includes("/face/compare")) step = "compare";
      else if (options?.method === "PUT") step = path.includes("face") ? "face-put" : "put";
      else step = "local";
      calls.push(step);
      if (step === interruptAt) active = false;
      return {
        ok: true,
        json: async () => {
          if (step === "compare") return { verificationToken: "face-proof" };
          return { uploadUrl: face ? "https://s3.test/face" : "https://s3.test/photo", key: face ? "face-key" : "photo-key" };
        },
        blob: async () => {
          calls.push("blob");
          if (interruptAt === "blob") active = false;
          return new Blob(["photo"]);
        },
      };
    };
    try {
      await assert.rejects(api.prepareQueuedPodMedia("owner-token", mediaPayload, guard), /Account changed/);
      assert.equal(calls.at(-1), interruptAt);
    } finally { globalThis.fetch = originalFetch; }
  });
}

test("successful media preparation strips local URIs and uses only the captured session token", async () => {
  const originalFetch = globalThis.fetch;
  const tokens = [];
  let nextKey = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes("/api/")) tokens.push(options.headers.Authorization);
    return {
      ok: true, blob: async () => new Blob(["photo"]),
      json: async () => String(url).includes("/compare") ? { verificationToken: "face-proof" }
        : { uploadUrl: "https://s3.test/upload", key: `key-${++nextKey}` },
    };
  };
  try {
    const prepared = await api.prepareQueuedPodMedia("owner-token", mediaPayload, () => {});
    assert.deepEqual(prepared.photoKeys, ["key-1", "key-2"]);
    assert.equal(prepared.facePhotoKey, "key-3");
    assert.equal(prepared.faceVerificationToken, "face-proof");
    assert.equal("pendingPhotos" in prepared, false);
    assert.equal("pendingFacePhotoUri" in prepared, false);
    assert.ok(tokens.every(token => token === "Bearer owner-token"));
    assert.equal(mediaPayload.pendingPhotos.length, 2);
  } finally { globalThis.fetch = originalFetch; }
});

// Run the actual auth provider with a minimal hook driver; network and storage
// are controlled, while session transitions and logout cleanup are production code.
const auth = await loadModule("artifacts/field-app/context/AuthContext.tsx", {
  react: `
    export const useState = initial => globalThis.__authHooks.state(initial);
    export const useRef = initial => globalThis.__authHooks.ref(initial);
    export const useEffect = fn => globalThis.__authHooks.effect(fn);
    export const createContext = value => ({ Provider: "provider", value });
    export const useContext = context => context.value;
    export default { createElement: (type, props) => ({ type, props }) };
  `,
  "@react-native-async-storage/async-storage": "export default { getItem: (...a) => globalThis.__authStorage.getItem(...a), setItem: (...a) => globalThis.__authStorage.setItem(...a), removeItem: (...a) => globalThis.__authStorage.removeItem(...a), getAllKeys: (...a) => globalThis.__authStorage.getAllKeys(...a), multiRemove: (...a) => globalThis.__authStorage.multiRemove(...a) };",
  "@/lib/api": "export const setUnauthorizedHandler = handler => { globalThis.__authUnauthorized = handler; };",
  "@/lib/dispatch-cache": 'export const DISPATCH_CACHE_PREFIX = "@dispatch_cache:";',
});

const user = id => ({ id, username: `officer-${id}`, fullName: `Officer ${id}`, email: `officer-${id}@example.test`, role: "FieldOfficer", districtId: null });
const loginResponse = id => ({ user: user(id), token: `token-${id}` });
const response = data => ({ ok: true, status: 200, json: async () => data });

function authHarness(stored) {
  const values = [], effects = [];
  let cursor = 0;
  const data = new Map(Object.entries(stored ?? {}));
  globalThis.__authStorage = {
    async getItem(key) { return data.get(key) ?? null; },
    async setItem(key, value) { data.set(key, value); },
    async removeItem(key) { data.delete(key); },
    async getAllKeys() { return [...data.keys()]; },
    async multiRemove(keys) { for (const key of keys) data.delete(key); },
  };
  globalThis.__authHooks = {
    state(initial) {
      const index = cursor++;
      if (!(index in values)) values[index] = typeof initial === "function" ? initial() : initial;
      return [values[index], next => { values[index] = typeof next === "function" ? next(values[index]) : next; }];
    },
    ref(initial) {
      const index = cursor++;
      if (!(index in values)) values[index] = { current: initial };
      return values[index];
    },
    effect(fn) {
      const index = cursor++;
      if (!(index in values)) { values[index] = true; effects.push(fn); }
    },
  };
  function render() { cursor = 0; return auth.AuthProvider({ children: null }).props.value; }
  render();
  for (const effect of effects) effect();
  return { render, data };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("actual sign-out invalidates sessions immediately and retains queued payload/media references", async () => {
  const originalFetch = globalThis.fetch;
  const originalDomain = process.env.EXPO_PUBLIC_DOMAIN;
  process.env.EXPO_PUBLIC_DOMAIN = "example.test";
  globalThis.fetch = async () => response(loginResponse(11));
  try {
    const queue = '{"items":[{"pendingFacePhotoUri":"file:///face"}]}';
    const h = authHarness({ "@pod_queue:v2": queue, "@pod_queue": "legacy", "@offline_dispatch_pack:old": "pack" });
    await settle();
    await h.render().login("a", "password");
    const active = h.render();
    assert.equal(active.getSession().userId, 11);
    const logout = active.logout();
    assert.equal(active.getSession(), null, "in-flight media must stop before async storage operations");
    await logout;
    assert.equal(h.data.get("@pod_queue:v2"), queue);
    assert.equal(h.data.get("@pod_queue"), "legacy");
    assert.equal(h.data.has("@auth"), false);
    assert.equal(h.data.has("@offline_dispatch_pack:old"), false);
    assert.equal(h.render().user, null);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDomain === undefined) delete process.env.EXPO_PUBLIC_DOMAIN; else process.env.EXPO_PUBLIC_DOMAIN = originalDomain;
  }
});

test("late restored-session refresh and unauthorized responses cannot replace or sign out B", async () => {
  const originalFetch = globalThis.fetch;
  const originalDomain = process.env.EXPO_PUBLIC_DOMAIN;
  process.env.EXPO_PUBLIC_DOMAIN = "example.test";
  const refresh = deferred();
  globalThis.fetch = async url => String(url).endsWith("/me") ? refresh.promise : response(loginResponse(22));
  try {
    const h = authHarness({ "@auth": JSON.stringify(loginResponse(11)) });
    await settle();
    assert.equal(h.render().getSession().userId, 11);
    await h.render().logout();
    await h.render().login("b", "password");
    const b = h.render().getSession();
    globalThis.__authUnauthorized("token-11");
    refresh.resolve(response({ ...user(11), isActive: false }));
    await settle();
    assert.equal(h.render().getSession(), b);
    assert.equal(h.render().user.id, 22);
    assert.equal(JSON.parse(h.data.get("@auth")).user.id, 22);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDomain === undefined) delete process.env.EXPO_PUBLIC_DOMAIN; else process.env.EXPO_PUBLIC_DOMAIN = originalDomain;
  }
});

test("sign-out during a pending login prevents that login from restoring a session", async () => {
  const originalFetch = globalThis.fetch;
  const originalDomain = process.env.EXPO_PUBLIC_DOMAIN;
  process.env.EXPO_PUBLIC_DOMAIN = "example.test";
  const login = deferred();
  globalThis.fetch = () => login.promise;
  try {
    const h = authHarness();
    await settle();
    const signingIn = h.render().login("a", "password");
    await settle();
    await h.render().logout();
    login.resolve(response(loginResponse(11)));
    await assert.rejects(signingIn, /interrupted/);
    assert.equal(h.render().getSession(), null);
    assert.equal(h.data.has("@auth"), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDomain === undefined) delete process.env.EXPO_PUBLIC_DOMAIN; else process.env.EXPO_PUBLIC_DOMAIN = originalDomain;
  }
});
