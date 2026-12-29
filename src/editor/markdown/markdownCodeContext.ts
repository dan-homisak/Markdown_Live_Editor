import { EditorState } from "@codemirror/state";
import { SyntaxNode } from "@lezer/common";
import { markdownRenderTree } from "./markdownRenderTree";

/**
 * Whether `from`..`to` lies in the text of one code block or one inline code.
 * The fences of a block, the line that names its language and the backticks of
 * inline code are not its text.
 */
export function insideCodeText(state: EditorState, from: number, to: number): boolean {
  const tree = markdownRenderTree(state);
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(from, side); node; node = node.parent) {
      if (holdsInText(state, node, from, to)) return true;
    }
  }
  return false;
}

function holdsInText(state: EditorState, node: SyntaxNode, from: number, to: number): boolean {
  const open = node.firstChild, close = node.lastChild;
  switch (node.name) {
    case "InlineCode":
      return open !== null && close !== null && from >= open.to && to <= close.from;
    case "CodeBlock":
      return from >= node.from && to <= node.to;
    case "FencedCode": {
      if (from <= state.doc.lineAt(node.from).to) return false;
      // Without a closing fence the block runs to the end of what contains it.
      const closed = open !== null && close !== null && close.name === "CodeMark" && close.from > open.from;
      const end = closed ? state.doc.lineAt(close.from).from : node.to + 1;
      return from < end && to <= end;
    }
    default:
      return false;
  }
}
