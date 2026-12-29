import assert from "node:assert/strict";
import test from "node:test";
import type { EditorView } from "@codemirror/view";
import type { RowRoom } from "../editor/diff/comparisonField";
import { levelRows, rowPlan, RowSpace, TableLeveler } from "../editor/diff/tableLeveling";
import { setRenderedTableModel } from "../editor/table/tableWidgetState";
import { cellDisplayOffset, cellSourceOffset, parseMarkdownTables } from "../shared/tableModel";

/** A side with rows of these heights when nothing is asked of them, as a browser would lay them out. */
function side(natural: number[]): { natural: number[]; least: number[]; gap: number; heights(): { height: number; least: number }[]; apply(spaces: RowSpace[]): void } {
  const least = natural.map(() => 0);
  return { natural, least, gap: 0,
    heights() { return this.natural.map((height, row) => ({ height: Math.max(height, least[row]), least: least[row] })); },
    apply(spaces) {
      least.fill(0);
      this.gap = 0;
      for (const space of spaces) { least[space.row] = space.least; this.gap += space.above + space.below; }
    } };
}
/** Levels until nothing changes and answers in how many rounds that was. */
function settle(plan: ReturnType<typeof rowPlan>, old: ReturnType<typeof side>, now: ReturnType<typeof side>): number {
  for (let round = 0; round < 6; round++) {
    const before = JSON.stringify([old.least, old.gap, now.least, now.gap]);
    const spaces = levelRows(plan, old.heights(), now.heights());
    old.apply(spaces.original);
    now.apply(spaces.modified);
    if (JSON.stringify([old.least, old.gap, now.least, now.gap]) === before) return round;
  }
  return Infinity;
}
const total = (rows: ReturnType<typeof side>): number => rows.gap + rows.heights().reduce((sum, { height }) => sum + height, 0);

test("rows without a partner stand beside each other before room is made for the rest", () => {
  assert.deepEqual(rowPlan([[0, 0], [1, null], [2, null], [null, 1], [3, 2], [null, 3]]),
    [[0, 0], [1, 1], [2, 2], [3, null], [4, 3], [null, 4]]);
});

test("a row the other side lacks gets a gap there, above the next row or below the last", () => {
  const plan = rowPlan([[0, 0], [null, 1], [1, 2], [null, 3]]);
  const row = (height: number) => ({ height, least: 0 });
  const { original, modified } = levelRows(plan, [row(20), row(19), row(19)], [row(20), row(19), row(37), row(19), row(55)]);
  assert.deepEqual(original, [{ row: 2, least: 0, above: 37, below: 55 }]);
  assert.deepEqual(modified, []);
});

test("rows that belong together become equally high, also when their text changes later", () => {
  const plan = rowPlan([[0, 0], [1, 1]]), old = side([20, 19, 19]), now = side([20, 55, 19]);
  assert.ok(settle(plan, old, now) <= 2);
  assert.deepEqual([old.least, now.least], [[0, 55, 0], [0, 0, 0]]);
  now.natural[1] = 19;
  assert.ok(settle(plan, old, now) <= 3);
  assert.equal(total(old), total(now));
  assert.equal(total(now), 58, "no row keeps a height nothing asks for");
  old.natural[1] = 37; now.natural[2] = 73;
  assert.ok(settle(plan, old, now) <= 3);
  assert.deepEqual([old.least, now.least], [[0, 0, 73], [0, 37, 0]]);
});

test("heights settle whatever changes, and no higher than the text needs", () => {
  let seed = 3;
  const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  for (let round = 0; round < 300; round++) {
    const count = 1 + random(5), plan = rowPlan(Array.from({ length: count }, (_, row): [number, number] => [row, row]));
    const lines = (): number[] => Array.from({ length: count + 1 }, () => 19 * (1 + random(4)));
    const old = side(lines()), now = side(lines());
    settle(plan, old, now);
    old.natural.splice(0, count + 1, ...lines());
    if (random(2)) now.natural.splice(0, count + 1, ...lines());
    assert.ok(settle(plan, old, now) <= 4, "settles");
    old.heights().forEach(({ height }, row) => {
      assert.equal(height, Math.max(old.natural[row], now.natural[row]));
      assert.equal(now.heights()[row].height, height);
    });
  }
});

test("a place in a cell's source is found in what the cell holds for editing", () => {
  const text = "a<br>b &#124; c";
  const at = (offset: number, end = false): number => cellDisplayOffset(text, offset, end);
  assert.deepEqual([at(0), at(1), at(5), at(6), at(7)], [0, 1, 2, 3, 4]);
  assert.deepEqual([at(3), at(3, true)], [1, 2], "a line break is one character, taken in as a whole");
  assert.deepEqual([at(9), at(9, true), at(13), at(text.length)], [4, 5, 5, 7]);
});

/** A rendered table whose rows are as high as they need to be, or as they are told to. */
function rendered(natural: number[]): { wrapper: HTMLElement; natural: number[]; room(rooms: readonly RowRoom[]): void; heights(): number[] } {
  const model = parseMarkdownTables(["| a |", "| --- |", ...natural.slice(1).map((_, row) => `| ${row} |`)].join("\n"))[0];
  const rows = natural.map(() => ({ style: { height: "" }, getBoundingClientRect: () => ({ height: 0 }) }));
  const table = { wrapper: null as unknown as HTMLElement, natural,
    room(rooms: readonly RowRoom[]) {
      [model.header, ...model.body].forEach(({ from }, row) => { const least = rooms.find(({ at }) => at === from)?.least; rows[row].style.height = least ? `${least}px` : ""; });
    },
    heights: () => table.natural.map((height, row) => Math.max(height, parseFloat(rows[row].style.height) || 0)) };
  rows.forEach((row, index) => { row.getBoundingClientRect = () => ({ height: table.heights()[index] }); });
  table.wrapper = {
    querySelector: (what: string) => what === "thead tr" ? rows[0] : { getBoundingClientRect: () => ({ width: 100, height: table.heights().reduce((sum, height) => sum + height, 0) }) },
    querySelectorAll: () => rows.slice(1),
  } as unknown as HTMLElement;
  setRenderedTableModel(table.wrapper, model);
  return table;
}

test("two rows that trade their heights are leveled again, though the table is as high as before", () => {
  const original = rendered([20, 20, 20]), modified = rendered([20, 60, 20]), leveler = new TableLeveler(), view = { scaleY: 1 } as EditorView;
  let rooms: Record<"original" | "modified", readonly RowRoom[]> = { original: [], modified: [] };
  const level = (): boolean => leveler.level([{ original: original.wrapper, modified: modified.wrapper, rows }],
    { original: { view, rooms: () => rooms.original }, modified: { view, rooms: () => rooms.modified } }, (name, next) => {
      rooms = { ...rooms, [name]: next };
      (name === "original" ? original : modified).room(next);
    });
  const rows = [[0, 0], [1, 1]] as const;
  assert.equal(level(), true);
  assert.deepEqual(original.heights(), [20, 60, 20]);
  assert.equal(level(), false, "nothing to do, and no row was read");
  modified.natural = [20, 20, 60];
  leveler.forget(modified.wrapper);
  assert.equal(level(), true);
  assert.deepEqual([original.heights(), modified.heights()], [[20, 20, 60], [20, 20, 60]]);
});

test("a place in what a cell holds for editing is found in its source", () => {
  const text = "a<br>b &#124; c<br/>", display = "a\nb | c\n";
  assert.deepEqual(Array.from({ length: display.length + 1 }, (_, at) => cellSourceOffset(text, at)), [0, 1, 5, 6, 7, 13, 14, 15, 20]);
  for (let at = 0; at <= display.length; at++) assert.equal(cellDisplayOffset(text, cellSourceOffset(text, at)), at);
});
