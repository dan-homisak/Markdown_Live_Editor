import { EditorSelection, EditorState, Extension, Facet, SelectionRange, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { TextRange } from "../shared/diffModel";

/** Lines a comparison leaves out, rows of tables included, each from the start of its first to the end of its last one. In order. */
export const hiddenLines = Facet.define<readonly TextRange[], readonly TextRange[]>({ combine: values => values.flat() });

/** The first place that shows on the way on from here, which is this one unless it is hidden. Null when nothing more shows. */
export function pastHidden(state: EditorState, position: number, forward: boolean): number | null {
  return past(state.facet(hiddenLines), state.doc.length, position, forward);
}

function past(ranges: readonly TextRange[], length: number, position: number, forward: boolean): number | null {
  for (let index = forward ? 0 : ranges.length - 1; index >= 0 && index < ranges.length; index += forward ? 1 : -1) {
    const { from, to } = ranges[index];
    if (position < from || position > to) continue;
    position = forward ? to + 1 : from - 1;
    if (position < 0 || position > length) return null;
  }
  return position;
}

/** Whether the end of a selection, or a caret, is in these lines. A selection that only reaches up to them is not. */
function isWithin({ from, to }: TextRange, position: number, { empty }: SelectionRange, start: boolean): boolean {
  return position >= from && position <= to && (empty || (start ? position < to : position > from));
}

/** The carets and the ends of selections that are in hidden lines. */
export function endsInHidden({ ranges }: EditorSelection, hidden: readonly TextRange[]): number[] {
  const ends = (range: SelectionRange): [number, boolean][] => range.empty ? [[range.head, true]] : [[range.from, true], [range.to, false]];
  return hidden.length === 0 ? [] : ranges.flatMap(range => ends(range).filter(([position, start]) => hidden.some(lines => isWithin(lines, position, range, start))).map(([position]) => position));
}

/** The selection for when these lines are hidden: each of its ends goes to the next place that shows. Null when none of them has to. */
export function selectionOutside(selection: EditorSelection, hidden: readonly TextRange[], length: number): EditorSelection | null {
  if (endsInHidden(selection, hidden).length === 0) return null;
  const move = (range: SelectionRange, position: number, start: boolean): number => !hidden.some(lines => isWithin(lines, position, range, start)) ? position
    : past(hidden, length, position, start) ?? past(hidden, length, position, !start) ?? position;
  return EditorSelection.create(selection.ranges.map(range => {
    const from = move(range, range.from, true), to = range.empty ? from : move(range, range.to, false);
    return from >= to ? EditorSelection.cursor(from) : range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
  }), selection.mainIndex);
}

/** Keys pass over hidden lines, as in the stock diff. Other ways into them, such as a jump or a search, have them show. */
export function keysPassHiddenLines(): Extension {
  return EditorState.transactionFilter.of(transaction => {
    const { startState: state, selection } = transaction;
    if (!selection || transaction.docChanged || state.facet(hiddenLines).length === 0) return transaction;
    if (!transaction.isUserEvent("select") || transaction.isUserEvent("select.pointer") || transaction.isUserEvent("select.search")) return transaction;
    const start = state.selection.ranges, ranges = selection.ranges.map((range, index): SelectionRange => {
      // Everything is everything.
      if (range.from === 0 && range.to === state.doc.length) return range;
      const forward = range.head >= (start[index] ?? state.selection.main).head;
      const head = pastHidden(state, range.head, forward) ?? pastHidden(state, range.head, !forward) ?? range.head;
      return head === range.head ? range : range.empty ? EditorSelection.cursor(head, forward ? 1 : -1) : EditorSelection.range(range.anchor, head);
    });
    if (ranges.every((range, index) => range.eq(selection.ranges[index]))) return transaction;
    return [transaction, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }];
  });
}

/** Joins the line of the caret with the one before or after it. Null when the caret is not at that end of its line. */
export function joinLines(state: EditorState, forward: boolean): TransactionSpec | null {
  const { main, ranges } = state.selection, line = state.doc.lineAt(main.head), from = forward ? line.to : line.from - 1;
  if (ranges.length > 1 || !main.empty || main.head !== (forward ? line.to : line.from) || from < 0 || from >= state.doc.length) return null;
  return { changes: { from, to: from + 1 }, selection: { anchor: from }, scrollIntoView: true, userEvent: forward ? "delete.forward" : "delete.backward" };
}

/**
 * In a comparison there can be a gap, a bar or removed lines between two lines. The browser, which
 * deletes in ordinary text, would join whatever it finds beyond them. So lines are joined here by
 * the text. And should an edit still reach over hidden lines that are not selected, it is refused.
 */
export function joinLinesByText(): Extension {
  return [
    EditorView.domEventHandlers({
      beforeinput(event, view) {
        if (!event.inputType.startsWith("delete") || view.composing || view.state.readOnly) return false;
        const join = joinLines(view.state, event.inputType.endsWith("Forward"));
        // Only the editor's own text; the cells of a table are fields of their own.
        if (!join || !(event.target instanceof Node) || event.target !== view.contentDOM) return false;
        event.preventDefault();
        view.dispatch(join);
        return true;
      },
    }),
    EditorState.transactionFilter.of(transaction => {
      if (!transaction.docChanged || !(transaction.isUserEvent("input.type") || transaction.isUserEvent("delete"))) return transaction;
      const { startState: { selection }, startState } = transaction, hidden = startState.facet(hiddenLines);
      if (hidden.length === 0) return transaction;
      let lost = false;
      transaction.changes.iterChangedRanges((from, to) => {
        if (selection.ranges.some(range => range.from <= from && range.to >= to)) return;
        if (hidden.some(lines => Math.max(from, lines.from) < Math.min(to, lines.to))) lost = true;
      });
      return lost ? [] : transaction;
    }),
  ];
}
