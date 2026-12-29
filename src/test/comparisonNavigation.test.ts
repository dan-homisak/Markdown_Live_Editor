import assert from "node:assert/strict";
import { test } from "node:test";
import { changeFrom, overviewMarks } from "../editor/diff/comparisonNavigation";

const starts = [9, 14, 30];

test("next goes to the first change that starts below, then starts over", () => {
  assert.equal(changeFrom(starts, 1, 50, "next"), 0);
  assert.equal(changeFrom(starts, 9, 50, "next"), 1, "not the change the caret is on");
  assert.equal(changeFrom(starts, 12, 50, "next"), 1);
  assert.equal(changeFrom(starts, 30, 50, "next"), 0);
});

test("previous goes to the last change that starts above, then to the last one", () => {
  assert.equal(changeFrom(starts, 40, 50, "previous"), 2);
  assert.equal(changeFrom(starts, 30, 50, "previous"), 1);
  assert.equal(changeFrom(starts, 9, 50, "previous"), 2);
});

test("on the last line next starts over, also when a change begins there", () => {
  assert.equal(changeFrom([9, 50], 49, 50, "next"), 1);
  assert.equal(changeFrom([9, 50], 50, 50, "next"), 0);
});

test("two equal texts have nowhere to go", () => {
  assert.equal(changeFrom([], 3, 50, "next"), null);
  assert.equal(changeFrom([], 3, 50, "previous"), null);
});

test("marks keep a visible height inside the ruler, and touching ones become one", () => {
  assert.deepEqual(overviewMarks([{ top: 100, bottom: 101 }], 1, 500), [{ top: 100, height: 6 }]);
  assert.deepEqual(overviewMarks([{ top: 999, bottom: 1000 }], 0.5, 500), [{ top: 499, height: 1 }], "at the end");
  assert.deepEqual(overviewMarks([{ top: 0, bottom: 20 }, { top: 20, bottom: 60 }, { top: 200, bottom: 240 }], 0.5, 500),
    [{ top: 0, height: 30 }, { top: 100, height: 20 }]);
  const many = Array.from({ length: 10_000 }, (_, index) => ({ top: index * 40, bottom: index * 40 + 20 }));
  assert.ok(overviewMarks(many, 500 / 400_000, 500).length <= 500, "as many as the ruler has pixels, not as many as changes");
});
