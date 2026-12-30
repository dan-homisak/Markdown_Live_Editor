import { syntaxTree } from "@codemirror/language";
import { focusedElementIn } from "../editorScope";
import { deleteCharForward } from "@codemirror/commands";
import { EditorSelection, EditorState, Extension, Prec, Text, TransactionSpec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { SyntaxNode, Tree } from "@lezer/common";
import { getParsedTables } from "../../shared/tableModel";
import { getDocumentSelectionProjection } from "../documentSelectionState";
import { MarkdownRange } from "./markdownSyntax";
import { classifyMarkdownLists, collapsedListItemAt, markdownListFoldControlAt, markdownListFoldEffect } from "./markdownListStructure";
import { focusTableEnd } from "../tableBoundaryNavigation";

function columns(text: string, tabSize: number, start = 0): number {
  let column = start;
  for (const character of text) column += character === "\t" ? tabSize - column % tabSize : 1;
  return column;
}

export interface ListLine {
  from: number; to: number; itemTo: number;
  prefix: string; indent: string; marker: string; task: string; contentFrom: number;
}

/** The parser supplies ownership; the prefix pattern only locates editable source. */
export function markdownListLine(doc: Text, tree: Tree, position: number, tables: readonly MarkdownRange[] = []): ListLine | null {
  if (tables.some(table => table.from <= position && position < table.to)) return null;
  const line = doc.lineAt(position);
  let item: SyntaxNode | null = null;
  const markerPosition = line.from + Math.max(0, line.text.search(/\S/u)) + 1;
  for (const at of [position, Math.min(line.to, markerPosition)]) {
    for (const side of [-1, 1] as const) {
      for (let node: SyntaxNode | null = tree.resolveInner(at, side); node; node = node.parent) {
        if (["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock", "MarkdownFrontmatter"].includes(node.name)) return null;
        if (node.name === "ListItem" && !item && doc.lineAt(node.from).number === line.number) item = node;
      }
    }
    if (item) break;
  }
  if (!item || doc.lineAt(item.from).number !== line.number) return null;
  const match = /^((?:[ \t]*>[ \t]?)*)([ \t]*)([-+*]|\d+[.)])([ \t]+)(\[[ xX]\](?:[ \t]+|$))?/u.exec(line.text);
  if (!match) return null;
  return { from: line.from, to: line.to, itemTo: item.to, prefix: match[1], indent: match[2], marker: match[3],
    task: match[5] ?? "", contentFrom: line.from + match[0].length };
}

function atContentStart(doc: Text, item: ListLine, position: number): boolean {
  // Enter can carry existing trailing whitespace after the new marker, leaving
  // the caret between its required space and those extra spaces. It is still
  // at the item-text boundary, even though contentFrom skips all whitespace.
  return position === item.contentFrom ||
    (position > item.from && position < item.contentFrom &&
      /^[ \t]+$/u.test(doc.sliceString(position - 1, item.contentFrom)));
}

export function planMarkdownListEdit(state: EditorState, action: "enter" | "indent" | "outdent" | "backspace"): TransactionSpec | null {
  if (state.readOnly || state.selection.ranges.length !== 1) return null;
  const selection = state.selection.main, doc = state.doc, tree = syntaxTree(state), tables = getParsedTables(doc);
  const item = markdownListLine(doc, tree, selection.head, tables);
  if (!item) return null;
  if (action === "enter") {
    if (!selection.empty || (selection.head < item.contentFrom && !atContentStart(doc, item, selection.head))) return null;
    if (!doc.sliceString(item.contentFrom, item.to).trim()) {
      if (item.indent) return planMarkdownListEdit(state, "outdent");
      return { changes: { from: item.from + item.prefix.length, to: item.contentFrom, insert: "" },
        selection: { anchor: item.from + item.prefix.length }, userEvent: "input.list" };
    }
    const number = /^(\d+)([.)])$/u.exec(item.marker);
    const changes: { from: number; to?: number; insert: string }[] = [];
    let nextNumber = number ? Number(number[1]) + 1 : 0;
    if (number) {
      let owner: SyntaxNode | null = tree.resolveInner(item.from + item.prefix.length + item.indent.length + 1);
      while (owner && !(owner.name === "ListItem" && doc.lineAt(owner.from).from === item.from)) owner = owner.parent;
      if (owner?.parent?.name === "OrderedList") {
        let ordinal: number | undefined;
        let inserted = false;
        for (let sibling = owner.parent.firstChild; sibling; sibling = sibling.nextSibling) {
          const mark = sibling.name === "ListItem" ? sibling.getChild("ListMark") : null;
          if (!mark) continue;
          ordinal ??= Number(doc.sliceString(mark.from, mark.to - 1));
          const label = String(ordinal++), previous = doc.sliceString(mark.from, mark.to - 1);
          if (label !== previous) {
            changes.push({ from: mark.from, to: mark.to - 1, insert: label });
            // Wider numbers also shift their continuation/nested content so it
            // remains owned by the same list item after the source edit.
            const delta = label.length - previous.length;
            if (delta) for (let lineNumber = doc.lineAt(mark.from).number + 1; lineNumber <= doc.lineAt(sibling.to).number; lineNumber++) {
              const line = doc.line(lineNumber), prefix = /^(?:[ \t]*>[ \t]?)*/u.exec(line.text)?.[0] ?? "";
              const indent = /^[ \t]+/u.exec(line.text.slice(prefix.length))?.[0];
              if (indent && line.text.trim()) changes.push({ from: line.from + prefix.length, to: line.from + prefix.length + indent.length,
                insert: " ".repeat(Math.max(0, columns(indent, state.tabSize) + delta)) });
            }
          }
          if (sibling.from === owner.from && !inserted) { nextNumber = ordinal++; inserted = true; }
        }
      }
    }
    const next = number ? `${nextNumber}${number[2]}` : item.marker;
    const insert = `\n${item.prefix}${item.indent}${next} ${item.task ? "[ ] " : ""}`;
    changes.push({ from: selection.head, insert });
    const set = state.changes(changes.sort((a, b) => a.from - b.from));
    return { changes: set, selection: { anchor: set.mapPos(selection.head, 1) }, userEvent: "input.list" };
  }
  if (action === "backspace" && (!selection.empty || !atContentStart(doc, item, selection.head))) return null;
  const outdent = action === "outdent" || action === "backspace";
  // At an unindented item start Backspace removes its structural prefix once.
  if (outdent && !item.indent) return action === "backspace" ? {
    changes: { from: item.from + item.prefix.length, to: item.contentFrom, insert: "" },
    selection: { anchor: item.from + item.prefix.length }, userEvent: "input.list",
  } : null;
  let firstLine = doc.lineAt(item.from).number, lastLine = doc.lineAt(item.itemTo).number;
  if (!selection.empty) {
    firstLine = doc.lineAt(selection.from).number;
    lastLine = doc.lineAt(selection.to > selection.from && doc.lineAt(selection.to).from === selection.to ? selection.to - 1 : selection.to).number;
    for (let number = firstLine; number <= lastLine; number++) {
      const line = doc.line(number);
      if (line.text.trim() && !markdownListLine(doc, tree, line.from + line.text.length, tables)) return null;
    }
  }
  const items = classifyMarkdownLists(doc, tree, state.tabSize);
  const first = items.find(candidate => candidate.lineFrom === doc.line(firstLine).from);
  const parent = items.find(candidate => candidate.from === first?.parent);
  const preceding = items.filter(candidate => first && candidate.from < first.from && candidate.parent === first.parent).at(-1);
  const precedingLine = preceding && markdownListLine(doc, tree, preceding.from, tables);
  // A numbered parent's content starts after its complete number and space.
  // Two spaces alone leave a child of "1. " as a sibling. Task checkboxes,
  // however, are content and do not increase the required Markdown indent.
  const parentContentColumn = precedingLine && columns(doc.sliceString(precedingLine.from,
    precedingLine.contentFrom - precedingLine.task.length), state.tabSize);
  const indentBy = Math.max(2, (parentContentColumn ?? 0) - (first?.columns ?? 0));
  // An item indented past its parent's content column is still that parent's child: Tab on a
  // first child, which has no sibling to nest under, only adds indentation. Shift+Tab removes
  // that excess first, so it undoes such a Tab instead of jumping to the parent's level.
  const parentLine = parent && markdownListLine(doc, tree, parent.from, tables);
  const excess = first && parentLine ? first.columns - columns(doc.sliceString(parentLine.from,
    parentLine.contentFrom - parentLine.task.length), state.tabSize) : 0;
  const outdentBy = excess > 0 ? excess : first && parent ? first.columns - parent.columns : 2;
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let number = firstLine; number <= lastLine; number++) {
    const line = doc.line(number);
    if (tables.some(table => table.from < line.to && table.to > line.from)) return null;
    const quote = /^(?:[ \t]*>[ \t]?)*/u.exec(line.text)?.[0] ?? "";
    const from = line.from + quote.length;
    const available = /^[ \t]*/u.exec(line.text.slice(quote.length))?.[0] ?? "";
    if (!outdent) changes.push({ from, to: from, insert: " ".repeat(indentBy) });
    else if (available) {
      const base = columns(quote, state.tabSize);
      let count = 0, removed = 0;
      while (count < available.length && removed < outdentBy) {
        removed = columns(available.slice(0, ++count), state.tabSize, base) - base;
      }
      changes.push({ from, to: from + count, insert: " ".repeat(Math.max(0, removed - outdentBy)) });
    }
  }
  const set = state.changes(changes);
  return { changes: set, selection: state.selection.map(set), userEvent: "input.list" };
}

function ownsSource(view: EditorView): boolean {
  const projection = getDocumentSelectionProjection(view.dom, view.state.selection.main);
  return view.hasFocus && !view.compositionStarted && !view.composing &&
    !focusedElementIn(view)?.closest(".mlrt-table-widget") &&
    (!projection || projection.tableRegions.length === 0);
}
function edit(action: Parameters<typeof planMarkdownListEdit>[1]): (view: EditorView) => boolean {
  return view => {
    if (!ownsSource(view)) return false;
    const transaction = planMarkdownListEdit(view.state, action);
    if (!transaction) return false;
    view.dispatch({ ...transaction, scrollIntoView: true }); return true;
  };
}
function vertical(view: EditorView, forward: boolean): boolean {
  if (!ownsSource(view) || !view.state.selection.main.empty || view.state.selection.ranges.length !== 1) return false;
  const current = view.state.selection.main, next = view.moveVertically(current, forward);
  const list = markdownListLine(view.state.doc, syntaxTree(view.state), next.head, getParsedTables(view.state.doc));
  const currentList = markdownListLine(view.state.doc, syntaxTree(view.state), current.head, getParsedTables(view.state.doc));
  if (!list && !currentList) return false;
  // Clamp only when vertical motion would land in indentation/markers. Preserve
  // the preferred visual column for the following movement and wrapped rows.
  // Always dispatch the measured result for list motion. Falling back to the
  // browser discards the wrap association and can land before a trailing space.
  view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(Math.max(next.head, list?.contentFrom ?? next.head), next.assoc, next.bidiLevel ?? undefined, next.goalColumn)]),
    scrollIntoView: true, userEvent: "select" }); return true;
}
function end(view: EditorView, extend = false): boolean {
  if (!ownsSource(view) || view.state.selection.ranges.length !== 1) return false;
  const current = view.state.selection.main;
  const list = markdownListLine(view.state.doc, syntaxTree(view.state), current.head, getParsedTables(view.state.doc));
  if (!list) return false;
  const next = view.moveToLineBoundary(current, true, true);
  const head = Math.max(next.head, list.contentFrom);
  view.dispatch({ selection: EditorSelection.create([extend ? EditorSelection.range(current.anchor, head, undefined, undefined, next.assoc)
    : EditorSelection.cursor(head, next.assoc)]), scrollIntoView: true, userEvent: "select" });
  return true;
}
function deleteListBoundary(view: EditorView): boolean {
  if (!ownsSource(view) || !view.state.selection.main.empty || view.state.readOnly) return false;
  const head = view.state.selection.main.head, line = view.state.doc.lineAt(head);
  if (head !== line.to || head === view.state.doc.length ||
      !markdownListLine(view.state.doc, syntaxTree(view.state), head, getParsedTables(view.state.doc))) return false;
  // Join source rows in a transaction instead of allowing contenteditable to
  // merge two hanging-indent DOM blocks and temporarily import their styling.
  return deleteCharForward(view);
}
function home(view: EditorView, extend = false): boolean {
  if (!ownsSource(view) || view.state.selection.ranges.length !== 1) return false;
  const { anchor, head } = view.state.selection.main;
  const list = markdownListLine(view.state.doc, syntaxTree(view.state), head, getParsedTables(view.state.doc));
  if (!list) return false;
  const target = head === list.contentFrom ? list.from : list.contentFrom;
  view.dispatch({ selection: { anchor: extend ? anchor : target, head: target }, scrollIntoView: true, userEvent: "select" }); return true;
}
type KeyDistance = "character" | "word" | "line";
/**
 * Where a key that moves or deletes leads from the caret beside an element
 * that cannot be edited, or null when none is there. The browser neither moves
 * nor deletes past such an element. Two stand in lists: the control in front
 * of the marker of an item that can be folded, and the dots after the row of a
 * collapsed one. Before the control stands the end of the row above, or only
 * indentation and quote marks; a word ends at the start of the row, as it does
 * before an item without a control. A deletion never takes rows that are not
 * shown: at the dots it opens the item instead.
 */
export function stepBesideListControl(state: EditorState, by: KeyDistance, forward: boolean, deletes: boolean): { to: number } | { open: number } | null {
  if (state.selection.ranges.length !== 1) return null;
  const { doc } = state, head = state.selection.main.head;
  const endsInTable = (position: number): boolean => getParsedTables(doc).some(table => table.to === position);
  const collapsed = collapsedListItemAt(state, head, forward);
  if (collapsed) {
    if (deletes) return { open: collapsed.from };
    // The end of a table belongs to the table, also when it is not shown.
    return { to: !forward ? collapsed.foldFrom : endsInTable(collapsed.to) ? Math.min(doc.length, collapsed.to + 1) : collapsed.to };
  }
  if (forward) return null;
  const line = doc.lineAt(head);
  const above = head === line.from && head > 0 && endsInTable(head - 1) ? collapsedListItemAt(state, head - 1, false) : null;
  if (above) return deletes ? { open: above.from } : { to: above.foldFrom };
  if (!markdownListFoldControlAt(state, head)) return null;
  if (head === line.from || by === "character") return { to: Math.max(0, head - 1) };
  return { to: line.from + (by === "line" ? 0 : /\S*[ \t]*$/u.exec(line.text.slice(0, head - line.from))!.index) };
}
function step(by: KeyDistance, forward: boolean, action: "move" | "extend" | "delete"): (view: EditorView) => boolean {
  return view => {
    const { state } = view, main = state.selection.main;
    if (action !== "extend" && !main.empty || action === "delete" && state.readOnly || !ownsSource(view)) return false;
    const next = stepBesideListControl(state, by, forward, action === "delete");
    if (!next) return false;
    if ("open" in next) { view.dispatch({ effects: markdownListFoldEffect.of({ from: next.open, collapsed: false }) }); return true; }
    if (next.to === main.head) return false;
    // Directly below a table its last cell comes before, and its source is left alone.
    const table = getParsedTables(state.doc).find(table => table.to === next.to);
    if (table && action !== "move") return false;
    if (table && focusTableEnd(view, table)) return true;
    view.dispatch({ ...(action === "delete" ? { changes: { from: next.to, to: main.head }, selection: { anchor: next.to }, userEvent: "delete.backward" }
      : { selection: EditorSelection.single(action === "extend" ? main.anchor : next.to, next.to), userEvent: "select" }), scrollIntoView: true });
    return true;
  };
}
const moves = (by: KeyDistance, forward: boolean) => ({ run: step(by, forward, "move"), shift: step(by, forward, "extend") });
/** Table boundary keymaps are installed first and retain first refusal. */
export function createMarkdownListEditing(readOnly = false): Extension {
  const mutate = (action: Parameters<typeof planMarkdownListEdit>[1]) => readOnly ? () => false : edit(action);
  return [keymap.of([
    { key: "ArrowUp", run: view => vertical(view, false) },
    { key: "ArrowDown", run: view => vertical(view, true) },
    { key: "Home", run: view => home(view), shift: view => home(view, true) },
    { key: "End", run: view => end(view), shift: view => end(view, true) },
    { key: "ArrowLeft", ...moves("character", false) },
    { key: "ArrowRight", ...moves("character", true) },
    { key: "Mod-ArrowLeft", mac: "Alt-ArrowLeft", ...moves("word", false) },
    { key: "Mod-ArrowRight", mac: "Alt-ArrowRight", ...moves("word", true) },
    { key: "Backspace", run: step("character", false, "delete"), shift: step("character", false, "delete") },
    { key: "Mod-Backspace", mac: "Alt-Backspace", run: step("word", false, "delete") },
    { mac: "Mod-Backspace", run: step("line", false, "delete") },
    { key: "Delete", run: step("character", true, "delete") },
    { key: "Mod-Delete", mac: "Alt-Delete", run: step("word", true, "delete") },
    { mac: "Mod-Delete", run: step("line", true, "delete") },
  ]), Prec.high(keymap.of([
    { key: "Enter", run: mutate("enter") },
    { key: "Tab", run: mutate("indent"), shift: mutate("outdent") },
    { key: "Mod-[", run: mutate("outdent") }, { key: "Mod-]", run: mutate("indent") },
    { key: "Backspace", run: mutate("backspace") },
    { key: "Delete", run: readOnly ? () => false : deleteListBoundary },
  ]))];
}
