import { syntaxTree } from "@codemirror/language";
import { EditorSelection, Extension, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { SyntaxNode } from "@lezer/common";
import { planTypedTable } from "../shared/tableCreation";
import { getParsedTables } from "../shared/tableModel";
import { allowTableSourceChange } from "../shared/tableSourceProtection";

/** `Enter` after a typed header row makes a table of it, with the caret in the first empty cell. */
export function createTypedTables(): Extension {
  return Prec.high(keymap.of([{ key: "Enter", run: makeTypedTable }]));
}

function makeTypedTable(view: EditorView): boolean {
  const { state } = view, { main, ranges } = state.selection;
  if (state.readOnly || view.composing || view.compositionStarted || ranges.length !== 1 || !main.empty) return false;
  const line = state.doc.lineAt(main.head);
  if (line.text.slice(main.head - line.from).trim() !== "") return false;
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const plan = planTypedTable(line.text, next?.text ?? "", getParsedTables(state.doc).some(table => table.from === next?.from));
  if (!plan || inLiteralText(view, line.from)) return false;

  const transaction = state.update({
    changes: { from: line.to, insert: plan.insert },
    selection: EditorSelection.cursor(Math.max(0, line.from - 1)),
    annotations: allowTableSourceChange.of(true),
    userEvent: "input.table",
  });
  // In code and in a comment the same text is no table, and then `Enter` is only a new line.
  if (!getParsedTables(transaction.state.doc).some(table => table.from === line.from)) return false;
  view.dispatch(transaction);
  const cell = view.dom.querySelector<HTMLElement>(
    `.mlrt-table-cell[data-table-from="${line.from}"][data-row-kind="body"][data-row-index="${plan.row}"][data-column="0"]`);
  if (cell) {
    cell.focus({ preventScroll: true });
    cell.scrollIntoView({ block: "nearest" });
  }
  return true;
}

/** Properties at the top of a document can hold any text, and so can a block of HTML. */
function inLiteralText(view: EditorView, position: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(position, 1); node; node = node.parent) {
    if (/Frontmatter|HTMLBlock|CommentBlock|CodeBlock|FencedCode/.test(node.name)) return true;
  }
  return false;
}
