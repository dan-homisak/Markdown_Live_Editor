import { REGION_BAR_CLASS } from "./regionBar";

/** What a press on a bar asks for. */
export type RegionRequest =
  | { kind: "all" }
  /** From this line of the modified side down. */
  | { kind: "heading"; line: number }
  /** So many lines more than there were when the press began, or as many as one click shows. */
  | { kind: "more"; side: "above" | "below"; lines: number | "step"; since: unknown };

/**
 * Listens for presses on the bars of hidden lines. They do not reach the editor or the table a bar
 * lies in. `begin` answers what a drag starts from.
 */
export function listenToRegionBars(root: HTMLElement, lineHeight: () => number, begin: (region: number) => unknown, request: (region: number, request: RegionRequest) => void): void {
  const barAt = (event: Event): HTMLElement | null => event.target instanceof Element ? event.target.closest<HTMLElement>(`.${REGION_BAR_CLASS}`) : null;
  const regionOf = (bar: HTMLElement): number => Number(bar.dataset.region);
  for (const name of ["mousedown", "mouseup", "click", "dblclick", "contextmenu"]) root.addEventListener(name, event => {
    const bar = barAt(event);
    if (!bar || !(event.target instanceof Element)) return;
    event.preventDefault();
    event.stopPropagation();
    if (name === "click") {
      const heading = event.target.closest<HTMLElement>(".mlrt-diff-bar-heading");
      if (event.target.closest(".mlrt-diff-bar-unfold")) request(regionOf(bar), { kind: "all" });
      else if (heading) request(regionOf(bar), { kind: "heading", line: Number(heading.dataset.line) });
    } else if (name === "dblclick" && event.target.closest(".mlrt-diff-bar-count")) request(regionOf(bar), { kind: "all" });
  }, { capture: true });
  root.addEventListener("pointerdown", event => {
    const bar = barAt(event);
    if (!bar || !(event.target instanceof Element)) return;
    event.stopPropagation();
    const handle = event.target.closest<HTMLElement>(".mlrt-diff-bar-handle");
    if (event.button !== 0 || !handle) return;
    event.preventDefault();
    const region = regionOf(bar), side = handle.dataset.side === "above" ? "above" : "below", since = begin(region), start = event.clientY;
    let moved = false;
    // The bar is drawn anew while it moves, so the root has the pointer.
    root.setPointerCapture(event.pointerId);
    root.dataset.draggedBar = side;
    const move = (next: PointerEvent): void => {
      const distance = next.clientY - start;
      moved ||= Math.abs(distance) > 2;
      if (moved) request(region, { kind: "more", side, lines: Math.round((side === "above" ? distance : -distance) / lineHeight()), since });
    };
    const end = (last: PointerEvent): void => {
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", end);
      root.removeEventListener("pointercancel", end);
      delete root.dataset.draggedBar;
      if (!moved && last.type === "pointerup") request(region, { kind: "more", side, lines: "step", since });
    };
    root.addEventListener("pointermove", move);
    root.addEventListener("pointerup", end);
    root.addEventListener("pointercancel", end);
  }, { capture: true });
}
