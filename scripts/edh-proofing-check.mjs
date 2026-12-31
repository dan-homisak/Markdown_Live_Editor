// Spelling and grammar in a real, isolated VS Code window: underlines in every construct that holds
// prose, corrections as the first rows of the right-click menu, on hover and at a selected word, the
// dictionary, ignored issues, the switches and Undo. Run `npm run compile` first.
//
// Every place in the document has a misspelling of its own, so an underline says where it is.
// `--case=<part of a name>[,<another>]` runs the cases whose name contains one of the parts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { WebSocket } from "undici";
import { edhLaunchFlags, edhSettings, freePort, resolveEdhExecutable, stopWindow } from "./edh-isolation.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const qa = path.join(repo, "qa");
const profile = await mkdtemp(path.join(os.tmpdir(), "mlrt-proofing-"));
const vault = path.join(profile, "vault");
const user = path.join(profile, "User"), extensions = path.join(profile, "extensions");
const port = await freePort();

/** Where each misspelling stands, and what was meant. */
const PLACES = {
  "a property": ["happend", "happened"], "a heading": ["adress", "address"], "a paragraph": ["seperate", "separate"], "bold text": ["wierd", "weird"],
  "a link": ["goverment", "government"], "a wikilink's label": ["libary", "library"], "an image's description": ["concensus", "consensus"],
  "a nested list": ["occured", "occurred"], "a task": ["untill", "until"], "a quote": ["truely", "truly"],
  "a callout's title": ["Tommorow", "Tomorrow"], "a callout's body": ["beleive", "believe"], "a list in a callout": ["knowlege", "knowledge"],
  "a nested callout's title": ["Begining", "Beginning"], "a nested callout's body": ["arguement", "argument"], "a folded callout's title": ["Suprise", "Surprise"],
  "a table's header": ["Enviroment", "Environment"], "a table cell": ["langauge", "language"], "formatted text in a cell": ["neccessary", "necessary"],
  "text between HTML tags": ["foriegn", "foreign"], "a footnote": ["calender", "calendar"],
};
const word = place => PLACES[place][0], meant = place => PLACES[place][1];
const note = `---
title: It ${word("a property")} here
---
# The ${word("a heading")} of a house

These are ${word("a paragraph")} rooms with **${word("bold text")} doors** and [the ${word("a link")} site](https://example.com/tset).

See [[Some Note|the ${word("a wikilink's label")} card]] and ![a ${word("an image's description")} of views](x.png) here.

He could of known that before.

Run \`npm tset\` in \`src/tset.ts\` for #tset and NASA.

- An outer item
  - It ${word("a nested list")} to me
- [ ] Wait ${word("a task")} noon

> A quote is ${word("a quote")} fine.

> [!note] ${word("a callout's title")} is a day
> We ${word("a callout's body")} it.
> - Some ${word("a list in a callout")} here
>
> > [!tip] ${word("a nested callout's title")} again
> > An ${word("a nested callout's body")} here.

> [!warning]- ${word("a folded callout's title")} inside
> It is hiden here.

| ${word("a table's header")} | Other |
| --- | --- |
| A ${word("a table cell")} here | plain |
| A **${word("formatted text in a cell")}** thing | \`tset\` |

<details>
<summary>A ${word("text between HTML tags")} land</summary>
</details>

A note.[^1]

[^1]: The ${word("a footnote")} is full.

Write here:

The last zzqx and zzqx row.
`;
const settings = { ...edhSettings,
  "workbench.startupEditor": "none", "window.restoreWindows": "none", "security.workspace.trust.enabled": false,
  "editor.wordWrap": "on", "editor.fontFamily": "Consolas, 'Courier New', monospace", "editor.fontSize": 14 };
const readSettings = async () => JSON.parse(await readFile(path.join(user, "settings.json"), "utf8"));
const setting = async name => (await readSettings())[`markdownLiveRenderTables.proofing.${name}`];
const useSettings = extra => writeFile(path.join(user, "settings.json"), JSON.stringify({ ...settings, ...extra }, null, 2));
await Promise.all([mkdir(qa, { recursive: true }), mkdir(user, { recursive: true }), mkdir(extensions, { recursive: true }), mkdir(vault, { recursive: true })]);
await writeFile(path.join(vault, "Note.md"), note);
await writeFile(path.join(vault, "stock.json"), "[\n  seperate, wierd\n]\n");
await useSettings({});

const code = resolveEdhExecutable(repo);
if (!code) throw new Error("VS Code executable not found; set MLRT_CODE_BIN.");
const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" };
for (const key of Object.keys(env)) if (key.startsWith("npm_") || ["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(key)) delete env[key];
const child = spawn(code, [...edhLaunchFlags, `--extensionDevelopmentPath=${repo}`, `--user-data-dir=${profile}`,
  `--extensions-dir=${extensions}`, `--remote-debugging-port=${port}`, "--new-window", "--disable-workspace-trust",
  "--skip-release-notes", "--skip-welcome", vault, path.join(vault, "Note.md")], { stdio: "ignore", env, windowsHide: true });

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
  await writeFile(path.join(qa, `proofing-${name}.png`), Buffer.from(shot.data, "base64"));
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
    // Enter presses a button only together with the character it types.
    await live.send("Input.dispatchKeyEvent", name === "Enter" ? { type: "keyDown", text: "\r", ...event } : { type: "rawKeyDown", ...event });
    await live.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    await sleep(40);
  }
}
/** Text typed into the live editor, one character at a time. */
async function type(text) { for (const each of text) { await live.send("Input.insertText", { text: each }); await sleep(25); } }

async function mouse(type, point, extra = {}) { await live.send("Input.dispatchMouseEvent", { type, button: "none", buttons: 0, ...point, ...extra }); }
async function click(point, { button = "left", count = 1 } = {}) {
  const buttons = button === "right" ? 2 : 1;
  await mouse("mouseMoved", point);
  for (let turn = 1; turn <= count; turn++) {
    await mouse("mousePressed", point, { button, buttons, clickCount: turn });
    await mouse("mouseReleased", point, { button, buttons: 0, clickCount: turn });
  }
}
const documentText = () => liveEval("return view.state.doc.toString();");

/** Every underlined piece of text, whether the editor marks it or the page paints it. */
const underlined = kind => liveEval(`const kinds=${JSON.stringify(kind ? [kind] : ["spelling", "grammar"])};
  return kinds.flatMap(kind=>[...Array.from(root.querySelectorAll('.mlrt-proofing-'+kind)).map(each=>each.textContent),
    ...Array.from(win.CSS.highlights.get('mlrt-proofing-'+kind)??[]).map(range=>range.toString())]);`);
/** The middle of a text on the page, scrolled into view. */
async function boxOf(text, last = false) {
  const find = `const walker=root.createTreeWalker(view.contentDOM,4);let found=null;for(let node=walker.nextNode();node&&(${last}||!found);node=walker.nextNode()){const at=node.data.${last ? "lastIndexOf" : "indexOf"}(${JSON.stringify(text)});
    if(at>=0){found=root.createRange();found.setStart(node,at);found.setEnd(node,at+${text.length});}}`;
  await waitFor(async () => {
    const seen = await liveEval(`${find} if(!found){const at=view.state.doc.toString().indexOf(${JSON.stringify(text)});if(at>=0)view.dispatch({effects:view.constructor.scrollIntoView(at,{y:'center'})});return false;}
      const box=found.getBoundingClientRect(),shown=view.scrollDOM.getBoundingClientRect();if(box.top<shown.top+20||box.bottom>shown.bottom-20){view.scrollDOM.scrollTop+=box.top-shown.top-shown.height/2;return false;}return true;`);
    return seen;
  }, `${text} on screen`);
  await sleep(120);
  return liveEval(`${find} const box=found.getBoundingClientRect();return {left:frame.left+box.left,top:frame.top+box.top,right:frame.left+box.right,bottom:frame.top+box.bottom};`);
}
const pointOf = async (text, last) => { const box = await boxOf(text, last); return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }; };
const menu = () => liveEval(`const menu=root.querySelector('.mlrt-clipboard-menu');if(!menu)return null;const rows=Array.from(menu.querySelectorAll('button'));
  return {labels:rows.map(row=>row.textContent),actions:rows.map(row=>row.dataset.action??''),focused:rows.indexOf(root.activeElement),reason:menu.querySelector('.mlrt-proofing-reason')?.textContent??null,
    first:menu.firstElementChild?.className,hidden:menu.scrollHeight-menu.clientHeight,points:rows.map(row=>{const box=row.getBoundingClientRect();return {x:frame.left+box.left+box.width/2,y:frame.top+box.top+box.height/2};})};`);
const card = () => liveEval(`const card=root.querySelector('.mlrt-proofing-card');if(!card)return null;const rows=Array.from(card.querySelectorAll('button')),own=card.getBoundingClientRect();
  return {labels:rows.map(row=>row.textContent),chosen:rows.findIndex(row=>row.getAttribute('aria-selected')==='true'),reason:card.querySelector('.mlrt-proofing-reason').textContent,box:{left:frame.left+own.left,top:frame.top+own.top,right:frame.left+own.right,bottom:frame.top+own.bottom},
    points:rows.map(row=>{const box=row.getBoundingClientRect();return {x:frame.left+box.left+box.width/2,y:frame.top+box.top+box.height/2};})};`);
const noCard = label => waitFor(async () => await card() === null, label ?? "no card");
/** The card stands at the left edge of the word, right above or below it, and nothing else pops up. */
async function cardStandsAt(word) {
  const { box } = await card(), at = await boxOf(word);
  assert.ok(Math.abs(box.left - at.left) <= 1, `the card starts at ${box.left}, the word at ${at.left}`);
  assert.ok(Math.abs(box.top - at.bottom) <= 6 || Math.abs(at.top - box.bottom) <= 6, `the card is right at the word: ${JSON.stringify({ box, at })}`);
  assert.equal(await liveEval("return !!root.querySelector('.mlrt-clipboard-status[data-visible]');"), false, "no message besides the card");
}
async function menuOn(text, last) {
  await click(await pointOf(text, last), { button: "right" });
  return waitFor(menu, `the menu on ${text}`);
}
/** Alt+F7, and the text it selects. */
async function nextIssue(before) {
  await wb.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "F7", code: "F7", windowsVirtualKeyCode: 118, modifiers: ALT });
  await wb.send("Input.dispatchKeyEvent", { type: "keyUp", key: "F7", code: "F7", windowsVirtualKeyCode: 118, modifiers: ALT });
  return waitFor(async () => { const selected = await liveEval("return win.getSelection().toString();"); return selected && selected !== before && await card() ? selected : null; }, `the issue after ${before}`);
}
/** Writes text at the end of the note, as a paste would, with the caret before it. */
const append = text => liveEval(`const at=view.state.doc.length;view.dispatch({changes:{from:at,insert:${JSON.stringify(text)}},selection:{anchor:at},userEvent:'input.paste'});view.focus();return true;`);
async function undo() {
  const event = { key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: process.platform === "darwin" ? 4 : CONTROL };
  await live.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
  await live.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}
const becomes = (text, label) => waitFor(async () => { const now = await documentText(); return now === text || (() => { throw new Error(firstDifference(now, text)); })(); }, label);
function firstDifference(a, b) {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  return `at ${at}: ${JSON.stringify(a.slice(Math.max(0, at - 15), at + 25))} instead of ${JSON.stringify(b.slice(Math.max(0, at - 15), at + 25))}`;
}
/** The note as it is on disk, with nothing open and the caret in an empty place. */
async function fresh() {
  if (JSON.stringify(await readSettings()) !== JSON.stringify(settings)) {
    await useSettings({});
    await waitFor(() => liveEval("return !root.body.matches('.vscode-light,.vscode-high-contrast')&&!!win.CSS.highlights.size;"), "the settings as they were");
  }
  await press("Escape", "Escape");
  for (let step = 0; step < 12 && await documentText() !== note; step++) { await undo(); await sleep(60); }
  if (await documentText() !== note) {
    await palette("File: Revert File");
    await waitFor(async () => await documentText() === note, "the note as it was");
  }
  await mouse("mouseMoved", { x: 4, y: 4 });
  await liveEval("root.activeElement?.blur?.();const at=view.state.doc.toString().indexOf('Write here:')+11;view.dispatch({selection:{anchor:at}});view.focus();return true;");
  await noCard();
}

/** The pixels of a part of the window, as `(x, y) => [red, green, blue]` in device pixels. */
async function pixels({ left, top, right, bottom }) {
  const clip = { x: left, y: top, width: right - left, height: bottom - top, scale: 1 };
  const png = Buffer.from((await wb.send("Page.captureScreenshot", { format: "png", clip })).data, "base64"), parts = [];
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), size = { 2: 3, 6: 4 }[png[25]];
  assert.ok(png[24] === 8 && size && png[28] === 0, "a picture this can read");
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(parts)), row = width * size, out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < row; x++) {
    const a = x >= size ? out[y * row + x - size] : 0, b = y ? out[(y - 1) * row + x] : 0, c = x >= size && y ? out[(y - 1) * row + x - size] : 0;
    const near = [a, b, c].sort((one, other) => Math.abs(a + b - c - one) - Math.abs(a + b - c - other))[0];
    out[y * row + x] = raw[y * (row + 1) + 1 + x] + [0, a, b, (a + b) >> 1, near][raw[y * (row + 1)]];
  }
  return { width, height, at: (x, y) => out.subarray((y * width + x) * size, (y * width + x) * size + 3) };
}
/** From where to where a red line runs, in CSS pixels above the foot of its row. It is looked for up to 2 px below that. */
async function redLine(box) {
  const { width, height, at } = await pixels({ ...box, bottom: box.bottom + 2 }), scale = height / (box.bottom + 2 - box.top), rows = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const [red, green, blue] = at(x, y); if (red > 170 && green < 110 && blue < 110) { rows.push(y); break; } }
  assert.ok(rows.length, "there is a red line");
  return { top: (height - rows[0]) / scale - 2, bottom: (height - 1 - rows.at(-1)) / scale - 2 };
}

const caseFilter = process.argv.find(argument => argument.startsWith("--case="))?.slice(7).split(",");
async function check(name, action) {
  if (caseFilter && !caseFilter.some(part => name.includes(part))) return;
  try { await fresh(); const detail = await action(); checks.push({ name, pass: true, detail }); console.log(`PASS ${name}`, JSON.stringify(detail ?? {})); }
  catch (error) {
    const state = await liveEval("return {said:root.querySelector('.mlrt-clipboard-status')?.textContent,focus:root.activeElement?.className,hasFocus:root.hasFocus()};").catch(String);
    checks.push({ name, pass: false, error: String(error), state }); console.error(`FAIL ${name}: ${error}`, JSON.stringify(state));
    await screenshot(`failure-${checks.length}`).catch(() => {});
  }
}

try {
  const page = await waitFor(async () => (await targets()).find(item => item.type === "page" && item.url.includes("workbench")), "the workbench", 60000);
  wb = await connect(page.webSocketDebuggerUrl);
  await waitFor(() => workbench("!!document.querySelector('.monaco-workbench .part.editor .tab.active')"), "the note's tab", 60000);
  await sleep(1500);
  await palette("Markdown Live Editor: Toggle Markdown Live Editor");
  await liveShowing("Write here:", "Note.md");

  await check("every construct that holds prose is underlined, and nothing else", async () => {
    const began = Date.now(), seen = new Set();
    // The first answer waits for the engine to start.
    await waitFor(async () => (await underlined()).length > 0, "the first underline", 30000);
    const firstAfter = Date.now() - began;
    for (const text of ["known that before", ...Object.values(PLACES).map(([wrong]) => wrong), "The last "]) {
      await pointOf(text);
      const wrong = Object.values(PLACES).find(([each]) => each === text)?.[0];
      if (wrong) await waitFor(async () => (await underlined("spelling")).includes(wrong), `an underline below ${wrong}`);
      for (const each of await underlined()) seen.add(each);
    }
    assert.deepEqual([...seen].sort(), [...Object.values(PLACES).map(([wrong]) => wrong), "could of", "zzqx"].sort());
    assert.equal(await documentText(), note, "looking changes nothing");
    assert.equal(await readFile(path.join(vault, "Note.md"), "utf8"), note);
    return { firstAfter, places: seen.size };
  });

  for (const place of Object.keys(PLACES)) await check(`right-click and Enter correct ${place}`, async () => {
    const shown = await menuOn(word(place));
    assert.equal(shown.labels[0], meant(place), "the right word is the first row of the menu");
    assert.equal(shown.focused, 0, "and chosen from the start");
    if (place === "a paragraph" || place === "a table cell" || place === "a callout's title") await screenshot(`menu-${place.replace(/\W+/g, "-")}`);
    await press("Enter");
    await becomes(note.replace(word(place), meant(place)), "only that word changed");
    await waitFor(async () => !(await underlined()).includes(word(place)), "its underline went");
    await undo();
    await becomes(note, "one Undo step brings it back");
    return { rows: shown.labels.slice(0, 4) };
  });

  await check("the menu's order, its keys and the mouse", async () => {
    const shown = await menuOn(word("a paragraph")), accept = shown.labels.indexOf("Add to Dictionary");
    assert.ok(accept >= 1 && accept <= 5);
    assert.deepEqual(shown.labels.slice(accept, accept + 3), ["Add to Dictionary", "Ignore Once", "Ignore All"]);
    assert.ok(shown.labels.indexOf("Insert table (2 × 2)") > accept, "then the rows that were there before");
    assert.deepEqual(shown.labels.slice(-3), ["✓ Underline Spelling and Grammar", "✓ Suggestions on Hover", "Spelling and Grammar Settings…"]);
    await press("ArrowDown");
    assert.equal((await menu()).focused, 1);
    await press("ArrowUp", "ArrowUp");
    assert.equal((await menu()).focused, shown.labels.length - 1, "up from the first is the last");
    await press("Escape");
    await waitFor(async () => await menu() === null, "Escape closes the menu");
    const again = await menuOn(word("a paragraph"));
    await click(again.points[0]);
    await becomes(note.replace(word("a paragraph"), meant("a paragraph")), "a click corrects as well");
  });

  await check("away from an issue the menu starts as before", async () => {
    const shown = await menuOn("rooms with");
    assert.equal(shown.labels[0], "Insert table (2 × 2)");
    assert.equal(shown.focused, -1);
    assert.equal(shown.labels.at(-1), "Spelling and Grammar Settings…");
    await press("Escape");
  });

  await check("a grammar mistake gives its reason", async () => {
    const shown = await menuOn("could of");
    assert.equal(shown.labels[0], "could have");
    assert.ok(shown.first.includes("mlrt-proofing-reason") && shown.reason.length > 10);
    assert.ok(shown.labels.includes("Don't Check for This"));
    await screenshot("menu-grammar");
    await press("Enter");
    await becomes(note.replace("could of", "could have"), "the phrase is corrected");
    return { reason: shown.reason };
  });

  for (const place of ["a paragraph", "a callout's title", "a callout's body", "a table cell"]) await check(`hover over ${place}`, async () => {
    const point = await pointOf(word(place));
    await waitFor(async () => (await underlined()).includes(word(place)), "the underline");
    await mouse("mouseMoved", { x: point.x + 1, y: point.y }); await mouse("mouseMoved", point);
    const shown = await waitFor(card, "the card");
    assert.equal(shown.labels[0], meant(place));
    await cardStandsAt(word(place));
    if (place === "a callout's body") await screenshot("card-hover");
    await mouse("mouseMoved", { x: shown.points[0].x, y: shown.points[0].y });
    await sleep(400);
    assert.ok(await card(), "the pointer can reach the card");
    await click(shown.points[0]);
    await becomes(note.replace(word(place), meant(place)), "a click on the correction writes it");
    await noCard("the card closed");
  });

  await check("a card from hovering closes when the pointer leaves", async () => {
    const point = await pointOf(word("a paragraph"));
    await mouse("mouseMoved", point);
    await waitFor(card, "the card");
    await mouse("mouseMoved", { x: point.x + 300, y: point.y - 60 });
    await noCard("the card closed");
  });

  for (const place of ["a paragraph", "a callout's body", "a table cell"]) await check(`double-click ${place}`, async () => {
    const point = await pointOf(word(place));
    if (place === "a table cell") { await click(point); await sleep(450); }
    await click(await pointOf(word(place)), { count: 2 });
    const shown = await waitFor(card, "the card");
    assert.equal(shown.labels[0], meant(place));
    assert.equal(shown.chosen, 0);
    await cardStandsAt(word(place));
    if (place !== "a callout's body") await screenshot(`card-${place.replace(/\W+/g, "-")}`);
    await press("ArrowDown", "ArrowUp");
    assert.equal((await card()).chosen, 0);
    await press("Enter");
    await becomes(note.replace(word(place), meant(place)), "Enter writes the correction");
  });

  await check("double-click, then Escape, then typing over the word", async () => {
    await click(await pointOf(word("a paragraph")), { count: 2 });
    await waitFor(card, "the card");
    await press("Escape");
    await noCard();
    assert.equal(await liveEval("const {from,to}=view.state.selection.main;return view.state.sliceDoc(from,to).trim();"), word("a paragraph"), "the word stays selected");
    await click(await pointOf(word("a paragraph")), { count: 2 });
    await waitFor(card, "the card again");
    await type("big");
    await noCard("typing closes it");
    await waitFor(async () => (await documentText()).includes("These are big"), "the letters replaced the word");
  });

  await check("a word is not marked while it is typed", async () => {
    await type(" mispeled");
    await sleep(900);
    assert.ok(!(await underlined()).includes("mispeled"), "still at the word");
    await type(" ");
    await waitFor(async () => (await underlined()).includes("mispeled"), "marked once it is finished");
  });

  await check("a word in a cell is not marked while it is typed", async () => {
    await click(await pointOf("plain")); await sleep(450);
    await press("End");
    await type(" mispeled");
    await sleep(900);
    assert.ok((await documentText()).includes("| plain mispeled |"), "the cell is written");
    assert.ok(!(await underlined()).includes("mispeled"), "still at the word");
    await type(" x");
    await waitFor(async () => (await underlined()).includes("mispeled"), "marked once it is finished");
  });

  await check("what changes while the window is hidden is checked when it is back", async () => {
    await liveEval("Object.defineProperty(root,'hidden',{configurable:true,get:()=>true});return true;");
    await liveEval("view.dispatch({changes:{from:view.state.selection.main.head,insert:' mispeled word'},userEvent:'input.paste'});return true;");
    await sleep(700);
    assert.ok(!(await underlined()).includes("mispeled"), "nobody looks at a hidden page");
    await liveEval("delete root.hidden;root.dispatchEvent(new win.Event('visibilitychange'));return true;");
    await waitFor(async () => (await underlined()).includes("mispeled"), "marked when the page is back");
  });

  await check("the first row is chosen only when it is a correction", async () => {
    await append("\nSome qqxzvkkwj here.\n");
    const word = "qqxzvkkwj", source = await documentText();
    await pointOf(word);
    await waitFor(async () => (await underlined()).includes(word), "the underline");
    let shown = await menuOn(word);
    assert.equal(shown.reason, "No suggestions");
    assert.equal(shown.focused, -1, "Enter must not add a word to the dictionary by itself");
    await press("Escape");
    await click(await pointOf(word), { count: 2 });
    shown = await waitFor(card, "the card");
    assert.equal(shown.chosen, -1);
    await press("ArrowDown");
    assert.equal((await card()).chosen, 0);
    await press("Escape");
    assert.equal(await documentText(), source);
  });

  await check("the next issue, from a cell without prose", async () => {
    await pointOf("tset");
    await click(await liveEval("const cells=Array.from(root.querySelectorAll('.mlrt-table-widget [data-row-kind=body][data-column=\"1\"]')),box=cells.at(-1).getBoundingClientRect();return {x:frame.left+box.left+box.width/2,y:frame.top+box.top+box.height/2};"));
    await sleep(450);
    assert.equal(await nextIssue("tset"), word("text between HTML tags"));
  });

  await check("the next issue passes a table that is folded away", async () => {
    await append("\n- Folded item\n  - Inner item\n\n  | Nmae | B |\n  | --- | --- |\n  | x | y |\n\nIt is seperated now.\n");
    await pointOf("Folded item");
    await waitFor(() => liveEval("const control=root.querySelector(`[data-list-from=\"${view.state.doc.toString().lastIndexOf('- Folded')}\"]`);control?.click();return !!control;"), "the control that folds");
    await waitFor(() => liveEval("return !Array.from(root.querySelectorAll('.mlrt-table-widget')).some(table=>table.textContent.includes('Nmae'));"), "the table is folded away");
    await liveEval("view.dispatch({selection:{anchor:view.state.doc.toString().lastIndexOf('Folded')}});view.focus();return true;");
    assert.equal(await nextIssue(""), "seperated");
  });

  await check("a table in an HTML block is checked in its cells", async () => {
    await append("\n<div>\n| Nmae | B |\n| --- | --- |\n| recieve | x |\n</div>\n");
    const visited = [await nextIssue(""), await nextIssue("Nmae")];
    assert.deepEqual(visited, ["Nmae", "recieve"]);
    assert.deepEqual(await liveEval("const {main}=view.state.selection;return [main.empty,!!root.activeElement.closest('.mlrt-table-widget')];"), [true, true], "no hidden source is selected");
  });

  await check("the next issue, from the text into a table and on", async () => {
    const visited = [];
    await liveEval(`view.dispatch({selection:{anchor:view.state.doc.toString().indexOf('It is hiden')-3}});view.focus();return true;`);
    for (let turn = 0; turn < 4; turn++) visited.push(await nextIssue(visited.at(-1)));
    assert.deepEqual(visited, ["hiden", word("a table's header"), word("a table cell"), word("formatted text in a cell")]);
    return { visited };
  });

  await check("ignore once and ignore all", async () => {
    const count = async () => (await underlined()).filter(each => each === "zzqx").length;
    await pointOf("zzqx");
    await waitFor(async () => await count() === 2, "both are underlined");
    let shown = await menuOn("zzqx");
    await click(shown.points[shown.labels.indexOf("Ignore Once")]);
    await waitFor(async () => await count() === 1, "one is left");
    shown = await menuOn("zzqx", true);
    await click(shown.points[shown.labels.indexOf("Ignore All")]);
    await waitFor(async () => await count() === 0, "none is left");
    assert.equal(await documentText(), note);
  });

  await check("add to the dictionary", async () => {
    const shown = await menuOn(word("a quote"));
    await click(shown.points[shown.labels.indexOf("Add to Dictionary")]);
    await waitFor(async () => !(await underlined()).includes(word("a quote")), "the underline went at once");
    await waitFor(async () => JSON.stringify(await setting("customWords")) === JSON.stringify([word("a quote")]), "the word is in the user's settings");
    await sleep(700);
    assert.ok(!(await underlined()).includes(word("a quote")), "and stays away");
    await useSettings({});
    await waitFor(async () => (await underlined()).includes(word("a quote")), "taken out of the settings it is marked again");
  });

  await check("without underlines the corrections are still there", async () => {
    let shown = await menuOn(word("a paragraph"));
    await click(shown.points[shown.labels.indexOf("✓ Underline Spelling and Grammar")]);
    await waitFor(async () => (await underlined()).length === 0, "no underline is left");
    assert.equal(await setting("underlines"), false);
    shown = await menuOn(word("a paragraph"));
    assert.equal(shown.labels[0], meant("a paragraph"));
    assert.ok(shown.labels.includes("Underline Spelling and Grammar"), "the switch has no check now");
    await press("Escape");
    shown = await menuOn(word("a table cell"));
    assert.equal(shown.labels[0], meant("a table cell"));
    assert.equal(shown.hidden, 0, "every row of the longest menu is in view");
    await click(shown.points[shown.labels.indexOf("Underline Spelling and Grammar")]);
    await waitFor(async () => (await underlined()).length > 0, "underlines again");
  });

  await check("the switches for hover, selection, spelling and grammar", async () => {
    const shown = await menuOn(word("a paragraph"));
    await click(shown.points[shown.labels.indexOf("✓ Suggestions on Hover")]);
    await waitFor(async () => await setting("suggestOnHover") === false, "the setting");
    await sleep(300);
    const point = await pointOf(word("a paragraph"));
    await mouse("mouseMoved", { x: point.x + 2, y: point.y }); await mouse("mouseMoved", point);
    await sleep(800);
    assert.equal(await card(), null, "no card on hover");
    // The grammar mark goes with the same change, which shows that the other two have arrived.
    assert.equal((await underlined("grammar")).length, 1);
    await useSettings({ "markdownLiveRenderTables.proofing.suggestOnSelection": false, "markdownLiveRenderTables.proofing.suggestOnHover": false, "markdownLiveRenderTables.proofing.grammar": false });
    await waitFor(async () => (await underlined("grammar")).length === 0, "no grammar");
    await click(point, { count: 2 });
    await sleep(500);
    assert.equal(await card(), null, "no card at a selection");
    await useSettings({ "markdownLiveRenderTables.proofing.spelling": false });
    await pointOf("could of");
    await waitFor(async () => (await underlined("spelling")).length === 0 && (await underlined("grammar")).length === 1, "grammar alone");
    await useSettings({});
    await waitFor(async () => (await underlined("spelling")).length > 0, "all of it again");
  });

  await check("the chosen row stands out in light and in high contrast", async () => {
    // In high contrast the border says it, elsewhere the background.
    const marked = selector => liveEval(`const own=win.getComputedStyle(root.querySelector(${JSON.stringify(selector)})),clear=color=>/^(transparent|rgba\\(.*, 0\\))$/.test(color);return !clear(own.backgroundColor)||own.outlineStyle==='solid'&&!clear(own.outlineColor);`);
    for (const [name, theme, body] of [["light", "Default Light Modern", "vscode-light"], ["contrast", "Default High Contrast", "vscode-high-contrast"]]) {
      await useSettings({ "workbench.colorTheme": theme });
      await waitFor(() => liveEval(`return root.body.classList.contains('${body}');`), theme);
      await pointOf(word("a paragraph"));
      await waitFor(async () => (await underlined()).includes(word("a paragraph")), "the underline");
      await menuOn(word("a paragraph"));
      assert.ok(await marked(".mlrt-clipboard-menu-item:focus"), `the menu's first row in ${theme}`);
      await screenshot(`theme-${name}-menu`);
      await press("Escape");
      await click(await pointOf(word("a table cell"))); await sleep(450);
      await click(await pointOf(word("a table cell")), { count: 2 });
      await waitFor(card, "the card");
      assert.ok(await marked(".mlrt-proofing-row[aria-selected=true]"), `the card's first row in ${theme}`);
      await screenshot(`theme-${name}-card`);
      await press("Escape");
    }
    await useSettings({});
    await waitFor(() => liveEval("return !root.body.matches('.vscode-light,.vscode-high-contrast');"), "the first theme");
  });

  await check("the line stands where a stock editor draws it", async () => {
    await pointOf(word("a callout's title"));
    await waitFor(async () => (await underlined()).includes(word("a callout's title")), "the underlines");
    await screenshot("underlines-lower");
    await pointOf(word("a paragraph"));
    await sleep(400);
    await screenshot("underlines-upper");
    const lines = {};
    for (const place of ["a paragraph", "a callout's title", "a table cell"]) {
      const box = await boxOf(word(place)), below = await liveEval("return parseFloat(win.getComputedStyle(view.dom).getPropertyValue('--mlrt-row-below'));");
      const webview = await workbench("(()=>{const box=Array.from(document.querySelectorAll('iframe.webview')).find(frame=>frame.getBoundingClientRect().width>0&&getComputedStyle(frame.parentElement).visibility!=='hidden').getBoundingClientRect();return {x:box.left,y:box.top};})()");
      lines[place] = await redLine({ left: webview.x + box.left, right: webview.x + box.right, top: webview.y + (box.top + box.bottom) / 2, bottom: webview.y + box.bottom + below });
    }
    await key("p", "KeyP", 80, process.platform === "darwin" ? 4 : CONTROL);
    await waitFor(() => workbench("document.activeElement?.matches('.quick-input-widget input.input')"), "the file list");
    await wb.send("Input.insertText", { text: "stock.json" });
    await sleep(500);
    await key("Enter", "Enter", 13);
    await waitFor(() => workbench("!!document.querySelector('.monaco-editor .squiggly-error')"), "a stock squiggle", 15000);
    await screenshot("stock-squiggle");
    const stock = await redLine(await workbench("(()=>{const box=document.querySelector('.monaco-editor .squiggly-error').getBoundingClientRect();return {left:box.left,right:box.right,top:box.bottom-8,bottom:box.bottom};})()"));
    for (const [place, line] of Object.entries(lines)) assert.ok(Math.abs(line.top - stock.top) <= 0.5 && Math.abs(line.bottom - stock.bottom) <= 0.5, `${place}: the line is where the stock one is: ${JSON.stringify({ line, stock })}`);
    return { stock, ...lines };
  });

  await writeFile(path.join(qa, "proofing-results.json"), JSON.stringify(checks, null, 2));
  const failed = checks.filter(each => !each.pass);
  console.log(`${checks.length - failed.length} of ${checks.length} proofing checks passed.`);
  if (failed.length) process.exitCode = 1;
} finally {
  if (wb) void evaluate(wb, "window.close()").catch(() => {});
  await sleep(300);
  for (const socket of sockets) socket.close();
  await stopWindow(child);
}
