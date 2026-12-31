import assert from "node:assert/strict";
import test from "node:test";
import { comparisonFingerprint, comparisonPlacement, readStoredComparisons } from "../shared/comparison";

const side = (scheme: string, path = "/notes/plan.md") => ({ scheme, path });

test("comparisons of files and of version-control documents take the stock diff's place", () => {
  for (const original of ["file", "git", "gitlens", "untitled", "vscode-remote", "vscode-local-history", "markdown-live-saved"]) {
    assert.equal(comparisonPlacement(side(original), side("file")), "replace", original);
  }
  assert.equal(comparisonPlacement(side("gitlens"), side("gitlens")), "replace", "two revisions, neither on disk");
});

test("a comparison another extension waits on keeps its tab", () => {
  for (const scheme of ["_claude_fs_right", "_claude_vscode_fs_right", "_claude_vscode_fs_edit", "some-extension"]) {
    assert.equal(comparisonPlacement(side("file"), side(scheme)), "beside", scheme);
    assert.equal(comparisonPlacement(side(scheme), side("file")), "beside", scheme);
  }
});

test("only Markdown is compared here", () => {
  assert.equal(comparisonPlacement(side("git", "/a.ts"), side("file", "/a.ts")), null);
  assert.equal(comparisonPlacement(side("git", "/a.txt"), side("file", "/a.md")), null, "both sides must be Markdown");
  assert.equal(comparisonPlacement(side("git", "/A.MARKDOWN"), side("file", "/A.MD")), "replace");
});

test("texts that differ are told apart", () => {
  assert.equal(comparisonFingerprint("a\nb"), comparisonFingerprint("a\nb"));
  assert.notEqual(comparisonFingerprint("a\nb"), comparisonFingerprint("a\nc"));
  assert.notEqual(comparisonFingerprint("ab"), comparisonFingerprint("ba"));
});

test("damaged storage opens nothing", () => {
  const good = { original: "git:/a.md", modified: "file:///a.md", title: "a.md (Working Tree)" };
  assert.deepEqual(readStoredComparisons([good, null, 3, { original: "x" }, { ...good, title: 4 }]), [good]);
  for (const value of [undefined, null, "x", {}]) assert.deepEqual(readStoredComparisons(value), []);
});
