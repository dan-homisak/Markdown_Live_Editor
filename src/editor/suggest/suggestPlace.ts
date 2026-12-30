import { EditorView } from "@codemirror/view";
import { Tree } from "@lezer/common";
import { applyInlinePlan, InlinePlan, LineSelection } from "../../shared/inlineSuggestions";
import { CaretBox } from "../../shared/suggestionLayout";
import { getParsedTables } from "../../shared/tableModel";
import { allowTableSourceChange } from "../../shared/tableSourceProtection";
import { focusedElementIn } from "../editorScope";
import { markdownRenderTree } from "../markdown/markdownRenderTree";
import { markdownCellParser } from "../markdown/markdownSyntax";
import { cellRangeForOffsets, findCell, getCellSelectionOffsets, readCellDisplayValue, setCellSelectionOffsets, TABLE_CELL_SELECTOR } from "../table/cellSelection";
import { editTableCell } from "../table/cellEditors";
import { getTableWidgetId, getTableWidgetTable, TABLE_WIDGET_SELECTOR } from "../table/tableWidgetState";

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
  /** The selection, empty or not, when it is on one line and can be written over. */
  selected(): LineSelection | null;
  /** The line of the document this is on, from 0; for a cell, where its table starts. */
  documentLine(): number;
  /** Names a place in the text: the same for as long as nothing before it changes. */
  key(offset: number): string;
  /** Remembers the selection of this place, and gives a way back to it: false when it is gone, or can no longer be told from another. */
  leave(): (() => boolean) | null;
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

  line(): TypedLine | null { return caretOf(this.selected()); }

  selected(): LineSelection | null {
    const { state } = this.view, { ranges, main } = state.selection;
    if (state.readOnly || ranges.length !== 1) return null;
    if (this.edge()) return { text: "", from: 0, to: 0 };
    const line = state.doc.lineAt(main.from);
    return main.to > line.to ? null : { text: line.text, from: main.from - line.from, to: main.to - line.from };
  }

  /**
   * The side of a table the caret is on when the text begins or ends with that
   * table. The line there is the table's; what is written goes to a new one.
   */
  private edge(): "before" | "after" | null {
    const { doc, selection: { main } } = this.view.state;
    if (!main.empty || main.head !== 0 && main.head !== doc.length) return null;
    const tables = getParsedTables(doc);
    return main.head === 0 && tables[0]?.from === 0 ? "before" : tables.length && main.head === doc.length && tables.at(-1)!.to === doc.length ? "after" : null;
  }

  private get from(): number {
    const { doc, selection } = this.view.state;
    return this.edge() ? selection.main.head : doc.lineAt(selection.main.from).from;
  }

  documentLine(): number { return this.view.state.doc.lineAt(this.view.state.selection.main.from).number - 1; }

  key(offset: number): string { return `text:${this.from + offset}`; }

  /** The editor keeps the text's selection while something else has the focus. */
  leave(): () => boolean { return () => { this.view.focus(); return true; }; }

  inCode(offset: number): boolean { return codeAt(markdownRenderTree(this.view.state), this.from + offset); }

  write(plan: InlinePlan, userEvent = "input"): void {
    const { from } = this, edge = this.edge();
    if (edge) {
      const text = applyInlinePlan("", plan);
      this.view.dispatch({
        changes: { from, insert: edge === "before" ? `${text}\n` : `\n${text}` },
        selection: { anchor: from + plan.caret + (edge === "after" ? 1 : 0) }, userEvent, scrollIntoView: true,
        annotations: allowTableSourceChange.of(true),
      });
      return;
    }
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

  leave(leaving = this.element()): (() => boolean) | null {
    const selection = leaving && getCellSelectionOffsets(leaving), table = leaving && tableSource(this.view, leaving);
    return selection && (() => {
      const cell = Array.from(this.view.dom.querySelectorAll<HTMLElement>(TABLE_CELL_SELECTOR)).find(each => cellAddress(each) === this.address);
      // A row that came or went would make this place another cell.
      if (!cell || table === null || tableSource(this.view, cell) !== table) return false;
      cell.focus({ preventScroll: true });
      setCellSelectionOffsets(cell, selection.anchor, selection.head);
      return true;
    });
  }

  /** A cell can have several lines, and a link or a date is on one of them. */
  private current(): { cell: HTMLElement; value: string; from: number; line: LineSelection } | null {
    const cell = this.element(), selection = cell && getCellSelectionOffsets(cell);
    if (!cell || !selection || this.view.state.readOnly) return null;
    const start = Math.min(selection.anchor, selection.head), end = Math.max(selection.anchor, selection.head);
    const value = readCellDisplayValue(cell), from = start ? value.lastIndexOf("\n", start - 1) + 1 : 0, next = value.indexOf("\n", start);
    const text = value.slice(from, next < 0 ? value.length : next);
    return end > from + text.length ? null : { cell, value, from, line: { text, from: start - from, to: end - from } };
  }

  line(): TypedLine | null { return caretOf(this.selected()); }

  selected(): LineSelection | null { return this.current()?.line ?? null; }

  documentLine(): number {
    const table = this.element()?.closest(TABLE_WIDGET_SELECTOR);
    return table ? this.view.state.doc.lineAt(this.view.posAtDOM(table)).number - 1 : 0;
  }

  key(offset: number): string { return `${this.address}:${(this.current()?.from ?? 0) + offset}`; }

  inCode(offset: number): boolean {
    const current = this.current();
    // Only a cell with a backtick, a tag or a comment can hold code.
    return !!current && /[`<]/u.test(current.value) && codeAt(markdownCellParser.parse(current.value), current.from + offset);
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

function caretOf(selection: LineSelection | null): TypedLine | null {
  return selection && selection.from === selection.to ? { text: selection.text, caret: selection.from } : null;
}

function cellAddress(cell: HTMLElement): string {
  const table = cell.closest<HTMLElement>(TABLE_WIDGET_SELECTOR);
  return [table && getTableWidgetId(table), cell.dataset.rowKind, cell.dataset.rowIndex, cell.dataset.column].join(":");
}

/** The text of a cell's table, by which one that has changed is told. */
function tableSource(view: EditorView, cell: HTMLElement): string | null {
  const wrapper = cell.closest<HTMLElement>(TABLE_WIDGET_SELECTOR), table = wrapper && getTableWidgetTable(wrapper);
  return table ? view.state.doc.sliceString(table.from, table.to) : null;
}

/** Whether text is being composed, in the text or in a cell. */
export function composingIn(view: EditorView): boolean {
  return view.composing || view.compositionStarted || view.dom.querySelector('[data-composing="true"]') !== null;
}

/** Where the caret is, or null when it is in neither the text nor a cell of this editor. */
export function focusedPlace(view: EditorView): SuggestPlace | null {
  const focused = focusedElementIn(view), cell = findCell(focused);
  if (cell) return new CellPlace(view, cell);
  return focused === view.contentDOM ? new TextPlace(view) : null;
}
