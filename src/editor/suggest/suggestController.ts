import { closeCompletion, completionStatus } from "@codemirror/autocomplete";
import { Extension, Prec, StateEffect } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { dateCommandText, DateCommand, wordRange } from "../../shared/dateSuggestions";
import { dateTriggerContext, InlinePlan, linkContext, planLateTitle, planLinkBackspace, planLinkCloseOvertype, planLinkOpen, planTitleInsert } from "../../shared/inlineSuggestions";
import { keyboardBindingMatches } from "../../shared/keyboardBinding";
import { noteTitleShortcutMatches } from "../../shared/noteTitles";
import { ListArrangement, ListLayout, placeLists } from "../../shared/suggestionLayout";
import { editorScope, focusedElementIn } from "../editorScope";
import { announceEditorStatus } from "../editorStatus";
import { findCell } from "../table/cellSelection";
import { isTableNavigationModifierHeld, tableNavigationModifierFacet, tableShortcutsFacet } from "../tableNavigation";
import { DatePicker, DatePickerChoice, pickerChoice } from "./datePicker";
import { dateSuggestions } from "./dateSuggestions";
import { linkSuggestions, linkTitled, titleRequest } from "./linkSuggestions";
import { inlineSuggestionOptions, suggestionProviderFacet } from "./suggestionProvider";
import { SuggestList, SuggestRow } from "./suggestList";
import { CellPlace, composingIn, focusedPlace, SuggestPlace, TextPlace, TypedLine } from "./suggestPlace";
import { SuggestContext, SuggestLists, SuggestSource } from "./suggestSource";

/**
 * Suggestions while typing, in the text and in table cells alike: up to two
 * lists around the caret, in the look of the stock suggest widget. The sources
 * say what can be completed and what each row writes; this controller opens
 * and closes the lists, owns the keys while they are open, and keeps them at
 * the caret. Tags and property names, which only occur in the properties at the
 * top of a note, stay on CodeMirror's own completion.
 */
const SOURCES: readonly SuggestSource[] = [linkSuggestions, dateSuggestions];

/** Rows a Page key moves by: what a full list shows. */
const PAGE = 12;
/** A host that never answers would let held keys pile up; the request times out first. */
const MAX_HELD_KEYS = 20;
/** How long the focus may be away before the lists close: an update from the host moves it for a moment. */
const FOCUS_GRACE_MS = 10;
/** The longest a command waits for VS Code to give the focus back to the editor. */
const COMMAND_FOCUS_MS = 1000;

type ListKey = "up" | "down" | "pageUp" | "pageDown" | "choose" | "chooseWords";
const LIST_KEYS: Readonly<Record<string, ListKey | "close">> = { ArrowUp: "up", ArrowDown: "down", PageUp: "pageUp", PageDown: "pageDown",
  Enter: "choose", Tab: "choose", Escape: "close" };

/** How the text at the caret changed: typed, deleted, or in another way, which never opens a list. */
type Change = "typed" | "deleted" | "other";

interface Session {
  readonly source: SuggestSource;
  place: SuggestPlace;
  line: TypedLine;
  context: SuggestContext;
  /** Null until the first answer. */
  lists: SuggestLists | null;
  /** The chosen row, counted from the top of the upper list to the end of the lower one, or -1. */
  chosen: number;
  /** Whether the rows are for an earlier text and the next answer is on its way. */
  waiting: boolean;
  /** Keys pressed while waiting, for the rows that are to come. */
  held: ListKey[];
  /** Whether the upper list is the one to start in, once. */
  startsUpper: boolean;
  arrangement: ListArrangement | null;
  /** The caret has been scrolled out of sight, and the lists with it: the keys are not theirs then. */
  hidden: boolean;
}

/** Has the editor read the attributes of its text again. */
const suggestionsMoved = StateEffect.define<null>();

class SuggestController {
  private session: Session | null = null;
  private readonly lower: SuggestList;
  private readonly upper: SuggestList;
  /** Counts the questions asked, so that a late answer is told from the current one. */
  private question = 0;
  private queued: Change | null = null;
  /** What the input event being handled does to a cell. A table writes every change of a cell alike. */
  private cellInput: Change | null = null;
  private cellInputTimer: number | undefined;
  private focusTimer: number | undefined;
  /** The way back to the cell that had the focus last, until something else has had it or a key or press is made. */
  private left: (() => boolean) | null = null;
  private picker: DatePicker | null = null;
  private pickerChoice: DatePickerChoice | null = null;
  private readonly cellObserver: ResizeObserver;
  /** The cell the lists belong to, as it was drawn last. */
  private listedCell: HTMLElement | null = null;
  private destroyed = false;
  private readonly win: Window & typeof globalThis;

  constructor(readonly view: EditorView) {
    const document = view.dom.ownerDocument;
    this.win = document.defaultView!;
    this.lower = new SuggestList(document, (index, event) => this.click((this.session?.lists?.upper?.length ?? 0) + index, event));
    this.upper = new SuggestList(document, (index, event) => this.click(index, event));
    this.cellObserver = new ResizeObserver(this.moved);
    view.dom.addEventListener("keydown", this.onKeyDown, true);
    view.dom.addEventListener("beforeinput", this.onBeforeInput, true);
    view.dom.addEventListener("compositionend", this.onCompositionEnd, true);
    view.dom.addEventListener("focusout", this.onFocusOut);
    view.dom.addEventListener("scroll", this.moved, true);
    document.addEventListener("keydown", this.forget, true);
    document.addEventListener("pointerdown", this.forget, true);
    document.addEventListener("selectionchange", this.onSelectionChange);
    this.win.addEventListener("resize", this.moved);
  }

  destroy(): void {
    this.destroyed = true;
    const { view, win } = this, document = view.dom.ownerDocument;
    if (this.session) this.clear(this.session);
    this.picker?.destroy();
    win.clearTimeout(this.cellInputTimer);
    win.clearTimeout(this.focusTimer);
    this.cellObserver.disconnect();
    view.dom.removeEventListener("keydown", this.onKeyDown, true);
    view.dom.removeEventListener("beforeinput", this.onBeforeInput, true);
    view.dom.removeEventListener("compositionend", this.onCompositionEnd, true);
    view.dom.removeEventListener("focusout", this.onFocusOut);
    view.dom.removeEventListener("scroll", this.moved, true);
    document.removeEventListener("keydown", this.forget, true);
    document.removeEventListener("pointerdown", this.forget, true);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    win.removeEventListener("resize", this.moved);
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) {
      const change = this.cellInput ?? (update.transactions.some(each => each.isUserEvent("input.type")) ? "typed"
        : update.transactions.some(each => each.isUserEvent("delete")) ? "deleted" : "other");
      this.cellInput = null;
      if (this.session || change === "typed") this.queue(change);
    } else if (update.selectionSet && this.session) this.queue("other");
    if (this.session && update.geometryChanged) this.moved();
  }

  /** The text's attributes for a screen reader; a cell gets its own directly. */
  textAttributes(): Record<string, string> | null {
    return this.session && !this.session.place.cell ? this.attributes(this.session) : null;
  }

  private attributes({ lists, chosen }: Session): Record<string, string> | null {
    if (!lists) return null;
    const upper = lists.upper?.length ?? 0;
    return { "aria-autocomplete": "list", "aria-haspopup": "listbox", "aria-expanded": "true",
      "aria-controls": [upper ? this.upper.id : "", lists.lower.length ? this.lower.id : ""].filter(Boolean).join(" "),
      ...(chosen < 0 ? {} : { "aria-activedescendant": chosen < upper ? this.upper.rowId(chosen) : this.lower.rowId(chosen - upper) }) };
  }

  /** An update must finish before the caret of a cell can be read and before another update can start. */
  private queue(change: Change): void {
    if (this.queued === null) queueMicrotask(() => {
      const queued = this.queued ?? "other";
      this.queued = null;
      if (!this.destroyed) this.settle(queued);
    });
    if (this.queued === null || change === "typed" || this.queued === "other") this.queued = change;
  }

  private settle(change: Change): void {
    const { session } = this, place = focusedPlace(this.view), line = place?.line() ?? null;
    if (session && line && session.place.element() && line.text === session.line.text && line.caret === session.line.caret) {
      this.attachCell(session);
      this.moved();
    }
    else if (change === "other") this.close();
    else if (session || change === "typed") this.ask(place, line);
  }

  /** Opens the lists for what is being typed at the caret, if anything can complete it. */
  open(startsUpper = false): boolean {
    const place = focusedPlace(this.view);
    this.ask(place, place?.line() ?? null);
    if (this.session) this.session.startsUpper = startsUpper;
    return this.session !== null;
  }

  /**
   * Where a command writes. The command palette had the focus, and when the
   * page gets it back it gives it to the text, so a cell takes it again here.
   * Undefined when it was called from a cell that cannot be found again.
   */
  async commandPlace(): Promise<SuggestPlace | null | undefined> {
    const { view, win, left } = this;
    if (!view.dom.ownerDocument.hasFocus()) {
      await new Promise<void>(resolve => {
        const done = (): void => { win.clearTimeout(timer); win.removeEventListener("focus", done); resolve(); };
        const timer = win.setTimeout(done, COMMAND_FOCUS_MS);
        win.addEventListener("focus", done);
      });
    }
    await new Promise(resolve => win.setTimeout(resolve, 0));
    if (this.destroyed) return null;
    const back = this.left === left ? left : null;
    this.left = null;
    this.picker?.destroy();
    this.picker = null;
    if (back && !back()) { this.refuse("The table changed. Place the caret in it again."); return undefined; }
    if (!focusedElementIn(view)) view.focus();
    return focusedPlace(view);
  }

  get calledFromCell(): boolean { return this.left !== null || findCell(focusedElementIn(this.view)) !== null; }

  /** Writes a template's title at the caret, in the link being typed or in a new one. Without a name the list of them opens. */
  async insertTitle(place: SuggestPlace | null, template?: string): Promise<void> {
    const { view } = this, provider = view.state.facet(suggestionProviderFacet), asked = place?.selected();
    const refuse = (reason: string): void => this.refuse(reason);
    if (composingIn(view)) return;
    if (!provider) { refuse("Note titles need a saved document and Markdown rendering."); return; }
    if (!place || !asked) { refuse("Place a single caret in the text or in a cell to insert a note title."); return; }
    if (place.inCode(asked.from) || !planTitleInsert(asked.text, asked.from, asked.to, "")) { refuse("A note title cannot be inserted here."); return; }
    if (template === undefined) {
      if (!linkContext(asked.text, asked.from, place.cell)) place.write(planTitleInsert(asked.text, asked.from, asked.to, "")!);
      if (!this.open(true)) refuse("Place a single caret in the link to insert a note title.");
      return;
    }
    const title = (await provider("title", "", [], titleRequest(place, template)))?.[0]?.insert;
    const now = this.destroyed || composingIn(view) ? null : place.element() && place.selected();
    if (!now) return;
    const plan = title === undefined ? null : planLateTitle(asked, now, title);
    if (!plan) { refuse(`The note title “${template}” could not be written.`); return; }
    this.close();
    place.write(plan, "input.complete");
    linkTitled(view, place);
    this.open();
  }

  private refuse(reason: string): void { announceEditorStatus(this.view.dom.ownerDocument, reason); }

  /** Writes a date or a time at the caret, or over the selected words that name it. */
  insertDate(place: SuggestPlace | null, command: DateCommand): void {
    const options = this.view.state.facet(inlineSuggestionOptions), selected = place?.selected();
    if (composingIn(this.view)) return;
    if (!options) { this.refuse("Dates need Markdown rendering."); return; }
    if (!place || !selected) { this.refuse("Place a single caret in the text or in a cell, or select words on one line."); return; }
    this.close();
    if (command === "pick") { this.pickDate(place); return; }
    const parses = command !== "now" && command !== "today" && command !== "time";
    const range = parses && selected.from === selected.to ? wordRange(selected.text, selected.from) : selected;
    const words = selected.text.slice(range.from, range.to);
    const text = dateCommandText(command, words, options.dates, new Date(), { cell: place.cell, notePath: options.notePath });
    if (text === null) {
      this.refuse(words.trim() ? `“${words.trim().slice(0, 60)}” is not a ${command === "parsedTime" ? "time" : "date"}.` : "Select the words that name a date.");
      return;
    }
    place.write({ edits: [{ from: range.from, to: range.to, insert: text }], caret: range.from + text.length }, "input.complete");
  }

  /** Opens the picker for a date at the caret: over the trigger and what was typed after it, or over the selection. */
  private pickDate(place: SuggestPlace): void {
    const { view } = this, dates = view.state.facet(inlineSuggestionOptions)?.dates, asked = place.selected(), back = place.leave();
    if (!dates || !asked || !back) return;
    const typed = asked.from === asked.to ? dateTriggerContext(asked.text, asked.from, dates.trigger) : null, range = typed ?? asked;
    const box = place.coords(range.from) ?? place.coords(asked.to);
    if (!box) { this.refuse("Scroll to the caret to pick a date there."); return; }
    this.picker?.destroy();
    this.picker = new DatePicker(view.dom.ownerDocument, view.dom.closest<HTMLElement>(".mlrt-editor-shell") ?? view.dom, {
      settings: dates, choice: this.pickerChoice ?? pickerChoice(dates), cell: place.cell, caret: box,
      done: (text, choice, returns) => {
        this.picker = this.left = null;
        if (!returns) return;
        if (!back()) { if (text !== null) this.refuse("The text changed, so the date was not written."); return; }
        if (text === null) return;
        this.pickerChoice = choice;
        // The text may have changed from outside since; then the date goes to the caret alone.
        const now = place.selected();
        if (!now) { this.refuse("The text changed, so the date was not written."); return; }
        const { from, to } = now.text === asked.text ? range : { from: now.to, to: now.to };
        place.write({ edits: [{ from, to, insert: text }], caret: from + text.length }, "input.complete");
      },
    });
  }

  private ask(place: SuggestPlace | null, line: TypedLine | null): void {
    let context: SuggestContext | null = null;
    const previous = this.session;
    const source = place && line ? SOURCES.find(each =>
      context = each.context(this.view, place, line, previous?.source === each ? previous.context : null)) : undefined;
    if (!place || !line || !source || !context) { this.close(); return; }
    if (this.session && this.session.source !== source) this.close();
    const question = ++this.question;
    const session = this.session ??= { source, place, line, context, lists: null, chosen: -1, waiting: false, held: [], startsUpper: false, arrangement: null, hidden: false };
    // Keys held for the rows as they were would run out of order on newer ones.
    Object.assign(session, { place, line, context, waiting: true, held: [] });
    if (completionStatus(this.view.state)) closeCompletion(this.view);
    const answer = session.context.load();
    if (!(answer instanceof Promise)) { this.answered(session, answer); return; }
    if (session.lists) { this.lower.wait(true); this.upper.wait(true); this.moved(); }
    const settle = (lists: SuggestLists | null): void => {
      if (!this.destroyed && this.session === session && this.question === question) this.answered(session, lists);
    };
    answer.then(settle, () => settle(null));
  }

  private answered(session: Session, lists: SuggestLists | null): void {
    const upper = lists?.upper?.length ?? 0;
    if (!lists || upper + lists.lower.length === 0) { this.close(); return; }
    const { held, startsUpper } = session;
    Object.assign(session, { lists, waiting: false, held: [], startsUpper: false,
      chosen: startsUpper && upper ? upper - 1 : lists.lower.length ? upper : -1 });
    this.show(this.lower, session.source.lowerName, lists.lower);
    this.show(this.upper, session.source.upperName, lists.upper ?? []);
    this.attachCell(session);
    this.marked(session);
    this.moved();
    for (const key of held) {
      if (this.session !== session || session.waiting || composingIn(this.view)) return;
      this.press(session, key);
    }
  }

  /** Watches the size of the cell and marks it for a screen reader: another element once its table is drawn anew. */
  private attachCell(session: Session): void {
    const cell = session.place.cell && session.lists ? session.place.element() : null;
    if (cell === this.listedCell) return;
    this.cellObserver.disconnect();
    this.listedCell = cell;
    if (!cell) return;
    this.cellObserver.observe(cell);
    setAttributes(cell, this.attributes(session));
  }

  private show(list: SuggestList, name: string, rows: readonly SuggestRow[]): void {
    if (!rows.length) { list.dom.remove(); list.hide(); return; }
    list.show(name, rows);
    list.wait(false);
    if (!list.dom.isConnected) this.view.dom.append(list.dom);
  }

  /** Shows which row is chosen, to the eye and to a screen reader. */
  private marked(session: Session): void {
    const upper = session.lists?.upper?.length ?? 0;
    this.upper.select(session.chosen < upper ? session.chosen : -1);
    this.lower.select(session.chosen - upper);
    if (session.place.cell) setAttributes(session.place.element(), this.attributes(session));
    else this.view.dispatch({ effects: suggestionsMoved.of(null) });
  }

  close(): void {
    const { session } = this;
    if (!session) return;
    this.clear(session);
    if (!session.place.cell && session.lists) this.view.dispatch({ effects: suggestionsMoved.of(null) });
  }

  private clear(session: Session): void {
    this.session = null;
    this.question++;
    this.cellObserver.disconnect();
    this.listedCell = null;
    for (const list of [this.lower, this.upper]) { list.dom.remove(); list.hide(); }
    if (session.place.cell) setAttributes(session.place.element(), null);
  }

  private readonly moved = (): void => {
    if (this.session?.lists) this.view.requestMeasure(this.placing);
  };

  private readonly placing = {
    key: this,
    read: (): ListLayout | null => {
      const { session } = this;
      if (!session?.lists) return null;
      const start = session.place.coords(session.context.from), caret = session.place.coords(session.line.caret);
      if (!start && !caret) return null;
      // A link that wraps has its start on one row and the caret on another: neither is covered.
      const box = { left: (start ?? caret)!.left, top: Math.min(start?.top ?? Infinity, caret?.top ?? Infinity),
        bottom: Math.max(start?.bottom ?? 0, caret?.bottom ?? 0) };
      const { clientWidth, clientHeight } = this.view.dom.ownerDocument.documentElement;
      const lower = session.lists.lower.length ? this.lower.measure() : null, upper = session.lists.upper?.length ? this.upper.measure() : null;
      return placeLists(box, { left: 0, top: 0, right: clientWidth, bottom: clientHeight }, upper, lower,
        (lower ?? upper)!.rowHeight, session.arrangement);
    },
    write: (layout: ListLayout | null): void => {
      if (!this.session) return;
      if (layout) this.session.arrangement = layout.arrangement;
      this.session.hidden = layout === null;
      this.upper.place(layout?.upper ?? null);
      this.lower.place(layout?.lower ?? null);
    },
  };

  /** The picker is part of the command that opened it: what is done in it keeps the way back. */
  private readonly forget = (): void => { if (!this.picker) this.left = null; };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const { view, session } = this;
    if (event.defaultPrevented || event.isComposing || event.key === "Process" || view.composing || view.compositionStarted) return;
    if (event.key === " " && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      if (event.target === focusedPlace(view)?.element() && this.open()) taken(event);
      return;
    }
    const title = this.titleShortcut(event);
    if (title !== undefined) {
      taken(event);
      if (!event.repeat) void this.insertTitle(focusedPlace(view), title);
      return;
    }
    if (!session?.lists || session.hidden || event.ctrlKey || event.altKey || event.metaKey || event.target !== session.place.element()) return;
    let key = Object.hasOwn(LIST_KEYS, event.key) ? LIST_KEYS[event.key] : undefined;
    if (event.shiftKey) key = event.key === "Enter" ? "chooseWords" : undefined;
    if (!key || session.place.cell &&
        isTableNavigationModifierHeld(editorScope(view), view.state.facet(tableNavigationModifierFacet), event)) return;
    if (key === "close") { taken(event); this.close(); return; }
    // With nothing chosen, Enter and Tab do what they do without a list.
    if (key.startsWith("choose") && session.chosen < 0) return;
    taken(event);
    if (!session.waiting) this.press(session, key);
    else if (session.held.length < MAX_HELD_KEYS) session.held.push(key);
  };

  /** The template whose shortcut this is. In a cell a table's own shortcut comes first. */
  private titleShortcut(event: KeyboardEvent): string | undefined {
    const { state } = this.view, titles = state.facet(inlineSuggestionOptions)?.titles;
    if (!titles?.some(each => each.shortcut) || event.getModifierState("AltGraph")) return undefined;
    const title = titles.find(each => each.shortcut && noteTitleShortcutMatches(each.shortcut, event));
    const place = title && focusedPlace(this.view);
    if (!title || !place || event.target !== place.element()) return undefined;
    if (place.cell && Object.values(state.facet(tableShortcutsFacet)).some(each => keyboardBindingMatches(each, event))) return undefined;
    return title.name;
  }

  private press(session: Session, key: ListKey): void {
    const upper = session.lists?.upper?.length ?? 0, count = upper + (session.lists?.lower.length ?? 0), { chosen } = session;
    if (key === "choose" || key === "chooseWords") { this.choose(session, chosen, key === "chooseWords"); return; }
    const first = upper < count ? upper : 0;
    // Down from the last row starts the lower list again; Up from its first row enters the upper one.
    if (key === "down") session.chosen = chosen < 0 || chosen === count - 1 ? first : chosen + 1;
    else if (key === "up") session.chosen = chosen < 0 ? (upper || count) - 1 : chosen === 0 ? count - 1 : chosen - 1;
    else {
      const [from, to] = chosen >= 0 && chosen < upper ? [0, upper - 1] : [first, count - 1];
      session.chosen = Math.max(from, Math.min(to, chosen + (key === "pageDown" ? PAGE : -PAGE)));
    }
    this.marked(session);
  }

  private click(index: number, event: MouseEvent): void {
    // Rows for an earlier text cannot be used, as with the keys.
    if (this.session && !this.session.waiting && !composingIn(this.view)) this.choose(this.session, index, event.shiftKey);
  }

  private choose(session: Session, index: number, keepWords: boolean): void {
    const upper = session.lists?.upper ?? [], row = index < upper.length ? upper[index] : session.lists?.lower[index - upper.length];
    if (!row) return;
    const { place } = session;
    this.close();
    const next = row.choose(place, keepWords);
    if (next === "more") this.open();
    else if (next === "pick") this.pickDate(place);
  }

  /** Brackets typed in a cell. In the text CodeMirror's input handler and key map do this. */
  private readonly onBeforeInput = (event: Event): void => {
    const cell = findCell(event.target);
    if (!cell || !(event instanceof InputEvent) || event.isComposing) return;
    this.expectCellInput(/^insert(?:Text|CompositionText|FromComposition)$/u.test(event.inputType) ? "typed"
      : event.inputType.startsWith("delete") ? "deleted" : "other");
    const place = new CellPlace(this.view, cell);
    const plan = event.inputType === "insertText" && event.data ? typingPlan(place, event.data)
      : event.inputType === "deleteContentBackward" ? backspacePlan(place) : null;
    if (!plan) return;
    event.preventDefault();
    event.stopPropagation();
    place.write(plan);
  };

  private readonly onCompositionEnd = (event: Event): void => { if (findCell(event.target)) this.expectCellInput("typed"); };

  private expectCellInput(change: Change): void {
    this.cellInput = change;
    // The table writes while this event is handled, or not at all.
    this.win.clearTimeout(this.cellInputTimer);
    this.cellInputTimer = this.win.setTimeout(() => { this.cellInput = null; }, 0);
  }

  private readonly onSelectionChange = (): void => {
    const cell = this.session?.place.cell ? this.session.place.element() : null;
    if (cell && cell.dataset.composing !== "true") this.queue("other");
  };

  private readonly onFocusOut = (event: FocusEvent): void => {
    const cell = findCell(event.target);
    this.left = cell && new CellPlace(this.view, cell).leave(cell);
    if (!this.session) return;
    this.win.clearTimeout(this.focusTimer);
    this.focusTimer = this.win.setTimeout(() => {
      if (this.session && (!this.session.place.element() || !this.view.dom.ownerDocument.hasFocus())) this.close();
    }, FOCUS_GRACE_MS);
  };
}

function taken(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

const CELL_ATTRIBUTES = ["aria-autocomplete", "aria-haspopup", "aria-expanded", "aria-controls", "aria-activedescendant"];
function setAttributes(element: HTMLElement | null, attributes: Record<string, string> | null): void {
  for (const name of element ? CELL_ATTRIBUTES : []) {
    if (attributes?.[name] === undefined) element!.removeAttribute(name);
    else element!.setAttribute(name, attributes[name]);
  }
}

/** What typing one character writes besides itself: the `]]` of a link, or a step over it. */
export function typingPlan(place: SuggestPlace, text: string): InlinePlan | null {
  const line = text === "[" || text === "]" ? place.line() : null;
  const plan = line && (text === "[" ? planLinkOpen(line.text, line.caret) : planLinkCloseOvertype(line.text, line.caret));
  return plan && !place.inCode(line!.caret) ? plan : null;
}

/** In code `[[]]` is text, and Backspace deletes one character of it. */
export function backspacePlan(place: SuggestPlace): InlinePlan | null {
  const line = place.line(), plan = line && planLinkBackspace(line.text, line.caret);
  return plan && !place.inCode(line.caret) ? plan : null;
}

const suggestController = ViewPlugin.fromClass(SuggestController);

/** Writes a template's title at the caret, or opens the list of titles there. */
export function insertNoteTitle(view: EditorView, template?: string): void {
  const controller = view.plugin(suggestController);
  void controller?.commandPlace().then(place => place === undefined ? undefined : controller.insertTitle(place, template));
}

/** The cell a command was called from, with the focus given back to it. Null when it was called from the text. */
export function commandCell(view: EditorView): Promise<HTMLElement | null> | null {
  const controller = view.plugin(suggestController);
  return controller?.calledFromCell ? controller.commandPlace().then(place => findCell(place?.element() ?? null)) : null;
}

/** Writes a date at the caret for a command, or opens the date picker there. */
export function insertDate(view: EditorView, date: DateCommand): void {
  const controller = view.plugin(suggestController);
  void controller?.commandPlace().then(place => { if (place !== undefined) controller.insertDate(place, date); });
}

export function createInlineSuggestions(): Extension {
  return [
    suggestController,
    EditorView.contentAttributes.of(view => view.plugin(suggestController)?.textAttributes() ?? null),
    Prec.highest(keymap.of([{ key: "Backspace", run: view => {
      if (view.composing || view.compositionStarted) return false;
      const place = new TextPlace(view), plan = backspacePlan(place);
      if (!plan) return false;
      place.write(plan, "delete.backward");
      return true;
    } }])),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (view.composing || view.compositionStarted || from !== to || view.state.selection.main.head !== from) return false;
      const place = new TextPlace(view), plan = typingPlan(place, text);
      if (!plan) return false;
      place.write(plan, "input.type");
      return true;
    }),
  ];
}
