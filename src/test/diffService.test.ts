import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { DiffService } from "../host/diffService";

// The worker as it ships; `npm test` builds it first.
const WORKER = path.join(process.cwd(), "dist", "diffWorker.js");
const options = { ignoreTrimWhitespace: true, maxComputationTimeMs: 5000 };

test("changes are found outside the thread that asks", async () => {
  const service = new DiffService(WORKER, assert.fail), use = service.use();
  // Small edits all over a long text are the slow case: here the engine works until its time is up.
  const original = Array.from({ length: 1500 }, (_, line) => Array.from({ length: 12 }, (_, word) => `w${(line * 31 + word * 17) % 97}`).join(" "));
  const modified = original.map((line, at) => line.split(" ").map((word, index) => (at * 7 + index * 5) % 4 ? word : `n${(at + index) % 89}`).join(" "));
  let turns = 0;
  const timer = setInterval(() => { turns++; }, 5);
  const diff = await service.compute(original.join("\n"), modified.join("\n"), { ...options, maxComputationTimeMs: 300 });
  clearInterval(timer);
  use.dispose();
  assert.equal(diff.exact, true);
  assert.ok(diff.blocks.length > 0);
  assert.ok(turns >= 10, `the asking thread went on working: ${turns} turns`);
});

test("answers belong to their questions", async () => {
  const service = new DiffService(WORKER, assert.fail), use = service.use();
  const lines = await Promise.all([1, 2, 3, 4].map(async count => {
    const original = "a\n\nb\n\nc\n\nd\n\ne", modified = original.split("\n").map((line, at) => at === count * 2 ? `${line}!` : line).join("\n");
    return (await service.compute(original, modified, options)).blocks.map(block => block.modified.start);
  }));
  use.dispose();
  assert.deepEqual(lines, [[3], [5], [7], [9]]);
});

test("without an answer everything counts as changed, and nothing is left waiting", async () => {
  const errors: string[] = [];
  const service = new DiffService(path.join(process.cwd(), "dist", "no-such-worker.js"), error => errors.push(error)), use = service.use();
  const diff = await service.compute("a\nb", "a\nc", options);
  assert.equal(diff.exact, false);
  assert.deepEqual(diff.blocks.map(block => [block.original, block.modified]), [[{ start: 1, end: 3 }, { start: 1, end: 3 }]]);
  assert.deepEqual((await service.compute("same", "same", options)).blocks, []);
  assert.ok(errors.length > 0, "the failure is reported");
  use.dispose();

  const stopped = new DiffService(WORKER, assert.fail), first = stopped.use(), second = stopped.use();
  first.dispose();
  assert.equal((await stopped.compute("a", "b", options)).exact, true, "one user left");
  const unanswered = stopped.compute("a", "b", options);
  second.dispose();
  assert.equal((await unanswered).exact, false, "the last one leaving ends the worker");
});
