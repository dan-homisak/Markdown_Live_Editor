// Suggestions around the caret, in the text and in table cells: notes and note
// titles after `[[`, and dates. Links in table cells, and the notes that links,
// the Explorer and the daily note command create. In a real, isolated VS Code window.
// Run `npm run compile` first. The folder is written into a temporary profile.
//
// A case given to `both` runs once in the text and once in a cell of a table,
// with the same keys and the same expected result.
// `--case=<part of a name>[,<another>]` runs the cases whose name contains one of the parts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "undici";
import { edhLaunchFlags, edhSettings, freePort, resolveEdhExecutable, stopWindow } from "./edh-isolation.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const qa = path.join(repo, "qa");
const profile = await mkdtemp(path.join(os.tmpdir(), "mlrt-titles-"));
const vault = path.join(profile, "vault");
const user = path.join(profile, "User"), extensions = path.join(profile, "extensions");
const port = await freePort();

const draft = ["---", "title: Draft", "status: open", "---", "# Draft", "", "## Part one", "", "Write here:", "",
  "| Name | Note |", "| --- | --- |", "| one | Cell: |", "| two | plain |", "", "After the table.", ""].join("\n");
const files = {
  "Draft.md": draft,
  "Alpha.md": "# Alpha\n",
  "projects/Plan.md": "# Plan\n",
  "projects/Beta.md": "# Beta\n",
  // The text and the table are far from both ends, so that each can be scrolled to either edge of the window.
  "Edges.md": [...Array.from({ length: 70 }, (_, index) => `Line ${index + 1}`), "", "Middle text:", "",
    `|${" A column |".repeat(14)} Last |`, `|${" --- |".repeat(15)}`, `|${" some value |".repeat(14)} Far: |`, "",
    ...Array.from({ length: 70 }, (_, index) => `After ${index + 1}`), ""].join("\n"),
  "Ends.md": "| a | b |\n| --- | --- |\n| 1 | 2 |",
  "stock.css": "a {\n  col\n}\n",
  "Tagged.md": "---\naliases: [Roadmap]\ntags: [project]\n---\n",
  // More rows than a list shows, and a name that is too long for one.
  ...Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`archive/Entry ${String(index + 1).padStart(2, "0")}.md`, "# Entry\n"])),
  "archive/Entry with a name that is much too long for one row of the list.md": "# Entry\n",
};
const settings = { ...edhSettings,
  "workbench.startupEditor": "none", "window.restoreWindows": "none", "security.workspace.trust.enabled": false,
  // The Explorer's menu as part of the page, where its rows can be clicked.
  "window.menuStyle": "custom",
  "editor.wordWrap": "on", "editor.fontFamily": "Consolas, 'Courier New', monospace", "editor.fontSize": 14,
  "markdownLiveRenderTables.noteTitles.templates": { Timestamp: "{{date:YYYYMMDDHHmm}}", Date: "{{date:YYYY-MM-DD}}", Meeting: "{{date}} {{heading}} {{property:status}} " },
  // Ctrl+Enter inserts a row in a table, which comes first there.
  "markdownLiveRenderTables.noteTitles.shortcuts": { Date: "Ctrl+Alt+D", Timestamp: "Ctrl+Enter" } };
const useSettings = extra => writeFile(path.join(user, "settings.json"), JSON.stringify({ ...settings, ...extra }, null, 2));
const pad = value => String(value).padStart(2, "0");
const day = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
await Promise.all([mkdir(qa, { recursive: true }), mkdir(user, { recursive: true }), mkdir(extensions, { recursive: true })]);
for (const [name, text] of Object.entries(files)) {
  await mkdir(path.dirname(path.join(vault, name)), { recursive: true });
  await writeFile(path.join(vault, name), text);
}
await useSettings({});
await writeFile(path.join(user, "keybindings.json"), JSON.stringify([
  { key: "ctrl+alt+shift+n", command: "markdownLiveRenderTables.newNoteFromTitle", args: "date" },
  { key: "ctrl+alt+shift+j", command: "markdownLiveRenderTables.openDailyNote", args: "tomorrow" }]));

/** Every file under the folder with its text, to show what was written. */
async function snapshot(directory = vault, prefix = "") {
  const result = {};
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(result, await snapshot(path.join(directory, entry.name), `${name}/`));
    else result[name] = await readFile(path.join(directory, entry.name), "utf8");
  }
  return result;
}

const code = resolveEdhExecutable(repo);
if (!code) throw new Error("VS Code executable not found; set MLRT_CODE_BIN.");
const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" };
for (const key of Object.keys(env)) if (key.startsWith("npm_") || ["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(key)) delete env[key];
const child = spawn(code, [...edhLaunchFlags, `--extensionDevelopmentPath=${repo}`, `--user-data-dir=${profile}`,
  `--extensions-dir=${extensions}`, `--remote-debugging-port=${port}`, "--new-window", "--disable-workspace-trust",
  "--skip-release-notes", "--skip-welcome", vault, path.join(vault, "Draft.md")], { stdio: "ignore", env, windowsHide: true });

const sockets = new Set(), checks = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(probe, label, timeout = 8000) {
  let last;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { last = await probe(); if (last) return last; } catch (error) { last = String(error); }
    await sleep(40);
  }
  throw new Error(`${label} timed out: ${JSON.stringify(last)}`);
}
async function targets() { return (await fetch(`http://127.0.0.1:${port}/json`)).json(); }
async function connect(url) {
  const socket = new WebSocket(url), pending = new Map();
  let id = 0;
  sockets.add(socket);
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data), entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error) entry.reject(Error(JSON.stringify(message.error))); else entry.resolve(message.result);
  });
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  return { socket, send(method, params = {}) { return new Promise((resolve, reject) => {
    const current = ++id, timer = setTimeout(() => { pending.delete(current); reject(Error(`CDP timeout: ${method}`)); }, 5000);
    pending.set(current, { resolve, reject, timer }); socket.send(JSON.stringify({ id: current, method, params }));
  }); } };
}
async function evaluate(client, expression) {
  const value = await client.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || JSON.stringify(value.exceptionDetails));
  return value.result?.value;
}
const rootCode = `const roots=[document,...Array.from(document.querySelectorAll('iframe')).map(frame=>{try{return frame.contentDocument;}catch{return null;}}).filter(Boolean)];const root=roots.find(doc=>doc.defaultView.__MLRT_EDITOR_VIEW__);if(!root)return null;const win=root.defaultView,view=win.__MLRT_EDITOR_VIEW__;const frame=Array.from(document.querySelectorAll('iframe')).find(each=>each.contentDocument===root)?.getBoundingClientRect()??{left:0,top:0};const cellAt=(row,column)=>root.querySelector('.mlrt-table-cell[data-row-kind="'+(row<0?'header':'body')+'"][data-row-index="'+Math.max(0,row)+'"][data-column="'+column+'"]');`;
let wb, live;
const liveClients = new Map();
const liveEval = body => evaluate(live, `(()=>{${rootCode}${body}})()`);
const workbench = expression => evaluate(wb, expression);
async function key(key, code, vk, modifiers = 0) {
  await wb.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
  await wb.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
}
async function palette(title) {
  // Typed too early, the title would go into whatever still has the focus.
  const ready = () => workbench("document.activeElement?.matches('.quick-input-widget input.input')&&document.activeElement.value==='>'");
  for (let turn = 0; ; turn++) {
    await key("F1", "F1", 112);
    if (await waitFor(ready, "the command palette", 2000).catch(() => false)) break;
    if (turn === 3) throw new Error(`the command palette did not open for ${title}`);
  }
  await wb.send("Input.insertText", { text: title });
  // The list still holds other commands until it is filtered, and is sorted by name: the wanted one need not be first.
  const row = selector => workbench(`(()=>{const rows=Array.from(document.querySelectorAll('.quick-input-list .monaco-list-row')).filter(row=>row.matches(${JSON.stringify(selector)}));return rows.some(row=>row.querySelector('.label-name')?.textContent===${JSON.stringify(title)});})()`);
  await waitFor(() => row("*"), `palette command ${title}`, 20000);
  for (let step = 0; !await row(".focused"); step++) {
    if (step === 20) throw new Error(`the palette did not reach ${title}`);
    await key("ArrowDown", "ArrowDown", 40); await sleep(40);
  }
  await key("Enter", "Enter", 13); await sleep(250);
}
async function screenshot(name) {
  const shot = await wb.send("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(qa, `titles-${name}.png`), Buffer.from(shot.data, "base64"));
}
const activeTab = () => workbench("document.querySelector('.tabs-container .tab.active')?.textContent ?? ''");
/** The live editor whose document contains `text`, once its tab is the active one. */
async function liveShowing(text, tabName) {
  await waitFor(async () => (await activeTab()).includes(tabName), `active tab ${tabName}`, 20000);
  live = await waitFor(async () => {
    const listed = (await targets()).filter(item => item.type !== "service_worker" && /vscode-webview/.test(item.url) && item.webSocketDebuggerUrl);
    for (const [id, client] of liveClients) if (!listed.some(item => item.id === id)) { client.socket.close(); liveClients.delete(id); }
    for (const item of listed) {
      let client = liveClients.get(item.id);
      if (!client) { client = await connect(item.webSocketDebuggerUrl); liveClients.set(item.id, client); }
      try { if (await evaluate(client, `(()=>{${rootCode}return view.state.doc.toString().includes(${JSON.stringify(text)});})()`)) return client; }
      catch { /* a webview that is starting or closing has no editor yet */ }
    }
    return null;
  }, `a live editor holding ${JSON.stringify(text)}`, 20000);
}
const CODES = { Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, " ": 32 };
const SHIFT = 8, CONTROL = 2, ALT = 1;
/** Keys pressed in the live editor itself, by name; `[name, modifiers]` holds modifiers. */
async function press(...names) {
  for (const each of names) {
    const [name, modifiers] = Array.isArray(each) ? each : [each, 0];
    const event = { key: name, code: name === " " ? "Space" : name, windowsVirtualKeyCode: CODES[name], modifiers };
    await live.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
    await live.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    await sleep(40);
  }
}
/** Ctrl+Alt with a letter; with Alt, macOS reports the character Option types. */
async function controlAlt(letter, typed) {
  const event = { key: typed, code: `Key${letter}`, windowsVirtualKeyCode: letter.charCodeAt(0), modifiers: CONTROL | ALT };
  await live.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
  await live.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}
/** Text typed into the live editor, one character at a time. */
async function type(text) { for (const each of text) { await live.send("Input.insertText", { text: each }); await sleep(25); } }
/** A press at `from` that is let go at `to`, with the moves between them. */
async function drag(from, to) {
  await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "none", buttons: 0, ...from });
  await live.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...from });
  for (let step = 1; step <= 6; step++) {
    await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x: from.x + (to.x - from.x) * step / 6, y: from.y + (to.y - from.y) * step / 6 });
    await sleep(20);
  }
  await live.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...to });
}
async function clickAt(point, modifiers = 0) {
  await live.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, modifiers, ...point });
  await live.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, modifiers, ...point });
}

/** The lists around the caret, from top to bottom on screen. */
const lists = () => liveEval(`const tips=Array.from(root.querySelectorAll('.cm-tooltip-autocomplete')).filter(tip=>tip.style.visibility!=='hidden');
  return tips.map(tip=>{const box=tip.getBoundingClientRect(),rows=Array.from(tip.querySelectorAll('li'));
    return {name:tip.querySelector('ul').getAttribute('aria-label'),waiting:tip.classList.contains('cm-tooltip-autocomplete-disabled'),
      labels:rows.map(row=>row.querySelector('.cm-completionLabel')?.textContent??''),details:rows.map(row=>row.querySelector('.cm-completionDetail')?.textContent??''),
      selected:rows.findIndex(row=>row.hasAttribute('aria-selected')),box:{left:box.left,top:box.top,right:box.right,bottom:box.bottom}};})
    .sort((a,b)=>a.box.top-b.box.top);`);
/** Waits for lists that are ready and pass `test`; gets them by name. */
const listsShowing = (test, label) => waitFor(async () => {
  const found = await lists();
  if (!found.length || found.some(list => list.waiting)) return null;
  const named = Object.fromEntries(found.map(list => [list.name, list]));
  return test(named) ? { ...named, order: found.map(list => list.name) } : null;
}, label);
const closed = label => waitFor(async () => (await lists()).length === 0, label ?? "the lists closed");

/** The two places every case runs in: what is typed on, and how to read it back with `‸` at the caret. */
const PLACES = {
  text: {
    before: "Write here:",
    async enter() { await liveEval("const at=view.state.doc.toString().indexOf('Write here:')+11;view.dispatch({selection:{anchor:at},scrollIntoView:true});view.focus();return true;"); },
    read: () => liveEval("const {head}=view.state.selection.main,line=view.state.doc.lineAt(head);return root.activeElement===view.contentDOM?line.text.slice(0,head-line.from)+'‸'+line.text.slice(head-line.from):'the text has no focus';"),
    source: () => liveEval("return view.state.doc.line(9).text;"),
    written: text => `Write here:${text}`,
  },
  cell: {
    before: "Cell:",
    async enter() {
      await clickAt(await liveEval("const box=cellAt(0,1).getBoundingClientRect();return {x:frame.left+box.right-8,y:frame.top+box.top+box.height/2};"));
      await waitFor(() => liveEval("return root.activeElement===cellAt(0,1);"), "the cell has the focus");
      await liveEval("const range=root.createRange();range.selectNodeContents(cellAt(0,1));range.collapse(false);const selection=win.getSelection();selection.removeAllRanges();selection.addRange(range);return true;");
    },
    read: () => liveEval(`const cell=root.activeElement?.closest?.('.mlrt-table-cell');if(!cell)return 'no cell has the focus';const selection=win.getSelection(),range=root.createRange();
      range.selectNodeContents(cell);range.setEnd(selection.focusNode,selection.focusOffset);const at=range.toString().length,text=cell.textContent;return text.slice(0,at)+'‸'+text.slice(at);`),
    source: () => liveEval("return view.state.doc.line(13).text;"),
    written: text => `| one | Cell:${text} |`,
  },
};
const document = () => liveEval("return view.state.doc.toString();");
/** The draft as it is on disk, with the caret where the place starts. */
async function open(place) {
  await press("Escape");
  if (await document() !== draft) {
    await palette("File: Revert File");
    await waitFor(async () => await document() === draft, "the draft as it was");
  }
  await place.enter();
  await sleep(60);
}

const caseFilter = process.argv.find(argument => argument.startsWith("--case="))?.slice(7).split(",");
async function check(name, action) {
  if (caseFilter && !caseFilter.some(part => name.includes(part))) return;
  try { const detail = await action(); checks.push({ name, pass: true, detail }); console.log(`PASS ${name}`, JSON.stringify(detail ?? {})); }
  catch (error) {
    const state = await liveEval("return {said:root.querySelector('.mlrt-clipboard-status')?.textContent,focus:root.activeElement?.className,hasFocus:root.hasFocus()};").catch(String);
    checks.push({ name, pass: false, error: String(error), state }); console.error(`FAIL ${name}: ${error}`, JSON.stringify(state));
    await screenshot(`failure-${checks.length}`).catch(() => {});
  }
}
/** Runs a case in the text and in a cell. */
async function both(name, action) {
  for (const [where, place] of Object.entries(PLACES)) await check(`${name} (${where})`, async () => { await open(place); return action(place, where); });
}

try {
  const page = await waitFor(async () => (await targets()).find(item => item.type === "page" && /workbench/.test(item.url)), "the workbench", 40000);
  wb = await connect(page.webSocketDebuggerUrl); await wb.send("Page.enable"); await sleep(1500);
  await key("Escape", "Escape", 27);
  await waitFor(() => workbench("!!document.querySelector('.monaco-editor .view-lines .view-line')"), "the stock editor", 30000);
  await palette("Markdown Live Editor: Toggle Markdown Live Editor");
  await liveShowing("Write here:", "Draft.md");
  await waitFor(() => liveEval("return !!cellAt(0,1);"), "the table", 20000);
  await sleep(800);
  const before = await snapshot();

  await both("[[ brings its ]] and lists the notes at the caret", async (place, where) => {
    await type(" [[");
    assert.equal(await place.read(), `${place.before} [[‸]]`);
    const { Notes } = await listsShowing(found => found.Notes?.labels.length > 4, "the notes");
    assert.equal(Notes.selected, 0, "the first note is chosen");
    for (const name of ["Alpha", "Plan", "Beta", "Tagged"]) assert(Notes.labels.includes(name), `${name} is offered: ${Notes.labels}`);
    const caret = await liveEval("const selection=win.getSelection(),range=root.createRange();range.setStart(selection.focusNode,selection.focusOffset-1);range.setEnd(selection.focusNode,selection.focusOffset);const box=range.getBoundingClientRect();return {left:box.right,top:box.top,bottom:box.bottom};");
    assert(Math.abs(Notes.box.left - caret.left) <= 1.5, `the list starts at the caret: ${Notes.box.left} vs ${caret.left}`);
    assert(Notes.box.top >= caret.bottom - 1 && Notes.box.top - caret.bottom < 8, `just below the caret: ${Notes.box.top} vs ${caret.bottom}`);
    await screenshot(`notes-${where}`);
    return { offered: Notes.labels.length, gap: Math.round((Notes.box.top - caret.bottom) * 10) / 10 };
  });

  await both("typing narrows the list, and Enter writes the note with the caret after ]]", async place => {
    await type(" [[pl");
    await listsShowing(found => found.Notes?.labels[0] === "Plan", "Plan first");
    await press("ArrowDown", "Enter");
    await closed();
    assert.equal(await place.read(), `${place.before} [[Plan]]‸`);
    assert.equal(await place.source(), place.written(" [[Plan]]"));
  });

  await both("an alias writes the note and its alias", async (place, where) => {
    await type(" [[road");
    await listsShowing(found => found.Notes?.labels[0] === "Roadmap", "the alias");
    await press("Tab");
    // A pipe ends a cell, so a table writes it as `\|`.
    const link = where === "cell" ? " [[Tagged\\|Roadmap]]" : " [[Tagged|Roadmap]]";
    assert.equal(await place.read(), `${place.before}${link}‸`);
    assert.equal(await place.source(), place.written(link));
    assert.equal(await liveEval("return cellAt(0,2);"), null, "the table has no new column");
  });

  await both("] steps over the brackets, and Backspace in an empty link takes them back", async place => {
    await type(" [[");
    await press("Backspace");
    assert.equal(await place.read(), `${place.before} [‸`);
    await type("[Alpha");
    await listsShowing(found => found.Notes?.labels[0] === "Alpha", "Alpha");
    await press("Escape");
    await closed();
    await type("]]");
    assert.equal(await place.read(), `${place.before} [[Alpha]]‸`);
  });

  await both("a click chooses a note, and one Undo takes it back", async place => {
    await type(" [[pla");
    await listsShowing(found => found.Notes?.labels[0] === "Plan", "Plan");
    await clickAt(await liveEval("const box=root.querySelector('.cm-tooltip-autocomplete li').getBoundingClientRect();return {x:frame.left+box.left+box.width/3,y:frame.top+box.top+box.height/2};"));
    await waitFor(async () => await place.read() === `${place.before} [[Plan]]‸`, "Plan written by a click");
    await key("z", "KeyZ", 90, process.platform === "darwin" ? 4 : 2);
    await waitFor(async () => await place.source() === place.written(" [[pla]]"), "the typed text is back");
  });

  await both("the list closes when the caret leaves the link", async place => {
    await type(" [[a");
    await listsShowing(found => found.Notes, "the notes");
    await press("ArrowLeft");
    await closed();
    await press([" ", CONTROL]);
    await listsShowing(found => found.Notes?.labels.length > 4, "Ctrl+Space opens it again");
    await press("Escape");
    assert.equal(await place.read(), `${place.before} [[‸a]]`);
  });

  await check("with no list open the keys move between cells, and with one they stay", async () => {
    await open(PLACES.cell);
    await type(" [[al");
    await listsShowing(found => found.Notes?.labels[0] === "Alpha", "Alpha");
    await press("Enter");
    assert.equal(await PLACES.cell.read(), "Cell: [[Alpha]]‸", "Enter finished the link");
    await press("Enter");
    assert.equal(await PLACES.cell.read(), "plain‸", "the next Enter goes a row down");
    await type(" [[");
    await listsShowing(found => found.Notes, "the notes in the last row");
    await press("Escape", "ArrowUp");
    assert.equal((await PLACES.cell.read()).replace("‸", ""), "Cell: [[Alpha]]", "with the list closed Up goes a row up");
  });

  await check("a cell in the header and a cell with a line break", async () => {
    await open(PLACES.cell);
    await press(["Enter", SHIFT]);
    await type("[[pl");
    await listsShowing(found => found.Notes?.labels[0] === "Plan", "Plan on the second line");
    await press("Enter");
    assert.equal(await PLACES.cell.source(), "| one | Cell:<br>[[Plan]] |");
    await clickAt(await liveEval("const box=cellAt(-1,0).getBoundingClientRect();return {x:frame.left+box.right-8,y:frame.top+box.top+box.height/2};"));
    await type(" [[al");
    await listsShowing(found => found.Notes?.labels[0] === "Alpha", "Alpha in the header");
    await press("Enter");
    assert.match(await liveEval("return view.state.doc.line(11).text;"), /\[\[Alpha\]\]/u);
  });

  await check("a cell changed from outside closes the list and keeps the new text", async () => {
    await open(PLACES.cell);
    await type(" [[al");
    await listsShowing(found => found.Notes, "the notes");
    await key("z", "KeyZ", 90, process.platform === "darwin" ? 4 : 2);
    await closed();
    const source = await PLACES.cell.source();
    await press("Escape");
    assert.equal(await PLACES.cell.source(), source, "nothing is written over it");
    return { source };
  });

  await check("no list in code, in the text or in a cell", async () => {
    for (const place of Object.values(PLACES)) {
      await open(place);
      await type(" ``");
      await press("ArrowLeft");
      await type("[[al");
      await sleep(200);
      assert.deepEqual(await lists(), []);
      assert.equal(await place.read(), `${place.before} \`[[al‸\``);
    }
  });

  await both("titles stand above the caret and notes below it, and Up and Down go between them", async (place, where) => {
    await type(" [[");
    const found = await listsShowing(lists => lists["Note titles"] && lists.Notes?.labels.length > 4, "both lists");
    const titles = found["Note titles"], notes = found.Notes;
    assert.deepEqual(found.order, ["Note titles", "Notes"]);
    assert.deepEqual(titles.labels, ["Meeting", "Date", "Timestamp"], "the first template is nearest the caret");
    assert.equal(titles.details[1], day());
    assert.equal(titles.details[0], `${day()} Part one open`, "the heading above and a property of the note");
    const caret = await liveEval("const selection=win.getSelection(),range=root.createRange();range.setStart(selection.focusNode,selection.focusOffset-1);range.setEnd(selection.focusNode,selection.focusOffset);const box=range.getBoundingClientRect();return {top:box.top,bottom:box.bottom};");
    assert(titles.box.bottom <= caret.top + 1 && caret.top - titles.box.bottom < 8, `titles just above: ${titles.box.bottom} vs ${caret.top}`);
    assert(notes.box.top >= caret.bottom - 1, "notes below");
    assert.deepEqual([titles.selected, notes.selected], [-1, 0], "a note is chosen first");
    await screenshot(`both-${where}`);
    const chosen = async () => { const now = await listsShowing(() => true, "the lists"); return [now["Note titles"].selected, now.Notes.selected]; };
    await press("ArrowUp");
    assert.deepEqual(await chosen(), [2, -1], "Up enters the titles at the nearest row");
    await screenshot(`titles-${where}`);
    await press("ArrowUp");
    assert.deepEqual(await chosen(), [1, -1]);
    await press("ArrowDown", "ArrowDown", "ArrowDown");
    assert.deepEqual(await chosen(), [-1, 1], "Down goes on into the notes");
    assert.equal(await place.read(), `${place.before} [[‸]]`, "nothing is written yet");
  });

  await both("a title stays in the link for more to be typed, and Enter finishes it", async (place, where) => {
    await type(" [[");
    await listsShowing(lists => lists["Note titles"], "the titles");
    await press("ArrowUp", "ArrowUp", "Enter");
    assert.equal(await place.read(), `${place.before} [[${day()}‸]]`);
    const { Notes } = await listsShowing(lists => lists.Notes?.labels[0] === day(), "the new note");
    assert.deepEqual([Notes.details[0], Notes.selected], ["New note", 0]);
    await type(" Standup");
    await listsShowing(lists => lists.Notes?.labels[0] === `${day()} Standup`, "the new note with what was typed");
    await screenshot(`new-${where}`);
    await press("Enter");
    await closed();
    assert.equal(await place.read(), `${place.before} [[${day()} Standup]]‸`);
    assert.equal(await place.source(), place.written(` [[${day()} Standup]]`));
  });

  await both("a click on a title writes it", async place => {
    await type(" [[");
    await listsShowing(lists => lists["Note titles"], "the titles");
    await clickAt(await liveEval("const box=root.querySelector('ul[aria-label=\"Note titles\"] li:nth-child(2)').getBoundingClientRect();return {x:frame.left+box.left+40,y:frame.top+box.top+box.height/2};"));
    await waitFor(async () => await place.read() === `${place.before} [[${day()}‸]]`, "the title written by a click");
  });

  await both("a name no note has is finished by Enter", async place => {
    await type(" [[Zebra crossing");
    const { Notes } = await listsShowing(lists => lists.Notes?.labels[0] === "Zebra crossing", "the new note");
    assert.deepEqual([Notes.details[0], Notes.labels.length], ["New note", 1]);
    await press("Enter");
    assert.equal(await place.read(), `${place.before} [[Zebra crossing]]‸`);
  });

  await both("a template's shortcut writes its title, in a new link or in the one being typed", async place => {
    await type(" ");
    await controlAlt("D", "∂");
    await type("Retro");
    await waitFor(async () => await place.read() === `${place.before} [[${day()}Retro‸]]`, "a new link with the title before what was typed next");
    await press("Escape", "ArrowRight", "ArrowRight");
    await type(" [[On ");
    await controlAlt("D", "∂");
    await waitFor(async () => (await place.read()).endsWith(`[[On ${day()}‸]]`), "the title in the open link");
    await listsShowing(lists => lists.Notes?.labels[0] === `On ${day()}`, "the new note");
    await press("Enter");
    assert.equal(await place.source(), place.written(` [[${day()}Retro]] [[On ${day()}]]`));
  });

  await check("a table's own shortcut comes before a template's with the same keys", async () => {
    await open(PLACES.text);
    await type(" ");
    await press(["Enter", CONTROL]);
    await waitFor(async () => /\[\[\d{12}‸\]\]$/u.test(await PLACES.text.read()), "the time stamp in the text");
    await open(PLACES.cell);
    await press(["Enter", CONTROL]);
    await waitFor(async () => (await liveEval("return view.state.doc.lines;")) === draft.split("\n").length + 1, "a new row");
    assert(!(await document()).includes("[["), "and no title");
  });

  await both("Insert Note Title opens the titles at the caret", async place => {
    await type(" ");
    await palette("Markdown Live Editor: Insert Note Title...");
    const found = await listsShowing(lists => lists["Note titles"], "the titles");
    assert.deepEqual([found["Note titles"].selected, found.Notes.selected], [2, -1]);
    assert.equal(await place.read(), `${place.before} [[‸]]`);
    await press("Enter");
    await waitFor(async () => /\[\[\d{12}‸\]\]$/u.test(await place.read()), "the time stamp");
  });

  const inDays = days => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days); };
  await both("@ lists dates, and Enter writes one over the trigger", async (place, where) => {
    await type(" @");
    const { Dates } = await listsShowing(lists => lists.Dates?.labels.length === 7, "the usual dates");
    assert.deepEqual(Dates.labels, ["Now", "Today", "Yesterday", "Tomorrow", "In 1 hour", "1 hour ago", "Pick a date…"]);
    assert.equal(Dates.details[3], day(inDays(1)));
    await screenshot(`dates-${where}`);
    await type("tom");
    await listsShowing(lists => lists.Dates?.labels.join() === "Tomorrow", "tomorrow alone");
    await press("Enter");
    await closed();
    assert.equal(await place.read(), `${place.before} ${day(inDays(1))}‸`, "plain text, as the settings are from the start");
    await key("z", "KeyZ", 90, process.platform === "darwin" ? 4 : 2);
    await waitFor(async () => await place.source() === place.written(" @tom"), "one Undo takes the date back");
  });

  /** How the rows of a list are drawn: where its columns start and end, and the colors of what is written and of the rest. */
  const columns = name => liveEval(`const list=root.querySelector('ul[aria-label="${name}"]'),tip=list.parentElement,rows=Array.from(list.children);
    const probe=root.createElement('div');probe.style.color='var(--vscode-textLink-foreground)';root.body.append(probe);const blue=win.getComputedStyle(probe).color;
    probe.style.cssText='position:absolute;width:1ch;font:'+win.getComputedStyle(rows[0]).font;const ch=probe.getBoundingClientRect().width;probe.remove();
    const text=element=>{if(!element)return null;const range=root.createRange();range.selectNodeContents(element);const box=element.getBoundingClientRect(),inner=range.getBoundingClientRect(),value=element.classList.contains('mlrt-suggest-value');
      return {left:inner.left,right:Math.min(inner.right,box.right),cut:element.scrollWidth>element.clientWidth+1,value,blue:win.getComputedStyle(element).color===blue};};
    return {ch,width:tip.getBoundingClientRect().width,scrolls:list.scrollHeight>list.clientHeight+1,sideways:list.scrollWidth>list.clientWidth,
      rows:rows.map(row=>({matched:Array.from(row.querySelectorAll('.cm-completionMatchedText')).every(each=>win.getComputedStyle(each).color===win.getComputedStyle(each.parentElement).color),right:row.getBoundingClientRect().right,chosen:row.hasAttribute('aria-selected'),label:text(row.querySelector('.cm-completionLabel')),detail:text(row.querySelector('.cm-completionDetail'))}))};`);
  /** The contrast of what is written with its row, on the chosen row and on the others: each color painted over the ones below it. */
  const contrasts = name => liveEval(`const list=root.querySelector('ul[aria-label="${name}"]'),canvas=root.createElement('canvas');canvas.width=canvas.height=1;
    const paint=canvas.getContext('2d',{willReadFrequently:true}),over=(...colors)=>{for(const color of colors){paint.fillStyle=color;paint.fillRect(0,0,1,1);}
      const [r,g,b]=Array.from(paint.getImageData(0,0,1,1).data).slice(0,3).map(part=>{part/=255;return part<=0.04045?part/12.92:((part+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
    const ratio=row=>{const under=[win.getComputedStyle(list.parentElement).backgroundColor,win.getComputedStyle(row).backgroundColor],text=over(...under,win.getComputedStyle(row.querySelector('.mlrt-suggest-value')).color),back=over(...under);
      return Math.round((Math.max(text,back)+0.05)/(Math.min(text,back)+0.05)*10)/10;};
    const chosen=list.querySelector('li[aria-selected]');return {chosen:ratio(chosen),row:win.getComputedStyle(chosen).backgroundColor,text:win.getComputedStyle(chosen.querySelector('.mlrt-suggest-value')).color,other:ratio(list.querySelector('li:not([aria-selected])'))};`);
  /** Labels in one column, details in another, a gap between them, and only what is written in blue. */
  function inColumns({ ch, width, sideways, rows }, writes) {
    assert.ok(rows.every(row => row.matched), "matched letters have no color of their own");
    const details = rows.map(row => row.detail).filter(Boolean), round = value => Math.round(value * 10) / 10;
    assert.equal(new Set(rows.map(row => round(row.label.left))).size, 1, "the labels start in one column");
    assert.ok(new Set(details.map(each => round(each.left))).size <= 1, `the details start in one column: ${JSON.stringify(details)}`);
    const gap = details.length ? details[0].left - Math.max(...rows.map(row => row.label.right)) : null;
    assert.ok(gap === null || gap >= 3 * ch - 0.5, `the gap is three characters wide: ${gap} of ${ch}`);
    assert.equal(sideways, false, "nothing is wider than the list");
    assert.ok(width <= (writes === "label" ? 40 : 46) * ch + 5, `not too wide: ${width}`);
    for (const { label, detail, chosen } of rows) {
      assert.equal(label.value, writes === "label", "the label is what is written");
      if (detail) assert.equal(detail.value, writes === "detail", "the detail is what is written");
      if (!chosen) assert.deepEqual([label.blue, detail?.blue ?? null], [writes === "label", detail && writes === "detail"], "blue is what is written");
    }
    return { width: round(width), gap: gap && round(gap), ch: round(ch) };
  }
  await both("the lists are as wide as their rows, in two columns, with what is written in blue", async (place, where) => {
    await type(" @");
    await listsShowing(lists => lists.Dates, "the dates");
    const dates = await columns("Dates"), result = { dates: inColumns(dates, "detail") };
    assert.ok(dates.rows.every(row => !row.label.cut && !row.detail?.cut), "nothing is cut off");
    result.contrast = await contrasts("Dates");
    assert.ok(result.contrast.chosen >= 4.5 && result.contrast.other >= 4.5, JSON.stringify(result.contrast));
    await type("next friday at 5pm");
    await listsShowing(lists => lists.Dates?.labels[0] === "next friday at 5pm", "a long phrase");
    const phrase = await columns("Dates");
    result.phrase = inColumns(phrase, "detail");
    assert.ok(!phrase.rows[0].label.cut && !phrase.rows[0].detail.cut, "neither the phrase nor its date is cut off");
    await open(place);
    await type(" [[");
    await listsShowing(lists => lists["Note titles"] && lists.Notes?.labels.length > 12, "both lists");
    const titles = await columns("Note titles"), notes = await columns("Notes");
    Object.assign(result, { titles: inColumns(titles, "detail"), notes: inColumns(notes, "label") });
    assert.ok(titles.rows.every(row => !row.detail.cut), "the titles are not cut off");
    assert.equal(notes.scrolls, true, "more notes than rows");
    await screenshot(`columns-${where}`);
    await type("entry");
    await listsShowing(lists => lists.Notes?.labels.every(label => label.startsWith("Entry")), "the entries");
    const entries = await columns("Notes");
    result.entries = inColumns(entries, "label");
    assert.deepEqual(entries.rows.map(row => row.label.cut).filter(Boolean).length, 1, "only the name that is too long is cut off");
    assert.ok(entries.rows.every(row => !row.detail.cut), "and its folder stays");
    await screenshot(`columns-long-${where}`);
    return result;
  });

  await both("names, addresses and times", async place => {
    await type(" @bob");
    await sleep(150);
    assert.deepEqual(await lists(), [], "a name is left alone");
    await type(" me@to");
    await sleep(150);
    assert.deepEqual(await lists(), [], "and so is an address");
    await type(" @time:n");
    const { Dates } = await listsShowing(lists => lists.Dates?.labels[0] === "time:now", "the time");
    await press("Tab");
    assert.equal(await place.read(), `${place.before} @bob me@to ${Dates.details[0]}‸`);
    assert.match(Dates.details[0], /^\d\d:\d\d$/u);
  });

  const picker = () => liveEval("const dom=root.querySelector('.mlrt-date-picker');if(!dom)return null;const box=dom.getBoundingClientRect(),day=root.activeElement?.dataset?.day;return {text:dom.querySelector('.mlrt-date-box').value,preview:dom.querySelector('.mlrt-date-preview').textContent,link:dom.querySelector('input[type=checkbox]').checked,title:dom.querySelector('.mlrt-date-title').textContent,picked:dom.querySelector('[aria-selected=true]')?.dataset.day,focus:day??root.activeElement?.className,box:{left:box.left,top:box.top,bottom:box.bottom}};");
  const pickerShowing = (test, label) => waitFor(async () => { const now = await picker(); return now && test(now) ? now : null; }, label);
  /** Sets the picker's switch for links by a click. It stays as it was left for the next date. */
  async function linked(on) {
    if ((await picker()).link !== on) await clickAt(await liveEval("const box=root.querySelector('.mlrt-date-picker input[type=checkbox]').getBoundingClientRect();return {x:frame.left+box.left+box.width/2,y:frame.top+box.top+box.height/2};"));
    await pickerShowing(now => now.link === on, `the switch is ${on ? "on" : "off"}`);
  }
  await both("the picker reads words, moves by keys and writes where the caret was", async (place, where) => {
    await type(" @");
    await listsShowing(lists => lists.Dates, "the dates");
    await press("ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "Enter");
    const first = await pickerShowing(now => now.focus === "mlrt-date-box", "the picker with its box in focus");
    if (where === "text") assert.equal(first.link, false, "no link from the start");
    await linked(false);
    assert.deepEqual([(await picker()).preview, first.picked], [day(), day()], "empty is today");
    await linked(true);
    assert.equal((await picker()).preview, `[[${day()}]]`);
    await linked(false);
    await liveEval("root.querySelector('.mlrt-date-box').focus();return true;");
    await type("2027-02-26");
    const typed = await pickerShowing(now => now.picked === "2027-02-26", "the typed day");
    assert.deepEqual([typed.preview, typed.title], ["2027-02-26", "February 2027"]);
    await screenshot(`picker-${where}`);
    await press("ArrowDown");
    await pickerShowing(now => now.focus === "2027-02-26", "the grid");
    await press("ArrowDown", "ArrowRight");
    await pickerShowing(now => now.focus === "2027-03-06" && now.title === "March 2027", "a week and a day on");
    await press("Enter");
    await waitFor(async () => await picker() === null, "the picker closed");
    assert.equal(await place.read(), `${place.before} 2027-03-06‸`);
    assert.equal(await place.source(), place.written(" 2027-03-06"));
  });

  await both("the picker writes a label and another format, and Escape writes nothing", async (place, where) => {
    await type(" @pick");
    await listsShowing(lists => lists.Dates?.labels[0] === "Pick a date…", "the picker's row");
    await press("Enter");
    await pickerShowing(now => now.focus === "mlrt-date-box", "the picker");
    await press("Escape");
    await waitFor(async () => await picker() === null, "the picker closed");
    assert.equal(await place.read(), `${place.before} @pick‸`, "the text and the caret are as they were");
    await press([" ", CONTROL]);
    await listsShowing(lists => lists.Dates, "the list again");
    await press("Enter");
    await pickerShowing(now => now.focus === "mlrt-date-box", "the picker again");
    await type("2027-02-26|the deadline");
    await linked(true);
    await clickAt(await liveEval("const box=root.querySelector('.mlrt-date-insert').getBoundingClientRect();return {x:frame.left+box.left+box.width/2,y:frame.top+box.top+box.height/2};"));
    await waitFor(async () => await picker() === null, "the picker closed by its button");
    assert.equal(await place.read(), `${place.before} [[2027-02-26${where === "cell" ? "\\|" : "|"}the deadline]]‸`);
  });

  await both("commands write dates at the caret and over selected words", async place => {
    await type(" tomorrow");
    await palette("Markdown Live Editor: Parse Date in Selection as Wikilink");
    await waitFor(async () => await place.read() === `${place.before} [[${day(inDays(1))}]]‸`, "the word at the caret as a link");
    await type(" ");
    await palette("Markdown Live Editor: Insert Current Date");
    await waitFor(async () => (await place.read()).endsWith(` ${day()}‸`), "today");
    await type(" ");
    await palette("Markdown Live Editor: Insert Date from Picker...");
    await pickerShowing(now => now.focus === "mlrt-date-box", "the picker");
    await linked(true);
    await liveEval("root.querySelector('.mlrt-date-box').focus();return true;");
    await press("Enter");
    await waitFor(async () => (await place.read()).endsWith(`${day()} [[${day()}]]‸`), "the picked day");
  });

  await palette("File: Revert File");
  await check("the folder holds the files it started with, unchanged", async () => { assert.deepEqual(await snapshot(), before); });

  // Links at rest. These cases create notes and open them, and then come back to the draft.
  const center = body => liveEval(`const element=${body};if(!element)return null;const box=element.getBoundingClientRect();return {x:frame.left+box.left+box.width/2,y:frame.top+box.top+box.height/2};`);
  const LINKS = { text: "root.querySelectorAll('.cm-line')[8]?.querySelector('.mlrt-markdown-role-link')", cell: "cellAt(0,1).querySelector('.mlrt-table-link')" };
  const isDim = where => liveEval(`const link=${LINKS[where]};return !!link&&!!(link.closest('.mlrt-markdown-link-unresolved')??link.querySelector('.mlrt-markdown-link-unresolved'));`);
  const leave = async () => { await clickAt(await liveEval("const line=Array.from(root.querySelectorAll('.cm-line')).find(line=>line.textContent.startsWith('After')),box=line.getBoundingClientRect();return {x:frame.left+box.left+4,y:frame.top+box.top+box.height/2};")); await sleep(120); };
  const noFocusedCell = () => liveEval("return !root.activeElement?.closest?.('.mlrt-table-cell');");
  const onDisk = name => readFile(path.join(vault, name), "utf8").catch(() => null);
  const back = async tab => {
    await palette("View: Close Editor");
    await waitFor(async () => !(await activeTab()).includes(tab), `${tab} closed`);
    await liveShowing("Write here:", "Draft.md");
  };
  await both("a link to a missing note is dimmed, and a click creates and opens it", async (place, where) => {
    const name = `Fresh ${where}`;
    await type(` [[${name}`);
    await listsShowing(lists => Object.values(lists).some(list => list.labels?.includes(name)), "the row for a new note");
    await press("Enter");
    await leave();
    await waitFor(() => isDim(where), "the link is dimmed");
    await screenshot(`missing-${where}`);
    assert.equal(await onDisk(`${name}.md`), null, "typing a link creates nothing");
    await clickAt(await center(LINKS[where]));
    await waitFor(async () => (await activeTab()).includes(`${name}.md`), "the new note is open");
    assert.equal(await onDisk(`${name}.md`), "");
    await back(name);
    await waitFor(async () => !await isDim(where), "the link is no longer dimmed");
  });

  await both("Open Markdown Link at Caret follows the link the caret is in", async (place, where) => {
    await type(" [[Alpha");
    await listsShowing(lists => lists.Notes ?? Object.values(lists).some(list => list.labels?.[0] === "Alpha"), "the note");
    await press("Enter", "ArrowLeft", "ArrowLeft", "ArrowLeft");
    assert.match(await place.read(), /\[\[Alph‸a\]\]$/u);
    await palette("Markdown Live Editor: Open Markdown Link at Caret");
    await waitFor(async () => (await activeTab()).includes("Alpha.md"), `Alpha is open (${where})`);
    await back("Alpha.md");
  });

  await check("a link in a cell: hover, a click beside it, Cmd or Ctrl, a drag, and the click", async () => {
    await open(PLACES.cell);
    await type(" [[Alpha");
    await listsShowing(lists => Object.values(lists).some(list => list.labels?.[0] === "Alpha"), "the note");
    await press("Enter");
    await leave();
    const link = await waitFor(() => center(LINKS.cell), "the link at rest"), beside = await liveEval("const box=cellAt(0,1).getBoundingClientRect();return {x:frame.left+box.left+14,y:frame.top+box.top+box.height/2};");
    const selected = () => liveEval("return root.querySelectorAll('.mlrt-table-cell-selected').length;");
    const hovered = () => liveEval("const link=cellAt(0,1).querySelector('.mlrt-table-link'),style=link&&win.getComputedStyle(link);return !!link&&style.textDecorationLine.includes('underline')&&style.cursor==='pointer';");
    await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "none", buttons: 0, ...link });
    await waitFor(hovered, "the link is underlined under the pointer");
    await screenshot("hover-cell");
    await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "none", buttons: 0, ...beside });
    await waitFor(async () => !await hovered(), "and not beside it");
    await clickAt(beside);
    await waitFor(() => liveEval("return root.activeElement===cellAt(0,1)&&cellAt(0,1).textContent==='Cell: [[Alpha]]';"), "a click beside the link edits the cell");
    await leave();
    await clickAt(link, process.platform === "darwin" ? 4 : CONTROL);
    await waitFor(async () => await selected() === 1, "with Cmd or Ctrl the cell is selected");
    await clickAt(link); // The first click takes the selection away, as in the text.
    await waitFor(async () => await selected() === 0, "nothing is selected any more");
    await leave();
    await drag(link, await center("cellAt(1,0)"));
    await waitFor(async () => await selected() === 4, "a drag from the link selects cells");
    assert.ok((await activeTab()).includes("Draft.md"), "and none of this opened the note");
    await leave();
    await waitFor(async () => await selected() === 0, "the cells are let go");
    await clickAt(link);
    await waitFor(async () => (await activeTab()).includes("Alpha.md"), "the click opens the note");
    await back("Alpha.md");
    assert.equal(await noFocusedCell(), true, "the cell was not edited");
  });

  await check("a click on a cell link into the same note leaves the cell alone, and a drag from one selects text", async () => {
    await open(PLACES.cell);
    await type(" [[#Part one]] end");
    await leave();
    const link = await waitFor(() => center(LINKS.cell), "the link at rest");
    await clickAt(link);
    await waitFor(() => liveEval("return view.state.doc.lineAt(view.state.selection.main.head).text==='## Part one';"), "the caret is at the heading");
    await sleep(250);
    assert.equal(await liveEval("return root.activeElement===view.contentDOM;"), true, "the text has the focus, and the cell never took it back");
    await leave();
    const end = await liveEval("const cell=cellAt(0,1),range=root.createRange();range.selectNodeContents(cell);const box=range.getBoundingClientRect();return {x:frame.left+box.right-1,y:frame.top+box.top+box.height/2};");
    await drag(await center(LINKS.cell), end);
    const selected = await waitFor(() => liveEval("const text=win.getSelection().toString();return root.activeElement===cellAt(0,1)&&cellAt(0,1).textContent==='Cell: [[#Part one]] end'&&text;"), "text of the cell is selected");
    assert.match(selected, /^\S.*\]\] en?d?$/u);
    assert.equal(await liveEval("return root.querySelectorAll('.mlrt-table-cell-selected').length;"), 0, "and no cell");
    await type("x");
    assert.match(await PLACES.cell.source(), /^\| one \| Cell: \[\[#P[a-z ]*xd? \|$/u, "typing replaces it");
    return { selected };
  });

  await both("a date from the picker is not written when its place is another one by then", async (place, where) => {
    const changed = draft.replace("| one | Cell: |", "| new | Cell: |\n| one | Cell: |");
    await palette("Markdown Live Editor: Insert Date from Picker...");
    await pickerShowing(now => now.focus === "mlrt-date-box", "the picker");
    await linked(false);
    await liveEval("root.querySelector('.mlrt-date-box').focus();return true;");
    try {
      await writeFile(path.join(vault, "Draft.md"), changed);
      await waitFor(async () => await document() === changed, "the row that came from outside");
      await press("Enter");
      await waitFor(() => liveEval("return !root.querySelector('.mlrt-date-picker');"), "the picker closed");
      await sleep(150);
      // The text's caret moves with the text; a table's cell can no longer be told from another.
      assert.equal(await document(), where === "cell" ? changed : changed.replace("Write here:", `Write here:${day()}`));
      if (where === "cell") await waitFor(() => liveEval("return /was not written/u.test(root.querySelector('.mlrt-clipboard-status')?.textContent);"), "it says so");
    } finally {
      if (await document() !== changed) await palette("File: Revert File");
      await writeFile(path.join(vault, "Draft.md"), draft);
      await waitFor(async () => await document() === draft, "the draft as it was");
    }
  });

  await check("the date picker keeps the keyboard when a change from outside brings back an earlier text", async () => {
    await open(PLACES.text);
    await type(" typed");
    const other = draft.replace("After the table.", "After the table, changed.");
    try {
      await writeFile(path.join(vault, "Draft.md"), other);
      await palette("File: Revert File");
      await waitFor(async () => await document() === other, "the other text, with an Undo for the first one still known");
      // Far from where was typed: the date belongs where the picker was opened.
      await liveEval("view.dispatch({selection:{anchor:view.state.doc.toString().indexOf('## Part one')+11}});view.focus();return true;");
      await palette("Markdown Live Editor: Insert Date from Picker...");
      await pickerShowing(now => now.focus === "mlrt-date-box", "the picker");
      await linked(false);
      await liveEval("root.querySelector('.mlrt-date-box').focus();return true;");
      await writeFile(path.join(vault, "Draft.md"), draft);
      await waitFor(async () => await document() === draft, "the first text again");
      await sleep(100);
      assert.equal((await picker()).focus, "mlrt-date-box");
      await press("Enter");
      await waitFor(async () => await picker() === null, "the picker closed by its key");
      assert.equal(await document(), draft.replace("## Part one", `## Part one${day()}`));
    } finally {
      await writeFile(path.join(vault, "Draft.md"), draft);
      if (await document() !== draft) await palette("File: Revert File");
    }
  });

  /** Until the editor has the settings: they come after the file was written. */
  async function datesAre(expected, place) {
    await waitFor(async () => {
      await type(" @today");
      await listsShowing(lists => lists.Dates?.labels[0] === "Today", "today");
      await press("Enter");
      const read = (await place.read()).endsWith(` ${expected}‸`);
      await open(place);
      return read;
    }, `today is written as ${expected}`);
  }
  const links = where => where === "text" ? "root.querySelectorAll('.cm-line')[8].querySelectorAll('.mlrt-markdown-role-link')" : "cellAt(0,1).querySelectorAll('.mlrt-table-link')";
  await both("with links on, now and today are two notes", async (place, where) => {
    const bar = where === "cell" ? "\\|" : "|";
    await useSettings({ "markdownLiveRenderTables.dates.link": true });
    await datesAre(`[[${day()}]]`, place);
    await type(" @now");
    await listsShowing(lists => lists.Dates?.labels[0] === "Now", "now");
    await press("Enter");
    const written = /\[\[(\d{4}-\d\d-\d\d \d\d-\d\d)(\\?\|)(.*?)\]\]‸$/u.exec(await place.read());
    assert.ok(written, await place.read());
    const [, own, separator, shown] = written;
    assert.deepEqual([separator, shown], [bar, own.replace(/-(\d\d)$/u, ":$1")], "the name of the note, and the time as it is read");
    await type(" @today");
    await listsShowing(lists => lists.Dates?.labels[0] === "Today", "today");
    await press("Enter");
    await leave();
    await clickAt(await center(`${links(where)}[0]`));
    await waitFor(async () => (await activeTab()).includes(`${own}.md`), "the note of the time is open");
    assert.equal(await onDisk(`${own}.md`), "");
    if (where === "text") assert.equal(await onDisk(`${day()}.md`), null, "and the day's was not created");
    await back(own);
    await clickAt(await center(`${links(where)}[1]`));
    await waitFor(async () => (await activeTab()).includes(`${day()}.md`), "the note of the day is open");
    await back(`${day()}.md`);
    return { own, shown };
  });
  await both("Shift+Enter keeps the words, and a phrase of several words is one date", async (place, where) => {
    await useSettings({ "markdownLiveRenderTables.dates.link": true });
    await datesAre(`[[${day()}]]`, place);
    await type(" @in 5 days");
    await listsShowing(lists => lists.Dates?.labels[0].toLowerCase() === "in 5 days", "the phrase");
    await press(["Enter", SHIFT]);
    const bar = where === "cell" ? "\\|" : "|";
    assert.equal(await place.read(), `${place.before} [[${day(inDays(5))}${bar}in 5 days]]‸`);
    assert.equal(await liveEval("return cellAt(0,2);"), null, "the table has no new column");
  });

  await check("a long date format is shown in full", async () => {
    await useSettings({ "markdownLiveRenderTables.dates.format": "MMMM D, YYYY" });
    const now = new Date(), name = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][now.getMonth()];
    await datesAre(`${name} ${now.getDate()}, ${now.getFullYear()}`, PLACES.text);
    await type(" @");
    await listsShowing(lists => lists.Dates, "the dates");
    const found = await columns("Dates");
    assert.ok(found.rows.every(row => !row.label.cut && !row.detail?.cut), JSON.stringify(found));
    await screenshot("long-format");
    return inColumns(found, "detail");
  });
  await both("a setting has a time link to the note of its day", async (place, where) => {
    await useSettings({ "markdownLiveRenderTables.dates.link": true, "markdownLiveRenderTables.dates.timeNote": "day", "markdownLiveRenderTables.dates.linkFolder": "journal" });
    await datesAre(`[[journal/${day()}]]`, place);
    await type(" @now");
    await listsShowing(lists => lists.Dates?.labels[0] === "Now", "now");
    await press("Enter");
    assert.match(await place.read(), new RegExp(`\\[\\[journal/${day()}${where === "cell" ? "\\\\" : ""}\\|${day()} \\d\\d:\\d\\d\\]\\]‸$`, "u"));
    await useSettings({});
    await datesAre(day(), place);
  });

  const input = () => workbench("(()=>{const widget=Array.from(document.querySelectorAll('.quick-input-widget')).find(each=>each.style.display!=='none');if(!widget)return null;const box=widget.querySelector('input.input');return {title:widget.querySelector('.quick-input-title')?.textContent,value:box?.value,caret:box?.selectionStart===box?.selectionEnd?box?.selectionEnd:null,message:widget.querySelector('.quick-input-message')?.textContent,rows:Array.from(widget.querySelectorAll('.monaco-list-row')).map(row=>row.textContent)};})()");
  const inputShowing = (test, label) => waitFor(async () => { const now = await input(); return now && test(now) ? now : null; }, label);
  const enter = () => key("Enter", "Enter", 13);
  await check("New Note from Title Template on a folder in the Explorer", async () => {
    const row = await workbench("(()=>{const row=Array.from(document.querySelectorAll('.explorer-folders-view .monaco-list-row')).find(row=>row.textContent.trim()==='projects');const box=row.getBoundingClientRect();return {x:box.left+60,y:box.top+box.height/2};})()");
    await wb.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "right", buttons: 2, clickCount: 1, ...row });
    await wb.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "right", buttons: 0, clickCount: 1, ...row });
    const item = await waitFor(() => workbench("(()=>{const hosts=[document,...Array.from(document.querySelectorAll('.shadow-root-host')).map(host=>host.shadowRoot).filter(Boolean)];for(const host of hosts){const item=Array.from(host.querySelectorAll('.action-menu-item')).find(item=>item.textContent.includes('New Note from Title Template'));if(item){const box=item.getBoundingClientRect();return {x:box.left+20,y:box.top+box.height/2};}}return null;})()"), "the item in the Explorer's menu");
    await screenshot("explorer-menu");
    await sleep(300);
    await wb.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "none", buttons: 0, ...item });
    await wb.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...item });
    await wb.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...item });
    const offered = await inputShowing(now => now.rows.length === 3, "the templates");
    assert.match(offered.rows[1], new RegExp(`Date.*${day()}`, "u"));
    await wb.send("Input.insertText", { text: "Date" });
    await inputShowing(now => now.rows.length === 1, "one template");
    await enter();
    const named = await inputShowing(now => now.value === day(), "the title in the name box");
    assert.equal(named.caret, day().length, "with the caret after it");
    assert.match(named.message, /vault\/projects/u);
    await wb.send("Input.insertText", { text: " kickoff" });
    await screenshot("explorer-name");
    await enter();
    await waitFor(async () => (await activeTab()).includes(`${day()} kickoff.md`), "the note is open");
    assert.equal(await onDisk(`projects/${day()} kickoff.md`), "");
    await liveShowing("", `${day()} kickoff.md`);
    await back("kickoff");
  });
  await check("a shortcut names the template, and a name that is taken or not allowed is refused while typing", async () => {
    await writeFile(path.join(vault, `${day()} taken.md`), "text\n");
    await key("N", "KeyN", 78, CONTROL | ALT | SHIFT);
    await inputShowing(now => now.value === day(), "the name box");
    await wb.send("Input.insertText", { text: " taken" });
    await inputShowing(now => /already there/u.test(now.message), "the warning");
    await enter();
    assert.ok(await input(), "Enter does not take it");
    await wb.send("Input.insertText", { text: " #1" });
    await inputShowing(now => /cannot contain/u.test(now.message), "the other warning");
    await key("Escape", "Escape", 27);
    assert.equal(await onDisk(`${day()} taken.md`), "text\n");
  });
  await check("Open Daily Note reads a day, creates its note once, and takes a day from a shortcut", async () => {
    await palette("Markdown Live Editor: Open Daily Note...");
    const usual = await inputShowing(now => now.rows.length === 3, "the usual days");
    assert.deepEqual(usual.rows.map(row => row.includes(day()) || row.includes(day(inDays(-1))) || row.includes(day(inDays(1)))), [true, true, true]);
    await wb.send("Input.insertText", { text: "blah" });
    await inputShowing(now => /not a date/u.test(now.rows.join()), "it says what is no date");
    await enter();
    assert.ok(await input(), "and creates nothing for it");
    await key("a", "KeyA", 65, process.platform === "darwin" ? 4 : 2);
    await wb.send("Input.insertText", { text: "in 3 days" });
    await inputShowing(now => now.rows.length === 1 && now.rows[0].includes(day(inDays(3))), "the day");
    await screenshot("daily");
    await enter();
    await waitFor(async () => (await activeTab()).includes(`${day(inDays(3))}.md`), "its note is open");
    assert.equal(await onDisk(`${day(inDays(3))}.md`), "");
    await liveShowing("", `${day(inDays(3))}.md`);
    await back(day(inDays(3)));
    await writeFile(path.join(vault, `${day(inDays(1))}.md`), "kept\n");
    await key("J", "KeyJ", 74, CONTROL | ALT | SHIFT);
    await liveShowing("kept", `${day(inDays(1))}.md`);
    assert.equal(await onDisk(`${day(inDays(1))}.md`), "kept\n");
    await back(day(inDays(1)));
  });

  // The edges of the window, a table scrolled sideways, and the other themes.
  const openFile = async name => {
    await key("p", "KeyP", 80, process.platform === "darwin" ? 4 : 2); await sleep(150);
    await wb.send("Input.insertText", { text: name });
    await inputShowing(now => now.rows[0]?.includes(name), `${name} in Quick Open`);
    await enter();
    await waitFor(async () => (await activeTab()).includes(name) && !await input(), `${name} is open`);
  };
  const edgeCases = ["edge", "sideways", "composed", "theme", "the date picker stays"];
  if (!caseFilter || caseFilter.some(part => edgeCases.some(name => name.includes(part)))) {
    await openFile("Edges.md");
    await palette("Markdown Live Editor: Toggle Markdown Live Editor");
    await liveShowing("Middle text:", "Edges.md");
  }
  const EDGES = {
    text: { target: "Array.from(root.querySelectorAll('.cm-line')).find(line=>line.textContent.startsWith('Middle text:'))", line: 72, before: "Middle text:" },
    cell: { target: "cellAt(0,14)", line: 76, before: "Far:" },
  };
  const edgesText = files["Edges.md"];
  /** Puts the caret at the end of the place, with the place at the top or the bottom of the window. */
  async function toEdge(where, edge) {
    await press("Escape");
    if (await document() !== edgesText) { await palette("File: Revert File"); await waitFor(async () => await document() === edgesText, "the file as it was"); }
    const { target, line } = EDGES[where];
    await liveEval(`view.scrollDOM.scrollTop=view.lineBlockAt(view.state.doc.line(${line}).from).top-300;return true;`);
    await waitFor(() => liveEval(`return !!${target};`), "the place is drawn");
    for (let round = 0; round < 3; round++) {
      await liveEval(`const box=${target}.getBoundingClientRect(),shown=view.scrollDOM.getBoundingClientRect();
        root.querySelector('.mlrt-table-scroll')?.scrollTo({left:1e6});
        view.scrollDOM.scrollTop+=${edge === "top" ? "box.top-shown.top-2" : edge === "bottom" ? "box.bottom-shown.bottom+4" : "box.top-shown.top-shown.height/2"};return true;`);
      await sleep(60);
    }
    if (where === "text") await liveEval(`view.dispatch({selection:{anchor:view.state.doc.line(72).to}});view.focus();return true;`);
    else {
      await clickAt(await liveEval(`const box=${target}.getBoundingClientRect();return {x:frame.left+box.left+box.width/2,y:frame.top+box.top+box.height/2};`));
      await waitFor(() => liveEval(`return root.activeElement===${target};`), "the last cell has the focus");
      await liveEval(`const range=root.createRange();range.selectNodeContents(${target});range.collapse(false);const selection=win.getSelection();selection.removeAllRanges();selection.addRange(range);return true;`);
    }
    await sleep(60);
  }
  const caretBox = () => liveEval("const selection=win.getSelection(),range=root.createRange();range.setStart(selection.focusNode,selection.focusOffset-1);range.setEnd(selection.focusNode,selection.focusOffset);const box=range.getBoundingClientRect();return {left:box.right,top:box.top,bottom:box.bottom};");
  const windowSize = () => liveEval("return {width:win.innerWidth,height:win.innerHeight};");
  /** The boxes are inside the window, apart from each other and from the line being typed on. */
  async function standsFree(boxes) {
    const caret = await caretBox(), { width, height } = await windowSize();
    for (const [index, box] of boxes.entries()) {
      assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, `inside the window: ${JSON.stringify({ box, width, height })}`);
      assert.ok(box.bottom <= caret.top + 1 || box.top >= caret.bottom - 1, `off the line: ${JSON.stringify({ box, caret })}`);
      for (const other of boxes.slice(index + 1)) assert.ok(other.top >= box.bottom - 0.5, `apart: ${JSON.stringify({ box, other })}`);
    }
    return caret;
  }
  const bothLists = () => listsShowing(found => found["Note titles"] && found.Notes?.labels.length > 4, "both lists");
  const bothPlaces = async (name, action) => { for (const where of ["text", "cell"]) await check(`${name} (${where})`, () => action(where)); };
  await bothPlaces("at the window's top edge both lists stand below, titles first", async where => {
    await toEdge(where, "top");
    await type(" [[");
    const found = await bothLists(), caret = await standsFree([found["Note titles"].box, found.Notes.box]);
    await screenshot(`edge-top-${where}`);
    assert.ok(found["Note titles"].box.top >= caret.bottom - 1, "titles are below the caret");
    await press("ArrowUp");
    assert.equal((await lists())[0].selected, 2, "Up still enters the titles");
    await press("ArrowDown", "Escape");
  });
  await bothPlaces("at the window's bottom edge both lists stand above, titles first", async where => {
    await toEdge(where, "bottom");
    await type(" [[");
    const found = await bothLists(), caret = await standsFree([found["Note titles"].box, found.Notes.box]);
    await screenshot(`edge-bottom-${where}`);
    assert.ok(found.Notes.box.bottom <= caret.top + 1, "notes are above the caret");
    await press("Escape");
  });
  await bothPlaces("the date picker stays inside the window at its bottom edge", async where => {
    await toEdge(where, "bottom");
    await type(" @pick");
    await listsShowing(found => found.Dates?.labels[0] === "Pick a date…", "the picker's row");
    const caret = await caretBox();
    await press("Enter");
    await pickerShowing(now => now.focus === "mlrt-date-box", "the picker");
    const box = await liveEval("const box=root.querySelector('.mlrt-date-picker').getBoundingClientRect();return {left:box.left,right:box.right,top:box.top,bottom:box.bottom};"), { width, height } = await windowSize();
    await screenshot(`edge-picker-${where}`);
    assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height && box.bottom <= caret.top + 1, JSON.stringify({ box, caret, width, height }));
    await press("Escape");
  });
  await check("near the right edge the lists keep inside the window", async () => {
    await toEdge("text", "middle");
    const { left } = await caretBox(), { width } = await windowSize();
    await type("x".repeat(8));
    const step = ((await caretBox()).left - left) / 8;
    await live.send("Input.insertText", { text: "x".repeat(Math.floor((width - left) / step) - 22) });
    await type(" [[");
    const found = await bothLists(), caret = await standsFree([found["Note titles"].box, found.Notes.box]);
    await screenshot("edge-right");
    assert.ok(caret.left > found.Notes.box.left + 20, "they moved to the left of the caret to fit");
    await press("Escape");
  });
  await check("a table scrolled sideways takes the lists with its cell, and out of sight with it", async () => {
    await toEdge("cell", "middle");
    const scroll = left => liveEval(`const scroller=root.querySelector('.mlrt-table-scroll');scroller.scrollLeft=${left};return scroller.scrollLeft;`);
    const most = await scroll(1e6);
    assert.ok(most > 200, `the table is wider than the window: ${most}`);
    await type(" [[");
    const first = await bothLists();
    await scroll(most - 40);
    const moved = await waitFor(async () => { const now = await lists(); return now.length === 2 && now[1].box.left !== first.Notes.box.left ? now : null; }, "the lists moved with the cell").catch(() => lists());
    await standsFree(moved.map(list => list.box));
    await scroll(0);
    await waitFor(async () => (await lists()).length === 0, "no list floats without its cell");
    await scroll(1e6);
    await type("pl");
    await listsShowing(found => found.Notes?.labels[0] === "Plan", "typing goes on");
    await press("Enter");
    assert.match(await liveEval("return view.state.doc.line(76).text;"), /Far: \[\[Plan\]\] \|$/u);
  });
  await bothPlaces("text being composed is left alone, and counts once it is settled", async where => {
    await toEdge(where, "middle");
    await type(" [[");
    await bothLists();
    const typed = () => liveEval(where === "text" ? "return view.contentDOM.textContent.match(/Middle text:.*?(?=\\n|$)/u)[0].slice(0,24);" : "return cellAt(0,14).textContent;");
    for (const text of ["に", "にほ", "にほん"]) { await live.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }); await sleep(60); }
    // An input method keeps the arrows for its own list; the page is told only that it has the key.
    await live.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Process", code: "ArrowDown", windowsVirtualKeyCode: 229 });
    assert.ok((await typed()).includes("[[にほん]]"), `the composed text is as typed: ${await typed()}`);
    await live.send("Input.insertText", { text: "日本" });
    await listsShowing(found => Object.values(found).some(list => list.labels?.includes("日本")), "the row for a new note with that name");
    await press("Enter");
    await waitFor(async () => (await liveEval(`return view.state.doc.line(${EDGES[where].line}).text;`)).includes(`${EDGES[where].before} [[日本]]`), "the finished link");
  });
  await check("themes: the lists and the picker, beside the stock suggest widget", async () => {
    const themes = [["Default Light Modern", "vscode-light"], ["Default High Contrast", "vscode-high-contrast"], ["Default High Contrast Light", "vscode-high-contrast-light"]];
    const use = theme => useSettings({ "workbench.colorTheme": theme });
    const kinds = [];
    for (const [theme, kind] of themes) {
      await use(theme);
      await waitFor(() => liveEval(`return root.body.dataset.vscodeThemeKind==='${kind}';`), `the theme ${theme}`);
      await toEdge("text", "middle");
      await type(" [[");
      await bothLists();
      const contrast = await contrasts("Notes");
      assert.ok(contrast.chosen >= 4.5 && contrast.other >= 4.5, `${kind}: ${JSON.stringify(contrast)}`);
      await screenshot(`theme-lists-${kind}`);
      await press("Escape");
      await type("x]] @pick");
      await listsShowing(found => found.Dates, "the dates");
      await press("Enter");
      await pickerShowing(now => now.focus === "mlrt-date-box", "the picker");
      await screenshot(`theme-picker-${kind}`);
      await press("Escape");
      kinds.push([kind, contrast]);
    }
    await openFile("stock.css");
    for (const [theme, kind] of [...themes, ["Default Dark Modern", "vscode-dark"]]) {
      await use(theme);
      await waitFor(() => workbench(`document.querySelector('.monaco-workbench').classList.contains('${kind === "vscode-light" ? "vs" : kind === "vscode-dark" ? "vs-dark" : kind === "vscode-high-contrast" ? "hc-black" : "hc-light"}')`), `the workbench in ${theme}`);
      await sleep(200);
      await key("End", "End", 35, CONTROL); await key("Home", "Home", 36, CONTROL);
      if (process.platform === "darwin") await key("ArrowUp", "ArrowUp", 38, 4);
      await key("ArrowDown", "ArrowDown", 40); await key("End", "End", 35);
      if (process.platform === "darwin") await key("ArrowRight", "ArrowRight", 39, 4);
      await key(" ", "Space", 32, CONTROL);
      await waitFor(() => workbench("!!document.querySelector('.suggest-widget.visible .monaco-list-row')"), "the stock suggest widget");
      await screenshot(`theme-stock-${kind}`);
      await key("Escape", "Escape", 27);
    }
    return kinds;
  });
  await check("the settings page has a section for each kind of setting, dates in the order they are used", async () => {
    const { publisher, name, contributes } = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8"));
    const rows = selector => workbench(`Array.from(document.querySelectorAll('.settings-editor ${selector}')).map(each=>each.textContent.trim())`);
    const at = (selector, text) => workbench(`(()=>{const element=Array.from(document.querySelectorAll('.settings-editor ${selector}')).find(each=>each.textContent.trim().startsWith('${text}'));if(!element)return null;const box=element.getBoundingClientRect();return {x:box.left+box.width/2,y:box.top+box.height/2};})()`);
    const shown = () => rows(".setting-item-contents .setting-item-label");
    // The page opens over the editors or in a tab, as the version of VS Code has it.
    await palette("Preferences: Open Settings (UI)");
    await waitFor(async () => (await shown()).length > 0, "the settings page");
    await wb.send("Input.insertText", { text: `@ext:${publisher}.${name}` });
    const wanted = contributes.configuration.map(section => section.title);
    const sections = await waitFor(async () => { const found = (await rows(".settings-toc-container .monaco-list-row")).map(row => row.replace(/\s*\(\d+\)$/u, "")); return wanted.every(title => found.includes(title)) && found; }, "the sections");
    assert.deepEqual(sections.slice(-wanted.length), wanted, "in their order");
    const dates = await at(".settings-toc-container .monaco-list-row", "Dates");
    for (const type of ["mousePressed", "mouseReleased"]) await wb.send("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...dates });
    const names = await waitFor(async () => { const found = await shown(); return found.includes("Trigger") && found; }, "the settings for dates");
    assert.deepEqual(names.slice(names.indexOf("Enabled"), names.indexOf("Enabled") + 4), ["Enabled", "Trigger", "Format", "Append Time"]);
    await sleep(300);
    await screenshot("settings-dates");
    const page = await at(".settings-tree-container", "");
    await waitFor(async () => {
      const place = await at(".setting-item-contents .setting-item-label", "Time Note");
      if (place && place.y < page.y) return true;
      await wb.send("Input.dispatchMouseEvent", { type: "mouseWheel", deltaX: 0, deltaY: 100, ...page });
      return false;
    }, "the settings for a time's note");
    await sleep(300);
    await screenshot("settings-time-note");
    await key("w", "KeyW", 87, process.platform === "darwin" ? 4 : 2);
    await waitFor(async () => (await shown()).length === 0, "the settings page closed");
    return { sections, names };
  });

  await check("edge: below a table that ends the text a command writes on a line of its own", async () => {
    await openFile("Ends.md");
    await palette("Markdown Live Editor: Toggle Markdown Live Editor");
    await liveShowing("| 1 | 2 |", "Ends.md");
    await liveEval("view.dispatch({selection:{anchor:view.state.doc.length}});view.focus();return true;");
    await palette("Markdown Live Editor: Insert Current Date");
    await waitFor(async () => await document() === `${files["Ends.md"]}\n${day()}`, "the date below the table");
  });

  await writeFile(path.join(qa, "titles-results.json"), JSON.stringify(checks, null, 2));
  const failed = checks.filter(each => !each.pass);
  console.log(`${checks.length - failed.length} of ${checks.length} title and date checks passed.`);
  if (failed.length) process.exitCode = 1;
} finally {
  if (wb) void evaluate(wb, "window.close()").catch(() => {});
  await sleep(300);
  for (const socket of sockets) socket.close();
  await stopWindow(child);
}
