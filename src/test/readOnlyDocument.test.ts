import assert from "node:assert/strict";
import { EditorState, Transaction } from "@codemirror/state";
import { createMarkdownRenderingExtensions } from "../editor/markdown/markdownRendering";
import { hostDocumentUpdate } from "../editor/readOnlyDocument";
import { allowTableSourceChange } from "../shared/tableSourceProtection";

const doc = "Text\n\n| a |\n| --- |\n| b |\n";
const open = (options: { enabled?: boolean; readOnly?: boolean; refusesEdits?: boolean }) => EditorState.create({ doc,
  extensions: createMarkdownRenderingExtensions({ enabled: true, screenReaderOptimized: false, readOnly: false, ...options }) });

for (const enabled of [true, false]) {
  const state = open({ enabled, readOnly: true, refusesEdits: true });
  assert.equal(state.readOnly, true, `rendering ${enabled}`);
  assert.equal(state.update({ changes: { from: 0, insert: "x" }, userEvent: "input.type" }).state.doc.toString(), doc, "typing");
  assert.equal(state.update({ changes: { from: 8, insert: "x" }, annotations: allowTableSourceChange.of(true) }).state.doc.toString(), doc,
    "a table's own edit");
  const moved = state.update({ changes: { from: 0, insert: "x" }, selection: { anchor: 3 } }).state;
  assert.equal(moved.doc.toString(), doc);
  assert.equal(state.update({ selection: { anchor: 3 } }).state.selection.main.head, 3, "the caret still moves");
  assert.equal(state.update({ changes: { from: 0, insert: "New " }, annotations: [hostDocumentUpdate.of(true),
    Transaction.addToHistory.of(false)] }).state.doc.toString(), `New ${doc}`, "the document as VS Code has it");
}
// A file without write permission: the stock editor lets it be edited and asks at the save.
const locked = open({ readOnly: true });
assert.equal(locked.readOnly, false);
assert.equal(locked.update({ changes: { from: 0, insert: "x" }, userEvent: "input.type" }).state.doc.toString(), `x${doc}`);
console.log("Read-only documents passed.");
