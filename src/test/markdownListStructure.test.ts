import assert from "node:assert/strict";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { markdownParserExtensions } from "../editor/markdown/markdownSyntax";
import { markdownRenderTreeField } from "../editor/markdown/markdownRenderTree";
import { stepBesideListControl } from "../editor/markdown/markdownListEditing";
import { markdownListField, markdownListFoldEffect, markdownListRangeHidden } from "../editor/markdown/markdownListStructure";

const source = ['- Parent', '  - Child', '    - Grandchild', '  - Sibling', '- Next', '  - Last', '',
  '```md', '- Literal', '  - Not a child', '```'].join('\n');
const create = (doc = source) => EditorState.create({ doc, extensions: [markdown({ extensions: markdownParserExtensions }), markdownRenderTreeField, markdownListField] });
const fold = (state: EditorState, from: number, collapsed = true) => state.update({ effects: markdownListFoldEffect.of({ from, collapsed }) }).state;
let state = create();
assert.equal(state.field(markdownListField).items.length, 6, 'code-like bullets are not list owners');
state = fold(state, source.indexOf('- Child'));
assert(markdownListRangeHidden(state, { from: source.indexOf('- Grandchild'), to: source.indexOf('- Grandchild') + 1 }));
assert(!markdownListRangeHidden(state, { from: source.indexOf('- Sibling'), to: source.indexOf('- Sibling') + 1 }));
state = fold(state, 0);
assert.equal(state.field(markdownListField).hidden.length, 1, 'only outermost replacement is emitted');
state = fold(state, 0, false);
assert.equal(state.field(markdownListField).hidden[0].from, source.indexOf('\n', source.indexOf('- Child')), 'child state survives parent expansion');
const hidden = state.field(markdownListField).hidden[0];
state = state.update({ selection: { anchor: hidden.to } }).state;
assert.equal(state.field(markdownListField).hidden.length, 1, 'atomic arrow boundary does not expand a fold');
state = state.update({ selection: { anchor: hidden.from + 2 } }).state;
assert.equal(state.field(markdownListField).hidden.length, 0, 'explicit navigation inside content reveals it');
state = fold(create(), 0);
state = state.update({ changes: { from: 0, insert: 'Before\n\n' } }).state;
assert(state.field(markdownListField).collapsed.has(8), 'fold tracks preceding edits');
state = fold(create(), 0);
state = state.update({ changes: { from: 0, to: source.indexOf('- Next') } }).state;
assert.equal(state.field(markdownListField).collapsed.size, 0, 'deleting a folded parent never transfers its state to the next item');
const blocks = '- Parent\n\n  Paragraph\n\n  > Quote\n\n  ```js\n  const x = 1;\n  ```\n\n  | A | B |\n  | --- | --- |\n  | cell | cell |\n\n- Next';
state = fold(create(blocks), 0);
for (const label of ['Paragraph', '> Quote', 'const x', '| cell']) {
  const from = blocks.indexOf(label);
  assert(markdownListRangeHidden(state, { from, to: from + label.length }), label);
}
for (const doc of ['1. Parent\n   - Mixed\n     - Deep', '- [ ] Parent\n  - [x] Child', '- Parent\n\t- Child', '- Empty\n  -']) {
  state = fold(create(doc), doc.indexOf(doc.trimStart()));
  assert.equal(state.field(markdownListField).hidden[0].to, doc.length, 'ordered, task, tab and empty descendants fold through EOF');
}
for (const marker of ['-', '+', '*', '2.', '12)', '- [ ]', '- [x]']) {
  for (const after of ['ordinary text', '**bold**', '*italic*', '`code`', '[link](./target.md)', '# Heading', '> Quote', '- next']) {
    const doc = `Before\n${marker} item\n${after}`;
    state = fold(create(doc), doc.indexOf(marker));
    assert.equal(state.field(markdownListField).items[0].to, doc.indexOf('\n', doc.indexOf(marker)),
      `${after} begins its own row after ${marker} without a blank separator`);
    assert.equal(state.field(markdownListField).hidden.length, 0, 'a following independent row cannot be folded into the list');
  }
}
for (const doc of ['- Parent\n  - Child\nAfter', '- Parent\n\t- Child\nAfter', '10. Parent\n    - Child\nAfter', '> - Parent\n>   - Child\n> After']) {
  state = fold(create(doc), doc.startsWith('>') ? 2 : 0);
  assert.equal(state.field(markdownListField).hidden[0].to, doc.lastIndexOf('\n'), 'folding stops before an unindented row, including quoted and tab-indented lists');
}
state = create('- Parent\n  - Child\n  Parent continuation\nAfter');
assert.deepEqual(state.field(markdownListField).items.map(item => item.to), [state.doc.line(3).to, state.doc.line(2).to],
  'dedenting a child restores parent ownership without requiring a blank row');
// Keys beside the elements a list draws that cannot be edited, which the browser does not pass.
type Step = ReturnType<typeof stepBesideListControl>;
const steps = (state: EditorState, at: number, forward = false, deletes = false): Step[] => {
  const placed = state.update({ selection: { anchor: at } }).state;
  return (['character', 'word', 'line'] as const).map(by => stepBesideListControl(placed, by, forward, deletes));
};
const all = (step: Step): Step[] => [step, step, step];
const rows = 'Above\n- Parent\n  - Child\n    - Deep\n- Leaf\n\n> > - Quoted\n> >   - Child', at = (label: string): number => rows.indexOf(label);
state = create(rows);
for (const deletes of [false, true]) {
  assert.deepEqual(steps(state, at('- Parent'), false, deletes), all({ to: 5 }), 'from the start of a row to the end of the row above');
  assert.deepEqual(steps(state, at('- Child'), false, deletes), [{ to: at('- Child') - 1 }, { to: at('  - Child') }, { to: at('  - Child') }], 'through the indentation');
  assert.deepEqual(steps(state, at('- Quoted'), false, deletes), [1, 2, 4].map(back => ({ to: at('- Quoted') - back })), 'through quote marks');
  for (const elsewhere of [at('- Leaf'), at('- Parent') + 1, at('Child')]) assert.deepEqual(steps(state, elsewhere, false, deletes), all(null), 'the browser moves everywhere else');
  assert.deepEqual(steps(state, at('- Parent'), true, deletes), all(null), 'nothing stands after the caret in front of a marker');
}
assert.deepEqual(steps(create('- Parent\n  - Child'), 0), all({ to: 0 }), 'nothing comes before the start of the document');
const collapsedDoc = '- One\n  - hidden\n- Two\n  - child', afterDots = collapsedDoc.indexOf('\n- Two');
state = fold(create(collapsedDoc), 0);
assert.deepEqual(steps(state, 5, true), all({ to: afterDots }), 'over the dots of a collapsed item');
assert.deepEqual(steps(state, afterDots), all({ to: 5 }), 'and back');
assert.deepEqual([...steps(state, 5, true, true), ...steps(state, afterDots, false, true)], [...all({ open: 0 }), ...all({ open: 0 })], 'a deletion at the dots opens the item');
assert.deepEqual(steps(state, afterDots + 1), all({ to: afterDots }), 'from the item below to the dots');
const tableInside = '- One\n\n  | A | B |\n  | --- | --- |\n  | 1 | 2 |\n- Two', tableEnd = tableInside.indexOf('\n- Two');
state = fold(create(tableInside), 0);
assert.equal(state.field(markdownListField).hidden[0].to, tableEnd);
assert.deepEqual([steps(state, 5, true)[0], steps(state, tableEnd + 1)[0], steps(state, tableEnd + 1, false, true)[0]], [{ to: tableEnd + 1 }, { to: 5 }, { open: 0 }],
  'the end of a table that is not shown is no place for the caret');
// No key takes rows that are not shown, whatever computed its deletion.
const hints = (state: EditorState): number => state.field(markdownListField).hidden.length;
for (const userEvent of ['delete.forward', 'delete.backward', 'input.type']) {
  const kept = fold(create(collapsedDoc), 0).update({ changes: { from: 5, to: afterDots }, userEvent }).state;
  assert.deepEqual([kept.doc.toString(), hints(kept)], [collapsedDoc, 0], `${userEvent} opens the item and deletes nothing`);
}
const selected = fold(create(collapsedDoc), 0).update({ selection: { anchor: 5, head: afterDots } }).state;
assert.equal(selected.update({ changes: { from: 5, to: afterDots }, userEvent: 'delete.selection' }).state.doc.toString(), '- One\n- Two\n  - child', 'a selection over them does');
// What is written after the dots stays in view, and so does what Backspace joins to a hidden row.
const typed = fold(create(collapsedDoc), 0).update({ selection: { anchor: afterDots } }).state.update({ changes: { from: afterDots, insert: 'x' }, selection: { anchor: afterDots + 1 }, userEvent: 'input.type' }).state;
assert.equal(hints(typed), 0, 'typing after the dots opens the item');
const joined = fold(create(collapsedDoc), 0).update({ changes: { from: afterDots, to: afterDots + 1 }, selection: { anchor: afterDots }, userEvent: 'delete.backward' }).state;
assert.equal(hints(joined), 0, 'joining a row to a hidden one opens the item');
const carried = fold(create(collapsedDoc), 0).update({ selection: { anchor: afterDots + 1 } }).state.update({ changes: { from: afterDots, to: afterDots + 1 }, userEvent: 'delete.backward' }).state;
assert.deepEqual([carried.selection.main.head, hints(carried)], [afterDots, 0], 'also when the edit does not say where the caret goes');
assert.equal(hints(fold(create(collapsedDoc), 0).update({ selection: { anchor: 5 } }).state.update({ changes: { from: 5, insert: 'x' }, selection: { anchor: 6 }, userEvent: 'input.type' }).state), 1,
  'typing at the end of the row itself keeps it collapsed');
console.log('Markdown list structure tests passed.');
