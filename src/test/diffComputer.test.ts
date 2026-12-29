import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import type { computeDocumentDiff as Compute } from "../host/diffComputer";

// The engine is an ES module that only the bundler can include, so what is tested is what ships.
const bundled = buildSync({ entryPoints: [path.join(process.cwd(), "src/host/diffComputer.ts")], bundle: true,
  format: "cjs", platform: "node", write: false, logLevel: "error" }).outputFiles[0].text;
const loaded = { exports: {} as { computeDocumentDiff: typeof Compute } };
new Function("module", "exports", "require", bundled)(loaded, loaded.exports, require);
const compute = (original: string, modified: string, ignoreTrimWhitespace = true) =>
  loaded.exports.computeDocumentDiff(original, modified, { ignoreTrimWhitespace, maxComputationTimeMs: 5000 });
const lines = (diff: ReturnType<typeof compute>) => diff.blocks.map(block =>
  [block.original.start, block.original.end, block.modified.start, block.modified.end]);

test("the engine's answer becomes blocks of changed lines", () => {
  const original = "# Title\n\nSome **bold** text.\n\nStays\n\nLast\n";
  const modified = "# Title\n\nSome __bold__ text.\n\nStays\n\nNew\n\nLast\n";
  const diff = compute(original, modified);
  assert.equal(diff.exact, true);
  assert.equal(diff.blocks[0].inner.length, 2, "both pairs of asterisks");
  assert.deepEqual(lines(diff)[0], [3, 4, 3, 4]);
  assert.equal(diff.blocks.length, 2);
  assert.equal(diff.blocks[1].original.start, diff.blocks[1].original.end, "the paragraph is only added");
  assert.deepEqual(compute(original, original).blocks, []);
});

test("whitespace at the end of a line counts only when the setting asks for it", () => {
  assert.deepEqual(compute("a\nb\n", "a\nb  \n").blocks, []);
  assert.deepEqual(lines(compute("a\nb\n", "a\nb  \n", false)), [[2, 3, 2, 3]]);
  // Ignored whitespace earlier in the text does not shift the changes after it.
  const mixed = compute("a\nred\n", "a  \nblue\n");
  assert.deepEqual(lines(mixed), [[2, 3, 2, 3]]);
  assert.equal("a  \nblue\n".slice(mixed.blocks[0].inner[0].modified.from, mixed.blocks[0].inner.at(-1)!.modified.to), "blue");
});

test("a long document is compared quickly enough to follow typing", () => {
  const original = Array.from({ length: 5000 }, (_, line) => `Line ${line} with ordinary words.`).join("\n");
  const modified = original.replace(/^Line (\d*00) /gm, "Line $1 changed ");
  const started = performance.now();
  assert.equal(compute(original, modified).blocks.length, 49, "lines 100 to 4900");
  // About 20 ms. The engine gives up after 5 s, and an answer from there would be a rough one.
  assert.ok(performance.now() - started < 4000);
});
