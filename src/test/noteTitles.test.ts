import assert from "node:assert/strict";
import test from "node:test";
import { cleanNotePath, expandNoteTitle, NoteTitleContext, noteTitleShortcutMatches, noteTitleTemplates, notePathProblem } from "../shared/noteTitles";

const now = new Date(2026, 11, 30, 14, 5);
const context: NoteTitleContext = { now, weekStart: 0, dateFormat: "YYYY-MM-DD", timeFormat: "HH:mm", title: "Plan", folder: "projects", workspace: "vault",
  heading: "What? Why/how: [[x]]", properties: { client: "Acme", tags: ["a", "b"], count: 3, nested: { a: 1 }, due: null }, selection: " kick off\nnow ", noteNames: [], random: () => 0 };
const expand = (template: string, change: Partial<NoteTitleContext> = {}): string => expandNoteTitle(template, { ...context, ...change });

test("dates and times", () => {
  assert.equal(expand("{{date:YYYYMMDDHHmm}}"), "202612301405");
  assert.equal(expand("{{date}} Meeting"), "2026-12-30 Meeting");
  assert.equal(expand("{{ DATE }} {{time}}"), "2026-12-30 14-05", "a file name cannot hold a colon");
  assert.equal(expand("{{date(next friday):MMM D}}"), "Jan 8");
  assert.equal(expand("{{date(tomorrow)}}"), "2026-12-31");
  assert.equal(expand("{{date:YYYY/MM}}/{{date}}"), "2026/12/2026-12-30", "a slash in the template is a folder");
});

test("what is known about the note", () => {
  assert.equal(expand("{{title}} {{date}}"), "Plan 2026-12-30");
  assert.equal(expand("{{workspace}}-{{folder}}"), "vault-projects");
  assert.equal(expand("{{heading}}"), "What Why-how- x");
  assert.equal(expand("{{property:client}} {{property:tags}} {{property:count}}"), "Acme a, b 3");
  assert.equal(expand("{{property:Client}}"), "Acme", "capitals do not matter");
  assert.equal(expand("{{date}} {{selection}}"), "2026-12-30 kick off now");
});

test("a value that is missing is left out, a name that is unknown stays to be seen", () => {
  assert.equal(expand("{{date}} {{heading}} x", { heading: undefined }), "2026-12-30 x");
  assert.equal(expand("{{property:nested}}{{property:due}}{{property:none}}a"), "a");
  assert.equal(expand("{{dte}} {{date(no such day)}}"), "{{dte}} {{date(no such day)}}");
  assert.equal(expand("{{property:constructor}}a"), "a");
  assert.equal(expand("{{date}} "), "2026-12-30 ", "the space before what is typed next is kept");
});

test("numbers go on from the highest in the folder", () => {
  const noteNames = ["ZK-0007 First", "zk-0011", "ZK-12 other", "ZK-2026-12-30", "9", "2026-12-30", "104 Notes"];
  assert.equal(expand("ZK-{{number:0000}} ", { noteNames }), "ZK-0012 ");
  assert.equal(expand("ZK-{{number}}", { noteNames }), "ZK-13", "a date is not a number");
  assert.equal(expand("New {{number}}", { noteNames }), "New 1");
  assert.equal(expand("{{number}}", { noteNames }), "105");
  assert.equal(expand("a{{number:00}}", { noteNames: ["a98", "a99"] }), "a100");
});

test("random letters and digits", () => {
  assert.match(expand("{{random}}", { random: Math.random }), /^[a-z0-9]{4}$/u);
  assert.match(expand("{{random:8}}", { random: Math.random }), /^[a-z0-9]{8}$/u);
  assert.equal(expand("{{random:999}}").length, 32);
});

test("templates come from two settings tables", () => {
  assert.deepEqual(noteTitleTemplates({ Timestamp: "{{date:YYYYMMDDHHmm}}", Date: "", Bad: 5, " Day ": "{{date}}" }, { timestamp: "Ctrl+Alt+T", Gone: "F1", " Day ": "nonsense+key" }),
    [{ name: "Timestamp", title: "{{date:YYYYMMDDHHmm}}", shortcut: "Ctrl+Alt+T" }, { name: "Day", title: "{{date}}", shortcut: "" }]);
  assert.deepEqual(noteTitleTemplates(null, null), []);
  assert.deepEqual(noteTitleTemplates(["a"], "x"), []);
});

test("a note's path is one that every place can hold", () => {
  assert.equal(cleanNotePath("2026-12-30 "), "2026-12-30");
  assert.equal(cleanNotePath("a/ b /c.md"), "a/b/c");
  for (const good of ["Note", "folder/Note", "v1.2 notes", "Über 日本", "What?"]) assert.equal(notePathProblem(good, false), null, good);
  for (const bad of ["", "a/", "/a", "../a", "a/../b", "./a", ".hidden", "a/.git/b", "a\\b", "a:b", "a\u0000b", "a\nb", "a|b", "a#b", "a^b", "[a]", "x".repeat(260)]) {
    assert.ok(notePathProblem(bad, false), JSON.stringify(bad));
  }
  for (const bad of ["What?", "a*b", "a<b", "CON", "folder/nul", "name.", "name "]) assert.ok(notePathProblem(bad, true), bad);
});

test("a shortcut matches by the key as well, because Option types other characters", () => {
  const event = (key: string, code: string, held: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>>) =>
    ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...held });
  assert.ok(noteTitleShortcutMatches("Ctrl+Alt+T", event("†", "KeyT", { ctrlKey: true, altKey: true })));
  assert.ok(noteTitleShortcutMatches("Alt+1", event("¡", "Digit1", { altKey: true })));
  assert.ok(noteTitleShortcutMatches("Ctrl+T", event("t", "KeyK", { ctrlKey: true })), "otherwise by the character");
  assert.equal(noteTitleShortcutMatches("Ctrl+T", event("k", "KeyT", { ctrlKey: true })), false);
  assert.equal(noteTitleShortcutMatches("Alt+T", event("†", "KeyT", { ctrlKey: true, altKey: true })), false);
  assert.equal(noteTitleShortcutMatches("", event("t", "KeyT", {})), false);
});

test("a number that outgrew its width goes on, and a date after the prefix is still none", () => {
  assert.equal(expand("a{{number:00}}", { noteNames: ["a98", "a99", "a100"] }), "a101");
  assert.equal(expand("a{{number:00}}", { noteNames: ["a99", "a100", "a101", "a20261230"] }), "a102");
  assert.equal(expand("{{number:000}}", { noteNames: ["007", "20261230 Meeting", "202612301405"] }), "008");
});
