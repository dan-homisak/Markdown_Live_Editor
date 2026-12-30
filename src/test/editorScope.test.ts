import assert from "node:assert/strict";
import test from "node:test";
import { EditorView } from "@codemirror/view";
import { setCellHighlight } from "../editor/cellHighlight";
import { clearPendingClipboardCut, getPendingClipboardCut, setPendingClipboardCut } from "../editor/clipboardCutState";
import { getDocumentSelectionProjection, setDocumentSelectionProjection } from "../editor/documentSelectionState";
import { bindTableToEditor, editorOwnsTarget, EditorScope, focusedElementIn, markEditorActive, registerEditorScope,
  tableEditorScope } from "../editor/editorScope";

/** Two editors in their shells on one page, with only the DOM these functions read. */
function page() {
  const highlights = new Map<string, { ranges: unknown[]; priority: number }>();
  class Highlight { ranges: unknown[] = []; priority = 0; add(range: unknown) { this.ranges.push(range); } }
  const ownerDocument = { activeElement: null as unknown, defaultView: { CSS: { highlights }, Highlight } };
  const editor = (name: string) => {
    const inner = { nodeType: 1, name: `${name} text` };
    const floating = { nodeType: 1, name: `${name} find box` };
    const shell = { contains: (node: unknown) => node === inner || node === floating || node === dom };
    const dom = { nodeType: 1, ownerDocument, closest: (selector: string) => selector === ".mlrt-editor-shell" ? shell : dom,
      contains: (node: unknown) => node === inner || node === dom, querySelectorAll: () => [] };
    return { inner: inner as unknown as Element, floating: floating as unknown as Element,
      scope: dom as unknown as EditorScope, view: { dom } as unknown as EditorView };
  };
  return { ownerDocument, highlights, original: editor("original"), modified: editor("modified") };
}

test("each editor keeps its own mixed selection and its own pending cut", () => {
  const { original, modified } = page();
  setDocumentSelectionProjection(original.scope, { anchor: 1, head: 9, tableRegions: [] });
  assert.equal(getDocumentSelectionProjection(modified.scope), null);
  // Reading one side with another selection discards that side's geometry only.
  getDocumentSelectionProjection(modified.scope, { anchor: 4, head: 4 });
  assert.deepEqual(getDocumentSelectionProjection(original.scope), { anchor: 1, head: 9, tableRegions: [] });
  setPendingClipboardCut(modified.scope, { kind: "document", token: "t", sourceDocument: "d", from: 0, to: 1, markdown: "a" });
  clearPendingClipboardCut(original.scope);
  assert.equal(getPendingClipboardCut(modified.scope)?.token, "t");
});

test("a page with one editor sends it every event", () => {
  const { modified, original } = page();
  const release = registerEditorScope(modified.scope);
  for (const target of [modified.inner, original.inner, null]) assert.equal(editorOwnsTarget(modified.scope, target), true);
  release();
  assert.equal(editorOwnsTarget(modified.scope, null), true, "an unregistered editor is alone too");
});

test("with two editors an event belongs to the one it happened in", () => {
  const { modified, original } = page();
  registerEditorScope(modified.scope);
  const release = registerEditorScope(original.scope);
  assert.equal(editorOwnsTarget(modified.scope, original.inner), false);
  assert.equal(editorOwnsTarget(original.scope, original.inner), true);
  assert.equal(editorOwnsTarget(original.scope, original.floating), true, "its find box counts as the editor");
  assert.equal(editorOwnsTarget(modified.scope, original.floating), false);
  // A key pressed while no editor has focus goes to exactly one of them.
  const owners = () => [modified, original].filter(editor => editorOwnsTarget(editor.scope, null));
  assert.deepEqual(owners(), [modified], "the first editor until one was used");
  markEditorActive(original.scope);
  assert.deepEqual(owners(), [original], "then the one used last");
  release();
  assert.deepEqual(owners().includes(modified), true, "and what is left when that one closes");
});

test("focus in the other editor is not focus here", () => {
  const { ownerDocument, modified, original } = page();
  ownerDocument.activeElement = original.inner;
  assert.equal(focusedElementIn(modified.view), null);
  assert.equal(focusedElementIn(original.view), original.inner);
});

test("a detached table still knows its editor", () => {
  const { modified } = page();
  const wrapper = { closest: () => null } as unknown as HTMLElement;
  bindTableToEditor(wrapper, modified.view);
  assert.equal(tableEditorScope(wrapper), modified.scope);
});

test("both editors' cell highlights are painted, and one can be cleared alone", () => {
  const { highlights, modified, original } = page();
  const [left, right] = [{ side: "original" }, { side: "modified" }] as unknown as Range[];
  setCellHighlight(original.view, "match", [left], -2);
  setCellHighlight(modified.view, "match", [right], -2);
  assert.deepEqual(new Set(highlights.get("match")?.ranges), new Set([left, right]));
  assert.equal(highlights.get("match")?.priority, -2);
  setCellHighlight(modified.view, "match", []);
  assert.deepEqual(highlights.get("match")?.ranges, [left]);
  setCellHighlight(original.view, "match", []);
  assert.equal(highlights.has("match"), false);
});

test("only cells that hold a highlight carry its name, each name apart", () => {
  const { modified } = page();
  const cell = () => { let held: string | null = null; const self = { nodeType: 1, closest: () => self, getAttribute: () => held, setAttribute: (_: string, value: string) => { held = value; }, removeAttribute: () => { held = null; }, read: () => held }; return self; };
  const [one, two] = [cell(), cell()], ranges = (...cells: object[]) => cells.map(startContainer => ({ startContainer })) as unknown as Range[];
  setCellHighlight(modified.view, "match", ranges(one, one, two));
  setCellHighlight(modified.view, "word", ranges(one));
  assert.deepEqual([one.read(), two.read()], ["match word", "match"]);
  setCellHighlight(modified.view, "match", ranges(two));
  assert.deepEqual([one.read(), two.read()], ["word", "match"]);
  setCellHighlight(modified.view, "word", []);
  assert.deepEqual([one.read(), two.read()], [null, "match"], "nothing is left on a cell without a highlight");
});
