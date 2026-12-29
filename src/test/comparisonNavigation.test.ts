import assert from "node:assert/strict";
import { test } from "node:test";
import { caretMarks, changeFrom, overviewMarks } from "../editor/diff/comparisonNavigation";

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
  assert.deepEqual(overviewMarks([{ top: 100, bottom: 101 }], 500, 500), [{ top: 98, height: 4 }], "around its middle");
  assert.deepEqual(overviewMarks([{ top: 999, bottom: 1000 }], 1000, 500), [{ top: 496, height: 4 }], "at the end");
  assert.deepEqual(overviewMarks([{ top: 0, bottom: 1 }], 1000, 500), [{ top: 0, height: 4 }], "at the start");
  assert.deepEqual(overviewMarks([{ top: 0, bottom: 20 }, { top: 20, bottom: 60 }, { top: 200, bottom: 240 }], 1000, 500),
    [{ top: 0, height: 30 }, { top: 100, height: 20 }]);
  const many = Array.from({ length: 10_000 }, (_, index) => ({ top: index * 40, bottom: index * 40 + 20 }));
  assert.ok(overviewMarks(many, 400_000, 500).length <= 500, "as many as the ruler has pixels, not as many as changes");
});

test("marks stand where the stock editor draws them, in device pixels", () => {
  // Lines 4 to 6, 8 to 11 and 13 to 16 of a comparison at two device pixels per CSS pixel. The results are read off a picture of the stock diff.
  const spans = [{ top: 54, bottom: 108 }, { top: 126, bottom: 198 }, { top: 216, bottom: 288 }];
  assert.deepEqual(overviewMarks(spans, 3009, 777, 2), [{ top: 13.5, height: 14 }, { top: 32, height: 19 }, { top: 55, height: 19 }]);
});

test("a caret has a mark two pixels high within the scrollbar, and carets beside each other share one", () => {
  assert.deepEqual(caretMarks([0], 1000, 500, 2), [{ top: 0, height: 2 }]);
  assert.deepEqual(caretMarks([1000], 1000, 500, 2), [{ top: 498, height: 2 }]);
  assert.deepEqual(caretMarks([100, 102, 600], 1000, 500), [{ top: 49, height: 3 }, { top: 299, height: 2 }]);
});
