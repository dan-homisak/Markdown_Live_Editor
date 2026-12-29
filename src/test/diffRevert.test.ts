import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import type { computeDocumentDiff as Compute } from "../host/diffComputer";
import { DocumentDiff, TextRange } from "../shared/diffModel";
import { revertBlock, RevertEdit, revertSelection } from "../shared/diffRevert";

const bundled = buildSync({ entryPoints: [path.join(process.cwd(), "src/host/diffComputer.ts")], bundle: true,
  format: "cjs", platform: "node", write: false, logLevel: "error" }).outputFiles[0].text;
const loaded = { exports: {} as { computeDocumentDiff: typeof Compute } };
new Function("module", "exports", "require", bundled)(loaded, loaded.exports, require);
const compute = (original: string, modified: string, ignoreTrimWhitespace = false): DocumentDiff =>
  loaded.exports.computeDocumentDiff(original, modified, { ignoreTrimWhitespace, maxComputationTimeMs: 2000 });

function applied(text: string, edits: readonly RevertEdit[]): string {
  let result = "", at = 0;
  for (const { from, to, insert } of edits) {
    assert.ok(from >= at && to >= from && to <= text.length, "edits are in order and inside the text");
    result += text.slice(at, from) + insert;
    at = to;
  }
  return result + text.slice(at);
}
const block = (original: string, modified: string, index: number): string => applied(modified, revertBlock(original, modified, compute(original, modified).blocks[index]));
/** Reverts what `chosen` marks in the modified text; the brackets are not part of it. */
function selected(original: string, marked: string, ignoreTrimWhitespace = false): string {
  const from = marked.indexOf("⟦"), to = marked.indexOf("⟧") - 1, modified = marked.replace(/[⟦⟧]/gu, "");
  return applied(modified, revertSelection(original, modified, compute(original, modified, ignoreTrimWhitespace), [{ from, to } satisfies TextRange]));
}

test("one block comes back and the others stay", () => {
  const original = "one\ntwo\nthree\nfour\nfive\n", modified = "one!\ntwo\nthree\nfour!\nfive\n";
  assert.equal(block(original, modified, 0), "one\ntwo\nthree\nfour!\nfive\n");
  assert.equal(block(original, modified, 1), "one!\ntwo\nthree\nfour\nfive\n");
});

test("added lines go and removed lines return, also at either end of a text without a last line break", () => {
  assert.equal(block("a\nb", "a\nnew\nb", 0), "a\nb");
  assert.equal(block("a\nold\nb", "a\nb", 0), "a\nold\nb");
  assert.equal(block("a", "a\nnew", 0), "a");
  assert.equal(block("a\nold", "a", 0), "a\nold");
  assert.equal(block("a", "new\na", 0), "a");
  assert.equal(block("old\na", "a", 0), "old\na");
  assert.equal(block("a\n", "", 0), "a\n");
  assert.equal(block("", "a\n", 0), "");
});

test("a selection brings over the characters it meets and no others", () => {
  assert.equal(selected("the old cat and the old dog\n", "the ⟦new⟧ cat and the new dog\n"), "the old cat and the new dog\n");
  assert.equal(selected("the old cat and the old dog\n", "the n⟦ew cat and the ne⟧w dog\n"), "the old cat and the old dog\n");
  assert.equal(selected("the old cat\n", "the new⟦ cat⟧\n"), "the new cat\n", "touching is not meeting");
  assert.equal(selected("a very old cat\n", "a⟦ old⟧ cat\n"), "a very old cat\n", "text that is gone returns when its place is inside or at the edge");
  assert.equal(selected("gone\na line\n", "⟦a line⟧\n"), "a line\n", "and lines that are gone do not, beside a selected one");
});

test("of added lines, the selected ones go", () => {
  assert.equal(selected("a\nz\n", "a\nb\nc⟦c\ndd⟧\ne\nz\n"), "a\nb\ne\nz\n");
  assert.equal(selected("a", "a\nb\n⟦c⟧"), "a\nb");
});

test("a selected cell comes back without its row", () => {
  const original = "| a | b |\n| --- | --- |\n| apples | 1 |\n| pears | 2 |\n";
  assert.equal(selected(original, "| a | b |\n| --- | --- |\n| apples! | ⟦11⟧ |\n| pears | 2 |\n"), "| a | b |\n| --- | --- |\n| apples! | 1 |\n| pears | 2 |\n");
  assert.equal(selected(original, "| a | b |\n| --- | --- |\n| apples | 1 |\n| pl⟦um⟧s | 5 |\n| pears | 2 |\n"), original, "an added row goes as a whole");
});

test("bringing every block over gives the original back, whatever changed", () => {
  let seed = 17;
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  const line = (): string => ["", "text", "more text here", "| a | b |", "| --- | --- |", "| x | 1 |", "| y | 22 |", "  indented", "- item"][random(9)];
  for (let round = 0; round < 400; round++) {
    const lines = Array.from({ length: random(12) }, line), changed = [...lines];
    for (let edit = random(5); edit > 0; edit--) changed.splice(random(changed.length + 1), random(3), ...Array.from({ length: random(3) }, line));
    const ending = (): string => random(2) ? "\n" : "", original = lines.join("\n") + ending(), modified = changed.join("\n") + ending();
    const { blocks } = compute(original, modified);
    // From the last to the first, so that the lines of those above stay where they are.
    let text = modified;
    for (const each of [...blocks].reverse()) text = applied(text, revertBlock(original, text, each));
    assert.equal(text, original, JSON.stringify({ original, modified, blocks }));
    const all = applied(modified, revertSelection(original, modified, { blocks, exact: true }, [{ from: -1, to: modified.length + 1 }]));
    assert.equal(all, original, `selected as a whole ${JSON.stringify({ original, modified, blocks })}`);
  }
});
