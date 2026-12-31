// Verify the rendered comparison against the stock one in a real, isolated VS Code window.
//
// A driver extension made for the run lets this script call the VS Code API, so the comparisons
// are ordinary `vscode.diff` tabs, as Source Control and other extensions open them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { WebSocket } from "undici";
import { edhSettings, freePort } from "./edh-isolation.mjs";
import { createHost, hidden, qaFolder } from "./host-driver.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const qa = qaFolder;
const host = await createHost("diff"), base = host.profile;
const profile = base, workspace = path.join(base, "workspace"), driver = path.join(base, "driver");
const option = name => process.argv.find(argument => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const theme = option("theme"), only = option("only");
const debugPort = host.port, driverPort = await freePort(), token = randomUUID();
for (const directory of [path.join(profile, "User"), workspace, driver, qa]) await mkdir(directory, { recursive: true });
const settings = { ...edhSettings, "workbench.startupEditor": "none", "window.restoreWindows": "none", "workbench.secondarySideBar.defaultVisibility": "hidden",
  "security.workspace.trust.enabled": false, "files.autoSave": "off", "editor.wordWrap": "on", "window.dialogStyle": "custom",
  // Most sections measure the stock diff first. The one about automatic opening turns this on.
  "markdownLiveRenderTables.diff.openAutomatically": false,
  // Each save counts as one, also right after another. The dialog for a file is one that can be typed into.
  "workbench.localHistory.mergeWindow": 0, "files.simpleDialog.enable": true,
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
// A repository of its own beside them, for the comparisons Source Control opens.
const tracked = path.join(workspace, "repository", "tracked.md");
const git = (...args) => execFileSync("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args],
  { cwd: path.dirname(tracked), stdio: "pipe" });
await mkdir(path.dirname(tracked));
git("init", "-q");
await writeFile(tracked, original);
git("add", "."); git("commit", "-q", "-m", "original");
await writeFile(tracked, modified);

await host.launch([workspace], { extensions: [repo, driver] });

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
  // A page that goes away answers nothing any more; whoever asked it looks for another one.
  let closed = false;
  socket.addEventListener("close", () => { closed = true; for (const answer of pending.values()) answer({}); pending.clear(); });
  await new Promise(resolve => { for (const event of ["open", "close", "error"]) socket.addEventListener(event, resolve, { once: true }); });
  return { send: (method, params = {}) => new Promise(resolve => {
    if (closed) { resolve({}); return; }
    pending.set(++id, resolve); socket.send(JSON.stringify({ id, method, params }));
  }) };
}
async function evaluate(client, expression) {
  const { result } = await client.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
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
/** The page of an ordinary live editor on show, and an evaluator with its editor in scope. */
async function livePage() {
  return until(async () => {
    for (const target of (await targets()).filter(({ type }) => type === "iframe")) {
      if (!clients.has(target.id)) clients.set(target.id, await connect(target));
      const run = body => evaluate(clients.get(target.id), `(() => {
        const win = [window, ...Array.from(document.querySelectorAll("iframe"), frame => frame.contentWindow)]
          .find(candidate => { try { return candidate.__MLRT_EDITOR_VIEW__ && !candidate.__MLRT_ORIGINAL_VIEW__; } catch { return false; } });
        if (!win) return null;
        const doc = win.document, now = win.__MLRT_EDITOR_VIEW__;
        ${body}
      })()`);
      if (await run("return doc.visibilityState === 'visible' && now.state.doc.length > 0 && !!now.contentDOM.querySelector('.cm-line');").catch(() => false)) return run;
    }
    return null;
  }, "the live editor");
}
let workbench;
/** Keeps a picture of the window in `qa/`, and returns it. */
async function screenshot(name) {
  const { result } = await workbench.send("Page.captureScreenshot", { format: "png" });
  if (!result?.data) throw new Error("The window gave no screenshot.");
  await writeFile(path.join(qa, `diff-${name}${theme ? `-${theme.toLowerCase().replace(/[^a-z]+/g, "-")}` : ""}.png`), Buffer.from(result.data, "base64"));
  return decodePng(Buffer.from(result.data, "base64"));
}
/**
 * What differs between two pictures of the window in an area, in device pixels. `fills` counts places where both are of one color all
 * around, so a filled area has another color, size or gaps. `edges` is the rest: the smoothing of letters and lines, and edges that lie
 * a device pixel apart. `along` has the longest straight lines of differing pixels: a stripe is too thin to be a fill, and longer than any
 * stroke of a letter.
 *
 * With `stretched`, the first picture is that of a canvas the stock editor stretches at a fractional display scale, so a mark ends there in one
 * row of pixels between its color and the one beyond. That row alone does not count, and only where the rows next to it are the
 * same in both pictures and the other one has one of their two colors in it. `blended` counts these pixels, and `turned` those of them where it is the color
 * the blended row is farther from. `ends` counts the pixels at which the stock picture changes from one row to the next (see `assertMarksInPlace`).
 */
function pictureDifferences(one, other, { left, top, right, bottom }, stretched = false) {
  const { width } = one, color = ({ pixels: { data, channels } }, x, y, channel) => data[(y * width + x) * channels + channel];
  const apart = (a, ax, ay, b, bx, by) => Math.max(...[0, 1, 2].map(channel => Math.abs(color(a, ax, ay, channel) - color(b, bx, by, channel))));
  const flat = (picture, x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (apart(picture, x, y, picture, x + dx, y + dy) > 1) return false; return true; };
  const isBlendedEnd = (x, y) => y > top && y < bottom - 1 && apart(one, x, y - 1, other, x, y - 1) <= 6 && apart(one, x, y + 1, other, x, y + 1) <= 6
    && [0, 1, 2].every(channel => { const ends = [color(one, x, y - 1, channel), color(one, x, y + 1, channel)], value = color(one, x, y, channel); return value >= Math.min(...ends) - 1 && value <= Math.max(...ends) + 1; })
    && Math.min(apart(other, x, y, other, x, y - 1), apart(other, x, y, other, x, y + 1)) <= 1;
  const isTurned = (x, y) => apart(other, x, y, other, x, apart(one, x, y, one, x, y - 1) < apart(one, x, y, one, x, y + 1) ? y - 1 : y + 1) > 1;
  const found = { fills: 0, edges: 0, blended: 0, turned: 0, ends: 0, places: [], along: { row: { length: 0 }, column: { length: 0 } } }, columns = new Map();
  const extend = (length, x, y, way) => { if (length > found.along[way].length) found.along[way] = { length, x, y }; };
  for (let y = top, row = 0; y < bottom; y++, row = 0) for (let x = left; x < right; x++) {
    const isSame = apart(one, x, y, other, x, y) <= 6;
    if (stretched && y > top && apart(one, x, y, one, x, y - 1) > 6) found.ends++;
    if (isSame || stretched && isBlendedEnd(x, y)) { if (!isSame) { found.blended++; if (isTurned(x, y)) found.turned++; } row = 0; columns.delete(x); continue; }
    columns.set(x, (columns.get(x) ?? 0) + 1);
    extend(++row, x, y, "row");
    extend(columns.get(x), x, y, "column");
    if (!flat(one, x, y) || !flat(other, x, y)) { found.edges++; continue; }
    found.fills++;
    if (found.places.length < 8) found.places.push([x, y]);
  }
  return found;
}
/** A stripe across is longer than a stroke of a letter. One that goes down is higher than the box of a word on three rows, whose side may be a pixel off. */
function assertNoStripes({ along: { row, column } }, ratio, place) {
  assert.ok(row.length < 15 * ratio, `${place}: a stripe across, ${JSON.stringify(row)}`);
  assert.ok(column.length < 60 * ratio, `${place}: a stripe from top to bottom, ${JSON.stringify(column)}`);
}
/**
 * Ends of marks may fall on either side of a blended row, because VS Code can make a page a pixel higher than its own editor, which moves a
 * mark or two. Were all marks a pixel off, about all of them would fall on the wrong side.
 */
function assertMarksInPlace({ turned, ends }, place) {
  assert.ok(turned <= ends / 3, `${place}: the marks are a pixel off at ${turned} of ${ends} pixels of their ends`);
}
/** The painted color at a place in the page on show, counted in CSS pixels from its corner. */
async function webviewPixels() {
  const frame = await evaluate(workbench, `(() => {
    const boxes = [...document.querySelectorAll("iframe.webview")].filter(frame => frame.offsetWidth > 0 && getComputedStyle(frame).visibility !== "hidden").map(frame => frame.getBoundingClientRect());
    return { count: boxes.length, left: boxes[0].left, top: boxes[0].top, ratio: devicePixelRatio };
  })()`);
  assert.equal(frame.count, 1, "one page on show");
  const { result } = await workbench.send("Page.captureScreenshot", { format: "png" });
  const { width, pixels } = decodePng(Buffer.from(result.data, "base64"));
  return (x, y) => {
    const at = (Math.round((frame.top + y) * frame.ratio) * width + Math.round((frame.left + x) * frame.ratio)) * pixels.channels;
    return [...pixels.data.subarray(at, at + 3)];
  };
}
/** Reads what `Page.captureScreenshot` gives: 8 bits a channel, not interlaced. */
function decodePng(bytes) {
  let width = 0, height = 0, channels = 0;
  const parts = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at), type = bytes.toString("latin1", at + 4, at + 8), data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") ({ width, height, channels } = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), channels: data[9] === 6 ? 4 : 3 });
    if (type === "IDAT") parts.push(data);
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * channels, data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? data[y * stride + x - channels] : 0, up = y ? data[(y - 1) * stride + x] : 0;
      const corner = x >= channels && y ? data[(y - 1) * stride + x - channels] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const sum = left + up - corner, a = Math.abs(sum - left), b = Math.abs(sum - up), c = Math.abs(sum - corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      data[y * stride + x] = raw[y * (stride + 1) + 1 + x] + guess;
    }
  }
  return { width, pixels: { data, channels } };
}
/** A color in OKLab, where equal distances look about equally far apart. */
function oklab(color) {
  const [r, g, b] = color.map(value => { const part = value / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const uri = file => `vscode.Uri.file(${JSON.stringify(file)})`;
const openStock = (preview = true) => api(`await vscode.commands.executeCommand("vscode.diff", ${uri(files.original)}, ${uri(files.modified)}, "before.md ↔ note.md", { preview: ${preview} });`);
const toggle = () => api(`await vscode.commands.executeCommand("markdownLiveRenderTables.toggleEditor");`);
const tabs = () => api(`return vscode.window.tabGroups.all.flatMap(group => group.tabs.map(tab => ({ label: tab.label, active: tab.isActive, dirty: tab.isDirty,
  preview: tab.isPreview, kind: tab.input instanceof vscode.TabInputTextDiff ? "stock" : tab.input instanceof vscode.TabInputCustom ? tab.input.viewType.split(".").at(-1) : "other" })));`);

const failures = [];
async function section(name, run) {
  if (only && !only.split(",").some(part => name.includes(part))) return;
  try { await run(); console.log(`ok   ${name}`); }
  catch (error) { failures.push(name); console.log(`FAIL ${name}\n     ${String(error.message ?? error).replace(/\n/g, "\n     ")}`); await screenshot(`failure-${failures.length}`).catch(() => {}); }
}

try {
  workbench = await connect(await until(async () => (await targets().catch(() => [])).find(target => host.isWorkbench(target)), "the workbench", 30000));
  await until(() => api("return true;").catch(() => false), "the driver extension", 30000);
  await evaluate(workbench, "document.querySelector('.monaco-dialog-box .monaco-button')?.click()");
  await api(`await vscode.commands.executeCommand("workbench.action.closeSidebar"); await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");`);

  // Behind a locked screen the window never gets the focus, and its page never hears that an editor lost it.
  // VS Code then sends Undo to an editor that is long gone. Chromium can act as if the page had the focus.
  const focused = await until(() => api("return vscode.window.state.focused;"), "the focus", 3000).catch(() => false);
  if (!focused) {
    console.log("NOTE The window has no focus, so its page is told that it has.");
    await workbench.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  const stockChanges = () => until(() => evaluate(workbench, "document.querySelectorAll('.monaco-diff-editor .line-insert, .monaco-diff-editor .line-delete').length > 0"), "stock diff colors");
  const rendered = async () => {
    // Looked up each time, because a page can be replaced by another one meanwhile.
    const page = await until(async () => {
      const found = await comparisonPage();
      return await found.run("return now.state.doc.length > 0 && !!doc.querySelector('.mlrt-diff-overview div div');") && found;
    }, "rendered changes").catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await tabs())}`); });
    await sleep(250);
    return page;
  };
  /** The rendered diff of an untouched pair, also when a section runs on its own. */
  const shown = async () => {
    if (!(await tabs()).some(tab => tab.kind === "Markdown Diff Editor")) { await openStock(); await stockChanges(); await toggle(); }
    return rendered();
  };
  const closeAll = () => api(`for (const document of vscode.workspace.textDocuments) if (document.isDirty) { await vscode.window.showTextDocument(document); await vscode.commands.executeCommand("workbench.action.files.revert"); }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");`);
  const documentText = file => api(`return (await vscode.workspace.openTextDocument(${uri(file)})).getText();`);
  /** What the stock diff shows, measured in its window: rows by line number, and the painted colors. */
  const stockLayout = () => evaluate(workbench, `(() => {
    const root = document.querySelector(".monaco-diff-editor"), frame = root.getBoundingClientRect();
    const side = name => {
      const editor = root.querySelector(".editor." + name), kind = name === "original" ? "delete" : "insert";
      const color = selector => { const element = editor.querySelector(selector); return element && getComputedStyle(element).backgroundColor; };
      const rows = Object.fromEntries([...editor.querySelectorAll(".line-numbers")].filter(element => element.textContent)
        .map(element => [element.textContent, Math.round((element.getBoundingClientRect().top - frame.top) * 100) / 100]));
      const box = element => { const rect = element.getBoundingClientRect(); return { left: rect.left - frame.left, right: rect.right - frame.left }; };
      return { rows, line: color(".line-" + kind), text: color(".char-" + kind), gutter: color(".gutter-" + kind),
        changed: box(editor.querySelector(".line-" + kind)), number: box(editor.querySelector(".line-numbers")).right,
        border: getComputedStyle(editor).borderLeft };
    };
    return { original: side("original"), modified: side("modified") };
  })()`);
  const renderedLayout = page => page.run(`const frame = doc.querySelector(".mlrt-diff").getBoundingClientRect();
    const side = view => {
      const color = selector => { const element = view.dom.querySelector(selector); return element && win.getComputedStyle(element).backgroundColor; };
      const line = view.dom.querySelector(".cm-line.mlrt-diff-line"), padding = parseFloat(win.getComputedStyle(view.contentDOM).paddingRight);
      const rows = {};
      for (const element of view.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement")) {
        if (element.style.visibility !== "hidden" && element.textContent) rows[element.textContent] = Math.round((element.getBoundingClientRect().top - frame.top) * 100) / 100;
      }
      const number = view.dom.querySelector(".cm-lineNumbers .cm-gutterElement:not([style*=hidden])");
      // The line's color is a shadow over whatever the line itself has.
      const tint = win.getComputedStyle(view.dom.querySelector(".cm-line.mlrt-diff-line")).boxShadow;
      return { rows, line: tint.slice(tint.lastIndexOf("rgb")).match(/^[^)]*\\)/)[0], text: color(".mlrt-diff-text"), gutter: color(".cm-gutterElement.mlrt-diff-number"),
        changed: { left: line.getBoundingClientRect().left - frame.left, right: line.getBoundingClientRect().right + padding - frame.left },
        number: number.getBoundingClientRect().right - parseFloat(win.getComputedStyle(number).paddingRight) - frame.left,
        border: win.getComputedStyle(doc.querySelector(".mlrt-diff-pane-" + (view === old ? "original" : "modified"))).borderLeft };
    };
    return { original: side(old), modified: side(now) };`);
  const near = (actual, expected, what, tolerance = 0.5) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual}, stock ${expected}`);

  await section("swap: the rendered diff takes the place of the stock one", async () => {
    await openStock();
    await stockChanges();
    await sleep(300);
    await screenshot("stock");
    const stock = await stockLayout();
    const started = performance.now();
    await toggle();
    const page = await rendered();
    console.log(`     shown after ${Math.round(performance.now() - started)} ms`);
    await screenshot("rendered");
    assert.deepEqual(await tabs(), [{ label: "before.md ↔ note.md", active: true, dirty: false, preview: true, kind: "Markdown Diff Editor" }]);

    // The first screen has no table, so every row of it stands where the stock diff has it.
    const live = await renderedLayout(page);
    for (const side of ["original", "modified"]) {
      const lines = Object.keys(stock[side].rows).filter(line => Number(line) <= 34 && line in live[side].rows);
      assert.ok(lines.length > 25, `${side}: ${lines.length} rows compared`);
      for (const line of lines) near(live[side].rows[line], stock[side].rows[line], `${side} line ${line}`);
      for (const name of ["line", "text", "gutter"]) assert.equal(live[side][name], stock[side][name], `${side} ${name} color`);
      near(live[side].changed.left, stock[side].changed.left, `${side} text edge`);
      near(live[side].changed.right, stock[side].changed.right, `${side} right edge of a changed line`, 1);
      near(live[side].number, stock[side].number, `${side} line numbers`);
      if (side === "modified") assert.equal(live[side].border, stock[side].border, "border between the sides");
    }
  });

  await section("level: unchanged lines stand at the same height through the document", async () => {
    const page = await shown();
    let compared = 0;
    for (let step = 0; step < 30; step++) {
      const result = await page.run(`const map = new Map();
        const wrong = []; let count = 0;
        const top = (view, position) => view.coordsAtPos(position)?.top;
        const visible = view => view.visibleRanges.flatMap(range => { const lines = []; for (let p = range.from; p <= range.to;) { const line = view.state.doc.lineAt(p); if (line.length > 12) lines.push(line); p = line.to + 1; } return lines; });
        const twice = new Set();
        for (const line of visible(old)) { if (map.has(line.text)) twice.add(line.text); map.set(line.text, line); }
        const seen = new Set();
        for (const line of visible(now)) {
          if (seen.has(line.text)) twice.add(line.text); seen.add(line.text);
        }
        for (const line of visible(now)) {
          const other = map.get(line.text);
          if (!other || twice.has(line.text) || line.text.startsWith("|")) continue;
          const a = top(old, other.from), b = top(now, line.from);
          if (a === undefined || b === undefined) continue;
          count++; if (Math.abs(a - b) > 0.5) wrong.push(line.text.slice(0, 40) + ": " + a + " / " + b);
        }
        const more = now.scrollDOM.scrollTop + now.scrollDOM.clientHeight < now.scrollDOM.scrollHeight - 2;
        return { wrong, count, more, top: now.scrollDOM.scrollTop };`);
      assert.deepEqual(result.wrong, [], `at scroll position ${result.top}`);
      compared += result.count;
      if (step === 2) await screenshot("rendered-tables");
      if (!result.more) break;
      await page.run("now.scrollDOM.scrollTop += 350; return true;");
      await sleep(120);
    }
    assert.ok(compared > 120, `${compared} lines compared`);
    await page.run("const at = now.state.doc.toString().indexOf('const changed'); now.dispatch({ effects: now.constructor.scrollIntoView(at, { y: 'center' }) }); return true;");
    await sleep(200);
    const code = await page.run(`const line = [...now.contentDOM.querySelectorAll(".cm-line.mlrt-diff-line")].find(element => element.textContent.startsWith("const changed"));
      const style = win.getComputedStyle(line, "::before"); return { shadow: style.boxShadow, color: style.backgroundColor };`);
    assert.match(code.shadow, /rgba?\((?!0, 0, 0, 0\))[^)]*\) 0px 0px 0px 100000px inset/, `a changed line of code is tinted, not ${code.shadow}`);
    assert.notEqual(code.color, "rgba(0, 0, 0, 0)", "and keeps the color of its block");
    // As its scrollbar does: a press on that side, then the scroll.
    await page.run("old.scrollDOM.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true })); old.scrollDOM.scrollTop = 0; return true;");
    await sleep(120);
    assert.equal(await page.run("return now.scrollDOM.scrollTop;"), 0, "the original leads as well");
  });

  await section("wheel: both sides move in the same frame", async () => {
    const page = await shown();
    await page.run(`win.__frames = [];
      const apart = () => {
        const pane = now.scrollDOM.getBoundingClientRect();
        for (const line of now.contentDOM.querySelectorAll(".cm-line")) {
          const top = line.getBoundingClientRect().top;
          if (top < pane.top || top > pane.bottom || line.textContent.length < 13 || line.classList.contains("mlrt-diff-line")) continue;
          const other = [...old.contentDOM.querySelectorAll(".cm-line")].find(candidate => candidate.textContent === line.textContent);
          if (other) return other.getBoundingClientRect().top - top;
        }
        return null;
      };
      const watch = () => { win.__frames.push([now.scrollDOM.scrollTop, apart()]); if (win.__frames.length < 60) win.requestAnimationFrame(watch); }; watch(); return true;`);
    for (const x of [500, 1000]) for (let turn = 0; turn < 6; turn++) {
      await workbench.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y: 500, deltaX: 0, deltaY: 60 });
      await sleep(16);
    }
    await until(() => page.run("return win.__frames.length >= 60;"), "recorded frames");
    const frames = await page.run("return win.__frames;");
    assert.ok(frames.at(-1)[0] > 300, `the wheel scrolled: ${frames.at(-1)}`);
    assert.ok(frames.filter(([, apart]) => apart !== null).length > 30, "rows were compared");
    assert.deepEqual(frames.filter(([, apart]) => apart !== null && Math.abs(apart) > 0.5), [], "no frame shows the sides apart");
  });

  await section("navigation: next and previous stop where the stock diff stops", async () => {
    await closeAll();
    await openStock();
    await stockChanges();
    const caret = () => api("return vscode.window.activeTextEditor.selection.active.line + 1;");
    const stockStops = [await caret()];
    for (let index = 0; index < 18; index++) {
      await api(`await vscode.commands.executeCommand("workbench.action.compareEditor.nextChange");`);
      stockStops.push(await caret());
    }
    await api(`await vscode.window.showTextDocument(${uri(files.modified)}, { preview: true }); await vscode.commands.executeCommand("workbench.action.closeActiveEditor");`);
    await openStock();
    await stockChanges();
    await toggle();
    const page = await rendered();
    const starts = await page.run("return now.state.doc.toString().split('\\n').map(line => line.startsWith('|'));");
    const where = () => page.run("return now.state.doc.lineAt(now.state.selection.main.head).number;");
    const stops = [await where()];
    for (let index = 0; index < 18; index++) {
      await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.nextChange");`);
      await sleep(60);
      stops.push(await where());
    }
    // A caret cannot stand in a rendered table; the stop is then beside it.
    stockStops.forEach((line, index) => { if (!starts[line - 1]) assert.equal(stops[index], line, `stop ${index}: ${stops} / ${stockStops}`); });
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.previousChange");`);
    await sleep(60);
    if (!starts[stockStops[17] - 1]) assert.equal(await where(), stockStops[17], "previous goes back one");
  });

  const type = text => workbench.send("Input.insertText", { text });
  await section("editing: the modified side is an ordinary document, the original is not", async () => {
    await closeAll();
    await openStock(false);
    await stockChanges();
    await toggle();
    const page = await rendered();
    assert.equal((await tabs())[0].preview, false, "a pinned tab stays pinned");
    assert.equal((await tabs()).length, 1, "the pinned stock tab is gone");
    await page.run("now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(5).to } }); return true;");
    await type(" Typed.");
    await until(async () => (await documentText(files.modified)).includes("both. Typed.\n"), "the edit in the document");
    await until(() => page.run("return [...now.dom.querySelectorAll('.cm-line.mlrt-diff-line')].some(line => line.textContent.includes('Typed.')) && [...old.dom.querySelectorAll('.cm-line.mlrt-diff-line')].some(line => line.textContent === 'both.');"), "the new change on both sides");
    assert.equal((await tabs())[0].dirty, true);
    await api(`await vscode.commands.executeCommand("undo");`);
    await until(async () => (await documentText(files.modified)) === modified, "Undo takes the typing back");
    await until(() => page.run("return ![...old.dom.querySelectorAll('.cm-line.mlrt-diff-line')].some(line => line.textContent === 'both.');"), "the change is gone");

    await page.run("old.focus(); old.dispatch({ selection: { anchor: old.state.doc.line(5).to } }); return true;");
    await type("x");
    await sleep(200);
    assert.equal(await page.run("return old.state.doc.toString();"), original, "typing in the original does nothing");
    assert.equal(await documentText(files.modified), modified);
    await page.run("now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(5).to } }); return true;");
  });

  await section("raw: the eye button goes back, also with unsaved changes", async () => {
    await rendered();
    await type("Unsaved.");
    await until(async () => (await tabs())[0].dirty, "unsaved changes");
    await toggle();
    await until(async () => (await tabs()).some(tab => tab.kind === "stock" && tab.active), "the stock diff");
    await sleep(300);
    // VS Code would ask to save before it closes the rendered tab, so that one waits in the background.
    assert.deepEqual((await tabs()).map(({ kind, active, dirty }) => ({ kind, active, dirty })), [
      { kind: "Markdown Diff Editor", active: false, dirty: true }, { kind: "stock", active: true, dirty: true }]);
    assert.ok((await documentText(files.modified)).includes("both.Unsaved."));
    await toggle();
    await rendered();
    await sleep(200);
    assert.deepEqual((await tabs()).map(({ kind, dirty }) => ({ kind, dirty })), [{ kind: "Markdown Diff Editor", dirty: true }]);
    assert.ok((await documentText(files.modified)).includes("both.Unsaved."));
    await api(`await vscode.commands.executeCommand("workbench.action.files.save");`);
    await until(async () => (await readFile(files.modified, "utf8")).includes("both.Unsaved."), "Save writes the file");
    assert.equal(await readFile(files.original, "utf8"), original);
    await toggle();
    await until(async () => (await tabs()).every(tab => tab.kind === "stock"), "only the stock diff once the changes are saved");
    await writeFile(files.modified, modified);
  });

  await section("commands: find and tasks work in the side that has the focus", async () => {
    await closeAll();
    const page = await shown();
    const find = async (side, query) => {
      const pane = `${side}.dom.closest(".mlrt-diff-pane")`;
      await page.run(`${side}.focus(); ${side}.dispatch({ selection: { anchor: 0 } }); return true;`);
      // Again from the find box itself, which stands beside the editor.
      for (let turn = 0; turn < 2; turn++) {
        await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.find");`);
        await sleep(80);
        await until(() => page.run(`return doc.activeElement.matches(".mlrt-find-field") && ${pane}.contains(doc.activeElement);`), `find in ${side}`);
      }
      await page.run("doc.activeElement.select(); return true;");
      await type(query);
      await until(() => page.run(`return ${side}.dom.querySelector(".mlrt-find-current")?.textContent === ${JSON.stringify(query)};`), `a match in ${side}`);
      await page.run(`doc.activeElement.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true;`);
    };
    await find("old", "only in the original");
    await find("now", "only in the modified");
    await page.run("const task = now.state.doc.toString().indexOf('- [ ] A task that stays'); now.focus(); now.dispatch({ selection: { anchor: task + 8 } }); return true;");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.toggleTaskCheckbox");`);
    await until(async () => (await documentText(files.modified)).includes("- [x] A task that stays"), "the task in the document");
    await api(`await vscode.commands.executeCommand("undo");`);
    await until(async () => (await documentText(files.modified)) === modified, "Undo takes the task back");
  });

  await section("endings: other line endings are no change, and stay as they are", async () => {
    await closeAll();
    await writeFile(files.modified, modified.replace(/\n/g, "\r\n"));
    const page = await shown();
    await until(async () => (await documentText(files.modified)).includes("\r\n"), "the file with its line endings");
    const marked = await page.run("return [...now.contentDOM.querySelectorAll('.cm-line.mlrt-diff-line')].map(line => now.state.doc.lineAt(now.posAtDOM(line)).number);");
    assert.deepEqual(marked.slice(0, 4), [9, 14, 15, 16], "only the changed lines");
    await page.run("now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(5).to } }); return true;");
    await type(" Typed.");
    await until(async () => (await documentText(files.modified)).includes("both. Typed.\r\n"), "the edit");
    await api(`await vscode.commands.executeCommand("workbench.action.files.save");`);
    await until(async () => (await readFile(files.modified, "utf8")) === modified.replace("both.\n", "both. Typed.\n").replace(/\n/g, "\r\n"), "a file that changed only there");
    await closeAll();
    await writeFile(files.modified, modified);
  });

  // A pair of its own: what the frozen fixture has no case for.
  const small = { original: path.join(workspace, "small-before.md"), modified: path.join(workspace, "small.md") };
  const smallText = version => ["# Title", "", "| A | B |", "| --- | --- |", `| one | ${version} |`, "", `- [ ] task ${version}`, "", "> [!note]- Folded", `> body ${version}`, "",
    "| C | D |", version === "old" ? "| --- | --- |" : "| :--- | --- |", "| c | d |", "", "```js", `const word = "${version}";`, "```", ""].join("\n");
  const showSmall = async () => {
    await closeAll();
    await writeFile(small.original, smallText("old")); await writeFile(small.modified, smallText("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(small.original)}, ${uri(small.modified)}, "small", { preview: true });`);
    await stockChanges();
    await toggle();
    return rendered();
  };
  const cell = (side, text) => `[...${side}.dom.querySelectorAll(".mlrt-table-cell")].find(cell => cell.textContent.trim() === ${JSON.stringify(text)})`;
  const where = `(old.dom.contains(doc.activeElement) ? "original" : now.dom.contains(doc.activeElement) ? "modified" : "other") + (doc.activeElement.closest(".mlrt-table-cell") ? " cell" : "")`;

  await section("focus: keys and commands stay with the side they belong to", async () => {
    const page = await showSmall();
    await page.run(`${cell("now", "new")}.focus(); win.getSelection().selectAllChildren(doc.activeElement); win.getSelection().collapseToEnd(); return true;`);
    await type("er");
    await until(async () => (await documentText(small.modified)).includes("| one | newer |"), "the edit in the cell");
    const undo = { key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: process.platform === "darwin" ? 4 : 2 };
    await workbench.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...undo }); await workbench.send("Input.dispatchKeyEvent", { type: "keyUp", ...undo });
    await until(async () => (await documentText(small.modified)) === smallText("new"), "Undo by key");
    await sleep(400);
    assert.equal(await page.run(`return ${where};`), "modified cell", "Undo leaves the caret in the cell that was undone");

    await page.run("now.focus(); now.dispatch({ selection: { anchor: now.state.doc.toString().indexOf('task new') } }); old.focus(); return true;");
    for (const command of ["toggleTaskCheckbox", "focusTaskCheckbox"]) await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.${command}");`);
    await sleep(300);
    assert.equal(await documentText(small.modified), smallText("new"), "a task command from the original changes nothing");
    assert.equal(await page.run(`return ${where};`), "original", "and leaves the focus there");

    // Next from inside a table cell goes on from that cell, and the keys go to the caret.
    await page.run(`${cell("now", "new")}.focus(); return true;`);
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.nextChange");`);
    await sleep(200);
    assert.equal(await page.run("return now.state.doc.lineAt(now.state.selection.main.head).text;"), "- [ ] task new");
    assert.equal(await page.run(`return ${where};`), "modified", "the focus is with the caret");
    await page.run(`${cell("old", "old")}.focus(); return true;`);
    for (let index = 0; index < 4; index++) {
      await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.nextChange");`);
      await sleep(120);
      const line = await page.run("return now.state.doc.lineAt(now.state.selection.main.head).text;");
      assert.ok(!line.startsWith("|"), `no caret in the source of a rendered table: ${line}`);
    }
  });

  await section("words: the word at the caret is marked in the side that has the focus, in tables too", async () => {
    const files = { original: path.join(workspace, "words-before.md"), modified: path.join(workspace, "words.md") };
    const text = value => `The word tracker.\n\n| A | B |\n| --- | --- |\n| tracker | ${value} |\n`;
    await writeFile(files.original, text("old")); await writeFile(files.modified, text("new"));
    await closeAll();
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(files.original)}, ${uri(files.modified)}, "words", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered();
    // What is painted for the word on each side: its fill in the text, in the cell, and the border where the theme has one.
    const marks = async focused => {
      await page.run(`old.dispatch({ selection: { anchor: 11 } }); now.dispatch({ selection: { anchor: 11 } }); ${focused}.focus(); return true;`);
      await sleep(400);
      return page.run(`const read = view => { const mark = view.contentDOM.querySelector(".cm-line .mlrt-occurrence-word"), cell = [...view.dom.querySelectorAll(".mlrt-table-cell")].find(cell => cell.textContent.trim() === "tracker"), ring = view.dom.querySelector(".mlrt-table-occurrence-ring");
        const style = win.getComputedStyle(mark), ringStyle = ring && win.getComputedStyle(ring), painted = value => !/rgba\\(\\d+, \\d+, \\d+, 0\\)|^none$/.test(value);
        return { text: painted(style.backgroundColor), cell: painted(win.getComputedStyle(cell, "::highlight(mlrt-occurrence-word)").textDecorationColor),
          textBorder: style.outlineStyle !== "none" && painted(style.outlineColor), cellBorder: !!ring && ringStyle.outlineStyle !== "none" && painted(ringStyle.outlineColor) }; };
      return { old: read(old), now: read(now) };`);
    };
    const framed = /High Contrast/.test(theme), none = { text: false, cell: false, textBorder: false, cellBorder: false }, shown = framed ? { ...none, textBorder: true, cellBorder: true } : { ...none, text: true, cell: true };
    assert.deepEqual(await marks("now"), { old: none, now: shown }, "with the focus in the modified side");
    assert.deepEqual(await marks("old"), { old: shown, now: none }, "with the focus in the original");
  });
  await section("hidden: a change in a fold or in the row of dashes is shown", async () => {
    const page = await showSmall();
    const changed = await page.run(`const lines = side => [...side.contentDOM.querySelectorAll(".mlrt-diff-line")].map(line => line.textContent);
      return { old: lines(old), now: lines(now) };`);
    for (const [side, text] of [["old", "body old"], ["now", "body new"]]) assert.ok(changed[side].some(line => line.includes(text)), `the body of a folded callout: ${changed[side].join(" / ")}`);
    for (const side of ["old", "now"]) assert.ok(changed[side].some(line => /C\s*D\s*$/.test(line)), `the header above a changed row of dashes: ${changed[side].join(" / ")}`);
    await screenshot("rendered-hidden");
  });

  await section("tables: a changed cell stands out as much as a changed word", async () => {
    const page = await showSmall();
    await page.run("now.dispatch({ selection: { anchor: 0 } }); doc.activeElement.blur(); return true;");
    await sleep(300);
    // Places without letters: just inside an edge, above the text.
    const places = await page.run(`const at = (element, side) => { const box = element.getBoundingClientRect(); return { x: box.left + side, y: box.top + 3 }; };
      const all = {};
      for (const [name, view] of [["original", old], ["modified", now]]) {
        const cells = [...view.dom.querySelectorAll(".mlrt-table-cell")], cell = text => cells.find(cell => cell.textContent.trim() === text);
        const word = [...view.contentDOM.querySelectorAll(".mlrt-diff-text")].find(element => element.closest(".cm-line").textContent.includes("task"));
        const line = word.closest(".cm-line"), plain = [...view.contentDOM.querySelectorAll(".cm-line")].find(line => line.textContent === "# Title");
        const characters = [...win.CSS.highlights.get("mlrt-diff-cell-text")].find(range => view.dom.contains(range.startContainer));
        all[name] = { word: at(word, 1), characters: at(characters, 1), line: at(line, line.getBoundingClientRect().width - 40), plain: at(plain, plain.getBoundingClientRect().width - 40),
          changedCell: at(cell(name === "original" ? "old" : "new"), 3), changedRow: at(cell("one"), 3), plainCell: at(cell("c"), 3), header: at(cell("A"), 3),
          changedHeader: at(cell("C"), 3), signs: [...view.dom.querySelectorAll(".mlrt-table-source-line")].map(number => [number.textContent.trim(),
            win.getComputedStyle(number, "::after").content !== "none"]) };
      }
      return all;`);
    const pixel = await webviewPixels();
    for (const [side, { signs, ...points }] of Object.entries(places)) {
      const color = Object.fromEntries(Object.entries(points).map(([name, { x, y }]) => [name, pixel(x, y)]));
      const apart = (a, b) => Math.hypot(...oklab(color[a]).map((value, index) => value - oklab(color[b])[index]));
      const word = apart("word", "plain"), line = apart("line", "plain");
      const seen = { word, line, cell: apart("changedCell", "plainCell"), "cell and header": apart("changedCell", "header"), row: apart("changedRow", "plainCell"), "header row": apart("changedHeader", "header"), characters: apart("characters", "changedCell") };
      if (process.argv.includes("--colors")) console.log(side, color, seen);
      assert.ok(word > 0.02 || /High Contrast/.test(theme), `changed words are colored: ${word}`);
      for (const [name, least] of [["cell", word], ["cell and header", word], ["row", line], ["header row", line], ["characters", apart("word", "line")]]) {
        assert.ok(seen[name] >= least * 0.95, `${side}, ${name}: ${seen[name].toFixed(3)} against ${least.toFixed(3)} in the text`);
      }
      assert.deepEqual(signs, [["3", false], ["5", true], ["12", true], ["14", false]], "signs beside the changed rows");
    }
    await screenshot("rendered-cells");
  });

  /** Every mounted table: its rows with their place, height and colors, the gaps, and the characters marked in its cells. */
  const tablesOnPage = page => page.run(`const highlighted = [...(win.CSS.highlights.get("mlrt-diff-cell-text") ?? [])];
    const side = view => [...view.dom.querySelectorAll(".mlrt-table")].map(table => ({ name: table.querySelector(".mlrt-table-cell").textContent.trim(),
      rows: [...table.querySelectorAll("tr")].map(row => { const box = row.getBoundingClientRect(), cells = [...row.querySelectorAll(".mlrt-table-cell")]; return {
        gap: row.classList.contains("mlrt-table-gap"), key: cells[0]?.textContent.trim() ?? "", top: box.top, height: box.height,
        color: row.classList.contains("mlrt-diff-whole") ? "whole" : row.classList.contains("mlrt-diff-line") ? "line" : "",
        cells: cells.filter(cell => cell.classList.contains("mlrt-diff-cell")).map(cell => cell.textContent.trim()),
        marks: highlighted.filter(range => row.contains(range.startContainer)).map(range => range.toString()) }; }) }));
    return { original: side(old), modified: side(now), bars: doc.querySelectorAll(".mlrt-diff-cell-missing").length };`);
  /** The same rows, and gaps opposite the others, at the same height. */
  const assertLevel = ({ original: olds, modified: nows }) => {
    assert.equal(olds.length, nows.length, "the same tables on both sides");
    olds.forEach(({ rows }, index) => {
      const others = nows[index].rows, bottom = list => list.at(-1).top + list.at(-1).height;
      near(rows[0].top, others[0].top, `top of table ${index}`);
      near(bottom(rows), bottom(others), `bottom of table ${index}`);
      for (const row of rows.filter(({ gap, key }) => !gap && key)) {
        const other = others.find(({ key }) => key === row.key);
        if (!other || row.color === "whole") continue;
        near(row.top, other.top, `row ${row.key}`);
        near(row.height, other.height, `height of row ${row.key}`);
      }
    });
  };
  const summary = tables => tables.map(({ rows }) => rows.map(({ gap, key, color, cells, marks }) => gap ? "gap" : [key, color, cells.join(), marks.join()].join("/").replace(/\/+$/, "")));

  await section("rows: tables show their changes by row, column, cell and character", async () => {
    await closeAll();
    const page = await shown();
    await page.run("doc.activeElement.blur(); now.dispatch({ effects: now.constructor.scrollIntoView(now.state.doc.toString().indexOf('## DF-T3'), { y: 'center' }) }); return true;");
    await sleep(400);
    const seen = await tablesOnPage(page);
    assertLevel(seen);
    const last = list => list.slice(-4);
    assert.deepEqual(last(summary(seen.original)), [
      ["Name", "Alpha", "Beta", "gap", "Gamma", "Delta/whole"],
      ["Name/line", "North/line", "South/line"],
      ["Name", "East/line", "West/line"],
      ["Key", "one", "two/line/second value", "gap"]]);
    assert.deepEqual(last(summary(seen.modified)), [
      ["Name", "Alpha", "Beta", "Between/whole", "Gamma", "gap"],
      ["Name/line/Unit", "North/line/kg", "South/line/kg"],
      ["Name", "East/line", "West/line"],
      ["Key", "one", "two/line/second, edited value/, edited", "three/whole"]]);
    assert.equal(seen.bars, 1, "a bar where only the other side has characters");
    await screenshot("rendered-table-rows");
  });

  const long = "a cell with so many words that they take several rows in a pane as narrow as this one is, however wide the window may be on a desktop, because it goes on and on"
    .concat(" and on again, with as many words".repeat(5 * (Math.ceil(await evaluate(workbench, "innerWidth") / 1440) - 1)));
  const wrapping = version => ["# Title", "", "| Key | Text |", "| --- | --- |", `| wraps | ${version === "old" ? "short" : long} |`, `| link | see [the guide](${version}.md) for more |`, `| bold | a ${version === "old" ? "plain" : "**plain**"} word |`,
    "| break | one<br>two |", "| last | same |", "", "Below the table.", "", "| Same | Table |", "| --- | --- |", `| both | ${long} |`, `| first | [link](https://example.com/${"path/".repeat(24)}) |`, `| second | [link](https://example.com/${"road/".repeat(24)}) |`, "", "The end.", ""].join("\n");
  await section("wrap: rows stay level when cells wrap and while they are edited", async () => {
    await closeAll();
    await writeFile(small.original, wrapping("old")); await writeFile(small.modified, wrapping("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(small.original)}, ${uri(small.modified)}, "wrap", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered();
    await page.run("doc.activeElement.blur(); return true;");
    await sleep(300);
    const level = async what => {
      const seen = await tablesOnPage(page);
      assertLevel(seen);
      const below = await page.run(`const top = view => view.coordsAtPos(view.state.doc.toString().indexOf("Below the")).top; return [top(old), top(now)];`);
      near(below[0], below[1], `the text below, ${what}`);
      assert.equal(await page.run("return old.dom.querySelectorAll('.mlrt-diff-filler').length + now.dom.querySelectorAll('.mlrt-diff-filler').length;"), 0, `no room outside the table, ${what}`);
      return seen;
    };
    const seen = await level("at first");
    const find = (list, key) => list[0].rows.find(row => row.key === key);
    assert.ok(find(seen.original, "wraps").height > 50, "the short cell's row is as high as the long one's");
    assert.deepEqual(find(seen.modified, "link").cells, ["see [the guide](new.md) for more"], "a changed target shows its source");
    assert.deepEqual(find(seen.original, "link").marks, ["old"]);
    assert.deepEqual(find(seen.modified, "bold").cells, ["a **plain** word"], "so does new bold text");
    await screenshot("rendered-table-wrap");
    await page.run(`${cell("now", "same")}.focus(); win.getSelection().selectAllChildren(doc.activeElement); win.getSelection().collapseToEnd(); return true;`);
    await type(` ${long}`);
    await until(async () => (await documentText(small.modified)).includes(`| last | same ${long} |`), "the edit in the cell");
    await sleep(400);
    const edited = await level("after typing");
    assert.ok(find(edited.original, "last").height > 50, "the other side made room");
    const undo = { key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: process.platform === "darwin" ? 4 : 2 };
    // A long text is typed in several Undo steps.
    for (let step = 0; step < 60 && (await documentText(small.modified)) !== wrapping("new"); step++) {
      await workbench.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...undo }); await workbench.send("Input.dispatchKeyEvent", { type: "keyUp", ...undo });
      await sleep(40);
    }
    assert.equal(await documentText(small.modified), wrapping("new"), "Undo");
    await sleep(400);
    const undone = await level("after Undo");
    assert.ok(find(undone.original, "last").height < 50, "and gave it back");
    // One row grows by as much as another one shrinks: the table keeps its height.
    const link = key => `[...now.dom.querySelectorAll("tbody tr")].find(row => row.querySelector(".mlrt-table-cell").textContent.trim() === "${key}").querySelectorAll(".mlrt-table-cell")[1]`;
    for (const key of ["first", "second", "first"]) {
      await page.run(`${link(key)}.focus(); return true;`);
      await sleep(300);
      const rows = (await level(`with the caret in ${key}`)).modified[1].rows, high = Object.fromEntries(rows.map(row => [row.key, row.height]));
      assert.ok(high[key] > high[key === "first" ? "second" : "first"] + 15, `${key} shows its source`);
    }
    await page.run("doc.activeElement.blur(); return true;");
    await sleep(300);
    await level("without a caret");
  });

  await section("partner: room in a table goes with the rows it was made for", async () => {
    const text = version => ["# Title", "", "| Key | Value |", "| --- | --- |", "| one | 1 |", ...(version === "new" ? ["| two | 2 |", "| three | 3 |", "| four | 4 |"] : []), "| five | 5 |", "", "Below.", ""].join("\n");
    await closeAll();
    const pair = { original: path.join(workspace, "partner-before.md"), modified: path.join(workspace, "partner.md") };
    await writeFile(pair.original, text("old")); await writeFile(pair.modified, text("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "partner", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered(), gaps = () => page.run("return doc.querySelectorAll('.mlrt-table-gap').length;");
    await until(async () => await gaps() === 1, "a gap beside the added rows");
    // A press on it belongs to no row.
    await page.run(`const gap = doc.querySelector(".mlrt-table-gap .mlrt-diff-gap"), box = gap.getBoundingClientRect(), at = { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, clientX: box.left + 20, clientY: box.top + 5 };
      for (const kind of ["pointerdown", "pointerup"]) gap.dispatchEvent(new win.PointerEvent(kind, { ...at, button: 0, ctrlKey: true, metaKey: true }));
      gap.dispatchEvent(new win.MouseEvent("contextmenu", { ...at, button: 2 })); return true;`);
    await sleep(100);
    assert.deepEqual(await page.run("return ['.mlrt-table-cell-selected', '.mlrt-clipboard-menu'].map(name => doc.querySelectorAll(name).length);"), [0, 0], "no row beside it is selected and none has a menu");
    await api(`const document = vscode.workspace.textDocuments.find(open => open.uri.fsPath === ${JSON.stringify(pair.modified)}), edit = new vscode.WorkspaceEdit();
      edit.delete(document.uri, new vscode.Range(2, 0, 9, 0)); await vscode.workspace.applyEdit(edit);`);
    await until(async () => await gaps() === 0, "no gap once the other table is gone");
    await closeAll();
  });

  await section("tall: next and previous go to rows of a table higher than the window", async () => {
    // Far enough apart that one edited row shows at a time, on a tall window as well.
    const step = 50 * Math.ceil(await evaluate(workbench, "innerHeight") / 900), [one, two, three] = [30, 30 + step, 30 + 2 * step], gone = 30 + step + 15 * step / 50;
    const rows = version => ["# Title", "", "| Key | Value |", "| --- | --- |", ...Array.from({ length: 3 * step + 10 }, (_, row) => `| row ${row} | ${row % step === 30 && version === "new" ? "edited" : `value ${row}`} |`), "", "End.", ""].join("\n");
    await closeAll();
    // Files of their own: a file opened before comes back where it was left.
    const tall = { original: path.join(workspace, "tall-before.md"), modified: path.join(workspace, "tall.md") };
    await writeFile(tall.original, rows("old")); await writeFile(tall.modified, rows("new").replace(`| row ${gone} | value ${gone} |\n`, ""));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(tall.original)}, ${uri(tall.modified)}, "tall", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered();
    const place = () => page.run(`const pane = now.scrollDOM.getBoundingClientRect(); return [...now.dom.querySelectorAll("tr.mlrt-diff-line, tr.mlrt-table-gap")].filter(row => { const box = row.getBoundingClientRect(); return box.bottom > pane.top + pane.height / 4 && box.top < pane.bottom - pane.height / 4; }).map(row => row.querySelector(".mlrt-table-cell")?.textContent.trim() ?? "gap");`);
    const visited = [];
    for (const command of ["nextChange", "nextChange", "nextChange", "nextChange", "previousChange", "nextChange", "nextChange"]) {
      await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.${command}");`);
      await sleep(250);
      visited.push(await place());
    }
    assert.deepEqual(visited, [[`row ${one}`], [`row ${two}`], ["gap"], [`row ${three}`], ["gap"], [`row ${three}`], [`row ${one}`]]);
    assertLevel(await tablesOnPage(page));
    const marks = await page.run(`const ruler = doc.querySelector(".mlrt-diff-overview").getBoundingClientRect(); return {
      marks: [...doc.querySelectorAll(".mlrt-diff-marks-modified > div")].map(mark => (mark.getBoundingClientRect().top - ruler.top) / ruler.height),
      rows: [...now.dom.querySelectorAll("tr.mlrt-diff-line")].map(row => (row.getBoundingClientRect().top - now.scrollDOM.getBoundingClientRect().top + now.scrollDOM.scrollTop) / now.scrollDOM.scrollHeight) };`);
    assert.equal(marks.marks.length, 3, "a mark for every edited row");
    marks.rows.forEach((row, index) => near(marks.marks[index], row, `mark of edited row ${index}`, 0.01));
  });

  /** Moves the mouse to a place in the page on show, counted from its corner, and presses there when asked to. */
  const mouse = async ({ x, y }, press = true) => {
    const frame = await evaluate(workbench, `(() => { const box = [...document.querySelectorAll("iframe.webview")].find(frame => frame.offsetWidth > 0 && getComputedStyle(frame).visibility !== "hidden").getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
    const at = { x: frame.x + x, y: frame.y + y };
    await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    if (!press) return;
    await workbench.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
    await workbench.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 });
  };
  /** The arrows on show: their extent, the middle of their button, and where their pane begins. */
  const arrows = page => page.run(`const strip = doc.querySelector(".mlrt-diff-actions"), top = strip.getBoundingClientRect().top;
    return [...strip.querySelectorAll(".mlrt-diff-action")].map(item => { const box = item.getBoundingClientRect(), button = item.querySelector("button"), at = button.getBoundingClientRect(), style = win.getComputedStyle(button);
      return { label: button.title, top: box.top - top, height: box.height, width: box.width, left: box.left - doc.querySelector(".mlrt-diff").getBoundingClientRect().left, button: at.top - top, size: [at.width, at.height], x: at.left + at.width / 2, y: at.top + at.height / 2,
        opacity: win.getComputedStyle(item).opacity, color: style.color, background: style.backgroundColor, line: win.getComputedStyle(item, "::before").borderLeft }; });`);
  await section("arrows: they look like the stock ones and stand where those do", async () => {
    await closeAll();
    await openStock();
    await stockChanges();
    await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 600 });
    // Longer than an arrow takes to fade.
    await sleep(900);
    const stock = await evaluate(workbench, `(() => { const root = document.querySelector(".monaco-diff-editor"), frame = root.getBoundingClientRect();
      return [...root.querySelectorAll(".gutterItem")].map(item => { const box = item.getBoundingClientRect(), extent = item.querySelector(".background").getBoundingClientRect(), bar = item.querySelector(".actions-container"), at = bar.getBoundingClientRect(), label = item.querySelector(".action-label");
        return { opacity: getComputedStyle(item).opacity, label: label.getAttribute("aria-label"), top: extent.top - frame.top, height: extent.height, width: box.width, left: box.left - frame.left, button: at.top - frame.top, size: [at.width, at.height],
          color: getComputedStyle(label).color, background: getComputedStyle(bar).backgroundColor, line: getComputedStyle(item.querySelector(".background")).borderLeft }; }).sort((a, b) => a.top - b.top); })()`);
    await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await evaluate(workbench, `(() => { const box = document.querySelector(".monaco-diff-editor .gutter").getBoundingClientRect(); return { x: box.left + 17, y: box.top + 300 }; })()`)) });
    await sleep(400);
    await screenshot("stock-arrows");
    await toggle();
    const page = await rendered();
    await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 600 });
    await sleep(900);
    const shown = (await arrows(page)).sort((a, b) => a.top - b.top);
    assert.ok(stock.length > 2, `${stock.length} stock arrows`);
    // Below the first table the rendered lines stand elsewhere.
    const compared = stock.filter(({ top }) => top < 34 * 18);
    assert.ok(compared.length > 1, `${compared.length} arrows to compare`);
    for (const [index, expected] of compared.entries()) {
      const seen = shown[index], what = `arrow ${index + 1}, stock ${JSON.stringify(expected)}, rendered ${JSON.stringify(seen)}`;
      for (const name of ["top", "height", "width", "left", "button"]) near(seen[name], expected[name], `${name} of ${what}`, 1);
      near(seen.size[0], expected.size[0], `width of the button of ${what}`); near(seen.size[1], expected.size[1], `height of the button of ${what}`);
      for (const name of ["label", "opacity", "color", "background", "line"]) assert.equal(seen[name], expected[name], `${name} of ${what}`);
    }
    // The one beside the caret is always there.
    assert.deepEqual(compared.map(({ opacity }) => opacity), compared.map((_, index) => index === 0 ? "1" : "0"));
    await mouse(shown[0], false);
    await until(async () => (await arrows(page)).every(({ opacity }) => opacity === "1"), "all arrows under the pointer");
    await screenshot("rendered-arrows");
    // A short way, for which the editor has all lines and measures nothing.
    const scrollTop = () => page.run("return now.scrollDOM.scrollTop;"), place = { x: 1000, y: 500 };
    for (const deltaY of [60, 45, -30]) {
      const from = await scrollTop(), before = await arrows(page);
      await workbench.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...place, deltaX: 0, deltaY });
      await until(async () => await scrollTop() !== from, "the wheel scrolled");
      const by = await scrollTop() - from, after = await arrows(page), kept = before.filter(({ top, height }) => top - by > 0 && top + height - by < 400);
      assert.ok(kept.length > 1, "arrows stay in view");
      for (const { top, height } of kept) assert.ok(after.some(seen => Math.abs(seen.top - (top - by)) < 0.5 && Math.abs(seen.height - height) < 0.5), `the arrow at ${top} goes along by ${by}: ${JSON.stringify(after.map(seen => seen.top))}`);
    }
  });

  /** What stands where in the inline view: numbers of both sides, colored lines, the arrows and the overview's marks. */
  const inlineLayout = page => page.run(`const frame = doc.querySelector(".mlrt-diff").getBoundingClientRect(), round = value => Math.round(value * 100) / 100;
    const box = element => { const rect = element.getBoundingClientRect(); return { left: round(rect.left - frame.left), right: round(rect.right - frame.left), top: round(rect.top - frame.top), bottom: round(rect.bottom - frame.top) }; };
    const numbers = view => Object.fromEntries([...view.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].filter(element => element.style.visibility !== "hidden" && element.textContent)
      .map(element => [element.textContent, { top: box(element).top, right: round(box(element).right - parseFloat(win.getComputedStyle(element).paddingRight)) }]));
    const lines = view => [...view.contentDOM.querySelectorAll(".cm-line.mlrt-diff-line")].filter(line => win.getComputedStyle(line).visibility === "visible")
      .map(line => ({ ...box(line), text: line.textContent, tint: win.getComputedStyle(line).boxShadow.match(/rgba?\\([^)]*\\)/g)?.at(-1) }));
    return { inline: doc.querySelector(".mlrt-diff").classList.contains("mlrt-diff-inline"), numbers: { original: numbers(old), modified: numbers(now) }, removed: lines(old), added: lines(now),
      marks: [...doc.querySelectorAll(".mlrt-diff-marks > div")].map(element => ({ original: element.parentElement.classList.contains("mlrt-diff-marks-original"), top: box(element).top })) };`);
  const setDiff = (name, value) => api(`await vscode.workspace.getConfiguration("diffEditor").update(${JSON.stringify(name)}, ${JSON.stringify(value)}, vscode.ConfigurationTarget.Global);`);

  // Boxes and styles can agree while the picture does not: a fill as high as its letters leaves stripes between rows. This comes
  // before any other inline comparison: after one, the stock editor does not wrap the original side for a while.
  await section("pixels: the shading is that of the stock diff, pixel by pixel", async () => {
    const shaded = { original: path.join(workspace, "shaded-before.md"), modified: path.join(workspace, "shaded.md") };
    const long = (word, count = 3) => Array.from({ length: count }, (_, index) => `Part ${index + 1} of this paragraph has some ${word} words, and it goes on until the row ends.`).join(" ");
    // Text without Markdown, which looks the same in both: added, removed and partly changed lines that wrap, empty ones, joined ones and places without text.
    const text = isNew => ["Shading", "", "Same line.", ...isNew ? [long("added")] : [], "The line below.", `Starts the same. ${isNew ? `And then ${long("other")}` : "Short."}`, "Between.",
      `${long("plain", 2)} ${isNew ? "new" : "old"} ${long("plain", 1)}`, "Between.", ...isNew ? [] : [long("removed"), "And one more that goes."], "Kept.",
      `Text ${isNew ? "with more " : ""}inside.`, `Text ${isNew ? "" : "with more "}inside.`, "Kept.", ...isNew ? ["", ""] : [], "Kept too.", ...isNew ? ["Two lines are one now."] : ["Two lines", "are one now."], "Kept.",
      `The end changes${isNew ? " here" : ""}`, "Kept.", `Tall lyg ${isNew ? "\u00c5y" : "\u00c4y"} gyl`, "Kept.", `One word${isNew ? "." : `, then a lot that goes away and wraps onto the next row, ${long("old", 2)}`}`, "Last.", ""].join("\n");
    await writeFile(shaded.original, text(false)); await writeFile(shaded.modified, text(true));
    try {
      // In high contrast the stock diff moves old lines above the new ones by the width of their frame. They stay in line here.
      for (const layout of /High Contrast/.test(theme) ? ["side"] : ["side", "inline"]) {
        await closeAll();
        await setDiff("renderSideBySide", layout === "side");
        await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(shaded.original)}, ${uri(shaded.modified)}, "shading", { preview: true });`);
        await stockChanges();
        // The arrows of all changes show while the pointer is over their strip. The stock editor can still take it to be there from an earlier section.
        const strip = await evaluate(workbench, `(() => { const box = document.querySelector(".monaco-diff-editor .gutter").getBoundingClientRect(); return { x: box.left + 17, y: box.top + 300 }; })()`);
        // It ends above both sides, where the sliders of the scrollbars fade as well.
        for (const at of [{ x: strip.x, y: strip.y }, { x: strip.x + 200, y: strip.y }, { x: strip.x + 200, y: strip.y - 312 }]) { await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }); await sleep(100); }
        // A caret blinks in either picture as it likes.
        await evaluate(workbench, `document.querySelectorAll(".monaco-diff-editor .cursors-layer").forEach(layer => { layer.style.visibility = "hidden"; })`);
        await sleep(2000);
        const areas = await evaluate(workbench, `(() => {
          const frame = document.querySelector(".monaco-diff-editor"), box = frame.getBoundingClientRect(), ratio = devicePixelRatio;
          // With the place of each scrollbar, where the caret has a mark. Inline, the original has none.
          const bars = [...frame.querySelectorAll("${layout === "side" ? ".editor" : ".editor.modified"} .overflow-guard > .editor-scrollable > .scrollbar.vertical")].map(bar => bar.getBoundingClientRect()).filter(bar => bar.width > 0 && bar.height > 0).sort((a, b) => a.left - b.left);
          let left = box.left;
          const strip = frame.querySelector(".diffOverview").getBoundingClientRect(), // Inline, the red marks of old lines that wrap are longer here: as high as what shows. Stock counts such a line as one row.
            marks = { left: Math.ceil((strip.left + ${layout === "side" ? 0 : 15}) * ratio), right: Math.floor(strip.right * ratio) - 2, top: Math.ceil(strip.top * ratio) + 2, bottom: Math.floor(strip.bottom * ratio) - 2 };
          // In the middle of its scrollbar the stock editor marks the words like the one at the caret, which this one does not.
          const beside = area => area.right > strip.left * ratio - 4 ? [{ ...area, right: Math.floor((strip.left - 10) * ratio) }, { ...area, left: Math.ceil((strip.left - 3) * ratio) }] : [area];
          return bars.map(bar => { const area = { left: Math.ceil(left * ratio) + 2, right: Math.floor(Math.min(bar.right, strip.left) * ratio), top: Math.ceil(box.top * ratio) + 2, bottom: Math.floor(box.bottom * ratio) - 2 }; left = bar.right; return area; }).flatMap(beside).concat(marks);
        })()`);
        assert.equal(areas.filter(({ left, right }) => right - left > 400).length, layout === "side" ? 2 : 1, JSON.stringify(areas));
        const stock = await screenshot(`stock-pixels-${layout}`);
        await toggle();
        const shown = await rendered();
        await shown.run("doc.querySelectorAll('.cm-cursorLayer').forEach(layer => { layer.style.visibility = 'hidden'; }); return true;");
        await sleep(2000);
        const ours = await screenshot(`rendered-pixels-${layout}`);
        assert.equal(ours.width, stock.width);
        const ratio = await evaluate(workbench, "devicePixelRatio");
        for (const area of areas.filter(({ left, right }) => right > left)) {
          const differences = pictureDifferences(stock, ours, area, area === areas.at(-1) && !Number.isInteger(ratio)), { fills, edges, blended, turned, ends, places, along } = differences, share = edges / ((area.right - area.left) * (area.bottom - area.top));
          if (process.argv.includes("--colors")) console.log(layout, area, { fills, edges, blended, turned, ends, share }, JSON.stringify(along));
          assertNoStripes(differences, ratio, layout);
          assertMarksInPlace(differences, layout);
          // With frames for colors, stock also frames the start of a line whose line break before it changed: an empty frame two pixels wide.
          assert.ok(fills <= (/High Contrast/.test(theme) ? 200 : 0), `${layout}: ${fills} pixels of the shading differ, first at ${JSON.stringify(places)}`);
          assert.ok(share < 0.002, `${layout}: ${edges} pixels of letters and edges differ, ${(share * 100).toFixed(2)} %`);
        }
        // The thin line at the left of the scrollbar is one device pixel wide, too narrow to count as a fill above. High contrast has frames there.
        const { left: marksLeft, top: marksTop, bottom: marksBottom } = areas.at(-1), thinLine = marksLeft - Math.round((layout === "side" ? 14 : 29) * ratio), wrong = [];
        const colorAt = ({ width, pixels: { data, channels } }, y) => [0, 1, 2].map(channel => data[(y * width + thinLine) * channels + channel]);
        for (let y = marksTop; y < marksBottom; y++) if (Math.max(...colorAt(stock, y).map((value, channel) => Math.abs(value - colorAt(ours, y)[channel]))) > 6) wrong.push([y, colorAt(stock, y), colorAt(ours, y)]);
        if (!/High Contrast/.test(theme)) assert.deepEqual(wrong.slice(0, 4), [], `${layout}: the thin line has other colors in ${wrong.length} places`);
      }
    } finally {
      await setDiff("renderSideBySide", undefined);
    }
    // In a cell the color of changed characters is painted in another way. Each of its rows joins the next there too. High contrast has frames for colors.
    if (/High Contrast/.test(theme)) return;
    await closeAll();
    const cells = isNew => ["| Key | Text |", "| --- | --- |", `| wraps | ${isNew ? long("entirely other", 6) : "Short."} |`, ""].join("\n");
    await writeFile(shaded.original, cells(false)); await writeFile(shaded.modified, cells(true));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(shaded.original)}, ${uri(shaded.modified)}, "cells", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered();
    await page.run("doc.activeElement.blur(); return true;");
    await sleep(300);
    const { rows, ratio } = await page.run(`const range = [...win.CSS.highlights.get("mlrt-diff-cell-text")].filter(range => now.dom.contains(range.startContainer)).sort((a, b) => b.toString().length - a.toString().length)[0];
      return { rows: [...range.getClientRects()].filter(row => row.width > 20).map(({ left, top, right, bottom }) => ({ left, top, right, bottom })), ratio: win.devicePixelRatio };`);
    assert.ok(rows.length > 2, `the cell wraps: ${rows.length}`);
    const pixel = await webviewPixels(), last = rows.at(-1), inside = [];
    // Down through the rows: at every height, the most frequent color is that of the fill.
    for (let y = rows[0].bottom - 3; y < last.top + 3; y += 1 / ratio) {
      const seen = new Map();
      for (let x = Math.max(...rows.map(row => row.left)) + 1; x < Math.min(...rows.map(row => row.right)) - 1; x += 1 / ratio) { const key = pixel(x, y).join(); seen.set(key, (seen.get(key) ?? 0) + 1); }
      inside.push([...seen].sort((a, b) => b[1] - a[1])[0][0]);
    }
    if (process.argv.includes("--colors")) console.log("cells", rows.map(row => [row.top * ratio, row.bottom * ratio]), inside.join(" "));
    const fill = inside.map(color => color.split(",").map(Number)), farthest = Math.max(...fill.flatMap(color => color.map((value, index) => Math.abs(value - fill[0][index]))));
    assert.ok(farthest <= 3, `rows of changed text in a cell have gaps between them: ${[...new Set(inside)].join("; ")}`);
    await screenshot("rendered-pixels-cells");
  });

  await section("pixel states: scrollbars under the pointer and held, and selected text, look like those of the stock diff", async () => {
    const shaded = { original: path.join(workspace, "shaded-before.md"), modified: path.join(workspace, "shaded.md") };
    const long = (word, count = 3) => Array.from({ length: count }, (_, index) => `Part ${index + 1} of this paragraph has some ${word} words, and it goes on until the row ends.`).join(" ");
    const text = isNew => ["Shading", "", "Same line.", ...isNew ? [long("added")] : [], "The line below.", `Starts the same. ${isNew ? `And then ${long("other")}` : "Short."}`, "Between.",
      `${long("plain", 2)} ${isNew ? "new" : "old"} ${long("plain", 1)}`, "Between.", ...isNew ? [] : [long("removed"), "And one more that goes."], "Kept.",
      ...Array.from({ length: 70 }, (_, index) => `Filler ${index}.`), `Last ${isNew ? "new" : "old"}.`, ...Array.from({ length: 30 }, (_, index) => `End ${index}.`), ""].join("\n");
    await writeFile(shaded.original, text(false)); await writeFile(shaded.modified, text(true));
    // For a while after an inline comparison the stock editor does not wrap the original side, which then has other gaps. Opened anew it does.
    const wraps = () => evaluate(workbench, `(() => { const rows = [...document.querySelectorAll(".monaco-diff-editor .editor.original .view-line")].filter(line => /removed/u.test(line.textContent)); return rows.length > 1; })()`);
    for (let attempt = 1; ; attempt++) {
      await closeAll();
      await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(shaded.original)}, ${uri(shaded.modified)}, "states", { preview: true });`);
      await stockChanges();
      if (await until(wraps, "the original side wraps", 2000).catch(error => { if (attempt === 5) throw error; return false; })) break;
    }
    const root = await evaluate(workbench, `(() => { const box = document.querySelector(".monaco-diff-editor").getBoundingClientRect(); return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, ratio: devicePixelRatio }; })()`);
    const move = async (x, y) => { await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x - 3, y }); await sleep(80); await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); };
    const press = type => (x, y) => workbench.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    const middle = (root.left + root.right) / 2, away = [middle + 200, root.top - 12];
    const shots = async (name, page) => {
      const hide = page ? () => page.run("doc.querySelectorAll('.cm-cursorLayer').forEach(layer => { layer.style.visibility = 'hidden'; }); return true;") : () => evaluate(workbench, `document.querySelectorAll(".monaco-diff-editor .cursors-layer").forEach(layer => { layer.style.visibility = "hidden"; })`);
      const taken = {};
      await hide();
      await move(...away); await sleep(2000);
      await move(middle + 300, root.top + 200); await sleep(1000);
      taken.hover = await screenshot(`${name}-state-hover`);
      await move(root.right - 37, root.top + 60); await sleep(700);
      taken.slider = await screenshot(`${name}-state-slider`);
      await press("mousePressed")(root.right - 37, root.top + 60); await sleep(200);
      taken.pressed = await screenshot(`${name}-state-pressed`);
      await press("mouseReleased")(root.right - 37, root.top + 60);
      await move(root.right - 15, root.top + 60); await sleep(700);
      taken.marks = await screenshot(`${name}-state-marks`);
      await press("mousePressed")(root.right - 15, root.top + 60); await sleep(200);
      taken.marksPressed = await screenshot(`${name}-state-marks-pressed`);
      await press("mouseReleased")(root.right - 15, root.top + 60);
      // It stays over the text from here. A pointer moved by this protocol never tells a page in a tab that it left.
      await move(middle + 300, root.top + 200); await sleep(1500);
      if (page) await page.run(`const from = now.state.doc.line(4).from + 60, to = now.state.doc.line(8).from + 200; now.focus(); now.dispatch({ selection: { anchor: from, head: to } }); return true;`);
      else await api(`const editor = vscode.window.visibleTextEditors.find(editor => editor.document.uri.fsPath === ${JSON.stringify(shaded.modified)}); editor.selection = new vscode.Selection(3, 60, 7, 200);`);
      await hide(); await sleep(1500);
      taken.selection = await screenshot(`${name}-state-selection`);
      return taken;
    };
    // VS Code can remember other places of the carets for these files.
    const start = async () => {
      await api(`const editor = vscode.window.visibleTextEditors.find(editor => editor.document.uri.fsPath === ${JSON.stringify(shaded.modified)}); editor.selection = new vscode.Selection(3, 0, 3, 0); editor.revealRange(new vscode.Range(0, 0, 0, 0));
        const other = vscode.window.visibleTextEditors.find(editor => editor.document.uri.fsPath === ${JSON.stringify(shaded.original)}); if (other) other.selection = new vscode.Selection(0, 0, 0, 0);`);
      await sleep(500);
    };
    await start();
    const stock = await shots("stock");
    await start();
    await toggle();
    const page = await rendered();
    await page.run("return true;");
    await sleep(800);
    const ours = await shots("rendered", page);
    // Without the middle of the right scrollbar, where the stock editor marks the words like the one at the caret.
    const strip = root.right - 30, area = (left, right) => ({ left: Math.ceil(left * root.ratio), right: Math.floor(right * root.ratio), top: Math.ceil(root.top * root.ratio) + 2, bottom: Math.floor(root.bottom * root.ratio) - 2 });
    const isFramed = /High Contrast/.test(theme);
    // In high contrast the slider of the stock diff is gone while it is held. Here it stays.
    for (const name of Object.keys(stock).filter(name => !isFramed || !/pressed/iu.test(name))) for (const [place, part] of Object.entries({ "both sides": area(root.left + 1, strip - 10), "the end of the scrollbar": area(strip - 3, strip), "the marks": area(strip + 1, root.right - 1) })) {
      const differences = pictureDifferences(stock[name], ours[name], part, place === "the marks" && !Number.isInteger(root.ratio)), { fills, edges, blended, turned, ends, places, along } = differences, share = edges / ((part.right - part.left) * (part.bottom - part.top));
      if (process.argv.includes("--colors")) console.log("state", name, place, { fills, edges, blended, turned, ends, share }, JSON.stringify(along));
      assertNoStripes(differences, root.ratio, `${name}, ${place}`);
      if (place === "the marks") assertMarksInPlace(differences, name);
      assert.ok(fills <= (isFramed ? 200 : 0), `${name}, ${place}: ${fills} pixels differ, first at ${JSON.stringify(places)}`);
      assert.ok(share < 0.002, `${name}, ${place}: ${edges} pixels of letters and edges differ, ${(share * 100).toFixed(2)} %`);
    }
  });

  await section("inline: old lines stand above the new ones, as in the stock diff", async () => {
    await closeAll();
    await setDiff("renderSideBySide", false);
    await openStock();
    await stockChanges();
    await sleep(500);
    const stock = await evaluate(workbench, `(() => { const root = document.querySelector(".monaco-diff-editor"), frame = root.getBoundingClientRect(), round = value => Math.round(value * 100) / 100;
      const box = element => { const rect = element.getBoundingClientRect(); return { left: round(rect.left - frame.left), right: round(rect.right - frame.left), top: round(rect.top - frame.top), bottom: round(rect.bottom - frame.top) }; };
      const numbers = name => Object.fromEntries([...root.querySelectorAll(".editor." + name + " .line-numbers")].filter(element => element.textContent).map(element => [element.textContent, { top: box(element).top, right: box(element).right }]));
      return { numbers: { original: numbers("original"), modified: numbers("modified") }, removed: [...root.querySelectorAll(".view-zones .view-lines.line-delete, .view-zones .line-delete .view-lines")].map(element => ({ ...box(element), color: getComputedStyle(element).backgroundColor })),
        added: [...root.querySelectorAll(".editor.modified .view-overlays .line-insert")].map(element => ({ ...box(element), color: getComputedStyle(element).backgroundColor })),
        arrows: [...root.querySelectorAll(".gutterItem .background")].map(box).sort((a, b) => a.top - b.top) }; })()`);
    await screenshot("stock-inline");
    await toggle();
    const page = await rendered();
    await sleep(300);
    await screenshot("rendered-inline");
    const seen = await inlineLayout(page);
    assert.equal(seen.inline, true);
    for (const side of ["original", "modified"]) {
      const lines = Object.keys(stock.numbers[side]).filter(line => Number(line) <= 34 && line in seen.numbers[side]);
      assert.ok(lines.length > 20, `${side}: ${lines.length} rows compared`);
      for (const line of lines) for (const name of ["top", "right"]) near(seen.numbers[side][line][name], stock.numbers[side][line][name], `${side} line ${line}, ${name}`);
    }
    // Stock has one box for the lines of a change that are gone, and one for each new line. Below the first table the rendered lines stand elsewhere.
    const above = 34 * 18, gone = stock.removed.filter(({ top }) => top >= 0 && top < above), added = stock.added.filter(({ top }) => top < above);
    assert.ok(gone.length > 2 && added.length > 5, "enough lines to compare");
    for (const box of gone) {
      const lines = seen.removed.filter(({ top, bottom }) => top > box.top - 1 && bottom < box.bottom + 1);
      assert.ok(lines.length > 0, `old lines at ${box.top}`);
      near(lines[0].top, box.top, "top of old lines"); near(lines.at(-1).bottom, box.bottom, "end of old lines"); near(lines[0].left, box.left, "left edge of old lines");
      for (const { tint } of lines) assert.equal(tint, box.color, "color of old lines");
    }
    for (const box of added) {
      const line = seen.added.find(({ top }) => Math.abs(top - box.top) < 1);
      assert.ok(line, `a new line at ${box.top}`);
      near(line.left, box.left, "left edge of a new line"); assert.equal(line.tint, box.color, "color of a new line");
    }
    const beside = (await arrows(page)).sort((a, b) => a.top - b.top);
    for (const [index, expected] of stock.arrows.filter(({ top }) => top < above).entries()) {
      near(beside[index].top, expected.top, "an arrow reaches from the old lines"); near(beside[index].top + beside[index].height, expected.bottom, "to the end of the new ones");
    }
    await page.run(`now.scrollDOM.scrollTop = now.lineBlockAt(now.state.doc.toString().indexOf("## DF-T1")).top - 20;`);
    await sleep(400);
    await screenshot("rendered-inline-tables");
    /** Every line that did not change has both numbers beside it at one height, in the text and in tables. */
    const levels = await page.run(`const tops = (view, selector, read) => [...view.dom.querySelectorAll(selector)].filter(element => read(element) && element.style.visibility !== "hidden" && win.getComputedStyle(element).visibility === "visible" && element.getClientRects().length > 0)
        .map(element => [Number(read(element)), Math.round(element.getBoundingClientRect().top * 100) / 100]);
      const before = new Map([...tops(old, ".cm-lineNumbers .cm-gutterElement", element => element.textContent), ...tops(old, ".mlrt-table-widget .mlrt-table-source-line", element => element.textContent),
        ...tops(now, "[data-original-line]", element => element.dataset.originalLine)]);
      const after = new Map([...tops(now, ".cm-lineNumbers .cm-gutterElement", element => element.textContent), ...tops(now, ".mlrt-table-widget .mlrt-table-source-line", element => element.textContent)]);
      return { before: [...before], after: [...after], texts: [old, now].map(view => view.state.doc.toString().split("\\n")) };`);
    const after = new Map(levels.after), [oldLines, newLines] = levels.texts;
    // Lines 51 to 70 of the original are the same number further down by at most one, so the text tells the partner.
    let compared = 0;
    for (const [line, top] of levels.before) for (const shift of [0, 1, 2]) {
      const text = oldLines[line - 1];
      if (!text || newLines[line - 1 + shift] !== text || newLines.filter(other => other === text).length > 1 || !after.has(line + shift)) continue;
      near(after.get(line + shift), top, `line ${line} of the original beside its partner`); compared++;
    }
    assert.ok(compared > 12, `${compared} lines level`);
  });
  await setDiff("renderSideBySide", undefined);

  for (const inline of [false, true]) await section(`${inline ? "bring inline" : "bring"}: each arrow brings its change over, in one Undo step`, async () => {
    await setDiff("renderSideBySide", inline ? false : undefined);
    const version = kind => ["# Title", "", `The ${kind === "old" ? "old" : "new"} cat and the ${kind === "old" ? "old" : "new"} dog.`, "", "Same.", ...(kind === "old" ? ["Gone.", ""] : [""]), "| Key | Text | Number |", "| --- | --- | --- |",
      `| first | ${kind === "old" ? "before" : "after"} | ${kind === "old" ? 1 : 11} |`, ...(kind === "old" ? [] : ["| added | row | 5 |"]), "| last | same | 2 |", "", ...(kind === "old" ? [] : ["Added."]), "The end.", ""].join(kind === "old" ? "\n" : "\r\n");
    const pair = { original: path.join(workspace, "bring-before.md"), modified: path.join(workspace, "bring.md") }, now = version("new"), lines = text => text.replace(/\r\n/g, "\n").split("\n");
    await closeAll();
    await writeFile(pair.original, version("old")); await writeFile(pair.modified, now);
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "bring", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered();
    assert.equal(await page.run(`return !!doc.querySelector(".mlrt-diff-inline");`), inline);
    await page.run("doc.activeElement.blur(); return true;");
    const settled = count => until(async () => await page.run("return now.state.doc.toString();") === lines(now).join("\n") && await page.run(`return doc.querySelector(".mlrt-diff-actions").ariaBusy;`) === "false" && (await arrows(page)).length === count, `${count} arrows`).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await arrows(page))}`); });
    const undo = async what => {
      await api(`await vscode.commands.executeCommand("undo");`);
      await until(async () => (await documentText(pair.modified)) === now, `one Undo after ${what}`);
      await page.run("doc.activeElement.blur(); now.dispatch({ selection: { anchor: 0 } }); return true;");
      await settled(4);
    };
    const press = async (index, what, change) => {
      const before = await arrows(page);
      await mouse(before[index]);
      const expected = change(lines(now)).join("\r\n");
      await until(async () => (await documentText(pair.modified)) !== now, `a change from ${what}`, 3000).catch(async error => {
        const { x, y } = before[index], state = await page.run(`const at = doc.elementFromPoint(${x}, ${y}); return { hit: at && at.outerHTML.slice(0, 160), focus: doc.activeElement.className, selected: doc.querySelectorAll(".mlrt-document-range-selected").length, busy: doc.querySelector(".mlrt-diff-actions").ariaBusy };`);
        throw new Error(`${error.message}: ${JSON.stringify({ state, before, after: await arrows(page) })}`);
      });
      assert.equal(await documentText(pair.modified), expected, what);
      assert.equal(await page.run("return now.dom.contains(doc.activeElement);"), true, `the focus is in the modified side after ${what}`);
      await undo(what);
    };
    const set = (line, text) => list => list.map((each, index) => index === line ? text : each);
    await settled(4);
    await press(0, "a changed line", set(2, "The old cat and the old dog."));
    await press(1, "removed lines", list => [...list.slice(0, 5), "Gone.", ...list.slice(5)]);
    await press(2, "a changed and an added row", list => [...list.slice(0, 8), "| first | before | 1 |", ...list.slice(10)]);
    await press(3, "an added line", list => list.filter(line => line !== "Added."));

    const chosen = async what => {
      // The line with the caret is one of the changed ones.
      assert.match(await page.run(`return win.getComputedStyle([...now.dom.querySelectorAll(".cm-line.mlrt-diff-line")].find(line => line.textContent.startsWith("The "))).boxShadow;`), /High Contrast/.test(theme) ? /inset/ : /rgba?\((?!0, 0, 0, 0\))[^)]*\) 0px 0px 0px 100000px inset/, `the changed line keeps its color with ${what} selected`);
      await until(async () => (await arrows(page)).length === 1, `one arrow for ${what}`).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await arrows(page))}`); });
      const [arrow] = await arrows(page);
      assert.equal(arrow.label, "Revert Selection"); assert.equal(arrow.opacity, "1", `shown without the pointer, ${what}`);
    };
    await page.run(`now.focus(); const from = now.state.doc.line(3).from + 4; now.dispatch({ selection: { anchor: from, head: from + 3 } }); return true;`);
    await chosen("one word");
    await press(0, "one selected word", set(2, "The old cat and the new dog."));
    await page.run(`now.focus(); const { from } = now.state.doc.line(3); now.dispatch({ selection: { anchor: from + 5, head: now.state.doc.line(3).to - 6 } }); return true;`);
    await chosen("two words");
    await press(0, "two changes in one selection", set(2, "The old cat and the old dog."));
    const textLine = text => `[...now.dom.querySelectorAll(".cm-line")].find(line => line.textContent === ${JSON.stringify(text)})`;
    /** Drags from the middle of one cell, or of a line, to that of another. */
    const drag = async (from, to) => {
      const places = await page.run(`return [${from.endsWith(".") ? textLine(from) : cell("now", from)}, ${to.endsWith(".") ? textLine(to) : cell("now", to)}].map(cell => { const box = cell.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });`);
      const frame = await evaluate(workbench, `(() => { const box = [...document.querySelectorAll("iframe.webview")].find(frame => frame.offsetWidth > 0 && getComputedStyle(frame).visibility !== "hidden").getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
      const [a, b] = places.map(({ x, y }) => ({ x: x + frame.x, y: y + frame.y }));
      await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...a });
      await workbench.send("Input.dispatchMouseEvent", { type: "mousePressed", ...a, button: "left", buttons: 1, clickCount: 1 });
      for (let step = 1; step <= 5; step++) { await workbench.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x + (b.x - a.x) * step / 5, y: a.y + (b.y - a.y) * step / 5, button: "left", buttons: 1 }); await sleep(20); }
      await workbench.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...b, button: "left", buttons: 0, clickCount: 1 });
      await sleep(100);
    };
    await drag("first", "after");
    await chosen("selected cells");
    await screenshot("rendered-arrow-selection");
    // In every theme the letters of a selected cell stand out from its fill. Measured on the picture, inside the frame of the cell.
    const chosenCells = await page.run(`return [...now.contentDOM.querySelectorAll(".mlrt-table-cell-selected")].map(cell => { const box = cell.getBoundingClientRect(); return { text: cell.textContent.trim(), x: box.left + 5, y: box.top + 5, right: box.right - 5, bottom: box.bottom - 5 }; });`);
    const painted = await webviewPixels(), light = color => { const [r, g, b] = color.map(value => value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    assert.ok(chosenCells.length > 0, "cells are selected");
    for (const { text, x, y, right, bottom } of chosenCells) {
      const values = [];
      for (let across = x; across < right; across += 0.5) for (let down = y; down < bottom; down += 0.5) values.push(light(painted(across, down).slice(0, 3)));
      const ratio = (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      // Selected changed words of the stock diff have about 2.8 in the dark theme.
      assert.ok(ratio >= 3, `"${text}" can be read while it is selected: ${ratio.toFixed(2)}`);
    }
    await press(0, "selected cells", set(8, "| first | before | 11 |"));
    await drag("added", "5");
    await chosen("a selected row");
    await press(0, "a selected added row", list => list.filter(line => !line.includes("added")));
    // Such a selection is one range from the table's start, or to the end of a cell. What counts is what is shown.
    const shownCells = () => page.run(`return [...now.dom.querySelectorAll(".mlrt-document-range-selected")].map(cell => cell.textContent.trim());`);
    await drag("row", "The end.");
    assert.deepEqual(await shownCells(), ["added", "row", "5", "last", "same", "2"]);
    await chosen("the last rows and text below them");
    await screenshot("rendered-arrow-mixed-selection");
    await press(0, "rows and the text below them", list => list.filter(line => !line.includes("added") && line !== "Added."));
    await drag("Same.", "added");
    assert.deepEqual(await shownCells(), ["Key", "first", "added"]);
    await chosen("text and the first cells below it");
    await press(0, "text and the first cells below it", list => [...list.slice(0, 5), "Gone.", ...list.slice(5)]);
    await page.run(`${cell("now", "11")}.focus(); win.getSelection().selectAllChildren(doc.activeElement); return true;`);
    await chosen("text in a cell");
    await press(0, "text in a cell", set(8, "| first | after | 1 |"));
  });

  await section("inline work: removed lines can be copied, menus lie above them, and typing keeps the view", async () => {
    await closeAll();
    await setDiff("renderSideBySide", false);
    const pair = { original: path.join(workspace, "inline-before.md"), modified: path.join(workspace, "inline.md") };
    const rows = ["| Key | Text |", "| --- | --- |", "| one | first |", "| two | second |"];
    await writeFile(pair.original, ["# Title", "", "Same line.", "Removed **bold** line.", "Removed as well.", ...rows, "", "End.", "", "[toc]", "", "Last.", ""].join("\n"));
    await writeFile(pair.modified, ["# Title", "", "Same line.", ...rows.map(row => row.replace("second", "other")), "", "End.", "", "Last.", ""].join("\n"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "inline", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered();
    const place = selector => page.run(`const box = (${selector}).getBoundingClientRect(); return { x: box.left + 12, y: box.top + box.height / 2, left: box.left, right: box.right, top: box.top, bottom: box.bottom };`);
    const contents = await page.run(`const line = [...old.contentDOM.querySelectorAll(".cm-line")].find(line => line.textContent === "[toc]"); return line && { seen: win.getComputedStyle(line).visibility, colored: line.classList.contains("mlrt-diff-line") };`);
    assert.deepEqual(contents, { seen: "visible", colored: true }, "a removed table of contents shows its source");
    const line = start => place(`[...old.contentDOM.querySelectorAll(".cm-line")].find(line => line.textContent.startsWith(${JSON.stringify(start)}))`);
    // A drag from the first removed line over the second one and past it.
    const from = await line("Removed bold"), to = await line("Removed as");
    const frame = await evaluate(workbench, `(() => { const box = [...document.querySelectorAll("iframe.webview")].find(frame => frame.offsetWidth > 0 && getComputedStyle(frame).visibility !== "hidden").getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
    const send = (type, x, y, buttons) => workbench.send("Input.dispatchMouseEvent", { type, x: frame.x + x, y: frame.y + y, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
    await send("mouseMoved", from.left + 1, from.y, 0); await send("mousePressed", from.left + 1, from.y, 1);
    for (let step = 1; step <= 8; step++) await send("mouseMoved", from.left + 1 + step * 20, from.y + (to.y + 60 - from.y) * step / 8, 1);
    await send("mouseReleased", from.left + 161, to.y + 60, 0);
    await sleep(200);
    const selected = await page.run(`const { main } = old.state.selection; return { text: old.state.sliceDoc(main.from, main.to), focus: old.dom.contains(doc.activeElement) };`);
    assert.deepEqual(selected, { text: "Removed **bold** line.\nRemoved as well.", focus: true }, "the drag ends with the lines that show");
    await screenshot("rendered-inline-selection");
    // The pointer is over the table now, which lifts the modified side above the original.
    const pixels = await webviewPixels();
    const gutters = await page.run(`return [...old.dom.querySelectorAll(".cm-gutterElement.mlrt-diff-signed")].map(element => { const box = element.getBoundingClientRect(); return { left: box.left, right: box.right, y: box.top + box.height / 2 }; });`);
    assert.equal(gutters.length, 4, "two lines, and the table of contents with the empty line below it");
    for (const { left, right, y } of gutters) {
      // The stroke of a minus lies right above the middle of its line.
      const drawn = (from, to) => [-1, -0.5, 0].some(up => new Set(Array.from({ length: Math.floor((to - from) * 2) }, (_, step) => pixels(from + step / 2, y + up).join())).size > 1);
      assert.ok(drawn(left, left + 24), "a removed line shows its number"); assert.ok(drawn(right - 16, right - 1), "and its sign");
    }
    const narrowest = await page.run(`const row = now.dom.querySelector(".mlrt-table-old-row"), cell = row.cells[2]; return { row: row.getBoundingClientRect().height, line: parseFloat(win.getComputedStyle(cell).lineHeight) };`);
    assert.ok(narrowest.row < narrowest.line * 1.5, "columns make room for the old words too: " + JSON.stringify(narrowest));
    await api(`await vscode.env.clipboard.writeText("");`);
    await api(`await vscode.commands.executeCommand("editor.action.clipboardCopyAction");`);
    await until(async () => (await api("return vscode.env.clipboard.readText();")).replace(/\r\n/g, "\n").trimEnd() === "Removed bold line.\nRemoved as well.", "the removed lines in the clipboard, readable as in any live editor", 3000)
      .catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await api("return vscode.env.clipboard.readText();"))}`); });
    // Keys on a removed line change nothing and leave the caret where it can be seen.
    const heads = [], head = () => page.run("return old.state.selection.main.head;"), first = "# Title\n\nSame line.\n".length, last = first + selected.text.length;
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowDown"]) {
      for (const type of ["keyDown", "keyUp"]) await workbench.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: key === "ArrowDown" ? 40 : 38 });
      await sleep(60);
      heads.push(await head());
    }
    const second = first + "Removed **bold** line.\n".length;
    assert.ok(heads.every(at => at >= first && at <= last), `the caret stays in the removed lines: ${heads}`);
    assert.deepEqual(heads.map(at => at >= second ? 2 : 1), [2, 2, 1, 1, 1, 2], `each key goes to the line above or below, or nowhere: ${heads}`);

    // The menu of the table's first column opens over the lines above the table.
    const cell = await place(`now.dom.querySelector("tbody .mlrt-table-cell")`);
    await mouse(cell);
    await sleep(200);
    assert.equal(await page.run(`return now.dom.contains(doc.activeElement) && doc.activeElement.classList.contains("mlrt-table-cell");`), true, "a press reaches the cell");
    for (const key of ["ArrowDown"]) for (const type of ["keyDown", "keyUp"]) await workbench.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: 40 });
    assert.equal(await page.run("return doc.activeElement.textContent;"), "two", "keys pass over the old row");
    await workbench.send("Input.insertText", { text: "!" });
    await until(async () => /^\| \w*!\w* \| other \|$/mu.test(await documentText(pair.modified)), "typed text in the document", 3000)
      .catch(async error => { throw new Error(`${error.message}: ${await documentText(pair.modified)} ${await page.run("return doc.activeElement.outerHTML.slice(0, 300);")}`); });
    await sleep(300);
    const typed = await page.run(`return { inline: !!doc.querySelector(".mlrt-diff-inline"), old: [...now.dom.querySelectorAll(".mlrt-table-old-row")].map(row => [...row.cells].map(cell => cell.textContent).join("|")), focus: doc.activeElement.textContent };`);
    assert.deepEqual(typed, { inline: true, old: ["|two|second"], focus: typed.focus });
    assert.match(typed.focus, /!/u);
    await page.run("doc.activeElement.blur(); return true;");
    await screenshot("rendered-inline-work");
    await api(`await vscode.commands.executeCommand("undo");`);
  });

  /** Where the bars of hidden lines stand, and which lines show, in either diff. Heights and places count from the corner of the diff. */
  const stockRegions = () => evaluate(workbench, `(() => { const root = document.querySelector(".monaco-diff-editor"), frame = root.getBoundingClientRect(), round = value => Math.round(value * 100) / 100;
    // The editor is a pixel wider than its place and ends below the strip with the marks.
    const edge = root.querySelector(".diffOverview")?.getBoundingClientRect().left ?? frame.right;
    return Object.fromEntries(["original", "modified"].map(name => { const editor = root.querySelector(".editor." + name);
      return [name, { rows: Object.fromEntries([...editor.querySelectorAll(".line-numbers")].filter(element => element.textContent && element.getBoundingClientRect().top < frame.bottom).map(element => [element.textContent, round(element.getBoundingClientRect().top - frame.top)])),
        bars: [...editor.querySelectorAll(".diff-hidden-lines .center")].filter(bar => bar.getBoundingClientRect().bottom > frame.top + 1 && bar.getBoundingClientRect().top < frame.bottom).map(bar => { const box = bar.getBoundingClientRect(), icon = bar.querySelector(".codicon-unfold")?.getBoundingClientRect(), text = bar.querySelector(".content-row").getBoundingClientRect(), style = getComputedStyle(bar);
          return { top: round(box.top - frame.top), height: box.height, left: round(box.left - frame.left), right: round(Math.min(box.right, edge) - frame.left), icon: icon && [round(icon.left - frame.left), round(icon.top - box.top)], text: bar.textContent.replace(/\\u00a0/g, " "), textLeft: round(text.left - frame.left), textRight: round(text.right - frame.left), colors: [style.backgroundColor, style.color, style.boxShadow] }; }).sort((a, b) => a.top - b.top) }]; })); })()`);
  const renderedRegions = page => page.run(`const frame = doc.querySelector(".mlrt-diff").getBoundingClientRect(), round = value => Math.round(value * 100) / 100;
    // Here too, the modified side is a pixel wider than its place and ends below the marks.
    const marks = doc.querySelector(".mlrt-diff-overview").getBoundingClientRect(), edge = marks.width > 0 ? marks.left : frame.right;
    return Object.fromEntries([["original", old], ["modified", now]].map(([name, view]) => { const rows = {};
      for (const element of view.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement")) if (element.textContent && element.style.visibility !== "hidden" && element.getBoundingClientRect().height) rows[element.textContent] = round(element.getBoundingClientRect().top - frame.top);
      return [name, { rows, bars: [...view.dom.querySelectorAll(".mlrt-diff-bar")].map(bar => { const center = bar.querySelector(".mlrt-diff-bar-center"), box = center.getBoundingClientRect(), icon = bar.querySelector(".mlrt-diff-bar-unfold svg").getBoundingClientRect(), text = bar.querySelector(".mlrt-diff-bar-row").getBoundingClientRect(), style = win.getComputedStyle(center);
        return { top: round(box.top - frame.top), height: box.height, left: round(box.left - frame.left), right: round(Math.min(box.right, edge) - frame.left), icon: [round(icon.left - frame.left), round(icon.top - box.top)], text: center.textContent.replace(/\\u00a0/g, " "), textLeft: round(text.left - frame.left), textRight: round(text.right - frame.left), colors: [style.backgroundColor, style.color, style.boxShadow], inTable: !!bar.closest(".mlrt-table-widget") }; }).sort((a, b) => a.top - b.top) }]; }));`);
  for (const inline of [false, true]) await section(`regions${inline ? " inline" : ""}: unchanged lines are left out where the stock diff leaves them out`, async () => {
    await closeAll();
    await setDiff("renderSideBySide", inline ? false : undefined);
    await setDiff("hideUnchangedRegions.enabled", true);
    // Prose of one row each, so that both diffs have lines of the same height.
    const pair = { original: path.join(workspace, "regions-before.md"), modified: path.join(workspace, "regions.md") };
    const text = change => ["# Title", "", ...Array.from({ length: 60 }, (_, index) => index === 10 ? "## Part one" : index === 40 ? "### Detail" : index === 20 || index === 58 ? `Line ${index} is ${change}.` : index % 2 ? "" : `Line ${index}.`), "", "End.", ""].join("\n");
    await writeFile(pair.original, text("old")); await writeFile(pair.modified, text("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "regions", { preview: true });`);
    await stockChanges();
    await until(() => evaluate(workbench, `document.querySelectorAll(".monaco-diff-editor .editor.modified .diff-hidden-lines").length === 2`), "stock bars");
    await sleep(300);
    const stock = await stockRegions();
    await screenshot(`stock-regions${inline ? "-inline" : ""}`);
    await toggle();
    const page = await rendered(), ours = await renderedRegions(page);
    await screenshot(`rendered-regions${inline ? "-inline" : ""}`);
    assert.equal(stock.modified.bars.length, 2);
    for (const name of inline ? ["modified"] : ["original", "modified"]) {
      assert.deepEqual(ours[name].bars.map(({ text }) => text), stock[name].bars.map(({ text }) => text), name);
      for (const [index, bar] of ours[name].bars.entries()) {
        const other = stock[name].bars[index];
        for (const key of ["top", "height", "right", "textLeft", "textRight"]) near(bar[key], other[key], `${key} of bar ${index}, ${name}`);
        bar.icon.forEach((value, at) => near(value, other.icon[at], `icon of bar ${index}, ${name}`));
        assert.deepEqual(bar.colors, other.colors);
      }
      assert.deepEqual(Object.keys(ours[name].rows), Object.keys(stock[name].rows), `lines on show, ${name}`);
      for (const [line, top] of Object.entries(stock[name].rows)) near(ours[name].rows[line], top, `line ${line}, ${name}`);
    }
    // Lines that could be hidden have a shading of their own when they show.
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.showAllRegions");`);
    await until(async () => (await renderedRegions(page)).modified.bars.length === 0, "all lines");
    const shades = await page.run(`return [...now.contentDOM.querySelectorAll(".cm-line")].filter(line => line.classList.contains("mlrt-diff-unchanged")).slice(0, 1).map(line => win.getComputedStyle(line).boxShadow.match(/rgba?\\([^)]*\\)/)[0]);`);
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.collapseAllRegions");`);
    await toggle();
    await stockChanges();
    await sleep(500);
    const back = await stockRegions();
    assert.deepEqual(back.modified, stock.modified, "the way back shows the same lines in the same place");
    await api(`await vscode.commands.executeCommand("diffEditor.showAllUnchangedRegions");`);
    const shade = await until(() => evaluate(workbench, `(() => { const line = document.querySelector(".monaco-diff-editor .editor.modified .diff-unchanged-lines"); return line && getComputedStyle(line).backgroundColor; })()`), "stock's shading");
    assert.deepEqual(shades, [shade]);
  });

  /** Reads and finds the bars of the modified side, and makes sure that those of the original stand level with them. */
  const regionBars = (page, inline) => {
    const read = async () => { const { original, modified } = await renderedRegions(page);
      return { texts: modified.bars.map(({ text, inTable }) => `${parseInt(text, 10)}${inTable ? " rows" : ""}`), uneven: inline ? [] : original.bars.filter((bar, index) => bar.top !== modified.bars[index]?.top || bar.text !== modified.bars[index]?.text) }; };
    const texts = async () => (await read()).texts;
    /** Waits for these bars, level on both sides. */
    const become = async (expected, what) => { let seen;
      await until(async () => { seen = await read(); return JSON.stringify(seen.texts) === JSON.stringify(expected) && seen.uneven.length === 0; }, what, 3000).catch(error => { throw new Error(`${error.message}: ${JSON.stringify(seen)}, expected ${JSON.stringify(expected)}`); }); };
    const spot = (index, what) => page.run(`const bar = [...now.dom.querySelectorAll(".mlrt-diff-bar")].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[${index}], box = bar.querySelector(".mlrt-diff-bar-${what}").getBoundingClientRect(); return { x: box.left + Math.min(200, box.width / 2), y: box.top + ${what === "above" ? 5 : what === "below" ? 8 : "box.height / 2"} };`);
    return { become, texts, spot };
  };
  for (const inline of [false, true]) await section(`regions at work${inline ? " inline" : ""}: bars open by click, drag, caret and find, also inside a table`, async () => {
    await closeAll();
    await setDiff("renderSideBySide", inline ? false : undefined);
    await setDiff("hideUnchangedRegions.enabled", true);
    const pair = { original: path.join(workspace, "work-before.md"), modified: path.join(workspace, "work.md") };
    // Line 45 and row 30 of the table differ. The table starts in line 63, and its rows 1 to 40 are lines 65 to 104.
    const text = change => ["# Title", "", ...Array.from({ length: 58 }, (_, index) => index === 42 ? `Prose is ${change}.` : `Line ${index + 3}.`), "## Table", "", "| Row | Text |", "| --- | --- |",
      ...Array.from({ length: 40 }, (_, index) => `| ${index + 1} | ${index === 29 ? change : `needle ${index + 1}`} |`), "", ...Array.from({ length: 30 }, (_, index) => `Tail ${index + 1}.`), ""].join("\n");
    await writeFile(pair.original, text("old")); await writeFile(pair.modified, text("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "work", { preview: true });`);
    await stockChanges();
    await sleep(400);
    await screenshot(`stock-regions-table${inline ? "-inline" : ""}`);
    await toggle();
    const page = await rendered(), sides = inline ? ["modified"] : ["original", "modified"];
    const { become, texts, spot } = regionBars(page, inline);
    const visible = side => page.run(`const view = ${side === "original" ? "old" : "now"}; return [...view.dom.querySelectorAll(".mlrt-table-widget tbody tr:not(.mlrt-table-gap)")].filter(row => row.getBoundingClientRect().height > 0 && !row.classList.contains("mlrt-table-hidden-row")).map(row => row.cells[1].textContent);`);
    const all = ["41", "14", "26 rows", "7 rows", "32"];
    await become(all, "the bars at first");
    for (const side of sides) assert.deepEqual(await visible(side), ["27", "28", "29", "30", "31", "32", "33"], `rows on show, ${side}`);
    await screenshot(`rendered-regions-table${inline ? "-inline" : ""}`);
    const topOf = line => page.run(`const element = [...now.dom.querySelectorAll(".cm-lineNumbers .cm-gutterElement, .mlrt-table-source-line")].find(element => element.textContent === "${line}" && element.getBoundingClientRect().height > 1 && element.style.visibility !== "hidden"); return element ? element.getBoundingClientRect().top : null;`);

    // A click on the upper edge shows 20 more lines above the bar, and what stands above it stays.
    await mouse(await spot(0, "below"));
    await become(["21", ...all.slice(1)], "20 lines less in the first bar");
    const before = await topOf(48);
    await mouse(await spot(1, "above"));
    await become(["21", "26 rows", "7 rows", "32"], "all 14 lines of the second bar").catch(async error => { throw new Error(error.message); });
    near(await topOf(48), before, "the lines above stay where they are", 1);
    // Collapse All hides them again.
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.collapseAllRegions");`);
    await become(all, "everything hidden again");
    // Dragging shows as many as the pointer passes, back and forth. The lines below the bar stay.
    const drag = async (index, handle, distances) => {
      const from = await spot(index, handle), at = await evaluate(workbench, `(() => { const box = [...document.querySelectorAll("iframe.webview")].find(frame => frame.offsetWidth > 0 && getComputedStyle(frame).visibility !== "hidden").getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
      const send = (type, y) => workbench.send("Input.dispatchMouseEvent", { type, x: at.x + from.x, y: at.y + y, button: type === "mouseMoved" && y === from.y ? "none" : "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
      await send("mouseMoved", from.y); await send("mousePressed", from.y);
      for (const distance of distances) { await send("mouseMoved", from.y + distance); await sleep(60); }
      await send("mouseReleased", from.y + distances.at(-1));
    };
    await drag(1, "above", [18, 90, 54]);
    await become(["41", "11", ...all.slice(2)], "three lines by dragging");
    await drag(2, "above", [20, 40]);
    await become(["41", "11", "24 rows", ...all.slice(3)], "two rows by dragging");
    for (const side of sides) assert.deepEqual((await visible(side)).slice(0, 3), ["1", "2", "27"], `the first rows, ${side}`);
    const below = await topOf(94);
    await drag(2, "below", [-20, -40]);
    await become(["41", "11", "22 rows", ...all.slice(3)], "two rows from below");
    near(await topOf(94), below, "the rows below the bar stay", 1.5);
    // The icon and a double click show all of it.
    await mouse(await spot(3, "unfold"));
    await become(["41", "11", "22 rows", "32"], "the icon shows the rest of the table");
    const count = await spot(1, "count"), frame = await evaluate(workbench, `(() => { const box = [...document.querySelectorAll("iframe.webview")].find(frame => frame.offsetWidth > 0 && getComputedStyle(frame).visibility !== "hidden").getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
    for (const clickCount of [1, 2]) for (const type of ["mousePressed", "mouseReleased"]) await workbench.send("Input.dispatchMouseEvent", { type, x: frame.x + count.x, y: frame.y + count.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount });
    await become(["41", "22 rows", "32"], "a double click");
    await screenshot(`rendered-regions-open${inline ? "-inline" : ""}`);

    // The keys lead from the last row on show over the hidden ones, as in the text of the stock diff.
    await page.run(`[...now.dom.querySelectorAll("tbody tr")].find(row => row.cells[1]?.textContent === "2").cells[2].focus(); return true;`);
    for (const type of ["keyDown", "keyUp"]) await workbench.send("Input.dispatchKeyEvent", { type, key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    const press = async (key, windowsVirtualKeyCode) => { for (const type of ["keyDown", "keyUp"]) await workbench.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode }); };
    const cellText = () => page.run("return doc.activeElement.textContent;");
    assert.equal(await cellText(), "needle 25");
    await press("ArrowUp", 38);
    assert.equal(await cellText(), "needle 2");
    await press("Tab", 9);
    assert.equal(await cellText(), "25", "Tab goes to the next cell on show");
    await press("ArrowRight", 39);
    if (await cellText() === "25") await press("ArrowRight", 39);
    assert.equal(await cellText(), "needle 25");
    // Typing leaves everything as it is, and the bar in the text above does not swallow it.
    await workbench.send("Input.insertText", { text: "x" });
    await until(async () => /\| 25 \| [\w ]*x/.test(await documentText(pair.modified)), "typed text");
    await become(["41", "19 rows", "32"], "the three rows above the one that is a change now");
    await page.run("doc.activeElement.blur(); return true;");
    await api(`await vscode.commands.executeCommand("undo");`);
    await sleep(400);
    assert.deepEqual(await texts(), ["41", "19 rows", "32"], "what shows stays on show when the change is gone");
    // A caret in hidden text shows the lines up to it.
    await page.run(`now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(5).from }, scrollIntoView: true }); return true;`);
    await become(["36", "19 rows", "32"], "lines up to the caret");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.showAllRegions");`);
    await become([], "Show All");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.toggleCollapseUnchangedRegions");`);
    await until(async () => await page.run(`return doc.querySelectorAll(".mlrt-diff-unchanged").length;`) === 0, "nothing shaded when switched off");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.toggleCollapseUnchangedRegions");`);
    await become(all, "everything hidden when switched on again");
    const head = await page.run(`const { main } = now.state.selection, hidden = [...now.dom.querySelectorAll(".mlrt-diff-bar")].length; return now.state.doc.lineAt(main.head).number;`);
    assert.equal(head, 42, "the caret left the hidden lines");
    // From the text over a bar to the header of the table and back. From its last row on show there is nowhere to go.
    await page.run(`now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(48).from } }); return true;`);
    const at = () => page.run("return doc.activeElement.closest('.mlrt-table-cell')?.textContent ?? now.state.doc.lineAt(now.state.selection.main.head).number;");
    for (const [key, code, place] of [["ArrowDown", 40, "Row"], ["ArrowDown", 40, "27"], ["ArrowUp", 38, "Row"], ["ArrowUp", 38, 48]]) {
      await press(key, code); await sleep(80);
      assert.equal(await at(), place, `${key} to ${place}`);
    }
    await page.run(`[...now.dom.querySelectorAll("tbody tr")].find(row => row.cells[1]?.textContent === "33").cells[2].focus(); return true;`);
    await press("ArrowDown", 40); await sleep(80);
    assert.equal(await at(), "needle 33", "no place below");
    await become(all, "nothing opened by keys");
    // Find goes to a hidden row, and to hidden text.
    await page.run("now.focus(); return true;");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.find");`);
    await until(() => page.run(`return doc.activeElement.matches(".mlrt-find-field");`), "find");
    await workbench.send("Input.insertText", { text: "needle 12" });
    await become(["41", "14", "14 rows", "7 rows", "32"], "the rows from the nearer end to the match");
    assert.equal(await page.run(`const row = [...now.dom.querySelectorAll("tbody tr")].find(row => row.cells[1]?.textContent === "12"); return row.getBoundingClientRect().height > 10;`), true);
    await page.run(`doc.activeElement.select(); return true;`);
    await workbench.send("Input.insertText", { text: "Tail 3." });
    await become(["41", "14", "14 rows", "7 rows", "28"], "the lines to a match in the text");
    await screenshot(`rendered-regions-find${inline ? "-inline" : ""}`);
    await workbench.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  });

  for (const inline of [false, true]) await section(`regions whole${inline ? " inline" : ""}: a table left out as a whole comes back for the caret, and headings open what is below them`, async () => {
    await closeAll();
    await setDiff("renderSideBySide", inline ? false : undefined);
    await setDiff("hideUnchangedRegions.enabled", true);
    const pair = { original: path.join(workspace, "whole-before.md"), modified: path.join(workspace, "whole.md") };
    // Lines 3 and 63 differ. Hidden are lines 7 to 59, with the table in lines 20 to 31 and headings in lines 18 and 40.
    const text = change => ["# Title", "", `First is ${change}.`, ...Array.from({ length: 14 }, (_, index) => `Line ${index + 4}.`), "## Section A", "", "| Row | Text |", "| --- | --- |",
      ...Array.from({ length: 10 }, (_, index) => `| ${index + 1} | cell ${index + 1} |`), ...Array.from({ length: 8 }, (_, index) => index ? `Line ${index + 32}.` : ""), "## Section B",
      ...Array.from({ length: 22 }, (_, index) => `Line ${index + 41}.`), `Last is ${change}.`, "End.", ""].join("\n");
    await writeFile(pair.original, text("old")); await writeFile(pair.modified, text("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "whole", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered(), { become, spot } = regionBars(page, inline);
    const press = async (key, windowsVirtualKeyCode) => { for (const type of ["keyDown", "keyUp"]) await workbench.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode }); };
    const tables = () => page.run(`return [old, now].map(view => view.dom.querySelectorAll(".mlrt-table-widget").length);`);
    const collapse = async () => { await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.collapseAllRegions");`); await become(["53"], "one bar again"); };
    const caret = view => page.run(`return ${view}.state.doc.lineAt(${view}.state.selection.main.head).number;`);
    await become(["53"], "one bar for text and table");
    assert.deepEqual(await tables(), [0, 0], "a table in hidden lines is not drawn");
    assert.deepEqual(await page.run(`return [...now.dom.querySelectorAll(".mlrt-diff-bar-heading")].map(heading => heading.textContent.trim());`), ["## Section B"]);
    // The heading shows its line and all below it.
    await mouse(await page.run(`const box = now.dom.querySelector(".mlrt-diff-bar-heading").getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 };`));
    await become(["33"], "the lines from the heading on");
    await collapse();
    // Keys pass over the bar in both directions, as in the stock diff.
    await page.run(`now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(6).from } }); return true;`);
    for (const [key, code, line] of [["ArrowDown", 40, 60], ["ArrowUp", 38, 6], ["ArrowDown", 40, 60], ["ArrowLeft", 37, 6], ["ArrowRight", 39, 60]]) {
      await press(key, code); await sleep(80);
      assert.equal(await caret("now"), line, `${key} to line ${line}`);
    }
    await become(["53"], "nothing opened by keys");
    // A jump into them has the lines up to it show, and collapsing them moves the caret out.
    await page.run(`now.dispatch({ selection: { anchor: now.state.doc.line(8).from } }); return true;`);
    await become(["51"], "lines up to a caret that was put there");
    await collapse();
    assert.ok([6, 60].includes(await caret("now")), "collapsing moves the caret to a line on show");
    if (!inline) {
      await page.run(`old.focus(); old.dispatch({ selection: { anchor: old.state.doc.line(9).from } }); return true;`);
      await become(["50"], "lines for a caret of the original");
      await collapse();
    }
    // Several carets: each of them shows its line, and none stays behind when the lines are hidden again.
    const carets = () => page.run(`return now.state.selection.ranges.map(range => now.state.doc.lineAt(range.head).number);`);
    await page.run(`now.focus(); const Selection = now.state.selection.constructor; now.dispatch({ selection: Selection.create([4, 9, 58].map(line => Selection.cursor(now.state.doc.line(line).from)), 0) }); return true;`);
    await become(["48"], "the lines up to each caret, from the nearer side");
    assert.deepEqual(await carets(), [4, 9, 58]);
    await collapse();
    assert.deepEqual(await carets(), [4, 60], "carets leave the lines that are hidden");
    await page.run(`now.dispatch({ selection: { anchor: now.state.doc.line(4).from } }); return true;`);
    // A match in the table draws it. Its rows from the nearer end show.
    await page.run("now.focus(); return true;");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.find");`);
    await until(() => page.run(`return doc.activeElement.matches(".mlrt-find-field");`), "find");
    await workbench.send("Input.insertText", { text: "cell 4" });
    await until(() => page.run(`const cell = [...now.dom.querySelectorAll(".mlrt-table-cell")].find(cell => cell.textContent === "cell 4"); return !!cell && cell.getBoundingClientRect().height > 10;`), "the cell with the match");
    await sleep(400);
    await screenshot(`rendered-regions-whole${inline ? "-inline" : ""}`);
    if (!inline) assert.deepEqual(await tables(), [1, 1]);
    await workbench.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await page.run("doc.activeElement.blur(); return true;");
    await collapse();
    assert.deepEqual(await tables(), [0, 0], "and is left out again");
    // Backspace at the first line below the bar joins it with a line that then shows, and nothing hidden is lost.
    await page.run(`now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(60).from } }); return true;`);
    await press("Backspace", 8);
    await until(async () => (await documentText(pair.modified)).includes("Line 59.Line 60."), "the joined lines", 2000)
      .catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await page.run("return { focus: doc.activeElement.className, head: now.state.doc.lineAt(now.state.selection.main.head).number, text: now.state.doc.toString().slice(-90) };"))} ${(await documentText(pair.modified)).slice(-90)}`); });
    assert.equal(await documentText(pair.modified), text("new").replace("Line 59.\nLine 60.", "Line 59.Line 60."));
    await sleep(500);
    await page.run(`const box = [...now.contentDOM.querySelectorAll(".cm-line")].some(line => line.textContent === "Line 59.Line 60."); if (!box) throw new Error("the joined line shows"); return true;`);
    await api(`await vscode.commands.executeCommand("undo");`);
    await until(async () => await documentText(pair.modified) === text("new"), "one Undo");
    // Replace All also writes into hidden rows. What it changed there is a change, so it shows.
    await collapse();
    await page.run(`now.focus(); now.dispatch({ selection: { anchor: 0 } }); return true;`);
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.replace");`);
    // Each side has a find widget of its own.
    const shown = name => `[...doc.querySelectorAll("${name}")].filter(element => element.getBoundingClientRect().height > 0)`;
    await until(() => page.run(`return ${shown(".mlrt-find-field")}.length === 2;`), "find and replace");
    await page.run(`const fields = ${shown(".mlrt-find-field")}; ["4", "X"].forEach((value, index) => { fields[index].value = value; fields[index].dispatchEvent(new win.Event("input", { bubbles: true })); }); return true;`);
    await sleep(300);
    await page.run(`${shown(".mlrt-find-replace-all")}[0].click(); return true;`);
    const replaced = text("new").replaceAll("4", "X");
    await until(async () => await documentText(pair.modified) === replaced, "all of them replaced");
    await until(() => page.run(`return [...now.dom.querySelectorAll(".cm-line, .mlrt-table-cell")].filter(line => line.textContent.includes("X") && line.getBoundingClientRect().height > 10).length === ${replaced.split("\n").reduce((sum, line) => sum + (line.startsWith("|") ? line.split("|").filter(cell => cell.includes("X")).length : line.includes("X") ? 1 : 0), 0)};`), "every changed line and cell on show");
    await api(`await vscode.commands.executeCommand("undo");`);
    await until(async () => await documentText(pair.modified) === text("new"), "one Undo for all of them");
  });
  for (const inline of [false, true]) await section(`joining${inline ? " inline" : ""}: lines join over a gap and over a bar without losing what is in between`, async () => {
    await closeAll();
    await setDiff("renderSideBySide", inline ? false : undefined);
    await setDiff("hideUnchangedRegions.enabled", true);
    const pair = { original: path.join(workspace, "join-before.md"), modified: path.join(workspace, "join.md") };
    const lines = Array.from({ length: 40 }, (_, index) => `Line ${index + 1}.`), before = [...lines.slice(0, 4), "Gone one.", "Gone two.", ...lines.slice(4), ""].join("\n");
    const now = [...lines, ""].join("\n");
    await writeFile(pair.original, before); await writeFile(pair.modified, now);
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "join", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered(), { become } = regionBars(page, inline);
    const type = async (key, windowsVirtualKeyCode, modifiers = 0) => { for (const kind of ["rawKeyDown", "keyUp"]) await workbench.send("Input.dispatchKeyEvent", { type: kind, key, code: key, windowsVirtualKeyCode, modifiers, ...(kind === "rawKeyDown" ? { commands: [{ Backspace: modifiers & 1 ? "deleteWordBackward" : "deleteBackward", Delete: "deleteForward" }[key]] } : {}) }); };
    const joined = async (line, atEnd, key, code, modifiers, first, what) => {
      await page.run(`now.focus(); const line = now.state.doc.line(${line}); now.dispatch({ selection: { anchor: line.${atEnd ? "to" : "from"} } }); return true;`);
      await sleep(80);
      await type(key, code, modifiers);
      const expected = now.replace(`Line ${first}.\n`, `Line ${first}.`);
      await until(async () => await documentText(pair.modified) === expected, what, 2000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await documentText(pair.modified))}`); });
      await api(`await vscode.commands.executeCommand("undo");`);
      await until(async () => await documentText(pair.modified) === now, `one Undo after ${what}`);
      await until(() => page.run(`return now.state.doc.toString() === ${JSON.stringify(now)};`), "the undone text in the page");
      await sleep(300);
    };
    // The gap or the removed lines are between lines 4 and 5.
    await joined(5, false, "Backspace", 8, 0, 4, "Backspace below a gap");
    await joined(4, true, "Delete", 46, 0, 4, "Delete above a gap");
    // An edit further down has lines on both sides of a bar.
    await page.run(`const line = now.state.doc.line(30); now.dispatch({ changes: { from: line.from, to: line.to, insert: "Other." } }); return true;`);
    await until(async () => (await documentText(pair.modified)).includes("Other."), "a second change");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.collapseAllRegions");`);
    await sleep(500);
    const text = await documentText(pair.modified), hidden = await page.run(`return [...now.dom.querySelectorAll(".mlrt-diff-bar")].map(bar => parseInt(bar.textContent, 10));`);
    assert.deepEqual(hidden, [19, 8], "lines 8 to 26 and 34 to 41 are left out");
    for (const [line, atEnd, key, code, modifiers, first, what] of [[27, false, "Backspace", 8, 0, 26, "Backspace below a bar"], [27, false, "Backspace", 8, 1, 26, "Backspace for a word below a bar"], [7, true, "Delete", 46, 0, 7, "Delete above a bar"]]) {
      await page.run(`now.focus(); const line = now.state.doc.line(${line}); now.dispatch({ selection: { anchor: line.${atEnd ? "to" : "from"} } }); return true;`);
      await sleep(80);
      await type(key, code, modifiers);
      const expected = text.replace(`Line ${first}.\n`, `Line ${first}.`);
      await until(async () => await documentText(pair.modified) === expected, what, 2000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await documentText(pair.modified))}`); });
      await api(`await vscode.commands.executeCommand("undo");`);
      await until(async () => await documentText(pair.modified) === text, `one Undo after ${what}`);
      await until(() => page.run(`return now.state.doc.toString() === ${JSON.stringify(text)};`), "the undone text in the page");
      await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.collapseAllRegions");`);
      await become(["19", "8"], "both bars again");
    }
  });

  await setDiff("hideUnchangedRegions.enabled", undefined);
  await setDiff("renderSideBySide", undefined);

  await section("narrow: a comparison without much room is inline until it gets some", async () => {
    await closeAll();
    await setDiff("renderSideBySide", undefined);
    await openStock(false);
    await stockChanges();
    await toggle();
    const page = await rendered(), state = () => page.run(`const root = doc.querySelector(".mlrt-diff"); return { inline: root.classList.contains("mlrt-diff-inline"), width: root.clientWidth };`);
    const becomes = (inline, what) => until(async () => (await state()).inline === inline, what, 4000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await state())}`); });
    assert.equal((await state()).inline, false);
    await page.run(`now.scrollDOM.scrollTop = 900; return true;`);
    await sleep(300);
    const reading = () => page.run(`return now.state.doc.lineAt(now.lineBlockAtHeight(now.scrollDOM.scrollTop + 5).from).number;`);
    const line = await reading();
    // As many columns beside it as leave it less than 900 px: one, or on a large screen more.
    const beside = Math.ceil(await evaluate(workbench, "innerWidth") / 900) - 1;
    // All at once: every further narrowing would wrap the text anew.
    await api(`await vscode.commands.executeCommand("vscode.setEditorLayout", { orientation: 0, groups: Array.from({ length: ${beside + 1} }, () => ({})) });
      for (let column = 2; column <= ${beside + 1}; column++) await vscode.window.showTextDocument(${uri(files.original)}, { viewColumn: column, preserveFocus: true });`);
    await becomes(true, "inline in a part of the window");
    await sleep(400);
    await screenshot("rendered-narrow");
    assert.ok(Math.abs(await reading() - line) <= 2, `what was read stays: line ${line}, now ${await reading()}`);
    // Dragged wider it stays, as in the stock diff, until something decides anew.
    const sash = await evaluate(workbench, `(() => { const all = [...document.querySelectorAll(".part.editor .monaco-sash.vertical")].map(sash => sash.getBoundingClientRect()).filter(box => box.height > 300 && box.left > 300); const box = all.sort((a, b) => a.left - b.left)[0]; return { x: box.left + box.width / 2, y: box.top + 200 }; })()`);
    const drag = async (from, to) => {
      const at = x => ({ x, y: sash.y, button: "left", buttons: 1, clickCount: 1 });
      await workbench.send("Input.dispatchMouseEvent", { ...at(from), type: "mouseMoved", button: "none", buttons: 0 });
      await workbench.send("Input.dispatchMouseEvent", { ...at(from), type: "mousePressed" });
      for (let step = 1; step <= 20; step++) { await workbench.send("Input.dispatchMouseEvent", { ...at(from + (to - from) * step / 20), type: "mouseMoved" }); await sleep(20); }
      await workbench.send("Input.dispatchMouseEvent", { ...at(to), type: "mouseReleased", buttons: 0 });
      await sleep(400);
    };
    await drag(sash.x, sash.x + 350);
    const wide = await state();
    assert.ok(wide.width > 900, `${wide.width} px`);
    assert.equal(wide.inline, true, "dragged wider it stays inline");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.diffViewAutomatic");`);
    await becomes(false, "side by side with Automatic");
    for (const [command, inline] of [["toggleInlineView", true], ["toggleInlineView", false], ["diffViewInline", true], ["diffViewSideBySide", false]]) {
      await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.${command}");`);
      await becomes(inline, command);
    }
    await drag(sash.x + 350, sash.x);
    const narrow = await state();
    assert.ok(narrow.width < 900); assert.equal(narrow.inline, false, "side by side however narrow");
    await api(`await vscode.commands.executeCommand("markdownLiveRenderTables.diffViewAutomatic");`);
    await becomes(true, "inline again");
    assert.deepEqual(await api(`const settings = vscode.workspace.getConfiguration("diffEditor"); return ["renderSideBySide", "useInlineViewWhenSpaceIsLimited"].map(name => settings.inspect(name).globalValue ?? null);`), [null, null], "defaults are not written down");
    await api(`await vscode.commands.executeCommand("workbench.action.closeEditorsInOtherGroups");`);
    await becomes(false, "side by side with room again");
  });

  await section("settings: a changed setting keeps the colors of the original's code", async () => {
    const page = await showSmall();
    const colors = () => page.run(`const line = [...old.contentDOM.querySelectorAll(".cm-line")].find(line => line.textContent.startsWith("const ")); if (!line) return 0;
      return new Set([...line.querySelectorAll("span")].map(span => win.getComputedStyle(span).color)).size;`);
    await until(async () => await colors() > 1, "code colors");
    await api(`await vscode.workspace.getConfiguration("diffEditor").update("wordWrap", "off", vscode.ConfigurationTarget.Global);`);
    await sleep(300);
    await writeFile(small.original, smallText("old").replace("const word", "const other"));
    await until(() => page.run(`return old.state.doc.toString().includes("const other");`), "the original's new text");
    await sleep(200);
    assert.ok(await colors() > 1, "still colored");
    const strip = () => page.run("return doc.querySelector('.mlrt-diff-actions').offsetWidth;");
    assert.equal(await strip(), 35);
    await api(`await vscode.workspace.getConfiguration("diffEditor").update("renderGutterMenu", false, vscode.ConfigurationTarget.Global);`);
    await until(async () => await strip() === 0, "no strip without the menu between the sides");
    await api(`await vscode.workspace.getConfiguration("diffEditor").update("renderGutterMenu", undefined, vscode.ConfigurationTarget.Global);`);
    await until(async () => await strip() === 35, "the strip again");
    await api(`await vscode.workspace.getConfiguration("diffEditor").update("wordWrap", undefined, vscode.ConfigurationTarget.Global);`);
  });

  // Small edits all over a long text: the engine works on it until its time is up.
  const everywhere = async lines => {
    const words = "alpha beta gamma delta river table stone light green paper house winter morning little always never between under across every".split(" ");
    let seed = 7;
    const random = below => (seed = (seed * 1103515245 + 12345) % 2147483648) % below;
    const text = Array.from({ length: lines }, () => Array.from({ length: 6 + random(12) }, () => words[random(words.length)]));
    const pair = { original: path.join(workspace, "everywhere-before.md"), modified: path.join(workspace, "everywhere.md") };
    await closeAll();
    await writeFile(pair.original, text.map(line => line.join(" ")).join("\n"));
    await writeFile(pair.modified, text.map(line => line.map(word => random(4) ? word : words[random(words.length)]).join(" ")).join("\n"));
    await api(`await vscode.workspace.getConfiguration("diffEditor").update("maxComputationTime", 3000, vscode.ConfigurationTarget.Global);`);
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, "everywhere", { preview: true });`);
    await stockChanges();
    return pair;
  };

  await section("slow: both texts show and take edits while the changes are looked for", async () => {
    const pair = await everywhere(3000);
    await toggle();
    const page = await comparisonPage();
    const colored = () => page.run("return now.contentDOM.querySelectorAll('.mlrt-diff-line').length;");
    assert.equal(await colored(), 0, "the texts come first");
    await page.run("now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(3).to } }); return true;");
    const typed = performance.now();
    await type(" added");
    await until(async () => (await documentText(pair.modified)).split("\n")[2].endsWith(" added"), "the edit in the document");
    const took = performance.now() - typed;
    assert.equal(await colored(), 0, "the edit did not wait for the changes");
    assert.ok(took < 1500, `the edit took ${Math.round(took)} ms`);
    await until(async () => await colored() > 5, "the colors", 15000);
    assert.equal(await page.run("return now.state.doc.lineAt(now.state.selection.main.head).number;"), 3, "whoever has begun to write stays there");
    await api(`await vscode.workspace.getConfiguration("diffEditor").update("maxComputationTime", undefined, vscode.ConfigurationTarget.Global);`);
  });

  await section("source control: its comparisons are replaced, and a committed version cannot be edited", async () => {
    await closeAll();
    const repository = `(async () => { const git = vscode.extensions.getExtension("vscode.git"), api = (await git.activate()).getAPI(1);
      return api.repositories.find(({ rootUri }) => rootUri.path.endsWith("/repository")) ?? await api.openRepository(${uri(path.dirname(tracked))}); })()`;
    await until(() => api(`const repository = await ${repository}; if (!repository) return false; await repository.status(); return repository.state.workingTreeChanges.length > 0;`), "the change in the repository");
    await api(`await vscode.commands.executeCommand("git.openChange", ${uri(tracked)});`);
    await stockChanges();
    const [{ label }] = await tabs();
    await toggle();
    let page = await rendered();
    assert.deepEqual((await tabs()).map(tab => ({ kind: tab.kind, label: tab.label })), [{ kind: "Markdown Diff Editor", label }]);
    assert.equal(await page.run("return old.state.doc.toString();"), original, "the committed version");
    await page.run("now.focus(); now.dispatch({ selection: { anchor: now.state.doc.line(5).to } }); return true;");
    await type(" Typed.");
    await until(async () => (await documentText(tracked)).includes("both. Typed.\n"), "the edit in the working file");
    await api(`await vscode.commands.executeCommand("undo");`);
    await until(async () => (await documentText(tracked)) === modified, "Undo");
    await toggle();
    await until(async () => (await tabs()).every(tab => tab.kind === "stock"), "the raw comparison");
    assert.equal((await tabs())[0].label, label, "with its title");

    // The staged change: the index on the right, which is not a file.
    await closeAll();
    git("add", ".");
    await until(() => api(`const repository = await ${repository}; await repository.status(); return repository.state.indexChanges.length > 0;`), "the staged change");
    await api(`const { fsPath, path } = ${uri(tracked)}, at = ref => vscode.Uri.from({ scheme: "git", path, query: JSON.stringify({ path: fsPath, ref }) });
      await vscode.commands.executeCommand("vscode.diff", at("HEAD"), at(""), "tracked.md (Index)", { preview: true });`);
    await stockChanges();
    await toggle();
    page = await rendered();
    assert.deepEqual((await tabs()).map(tab => ({ kind: tab.kind, label: tab.label })), [{ kind: "Markdown Diff Editor", label: "tracked.md (Index)" }]);
    assert.equal(await page.run("return now.state.doc.toString();"), modified);
    assert.equal(await page.run("return now.state.readOnly;"), true, "the index is read-only");
    await page.run("now.focus(); return true;");
    await type("x");
    await sleep(150);
    assert.equal(await page.run("return now.state.doc.toString();"), modified, "typing in it does nothing");
  });

  const scrolling = async page => {
    const frames = await page.run(`const times = []; let last = performance.now();
      return new Promise(resolve => { const step = () => { const time = win.performance.now(); times.push(time - last); last = time;
        if (times.length > 121) { times.splice(0, 2); times.sort((a, b) => a - b); resolve({ median: times[60], p95: times[114], worst: times.at(-1) }); return; }
        now.scrollDOM.scrollTop += 240; win.requestAnimationFrame(step); }; win.requestAnimationFrame(step); });`);
    console.log(`     scrolling 240 px a frame: median ${frames.median.toFixed(1)}, 95% ${frames.p95.toFixed(1)}, worst ${frames.worst.toFixed(1)} ms`);
  };
  // Numbers and no judgment: `--measure`, on a document of 20,000 lines with 400 changes.
  const automatically = on => api(`await vscode.workspace.getConfiguration("markdownLiveRenderTables").update("diff.openAutomatically", ${on}, vscode.ConfigurationTarget.Global);`);
  const kinds = async () => (await tabs()).map(tab => `${tab.kind}${tab.active ? "*" : ""}${tab.preview ? " preview" : ""}`);
  /** `list`, `page` or whatever else has the keyboard. */
  const keyboard = () => evaluate(workbench, `(() => { const at = document.activeElement; return at.matches("iframe.webview") ? "page" : at.closest(".scm-view .monaco-list") ? "list" : at.closest(".monaco-diff-editor") ? "stock diff" : at.tagName + "." + at.className; })()`);
  await section("automatic: a comparison opens rendered by itself, and the keyboard stays where it was", async () => {
    await closeAll();
    await automatically(true);
    try {
      const far = { original: path.join(workspace, "far-before.md"), modified: path.join(workspace, "far.md") };
      const text = change => [...Array.from({ length: 120 }, (_, index) => `Line ${index + 1}.`), `Far down is ${change}.`, ""].join("\n");
      await writeFile(far.original, text("old")); await writeFile(far.modified, text("new"));
      const open = (pair, title, options = "preview: true") => api(`await vscode.commands.executeCommand("vscode.diff", ${uri(pair.original)}, ${uri(pair.modified)}, ${JSON.stringify(title)}, { ${options} });`);
      const becomes = (expected, what) => until(async () => JSON.stringify(await kinds()) === JSON.stringify(expected), what, 6000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await tabs())}`); });
      const live = "Markdown Diff Editor";

      await open(far, "far");
      await becomes([`${live}* preview`], "one rendered tab");
      let page = await rendered();
      assert.equal((await tabs())[0].label, "far");
      await until(async () => await keyboard() === "page", "the keyboard in a comparison a command opened", 3000).catch(async error => { throw new Error(`${error.message}: ${await keyboard()}`); });
      assert.ok(await page.run(`return [...now.contentDOM.querySelectorAll(".cm-line")].some(line => { const box = line.getBoundingClientRect(); return line.textContent === "Far down is new." && box.top > 0 && box.bottom < win.innerHeight; });`), "the first change is in view, as in the stock diff");

      // The eye button goes to raw, and raw stays raw for as long as the tab is open.
      await toggle();
      await becomes(["stock* preview"], "the raw comparison");
      await sleep(700);
      assert.deepEqual(await kinds(), ["stock* preview"], "it stays raw");
      await open(files, "other", "preview: false");
      await becomes(["stock preview", `${live}*`], "another comparison beside it");
      await open(far, "far");
      await sleep(700);
      assert.ok((await kinds()).includes("stock* preview"), `raw when it is opened again: ${await kinds()}`);
      await closeAll();
      await open(far, "far");
      await becomes([`${live}* preview`], "rendered again after its tab was closed");

      // One after the other, faster than a page loads.
      await closeAll();
      await open(files, "first"); await open(far, "second"); await open(files, "third"); await open(far, "last");
      await becomes([`${live}* preview`], "only the last one");
      await sleep(700);
      assert.deepEqual((await tabs()).map(tab => tab.label), ["last"]);
      page = await rendered();
      assert.ok((await page.run("return now.state.doc.toString();")).includes("Far down is new."));

      // A file with unsaved changes.
      await closeAll();
      await api(`const editor = await vscode.window.showTextDocument(${uri(far.modified)}); await editor.edit(edit => edit.insert(new vscode.Position(0, 0), "Unsaved. ")); await vscode.commands.executeCommand("workbench.action.closeOtherEditors");`);
      await open(far, "unsaved");
      await until(async () => (await tabs()).some(tab => tab.kind === live && tab.active) && !(await tabs()).some(tab => tab.kind === "stock"), "a file with unsaved changes");
      assert.equal(await documentText(far.modified), `Unsaved. ${text("new")}`);
      assert.equal(await readFile(far.modified, "utf8"), text("new"), "nothing was saved");

      // One that someone read raw while this was off does not change later.
      await closeAll();
      await automatically(false);
      await open(far, "read raw", "preview: false"); await open(files, "in front", "preview: false");
      await sleep(400);
      assert.deepEqual(await kinds(), ["stock", "stock*"], "off means raw");
      await automatically(true);
      await api(`await vscode.commands.executeCommand("workbench.action.openEditorAtIndex1");`);
      await sleep(700);
      assert.deepEqual(await kinds(), ["stock*", "stock"]);

      // Going back passes the raw comparison at most once and gets to where one came from.
      await closeAll();
      await api(`await vscode.window.showTextDocument(${uri(files.original)}, { preview: false });`);
      await open(far, "on the way");
      await becomes(["other", `${live}* preview`], "the comparison to go back from");
      await rendered();
      const way = [];
      for (let step = 0; step < 3 && way.at(-1) !== "other"; step++) {
        await api(`await vscode.commands.executeCommand("workbench.action.navigateBack");`);
        await sleep(900);
        way.push((await tabs()).find(tab => tab.active)?.kind);
      }
      assert.equal(way.at(-1), "other", `going back: ${way}`);

      // A raw one keeps its state when it moves, and a file that is rendered in another group stays there.
      await closeAll();
      await open(far, "moves", "preview: false");
      await becomes([`${live}*`], "the comparison that will move");
      await toggle();
      await becomes(["stock*"], "raw before it moves");
      await api(`await vscode.window.showTextDocument(${uri(files.original)}, { preview: false }); await vscode.commands.executeCommand("workbench.action.openEditorAtIndex1"); await vscode.commands.executeCommand("workbench.action.moveEditorToNextGroup");`);
      await sleep(900);
      assert.deepEqual(await kinds(), ["other*", "stock*"], "raw in the other group");
      await closeAll();
      await open(files, "stays", "preview: false");
      await becomes([`${live}*`], "the comparison of the first group");
      await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(far.modified)}, ${uri(files.modified)}, "second", { viewColumn: 2, preview: false });`);
      await sleep(900);
      assert.deepEqual((await tabs()).map(({ kind, label }) => [kind, label]), [[live, "stays"], ["stock", "second"]], "nothing is taken from another group");

      // git difftool waits until its comparison closes, and then removes the original.
      await closeAll();
      const blob = path.join(workspace, "git-blob-a1B2c3", "far.md");
      await mkdir(path.dirname(blob)); await writeFile(blob, text("old"));
      await open({ original: blob, modified: far.modified }, "difftool", "preview: false");
      await sleep(700);
      assert.deepEqual(await kinds(), ["stock*"], "the comparison of git difftool");

      // From the list of Source Control: one click leaves the keyboard there, two go into the comparison.
      git("reset", "-q");
      const repository = `(async () => { const git = vscode.extensions.getExtension("vscode.git"), api = (await git.activate()).getAPI(1);
        return api.repositories.find(({ rootUri }) => rootUri.path.endsWith("/repository")) ?? await api.openRepository(${uri(path.dirname(tracked))}); })()`;
      await until(() => api(`const repository = await ${repository}; if (!repository) return false; await repository.status(); return repository.state.workingTreeChanges.length > 0;`), "the change in the repository");
      await api(`await vscode.commands.executeCommand("workbench.view.scm");`);
      // The list follows the repository a little later. Until then a click opens the staged version.
      await until(() => evaluate(workbench, `(() => { const rows = [...document.querySelectorAll(".scm-view .monaco-list-row")].map(row => row.textContent); return rows.some(text => /tracked/.test(text)) && !rows.some(text => /Staged/.test(text)); })()`), "the list without staged changes");
      for (const clicks of [1, 2]) {
        await closeAll();
        const row = await until(() => evaluate(workbench, `(() => { const row = [...document.querySelectorAll(".scm-view .monaco-list-row")].find(row => /tracked/.test(row.textContent)), box = row?.getBoundingClientRect(); return box && { x: box.left + 60, y: box.top + box.height / 2 }; })()`), "the file in the list");
        for (let count = 1; count <= clicks; count++) for (const type of ["mousePressed", "mouseReleased"]) await workbench.send("Input.dispatchMouseEvent", { type, ...row, button: "left", clickCount: count, buttons: type === "mousePressed" ? 1 : 0 });
        await becomes([`${live}*${clicks === 1 ? " preview" : ""}`], `the comparison after ${clicks} click(s)`);
        await rendered();
        await sleep(300);
        assert.equal(await keyboard(), clicks === 1 ? "list" : "page", `the keyboard after ${clicks} click(s)`);
        if (clicks === 1) await screenshot("rendered-from-source-control");
      }
      // With unsaved changes in the live editor: the list keeps the keyboard, and nothing is asked, saved or lost.
      await closeAll();
      const unsaved = async file => {
        await api(`await vscode.commands.executeCommand("vscode.openWith", ${uri(file)}, "markdownLiveRenderTables.liveEditor", { viewColumn: 1, preview: false });
          const edit = new vscode.WorkspaceEdit(); edit.insert(${uri(file)}, new vscode.Position(0, 0), "Unsaved. "); await vscode.workspace.applyEdit(edit);`);
        return async what => {
          await until(async () => { const all = await tabs(); return all.some(tab => tab.kind === live && tab.active) && !all.some(tab => tab.kind === "stock"); }, what, 6000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await tabs())}`); });
          await sleep(500);
          assert.equal(await evaluate(workbench, `document.querySelectorAll(".monaco-dialog-box").length`), 0, "nothing is asked");
          assert.ok((await documentText(file)).startsWith("Unsaved. ")); assert.ok(!(await readFile(file, "utf8")).startsWith("Unsaved. "));
        };
      };
      const kept = await unsaved(tracked);
      const row = await until(() => evaluate(workbench, `(() => { const row = [...document.querySelectorAll(".scm-view .monaco-list-row")].find(row => /tracked/.test(row.textContent)), box = row?.getBoundingClientRect(); return box && { x: box.left + 60, y: box.top + box.height / 2 }; })()`), "the file in the list");
      for (const type of ["mousePressed", "mouseReleased"]) await workbench.send("Input.dispatchMouseEvent", { type, ...row, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
      await kept("an unsaved file from the list");
      assert.equal(await keyboard(), "list", "the keyboard with an unsaved file");
      await api(`await vscode.commands.executeCommand("workbench.action.closeSidebar");`);

      // Beside a group that has the keyboard, which keeps it and its editor. VS Code makes the group of the diff the active one.
      await closeAll();
      const alone = await unsaved(far.modified);
      await open(far, "unsaved, from a command");
      await alone("an unsaved file only the live editor shows");
      await until(async () => await keyboard() === "page", "the keyboard in it", 3000);
      await closeAll();
      const beside = await unsaved(far.modified);
      await api(`await vscode.window.showTextDocument(${uri(files.modified)}, { viewColumn: 2, preview: false });`);
      await open(far, "elsewhere", "viewColumn: 1, preserveFocus: true, preview: true");
      await beside("an unsaved file in the other group");
      assert.deepEqual(await api(`return vscode.window.tabGroups.all[1].tabs.map(tab => tab.input instanceof vscode.TabInputText);`), [true], "the other group keeps its text editor");
      assert.equal(await evaluate(workbench, `!!document.activeElement.closest(".editor-instance") && !document.activeElement.matches("iframe")`), true, "and the keyboard");
    } finally {
      await automatically(false);
    }
  });

  if (process.argv.includes("--measure")) await section("measure opening: what shows until a comparison is there", async () => {
    // In every frame: whether the stock diff has its colors, and whether a page lies there.
    await evaluate(workbench, `(() => { const shows = element => !!element && element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== "hidden"; window.mlrtFrames = [];
      const look = () => { window.mlrtFrames.push([performance.timeOrigin + performance.now(), shows(document.querySelector(".monaco-diff-editor")), !!document.querySelector(".monaco-diff-editor .line-insert, .monaco-diff-editor .line-delete"), [...document.querySelectorAll("iframe.webview")].some(shows)]); window.mlrtLooking = requestAnimationFrame(look); }; look(); return true; })()`);
    const middle = numbers => numbers.sort((a, b) => a - b)[numbers.length >> 1];
    try {
      for (const on of [false, true]) {
        await automatically(on);
        const seen = { opened: [], stock: [], colored: [], text: [], changes: [] };
        for (let round = 0; round < 9; round++) {
          await closeAll(); await sleep(250);
          clients.clear();
          await evaluate(workbench, "window.mlrtFrames.length = 0; true");
          const asked = performance.timeOrigin + performance.now();
          await openStock();
          if (!on) { await stockChanges(); await sleep(60); }
          else {
            const page = await comparisonPage();
            await until(() => page.run("return !!doc.querySelector('.mlrt-diff-line');"), "the changes");
            seen.changes.push(performance.timeOrigin + performance.now() - asked);
            const painted = await page.run(`const paint = win.performance.getEntriesByName("first-contentful-paint")[0]; return paint ? win.performance.timeOrigin + paint.startTime : null;`);
            if (painted) seen.text.push(painted - asked);
          }
          const frames = await evaluate(workbench, "window.mlrtFrames"), stock = frames.filter(([, shown]) => shown);
          if (stock.length) { seen.opened.push(stock[0][0] - asked); seen.stock.push(stock.at(-1)[0] - stock[0][0] + 16); }
          seen.colored.push(frames.filter(([, , colored]) => colored).length);
        }
        console.log(`     ${on ? "rendered" : "stock"}:`, JSON.stringify(Object.fromEntries(Object.entries(seen).filter(([, all]) => all.length).map(([name, all]) => [name, { median: Math.round(middle(all)), worst: Math.round(Math.max(...all)), count: all.length }]))));
      }
    } finally { await evaluate(workbench, "cancelAnimationFrame(window.mlrtLooking); true"); await automatically(false); }
  });

  if (process.argv.includes("--measure")) await section("measure: a large document", async () => {
    await closeAll();
    const block = index => `## Part ${index}\n\nA paragraph with **strong** text, \`code\` and a [link](https://example.com/${index}).\n\n- one\n- two\n\n| A | B |\n| --- | --- |\n| ${index} | cell |\n\n`;
    const big = Array.from({ length: 1667 }, (_, index) => block(index)).join("");
    let count = 0;
    const changed = big.replace(/and a \[link\]/g, text => ++count % 4 === 0 ? "and another [link]" : text);
    await writeFile(path.join(workspace, "big-before.md"), big);
    await writeFile(path.join(workspace, "big.md"), changed);
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(path.join(workspace, "big-before.md"))}, ${uri(path.join(workspace, "big.md"))}, "big");`);
    await stockChanges();
    const started = performance.now();
    await toggle();
    const page = await rendered();
    console.log(`     ${big.split("\n").length} lines, ${Math.floor(count / 4)} changes: shown after ${Math.round(performance.now() - started)} ms`);
    await scrolling(page);
    const typeIn = `const line = now.state.doc.lineAt(now.viewport.from + 200), times = [];
      for (let index = 0; index < 40; index++) { const start = win.performance.now(); now.dispatch({ changes: { from: line.to, insert: "x" }, userEvent: "input.type" }); now.measure?.(); times.push(win.performance.now() - start); await new Promise(resolve => win.setTimeout(resolve, 60)); }
      times.sort((a, b) => a - b); return { median: times[20], worst: times.at(-1) };`;
    const typing = await page.run(`return (async () => { ${typeIn} })();`);
    console.log(`     typing: median ${typing.median.toFixed(1)}, worst ${typing.worst.toFixed(1)} ms in the page`);
    await sleep(2000);
    const apart = await page.run(`const rows = view => new Map([...view.contentDOM.querySelectorAll(".cm-line")].filter(line => /^## Part/.test(line.textContent)).map(line => [line.textContent, line.getBoundingClientRect().top]));
      const left = rows(old), out = []; for (const [text, top] of rows(now)) if (left.has(text)) out.push(Math.abs(left.get(text) - top)); return out;`);
    assert.ok(apart.length > 2 && Math.max(...apart) <= 0.5, `level once the changes are known: ${apart}`);

    await everywhere(5000);
    await toggle();
    const dense = await rendered();
    console.log("     5000 lines with small edits everywhere:");
    await scrolling(dense);

    // The same document in an ordinary live editor, to tell what the comparison adds.
    await closeAll();
    const opened = performance.now();
    await api(`await vscode.commands.executeCommand("vscode.openWith", ${uri(path.join(workspace, "big.md"))}, "markdownLiveRenderTables.liveEditor");`);
    clients.clear();
    const alone = await livePage();
    console.log(`     the live editor alone: shown after ${Math.round(performance.now() - opened)} ms`);
    await sleep(500);
    await alone("now.scrollDOM.scrollTop = 30000; return true;");
    await sleep(500);
    const own = await alone(`return (async () => { ${typeIn} })();`);
    console.log(`     typing there: median ${own.median.toFixed(1)}, worst ${own.worst.toFixed(1)} ms in the page`);
  });

  if (process.argv.includes("--measure")) await section("measure rows: one table of 2,000 rows with a changed number in every second one", async () => {
    const rows = version => ["| Key | A | B | Note |", "| --- | --- | --- | --- |", ...Array.from({ length: 2000 }, (_, row) => `| k${row} | ${row * 7} | ${version === "new" && row % 2 ? row * 3 + 1 : row * 3} | a note |`), ""].join("\n");
    await writeFile(path.join(workspace, "rows-before.md"), rows("old")); await writeFile(path.join(workspace, "rows.md"), rows("new"));
    const typeInCell = `return (async () => { const target = now.dom.querySelector('.mlrt-table-cell[data-row-kind="body"][data-row-index="60"][data-column="3"]'), times = []; target.focus();
      for (let index = 0; index < 12; index++) { const start = win.performance.now(); doc.execCommand("insertText", false, "x"); await new Promise(resolve => win.requestAnimationFrame(() => resolve())); times.push(win.performance.now() - start); await new Promise(resolve => win.setTimeout(resolve, 80)); }
      times.sort((a, b) => a - b); return { median: times[6], worst: times.at(-1) }; })();`;
    for (const inline of [false, true]) {
    await closeAll();
    await setDiff("renderSideBySide", inline ? false : undefined);
    await writeFile(path.join(workspace, "rows.md"), rows("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(path.join(workspace, "rows-before.md"))}, ${uri(path.join(workspace, "rows.md"))}, "rows");`);
    await stockChanges();
    const asked = performance.now();
    await toggle();
    const long = await rendered();
    console.log(`     a table of 2000 rows, 1000 of them changed${inline ? ", inline" : ""}: shown after ${Math.round(performance.now() - asked)} ms`);
    await scrolling(long);
    const cellTyping = await long.run(typeInCell);
    console.log(`     typing in one of its cells, to the next frame: median ${cellTyping.median.toFixed(1)}, worst ${cellTyping.worst.toFixed(1)} ms`);
    if (process.argv.includes("--profile")) {
      const { client } = long;
      await client.send("Profiler.enable"); await client.send("Profiler.start");
      await long.run(typeInCell);
      const { result: { profile } } = await client.send("Profiler.stop"), own = new Map(), names = new Map(profile.nodes.map(node => [node.id, node]));
      const parents = new Map(profile.nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id]))), all = new Map();
      profile.samples.forEach((id, index) => { const time = profile.timeDeltas[index] / 1000; const name = node => `${node.callFrame.functionName || "(anonymous)"}:${node.callFrame.lineNumber}`;
        own.set(name(names.get(id)), (own.get(name(names.get(id))) ?? 0) + time);
        const seen = new Set(); for (let at = id; at !== undefined; at = parents.get(at)) { const key = name(names.get(at)); if (!seen.has(key)) { seen.add(key); all.set(key, (all.get(key) ?? 0) + time); } } });
      const top = map => [...map].sort((a, b) => b[1] - a[1]).slice(0, 28).map(([name, time]) => `${Math.round(time)} ${name}`).join(" | ");
      console.log("     PROFILE own", top(own)); console.log("     PROFILE all", top(all));
    }
    }
    await setDiff("renderSideBySide", undefined);
    await closeAll();
    await api(`await vscode.commands.executeCommand("vscode.openWith", ${uri(path.join(workspace, "rows.md"))}, "markdownLiveRenderTables.liveEditor");`);
    clients.clear();
    const aloneRows = await livePage();
    await sleep(800);
    const ownCell = await aloneRows(typeInCell);
    console.log(`     typing there in the live editor alone: median ${ownCell.median.toFixed(1)}, worst ${ownCell.worst.toFixed(1)} ms`);
  });

  await section("beside: a comparison another extension waits on keeps its tab", async () => {
    await closeAll();
    await api(`provider.set("/note.md", ${JSON.stringify(modified.replace("both.", "both, as proposed."))});
      await vscode.commands.executeCommand("vscode.diff", ${uri(files.modified)}, vscode.Uri.parse("proposal:/note.md"), "Proposed note.md", { preview: true });`);
    // Its tab stays as it is, also where comparisons open rendered by themselves.
    await automatically(true);
    await api(`await vscode.commands.executeCommand("workbench.action.keepEditor");`);
    await sleep(700);
    assert.deepEqual(await kinds(), ["stock*"], "it opens raw");
    await automatically(false);
    await toggle();
    await rendered();
    assert.deepEqual((await tabs()).map(({ kind, label, active }) => ({ kind, label, active })), [
      { kind: "stock", label: "Proposed note.md", active: false }, { kind: "Markdown Diff Editor", label: "Proposed note.md", active: true }]);
    // The proposal belongs to a provider that cannot be written to.
    const page = await rendered(), before = await page.run("return now.state.doc.toString();");
    assert.equal(await page.run("return now.state.readOnly;"), true, "the modified side is read-only");
    assert.deepEqual(await page.run(`const strip = doc.querySelector(".mlrt-diff-actions"); return [strip.offsetWidth, strip.children.length];`), [0, 0], "nothing can be brought over, so there is no room for arrows");
    await page.run("now.focus(); return true;");
    await type("x");
    await sleep(150);
    assert.equal(await page.run("return now.state.doc.toString();"), before, "typing in it does nothing");
    await api(`await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputTextDiff));`);
    await until(async () => (await tabs()).length === 0, "the rendered one closes with the tab it belongs to").catch(async error => { throw new Error(`${error.message} ${JSON.stringify(await tabs())}`); });
  });

  await section("links: a comparison says that a note is missing and creates none", async () => {
    await closeAll();
    const text = version => ["# Links", "", `Text ${version} [[Nowhere text]]`, "", "| Key | Link |", "| --- | --- |", `| ${version} | [[Nowhere cell]] |`, ""].join("\n");
    await writeFile(small.original, text("old")); await writeFile(small.modified, text("new"));
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(small.original)}, ${uri(small.modified)}, "links", { preview: true });`);
    await stockChanges();
    await toggle();
    const page = await rendered(), names = async () => (await readdir(workspace, { recursive: true })).filter(name => !name.includes(".git")).sort(), start = await names();
    const said = name => until(() => evaluate(workbench, `[...document.querySelectorAll(".notifications-toasts, .notifications-center, .statusbar")].some(element => element.textContent.includes("${name}") && element.textContent.includes("was not found"))`), `the report about ${name}`);
    const open = () => api(`await vscode.commands.executeCommand("markdownLiveRenderTables.openMarkdownLinkAtCaret");`);
    await page.run("now.focus(); now.dispatch({ selection: { anchor: now.state.doc.toString().indexOf('Nowhere text') + 2 } }); return true;");
    await open();
    await said("Nowhere text");
    // The cell as it is while it is edited: its text is the source, and the caret is in the link.
    // A real click, beside the link: a script inside the page cannot take the focus for it.
    await mouse(await page.run("const box = [...now.dom.querySelectorAll('.mlrt-table-cell')].at(-1).getBoundingClientRect(); return { x: box.right - 6, y: box.top + box.height / 2 };"));
    await until(() => page.run("return doc.activeElement.textContent === '[[Nowhere cell]]';"), "the cell's source")
    await page.run("const node = doc.createTreeWalker(doc.activeElement, 4).nextNode(); win.getSelection().collapse(node, 5); return true;");
    await open();
    await said("Nowhere cell");
    assert.deepEqual(await names(), start, "no file was created");
    assert.equal((await tabs()).length, 1, "and none was opened");
  });

  await section("choose: what a file is compared with is picked from a list, and the button for it is always there", async () => {
    await closeAll();
    // A file on a branch of its own, without any change that is not committed.
    const folder = path.join(workspace, "versions"), file = path.join(folder, "plan.md"), text = name => `# Plan\n\nThe ${name} text.\n\n| Step | State |\n| --- | --- |\n| One | ${name} |\n`;
    const run = (...args) => execFileSync("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: folder, stdio: "pipe" }).toString().trim();
    const commit = async (name, message) => { await writeFile(file, text(name)); run("add", "."); run("commit", "-q", "-m", message); return run("rev-parse", "--short=7", "HEAD"); };
    await mkdir(folder);
    run("init", "-q", "-b", "main");
    await writeFile(path.join(folder, "readme.txt"), "Nothing here.\n"); run("add", "."); run("commit", "-q", "-m", "No plan yet");
    run("branch", "before-the-plan");
    const first = await commit("first", "Write the plan");
    run("tag", "v1");
    await commit("second", "Rework the plan");
    run("checkout", "-q", "-b", "topic");
    const last = await commit("topic", "Try something else");
    run("checkout", "-q", "main"); await commit("main", "Go on with the plan"); run("checkout", "-q", "topic");
    await api(`const git = (await vscode.extensions.getExtension("vscode.git").activate()).getAPI(1); await (await git.openRepository(${uri(folder)})).status();`);

    const title = () => evaluate(workbench, `[...document.querySelectorAll(".editor-group-container.active .editor-actions .action-label")].filter(label => label.offsetWidth > 0).map(label => label.getAttribute("aria-label") ?? label.title)`);
    const hasButton = async place => {
      const found = await until(async () => { const labels = await title(); return labels.some(label => /^Compare with/.test(label)) && labels; }, `the button in ${place}`);
      assert.ok(!found.some(label => /^Open Changes/.test(label)), `${place}: Git sees no change, so its own button is not there`);
    };
    const settled = () => evaluate(workbench, `(() => { const box = document.querySelector(".quick-input-widget"); return !!box && box.offsetWidth > 0 && !box.querySelector(".monaco-progress-container.active") && box.querySelectorAll(".monaco-list-row").length > 0; })()`);
    const rows = () => evaluate(workbench, `[...document.querySelectorAll(".quick-input-widget .monaco-list-row")].sort((a, b) => a.offsetTop - b.offsetTop || a.dataset.index - b.dataset.index).map(row => ({
      label: row.querySelector(".quick-input-list-label .monaco-highlighted-label, .quick-input-list-separator-as-item, .label-name")?.textContent ?? row.textContent, all: row.textContent,
      section: row.querySelector(".quick-input-list-separator")?.textContent ?? "", focused: row.classList.contains("focused") }))`);
    const send = text => workbench.send("Input.insertText", { text });
    const key = async (name, code) => { for (const type of ["rawKeyDown", "keyUp"]) await workbench.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code }); };
    const open = async () => {
      // By the button itself, with the mouse.
      const at = await evaluate(workbench, `(() => { const box = [...document.querySelectorAll(".editor-group-container.active .editor-actions .action-label")].find(label => /^Compare with/.test(label.getAttribute("aria-label") ?? "")).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await workbench.send("Input.dispatchMouseEvent", { type, ...at, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
      await until(settled, "the list");
      await sleep(150);
      return rows();
    };
    /** Types into the list and takes the row with this text. */
    const choose = async (typed, label) => {
      if (typed) { await send(typed); await sleep(200); }
      const at = await until(async () => { const found = (await rows()).findIndex(row => row.all.includes(label)); return found >= 0 && { found }; }, `the row ${label}`)
        .catch(async error => { throw new Error(`${error.message}: ${JSON.stringify((await rows()).map(row => row.all))}`); });
      for (let step = (await rows()).findIndex(row => row.focused); step < at.found; step++) await key("ArrowDown", 40);
      assert.ok((await rows()).find(row => row.focused).all.includes(label), `${label} is the row in front`);
      await key("Enter", 13);
    };
    const comparison = async (label, previous) => {
      await until(async () => (await tabs()).some(tab => tab.active && tab.kind === "Markdown Diff Editor" && tab.label === label), `the tab ${label}`)
        .catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await tabs())}`); });
      const page = await comparisonPage();
      await until(() => page.run(`return old.state.doc.toString() !== ${JSON.stringify(previous ?? "")};`), "the original");
      return page;
    };
    const originalText = page => page.run("return old.state.doc.toString();");
    const show = view => api(`await vscode.commands.executeCommand("vscode.openWith", ${uri(file)}, ${JSON.stringify(view)});`);

    await show("default");
    await hasButton("the text editor");
    await closeAll();
    await show("markdownLiveRenderTables.liveEditor");
    await livePage();
    await hasButton("the live editor");
    let list = await open();
    await screenshot("choose-list");
    assert.deepEqual(list.map(row => row.section).filter(Boolean), ["this file", "commits of this file", "branches", "tags", "something else"], JSON.stringify(list));
    const has = (label, more = "") => assert.ok(list.some(row => row.all.includes(label) && row.all.includes(more)), `${label} ${more} in ${JSON.stringify(list.map(row => row.all))}`);
    has("Last Commit", last); has("Start of This Branch"); has("Write the plan", first); has("main"); has("before-the-plan"); has("v1"); has("Another File...");
    assert.ok(!list.some(row => /Last Save|Staged/.test(row.all)), "nothing is unsaved or staged");

    // A branch, found by typing. The file keeps its tab.
    await choose("main", "main");
    let page = await comparison("plan.md (main) ↔ plan.md");
    assert.equal(await originalText(page), text("main"));
    assert.equal((await tabs()).length, 2, "the file keeps its tab");
    await hasButton("the comparison");
    await screenshot("choose-branch");

    // Another choice changes the comparison that is open. The last branch stands first.
    list = await open();
    assert.equal(list[0].section, "recently used");
    assert.ok(list[0].all.includes("main"));
    await choose("", "Start of This Branch");
    page = await comparison("plan.md (Start from main) ↔ plan.md", text("main")).catch(async error => { throw new Error(`${error.message}; ${await evaluate(workbench, "document.querySelector('.notifications-toasts')?.textContent")}`); });
    assert.equal(await originalText(page), text("second"));
    assert.equal((await tabs()).length, 2, "in the same tab");
    await open(); await choose("HEAD~2", "Commit HEAD~2");
    page = await comparison(`plan.md (${first}) ↔ plan.md`, text("second"));
    assert.equal(await originalText(page), text("first"));
    await open(); await choose("v1", "v1");
    page = await comparison("plan.md (v1) ↔ plan.md");

    // A version without the file says so and changes nothing.
    await open(); await choose("before", "before-the-plan");
    await until(() => evaluate(workbench, `/does not exist in this version/.test(document.querySelector(".notifications-toasts")?.textContent ?? "")`), "the message");
    assert.equal((await tabs()).find(tab => tab.active).label, "plan.md (v1) ↔ plan.md");
    await api(`await vscode.commands.executeCommand("notifications.clearAll");`);

    // Text that is not saved, against the file on disk. After a save there is nothing left to show.
    const edit = async (from, to) => api(`const document = await vscode.workspace.openTextDocument(${uri(file)}), at = document.getText().indexOf(${JSON.stringify(from)}), change = new vscode.WorkspaceEdit();
      change.replace(document.uri, new vscode.Range(document.positionAt(at), document.positionAt(at + ${from.length})), ${JSON.stringify(to)}); await vscode.workspace.applyEdit(change);`);
    const save = () => api(`await (await vscode.workspace.openTextDocument(${uri(file)})).save();`);
    await edit("The topic text", "The edited text");
    list = await open();
    await choose("", "Last Save");
    page = await comparison("plan.md (Last Save) ↔ plan.md", text("first"));
    assert.equal(await originalText(page), text("topic"));
    await until(() => page.run("return !!now.dom.querySelector('.mlrt-diff-line');"), "the unsaved change");
    await toggle();
    await until(async () => (await tabs()).some(tab => tab.active && tab.kind === "stock"), "the raw comparison");
    await toggle();
    page = await comparison("plan.md (Last Save) ↔ plan.md");
    await save();
    await until(() => page.run("return !now.dom.querySelector('.mlrt-diff-line') && old.state.doc.toString() === now.state.doc.toString();"), "the text on disk after the save");

    if (hidden) {
      console.log("     not run without a window: earlier saves, which VS Code keeps out of reach in a browser");
      await closeAll(); await automatically(true);
    } else {
    // An earlier save. The one before the last is in the list, and the last is what is on show.
    await edit("The edited text", "The final text"); await save();
    list = await open();
    await screenshot("choose-saves");
    assert.ok(list.some(row => row.section === "saved versions" && row.all.includes("Today")), JSON.stringify(list.map(row => row.all)));
    await choose("", "Today");
    page = await until(async () => /^plan\.md \(Saved Today, .*\) ↔ plan\.md$/u.test((await tabs()).find(tab => tab.active).label) && comparisonPage(), "the saved version");
    await until(async () => (await originalText(page)).includes("The edited text"), "its text");

    // The Timeline of VS Code opens a stock diff on such a save. It is shown rendered like the others.
    const address = await api(`return JSON.stringify(vscode.workspace.textDocuments.filter(({ uri }) => uri.scheme === "vscode-local-history").map(({ uri }) => uri.toString()));`);
    await closeAll();
    await automatically(true);
    await api(`await vscode.commands.executeCommand("vscode.diff", vscode.Uri.parse(${JSON.stringify(JSON.parse(address)[0])}, true), ${uri(file)}, "a save", { preview: true });`);
    await comparison("a save");
    await closeAll();
    }

    // From the text editor it opens as the setting says.
    await show("default"); await open(); await choose("", "Last Commit");
    page = await comparison(`plan.md (Last Commit, ${last}) ↔ plan.md`);
    assert.equal(await originalText(page), text("topic"));
    await closeAll(); await automatically(false);
    await show("default"); await open(); await choose("v1", "v1");
    await until(async () => (await tabs()).some(tab => tab.active && tab.kind === "stock" && tab.label === "plan.md (v1) ↔ plan.md"), "the stock diff");
    await hasButton("the stock diff");
    await open(); await choose("main", "main");
    await until(async () => { const open = await tabs(); return open.length === 2 && open.some(tab => tab.active && tab.kind === "stock" && tab.label === "plan.md (main) ↔ plan.md"); }, "another stock diff in its place");
    await closeAll();

    // Any other file.
    await show("markdownLiveRenderTables.liveEditor"); await open(); await choose("another", "Another File...");
    await until(() => evaluate(workbench, `/plan\.md with/.test(document.querySelector(".quick-input-widget")?.textContent ?? "") && document.querySelector(".quick-input-widget input").value.includes("versions")`), "the dialog for a file");
    await evaluate(workbench, "document.querySelector('.quick-input-widget input').select()");
    await send(files.modified); await sleep(400); await key("Enter", 13);
    page = await comparison("note.md ↔ plan.md");
    assert.equal(await originalText(page), modified);
    // A file in no repository, never saved here, still has this one choice.
    await closeAll();
    const loose = path.join(base, "loose.md"); await writeFile(loose, "Alone\n");
    await api(`await vscode.commands.executeCommand("vscode.openWith", ${uri(loose)}, "markdownLiveRenderTables.liveEditor");`);
    await livePage();
    assert.deepEqual((await open()).map(row => row.section), ["something else"]);
    await key("Escape", 27);
    await closeAll();
  });

  await section("reload: a comparison comes back after the window reloads", async () => {
    await closeAll();
    await openStock(false);
    await stockChanges();
    await toggle();
    await rendered();
    // Beside it one that was switched to raw, although comparisons open rendered.
    const raw = { original: path.join(workspace, "raw-before.md"), modified: path.join(workspace, "raw.md") };
    await writeFile(raw.original, original); await writeFile(raw.modified, modified);
    await automatically(true);
    await api(`await vscode.commands.executeCommand("vscode.diff", ${uri(raw.original)}, ${uri(raw.modified)}, "raw", { preview: false });`);
    await until(async () => (await kinds()).join() === "Markdown Diff Editor,Markdown Diff Editor*", "both rendered");
    await rendered();
    await toggle();
    await until(async () => (await kinds()).join() === "Markdown Diff Editor,stock*", "one of them raw");
    clients.clear();
    await api(`setTimeout(() => vscode.commands.executeCommand("workbench.action.reloadWindow"), 50);`);
    await sleep(1500);
    await until(() => api("return true;").catch(() => false), "the driver extension after the reload", 30000);
    await sleep(1500);
    assert.deepEqual(await kinds(), ["Markdown Diff Editor", "stock*"], "raw stays raw over a reload");
    await automatically(false);
    await api(`await vscode.commands.executeCommand("workbench.action.closeActiveEditor");`);
    const page = await rendered();
    assert.equal(await page.run("return old.state.doc.toString();"), original);
    assert.deepEqual((await tabs()).map(({ kind, label }) => ({ kind, label })), [{ kind: "Markdown Diff Editor", label: "before.md ↔ note.md" }]);
  });

  await section("missing: an original that is gone is said, and the file can still be edited", async () => {
    await shown();
    await rm(files.original);
    clients.clear();
    await api(`setTimeout(() => vscode.commands.executeCommand("workbench.action.reloadWindow"), 50);`);
    await sleep(1500);
    await until(() => api("return true;").catch(() => false), "the driver extension after the reload", 30000);
    // The reload replaced the page behind the connection as well.
    workbench = await connect(await until(async () => (await targets()).find(target => host.isWorkbench(target)), "the workbench"));
    await until(() => evaluate(workbench, `/could not be read/.test(document.querySelector(".notifications-toasts")?.textContent ?? "")`), "the message");
    const page = await rendered();
    assert.equal(await page.run("return old.state.doc.length;"), 0);
    assert.equal(await page.run("return now.state.readOnly;"), false);
  });
} finally {
  for (const socket of sockets) socket.close();
  await host.stop();
}
console.log(failures.length ? `${failures.length} failed: ${failures.join("; ")}` : "Rendered comparison checks passed.");
process.exit(failures.length ? 1 : 0);
