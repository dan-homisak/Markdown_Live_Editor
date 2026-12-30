import { ListPlace } from "../../shared/suggestionLayout";
import { SUGGEST_LAYER_CLASS } from "./suggestEvents";
import { SuggestPlace } from "./suggestPlace";
import { suggestIcon, SuggestRowType } from "./suggestIcon";

/** After a row was chosen: the lists close, they ask again for more to be typed, or the date picker opens. */
export type SuggestNext = "close" | "more" | "pick";

export interface SuggestRow {
  readonly type: SuggestRowType;
  readonly label: string;
  /** In a column of its own after the label. */
  readonly detail: string;
  /** Which of the two is the text that choosing the row writes; it is colored. */
  readonly writes?: "label" | "detail";
  /** Where the label matched what was typed, as pairs of offsets. */
  readonly matches: readonly number[];
  /** Writes the row where the caret is. `keepWords` is set for Shift+Enter and Shift+click. */
  choose(place: SuggestPlace, keepWords: boolean): SuggestNext;
}

let nextId = 1;

/**
 * One list in the look of the stock suggest widget. It has the class names of
 * CodeMirror's own completion list, so both share their styles.
 */
export class SuggestList {
  readonly dom: HTMLElement;
  readonly id = `mlrt-suggest-${nextId++}`;
  private readonly list: HTMLUListElement;
  private rows: readonly SuggestRow[] = [];

  constructor(document: Document, onChoose: (index: number, event: MouseEvent) => void) {
    this.dom = document.createElement("div");
    this.dom.className = `cm-tooltip cm-tooltip-autocomplete mlrt-suggest-widget mlrt-suggest-list ${SUGGEST_LAYER_CLASS}`;
    this.list = document.createElement("ul");
    this.list.id = this.id;
    this.list.setAttribute("role", "listbox");
    this.dom.append(this.list);
    // The text being typed keeps the focus.
    this.dom.addEventListener("mousedown", event => {
      event.preventDefault();
      const row = event.button === 0 && event.target instanceof Element ? event.target.closest("li") : null;
      if (row) onChoose(Array.prototype.indexOf.call(this.list.children, row), event);
    });
    this.hide();
  }

  show(name: string, rows: readonly SuggestRow[]): void {
    this.list.setAttribute("aria-label", name);
    if (rows === this.rows) return;
    this.rows = rows;
    this.list.replaceChildren(...rows.map((row, index) => this.row(row, index)));
    this.list.scrollTop = 0;
  }

  rowId(index: number): string { return `${this.id}-${index}`; }

  private row(row: SuggestRow, index: number): HTMLElement {
    const document = this.dom.ownerDocument, item = document.createElement("li");
    item.id = this.rowId(index);
    item.setAttribute("role", "option");
    item.className = "mlrt-suggest-option";
    const label = document.createElement("span");
    label.className = `cm-completionLabel${row.writes === "label" ? " mlrt-suggest-value" : ""}`;
    let at = 0;
    for (let index = 0; index < row.matches.length; index += 2) {
      const [from, to] = [row.matches[index], row.matches[index + 1]];
      if (from > at) label.append(row.label.slice(at, from));
      const matched = document.createElement("span");
      matched.className = "cm-completionMatchedText";
      matched.textContent = row.label.slice(from, to);
      label.append(matched);
      at = to;
    }
    if (at < row.label.length) label.append(row.label.slice(at));
    item.append(suggestIcon(document, row.type), label);
    if (row.detail) {
      const detail = document.createElement("span");
      detail.className = `cm-completionDetail${row.writes === "detail" ? " mlrt-suggest-value" : ""}`;
      detail.textContent = row.detail;
      item.append(detail);
    }
    return item;
  }

  /** Marks one row, or none for -1, and scrolls it into view. */
  select(index: number): void {
    for (const each of Array.from(this.list.children)) each.removeAttribute("aria-selected");
    const row = this.list.children[index];
    if (!(row instanceof HTMLElement)) return;
    row.setAttribute("aria-selected", "true");
    const list = this.list.getBoundingClientRect(), box = row.getBoundingClientRect();
    if (box.top < list.top) this.list.scrollTop -= list.top - box.top;
    else if (box.bottom > list.bottom) this.list.scrollTop += box.bottom - list.bottom;
  }

  /** While the next answer is on its way the rows stay, but cannot be used. */
  wait(waiting: boolean): void { this.dom.classList.toggle("cm-tooltip-autocomplete-disabled", waiting); }

  /** The size the list wants, whatever room it has now. */
  measure(): { width: number; height: number; rowHeight: number } {
    const { width } = this.dom.getBoundingClientRect(), row = this.list.firstElementChild;
    const borders = this.dom.offsetHeight - this.dom.clientHeight, rowHeight = row?.getBoundingClientRect().height ?? 0;
    const most = parseFloat(this.dom.ownerDocument.defaultView!.getComputedStyle(this.list).maxHeight);
    const rows = rowHeight * this.rows.length;
    return { width, height: borders + (most > 0 ? Math.min(rows, most) : rows), rowHeight };
  }

  /** Puts the list on screen, or out of sight when the caret is. */
  place(place: ListPlace | null): void {
    if (!place) { this.hide(); return; }
    this.dom.style.left = `${place.left}px`;
    this.dom.style.top = `${place.top}px`;
    this.dom.style.height = `${place.height}px`;
    this.dom.style.visibility = "";
  }

  /** Out of sight but still laid out, for `measure`. */
  hide(): void { this.dom.style.visibility = "hidden"; }
}
