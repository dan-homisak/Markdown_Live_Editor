import { Annotation, EditorState, Extension } from "@codemirror/state";

/** Marks the transactions that bring the host's own text into the editor. */
export const hostDocumentUpdate = Annotation.define<boolean>();

/**
 * A document VS Code refuses to edit. CodeMirror then ignores typing, and the
 * commands that ask `state.readOnly` stand down. The filter is for everything
 * else that writes, table cells and menus among them: only the host's text
 * gets in. The caret, selections and copying work as before.
 */
export function createReadOnlyDocument(): Extension {
  return [
    EditorState.readOnly.of(true),
    EditorState.changeFilter.of(transaction => !transaction.docChanged || transaction.annotation(hostDocumentUpdate) === true),
  ];
}
