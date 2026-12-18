// Builds the editor runtime that the panel's frame runs, and writes it into
// server/runtime-assets.ts, gzipped and base64-encoded.
//
// Why: Paseo bundles a plugin's client code into one script that every app loads, iOS and
// Android included, and it has no way to serve the plugin's own files. So the editor (Muya and
// its dependencies, about 1 MB gzipped) lives in the server code, and the panel asks for it the
// first time it opens, on the web and desktop apps only.
//
// Two changes are made to Muya 0.2.0 while bundling, both checked so that a new version that no
// longer matches fails the build instead of silently losing them:
// - its image loader asks the editor's `resolveImage` option for a URL, because the frame cannot
//   load file:// URLs and the files live on the daemon host;
// - the diagram renderers (Mermaid, Vega, PlantUML) are left out; they are most of Muya's size.
//
// Run `npm run build:runtime` after changing runtime/ or the @muyajs/core version.

import { build } from "esbuild";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const muyaRoot = join(root, "node_modules", "@muyajs", "core");
const muyaVersion = JSON.parse(readFileSync(join(muyaRoot, "package.json"), "utf8")).version;

/** Replaces `from` with `to` in `source`, failing unless it occurs exactly `count` times. */
function patch(source, from, to, count, what) {
  const found = source.split(from).length - 1;
  if (found !== count) {
    throw new Error(`Muya ${muyaVersion}: expected ${count} × ${what}, found ${found}. Update scripts/build-runtime.mjs.`);
  }
  return source.split(from).join(to);
}

const patchMuya = {
  name: "patch-muya",
  setup(context) {
    // Diagram renderers: Muya imports each on demand; answer with a module that refuses.
    context.onResolve({ filter: /\/(plantuml|mermaid\.core|embed)-[\w-]+\.mjs$/ }, (args) => ({
      path: args.path,
      namespace: "diagram-stub",
    }));
    context.onLoad({ filter: /.*/, namespace: "diagram-stub" }, () => ({
      contents:
        'export default { initialize() {}, render() { throw new Error("Diagrams are not included in the Paseo MarkText plugin."); } };',
      loader: "js",
    }));

    context.onLoad({ filter: /@muyajs[\\/]core[\\/]lib[\\/]es[\\/]index\.js$/ }, (args) => {
      let source = readFileSync(args.path, "utf8");
      // The loader is called by the inline renderer, which knows its editor.
      source = patch(source, "gc(i, a).then(", "gc(i, a, this.muya).then(", 1, "image loader call");
      source = patch(
        source,
        "async function gc(e, t = !1) {",
        "async function gc(e, t = !1, m) {\n\tif (m && m.options && typeof m.options.resolveImage === \"function\") e = await m.options.resolveImage(e);",
        1,
        "image loader",
      );
      // Once loaded, an image re-renders (after any edit of its paragraph) with the URL it loaded
      // from, not its file:// address.
      source = patch(
        source,
        "m && ({id: u, isSuccess: d, width: f, height: p} = this.loadImageAsync(r, n.attrs));",
        "m && ({id: u, isSuccess: d, width: f, height: p} = this.loadImageAsync(r, n.attrs), d && this.loadImageMap.get(m)?.url && (m = this.loadImageMap.get(m).url));",
        1,
        "image renderer",
      );
      // Images inside raw HTML blocks go through the same resolver: their local address is kept
      // aside (so the frame does not try file://) and swapped for the resolved URL.
      source = patch(
        source,
        'e.setAttribute("src", t.src);',
        'e.setAttribute(/^file:/i.test(t.src) && typeof this.muya.options.resolveImage === "function" ? "data-local-src" : "src", t.src);',
        1,
        "HTML block image address",
      );
      source = patch(
        source,
        'this.domNode.innerHTML = e.documentElement.querySelector("body").innerHTML;',
        'this.domNode.innerHTML = e.documentElement.querySelector("body").innerHTML;\n\t\t\tfor (const img of this.domNode.querySelectorAll("img[data-local-src]")) this.muya.options.resolveImage(img.getAttribute("data-local-src")).then((url) => { img.src = url; }, () => {});',
        1,
        "HTML block images",
      );
      return { contents: source, loader: "js", resolveDir: dirname(args.path) };
    });
  },
};

const script = await build({
  entryPoints: [join(root, "runtime", "index.ts")],
  bundle: true,
  format: "iife",
  globalName: "MarkTextRuntime",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
  loader: { ".png": "dataurl", ".svg": "dataurl", ".gif": "dataurl", ".jpg": "dataurl" },
  plugins: [patchMuya],
  write: false,
  metafile: true,
  logLevel: "warning",
});

const style = await build({
  entryPoints: [join(muyaRoot, "lib", "core.css")],
  bundle: true,
  minify: true,
  // KaTeX ships each font three ways; browsers that run Paseo all read woff2.
  loader: { ".woff2": "dataurl", ".woff": "empty", ".ttf": "empty", ".png": "dataurl", ".svg": "dataurl" },
  write: false,
  logLevel: "warning",
});

const js = script.outputFiles[0].text;
const css = style.outputFiles[0].text;
const packed = (text) => gzipSync(Buffer.from(text, "utf8"), { level: 9 }).toString("base64");

const output = `// Generated by scripts/build-runtime.mjs from @muyajs/core ${muyaVersion} and runtime/. Do not edit.
// Muya: MIT License, Copyright (c) 2017-present Luo Ran and contributors. See THIRD_PARTY_NOTICES.md.

export const RUNTIME_VERSION = ${JSON.stringify(`${muyaVersion}+${Date.now().toString(36)}`)};
/** The editor script, gzipped, base64. */
export const RUNTIME_JS = ${JSON.stringify(packed(js))};
/** The editor stylesheet, gzipped, base64. */
export const RUNTIME_CSS = ${JSON.stringify(packed(css))};
`;
writeFileSync(join(root, "server", "runtime-assets.ts"), output);

// Third-party notices: every package that ended up in the runtime, with its license.
const packages = new Map();
for (const input of [...Object.keys(script.metafile.inputs), join(muyaRoot, "lib", "core.css")]) {
  const match = /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(input.replace(/^.*?:/, ""));
  if (!match) continue;
  const name = match[1].replace(/\\/g, "/");
  if (packages.has(name)) continue;
  const manifest = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8"));
  const license = typeof manifest.license === "string" ? manifest.license : manifest.license?.type ?? "see package";
  packages.set(name, { version: manifest.version, license, homepage: manifest.homepage ?? "https://github.com/marktext/marktext/tree/main/packages/muya" });
}
// Muya's published build carries its own dependencies inside it; list those too, except the
// diagram renderers left out above.
const muyaDependencies = JSON.parse(readFileSync(join(muyaRoot, "package.json"), "utf8")).dependencies ?? {};
for (const name of Object.keys(muyaDependencies)) {
  if (/^(mermaid|vega|vega-lite|vega-embed|plantuml-encoder)$/.test(name) || packages.has(name)) continue;
  const file = [join(muyaRoot, "node_modules", name, "package.json"), join(root, "node_modules", name, "package.json")].find(existsSync);
  if (!file) continue;
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const license = typeof manifest.license === "string" ? manifest.license : manifest.license?.type ?? "see package";
  const homepage = manifest.homepage ?? (typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url) ?? "";
  packages.set(name, { version: manifest.version, license, homepage });
}
const notices = [...packages]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, { version, license, homepage }]) => `| ${name} | ${version} | ${license} | ${homepage.replace(/^git\+/, "").replace(/\.git$/, "")} |`)
  .join("\n");
writeFileSync(
  join(root, "THIRD_PARTY_NOTICES.md"),
  `# Third-party notices

The editor runtime (\`server/runtime-assets.ts\`, built by \`scripts/build-runtime.mjs\`) bundles
[Muya](https://github.com/marktext/marktext/tree/main/packages/muya), the editor of
[MarkText](https://github.com/marktext/marktext) (MIT License, Copyright (c) 2017-present Luo Ran and
contributors), and the packages below. Their licenses are in each package's distribution on npm.

| Package | Version | License | Source |
| --- | --- | --- | --- |
${notices}
`,
);

const kb = (bytes) => `${Math.round(bytes / 1024)} KB`;
console.log(
  `Muya ${muyaVersion}: script ${kb(js.length)} (${kb(gzipSync(js).length)} gzipped), ` +
    `style ${kb(css.length)} (${kb(gzipSync(css).length)} gzipped); server/runtime-assets.ts ${kb(output.length)}`,
);
