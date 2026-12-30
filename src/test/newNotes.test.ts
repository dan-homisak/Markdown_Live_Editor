import assert from "node:assert/strict";
import { test } from "node:test";
import { folderSegments, newNotePath } from "../shared/newNotes";

const path = (link: string, source = "projects/Draft.md", folder = "", windows = false): string | null => {
  const made = newNotePath(link, source, folder, windows);
  return "path" in made ? made.path : null;
};

test("a note a bare link names goes beside the linking note, or where the setting says", () => {
  assert.equal(path("Idea"), "projects/Idea");
  assert.equal(path("Idea", "Draft.md"), "Idea");
  assert.equal(path("Idea", undefined, "/"), "Idea");
  assert.equal(path("Idea", undefined, " inbox/new/ "), "inbox/new/Idea");
  assert.equal(path("Idea", undefined, "inbox\\new"), "inbox/new/Idea");
  assert.equal(path("Idea", undefined, "../outside"), null);
  assert.deepEqual([folderSegments(""), folderSegments("/"), folderSegments("a//b")], [[], [], null]);
});

test("a path in the link is kept, and read as a link's path is looked up", () => {
  assert.equal(path("areas/Idea", undefined, "inbox"), "areas/Idea");
  assert.equal(path("/Idea", undefined, "inbox"), "Idea");
  assert.equal(path("./Idea", undefined, "inbox"), "projects/Idea");
  assert.equal(path("../Idea", undefined, "inbox"), "Idea");
});

test("only a Markdown note inside the folder is created", () => {
  assert.equal(path("Idea.md"), "projects/Idea");
  assert.equal(path("Idea.MD"), "projects/Idea");
  for (const name of ["v1.2 notes", "2026.12.30", "Release 1.2"]) assert.equal(path(name), `projects/${name}`);
  for (const name of ["pic.png", "notes.txt", "note.markdown", "run.sh", "a/b.js"]) assert.equal(path(name), null, name);
  for (const name of ["../../Idea", "../../../etc/Idea", "a/../../../b", "/../Idea", "a//b", ".hidden", "a/.git/b", "C:\\Idea", "javascript:alert(1)", "a\\b", "", " "]) {
    assert.equal(path(name), null, JSON.stringify(name));
  }
  assert.equal(path("What?"), "projects/What?");
  assert.equal(path("What?", undefined, "", true), null, "not a name on Windows");
});

test("a link to a folder creates no note named after it", () => {
  for (const name of [".", "..", "./", "../", "/", "areas/.", "areas/..", "areas/", "./."]) assert.equal(path(name), null, JSON.stringify(name));
});

test("the name of a month or a weekday after a dot is no file type", () => {
  for (const name of ["30.Dec", "30.december", "1.Sat"]) assert.equal(path(name), `projects/${name}`);
});
