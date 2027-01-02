import assert from "node:assert/strict";
import test from "node:test";
import { ParsedTable, parseMarkdownTables, rowToDisplayValues, TableCellSourceEdit } from "../shared/tableModel";
import {
  blockMoveOrder,
  duplicateTableRowsEdit,
  insertCopiedTableRowsEdit,
  moveTableColumnsEdit,
  reorderTableRowsEdit,
  setTableColumnAlignmentEdit,
} from "../shared/tableStructureEdits";
import { sortedTableRowOrder } from "../shared/tableSort";
import { planTypedTable } from "../shared/tableCreation";

/** Row 0 is the header, as everywhere a table's rows are counted together. */

const PREFIX = "before\n\n", SUFFIX = "\n\nafter";
const tableOf = (source: string): ParsedTable => parseMarkdownTables(source)[0];
const applied = (source: string, edit: TableCellSourceEdit | null): string => {
  assert.ok(edit, "the edit is possible");
  return source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
};
const grid = (source: string): string[][] => {
  const table = tableOf(source);
  return [table.header, ...table.body].map(row => rowToDisplayValues(row, table.columnCount));
};
const rows = (...lines: string[]): string => lines.join("\n");

test("a block move gives the old index at each new place", () => {
  assert.deepEqual(blockMoveOrder(5, 1, 1, 3), [0, 2, 3, 1, 4]);
  assert.deepEqual(blockMoveOrder(5, 2, 3, 0), [2, 3, 0, 1, 4]);
  assert.deepEqual(blockMoveOrder(5, 1, 2, 1), [0, 1, 2, 3, 4]);
  assert.equal(blockMoveOrder(5, 1, 2, 4), null, "a block does not run past the end");
  assert.equal(blockMoveOrder(5, 1, 2, -1), null);
  assert.equal(blockMoveOrder(3, 2, 3, 0), null);
});

test("moving rows rewrites only the lines that change place, each with its own bytes", () => {
  const source = PREFIX + rows("| A | B |", "| --- | :---: |", "|  one|1 |", "| two  | 2|  ", "three | 3", "| four | 4 |") + SUFFIX;
  const table = tableOf(source);
  const edit = reorderTableRowsEdit(table, blockMoveOrder(5, 2, 2, 3)!);
  assert.equal(applied(source, edit), PREFIX + rows("| A | B |", "| --- | :---: |", "|  one|1 |", "three | 3", "| two  | 2|  ", "| four | 4 |") + SUFFIX);
  assert.deepEqual([edit!.from, edit!.to], [table.body[1].from, table.body[2].to]);
});

test("a row moved above the header becomes the header and the alignment stays with the columns", () => {
  const source = rows("| A | B |", "| --- | ---: |", "| a | 1 |", "| b | 2 |");
  const moved = applied(source, reorderTableRowsEdit(tableOf(source), [2, 0, 1]));
  assert.equal(moved, rows("| b | 2 |", "| --- | ---: |", "| A | B |", "| a | 1 |"));
});

test("a short row that becomes the header gets the cells it lacks", () => {
  const source = rows("| A | B |", "| --- | --- |", "| a |");
  const moved = applied(source, reorderTableRowsEdit(tableOf(source), [1, 0]));
  assert.equal(moved, rows("| a |  |", "| --- | --- |", "| A | B |"));
});

test("every line ending keeps its place when rows move", () => {
  const source = "| A |\r\n| --- |\r\n| one |\n| two |\r\n| three |";
  assert.equal(applied(source, reorderTableRowsEdit(tableOf(source), [0, 3, 1, 2])),
    "| A |\r\n| --- |\r\n| three |\n| one |\r\n| two |");
});

test("an order that is not one of the table's rows is refused, and equal rows need no edit", () => {
  const table = tableOf(rows("| A |", "| --- |", "|  |", "|  |"));
  for (const order of [[0, 1], [0, 1, 1], [0, 1, 3], [0, 1, 2, 3]]) assert.equal(reorderTableRowsEdit(table, order), null);
  const same = reorderTableRowsEdit(table, [0, 2, 1])!;
  assert.deepEqual([same.from === same.to, same.insert], [true, ""]);
});

test("a moved column takes its alignment along and leaves the other bytes of a line", () => {
  const source = PREFIX + rows("  | A |  B| C |  ", "  |:---|:---:|---:|", "|a|b|c|", "| d | e |", "x | y | z") + SUFFIX;
  const moved = applied(source, moveTableColumnsEdit(tableOf(source), 0, 0, 2));
  assert.equal(moved, PREFIX + rows("  |  B| C | A |  ", "  |:---:|---:|:---|", "|b|c|a|", "| e |  | d |", "| y | z|x |") + SUFFIX);
  assert.deepEqual(tableOf(moved).alignments, ["center", "right", "left"]);
});

test("a short row that holds none of the moved columns is left alone", () => {
  const source = rows("| A | B | C |", "| --- | --- | --- |", "| a", "| b | c | d |").replace("| a", "| a |");
  assert.equal(applied(source, moveTableColumnsEdit(tableOf(source), 1, 1, 2)),
    rows("| A | C | B |", "| --- | --- | --- |", "| a |", "| b | d | c |"));
});

test("a cell that ends in a backslash does not swallow the separator it is moved to", () => {
  const source = rows("| A | B |", "| --- | --- |", "|x|y\\ |");
  assert.deepEqual(grid(applied(source, moveTableColumnsEdit(tableOf(source), 1, 1, 0))), [["B", "A"], ["y\\", "x"]]);
});

test("copies of rows go below them, and a copied header is an ordinary row", () => {
  const source = rows("| A | B |", "| :---: | --- |", "|one|  1 |", "| two | 2 |");
  assert.equal(applied(source, duplicateTableRowsEdit(tableOf(source), 1, 1)),
    rows("| A | B |", "| :---: | --- |", "|one|  1 |", "|one|  1 |", "| two | 2 |"));
  assert.equal(applied(source, duplicateTableRowsEdit(tableOf(source), 0, 0)),
    rows("| A | B |", "| :---: | --- |", "| A | B |", "|one|  1 |", "| two | 2 |"));
  assert.deepEqual(grid(applied(source, duplicateTableRowsEdit(tableOf(source), 1, 2))).map(row => row[0]), ["A", "one", "two", "one", "two"]);
  assert.equal(duplicateTableRowsEdit(tableOf(source), 2, 3), null);
});

test("copied rows are inserted between the rows, and only wider ones add columns", () => {
  const source = PREFIX + rows("| A | B |", "| ---: | --- |", "|one|  1 |") + SUFFIX;
  const table = tableOf(source);
  const narrow = insertCopiedTableRowsEdit(table, 1, [[" x "], [" y ", " z "]])!;
  assert.equal(applied(source, narrow), PREFIX + rows("| A | B |", "| ---: | --- |", "| x |  |", "| y | z |", "|one|  1 |") + SUFFIX);
  assert.deepEqual([narrow.from, narrow.to], [table.delimiter.to, table.delimiter.to], "the other lines are not touched");
  const wide = applied(source, insertCopiedTableRowsEdit(table, 2, [[" x ", " y ", " z "]]));
  assert.deepEqual(grid(wide), [["A", "B", ""], ["one", "1", ""], ["x", "y", "z"]]);
  assert.deepEqual(tableOf(wide).alignments, ["right", "left", "left"]);
  assert.equal(applied(source, insertCopiedTableRowsEdit(table, 0, [[" x ", " y "]])),
    PREFIX + rows("| x | y |", "| ---: | --- |", "| A | B |", "|one|  1 |") + SUFFIX);
  assert.equal(insertCopiedTableRowsEdit(table, 3, [[" x "]]), null);
  assert.equal(insertCopiedTableRowsEdit(table, 1, []), null);
});

test("alignment changes the colons of its columns and nothing else", () => {
  const source = rows("| A | B | C |", "| --- |:------| :---: |", "|a|b|c|");
  const align = (first: number, last: number, to: "left" | "center" | "right"): string =>
    applied(source, setTableColumnAlignmentEdit(tableOf(source), first, last, to)).split("\n")[1];
  assert.equal(align(0, 0, "center"), "| :---: |:------| :---: |");
  assert.equal(align(0, 0, "right"), "| ---: |:------| :---: |");
  assert.equal(align(1, 1, "center"), "| --- |:-----:| :---: |");
  assert.equal(align(2, 2, "left"), "| --- |:------| ----- |");
  assert.equal(align(0, 2, "right"), "| ---: |------:| ----: |");
  assert.equal(align(1, 1, "left"), "| --- |:------| :---: |", "a column that is aligned so already keeps its text");
  const short = rows("| A | B |", "| --- |", "| a | b |");
  assert.equal(applied(short, setTableColumnAlignmentEdit(tableOf(short), 1, 1, "right")), rows("| A | B |", "| --- | ---: |", "| a | b |"));
  assert.equal(setTableColumnAlignmentEdit(tableOf(source), 2, 3, "left"), null);
});

const column = (...values: string[]): ParsedTable => tableOf(rows("| A |", "| --- |", ...values.map(value => `| ${value} |`)));
const sorted = (values: string[], direction: "ascending" | "descending" = "ascending"): string[] =>
  sortedTableRowOrder(column(...values), 0, direction).slice(1).map(index => values[index - 1]);

test("sorting keeps the header first and knows numbers", () => {
  assert.deepEqual(sortedTableRowOrder(column("10", "9"), 0, "ascending"), [0, 2, 1]);
  assert.deepEqual(sorted(["10", "9", "-2", "1.5", "1,200"]), ["-2", "1.5", "9", "10", "1,200"]);
  assert.deepEqual(sorted(["$1,200.50", "$90", "-$5", "€7"]), ["-$5", "€7", "$90", "$1,200.50"]);
  assert.deepEqual(sorted(["12.5 %", "3%", "100%"], "descending"), ["100%", "12.5 %", "3%"]);
  assert.deepEqual(sorted(["3,5", "1.200,25", "12"]), ["3,5", "12", "1.200,25"]);
  assert.deepEqual(sorted(["−3", "2", "1"]), ["−3", "1", "2"], "the minus sign of typography");
});

test("sorting knows dates, also behind links, and tells the day from the month by the whole column", () => {
  assert.deepEqual(sorted(["2027-02-01", "2026-12-31", "2027-01-15"]), ["2026-12-31", "2027-01-15", "2027-02-01"]);
  assert.deepEqual(sorted(["[[2027-02-01]]", "[due](2026-12-31.md)", "2027-01-15 09:30"]), ["2027-01-15 09:30", "[[2027-02-01]]", "[due](2026-12-31.md)"],
    "what the cell shows is what is compared");
  assert.deepEqual(sorted(["[[2027-02-01]]", "2027-01-15 09:30", "[[2027-01-15]] 08:00"]), ["[[2027-01-15]] 08:00", "2027-01-15 09:30", "[[2027-02-01]]"]);
  assert.deepEqual(sorted(["3 Feb 2027", "January 5, 2027", "Dec 31 2026"]), ["Dec 31 2026", "January 5, 2027", "3 Feb 2027"]);
  assert.deepEqual(sorted(["2/1/2027", "1/15/2027", "12/31/2026"]), ["12/31/2026", "1/15/2027", "2/1/2027"]);
  assert.deepEqual(sorted(["2/1/2027", "15/1/2027", "31/12/2026"]), ["31/12/2026", "2/1/2027", "15/1/2027"]);
  assert.deepEqual(sorted(["1.2.2027", "15.1.2027"]), ["15.1.2027", "1.2.2027"]);
});

test("sorting text ignores case and marks, and counts the numbers in it", () => {
  assert.deepEqual(sorted(["item 10", "Item 9", "**apple**", "`banana`"]), ["**apple**", "`banana`", "Item 9", "item 10"]);
  assert.deepEqual(sorted(["[Zoo](a.md)", "[[a\\|Cat]]", "[[Bear]]"]), ["[[Bear]]", "[[a\\|Cat]]", "[Zoo](a.md)"]);
});

test("empty cells come last in both directions, and equal rows keep their order", () => {
  assert.deepEqual(sorted(["", "2", "n/a", "1", "-"]), ["1", "2", "", "n/a", "-"]);
  assert.deepEqual(sorted(["", "2", "n/a", "1", "-"], "descending"), ["2", "1", "", "n/a", "-"]);
  assert.deepEqual(sortedTableRowOrder(column("b", "a", "B", "A"), 0, "ascending"), [0, 2, 4, 1, 3]);
  assert.deepEqual(sortedTableRowOrder(column("b", "a", "B", "A"), 0, "descending"), [0, 1, 3, 2, 4]);
});

test("a typed header row becomes a table with one empty row and the caret in it", () => {
  const plan = planTypedTable("| Name | Date |", "")!;
  assert.equal(plan.insert, "\n| --- | --- |\n|  |  |");
  assert.equal(plan.row, 0);
  assert.deepEqual(grid(`| Name | Date |${plan.insert}`), [["Name", "Date"], ["", ""]]);
  assert.equal(planTypedTable("  |a|b|  ", "")!.insert, "\n  | --- | --- |\n  |  |  |", "the indentation is kept");
});

test("rows that stand below a typed header become its rows, and other text stays out of the table", () => {
  assert.equal(planTypedTable("| Name | Date |", "| a | b |")!.insert, "\n| --- | --- |");
  assert.equal(planTypedTable("| Name | Date |", "text")!.insert, "\n| --- | --- |\n|  |  |\n");
});

test("only a whole row of two cells or more is a typed table", () => {
  for (const line of ["| Name |", "Name | Date", "| Name | Date", "Name | Date |", "|||", "||", "| | |", "    | a | b |", "- | a | b |", "> | a | b |",
    "| --- | --- |", "| a \\| b |", "text"]) assert.equal(planTypedTable(line, ""), null, line);
});

test("random moves agree with a model of the table and leave the text around it", () => {
  let state = 7;
  const integer = (limit: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % limit; };
  for (let round = 0; round < 200; round++) {
    const width = 1 + integer(4), height = 1 + integer(6);
    let source = PREFIX + rows(...Array.from({ length: height + 1 }, (_, row) => {
      const cells = Array.from({ length: row === 1 ? width : row > 1 && integer(4) === 0 ? 1 + integer(width) : width },
        (_, cell) => row === 1 ? [" --- ", ":---:", " ---: "][integer(3)] : [`r${row}c${cell}`, " ", ` **r${row}** `, " a\\| b "][integer(4)]);
      return integer(3) === 0 && row !== 1 && cells.length > 1 && cells.at(-1)!.trim() !== "" && cells[0].trim() !== "" ? cells.join("|") : `|${cells.join("|")}|`;
    })) + SUFFIX;
    let model = grid(source), alignments = [...tableOf(source).alignments];
    for (let step = 0; step < 6; step++) {
      const count = step % 2 === 0 ? model.length : model[0].length;
      const first = integer(count), last = first + integer(count - first), target = integer(count - (last - first));
      const order = blockMoveOrder(count, first, last, target)!;
      const table = tableOf(source);
      const edit = step % 2 === 0 ? reorderTableRowsEdit(table, order) : moveTableColumnsEdit(table, first, last, target);
      source = applied(source, edit);
      if (step % 2 === 0) model = order.map(index => model[index]);
      else { model = model.map(row => order.map(index => row[index])); alignments = order.map(index => alignments[index]); }
      assert.deepEqual(grid(source), model, `round ${round}, step ${step}`);
      assert.deepEqual(tableOf(source).alignments, alignments);
      assert.ok(source.startsWith(PREFIX) && source.endsWith(SUFFIX));
    }
  }
});
