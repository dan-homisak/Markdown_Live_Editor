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

test("a comparison that was open before stays as it is", () => {
  const one = tab("/a.md", "/a.md"), automatic = new AutomaticComparisons([one]);
  assert.equal(automatic.opensRendered(one), false);
});
