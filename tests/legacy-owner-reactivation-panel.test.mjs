import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// Run the actual panel handlers and conditions, with the same minimal hook
// driver used by the auth boundary tests. Native rendering is checked separately.
const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { build } = require("esbuild");
const mocks = {
  react: `
    export const useState = initial => globalThis.__recoveryPanel.state(initial);
    export const useEffect = (fn,deps) => globalThis.__recoveryPanel.effect(fn,deps);
    export default { Fragment: "Fragment", createElement: (type,props,...children) => ({type,props:props??{},children}) };
  `,
  "react-native": `export const ActivityIndicator="ActivityIndicator", Modal="Modal", ScrollView="ScrollView",
    Switch="Switch", Text="Text", TextInput="TextInput", TouchableOpacity="TouchableOpacity", View="View";`,
  "@/context/AuthContext": "export const useAuth = () => globalThis.__recoveryPanel.auth;",
  "@/context/OfflineQueueContext": "export const useOfflineQueue = () => globalThis.__recoveryPanel.queue;",
  "@/hooks/useColors": "export const useColors = () => ({});",
};
const bundle = await build({
  entryPoints: [resolve("artifacts/field-app/components/LegacyRecoveryPanel.tsx")],
  bundle: true, platform: "node", format: "esm", write: false, jsx: "transform",
  plugins: [{ name: "panel-test", setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks, args.path)
      ? { path: args.path, namespace: "test" } : undefined);
    builder.onLoad({ filter: /.*/, namespace: "test" }, args => ({ contents: mocks[args.path], loader: "js" }));
  } }],
});
const { LegacyRecoveryPanel } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
const settle = () => new Promise(resolve => setImmediate(resolve));
const flatten = tree => Array.isArray(tree) ? tree.flatMap(flatten)
  : tree && typeof tree === "object" ? [tree, ...tree.children.flatMap(flatten)] : [];
const text = node => node == null || typeof node === "boolean" ? "" : typeof node === "object"
  ? (Array.isArray(node) ? node : node.children).map(text).join("") : String(node);

function harness(role = "Admin", imported = false) {
  let cursor = 0;
  const values = [], effects = [], calls = [];
  const session = { userId: 90, token: "supervisor" };
  let active = false;
  const receipt = imported ? { ownerName: "Original officer", ownerUserId: 11,
    auditId: 103, verifiedByUserId: 90, verifiedAt: "2026-09-01T00:00:00Z", evidence: "Original verification" } : null;
  const record = { index: 0, recordJson: '{"payload":{},"status":"pending","createdAt":"2026-09-01"}', receipt };
  const review = () => ({ officers: [{ id: 11, fullName: "Original officer", isActive: active }], records: [record] });
  globalThis.__recoveryPanel = {
    state(initial) {
      const index = cursor++;
      if (!(index in values)) values[index] = initial;
      return [values[index], next => { values[index] = typeof next === "function" ? next(values[index]) : next; }];
    },
    effect(fn, deps) {
      const index = cursor++;
      if (!values[index] || deps.some((dep, i) => dep !== values[index][i])) {
        values[index] = deps; effects.push(fn);
      }
    },
    auth: { user: { role }, session, getSession: () => session },
    queue: {
      async reviewLegacy() { return review(); },
      async reactivateLegacyOwner(...args) {
        calls.push({ operation: "reactivate", args }); active = true;
        return { auditId: 301, ownerUserId: 11 };
      },
      async recoverLegacy(...args) {
        calls.push({ operation: "import", args }); return { ...record.receipt, ownerUserId: 11 };
      },
    },
  };
  const render = () => {
    cursor = 0;
    const tree = LegacyRecoveryPanel();
    for (const effect of effects.splice(0)) effect();
    return tree;
  };
  render(); // mount effect
  const nodes = () => flatten(render());
  const button = label => nodes().find(node => node.type === "TouchableOpacity" && text(node) === label);
  const input = label => nodes().find(node => node.props.accessibilityLabel === label);
  const click = async label => {
    const node = button(label);
    assert.ok(node, `Missing button: ${label}`);
    assert.ok(!node.props.disabled, `Disabled button: ${label}`);
    node.props.onPress(); await settle();
  };
  return { calls, render, nodes, button, input, click };
}

async function verify(h, imported = false) {
  await h.click("Review older deliveries");
  if (!imported) {
    const owner = h.nodes().find(node => node.props.accessibilityRole === "radio");
    owner.props.onPress();
  }
  h.input("Ownership verification evidence").props.onChangeText("Independently checked the original signed capture register.");
  h.input("I independently verified the capturing officer").props.onValueChange(true);
}
async function approveAccess(h) {
  h.input("Account reactivation reason").props.onChangeText("Security review approved restoration of the original account.");
  h.input("I approve restoring normal account access").props.onValueChange(true);
  await h.click("Approve audited account reactivation only");
}

test("Admin panel separates access approval from import and requires renewed ownership confirmation", async () => {
  const h = harness();
  await verify(h);
  assert.equal(h.button("Approve and import for verified officer").props.disabled, true);
  await approveAccess(h);
  assert.deepEqual(h.calls.map(call => call.operation), ["reactivate"]);
  assert.equal(h.calls[0].args[2], 11);
  assert.equal(h.button("Approve and import for verified officer").props.disabled, true);
  h.input("I independently verified the capturing officer").props.onValueChange(true);
  await h.click("Approve and import for verified officer");
  assert.deepEqual(h.calls.map(call => call.operation), ["reactivate", "import"]);
  assert.equal(h.calls[1].args[2], 11);
});

test("Project Manager can review inactive ownership but sees neither an access grant nor an enabled import", async () => {
  const h = harness("ProjectManager");
  await verify(h);
  assert.equal(h.button("Approve audited account reactivation only"), undefined);
  assert.equal(h.button("Approve and import for verified officer").props.disabled, true);
  assert.match(text(h.render()), /Ask an Admin/);
  assert.equal(h.calls.length, 0);
});

test("already imported inactive owner can be reactivated without reassignment or a second import", async () => {
  const h = harness("Admin", true);
  await verify(h, true);
  assert.equal(h.nodes().some(node => node.props.accessibilityRole === "radio"), false);
  assert.match(text(h.render()), /Ownership cannot be changed/);
  await approveAccess(h);
  assert.equal(h.button("Approve and import for verified officer"), undefined);
  assert.deepEqual(h.calls.map(call => call.operation), ["reactivate"]);
  assert.equal(h.calls[0].args[2], 11);
  assert.match(text(h.render()), /existing import stays with its original owner/);
});

test("ordinary officer has no cross-account recovery controls", () => {
  const h = harness("FieldOfficer");
  assert.equal(h.render(), null);
  assert.equal(h.calls.length, 0);
});
