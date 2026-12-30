import assert from "node:assert/strict";
import { test } from "node:test";
import { ListSpace, placeLists } from "../shared/suggestionLayout";

const space: ListSpace = { left: 0, top: 0, right: 1000, bottom: 600 };
const caretAt = (top: number, left = 100) => ({ left, top, bottom: top + 20 });
const size = (rows: number) => ({ width: 430, height: rows * 20 });

test("one list opens below the caret, and above it where that has more room", () => {
  assert.deepEqual(placeLists(caretAt(100), space, null, size(12), 20),
    { arrangement: "below", upper: null, lower: { left: 100, top: 120, height: 240 } });
  assert.deepEqual(placeLists(caretAt(500), space, null, size(12), 20),
    { arrangement: "above", upper: null, lower: { left: 100, top: 260, height: 240 } });
  // It stays above while it fits there, however few rows are left.
  assert.equal(placeLists(caretAt(500), space, null, size(2), 20, "above").arrangement, "above");
  // Neither side fits: the larger one, made shorter.
  const short = { ...space, bottom: 300 };
  assert.deepEqual(placeLists(caretAt(100), short, null, size(12), 20).lower, { left: 100, top: 120, height: 180 });
});

test("two lists stand on both sides of the caret", () => {
  const layout = placeLists(caretAt(200), space, size(2), size(12), 20);
  assert.equal(layout.arrangement, "split");
  assert.deepEqual(layout.upper, { left: 100, top: 160, height: 40 }, "the upper list ends at the caret's line");
  assert.deepEqual(layout.lower, { left: 100, top: 220, height: 240 });
  // With some room below, the notes are made shorter rather than moved.
  const low = placeLists(caretAt(480), space, size(2), size(12), 20);
  assert.equal(low.arrangement, "split");
  assert.deepEqual(low.lower, { left: 100, top: 500, height: 100 });
});

test("without room on one side both lists stand on the other, the upper one on top", () => {
  const top = placeLists(caretAt(10), space, size(2), size(12), 20);
  assert.equal(top.arrangement, "below");
  assert.deepEqual(top.upper, { left: 100, top: 30, height: 40 });
  assert.deepEqual(top.lower, { left: 100, top: 72, height: 240 });
  const bottom = placeLists(caretAt(560), space, size(2), size(12), 20);
  assert.equal(bottom.arrangement, "above");
  assert.deepEqual(bottom.lower, { left: 100, top: 320, height: 240 }, "the lower list ends at the caret's line");
  assert.deepEqual(bottom.upper, { left: 100, top: 278, height: 40 });
});

test("the arrangement holds while it fits, and no list leaves the window", () => {
  assert.equal(placeLists(caretAt(520), space, size(2), size(3), 20, "above").arrangement, "above",
    "three rows would fit below, but the lists do not jump there");
  assert.equal(placeLists(caretAt(10), space, size(2), size(3), 20, "above").arrangement, "below", "it no longer fits");
  assert.equal(placeLists(caretAt(200, 900), space, size(2), size(3), 20).lower?.left, 570, "kept inside the right edge");
  for (let height = 60; height <= 400; height += 20) for (let y = 0; y + 20 <= height; y += 10) {
    const window = { ...space, bottom: height };
    const { upper, lower } = placeLists(caretAt(y), window, size(3), size(12), 20);
    for (const place of [upper!, lower!]) {
      assert.ok(place.top >= 0 && place.top + place.height <= height, `inside a window ${height} high with the caret at ${y}`);
      assert.ok(place.top + place.height <= y || place.top >= y + 20, "never over the caret's line");
    }
    assert.ok(upper!.top + upper!.height <= lower!.top, "the upper list is on top");
  }
});
