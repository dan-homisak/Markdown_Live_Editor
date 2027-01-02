import { TableShortcuts, DEFAULT_TABLE_SHORTCUTS } from "../shared/keyboardBinding";
import { history } from "@codemirror/commands";
import { Compartment, Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  lineNumbers,
} from "@codemirror/view";
import {
  createTableSourceChangeFilter,
  createTableSourceSelectionGuard,
} from "../shared/tableSourceProtection";
import {
  TableNavigationModifierKey,
} from "../shared/tableKeyboardNavigation";
import { createEditorGeometrySync } from "./editorGeometrySync";
import { createEditorScopeRegistration } from "./editorScope";
import { createEditorTheme } from "./editorTheme";
import { createRowMetrics } from "./rowMetrics";
import {
  createMarkdownRenderingExtensions,
  markdownRenderingCompartment,
  MarkdownRenderingOptions,
} from "./markdown/markdownRendering";
import { createDocumentSelectionInputHandler } from "./documentClipboard";
import { createDocumentSelectionDecorations } from "./documentSelectionDecorations";
import { TABLE_CELL_SELECTOR } from "./table/cellSelection";
import { createTableBoundaryArrowNavigation } from "./tableBoundaryNavigation";
import { createTypedTables } from "./tableCreation";
import { createTableBoundaryInputHandler } from "./tableBoundaryInput";
import { createTableCellFocusClassSync } from "./tableCellFocus";
import { createTableDecorations } from "./tableDecorations";
import { createTableHeightEstimateMetrics } from "./table/tableHeightEstimate";
import { createOccurrenceHighlight, occurrenceHighlightCompartment } from "./occurrenceHighlight";
import { createProofing, ProofingConfig } from "./proofing/proofing";
import { createFindExtension, FindConfig } from "./find/find";
import { createMultiCursorExtension, MultiCursorConfig } from "./multiCursor";
import {
  createTableNavigationKeyTracker,
  tableNavigationModifierCompartment,
  tableNavigationModifierFacet,
  tableShortcutsFacet,
} from "./tableNavigation";

export interface LiveEditorOptions {
  lineWrapping: boolean;
  lineHighlight?: boolean;
  occurrenceHighlight?: boolean;
  /** VS Code's `editor.renderWhitespace`; anything but "none" dots selected whitespace. */
  renderWhitespace?: string;
  roundedSelection?: boolean;
  tableNavigationModifierKey: TableNavigationModifierKey;
  tableShortcuts?: TableShortcuts;
  markdownRendering?: MarkdownRenderingOptions;
  /** Find and replace; left out, the editor has none. */
  find?: FindConfig;
  multiCursor?: MultiCursorConfig;
  /** Spelling and grammar; left out, the editor has none. */
  proofing?: ProofingConfig;
}

export const lineWrappingCompartment = new Compartment();
export const lineHighlightCompartment = new Compartment();
export const proofingCompartment = new Compartment();

export function createLineHighlightAttributes(enabled: boolean): Extension {
  return EditorView.editorAttributes.of({
    class: enabled ? "mlrt-line-highlight-enabled" : "",
  });
}

/**
 * Assembles the complete CodeMirror extension set for the live markdown
 * editor:
 *
 * - VS Code-parity theme, line numbers, and active-line highlighting,
 * - rendered table widgets with source-line hiding and gutter suppression,
 * - protection that keeps the cursor and direct edits out of hidden table
 *   source (cell edits go through annotated transactions instead),
 * - geometry sync for table wrapping width and gutter alignment,
 * - arrow-key navigation across the source/table boundary.
 */
export function createLiveEditorExtensions(
  options: LiveEditorOptions,
): Extension[] {
  const tableHeightEstimateMetrics = createTableHeightEstimateMetrics();
  return [
    // Keep CodeMirror history mapping available; the webview command bridge
    // routes undo/redo through the authoritative VS Code document history.
    history(),
    createMultiCursorExtension(options.multiCursor),
    createEditorTheme(),
    createRowMetrics(),
    lineHighlightCompartment.of(createLineHighlightAttributes(options.lineHighlight ?? false)),
    occurrenceHighlightCompartment.of(createOccurrenceHighlight(options.occurrenceHighlight ?? true)),
    createTableBoundaryArrowNavigation(),
    createTableBoundaryInputHandler(),
    createTypedTables(),
    createDocumentSelectionInputHandler(),
    drawSelection(),
    createDocumentSelectionDecorations((options.renderWhitespace ?? "selection") !== "none", options.roundedSelection ?? true),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    lineNumbers(),
    createEditorGeometrySync(tableHeightEstimateMetrics),
    createTableCellFocusClassSync(),
    createEditorScopeRegistration(),
    createTableNavigationKeyTracker(),
    createTableSourceChangeFilter(),
    createTableSourceSelectionGuard({
      tableCellSelector: TABLE_CELL_SELECTOR,
    }),
    markdownRenderingCompartment.of(createMarkdownRenderingExtensions(
      options.markdownRendering ?? { enabled: true, screenReaderOptimized: false, readOnly: false },
    )),
    lineWrappingCompartment.of(
      options.lineWrapping ? EditorView.lineWrapping : [],
    ),
    tableNavigationModifierCompartment.of(
      [tableNavigationModifierFacet.of(options.tableNavigationModifierKey),
        tableShortcutsFacet.of(options.tableShortcuts ?? DEFAULT_TABLE_SHORTCUTS)],
    ),
    createTableDecorations(tableHeightEstimateMetrics),
    options.find ? createFindExtension(options.find) : [],
    proofingCompartment.of(options.proofing ? createProofing(options.proofing) : []),
  ];
}
