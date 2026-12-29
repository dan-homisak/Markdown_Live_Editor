import assert from "node:assert/strict";
import test from "node:test";
import { alignedLines, documentDiff, TextReplacement } from "../shared/diffModel";

/** The replacement that turns `before` into `after` at the first place `before` occurs. */
const swap = (text: string, before: string, after: string, at = text.indexOf(before)): TextReplacement =>
  ({ from: at, to: at + before.length, insert: after });
const lines = (diff: ReturnType<typeof documentDiff>) => diff.blocks.map(block =>
  [block.original.start, block.original.end, block.modified.start, block.modified.end]);

test("a changed word is one line on each side, with only the word marked", () => {
  const original = "one\ntwo words\nthree\n";
  const diff = documentDiff(original, "one\ntwo birds\nthree\n", [swap(original, "words", "birds")]);
  assert.deepEqual(lines(diff), [[2, 3, 2, 3]]);
  assert.deepEqual(diff.blocks[0].inner, [{ original: { from: 8, to: 13 }, modified: { from: 8, to: 13 } }]);
  assert.equal(diff.exact, true);
});

test("an added line takes no line on the original side", () => {
  const diff = documentDiff("a\nb\n", "a\nx\nb\n", [{ from: 2, to: 2, insert: "x\n" }]);
  assert.deepEqual(lines(diff), [[2, 2, 2, 3]]);
  // The same edit may be described from the end of the line before.
  assert.deepEqual(lines(documentDiff("a\nb\n", "a\nx\nb\n", [{ from: 1, to: 1, insert: "\nx" }])), [[2, 2, 2, 3]]);
});

test("a removed line takes no line on the modified side", () => {
  assert.deepEqual(lines(documentDiff("a\nx\nb", "a\nb", [{ from: 2, to: 4, insert: "" }])), [[2, 3, 2, 2]]);
});

test("a line added after a last line without a line break", () => {
  assert.deepEqual(lines(documentDiff("a", "a\nb", [{ from: 1, to: 1, insert: "\nb" }])), [[2, 2, 2, 3]]);
});

test("text added to an empty document, and all of it removed", () => {
  assert.deepEqual(lines(documentDiff("", "a", [{ from: 0, to: 0, insert: "a" }])), [[1, 2, 1, 2]]);
  assert.deepEqual(lines(documentDiff("a\nb", "", [{ from: 0, to: 3, insert: "" }])), [[1, 3, 1, 2]]);
});

test("changes on touching lines are one block and later offsets follow the edits before them", () => {
  const original = "aa\nbb\ncc\ndd\nee\n";
  const diff = documentDiff(original, "aaa\nbbb\ncc\ndd\ne\n", [
    { from: 2, to: 2, insert: "a" }, { from: 5, to: 5, insert: "b" }, { from: 13, to: 14, insert: "" }]);
  assert.deepEqual(lines(diff), [[1, 3, 1, 3], [5, 6, 5, 6]]);
  assert.equal(diff.blocks[0].inner.length, 2);
  assert.deepEqual(diff.blocks[1].inner, [{ original: { from: 13, to: 14 }, modified: { from: 15, to: 15 } }]);
});

test("a result that does not lead to the modified text is not trusted", () => {
  const diff = documentDiff("a\nb\n", "a\nc\n", [{ from: 0, to: 1, insert: "z" }]);
  assert.equal(diff.exact, false);
  assert.deepEqual(lines(diff), [[1, 4, 1, 4]], "everything is shown as changed");
  for (const replacements of [[{ from: 3, to: 1, insert: "" }], [{ from: 0, to: 99, insert: "" }],
    [{ from: 2, to: 3, insert: "" }, { from: 0, to: 1, insert: "" }]]) {
    assert.equal(documentDiff("a\nb\n", "a\nc\n", replacements).exact, false);
  }
  assert.deepEqual(documentDiff("same", "same", []).blocks, []);
});

test("lines that share unchanged text start at the same height", () => {
  // Lines 2 and 3 were edited; a line was added between them.
  const original = "top\nfirst old\nsecond old\nend\n";
  const modified = "top\nfirst new\nadded\nsecond new\nend\n";
  const diff = documentDiff(original, modified, [
    { from: 10, to: 13, insert: "new\nadded" }, { from: 21, to: 24, insert: "new" }]);
  assert.deepEqual(lines(diff), [[2, 4, 2, 5]]);
  assert.deepEqual(alignedLines(original, modified, diff), [[2, 2], [3, 4], [4, 5]]);
});

test("after a pure insertion or removal the next lines meet again", () => {
  const added = documentDiff("a\nb\n", "a\nx\ny\nb\n", [{ from: 2, to: 2, insert: "x\ny\n" }]);
  assert.deepEqual(alignedLines("a\nb\n", "a\nx\ny\nb\n", added), [[2, 2], [2, 4]]);
});
