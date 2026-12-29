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

/** The arrows of the stock diff editor, in the strip between the sides. */
export class ComparisonActions {
  private readonly shown = new Map<string, { element: HTMLElement; button: HTMLButtonElement; item: ActionItem }>();

  public constructor(private readonly strip: HTMLElement) {}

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
    path.setAttribute("d", ARROW);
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
