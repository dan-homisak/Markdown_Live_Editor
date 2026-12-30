import { EditorView } from "@codemirror/view";
import { Tree } from "@lezer/common";
import { applyInlinePlan, InlinePlan } from "../../shared/inlineSuggestions";
import { CaretBox } from "../../shared/suggestionLayout";
import { focusedElementIn } from "../editorScope";
import { markdownRenderTree } from "../markdown/markdownRenderTree";
import { markdownRenderingParser } from "../markdown/markdownSyntax";
import { cellRangeForOffsets, findCell, getCellSelectionOffsets, readCellDisplayValue } from "../table/cellSelection";
import { editTableCell } from "../table/cellEditors";
import { getTableWidgetId, TABLE_WIDGET_SELECTOR } from "../table/tableWidgetState";

/** The line being typed on, and the caret's offset in it. */
export interface TypedLine { readonly text: string; readonly caret: number }

/**
 * Where text is typed: the document's text, or a table cell. A cell is an
 * editable element of its own, which the editor's selection knows nothing
 * about, so everything the suggestions need of a place goes through here.
 */
export interface SuggestPlace {
  /** Inside a table a pipe is written `\|`. */
  readonly cell: boolean;
  /** The element that has the focus, or null once this place no longer has it. */
  element(): HTMLElement | null;
  /** Null with a selection, with several cursors, and where nothing can be written. */
  line(): TypedLine | null;
  /** Whether `offset` of the line is in code or markup, where nothing is suggested. */
  inCode(offset: number): boolean;
  /** Writes a plan for the line as one Undo step. */
  write(plan: InlinePlan, userEvent?: string): void;
  /** Where the character at `offset` starts on screen, or null when it cannot be seen. */
  coords(offset: number): CaretBox | null;
}

/** Text in these nodes is code or markup, where `[[` is not a link. */
const CODE_NODES = new Set(["InlineCode", "CodeText", "CodeMark", "CodeInfo", "FencedCode", "CodeBlock",
  "Comment", "CommentBlock", "HTMLBlock", "HTMLTag"]);

function codeAt(tree: Tree, position: number): boolean {
  for (let node = tree.resolveInner(position, -1), next = node.parent; ; node = next, next = node.parent) {
    if (CODE_NODES.has(node.name)) return true;
    if (!next) return false;
  }
}

/** Whether `box` is inside what `element` shows. */
function shownIn(box: CaretBox, element: Element): boolean {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return box.bottom > top && box.top < bottom && box.left >= left - 1 && box.left <= right + 1;
}

export class TextPlace implements SuggestPlace {
  readonly cell = false;
  constructor(private readonly view: EditorView) {}

  element(): HTMLElement | null {
    return focusedElementIn(this.view) === this.view.contentDOM ? this.view.contentDOM : null;
  }

  line(): TypedLine | null {
    const { state } = this.view, { ranges, main } = state.selection;
    if (state.readOnly || ranges.length !== 1 || !main.empty) return null;
    const line = state.doc.lineAt(main.head);
    return { text: line.text, caret: main.head - line.from };
  }

  private get from(): number { return this.view.state.doc.lineAt(this.view.state.selection.main.head).from; }

  inCode(offset: number): boolean { return codeAt(markdownRenderTree(this.view.state), this.from + offset); }

  write(plan: InlinePlan, userEvent = "input"): void {
    const { from } = this;
    this.view.dispatch({
      changes: plan.edits.map(edit => ({ from: from + edit.from, to: from + edit.to, insert: edit.insert })),
      selection: { anchor: from + plan.caret }, userEvent, scrollIntoView: true,
    });
  }

  coords(offset: number): CaretBox | null {
    const box = this.view.coordsAtPos(this.from + offset);
    return box && shownIn(box, this.view.scrollDOM) ? { left: box.left, top: box.top, bottom: box.bottom } : null;
  }
}

export class CellPlace implements SuggestPlace {
  readonly cell = true;
  private readonly address: string;
  constructor(private readonly view: EditorView, cell: HTMLElement) { this.address = cellAddress(cell); }

  /** The table may have been drawn anew: its cell is found by where it is. */
  element(): HTMLElement | null {
    const cell = findCell(focusedElementIn(this.view));
    return cell && cellAddress(cell) === this.address ? cell : null;
  }

  /** A cell can have several lines, and a link or a date is on one of them. */
  private current(): { cell: HTMLElement; value: string; from: number; line: TypedLine } | null {
    const cell = this.element(), selection = cell && getCellSelectionOffsets(cell);
    if (!cell || !selection || selection.anchor !== selection.head || this.view.state.readOnly) return null;
    const value = readCellDisplayValue(cell), from = value.lastIndexOf("\n", selection.head - 1) + 1, end = value.indexOf("\n", selection.head);
    return { cell, value, from, line: { text: value.slice(from, end < 0 ? value.length : end), caret: selection.head - from } };
  }

  line(): TypedLine | null { return this.current()?.line ?? null; }

  inCode(offset: number): boolean {
    const current = this.current();
    // Only a cell with a backtick, a tag or a comment can hold code.
    return !!current && /[`<]/u.test(current.value) && codeAt(markdownRenderingParser.parse(current.value), current.from + offset);
  }

  write(plan: InlinePlan): void {
    const current = this.current();
    if (!current) return;
    const { cell, value, from, line } = current;
    editTableCell(cell, {
      value: value.slice(0, from) + applyInlinePlan(line.text, plan) + value.slice(from + line.text.length),
      caretOffset: from + plan.caret,
    });
  }

  coords(offset: number): CaretBox | null {
    const current = this.current();
    if (!current) return null;
    const { cell, from, line } = current, at = from + offset;
    // The character after the place, or the one before it at the line's end.
    const after = offset < line.text.length, range = after ? cellRangeForOffsets(cell, at, at + 1)
      : offset > 0 ? cellRangeForOffsets(cell, at - 1, at) : null;
    const rects = range?.getClientRects(), rect = rects?.length ? rects[after ? 0 : rects.length - 1] : cell.getBoundingClientRect();
    const box = { left: rects?.length && !after ? rect.right : rect.left, top: rect.top, bottom: rect.bottom };
    const scroller = cell.closest(".mlrt-table-scroll");
    return shownIn(box, this.view.scrollDOM) && (!scroller || shownIn(box, scroller)) ? box : null;
  }
}

function cellAddress(cell: HTMLElement): string {
  const table = cell.closest<HTMLElement>(TABLE_WIDGET_SELECTOR);
  return [table && getTableWidgetId(table), cell.dataset.rowKind, cell.dataset.rowIndex, cell.dataset.column].join(":");
}

/** Where the caret is, or null when it is in neither the text nor a cell of this editor. */
export function focusedPlace(view: EditorView): SuggestPlace | null {
  const focused = focusedElementIn(view), cell = findCell(focused);
  if (cell) return new CellPlace(view, cell);
  return focused === view.contentDOM ? new TextPlace(view) : null;
}
