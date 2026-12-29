import { EditorView, WidgetType } from "@codemirror/view";
import type { HiddenHeading } from "./regions";

/** The bar that stands for hidden lines: what it says, and which region it belongs to. */
export interface RegionBar {
  region: number;
  lines: number;
  /** Lines of the region that show above and below the bar, which can be hidden again. */
  above: number;
  below: number;
  headings: readonly HiddenHeading[];
}

/** As high as in the stock diff, whatever the font. */
export const REGION_BAR_HEIGHT = 24;
export const REGION_BAR_CLASS = "mlrt-diff-bar";

const UNFOLD = "M8 2.72L4.85 5.87Q4.69 6.03 4.48 6.03Q4.27 6.03 4.13 5.87Q4 5.71 4 5.49Q4 5.28 4.16 5.17L7.63 1.65Q7.79 1.49 8 1.49Q8.21 1.49 8.37 1.65L11.84 5.17Q12 5.28 12 5.49Q12 5.71 11.87 5.87Q11.73 6.03 11.52 6.03Q11.31 6.03 11.15 5.87L8 2.72ZM8.37 14.35Q8.21 14.51 8 14.51Q7.79 14.51 7.63 14.35L4.16 10.83Q4 10.72 4 10.51Q4 10.29 4.13 10.13Q4.27 9.97 4.48 9.97Q4.69 9.97 4.85 10.13L8 13.28L11.15 10.13Q11.31 9.97 11.52 9.97Q11.73 9.97 11.84 10.13Q12 10.29 12 10.51Q12 10.72 11.84 10.83L8.37 14.35Z";
const CHEVRON = "M6.13 3.84Q5.97 3.68 5.97 3.49Q5.97 3.31 6.13 3.15Q6.29 2.99 6.51 2.99Q6.72 2.99 6.83 3.15L11.36 7.63Q11.52 7.79 11.52 8Q11.52 8.21 11.36 8.37L6.83 12.85Q6.72 13.01 6.51 13.01Q6.29 13.01 6.13 12.85Q5.97 12.69 5.97 12.48Q5.97 12.27 6.13 12.16L10.29 8L6.13 3.84Z";
const SYMBOL = "M6.99 5.81Q7.47 5.49 8 5.49Q8.85 5.49 9.44 6.16Q10.03 6.83 10.03 7.76Q10.03 8.69 9.44 9.33Q8.85 9.97 8 9.97Q7.47 9.97 6.99 9.65Q6.93 9.81 6.8 9.89Q6.67 9.97 6.48 9.97Q6.29 9.97 6.16 9.84Q6.03 9.71 6.03 9.49L6.03 4.48Q6.03 4.27 6.16 4.13Q6.29 4 6.51 4Q6.72 4 6.85 4.13Q6.99 4.27 6.99 4.48L6.99 5.81ZM1.92 5.65Q2.03 5.49 2.29 5.39Q2.67 5.23 3.25 5.23Q3.95 5.23 4.48 5.63Q5.01 6.03 5.01 6.77L5.01 9.49Q5.01 9.71 4.85 9.87Q4.69 10.03 4.51 10Q4.32 9.97 4.16 9.87Q3.73 9.97 3.25 9.97Q2.29 9.97 1.76 9.55Q1.23 9.12 1.23 8.51Q1.23 7.89 1.76 7.44Q2.29 6.99 3.25 6.99Q3.68 6.99 4 7.04L4 6.77Q4 6.45 3.63 6.29Q3.47 6.24 3.25 6.24Q2.77 6.24 2.56 6.4Q2.45 6.51 2.24 6.51Q2.03 6.51 1.89 6.37Q1.76 6.24 1.76 6.03Q1.76 5.81 1.92 5.65ZM12.75 5.49Q13.07 5.49 13.44 5.65Q14.03 5.81 14.03 6.24Q14.03 6.45 13.87 6.59Q13.71 6.72 13.55 6.72Q13.39 6.72 13.17 6.61Q12.96 6.51 12.75 6.51Q12.32 6.51 12.03 6.88Q11.73 7.25 11.73 7.76Q11.73 8.27 12.03 8.64Q12.32 9.01 12.75 9.01Q12.96 9.01 13.17 8.85Q13.39 8.75 13.55 8.75Q13.71 8.75 13.87 8.91Q14.03 9.07 14.03 9.28Q14.03 9.65 13.44 9.87Q13.07 10.03 12.75 9.97Q11.95 9.97 11.36 9.33Q10.77 8.69 10.77 7.76Q10.77 6.83 11.36 6.16Q11.95 5.49 12.75 5.49ZM6.99 7.73Q6.99 8.27 7.28 8.64Q7.57 9.01 8 9.01Q8.43 9.01 8.72 8.64Q9.01 8.27 9.01 7.76Q9.01 7.25 8.72 6.88Q8.43 6.51 8 6.51Q7.57 6.51 7.28 6.88Q6.99 7.25 6.99 7.73ZM3.25 8Q2.77 8 2.51 8.16Q2.24 8.32 2.24 8.51Q2.24 8.69 2.51 8.85Q2.77 9.01 3.28 9.01Q3.79 9.01 4 8.8L4 8.05Q3.68 8 3.25 8Z";

export function sameBar(a: RegionBar, b: RegionBar): boolean {
  return a.region === b.region && a.lines === b.lines && a.above === b.above && a.below === b.below && a.headings.length === b.headings.length &&
    a.headings.every(({ line, text }, index) => line === b.headings[index].line && text === b.headings[index].text);
}

export function createRegionBar(doc: Document, bar: RegionBar): HTMLElement {
  const element = doc.createElement("div");
  element.className = REGION_BAR_CLASS;
  element.contentEditable = "false";
  fillRegionBar(element, bar);
  return element;
}

/** Whoever holds the page listens for presses, so a bar is only its elements. */
export function fillRegionBar(bar: HTMLElement, { region, lines, above, below, headings }: RegionBar): void {
  const doc = bar.ownerDocument;
  const add = (parent: HTMLElement, tag: string, className: string, text = "", title = ""): HTMLElement => {
    const element = doc.createElement(tag);
    element.className = className;
    if (text) element.textContent = text;
    if (title) element.title = title;
    parent.append(element);
    return element;
  };
  const icon = (parent: HTMLElement, path: string): void => {
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg"), shape = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    shape.setAttribute("d", path);
    svg.append(shape);
    parent.append(svg);
  };
  bar.replaceChildren();
  bar.dataset.region = `${region}`;
  const center = add(bar, "div", "mlrt-diff-bar-center"), unfold = add(add(center, "div", "mlrt-diff-bar-first"), "a", "mlrt-diff-bar-unfold", "", "Show Unchanged Region");
  unfold.setAttribute("role", "button");
  unfold.setAttribute("aria-label", "Show Unchanged Region");
  icon(unfold, UNFOLD);
  const row = add(center, "div", "mlrt-diff-bar-row");
  add(row, "span", "mlrt-diff-bar-count", `${lines} hidden lines`, "Double click to unfold");
  headings.forEach(({ line, text }, index) => {
    if (index === 0) add(row, "span", "", "\u00a0\u00a0|\u00a0\u00a0");
    const heading = add(row, "span", "mlrt-diff-bar-heading");
    heading.dataset.line = `${line}`;
    icon(heading, SYMBOL);
    add(heading, "span", "", `\u00a0${text}`);
    if (index < headings.length - 1) icon(heading, CHEVRON);
  });
  for (const [side, shown] of [["above", above], ["below", below]] as const) {
    const handle = add(bar, "div", `mlrt-diff-bar-handle mlrt-diff-bar-${side}`, "", `Click or drag to show more ${side}`);
    handle.dataset.side = side;
    // The one above moves down to show more, and up to show less.
    handle.style.cursor = shown > 0 ? "ns-resize" : side === "above" ? "s-resize" : "n-resize";
  }
}

export class RegionBarWidget extends WidgetType {
  public constructor(private readonly bar: RegionBar) { super(); }
  public override eq(other: RegionBarWidget): boolean { return sameBar(this.bar, other.bar); }
  public override get estimatedHeight(): number { return REGION_BAR_HEIGHT; }
  public override toDOM(view: EditorView): HTMLElement { return createRegionBar(view.dom.ownerDocument, this.bar); }
  public override updateDOM(element: HTMLElement): boolean {
    fillRegionBar(element, this.bar);
    return true;
  }
  public override ignoreEvent(): boolean { return true; }
}
