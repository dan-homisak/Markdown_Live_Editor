import assert from "node:assert/strict";
import test from "node:test";
import { ParsedTable, parseMarkdownTables, rowToDisplayValues, TableCellSourceEdit } from "../shared/tableModel";
import { blockMoveOrder, edgeScrollSpeed, reorderLanding, reorderShifts, ReorderSlot, reorderTarget, resistPastEdges } from "../shared/tableReorder";
import {
  duplicateTableRowsEdit,
  insertCopiedTableRowsEdit,
  insertTableRowEdit,
  prependTableHeaderRowEdit,
  reorderTableColumnsEdit,
  reorderTableRowsEdit,
  setTableColumnAlignmentEdit,
} from "../shared/tableStructureEdits";
import { sortedTableRowOrder } from "../shared/tableSort";
import { planTypedTable } from "../shared/tableCreation";
import { rectangleEnds } from "../shared/tableSelectionSet";
import { DEFAULT_TABLE_SHORTCUTS, tableMoveShortcut } from "../shared/keyboardBinding";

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

test("every line ending keeps its place when rows move", () => {
  const source = "| A |\r\n| --- |\r\n| one |\n| two |\r\n| three |";
  assert.equal(applied(source, reorderTableRowsEdit(tableOf(source), [0, 3, 1, 2])),
    "| A |\r\n| --- |\r\n| three |\n| one |\r\n| two |");
});

test("an order that moves the header or is not one of the table's rows is refused, and equal rows need no edit", () => {
  const table = tableOf(rows("| A |", "| --- |", "|  |", "|  |"));
  for (const order of [[0, 1], [0, 1, 1], [0, 1, 3], [0, 1, 2, 3], [1, 0, 2]]) assert.equal(reorderTableRowsEdit(table, order), null);
  const same = reorderTableRowsEdit(table, [0, 2, 1])!;
  assert.deepEqual([same.from === same.to, same.insert], [true, ""]);
});

test("a moved column takes its alignment along and leaves the other bytes of a line", () => {
  const source = PREFIX + rows("  | A |  B| C |  ", "  |:---|:---:|---:|", "|a|b|c|", "| d | e |", "x | y | z") + SUFFIX;
  const moved = applied(source, reorderTableColumnsEdit(tableOf(source), [1, 2, 0]));
  assert.equal(moved, PREFIX + rows("  |  B| C | A |  ", "  |:---:|---:|:---|", "|b|c|a|", "| e |  | d |", "| y | z|x |") + SUFFIX);
  assert.deepEqual(tableOf(moved).alignments, ["center", "right", "left"]);
});

test("a short row that holds none of the moved columns is left alone", () => {
  const source = rows("| A | B | C |", "| --- | --- | --- |", "| a", "| b | c | d |").replace("| a", "| a |");
  assert.equal(applied(source, reorderTableColumnsEdit(tableOf(source), [0, 2, 1])),
    rows("| A | C | B |", "| --- | --- | --- |", "| a |", "| b | d | c |"));
});

test("a cell that ends in a backslash does not swallow the separator it is moved to", () => {
  const source = rows("| A | B |", "| --- | --- |", "|x|y\\ |");
  assert.deepEqual(grid(applied(source, reorderTableColumnsEdit(tableOf(source), [1, 0]))), [["B", "A"], ["y\\", "x"]]);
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
  // The header and the delimiter row of a table that stands there are no rows of this one.
  const below = "| X | Y |\n| --- | --- |\n| 1 | 2 |", plan = planTypedTable("| A | B |", "| X | Y |", true)!;
  const tables = parseMarkdownTables(`| A | B |${plan.insert}\n${below}`);
  assert.equal(tables.length, 2);
  assert.deepEqual(grid(`| A | B |${plan.insert}`), [["A", "B"], ["", ""]]);
  assert.ok(`| A | B |${plan.insert}\n${below}`.endsWith(`\n\n${below}`), "the table below is as it was, after a blank line");
});

test("only a whole row of two cells or more is a typed table", () => {
  for (const line of ["| Name |", "Name | Date", "| Name | Date", "Name | Date |", "|||", "||", "| | |", "    | a | b |", "- | a | b |", "> | a | b |",
    "| --- | --- |", "| a \\| b |", "text"]) assert.equal(planTypedTable(line, ""), null, line);
});

test("random moves agree with a model of the table and leave the text around it", () => {
  let state = 7;
  // From the upper bits: the lower ones of such a generator repeat after a few steps.
  const integer = (limit: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 2 ** 32 * limit); };
  const seen = new Set(Array.from({ length: 64 }, () => [integer(4), integer(4), integer(4)].join("")));
  assert.ok(seen.size > 32, "the choices do not repeat in a cycle");
  for (let round = 0; round < 200; round++) {
    const width = 1 + integer(4), height = 2 + integer(6);
    let source = PREFIX + rows(...Array.from({ length: height + 1 }, (_, row) => {
      const cells = Array.from({ length: row === 1 ? width : row > 1 && integer(4) === 0 ? 1 + integer(width) : width },
        (_, cell) => row === 1 ? [" --- ", ":---:", " ---: "][integer(3)] : [`r${row}c${cell}`, " ", ` **r${row}** `, " a\\| b "][integer(4)]);
      return integer(3) === 0 && row !== 1 && cells.length > 1 && cells.at(-1)!.trim() !== "" && cells[0].trim() !== "" ? cells.join("|") : `|${cells.join("|")}|`;
    })) + SUFFIX;
    let model = grid(source), alignments = [...tableOf(source).alignments];
    for (let step = 0; step < 6; step++) {
      const byRow = step % 2 === 0, count = byRow ? model.length : model[0].length, lowest = byRow ? 1 : 0;
      const first = lowest + integer(count - lowest), last = first + integer(count - first);
      const target = lowest + integer(count - (last - first) - lowest);
      const order = blockMoveOrder(count, first, last, target)!;
      const table = tableOf(source);
      const edit = byRow ? reorderTableRowsEdit(table, order) : reorderTableColumnsEdit(table, order);
      source = applied(source, edit);
      if (byRow) model = order.map(index => model[index]);
      else { model = model.map(row => order.map(index => row[index])); alignments = order.map(index => alignments[index]); }
      assert.deepEqual(grid(source), model, `round ${round}, step ${step}`);
      assert.deepEqual(tableOf(source).alignments, alignments);
      assert.ok(source.startsWith(PREFIX) && source.endsWith(SUFFIX));
    }
  }
});

const slots = (...sizes: number[]): ReorderSlot[] => sizes.map((size, index) => ({ size, start: sizes.slice(0, index).reduce((sum, each) => sum + each, 0) }));

test("a dragged block lands where its edge has passed the middle of a neighbor", () => {
  const rows = slots(20, 20, 60, 20, 20), one = { first: 1, last: 1 };
  assert.equal(reorderTarget(rows, one, 20, 1), 1, "where it started");
  assert.equal(reorderTarget(rows, one, 50, 1), 1, "its lower edge is exactly at the middle of the tall row");
  assert.equal(reorderTarget(rows, one, 51, 1), 2);
  assert.equal(reorderTarget(rows, one, 500, 1), 4);
  assert.equal(reorderTarget(rows, { first: 4, last: 4 }, -500, 1), 1, "never above the header");
  assert.equal(reorderTarget(rows, { first: 2, last: 3 }, 29, 1), 1);
  assert.equal(reorderTarget(slots(30, 40, 50), { first: 2, last: 2 }, -1), 0, "a column can become the first");
});

test("the others make exactly the room the block lands in", () => {
  for (const sizes of [[20, 20, 60, 20, 20], [13, 48, 21, 90, 33, 20]]) {
    const before = slots(...sizes);
    for (let first = 0; first < sizes.length; first++) for (let last = first; last < sizes.length; last++) {
      for (let target = 0; target + last - first < sizes.length; target++) {
        const order = blockMoveOrder(sizes.length, first, last, target)!;
        const after = slots(...order.map(index => sizes[index]));
        const shifts = reorderShifts(before, { first, last }, target);
        order.forEach((old, place) => {
          if (old >= first && old <= last) return;
          assert.equal(before[old].start + shifts[old], after[place].start);
        });
        assert.equal(reorderLanding(before, { first, last }, target), after[target].start);
        assert.ok(shifts.slice(first, last + 1).every(shift => shift === 0));
      }
    }
  }
});

test("a block gives a little past the edges, and the view scrolls faster the closer the pointer is to its edge", () => {
  assert.equal(resistPastEdges(50, 0, 100), 50);
  assert.ok(resistPastEdges(-30, 0, 100) < 0 && resistPastEdges(-3000, 0, 100) >= -14);
  assert.ok(resistPastEdges(130, 0, 100) > 100 && resistPastEdges(3000, 0, 100) <= 114);
  assert.equal(edgeScrollSpeed(300, 0, 600), 0);
  assert.ok(edgeScrollSpeed(10, 0, 600) < edgeScrollSpeed(30, 0, 600) && edgeScrollSpeed(30, 0, 600) < 0);
  assert.equal(edgeScrollSpeed(900, 0, 600), 16);
});

test("a selection keeps its cells when its corners move apart", () => {
  const column = [0, 1, 2, 3, 4].map(row => ({ row, column: 1 }));
  // Sorted descending: the old last row is now the second.
  const places = [0, 4, 3, 2, 1], moved = column.map(cell => ({ ...cell, row: places[cell.row] }));
  assert.deepEqual(rectangleEnds(moved, moved[0], moved[4]), { anchor: { row: 0, column: 1 }, head: { row: 4, column: 1 } });
  const block = [{ row: 2, column: 0 }, { row: 2, column: 1 }, { row: 3, column: 0 }, { row: 3, column: 1 }];
  assert.deepEqual(rectangleEnds(block, block[3], block[0]), { anchor: block[3], head: block[0] }, "corners that are still corners keep their direction");
  assert.deepEqual(rectangleEnds(block, block[1], block[2]), { anchor: block[1], head: block[2] });
  assert.equal(rectangleEnds([block[0], block[3]], block[0], block[3]), null, "cells apart from each other are no rectangle");
});

test("a new row is indented like the row above it", () => {
  const source = "- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |", table = tableOf(source);
  assert.equal(applied(source, insertTableRowEdit(table, 1)), `${source}\n  |  |  |`);
  assert.equal(applied(source, insertTableRowEdit(table, 0)), source.replace("--- |\n", "--- |\n  |  |  |\n"));
  assert.equal(applied(source, insertCopiedTableRowsEdit(table, 2, [[" x ", " y "]])), `${source}\n  | x | y |`);
  assert.equal(applied(source, insertCopiedTableRowsEdit(table, 1, [[" x "]])), source.replace("--- |\n", "--- |\n  | x |  |\n"));
  assert.ok(applied(source, prependTableHeaderRowEdit(table)).startsWith("- item\n\n  |  |  |\n  | --- | --- |\n  | a | b |"));
});

test("the keys that were there before a move key win over it", () => {
  const key = (name: string, modifiers: Partial<Record<"altKey" | "ctrlKey" | "shiftKey" | "metaKey", boolean>>) =>
    ({ key: name, code: name, altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, ...modifiers });
  const up = key("ArrowUp", { altKey: true });
  assert.equal(tableMoveShortcut(DEFAULT_TABLE_SHORTCUTS, up), "moveRowUp");
  assert.equal(tableMoveShortcut({ ...DEFAULT_TABLE_SHORTCUTS, insertRowAbove: "Alt+ArrowUp" }, up), undefined);
  assert.equal(tableMoveShortcut({ ...DEFAULT_TABLE_SHORTCUTS, moveRowUp: "" }, up), undefined);
  assert.equal(tableMoveShortcut(DEFAULT_TABLE_SHORTCUTS, key("ArrowLeft", { altKey: true })), undefined, "columns have no key of their own");
});
