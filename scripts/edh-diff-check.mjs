// Verify the rendered comparison against the stock one in a real, isolated VS Code window.
//
// A driver extension made for the run lets this script call the VS Code API, so the comparisons
// are ordinary `vscode.diff` tabs, as Source Control and other extensions open them.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "undici";
import { edhLaunchFlags, edhSettings, resolveEdhExecutable } from "./edh-isolation.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const qa = path.join(repo, "qa");
const base = await mkdtemp(path.join(os.tmpdir(), "mlrt-diff-"));
const profile = path.join(base, "profile"), workspace = path.join(base, "workspace"), driver = path.join(base, "driver");
const option = name => process.argv.find(argument => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const theme = option("theme"), only = option("only");
const debugPort = 9900 + Math.floor(Math.random() * 90), driverPort = 19000 + Math.floor(Math.random() * 900), token = randomUUID();
for (const directory of [path.join(profile, "User"), workspace, driver, qa]) await mkdir(directory, { recursive: true });
const settings = { ...edhSettings, "workbench.startupEditor": "none", "window.restoreWindows": "none",
  "security.workspace.trust.enabled": false, "files.autoSave": "off", "editor.wordWrap": "on",
  ...(theme ? { "workbench.colorTheme": theme } : {}) };
await writeFile(path.join(profile, "User/settings.json"), JSON.stringify(settings));
await writeFile(path.join(driver, "package.json"), JSON.stringify({ name: "comparison-driver", publisher: "local-test", version: "0.0.1",
  engines: { vscode: "^1.90.0" }, main: "./extension.js", activationEvents: ["onStartupFinished"] }));
await writeFile(path.join(driver, "extension.js"), `
const vscode = require("vscode"), http = require("http");
exports.activate = context => {
  const provider = new Map();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider("proposal", { provideTextDocumentContent: uri => provider.get(uri.path) ?? "" }));
  const server = http.createServer(async (request, response) => {
    if (request.headers["x-token"] !== ${JSON.stringify(token)}) { response.writeHead(403).end(); return; }
    let body = ""; for await (const part of request) body += part;
    try {
      const value = await new (Object.getPrototypeOf(async () => {}).constructor)("vscode", "provider", body)(vscode, provider);
      response.end(JSON.stringify({ value: value ?? null }));
    } catch (error) { response.end(JSON.stringify({ error: String(error && error.stack || error) })); }
  }).listen(${driverPort}, "127.0.0.1");
  context.subscriptions.push({ dispose: () => server.close() });
};`);

const original = await readFile(path.join(repo, "test/fixtures/comparison-original.md"), "utf8");
const modified = await readFile(path.join(repo, "test/fixtures/comparison-modified.md"), "utf8");
const files = { original: path.join(workspace, "before.md"), modified: path.join(workspace, "note.md") };
await writeFile(files.original, original);
await writeFile(files.modified, modified);

const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" };
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
const child = spawn(resolveEdhExecutable(repo), [...edhLaunchFlags,
  `--extensionDevelopmentPath=${repo}`, `--extensionDevelopmentPath=${driver}`, `--user-data-dir=${profile}`,
  `--extensions-dir=${path.join(base, "extensions")}`, `--remote-debugging-port=${debugPort}`,
  "--new-window", "--disable-workspace-trust", "--skip-release-notes", "--skip-welcome", workspace,
], { env, stdio: "ignore", windowsHide: true });

const sockets = new Set(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const targets = async () => (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl), pending = new Map();
  let id = 0;
  sockets.add(socket);
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message); pending.delete(message.id);
  });
  await new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
  return { send: (method, params = {}) => new Promise(resolve => {
    pending.set(++id, resolve); socket.send(JSON.stringify({ id, method, params }));
  }) };
}
async function evaluate(client, expression) {
  const { result } = await client.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails));
  return result?.result?.value;
}
async function until(action, description, timeout = 15000) {
  const start = performance.now();
  while (performance.now() - start < timeout) { const value = await action(); if (value) return value; await sleep(40); }
  throw new Error(`Timed out: ${description}`);
}
/** Runs a function body in the driver extension, with `vscode` in scope. */
async function api(body) {
  const response = await fetch(`http://127.0.0.1:${driverPort}/`, { method: "POST", headers: { "x-token": token }, body });
  const { value, error } = await response.json();
  if (error) throw new Error(error);
  return value;
}
const clients = new Map();
/** The page of the comparison on show, and an evaluator with both editors in scope. */
async function comparisonPage() {
  return until(async () => {
    for (const target of await targets()) {
      if (target.type !== "iframe") continue;
      if (!clients.has(target.id)) clients.set(target.id, await connect(target));
      const client = clients.get(target.id);
      const run = body => evaluate(client, `(() => {
        const win = [window, ...Array.from(document.querySelectorAll("iframe"), frame => frame.contentWindow)]
          .find(candidate => { try { return candidate.__MLRT_ORIGINAL_VIEW__; } catch { return false; } });
        if (!win) return null;
        const doc = win.document, now = win.__MLRT_EDITOR_VIEW__, old = win.__MLRT_ORIGINAL_VIEW__;
        ${body}
      })()`);
      if (await run("return doc.visibilityState === 'visible' && now.dom.offsetHeight > 0;").catch(() => false)) return { client, run };
    }
    return null;
  }, "the rendered comparison");
}
let workbench;
async function screenshot(name) {
  const { result } = await workbench.send("Page.captureScreenshot", { format: "png" });
  if (!result?.data) throw new Error("The window gave no screenshot.");
  await writeFile(path.join(qa, `diff-${name}${theme ? `-${theme.toLowerCase().replace(/[^a-z]+/g, "-")}` : ""}.png`), Buffer.from(result.data, "base64"));
}
const uri = file => `vscode.Uri.file(${JSON.stringify(file)})`;
const openStock = (preview = true) => api(`await vscode.commands.executeCommand("vscode.diff", ${uri(files.original)}, ${uri(files.modified)}, "before.md ↔ note.md", { preview: ${preview} });`);
const toggle = () => api(`await vscode.commands.executeCommand("markdownLiveRenderTables.toggleEditor");`);
const tabs = () => api(`return vscode.window.tabGroups.all.flatMap(group => group.tabs.map(tab => ({ label: tab.label, active: tab.isActive, dirty: tab.isDirty,
  preview: tab.isPreview, kind: tab.input instanceof vscode.TabInputTextDiff ? "stock" : tab.input instanceof vscode.TabInputCustom ? tab.input.viewType.split(".").at(-1) : "other" })));`);

const failures = [];
async function section(name, run) {
  if (only && !name.includes(only)) return;
  try { await run(); console.log(`ok   ${name}`); }
  catch (error) { failures.push(name); console.log(`FAIL ${name}\n     ${String(error.message ?? error).replace(/\n/g, "\n     ")}`); await screenshot(`failure-${failures.length}`).catch(() => {}); }
}

try {
  workbench = await connect(await until(async () => (await targets().catch(() => [])).find(target => /workbench\.html/.test(target.url)), "the workbench", 30000));
  await until(() => api("return true;").catch(() => false), "the driver extension", 30000);
  await evaluate(workbench, "document.querySelector('.monaco-dialog-box .monaco-button')?.click()");
  await api(`await vscode.commands.executeCommand("workbench.action.closeSidebar"); await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");`);

  await section("the eye button swaps the stock diff for the rendered one", async () => {
    await openStock();
    await until(() => evaluate(workbench, "document.querySelectorAll('.monaco-diff-editor .line-insert').length > 0"), "stock diff colors");
    await sleep(300);
    await screenshot("stock");
    const started = performance.now();
    await toggle();
    const page = await comparisonPage();
    await until(() => page.run("return !!doc.querySelector('.mlrt-diff-line');"), "rendered diff colors");
    console.log(`     shown after ${Math.round(performance.now() - started)} ms`);
    await sleep(300);
    await screenshot("rendered");
    assert.deepEqual(await tabs(), [{ label: "before.md ↔ note.md", active: true, dirty: false, preview: true, kind: "Markdown Diff Editor" }]);
  });
} finally {
  child.kill();
  for (const socket of sockets) socket.close();
  await sleep(800);
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
console.log(failures.length ? `${failures.length} failed: ${failures.join("; ")}` : "Rendered comparison checks passed.");
process.exit(failures.length ? 1 : 0);
