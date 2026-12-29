// Verify in a real, isolated VS Code window how an editor behaves around the typing itself:
//  - an editor that is opened has the keyboard, without a click,
//  - a document VS Code treats as read-only refuses typing, in prose and in table cells,
//    and accepts it again when the setting changes,
//  - text that spells an HTML comment and a script tag cannot stop the editor from opening,
//  - a line copied without a selection is pasted as a line, as in the stock editor,
//  - a pasted web table keeps its dollar signs,
//  - copying, cutting and pasting in the find box never touch the document,
//  - the caret is in view after a paste, and an undone change is in view after Undo,
//  - ligature, line height and spacing settings, `[markdown]` included, apply at once,
//  - rows are as high as the stock editor's at font sizes that do not divide evenly,
//  - an auto-save keeps the space just typed when VS Code trims trailing whitespace.
// Every section runs; the failures of all of them are reported together.
// MLRT_CHECK_EXTENSION names another build to check, an installed one for example.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "undici";
import { edhLaunchFlags, edhSettings, resolveEdhExecutable } from "./edh-isolation.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const extension = process.env.MLRT_CHECK_EXTENSION ?? repo;
const profile = await mkdtemp(path.join(os.tmpdir(), "mlrt-state-"));
const qa = path.join(repo, "qa");
const port = 9700 + Math.floor(Math.random() * 100);
await mkdir(path.join(profile, "User"), { recursive: true });
await mkdir(qa, { recursive: true });
const settingsPath = path.join(profile, "User/settings.json");
const settings = { ...edhSettings,
  "workbench.startupEditor": "none", "window.restoreWindows": "none", "security.workspace.trust.enabled": false,
  "workbench.editor.enablePreview": false, "editor.wordWrap": "on", "files.autoSave": "off",
  "workbench.editorAssociations": { "*.md": "markdownLiveRenderTables.liveEditor" },
  "files.readonlyInclude": { "**/ReadOnly.md": true },
};
const configure = extra => writeFile(settingsPath, JSON.stringify({ ...settings, ...extra }));
await configure({});
const table = "| Name | Notes |\n| --- | --- |\n| first | one cell |\n| second | two cell |";
const documents = {
  "Comment.md": "Comment document\n\n<!-- note <script> -->\n\n<!--<script>\n</script>\n",
  "ReadOnly.md": `Fixed document\n\n${table}\n\nLast line\n`,
  "Stock.txt": "one\ntwo\nthree\nfour\n",
  "Main.md": `Main document\n\nSecond paragraph here.\n\n${table}\n\n${Array.from({ length: 400 }, (_, index) => `Line ${index} of the long part.`).join("\n")}\nEnd of document\n`,
};
for (const [name, text] of Object.entries(documents)) await writeFile(path.join(profile, name), text);
const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" };
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
const child = spawn(resolveEdhExecutable(repo), [...edhLaunchFlags,
  `--extensionDevelopmentPath=${extension}`, `--user-data-dir=${profile}`,
  `--extensions-dir=${path.join(profile, "extensions")}`, `--remote-debugging-port=${port}`,
  "--new-window", "--disable-workspace-trust", "--skip-release-notes", "--skip-welcome",
  ...Object.keys(documents).map(name => path.join(profile, name)),
], { env, stdio: "ignore", windowsHide: true });
const sockets = new Set();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function targets() { return (await fetch(`http://127.0.0.1:${port}/json`)).json(); }
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl); sockets.add(ws);
  let id = 0; const pending = new Map();
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  });
  await new Promise(resolve => ws.addEventListener("open", resolve, { once: true }));
  return { ws, send(method, params = {}) { return new Promise(resolve => {
    pending.set(++id, resolve); ws.send(JSON.stringify({ id, method, params }));
  }); } };
}
async function evaluate(client, expression) {
  const result = await client.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
  return result.result?.result?.value;
}
async function until(action, description, timeout = 30000) {
  const start = performance.now();
  while (performance.now() - start < timeout) { const value = await action(); if (value) return value; await sleep(40); }
  throw new Error(`Timed out: ${description}`);
}
// `body` runs inside the frame of the live editor whose document contains `start`.
const liveExpression = (start, body) => `(async () => {
  const roots = [window, ...Array.from(document.querySelectorAll('iframe')).flatMap(f => {
    try { return f.contentWindow ? [f.contentWindow] : []; } catch { return []; }
  })];
  const win = roots.find(w => { try { return w.__MLRT_EDITOR_VIEW__; } catch { return false; } });
  if (!win) return null;
  const view = win.__MLRT_EDITOR_VIEW__, doc = win.document;
  const text = () => view.state.doc.toString();
  if (!text().includes(${JSON.stringify(start)})) return null;
  const sleep = ms => new Promise(resolve => win.setTimeout(resolve, ms));
  const frames = (count = 2) => new Promise(done => {
    const step = left => left <= 0 ? done() : win.requestAnimationFrame(() => step(left - 1));
    step(count);
  });
  const cell = (row, column) => doc.querySelector('.mlrt-table-cell[data-row-kind="body"][data-row-index="' + row + '"][data-column="' + column + '"]');
  const caretAt = anchor => { view.focus(); view.dispatch({ selection: { anchor } }); };
  const inView = box => { const s = view.scrollDOM.getBoundingClientRect(); return !!box && box.bottom > s.top && box.top < s.bottom; };
  const transfer = (type, data) => {
    const clipboardData = new win.DataTransfer();
    for (const [format, value] of Object.entries(data)) clipboardData.setData(format, value);
    view.contentDOM.dispatchEvent(new win.ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
    return clipboardData;
  };
  ${body}
})()`;

const results = {};
const failures = [];
async function section(name, run) {
  try { await run(); console.log(`ok   ${name}`); }
  catch (error) { failures.push(`${name}: ${error.message}`); console.log(`FAIL ${name}: ${error.message}`); }
}
const MAC = process.platform === "darwin", PRIMARY = MAC ? 4 : 2;
let wb;
try {
  const target = await until(async () => (await targets().catch(() => [])).find(t => /workbench\.html/.test(t.url)), "workbench");
  wb = await connect(target);
  await until(() => evaluate(wb, "!!document.querySelector('.tabs-container .tab')"), "editor tabs");
  await evaluate(wb, `(() => { const dialog = document.querySelector('.monaco-dialog-box .monaco-button'); dialog?.click(); })()`);
  const clients = new Map();
  const live = async (start, timeout = 20000) => until(async () => {
    for (const t of await targets()) {
      if (t.type !== "iframe") continue;
      let c = clients.get(t.id);
      if (!c) { c = await connect(t); clients.set(t.id, c); }
      if (await evaluate(c, liveExpression(start, "return !!view.dom.offsetHeight && !doc.hidden;")).catch(() => false)) {
        return { client: c, run: code => evaluate(c, liveExpression(start, code)) };
      }
    }
    return null;
  }, `live editor with "${start}"`, timeout);
  const openTab = async name => {
    const box = await until(() => evaluate(wb, `(() => { const tab = [...document.querySelectorAll('.tabs-container .tab')].find(tab => tab.textContent.includes(${JSON.stringify(name)}));
      const box = tab?.getBoundingClientRect(); return box && { x: box.left + 30, y: box.top + box.height / 2 }; })()`), `tab ${name}`);
    for (const type of ["mousePressed", "mouseReleased"]) await wb.send("Input.dispatchMouseEvent", { type, ...box, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  };
  const press = async (client, key, code, vk, modifiers = 0) => {
    for (const type of ["rawKeyDown", "keyUp"]) await client.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers });
  };
  const insert = async (client, value) => { await client.send("Input.insertText", { text: value }); await sleep(250); };
  const undo = async (client, wait = 700) => { await press(client, "z", "KeyZ", 90, PRIMARY); await sleep(wait); };
  const screenshot = async name => {
    const shot = await wb.send("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(qa, name), Buffer.from(shot.result.data, "base64"));
  };
  await sleep(800);

  await section("a document's own text cannot stop the editor", async () => {
    await openTab("Comment.md");
    const editor = await live("Comment document");
    results.comment = await editor.run("return text();");
    assert.equal(results.comment, documents["Comment.md"]);
  });

  await section("an opened editor has the keyboard", async () => {
    await openTab("Main.md");
    const main = await live("of the long part");
    await sleep(700);
    results.focus = await main.run("return { page: doc.hasFocus(), text: view.hasFocus, active: doc.activeElement?.className ?? null };");
    assert.equal(results.focus.page, true, "VS Code gave the page the keyboard");
    assert.equal(results.focus.text, true, "and the page gave it to the text");
  });

  await section("a selection dragged between a table and text stays when the mouse moves on", async () => {
    const main = await live("of the long part");
    const [cell, line] = await main.run(`const middle = element => { const box = element.getBoundingClientRect(); return { x: box.left + 40, y: box.top + box.height / 2 }; };
      return [middle([...view.dom.querySelectorAll(".mlrt-table-cell")].at(-1)), middle([...view.dom.querySelectorAll(".cm-line")].find(line => line.textContent.startsWith("Line 2 ")))];`);
    const frame = await evaluate(wb, `(() => { const box = [...document.querySelectorAll("iframe.webview")].find(frame => frame.offsetWidth > 0 && getComputedStyle(frame).visibility !== "hidden").getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
    const mouse = (type, { x, y }, buttons) => wb.send("Input.dispatchMouseEvent", { type, x: x + frame.x, y: y + frame.y, buttons, ...(type === "mouseMoved" && !buttons ? {} : { button: "left", clickCount: 1 }) });
    const selection = () => main.run("const { anchor, head } = view.state.selection.main; return { anchor, head, cells: view.dom.querySelectorAll('.mlrt-document-range-selected').length };");
    results.dragged = {};
    for (const [name, from, to] of [["down", cell, line], ["up", line, cell]]) {
      await mouse("mouseMoved", from, 0);
      await mouse("mousePressed", from, 1);
      for (let step = 1; step <= 5; step++) { await mouse("mouseMoved", { x: from.x + (to.x - from.x) * step / 5, y: from.y + (to.y - from.y) * step / 5 }, 1); await sleep(20); }
      await mouse("mouseReleased", to, 0);
      await sleep(300);
      const selected = await selection();
      for (const y of [40, 80]) { await mouse("mouseMoved", { x: line.x + 200, y: line.y + y }, 0); await sleep(200); }
      results.dragged[name] = { selected, moved: await selection() };
      await main.run("view.dispatch({ selection: { anchor: 0 } }); return true;");
    }
    for (const [name, { selected, moved }] of Object.entries(results.dragged)) {
      assert.ok(selected.cells > 0 && selected.anchor !== selected.head, `the drag ${name} selects cells and text`);
      assert.deepEqual(moved, selected, `it stays after a drag ${name}`);
    }
  });

  await section("a read-only document refuses typing", async () => {
    await openTab("ReadOnly.md");
    const editor = await live("Last line");
    await editor.run("caretAt(3); return true;");
    await insert(editor.client, "x");
    const typed = await editor.run("return text();");
    await press(editor.client, "Backspace", "Backspace", 8);
    await sleep(150);
    const prose = await editor.run("return text();");
    await editor.run("cell(0, 1).focus(); return true;");
    await insert(editor.client, "y");
    await sleep(300);
    const inCell = await editor.run("return { text: text(), cell: cell(0, 1).textContent };");
    await editor.run("caretAt(3); transfer('paste', { 'text/plain': 'pasted' }); return true;");
    const pasted = await editor.run("return text();");
    await screenshot("edh-state-read-only.png");
    await configure({ "files.readonlyInclude": {} });
    await sleep(1500);
    await editor.run("caretAt(3); return true;");
    await insert(editor.client, "z");
    const allowed = await editor.run("return text();");
    await configure({});
    await sleep(1200);
    await undo(editor.client);
    const afterUndo = await editor.run("return text();");
    results.readOnly = { typed, prose, inCell, pasted, allowed, afterUndo };
    assert.equal(typed, documents["ReadOnly.md"], "typing in prose");
    assert.equal(prose, documents["ReadOnly.md"], "Backspace in prose");
    assert.deepEqual(inCell, { text: documents["ReadOnly.md"], cell: "one cell" }, "typing in a cell");
    assert.equal(pasted, documents["ReadOnly.md"], "pasting");
    assert.equal(allowed, documents["ReadOnly.md"].replace("Fixed", "Fixzed"), "typing works again once the setting allows it");
    assert.equal(afterUndo, allowed, "and Undo is refused once it is read-only again");
  });

  await openTab("Main.md");
  const main = await live("of the long part");
  // Through Undo: the table guard rightly refuses to replace the whole document from here.
  const restore = async () => {
    const restored = () => main.run(`return text() === ${JSON.stringify(documents["Main.md"])};`);
    for (let step = 0; step < 6 && !await restored(); step++) await undo(main.client, 300);
    assert.equal(await restored(), true, "the document is back as it was");
    await main.run("view.scrollDOM.scrollTop = 0; await sleep(200); return true;");
  };

  await section("a line copied without a selection is pasted as a line", async () => {
    results.line = await main.run(`caretAt(text().indexOf('paragraph'));
      const copied = transfer('copy', {}).getData('text/plain');
      caretAt(text().indexOf('Main') + 4);
      transfer('paste', { 'text/plain': copied });
      await frames(3);
      return { copied, start: text().slice(0, 60), caret: view.state.selection.main.head };`);
    await restore();
    assert.equal(results.line.copied, "Second paragraph here.");
    assert.equal(results.line.start, "Second paragraph here.\nMain document\n\nSecond paragraph here.");
    assert.equal(results.line.caret, "Second paragraph here.\nMain".length, "the caret stays where it was in its line");
  });

  await section("a pasted web table keeps its dollar signs", async () => {
    results.dollars = await main.run(`caretAt(text().length);
      transfer('paste', { 'text/plain': "US$'000 $& $$", 'text/html': "<p>Before</p><table><tr><td>US$'000</td><td>$&amp;</td><td>$$</td></tr></table><p>After</p>" });
      await frames(3);
      return text().slice(text().indexOf('End of document'));`);
    await restore();
    assert.equal(results.dollars, "End of document\nBefore\n\n| US$'000 | $& | $$ |\n| --- | --- | --- |\n\nAfter");
  });

  await section("the find box keeps its own clipboard", async () => {
    await main.run("caretAt(4); view.dispatch({ selection: { anchor: 0, head: 4 } }); return true;");
    await press(main.client, "f", "KeyF", 70, PRIMARY);
    results.findBox = await main.run(`await sleep(300);
      const input = doc.querySelector('.mlrt-find-widget input, .mlrt-find-widget textarea'), before = text();
      input.focus();
      const send = type => { const clipboardData = new win.DataTransfer(); if (type === 'paste') clipboardData.setData('text/plain', 'search words');
        const event = new win.ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true });
        input.dispatchEvent(event); return event.defaultPrevented; };
      const taken = ['copy', 'cut', 'paste'].filter(send);
      await frames(3);
      return { taken, unchanged: text() === before, inFind: input.closest('.mlrt-find-widget').contains(doc.activeElement) };`);
    await press(main.client, "Escape", "Escape", 27);
    await restore();
    assert.deepEqual(results.findBox, { taken: [], unchanged: true, inFind: true }, "the document's clipboard handling leaves it alone");
  });

  await section("the caret is in view after a paste", async () => {
    results.pasteScroll = await main.run(`caretAt(text().indexOf('Line 5 '));
      transfer('paste', { 'text/plain': Array.from({ length: 120 }, (_, index) => 'Pasted ' + index).join('\\n') });
      await sleep(300);
      return { visible: inView(view.coordsAtPos(view.state.selection.main.head)), scrollTop: view.scrollDOM.scrollTop };`);
    await restore();
    assert.equal(results.pasteScroll.visible, true);
  });

  await section("an undone change is in view", async () => {
    await main.run("caretAt(4); return true;");
    await insert(main.client, "Q");
    await main.run("view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight; await sleep(400); return true;");
    await undo(main.client);
    const prose = await main.run("return { undone: !text().includes('MainQ'), visible: inView(view.coordsAtPos(view.state.selection.main.head)), head: view.state.selection.main.head };");
    await main.run("cell(1, 1).focus(); return true;");
    await insert(main.client, "Q");
    const typed = await main.run("return text().includes('Q');");
    await main.run("caretAt(text().length); view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight; await sleep(500); return true;");
    await undo(main.client);
    const inCell = await main.run("return { undone: !text().includes('Q'), visible: inView(cell(1, 1)?.getBoundingClientRect()), focused: doc.activeElement === cell(1, 1) };");
    await screenshot("edh-state-undo.png");
    results.undo = { prose, typed, inCell };
    assert.deepEqual(prose, { undone: true, visible: true, head: 4 }, "in prose");
    assert.equal(typed, true);
    assert.deepEqual(inCell, { undone: true, visible: true, focused: true }, "in a table cell");
  });

  await section("font settings apply at once", async () => {
    const read = `const line = doc.querySelector('.cm-line'), style = win.getComputedStyle(line);
      return { ligatures: style.fontFeatureSettings, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
        row: Math.round(doc.querySelector('.cm-lineNumbers .cm-gutterElement:nth-child(3)').getBoundingClientRect().height),
        cells: [cell(0, 1), cell(1, 0)].map(cell => Math.round(cell.getBoundingClientRect().height / parseFloat(style.lineHeight))) };`;
    const before = await main.run(read);
    await configure({ "editor.fontLigatures": true, "[markdown]": { "editor.lineHeight": 31, "editor.letterSpacing": 1 } });
    await sleep(1500);
    const after = await main.run(read);
    results.metrics = { before, after };
    await screenshot("edh-state-metrics.png");
    assert.match(before.ligatures, /"liga" 0/, "ligatures are off when the setting is off");
    assert.doesNotMatch(after.ligatures, /"liga" 0/);
    assert.deepEqual([Math.round(parseFloat(after.lineHeight)), after.letterSpacing, after.row], [31, "1px", 31]);
    assert.deepEqual([before.cells, after.cells], [[1, 1], [1, 1]], "short table cells stay on one row");
  });

  await section("rows are as high as in the stock editor", async () => {
    results.rows = {};
    for (const [name, extra] of Object.entries({
      size13: { "editor.fontSize": 13 }, size15: { "editor.fontSize": 15 }, ratio: { "editor.fontSize": 13, "editor.lineHeight": 1.7 }, pixels: { "editor.lineHeight": 31 },
    })) {
      await configure(extra);
      await sleep(900);
      const ours = await main.run("return parseFloat(win.getComputedStyle(doc.querySelector('.cm-line')).lineHeight);");
      await openTab("Stock.txt");
      const stock = await until(() => evaluate(wb, `(() => { const line = document.querySelector('.editor-instance .monaco-editor .view-lines .view-line');
        return line && line.getBoundingClientRect().height; })()`), "stock rows");
      await openTab("Main.md");
      await live("of the long part");
      results.rows[name] = { ours, stock };
    }
    for (const [name, { ours, stock }] of Object.entries(results.rows)) assert(Math.abs(ours - stock) < 0.02, `${name}: ${ours} and ${stock} in the stock editor`);
  });

  // VS Code decides this, not the extension: on an auto-save it leaves a document alone while
  // an editor without a caret it can read shows it. 1.146 trimmed there and lost typed words;
  // 1.150 does not. The save by key shows that trimming is on.
  await section("an auto-save keeps the space being typed", async () => {
    const firstLine = () => main.run("return view.state.doc.line(1).text;");
    const onDisk = async () => (await readFile(path.join(profile, "Main.md"), "utf8")).split(/\r?\n/u)[0];
    await restore();
    await configure({ "files.autoSave": "afterDelay", "files.autoSaveDelay": 1000, "files.trimTrailingWhitespace": true });
    await sleep(900);
    await main.run("caretAt(view.state.doc.line(1).to); return true;");
    results.trimming = [];
    for (const [word, next] of [["alpha", "beta"], ["gamma", "delta"], ["epsilon", "zeta"]]) {
      await main.client.send("Input.insertText", { text: ` ${word} ` });
      await until(async () => (await onDisk()).includes(word), "the auto-save");
      await sleep(600);
      const disk = await onDisk();
      await main.client.send("Input.insertText", { text: next });
      await sleep(200);
      results.trimming.push({ disk, typed: await firstLine() });
    }
    await configure({ "files.trimTrailingWhitespace": true });
    await sleep(900);
    await main.client.send("Input.insertText", { text: " eta " });
    await sleep(200);
    await press(main.client, "s", "KeyS", 83, PRIMARY);
    const savedByKey = await until(async () => (await onDisk()).includes("eta") && (await onDisk()).trimEnd().endsWith(" eta") && onDisk(), "the save by key");
    results.trimming.push({ savedByKey });
    await configure({});
    const line = "Main document alpha beta gamma delta epsilon zeta";
    assert.deepEqual(results.trimming.slice(0, 3), [
      { disk: "Main document alpha ", typed: "Main document alpha beta" },
      { disk: "Main document alpha beta gamma ", typed: "Main document alpha beta gamma delta" },
      { disk: "Main document alpha beta gamma delta epsilon ", typed: line },
    ], "every word is there, with the space between");
    assert.equal(savedByKey, `${line} eta`, "a save by key trims, as in the stock editor");
  });

  results.warnings = await evaluate(wb, `[...document.querySelectorAll('.notification-list-item-message')].map(node => node.textContent)`);
  results.failures = failures;
  await writeFile(path.join(qa, "editor-state-results.json"), JSON.stringify(results, null, 2));
  assert.deepEqual(results.warnings.filter(message => /conflicting|could not apply/.test(message)), [], "no edit warning was shown");
  if (failures.length > 0) throw new Error(`${failures.length} section(s) failed:\n- ${failures.join("\n- ")}`);
  console.log("Editor state checks passed: opening text, keyboard, dragged selection, read-only, line paste, table paste, find box clipboard, paste and Undo in view, font settings, row height, space kept at an auto-save.");
} finally {
  if (wb) void evaluate(wb, "window.close()").catch(() => {});
  for (const ws of sockets) ws.close();
  child.kill();
}
