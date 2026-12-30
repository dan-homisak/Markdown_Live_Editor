import assert from "node:assert/strict";
import { markdown } from "@codemirror/lang-markdown";
import { ChangeSpec, EditorState } from "@codemirror/state";
import { IterMode, SyntaxNodeRef, Tree } from "@lezer/common";
import { classifyMarkdownPreview, createMarkdownLivePreviewExtensions, markdownPreviewField, PreviewPart } from "../editor/markdown/markdownLivePreview";
import { markdownRenderTree, markdownRenderTreeField } from "../editor/markdown/markdownRenderTree";
import { markdownParserExtensions } from "../editor/markdown/markdownSyntax";
import { getParsedTables } from "../shared/tableModel";

// An edit keeps the preview of the blocks it does not touch. What it keeps must be what a
// preview made from scratch gives, and one block must not make it visit all the others.
const extensions = [markdown({ extensions: markdownParserExtensions }), markdownRenderTreeField, createMarkdownLivePreviewExtensions(false)];
const open = (doc: string): EditorState => EditorState.create({ doc, extensions });
const parts = (state: EditorState): readonly PreviewPart[] => state.field(markdownPreviewField).parts;
// Compared as text, because a mapped part has its absent fields spelled out as undefined.
const comparable = (value: readonly PreviewPart[]): string[] => value.map(part =>
  JSON.stringify(Object.entries(part).filter(([, field]) => field !== undefined).sort(([a], [b]) => a < b ? -1 : 1))).sort();
function edit(state: EditorState, changes: ChangeSpec, message: string): EditorState {
  const next = state.update({ changes }).state, { doc } = next;
  assert.deepEqual(comparable(parts(next)), comparable(classifyMarkdownPreview(doc, markdownRenderTree(next), getParsedTables(doc), [{ from: 0, to: doc.length }])),
    `${message}: ${JSON.stringify(doc.toString())}`);
  return next;
}
const labels = (state: EditorState, reference: boolean): (string | undefined)[] =>
  parts(state).filter(part => part.kind === "footnote" && !!part.superscript === reference).map(part => part.label);

// The number of syntax nodes one typed letter projects again. The lists and the index still visit
// the whole tree; only the preview asks for a part of it.
const block = (index: number): string => `## Section ${index}\n\nParagraph ${index} with **strong** text and \`code\`.\n\n- first\n- second\n\n`;
const iterate = Tree.prototype.iterate;
function entered(head: string): number {
  const state = open(head + Array.from({ length: 200 }, (_, index) => block(index)).join(""));
  const from = state.doc.toString().indexOf("Paragraph 100");
  let count = 0;
  Tree.prototype.iterate = function (spec: { enter(node: SyntaxNodeRef): boolean | void; leave?(node: SyntaxNodeRef): void; from?: number; to?: number; mode?: IterMode }): void {
    iterate.call(this, { ...spec, enter: node => { if (spec.from !== undefined) count++; return spec.enter(node); } });
  };
  try { parts(state.update({ changes: { from, insert: "x" } }).state); } finally { Tree.prototype.iterate = iterate; }
  return count;
}
for (const [name, head] of [["bullets", "- one\n- two\n\n"], ["a numbered list", "1. one\n2. two\n\n"], ["footnotes", "Text[^a].\n\n[^a]: Note\n\n"], ["a table of contents", "[TOC]\n\n"]]) {
  const count = entered(head);
  assert(count > 0, "the count sees the preview of the edited paragraph");
  assert(count <= 30, `typing in one paragraph projects ${count} nodes again in a document with ${name}`);
}

// Positions and numbers that belong to a distant part of the document.
let state = open("[TOC]\n\n# One\n\nFirst[^b], then[^a].\n\nMiddle.\n\n[^a]: Note a\n\n[^b]: Note b\n\n    continued\n\n# Two\n\n5. five\n1. six\n\nEnd.");
const at = (text: string): number => { const from = state.doc.toString().indexOf(text); assert(from >= 0, text); return from; };
state = edit(state, { from: at("Middle"), insert: "xyz " }, "contents and notes after the edit have moved");
state = edit(state, { from: at("One"), insert: "Part " }, "a heading is renamed");
assert.deepEqual(labels(state, true), ["1", "2"]);
state = edit(state, { from: at("xyz"), insert: "Again[^b]. " }, "a further reference changes no number");
state = edit(state, { from: at("# Part"), insert: "Before[^a].\n\n" }, "an earlier reference renumbers the others");
assert.deepEqual(labels(state, true), ["1", "2", "1", "2"]);
assert.deepEqual(labels(state, false), ["1. ", "2. "]);
state = edit(state, { from: at("End"), insert: "[^A]: Second a\n\n[^c]: Unused\n\n" }, "a second definition of a note stays source");
state = edit(state, { from: at("[^a]: Note a"), to: at("[^b]: Note b") }, "without the first definition the second one counts");
assert.equal(labels(state, true).length, 4);
state = edit(state, { from: at("[^A]"), to: at("[^A]") + 1 }, "without any definition the references are source again");
assert.deepEqual(labels(state, true), ["1", "1"]);
state = edit(state, { from: at("5."), to: at("5.") + 1, insert: "9" }, "a list's first number numbers the rest of it");
assert(parts(state).some(part => part.orderedNumber && part.label === "10"));
state = edit(state, { from: at("# Two"), insert: "```\n" }, "an opened fence turns the rest into code");
state = edit(state, { from: at("```"), to: at("```") + 4 }, "and closing it brings the rest back");

// Lists that an edit joins or splits, at the top level and in a quote.
state = open("1. a\n1. b\n\nBetween\n\n1. c\n1. d\n\n> 1. e\n> 1. f\n>\n> x\n>\n> 1. g\n> 1. h");
state = edit(state, { from: at("Between"), to: at("Between") + 9 }, "two lists become one");
assert.deepEqual(parts(state).filter(part => part.orderedNumber).map(part => part.label), ["2", "3", "4", "2", "2"]);
state = edit(state, { from: at("> x"), to: at("> x") + 6 }, "two lists in a quote become one");
state = edit(state, { from: at("1. c"), insert: "Between\n\n" }, "one list becomes two");

// The window of an edit is made of whole rows. A block that begins with spaces on such a row is
// projected again as a whole, not only as far as the window goes.
for (const indented of [" ```js\n one\n two\n ```", "   ~~~\n   one\n   ~~~"]) {
  state = edit(open(`above\n${indented}\n\nbelow`), { from: 0, to: 6 }, "the row above an indented fence is deleted");
  assert.equal(parts(state).filter(part => part.kind === "code-end").length, 1);
}

// A row that leaves a table with the row above it gets its own preview, and loses it on return.
state = open("| A | B |\n| --- | --- |\n>| **c** | d\n\n1. one");
const hiddenInRow = (): number => parts(state).filter(part => part.kind === "hide").length;
assert.equal(hiddenInRow(), 0);
state = edit(state, { from: at("| ---"), to: at("| ---") + 3 }, "a table stops being one");
assert(hiddenInRow() > 0);
state = edit(state, { from: at("-- | ---"), insert: "| -" }, "and is one again");
assert.equal(hiddenInRow(), 0);
// A quoted row of spaces is a code block without any text of its own.
edit(open("Text\n\n>     \n\nEnd"), { from: 0, insert: "x" }, "an edit elsewhere keeps an empty code block");

// Random edits in documents of such lines. The seed is fixed, so a failure repeats.
let seed = 20261230;
const random = (below: number): number => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ seed >>> 13) >>> 0) % below; };
const pick = (list: readonly string[]): string => list[random(list.length)];
const lines = ["", "", "", "", "[TOC]", "# Head", "Set", "---", "1. one", "1. two", "7) seven", "   1. child", "- a", "- [ ] task", "Text[^a] and [^b].",
  "See[^b][^a][^c].", "[^a]: Note a", "[^b]: Note b", "[^A]: Second a", "    continued **x**", "> quote[^a]", "> 1. quoted", "> [^b]: quoted note",
  "> [!TIP]- Closed", "```js", "```", "| A | B |", "| --- | --- |", "| 1 | [^a] |", "[ref]: https://example.com", "[text][ref]", "&amp;", "<!--", "-->"];
const typed = ["x", " ", "\n", "\n\n", "1. ", "[^a]", "[^b]: ", "]", ":", "#", "`", "> ", "    ", "|", "2"];
for (let document = 0; document < 400; document++) {
  state = open(Array.from({ length: 4 + random(24) }, () => pick(lines)).join("\n"));
  for (let step = 0; step < 6; step++) {
    const from = random(state.doc.length + 1), line = state.doc.lineAt(from);
    const change = [{ from, insert: pick(typed) }, { from, to: Math.min(state.doc.length, from + 1 + random(4)) },
      { from: line.from, to: Math.min(state.doc.length, line.to + 1) }, { from: line.from, insert: `${pick(lines)}\n` }][random(4)];
    state = edit(state, change, `random edit ${document}.${step} ${JSON.stringify(change)} of ${JSON.stringify(state.doc.toString())}`);
  }
}

console.log("Markdown preview update tests passed.");
