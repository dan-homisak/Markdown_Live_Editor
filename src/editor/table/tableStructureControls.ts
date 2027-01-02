import { EditorView } from "@codemirror/view";
import { MIN_COLUMN_WIDTH_CH } from "../../shared/tableColumnSizing";
import { tableMoveShortcut } from "../../shared/keyboardBinding";
import {
  CellAlignment,
  ParsedTable,
  TableCellSourceEdit,
} from "../../shared/tableModel";
import { sortedTableRowOrder, TableSortDirection } from "../../shared/tableSort";
import {
  duplicateTableRowsEdit,
  insertTableColumnEdit,
  insertTableRowEdit,
  setTableColumnAlignmentEdit,
} from "../../shared/tableStructureEdits";
import { focusCellAtEnd, TABLE_CELL_SELECTOR } from "./cellSelection";
import { measureChWidth } from "./tableLayout";
import {
  findTableWidgetById,
  getRenderedTableModel,
  getTableWidgetId,
  getTableWidgetTable,
  tableBodyRows,
} from "./tableWidgetState";
import { refuseTableEdit } from "./tableSourceWrite";
import { clearTableRangeSelection, getTableRangeSelection, selectTableColumn, selectTableRow, selectionCells, selectionRectangle, setTableRangeSelection, toggleTableSelection } from "./tableRangeSelection";
import { deleteTableSelection } from "./tableDeletion";
import { applyTableMutation } from "./tableMutation";
import { insertCopiedRows } from "./tableClipboard";
import { bindTableHandleDrag } from "./tableReorderDrag";
import { addTableRows, canDragTable, firstReorderIndex, moveTableBlock, moveTableByKey, reorderCount, reorderTable, structureBlock } from "./tableReordering";
import { TableAxis } from "./tableReorderMotion";
import { isTableNavigationModifierHeld, tableNavigationModifierFacet, tableShortcutsFacet } from "../tableNavigation";
import { announceEditorStatus } from "../editorStatus";
import { tableEditorScope } from "../editorScope";
import { tableStructureSelection } from "../../shared/tableDeletion";
import { inspectTableCellSet, rectangleCells, selectedCellsBounds } from "../../shared/tableSelectionSet";

/**
 * Notion-style, proximity-driven structure controls for a rendered table.
 *
 * Instead of decorating every row and column, exactly one column indicator
 * (top border) and one row indicator (left border) follow the pointer:
 *
 * - hovering a cell marks its column and row with a short hairline that sits
 *   ON the table border (no reserved space),
 * - moving the pointer toward the border grows the hairline into a small
 *   three-dot handle that opens the flyout menu and, dragged, moves its row or
 *   column (see `tableReorderDrag.ts`),
 * - while a cell is focused, its column and row keep accent hairlines even
 *   when the pointer is elsewhere; pointer-driven indicators appear alongside
 *   when the pointer targets a different column or row,
 * Indicator length uses the width a freshly inserted (empty) column would
 * get, so on a minimum-width column the indicator spans the full column and
 * on wider columns it stays a compact centered mark.
 *
 * The controls are a pure overlay: they never affect table layout, and each
 * action resolves the table fresh from the current document, computes a
 * source edit via the pure functions in `shared/tableStructureEdits`, and
 * dispatches it as one annotated transaction. The resulting reparse rebuilds
 * the widget (and these controls) from the new table shape.
 */

const CONTROLS_OPEN_CLASS = "mlrt-table-controls-open";
const INDICATOR_ACTIVE_CLASS = "mlrt-table-indicator-active";

/** Hairline thickness: just past the 1px cell border, enough to read. */
const HAIRLINE_THICKNESS = 3;
/** Thickness of the grown three-dot handle. */
const DOT_THICKNESS = 13;
/** Depth inside the table edge where the hairline grows into the handle. */
const EDGE_GROW_ZONE = 22;
/** The same for the column handle when it has to stand over the header. */
const CROWDED_GROW_ZONE = 6;
/** Reach outside the table edge that still counts as approaching it. */
const EDGE_APPROACH_ZONE = 26;
const MIN_INDICATOR_LENGTH = 12;

/**
 * Last pointer position over any live editor, shared across widget
 * instances so a rebuilt widget (after a structural edit) can restore its
 * proximity state without waiting for the next pointer move. This is what
 * lets the append rails survive consecutive clicks.
 */
let lastPointerPosition: { x: number; y: number } | null = null;

type IndicatorState = "line" | "dots";

interface StructureControlsOptions {
  wrapper: HTMLElement;
  view: EditorView;
  tableScroll: HTMLElement;
  tableElement: HTMLTableElement;
}

interface StructureMenuEntry {
  icon: StructureMenuIcon;
  label: string;
  action: string;
  disabled?: boolean;
  apply: (event?: MouseEvent) => void;
}

/** Entries that exclude each other, as buttons in one row behind what they set. */
interface StructureMenuChoice {
  label: string;
  choices: (StructureMenuEntry & { chosen: boolean })[];
}

type StructureMenuItem = StructureMenuEntry | StructureMenuChoice | "separator";

type StructureMenuIcon =
  | "select"
  | "insert-column-left"
  | "insert-column-right"
  | "insert-row-above"
  | "insert-row-below"
  | "move-up"
  | "move-down"
  | "move-left"
  | "move-right"
  | "duplicate"
  | "paste-rows"
  | "align-left"
  | "align-center"
  | "align-right"
  | "sort-ascending"
  | "sort-descending"
  | "delete";

interface StructureFocusTarget {
  rowKind: "header" | "body";
  rowIndex: number;
  column: number;
}

interface RenderedRowRef {
  element: HTMLTableRowElement;
  rowKind: "header" | "body";
  rowIndex: number;
}

export function bindTableStructureControls(
  options: StructureControlsOptions,
): () => void {
  const { wrapper, view, tableScroll, tableElement } = options;
  const doc = wrapper.ownerDocument;
  const scope = tableEditorScope(wrapper);

  const layer = doc.createElement("div");
  layer.className = "mlrt-table-controls-layer";
  layer.contentEditable = "false";

  let menu: HTMLElement | null = null;
  let menuAnchor: HTMLElement | null = null;
  let pendingFrame = 0;
  let indicatorColumn: number | null = null;
  let indicatorRow: RenderedRowRef | null = null;
  let minRowIndicatorLengthPx = 0;

  /**
   * The table as currently rendered, for dimensions and selection only. Every
   * edit below re-resolves the authoritative table with `getTableWidgetTable`.
   */
  const currentTable = (): ParsedTable =>
    getTableWidgetTable(wrapper) ?? getRenderedTableModel(wrapper)!;

  const applyStructureEdit = (
    makeEdit: (current: ParsedTable) => TableCellSourceEdit | null,
    makeFocusTarget: (current: ParsedTable) => StructureFocusTarget | null,
    /** A cell that the edit leaves in place, and whose caret stays. */
    keep: HTMLElement | null = null,
  ): void => {
    closeMenu();
    const current = getTableWidgetTable(wrapper);
    if (!current) {
      refuseTableEdit(view, "the table changed before the structure edit could be applied");
      return;
    }
    const edit = makeEdit(current);
    if (!edit) {
      return;
    }

    const focusTarget = makeFocusTarget(current);
    const tableId = getTableWidgetId(wrapper);
    applyTableMutation(view, current, edit, () => {
      if (focusTarget) focusCellAfterStructureEdit(view, wrapper, tableId, focusTarget);
      else if (!keep?.isConnected) view.focus();
    });
  };

  const deletionEntry = (kind: "rows" | "columns", index: number): StructureMenuEntry => {
    const current = currentTable();
    const selection = getTableRangeSelection(scope);
    let rectangle = tableStructureSelection(current, kind, index,
      selection?.wrapper === wrapper ? { rectangle: selectionRectangle(selection), kind: selection.kind } : undefined);
    let cells = rectangleCells(rectangle);
    if (selection?.wrapper === wrapper && selection.cells) {
      const info = inspectTableCellSet(current, selectionCells(selection));
      const axes = kind === "rows" ? info.fullRows : info.fullColumns;
      rectangle = kind === "rows" ? { top: index, bottom: index, left: 0, right: current.columnCount - 1 }
        : { top: 0, bottom: current.body.length, left: index, right: index };
      cells = rectangleCells(rectangle);
      if (axes.includes(index)) {
        cells = axes.flatMap(axis => rectangleCells(kind === "rows"
          ? { top: axis, bottom: axis, left: 0, right: current.columnCount - 1 }
          : { top: 0, bottom: current.body.length, left: axis, right: axis }));
        rectangle = selectedCellsBounds(cells);
      }
    }
    const count = new Set(cells.map(cell => kind === "rows" ? cell.row : cell.column)).size;
    const source = view.state.doc.sliceString(current.from, current.to);
    return {
      icon: "delete",
      label: count === 1 ? `Delete ${kind === "rows" ? "row" : "column"}` : `Delete ${count} selected ${kind}`,
      action: kind === "rows" ? "delete-row" : "delete-column",
      apply: () => {
        const latest = getTableWidgetTable(wrapper);
        closeMenu();
        // The menu describes the table as it was when opened; a menu left open
        // across an edit must not act on a different shape.
        if (latest && view.state.doc.sliceString(latest.from, latest.to) === source) {
          deleteTableSelection(view, wrapper, rectangle, kind, "remove", cells);
        } else {
          refuseTableEdit(view, "the table changed while its menu was open");
        }
      },
    };
  };

  const closeMenu = (): void => {
    if (!menu) {
      return;
    }
    menu.remove();
    menu = null;
    menuAnchor?.classList.remove(INDICATOR_ACTIVE_CLASS);
    menuAnchor = null;
    wrapper.classList.remove(CONTROLS_OPEN_CLASS);
    doc.removeEventListener("pointerdown", onDocumentPointerDown, true);
    doc.removeEventListener("keydown", onDocumentKeyDown, true);
    scheduleUpdate();
  };

  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (
      menu &&
      event.target instanceof Node &&
      !menu.contains(event.target) &&
      event.target !== menuAnchor &&
      !(menuAnchor?.contains(event.target) ?? false)
    ) {
      closeMenu();
    }
  };

  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeMenu();
    }
  };

  let menuSource: string | null = null;
  const currentSource = (): string | null => {
    const table = getTableWidgetTable(wrapper);
    return table ? view.state.doc.sliceString(table.from, table.to) : null;
  };

  const menuButton = (entry: StructureMenuEntry): HTMLButtonElement => {
    const item = doc.createElement("button");
    item.type = "button";
    item.dataset.action = entry.action;
    // Selecting is all there is to do in a document that cannot be changed.
    item.disabled = entry.disabled === true || (view.state.readOnly && entry.icon !== "select");
    item.append(createStructureMenuIcon(doc, entry.icon));
    item.addEventListener("mousedown", preventFocusSteal);
    item.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      // The menu is about the row or column it was opened on, which may be another one by now.
      if (entry.icon !== "select" && currentSource() !== menuSource) {
        closeMenu();
        refuseTableEdit(view, "the table changed while its menu was open");
        return;
      }
      entry.apply(event);
    });
    return item;
  };

  const openMenu = (
    anchor: HTMLElement,
    items: StructureMenuItem[],
  ): void => {
    closeMenu();
    menuSource = currentSource();
    menu = doc.createElement("div");
    menu.className = "mlrt-table-structure-menu";
    menu.setAttribute("role", "menu");
    for (const entry of items) {
      if (entry === "separator") {
        const separator = doc.createElement("div");
        separator.className = "mlrt-table-structure-menu-separator";
        separator.setAttribute("role", "separator");
        menu.append(separator);
        continue;
      }
      const label = doc.createElement("span");
      label.className = "mlrt-table-structure-menu-label";
      label.textContent = entry.label;
      if ("choices" in entry) {
        const row = doc.createElement("div");
        row.className = "mlrt-table-structure-menu-choices";
        row.setAttribute("role", "group");
        row.setAttribute("aria-label", entry.label);
        row.append(label);
        for (const choice of entry.choices) {
          const button = menuButton(choice);
          button.className = "mlrt-table-structure-menu-choice";
          button.title = choice.label;
          button.setAttribute("role", "menuitemradio");
          button.setAttribute("aria-label", choice.label);
          button.setAttribute("aria-checked", String(choice.chosen));
          row.append(button);
        }
        menu.append(row);
        continue;
      }
      const item = menuButton(entry);
      item.className = "mlrt-table-structure-menu-item";
      item.setAttribute("role", "menuitem");
      item.append(label);
      menu.append(item);
    }

    menuAnchor = anchor;
    anchor.classList.add(INDICATOR_ACTIVE_CLASS);
    wrapper.classList.add(CONTROLS_OPEN_CLASS);
    wrapper.append(menu);
    positionMenu(anchor);
    doc.addEventListener("pointerdown", onDocumentPointerDown, true);
    doc.addEventListener("keydown", onDocumentKeyDown, true);
  };

  const positionMenu = (anchor: HTMLElement): void => {
    if (!menu) {
      return;
    }

    const wrapperRect = wrapper.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const menuWidth = menu.offsetWidth;
    const isColumnAnchor = anchor.classList.contains(
      "mlrt-table-col-indicator",
    );
    let left: number;
    let top: number;
    if (isColumnAnchor) {
      left = anchorRect.left - wrapperRect.left;
      top = anchorRect.bottom - wrapperRect.top + 3;
    } else {
      left = anchorRect.right - wrapperRect.left + 3;
      top = anchorRect.top - wrapperRect.top;
    }

    const maxLeft = wrapperRect.width - menuWidth - 2;
    menu.style.left = `${Math.max(Math.min(left, maxLeft), -DOT_THICKNESS)}px`;
    // At the foot of the window the menu goes up as far as it has to, and never past the top.
    const visible = view.scrollDOM.getBoundingClientRect();
    const lowest = visible.bottom - 4 - menu.offsetHeight - wrapperRect.top;
    menu.style.top = `${Math.max(Math.min(top, lowest), visible.top + 4 - wrapperRect.top)}px`;
  };

  const blockLabel = (verb: string, axis: TableAxis, count: number, where = ""): string =>
    `${verb} ${count === 1 ? axis.slice(0, -1) : `${count} ${axis}`}${where && ` ${where}`}`;

  const moveEntries = (axis: TableAxis, index: number): StructureMenuEntry[] => {
    const table = currentTable(), block = structureBlock(wrapper, table, axis, index);
    const entry = (direction: -1 | 1, where: "up" | "down" | "left" | "right"): StructureMenuEntry => ({
      icon: `move-${where}`,
      label: blockLabel("Move", axis, block.last - block.first + 1, where),
      action: `move-${axis.slice(0, -1)}-${where}`,
      disabled: direction < 0 ? block.first <= firstReorderIndex(axis)
        : block.first < firstReorderIndex(axis) || block.last >= reorderCount(table, axis) - 1,
      apply: () => {
        closeMenu();
        moveTableBlock(view, wrapper, axis, block, block.first + direction);
      },
    });
    return axis === "rows" ? [entry(-1, "up"), entry(1, "down")] : [entry(-1, "left"), entry(1, "right")];
  };

  const alignmentChoice = (column: number): StructureMenuChoice => {
    const table = currentTable(), { first, last } = structureBlock(wrapper, table, "columns", column);
    const now = table.alignments.slice(first, last + 1);
    return {
      label: blockLabel("Align", "columns", last - first + 1),
      choices: (["left", "center", "right"] as const satisfies readonly CellAlignment[]).map(alignment => ({
        icon: `align-${alignment}` as const,
        label: `Align ${alignment}`,
        action: `align-${alignment}`,
        chosen: now.every(each => each === alignment),
        apply: () => {
          const active = findFocusedCell(doc, wrapper);
          applyStructureEdit(
            current => setTableColumnAlignmentEdit(current, first, last, alignment),
            () => active ? null : { rowKind: "header", rowIndex: 0, column },
            active,
          );
        },
      })),
    };
  };

  const sortEntries = (column: number): StructureMenuEntry[] => (["ascending", "descending"] as const).map(direction => ({
    icon: `sort-${direction}` as const,
    label: `Sort ${direction}`,
    action: `sort-${direction}`,
    disabled: currentTable().body.length < 2,
    apply: () => {
      closeMenu();
      sortByColumn(column, direction);
    },
  }));

  const sortByColumn = (column: number, direction: TableSortDirection): void => {
    const table = getTableWidgetTable(wrapper);
    if (!table) {
      refuseTableEdit(view, "the table changed before it could be sorted");
      return;
    }
    const order = sortedTableRowOrder(table, column, direction);
    if (order.every((old, place) => old === place)) {
      announceEditorStatus(doc, `The rows are already sorted ${direction}.`);
      return;
    }
    reorderTable(view, wrapper, "rows", order, { focus: { row: 0, column } });
  };

  const rowCopyEntries = (row: number): StructureMenuEntry[] => {
    const { first, last } = structureBlock(wrapper, currentTable(), "rows", row), count = last - first + 1;
    return [
      {
        icon: "duplicate",
        label: blockLabel("Duplicate", "rows", count),
        action: "duplicate-row",
        apply: () => {
          closeMenu();
          const current = getTableWidgetTable(wrapper), edit = current && duplicateTableRowsEdit(current, first, last);
          if (!edit) {
            refuseTableEdit(view, "the table changed before the structure edit could be applied");
            return;
          }
          clearTableRangeSelection(scope);
          addTableRows(view, wrapper, current, edit, { first: last + 1, count }, target =>
            focusCellAfterStructureEdit(view, target, undefined, { rowKind: "body", rowIndex: last, column: 0 }));
        },
      },
      {
        icon: "paste-rows",
        label: "Insert copied rows below",
        action: "insert-copied-rows",
        apply: () => {
          closeMenu();
          const current = currentTable();
          // The paste that follows when the clipboard cannot be read here needs a place to go to.
          setTableRangeSelection(wrapper, current.from, { row: first, column: 0 }, { row: last, column: current.columnCount - 1 }, true, "rows");
          void insertCopiedRows(wrapper, view, { below: last, left: 0 });
        },
      },
    ];
  };

  const openColumnMenu = (anchor: HTMLElement, column: number): void => {
    openMenu(anchor, [
      {
        icon: "select",
        label: "Select column",
        action: "select-column",
        apply: (event) => {
          const current = currentTable();
          closeMenu();
          selectTableColumn(
            wrapper,
            current.from,
            column,
            current.body.length + 1,
            Boolean(event?.ctrlKey || event?.metaKey),
          );
        },
      },
      "separator",
      {
        icon: "insert-column-left",
        label: "Insert column left",
        action: "insert-column-left",
        apply: () =>
          applyStructureEdit(
            (current) => insertTableColumnEdit(current, column),
            () => ({ rowKind: "header", rowIndex: 0, column }),
          ),
      },
      {
        icon: "insert-column-right",
        label: "Insert column right",
        action: "insert-column-right",
        apply: () =>
          applyStructureEdit(
            (current) => insertTableColumnEdit(current, column + 1),
            () => ({ rowKind: "header", rowIndex: 0, column: column + 1 }),
          ),
      },
      ...moveEntries("columns", column),
      "separator",
      alignmentChoice(column),
      ...sortEntries(column),
      "separator",
      deletionEntry("columns", column),
    ]);
  };

  const openRowMenu = (
    anchor: HTMLElement,
    rowKind: "header" | "body",
    rowIndex: number,
  ): void => {
    if (rowKind === "header") {
      openMenu(anchor, [
        {
          icon: "select",
          label: "Select row",
          action: "select-row",
          apply: (event) => {
            const current = currentTable();
            closeMenu();
            selectTableRow(wrapper, current.from, 0, current.columnCount, Boolean(event?.ctrlKey || event?.metaKey));
          },
        },
        "separator",
        {
          icon: "insert-row-below",
          label: "Insert row below",
          action: "insert-row-below",
          apply: () =>
            applyStructureEdit(
              (current) => insertTableRowEdit(current, 0),
              () => ({ rowKind: "body", rowIndex: 0, column: 0 }),
            ),
        },
        "separator",
        ...rowCopyEntries(0),
        "separator",
        deletionEntry("rows", 0),
      ]);
      return;
    }

    openMenu(anchor, [
      {
        icon: "select",
        label: "Select row",
        action: "select-row",
        apply: (event) => {
          const current = currentTable();
          closeMenu();
          selectTableRow(
            wrapper,
            current.from,
            rowIndex + 1,
            current.columnCount,
            Boolean(event?.ctrlKey || event?.metaKey),
          );
        },
      },
      "separator",
      {
        icon: "insert-row-above",
        label: "Insert row above",
        action: "insert-row-above",
        apply: () =>
          applyStructureEdit(
            (current) => insertTableRowEdit(current, rowIndex),
            () => ({ rowKind: "body", rowIndex, column: 0 }),
          ),
      },
      {
        icon: "insert-row-below",
        label: "Insert row below",
        action: "insert-row-below",
        apply: () =>
          applyStructureEdit(
            (current) => insertTableRowEdit(current, rowIndex + 1),
            () => ({ rowKind: "body", rowIndex: rowIndex + 1, column: 0 }),
          ),
      },
      ...moveEntries("rows", rowIndex + 1),
      "separator",
      ...rowCopyEntries(rowIndex + 1),
      "separator",
      deletionEntry("rows", rowIndex + 1),
    ]);
  };

  const columnIndicator = createIndicatorButton(
    doc,
    "mlrt-table-col-indicator",
  );
  columnIndicator.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (indicatorColumn === null) {
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      closeMenu();
      toggleTableSelection(wrapper, currentTable(), { row: 0, column: indicatorColumn }, "columns");
      return;
    }
    if (menuAnchor === columnIndicator) {
      closeMenu();
      return;
    }
    openColumnMenu(columnIndicator, indicatorColumn);
  });
  layer.append(columnIndicator);

  const rowIndicator = createIndicatorButton(doc, "mlrt-table-row-indicator");
  rowIndicator.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!indicatorRow) {
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      closeMenu();
      toggleTableSelection(wrapper, currentTable(), { row: indicatorRow.rowKind === "header" ? 0 : indicatorRow.rowIndex + 1, column: 0 }, "rows");
      return;
    }
    if (menuAnchor === rowIndicator) {
      closeMenu();
      return;
    }
    openRowMenu(rowIndicator, indicatorRow.rowKind, indicatorRow.rowIndex);
  });
  layer.append(rowIndicator);

  /** The handle is where the pointer is at once, and does not travel there from where it was pressed. */
  const settleHandle = (handle: HTMLElement): void => {
    handle.style.transition = "none";
    update();
    void handle.offsetWidth;
    handle.style.transition = "";
  };
  const drags = [
    bindTableHandleDrag({ wrapper, view, tableScroll, tableElement, handle: columnIndicator, axis: "columns",
      index: () => indicatorColumn, onStart: closeMenu, onEnd: () => settleHandle(columnIndicator) }),
    bindTableHandleDrag({ wrapper, view, tableScroll, tableElement, handle: rowIndicator, axis: "rows",
      index: () => indicatorRow && (indicatorRow.rowKind === "header" ? 0 : indicatorRow.rowIndex + 1),
      onStart: closeMenu, onEnd: () => settleHandle(rowIndicator) }),
  ];

  const focusColumnIndicator = doc.createElement("div");
  focusColumnIndicator.className =
    "mlrt-table-focus-indicator mlrt-table-focus-col-indicator";
  focusColumnIndicator.hidden = true;
  layer.append(focusColumnIndicator);

  const focusRowIndicator = doc.createElement("div");
  focusRowIndicator.className =
    "mlrt-table-focus-indicator mlrt-table-focus-row-indicator";
  focusRowIndicator.hidden = true;
  layer.append(focusRowIndicator);

  /** Width a freshly inserted empty column would get, in pixels. */
  const minColumnIndicatorLengthPx = (): number =>
    Math.max(
      MIN_INDICATOR_LENGTH,
      MIN_COLUMN_WIDTH_CH * measureChWidth(tableElement),
    );

  /** Height of a single-line cell, in pixels (a freshly inserted row). */
  const minRowIndicatorLengthPxFor = (cell: HTMLElement | null): number => {
    if (minRowIndicatorLengthPx > 0) {
      return minRowIndicatorLengthPx;
    }
    if (!cell) {
      return 16;
    }
    const styles = getComputedStyle(cell);
    const lineHeight = Number.parseFloat(styles.lineHeight);
    const fontSize = Number.parseFloat(styles.fontSize);
    minRowIndicatorLengthPx = Math.max(
      MIN_INDICATOR_LENGTH,
      Number.isFinite(lineHeight)
        ? lineHeight
        : Number.isFinite(fontSize)
          ? fontSize * 1.4
          : 16,
    );
    return minRowIndicatorLengthPx;
  };

  /**
   * How far down the column handle has to come to be in the window. It stands above the table, where
   * there is no room when the table begins on the first line of the document.
   */
  const missingRoomAbove = (tableRect: DOMRect): number =>
    Math.max(0, view.scrollDOM.getBoundingClientRect().top - (tableRect.top - (DOT_THICKNESS - 1)));

  const positionColumnIndicator = (
    element: HTMLElement,
    state: IndicatorState | null,
    cellRect: DOMRect,
    wrapperRect: DOMRect,
    tableRect: DOMRect,
  ): boolean => {
    const visibleLeft = Math.max(cellRect.left, wrapperRect.left);
    const visibleRight = Math.min(cellRect.right, wrapperRect.right);
    const visibleWidth = visibleRight - visibleLeft;
    if (visibleWidth < MIN_INDICATOR_LENGTH) {
      element.hidden = true;
      return false;
    }

    const width = Math.max(
      MIN_INDICATOR_LENGTH,
      Math.min(minColumnIndicatorLengthPx(), visibleWidth - 4),
    );
    const left =
      (visibleLeft + visibleRight) / 2 - width / 2 - wrapperRect.left;
    const tableTop = tableRect.top - wrapperRect.top;
    element.hidden = false;
    element.style.left = `${left}px`;
    element.style.width = `${width}px`;
    if (state === "dots") {
      element.dataset.state = "dots";
      element.style.top = `${tableTop - (DOT_THICKNESS - 1) + missingRoomAbove(tableRect)}px`;
      element.style.height = `${DOT_THICKNESS}px`;
    } else {
      if (state) {
        element.dataset.state = "line";
      }
      element.style.top = `${tableTop - 1}px`;
      element.style.height = `${HAIRLINE_THICKNESS}px`;
    }
    return true;
  };

  const positionRowIndicator = (
    element: HTMLElement,
    state: IndicatorState | null,
    rowRect: DOMRect,
    wrapperRect: DOMRect,
    referenceCell: HTMLElement | null,
  ): boolean => {
    const height = Math.max(
      MIN_INDICATOR_LENGTH,
      Math.min(minRowIndicatorLengthPxFor(referenceCell), rowRect.height - 4),
    );
    const top =
      rowRect.top + (rowRect.height - height) / 2 - wrapperRect.top;
    element.hidden = false;
    element.style.top = `${top}px`;
    element.style.height = `${height}px`;
    if (state === "dots") {
      element.dataset.state = "dots";
      element.style.left = `${-(DOT_THICKNESS - 1)}px`;
      element.style.width = `${DOT_THICKNESS}px`;
    } else {
      if (state) {
        element.dataset.state = "line";
      }
      element.style.left = `-1px`;
      element.style.width = `${HAIRLINE_THICKNESS}px`;
    }
    return true;
  };

  /** Says on the handle itself whether it can be dragged: the header stays, and one row alone has nowhere to go. */
  const describeHandle = (handle: HTMLElement, label: string, axis: TableAxis, index: number): void => {
    const first = firstReorderIndex(axis);
    const draggable = index >= first && reorderCount(currentTable(), axis) - first > 1 && canDragTable(view, wrapper);
    handle.setAttribute("aria-label", label);
    handle.dataset.draggable = String(draggable);
    handle.title = draggable ? "Drag to move, click for more" : "";
  };

  /**
   * Recomputes every control from the current pointer position, focus, and
   * table geometry. Skipped entirely while a menu is open or a handle is held,
   * so the indicator stays frozen under the menu or the pointer.
   */
  const update = (): void => {
    pendingFrame = 0;
    if (menu || drags.some(drag => drag.isPressed())) {
      return;
    }

    const wrapperRect = wrapper.getBoundingClientRect();
    const tableRect = tableElement.getBoundingClientRect();
    if (wrapperRect.width <= 0 || tableRect.height <= 0) {
      columnIndicator.hidden = true;
      rowIndicator.hidden = true;
      focusColumnIndicator.hidden = true;
      focusRowIndicator.hidden = true;
      return;
    }

    const dataLeftX = wrapperRect.left;
    const dataRightX = Math.min(tableRect.right, wrapperRect.right);
    const rows = collectRenderedRows(tableElement);
    const headerCells = Array.from(
      tableElement.querySelectorAll<HTMLElement>(
        `thead ${TABLE_CELL_SELECTOR}`,
      ),
    );
    const pointer = lastPointerPosition;

    let mouseColumn: number | null = null;
    let mouseColumnState: IndicatorState = "line";
    let mouseRow: RenderedRowRef | null = null;
    let mouseRowState: IndicatorState = "line";

    if (pointer) {
      const { x, y } = pointer;

      if (
        y >= tableRect.top - EDGE_APPROACH_ZONE &&
        y <= tableRect.bottom &&
        x >= dataLeftX &&
        x <= dataRightX
      ) {
        mouseColumn = findColumnAt(headerCells, x);
        // Over the header it would be in the way of a click into the cell, so there it comes out at the
        // edge alone, and stays while the pointer is on it.
        const out = !columnIndicator.hidden && columnIndicator.dataset.state === "dots";
        const zone = missingRoomAbove(tableRect) === 0 ? EDGE_GROW_ZONE : out ? DOT_THICKNESS : CROWDED_GROW_ZONE;
        // With a part of the header scrolled away, the edge is where the window begins.
        const windowTop = view.scrollDOM.getBoundingClientRect().top, headerBottom = headerCells[0]?.getBoundingClientRect().bottom ?? 0;
        const edge = headerBottom > windowTop + DOT_THICKNESS ? Math.max(tableRect.top, windowTop) : tableRect.top;
        mouseColumnState = y <= edge + zone ? "dots" : "line";
      }

      if (
        x >= dataLeftX - EDGE_APPROACH_ZONE &&
        x <= dataRightX &&
        y >= tableRect.top &&
        y <= tableRect.bottom
      ) {
        mouseRow = findRowAt(rows, y);
        mouseRowState = x <= dataLeftX + EDGE_GROW_ZONE ? "dots" : "line";
      }

    }

    const activeCell = findFocusedCell(doc, wrapper);
    let focusColumn: number | null = null;
    let focusRow: RenderedRowRef | null = null;
    if (activeCell) {
      const column = Number(activeCell.dataset.column ?? "");
      focusColumn =
        Number.isInteger(column) && column >= 0 && column < headerCells.length
          ? column
          : null;
      focusRow =
        rows.find(
          (row) =>
            row.rowKind === activeCell.dataset.rowKind &&
            row.rowIndex === Number(activeCell.dataset.rowIndex ?? ""),
        ) ?? null;
    }

    // Pointer-driven indicators (at most one per axis).
    indicatorColumn = mouseColumn;
    if (mouseColumn !== null && headerCells[mouseColumn]) {
      const shown = positionColumnIndicator(
        columnIndicator,
        mouseColumnState,
        headerCells[mouseColumn].getBoundingClientRect(),
        wrapperRect,
        tableRect,
      );
      if (!shown) {
        indicatorColumn = null;
      }
      describeHandle(columnIndicator, `Column ${mouseColumn + 1} actions`, "columns", mouseColumn);
    } else {
      columnIndicator.hidden = true;
    }

    indicatorRow = mouseRow;
    if (mouseRow) {
      positionRowIndicator(
        rowIndicator,
        mouseRowState,
        mouseRow.element.getBoundingClientRect(),
        wrapperRect,
        mouseRow.element.querySelector<HTMLElement>(TABLE_CELL_SELECTOR),
      );
      if (mouseRow.rowKind === "header") describeHandle(rowIndicator, "Header row actions", "rows", 0);
      else describeHandle(rowIndicator, `Row ${mouseRow.rowIndex + 1} actions`, "rows", mouseRow.rowIndex + 1);
    } else {
      rowIndicator.hidden = true;
    }

    // Focused-cell indicators: persistent accent hairlines, hidden while the
    // pointer indicator already marks the same column or row.
    if (focusColumn !== null && focusColumn !== mouseColumn) {
      positionColumnIndicator(
        focusColumnIndicator,
        null,
        headerCells[focusColumn].getBoundingClientRect(),
        wrapperRect,
        tableRect,
      );
    } else {
      focusColumnIndicator.hidden = true;
    }

    if (
      focusRow &&
      !(
        mouseRow &&
        mouseRow.rowKind === focusRow.rowKind &&
        mouseRow.rowIndex === focusRow.rowIndex
      )
    ) {
      positionRowIndicator(
        focusRowIndicator,
        null,
        focusRow.element.getBoundingClientRect(),
        wrapperRect,
        focusRow.element.querySelector<HTMLElement>(TABLE_CELL_SELECTOR),
      );
    } else {
      focusRowIndicator.hidden = true;
    }
  };

  const scheduleUpdate = (): void => {
    if (pendingFrame !== 0) {
      return;
    }
    const raf = doc.defaultView?.requestAnimationFrame;
    if (!raf) {
      update();
      return;
    }
    pendingFrame = raf(() => update());
  };

  const onScrollerMouseMove = (event: MouseEvent): void => {
    wrapper.classList.toggle("mlrt-table-additive-selecting", event.ctrlKey || event.metaKey);
    lastPointerPosition = { x: event.clientX, y: event.clientY };
    scheduleUpdate();
  };

  const onScrollerMouseLeave = (): void => {
    wrapper.classList.remove("mlrt-table-additive-selecting");
    lastPointerPosition = null;
    scheduleUpdate();
  };
  const onModifierChange = (event: KeyboardEvent): void => {
    wrapper.classList.toggle("mlrt-table-additive-selecting", event.ctrlKey || event.metaKey);
    scheduleUpdate();
  };

  /** Before the cell sees the key, for the cell with the caret as well as for a selection of whole cells. */
  const onMoveKey = (event: KeyboardEvent): void => {
    if (event.isComposing || event.key === "Process") return;
    const move = tableMoveShortcut(view.state.facet(tableShortcutsFacet), event);
    // A key that is set for going from cell to cell goes on doing that.
    if (!move || isTableNavigationModifierHeld(scope, view.state.facet(tableNavigationModifierFacet), event)) return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    moveTableByKey(view, wrapper, move.startsWith("moveRow") ? "rows" : "columns",
      move === "moveRowUp" || move === "moveColumnLeft" ? -1 : 1);
  };

  const scroller = view.scrollDOM;
  wrapper.addEventListener("keydown", onMoveKey, true);
  scroller.addEventListener("mousemove", onScrollerMouseMove);
  scroller.addEventListener("mouseleave", onScrollerMouseLeave);
  doc.addEventListener("keydown", onModifierChange, true);
  doc.addEventListener("keyup", onModifierChange, true);
  wrapper.addEventListener("focusin", scheduleUpdate);
  wrapper.addEventListener("focusout", scheduleUpdate);
  tableScroll.addEventListener("scroll", scheduleUpdate);

  const ResizeObserverCtor = doc.defaultView?.ResizeObserver;
  const resizeObserver = ResizeObserverCtor
    ? new ResizeObserverCtor(scheduleUpdate)
    : undefined;
  resizeObserver?.observe(tableElement);
  resizeObserver?.observe(tableScroll);

  wrapper.append(layer);
  scheduleUpdate();

  return () => {
    closeMenu();
    if (pendingFrame !== 0) {
      doc.defaultView?.cancelAnimationFrame(pendingFrame);
      pendingFrame = 0;
    }
    drags.forEach(drag => drag.dispose());
    wrapper.removeEventListener("keydown", onMoveKey, true);
    scroller.removeEventListener("mousemove", onScrollerMouseMove);
    scroller.removeEventListener("mouseleave", onScrollerMouseLeave);
    doc.removeEventListener("keydown", onModifierChange, true);
    doc.removeEventListener("keyup", onModifierChange, true);
    wrapper.removeEventListener("focusin", scheduleUpdate);
    wrapper.removeEventListener("focusout", scheduleUpdate);
    tableScroll.removeEventListener("scroll", scheduleUpdate);
    resizeObserver?.disconnect();
    layer.remove();
  };
}

function createIndicatorButton(
  doc: Document,
  className: string,
): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.tabIndex = -1;
  button.className = className;
  button.dataset.state = "line";
  button.hidden = true;
  button.addEventListener("mousedown", preventFocusSteal);

  const dots = doc.createElement("span");
  dots.className = "mlrt-table-indicator-dots";
  dots.setAttribute("aria-hidden", "true");
  for (let index = 0; index < 3; index++) {
    const dot = doc.createElement("span");
    dot.className = "mlrt-table-indicator-dot";
    dots.append(dot);
  }
  button.append(dots);
  return button;
}

function preventFocusSteal(event: MouseEvent): void {
  event.preventDefault();
}

function createStructureMenuIcon(
  doc: Document,
  icon: StructureMenuIcon,
): SVGSVGElement {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("mlrt-table-structure-menu-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const appendPath = (d: string): void => {
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  };

  switch (icon) {
    case "select":
      appendPath("M3 3h10v10H3V3Zm1 1v8h8V4H4Zm2 2h4v4H6V6Z");
      break;
    case "insert-column-left":
      appendPath("M4 2h8v12H4V2Zm1 1v10h6V3H5Z");
      appendPath("M2 4h1v8H2V4Zm4 3h2V5h1v2h2v1H9v2H8V8H6V7Z");
      break;
    case "insert-column-right":
      appendPath("M4 2h8v12H4V2Zm1 1v10h6V3H5Z");
      appendPath("M13 4h1v8h-1V4ZM6 7h2V5h1v2h2v1H9v2H8V8H6V7Z");
      break;
    case "insert-row-above":
      appendPath("M2 4h12v8H2V4Zm1 1v6h10V5H3Z");
      appendPath("M4 2h8v1H4V2Zm3 4h2V4h1v2h2v1h-2v2H9V7H7V6Z");
      break;
    case "insert-row-below":
      appendPath("M2 4h12v8H2V4Zm1 1v6h10V5H3Z");
      appendPath("M4 13h8v1H4v-1Zm3-6h2V5h1v2h2v1h-2v2H9V8H7V7Z");
      break;
    case "move-up":
      appendPath("M8 2.3 12.4 6.7l-.7.7L8.5 4.2V14h-1V4.2L4.3 7.4l-.7-.7L8 2.3Z");
      break;
    case "move-down":
      appendPath("M8 13.7 3.6 9.3l.7-.7 3.2 3.2V2h1v9.8l3.2-3.2.7.7L8 13.7Z");
      break;
    case "move-left":
      appendPath("M2.3 8 6.7 3.6l.7.7-3.2 3.2H14v1H4.2l3.2 3.2-.7.7L2.3 8Z");
      break;
    case "move-right":
      appendPath("M13.7 8 9.3 12.4l-.7-.7 3.2-3.2H2v-1h9.8L8.6 4.3l.7-.7L13.7 8Z");
      break;
    case "duplicate":
      appendPath("M2 3h12v4H2V3Zm1 1v2h10V4H3Z");
      appendPath("M2 9h12v4H2V9Z");
      break;
    case "paste-rows":
      appendPath("M6 2h4l.5 1H13v11H3V3h2.5L6 2Zm.6 1-.4 1H4v9h8V4H9.8l-.4-1H6.6Z");
      appendPath("M5 6h6v1H5V6Zm0 2.2h6v1H5v-1Zm0 2.2h6v1H5v-1Z");
      break;
    case "align-left":
      appendPath("M2 3h12v1H2V3Zm0 3h8v1H2V6Zm0 3h12v1H2V9Zm0 3h8v1H2v-1Z");
      break;
    case "align-center":
      appendPath("M2 3h12v1H2V3Zm2 3h8v1H4V6ZM2 9h12v1H2V9Zm2 3h8v1H4v-1Z");
      break;
    case "align-right":
      appendPath("M2 3h12v1H2V3Zm4 3h8v1H6V6ZM2 9h12v1H2V9Zm4 3h8v1H6v-1Z");
      break;
    case "sort-ascending":
      appendPath("M4 2h1v9.8l1.9-1.9.7.7L4.5 13.7 1.4 10.6l.7-.7L4 11.8V2Z");
      appendPath("M9 3h2v1H9V3Zm0 3h3v1H9V6Zm0 3h4v1H9V9Zm0 3h5v1H9v-1Z");
      break;
    case "sort-descending":
      appendPath("M4 2h1v9.8l1.9-1.9.7.7L4.5 13.7 1.4 10.6l.7-.7L4 11.8V2Z");
      appendPath("M9 3h5v1H9V3Zm0 3h4v1H9V6Zm0 3h3v1H9V9Zm0 3h2v1H9v-1Z");
      break;
    case "delete":
      appendPath("M6 2h4l1 1h3v1H2V3h3l1-1Zm-2 3h8l-.5 9h-7L4 5Zm1.1 1 .39 7h5.02l.39-7H5.1Z");
      break;
  }

  return svg;
}

function findColumnAt(headerCells: HTMLElement[], x: number): number | null {
  for (let column = 0; column < headerCells.length; column++) {
    const rect = headerCells[column].getBoundingClientRect();
    if (x <= rect.right) {
      return x >= rect.left - 1 ? column : null;
    }
  }
  return null;
}

function findRowAt(rows: RenderedRowRef[], y: number): RenderedRowRef | null {
  for (const row of rows) {
    const rect = row.element.getBoundingClientRect();
    if (y <= rect.bottom) {
      return y >= rect.top - 1 ? row : null;
    }
  }
  return null;
}

function findFocusedCell(
  doc: Document,
  wrapper: HTMLElement,
): HTMLElement | null {
  const active = doc.activeElement;
  if (
    active instanceof HTMLElement &&
    wrapper.contains(active) &&
    active.classList.contains("mlrt-table-cell")
  ) {
    return active;
  }
  return null;
}

function collectRenderedRows(
  tableElement: HTMLTableElement,
): RenderedRowRef[] {
  const rows: RenderedRowRef[] = [];
  const headerRow = tableElement.querySelector<HTMLTableRowElement>(
    "thead tr",
  );
  if (headerRow) {
    rows.push({ element: headerRow, rowKind: "header", rowIndex: 0 });
  }

  tableBodyRows(tableElement).forEach((element, rowIndex) => {
    rows.push({ element, rowKind: "body", rowIndex });
  });
  return rows;
}

function focusCellAfterStructureEdit(
  view: EditorView,
  wrapper: HTMLElement,
  tableId: number | undefined,
  target: StructureFocusTarget,
): void {
  const current = wrapper.isConnected
    ? wrapper
    : tableId === undefined ? null : findTableWidgetById(view, tableId);
  const cell = current?.querySelector<HTMLElement>(
    [
      `${TABLE_CELL_SELECTOR}[data-row-kind="${target.rowKind}"]`,
      `[data-row-index="${target.rowIndex}"]`,
      `[data-column="${target.column}"]`,
    ].join(""),
  );
  if (cell) focusCellAtEnd(cell, true);
}
