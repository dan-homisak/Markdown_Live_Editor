import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { markdownPreviewField } from "../editor/markdown/markdownLivePreview";
import { createMarkdownRenderingExtensions, markdownMarkerField } from "../editor/markdown/markdownRendering";
import { changedSource, revealedSource } from "../editor/markdown/sourceReveal";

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

test("a callout that starts folded opens when a change is in it", () => {
  const doc = "Before\n\n> [!note]- Folded\n> one\n> two\n\nAfter\n", end = doc.indexOf("two") + 3;
  const folded = (from: number, to: number): boolean => {
    const state = EditorState.create({ doc, extensions: [changedSource.of([{ from, to }]),
      createMarkdownRenderingExtensions({ enabled: true, screenReaderOptimized: false, readOnly: false })] });
    let found = false;
    state.field(markdownPreviewField).decorations.between(0, doc.length, (start, stop) => { if (stop === end && start < doc.indexOf("> one")) found = true; });
    return found;
  };
  const at = (text: string): number => doc.indexOf(text);
  assert.equal(folded(0, 6), true, "a change above it");
  assert.equal(folded(at("> [!note]"), at("\n> one")), true, "a change of the title, which stays visible");
  assert.equal(folded(at("> one"), at("> one") + 5), false, "a changed line");
  assert.equal(folded(at("> two"), at("> two")), false, "a line that only the other side has");
  assert.equal(folded(end + 1, end + 1), false, "the same below the last line");
  assert.equal(folded(at("After"), at("After") + 5), true, "a change below it");
});

test("a table of contents that was added or removed shows its source, which can be colored", () => {
  const doc = "# Title\n\n[toc]\n\nText\n", from = doc.indexOf("[toc]");
  const drawn = (ranges: { from: number; to: number }[]): boolean => {
    const state = EditorState.create({ doc, extensions: [changedSource.of(ranges), createMarkdownRenderingExtensions({ enabled: true, screenReaderOptimized: false, readOnly: false })] });
    let found = false;
    state.field(markdownPreviewField).decorations.between(from, from + 5, (_from, _to, value) => { if ((value.spec as { block?: boolean }).block) found = true; });
    return found;
  };
  assert.equal(drawn([]), true);
  assert.equal(drawn([{ from, to: from + 5 }]), false);
  assert.equal(drawn([{ from: 0, to: 7 }, { from: from + 7, to: from + 11 }]), true, "changes beside it");
  assert.equal(drawn([{ from, to: from }]), true, "a line the other side has above it");
});
