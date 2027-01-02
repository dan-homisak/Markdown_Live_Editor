import assert from "node:assert/strict";
import Module from "node:module";
import { test } from "node:test";

type Listener = (value: any) => void;
const hub = () => {
  const listeners = new Set<Listener>();
  return {
    listeners, fire: (value: unknown) => { for (const listener of [...listeners]) listener(value); },
    event: (listener: Listener) => { listeners.add(listener); return new Disposable(() => listeners.delete(listener)); },
  };
};
class Disposable {
  static from(...parts: { dispose(): unknown }[]) { return new Disposable(() => { for (const part of parts) part.dispose(); }); }
  constructor(private readonly end: () => unknown = () => {}) {}
  dispose() { this.end(); }
}
class EventEmitter {
  private readonly hub = hub();
  readonly event = this.hub.event;
  fire(value: unknown) { this.hub.fire(value); }
  dispose() { this.hub.listeners.clear(); }
}
class RelativePattern { constructor(readonly base: unknown, readonly pattern: string) {} }
interface Parts { scheme: string; authority: string; path: string; query: string; fragment: string }
class Uri implements Parts {
  static parse(value: string) {
    const { protocol, host, pathname, search, hash } = new URL(value);
    return new Uri(protocol.slice(0, -1), host, decodeURIComponent(pathname), decodeURIComponent(search.slice(1)), decodeURIComponent(hash.slice(1)));
  }
  constructor(readonly scheme: string, readonly authority: string, readonly path: string, readonly query: string, readonly fragment: string) {}
  with(change: Partial<Parts>) {
    const { scheme, authority, path, query, fragment } = { ...this, ...change };
    return new Uri(scheme, authority, path, query, fragment);
  }
  toString() {
    const path = this.path.split("/").map(encodeURIComponent).join("/");
    return `${this.scheme}://${this.authority}${path}${this.query && `?${encodeURIComponent(this.query)}`}${this.fragment && `#${encodeURIComponent(this.fragment)}`}`;
  }
}

const disk = new Map<string, string>(), saved = hub(), closed = hub(), changedOnDisk = hub(), createdOnDisk = hub();
let watchers = 0;
const api = {
  Disposable, EventEmitter, RelativePattern, Uri,
  workspace: {
    registerTextDocumentContentProvider: () => new Disposable(),
    onDidSaveTextDocument: saved.event, onDidCloseTextDocument: closed.event,
    createFileSystemWatcher: () => { watchers++; return { onDidChange: changedOnDisk.event, onDidCreate: createdOnDisk.event, dispose: () => { watchers--; } }; },
    fs: { readFile: async (uri: Uri) => new TextEncoder().encode(disk.get(uri.toString())) },
    decode: async (bytes: Uint8Array) => new TextDecoder().decode(bytes),
  },
};
const loader = Module as unknown as { _load(name: string, ...rest: unknown[]): unknown }, load = loader._load;
loader._load = (name, ...rest) => name === "vscode" ? api : load(name, ...rest);
const { SavedTextProvider, savedTextUri } = require("../host/savedVersions") as typeof import("../host/savedVersions");
loader._load = load;

const note = Uri.parse("file:///notes/a%20%5Bdraft%5D.md"), other = Uri.parse("file:///notes/b.md");
/** The saved text of `note` on show, as VS Code holds it: read once, and again after each event for it. */
const show = async () => {
  disk.set(note.toString(), "before");
  const provider = new SavedTextProvider(), address = savedTextUri(note as any);
  const read = () => provider.provideTextDocumentContent(address);
  let refreshes = 0;
  provider.onDidChange(uri => { assert.equal(uri.toString(), address.toString()); refreshes++; });
  assert.equal(await read(), "before");
  return { provider, address, read, refreshes: () => refreshes };
};

test("a save refreshes the saved text although no change of the file is reported", async () => {
  const shown = await show();
  disk.set(note.toString(), "after");
  saved.fire({ uri: note });
  assert.equal(shown.refreshes(), 1);
  assert.equal(await shown.read(), "after");
  saved.fire({ uri: note });
  assert.equal(shown.refreshes(), 2, "the next save as well, once");
  shown.provider.dispose();
});

test("a file that another program writes refreshes it, and other files do not", async () => {
  const shown = await show();
  for (const event of [changedOnDisk, createdOnDisk]) event.fire(other);
  saved.fire({ uri: other });
  assert.equal(shown.refreshes(), 0);
  changedOnDisk.fire(note);
  createdOnDisk.fire(note);
  assert.equal(shown.refreshes(), 2);
  shown.provider.dispose();
});

test("nothing is listened to once the saved text closes, or the extension ends", async () => {
  const listening = () => [watchers, saved, closed, changedOnDisk, createdOnDisk].map(entry => typeof entry === "number" ? entry : entry.listeners.size);
  const shown = await show();
  closed.fire({ uri: note });
  assert.ok(listening().every(count => count === 1), `the file closing changes nothing: ${listening()}`);
  closed.fire({ uri: shown.address });
  assert.ok(listening().every(count => count === 0), `after the saved text closed: ${listening()}`);
  await shown.read();
  assert.ok(listening().every(count => count === 1), `opened again: ${listening()}`);
  shown.provider.dispose();
  assert.ok(listening().every(count => count === 0), `at the end: ${listening()}`);
});
