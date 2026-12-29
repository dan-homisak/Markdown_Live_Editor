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
function cells(original: string, modified: string, chosen: (row: number, column: number) => boolean, ignoreTrimWhitespace = false): string {
  const [table] = parseMarkdownTables(modified);
  const ranges = [table.header, ...table.body].flatMap((row, index) => row.cells.filter((_, column) => chosen(index, column)).map(({ start, end }) => ({ from: start, to: end })));
  const edits = new Reverts(original, modified, compute(original, modified, ignoreTrimWhitespace)).selection(ranges);
  for (const { from, to, inTable } of edits) assert.ok(!inTable || from >= table.from && to <= table.to, "what is said to be in the table is");
  return applied(modified, edits);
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

test("a cell that comes over leaves the others of its row where they are", () => {
  const open = (...rows: string[]): string => ["a | b | c", "--- | --- | ---", ...rows, "z | y | w", ""].join("\n"), closed = (...rows: string[]): string => ["| a | b | c |", "| --- | --- | --- |", ...rows, "| z | y | w |", ""].join("\n");
  const first = (row: number, column: number): boolean => row === 1 && column === 0;
  assert.equal(cells(closed("|  | same | 1 |"), open("x | same | 2"), first), open("|  | same | 2 |"), "an empty first cell needs its pipe");
  assert.equal(cells(closed("|      x | same | 1 |"), open("q | same | 2"), first), open("| x | same | 2 |"), "deep padding would make code of the row");
  assert.equal(selected(closed("|c:\\ |same|0|"), closed("|c:\\⟦dir⟧|same|1|")), closed("|c:\\ |same|1|"), "a backslash before a pipe would join two cells");
  const wide = "| k | a | c | d |\n| --- | --- | --- | --- |\n| 1 | x | p | q |\n";
  const [result] = parseMarkdownTables(cells("| k | a |\n| --- | --- |\n| 1 | x | extra |\n", wide, (_, column) => column === 1 || column === 2));
  assert.ok(result, "a column that had no dashes gets some");
  assert.deepEqual(result.body.map(row => row.cells.map(cell => cell.raw.trim())), [["1", "x", "extra", "q"]]);
});

test("empty cells without a space count as selected cells", () => {
  const short = "|a|b|\n|---|---|\n|x|1|\n|z|3|\n", long = "|a|b|\n|---|---|\n|x|1|\n|y||\n|z|3|\n", emptied = "|a|b|\n|---|---|\n|x||\n|z|3|\n";
  assert.equal(cells(short, long, row => row === 2), short);
  assert.equal(cells(short, emptied, (row, column) => row === 1 && column === 1), short);
  assert.equal(cells(short, emptied, () => true), short);
  assert.equal(cells("|a|b|\n|---|---|\n|x|1|\n|z|3|\n", "|a|b|\n|---|---|\n|x|1|\n|z||\n", () => true), short, "also as the last of the table");
});

test("spaces that are no change here stay as they are", () => {
  const row = (spaces: string, value: number): string => `| a | b |\n| --- | --- |\n| x | 1 |${spaces}\n| y | ${value} |\n`;
  assert.equal(cells(row("  ", 2), row("", 3), index => index >= 1, true), row("", 2));
  assert.equal(cells(row("  ", 2), row("", 3), index => index >= 1), row("  ", 2), "where they count, they come over");
});

test("only edits that belong to a table say so", () => {
  const rows = "| a | b |\n| --- | --- |\n| x | 1 |\n", edits = (original: string, modified: string): RevertEdit[] => new Reverts(original, modified, compute(original, modified)).block(0);
  assert.deepEqual(edits(`Text.\nGone.\n${rows}`, `Text.\n${rows}`).map(edit => !!edit.inTable), [false], "text right above a table");
  assert.deepEqual(edits(`${rows}\nText.\n`, `${rows.replace("1", "2")}\nText.\n`).map(edit => !!edit.inTable), [true]);
  const below = edits(`${rows}\nText.\n`, `${rows}| y | 2 |\n\nText.\n`), back = edits(`${rows}| y | 2 |\n\nText.\n`, `${rows}\nText.\n`);
  assert.deepEqual([below, back].map(([{ from, to, inTable }]) => ({ from, to, inTable })), [{ from: rows.length - 1, to: rows.length + 9, inTable: true }, { from: rows.length - 1, to: rows.length - 1, inTable: true }], "a last row goes and returns within the table");
});

test("in any table, however it is written, text stays in its column and its row", () => {
  let seed = Number(process.env.MLRT_TEST_SEED ?? 11);
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  /** Every cell names its column and its row, so that no text can pass for that of another cell. */
  const word = (column: string, row: string): string => ["", "", `${column}.${row}`, `${column}.${row} old text`, `${column}.${row} new \\| text`, `${column}.${row} c:\\`][random(6)];
  const written = (cells: string[], columns: number): string => {
    const style = random(5), padded = cells.map(cell => cell.endsWith("\\") ? `${cell} ` : cell);
    while (random(3) === 0 && padded.length > 1 && !padded.at(-1)) padded.pop();
    if (padded.length === columns && random(6) === 0) padded.push(" ");
    if (style === 0) return `|${padded.join("|")}|`;
    if (style === 1 && padded.length > 1 && padded[0] && padded.at(-1)) return padded.join(" | ");
    if (style === 2) return `|      ${padded.join("  |   ")}   |`;
    return `| ${padded.join(" | ")} |`;
  };
  let compared = 0;
  for (let round = 0; round < 4000; round++) {
    type Grid = { columns: string[]; rows: { name: string; cells: Map<string, string> }[] };
    const columns = Array.from({ length: 1 + random(4) }, (_, column) => `h${column}`);
    const old: Grid = { columns, rows: Array.from({ length: 1 + random(5) }, (_, row) => ({ name: `r${row}`, cells: new Map(columns.map(column => [column, word(column, `r${row}`)])) })) };
    const now: Grid = { columns: [...columns], rows: old.rows.map(({ name, cells }) => ({ name, cells: new Map(cells) })) };
    for (let edit = random(5); edit > 0; edit--) {
      const kind = random(6), row = random(now.rows.length), column = random(now.columns.length);
      if (kind === 0) { const added = `n${edit}`; now.columns.splice(column, 0, added); for (const { name, cells } of now.rows) cells.set(added, word(added, name)); }
      else if (kind === 1 && now.columns.length > 1) now.columns.splice(column, 1);
      else if (kind === 2) now.rows.splice(row, 0, { name: `a${edit}`, cells: new Map(now.columns.map(column => [column, word(column, `a${edit}`)])) });
      else if (kind === 3 && now.rows.length > 1) now.rows.splice(row, 1);
      else now.rows[row].cells.set(now.columns[column], word(now.columns[column], now.rows[row].name));
    }
    const source = ({ columns, rows }: Grid): string => `Above.\n\n${[`| ${columns.join(" | ")} |`, `|${columns.map(() => " --- ").join("|")}|`, ...rows.map(({ cells }) => written(columns.map(column => cells.get(column) ?? ""), columns.length))].join("\n")}\n\nBelow.\n`;
    const original = source(old), modified = source(now), [shown] = parseMarkdownTables(modified);
    if (shown.body.length !== now.rows.length || parseMarkdownTables(original)[0].body.length !== old.rows.length) continue;
    const diff = compute(original, modified);
    if (diff.tables?.length !== 1) continue;
    compared++;
    // Whole rows, whole columns, single cells, and text in cells.
    const picked = new Set<string>(), { columnCount } = shown;
    for (let count = random(4); count > 0; count--) {
      const kind = random(3), row = random(shown.body.length + 1), column = random(columnCount);
      for (let at = 0; at < columnCount; at++) if (kind === 0) picked.add(`${row}:${at}`);
      for (let at = 0; at <= shown.body.length; at++) if (kind === 1) picked.add(`${at}:${column}`);
      if (kind === 2) picked.add(`${row}:${column}`);
    }
    const inText = random(4) === 0, ranges = [shown.header, ...shown.body].flatMap((row, index) => row.cells.flatMap(({ start, end }, column) => {
      if (!picked.has(`${index}:${column}`)) return [];
      const from = inText ? start + random(end - start + 1) : start, to = inText ? from + random(end - from + 1) : end;
      return !inText || from < to ? [{ from, to }] : [];
    }));
    const edits = new Reverts(original, modified, diff).selection(ranges), result = applied(modified, edits), what = JSON.stringify({ original, modified, ranges, result }, null, 1);
    const tables = parseMarkdownTables(result);
    assert.equal(tables.length, 1, what);
    assert.ok(edits.every(({ from, to, inTable }) => inTable && from >= shown.from && to <= shown.to), `within the table ${what}`);
    const [after] = tables, names = after.header.cells.map(cell => cell.raw.trim());
    const lines = result.split("\n");
    assert.deepEqual([lines[0], lines[1], lines.at(-3), lines.at(-2)], ["Above.", "", "", "Below."], what);
    assert.equal(after.body.length, lines.length - 7, `every line below the dashes is a row ${what}`);
    assert.equal(after.delimiter.cells.length, Math.max(names.length, 1), `every column has its dashes ${what}`);
    const together = diff.tables[0].rows.map(([a, b]) => [a === null ? "" : old.rows[a].name, b === null ? "" : now.rows[b].name]);
    for (const row of after.body) {
      const from = new Set(row.cells.flatMap(cell => /\.(\w+)/u.exec(cell.raw)?.[1] ?? []));
      if (!inText) assert.ok(together.some(names => [...from].every(name => names.includes(name))), `cells of several rows in "${row.text}" ${what}`);
      row.cells.forEach((cell, column) => {
        const text = cell.raw.trim();
        // Parts of two versions of a text can meet in a cell. Its column's name is in all of them.
        if (text && names[column] && !inText) assert.ok(text.startsWith(`${names[column]}.`), `"${text}" is not in ${names[column]} ${what}`);
        if (text && !names[column]) assert.fail(`"${text}" is in no column ${what}`);
      });
    }
    if (ranges.length === 0) assert.equal(result, modified);
  }
  assert.ok(compared > 2500, `${compared} tables were compared by cell`);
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
