import assert from "node:assert/strict";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { insideCodeText } from "../editor/markdown/markdownCodeContext";
import { markdownRenderTreeField } from "../editor/markdown/markdownRenderTree";
import { markdownParserExtensions } from "../editor/markdown/markdownSyntax";

/** `‸` marks the caret, or both ends of a selection. */
function inside(marked: string): boolean {
  const [before, middle, after] = marked.split("‸");
  const doc = before + middle + (after ?? "");
  const state = EditorState.create({ doc, extensions: [markdown({ extensions: [...markdownParserExtensions] }), markdownRenderTreeField] });
  return insideCodeText(state, before.length, after === undefined ? before.length : before.length + middle.length);
}

const cases: ReadonlyArray<readonly [string, boolean, string]> = [
  ["```js\nlet ‸a;\n```", true, "in a line of a fenced block"],
  ["```js\n‸let a;\n```", true, "at the start of its first line"],
  ["```js\nlet a;‸\n```", true, "at the end of its last line"],
  ["text\n\n```\n‸\n```\n\ntext", true, "in an empty block"],
  ["```\na\n\n‸\n\nb\n```", true, "on a blank line of a block"],
  ["~~~\na‸\n~~~", true, "in a block fenced with tildes"],
  ["```js\n‸", true, "below a fence that is not closed yet, at the end of the document"],
  ["```js\n‸\n\ntext", true, "below a fence that is not closed yet, with text after it"],
  ["```js\na\n\n‸", true, "after a blank line in a block that is not closed yet"],
  ["- item\n  ```\n  a‸\n  ```", true, "in a block inside a list"],
  ["> ```\n> a‸\n> ```", true, "in a block inside a quote"],
  ["text\n\n    a‸b", true, "in an indented block"],
  ["```\n‸one\ntwo\n‸```", true, "with whole lines of a block selected"],
  ["Use `a‸b` here", true, "in inline code"],
  ["Use `‸ab‸` here", true, "with the text of inline code selected"],
  ["```‸js\nlet a;\n```", false, "on the line that names the language"],
  ["‸```js\nlet a;\n```", false, "before the opening fence"],
  ["```js\nlet a;\n```‸", false, "after the closing fence"],
  ["```js\nlet a;\n‸```", false, "on the closing fence"],
  ["```\na\n```\n‸", false, "on the line below a block"],
  ["```\na\n```\n\ntext‸", false, "in the text below a block"],
  ["‸```\na\n```‸", false, "with the whole block selected"],
  ["```\na‸\n```\ntext‸", false, "with a selection that leaves the block"],
  ["Use `ab`‸ here", false, "after inline code"],
  ["Use ‸`ab` here", false, "before inline code"],
  ["Use `a‸b` and `c‸d`", false, "from one inline code into another"],
  ["plain ‸text", false, "in text"],
  ["---\ntitle: ‸a\n---\n", false, "in the properties"],
];
for (const [marked, expected, name] of cases) {
  assert.equal(inside(marked), expected, name);
}
