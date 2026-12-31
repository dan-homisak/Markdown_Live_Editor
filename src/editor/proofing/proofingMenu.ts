/** One line of a right-click menu that spelling and grammar add to it. */
export type ProofingMenuRow =
  | { readonly kind: "row"; readonly label: string; readonly action: string; readonly run: () => void; readonly checked?: boolean }
  | { readonly kind: "reason"; readonly text: string }
  | { readonly kind: "separator" };

export interface ProofingMenu {
  /** Before everything else: the corrections, when the menu was opened on an issue. */
  readonly first: readonly ProofingMenuRow[];
  /** Whether the first row is a correction. It is chosen from the start, so Enter takes it. */
  readonly chooses: boolean;
  /** After everything else: the switches. */
  readonly last: readonly ProofingMenuRow[];
}

/** Adds the rows to a menu with its own way of adding an item, and says what each one is. */
export function addProofingRows(menu: HTMLElement, rows: readonly ProofingMenuRow[], add: (label: string, action: string, run: () => void) => HTMLElement): void {
  for (const row of rows) {
    if (row.kind === "row") {
      const item = add(row.checked ? `✓ ${row.label}` : row.label, row.action, row.run);
      if (row.checked !== undefined) {
        item.setAttribute("role", "menuitemcheckbox");
        item.setAttribute("aria-checked", String(row.checked));
        item.setAttribute("aria-label", row.label);
      }
      if (row.action === "proofing-correction") item.classList.add("mlrt-proofing-correction");
      continue;
    }
    const element = menu.ownerDocument.createElement("div");
    element.className = row.kind === "separator" ? "mlrt-clipboard-menu-separator" : "mlrt-proofing-reason";
    if (row.kind === "separator") element.setAttribute("role", "separator");
    else element.textContent = row.text;
    menu.append(element);
  }
}
