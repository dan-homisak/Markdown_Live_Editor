import assert from "node:assert/strict";
import test from "node:test";
import { selectedSource } from "../editor/diff/selectedSource";
import { parseMarkdownTables } from "../shared/tableModel";

const text = "Above.\n\n| a | b |\n| --- | --- |\n| one | 1 |\n| two | 2 |\n\nBetween.\n\n| c |\n| --- |\n| x |\n\nBelow.\n";
const tables = parseMarkdownTables(text), [first, second] = tables, end = text.indexOf("Below.") + 3, between = text.indexOf("Between.") + 3;
const shown = (from: number, to: number, regions: Parameters<typeof selectedSource>[2]): string[] => selectedSource({ from, to }, tables, regions).map(range => text.slice(range.from, range.to));

test("without a drag through cells, a table that is met is selected as a whole", () => {
  assert.deepEqual(shown(0, 5, null), ["Above"]);
  assert.deepEqual(shown(3, first.from + 8, null), [text.slice(3, first.to)]);
  assert.deepEqual(shown(first.to - 3, between, null), [text.slice(first.from, between)]);
  assert.deepEqual(shown(0, first.from, null), ["Above.\n\n"], "to touch a table is not to meet it");
});

test("a drag from a cell into the text below means the rows from there on", () => {
  assert.deepEqual(shown(first.from, between, [{ tableFrom: first.from, top: 2, bottom: 2, left: 0, right: 1 }]), [" two ", " 2 ", "\n\nBet"]);
});

test("a drag from the text above into a cell means the cells up to it", () => {
  const cell = first.body[0].cells[0];
  assert.deepEqual(shown(3, cell.end, [{ tableFrom: first.from, top: 0, bottom: 1, left: 0, right: 0 }]), ["ve.\n\n", " a ", " one "]);
});

test("a table that a drag passes counts as a whole, and one that is not shown as selected does not count", () => {
  const whole = { tableFrom: second.from, top: 0, bottom: 1, left: 0, right: 0 };
  assert.deepEqual(shown(first.from, end, [{ tableFrom: first.from, top: 2, bottom: 2, left: 0, right: 1 }, whole]), [" two ", " 2 ", text.slice(first.to, end)]);
  assert.deepEqual(shown(between, end, []), [text.slice(between, second.from), text.slice(second.to, end)]);
});
