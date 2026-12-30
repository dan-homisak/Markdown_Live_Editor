import assert from "node:assert/strict";
import test from "node:test";
import { AutomaticComparisons, DiffTab } from "../host/automaticComparisons";

const side = (scheme: string, path: string) => ({ scheme, path, toString: () => `${scheme}:${path}` });
const tab = (original: string, modified: string, isActive = true, scheme = "git"): DiffTab => ({ original: side(scheme, original), modified: side("file", modified), isActive });

test("a comparison of Markdown opens rendered once it is looked at", () => {
  const automatic = new AutomaticComparisons([]);
  assert.equal(automatic.opensRendered(tab("/a.md", "/a.md")), true);
  assert.equal(automatic.opensRendered(tab("/a.md", "/a.md", false)), false, "in the background");
  assert.equal(automatic.opensRendered(tab("/a.ts", "/a.ts")), false, "another language");
  assert.equal(automatic.opensRendered(tab("/a.md", "/a.md", true, "proposal")), false, "one another extension may wait on");
});

test("one switched to raw stays raw until its tab closes", () => {
  const automatic = new AutomaticComparisons([]), one = tab("/a.md", "/a.md");
  automatic.keepRaw(one);
  assert.equal(automatic.opensRendered(one), false);
  assert.equal(automatic.opensRendered(tab("/b.md", "/b.md")), true, "no other one does");
  automatic.closed([one], [one]);
  assert.equal(automatic.opensRendered(one), false, "moved to another group");
  automatic.closed([one], []);
  assert.equal(automatic.opensRendered(one), true);
});

test("what happens to a tab while it is replaced starts nothing, and it can be replaced again later", async () => {
  const automatic = new AutomaticComparisons([]), one = tab("/a.md", "/a.md");
  let finish = (): void => undefined;
  const running = automatic.replace(one, () => new Promise(resolve => { finish = resolve; }));
  assert.equal(automatic.isReplacing(one), true);
  assert.equal(automatic.opensRendered(one), false);
  assert.equal(automatic.isReplacing(tab("/b.md", "/b.md")), false);
  finish(); await running;
  assert.equal(automatic.opensRendered(one), true, "left before it was replaced, and back in front");
  await assert.rejects(automatic.replace(one, () => Promise.reject(new Error("no"))));
  assert.equal(automatic.isReplacing(one), false);
});

test("the comparison git waits for keeps its tab", () => {
  const automatic = new AutomaticComparisons([]);
  assert.equal(automatic.opensRendered(tab("/tmp/git-blob-a1B2c3/note.md", "/repo/note.md", true, "file")), false);
  assert.equal(automatic.opensRendered(tab("/repo/before.md", "/repo/note.md", true, "file")), true);
});

test("a comparison that was open before stays as it is", () => {
  const one = tab("/a.md", "/a.md"), automatic = new AutomaticComparisons([one]);
  assert.equal(automatic.opensRendered(one), false);
});
