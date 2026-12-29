import { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";

/**
 * A comparison shows two editors on one page. Selection geometry, pending cuts and clipboard
 * modes therefore belong to an editor, not to the page: they are keyed by the editor's own
 * root element, which exists for exactly as long as its view does.
 */
export type EditorScope = HTMLElement;

const scopesByWrapper = new WeakMap<HTMLElement, EditorScope>();
const editorsByPage = new WeakMap<Document, Set<EditorScope>>();
const activeByPage = new WeakMap<Document, EditorScope>();

export function editorScope(view: EditorView): EditorScope {
  return view.dom;
}

/**
 * Cleanup and selection repair run after CodeMirror has detached a table, when the DOM no
 * longer leads from the wrapper to its editor. The wrapper remembers its owner instead.
 */
export function bindTableToEditor(wrapper: HTMLElement, view: EditorView): void {
  scopesByWrapper.set(wrapper, editorScope(view));
}

export function tableEditorScope(wrapper: HTMLElement): EditorScope {
  return scopesByWrapper.get(wrapper) ?? wrapper.closest<HTMLElement>(".cm-editor") ?? wrapper;
}

/** Page-wide listeners of each editor register here so that they can tell whose event it is. */
export function registerEditorScope(scope: EditorScope): () => void {
  const page = scope.ownerDocument;
  const editors = editorsByPage.get(page) ?? new Set<EditorScope>();
  editorsByPage.set(page, editors.add(scope));
  return () => {
    editors.delete(scope);
    if (activeByPage.get(page) === scope) activeByPage.delete(page);
  };
}

export function markEditorActive(scope: EditorScope): void {
  activeByPage.set(scope.ownerDocument, scope);
}

/**
 * True when a page-wide event belongs to this editor. An event inside one editor is only that
 * editor's. One that reaches no editor, such as a key pressed while the page body has focus,
 * goes to the editor used last, and to the first one until any was used. A page with a single
 * editor owns everything, which is how every ordinary live editor behaves.
 */
export function editorOwnsTarget(scope: EditorScope, target: EventTarget | null): boolean {
  const editors = editorsByPage.get(scope.ownerDocument);
  if (!editors || editors.size < 2) return true;
  for (const editor of editors) {
    if (containsNode(editor, target)) return editor === scope;
  }
  const active = activeByPage.get(scope.ownerDocument) ?? editors.values().next().value;
  return active === scope;
}

/** The focused element when it is in this editor; focus in the other side of a comparison is not. */
export function focusedElementIn(view: EditorView): Element | null {
  const active = view.dom.ownerDocument.activeElement;
  return active && view.dom.contains(active) ? active : null;
}

function containsNode(scope: EditorScope, target: EventTarget | null): boolean {
  // Floating controls live in the shell around the editor, so the shell counts as the editor.
  const owner = scope.closest(".mlrt-editor-shell") ?? scope;
  return !!target && "nodeType" in target && owner.contains(target as Node);
}

/** Registers the editor for as long as it exists and remembers which one was used last. */
export function createEditorScopeRegistration(): Extension {
  return ViewPlugin.fromClass(class {
    private readonly release: () => void;
    private readonly activate = (): void => markEditorActive(this.view.dom);

    public constructor(private readonly view: EditorView) {
      this.release = registerEditorScope(editorScope(view));
      view.dom.addEventListener("focusin", this.activate, true);
      view.dom.addEventListener("pointerdown", this.activate, true);
    }

    public destroy(): void {
      this.view.dom.removeEventListener("focusin", this.activate, true);
      this.view.dom.removeEventListener("pointerdown", this.activate, true);
      this.release();
    }
  });
}
