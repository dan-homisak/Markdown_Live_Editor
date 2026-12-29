// Verify the rendered comparison against the stock one in a real, isolated VS Code window.
//
// A driver extension made for the run lets this script call the VS Code API, so the comparisons
// are ordinary `vscode.diff` tabs, as Source Control and other extensions open them.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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
// A repository of its own beside them, for the comparisons Source Control opens.
const tracked = path.join(workspace, "repository", "tracked.md");
const git = (...args) => execFileSync("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args],
  { cwd: path.dirname(tracked), stdio: "pipe" });
await mkdir(path.dirname(tracked));
git("init", "-q");
await writeFile(tracked, original);
git("add", "."); git("commit", "-q", "-m", "original");
await writeFile(tracked, modified);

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

  const stockChanges = () => until(() => evaluate(workbench, "document.querySelectorAll('.monaco-diff-editor .line-insert, .monaco-diff-editor .line-delete').length > 0"), "stock diff colors");
  const rendered = async () => {
    const page = await comparisonPage();
    await until(() => page.run("return now.state.doc.length > 0 && !!doc.querySelector('.mlrt-diff-overview div div');"), "rendered changes");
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
      // The line's color is an image over whatever the line itself has.
      const tint = win.getComputedStyle(view.dom.querySelector(".cm-line.mlrt-diff-line")).backgroundImage;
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
      const style = win.getComputedStyle(line, "::before"); return { image: style.backgroundImage, color: style.backgroundColor };`);
    assert.match(code.image, /^linear-gradient\(.*, linear-gradient\(rgba?\((?!0, 0, 0, 0\))/, `a changed line of code is tinted, not ${code.image}`);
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

  await section("hidden: a change in a fold or in the row of dashes is shown", async () => {
    const page = await showSmall();
    const changed = await page.run(`const lines = side => [...side.contentDOM.querySelectorAll(".mlrt-diff-line")].map(line => line.textContent);
      return { old: lines(old), now: lines(now) };`);
    for (const [side, text] of [["old", "body old"], ["now", "body new"]]) assert.ok(changed[side].some(line => line.includes(text)), `the body of a folded callout: ${changed[side].join(" / ")}`);
    for (const side of ["old", "now"]) assert.ok(changed[side].some(line => /C\s*D\s*$/.test(line)), `the header above a changed row of dashes: ${changed[side].join(" / ")}`);
    await screenshot("rendered-hidden");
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

  await section("beside: a comparison another extension waits on keeps its tab", async () => {
    await closeAll();
    await api(`provider.set("/note.md", ${JSON.stringify(modified.replace("both.", "both, as proposed."))});
      await vscode.commands.executeCommand("vscode.diff", ${uri(files.modified)}, vscode.Uri.parse("proposal:/note.md"), "Proposed note.md", { preview: true });`);
    await sleep(500);
    await toggle();
    await rendered();
    assert.deepEqual((await tabs()).map(({ kind, label, active }) => ({ kind, label, active })), [
      { kind: "stock", label: "Proposed note.md", active: false }, { kind: "Markdown Diff Editor", label: "Proposed note.md", active: true }]);
    // The proposal belongs to a provider that cannot be written to.
    const page = await rendered(), before = await page.run("return now.state.doc.toString();");
    assert.equal(await page.run("return now.state.readOnly;"), true, "the modified side is read-only");
    await page.run("now.focus(); return true;");
    await type("x");
    await sleep(150);
    assert.equal(await page.run("return now.state.doc.toString();"), before, "typing in it does nothing");
  });

  await section("reload: a comparison comes back after the window reloads", async () => {
    await closeAll();
    await openStock(false);
    await stockChanges();
    await toggle();
    await rendered();
    clients.clear();
    await api(`setTimeout(() => vscode.commands.executeCommand("workbench.action.reloadWindow"), 50);`);
    await sleep(1500);
    await until(() => api("return true;").catch(() => false), "the driver extension after the reload", 30000);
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
    workbench = await connect(await until(async () => (await targets()).find(target => /workbench\.html/.test(target.url)), "the workbench"));
    await until(() => evaluate(workbench, `/could not be read/.test(document.querySelector(".notifications-toasts")?.textContent ?? "")`), "the message");
    const page = await rendered();
    assert.equal(await page.run("return old.state.doc.length;"), 0);
    assert.equal(await page.run("return now.state.readOnly;"), false);
  });
} finally {
  child.kill();
  for (const socket of sockets) socket.close();
  await sleep(800);
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
console.log(failures.length ? `${failures.length} failed: ${failures.join("; ")}` : "Rendered comparison checks passed.");
process.exit(failures.length ? 1 : 0);
