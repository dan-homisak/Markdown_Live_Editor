// Wikilinks in a workspace folder, in a real, isolated VS Code window.
// Run `npm run compile` first. The folder is written into a temporary profile.
//
// Every section starts from the Home note and is reported on its own. The
// folder is compared with what was written at the end: following links,
// dimming missing ones and listing the folder must create and change nothing.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "undici";
import { edhLaunchFlags, edhSettings, resolveEdhExecutable } from "./edh-isolation.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const qa = path.join(repo, "qa");
const profile = await mkdtemp(path.join(os.tmpdir(), "mlrt-wikilink-"));
const vault = path.join(profile, "vault");
const user = path.join(profile, "User"), extensions = path.join(profile, "extensions");
const port = await new Promise((resolve, reject) => {
  const server = createServer(); server.once("error", reject);
  server.listen(0, "127.0.0.1", () => { const address = server.address(); server.close(() => resolve(address.port)); });
});

const filler = (label, count) => Array.from({ length: count }, (_, index) => `${label} line ${index + 1}.`).join("\n\n");
const home = [
  "# Home", "",
  "Existing: [[Alpha]] and [[deep note|Deep alias]] and [[Plan#Milestones]].", "",
  "Missing: [[Ghost]] and [[Ghost#Section|aliased ghost]].", "",
  "Same note: [[#Far heading]].", "",
  "Standard: [standard link](notes/Deep%20Note.md).", "",
  "Duplicate: [[Beta]].", "",
  "Text file: [data file](data.txt).", "",
  "Draft: [[Draft]].", "",
  filler("Home", 60), "",
  "## Far heading", "", "After the far heading.", "", filler("Tail", 40), "",
].join("\n");
const plan = [
  "# Plan", "", "Root wins: [[Alpha]].", "", filler("Plan", 60), "",
  "## Milestones", "", "Milestone text.", "", filler("More", 40), "",
].join("\n");
const draft = ["---", "title: Draft", "---", "# Draft", "", "Write here:"].join("\n");
const files = {
  "Home.md": home,
  "Alpha.md": "# Alpha at the root\n",
  "projects/Alpha.md": "# Alpha in projects\n",
  "projects/Plan.md": plan,
  "projects/Beta.md": "# Beta in projects\n\nTagged #project #reading\n",
  "archive/Beta.md": "# Beta in archive\n",
  "notes/Deep Note.md": "# Deep note\n",
  "data.txt": "plain data\n",
  // Suggestions are typed into the draft, which is never saved.
  "Draft.md": draft,
  "Tagged.md": "---\naliases: [Roadmap]\ntags: [project, reading]\n---\nInline #work/draft\n",
};
const settings = { ...edhSettings,
  "workbench.startupEditor": "none", "window.restoreWindows": "none", "security.workspace.trust.enabled": false,
  "editor.wordWrap": "on", "editor.fontFamily": "Consolas, 'Courier New', monospace", "editor.fontSize": 14 };
await Promise.all([mkdir(qa, { recursive: true }), mkdir(user, { recursive: true }), mkdir(extensions, { recursive: true })]);
for (const [name, text] of Object.entries(files)) {
  await mkdir(path.dirname(path.join(vault, name)), { recursive: true });
  await writeFile(path.join(vault, name), text);
}
await writeFile(path.join(user, "settings.json"), JSON.stringify(settings, null, 2));

/** Every file under the folder with its text, to show nothing was written. */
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
  "--skip-release-notes", "--skip-welcome", vault, path.join(vault, "Home.md")], { stdio: "ignore", env, windowsHide: true });

const sockets = new Set(), checks = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(probe, label, timeout = 15000) {
  let last;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { last = await probe(); if (last) return last; } catch (error) { last = String(error); }
    await sleep(100);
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
const rootCode = `const roots=[document,...Array.from(document.querySelectorAll('iframe')).map(frame=>{try{return frame.contentDocument;}catch{return null;}}).filter(Boolean)];const root=roots.find(doc=>doc.defaultView.__MLRT_EDITOR_VIEW__);if(!root)return null;const win=root.defaultView,view=win.__MLRT_EDITOR_VIEW__;`;
let wb, live;
const liveClients = new Map();
const liveEval = body => evaluate(live, `(()=>{${rootCode}${body}})()`);
const workbench = expression => evaluate(wb, expression);
async function key(key, code, vk, modifiers = 0) {
  await wb.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
  await wb.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(100);
}
async function palette(title) {
  await key("F1", "F1", 112); await sleep(180); await wb.send("Input.insertText", { text: title });
  await waitFor(() => workbench(`Array.from(document.querySelectorAll('.quick-input-list .monaco-list-row')).some(row=>row.textContent.includes(${JSON.stringify(title)}))`), `palette command ${title}`, 20000);
  await key("Enter", "Enter", 13); await sleep(450);
}
async function screenshot(name) {
  const shot = await wb.send("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(qa, `wikilink-${name}.png`), Buffer.from(shot.data, "base64"));
}
const tabs = () => workbench("Array.from(document.querySelectorAll('.tabs-container .tab')).map(tab=>tab.textContent)");
const activeTab = () => workbench("document.querySelector('.tabs-container .tab.active')?.textContent ?? ''");
const pickerOpen = () => workbench("(()=>{const widget=document.querySelector('.quick-input-widget');return !!widget&&getComputedStyle(widget).display!=='none';})()");

/** The live editor whose document starts with `prefix`, once its tab is the active one. */
async function liveShowing(prefix, tabName) {
  await waitFor(async () => (await activeTab()).includes(tabName), `active tab ${tabName}`);
  live = await waitFor(async () => {
    const listed = (await targets()).filter(item => item.type !== "service_worker" && /vscode-webview/.test(item.url) && item.webSocketDebuggerUrl);
    for (const [id, client] of liveClients) {
      if (!listed.some(item => item.id === id)) { client.socket.close(); liveClients.delete(id); }
    }
    for (const item of listed) {
      let client = liveClients.get(item.id);
      if (!client) { client = await connect(item.webSocketDebuggerUrl); liveClients.set(item.id, client); }
      try {
        if (await evaluate(client, `(()=>{${rootCode}return view.state.doc.sliceString(0,${prefix.length})===${JSON.stringify(prefix)};})()`)) return client;
      } catch { /* a webview that is starting or closing has no editor yet */ }
    }
    return null;
  }, `a live editor holding ${JSON.stringify(prefix)}`);
  await sleep(350);
  return live;
}
async function showTab(name) {
  const point = await workbench(`(()=>{const tab=Array.from(document.querySelectorAll('.tabs-container .tab')).find(each=>each.textContent.includes(${JSON.stringify(name)}));if(!tab)return null;const box=tab.getBoundingClientRect();return {x:box.left+Math.min(40,box.width/2),y:box.top+box.height/2};})()`);
  assert(point, `no tab named ${name}`);
  await wb.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...point });
  await wb.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...point });
}
async function select(position) {
  await liveEval(`view.dispatch({selection:{anchor:${position}},scrollIntoView:true});view.focus();return true;`);
  await sleep(250);
}
/** Back to the Home note with the caret on its title, away from every link. */
async function goHome() {
  await key("Escape", "Escape", 27);
  await showTab("Home.md");
  await liveShowing("# Home", "Home.md");
  await select(0);
  await liveEval("view.scrollDOM.scrollTop=0;return true;");
  await sleep(200);
}
/** A plain click on the rendered text at a source position. */
async function click(position) {
  const point = await liveEval(`const at=view.domAtPos(${position});const range=root.createRange();range.setStart(at.node,at.offset);range.setEnd(at.node,at.offset+1);const box=range.getBoundingClientRect();const frame=Array.from(document.querySelectorAll('iframe')).find(each=>each.contentDocument===root)?.getBoundingClientRect();return {x:box.left+box.width/2+(frame?.left??0),y:box.top+box.height/2+(frame?.top??0)};`);
  await live.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...point });
  await live.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...point });
}
/** Runs the link command with the caret inside the link at `needle`. */
async function follow(source, needle) {
  await select(source.indexOf(needle) + 3);
  await palette("Markdown Live Editor: Open Markdown Link at Caret");
}
/** The text of the line under the caret and of the line at the top of the view. */
const where = () => liveEval(`const top=view.scrollDOM.getBoundingClientRect().top;const block=view.lineBlockAtHeight(Math.max(0,top-view.documentTop)+2);return {caret:view.state.doc.lineAt(view.state.selection.main.head).text,top:view.state.doc.lineAt(block.from).text,scrollTop:Math.round(view.scrollDOM.scrollTop)};`);
const dimmed = () => liveEval("return Array.from(root.querySelectorAll('.mlrt-markdown-link-unresolved')).map(element=>element.textContent).join('|');");
/** A key pressed in the live editor itself. */
async function liveKey(key, code, vk) {
  await live.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk });
  await live.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
  await sleep(120);
}
/** Text typed into the live editor, one piece at a time. */
async function typeText(...pieces) {
  for (const text of pieces) { await live.send("Input.insertText", { text }); await sleep(120); }
}
/** The document with `‸` at the caret. */
const marked = () => liveEval("const text=view.state.doc.toString(),head=view.state.selection.main.head;return text.slice(0,head)+'‸'+text.slice(head);");
/** The open suggestion list: its style, its rows and which row is chosen. */
const suggestions = () => liveEval(`const tip=root.querySelector('.cm-tooltip-autocomplete');if(!tip)return null;
  const rows=Array.from(tip.querySelectorAll('li'));
  return {widget:tip.classList.contains('mlrt-suggest-widget')?'suggest':tip.classList.contains('mlrt-property-suggestions')?'properties':'other',
    disabled:tip.classList.contains('cm-tooltip-autocomplete-disabled'),
    labels:rows.map(row=>row.querySelector('.cm-completionLabel')?.textContent??''),
    details:rows.map(row=>row.querySelector('.cm-completionDetail')?.textContent??''),
    matched:rows.map(row=>Array.from(row.querySelectorAll('.cm-completionMatchedText')).map(each=>each.textContent).join('')),
    selected:rows.findIndex(row=>row.hasAttribute('aria-selected'))};`);
/** Waits for a list whose state passes `test`. */
const listShowing = (test, label) => waitFor(async () => { const list = await suggestions(); return list && !list.disabled && test(list) ? list : null; }, label);
/** The draft, freshly opened from Home, with the caret at its end. */
async function openDraft() {
  await goHome();
  await follow(home, "[[Draft]]");
  await liveShowing("---\ntitle: Draft", "Draft.md");
  await liveEval("view.dispatch({selection:{anchor:view.state.doc.length},scrollIntoView:true});view.focus();return true;");
  await sleep(250);
}
// `--case=<part of a name>[,<another>]` runs the sections whose name contains one of the parts.
const caseFilter = process.argv.find(argument => argument.startsWith("--case="))?.slice(7).split(",");
async function check(name, action) {
  if (caseFilter && !caseFilter.some(part => name.includes(part))) return;
  try { const detail = await action(); checks.push({ name, pass: true, detail }); console.log(`PASS ${name}`, JSON.stringify(detail ?? {})); }
  catch (error) {
    checks.push({ name, pass: false, error: String(error) }); console.error(`FAIL ${name}: ${error}`);
    await screenshot(`failure-${checks.length}`).catch(() => {});
  }
}

try {
  console.log(`Wikilink EDH port ${port}; profile ${profile}`);
  const before = await snapshot();
  const target = await waitFor(async () => (await targets()).find(item => item.type === "page" && /workbench\.html/.test(item.url)), "workbench", 60000);
  wb = await connect(target.webSocketDebuggerUrl); await wb.send("Page.enable"); await sleep(1800);
  await key("Escape", "Escape", 27);
  await waitFor(() => workbench("!!document.querySelector('.monaco-editor .view-lines .view-line')"), "stock editor", 30000);
  await palette("Markdown Live Editor: Toggle Markdown Live Editor");
  await liveShowing("# Home", "Home.md");
  await select(0);
  // Home keeps its tab whatever a followed link does to preview tabs.
  await palette("View: Keep Editor");

  await check("a wikilink to a note that does not exist is dimmed, and no other link is", async () => {
    await goHome();
    const text = await waitFor(async () => { const value = await dimmed(); return value.includes("Ghost") && value.includes("aliased ghost") ? value : null; }, "missing links dimmed");
    for (const resolved of ["Alpha", "Deep alias", "Plan#Milestones", "Far heading", "standard link", "Beta"]) {
      assert(!text.includes(resolved), `${resolved} must not be dimmed: ${text}`);
    }
    const styles = await liveEval(`const style=element=>win.getComputedStyle(element);const missing=root.querySelector('.mlrt-markdown-link-unresolved');const links=Array.from(root.querySelectorAll('.mlrt-markdown-role-link'));const found=links.find(element=>element.textContent.includes('Alpha'));const opacityAround=element=>{let value=1;for(let each=element;each&&each!==view.contentDOM;each=each.parentElement)value*=Number(style(each).opacity);return value;};return {missing:Number(style(missing).opacity),found:opacityAround(found),sameLineHeight:Math.abs(missing.closest('.cm-line').getBoundingClientRect().height-found.closest('.cm-line').getBoundingClientRect().height)};`);
    assert.equal(styles.missing, 0.7); assert.equal(styles.found, 1);
    assert(styles.sameLineHeight < 0.01, "dimming does not change a line's height");
    await screenshot("dimmed");
    return { dimmed: text, ...styles };
  });

  await check("creating the note lights the link, and deleting it dims the link again", async () => {
    await goHome();
    await waitFor(async () => (await dimmed()).includes("Ghost"), "dimmed before the note exists");
    await writeFile(path.join(vault, "Ghost.md"), "# Ghost\n");
    try {
      await waitFor(async () => (await dimmed()) === "", "no link dimmed once Ghost.md exists", 20000);
    } finally { await rm(path.join(vault, "Ghost.md"), { force: true }); }
    await waitFor(async () => (await dimmed()).includes("aliased ghost"), "dimmed again after the note is deleted", 20000);
    return { created: true, deleted: true };
  });

  await check("a file created elsewhere leaves the dimmed links dimmed the whole time", async () => {
    await goHome();
    const expected = await waitFor(async () => { const value = await dimmed(); return value.includes("aliased ghost") ? value : null; }, "missing links dimmed");
    // Every state the document's DOM passes through is recorded, so a link
    // that lights up between the notice and the new answer is seen.
    await liveEval(`win.__MLRT_DIM_LOG=[];win.__MLRT_NOTICES=0;win.__MLRT_ANSWERS=0;
      const sample=()=>win.__MLRT_DIM_LOG.push(Array.from(root.querySelectorAll('.mlrt-markdown-link-unresolved')).map(element=>element.textContent).join('|'));
      win.__MLRT_DIM_OBSERVER=new win.MutationObserver(sample);
      win.__MLRT_DIM_OBSERVER.observe(view.contentDOM,{subtree:true,childList:true,attributes:true,attributeFilter:['class']});
      win.addEventListener('message',event=>{if(event.data?.type==='wikiLinksChanged')win.__MLRT_NOTICES++;else if(event.data?.type==='wikiLinkStatus'&&win.__MLRT_NOTICES)win.__MLRT_ANSWERS++;});
      sample();return true;`);
    await writeFile(path.join(vault, "Unrelated.md"), "# Unrelated\n");
    let log;
    try {
      await waitFor(() => liveEval("return win.__MLRT_NOTICES>0&&win.__MLRT_ANSWERS>0;"), "the editor was told the folder changed and asked again", 20000);
      await sleep(400);
      log = await liveEval("win.__MLRT_DIM_OBSERVER.disconnect();return {states:win.__MLRT_DIM_LOG,notices:win.__MLRT_NOTICES,answers:win.__MLRT_ANSWERS};");
    } finally { await rm(path.join(vault, "Unrelated.md"), { force: true }); }
    assert(log.states.every(state => state === expected), `a dimmed link changed in between: ${JSON.stringify([...new Set(log.states)])}`);
    // Let the deletion's own notice and answer pass before the next section.
    await sleep(1500);
    return { statesSeen: log.states.length, notices: log.notices, answers: log.answers };
  });

  await check("a plain click on a link to a heading of the same note moves the caret there", async () => {
    await goHome();
    await click(home.indexOf("Far heading") + 2);
    const position = await waitFor(async () => { const value = await where(); return value.caret === "## Far heading" && value.top === "## Far heading" ? value : null; }, "caret and view at the far heading");
    assert.deepEqual(await tabs(), [await activeTab()], "no other editor opened");
    assert((await activeTab()).includes("Home.md"));
    assert.equal(await liveEval("return view.state.doc.toString();"), home, "the document is unchanged");
    await screenshot("same-note-heading");
    return position;
  });

  await check("a note opens in the live editor at the heading the link names", async () => {
    await goHome();
    await follow(home, "[[Plan#Milestones]]");
    await liveShowing("# Plan", "Plan.md");
    const position = await waitFor(async () => { const value = await where(); return value.caret === "## Milestones" && value.top === "## Milestones" ? value : null; }, "caret and view at Milestones");
    assert.equal((await tabs()).filter(tab => tab.includes("Plan.md")).length, 1, "one editor for the note");
    await screenshot("opened-at-heading");
    // Reported, not required: whether the opened editor has the keyboard.
    return { ...position, editorHasFocus: await liveEval("return view.hasFocus;") };
  });

  await check("the note at the folder's root wins over the one beside the linking note", async () => {
    await goHome();
    await follow(home, "[[Plan#Milestones]]");
    await liveShowing("# Plan", "Plan.md");
    await follow(plan, "[[Alpha]]");
    await liveShowing("# Alpha at the root", "Alpha.md");
    assert.equal(await pickerOpen(), false);
    return { opened: await liveEval("return view.state.doc.toString();") };
  });

  await check("two notes of one name open one of them by rule, with no question asked", async () => {
    await goHome();
    await follow(home, "[[Beta]]");
    await liveShowing("# Beta in archive", "Beta.md");
    assert.equal(await pickerOpen(), false, "no picker");
    return { opened: await liveEval("return view.state.doc.toString();") };
  });

  await check("a note that is already open is shown again at the heading", async () => {
    await goHome();
    await follow(home, "[[Plan#Milestones]]");
    await liveShowing("# Plan", "Plan.md");
    await select(0);
    await liveEval("view.scrollDOM.scrollTop=0;return true;");
    assert.equal((await where()).caret, "# Plan");
    await goHome();
    await click(home.indexOf("Plan#Milestones") + 2);
    await liveShowing("# Plan", "Plan.md");
    const position = await waitFor(async () => { const value = await where(); return value.caret === "## Milestones" && value.top === "## Milestones" ? value : null; }, "the open note moved to Milestones");
    assert.equal((await tabs()).filter(tab => tab.includes("Plan.md")).length, 1, "the open editor was reused");
    return position;
  });

  await check("an ordinary Markdown link to a note that is not open opens it in the live editor", async () => {
    await goHome();
    assert.equal((await tabs()).some(tab => tab.includes("Deep Note.md")), false, "the note is not open yet");
    await click(home.indexOf("standard link") + 2);
    await liveShowing("# Deep note", "Deep Note.md");
    assert.equal((await tabs()).filter(tab => tab.includes("Deep Note.md")).length, 1);
    // Reported, not required: which tabs the followed links left open.
    return { tabs: await tabs() };
  });

  await check("a link to a file that is not Markdown opens the ordinary editor, and the note it was followed from still answers", async () => {
    // The file replaces a preview tab that holds a live editor. Opening over
    // such a tab is what once left the linking note's queue waiting for ever.
    await goHome();
    await follow(home, "[[Plan#Milestones]]");
    await liveShowing("# Plan", "Plan.md");
    await goHome();
    await click(home.indexOf("data file") + 2);
    await waitFor(async () => (await activeTab()).includes("data.txt"), "the text file's tab");
    assert(await workbench("!!document.querySelector('.monaco-editor .view-lines .view-line')"), "it opened in the ordinary editor");
    await goHome();
    await click(home.indexOf("Far heading") + 2);
    const position = await waitFor(async () => { const value = await where(); return value.caret === "## Far heading" ? value : null; }, "the linking note still follows a link");
    return { ...position, tabs: await tabs() };
  });

  await check("a missing note is reported and not created", async () => {
    await goHome();
    const tabsBefore = await tabs();
    await follow(home, "[[Ghost]]");
    // A toast is drawn on an animation frame, and a window that another one
    // covers draws none; VS Code then shows the text in the status bar. Either is the report.
    const message = await waitFor(() => workbench("(()=>{for(const element of document.querySelectorAll('.notifications-toasts, .notifications-center, .statusbar')){const at=element.textContent.indexOf('The note');if(at>=0&&element.textContent.includes('was not found'))return element.textContent.slice(at,at+90);}return null;})()"), "the not-found report");
    assert(message.includes("Ghost"), message);
    assert.deepEqual(await tabs(), tabsBefore, "nothing opened");
    assert.equal(existsSync(path.join(vault, "Ghost.md")), false, "the note was not created");
    await key("Escape", "Escape", 27);
    return { message };
  });

  // Measured from the stock suggest widget in this window, and compared with the live editor's below.
  let stockSuggest = null;
  await check("the stock suggest widget, measured for comparison", async () => {
    await goHome();
    await click(home.indexOf("data file") + 2);
    await waitFor(async () => (await activeTab()).includes("data.txt"), "the text file's tab");
    await sleep(400);
    // Click at the end of the first line: the stock editor takes focus as a user gives it.
    const end = await workbench("(()=>{const line=document.querySelector('.editor-instance .view-lines .view-line');if(!line)return null;const box=line.querySelector('span').getBoundingClientRect();return {x:box.right+30,y:box.top+box.height/2};})()");
    assert(end, "the stock editor's first line");
    await wb.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...end });
    await wb.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...end });
    await sleep(250);
    await key("End", "End", 35, 0);
    await wb.send("Input.insertText", { text: " pl" }); await sleep(200);
    await key(" ", "Space", 32, 2);
    stockSuggest = await waitFor(() => workbench(`(()=>{const widget=document.querySelector('.editor-instance .suggest-widget.visible');const row=widget?.querySelector('.monaco-list-row.focused');if(!row)return null;
      const style=element=>getComputedStyle(element);const label=row.querySelector('.label-name')??row.querySelector('.monaco-icon-label');const icon=row.querySelector('.suggest-icon');
      // Monaco writes spaces as no-break spaces. The typed word is the last text of the first line.
      const line=document.querySelector('.editor-instance .view-lines .view-line');const walker=line&&document.createTreeWalker(line,NodeFilter.SHOW_TEXT);
      let node=null;for(let each=walker?.nextNode();each;each=walker.nextNode())if(each.textContent.replace(/\s+$/u,''))node=each;
      let word=null;if(node){const text=node.textContent.replace(/\s+$/u,''),range=document.createRange();range.setStart(node,text.length-2);range.setEnd(node,text.length-1);word=range.getBoundingClientRect().left;}
      const cursor=document.querySelector('.editor-instance .cursors-layer .cursor')?.getBoundingClientRect().left??null;
      const box=widget.getBoundingClientRect(),rowBox=row.getBoundingClientRect(),labelBox=label.getBoundingClientRect();
      return {background:style(widget).backgroundColor,border:style(widget).borderTopColor,radius:style(widget).borderTopLeftRadius,
        selected:style(row).backgroundColor,outline:style(row).outlineStyle+' '+style(row).outlineColor,rowHeight:rowBox.height,
        font:style(label).fontFamily,fontSize:style(label).fontSize,iconWidth:icon?.getBoundingClientRect().width??null,
        labelFromWidget:Math.round((labelBox.left-box.left)*10)/10,labelFromWord:word===null?null:Math.round((labelBox.left-word)*10)/10,
        widgetFromCaret:cursor===null?null:Math.round((box.left-cursor)*10)/10,widgetFromWord:word===null?null:Math.round((box.left-word)*10)/10,
        rowRadius:style(row).borderTopLeftRadius,rowInset:Math.round((rowBox.left-box.left)*10)/10,rowWidthGap:Math.round((box.width-rowBox.width)*10)/10,
        padding:style(widget).paddingTop+' '+style(widget.querySelector('.monaco-list')??widget).paddingTop,width:box.width};})()`), "the stock suggest widget");
    await screenshot("suggest-stock");
    await key("Escape", "Escape", 27);
    // The text file is left as it was found.
    await palette("File: Revert File");
    await waitFor(async () => !(await workbench("document.querySelector('.tabs-container .tab.active')?.classList.contains('dirty')")), "data.txt reverted");
    return stockSuggest;
  });

  await check("typing [[ adds ]] and lists the folder's notes in the stock suggest widget", async () => {
    await openDraft();
    const before = (await marked()).replace("‸", "");
    await typeText(" See ", "[", "[");
    assert.equal(await marked(), `${before} See [[‸]]`, "the closing brackets arrive with the second [");
    const list = await listShowing(value => value.labels.length > 5, "the note list");
    assert.equal(list.widget, "suggest");
    assert.equal(list.selected, 0, "the first note is chosen");
    for (const name of ["Alpha", "Plan", "Deep Note", "Tagged"]) assert(list.labels.includes(name), `${name} is offered: ${list.labels}`);
    assert(!list.labels.includes("data.txt"), "a text file is not a note");
    // The widget takes the stock suggest widget's colors and the editor's font.
    const style = await liveEval(`const tip=root.querySelector('.cm-tooltip-autocomplete'),row=tip.querySelector('li[aria-selected]');
      const resolve=(name,property)=>{const probe=root.createElement('div');probe.style[property]='var('+name+')';root.body.append(probe);const value=win.getComputedStyle(probe)[property];probe.remove();return value;};
      const line=view.contentDOM.querySelector('.cm-line');
      return {background:win.getComputedStyle(tip).backgroundColor,expectedBackground:resolve('--vscode-editorSuggestWidget-background','backgroundColor'),
        border:win.getComputedStyle(tip).borderTopColor,expectedBorder:resolve('--vscode-editorSuggestWidget-border','borderTopColor'),
        selected:win.getComputedStyle(row).backgroundColor,expectedSelected:resolve('--vscode-editorSuggestWidget-selectedBackground','backgroundColor'),
        font:win.getComputedStyle(row).fontFamily,editorFont:win.getComputedStyle(line).fontFamily,
        fontSize:win.getComputedStyle(row).fontSize,editorFontSize:win.getComputedStyle(line).fontSize,
        rowHeight:row.getBoundingClientRect().height,lineHeight:parseFloat(win.getComputedStyle(line).lineHeight),
        radius:win.getComputedStyle(tip).borderTopLeftRadius,outline:win.getComputedStyle(row).outlineStyle+' '+win.getComputedStyle(row).outlineColor,
        iconWidth:row.querySelector('.mlrt-suggest-icon').getBoundingClientRect().width,width:tip.getBoundingClientRect().width,
        rowRadius:win.getComputedStyle(row).borderTopLeftRadius,
        widgetFromCaret:Math.round((tip.getBoundingClientRect().left-view.coordsAtPos(view.state.selection.main.head).left)*10)/10,
        labelFromWidget:Math.round((row.querySelector('.cm-completionLabel').getBoundingClientRect().left-tip.getBoundingClientRect().left)*10)/10,
        labelFromWord:Math.round((row.querySelector('.cm-completionLabel').getBoundingClientRect().left-view.coordsAtPos(view.state.selection.main.head).left)*10)/10};`);
    assert.equal(style.background, style.expectedBackground);
    assert.equal(style.border, style.expectedBorder);
    assert.equal(style.selected, style.expectedSelected);
    assert.equal(style.font, style.editorFont);
    assert.equal(style.fontSize, style.editorFontSize);
    assert(Math.abs(style.rowHeight - style.lineHeight) < 0.5, `a row is one editor line high: ${style.rowHeight} vs ${style.lineHeight}`);
    await screenshot("suggest-notes");
    if (!stockSuggest) style.parity = "not measured: the stock section did not run";
    else {
      // The same window's stock widget: where its label starts against the typed word, and its row.
      assert(Math.abs(style.labelFromWidget - stockSuggest.labelFromWidget) <= 0.5, `the label's place in the row: ${style.labelFromWidget} vs ${stockSuggest.labelFromWidget}`);
      assert(Math.abs(style.widgetFromCaret - stockSuggest.widgetFromCaret) <= 1, `the widget opens at the caret: ${style.widgetFromCaret} vs ${stockSuggest.widgetFromCaret}`);
      assert.equal(style.radius, stockSuggest.radius);
      assert.equal(style.rowRadius, stockSuggest.rowRadius);
      assert.equal(style.outline, stockSuggest.outline);
      assert(Math.abs(style.rowHeight - stockSuggest.rowHeight) <= 0.5, `row height ${style.rowHeight} vs ${stockSuggest.rowHeight}`);
      assert.equal(style.selected, stockSuggest.selected);
      assert.equal(style.background, stockSuggest.background);
    }
    return { offered: list.labels.length, first: list.labels.slice(0, 4), ...style, stock: stockSuggest };
  });

  await check("typing narrows the list, the arrows move, and Enter writes the note with the caret after ]]", async () => {
    await openDraft();
    const before = (await marked()).replace("‸", "");
    await typeText(" ", "[", "[", "p", "l");
    let list = await listShowing(value => value.labels[0] === "Plan", "Plan first");
    assert.equal(list.details[0], "projects", "the folder is the detail");
    assert.equal(list.matched[0], "Pl", "the typed letters are marked");
    await liveKey("ArrowDown", "ArrowDown", 40);
    list = await listShowing(value => value.selected === 1, "the second row chosen");
    await liveKey("ArrowUp", "ArrowUp", 38);
    await listShowing(value => value.selected === 0, "the first row chosen again");
    await screenshot("suggest-narrowed");
    await liveKey("Enter", "Enter", 13);
    assert.equal(await marked(), `${before} [[Plan]]‸`);
    assert.equal(await suggestions(), null, "the list closed");
    return { labels: list.labels.slice(0, 5) };
  });

  await check("a click chooses a note, and an alias writes [[Note|Alias]]", async () => {
    await openDraft();
    await typeText(" ", "[", "[", "dee");
    await listShowing(value => value.labels[0] === "Deep Note", "Deep Note first");
    const point = await liveEval(`const row=Array.from(root.querySelectorAll('.cm-tooltip-autocomplete li')).find(each=>each.textContent.includes('Deep Note'));const box=row.getBoundingClientRect();return {x:box.left+box.width/3,y:box.top+box.height/2};`);
    await live.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...point });
    await live.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...point });
    await waitFor(async () => (await marked()).endsWith(" [[Deep Note]]‸"), "Deep Note written by a click");
    await typeText(" ", "[", "[", "road");
    const list = await listShowing(value => value.labels[0] === "Roadmap", "the alias first");
    assert.equal(list.details[0], "Tagged");
    await liveKey("Enter", "Enter", 13);
    assert(( await marked()).endsWith(" [[Tagged|Roadmap]]‸"), await marked());
    return { alias: list.labels[0] };
  });

  await check("] steps over the closing brackets, and Backspace in an empty link takes them back", async () => {
    await openDraft();
    const before = (await marked()).replace("‸", "");
    await typeText(" ", "[", "[");
    assert.equal(await marked(), `${before} [[‸]]`);
    await liveKey("Backspace", "Backspace", 8);
    assert.equal(await marked(), `${before} [‸`);
    await typeText("[", "Alpha");
    await listShowing(value => value.labels[0] === "Alpha", "Alpha offered");
    await liveKey("Escape", "Escape", 27);
    assert.equal(await suggestions(), null);
    await typeText("]", "]");
    assert.equal(await marked(), `${before} [[Alpha]]‸`);
    return { text: (await marked()).slice(before.length) };
  });

  await check("a tags property lists the folder's tags; nothing is chosen until an arrow key", async () => {
    await openDraft();
    await liveEval(`const line=view.state.doc.line(2);view.dispatch({selection:{anchor:line.to}});view.focus();return true;`);
    await sleep(250);
    await liveKey("Enter", "Enter", 13);
    const keys = await listShowing(value => value.labels.includes("tags"), "the property names");
    assert.equal(keys.widget, "properties", "property names keep their menu");
    assert.equal(keys.labels[keys.selected], "tags");
    await liveKey("Enter", "Enter", 13);
    let list = await listShowing(value => value.widget === "suggest" && value.labels.length > 0, "the tag list");
    assert.deepEqual(list.labels, ["project", "reading", "work/draft"], "most used first");
    assert.equal(list.selected, -1, "Enter would still end the list");
    assert.equal((await marked()).split("\n").slice(0, 4).join("\n"), "---\ntitle: Draft\ntags:\n  - ‸");
    await screenshot("suggest-tags");
    await liveKey("ArrowDown", "ArrowDown", 40);
    await listShowing(value => value.selected === 0, "the first tag chosen");
    await liveKey("Enter", "Enter", 13);
    await liveKey("Enter", "Enter", 13);
    list = await listShowing(value => value.widget === "suggest" && value.labels.length > 0, "the tag list for the next item");
    assert.deepEqual(list.labels, ["reading", "work/draft"], "a listed tag is not offered again");
    await typeText("dr");
    list = await listShowing(value => value.labels.length === 1 && value.selected === 0, "work/draft alone");
    assert.equal(list.labels[0], "work/draft");
    await liveKey("Enter", "Enter", 13);
    assert.equal((await marked()).split("\n").slice(0, 6).join("\n"), "---\ntitle: Draft\ntags:\n  - project\n  - work/draft‸\n---");
    // A tag typed out in full: one Enter goes on to the next item.
    await liveKey("Enter", "Enter", 13);
    await typeText("reading");
    await listShowing(value => value.labels[0] === "reading" && value.selected === 0, "reading chosen");
    await liveKey("Enter", "Enter", 13);
    const head = (await marked()).split("\n").slice(0, 8).join("\n");
    assert.equal(head, "---\ntitle: Draft\ntags:\n  - project\n  - work/draft\n  - reading\n  - ‸\n---");
    await liveKey("Escape", "Escape", 27);
    return { head };
  });

  await check("the folder holds exactly the files it started with, unchanged", async () => {
    assert.deepEqual(await snapshot(), before);
    return { files: Object.keys(before).length };
  });

  await writeFile(path.join(qa, "wikilink-results.json"), JSON.stringify(checks, null, 2));
  const failed = checks.filter(each => !each.pass);
  console.log(`${checks.length - failed.length} of ${checks.length} wikilink checks passed.`);
  if (failed.length) process.exitCode = 1;
} finally {
  if (wb) void evaluate(wb, "window.close()").catch(() => {});
  await sleep(300);
  for (const socket of sockets) socket.close();
  child.kill();
}
