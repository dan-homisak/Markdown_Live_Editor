import assert from "node:assert/strict";
import test from "node:test";
import { levelRows, rowPlan, RowSpace } from "../editor/diff/tableLeveling";
import { cellDisplayOffset } from "../shared/tableModel";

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
