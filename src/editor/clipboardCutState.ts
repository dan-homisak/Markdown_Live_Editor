import { CellRectangle } from "../shared/clipboardModel";
import { EditorScope } from "./editorScope";

export interface PendingTableCut {
  kind: "table";
  token: string;
  sourceDocument: string;
  tableFrom: number;
  rectangle: CellRectangle;
  cells?: { row: number; column: number }[];
  sourceTableText: string;
}

export interface PendingDocumentCut {
  kind: "document";
  token: string;
  sourceDocument: string;
  from: number;
  to: number;
  markdown: string;
}

export interface PendingCompositeCutChange {
  from: number;
  to: number;
  insert: string;
}

export interface PendingCompositeCut {
  kind: "composite";
  token: string;
  sourceDocument: string;
  sourceDocumentText: string;
  markdown: string;
  changes: PendingCompositeCutChange[];
}

export type PendingClipboardCut =
  | PendingTableCut
  | PendingDocumentCut
  | PendingCompositeCut;

const pendingCuts = new WeakMap<EditorScope, PendingClipboardCut>();

export function getPendingClipboardCut(
  scope: EditorScope,
): PendingClipboardCut | null {
  return pendingCuts.get(scope) ?? null;
}

export function setPendingClipboardCut(
  scope: EditorScope,
  pending: PendingClipboardCut,
): void {
  clearPendingClipboardCut(scope);
  pendingCuts.set(scope, pending);
}

export function clearPendingClipboardCut(scope: EditorScope): void {
  pendingCuts.delete(scope);
  scope.querySelectorAll<HTMLElement>(".mlrt-table-cut-source-pending")
    .forEach((wrapper) => wrapper.classList.remove("mlrt-table-cut-source-pending"));
  scope.querySelectorAll<HTMLElement>(".mlrt-table-cut-source")
    .forEach((cell) =>
      cell.classList.remove(
        "mlrt-table-cut-source",
        "mlrt-table-cut-source-top",
        "mlrt-table-cut-source-right",
        "mlrt-table-cut-source-bottom",
        "mlrt-table-cut-source-left",
      ),
    );
}
