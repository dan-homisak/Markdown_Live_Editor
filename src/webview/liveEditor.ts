import { DEFAULT_TABLE_SHORTCUTS, normalizeTableShortcuts, TableShortcuts } from "../shared/keyboardBinding";
import { normalizeTableResizeDelay } from "../shared/tableResizeDelay";
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Extension,
  StateEffect,
  Transaction,
} from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { EditorSourcePosition, EditorViewState, isEditorViewState } from "../shared/editorViewState";
import { forceParsing, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import {
  createLiveEditorExtensions,
  createLineHighlightAttributes,
  lineHighlightCompartment,
  proofingCompartment,
  lineWrappingCompartment,
} from "../editor/liveEditorExtensions";
import { openFind } from "../editor/find/find";
import { isFindWidgetEvent } from "../editor/find/findWidget";
import { createOccurrenceHighlight, occurrenceHighlightCompartment } from "../editor/occurrenceHighlight";
import { roundedSelectionCompartment, roundedSelectionFacet, selectionWhitespaceCompartment, selectionWhitespaceFacet } from "../editor/documentSelectionDecorations";
import {
  createMarkdownRenderingExtensions,
  explainTaskFocusFallback,
  focusMarkdownTask,
  invalidateMarkdownTaskContext,
  markdownRenderingCompartment,
  markdownTaskChangeAnnotation,
  markdownTaskContextActions,
  refreshMarkdownTaskAvailability,
  setMarkdownTaskActionGuard,
  setMarkdownActionNotifier,
  toggleMarkdownTask,
} from "../editor/markdown/markdownRendering";
import {
  createMarkdownLinkExtensions, markdownLinksCompartment,
  MarkdownLinkIntent, MarkdownLinkOptions, openMarkdownLinkAtCaret, markdownLinkDiagnostics,
} from "../editor/markdown/markdownLinks";
import {
  applyWikiLinkStatus, createWikiLinkStatusExtension, invalidateWikiLinkStatus,
} from "../editor/markdown/markdownWikiLinkStatus";
import { isSuggestEvent } from "../editor/suggest/suggestEvents";
import { followLinkAtCellCaret } from "../editor/table/tableCellLinks";
import { commandCell, insertDate, insertNoteTitle } from "../editor/suggest/suggestController";
import { createProofing, goToNextIssue, ProofingConfig } from "../editor/proofing/proofing";
import { CheckProseMessage, isProseIssuesMessage, NO_PROOFING, normalizeProofingOptions, ProofingActionMessage, ProofingPageOptions, ProseIssue, ProseQuery } from "../shared/proofing";
import { inlineSuggestionOptions, markdownSuggestionProvider } from "../editor/suggest/suggestionProvider";
import { markdownListLine } from "../editor/markdown/markdownListEditing";
import { markdownPreviewField } from "../editor/markdown/markdownLivePreview";
import { createVscodeCodeHighlighting } from "../editor/markdown/vscodeCodeHighlighting";
import { InitialCodeHighlighting } from "../shared/codeHighlighting";
import { computeMinimalTextChange } from "../shared/textChange";
import { COMPARISON_COMMANDS, ComparisonCommandMessage, ComparisonMessage, ComparisonState } from "../shared/comparison";
import { focusedElementIn } from "../editor/editorScope";
import { comparisonMeasuring, ComparisonController } from "../editor/diff/comparisonController";
import { createComparisonField } from "../editor/diff/comparisonField";
import { mountComparisonPanes } from "../editor/diff/comparisonPanes";
import { OriginalEditor } from "../editor/diff/originalEditor";
import { MarkdownOpenLinkRequest } from "../shared/markdownLinkValidation";
import { isRevealSourcePositionMessage, isWikiLinkStatusResult, WikiLinkStatusRequest } from "../shared/wikiLinkStatus";
import {
  DEFAULT_INLINE_SUGGESTION_OPTIONS, InlineSuggestionOptions, isInlineSuggestionCommandMessage, normalizeInlineSuggestionOptions,
} from "../shared/inlineSuggestionOptions";
import { isSuggestionResult, NoteTitleRequest, Suggestion, SuggestionKind, SuggestionRequest } from "../shared/noteSuggestions";
import {
  tableNavigationModifierCompartment,
  tableNavigationModifierFacet,
  tableShortcutsFacet,
} from "../editor/tableNavigation";
import {
  tableCellCommitSequenceAnnotation,
  TableCellCommitRestore,
  TableCellCommitSequence,
  tableStructureUndoFocusAnnotation,
} from "../editor/tableEditAnnotations";
import {
  findCell,
  getCellCaretOffset,
  setCellCaretOffset,
  TABLE_CELL_SELECTOR,
} from "../editor/table/cellSelection";
import { TABLE_CELL_COMMIT_EVENT, TABLE_INTEGRITY_EVENT } from "../editor/table/tableSourceWrite";
import { allowTableSourceChange } from "../shared/tableSourceProtection";
import { normalizeDocumentText } from "../shared/documentChangeMapping";
import { textFingerprint } from "../shared/historyAvailability";
import { hostDocumentUpdate } from "../editor/readOnlyDocument";
import {
  ClipboardCopyMode,
  ClipboardPasteMode,
} from "../shared/clipboardModel";
import {
  DEFAULT_TABLE_NAVIGATION_MODIFIER_KEY,
  normalizeTableNavigationModifierKey,
  TableNavigationModifierKey,
} from "../shared/tableKeyboardNavigation";
import {
  installDocumentClipboard,
  announceEditorStatus,
  syncDocumentRangeSelection,
  insertDefaultTable,
} from "../editor/documentClipboard";
import { getTableWidgetTable, TABLE_WIDGET_SELECTOR } from "../editor/table/tableWidgetState";
import {
  clearDocumentSelectionProjection,
  documentSelectionProjectionTransaction,
} from "../editor/documentSelectionState";
import {
  clearPendingClipboardCut,
  getPendingClipboardCut,
} from "../editor/clipboardCutState";
import { getTableRangeSelection, setPendingCutToken } from "../editor/table/tableRangeSelection";

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
};

declare global {
  interface Window {
    __MLRT_INITIAL_DOCUMENT__?: unknown;
    __MLRT_INITIAL_VIEW_STATE__?: unknown;
    __MLRT_CODE_HIGHLIGHTING__?: InitialCodeHighlighting;
    __MLRT_EDITOR_OPTIONS__?: unknown;
    __MLRT_COMPARISON__?: unknown;
    __MLRT_ORIGINAL_VIEW__?: EditorView;
    __MLRT_DEBUG__?: unknown;
    __MLRT_DEBUG_EVENTS__?: DebugEvent[];
    __MLRT_EDITOR_VIEW__?: EditorView;
    __MLRT_TEST_LIVE_PREVIEW__?: (x?: number, y?: number) => unknown;
    __MLRT_TEST_HOST_ISOLATED__?: boolean;
    __MLRT_TEST_HOST_RESYNC_PENDING__?: boolean;
    __MLRT_TEST_SET_HOST_ISOLATION__?: (isolated: boolean) => void;
    __MLRT_TEST_MARKDOWN_PARSE__?: (force?: boolean) => {
      treeLength: number; documentLength: number; fullReady: boolean; viewportReady: boolean;
    } | null;
  }
}

interface HostSetDocumentMessage {
  type: "setDocument";
  text: string;
  revision: number;
  debug: boolean;
  source?: "host" | "webviewAck" | "webviewReject";
  ackId?: number;
  editorOptions?: unknown;
}

interface HostSetEditorOptionsMessage {
  type: "setEditorOptions";
  editorOptions: EditorOptions;
}

interface HostMarkdownTaskCommandMessage {
  type: "markdownTaskCommand";
  action: "toggle" | "focus";
}

interface DocumentChangeMessage {
  from: number;
  to: number;
  text: string;
}

interface EditorCommandMessage {
  type: "editorCommand";
  command: "undo" | "redo";
  beforeText: string;
  baseRevision: number;
}

interface DebugEvent {
  event: string;
  details: Record<string, unknown>;
  timestamp: number;
}

type TableCellCommitDetail = TableCellCommitRestore;

interface PendingHostUndoFocus {
  /** `textFingerprint` of the document this undo step returns to; not the text itself. */
  before: string;
  restore: HostUndoRestoreTarget;
}

interface PendingEditorComposition {
  changes: ChangeSet;
  beforeText: string;
  beforeAnchor: number;
}

interface DeferredHostDocumentDuringEditorComposition {
  text: string;
  source: string;
}

type HostUndoRestoreTarget =
  | {
      kind: "editor";
      anchor: number;
    }
  | {
      kind: "tableCell";
      detail: TableCellCommitDetail;
    };

interface EditorOptions {
  markdownLinks: Omit<MarkdownLinkOptions, "enabled">;
  inlineSuggestions: InlineSuggestionOptions;
  proofing: ProofingPageOptions;
  lineWrapping: boolean;
  lineHighlight: boolean;
  occurrenceHighlight: boolean;
  renderWhitespace: string;
  roundedSelection: boolean;
  scrollBeyondLastLine: boolean;
  clipboardDocumentToken: string;
  defaultCopyMode: ClipboardCopyMode;
  defaultPasteMode: ClipboardPasteMode;
  tableNavigationModifierKey: TableNavigationModifierKey;
  tableShortcuts: TableShortcuts;
  /** Milliseconds typing must pause before table columns resize; 0 resizes on every keystroke. */
  tableResizeDelay: number;
  markdownRendering: {
    enabled: boolean;
    showHeadingMarkers: boolean;
    screenReaderOptimized: boolean;
    readOnly: boolean;
    refusesEdits?: boolean;
  };
}

const vscode = acquireVsCodeApi();
const codeHighlighting = createVscodeCodeHighlighting(message => vscode.postMessage(message));
const app = document.getElementById("app");

if (!app) {
  throw new Error("Missing live editor mount element.");
}

let applyingFromHost = false;
let debugEnabled = window.__MLRT_DEBUG__ === true;
let hostRevision = 0;
let view: EditorView;
/** Set on a page that compares: the editor for the original, and what keeps the two together. */
let comparison: { original: OriginalEditor; controller: ComparisonController } | null = null;
let lastTableCellCommit: TableCellCommitDetail | null = null;
let nextWebviewChangeId = 1;
let nextMarkdownLinkRequestId = 1;
let nextWikiLinkStatusRequestId = 1;
// Answers to requests older than this describe the folder before its files changed.
let firstCurrentWikiLinkStatusRequestId = 1;
let nextSuggestionRequestId = 1;
/** Requests for suggestions that the host has yet to answer, by request ID. */
const pendingSuggestions = new Map<number, (items: readonly Suggestion[] | null) => void>();
/** Longer than the host waits for a listing and for the notes to be read. */
const SUGGESTION_TIMEOUT_MS = 5000;
let nextProseRequestId = 1;
/** Texts whose spelling and grammar the host has yet to answer for, by request ID. */
const pendingProse = new Map<number, (issues: readonly (readonly ProseIssue[])[] | null) => void>();
/** The first question starts the engine, and a long text with many new words takes seconds. */
const PROSE_TIMEOUT_MS = 60_000;
let hostDocumentApplyToken = 0;
// Raised to drop the table cell focus requests that are waiting for a render.
let tableCellFocusGeneration = 0;
let editorCompositionActive = false;
let pendingEditorComposition: PendingEditorComposition | null = null;
let editorCompositionFlushTimer: number | null = null;
let deferredHostDocumentDuringEditorComposition:
  | DeferredHostDocumentDuringEditorComposition
  | null = null;
const pendingEditorCommandsAfterComposition: EditorCommandMessage["command"][] =
  [];
let editorOptions = readEditorOptions();
let appliedMarkdownRenderingOptions =
  effectiveMarkdownRenderingOptions(editorOptions);
const pendingWebviewEchoes: { id: number; text: string }[] = [];
const pendingHostUndoFocusStack: PendingHostUndoFocus[] = [];
const pendingHostRedoFocusStack: PendingHostUndoFocus[] = [];
const MAX_PENDING_HOST_UNDO_FOCUS = 200;

// The full Electron visual suite deliberately injects synthetic host snapshots
// while exercising webview-only stale-sync paths. Isolating mutation messages
// during that section keeps the real Extension Host authoritative document
// unchanged; disabling isolation requests a fresh real snapshot before the
// suite resumes host-integrated undo checks.
window.__MLRT_TEST_SET_HOST_ISOLATION__ = (isolated: boolean): void => {
  window.__MLRT_TEST_HOST_ISOLATED__ = isolated;
  window.__MLRT_TEST_HOST_RESYNC_PENDING__ = !isolated;
  pendingWebviewEchoes.length = 0;
  pendingHostUndoFocusStack.length = 0;
  pendingHostRedoFocusStack.length = 0;
  if (!isolated) {
    vscode.postMessage({ type: "ready" });
  }
};

async function initializeEditor(app: HTMLElement): Promise<void> {
try {
  performance.mark("mlrt:initialize");
  try {
    await codeHighlighting.initialize(window.__MLRT_CODE_HIGHLIGHTING__ ?? undefined);
  } catch (error) {
    // Colors are not worth the editor: it opens with its own highlighter.
    recordDebug("code-highlighting-unavailable", { error: String(error) });
  }
  performance.mark("mlrt:highlighting-ready");
  // The find widget lives beside the editor's root, not inside it: the
  // pointer and clipboard handlers bound to that root never see it.
  const comparisonState = isComparisonState(window.__MLRT_COMPARISON__) ? window.__MLRT_COMPARISON__ : undefined;
  const panes = comparisonState && mountComparisonPanes(app);
  const shell = panes?.modified ?? app;
  const overlayHost = document.createElement("div");
  overlayHost.className = "mlrt-overlay-host";
  (panes ? panes.modified.parentElement! : document.body).append(overlayHost);
  const editorExtensions = createLiveEditorExtensions({
    ...editorOptions,
    markdownRendering: appliedMarkdownRenderingOptions,
    find: {
      mount: overlayHost,
      isReadOnly: () => appliedMarkdownRenderingOptions.readOnly,
      isInputSettled,
      announce: message => announceEditorStatus(document, message),
    },
    multiCursor: {
      clickModifier: () => editorOptions.markdownLinks.multiCursorModifier,
      mac: editorOptions.markdownLinks.isMac,
      announce: message => announceEditorStatus(document, message),
    },
    // Text that is being compared is not proofread.
    proofing: comparisonState ? undefined : proofingConfiguration(),
  });
  const initialDocument = readInitialDocument();
  const doc = EditorState.create({ doc: initialDocument }).doc;
  const initialViewState = isEditorViewState(window.__MLRT_INITIAL_VIEW_STATE__)
    ? window.__MLRT_INITIAL_VIEW_STATE__ : undefined;
  const restoreViewport = initialViewState && (initialViewState.top.line > 0 || initialViewState.top.character > 0);
  const offset = (position: EditorSourcePosition): number => {
    const line = doc.line(Math.min(doc.lines, position.line + 1));
    return line.from + Math.min(line.length, position.character);
  };
  shell.replaceChildren();
  shell.className = "mlrt-editor-shell";
  const modifiedSide = panes && createComparisonField("modified");
  const editorMount = document.createElement("div");
  editorMount.className = "mlrt-editor-mount";
  shell.append(editorMount);
  view = new EditorView({
    parent: editorMount,
    scrollTo: restoreViewport ? EditorView.scrollIntoView(offset(initialViewState.top), { y: "start", yMargin: 0 }) : undefined,
    state: EditorState.create({
      doc,
      selection: initialViewState ? EditorSelection.single(offset(initialViewState.anchor), offset(initialViewState.head)) : undefined,
      extensions: [
        ...editorExtensions,
        codeHighlighting.extension,
        markdownLinksCompartment.of(markdownLinkExtensions()),
        modifiedSide ? [modifiedSide.extension, comparisonMeasuring(measured => comparison?.controller.measured(measured))] : [],
        EditorView.updateListener.of((update) => {
          comparison?.controller.update("modified", update);
          if (
            update.docChanged &&
            getPendingClipboardCut(update.view.dom)
          ) {
            clearPendingClipboardCut(update.view.dom);
            setPendingCutToken(update.view.dom, undefined);
            update.view.dom.classList.remove("mlrt-document-cut-pending");
          }
          const projectionAuthoredSelection = update.transactions.some(
            (transaction) =>
              transaction.annotation(documentSelectionProjectionTransaction) ===
              true,
          );
          // A validated task action changes one code unit outside the selected
          // marker. Its explicit selection/projection retains the same offsets.
          const taskPreservesProjection = projectionAuthoredSelection &&
            update.transactions.length === 1 &&
            update.transactions[0].annotation(markdownTaskChangeAnnotation) === true;
          if (
            (update.docChanged && !taskPreservesProjection) ||
            (update.selectionSet && !projectionAuthoredSelection)
          ) {
            clearDocumentSelectionProjection(update.view.dom);
          }
          if (
            update.selectionSet ||
            update.focusChanged ||
            update.docChanged ||
            update.viewportChanged
          ) {
            syncDocumentRangeSelection(
              update.view,
              update.viewportChanged &&
                !update.selectionSet &&
                !update.focusChanged &&
                !update.docChanged,
            );
          }
          if (update.selectionSet || update.focusChanged || update.docChanged) {
            recordDebug("editor-update", {
              docChanged: update.docChanged,
              focusChanged: update.focusChanged,
              hasFocus: update.view.hasFocus,
              selectionSet: update.selectionSet,
              editorSelection: summarizeEditorSelection(update.view),
            });
          }
          if (update.docChanged && !applyingFromHost) {
            publishEditorDocumentUpdate(update);
          }
        }),
      ],
    }),
  });
  window.__MLRT_EDITOR_VIEW__ = view;
  performance.mark("mlrt:editor-mounted");
  window.__MLRT_TEST_LIVE_PREVIEW__ = (x, y) => {
    if (!debugEnabled) return null;
    const next = view.moveVertically(view.state.selection.main, false);
    return { hasFocus: view.hasFocus, composing: view.compositionStarted, next: next.head,
      list: markdownListLine(view.state.doc, syntaxTree(view.state), next.head),
      preview: view.state.field(markdownPreviewField, false)?.focused,
      link: x === undefined || y === undefined ? null : markdownLinkDiagnostics(view, x, y) };
  };
  // Explicit debug-only harness observation of the configured language tree.
  window.__MLRT_TEST_MARKDOWN_PARSE__ = (force = false) => {
    if (!debugEnabled) return null;
    if (force) forceParsing(view, view.state.doc.length, 25);
    return {
      treeLength: syntaxTree(view.state).length, documentLength: view.state.doc.length,
      fullReady: syntaxTreeAvailable(view.state, view.state.doc.length),
      viewportReady: view.visibleRanges.every(range => syntaxTreeAvailable(view.state, range.to)),
    };
  };
  setMarkdownTaskActionGuard(view, () =>
    !editorCompositionActive && pendingEditorComposition === null &&
    deferredHostDocumentDuringEditorComposition === null &&
    pendingEditorCommandsAfterComposition.length === 0,
  );
  setMarkdownActionNotifier(view, message => announceEditorStatus(document, message));
  installEditorCompositionBatching(view);
  applyDocumentEditorOptions(editorOptions);
  updateStatus(initialDocument, "embedded");
  installEditorCommandBridge(shell);
  installDocumentClipboard(shell, view, event => markdownTaskContextActions(view, event));
  syncDocumentRangeSelection(view);
  installCursorDebugListeners(shell);
  if (panes && modifiedSide) {
    const originalSide = createComparisonField("original");
    const original = await OriginalEditor.create(panes.original, comparisonState.originalText ?? "", originalEditorOptions(),
      [originalSide.extension, comparisonMeasuring(measured => comparison?.controller.measured(measured)),
        EditorView.updateListener.of(update => comparison?.controller.update("original", update))],
      window.__MLRT_CODE_HIGHLIGHTING__ ?? undefined);
    window.__MLRT_ORIGINAL_VIEW__ = original.view;
    const controller = new ComparisonController(panes, { view: original.view, field: originalSide.field },
      { view, field: modifiedSide.field }, text => original.setText(text), isInputSettled);
    comparison = { original, controller };
    controller.apply(comparisonState);
    if (!initialViewState) controller.revealFirstChange();
  }
  installViewStateBridge();
  installVisibilityRecovery();
  installKeyboardFocus();
  // VS Code injects and maintains this documented accessibility signal on
  // the webview body, including changes while the retained view is hidden.
  const accessibilityObserver = new MutationObserver(() => {
    updateEditorOptions(editorOptions);
  });
  accessibilityObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ["class"],
  });
  window.addEventListener("unload", () => accessibilityObserver.disconnect(), {
    once: true,
  });
  view.dom.addEventListener("mlrt:open-clipboard-settings", () => {
    vscode.postMessage({ type: "openClipboardSettings" });
  });
  if (restoreViewport) {
    // Let the table selection guard park a source caret outside a replacement
    // first. Its microtask must not override the restored reading position.
    queueMicrotask(() => {
      const top = offset(initialViewState.top);
      view.dispatch({ effects: EditorView.scrollIntoView(comparison?.controller.withBarAbove(top) ?? top, { y: "start", yMargin: 0 }) });
      restoreInitialTableRow(initialViewState.top.line);
    });
  }
} catch (error) {
  app.replaceChildren(renderStartupError(error));
  throw error;
}
}
let editorInitialized = false;
const startupMessages: MessageEvent<unknown>[] = [];
void initializeEditor(app).then(() => {
  editorInitialized = true;
  for (const event of startupMessages.splice(0)) handleHostMessage(event);
  vscode.postMessage({ type: "ready" });
});

function captureViewState(): EditorViewState {
  const doc = view.state.doc;
  const position = (offset: number): EditorSourcePosition => {
    const line = doc.lineAt(Math.max(0, Math.min(doc.length, offset)));
    return { line: line.number - 1, character: offset - line.from };
  };
  const scroller = view.scrollDOM.getBoundingClientRect();
  const block = view.lineBlockAtHeight(Math.max(0, scroller.top - view.documentTop));
  let top = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 1, y: scroller.top + 1 }, false) ?? block.from;
  // A table is a single CodeMirror block, but its DOM owns each source row.
  // Preserve the visible row even when the table begins above the viewport.
  for (const cell of Array.from(view.dom.querySelectorAll<HTMLElement>(".mlrt-table-cell[data-source-from]"))) {
    const box = cell.getBoundingClientRect();
    if (box.bottom > scroller.top && box.top < scroller.bottom) {
      if (box.top <= scroller.top + 1) top = doc.lineAt(Number(cell.dataset.sourceFrom)).from;
      break;
    }
  }
  return { top: position(top), anchor: position(view.state.selection.main.anchor), head: position(view.state.selection.main.head) };
}

function restoreInitialTableRow(line: number): void {
  const findRow = (): HTMLElement | undefined => Array.from(view.dom.querySelectorAll<HTMLElement>(".mlrt-table-cell[data-source-from]"))
    .find(element => view.state.doc.lineAt(Number(element.dataset.sourceFrom)).number - 1 === line);
  if (!findRow()) return;
  // Finish CodeMirror's block scroll first, then align the row within that
  // block. Keep this first table frame hidden so the header never flashes.
  view.dom.style.visibility = "hidden";
  // The editor must not stay invisible because that frame never comes. A
  // window that is minimized or covered paints no frames, and a measure pass
  // skips the write of a read that failed. Show the editor after a short wait
  // whatever happened; the row is still aligned when the frame arrives.
  let shown = false;
  const show = (): void => {
    if (shown) return;
    shown = true;
    window.clearTimeout(fallback);
    view.dom.style.visibility = "";
  };
  const fallback = window.setTimeout(show, 400);
  window.requestAnimationFrame(() => view.requestMeasure({
    read: () => {
      try {
        const cell = findRow();
        return cell ? cell.getBoundingClientRect().top - view.scrollDOM.getBoundingClientRect().top : 0;
      } catch {
        return 0;
      }
    },
    write: delta => {
      if (delta) view.scrollDOM.scrollTop += delta;
      show();
    },
  }));
}

/**
 * A hidden window paints no frames, so nothing that waits for a frame runs
 * until the window shows again. When it does, measure once, and record how
 * long the first frame took: the debug log then tells an editor that was slow
 * to come back from a renderer that painted nothing at all.
 */
function installVisibilityRecovery(): void {
  let hiddenAt: number | null = document.hidden ? performance.now() : null;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = performance.now();
      return;
    }
    const shownAt = performance.now();
    const hiddenMs = hiddenAt === null ? 0 : Math.round(shownAt - hiddenAt);
    hiddenAt = null;
    view.requestMeasure();
    comparison?.original.view.requestMeasure();
    let framed = false;
    window.requestAnimationFrame(() => {
      framed = true;
      recordDebug("shown-after-hidden", { hiddenMs, firstFrameMs: Math.round(performance.now() - shownAt) });
    });
    window.setTimeout(() => {
      if (!framed && !document.hidden) recordDebug("no-frame-after-shown", { hiddenMs, waitedMs: 1000 });
    }, 1000);
  });
}

/**
 * VS Code gives the keyboard to the page when it opens or returns to this
 * editor; nothing in the page has it then. Hand it to the text, so that typing
 * and the editing keys work without a click. An editor shown without focus,
 * a preview for example, is not given it and does not take it.
 */
function installKeyboardFocus(): void {
  let pressed = false, waiting = false;
  const focusText = (): void => {
    // The press that brought the focus may be on a table handle. Focus reveals
    // syntax at the caret, which could move the handle before the release.
    waiting = pressed;
    if (pressed) return;
    const active = document.activeElement;
    if (document.hasFocus() && (!active || active === document.body)) view.focus();
  };
  const release = (): void => {
    pressed = false;
    if (waiting) window.setTimeout(focusText, 0);
  };
  window.addEventListener("pointerdown", () => { pressed = true; }, true);
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  window.addEventListener("blur", () => { pressed = false; waiting = false; });
  window.addEventListener("focus", () => window.setTimeout(focusText, 0));
  focusText();
}

/** Line height, spacing, padding and ligatures follow the settings while the editor is open. */
function applyEditorMetrics(metrics: Record<string, string>): void {
  for (const [name, value] of Object.entries(metrics)) document.documentElement.style.setProperty(name, value);
  view.requestMeasure();
  comparison?.original.view.requestMeasure();
}

function isEditorMetricsMessage(value: unknown): value is { type: "editorMetrics"; metrics: Record<string, string> } {
  if (!value || typeof value !== "object" || !("type" in value) || value.type !== "editorMetrics" ||
      !("metrics" in value) || !value.metrics || typeof value.metrics !== "object") return false;
  return Object.entries(value.metrics).every(([name, metric]) => /^--mlrt-(?:editor|live)-[a-z-]+$/u.test(name) && typeof metric === "string");
}

function installViewStateBridge(): void {
  let scheduled = false;
  const publish = (): void => {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(() => {
      scheduled = false;
      vscode.postMessage({ type: "viewState", state: captureViewState() });
    });
  };
  view.scrollDOM.addEventListener("scroll", publish, { passive: true });
  publish();
}

function handleHostMessage(event: MessageEvent<unknown>): void {
  const message = event.data;
  if (message && typeof message === "object" && "type" in message && message.type === "historyCommand" &&
      "command" in message && (message.command === "undo" || message.command === "redo")) {
    dispatchUndoRedo(message.command);
    return;
  }
  if (message && typeof message === "object" && "type" in message &&
      message.type === "captureViewState" && "requestId" in message &&
      typeof message.requestId === "number") {
    // Blurring commits a cell before the host disposes the webview. Source
    // mutations and this reply share one ordered webview message channel.
    blurActiveTableCell();
    view.contentDOM.blur();
    const reply = (): void => {
      if (editorCompositionActive || view.compositionStarted) {
        window.setTimeout(reply, 10);
        return;
      }
      cancelEditorCompositionFlush();
      flushEditorComposition();
      flushPendingEditorCommandsAfterComposition();
      vscode.postMessage({ type: "viewState", requestId: message.requestId, state: captureViewState() });
    };
    reply();
    return;
  }
  if (isComparisonMessage(message)) {
    comparison?.controller.apply(message);
    return;
  }
  if (isComparisonCommandMessage(message)) {
    comparison?.controller.run(message.command);
    return;
  }
  if (codeHighlighting.accept(view, message)) {
    comparison?.original.acceptHighlighting(message);
    return;
  }
  if (message && typeof message === "object" && "type" in message &&
      message.type === "markdownLinkCommand" && "action" in message && message.action === "open") {
    if (refusedInOriginal()) return;
    const refuse = (): void => announceEditorStatus(document, "Place a single caret in a Markdown link to open it after editing finishes.");
    if (editorCompositionActive || view.compositionStarted || pendingEditorComposition || deferredHostDocumentDuringEditorComposition) { refuse(); return; }
    const cell = commandCell(view);
    if (cell) void cell.then(found => { if (!found || !followLinkAtCellCaret(view, found)) refuse(); });
    else if (!openMarkdownLinkAtCaret(view)) refuse();
    return;
  }
  if (message && typeof message === "object" && "type" in message && message.type === "findCommand" &&
      "action" in message && (message.action === "find" || message.action === "replace")) {
    // Inline there is one document to look in.
    if (comparison && !comparison.controller.isInline && originalHasFocus()) openFind(comparison.original.view);
    else openFind(view, { replace: message.action === "replace" });
    return;
  }
  if (message && typeof message === "object" && "type" in message && message.type === "insertTable") {
    if (refusedInOriginal()) return;
    if (editorCompositionActive || view.compositionStarted || deferredHostDocumentDuringEditorComposition) return;
    const insert = (cell: HTMLElement | null): void => {
      const wrapper = cell?.closest<HTMLElement>(TABLE_WIDGET_SELECTOR) ?? getTableRangeSelection(view.dom)?.wrapper;
      const table = wrapper && getTableWidgetTable(wrapper);
      insertDefaultTable(view, table ? table.to : view.state.selection.main.head);
    };
    const cell = commandCell(view);
    if (cell) void cell.then(insert);
    else insert(null);
    return;
  }
  if (isInlineSuggestionCommandMessage(message)) {
    if (refusedInOriginal()) return;
    if (editorCompositionActive || view.compositionStarted || deferredHostDocumentDuringEditorComposition) return;
    if (message.command === "insertTitle") insertNoteTitle(view, message.template);
    else insertDate(view, message.date);
    return;
  }
  if (isHostMarkdownTaskCommandMessage(message)) {
    if (refusedInOriginal()) return;
    // The palette can own focus while this editor retains its intentional
    // source selection. Composition commands are rejected rather than queued.
    if (
      !editorCompositionActive &&
      !view.compositionStarted &&
      !deferredHostDocumentDuringEditorComposition
    ) {
      if (message.action === "toggle") {
        toggleMarkdownTask(view);
      } else {
        if (!focusMarkdownTask(view)) explainTaskFocusFallback(view);
      }
    }
    return;
  }
  if (isWikiLinkStatusResult(message)) {
    // The answer names its own targets, so none can be left waiting for one.
    if (message.requestId >= firstCurrentWikiLinkStatusRequestId) applyWikiLinkStatus(view, message.targets, message.statuses);
    return;
  }
  if (isSuggestionResult(message)) {
    pendingSuggestions.get(message.requestId)?.(message.items);
    return;
  }
  if (isProseIssuesMessage(message)) {
    pendingProse.get(message.requestId)?.(message.issues);
    return;
  }
  if (message && typeof message === "object" && "type" in message && message.type === "nextProofingIssue") {
    if (!comparison) goToNextIssue(view);
    return;
  }
  if (message && typeof message === "object" && "type" in message && message.type === "wikiLinksChanged") {
    // Answers still on their way describe the files as they were.
    firstCurrentWikiLinkStatusRequestId = nextWikiLinkStatusRequestId;
    invalidateWikiLinkStatus(view);
    return;
  }
  if (isRevealSourcePositionMessage(message)) {
    revealSourcePosition(message.position);
    return;
  }
  if (isEditorMetricsMessage(message)) {
    applyEditorMetrics(message.metrics);
    return;
  }
  if (isHostSetEditorOptionsMessage(message)) {
    updateEditorOptions(message.editorOptions);
    return;
  }
  if (!isHostSetDocumentMessage(message)) {
    return;
  }

  if (window.__MLRT_TEST_HOST_RESYNC_PENDING__) {
    window.__MLRT_TEST_HOST_RESYNC_PENDING__ = false;
  }

  hostRevision = message.revision;
  debugEnabled = message.debug;
  if (isEditorOptions(message.editorOptions)) {
    updateEditorOptions(message.editorOptions);
  }
  if (message.source === "webviewAck") {
    if (typeof message.ackId === "number") {
      const acknowledgement = acknowledgeWebviewEcho(
        message.ackId,
        message.text,
        `host revision ${message.revision}`,
      );
      if (acknowledgement === "acknowledged") {
        restoreEditorAfterAcknowledgement(message.text, message.revision);
      } else if (acknowledgement === "mismatch") {
        pendingWebviewEchoes.length = 0;
        pendingHostUndoFocusStack.length = 0;
        pendingHostRedoFocusStack.length = 0;
        invalidateMarkdownTaskContext(view);
        const mismatchSource = `host revision ${message.revision} authoritative mismatch`;
        if (
          !reconcileEditorCompositionWithHostDocument(
            message.text,
            mismatchSource,
          )
        ) {
          setEditorDocument(message.text, mismatchSource, false);
        }
      }
    } else {
      recordDebug("ignore-unidentified-webview-echo", {
        echoedTextLength: message.text.length,
        currentTextLength: view.state.doc.length,
      });
    }
    return;
  }
  if (message.source === "webviewReject") {
    pendingWebviewEchoes.length = 0;
    pendingHostUndoFocusStack.length = 0;
    pendingHostRedoFocusStack.length = 0;
    invalidateMarkdownTaskContext(view);
    const rejectionSource = `host revision ${message.revision} rejected stale change`;
    if (
      !reconcileEditorCompositionWithHostDocument(
        message.text,
        rejectionSource,
      )
    ) {
      setEditorDocument(message.text, rejectionSource, false);
    }
    return;
  }
  const source = `host revision ${message.revision}`;
  invalidateMarkdownTaskContext(view);
  if (reconcileEditorCompositionWithHostDocument(message.text, source)) {
    return;
  }
  setEditorDocument(message.text, source);
}

window.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (editorInitialized) handleHostMessage(event);
  else startupMessages.push(event);
});

/** Returns the pending focus entry it restored, if the text changed and one matched. */
function setEditorDocument(
  hostText: string,
  source: string,
  restorePendingUndoFocus = true,
): PendingHostUndoFocus | null {
  // CodeMirror and every source-range model in the webview use LF offsets.
  // Normalize at the host boundary; documentChangeMapping converts edits
  // back to the host document's actual LF/CRLF convention.
  const text = normalizeDocumentText(hostText);
  const currentText = view.state.doc.toString();
  updateStatus(text, source);
  if (text === currentText) {
    return null;
  }

  const undoFocus = restorePendingUndoFocus
    ? popPendingHostUndoFocus(text)
    : null;
  const hostChange = computeMinimalTextChange(currentText, text);
  markHostDocumentApplyInProgress();

  // Focus handling during a host apply is deliberately conservative:
  // - undo returning to a source-editor edit blurs the cell and places the
  //   cursor at the undone edit,
  // - undo of a cell edit re-targets the cell via focusTableCellAfterRender
  //   (an atomic focus transfer; no intermediate blur, so cell chrome and
  //   the active-line highlight never flash),
  // - all other host changes leave focus and let CodeMirror map the
  //   selection through the change. Dispatching a cursor into hidden table
  //   source would make the selection guard bounce the active line.
  // - a change from outside can bring back a text that an Undo is known for,
  //   while the date picker or the find box has the keyboard. It is no Undo
  //   then: the keyboard, the caret and the view stay where they are.
  const active = document.activeElement;
  const keyboardElsewhere = document.hasFocus() && !!active && active !== document.body && !view.dom.contains(active);
  const returnFocusToEditor = undoFocus?.restore.kind === "editor" && !keyboardElsewhere;
  if (returnFocusToEditor) {
    blurActiveTableCell();
  }

  applyingFromHost = true;
  view.dispatch({
    changes: hostChange,
    selection:
      undoFocus?.restore.kind === "editor" && returnFocusToEditor
        ? EditorSelection.cursor(
            clampEditorPosition(undoFocus.restore.anchor, text.length),
            1,
          )
        : undefined,
    // As in the stock editor, an undone or redone change is brought into view.
    scrollIntoView: returnFocusToEditor,
    annotations: [
      hostDocumentUpdate.of(true),
      allowTableSourceChange.of(true),
      // Host-applied changes (external edits and the host-owned table cell
      // undo path) must not enter the source editor's CodeMirror history, or
      // the two undo stacks would fight. CodeMirror still maps its stored
      // history through these changes so a later source undo stays consistent.
      Transaction.addToHistory.of(false),
    ],
  });
  applyingFromHost = false;

  if (undoFocus?.restore.kind === "tableCell") {
    focusTableCellAfterRender(undoFocus.restore.detail);
  } else if (returnFocusToEditor) {
    view.focus();
  }
  return undoFocus;
}

function markHostDocumentApplyInProgress(): void {
  const token = ++hostDocumentApplyToken;
  const documentElement = view.dom.ownerDocument.documentElement;
  const ownerWindow = view.dom.ownerDocument.defaultView;
  documentElement.dataset.mlrtApplyingHostDocument = "true";
  const clearIfCurrent = (): void => {
    if (hostDocumentApplyToken !== token) {
      return;
    }
    delete documentElement.dataset.mlrtApplyingHostDocument;
  };
  if (!ownerWindow) {
    setTimeout(clearIfCurrent, 50);
    return;
  }

  ownerWindow.requestAnimationFrame(() => {
    ownerWindow.requestAnimationFrame(clearIfCurrent);
  });
}

function blurActiveTableCell(): void {
  const activeElement = view.dom.ownerDocument.activeElement;
  if (!(activeElement instanceof HTMLElement)) {
    return;
  }

  findCell(activeElement)?.blur();
}

function installEditorCommandBridge(root: HTMLElement): void {
  const ownerDocument = root.ownerDocument;
  ownerDocument.addEventListener(
    "pointerdown",
    (event) => {
      if (isSuggestEvent(event)) return;
      if (event.target instanceof Element) {
        if (event.target.closest(`${TABLE_CELL_SELECTOR}, .mlrt-table-controls-layer, .mlrt-table-structure-menu`)) {
          return;
        }
        if (!root.contains(event.target)) {
          return;
        }
      }

      blurActiveTableCell();
    },
    true,
  );

  ownerDocument.addEventListener(
    "keydown",
    (event) => {
      // The find widget handles Undo for its own boxes, from its own history.
      // The date picker's boxes have none.
      if (isFindWidgetEvent(event) || isSuggestEvent(event)) {
        return;
      }
      const command = getUndoRedoCommand(event);
      if (!command) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      if (!originalHasFocus()) dispatchUndoRedo(command);
    },
    true,
  );

  ownerDocument.addEventListener(
    "beforeinput",
    (event) => {
      if (!(event instanceof InputEvent)) {
        return;
      }
      if (isFindWidgetEvent(event) || isSuggestEvent(event)) {
        // The browser keeps one history for the whole page. Run from the find
        // widget or the date picker, its Undo could take back text typed into the document.
        if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      const command =
        event.inputType === "historyUndo"
          ? "undo"
          : event.inputType === "historyRedo"
            ? "redo"
            : null;
      if (!command) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      if (!originalHasFocus()) dispatchUndoRedo(command);
    },
    true,
  );
}

/**
 * Undo/redo routing:
 * VS Code owns the document and dirty state for the custom text editor, so
 * undo/redo must go through the extension host. Keeping source text undo local
 * to CodeMirror would restore the visible text while leaving VS Code's undo
 * stack with the original apply and inverse apply as separate dirty edits.
 */
function dispatchUndoRedo(command: EditorCommandMessage["command"]): void {
  if (editorCompositionActive || view.compositionStarted) {
    pendingEditorCommandsAfterComposition.push(command);
    recordDebug("defer-editor-command-for-composition", {
      command,
      editorCompositionActive,
      codeMirrorCompositionStarted: view.compositionStarted,
      pendingCommandCount: pendingEditorCommandsAfterComposition.length,
    });
    scheduleEditorCompositionFlush();
    return;
  }

  // compositionend and the following keyboard/beforeinput event are separate
  // browser tasks. Do not let the timer leave VS Code unaware of the composed
  // edit when an immediate undo/redo command reaches the host. Webview messages
  // retain order, so posting the change synchronously here guarantees that the
  // extension host applies it before executing the command.
  cancelEditorCompositionFlush();
  flushEditorComposition();
  // A command may already be waiting from an earlier event that arrived while
  // the composition was still active. Cancelling the scheduled flush above
  // must not strand that command or let this newer command overtake it.
  flushPendingEditorCommandsAfterComposition();
  postEditorCommand(command);
}

function getUndoRedoCommand(
  event: KeyboardEvent,
): EditorCommandMessage["command"] | null {
  const key = event.key.toLowerCase();
  const hasPrimaryModifier = event.metaKey || event.ctrlKey;
  if (!hasPrimaryModifier || event.altKey) {
    return null;
  }

  if (key === "z") {
    return event.shiftKey ? "redo" : "undo";
  }

  if (key === "y" && !event.shiftKey) {
    return "redo";
  }

  return null;
}

function pushTableCellCommitUndoFocus(
  beforeText: string,
  commitSequence: TableCellCommitSequence,
): void {
  let currentText = beforeText;
  for (const step of commitSequence.steps) {
    pushPendingHostUndoFocus({
      before: textFingerprint(currentText),
      restore: {
        kind: "tableCell",
        detail: step.restore,
      },
    });
    currentText = applyDocumentChange(currentText, step.change);
  }
}

function pushPendingHostUndoFocus(pendingFocus: PendingHostUndoFocus): void {
  pendingHostRedoFocusStack.length = 0;
  pendingHostUndoFocusStack.push(pendingFocus);
  if (pendingHostUndoFocusStack.length > MAX_PENDING_HOST_UNDO_FOCUS) {
    pendingHostUndoFocusStack.splice(
      0,
      pendingHostUndoFocusStack.length - MAX_PENDING_HOST_UNDO_FOCUS,
    );
  }
}

function postEditorCommand(command: EditorCommandMessage["command"]): void {
  recordDebug("post-editor-command", {
    command,
    activeElement: summarizeTarget(document.activeElement),
    editorSelection: summarizeEditorSelection(view),
  });
  postMutationToHost({
    type: "editorCommand",
    command,
    beforeText: view.state.doc.toString(),
    baseRevision: hostRevision,
  } satisfies EditorCommandMessage);
}

/** Opening links, dimming the wikilinks whose note does not exist, and suggesting notes and tags. */
function markdownLinkExtensions(): Extension {
  const enabled = editorOptions.markdownRendering.enabled;
  // An unsaved document is in no folder, so nothing can be asked about it.
  const inFolder = enabled && editorOptions.markdownLinks.documentUri !== null;
  return [
    createMarkdownLinkExtensions({ ...editorOptions.markdownLinks, enabled }, postMarkdownLinkIntent),
    createWikiLinkStatusExtension({ enabled: inFolder, request: requestWikiLinkStatus }),
    markdownSuggestionProvider(inFolder ? requestSuggestions : null),
    inlineSuggestionOptions.of(enabled ? editorOptions.inlineSuggestions : null),
  ];
}

/** Asks the host for notes, tags or note titles; null when it has not answered in time. */
function requestSuggestions(kind: SuggestionKind, query: string, exclude: readonly string[], title?: NoteTitleRequest): Promise<readonly Suggestion[] | null> {
  const requestId = nextSuggestionRequestId++;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => settle(null), SUGGESTION_TIMEOUT_MS);
    function settle(items: readonly Suggestion[] | null): void {
      window.clearTimeout(timer);
      pendingSuggestions.delete(requestId);
      resolve(items);
    }
    pendingSuggestions.set(requestId, settle);
    vscode.postMessage({
      type: "requestSuggestions", sessionToken: editorOptions.clipboardDocumentToken,
      requestId, kind, query, exclude: [...exclude], title,
    } satisfies SuggestionRequest);
  });
}

function proofingConfiguration(): ProofingConfig {
  return {
    options: editorOptions.proofing,
    check: checkProse,
    act: action => vscode.postMessage({ ...action, type: "proofingAction", sessionToken: editorOptions.clipboardDocumentToken } satisfies ProofingActionMessage),
    announce: message => announceEditorStatus(document, message),
  };
}

function checkProse(queries: readonly ProseQuery[]): Promise<readonly (readonly ProseIssue[])[] | null> {
  const requestId = nextProseRequestId++;
  return new Promise(resolve => {
    const settle = (issues: readonly (readonly ProseIssue[])[] | null): void => {
      window.clearTimeout(timer);
      pendingProse.delete(requestId);
      resolve(issues);
    };
    const timer = window.setTimeout(() => settle(null), PROSE_TIMEOUT_MS);
    pendingProse.set(requestId, settle);
    vscode.postMessage({ type: "checkProse", sessionToken: editorOptions.clipboardDocumentToken, requestId, queries } satisfies CheckProseMessage);
  });
}

function requestWikiLinkStatus(targets: readonly string[]): void {
  vscode.postMessage({
    type: "resolveWikiLinks", sessionToken: editorOptions.clipboardDocumentToken,
    requestId: nextWikiLinkStatusRequestId++, targets: [...targets],
  } satisfies WikiLinkStatusRequest);
}

/** A link into this note was followed: put the caret at its heading or block. */
function revealSourcePosition(position: EditorSourcePosition): void {
  const doc = view.state.doc;
  const line = doc.line(Math.min(doc.lines, position.line + 1));
  const offset = line.from + Math.min(line.length, position.character);
  const scroll = (): StateEffect<unknown> => EditorView.scrollIntoView(offset, { y: "start", yMargin: 0 });
  // Text that is being composed keeps its caret; the view still moves.
  if (editorCompositionActive || view.compositionStarted || view.composing) {
    view.dispatch({ effects: scroll() });
    return;
  }
  blurActiveTableCell();
  view.dispatch({ selection: EditorSelection.cursor(offset), effects: scroll() });
  view.focus();
  // As when an editor opens at a position: the table selection guard may
  // move a caret out of table source first, and must not undo the scroll.
  queueMicrotask(() => {
    view.dispatch({ effects: scroll() });
    restoreInitialTableRow(position.line);
  });
}

function postMarkdownLinkIntent(intent: MarkdownLinkIntent): void {
  if (editorCompositionActive || view.compositionStarted || view.composing ||
      deferredHostDocumentDuringEditorComposition || !editorOptions.markdownRendering.enabled) return;
  const intentDocument = view.state.doc;
  cancelEditorCompositionFlush();
  flushEditorComposition();
  flushPendingEditorCommandsAfterComposition();
  if (view.state.doc !== intentDocument || pendingEditorComposition ||
      deferredHostDocumentDuringEditorComposition || pendingEditorCommandsAfterComposition.length) return;
  // The host's existing document queue orders this behind already posted edits.
  // The host derives the destination again from this exact source and range.
  postMutationToHost({
    type: "openMarkdownLink", sessionToken: editorOptions.clipboardDocumentToken,
    requestId: nextMarkdownLinkRequestId++, beforeText: intentDocument.toString(),
    baseRevision: hostRevision, ...intent,
  } satisfies MarkdownOpenLinkRequest);
}

function postMutationToHost(message: unknown): void {
  if (window.__MLRT_TEST_HOST_ISOLATED__) {
    recordDebug("suppress-test-host-mutation", {
      messageType:
        typeof message === "object" && message !== null && "type" in message
          ? String(message.type)
          : "unknown",
    });
    return;
  }
  vscode.postMessage(message);
}

/**
 * - `acknowledged`: the host applied an edit this webview is still waiting on,
 *   and its document is the text that edit claimed.
 * - `stale`: the answer is for an edit that was already settled or discarded.
 * - `mismatch`: the host's document is not what the edit claimed.
 */
type WebviewEchoAcknowledgement = "acknowledged" | "stale" | "mismatch";

function acknowledgeWebviewEcho(
  ackId: number,
  text: string,
  source: string,
): WebviewEchoAcknowledgement {
  const acknowledgedIndex = pendingWebviewEchoes.findIndex(
    (pending) => pending.id === ackId,
  );
  if (acknowledgedIndex === -1) {
    if (ackId > 0 && ackId < nextWebviewChangeId) {
      recordDebug("ignore-stale-webview-echo", {
        ackId,
        pendingEchoCount: pendingWebviewEchoes.length,
        echoedTextLength: text.length,
        currentTextLength: view.state.doc.length,
      });
      return "stale";
    }
    return "mismatch";
  }

  const acknowledged = pendingWebviewEchoes[acknowledgedIndex];
  if (normalizeDocumentText(acknowledged.text) !== normalizeDocumentText(text)) {
    pendingWebviewEchoes.splice(0, acknowledgedIndex + 1);
    recordDebug("resync-mismatched-webview-echo", {
      ackId,
      pendingEchoCount: pendingWebviewEchoes.length,
      echoedTextLength: text.length,
      expectedTextLength: acknowledged.text.length,
      currentTextLength: view.state.doc.length,
    });
    return "mismatch";
  }

  pendingWebviewEchoes.splice(0, acknowledgedIndex + 1);
  updateStatus(view.state.doc.toString(), `${source} acknowledged`);
  recordDebug("ack-webview-echo", {
    ackId,
    acknowledgedIndex,
    pendingEchoCount: pendingWebviewEchoes.length,
    echoedTextLength: text.length,
    currentTextLength: view.state.doc.length,
  });
  return "acknowledged";
}

/**
 * An acknowledgement carries the host's document as it is after the
 * acknowledged edit. Once no other edit is unanswered, the editor must hold
 * exactly that text.
 *
 * It does not when a host snapshot that was produced before the host processed
 * the edit arrived in between: that snapshot showed the text without the edit
 * and rolled it back here, and the host then accepted the edit all the same.
 * Left alone, the editor would stay one edit behind the document until the
 * host rejected the next keystroke. Applying the acknowledged text puts the
 * edit back, and the pending focus entry recorded by the rollback returns the
 * caret to where it was.
 *
 * A source-editor composition changes two things. When a host document is
 * already waiting for the composition to end, it is older than this
 * acknowledgement, so the acknowledged text takes its place and is what the
 * editor receives then. Otherwise the composition is left alone: its text is
 * in the editor but not yet sent, so a difference is expected.
 */
function restoreEditorAfterAcknowledgement(
  hostText: string,
  revision: number,
): void {
  if (deferredHostDocumentDuringEditorComposition !== null) {
    deferredHostDocumentDuringEditorComposition = {
      text: hostText,
      source: `host revision ${revision} acknowledged during a composition`,
    };
    return;
  }
  if (
    pendingWebviewEchoes.length > 0 ||
    editorCompositionActive ||
    view.compositionStarted ||
    pendingEditorComposition !== null
  ) {
    return;
  }
  const text = normalizeDocumentText(hostText);
  const currentText = view.state.doc.toString();
  if (currentText === text) {
    return;
  }
  recordDebug("restore-editor-after-acknowledgement", {
    revision,
    acknowledgedTextLength: text.length,
    currentTextLength: currentText.length,
  });
  invalidateMarkdownTaskContext(view);
  // The rollback asked for a table cell caret to be placed after the next
  // render. That request describes the rolled-back text, so drop it.
  tableCellFocusGeneration++;
  const focus = setEditorDocument(
    hostText,
    `host revision ${revision} acknowledged after a crossing snapshot`,
  );
  if (
    focus?.restore.kind === "tableCell" &&
    placeCaretInFocusedTableCell(focus.restore.detail)
  ) {
    // The caret is in place already. The request this restore made for the
    // next render is not needed, and it would move the caret back behind a
    // key that arrives before then.
    tableCellFocusGeneration++;
  }
}

/**
 * Places the caret in the table cell a focus entry names, when that cell is
 * the one that has focus now and no composition is running in it. A cell that
 * was rebuilt, or that the user left, is handled after the next render.
 */
function placeCaretInFocusedTableCell(detail: TableCellCommitDetail): boolean {
  const cell = findCell(focusedElementIn(view));
  if (
    !cell ||
    cell.dataset.composing === "true" ||
    Number(cell.dataset.tableFrom) !== detail.tableFrom ||
    (cell.dataset.rowKind ?? "body") !== detail.rowKind ||
    Number(cell.dataset.rowIndex) !== detail.rowIndex ||
    Number(cell.dataset.column) !== detail.column
  ) {
    return false;
  }
  setCellCaretOffset(cell, detail.restoreCaretOffset);
  return true;
}

function popPendingHostUndoFocus(text: string): PendingHostUndoFocus | null {
  const cell = findCell(focusedElementIn(view));
  const restore: HostUndoRestoreTarget = cell ? { kind: "tableCell", detail: {
    tableFrom: Number(cell.dataset.tableFrom), rowKind: cell.dataset.rowKind ?? "body", rowIndex: Number(cell.dataset.rowIndex),
    column: Number(cell.dataset.column), from: Number(cell.dataset.sourceFrom), to: Number(cell.dataset.sourceTo),
    restoreCaretOffset: getCellCaretOffset(cell),
  } } : { kind: "editor", anchor: view.state.selection.main.head };
  const wanted = textFingerprint(text);
  const inverse = { before: textFingerprint(view.state.doc.toString()), restore };
  for (let index = pendingHostUndoFocusStack.length - 1; index >= 0; index--) {
    const pendingFocus = pendingHostUndoFocusStack[index];
    if (pendingFocus.before === wanted) {
      pendingHostUndoFocusStack.splice(index);
      pendingHostRedoFocusStack.push(inverse);
      return pendingFocus;
    }
  }
  for (let index = pendingHostRedoFocusStack.length - 1; index >= 0; index--) {
    const pendingFocus = pendingHostRedoFocusStack[index];
    if (pendingFocus.before === wanted) {
      pendingHostRedoFocusStack.splice(index);
      pendingHostUndoFocusStack.push(inverse);
      return pendingFocus;
    }
  }
  return null;
}

function clampEditorPosition(position: number, documentLength: number): number {
  return Math.min(documentLength, Math.max(0, position));
}

function getTableCellCommitSequence(
  update: ViewUpdate,
): TableCellCommitSequence | undefined {
  for (const transaction of update.transactions) {
    const sequence = transaction.annotation(tableCellCommitSequenceAnnotation);
    if (sequence) {
      return sequence;
    }
  }

  return undefined;
}

function applyDocumentChange(
  text: string,
  change: DocumentChangeMessage,
): string {
  return `${text.slice(0, change.from)}${change.text}${text.slice(change.to)}`;
}

function updateStatus(text: string, source: string): void {
  document.documentElement.dataset.mlrtDocumentStatus = `${text.length} characters loaded from ${source}`;
}

function readInitialDocument(): string {
  return typeof window.__MLRT_INITIAL_DOCUMENT__ === "string"
    ? normalizeDocumentText(window.__MLRT_INITIAL_DOCUMENT__)
    : "";
}

function readEditorOptions(): EditorOptions {
  const options = window.__MLRT_EDITOR_OPTIONS__;
  const defaults: EditorOptions = {
    markdownLinks: { documentUri: null, multiCursorModifier: "alt", isMac: false },
    inlineSuggestions: DEFAULT_INLINE_SUGGESTION_OPTIONS,
    proofing: NO_PROOFING,
    lineWrapping: true,
    lineHighlight: false,
    occurrenceHighlight: true,
    renderWhitespace: "selection",
    roundedSelection: true,
    scrollBeyondLastLine: true,
    clipboardDocumentToken: createClipboardDocumentToken(),
    defaultCopyMode: "smart",
    defaultPasteMode: "auto",
    tableNavigationModifierKey: DEFAULT_TABLE_NAVIGATION_MODIFIER_KEY,
    tableShortcuts: DEFAULT_TABLE_SHORTCUTS,
    tableResizeDelay: 0,
    markdownRendering: {
      enabled: true,
      showHeadingMarkers: true,
      screenReaderOptimized: false,
      readOnly: false,
    },
  };
  if (!options || typeof options !== "object") {
    return defaults;
  }
  const optionRecord = options as Record<string, unknown>;

  return normalizeEditorOptions(
    {
      lineWrapping:
        typeof optionRecord.lineWrapping === "boolean"
          ? optionRecord.lineWrapping
          : true,
      scrollBeyondLastLine:
        typeof optionRecord.scrollBeyondLastLine === "boolean"
          ? optionRecord.scrollBeyondLastLine
          : true,
      lineHighlight: optionRecord.lineHighlight,
      occurrenceHighlight: optionRecord.occurrenceHighlight,
      renderWhitespace: optionRecord.renderWhitespace,
      roundedSelection: optionRecord.roundedSelection,
      clipboardDocumentToken: optionRecord.clipboardDocumentToken,
      defaultCopyMode: optionRecord.defaultCopyMode,
      defaultPasteMode: optionRecord.defaultPasteMode,
      tableNavigationModifierKey: optionRecord.tableNavigationModifierKey,
      tableShortcuts: optionRecord.tableShortcuts,
      tableResizeDelay: optionRecord.tableResizeDelay,
      markdownRendering: optionRecord.markdownRendering,
      markdownLinks: optionRecord.markdownLinks,
      inlineSuggestions: optionRecord.inlineSuggestions,
      proofing: optionRecord.proofing,
    },
    defaults,
  );
}

function normalizeEditorOptions(
  value: unknown,
  fallback: EditorOptions,
): EditorOptions {
  const record =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const defaultCopyMode = record.defaultCopyMode;
  const defaultPasteMode = record.defaultPasteMode;
  const markdownLinks = record.markdownLinks && typeof record.markdownLinks === "object"
    ? record.markdownLinks as Record<string, unknown> : {};
  const markdownRendering =
    record.markdownRendering && typeof record.markdownRendering === "object"
      ? (record.markdownRendering as Record<string, unknown>)
      : {};
  return {
    markdownLinks: {
      documentUri: markdownLinks.documentUri === null || typeof markdownLinks.documentUri === "string"
        ? markdownLinks.documentUri : fallback.markdownLinks.documentUri,
      multiCursorModifier: markdownLinks.multiCursorModifier === "alt" || markdownLinks.multiCursorModifier === "ctrlCmd"
        ? markdownLinks.multiCursorModifier : fallback.markdownLinks.multiCursorModifier,
      isMac: typeof markdownLinks.isMac === "boolean" ? markdownLinks.isMac : fallback.markdownLinks.isMac,
    },
    inlineSuggestions: normalizeInlineSuggestionOptions(record.inlineSuggestions, fallback.inlineSuggestions),
    proofing: normalizeProofingOptions(record.proofing, fallback.proofing),
    lineWrapping:
      typeof record.lineWrapping === "boolean"
        ? record.lineWrapping
        : fallback.lineWrapping,
    lineHighlight:
      typeof record.lineHighlight === "boolean"
        ? record.lineHighlight
        : fallback.lineHighlight,
    occurrenceHighlight:
      typeof record.occurrenceHighlight === "boolean"
        ? record.occurrenceHighlight
        : fallback.occurrenceHighlight,
    renderWhitespace:
      typeof record.renderWhitespace === "string"
        ? record.renderWhitespace
        : fallback.renderWhitespace,
    roundedSelection: typeof record.roundedSelection === "boolean" ? record.roundedSelection : fallback.roundedSelection,
    scrollBeyondLastLine:
      typeof record.scrollBeyondLastLine === "boolean"
        ? record.scrollBeyondLastLine
        : fallback.scrollBeyondLastLine,
    clipboardDocumentToken:
      typeof record.clipboardDocumentToken === "string" &&
      record.clipboardDocumentToken.length > 0
        ? record.clipboardDocumentToken
        : fallback.clipboardDocumentToken,
    defaultCopyMode:
      defaultCopyMode === "smart" ||
      defaultCopyMode === "rich" ||
      defaultCopyMode === "plain" ||
      defaultCopyMode === "markdown"
        ? defaultCopyMode
        : fallback.defaultCopyMode,
    defaultPasteMode:
      defaultPasteMode === "auto" ||
      defaultPasteMode === "rich" ||
      defaultPasteMode === "plain" ||
      defaultPasteMode === "markdown"
        ? defaultPasteMode
        : fallback.defaultPasteMode,
    tableShortcuts: normalizeTableShortcuts(record.tableShortcuts, fallback.tableShortcuts),
    tableResizeDelay: normalizeTableResizeDelay(record.tableResizeDelay, fallback.tableResizeDelay),
    tableNavigationModifierKey: normalizeTableNavigationModifierKey(
      record.tableNavigationModifierKey,
      fallback.tableNavigationModifierKey,
    ),
    markdownRendering: {
      showHeadingMarkers:
        typeof markdownRendering.showHeadingMarkers === "boolean"
          ? markdownRendering.showHeadingMarkers
          : fallback.markdownRendering.showHeadingMarkers,
      enabled:
        typeof markdownRendering.enabled === "boolean"
          ? markdownRendering.enabled
          : fallback.markdownRendering.enabled,
      screenReaderOptimized:
        typeof markdownRendering.screenReaderOptimized === "boolean"
          ? markdownRendering.screenReaderOptimized
          : fallback.markdownRendering.screenReaderOptimized,
      readOnly:
        typeof markdownRendering.readOnly === "boolean"
          ? markdownRendering.readOnly
          : fallback.markdownRendering.readOnly,
      refusesEdits: markdownRendering.refusesEdits === true,
    },
  };
}

function effectiveMarkdownRenderingOptions(
  options: EditorOptions,
): EditorOptions["markdownRendering"] {
  return {
    ...options.markdownRendering,
    screenReaderOptimized:
      options.markdownRendering.screenReaderOptimized ||
      document.body.classList.contains("vscode-using-screen-reader"),
  };
}

function applyClipboardOptions(options: EditorOptions): void {
  const root = document.documentElement;
  root.dataset.mlrtDocumentToken = options.clipboardDocumentToken;
  root.dataset.mlrtDefaultCopyMode = options.defaultCopyMode;
  root.dataset.mlrtDefaultPasteMode = options.defaultPasteMode;
}

function applyDocumentEditorOptions(options: EditorOptions): void {
  applyClipboardOptions(options);
  // Read by the table layout each time a cell edit is written.
  document.documentElement.dataset.mlrtTableResizeDelay = String(options.tableResizeDelay);
  document.documentElement.style.setProperty(
    "--mlrt-editor-scroll-beyond-last-line",
    options.scrollBeyondLastLine
      ? "max(0px, calc(100vh - var(--mlrt-editor-line-height, 20px)))"
      : "0px",
  );
}

function updateEditorOptions(value: unknown): void {
  const nextOptions = normalizeEditorOptions(value, editorOptions);
  const linksChanged = nextOptions.markdownRendering.enabled !== editorOptions.markdownRendering.enabled ||
    nextOptions.markdownLinks.documentUri !== editorOptions.markdownLinks.documentUri ||
    nextOptions.markdownLinks.multiCursorModifier !== editorOptions.markdownLinks.multiCursorModifier ||
    nextOptions.markdownLinks.isMac !== editorOptions.markdownLinks.isMac ||
    JSON.stringify(nextOptions.inlineSuggestions) !== JSON.stringify(editorOptions.inlineSuggestions);
  const proofingChanged = JSON.stringify(nextOptions.proofing) !== JSON.stringify(editorOptions.proofing);
  const lineHighlightChanged = nextOptions.lineHighlight !== editorOptions.lineHighlight;
  const occurrenceHighlightChanged = nextOptions.occurrenceHighlight !== editorOptions.occurrenceHighlight;
  const whitespaceChanged = (nextOptions.renderWhitespace !== "none") !== view.state.facet(selectionWhitespaceFacet);
  const lineWrappingChanged =
    nextOptions.lineWrapping !== editorOptions.lineWrapping;
  const tableNavigationModifierChanged =
    nextOptions.tableNavigationModifierKey !==
    editorOptions.tableNavigationModifierKey;
  editorOptions = nextOptions;
  applyDocumentEditorOptions(editorOptions);
  const effects: StateEffect<unknown>[] = [];
  if (editorOptions.roundedSelection !== view.state.facet(roundedSelectionFacet)) {
    effects.push(roundedSelectionCompartment.reconfigure(roundedSelectionFacet.of(editorOptions.roundedSelection)));
  }
  if (lineHighlightChanged) {
    effects.push(lineHighlightCompartment.reconfigure(
      createLineHighlightAttributes(editorOptions.lineHighlight),
    ));
  }
  if (whitespaceChanged) {
    effects.push(selectionWhitespaceCompartment.reconfigure(
      selectionWhitespaceFacet.of(editorOptions.renderWhitespace !== "none"),
    ));
  }
  if (occurrenceHighlightChanged) {
    effects.push(occurrenceHighlightCompartment.reconfigure(
      createOccurrenceHighlight(editorOptions.occurrenceHighlight),
    ));
  }
  if (proofingChanged && !comparison) effects.push(proofingCompartment.reconfigure(createProofing(proofingConfiguration())));
  if (linksChanged) effects.push(markdownLinksCompartment.reconfigure(markdownLinkExtensions()));
  const markdownOptions = effectiveMarkdownRenderingOptions(editorOptions);
  if (
    markdownOptions.enabled !== appliedMarkdownRenderingOptions.enabled ||
    markdownOptions.showHeadingMarkers !== appliedMarkdownRenderingOptions.showHeadingMarkers ||
    markdownOptions.screenReaderOptimized !==
      appliedMarkdownRenderingOptions.screenReaderOptimized ||
    markdownOptions.readOnly !== appliedMarkdownRenderingOptions.readOnly ||
    Boolean(markdownOptions.refusesEdits) !== Boolean(appliedMarkdownRenderingOptions.refusesEdits)
  ) {
    appliedMarkdownRenderingOptions = markdownOptions;
    effects.push(
      markdownRenderingCompartment.reconfigure(
        createMarkdownRenderingExtensions(markdownOptions),
      ),
    );
  }
  if (lineWrappingChanged) {
    effects.push(
      lineWrappingCompartment.reconfigure(
        editorOptions.lineWrapping ? EditorView.lineWrapping : [],
      ),
    );
  }
  if (tableNavigationModifierChanged || JSON.stringify(nextOptions.tableShortcuts) !== JSON.stringify(view.state.facet(tableShortcutsFacet))) {
    effects.push(
      tableNavigationModifierCompartment.reconfigure(
        [tableNavigationModifierFacet.of(editorOptions.tableNavigationModifierKey),
          tableShortcutsFacet.of(editorOptions.tableShortcuts)],
      ),
    );
  }
  if (effects.length > 0) {
    view.dispatch({ effects });
  }
  if (comparison?.original.setOptions(originalEditorOptions())) comparison.controller.reapply();
}

/**
 * The condition the task actions wait for: no composition under way, and none still waiting to be
 * sent to the host.
 */
function isInputSettled(): boolean {
  return !editorCompositionActive && pendingEditorComposition === null &&
    deferredHostDocumentDuringEditorComposition === null &&
    pendingEditorCommandsAfterComposition.length === 0;
}

function originalEditorOptions(): Parameters<OriginalEditor["setOptions"]>[0] {
  return { ...editorOptions, markdownRendering: effectiveMarkdownRenderingOptions(editorOptions), proofing: undefined };
}

function originalHasFocus(): boolean {
  // The pane and not the editor in it: the find box stands beside the editor.
  return !!comparison && !!document.activeElement?.closest(".mlrt-diff-pane-original");
}

/** Commands aimed at the caret must not act on the other side's, which may be out of sight. */
function refusedInOriginal(): boolean {
  if (!originalHasFocus()) return false;
  announceEditorStatus(document, "The original side of a comparison cannot be changed. Use the modified side.");
  return true;
}

function isComparisonState(value: unknown): value is ComparisonState {
  return !!value && typeof value === "object" && "diff" in value && !!value.diff && typeof value.diff === "object" &&
    "modifiedText" in value && typeof value.modifiedText === "string" && "options" in value && !!value.options;
}

function isComparisonMessage(value: unknown): value is ComparisonMessage {
  return isComparisonState(value) && "type" in value && value.type === "comparison";
}

function isComparisonCommandMessage(value: unknown): value is ComparisonCommandMessage {
  return !!value && typeof value === "object" && "type" in value && value.type === "comparisonCommand" &&
    "command" in value && COMPARISON_COMMANDS.some(command => command === value.command);
}

function createClipboardDocumentToken(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Candidate updates in one IME composition are provisional. Publishing each
 * one as a separate WorkspaceEdit makes VS Code undo only the last candidate
 * and leaves the original mixed selection deleted. Compose those CodeMirror
 * changes locally and send the host one final source edit on compositionend.
 */
function installEditorCompositionBatching(editorView: EditorView): void {
  const belongsToSourceEditor = (event: CompositionEvent): boolean =>
    event.target instanceof Node &&
    !findCell(event.target) &&
    editorView.contentDOM.contains(event.target);

  editorView.dom.addEventListener("beforeinput", () => {
    if (editorView.state.readOnly) announceEditorStatus(document, "This document is read-only.");
  }, true);
  editorView.contentDOM.addEventListener(
    "compositionstart",
    (event) => {
      if (!belongsToSourceEditor(event)) {
        return;
      }
      editorCompositionActive = true;
      cancelEditorCompositionFlush();
    },
    true,
  );
  editorView.contentDOM.addEventListener(
    "compositionend",
    (event) => {
      if (!belongsToSourceEditor(event)) {
        return;
      }
      editorCompositionActive = false;
      scheduleEditorCompositionFlush();
    },
    true,
  );
}

function publishEditorDocumentUpdate(update: ViewUpdate): void {
  if (deferredHostDocumentDuringEditorComposition) {
    // An authoritative host update arrived while the browser still owned a
    // source-editor composition. Chromium can emit one final candidate update
    // after that host document has been applied. Never publish that candidate
    // against the new host revision; the authoritative text is replayed once
    // composition has actually ended.
    lastTableCellCommit = null;
    recordDebug("discard-editor-update-after-host-composition-conflict", {
      editorCompositionActive,
      codeMirrorCompositionStarted: update.view.compositionStarted,
      documentLength: update.state.doc.length,
    });
    if (!editorCompositionActive && !update.view.compositionStarted) {
      scheduleEditorCompositionFlush();
    }
    return;
  }

  const commitSequence = getTableCellCommitSequence(update);
  const shouldBatchComposition =
    !commitSequence &&
    (editorCompositionActive ||
      update.view.compositionStarted ||
      pendingEditorComposition !== null);

  if (shouldBatchComposition) {
    if (pendingEditorComposition) {
      pendingEditorComposition.changes =
        pendingEditorComposition.changes.compose(update.changes);
    } else {
      pendingEditorComposition = {
        changes: update.changes,
        beforeText: update.startState.doc.toString(),
        beforeAnchor: update.startState.selection.main.head,
      };
    }
    lastTableCellCommit = null;
    if (!editorCompositionActive && !update.view.compositionStarted) {
      scheduleEditorCompositionFlush();
    }
    return;
  }

  if (commitSequence) {
    pushTableCellCommitUndoFocus(
      update.startState.doc.toString(),
      commitSequence,
    );
  } else {
    const structuralFocus = update.transactions.map(transaction => transaction.annotation(tableStructureUndoFocusAnnotation)).find(Boolean);
    pushPendingHostUndoFocus({
      before: textFingerprint(update.startState.doc.toString()),
      restore: structuralFocus || lastTableCellCommit
        ? { kind: "tableCell", detail: (structuralFocus ?? lastTableCellCommit)! }
        : {
            kind: "editor",
            anchor: update.startState.selection.main.head,
          },
    });
  }
  lastTableCellCommit = null;
  postDocumentChanges(
    update.changes,
    update.startState.doc.toString(),
    update.state.doc.toString(),
    commitSequence,
    update.transactions.some(
      (transaction) =>
        transaction.annotation(markdownTaskChangeAnnotation) === true,
    ),
  );
}

function scheduleEditorCompositionFlush(): void {
  cancelEditorCompositionFlush();
  editorCompositionFlushTimer = window.setTimeout(() => {
    editorCompositionFlushTimer = null;
    if (editorCompositionActive || view.compositionStarted) {
      scheduleEditorCompositionFlush();
      return;
    }
    flushEditorComposition();
    flushPendingEditorCommandsAfterComposition();
  }, 10);
}

function cancelEditorCompositionFlush(): void {
  if (editorCompositionFlushTimer === null) {
    return;
  }
  window.clearTimeout(editorCompositionFlushTimer);
  editorCompositionFlushTimer = null;
}

function flushEditorComposition(): void {
  const deferredHostDocument =
    deferredHostDocumentDuringEditorComposition;
  if (deferredHostDocument) {
    deferredHostDocumentDuringEditorComposition = null;
    pendingEditorComposition = null;
    recordDebug("reapply-host-document-after-canceled-composition", {
      source: deferredHostDocument.source,
      documentLength: deferredHostDocument.text.length,
    });
    setEditorDocument(
      deferredHostDocument.text,
      `${deferredHostDocument.source} after canceled composition`,
      false,
    );
    return;
  }

  const composition = pendingEditorComposition;
  pendingEditorComposition = null;
  if (!composition) {
    return;
  }
  const finalText = view.state.doc.toString();
  const changes = validateOrRebuildEditorCompositionChanges(
    composition,
    finalText,
  );
  if (changes.empty) {
    refreshMarkdownTaskAvailability(view);
    return;
  }
  pushPendingHostUndoFocus({
    before: textFingerprint(composition.beforeText),
    restore: {
      kind: "editor",
      anchor: composition.beforeAnchor,
    },
  });
  postDocumentChanges(changes, composition.beforeText, finalText);
  refreshMarkdownTaskAvailability(view);
}

function flushPendingEditorCommandsAfterComposition(): void {
  if (pendingEditorCommandsAfterComposition.length === 0) {
    return;
  }

  const commands = pendingEditorCommandsAfterComposition.splice(0);
  for (const command of commands) {
    postEditorCommand(command);
  }
}

function validateOrRebuildEditorCompositionChanges(
  composition: PendingEditorComposition,
  finalText: string,
): ChangeSet {
  let composedText: string | null = null;
  try {
    const baseDocument = EditorState.create({
      doc: composition.beforeText,
    }).doc;
    composedText = composition.changes.apply(baseDocument).toString();
  } catch (error) {
    recordDebug("invalid-editor-composition-changes", {
      error: String(error),
      beforeTextLength: composition.beforeText.length,
      finalTextLength: finalText.length,
    });
  }

  if (composedText === finalText) {
    return composition.changes;
  }

  // This is a defensive recovery for an unexpected transaction interleaving.
  // The before snapshot is the host's known base, so a minimal replacement
  // from that snapshot to the final local text remains safe and preserves the
  // single host undo step without sending stale composed coordinates.
  const replacement = computeMinimalTextChange(
    composition.beforeText,
    finalText,
  );
  recordDebug("rebuild-editor-composition-changes", {
    beforeTextLength: composition.beforeText.length,
    composedTextLength: composedText?.length,
    finalTextLength: finalText.length,
    replacementFrom: replacement.from,
    replacementTo: replacement.to,
    replacementInsertLength: replacement.insert.length,
  });
  return ChangeSet.of(replacement, composition.beforeText.length);
}

/**
 * Reconcile an authoritative host document with a source-editor composition.
 * Returning true means the message was completely handled here.
 */
function reconcileEditorCompositionWithHostDocument(
  text: string,
  source: string,
): boolean {
  const composition = pendingEditorComposition;
  const compositionInProgress =
    editorCompositionActive || view.compositionStarted;
  const currentText = view.state.doc.toString();

  if (
    !composition &&
    !compositionInProgress &&
    !deferredHostDocumentDuringEditorComposition
  ) {
    return false;
  }

  if (
    !deferredHostDocumentDuringEditorComposition &&
    composition &&
    text === composition.beforeText
  ) {
    // The host confirms the exact document on which this ChangeSet is based.
    // Keep the provisional candidate visible and publish it after the browser
    // finishes composition, now using the newly received host revision.
    updateStatus(currentText, `${source} confirmed composition base`);
    recordDebug("host-confirmed-editor-composition-base", {
      source,
      editorCompositionActive,
      codeMirrorCompositionStarted: view.compositionStarted,
      beforeTextLength: composition.beforeText.length,
      currentTextLength: currentText.length,
    });
    return true;
  }

  if (
    !deferredHostDocumentDuringEditorComposition &&
    composition &&
    text === currentText
  ) {
    // The host already contains the final candidate. Settle the local batch
    // without posting it a second time, while retaining the focus target for a
    // later host-owned undo.
    cancelEditorCompositionFlush();
    pendingEditorComposition = null;
    pushPendingHostUndoFocus({
      before: textFingerprint(composition.beforeText),
      restore: {
        kind: "editor",
        anchor: composition.beforeAnchor,
      },
    });
    updateStatus(text, `${source} settled composition`);
    recordDebug("host-settled-editor-composition", {
      source,
      editorCompositionActive,
      codeMirrorCompositionStarted: view.compositionStarted,
      documentLength: text.length,
    });
    if (!compositionInProgress) {
      flushPendingEditorCommandsAfterComposition();
    }
    return true;
  }

  if (
    !deferredHostDocumentDuringEditorComposition &&
    !composition &&
    text === currentText
  ) {
    // A no-op host message during composition does not invalidate the browser's
    // in-progress range. Let the ordinary host path update status and return.
    return false;
  }

  // The host moved to a different document while this batch still referenced
  // its old base. The host is authoritative: cancel the batch immediately. Do
  // not dispatch into CodeMirror while Chromium still owns the composition --
  // that can strand CodeMirror in its composing state. Instead, retain the
  // latest authoritative text, suppress trailing candidate updates, and apply
  // the host document only after compositionend.
  cancelEditorCompositionFlush();
  pendingEditorComposition = null;
  lastTableCellCommit = null;
  deferredHostDocumentDuringEditorComposition = compositionInProgress
    ? { text, source }
    : null;
  recordDebug("cancel-editor-composition-for-host-document", {
    source,
    editorCompositionActive,
    codeMirrorCompositionStarted: view.compositionStarted,
    beforeTextLength: composition?.beforeText.length,
    currentTextLength: currentText.length,
    hostTextLength: text.length,
    deferredReplay: compositionInProgress,
  });
  if (compositionInProgress) {
    scheduleEditorCompositionFlush();
  } else {
    setEditorDocument(text, source);
    flushPendingEditorCommandsAfterComposition();
  }
  return true;
}

function postDocumentChanges(
  changes: ChangeSet,
  beforeText: string,
  text: string,
  commitSequence?: TableCellCommitSequence,
  markdownTaskToggle = false,
): void {
  const documentChanges: DocumentChangeMessage[] = [];
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    documentChanges.push({
      from,
      to,
      text: inserted.toString(),
    });
  });
  const changeId = nextWebviewChangeId++;
  recordDebug("post-change", {
    changeId,
    baseRevision: hostRevision,
    changes: documentChanges,
    changeGroups: commitSequence?.steps.map((step) => [step.change]),
  });
  pendingWebviewEchoes.push({ id: changeId, text });
  if (pendingWebviewEchoes.length > 100) {
    pendingWebviewEchoes.splice(0, pendingWebviewEchoes.length - 100);
  }
  postMutationToHost({
    type: "change",
    changeId,
    text,
    beforeText,
    changes: documentChanges,
    changeGroups: commitSequence?.steps.map((step) => [step.change]),
    baseRevision: hostRevision,
    sourceAction: markdownTaskToggle ? "markdownTaskToggle" : undefined,
  });
}

function installCursorDebugListeners(root: HTMLElement): void {
  for (const eventName of [
    "focusin",
    "focusout",
    "mousedown",
    "mouseup",
    "click",
    "keydown",
  ]) {
    root.addEventListener(
      eventName,
      (event) => {
        recordDebug(`dom-${event.type}`, {
          target: summarizeTarget(event.target),
          relatedTarget:
            "relatedTarget" in event
              ? summarizeTarget((event as FocusEvent).relatedTarget)
              : null,
          key: event instanceof KeyboardEvent ? event.key : undefined,
          selection: summarizeDomSelection(),
          editorSelection: view ? summarizeEditorSelection(view) : null,
          activeElement: summarizeTarget(document.activeElement),
        });
      },
      true,
    );
  }

  document.addEventListener("selectionchange", () => {
    if (!root.contains(document.activeElement)) {
      return;
    }

    recordDebug("dom-selectionchange", {
      selection: summarizeDomSelection(),
      editorSelection: view ? summarizeEditorSelection(view) : null,
      activeElement: summarizeTarget(document.activeElement),
    });
  });

  root.addEventListener(TABLE_INTEGRITY_EVENT, (event) => {
    recordDebug("table-integrity-refusal", {
      detail: event instanceof CustomEvent ? event.detail : null,
      activeElement: summarizeTarget(document.activeElement),
    });
  });

  root.addEventListener(TABLE_CELL_COMMIT_EVENT, (event) => {
    if (event instanceof CustomEvent && isTableCellCommitDetail(event.detail)) {
      lastTableCellCommit = event.detail;
    }
    recordDebug("table-cell-commit", {
      detail: event instanceof CustomEvent ? event.detail : null,
      selection: summarizeDomSelection(),
      editorSelection: view ? summarizeEditorSelection(view) : null,
      activeElement: summarizeTarget(document.activeElement),
    });
  });
}

function focusTableCellAfterRender(detail: TableCellCommitDetail, mayScroll = true): void {
  const generation = tableCellFocusGeneration;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (generation !== tableCellFocusGeneration) {
        return;
      }
      // The find box, or text being composed, took the keyboard meanwhile.
      const active = document.activeElement;
      if (editorCompositionActive || view.composing || (active && active !== document.body && !view.dom.contains(active))) {
        return;
      }
      // Only the same table's cell is a valid target. Falling back to "any
      // table with this row/column" would put the caret, and the next
      // keystroke, into an unrelated table.
      const selector = [
        `${TABLE_CELL_SELECTOR}[data-table-from="${detail.tableFrom}"]`,
        `[data-row-kind="${cssEscapeAttribute(detail.rowKind)}"]`,
        `[data-row-index="${detail.rowIndex}"]`,
        `[data-column="${detail.column}"]`,
      ].join("");
      const cell = view.dom.querySelector<HTMLElement>(selector);
      if (!cell) {
        // Far from the viewport the table is not drawn. Bring it in and look
        // once more; the caret returns to the cell that was undone.
        if (mayScroll && detail.from <= view.state.doc.length) {
          view.dispatch({ effects: EditorView.scrollIntoView(detail.from, { y: "center" }) });
          focusTableCellAfterRender(detail, false);
        }
        return;
      }

      cell.focus({ preventScroll: true });
      cell.scrollIntoView({ block: "nearest", inline: "nearest" });
      setCellCaretOffset(cell, detail.restoreCaretOffset);
    });
  });
}

function cssEscapeAttribute(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function recordDebug(event: string, details: Record<string, unknown>): void {
  const debugEvent: DebugEvent = {
    event,
    details,
    timestamp: Date.now(),
  };
  window.__MLRT_DEBUG_EVENTS__ = window.__MLRT_DEBUG_EVENTS__ ?? [];
  window.__MLRT_DEBUG_EVENTS__.push(debugEvent);
  if (window.__MLRT_DEBUG_EVENTS__.length > 500) {
    window.__MLRT_DEBUG_EVENTS__.splice(
      0,
      window.__MLRT_DEBUG_EVENTS__.length - 500,
    );
  }

  if (debugEnabled) {
    vscode.postMessage({
      type: "debug",
      event,
      details,
    });
  }
}

function summarizeEditorSelection(
  editorView: EditorView,
): Record<string, unknown> {
  return {
    ranges: editorView.state.selection.ranges.map((range) => ({
      from: range.from,
      to: range.to,
      empty: range.empty,
    })),
  };
}

function summarizeDomSelection(): Record<string, unknown> | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return null;
  }

  return {
    anchor: summarizeNodePosition(selection.anchorNode, selection.anchorOffset),
    focus: summarizeNodePosition(selection.focusNode, selection.focusOffset),
    textLength: selection.toString().length,
    collapsed: selection.isCollapsed,
  };
}

function summarizeNodePosition(
  node: Node | null,
  offset: number,
): Record<string, unknown> | null {
  if (!node) {
    return null;
  }

  const element =
    node instanceof HTMLElement ? node : (node.parentElement ?? undefined);
  return {
    target: summarizeTarget(element ?? node),
    offset,
  };
}

function summarizeTarget(
  target: EventTarget | null,
): Record<string, unknown> | null {
  if (!(target instanceof Element)) {
    return null;
  }

  return {
    tag: target.tagName.toLowerCase(),
    className: target.className,
    text: target.textContent?.slice(0, 80) ?? "",
    rowKind: target.getAttribute("data-row-kind"),
    rowIndex: target.getAttribute("data-row-index"),
    column: target.getAttribute("data-column"),
    tableFrom: target.getAttribute("data-table-from"),
  };
}

function renderStartupError(error: unknown): HTMLElement {
  const wrapper = document.createElement("pre");
  wrapper.style.padding = "1rem";
  wrapper.style.whiteSpace = "pre-wrap";
  wrapper.style.color = "var(--vscode-errorForeground)";
  wrapper.textContent =
    error instanceof Error
      ? `Markdown live editor failed to start:\n${error.message}\n${error.stack ?? ""}`
      : `Markdown live editor failed to start:\n${String(error)}`;
  return wrapper;
}

function isHostSetDocumentMessage(
  message: unknown,
): message is HostSetDocumentMessage {
  return (
    Boolean(message) &&
    typeof message === "object" &&
    (message as Record<string, unknown>).type === "setDocument" &&
    typeof (message as Record<string, unknown>).text === "string" &&
    typeof (message as Record<string, unknown>).revision === "number"
  );
}

function isHostSetEditorOptionsMessage(
  message: unknown,
): message is HostSetEditorOptionsMessage {
  if (!message || typeof message !== "object") {
    return false;
  }
  const record = message as Record<string, unknown>;
  return (
    record.type === "setEditorOptions" && isEditorOptions(record.editorOptions)
  );
}

function isHostMarkdownTaskCommandMessage(
  message: unknown,
): message is HostMarkdownTaskCommandMessage {
  if (!message || typeof message !== "object") {
    return false;
  }
  const record = message as Record<string, unknown>;
  return (
    record.type === "markdownTaskCommand" &&
    (record.action === "toggle" || record.action === "focus")
  );
}

function isEditorOptions(value: unknown): value is EditorOptions {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  const markdownRendering = record.markdownRendering;
  return (
    (markdownRendering === undefined || isMarkdownRenderingOptions(markdownRendering)) &&
    (record.lineHighlight === undefined || typeof record.lineHighlight === "boolean") &&
    (record.occurrenceHighlight === undefined || typeof record.occurrenceHighlight === "boolean") &&
    (record.tableResizeDelay === undefined || typeof record.tableResizeDelay === "number") &&
    typeof record.lineWrapping === "boolean" &&
    typeof record.scrollBeyondLastLine === "boolean" &&
    typeof record.clipboardDocumentToken === "string" &&
    record.clipboardDocumentToken.length > 0 &&
    (record.defaultCopyMode === "smart" ||
      record.defaultCopyMode === "rich" ||
      record.defaultCopyMode === "plain" ||
      record.defaultCopyMode === "markdown") &&
    (record.defaultPasteMode === "auto" ||
      record.defaultPasteMode === "rich" ||
      record.defaultPasteMode === "plain" ||
      record.defaultPasteMode === "markdown") &&
    normalizeTableNavigationModifierKey(record.tableNavigationModifierKey) ===
      record.tableNavigationModifierKey
  );
}

function isMarkdownRenderingOptions(
  value: unknown,
): value is EditorOptions["markdownRendering"] {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.enabled === "boolean" &&
    (record.showHeadingMarkers === undefined || typeof record.showHeadingMarkers === "boolean") &&
    typeof record.screenReaderOptimized === "boolean" &&
    typeof record.readOnly === "boolean" &&
    (record.refusesEdits === undefined || typeof record.refusesEdits === "boolean")
  );
}

function isTableCellCommitDetail(
  detail: unknown,
): detail is TableCellCommitDetail {
  if (!detail || typeof detail !== "object") {
    return false;
  }

  const record = detail as Record<string, unknown>;
  return (
    typeof record.tableFrom === "number" &&
    typeof record.rowKind === "string" &&
    typeof record.rowIndex === "number" &&
    typeof record.column === "number" &&
    typeof record.from === "number" &&
    typeof record.to === "number" &&
    typeof record.restoreCaretOffset === "number"
  );
}
