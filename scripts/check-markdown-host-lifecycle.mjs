// Exercise real bundled provider callbacks with deliberately reordered permission
// queries. No VS Code process, file mutation, or timing-dependent sleep is used.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const realRequire = createRequire(import.meta.url);
const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const entry = fileURLToPath(new URL("../dist/extension.js", import.meta.url));

class Disposable {
  constructor(fn = () => {}) { this.fn = fn; }
  dispose() { const fn = this.fn; this.fn = () => {}; fn(); }
  static from(...items) { return new Disposable(() => items.forEach(item => item.dispose())); }
}

function eventHub() {
  const listeners = new Set();
  return {
    event(fn) { listeners.add(fn); return new Disposable(() => listeners.delete(fn)); },
    fire(value) { for (const fn of [...listeners]) fn(value); },
    get size() { return listeners.size; },
  };
}

const queries = [];
const errors = [];
const warnings = [];
const workspaceChanges = eventHub();
const configChanges = eventHub();
const closings = eventHub();
const tabChanges = eventHub();
const closedTabs = [];
let provider, comparisonProvider;
let applied = 0;
const executed = [];
// `files.*` settings, and the patterns `languages.match` accepts.
let filesSettings = {};
let matching = new Set();
// What VS Code knows about the file system: undefined when a document has none.
let writable = true;
// The documents a comparison can read its original from, and what the workspace remembers.
const originals = new Map(), stored = new Map();
// Two were open when VS Code last ran. The tab of one was closed.
const remembered = name => ({ original: `test:///${name}-before.md`, modified: `test:///${name}.md`, title: name });
stored.set("comparisons", [remembered("closed"), remembered("open")]);
class TabInputCustom { constructor(uri, viewType) { this.uri = uri; this.viewType = viewType; } }
class TabInputTextDiff { constructor(original, modified) { this.original = original; this.modified = modified; } }
const vscode = {
  Disposable,
  TabInputCustom,
  TabInputTextDiff,
  FilePermission: { Readonly: 1 },
  EndOfLine: { LF: 1, CRLF: 2 },
  Uri: { parse(value) { return { toString: () => value }; }, joinPath(base, ...parts) { return { fsPath: path.join(base.fsPath, ...parts) }; } },
  Position: class { constructor(line, character) { this.line = line; this.character = character; } },
  Range: class { constructor(start, end) { this.start = start; this.end = end; } },
  WorkspaceEdit: class { replace() {} },
  EventEmitter: class { event = eventHub().event; fire() {} dispose() {} },
  window: {
    onDidChangeActiveColorTheme() { return new Disposable(); },
    createOutputChannel() { return { dispose() {}, appendLine() {}, show() {} }; },
    registerCustomEditorProvider(id, value) {
      if (id === "markdownLiveRenderTables.liveEditor") provider = value; else comparisonProvider = value;
      return new Disposable();
    },
    showWarningMessage(message) { warnings.push(message); },
    showErrorMessage(message) { errors.push(message); },
    tabGroups: { onDidChangeTabs: tabChanges.event, close(tabs) { closedTabs.push(...tabs); return Promise.resolve(true); }, activeTabGroup: {}, all: [{ tabs: [{ input: new TabInputCustom({ toString: () => "test:///open.md" }, "Markdown Diff Editor") }, { input: undefined }] }] },
  },
  commands: {
    registerCommand() { return new Disposable(); },
    executeCommand(command) { executed.push(command); return Promise.resolve(); },
  },
  RelativePattern: class { constructor(folder, pattern) { this.pattern = `${folder.name}/${pattern}`; } },
  languages: { match({ pattern }) { return matching.has(pattern.pattern ?? pattern) ? 10 : 0; } },
  extensions: { onDidChange() { return new Disposable(); } },
  workspace: {
    textDocuments: [],
    fs: {
      isWritableFileSystem() { return writable; },
      stat() { return new Promise(resolve => queries.push({ resolve })); },
    },
    getConfiguration(section) { return { get(key, fallback) { return section === "files" && key in filesSettings ? filesSettings[key] : fallback; }, inspect() { return undefined; } }; },
    getWorkspaceFolder() { return { name: "notes", uri: { path: "/notes" } }; },
    onDidChangeTextDocument: workspaceChanges.event,
    onDidCloseTextDocument: closings.event,
    registerTextDocumentContentProvider() { return new Disposable(); },
    onDidChangeConfiguration: configChanges.event,
    openTextDocument(uri) { return originals.has(uri.toString()) ? Promise.resolve(originals.get(uri.toString())) : Promise.reject(new Error("gone")); },
    applyEdit() { applied++; return Promise.resolve(true); },
  },
};

const hostModule = { exports: {} };
vm.runInNewContext(await readFile(entry, "utf8"), {
  module: hostModule,
  exports: hostModule.exports,
  __filename: entry,
  __dirname: path.dirname(entry),
  require(name) {
    if (name === "vscode") return vscode;
    if (builtinModules.includes(name.replace(/^node:/, ""))) return realRequire(name);
    throw new Error(`Unbundled extension-host dependency: ${name}`);
  },
  console, Buffer, process, TextEncoder, TextDecoder, setTimeout, clearTimeout,
}, { filename: entry });
const context = { extensionUri: { fsPath: projectRoot }, subscriptions: [], asAbsolutePath: name => path.join(projectRoot, name),
  workspaceState: { get: key => stored.get(key), update(key, value) { stored.set(key, value); return Promise.resolve(); } } };
hostModule.exports.activate(context);
assert.ok(provider && comparisonProvider, "activation registered the actual custom-editor providers");
assert.deepEqual(stored.get("comparisons").map(entry => entry.title), ["open"], "closed comparisons are forgotten when VS Code starts again");

let fixtureId = 0;
function fixture() {
  const name = `fixture-${++fixtureId}`;
  // A writable non-file scheme reaches deferred workspace.fs.stat without
  // touching host filesystem permissions or requiring a real Markdown file.
  const uri = { scheme: "test", path: `/notes/${name}.md`, fsPath: `/test/${name}.md`, toString: () => `test:///${name}.md` };
  const document = { uri, fileName: `${name}.md`, isClosed: false, getText: () => "- [ ] task", eol: 1 };
  return { uri, document };
}

function panel(column = 1) {
  const closed = eventHub();
  const viewState = eventHub();
  const received = eventHub();
  const messages = [];
  let htmlWrites = 0;
  return {
    active: true, viewColumn: column, closed, viewState, received, messages,
    get htmlWrites() { return htmlWrites; },
    onDidDispose: closed.event,
    onDidChangeViewState: viewState.event,
    webview: {
      cspSource: "test:",
      asWebviewUri(uri) { return uri.fsPath; },
      onDidReceiveMessage: received.event,
      postMessage(message) { messages.push(message); return Promise.resolve(true); },
      set html(_value) { htmlWrites++; },
    },
  };
}

async function flushMicrotasks() {
  // stat -> capability result -> refresh -> serialized task -> rejection/post.
  // Drain these finite promise continuations without platform timer races.
  for (let index = 0; index < 16; index++) await Promise.resolve();
}

async function open(fix, target) {
  const pending = provider.resolveCustomTextEditor(fix.document, target);
  assert.equal(queries.length, 1);
  queries.shift().resolve({ permissions: 0 });
  await pending;
}

function task(target, baseRevision = 0) {
  target.received.fire({
    type: "change", changeId: 1,
    beforeText: "- [ ] task", text: "- [x] task",
    changes: [{ from: 3, to: 4, text: "x" }],
    baseRevision, sourceAction: "markdownTaskToggle",
  });
}

const early = fixture();
const earlyPanel = panel();
const initial = provider.resolveCustomTextEditor(early.document, earlyPanel);
assert.equal(earlyPanel.closed.size, 1, "disposal is installed before initial stat settles");
earlyPanel.closed.fire();
queries.shift().resolve({ permissions: 0 });
await initial;
assert.equal(earlyPanel.htmlWrites, 0, "a disposed panel never receives late initial HTML");
assert.equal(provider.getViewColumn(early.uri), undefined);

const same = fixture();
const olderPanel = panel(1);
const newerPanel = panel(2);
await open(same, olderPanel);
await open(same, newerPanel);
olderPanel.closed.fire();
assert.equal(provider.getViewColumn(same.uri), 2, "old disposal cannot remove a newer same-document panel");
newerPanel.closed.fire();

const race = fixture();
const racePanel = panel();
await open(race, racePanel);
racePanel.received.fire({ type: "ready" });
racePanel.viewState.fire({ webviewPanel: racePanel });
assert.equal(queries.length, 2);
const olderQuery = queries.shift();
const newerQuery = queries.shift();
newerQuery.resolve({ permissions: 1 });
await flushMicrotasks();
olderQuery.resolve({ permissions: 0 });
await flushMicrotasks();
const options = racePanel.messages.filter(message => message.type === "setEditorOptions");
assert.equal(options.length, 1, "older capability results must not overwrite newer UI state");
assert.equal(options[0].editorOptions.markdownRendering.readOnly, true);

task(racePanel, 1);
await flushMicrotasks();
const actionQuery = queries.shift();
racePanel.viewState.fire({ webviewPanel: racePanel });
const displayQuery = queries.shift();
actionQuery.resolve({ permissions: 1 });
displayQuery.resolve({ permissions: 0 });
await flushMicrotasks();
assert.equal(applied, 0, "task must use its readonly result despite a concurrent writable UI result");
assert.equal(racePanel.messages.at(-1).source, "webviewReject");
racePanel.closed.fire();

// What the stock editor would refuse to edit, the host refuses as well: an edit
// that was on its way when the document became read-only, and Undo.
async function refusal({ settings = {}, matches = [], permissions = 0, scheme = "test", fileSystem = "writable" }) {
  writable = fileSystem === "writable" ? true : undefined;
  filesSettings = settings; matching = new Set(matches);
  const document = fixture(), target = panel();
  document.uri.scheme = scheme;
  const opening = provider.resolveCustomTextEditor(document.document, target);
  queries.shift()?.resolve({ permissions });
  await opening;
  const appliedBefore = applied; executed.length = 0;
  target.received.fire({ type: "change", changeId: 7, beforeText: "- [ ] task", text: "- [ ] tasks",
    changes: [{ from: 10, to: 10, text: "s" }], baseRevision: 0 });
  await flushMicrotasks();
  const rejected = target.messages.at(-1)?.source === "webviewReject", edited = applied > appliedBefore;
  target.closed.fire();
  const undoTarget = panel(), undoDocument = fixture();
  undoDocument.uri.scheme = scheme;
  const reopening = provider.resolveCustomTextEditor(undoDocument.document, undoTarget);
  queries.shift()?.resolve({ permissions });
  await reopening;
  undoTarget.received.fire({ type: "editorCommand", command: "undo", beforeText: "- [ ] task", baseRevision: 0 });
  await flushMicrotasks();
  undoTarget.closed.fire();
  queries.length = 0; filesSettings = {}; matching = new Set(); writable = true;
  return { rejected, edited, undone: executed.includes("undo") };
}
const refused = { rejected: true, edited: false, undone: false }, accepted = { edited: true, undone: true };
const include = { readonlyInclude: { "fixed/**": true, "off/**": false } };
assert.deepEqual(await refusal({ permissions: 1 }), refused, "a file the file system calls read-only");
assert.deepEqual(await refusal({ settings: include, matches: ["fixed/**"] }), refused, "a configured pattern");
assert.deepEqual(await refusal({ settings: include, matches: ["notes/fixed/**"] }), refused, "a pattern relative to the workspace folder");
assert.deepEqual(await refusal({ scheme: "proposal", fileSystem: "none" }), refused, "a document that an extension only provides the text of");
for (const [name, options] of Object.entries({
  "an ordinary file": {},
  "a new file that was never saved": { scheme: "untitled", fileSystem: "none" },
  "a pattern that does not match": { settings: include },
  "a pattern that is switched off": { settings: include, matches: ["off/**"] },
  "an excluded file": { settings: { ...include, readonlyExclude: { "fixed/a.md": true } }, matches: ["fixed/**", "fixed/a.md"] },
})) {
  const { edited, undone } = await refusal(options);
  assert.deepEqual({ edited, undone }, accepted, `${name} can be edited`);
}

const appliedBeforeClosing = applied;
for (const closeDocument of [false, true]) {
  for (const permissions of [0, 1]) {
    const closed = fixture();
    const closedPanel = panel();
    await open(closed, closedPanel);
    task(closedPanel);
    await flushMicrotasks();
    const query = queries.shift();
    assert.ok(query, "task permission query started before closure");
    if (closeDocument) closed.document.isClosed = true;
    else closedPanel.closed.fire();
    query.resolve({ permissions });
    await flushMicrotasks();
    assert.equal(applied, appliedBeforeClosing, "no task WorkspaceEdit after panel/document closes during permission query");
    assert.equal(closedPanel.messages.length, 0, "closed action produces no late webview posts");
    if (closeDocument) closedPanel.closed.fire();
  }
}
assert.equal(queries.length, 0);
const handoff = fixture();
const handoffPanel = panel();
await open(handoff, handoffPanel);
handoffPanel.received.fire({ type: "ready" });
queries.shift().resolve({ permissions: 0 });
await flushMicrotasks();
task(handoffPanel, 1);
await flushMicrotasks();
const pendingTask = queries.shift();
let captured = false;
const capturedState = provider.captureLiveView(handoff.uri).then(state => { captured = true; return state; });
const captureRequest = handoffPanel.messages.at(-1);
assert.equal(captureRequest.type, "captureViewState");
const state = { top: { line: 180, character: 0 }, anchor: { line: 90, character: 3 }, head: { line: 90, character: 7 } };
handoffPanel.received.fire({ type: "viewState", requestId: captureRequest.requestId, state });
await flushMicrotasks();
assert.equal(captured, false, "a toggle must wait for preceding source edits to settle");
pendingTask.resolve({ permissions: 1 });
assert.deepEqual(await capturedState, state, "viewport and offscreen selection survive the handoff");
const closingCapture = provider.captureLiveView(handoff.uri);
handoffPanel.closed.fire();
assert.deepEqual(await closingCapture, state, "disposing a panel resolves pending captures without timers");
assert.equal(provider.getViewColumn(handoff.uri), undefined);
assert.equal(queries.length, 0);

// VS Code raises a document change event with no content changes whenever the
// dirty state changes, as on every save. The text is the same, so the host
// must not send it again: a snapshot that crosses an edit the webview has
// already sent rolls that edit back.
const saved = fixture();
const savedPanel = panel();
await open(saved, savedPanel);
savedPanel.received.fire({ type: "ready" });
queries.shift().resolve({ permissions: 0 });
await flushMicrotasks();
const snapshots = () => savedPanel.messages.filter(message => message.type === "setDocument").length;
const snapshotsBeforeSave = snapshots();
assert.equal(snapshotsBeforeSave, 1, "ready is answered with the document");
workspaceChanges.fire({ document: saved.document, contentChanges: [] });
assert.equal(snapshots(), snapshotsBeforeSave, "a dirty-state event without content changes sends no document snapshot");
workspaceChanges.fire({ document: saved.document, contentChanges: [{ text: "x" }] });
assert.equal(snapshots(), snapshotsBeforeSave + 1, "a content change still sends the authoritative document");
assert.equal(savedPanel.messages.at(-1).source, "host");
savedPanel.closed.fire();
assert.equal(queries.length, 0);

// A comparison edits its modified side through the same claims, queue and acknowledgements.
async function openComparison(original) {
  const compared = fixture(), target = panel();
  let disposedByHost = false;
  target.dispose = () => { disposedByHost = true; target.closed.fire(); };
  if (original) await provider.rememberComparison({ original, modified: compared.uri.toString(), title: "before ↔ after" });
  executed.length = 0; warnings.length = 0;
  const opening = comparisonProvider.resolveCustomTextEditor(compared.document, target);
  await flushMicrotasks();
  queries.shift()?.resolve({ permissions: 0 });
  await opening;
  return { compared, target, disposedByHost: () => disposedByHost };
}
originals.set("test:///before.md", { uri: { toString: () => "test:///before.md" }, getText: () => "- [ ] older task" });
const listenersBefore = [workspaceChanges.size, configChanges.size];
{
  const { compared, target } = await openComparison("test:///before.md");
  assert.equal(target.title, "before ↔ after");
  assert.equal(target.htmlWrites, 1);
  assert.deepEqual(warnings, []);
  assert.equal(provider.getViewColumn(compared.uri), undefined, "a comparison is not the live editor of its file");
  const appliedBefore = applied;
  target.received.fire({ type: "change", changeId: 1, beforeText: "another text", text: "another texts",
    changes: [{ from: 12, to: 12, text: "s" }], baseRevision: 0 });
  await flushMicrotasks();
  assert.equal(applied, appliedBefore, "an edit made on another text is refused");
  assert.equal(target.messages.at(-1).source, "webviewReject");
  target.received.fire({ type: "change", changeId: 2, beforeText: "- [ ] task", text: "- [ ] tasks",
    changes: [{ from: 10, to: 10, text: "s" }], baseRevision: target.messages.at(-1).revision });
  await flushMicrotasks();
  assert.equal(applied, appliedBefore + 1, "a valid one is applied");
  target.closed.fire();
}
// The changes are looked for in a worker thread, so an answer takes a moment.
async function answered(target, count) {
  for (let turn = 0; turn < 400 && originalsSent(target).length < count; turn++) await new Promise(resolve => setTimeout(resolve, 10));
}
const originalsSent = target => target.messages.filter(message => message.type === "comparison" && message.originalText !== undefined).map(message => message.originalText);
{
  // VS Code lets go of a document that no editor shows. The next version of it is another object.
  const first = { uri: { toString: () => "test:///before.md" }, getText: () => "- [ ] older task" };
  originals.set("test:///before.md", first);
  const { compared, target } = await openComparison("test:///before.md");
  const reopened = { uri: first.uri, getText: () => "- [ ] committed task" };
  originals.set("test:///before.md", reopened);
  closings.fire(first);
  await answered(target, 1);
  assert.deepEqual(originalsSent(target), ["- [ ] committed task"], "a released original is read again");
  reopened.getText = () => "- [ ] next task";
  workspaceChanges.fire({ document: reopened, contentChanges: [{ text: "x" }] });
  await answered(target, 2);
  assert.equal(originalsSent(target).at(-1), "- [ ] next task", "and followed from then on");

  await provider.rememberComparison({ original: "test:///gone.md", modified: compared.uri.toString(), title: "gone" });
  await answered(target, 3);
  assert.equal(warnings.length, 1, "another original that cannot be read is said");
  assert.equal(originalsSent(target).at(-1), "", "and the former one is not shown in its place");
  target.closed.fire();
}
{
  const { target } = await openComparison("test:///gone.md");
  assert.equal(warnings.length, 1, "a missing original is said");
  assert.equal(target.htmlWrites, 1, "and the modified side still opens");
  target.closed.fire();
}
{
  const { disposedByHost } = await openComparison(null);
  assert.ok(disposedByHost(), "without a remembered original there is no comparison");
  assert.deepEqual(executed, ["vscode.openWith"], "and the file itself opens");
}
assert.equal(closings.size, 0);
assert.deepEqual([workspaceChanges.size, configChanges.size], listenersBefore, "a closed comparison leaves no listener");
queries.length = 0;

// The rendered tab beside a comparison another extension waits on goes with that comparison.
{
  const address = (scheme, name) => ({ scheme, path: `/${name}.md`, toString: () => `${scheme}:/${name}.md` });
  const closesCompanion = ({ scheme = "proposal", viewType = "Markdown Diff Editor", shows = "note", remaining = [], isDirty = false, against = "before" } = {}) => {
    const modified = address(scheme, "note"), stock = new TabInputTextDiff(address(scheme, "before"), modified);
    const rendered = { input: new TabInputCustom(address(scheme, shows), viewType) };
    vscode.window.tabGroups.all = [{ tabs: [rendered, ...(remaining.includes("stock") ? [{ input: stock }] : [])] }];
    vscode.workspace.textDocuments = [{ uri: modified, isDirty }];
    stored.set("comparisons", [{ original: `${scheme}:/${against}.md`, modified: `${scheme}:/note.md`, title: "note" }]);
    closedTabs.length = 0;
    tabChanges.fire({ opened: [], changed: [], closed: [{ input: stock }] });
    return closedTabs.length === 1 && closedTabs[0] === rendered;
  };
  assert.equal(closesCompanion(), true, "it closes with the comparison");
  assert.equal(closesCompanion({ isDirty: true }), false, "not with something to save");
  assert.equal(closesCompanion({ remaining: ["stock"] }), false, "not while the comparison is open elsewhere");
  assert.equal(closesCompanion({ shows: "other" }), false, "not for another document");
  assert.equal(closesCompanion({ against: "committed" }), false, "not one that compares the same document with something else");
  assert.equal(closesCompanion({ viewType: "markdownLiveRenderTables.liveEditor" }), false, "not an ordinary live editor");
  assert.equal(closesCompanion({ scheme: "file" }), false, "not the one that took the place of a stock comparison");
  assert.equal(closesCompanion({ scheme: "git" }), false, "nor that of a committed version");
}

Disposable.from(...context.subscriptions).dispose();
assert.equal(workspaceChanges.size, 0, "all document listeners are disposed");
assert.equal(configChanges.size, 0, "all configuration listeners are disposed");
assert.equal(tabChanges.size, 0, "the listener for closed tabs is disposed");
assert.deepEqual(errors, []);
console.log("Markdown host lifecycle checks passed: disposal, panel identity, permission ordering, task query isolation, viewport handoff after pending edits, no document snapshot for a save, and comparisons.");
