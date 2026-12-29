import { EditorState, Extension, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { InitialCodeHighlighting } from "../../shared/codeHighlighting";
import { allowTableSourceChange } from "../../shared/tableSourceProtection";
import { computeMinimalTextChange } from "../../shared/textChange";
import { announceEditorStatus, installDocumentClipboard, syncDocumentRangeSelection } from "../documentClipboard";
import { clearDocumentSelectionProjection, documentSelectionProjectionTransaction } from "../documentSelectionState";
import { createLiveEditorExtensions, LiveEditorOptions } from "../liveEditorExtensions";
import { createMarkdownLinkExtensions, MarkdownLinkOptions } from "../markdown/markdownLinks";
import { createVscodeCodeHighlighting } from "../markdown/vscodeCodeHighlighting";
import { hostDocumentUpdate } from "../readOnlyDocument";

export type OriginalEditorOptions = Omit<LiveEditorOptions, "find" | "multiCursor" | "markdownRendering"> & {
  markdownLinks: Omit<MarkdownLinkOptions, "enabled">;
  markdownRendering: NonNullable<LiveEditorOptions["markdownRendering"]>;
};

/** The left side: the same editor, for reading. Only the host's text gets into it. */
export class OriginalEditor {
  public readonly view: EditorView;
  private readonly highlighting: ReturnType<typeof createVscodeCodeHighlighting>;
  private readonly comparison: Extension;
  private readonly overlay: HTMLElement;

  private constructor(shell: HTMLElement, text: string, private options: OriginalEditorOptions, comparison: Extension,
    highlighting: ReturnType<typeof createVscodeCodeHighlighting>) {
    this.highlighting = highlighting;
    this.comparison = comparison;
    const doc = shell.ownerDocument;
    shell.className = "mlrt-editor-shell";
    const mount = doc.createElement("div");
    mount.className = "mlrt-editor-mount";
    shell.append(mount);
    this.overlay = doc.createElement("div");
    this.overlay.className = "mlrt-overlay-host";
    shell.parentElement?.append(this.overlay);
    this.view = new EditorView({ parent: mount, state: EditorState.create({ doc: text, extensions: this.extensions() }) });
    installDocumentClipboard(shell, this.view);
    syncDocumentRangeSelection(this.view);
  }

  public static async create(shell: HTMLElement, text: string, options: OriginalEditorOptions, comparison: Extension,
    highlightingSource: InitialCodeHighlighting | undefined): Promise<OriginalEditor> {
    // The modified side asks for a new theme, and the answer reaches both.
    const highlighting = createVscodeCodeHighlighting(() => {});
    // Colors are not worth the editor: it opens with its own highlighter.
    await highlighting.initialize(highlightingSource).catch(() => {});
    return new OriginalEditor(shell, text, options, comparison, highlighting);
  }

  public setText(text: string): void {
    const current = this.view.state.doc.toString();
    if (text === current) return;
    this.view.dispatch({
      changes: computeMinimalTextChange(current, text),
      annotations: [hostDocumentUpdate.of(true), allowTableSourceChange.of(true), Transaction.addToHistory.of(false)],
    });
  }

  /**
   * Settings change rarely, so all of them are applied together. Scroll position and caret stay;
   * true means that the comparison has to be shown again.
   */
  public setOptions(options: OriginalEditorOptions): boolean {
    if (JSON.stringify(options) === JSON.stringify(this.options)) return false;
    this.options = options;
    const { scrollTop } = this.view.scrollDOM, { doc, selection } = this.view.state;
    this.view.setState(EditorState.create({ doc, selection, extensions: this.extensions() }));
    this.view.scrollDOM.scrollTop = scrollTop;
    return true;
  }

  public acceptHighlighting(message: unknown): void {
    this.highlighting.accept(this.view, message);
  }

  private extensions(): Extension {
    const { options } = this;
    const announce = (message: string): void => announceEditorStatus(this.overlay.ownerDocument, message);
    return [
      ...createLiveEditorExtensions({
        ...options,
        markdownRendering: { ...options.markdownRendering, readOnly: true, refusesEdits: true },
        find: { mount: this.overlay, isReadOnly: () => true, isInputSettled: () => true, announce },
        multiCursor: { clickModifier: () => options.markdownLinks.multiCursorModifier, mac: options.markdownLinks.isMac, announce },
      }),
      this.highlighting.extension,
      // The host derives a link's target from the document it edits, which is the other one.
      createMarkdownLinkExtensions({ ...options.markdownLinks, enabled: options.markdownRendering.enabled },
        () => announce("Open links from the modified side of the comparison.")),
      EditorView.contentAttributes.of({ "aria-label": "Original" }),
      EditorView.updateListener.of(update => {
        const projected = update.transactions.some(transaction => transaction.annotation(documentSelectionProjectionTransaction) === true);
        if (update.docChanged || (update.selectionSet && !projected)) clearDocumentSelectionProjection(update.view.dom);
        if (update.selectionSet || update.focusChanged || update.docChanged || update.viewportChanged) {
          syncDocumentRangeSelection(update.view,
            update.viewportChanged && !update.selectionSet && !update.focusChanged && !update.docChanged);
        }
      }),
      this.comparison,
    ];
  }
}
