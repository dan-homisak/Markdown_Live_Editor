// Runs the host checks that are gates and reports them together. Without a window several run at once.
//   node scripts/host-checks.mjs [name ...] [--desktop] [--screen=mac|4k|all] [--jobs=3]
// Each check's whole output goes to host-<name>.log in qa/, or in qa/<screen>/. Compile first.
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scripts = path.dirname(fileURLToPath(import.meta.url)), qa = path.join(scripts, "..", "qa");
// The longest first, so that the last one to start is a short one.
const CHECKS = {
  diff: ["edh-diff-check.mjs"],
  titles: ["edh-titles-dates-check.mjs"],
  visual: ["edh-visual-check.mjs"],
  release: ["edh-markdown-release-check.mjs"],
  rendering: ["edh-markdown-rendering-check.mjs"],
  find: ["edh-find-check.mjs"],
  state: ["edh-editor-state-check.mjs"],
  keys: ["edh-visual-check.mjs", "--keyboard-navigation-only"],
  wikilinks: ["edh-wikilink-check.mjs"],
  controls: ["edh-structure-controls-check.mjs"],
  surface: ["edh-editing-surface-check.mjs"],
  toggle: ["edh-toggle-check.mjs"],
  sync: ["edh-save-sync-check.mjs"],
};
const desktop = process.argv.includes("--desktop") || process.env.MLRT_HOST === "desktop";
const names = process.argv.slice(2).filter(argument => !argument.startsWith("--"));
const unknown = names.filter(name => !Object.hasOwn(CHECKS, name));
if (unknown.length) throw new Error(`Unknown check: ${unknown.join(", ")}. Known: ${Object.keys(CHECKS).join(", ")}`);
const asked = Number(process.argv.find(argument => argument.startsWith("--jobs="))?.split("=")[1] ?? Math.max(1, Math.min(3, Math.floor(os.availableParallelism() / 3))));
if (!Number.isInteger(asked) || asked < 1) throw new Error("--jobs takes a whole number from 1.");
const screenArgument = process.argv.find(argument => argument.startsWith("--screen="))?.split("=")[1] ?? "";
if (!["", "mac", "4k", "all"].includes(screenArgument) || screenArgument && desktop) throw new Error("--screen takes mac, 4k or all, for runs without a window.");
const screens = screenArgument === "all" ? ["mac", "4k"] : [screenArgument];
const jobs = desktop ? 1 : asked, queue = (names.length ? names : Object.keys(CHECKS)).flatMap(name => screens.map(screen => ({ name, screen }))), failed = [], running = new Set();
await mkdir(qa, { recursive: true });
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { for (const child of running) child.kill("SIGTERM"); process.exitCode = 1; queue.length = 0; });

async function runCheck({ name, screen }) {
  const folder = path.join(qa, screen), label = screen ? `${name} on ${screen}` : name, file = `qa/${screen ? `${screen}/` : ""}host-${name}.log`;
  await mkdir(folder, { recursive: true });
  const [script, ...flags] = CHECKS[name], started = Date.now(), log = createWriteStream(path.join(folder, `host-${name}.log`));
  const child = spawn(process.execPath, [path.join(scripts, script), ...flags, ...(desktop ? ["--desktop"] : []), ...(screen ? [`--screen=${screen}`] : [])], { stdio: ["ignore", "pipe", "pipe"] });
  running.add(child);
  let tail = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log.write(chunk); tail = (tail + chunk).slice(-1500); });
  const code = await new Promise(resolve => child.once("close", resolve));
  running.delete(child); log.end();
  if (code !== 0) failed.push(label);
  console.log(`${code === 0 ? "ok  " : "FAIL"} ${label} (${Math.round((Date.now() - started) / 1000)} s)${code === 0 ? "" : `, see ${file}\n${tail.trimEnd().replace(/^/gm, "     ")}`}`);
}
await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length) await runCheck(queue.shift()); }));
console.log(failed.length ? `Failed: ${failed.join(", ")}` : `All host checks passed ${desktop ? "in the desktop application" : "without a window"}.`);
if (failed.length) process.exitCode = 1;
