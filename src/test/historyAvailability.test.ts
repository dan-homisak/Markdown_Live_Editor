import assert from "node:assert/strict";
import { HistoryAvailability } from "../shared/historyAvailability";
const history = new HistoryAvailability("base");
assert.deepEqual([history.canUndo, history.canRedo], [false, false]);
history.update("a"); history.update("ab"); history.update("abc");
assert.deepEqual([history.canUndo, history.canRedo], [true, false]);
history.update("base", "undo");
assert.deepEqual([history.canUndo, history.canRedo], [false, true], "host may coalesce several edits into one undo");
history.update("abc", "redo");
assert.deepEqual([history.canUndo, history.canRedo], [true, false]);
history.update("ab", "undo"); history.update("different");
assert.deepEqual([history.canUndo, history.canRedo], [true, false], "new edits invalidate the redo branch");
history.update("older", "undo");
assert.deepEqual([history.canUndo, history.canRedo], [false, true], "preexisting host history can be discovered by Undo");
history.update("different", "redo");
assert.deepEqual([history.canUndo, history.canRedo], [true, false]);
{
  // Two hundred steps of a large document must not keep two hundred copies of it.
  const page = "A line of a long document.\n".repeat(4000), long = new HistoryAvailability(page);
  for (let step = 0; step < 300; step++) long.update(`${page}${step}`);
  assert(JSON.stringify(long).length < page.length, "history keeps no document text");
  long.update(`${page}298`, "undo");
  assert.deepEqual([long.canUndo, long.canRedo], [true, true], "and still recognizes every step");
}
console.log("Host history availability tests passed.");
