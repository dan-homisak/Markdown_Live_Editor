import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { markdownPreviewField } from "../editor/markdown/markdownLivePreview";
import { createMarkdownRenderingExtensions, markdownMarkerField } from "../editor/markdown/markdownRendering";
import { revealedSource } from "../editor/markdown/sourceReveal";

/** The source `doc` hides while its changes are the given pieces of it (or offsets). */
function hidden(doc: string, changes: (string | { from: number; to: number })[]): string[] {
  const ranges = changes.map(change => typeof change === "string"
    ? { from: doc.indexOf(change), to: doc.indexOf(change) + change.length } : change);
  const state = EditorState.create({ doc, extensions: [revealedSource.of(ranges),
    createMarkdownRenderingExtensions({ enabled: true, screenReaderOptimized: false, readOnly: false })] });
  const parts: string[] = [];
  state.field(markdownPreviewField).decorations.between(0, doc.length, (from, to, value) => {
    if (from < to && !(value.spec as { class?: string }).class) parts.push(doc.slice(from, to));
  });
  state.field(markdownMarkerField).decorations.between(0, doc.length, (from, to, value) => {
    if (from < to && (value.spec as { class?: string }).class?.includes("mlrt-markdown-marker")) parts.push(doc.slice(from, to));
  });
  return parts;
}

const line = "Some **bold** and *thin* [label](a.md) text\n";

test("without a comparison everything stays hidden", () => {
  assert.deepEqual(hidden(line, []), ["**", "**", "*", "*", "[", "](a.md)"]);
});

test("a change in hidden syntax shows that construct and no other", () => {
  assert.deepEqual(hidden(line, [{ from: 5, to: 7 }]), ["*", "*", "[", "](a.md)"], "both markers of the bold text");
  assert.deepEqual(hidden(line, ["a.md"]), ["**", "**", "*", "*"], "a link target");
  assert.deepEqual(hidden(line, [{ from: 33, to: 33 }]), ["**", "**", "*", "*"], "text the other side has inside the target");
});

test("a change in visible text hides as usual", () => {
  assert.equal(hidden(line, ["bold"]).length, 6);
  assert.equal(hidden(line, ["label"]).length, 6);
  assert.equal(hidden(line, [{ from: 5, to: 5 }]).length, 6, "an insertion beside the marker, not in it");
});

test("a change that covers the whole construct colors its visible text instead", () => {
  assert.equal(hidden(line, ["**bold**"]).length, 6);
  assert.equal(hidden(line, [line.trimEnd()]).length, 6);
});

test("a task whose box changed shows its source", () => {
  const tasks = "- [ ] one\n- [x] two\n";
  assert.deepEqual(hidden(tasks, []), ["- [ ]", "- [x]"]);
  assert.deepEqual(hidden(tasks, [{ from: 13, to: 14 }]), ["- [ ]"]);
});
