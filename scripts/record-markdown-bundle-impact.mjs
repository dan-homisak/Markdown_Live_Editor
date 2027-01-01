#!/usr/bin/env node
// Inventory actual esbuild inputs and preserve installed license notices.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const metrics = bytes => ({ bytes: bytes.length, gzipBytes: gzipSync(bytes).length, sha256: hash(bytes) });
const common = { absWorkingDir: root, bundle: true, write: false, metafile: true, logLevel: "silent" };
const small = { minifySyntax: true, minifyWhitespace: true };
const definitions = {
  // As in the build, or the sizes are of something that is never shipped.
  webview: { ...common, ...small, entryPoints: ["src/webview/liveEditor.ts"], platform: "browser", format: "iife", target: "es2022", outfile: path.join(root, "media/liveEditor.js") },
  extensionHost: { ...common, entryPoints: ["src/extension.ts"], platform: "node", format: "cjs", target: "node20", external: ["vscode"], sourcemap: true, outfile: path.join(root, "dist/extension.js") },
  diffWorker: { ...common, entryPoints: ["src/host/diffWorker.ts"], platform: "node", format: "cjs", target: "node20", outfile: path.join(root, "dist/diffWorker.js") },
  proofingWorker: { ...common, ...small, entryPoints: ["src/host/proofingWorker.ts"], platform: "node", format: "cjs", target: "node20", outfile: path.join(root, "dist/proofingWorker.js") },
};
const packages = new Map();
/** Packages that a published file brings along inside it, by the comment a bundler left at their code. */
const embedded = new Set();
const bundles = {};
for (const [name, options] of Object.entries(definitions)) {
  const result = await build(options);
  const generated = result.outputFiles.find(output => output.path.endsWith(".js"));
  const disk = await readFile(options.outfile);
  bundles[name] = { ...metrics(generated.contents), diskMatchesGenerated: hash(disk) === hash(generated.contents),
    sourceMapBytes: result.outputFiles.find(output => output.path.endsWith(".map"))?.contents.length ?? 0 };
  for (const output of Object.values(result.metafile.outputs)) {
    for (const [input, contribution] of Object.entries(output.inputs)) {
      const normalized = input.replaceAll("\\", "/");
      const index = normalized.lastIndexOf("node_modules/");
      if (index < 0) continue;
      const remaining = normalized.slice(index + "node_modules/".length).split("/");
      for (const [, name, version] of (await readFile(path.join(root, normalized), "utf8")).matchAll(/\/node_modules\/\.pnpm\/((?:@[^+/]+\+)?[^@/]+)@([^/_(]+)/g)) embedded.add(`${name.replace("+", "/")} ${version}`);
      const packageName = remaining[0].startsWith("@") ? remaining.slice(0, 2).join("/") : remaining[0];
      const directory = normalized.slice(0, index + "node_modules/".length) + packageName;
      let entry = packages.get(directory);
      if (!entry) {
        const manifest = JSON.parse(await readFile(path.join(root, directory, "package.json"), "utf8"));
        entry = { name: manifest.name, version: manifest.version, license: manifest.license,
          directory, outputContributions: Object.fromEntries(Object.keys(definitions).map(bundle => [bundle, 0])) };
        packages.set(directory, entry);
      }
      entry.outputContributions[name] += contribution.bytesInOutput;
    }
  }
}

const noticesPath = path.join(root, "THIRD_PARTY_NOTICES.md");
let notices = await readFile(noticesPath, "utf8");
notices = notices.replace("# Bundled host parser notices", "# Bundled third-party notices")
  .replace("The extension host bundles these MIT-licensed Lezer parser packages.",
    "This file preserves licenses for third-party packages bundled into the extension host, its two workers or the webview. The inventory is generated from esbuild inputs and installed package license files by `scripts/record-markdown-bundle-impact.mjs`.");
const missingLicenses = [];
for (const entry of [...packages.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
  const directory = path.join(root, entry.directory);
  const files = (await readdir(directory)).filter(file => /^(?:licen[sc]e|notices?)(?:[.-].*)?$/i.test(file)).sort();
  if (!files.length) { missingLicenses.push(`${entry.name}@${entry.version}`); continue; }
  entry.licenseFiles = files.map(file => `${entry.directory}/${file}`);
  const heading = `## ${entry.name} ${entry.version}`;
  const hasHeading = notices.includes(`${heading}\n`) || notices.includes(`${heading}\r\n`);
  const missing = files.filter(file => !hasHeading || /^notices?/i.test(file) &&
    !notices.includes(`Installed license source: \`${entry.directory}/${file}\``));
  if (!missing.length) continue;
  notices += `\n${hasHeading ? `### Additional bundled notices: ${entry.name} ${entry.version}` : heading}\n\n`;
  for (const file of missing) {
    const text = await readFile(path.join(directory, file), "utf8");
    notices += `Installed license source: \`${entry.directory}/${file}\`\n\n${text.trim()}\n\n`;
  }
}
missingLicenses.push(...[...embedded].filter(each => !notices.includes(`### Inside another package: ${each}\n`)));
// The engine's compiled file names the libraries inside it. Their texts are not in its package, so they are added by hand.
const compiled = new Set([...(await readFile(path.join(root, "node_modules/harper.js/dist/harper_wasm_slim_bg.wasm"), "latin1")).matchAll(/registry\/src\/[^/]+\/([A-Za-z0-9_-]+?)-(\d+\.\d+\.\d+[A-Za-z0-9.+-]*)\//g)].map(([, name, version]) => `${name} ${version}`));
if (!compiled.size) throw new Error("The engine's file names no libraries. Has the way it is built changed?");
missingLicenses.push(...[...compiled].filter(each => !notices.split("\n").some(line => line.startsWith("#### ") && line.split(/: |, /).includes(each))));
if (missingLicenses.length) throw new Error(`Missing installed license files: ${missingLicenses.join(", ")}`);
await writeFile(noticesPath, `${notices.trimEnd()}\n`);

const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
// Compared with the last record made in this checkout: run this before a change and again after it.
const recordPath = path.join(root, "qa/markdown-rendering-bundle-impact.json");
const previous = await readFile(recordPath, "utf8").then(JSON.parse, () => null);
const delta = previous && Object.fromEntries(Object.keys(bundles).map(name => [name, {
  bytes: bundles[name].bytes - (previous.bundles[name]?.bytes ?? 0),
  gzipBytes: bundles[name].gzipBytes - (previous.bundles[name]?.gzipBytes ?? 0) }]));
const baseline = previous && { revision: previous.revision, recordedAt: previous.recordedAt, bundles: previous.bundles };
const languageRoots = new Set(["@codemirror/lang-javascript", "@codemirror/lang-json", "@codemirror/lang-python", "@codemirror/lang-yaml", "@codemirror/legacy-modes"]);
const inventory = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
const result = {
  recordedAt: new Date().toISOString(),
  revision,
  reproduction: "npm run compile && node scripts/record-markdown-bundle-impact.mjs",
  limitations: ["Sizes describe the current unminified production bundles; gzip is an additional comparison metric, not VSIX compressed-size evidence.",
    "Runtime disabling retains bundled code; it is a recovery behavior, not a download-size reduction.",
    "Package byte contributions use esbuild bytesInOutput; shared runtime glue is not attributed and totals need not equal full bundle bytes.",
    "The difference is against the previous record of this checkout, whatever changed in between; null without one."],
  bundles, baseline, delta,
  newLanguageRoots: inventory.filter(entry => languageRoots.has(entry.name)),
  bundledPackages: inventory,
  embeddedPackages: [...embedded].sort(),
  notices: { path: "THIRD_PARTY_NOTICES.md", packageCount: inventory.length, missingLicenseFiles: missingLicenses },
};
await mkdir(path.join(root, "qa"), { recursive: true });
await writeFile(recordPath, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ bundles, delta, bundledPackages: inventory.length,
  newLanguageRoots: result.newLanguageRoots.map(entry => `${entry.name}@${entry.version}`) }, null, 2));
