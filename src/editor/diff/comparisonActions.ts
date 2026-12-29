/** A place between the sides where a change can be brought over. Heights count from the top of the panes. */
export interface ActionItem {
  id: string;
  top: number;
  height: number;
  label: string;
  /** Shown without the pointer over the strip. */
  always: boolean;
  run(): void;
}

const ARROW = "M9.14 3.15a.5.5 0 0 1 .7 0l4.5 4.5a.5.5 0 0 1 0 .7l-4.5 4.5a.5.5 0 0 1-.7-.7L12.79 8.5H2a.5.5 0 0 1 0-1h10.8L9.13 3.85a.5.5 0 0 1 0-.7Z";

const DISCARD = "M4 2.51L4 6.35L7.15 3.15Q7.95 2.4 8.99 2.13Q10.03 1.87 11.04 2.13Q12.05 2.4 12.83 3.17Q13.6 3.95 13.87 4.96Q14.13 5.97 13.87 7.01Q13.6 8.05 12.85 8.85L7.79 13.87Q7.68 13.97 7.47 13.97Q7.25 13.97 7.09 13.84Q6.93 13.71 6.93 13.49Q6.93 13.28 7.09 13.12L12.11 8.11Q13.01 7.25 13.01 6Q13.01 4.75 12.13 3.87Q11.25 2.99 10 2.99Q8.75 2.99 7.89 3.89L4.75 6.99L8.48 6.99Q8.69 6.99 8.85 7.15Q9.01 7.31 9.01 7.52Q9.01 7.73 8.85 7.87Q8.69 8 8.48 8L3.63 8Q3.36 8 3.17 7.81Q2.99 7.63 2.99 7.41L2.99 2.51Q2.99 2.29 3.15 2.13Q3.31 1.97 3.52 1.97Q3.73 1.97 3.87 2.13Q4 2.29 4 2.51L4 2.51Z";

/** The arrows of the stock diff editor, in the strip between the sides or, in the inline view, beside both. */
export class ComparisonActions {
  private readonly shown = new Map<string, { element: HTMLElement; button: HTMLButtonElement; item: ActionItem }>();

  private icon = ARROW;

  public constructor(private readonly strip: HTMLElement) {}

  /** Nothing is moved from one side to the other in the inline view, so the stock editor has another icon there. */
  public setInline(inline: boolean): void {
    this.icon = inline ? DISCARD : ARROW;
    for (const { button } of this.shown.values()) button.querySelector("path")?.setAttribute("d", this.icon);
  }

  /** Draws these items and no others. `room` is the height of the panes. */
  public show(items: readonly ActionItem[], room: number): void {
    const wanted = new Set(items.map(({ id }) => id));
    for (const [id, { element }] of this.shown) {
      if (wanted.has(id)) continue;
      element.remove();
      this.shown.delete(id);
    }
    for (const item of items) {
      let known = this.shown.get(item.id);
      if (!known) this.shown.set(item.id, known = this.create(item));
      known.item = item;
      const { element, button } = known;
      element.style.top = `${item.top}px`;
      element.style.height = `${item.height}px`;
      element.classList.toggle("mlrt-diff-action-always", item.always);
      button.title = item.label;
      button.setAttribute("aria-label", item.label);
      button.style.top = `${buttonTop(item, BUTTON_ROOM, room)}px`;
    }
  }

  private create(item: ActionItem): { element: HTMLElement; button: HTMLButtonElement; item: ActionItem } {
    const doc = this.strip.ownerDocument, element = doc.createElement("div"), button = doc.createElement("button");
    element.className = "mlrt-diff-action";
    button.type = "button";
    button.className = "mlrt-diff-action-button";
    const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg"), path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("aria-hidden", "true");
    path.setAttribute("d", this.icon);
    icon.append(path);
    button.append(icon);
    // What is selected on the modified side has to stay selected until the click.
    button.addEventListener("pointerdown", event => event.preventDefault());
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", () => this.shown.get(item.id)?.item.run());
    element.append(button);
    this.strip.append(element);
    return { element, button, item };
  }
}

/** The stock button's box is one pixel higher than what it paints. */
const BUTTON_ROOM = 19;

/** In the middle of the change, moved as far as it takes to be seen, and one button's height away from its ends. */
export function buttonTop({ top, height }: Pick<ActionItem, "top" | "height">, size: number, room: number): number {
  const clip = (value: number, from: number, to: number): number => Math.max(from, Math.min(to, value));
  const view = [size, room - 2 * size], own = [top + size, top + height - 2 * size], middle = top + height / 2 - size / 2;
  if (view[0] >= view[1] || own[0] >= own[1]) return middle - top;
  return clip(clip(middle, view[0], view[1]), own[0], own[1]) - top;
}
