/** The room beside the editors in which the changes of the whole document are marked. */
export const OVERVIEW_WIDTH = 30;
/** Between the sides, where the stock editor puts its arrows. */
const ACTIONS_WIDTH = 35;
const MINIMUM_PANE_WIDTH = 100;

export interface ComparisonPanes {
  root: HTMLElement;
  /** Each editor needs a shell of its own: page-wide listeners find an editor by it. */
  original: HTMLElement;
  modified: HTMLElement;
  /** Between the sides. */
  actions: HTMLElement;
  overview: HTMLElement;
  /** The scrollbar of each side, with its slider. */
  scrollbars: Record<"original" | "modified", HTMLElement>;
  /** What always shows in the place of each scrollbar: where the carets are. */
  rulers: Record<"original" | "modified", HTMLElement>;
  /** Gives the strip for the arrows its room, or takes it away. */
  showActions(shown: boolean): void;
  /** One over the other in the same place, or side by side. */
  setInline(inline: boolean): void;
  /** Inline the numbers of both sides stand beside each other, so each side leaves room for the other's. */
  setNumbersWidth(width: number): void;
  /** Calls back whenever the panes have a new size. */
  onLayout(listener: () => void): void;
}

/** Two editors side by side, with a divider that can be moved, or one over the other. */
export function mountComparisonPanes(mount: HTMLElement): ComparisonPanes {
  const doc = mount.ownerDocument;
  const element = (className: string, parent: HTMLElement): HTMLElement => {
    const created = doc.createElement("div");
    created.className = className;
    parent.append(created);
    return created;
  };
  mount.replaceChildren();
  const root = element("mlrt-diff", mount);
  const originalPane = element("mlrt-diff-pane mlrt-diff-pane-original", root);
  const actions = element("mlrt-diff-actions", root);
  const modifiedPane = element("mlrt-diff-pane mlrt-diff-pane-modified", root);
  const overview = element("mlrt-diff-overview", root);
  overview.setAttribute("aria-hidden", "true");
  const sash = element("mlrt-diff-sash", root);
  const original = element("", originalPane), modified = element("", modifiedPane);
  const scrollbar = (pane: HTMLElement): HTMLElement => {
    const bar = element("mlrt-diff-scrollbar", pane);
    bar.setAttribute("aria-hidden", "true");
    element("mlrt-diff-slider", bar);
    return bar;
  };
  const rulers = { original: element("mlrt-diff-ruler", originalPane), modified: element("mlrt-diff-ruler", modifiedPane) };
  const scrollbars = { original: scrollbar(originalPane), modified: scrollbar(modifiedPane) };

  let ratio = 0.5, actionsWidth = ACTIONS_WIDTH;
  const listeners: (() => void)[] = [];
  const layout = (): void => {
    const available = root.clientWidth - OVERVIEW_WIDTH;
    // A page that is not shown has no size, and keeps the last one.
    if (available <= 0) return;
    const wanted = Math.floor(available * ratio);
    const width = available < 2 * MINIMUM_PANE_WIDTH ? Math.floor(available / 2)
      : Math.min(available - MINIMUM_PANE_WIDTH, Math.max(MINIMUM_PANE_WIDTH, wanted));
    root.style.setProperty("--mlrt-diff-original-width", `${width - actionsWidth}px`);
    root.style.setProperty("--mlrt-diff-actions-width", `${actionsWidth}px`);
    root.style.setProperty("--mlrt-diff-modified-width", `${available - width}px`);
    for (const listener of listeners) listener();
  };
  sash.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    sash.setPointerCapture(event.pointerId);
    const offset = event.clientX - modifiedPane.getBoundingClientRect().left;
    sash.classList.add("mlrt-diff-sash-active");
    const move = (next: PointerEvent): void => {
      const box = root.getBoundingClientRect();
      ratio = Math.min(1, Math.max(0, (next.clientX - offset - box.left) / Math.max(1, box.width - OVERVIEW_WIDTH)));
      layout();
    };
    const end = (): void => {
      sash.classList.remove("mlrt-diff-sash-active");
      sash.removeEventListener("pointermove", move);
      sash.removeEventListener("lostpointercapture", end);
    };
    sash.addEventListener("pointermove", move);
    sash.addEventListener("lostpointercapture", end);
  });
  sash.addEventListener("dblclick", () => {
    ratio = 0.5;
    layout();
  });
  new ResizeObserver(layout).observe(root);
  layout();
  return { root, original, modified, actions, overview, scrollbars, rulers, onLayout: listener => { listeners.push(listener); }, showActions: shown => {
    const width = shown ? ACTIONS_WIDTH : 0;
    if (width === actionsWidth) return;
    actionsWidth = width;
    layout();
  }, setInline: inline => { root.classList.toggle("mlrt-diff-inline", inline); }, setNumbersWidth: width => {
    root.style.setProperty("--mlrt-diff-original-numbers", `${Math.round(width)}px`);
  } };
}
