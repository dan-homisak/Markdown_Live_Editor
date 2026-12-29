#!/usr/bin/env node
// Integrated rendering checks in one isolated VS Code workbench.
// Run `npm run compile` first. Fixtures and target links live in the temp profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "undici";
import { edhLaunchFlags, edhSettings, resolveEdhExecutable } from "./edh-isolation.mjs";

// The stock editor's default for a 14 px font, rounded to whole pixels as it does.
const stockLineHeight = Math.round(14 * (process.platform === "darwin" ? 1.5 : 1.35));
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const qa = path.join(repo, "qa");
const codeOnly = process.argv.includes("--code-only");
const propertiesOnly = process.argv.includes("--properties-only");
const theme = process.argv.find(arg => arg.startsWith("--theme="))?.slice(8) || "Default Dark Modern";
const themeSuffix = theme === "Default Dark Modern" ? "" : "-" + theme.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const scrollOnly = process.argv.includes("--scroll-only");
const fenceNavigationOnly = process.argv.includes("--fence-navigation-only");
const selectionBackgroundOnly = process.argv.includes("--selection-background-only");
const livePreviewOnly = fenceNavigationOnly || selectionBackgroundOnly || process.argv.includes("--live-preview-only");
const nestedGuideOnly = process.argv.includes("--nested-guide-only");
const listsOnly = process.argv.includes("--lists-only");
const interactionBugsOnly = process.argv.includes("--interaction-bugs-only");
const largeListMetrics = listsOnly && process.argv.includes("--large-metrics");
const measureDiagnostic = process.argv.includes("--measure-diagnostic-only");
const paintOnly = process.argv.includes("--paint-only") || measureDiagnostic;
const paintMetrics = paintOnly || process.argv.includes("--paint");
const profile = await mkdtemp(path.join(os.tmpdir(), "mlrt-release-edh-"));
const user = path.join(profile, "User"), extensions = path.join(profile, "extensions");
const fixture = path.join(profile, "MarkdownRelease.md");
// Avoid reconnecting to a stale renderer from earlier isolated QA windows.
const port = await new Promise((resolve, reject) => {
  const server = createServer(); server.once("error", reject);
  server.listen(0, "127.0.0.1", () => { const address = server.address(); server.close(() => resolve(address.port)); });
});
const text = [
  "---", "title: Release fixture", "enabled: true", "count: 12", "# metadata comment", "---", "",
  '## **Important** [deployment](./LinkedTarget.md "title") `settings` ##',
  "Setext *heading*", "===", "",
  "Plain **bold**, *italic*, ***both***, ~~strike *nested*~~ and `  exact  `.",
  'Literal <span title="safe" data-markdown-source="literal">**prose**</span> <!-- source comment -->',
  '[Local target](./LinkedTarget.md) [Unsupported](command:workbench.action.closeWindow)',
  '![Source image](https://example.invalid/never-fetch.png) <https://example.com> [Reference][ref]',
  '[ref]: ./LinkedTarget.md "Reference title"', '~~[struck link](./LinkedTarget.md)~~', "",
  "- [ ] Editable task", "- Resting bullet", "",
  "> A quote", "> > A nested quote", "> lazy continuation", "",
  "> [!NOTE]", "> A note", "", "> [!TIP]", "> A tip", "", "> [!IMPORTANT]", "> Important", "",
  "> [!WARNING]", "> A warning", "", "> [!CAUTION]", "> A caution", "",
  '```javascript', 'const jsValue = "string";', '', '// javascript comment', '```', "",
  '```typescript', 'const tsValue: number = 12;', '```', "",
  '```json', '{ "jsonKey": true, "count": 12 }', '```', "",
  '```bash', '# shell comment', 'echo "$HOME"', '```', "",
  '```python', 'def python_value():', '    return "value"', '```', "",
  '```yaml', 'yaml_key: "quoted"', 'enabled: true', '```', "",
  '```unknown', '**unknown language stays code**', '```', "",
  '    indented **literal**', "",
  '| **Header** | Content |', '| --- | --- |', '| [link](./LinkedTarget.md) | <b>Table HTML</b> |', "",
  '<div data-markdown-source="block">', '# literal html block', '</div>', "", "End source.", "",
].join("\n");
// Deliberately omit rendering.enabled: this verifies the installed default.
const settings = { ...edhSettings, "markdownLiveRenderTables.debug": true,
  "editor.fontFamily": "Consolas, 'Courier New', monospace", "editor.fontSize": largeListMetrics ? 20 : 14,
  ...(largeListMetrics ? { "editor.lineHeight": 30, "editor.letterSpacing": 1 } : {}),
  "editor.wordWrap": "on", "workbench.startupEditor": "none", "workbench.colorTheme": theme };
await Promise.all([mkdir(qa, { recursive: true }), mkdir(user, { recursive: true }), mkdir(extensions, { recursive: true })]);
await writeFile(fixture, text);
await writeFile(path.join(profile, "LinkedTarget.md"), "# Safe local target\n");
await writeFile(path.join(user, "settings.json"), JSON.stringify(settings, null, 2));
const code = resolveEdhExecutable(repo);
if (!code) throw new Error("VS Code executable not found; set MLRT_CODE_BIN.");
const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" };
for (const key of Object.keys(env)) if (key.startsWith("npm_") || ["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(key)) delete env[key];
const child = spawn(code, [...edhLaunchFlags, `--extensionDevelopmentPath=${repo}`, `--user-data-dir=${profile}`,
  `--extensions-dir=${extensions}`, `--remote-debugging-port=${port}`, "--new-window", "--disable-workspace-trust",
  "--skip-release-notes", "--skip-welcome", fixture], { stdio: ["ignore", "pipe", "pipe"], env, windowsHide: !process.argv.includes('--keep-open') });
let launchOutput = '';
child.stdout.on('data', data => { launchOutput += data; });
child.stderr.on('data', data => { launchOutput += data; });
child.on('error', error => { launchOutput += String(error); });
const clients = [], checks = [];
const report = { profile, port, checks, environment: {}, limitations: [
  "OS IME and an actual screen reader are not exercised by this automated script.",
  "Forced colors uses Chromium emulation, not a changed Windows system theme.",
] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(probe, label, timeout = 12000) {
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
  const socket = new WebSocket(url), pending = new Map(), events = [];
  let id = 0;
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.consoleAPICalled" && ["warning", "error"].includes(message.params?.type))
      events.push({ type: message.params.type, text: message.params.args?.map(arg => arg.value ?? arg.description).join(" "),
        timestamp: message.params.timestamp, stack: message.params.stackTrace?.callFrames?.slice(0, 5) });
    if (message.method === "Runtime.exceptionThrown") events.push({ type: "exception", text: message.params.exceptionDetails?.exception?.description });
    const entry = pending.get(message.id);
    if (entry) { pending.delete(message.id); clearTimeout(entry.timer); message.error ? entry.reject(Error(JSON.stringify(message.error))) : entry.resolve(message.result); }
  });
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  const client = { socket, events, send(method, params = {}) { return new Promise((resolve, reject) => {
    const current = ++id, timer = setTimeout(() => { pending.delete(current); reject(Error(`CDP timeout: ${method}`)); }, 10000);
    pending.set(current, { resolve, reject, timer }); socket.send(JSON.stringify({ id: current, method, params }));
  }); } };
  clients.push(client); await client.send("Runtime.enable"); return client;
}
async function evaluate(client, expression) {
  const value = await client.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || JSON.stringify(value.exceptionDetails));
  return value.result?.value;
}
const rootCode = `const roots=[document,...Array.from(document.querySelectorAll('iframe')).map(frame=>{try{return frame.contentDocument;}catch{return null;}}).filter(Boolean)];const root=roots.find(doc=>doc.defaultView.__MLRT_EDITOR_VIEW__);if(!root)return null;const win=root.defaultView,view=win.__MLRT_EDITOR_VIEW__;`;
let wb, live;
const liveEval = body => evaluate(live, `(()=>{${rootCode}${body}})()`);
async function key(client, key, code, vk, modifiers = 0) {
  await client.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
  await client.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(100);
}
async function palette(title) {
  await key(wb, "F1", "F1", 112); await sleep(180); await wb.send("Input.insertText", { text: title });
  await waitFor(() => evaluate(wb, `Array.from(document.querySelectorAll('.quick-input-list .monaco-list-row')).some(row=>row.textContent.includes(${JSON.stringify(title)}))`), `palette command ${title}`, 20000);
  await key(wb, "Enter", "Enter", 13); await sleep(450);
}
async function reconnectLive() {
  return waitFor(async () => {
    for (const item of (await targets()).filter(item => item.type !== "service_worker" && /vscode-webview/.test(item.url))) {
      if (!item.webSocketDebuggerUrl) continue;
      const client = await connect(item.webSocketDebuggerUrl);
      if (await evaluate(client, `(()=>{${rootCode}return !!view&&!root.hidden;})()`)) return client;
      client.socket.close();
    }
    return null;
  }, "visible live context");
}
async function reopenFixture() {
  // A followed link opens its note in a second live editor. Close that one, so
  // the fixture's is the only live editor there is to reconnect to. A webview
  // that is still loading forwards no keys, so wait for it and use the mouse.
  if (await evaluate(wb, "Array.from(document.querySelectorAll('.tab.active')).some(tab=>tab.textContent.includes('LinkedTarget.md'))")) {
    await waitFor(async () => {
      let mounted = 0;
      for (const item of (await targets()).filter(item => item.type !== "service_worker" && /vscode-webview/.test(item.url))) {
        if (!item.webSocketDebuggerUrl) continue;
        const client = await connect(item.webSocketDebuggerUrl);
        try { if (await evaluate(client, `(()=>{${rootCode}return !!view;})()`)) mounted++; } finally { client.socket.close(); }
      }
      return mounted >= 2;
    }, "the link target's live editor");
    const close = await evaluate(wb, "(()=>{const button=document.querySelector('.tabs-container .tab.active .tab-actions .action-label');if(!button)return null;const box=button.getBoundingClientRect();return {x:box.left+box.width/2,y:box.top+box.height/2};})()");
    assert(close, "the link target's tab has a close button");
    await wb.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...close });
    await wb.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...close });
    await waitFor(() => evaluate(wb, "!Array.from(document.querySelectorAll('.tab')).some(tab=>tab.textContent.includes('LinkedTarget.md'))"), "link target closed");
    await sleep(500);
  }
  await key(wb, "p", "KeyP", 80, process.platform === "darwin" ? 4 : 2);
  await wb.send("Input.insertText", { text: fixture }); await sleep(300); await key(wb, "Enter", "Enter", 13); await sleep(450);
  if (!await evaluate(wb, "!!document.querySelector('iframe')")) {
    await key(wb, "m", "KeyM", 77, process.platform === "darwin" ? 6 : 3); await sleep(700);
  }
  live = await reconnectLive();
}
async function screenshot(name) {
  const shot = await wb.send("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(qa, `edh-markdown-release-${name}${themeSuffix}.png`), Buffer.from(shot.data, "base64"));
}
async function select(position) {
  await liveEval(`view.dispatch({selection:{anchor:${position}},scrollIntoView:true});view.focus();return true;`);
  await sleep(250);
}
async function showSection(position) {
  await select(position);
  await liveEval(`view.scrollDOM.scrollTop=view.lineBlockAt(${position}).top;return true;`);
  await sleep(250);
}
async function sample(position) {
  return liveEval(`const pos=${position},a=view.domAtPos(pos,1),b=view.domAtPos(pos+1,-1),r=root.createRange();r.setStart(a.node,a.offset);r.setEnd(b.node,b.offset);const box=r.getBoundingClientRect(),el=a.node.nodeType===3?a.node.parentElement:a.node,css=win.getComputedStyle(el),line=el.closest('.cm-line');return {position:pos,text:r.toString(),classes:el.className,line:line?.textContent,lineClasses:line?.className,fontSize:css.fontSize,fontFamily:css.fontFamily,lineHeight:css.lineHeight,fontWeight:css.fontWeight,fontStyle:css.fontStyle,color:css.color,background:css.backgroundColor,decoration:css.textDecorationLine,x:box.x,y:box.y,height:box.height};`);
}
async function check(name, action) {
  const caseFilter = process.argv.find(arg => arg.startsWith('--case='))?.slice(7);
  if (caseFilter && !name.includes(caseFilter)) return;
  if (interactionBugsOnly && !name.startsWith("interaction bugs:")) return;
  if (selectionBackgroundOnly && !name.startsWith("live preview: selections preserve block backgrounds")) return;
  if (propertiesOnly && !name.startsWith("properties:")) return;
  if (listsOnly && !name.startsWith("list structure:")) return;
  if (scrollOnly && !name.startsWith("scroll rendering:")) return;
  if (fenceNavigationOnly && !name.startsWith("live preview: arrows enter")) return;
  if (livePreviewOnly && !name.startsWith("live preview:")) return;
  if (nestedGuideOnly && !name.startsWith("nested quote and alert")) return;
  if (measureDiagnostic && !name.startsWith("actual rendered performance")) return;
  if (codeOnly && !name.startsWith("all bundled code")) return;
  if (paintOnly && !/^(forced-colors|actual code token|actual rendered performance)/.test(name)) return;
  try { const detail = await action(); checks.push({ name, pass: true, detail }); console.log(`PASS ${name}`, JSON.stringify(detail ?? {})); }
  catch (error) {
    checks.push({ name, pass: false, error: String(error) }); console.error(`FAIL ${name}: ${error}`);
    // A check that failed midway can leave unsaved edits behind. A dirty document does not
    // reload when the next check writes its fixture, so that check would time out for a reason
    // that has nothing to do with it. Return to the saved file before going on.
    try { await palette("File: Revert File"); await sleep(400); }
    catch (revertError) { console.error(`could not revert after ${name}: ${revertError}`); }
  }
}
async function writeSettings(extra = {}) {
  await writeFile(path.join(user, "settings.json"), JSON.stringify({ ...settings, ...extra }, null, 2)); await sleep(700);
}
async function writeFixture(source) {
  await writeFile(fixture, source);
  await waitFor(async () => liveEval(`return view.state.doc.toString()===${JSON.stringify(source)};`), "host fixture reload");
  await sleep(250);
}

try {
  console.log(`Release EDH port ${port}; profile ${profile}`);
  const target = await waitFor(async () => (await targets()).find(item => item.type === "page" && /workbench\.html/.test(item.url)), "workbench", 60000);
  wb = await connect(target.webSocketDebuggerUrl); await wb.send("Page.enable"); await sleep(1800);
  // First-run prompts, if present, are dismissed before measurements.
  await key(wb, "Escape", "Escape", 27);
  assert(await evaluate(wb, "!!document.querySelector('.view-lines')"), "stock Monaco must be active");
  report.environment.stock = await evaluate(wb, "(()=>{const el=document.querySelector('.view-lines'),css=getComputedStyle(el);return {font:css.fontFamily,fontSize:css.fontSize,lineHeight:css.lineHeight,dpr:devicePixelRatio,width:innerWidth,height:innerHeight};})()");
  await screenshot("stock");
  await palette("Markdown Live Editor: Toggle Markdown Live Editor");
  await waitFor(() => evaluate(wb, "!!document.querySelector('iframe')"), "live editor activation", 20000);
  live = await waitFor(async () => {
    for (const item of (await targets()).filter(item => item.type !== "service_worker" && /vscode-webview/.test(item.url))) {
      if (!item.webSocketDebuggerUrl) continue;
      const client = await connect(item.webSocketDebuggerUrl);
      if (await evaluate(client, `(()=>{${rootCode}return !!view;})()`)) return client;
      client.socket.close();
    }
    return null;
  }, "live context");
  await liveEval("win.__MLRT_RELEASE_MESSAGES=[];win.addEventListener('message',event=>win.__MLRT_RELEASE_MESSAGES.push(event.data));return true;");
  await select(0);
  await waitFor(async () => liveEval("return !!root.querySelector('.mlrt-markdown-role-heading')&&!!root.querySelector('.mlrt-markdown-block-frontmatter,.mlrt-preview-properties');"), "default-enabled semantic presentation");
  await screenshot("readable");

  if (propertiesOnly) {
    const { runPropertyChecks } = await import('./edh-property-cases.mjs');
    await runPropertyChecks({ check, liveEval, select, screenshot, writeFixture, writeSettings, waitFor, sleep,
      send: (method, params) => live.send(method, params), key: (...args) => key(live, ...args) });
    await writeFixture(text); await select(0);
  }

  if (listsOnly) {
    const { runListStructureChecks } = await import('./edh-list-structure-cases.mjs');
    await runListStructureChecks({ check, liveEval, select, screenshot, writeFixture, sleep,
      send: (method, params) => live.send(method, params), key: (...args) => key(live, ...args) });
    await writeFixture(text);
  }

  if (interactionBugsOnly) {
    const { runInteractionBugChecks } = await import('./edh-interaction-bug-cases.mjs');
    await runInteractionBugChecks({ check, liveEval, select, screenshot, writeFixture, writeSettings, palette, sleep, waitFor,
      send: (method, params) => live.send(method, params), key: (...args) => key(live, ...args),
      workbench: expression => evaluate(wb, expression) });
    await writeFixture(text);
  }

  if (livePreviewOnly) {
    const { runLivePreviewChecks } = await import('./edh-live-preview-cases.mjs');
    await runLivePreviewChecks({ check, liveEval, select, screenshot, writeFixture, writeSettings, waitFor, sleep, palette,
      send: (method, params) => live.send(method, params), key: (...args) => key(live, ...args),
      workbench: expression => evaluate(wb, expression), reopenFixture, text, repo });
  }

  await check("default-enabled literal source, parser frontmatter, HTML and image isolation", async () => {
    const data = await liveEval("return {source:view.state.doc.toString(),enabled:win.__MLRT_EDITOR_OPTIONS__?.markdownRendering?.enabled,frontmatter:root.querySelectorAll('.mlrt-markdown-block-frontmatter').length,htmlMounted:root.querySelectorAll('[data-markdown-source]').length,remoteImages:root.querySelectorAll('img[src*=\"never-fetch\"]').length};");
    assert.equal(data.source, text); assert.equal(data.enabled, true); assert.equal(data.frontmatter, 6); assert.equal(data.htmlMounted, 0); assert.equal(data.remoteImages, 0);
    return { ...data, source: undefined, sourceLength: text.length };
  });
  await check("nested semantic properties keep normal metrics and exact source", async () => {
    const samples = {};
    for (const word of ["Important", "deployment", "settings", "Setext", "heading", "bold", "italic", "both", "nested", "  exact  ", "span", "title=", "prose", "source comment"]) samples[word] = await sample(text.indexOf(word));
    assert.equal(samples.Important.fontWeight, "700"); assert.equal(samples.deployment.fontWeight, "700");
    assert.equal(samples.settings.fontWeight, "400"); assert.equal(samples.settings.fontStyle, "normal");
    assert.equal(samples.heading.fontStyle, "italic"); assert.equal(samples.heading.fontWeight, "700");
    assert.equal(samples.both.fontStyle, "italic"); assert.equal(samples.both.fontWeight, "700");
    assert.equal(samples.nested.fontStyle, "italic"); assert.match(samples.nested.decoration, /line-through/);
    assert.notEqual(samples.deployment.color, samples.settings.color);
    assert.match(samples.span.classes, /role-tag/); assert.match(samples["title="].classes, /role-variable/);
    assert.equal(samples.prose.fontWeight, "700"); assert.match(samples["source comment"].classes, /role-comment/);
    for (const value of Object.values(samples)) { assert.equal(value.fontSize, "14px"); assert.equal(value.lineHeight, `${stockLineHeight}px`); }
    assert.match(samples["  exact  "].line, /  exact  /); assert.match(samples.Important.line, /^## Important/);
    assert.equal(await liveEval("return view.state.doc.toString();"),text);
    return samples;
  });
  await check("recovery switch retains source row positions and table DOM", async () => {
    // Compare revealed source in both modes. Resting Live Preview deliberately
    // collapses properties and Setext delimiters and therefore has different y.
    await liveEval("view.dispatch({selection:{anchor:0,head:view.state.doc.length}});return true;"); await sleep(200);
    const positions = [text.indexOf("Important"), text.indexOf("Setext"), text.indexOf("Plain"), text.indexOf("Literal")];
    const before = await Promise.all(positions.map(sample));
    await select(text.indexOf("| **Header"));
    await liveEval("win.__MLRT_RELEASE_TABLE=root.querySelector('.mlrt-table');return true;");
    await writeSettings({ "markdownLiveRenderTables.markdownRendering.enabled": false });
    await waitFor(async () => liveEval("return !root.querySelector('.mlrt-markdown-source,.mlrt-markdown-block-code');"), "disabled layer");
    assert(await liveEval("return win.__MLRT_RELEASE_TABLE===root.querySelector('.mlrt-table');"));
    await select(0);
    const after = await Promise.all(positions.map(sample));
    await writeSettings();
    await waitFor(async () => liveEval("return !!root.querySelector('.mlrt-markdown-role-heading');"), "enabled layer");
    assert.equal(await liveEval("return view.state.doc.toString();"), text);
    for (let index = 0; index < before.length; index++) assert(Math.abs(before[index].y - after[index].y) <= 0.5, "revealed source row y remains fixed");
    return { sourceRows: positions.length, maxYDelta: Math.max(...before.map((value, index) => Math.abs(value.y - after[index].y))), tableRetained: true };
  });
  await check("all bundled code languages, blank rows and unknown fallback", async () => {
    const data = [];
    for (const [language, needle] of [["javascript", "const jsValue"], ["typescript", "const tsValue"], ["json", '{ "jsonKey"'], ["shell", 'echo "$HOME"'], ["python", "def python_value"], ["yaml", "yaml_key"], ["unknown", "**unknown language"], ["indented", "indented **literal"]]) {
      const position = text.indexOf(needle); await select(position); const value = await sample(position);
      if (!value.lineClasses?.includes("mlrt-markdown-block-code")) {
        value.diagnostic = await liveEval(`const line=view.state.doc.lineAt(${position}),plugins=view.plugins.map(plugin=>plugin.value).filter(Boolean),blocks=plugins.find(plugin=>plugin.constructor.name.includes('MarkdownBlockView'));const ranges=[];blocks?.decorations.between(line.from,line.to,(from,to,value)=>ranges.push({from,to,spec:value.spec}));return {lineFrom:line.from,lineTo:line.to,visible:view.visibleRanges,blockWindows:blocks?.windows,blockTree:blocks?.tree?.toString(),ranges};`);
        await liveEval("const blocks=view.plugins.map(plugin=>plugin.value).find(plugin=>plugin?.constructor.name.includes('MarkdownBlockView'));blocks.decorations=blocks.decorations.update({filter:(from,to,value)=>value.spec.class!=='mlrt-markdown-block-code-source'});view.dispatch({selection:view.state.selection});return true;");
        await sleep(150); value.afterRemovingMultilineCodeSource = await sample(position);
      }
      assert.match(value.lineClasses, /mlrt-markdown-block-code/, `${language}: ${JSON.stringify(value)}`); assert.equal(value.fontSize, "14px"); assert.equal(value.fontWeight, "400");
      const tokens = await liveEval(`const a=view.domAtPos(${position},1),el=a.node.nodeType===3?a.node.parentElement:a.node,line=el.closest('.cm-line');return Array.from(line.querySelectorAll('.mlrt-vscode-code-token,[class*=mlrt-markdown-block-token]')).map(el=>({text:el.textContent,classes:el.className,color:el.style.color}));`);
      if (!["unknown", "indented"].includes(language)) assert(tokens.length > 0, `${language} has actual mounted token decoration`);
      else assert(!tokens.some(token=>token.classes.includes('mlrt-markdown-block-token')), `${language} has no guessed language`);
      data.push({ language, value, tokens });
    }
    await showSection(text.indexOf("const jsValue"));
    const blank = await liveEval("return Array.from(root.querySelectorAll('.cm-line.mlrt-markdown-block-code')).filter(el=>el.textContent==='').length;");
    assert(blank >= 1, "blank code row retains fill"); await screenshot("code-languages"); return { languages: data, blankRows: blank };
  });
  await check("table source remains exclusively owned across all styling paths", async () => {
    await select(text.indexOf("| **Header"));
    const data = await liveEval("const tables=Array.from(root.querySelectorAll('.mlrt-table'));return {tables:tables.length,semanticDescendants:tables.reduce((n,table)=>n+table.querySelectorAll('[class*=mlrt-markdown-block],[class*=mlrt-preview]').length,0),text:tables[0]?.textContent};");
    // Cells render their own inline formatting. What must never appear inside a table is a block
    // or preview decoration from the surrounding document.
    assert.equal(data.tables, 1); assert.equal(data.semanticDescendants, 0, "no block or preview decoration inside the table"); await screenshot("table-html"); return data;
  });
  await check("light, dark, high contrast recolor without source or table remount", async () => {
    await select(text.indexOf("| **Header"));
    await liveEval("win.__MLRT_RELEASE_DOC=view.state.doc;win.__MLRT_RELEASE_TABLE=root.querySelector('.mlrt-table');return true;");
    const data = [];
    for (const [name, kind] of [["Default Light Modern", "vscode-light"], ["Default High Contrast", "vscode-high-contrast"], ["Default Dark Modern", "vscode-dark"]]) {
      await writeSettings({ "workbench.colorTheme": name });
      await waitFor(async () => liveEval(`return root.body.dataset.vscodeThemeKind===${JSON.stringify(kind)};`), name);
      await sleep(250);
      const value = await liveEval("const css=win.getComputedStyle(view.dom);return {kind:root.body.dataset.vscodeThemeKind,sourceRetained:view.state.doc===win.__MLRT_RELEASE_DOC,tableRetained:root.querySelector('.mlrt-table')===win.__MLRT_RELEASE_TABLE,foreground:css.getPropertyValue('--mlrt-markdown-foreground'),codeFill:css.getPropertyValue('--mlrt-markdown-code-background'),outline:css.getPropertyValue('--mlrt-markdown-inline-code-outline')};");
      assert(value.sourceRetained && value.tableRetained); data.push(value);
      await select(0); await screenshot(`theme-${kind}`); await select(text.indexOf("| **Header"));
      // Viewport eviction is allowed; preserve the current table across theme changes.
      await liveEval("win.__MLRT_RELEASE_TABLE=root.querySelector('.mlrt-table');return true;");
    }
    return data;
  });
  await check("forced-colors source and code outline remain visible", async () => {
    await select(0); await live.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] }); await sleep(250);
    const value = await sample(text.indexOf("settings")); assert.notEqual(value.color, "rgba(0, 0, 0, 0)");
    try {
      const outline = await liveEval("const css=win.getComputedStyle(root.querySelector('.mlrt-markdown-inline-code')),probe=root.createElement('i');probe.style.cssText='position:absolute;outline:1px solid CanvasText';root.body.appendChild(probe);const expected=win.getComputedStyle(probe).outlineWidth;probe.remove();return {style:css.outlineStyle,width:css.outlineWidth,color:css.outlineColor,expected};"); assert.equal(outline.style, "solid"); assert.equal(outline.width, outline.expected); assert(parseFloat(outline.width)>0);
      const blockEdges = await liveEval("const query=selector=>{const el=root.querySelector(selector);if(!el)return null;const css=win.getComputedStyle(el,'::before'),row=win.getComputedStyle(el);return {left:css.borderLeftWidth,top:css.borderTopWidth,bottom:css.borderBottomWidth,style:css.borderTopStyle,pointerEvents:css.pointerEvents,rowBorder:row.borderTopWidth};};return {quote:query('.cm-line.mlrt-markdown-block-quote'),start:query('.cm-line.mlrt-markdown-block-start'),end:query('.cm-line.mlrt-markdown-block-end')};");
      assert.equal(blockEdges.quote.left, outline.expected); assert.equal(blockEdges.start.top, outline.expected); assert.equal(blockEdges.end.bottom, outline.expected);
      for(const edge of Object.values(blockEdges)) { assert.equal(edge.style,"solid");assert.equal(edge.pointerEvents,"none");assert.equal(edge.rowBorder,"0px"); }
      await screenshot("forced-colors"); return { value, outline, blockEdges, emulated: true };
    } finally { await live.send("Emulation.setEmulatedMedia", { features: [] }); }
  });
  await check("modifier hover is actionable only for validated destinations", async () => {
    await select(0);
    const hover = async needle => {
      const pos = text.indexOf(needle), point = await liveEval(`const b=view.coordsAtPos(${pos}+2);return {x:b.left+2,y:(b.top+b.bottom)/2};`);
      await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point, modifiers: process.platform === "darwin" ? 4 : 2 }); await sleep(180);
      return liveEval("return Array.from(root.querySelectorAll('.mlrt-markdown-link-actionable-hover')).map(el=>el.textContent).join('');");
    };
    const valid = await hover("Local target"), unsupported = await hover("Unsupported");
    assert.match(valid, /Local target/); assert.equal(unsupported, "");
    await hover("struck link"); const struck = await sample(text.indexOf("struck link"));
    assert.match(struck.decoration, /line-through/); assert.match(struck.decoration, /underline/);
    await screenshot("link-hover");
    await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5, modifiers: 0 }); return { valid, unsupported, struck };
  });
  await check("task source context menu provides a validated toggle", async () => {
    const position = text.indexOf("Editable task"); await select(position);
    const point = await liveEval(`const box=view.coordsAtPos(${position}+3);return {x:box.left+1,y:(box.top+box.bottom)/2};`);
    await live.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "right", clickCount: 1 });
    await live.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "right", clickCount: 1 });
    const menu = await waitFor(async () => liveEval("const items=Array.from(root.querySelectorAll('.mlrt-clipboard-menu-item'));const toggle=items.find(el=>el.textContent==='Toggle Task Checkbox');if(!toggle)return null;const box=toggle.getBoundingClientRect();return {labels:items.map(el=>el.textContent),x:box.x+box.width/2,y:box.y+box.height/2};"), "task context menu");
    assert(menu.labels.includes("Focus Task Checkbox")); await screenshot("task-context-menu");
    await live.send("Input.dispatchMouseEvent", { type: "mousePressed", x: menu.x, y: menu.y, button: "left", clickCount: 1 });
    await live.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: menu.x, y: menu.y, button: "left", clickCount: 1 });
    const expected = text.replace("[ ] Editable task", "[x] Editable task");
    await waitFor(async () => liveEval(`return view.state.doc.toString()===${JSON.stringify(expected)};`), "context action source edit");
    await waitFor(async () => liveEval(`return win.__MLRT_RELEASE_MESSAGES.some(message=>message.source==='webviewAck'&&message.text===${JSON.stringify(expected)});`), "context toggle host acknowledgement");
    await liveEval("view.focus();return true;"); await key(live, "z", "KeyZ", 90, process.platform === "darwin" ? 4 : 2);
    await waitFor(async () => liveEval(`return view.state.doc.toString()===${JSON.stringify(text)};`), "context action host undo");
    return { labels: menu.labels, toggledSourceCharacterOnly: true, hostUndo: true };
  });
  await check("literal accessibility mode explains unavailable generated focus", async () => {
    await writeSettings({ "editor.accessibilitySupport": "on" }); await select(text.indexOf("Editable task"));
    await waitFor(async () => liveEval("return root.querySelectorAll('.mlrt-markdown-task-control').length===0;"), "literal accessibility marker mode");
    await palette("Markdown Live Editor: Focus Task Checkbox at Caret");
    const explanation = await waitFor(async () => liveEval("return Array.from(root.querySelectorAll('[role=status]')).map(el=>el.textContent).find(text=>text.includes('Toggle Task Checkbox at Caret'));"), "focus fallback explanation");
    assert.equal(await liveEval("return view.state.doc.toString();"), text);
    await screenshot("focus-fallback"); await writeSettings({ "editor.accessibilitySupport": "off" }); await select(0);
    return { explanation, sourceUnchanged: true };
  });
  await check("disabled source focus tracking preserves newer table ownership", async () => {
    const task = text.indexOf("Editable task"); await select(task);
    await writeSettings({ "markdownLiveRenderTables.markdownRendering.enabled": false });
    await showSection(text.indexOf("| **Header"));
    const parked = await liveEval(`const cell=root.querySelector('.mlrt-table-cell');cell.focus();view.dispatch({selection:{anchor:${task}}});cell.blur();return {selection:view.state.selection.main.head,active:root.activeElement?.tagName};`);
    assert.equal(parked.selection, task);
    await writeSettings();
    await palette("Markdown Live Editor: Toggle Task Checkbox at Caret"); await sleep(300);
    assert.equal(await liveEval("return view.state.doc.toString();"), text, "newer table owner blocks a parked source caret after re-enable");
    await select(task); await palette("Markdown Live Editor: Toggle Task Checkbox at Caret");
    const expected = text.replace("[ ] Editable task", "[x] Editable task");
    await waitFor(async () => liveEval(`return view.state.doc.toString()===${JSON.stringify(expected)};`), "intentional source task command");
    await liveEval("view.focus();return true;"); await key(live, "z", "KeyZ", 90, process.platform === "darwin" ? 4 : 2);
    await waitFor(async () => liveEval(`return view.state.doc.toString()===${JSON.stringify(text)};`), "source task undo");
    return { parked, tableOwnershipRetained: true, intentionalSourceCommand: true };
  });
  await check("host command rejects command URI and opens a temporary local document", async () => {
    await select(text.indexOf("Unsupported") + 2); await palette("Markdown Live Editor: Open Markdown Link at Caret");
    await waitFor(async () => liveEval("return win.__MLRT_RELEASE_MESSAGES.some(message=>message.type==='markdownLinkResult'&&message.ok===false);"), "unsupported link result");
    assert(await evaluate(wb, "!!document.querySelector('.monaco-workbench')"), "command URI must not close window");
    await select(text.indexOf("Local target") + 2); await palette("Markdown Live Editor: Open Markdown Link at Caret");
    await waitFor(async () => evaluate(wb, "Array.from(document.querySelectorAll('.tab.active')).some(tab=>tab.textContent.includes('LinkedTarget.md'))"), "local target tab");
    const titles = await evaluate(wb, "Array.from(document.querySelectorAll('.tab')).map(tab=>tab.textContent)");
    await screenshot("local-link-opened");
    // Opening a local target can hide or replace the original preview webview.
    // Bring its source tab back through the workbench before querying it.
    await reopenFixture();
    assert.equal(await liveEval("return view.state.doc.toString();"), text); return { titles, sourceUnchanged: true };
  });
  await check("standard fixture readable screenshots preserve complete host source", async () => {
    const standard = (await readFile(path.join(repo, "test", "fixtures", "markdown-constructs.md"), "utf8")).replace(/\r\n/g, "\n");
    await writeFixture(standard);
    const sections = ["# Markdown constructs", "## Emphasis", "## Blockquotes", "## Code Blocks", "## Tables"];
    const captured = [];
    for (const [index, section] of sections.entries()) {
      const position = standard.indexOf(section);
      if (position < 0) continue;
      await showSection(position); await screenshot(`standard-${index}`); captured.push(section);
    }
    assert(captured.length >= 3); assert.equal(await liveEval("return view.state.doc.toString();"), standard);
    await writeFixture(text); return { sourceLength: standard.length, captured };
  });
  if(paintMetrics) await check("actual rendered performance and host acknowledgement samples", async () => {
    const {runMarkdownPaintMetrics}=await import('./markdown-rendering-paint-benchmark.mjs');
    const metrics=await runMarkdownPaintMetrics({liveEval,writeFixture,writeSettings,select,text,diagnosticOnly:measureDiagnostic});
    await writeFile(path.join(qa,`edh-markdown-paint-results${measureDiagnostic?'-measure-diagnostic':''}.json`),JSON.stringify(metrics,null,2));
    return {fixtures:metrics.fixtures.map(fixture=>({lineCount:fixture.lineCount,enabled:fixture.enabled,classes:Object.fromEntries(Object.entries(fixture.classes).map(([name,value])=>[name,value.firstPaintOpportunity]))})),acknowledgedEdits:metrics.acknowledgedEdits?.acknowledgement};
  });
  if (!propertiesOnly && !codeOnly && !livePreviewOnly && !nestedGuideOnly && !paintOnly && !listsOnly && !interactionBugsOnly) {
    const { runMarkdownScrollChecks } = await import('./edh-markdown-scroll-cases.mjs');
    await runMarkdownScrollChecks({ check, liveEval, liveClient: live, writeFixture, select, sleep, screenshot, palette, text });
  }
  report.finalSourceMatches = await liveEval(`return view.state.doc.toString()===${JSON.stringify(text)};`);
  report.console = live.events;
} catch (error) { checks.push({ name: "harness initialization/completion", pass: false, error: String(error) }); console.error(error); }
finally {
  report.launchOutput = launchOutput;
  report.passed = checks.length > 0 && checks.every(check => check.pass) && !(report.console?.length);
  const reportName=`edh-markdown-release-results${propertiesOnly ? "-properties" : listsOnly ? largeListMetrics ? "-lists-20px" : "-lists" : scrollOnly ? "-scroll" : fenceNavigationOnly ? "-fence-navigation" : selectionBackgroundOnly ? "-selection-background" : livePreviewOnly ? "-live-preview" : nestedGuideOnly ? "-nested-guides" : codeOnly ? "-code-diagnostic" : measureDiagnostic ? "-measure-diagnostic" : paintOnly ? "-paint" : ""}.json`;
  const savedReportName = reportName.replace(/\.json$/, `${interactionBugsOnly ? '-interaction-bugs' : ''}${themeSuffix}.json`);
  await writeFile(path.join(qa, savedReportName), JSON.stringify(report, null, 2));
  for (const client of clients) client.socket.close();
  if (process.argv.includes('--keep-open')) {
    console.log(`Isolated EDH ready for inspection at port ${port}; send a newline to close it.`);
    await new Promise(resolve => process.stdin.once('data', resolve));
    process.stdin.pause();
  }
  child.kill();
  console.log(`Saved qa/${savedReportName}; ${checks.filter(check => check.pass).length}/${checks.length} checks passed.`);
  if (!report.passed) process.exitCode = 1;
}
