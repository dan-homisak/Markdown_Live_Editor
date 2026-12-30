import { MONTHS, WEEKDAYS } from "../../shared/dateFormat";
import { DateSettings, monthDays, parseDateInput, pickedDateText } from "../../shared/dateSuggestions";
import { CaretBox } from "../../shared/suggestionLayout";
import { SUGGEST_LAYER_CLASS } from "./suggestEvents";

/** How the last date was written, for the next one. */
export interface DatePickerChoice { readonly format: string; readonly link: boolean }

export interface DatePickerOptions {
  readonly settings: DateSettings;
  readonly choice: DatePickerChoice;
  /** In a table cell the text is written for one. */
  readonly cell: boolean;
  /** Where the text being typed is on screen. */
  readonly caret: CaretBox;
  /** The text to write, or null when nothing was picked. `back` is false when the person has gone elsewhere with a click. */
  done(text: string | null, choice: DatePickerChoice, back: boolean): void;
}

const pad = (value: number): string => String(value).padStart(2, "0");
/** A day as the box and the grid name it. */
const dayName = (date: Date): string => `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
/** Between the picker and the text, and the edges of the window. */
const GAP = 2, EDGE = 4;

/**
 * A small dialog at the caret: a box for a date in words, a month to pick a day
 * from, and how the date is written. The box is the one record of what is
 * picked; the month and the preview follow it.
 */
export class DatePicker {
  readonly dom: HTMLElement;
  private readonly box: HTMLInputElement;
  private readonly preview: HTMLElement;
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;
  private readonly format: HTMLInputElement;
  private readonly link: HTMLInputElement;
  private readonly insert: HTMLButtonElement;
  private readonly now = new Date();
  /** The month on show, which the arrows beside its name change without picking a day. */
  private month: Date;
  private closed = false;

  constructor(private readonly document: Document, mount: HTMLElement, private readonly options: DatePickerOptions) {
    const { settings, choice } = options, id = `mlrt-date-${dayName(this.now)}`;
    this.month = new Date(this.now.getFullYear(), this.now.getMonth(), 1);
    this.dom = this.make("div", `mlrt-date-picker ${SUGGEST_LAYER_CLASS}`, { role: "dialog", "aria-label": "Pick a date" });
    this.box = this.make("input", "mlrt-date-box", { type: "text", "aria-label": "Date", placeholder: "today", spellcheck: "false", autocomplete: "off", "aria-describedby": `${id}-preview` });
    this.preview = this.make("div", "mlrt-date-preview", { id: `${id}-preview`, "aria-live": "polite" });
    this.title = this.make("span", "mlrt-date-title", { id: `${id}-month`, "aria-live": "polite" });
    const head = this.make("div", "mlrt-date-head"), grid = this.make("table", "mlrt-date-grid", { role: "grid", "aria-labelledby": `${id}-month` });
    head.append(this.step("Previous month", "M10 3.5 5.5 8l4.5 4.5", -1), this.title, this.step("Next month", "M6 3.5 10.5 8 6 12.5", 1));
    const names = this.make("tr", "");
    for (let index = 0; index < 7; index++) {
      const name = WEEKDAYS[(settings.weekStart + index) % 7], cell = this.make("th", "", { scope: "col", abbr: name });
      cell.textContent = name.slice(0, 2);
      names.append(cell);
    }
    const header = this.make("thead", "");
    header.append(names);
    this.body = this.make("tbody", "");
    grid.append(header, this.body);
    this.format = this.make("input", "mlrt-date-box", { type: "text", spellcheck: "false", autocomplete: "off", placeholder: settings.format });
    this.format.value = choice.format;
    this.link = this.make("input", "", { type: "checkbox" });
    this.link.checked = choice.link;
    this.insert = this.make("button", "mlrt-date-insert", { type: "button" });
    this.insert.textContent = "Insert";
    this.insert.addEventListener("click", () => this.finish());
    const foot = this.make("div", "mlrt-date-foot");
    foot.append(this.label("Link", this.link, true), this.insert);
    this.dom.append(this.box, this.preview, head, grid, this.label("Format", this.format, false), foot);
    this.box.addEventListener("input", () => { this.showPicked(); this.render(); });
    this.format.addEventListener("input", () => this.render());
    this.link.addEventListener("change", () => this.render());
    this.body.addEventListener("click", event => {
      const day = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-day]")?.dataset.day : undefined;
      if (day) { this.pick(day); this.finish(); }
    });
    this.dom.addEventListener("keydown", this.onKeyDown);
    document.addEventListener("pointerdown", this.onPress, true);
    document.defaultView!.addEventListener("resize", this.place);
    this.render();
    mount.append(this.dom);
    this.place();
    this.box.focus({ preventScroll: true });
  }

  /** Takes the picker away without an answer. */
  destroy(): void {
    this.closed = true;
    this.document.removeEventListener("pointerdown", this.onPress, true);
    this.document.defaultView!.removeEventListener("resize", this.place);
    this.dom.remove();
  }

  private make<Name extends keyof HTMLElementTagNameMap>(name: Name, className: string, attributes: Record<string, string> = {}): HTMLElementTagNameMap[Name] {
    const element = this.document.createElement(name);
    if (className) element.className = className;
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
  }

  private label(text: string, control: HTMLElement, after: boolean): HTMLElement {
    const label = this.make("label", "mlrt-date-label"), name = this.make("span", "");
    name.textContent = text;
    label.append(...after ? [control, name] : [name, control]);
    return label;
  }

  private step(name: string, path: string, months: number): HTMLButtonElement {
    const button = this.make("button", "mlrt-date-step", { type: "button", "aria-label": name, title: name });
    const svg = this.document.createElementNS("http://www.w3.org/2000/svg", "svg"), line = this.document.createElementNS("http://www.w3.org/2000/svg", "path");
    for (const [key, value] of Object.entries({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true" })) svg.setAttribute(key, value);
    for (const [key, value] of Object.entries({ d: path, fill: "none", stroke: "currentColor", "stroke-linecap": "round", "stroke-linejoin": "round" })) line.setAttribute(key, value);
    svg.append(line);
    button.append(svg);
    button.addEventListener("click", () => { this.month = new Date(this.month.getFullYear(), this.month.getMonth() + months, 1); this.render(); });
    return button;
  }

  private get value(): ReturnType<typeof parseDateInput> { return parseDateInput(this.box.value, this.options.settings, this.now); }
  private get choice(): DatePickerChoice { return { format: this.format.value.trim(), link: this.link.checked }; }

  /** Writes a day into the box, before the label that is there. */
  private pick(day: string): void {
    const bar = this.box.value.indexOf("|");
    this.box.value = day + (bar < 0 ? "" : this.box.value.slice(bar));
    this.showPicked();
    this.render();
  }

  private showPicked(): void {
    const date = this.value?.date;
    if (date) this.month = new Date(date.getFullYear(), date.getMonth(), 1);
  }

  private render(): void {
    const { settings, cell } = this.options, { value } = this, focused = this.body.contains(this.document.activeElement);
    this.preview.textContent = value ? pickedDateText(value, settings, this.choice, cell) : "Not a date";
    this.preview.classList.toggle("mlrt-date-invalid", !value);
    if (value) this.box.removeAttribute("aria-invalid"); else this.box.setAttribute("aria-invalid", "true");
    this.insert.disabled = !value;
    const year = this.month.getFullYear(), month = this.month.getMonth(), picked = value ? dayName(value.date) : "", today = dayName(this.now);
    this.title.textContent = `${MONTHS[month]} ${year}`;
    const days = monthDays(year, month, settings.weekStart), entry = days.some(each => dayName(each) === picked) ? picked : dayName(this.month);
    const rows: HTMLElement[] = [];
    days.forEach((date, index) => {
      if (index % 7 === 0) rows.push(this.make("tr", ""));
      const name = dayName(date), day = this.make("td", "", { role: "gridcell", "data-day": name, tabindex: name === entry ? "0" : "-1",
        "aria-label": `${WEEKDAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`, "aria-selected": String(name === picked) });
      day.textContent = String(date.getDate());
      if (date.getMonth() !== month) day.classList.add("mlrt-date-outside");
      if (name === today) day.setAttribute("aria-current", "date");
      rows[rows.length - 1].append(day);
    });
    this.body.replaceChildren(...rows);
    if (focused) this.focusDay();
  }

  private focusDay(): void { this.body.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true }); }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing || event.key === "Process") return;
    const target = event.target as HTMLElement, day = target.closest<HTMLElement>("[data-day]")?.dataset.day;
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    const handled = !plain ? false : event.key === "Escape" ? (this.close(null, true), true)
      : event.key === "Tab" ? this.tab(event.shiftKey)
      : day ? this.gridKey(event, day)
      : target === this.box && event.key === "ArrowDown" ? (this.focusDay(), true)
      // A button and the switch have their own use for Enter.
      : event.key === "Enter" && target instanceof HTMLInputElement ? (this.finish(), true) : false;
    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
  };

  /** Tab goes round inside the picker. */
  private tab(back: boolean): boolean {
    const stops = Array.from(this.dom.querySelectorAll<HTMLElement>('input, button:not(:disabled), [tabindex="0"]'));
    const edge = back ? stops[0] : stops[stops.length - 1];
    if (this.document.activeElement !== edge) return false;
    (back ? stops[stops.length - 1] : stops[0]).focus();
    return true;
  }

  private gridKey(event: KeyboardEvent, day: string): boolean {
    const [year, month, date] = day.split("-").map(Number), weekday = (new Date(year, month - 1, date).getDay() - this.options.settings.weekStart + 7) % 7;
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday };
    if (event.key === "Enter" || event.key === " ") { this.pick(day); this.finish(); return true; }
    if (event.key === "PageUp" || event.key === "PageDown") {
      const months = (event.key === "PageUp" ? -1 : 1) * (event.shiftKey ? 12 : 1), last = new Date(year, month + months, 0).getDate();
      this.pick(dayName(new Date(year, month - 1 + months, Math.min(date, last))));
      return true;
    }
    if (!Object.hasOwn(steps, event.key)) return false;
    this.pick(dayName(new Date(year, month - 1, date + steps[event.key])));
    return true;
  }

  private finish(): void {
    const { value } = this;
    if (value) this.close(pickedDateText(value, this.options.settings, this.choice, this.options.cell), true);
    else this.box.focus();
  }

  private close(text: string | null, back: boolean): void {
    if (this.closed) return;
    const { choice } = this;
    this.destroy();
    this.options.done(text, choice, back);
  }

  private readonly onPress = (event: Event): void => {
    if (!(event.target instanceof Node) || !this.dom.contains(event.target)) this.close(null, false);
  };

  /** Below the text, or above it when there is more room, and always inside the window. */
  private readonly place = (): void => {
    const { caret } = this.options, { clientWidth, clientHeight } = this.document.documentElement;
    const { width, height } = this.dom.getBoundingClientRect(), below = clientHeight - caret.bottom - GAP;
    const top = below >= height || below >= caret.top ? caret.bottom + GAP : caret.top - GAP - height;
    this.dom.style.left = `${Math.max(EDGE, Math.min(caret.left, clientWidth - width - EDGE))}px`;
    this.dom.style.top = `${Math.max(EDGE, Math.min(top, clientHeight - height - EDGE))}px`;
  };
}

export const pickerChoice = (settings: DateSettings): DatePickerChoice => ({ format: settings.format, link: settings.link });
