import * as vscode from "vscode";
import { extractNoteMetadata, NoteMetadata } from "../shared/noteMetadata";
import { countTags, TagUse } from "../shared/noteSuggestions";
import { WikiNoteIndex } from "../shared/wikiLinkResolution";
import { pathInFolder } from "./workspaceNoteIndex";

/** A note larger than this is not read for its tags and aliases. */
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
/** Notes read at the same time. */
const READ_CONCURRENCY = 8;
/** Saves inside this window are read once, at its end. */
const CHANGE_DELAY_MS = 300;

const isNote = (path: string): boolean => /\.md$/iu.test(path) && !path.split("/").some(segment => segment.startsWith("."));

interface FolderNotes {
  readonly folder: vscode.WorkspaceFolder;
  /** The editors that asked about this folder, by a key of their own. */
  readonly users: Set<string>;
  /** What each note that has been read declares, by its path in the folder. */
  readonly notes: Map<string, NoteMetadata>;
  /** Notes waiting to be read. */
  readonly queue: Set<string>;
  /** Notes saved since they were read, read again when the delay ends. */
  readonly changed: Set<string>;
  readonly watcher: vscode.Disposable;
  /** The listing the notes were last matched with. */
  listing: WikiNoteIndex | undefined;
  reading: number;
  idle: Promise<void>;
  settleIdle: (() => void) | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Raised whenever a note's tags or aliases may have changed. */
  version: number;
  tags: { version: number; list: TagUse[] } | undefined;
  /** The longest wait a caller has had for the reading: later callers with no longer a wait take what is known. */
  waited: number;
  disposed: boolean;
}

/** What is known of one folder's notes now. */
export interface FolderNoteMetadata {
  /** Tags and aliases of the notes read so far, by path. */
  readonly metadata: ReadonlyMap<string, NoteMetadata>;
  /** Every tag in the notes read so far, with how many notes use it. */
  tags(): TagUse[];
  /**
   * Settles when every listed note has been read, or after `timeout` ms,
   * whichever is first. Only the first caller with a given wait has it: a
   * large folder must not hold every keystroke for the full time.
   */
  settled(timeout: number): Promise<void>;
}

/**
 * The tags and aliases of the notes in each workspace folder a live editor
 * has asked for suggestions in. Notes are read when suggestions are first
 * asked for, read again when they are saved, and forgotten when the last
 * editor in the folder closes. Held in memory only: nothing is written.
 */
export class WorkspaceNoteMetadata implements vscode.Disposable {
  private readonly entries = new Map<string, FolderNotes>();

  /**
   * The notes of `folder`, matched with `listing`: notes it no longer holds
   * are dropped, and notes not yet read start being read now.
   */
  public for(folder: vscode.WorkspaceFolder, listing: WikiNoteIndex, user: string): FolderNoteMetadata {
    const key = folder.uri.toString();
    let entry = this.entries.get(key);
    if (!entry) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, "**/*.md"), true, false, true);
      const created: FolderNotes = { folder, users: new Set(), notes: new Map(), queue: new Set(), changed: new Set(),
        listing: undefined, reading: 0, idle: Promise.resolve(), settleIdle: undefined, timer: undefined, version: 0,
        tags: undefined, waited: 0, disposed: false,
        watcher: vscode.Disposable.from(watcher, watcher.onDidChange(uri => this.noteChanged(created, uri))) };
      entry = created;
      this.entries.set(key, entry);
    }
    entry.users.add(user);
    if (entry.listing !== listing) this.match(entry, listing);
    const current = entry;
    return {
      metadata: current.notes,
      tags: () => {
        if (current.tags?.version !== current.version) current.tags = { version: current.version, list: countTags(current.notes.values()) };
        return current.tags.list;
      },
      settled: timeout => {
        if (timeout <= current.waited) return Promise.resolve();
        current.waited = timeout;
        return new Promise<void>(resolve => {
          const timer = setTimeout(resolve, timeout);
          void current.idle.then(() => { clearTimeout(timer); resolve(); });
        });
      },
    };
  }

  /** Called when an editor closes; a folder nobody uses is forgotten. */
  public release(user: string): void {
    for (const [key, entry] of this.entries) {
      entry.users.delete(user);
      if (!entry.users.size) this.drop(key, entry);
    }
  }

  public dispose(): void {
    for (const [key, entry] of this.entries) this.drop(key, entry);
  }

  private drop(key: string, entry: FolderNotes): void {
    entry.disposed = true;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.queue.clear();
    entry.changed.clear();
    entry.watcher.dispose();
    entry.settleIdle?.();
    this.entries.delete(key);
  }

  private match(entry: FolderNotes, listing: WikiNoteIndex): void {
    entry.listing = listing;
    const listed = new Set(listing.paths.filter(isNote));
    for (const path of Array.from(entry.notes.keys())) {
      if (!listed.has(path)) { entry.notes.delete(path); entry.version++; }
    }
    for (const path of Array.from(entry.queue)) if (!listed.has(path)) entry.queue.delete(path);
    for (const path of listed) if (!entry.notes.has(path)) entry.queue.add(path);
    this.pump(entry);
  }

  private noteChanged(entry: FolderNotes, uri: vscode.Uri): void {
    const path = pathInFolder(entry.folder, uri);
    if (entry.disposed || !path || !isNote(path) || !entry.listing?.named(path.slice(path.lastIndexOf("/") + 1)).includes(path)) return;
    entry.changed.add(path);
    if (entry.timer !== undefined) return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      for (const changed of entry.changed) entry.queue.add(changed);
      entry.changed.clear();
      this.pump(entry);
    }, CHANGE_DELAY_MS);
  }

  /** Reads queued notes, a few at a time, until none is left. */
  private pump(entry: FolderNotes): void {
    if (entry.disposed) return;
    if (entry.queue.size && !entry.settleIdle) {
      entry.idle = new Promise<void>(resolve => { entry.settleIdle = resolve; });
    }
    while (entry.reading < READ_CONCURRENCY && entry.queue.size) {
      const path = entry.queue.values().next().value as string;
      entry.queue.delete(path);
      entry.reading++;
      void this.read(entry, path).finally(() => { entry.reading--; this.pump(entry); });
    }
    if (!entry.queue.size && !entry.reading && entry.settleIdle) {
      const settle = entry.settleIdle;
      entry.settleIdle = undefined;
      settle();
    }
  }

  private async read(entry: FolderNotes, path: string): Promise<void> {
    const uri = vscode.Uri.joinPath(entry.folder.uri, ...path.split("/"));
    let metadata: NoteMetadata | undefined;
    try {
      // An open note is read as it is in the editor, saved or not.
      const open = vscode.workspace.textDocuments?.find(document => document.uri.toString() === uri.toString());
      if (open) metadata = extractNoteMetadata(open.getText());
      else if ((await vscode.workspace.fs.stat(uri)).size <= MAX_NOTE_BYTES) {
        metadata = extractNoteMetadata(new TextDecoder("utf-8").decode(await vscode.workspace.fs.readFile(uri)));
      }
    } catch {
      metadata = undefined;
    }
    if (entry.disposed || !entry.listing?.named(path.slice(path.lastIndexOf("/") + 1)).includes(path)) return;
    const before = entry.notes.get(path);
    if (metadata) entry.notes.set(path, metadata); else entry.notes.delete(path);
    if (!sameMetadata(before, metadata)) entry.version++;
  }
}

function sameMetadata(a: NoteMetadata | undefined, b: NoteMetadata | undefined): boolean {
  if (!a || !b) return a === b;
  return a.tags.length === b.tags.length && a.aliases.length === b.aliases.length &&
    a.tags.every((tag, index) => tag === b.tags[index]) && a.aliases.every((alias, index) => alias === b.aliases[index]);
}
