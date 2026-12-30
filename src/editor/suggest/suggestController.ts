import { closeCompletion, completionStatus } from "@codemirror/autocomplete";
import { Extension, Prec, StateEffect } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { InlinePlan, planLinkBackspace, planLinkCloseOvertype, planLinkOpen } from "../../shared/inlineSuggestions";
import { ListArrangement, ListLayout, placeLists } from "../../shared/suggestionLayout";
import { editorScope } from "../editorScope";
import { findCell } from "../table/cellSelection";
import { isTableNavigationModifierHeld, tableNavigationModifierFacet } from "../tableNavigation";
import { linkSuggestions } from "./linkSuggestions";
import { SuggestList, SuggestRow } from "./suggestList";
import { CellPlace, focusedPlace, SuggestPlace, TextPlace, TypedLine } from "./suggestPlace";
import { SuggestContext, SuggestLists, SuggestSource } from "./suggestSource";

/**
 * Suggestions while typing, in the text and in table cells alike: up to two
 * lists around the caret, in the look of the stock suggest widget. The sources
 * say what can be completed and what each row writes; this controller opens
 * and closes the lists, owns the keys while they are open, and keeps them at
 * the caret. Tags and property names, which only occur in the properties at the
 * top of a note, stay on CodeMirror's own completion.
 */
const SOURCES: readonly SuggestSource[] = [linkSuggestions];

/** Rows a Page key moves by: what a full list shows. */
const PAGE = 12;
/** A host that never answers would let held keys pile up; the request times out first. */
const MAX_HELD_KEYS = 20;
/** How long the focus may be away before the lists close: an update from the host moves it for a moment. */
const FOCUS_GRACE_MS = 10;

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
  arrangement: ListArrangement | null;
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
  private readonly cellObserver: ResizeObserver;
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
    document.addEventListener("selectionchange", this.onSelectionChange);
    this.win.addEventListener("resize", this.moved);
  }

  destroy(): void {
    this.destroyed = true;
    const { view, win } = this, document = view.dom.ownerDocument;
    if (this.session) this.clear(this.session);
    win.clearTimeout(this.cellInputTimer);
    win.clearTimeout(this.focusTimer);
    this.cellObserver.disconnect();
    view.dom.removeEventListener("keydown", this.onKeyDown, true);
    view.dom.removeEventListener("beforeinput", this.onBeforeInput, true);
    view.dom.removeEventListener("compositionend", this.onCompositionEnd, true);
    view.dom.removeEventListener("focusout", this.onFocusOut);
    view.dom.removeEventListener("scroll", this.moved, true);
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
    if (session && line && session.place.element() && line.text === session.line.text && line.caret === session.line.caret) this.moved();
    else if (change === "other") this.close();
    else if (session || change === "typed") this.ask(place, line);
  }

  /** Opens the lists for what is being typed at the caret, if anything can complete it. */
  open(): boolean {
    const place = focusedPlace(this.view);
    this.ask(place, place?.line() ?? null);
    return this.session !== null;
  }

  private ask(place: SuggestPlace | null, line: TypedLine | null): void {
    let context: SuggestContext | null = null;
    const source = place && line ? SOURCES.find(each => context = each.context(this.view, place, line)) : undefined;
    if (!place || !line || !source || !context) { this.close(); return; }
    if (this.session && this.session.source !== source) this.close();
    const question = ++this.question;
    const session = this.session ??= { source, place, line, context, lists: null, chosen: -1, waiting: false, held: [], arrangement: null };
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
    const { held } = session;
    Object.assign(session, { lists, waiting: false, held: [], chosen: lists.lower.length ? upper : -1 });
    this.show(this.lower, session.source.lowerName, lists.lower);
    this.show(this.upper, session.source.upperName, lists.upper ?? []);
    if (session.place.cell) {
      this.cellObserver.disconnect();
      const cell = session.place.element();
      if (cell) this.cellObserver.observe(cell);
    }
    this.marked(session);
    this.moved();
    for (const key of held) {
      if (this.session !== session || session.waiting || this.view.composing) return;
      this.press(session, key);
    }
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
      this.upper.place(layout?.upper ?? null);
      this.lower.place(layout?.lower ?? null);
    },
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const { view, session } = this;
    if (event.defaultPrevented || event.isComposing || event.key === "Process" || view.composing || view.compositionStarted) return;
    if (event.key === " " && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      if (event.target === focusedPlace(view)?.element() && this.open()) taken(event);
      return;
    }
    if (!session?.lists || event.ctrlKey || event.altKey || event.metaKey || event.target !== session.place.element()) return;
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
    if (this.session && !this.session.waiting) this.choose(this.session, index, event.shiftKey);
  }

  private choose(session: Session, index: number, keepWords: boolean): void {
    const upper = session.lists?.upper ?? [], row = index < upper.length ? upper[index] : session.lists?.lower[index - upper.length];
    if (!row) return;
    const { place } = session;
    this.close();
    if (row.choose(place, keepWords)) this.open();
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

  private readonly onFocusOut = (): void => {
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
