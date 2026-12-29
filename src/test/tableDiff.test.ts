import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import type { computeDocumentDiff as Compute } from "../host/diffComputer";
import { DiffBlock, DocumentDiff } from "../shared/diffModel";
import { withTables } from "../shared/tableDiff";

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

/** Two texts, and what the engine says about them, frozen the way it was. */
function brokenCompare(): { original: string; modified: string; engine: DocumentDiff; before: string } {
  const original = `Old\n${table("a | b", "one | 1")}\n\nBelow\n`, modified = `New\n${table("a | c", "one | 2")}\n\nAfter\n`;
  const block = (line: number): DiffBlock => ({ original: { start: line, end: line + 1 }, modified: { start: line, end: line + 1 }, inner: [] });
  const engine: DocumentDiff = { exact: true, blocks: [block(1), { ...block(2), original: { start: 2, end: 7 }, modified: { start: 2, end: 7 } }] };
  return { original, modified, engine, before: JSON.stringify(engine) };
}

test("a comparison of tables that misses a change leaves the engine's answer as it was", () => {
  const { original, modified, engine, before } = brokenCompare();
  const result = withTables(original, modified, engine, () => ({ blocks: [], exact: true }), { ignoreTrimWhitespace: true, outOfTime: () => false });
  assert.equal(result, engine);
  assert.equal(JSON.stringify(result), before);
});

test("a comparison of tables that fails leaves the engine's answer as it was", () => {
  const { original, modified, engine, before } = brokenCompare();
  const result = withTables(original, modified, engine, () => { throw new Error("no memory"); }, { ignoreTrimWhitespace: true, outOfTime: () => false });
  assert.equal(result, engine);
  assert.equal(JSON.stringify(result), before);
});

test("a table there is no time for is compared as text, and the others still by cell", () => {
  const small = (value: number): string => table("a | b", `one | ${value}`);
  const large = (value: string): string => table("k | v", ...Array.from({ length: 300 }, (_, row) => `${value} ${row} | ${value}${row}`));
  const original = `${small(1)}\n\nBetween\n\n${large("old")}\n`, modified = `${small(2)}\n\nBetween\n\n${large("new")}\n`;
  const engine = compute(original, modified);
  let asked = 0;
  const result = withTables(original, modified, engine, (old, now) => old.length > 100
    ? { exact: true, blocks: [{ original: { start: 1, end: old.split("\n").length + 1 }, modified: { start: 1, end: now.split("\n").length + 1 }, inner: [] }] }
    : { exact: true, blocks: [] }, { ignoreTrimWhitespace: true, outOfTime: () => ++asked > 40 });
  assert.deepEqual(result.tables?.map(found => found.original.start), [1]);
  assert.deepEqual(lines(result.blocks), [[3, 4, 3, 4], [7, 309, 7, 309]]);
});

test("a long run of spaces inside a row takes no time of its own", () => {
  const row = (text: string): string => `| a |\n| --- |\n| ${text}${" ".repeat(200_000)}x |\n`, started = performance.now();
  assert.equal(compute(row("b"), row("c")).blocks.length, 1);
  assert.ok(performance.now() - started < 5000, "it took over 40 seconds when the spaces were searched from each of them");
});

test("outside the changed lines both sides are the same, whatever is edited", () => {
  let seed = 11, asTables = 0, touchedTables = 0;
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  const word = (): string => ["red", "green", "blue", "one", "two", "", "a longer value", "x"][random(8)];
  for (let round = 0; round < 150; round++) {
    const document = Array.from({ length: 2 + random(4) }, () => random(3) === 0 ? [`Text ${word()}`, `More ${word()}`]
      : { columns: 1 + random(4), rows: Array.from({ length: 1 + random(6) }, () => [word(), word(), word(), word()]) });
    const write = (parts: typeof document): string => parts.map(part => Array.isArray(part) ? part.join("\n")
      : table(...[["h1", "h2", "h3", "h4"], ...part.rows].map(row => row.slice(0, part.columns).join(" | ")))).join("\n\n") + "\n";
    const original = write(document), kinds = JSON.stringify(document.map(part => Array.isArray(part) ? null : part));
    for (const part of document) {
      if (Array.isArray(part)) { if (random(3) === 0) part[random(2)] = `Text ${word()}`; continue; }
      if (random(2)) part.rows[random(part.rows.length)][random(4)] = word();
      if (random(3) === 0) part.rows.splice(random(part.rows.length + 1), 0, [word(), word(), word(), word()]);
      if (random(4) === 0 && part.rows.length > 1) part.rows.splice(random(part.rows.length), 1);
      if (random(5) === 0) part.columns = 1 + random(4);
    }
    const ignoring = random(2) === 0, modified = write(document), diff = compute(original, modified, ignoring);
    if (kinds !== JSON.stringify(document.map(part => Array.isArray(part) ? null : part))) { touchedTables++; if (diff.tables?.length) asTables++; }
    const kept = (text: string, side: "original" | "modified"): string => text.split("\n")
      .filter((_, at) => !diff.blocks.some(block => block[side].start <= at + 1 && at + 1 < block[side].end)).map(line => ignoring ? line.trim() : line).join("\n");
    assert.equal(kept(original, "original"), kept(modified, "modified"), `round ${round}\n${original}\n=====\n${modified}`);
    diff.blocks.reduce((last, block) => {
      assert.ok(block.original.start >= last.original.end && block.modified.start >= last.modified.end, "blocks stay in order");
      return block;
    }, { original: { start: 1, end: 1 }, modified: { start: 1, end: 1 }, inner: [] } as DiffBlock);
  }
  // Where the tables could not be used, the engine's answer would pass as well.
  assert.ok(asTables > 80 && asTables >= touchedTables * 0.85, `${asTables} of ${touchedTables} documents with a changed table were compared by cell`);
});
