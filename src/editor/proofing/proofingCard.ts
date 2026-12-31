import { CaretBox, placeLists } from "../../shared/suggestionLayout";
import { SUGGEST_LAYER_CLASS } from "../suggest/suggestEvents";

export interface CardRow { readonly label: string; readonly run: () => void; /** Not a correction: below the line. */ readonly secondary?: boolean }

/** The corrections of one issue, shown at the word. A press on it moves no caret and takes no focus. */
export class ProofingCard {
  readonly dom: HTMLElement;
  private readonly items: HTMLButtonElement[] = [];
  private chosen = -1;

  constructor(document: Document, readonly keys: boolean, reason: string, private readonly rows: readonly CardRow[], run: (row: CardRow) => void) {
    this.dom = document.createElement("div");
    this.dom.className = `mlrt-proofing-card ${SUGGEST_LAYER_CLASS}`;
    this.dom.setAttribute("role", "listbox");
    this.dom.setAttribute("aria-label", "Corrections");
    this.dom.addEventListener("pointerdown", event => event.preventDefault());
    this.dom.addEventListener("mousedown", event => event.preventDefault());
    this.dom.addEventListener("contextmenu", event => event.preventDefault());
    const heading = document.createElement("div");
    heading.className = "mlrt-proofing-reason";
    heading.textContent = reason;
    this.dom.append(heading);
    rows.forEach((row, index) => {
      if (row.secondary && !rows[index - 1]?.secondary) {
        const line = document.createElement("div");
        line.className = "mlrt-clipboard-menu-separator";
        this.dom.append(line);
      }
      const item = document.createElement("button");
      item.type = "button";
      item.tabIndex = -1;
      item.className = `mlrt-proofing-row${row.secondary ? " mlrt-proofing-row-secondary" : ""}`;
      item.setAttribute("role", "option");
      item.textContent = row.label;
      item.addEventListener("click", () => run(row));
      item.addEventListener("pointermove", () => this.choose(index));
      this.items.push(item);
      this.dom.append(item);
    });
    // Enter takes the best correction at once, but nothing that would change the dictionary.
    if (keys && rows[0] && !rows[0].secondary) this.choose(0);
    document.body.append(this.dom);
  }

  move(by: number): void {
    if (this.rows.length > 0) this.choose((Math.max(this.chosen, by > 0 ? -1 : 0) + by + this.rows.length) % this.rows.length);
  }

  current(): CardRow | null { return this.rows[this.chosen] ?? null; }

  /** What a screen reader hears when the card opens or another row is chosen. */
  spoken(): string { return this.items[this.chosen]?.textContent ?? ""; }

  place(box: CaretBox, width: number, height: number): void {
    const size = this.dom.getBoundingClientRect(), gap = 3;
    // Each side by name: a rectangle the browser measured gives none of them to a spread.
    const { lower } = placeLists({ left: box.left, top: box.top - gap, bottom: box.bottom + gap }, { left: 4, top: 4, right: width - 4, bottom: height - 4 }, null, size, 22);
    if (!lower) return;
    this.dom.style.left = `${lower.left}px`;
    this.dom.style.top = `${lower.top}px`;
    this.dom.style.maxHeight = `${lower.height}px`;
  }

  destroy(): void { this.dom.remove(); }

  private choose(index: number): void {
    if (index === this.chosen) return;
    this.items[this.chosen]?.setAttribute("aria-selected", "false");
    this.chosen = index;
    this.items[index]?.setAttribute("aria-selected", "true");
    this.items[index]?.scrollIntoView({ block: "nearest" });
  }
}
