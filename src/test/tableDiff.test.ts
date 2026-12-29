import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import type { computeDocumentDiff as Compute } from "../host/diffComputer";
import { DiffBlock, DocumentDiff } from "../shared/diffModel";

// What the worker does with both parts together, as it ships.
const bundled = buildSync({ entryPoints: [path.join(process.cwd(), "src/host/diffComputer.ts")], bundle: true,
  format: "cjs", platform: "node", write: false, logLevel: "error" }).outputFiles[0].text;
const loaded = { exports: {} as { computeDocumentDiff: typeof Compute } };
new Function("module", "exports", "require", bundled)(loaded, loaded.exports, require);
const compute = (original: string, modified: string, ignoreTrimWhitespace = true): DocumentDiff =>
  loaded.exports.computeDocumentDiff(original, modified, { ignoreTrimWhitespace, maxComputationTimeMs: 2000 });

const table = (...rows: string[]): string => rows.map((row, at) => `| ${row} |${at === 0 ? `\n|${" --- |".repeat(row.split("|").length)}` : ""}`).join("\n");
const lines = (blocks: readonly DiffBlock[]): number[][] => blocks.map(({ original, modified }) => [original.start, original.end, modified.start, modified.end]);
/** The changed cells as `original → modified`, with the changed characters in brackets. */
function cells(original: string, modified: string, diff: DocumentDiff): string[] {
  const marked = (text: string, range: { from: number; to: number } | null, inner: { from: number; to: number }[]): string => {
    if (!range) return "none";
    let result = "", at = range.from;
    for (const { from, to } of inner) { result += `${text.slice(at, from)}[${text.slice(from, to)}]`; at = to; }
    return result + text.slice(at, range.to);
  };
  return (diff.tables ?? []).flatMap(found => found.cells.map(cell =>
    `${marked(original, cell.original, cell.inner.map(change => change.original))} → ${marked(modified, cell.modified, cell.inner.map(change => change.modified))}`));
}

test("an edited cell and a row inserted after it are two different things", () => {
  const original = `Text\n\n${table("a | b", "one | 1", "two | 2")}\n\nEnd\n`;
  const modified = `Text\n\n${table("a | b", "one | 10", "new | 5", "two | 2")}\n\nEnd\n`;
  const diff = compute(original, modified);
  assert.deepEqual(diff.tables?.map(({ rows }) => rows), [[[0, 0], [null, 1], [1, 2]]]);
  assert.deepEqual(cells(original, modified, diff), ["1[] → 1[0]"]);
  assert.deepEqual(lines(diff.blocks), [[5, 6, 5, 7]], "adjacent rows are one change, as adjacent lines are");
});

test("a new column marks no old cell", () => {
  const original = table("Name | Quantity", "North | 5", "South | 6"), modified = table("Name | Unit | Quantity", "North | kg | 5", "South | kg | 6");
  const diff = compute(original, modified);
  assert.deepEqual(diff.tables?.[0].columns, [[0, 0], [null, 1], [1, 2]]);
  assert.deepEqual(cells(original, modified, diff), ["none → [Unit]", "none → [kg]", "none → [kg]"]);
});

test("padding alone colors the row and marks no cell", () => {
  const original = table("a | b", "East | 7"), modified = original.replace("| 7 |", "|      7 |");
  const diff = compute(original, modified);
  assert.deepEqual(lines(diff.blocks), [[3, 4, 3, 4]]);
  assert.deepEqual(cells(original, modified, diff), []);
});

test("text around and between tables is compared on its own", () => {
  const original = `Before\n\n${table("a | b", "one | 1")}\n\nBetween\n\n${table("c | d", "two | 2")}\nAfter\n`;
  const modified = `Before!\n\n${table("a | b", "one | 1!")}\n\nIn between\n\n${table("c | d", "two! | 2")}\nAfter\n`;
  const diff = compute(original, modified);
  assert.equal(diff.tables?.length, 2);
  assert.deepEqual(cells(original, modified, diff), ["1[] → 1[!]", "two[] → two[!]"]);
  assert.deepEqual(lines(diff.blocks), [[1, 2, 1, 2], [5, 6, 5, 6], [7, 8, 7, 8], [11, 12, 11, 12]]);
});

test("a table only one side has is an ordinary added or removed block", () => {
  const diff = compute("Before\n\nAfter\n", `Before\n\n${table("a | b", "one | 1")}\n\nAfter\n`);
  assert.deepEqual(diff.tables ?? [], []);
  assert.equal(diff.blocks.length, 1);
});

test("outside the changed lines both sides are the same, whatever is edited", () => {
  let seed = 11;
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  const word = (): string => ["red", "green", "blue", "one", "two", "", "a longer value", "x"][random(8)];
  for (let round = 0; round < 150; round++) {
    const document = Array.from({ length: 2 + random(4) }, () => random(3) === 0 ? [`Text ${word()}`, `More ${word()}`]
      : { columns: 1 + random(4), rows: Array.from({ length: 1 + random(6) }, () => [word(), word(), word(), word()]) });
    const write = (parts: typeof document): string => parts.map(part => Array.isArray(part) ? part.join("\n")
      : table(...[["h1", "h2", "h3", "h4"], ...part.rows].map(row => row.slice(0, part.columns).join(" | ")))).join("\n\n") + "\n";
    const original = write(document);
    for (const part of document) {
      if (Array.isArray(part)) { if (random(3) === 0) part[random(2)] = `Text ${word()}`; continue; }
      if (random(2)) part.rows[random(part.rows.length)][random(4)] = word();
      if (random(3) === 0) part.rows.splice(random(part.rows.length + 1), 0, [word(), word(), word(), word()]);
      if (random(4) === 0 && part.rows.length > 1) part.rows.splice(random(part.rows.length), 1);
      if (random(5) === 0) part.columns = 1 + random(4);
    }
    const modified = write(document), diff = compute(original, modified, random(2) === 0);
    const kept = (text: string, side: "original" | "modified"): string => text.split("\n")
      .filter((_, at) => !diff.blocks.some(block => block[side].start <= at + 1 && at + 1 < block[side].end)).map(line => line.trim()).join("\n");
    assert.equal(kept(original, "original"), kept(modified, "modified"), `round ${round}\n${original}\n=====\n${modified}`);
    diff.blocks.reduce((last, block) => {
      assert.ok(block.original.start >= last.original.end && block.modified.start >= last.modified.end, "blocks stay in order");
      return block;
    }, { original: { start: 1, end: 1 }, modified: { start: 1, end: 1 }, inner: [] } as DiffBlock);
  }
});
