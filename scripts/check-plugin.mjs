// Checks the plugin the way Paseo installs it from Git: a copy without node_modules, compiled by
// Paseo's own plugin compiler (from the @getpaseo/server dev dependency), then both bundles
// evaluated with stand-ins for the host modules.
//
//   npm run check

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const paseoVersion = JSON.parse(readFileSync(join(root, "node_modules/@getpaseo/server/package.json"), "utf8")).version;
const { compileDirectoryPlugin } = await import(
  pathToFileURL(join(root, "node_modules/@getpaseo/server/dist/server/server/plugins/compiler-build.js")).href
);

// 1. Compile a clean copy, as `paseo plugin add git:…` does.
const copy = mkdtempSync(join(tmpdir(), "paseo-marktext-"));
for (const entry of ["paseo-plugin.json", "package.json", "index.client.tsx", "index.server.ts", "client", "server", "shared"]) {
  cpSync(join(root, entry), join(copy, entry), { recursive: true });
}
const { clientBundle, serverBundle } = await compileDirectoryPlugin(copy, paseoVersion);
console.log(`compiled with Paseo ${paseoVersion}: client ${Math.round(clientBundle.length / 1024)} KB, server ${Math.round(serverBundle.length / 1024)} KB`);
assert.ok(!/\bimport\(/.test(clientBundle), "the client bundle must not contain import() (Hermes cannot parse it)");

// 2. The client bundle on iOS registers nothing and touches no DOM; on web it adds the panel.
const reactStub = { useCallback: (f) => f, useEffect() {}, useMemo: (f) => f(), useRef: (v) => ({ current: v }), useState: (v) => [v, () => {}] };
function loadClient(os) {
  const host = {
    "react-native": { Platform: { OS: os }, View() {}, Text() {}, Pressable() {} },
    react: reactStub,
    "react/jsx-runtime": { jsx() {}, jsxs() {}, Fragment: {} },
    "@getpaseo/plugin": {},
    "@getpaseo/plugin/client": new Proxy({}, { get: (_t, key) => (key === "__esModule" ? true : () => {}) }),
    zod: {},
  };
  const factory = new Function(`return ${clientBundle}`)();
  const exported = factory((name) => {
    if (!(name in host)) throw new Error(`unexpected client import ${name}`);
    return host[name];
  });
  const panels = [];
  const contribute = exported.default ?? exported;
  const cleanup = contribute({ addFilePanel: (panel) => (panels.push(panel), () => {}) });
  assert.equal(typeof cleanup, "function");
  return panels;
}
assert.equal(loadClient("ios").length, 0, "no panel on iOS");
const [panel] = loadClient("web");
assert.equal(panel.id, "marktext");
assert.deepEqual(panel.files.extensions, ["md", "markdown"]);
console.log("client: no panel on iOS, one on web, no DOM at load");

// 3. The server bundle: the runtime, and images.
const handlers = new Map();
const nodeRequire = createRequire(import.meta.url);
const serverFactory = new Function(`return ${serverBundle}`)();
const zod = nodeRequire(join(root, "node_modules/zod"));
const plugin = nodeRequire(join(root, "node_modules/@getpaseo/plugin/dist/index.js"));
const server = serverFactory((name) => {
  if (name === "zod") return zod;
  if (name === "@getpaseo/plugin") return plugin;
  return nodeRequire(name);
});
(server.default ?? server)({ handle: (contract, handler) => handlers.set(contract.name, { contract, handler }) });
// Calls go through the contract and Paseo's own rule for what crosses the wire, as in the daemon.
const { assertPluginWireValue } = await import(
  pathToFileURL(join(root, "node_modules/@getpaseo/protocol/dist/binary-frames/index.js")).href
);
const call = async (name, input) => {
  const { contract, handler } = handlers.get(name);
  assertPluginWireValue(input, "input");
  const output = await handler(await contract.input.parseAsync(input), {});
  assertPluginWireValue(output, "output");
  return contract.output.parseAsync(output);
};

const js = await call("marktext.runtime", { part: "js" });
assert.ok(js instanceof Uint8Array && js.length > 100_000);
const { gunzipSync } = await import("node:zlib");
assert.match(gunzipSync(js).toString("utf8"), /MarkTextRuntime/);
assert.ok(gunzipSync(await call("marktext.runtime", { part: "css" })).length > 1000);

const workspace = mkdtempSync(join(tmpdir(), "marktext-ws-"));
mkdirSync(join(workspace, "docs", "images"), { recursive: true });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
writeFileSync(join(workspace, "docs", "images", "a b.png"), png);
const outside = mkdtempSync(join(tmpdir(), "marktext-out-"));
writeFileSync(join(outside, "secret.png"), png);
symlinkSync(join(outside, "secret.png"), join(workspace, "docs", "link.png"));
const doc = join(workspace, "docs", "note.md");
const read = (src) => call("marktext.image.read", { document: doc, root: workspace, src });

assert.equal((await read("file://images/a b.png")).mimeType, "image/png");
assert.equal((await read("file://images/a%20b.png")).base64, png.toString("base64"));
await assert.rejects(read(`file://${join(outside, "secret.png")}`), /outside the workspace/);
await assert.rejects(read("file://link.png"), /outside the workspace/, "a symlink out of the workspace is refused");
await assert.rejects(read("file://../../etc/passwd"), /not found/);

const saved1 = await call("marktext.image.save", { document: doc, mimeType: "image/png", name: "Screen Shot 1.png", base64: png.toString("base64") });
const saved2 = await call("marktext.image.save", { document: doc, mimeType: "image/png", name: "Screen Shot 1.png", base64: png.toString("base64") });
assert.equal(saved1.path, "assets/Screen-Shot-1.png");
assert.equal(saved2.path, "assets/Screen-Shot-1-1.png", "never overwrites");
assert.deepEqual(readFileSync(join(workspace, "docs", "assets", "Screen-Shot-1-1.png")), png);
const unnamed = await call("marktext.image.save", { document: doc, mimeType: "image/jpeg", base64: png.toString("base64") });
assert.match(unnamed.path, /^assets\/note-\d{8}-\d{6}\.jpg$/);
await assert.rejects(call("marktext.image.save", { document: doc, mimeType: "text/html", base64: png.toString("base64") }), /Unsupported/);
await assert.rejects(
  call("marktext.image.save", { document: doc, mimeType: "image/png", name: "../../escape.png", base64: png.toString("base64") }).then((r) => {
    assert.match(r.path, /^assets\/[^/]+$/);
    throw new Error("Unsupported-free");
  }),
  /Unsupported-free/,
);
console.log("server: runtime served; images read inside the workspace only; pasted images saved without overwriting");

for (const folder of [copy, workspace, outside]) rmSync(folder, { recursive: true, force: true });
console.log("all checks passed");
