import assert from "node:assert/strict";
import test from "node:test";
import { ChangeSpec, EditorSelection, EditorState, Range, Text } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import { blockAt, changeWithin, createComparisonField, setComparisonDiff, setComparisonFillers, setComparisonRegions, setComparisonRooms } from "../editor/diff/comparisonField";
import { endsInHidden, joinLines, selectionOutside } from "../editor/hiddenLines";
import { revealedSource } from "../editor/markdown/sourceReveal";
import { DocumentDiff, documentDiff, TextReplacement } from "../shared/diffModel";

function open(doc: string, side: "original" | "modified", original: string, modified: string, edits: TextReplacement[]) {
  const { field, extension } = createComparisonField(side);
  const state = EditorState.create({ doc, extensions: extension })
    .update({ effects: setComparisonDiff.of({ diff: documentDiff(original, modified, edits), indicators: true }) }).state;
  return { field, state };
}
type Opened = ReturnType<typeof open>;
/** What is painted, as `class: text`. */
function painted({ field, state }: Opened): string[] {
  const result: string[] = [];
  const { decorations, text } = state.field(field);
  const changed: Range<Decoration>[] = [];
  text.between(0, state.doc.length, (from, to, value) => { changed.push(value.range(from, to)); });
  decorations.update({ add: changed, sort: true }).between(0, state.doc.length, (from, to, value) => {
    const spec = value.spec as { class?: string; block?: boolean; widget?: { className?: string; height?: number } };
    result.push(spec.class ? `${spec.class}: ${from === to ? state.doc.lineAt(from).text : state.sliceDoc(from, to)}`
      : spec.block ? `filler ${spec.widget?.height} before line ${state.doc.lineAt(from).number}` : `${spec.widget?.className} at ${from}`);
  });
  return result;
}
const numbers = ({ field, state }: Opened): number[] => {
  const lines: number[] = [];
  state.field(field).gutter.between(0, state.doc.length, from => { lines.push(state.doc.lineAt(from).number); });
  return lines;
};

const original = "one\ntwo words\ngone\nend\n", modified = "one\ntwo birds!\nend\n";
const edits = [{ from: 8, to: 9, insert: "b" }, { from: 9, to: 9, insert: "i" }, { from: 9, to: 10, insert: "" },
  { from: 13, to: 13, insert: "!" }, { from: 14, to: 19, insert: "" }];

test("each side colors its own lines and characters", () => {
  const right = open(modified, "modified", original, modified, edits);
  assert.deepEqual(numbers(right), [2]);
  assert.ok(painted(right).includes("mlrt-diff-line: two birds!"));
  assert.ok(painted(right).includes("mlrt-diff-text: !"));
  const left = open(original, "original", original, modified, edits);
  assert.deepEqual(numbers(left), [2, 3]);
  assert.ok(painted(left).includes("mlrt-diff-missing at 13"), "where the other side has more");
});

test("lines the other side lacks are colored as a whole, and the side without them shows nothing", () => {
  const added: TextReplacement[] = [{ from: 2, to: 2, insert: "new **x**\n" }];
  const right = open("a\nnew **x**\nb\n", "modified", "a\nb\n", "a\nnew **x**\nb\n", added);
  assert.deepEqual(painted(right), ["mlrt-diff-line mlrt-diff-whole: new **x**"]);
  assert.deepEqual(right.state.facet(revealedSource), [], "its syntax stays hidden");
  assert.deepEqual(painted(open("a\nb\n", "original", "a\nb\n", "a\nnew **x**\nb\n", added)), []);
});

test("old lines above the new ones are colored behind their text only", () => {
  // Characters were added, and a line break went away.
  const before = "one two\nthree\nend", after = "one new two three\nend";
  const joined: TextReplacement[] = [{ from: 4, to: 4, insert: "new " }, { from: 7, to: 8, insert: " " }];
  const beside = open(before, "original", before, after, joined);
  assert.ok(painted(beside).includes("mlrt-diff-missing at 4") && painted(beside).includes("mlrt-diff-line-break at 7"), painted(beside).join());
  const { field, extension } = createComparisonField("original");
  const state = EditorState.create({ doc: before, extensions: extension }).update({ effects: setComparisonDiff.of({ diff: documentDiff(before, after, joined), indicators: true,
    inline: { shown: [{ from: 0, to: 13 }], taken: [], woven: [] } }) }).state;
  assert.deepEqual(painted({ field, state }).filter(entry => /text|missing|break/.test(entry)), []);
});

test("syntax in a changed line is offered for revealing", () => {
  const right = open("a **b**", "modified", "a b", "a **b**", [{ from: 2, to: 2, insert: "**" }, { from: 3, to: 3, insert: "**" }]);
  assert.deepEqual(right.state.facet(revealedSource), [{ from: 2, to: 4 }, { from: 5, to: 7 }]);
});

test("colors follow typing until the next diff", () => {
  const right = open(modified, "modified", original, modified, edits);
  const typed = { ...right, state: right.state.update({ changes: { from: 0, insert: "zero\n" } }).state };
  assert.deepEqual(numbers(typed), [3]);
  assert.ok(painted(typed).includes("mlrt-diff-text: !"));
  const removed = { ...right, state: right.state.update({ changes: { from: 0, to: modified.length } }).state };
  assert.equal(removed.state.doc.length, 0, "removing everything does not break the marks");
});

test("a table's source is left to the table", () => {
  const before = "| a |\n| --- |\n| x |\n\nend", after = "| a |\n| --- |\n| y |\n\nend";
  const right = open(after, "modified", before, after, [{ from: 16, to: 17, insert: "y" }]);
  assert.deepEqual(painted(right), []);
  assert.equal(right.state.field(right.field).blocks.length, 1, "the change itself is still known");
});

test("fillers stand before their line and move with it", () => {
  const right = open(modified, "modified", original, modified, edits);
  const filled = right.state.update({ effects: setComparisonFillers.of([{ at: 15, below: false, height: 19 }]) }).state;
  assert.ok(painted({ ...right, state: filled }).includes("filler 19 before line 3"));
  const typed = filled.update({ changes: { from: 0, insert: "zero\n" } }).state;
  assert.ok(painted({ ...right, state: typed }).includes("filler 19 before line 4"));
});

test("one large block is colored in one pass over its changes", () => {
  const count = 4000, text = Array.from({ length: count }, (_, line) => `line ${line} x`).join("\n");
  const doc = Text.of(text.split("\n"));
  let reads = 0;
  const inner = Array.from({ length: count }, (_, line) => {
    const at = doc.line(line + 1).to - 1;
    const range = { get from() { reads++; return at; }, get to() { reads++; return at + 1; } };
    return { original: range, modified: range };
  });
  const { field, extension } = createComparisonField("modified");
  const all = { start: 1, end: count + 1 };
  const state = EditorState.create({ doc, extensions: extension }).update({
    effects: setComparisonDiff.of({ diff: { exact: true, blocks: [{ original: all, modified: all, inner }] }, indicators: true }) }).state;
  let marks = 0;
  state.field(field).text.between(0, doc.length, (from, to) => { if (from < to) marks++; });
  assert.equal(marks, count);
  assert.ok(reads < count * 20, `${reads} reads for ${count} changes`);
});

test("a table finds its changed rows, and in them the cells that differ", () => {
  const before = "| a | b |\n| --- | --- |\n| one | two |\n| x | y |\n", after = "| a | b |\n| --- | --- |\n| one | tour |\n| x |  |\n";
  const at = (text: string): number => after.indexOf(text);
  const right = open(after, "modified", before, after, [
    { from: before.indexOf("wo |"), to: before.indexOf(" |\n| x"), insert: "our" }, { from: before.indexOf("y"), to: before.indexOf("y") + 1, insert: "" }]);
  const { blocks } = right.state.field(right.field);
  assert.equal(blockAt(blocks, 0, 0), undefined, "the header");
  const block = blockAt(blocks, at("one"), at("one"))!;
  assert.equal(blockAt(blocks, at("| x"), at("| x")), block);
  assert.deepEqual([["one", 3], ["tour", 4], ["x |", 1]].map(([text, length]) => changeWithin(block, at(String(text)), at(String(text)) + Number(length))),
    [false, true, false]);
  assert.equal(changeWithin(block, after.length - 3, after.length - 3), true, "a cell the change emptied");
});

test("changes in tables and the room in them follow typing until the next diff", () => {
  const old = "| a | b |\n| --- | --- |\n| one | 1 |\n| two | 2 |\n", now = "| a | new | b |\n| --- | --- | --- |\n| one | x | 10 |\n| add | x | 5 |\n| two | x | 2 |\n";
  const tables = [{ original: { start: 1, end: 5 }, modified: { start: 1, end: 6 }, columns: [[0, 0], [null, 1], [1, 2]] as [number | null, number | null][],
    rows: [[0, 0], [null, 1], [1, 2]] as [number | null, number | null][],
    cells: [{ original: null, modified: { from: 6, to: 9 }, inner: [{ original: { from: 5, to: 5 }, modified: { from: 6, to: 9 } }] },
      { original: { from: 32, to: 33 }, modified: { from: 48, to: 50 }, inner: [{ original: { from: 33, to: 33 }, modified: { from: 49, to: 50 } }] }] }];
  const { field, extension } = createComparisonField("modified");
  let state = EditorState.create({ doc: now, extensions: extension })
    .update({ effects: setComparisonDiff.of({ diff: { blocks: [], exact: true, tables }, indicators: true }) }).state;
  const seen = () => state.field(field).tables.map(table => ({ text: state.sliceDoc(table.from, table.to).length, columns: table.columns,
    rows: table.rows.map(at => state.doc.lineAt(at).text), cells: table.cells.map(cell => `${state.sliceDoc(cell.from, cell.to)}: ${cell.inner.map(({ from, to }) => state.sliceDoc(from, to)).join()}`) }));
  assert.deepEqual(seen(), [{ text: now.length - 1, columns: [1], rows: ["| add | x | 5 |"], cells: ["new: new", "10: 0"] }]);
  state = state.update({ effects: setComparisonRooms.of([{ at: state.doc.line(4).from, least: 40, above: 0, below: 0 }]) }).state;
  state = state.update({ changes: [{ from: 0, insert: "Above\n" }, { from: 50, insert: "!" }] }).state;
  assert.deepEqual(seen()[0].cells, ["new: new", "10!: 0"], "what is typed at the end of a cell belongs to it, and is no known change");
  assert.deepEqual(seen()[0].rows, ["| add | x | 5 |"]);
  assert.equal(state.doc.lineAt(state.field(field).rooms[0].at).text, "| add | x | 5 |");
});

test("the room in a table goes when the next diff knows no partner for it", () => {
  const doc = "| a |\n| --- |\n| one |\n\n| b |\n| --- |\n| two |\n\n| c |\n| --- |\n| three |\n";
  const { field, extension } = createComparisonField("original");
  const rooms = [{ at: doc.indexOf("| one"), least: 0, above: 60, below: 0 }, { at: doc.indexOf("| two"), least: 40, above: 0, below: 0 }, { at: doc.indexOf("| three"), least: 40, above: 0, below: 20 }];
  const state = EditorState.create({ doc, extensions: extension }).update({ effects: setComparisonRooms.of(rooms) }).state;
  const kept = (diff: DocumentDiff): string[] => state.update({ effects: setComparisonDiff.of({ diff, indicators: true }) }).state.field(field).rooms.map(({ at }) => doc.slice(at, doc.indexOf("\n", at)));
  const gone = { original: { start: 1, end: 4 }, modified: { start: 1, end: 1 }, inner: [] };
  const paired = { original: { start: 9, end: 12 }, modified: { start: 6, end: 9 }, columns: [[0, 0]] as [number, number][], rows: [[0, 0]] as [number, number][], cells: [] };
  assert.deepEqual(kept({ exact: true, blocks: [gone], tables: [paired] }), ["| two |", "| three |"], "a table without a change keeps the height of its rows");
  assert.deepEqual(kept({ exact: true, blocks: [gone] }), ["| two |"], "a gap needs rows that only the other side has");
});

const tenLines = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n");
/** A side of ten lines that leaves out these, the last one included. */
function hiding(...spans: [number, number][]): Opened {
  const { field, extension } = createComparisonField("modified"), state = EditorState.create({ doc: tenLines, extensions: extension });
  const hidden = spans.map(([first, last], region) => ({ from: state.doc.line(first).from, to: state.doc.line(last).to, inTable: false,
    bar: { region, lines: last - first + 1, above: 0, below: 0, headings: [] } }));
  return { field, state: state.update({ effects: setComparisonRegions.of({ hidden, regions: hidden.map(({ from, to }) => ({ from, to })) }) }).state };
}
const hiddenText = ({ field, state }: Opened): string[] => state.field(field).hidden.map(({ from, to }) => state.sliceDoc(from, to));
const after = (opened: Opened, changes: ChangeSpec): Opened => ({ ...opened, state: opened.state.update({ changes }).state });

test("lines that are left out stay so while others are edited", () => {
  const opened = hiding([4, 6]), { doc } = opened.state;
  assert.deepEqual(hiddenText(opened), ["line 4\nline 5\nline 6"]);
  assert.deepEqual(hiddenText(after(opened, { from: 0, insert: "zero\n" })), ["line 4\nline 5\nline 6"]);
  assert.deepEqual(hiddenText(after(opened, { from: doc.line(3).to, insert: "\nmore" })), ["line 4\nline 5\nline 6"], "a new line right above");
  assert.deepEqual(hiddenText(after(opened, { from: doc.line(7).from, insert: "more\n" })), ["line 4\nline 5\nline 6"], "a new line right below");
});

test("text is never left out in the middle of a line", () => {
  const opened = hiding([4, 6]), { doc } = opened.state;
  assert.deepEqual(hiddenText(after(opened, { from: doc.line(3).to, to: doc.line(4).from })), ["line 5\nline 6"], "joined with the line above");
  assert.deepEqual(hiddenText(after(opened, { from: doc.line(6).to, to: doc.line(7).from })), ["line 4\nline 5"], "joined with the line below");
  assert.deepEqual(hiddenText(after(opened, { from: doc.line(3).from, to: doc.line(7).to })), [], "all of it gone");
  assert.deepEqual(hiddenText(after(opened, { from: 0, to: doc.length })), []);
  for (let from = 0; from <= doc.length; from += 3) for (let to = from; to <= doc.length; to += 5) for (const insert of ["", "x", "x\ny", "\n"]) {
    const next = after(hiding([1, 2], [4, 6], [9, 10]), { from, to, insert }), text = next.state.doc;
    for (const range of next.state.field(next.field).hidden) {
      assert.equal(text.lineAt(range.from).from, range.from, `${from}-${to} ${JSON.stringify(insert)}`);
      assert.equal(text.lineAt(range.to).to, range.to, `${from}-${to} ${JSON.stringify(insert)}`);
    }
  }
});

test("keys pass over lines that are left out, and other ways lead into them", () => {
  const opened = hiding([1, 2], [4, 6], [7, 7], [10, 10]), { doc } = opened.state;
  const place = (line: number, column = 0): number => doc.line(line).from + column;
  const go = (from: number, to: number, userEvent: string | undefined = "select", anchor = to): string => {
    const state = opened.state.update({ selection: { anchor: from } }).state.update({ selection: { anchor, head: to }, userEvent }).state, { main } = state.selection;
    const at = (position: number): string => { const line = doc.lineAt(position); return `${line.number}:${position - line.from}`; };
    return main.empty ? at(main.head) : `${at(main.anchor)}-${at(main.head)}`;
  };
  assert.equal(go(place(3, 6), place(4)), "8:0", "over two bars");
  assert.equal(go(place(8), place(7, 6)), "3:6", "and back");
  assert.equal(go(place(3, 2), place(5, 2), "select", place(3, 2)), "3:2-8:0", "with a selection");
  assert.equal(go(place(9), doc.length), "9:6", "to the last line on show");
  assert.equal(go(place(3), 0), "3:0", "to the first one");
  assert.equal(go(place(3), doc.length, "select", 0), "1:0-10:7", "everything");
  assert.equal(go(place(3), place(9)), "9:0", "to a line that shows");
  for (const userEvent of ["select.search", "select.pointer"]) assert.equal(go(place(3), place(5), userEvent), "5:0", userEvent);
  assert.equal(opened.state.update({ selection: { anchor: place(5) } }).state.selection.main.head, place(5), "a jump by a command");
});

test("lines join by the text, and an edit never takes lines that are left out along", () => {
  const opened = hiding([4, 6]), { doc } = opened.state;
  const at = (anchor: number, head = anchor): EditorState => opened.state.update({ selection: { anchor, head } }).state;
  const joined = (state: EditorState, forward: boolean): string | null => { const join = joinLines(state, forward); return join && state.update(join).state.doc.toString(); };
  assert.equal(joined(at(doc.line(7).from), false), tenLines.replace("6\n", "6"), "below the bar");
  assert.equal(joined(at(doc.line(3).to), true), tenLines.replace("3\n", "3"), "above it");
  for (const [state, forward] of [[at(doc.line(7).from + 1), false], [at(doc.line(3).from), true], [at(0), false], [at(doc.length), true], [at(doc.line(7).from, doc.line(8).to), false]] as const)
    assert.equal(joined(state, forward), null, "no end of a line, or no line beyond it");

  const change = (state: EditorState, from: number, to: number, userEvent: string): string => state.update({ changes: { from, to }, userEvent }).state.doc.toString();
  const across = [doc.line(3).to, doc.line(7).from] as const;
  for (const event of ["input.type", "delete.backward"]) assert.equal(change(at(doc.line(7).from), ...across, event), tenLines, `${event} over hidden lines`);
  assert.equal(change(at(...across), ...across, "delete.selection"), "line 1\nline 2\nline 3line 7\nline 8\nline 9\nline 10", "selected lines go");
  assert.equal(change(at(0), doc.line(5).from, doc.line(5).to, "input.replace"), tenLines.replace("line 5", ""), "find can replace in them");
});

test("every caret and both ends of a selection count as being in hidden lines, and leave them when they are hidden", () => {
  const { state, field } = hiding([3, 5], [6, 7], [10, 10]), { doc } = state, { hidden } = state.field(field), at = (line: number, column = 0): number => doc.line(line).from + column;
  const several = EditorSelection.create([EditorSelection.cursor(at(2)), EditorSelection.cursor(at(4)), EditorSelection.cursor(at(10, 3))], 0);
  assert.deepEqual(endsInHidden(several, hidden), [at(4), at(10, 3)]);
  assert.deepEqual(selectionOutside(several, hidden, doc.length)!.ranges.map(({ head }) => head), [at(2), at(8), doc.line(9).to], "to the next line on show");
  const one = (anchor: number, head: number): number[] | null => { const next = selectionOutside(EditorSelection.single(anchor, head), hidden, doc.length); return next && [next.main.anchor, next.main.head]; };
  assert.equal(one(at(2), at(3)), null, "a line selected with its end, right above hidden ones");
  assert.equal(one(doc.line(7).to, at(9)), null, "and right below");
  assert.equal(one(at(1), at(9)), null, "over all of them");
  assert.deepEqual(one(at(9), at(4)), [at(9), at(8)], "from below into them");
  assert.deepEqual(one(at(1), at(6, 2)), [at(1), doc.line(2).to], "from above");
  assert.deepEqual(one(at(4), at(6)), [at(8), at(8)], "all inside");
});
