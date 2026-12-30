import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createWikiNoteIndex, WikiNoteIndex } from "../shared/wikiLinkResolution";

// The real disk under a stand-in for VS Code that finds no file: what is left to keep a file safe is the disk itself.
class FileSystemError extends Error { code = "FileNotFound"; }
const uri = (file: string): any => ({ scheme: "file", fsPath: file, path: file });
const api = { FileSystemError, FileType: { Directory: 2 }, Uri: { joinPath: (base: any, ...parts: string[]) => uri(path.join(base.fsPath, ...parts)) },
  workspace: { getConfiguration: () => ({ get: () => undefined }), getWorkspaceFolder: () => undefined, fs: { stat: async () => { throw new FileSystemError(); }, writeFile: async () => { throw new Error("not for files on disk"); } } } };
const loader = Module as unknown as { _load(name: string, ...rest: unknown[]): unknown }, load = loader._load;
loader._load = (name, ...rest) => name === "vscode" ? api : load(name, ...rest);
const { createNote } = require("../host/noteCreation") as typeof import("../host/noteCreation");
const { noteFileGlob } = require("../host/workspaceNoteIndex") as typeof import("../host/workspaceNoteIndex");
const { noteTitleContext, writeNoteTitles } = require("../host/noteTitles") as typeof import("../host/noteTitles");
loader._load = load;

const made: string[] = [];
after(async () => { for (const directory of made) await rm(directory, { recursive: true }); });
const folder = async (): Promise<{ root: string; folder: any }> => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mlrt-notes-"));
  made.push(root);
  return { root, folder: { uri: uri(root), name: "work", index: 0 } };
};

test("a new note is an empty file, with the folders it needs", async () => {
  const { root, folder: work } = await folder(), note = await createNote(work, "a/b/New note");
  assert.equal(note.created, true);
  assert.equal(await readFile(path.join(root, "a", "b", "New note.md"), "utf8"), "");
});

test("a file that appeared in the meantime is not written over", async () => {
  const { root, folder: work } = await folder();
  await writeFile(path.join(root, "Taken.md"), "text");
  assert.equal((await createNote(work, "Taken")).created, false);
  assert.equal(await readFile(path.join(root, "Taken.md"), "utf8"), "text");
  assert.deepEqual(await readdir(root), ["Taken.md"]);
});

test("notes asked for at the same moment are created once", async () => {
  const { folder: work } = await folder();
  const made = await Promise.all(Array.from({ length: 8 }, () => createNote(work, "Once")));
  assert.equal(made.filter(({ created }) => created).length, 1);
});

test("a template that counts notes writes nothing until all of them are known", () => {
  const templates = [{ name: "Day", title: "Day", shortcut: "" }, { name: "Next", title: "ZK-{{number:000}}", shortcut: "" }];
  const written = (notes: WikiNoteIndex | undefined): string[] => writeNoteTitles(templates, noteTitleContext(undefined, {}, notes)).map(each => each.title);
  assert.deepEqual(written(createWikiNoteIndex(["ZK-007.md"])), ["Day", "ZK-008"]);
  assert.deepEqual(written(createWikiNoteIndex([])), ["Day", "ZK-001"]);
  assert.deepEqual(written(createWikiNoteIndex(["ZK-007.md"], false)), ["Day"], "a listing that was cut off");
  assert.deepEqual(written(undefined), ["Day"]);
});

test("the search for one name takes it as it is, in either case and either form of its accents", () => {
  assert.equal(noteFileGlob("a1"), "**/{[aA]1,[aA]1.[mM][dD]}");
  assert.equal(noteFileGlob("{x},*?"), "**/{[{][xX][}][,][*][?],[{][xX][}][,][*][?].[mM][dD]}");
  assert.equal(noteFileGlob("\u00e9"), "**/{[\u00e9\u00c9],[\u00e9\u00c9].[mM][dD],[eE]\u0301,[eE]\u0301.[mM][dD]}");
});
