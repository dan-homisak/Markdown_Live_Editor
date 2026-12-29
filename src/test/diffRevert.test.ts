import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import type { computeDocumentDiff as Compute } from "../host/diffComputer";
import { DocumentDiff, TextRange } from "../shared/diffModel";
import { RevertEdit, Reverts } from "../shared/diffRevert";
import { parseMarkdownTables } from "../shared/tableModel";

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
const block = (original: string, modified: string, index: number): string => applied(modified, new Reverts(original, modified, compute(original, modified)).block(index));
/** Reverts what the brackets in the modified text enclose. They are not part of it. */
function selected(original: string, marked: string, ignoreTrimWhitespace = false): string {
  const from = marked.indexOf("⟦"), to = marked.indexOf("⟧") - 1, modified = marked.replace(/[⟦⟧]/gu, "");
  return applied(modified, new Reverts(original, modified, compute(original, modified, ignoreTrimWhitespace)).selection([{ from, to } satisfies TextRange]));
}
/** Reverts the cells of the first table for which `chosen` holds. Row 0 is the header. */
function cells(original: string, modified: string, chosen: (row: number, column: number) => boolean): string {
  const [table] = parseMarkdownTables(modified);
  const ranges = [table.header, ...table.body].flatMap((row, index) => row.cells.filter((_, column) => chosen(index, column)).map(({ start, end }) => ({ from: start, to: end })));
  return applied(modified, new Reverts(original, modified, compute(original, modified)).selection(ranges));
}
const table = (...rows: string[]): string => rows.map((row, index) => index === 0 ? `| ${row} |\n|${row.split("|").map(() => " --- ").join("|")}|\n` : `| ${row} |\n`).join("");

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
  assert.equal(selected("a very old cat\n", "a⟦ old⟧ cat\n"), "a old cat\n", "so is a place where text is gone, as in the stock diff");
  assert.equal(selected("a very old cat\n", "⟦a old⟧ cat\n"), "a very old cat\n", "around it, the text returns");
  assert.equal(selected("gone\na line\n", "⟦a line⟧\n"), "a line\n", "lines that are gone stay so beside a selected one");
  assert.equal(selected("gone\na line\ngone", "⟦a line⟧"), "gone\na line\ngone", "except with the whole text");
  assert.equal(selected("one\ngone\ntwo\n", "on⟦e\nt⟧wo\n"), "one\ngone\ntwo\n", "and return when it reaches across their place");
});

test("of added lines, the selected ones go", () => {
  assert.equal(selected("a\nz\n", "a\nb\nc⟦c\ndd⟧\ne\nz\n"), "a\nb\ne\nz\n");
  assert.equal(selected("a", "a\nb\n⟦c⟧"), "a\nb");
});

test("a selected cell comes back without its row, and with its own padding", () => {
  const original = "| a      | b | c |\n| ------ | --- | --- |\n| apples | 1 | red |\n| pears  | 2 | green |\n", modified = original.replace("| apples | 1 |", "| apples too | 11 |");
  assert.equal(cells(original, modified, (row, column) => row === 1 && column === 1), modified.replace("| 11 |", "| 1 |"));
  assert.equal(cells(original, modified, (row, column) => row === 1 && column === 0), modified.replace("| apples too |", "| apples |"));
  assert.equal(cells(original, modified, row => row === 1), original);
  assert.equal(cells(original, modified, row => row === 2), modified, "a row without a change has nothing to bring over");
  const padded = original.replace("| apples | 1 |", "| oranges|  1 |").replace("| pears  |", "| pears   |");
  assert.equal(cells(original, padded, (row, column) => row === 1 && column === 0), original.replace("| pears  |", "| pears   |"), "with its last change a row is the original's again, down to the spaces");
});

test("text selected in a cell brings over that text", () => {
  const original = table("a | b", "the old cat and the old dog | 1"), marked = table("a | b", "the ⟦new⟧ cat and the new dog | 1");
  assert.equal(selected(original, marked), table("a | b", "the old cat and the new dog | 1"));
});

test("rows come over when all of them is selected, and removed ones with the rows beside them", () => {
  const short = table("a | b", "apples | 1", "pears | 2"), long = table("a | b", "apples | 1", "plums | 5", "pears | 2");
  assert.equal(cells(short, long, row => row === 2), short);
  assert.equal(cells(short, long, (row, column) => row === 2 && column === 0), long, "one cell of an added row cannot");
  assert.equal(cells(long, short, row => row === 1 || row === 2), long);
  assert.equal(cells(long, short, row => row === 1), short);
  const end = table("a | b", "apples | 1");
  assert.equal(cells(short, end, row => row === 1), end, "nothing below the last row is selected");
  assert.equal(cells(short, end, () => true), short, "except with the whole table");
});

test("a table that is new or altogether different comes over as a whole or not at all", () => {
  const added = `Above.\n\n${table("a | b", "one | 1")}\nBelow.\n`;
  assert.equal(cells("Above.\n\nBelow.\n", added, row => row === 0), added);
  assert.equal(parseMarkdownTables(cells("Above.\n\nBelow.\n", added, () => true)).length, 0);
  const other = `Above.\n\n${table("x | y | z", "seven | eight | nine")}\nBelow.\n`;
  assert.equal(cells(added, other, (row, column) => row === 1 && column < 2), other);
  assert.equal(cells(added, other, () => true), added);
});

test("a column comes over when it is selected from the header to the last row, and no cell takes the text of another", () => {
  const two = table("a | b", "one | 1", "two | 2"), three = table("a | new | b", "one | x | 1", "two | y | 2");
  assert.equal(cells(two, three, (_, column) => column === 1), two, "an added column goes");
  assert.equal(cells(two, three, (row, column) => row === 1 && column === 1), three, "one cell of it cannot");
  assert.equal(cells(two, three, row => row === 1), three, "nor can a row");
  assert.equal(cells(three, two, () => true), three, "a removed column returns with the columns beside it");
  assert.equal(cells(three, two, (_, column) => column === 0), two);
  assert.equal(cells(three, two, row => row === 1), two);
  const last = table("a", "one", "two");
  assert.equal(cells(two, last, (row, column) => row === 1 && column === 0), last, "the text of a removed last column does not go into the one before it");
  assert.equal(cells(two, last, () => true), two);
});

test("rows and columns that stay changed keep their cells when others come over", () => {
  const original = table("a | b | c", "one | 1 | r", "two | 2 | s", "three | 3 | t"), modified = table("a | new | b | c", "one | x | 1 | r", "three | z | 33 | t");
  assert.equal(cells(original, modified, (_, column) => column === 1), table("a | b | c", "one | 1 | r", "three | 33 | t"), "the column alone");
  assert.equal(cells(original, modified, row => row >= 1), table("a | new | b | c", "one | x | 1 | r", "two |  | 2 | s", "three | z | 3 | t"), "a row that returns fits the columns there are");
  assert.equal(cells(original, modified, (row, column) => row === 2 && column === 2), table("a | new | b | c", "one | x | 1 | r", "three | z | 3 | t"));
  assert.equal(cells(original, modified, () => true), original);
});

test("short rows, rows without outer pipes and changed alignment", () => {
  const original = "| a | b |\n| --- | --- |\n| one | 1 |\n| two | 2 |\n", short = original.replace("| two | 2 |", "| two |");
  assert.equal(cells(original, short, (row, column) => row === 2 && column === 0), original);
  assert.equal(cells(short, original, row => row === 2), short);
  const open = "a | b\n--- | ---\none | 1\ntwo | 2\n", wide = "a | n | b\n--- | --- | ---\none | x | 1\ntwo | y | 22\n";
  assert.equal(cells(open, wide, (_, column) => column === 1), "a | b\n--- | ---\none | 1\ntwo | 22\n");
  const right = original.replace("| --- | --- |", "| --- | ---: |").replace("| 2 |", "| 3 |");
  assert.equal(cells(original, right, (row, column) => row === 0 && column === 1), original.replace("| 2 |", "| 3 |"));
  assert.equal(cells(original, right, (row, column) => row === 0 && column === 0), right);
});

test("whatever cells are selected, a table stays a table and the text around it stays as it is", () => {
  let seed = 5;
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  const word = (): string => ["", "one", "two", "three words here", "`a \\| b`", "4"][random(6)];
  for (let round = 0; round < 1500; round++) {
    const width = 1 + random(4), grid = Array.from({ length: 1 + random(6) }, () => Array.from({ length: width }, word)), changed = grid.map(row => [...row]);
    grid[0] = grid[0].map((_, column) => `h${column}`); changed[0] = [...grid[0]];
    for (let edit = random(4); edit > 0; edit--) {
      const kind = random(5), row = 1 + random(changed.length), column = random(changed[0].length + 1);
      if (kind === 0 && changed[0].length < 6) changed.forEach((cells, index) => cells.splice(column, 0, index === 0 ? `n${edit}` : word()));
      else if (kind === 1 && changed[0].length > 1) changed.forEach(cells => cells.splice(Math.min(column, cells.length - 1), 1));
      else if (kind === 2) changed.splice(row, 0, changed[0].map(word));
      else if (kind === 3 && changed.length > 2) changed.splice(Math.min(row, changed.length - 1), 1);
      else if (changed.length > 1) changed[Math.min(row, changed.length - 1)][Math.min(column, changed[0].length - 1)] = word();
    }
    const source = (rows: string[][]): string => `Above.\n\n${table(...rows.map(row => row.join(" | ")))}${random(2) ? "\nBelow.\n" : ""}`, original = source(grid), modified = source(changed);
    const chosen = new Set(Array.from({ length: random(12) }, () => `${random(changed.length)}:${random(changed[0].length)}`)), what = JSON.stringify({ original, modified, chosen: [...chosen] });
    const result = cells(original, modified, (row, column) => chosen.has(`${row}:${column}`)), tables = parseMarkdownTables(result);
    assert.equal(tables.length, 1, `${what}\n${result}`);
    for (const row of [tables[0].delimiter, ...tables[0].body]) assert.equal(row.cells.length, tables[0].header.cells.length, `${what}\n${result}`);
    const known = new Set([original, modified].flatMap(text => parseMarkdownTables(text).flatMap(({ header, body }) => [header, ...body].flatMap(row => row.cells.map(cell => cell.raw.trim())))));
    for (const cell of tables[0].body.flatMap(row => row.cells)) assert.ok(!cell.raw.trim() || known.has(cell.raw.trim()), `"${cell.raw}" is no cell of either side: ${what}`);
    const around = (text: string): string => { const [{ from, to }] = parseMarkdownTables(text); return `${text.slice(0, from)}…${text.slice(to)}`; };
    assert.equal(around(result), around(modified), what);
    assert.equal(chosen.size === 0 ? result : modified, modified);
    assert.deepEqual(parseMarkdownTables(cells(original, modified, () => true))[0].body.map(row => row.text), parseMarkdownTables(original)[0].body.map(row => row.text), `all cells ${what}`);
  }
});

test("bringing every block over gives the original back, whatever changed", () => {
  let seed = 17;
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  const line = (): string => ["", "text", "more text here", "| a | b |", "| --- | --- |", "| x | 1 |", "| y | 22 |", "  indented", "- item"][random(9)];
  for (let round = 0; round < 400; round++) {
    const lines = Array.from({ length: random(12) }, line), changed = [...lines];
    for (let edit = random(5); edit > 0; edit--) changed.splice(random(changed.length + 1), random(3), ...Array.from({ length: random(3) }, line));
    const ending = (): string => random(2) ? "\n" : "", original = lines.join("\n") + ending(), modified = changed.join("\n") + ending();
    const diff = compute(original, modified), { blocks } = diff;
    // From the last to the first, so that the lines of those above stay where they are.
    let text = modified;
    for (let index = blocks.length - 1; index >= 0; index--) text = applied(text, new Reverts(original, text, { blocks, exact: true }).block(index));
    assert.equal(text, original, JSON.stringify({ original, modified, blocks }));
    const all = applied(modified, new Reverts(original, modified, diff).selection([{ from: 0, to: modified.length }]));
    if (modified) assert.equal(all, original, `selected as a whole ${JSON.stringify({ original, modified, blocks })}`);
  }
});
