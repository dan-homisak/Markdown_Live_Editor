import { EditorSelection, Extension, Facet, Range as DecorationRange, StateEffect } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { cellProse, documentProse, ProseBlock, proseCorrection, proseRanges } from "../../shared/proseBlocks";
import { ignoreAllKey, ignoreOnceKey, MAX_QUERIES, MAX_QUERY_TEXT, NO_PROOFING, ProofingAction, ProofingKind, ProofingPageOptions, proseKey, ProseIssue, ProseQuery, removalRange, selectionAsksFor } from "../../shared/proofing";
import { CaretBox } from "../../shared/suggestionLayout";
import { getParsedTables, markdownCellToDisplayText } from "../../shared/tableModel";
import { affectsCellHighlights, setCellHighlight } from "../cellHighlight";
import { focusedElementIn } from "../editorScope";
import { markdownListRangeHidden } from "../markdown/markdownListStructure";
import { markdownRenderTree } from "../markdown/markdownRenderTree";
import { markdownCellParser, MarkdownRange } from "../markdown/markdownSyntax";
import { composingIn } from "../suggest/suggestPlace";
import { isSuggestEvent } from "../suggest/suggestEvents";
import { cellRangeForOffsets, findCell, getCellSelectionOffsets, readCellDisplayValue, setCellSelectionOffsets, TABLE_CELL_SELECTOR } from "../table/cellSelection";
import { editTableCell } from "../table/cellEditors";
import { CardRow, ProofingCard } from "./proofingCard";
import type { ProofingMenu, ProofingMenuRow } from "./proofingMenu";

/**
 * Spelling and grammar in the text, in table cells and in callout titles: underlines, and the
 * corrections in the right-click menu, on hover and at a selected word.
 *
 * Only what is on screen is checked, after typing pauses. The text goes to the host, which answers
 * by the text alone, so an answer is worth keeping for as long as the rules stay the same. Nothing
 * here changes the document except a correction that was chosen, and that is an ordinary edit.
 *
 * Three kinds of place draw their text differently. Ordinary text gets a mark. A cell's DOM must
 * not change under the caret, and a callout's title at rest is drawn by a widget, so those two are
 * painted as CSS highlights.
 */
export interface ProofingConfig {
  readonly options: ProofingPageOptions;
  /** The issues of each text, or null when nobody can say. */
  readonly check: (queries: readonly ProseQuery[]) => Promise<readonly (readonly ProseIssue[])[] | null>;
  readonly act: (action: ProofingAction) => void;
  readonly announce: (message: string) => void;
}
export const proofingConfig = Facet.define<ProofingConfig, ProofingConfig>({
  combine: values => values[0] ?? { options: NO_PROOFING, check: () => Promise.resolve(null), act: () => undefined, announce: () => undefined },
});

const TYPING_PAUSE_MS = 250;
const SCROLL_PAUSE_MS = 60;
const HOVER_MS = 350;
/** How long the pointer may be on its way from the word to the card. */
const LEAVE_MS = 250;
const MAX_ANSWERS = 3000;
const TITLE_SELECTOR = ".mlrt-preview-callout-title";
const KINDS: readonly ProofingKind[] = ["spelling", "grammar"];
const highlightName = (kind: ProofingKind): string => `mlrt-proofing-${kind}`;
const marks: Record<ProofingKind, Decoration> = {
  spelling: Decoration.mark({ class: "mlrt-proofing mlrt-proofing-spelling" }),
  grammar: Decoration.mark({ class: "mlrt-proofing mlrt-proofing-grammar" }),
};
const proofingPlaced = StateEffect.define<null>();

/** An issue where it stands: in the document, or in the text of one cell. */
interface Placed {
  readonly block: ProseBlock;
  readonly issue: ProseIssue;
  /** What to underline, in source order, without the syntax between. */
  readonly ranges: readonly MarkdownRange[];
  readonly from: number;
  readonly to: number;
  readonly cell: { readonly element: HTMLElement; readonly value: string } | null;
}
type Trigger = "hover" | "selection";
interface TypedAt { readonly cell: HTMLElement | null; readonly at: number }

class ProofingController {
  decorations: DecorationSet = Decoration.none;
  private readonly answers = new Map<string, readonly ProseIssue[]>();
  private readonly asked = new Set<string>();
  /** Texts the engine could not check, each on its own. They are not asked about again. */
  private readonly failed = new Set<string>();
  /** Chosen on this page, before the host's settings say the same. */
  private readonly ignoredHere = new Set<string>();
  private readonly acceptedHere = new Set<string>();
  private voice: HTMLElement | null = null;
  private readonly cellBlocks = new Map<string, readonly ProseBlock[]>();
  /** The prose on screen, as of the last look at the document. */
  private blocks: readonly ProseBlock[] = [];
  private stale = true;
  private timer: number | undefined;
  private hoverTimer: number | undefined;
  private leaveTimer: number | undefined;
  private selectionTimer: number | undefined;
  private paintQueued = false;
  private destroyed = false;
  /** Where the caret was left by typing. The word there is not finished. */
  private typed: TypedAt | null = null;
  /** A cell's caret is set again after its text is written, so where it is is read when it is needed. */
  private typedInCell = false;
  /** While a button is down the pointer may be selecting, in the text or across a table's cells. */
  private pressed = false;
  private card: { readonly card: ProofingCard; readonly placed: Placed; readonly trigger: Trigger } | null = null;
  private readonly observer: MutationObserver;
  private readonly win: Window & typeof globalThis;

  constructor(readonly view: EditorView) {
    const document = view.dom.ownerDocument;
    this.win = document.defaultView!;
    // Cells are drawn anew outside transactions, on focus and while typing in them. The callback
    // runs before the browser paints, so no frame shows a cell without its underlines.
    this.observer = new this.win.MutationObserver(records => {
      if (this.destroyed || !this.config.options.active || !records.some(record => affectsCellHighlights(record) || this.drawsTitle(record))) return;
      this.paint();
      this.schedule(TYPING_PAUSE_MS);
    });
    this.observer.observe(view.contentDOM, { childList: true, characterData: true, subtree: true });
    view.dom.addEventListener("input", this.onInput, true);
    view.dom.addEventListener("keydown", this.onKeyDown, true);
    view.dom.addEventListener("keyup", this.onKeyUp, true);
    view.dom.addEventListener("scroll", this.onScroll, true);
    document.addEventListener("pointerdown", this.onPointerDown, true);
    document.addEventListener("pointerup", this.onPointerUp, true);
    document.addEventListener("pointercancel", this.onPointerUp, true);
    document.addEventListener("pointermove", this.onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    document.addEventListener("selectionchange", this.onSelectionChange);
    this.win.addEventListener("blur", this.onBlur);
    this.schedule(0);
  }

  destroy(): void {
    this.voice?.remove();
    this.destroyed = true;
    const { view, win } = this, document = view.dom.ownerDocument;
    this.close();
    for (const timer of [this.timer, this.hoverTimer, this.leaveTimer, this.selectionTimer]) win.clearTimeout(timer);
    this.observer.disconnect();
    view.dom.removeEventListener("input", this.onInput, true);
    view.dom.removeEventListener("keydown", this.onKeyDown, true);
    view.dom.removeEventListener("keyup", this.onKeyUp, true);
    view.dom.removeEventListener("scroll", this.onScroll, true);
    document.removeEventListener("pointerdown", this.onPointerDown, true);
    document.removeEventListener("pointerup", this.onPointerUp, true);
    document.removeEventListener("pointercancel", this.onPointerUp, true);
    document.removeEventListener("pointermove", this.onPointerMove);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    win.removeEventListener("blur", this.onBlur);
    for (const kind of KINDS) setCellHighlight(view, highlightName(kind), []);
  }

  private get config(): ProofingConfig { return this.view.state.facet(proofingConfig); }

  update(update: ViewUpdate): void {
    const before = update.startState.facet(proofingConfig).options, { options } = this.config;
    if (update.docChanged) {
      this.close();
      this.stale = true;
      this.decorations = this.decorations.map(update.changes);
      const did = (event: string): boolean => update.transactions.some(each => each.isUserEvent(event)), inCell = findCell(focusedElementIn(this.view)) !== null;
      this.typedInCell = inCell && (did("input") || did("delete"));
      this.typed = !inCell && (did("input.type") || did("delete")) && update.state.selection.main.empty ? { cell: null, at: update.state.selection.main.head } : null;
      this.schedule(TYPING_PAUSE_MS);
    } else if (update.viewportChanged) {
      this.stale = true;
      this.schedule(SCROLL_PAUSE_MS);
    } else if (update.selectionSet) {
      if (this.card?.trigger === "selection" && !this.card.placed.cell) this.close();
      if (this.typed && !this.typed.cell) this.schedule(SCROLL_PAUSE_MS);
    }
    if (markdownRenderTree(update.state) !== markdownRenderTree(update.startState) && !update.docChanged) {
      this.stale = true;
      this.schedule(SCROLL_PAUSE_MS);
    }
    if (before !== options) {
      if (before.rulesKey !== options.rulesKey) {
        this.answers.clear();
        this.asked.clear();
        this.failed.clear();
        this.acceptedHere.clear();
      }
      if (!options.active) {
        this.close();
        this.decorations = Decoration.none;
        this.queuePaint();
      }
      this.schedule(0);
    }
    if (update.transactions.some(each => each.effects.some(effect => effect.is(proofingPlaced)))) this.decorations = this.marksFor();
  }

  // --- Looking at the document and asking about it ---------------------------------------

  private schedule(delay: number): void {
    this.win.clearTimeout(this.timer);
    this.timer = this.win.setTimeout(() => this.look(), delay);
  }

  /** Input that is not finished: nothing is drawn or moved until it is. */
  private busy(): boolean { return this.pressed || composingIn(this.view); }

  private look(): void {
    // A page that comes back is looked at then.
    if (this.destroyed || !this.config.options.active || this.view.dom.ownerDocument.hidden) return;
    if (this.busy()) return this.schedule(TYPING_PAUSE_MS);
    if (this.typedInCell) {
      this.typed = this.caretInCell();
      this.typedInCell = false;
    }
    this.read();
    this.show();
    const queries = new Map<string, ProseQuery>();
    for (const { text, fragment } of [...this.blocks, ...this.cells().flatMap(cell => this.blocksOf(readCellDisplayValue(cell)))]) {
      const query = { text, fragment }, key = proseKey(query);
      if (!this.answers.has(key) && !this.asked.has(key) && !this.failed.has(key)) queries.set(key, query);
    }
    if (queries.size > 0) void this.ask([...queries.values()]).then(answered => { if (answered && !this.destroyed) this.show(); });
  }

  private read(): void {
    if (!this.stale) return;
    const { state } = this.view;
    this.blocks = documentProse(state.doc, markdownRenderTree(state), getParsedTables(state.doc), this.view.visibleRanges);
    this.stale = false;
  }

  /** Asks about texts, in questions of a bounded size. False when the rules changed meanwhile, or nobody can say. */
  private async ask(queries: readonly ProseQuery[]): Promise<boolean> {
    const { options: { rulesKey }, check } = this.config;
    let answered = false;
    for (const query of queries) this.asked.add(proseKey(query));
    for (let at = 0; at < queries.length;) {
      let end = at, length = 0;
      while (end < queries.length && end - at < MAX_QUERIES && (end === at || length + queries[end].text.length <= MAX_QUERY_TEXT)) length += queries[end++].text.length;
      const part = queries.slice(at, end), issues = await check(part);
      if (this.destroyed || this.config.options.rulesKey !== rulesKey) return false;
      part.forEach((query, index) => {
        this.asked.delete(proseKey(query));
        if (issues) this.answers.set(proseKey(query), issues[index] ?? []);
      });
      at = end;
      if (issues) answered = true;
      else if (part.length === 1) this.failed.add(proseKey(part[0]));
      // One text among them may be what the engine cannot take. Asked one by one, the others are answered.
      else for (const query of part) {
        answered = await this.ask([query]) || answered;
        if (this.destroyed || this.config.options.rulesKey !== rulesKey) return false;
      }
    }
    while (this.answers.size > MAX_ANSWERS) this.answers.delete(this.answers.keys().next().value!);
    while (this.failed.size > MAX_ANSWERS) this.failed.delete(this.failed.keys().next().value!);
    return answered;
  }

  private blocksOf(value: string): readonly ProseBlock[] {
    let blocks = this.cellBlocks.get(value);
    if (!blocks) {
      if (this.cellBlocks.size >= MAX_ANSWERS) this.cellBlocks.clear();
      this.cellBlocks.set(value, blocks = cellProse(value, markdownCellParser.parse(value)));
    }
    return blocks;
  }

  /** The cells on screen. A large table has thousands, so its rows are searched, not walked through. */
  private cells(): HTMLElement[] {
    const { top, bottom } = this.view.scrollDOM.getBoundingClientRect(), cells: HTMLElement[] = [];
    for (const table of Array.from(this.view.contentDOM.querySelectorAll<HTMLElement>(".mlrt-table-widget"))) {
      const box = table.getBoundingClientRect();
      if (box.bottom < top || box.top > bottom) continue;
      const rows = table.querySelectorAll<HTMLElement>("tr");
      let from = 0, to = rows.length;
      while (from < to) {
        const middle = (from + to) >>> 1;
        if (rows[middle].getBoundingClientRect().bottom < top) from = middle + 1;
        else to = middle;
      }
      for (; from < rows.length && rows[from].getBoundingClientRect().top <= bottom; from++) cells.push(...Array.from(rows[from].querySelectorAll<HTMLElement>(TABLE_CELL_SELECTOR)));
    }
    return cells;
  }

  // --- What is an issue here ---------------------------------------------------------------

  private placed(blocks: readonly ProseBlock[], cell: Placed["cell"]): Placed[] {
    const { ignored } = this.config.options;
    return blocks.flatMap(block => (this.answers.get(proseKey(block)) ?? []).flatMap(issue => {
      const all = ignoreAllKey(block.text, issue), one = ignoreOnceKey(block.text, issue), ranges = proseRanges(block, issue.from, issue.to);
      if (ranges.length === 0 || ignored.includes(all) || ignored.includes(one) || this.ignoredHere.has(all) || this.ignoredHere.has(one) ||
          this.acceptedHere.has(issue.kind === "spelling" ? wordOf(block, issue) : `rule:${issue.rule}`)) return [];
      return [{ block, issue, ranges, from: ranges[0].from, to: ranges.at(-1)!.to, cell }];
    }));
  }

  private inText(): Placed[] {
    this.read();
    return this.placed(this.blocks, null);
  }

  private inCell(element: HTMLElement): Placed[] {
    if (element.dataset.composing === "true") return [];
    const value = readCellDisplayValue(element);
    return this.placed(this.blocksOf(value), { element, value });
  }

  /** Whether the caret is still in or at the end of the word that is being typed. */
  private unfinished({ from, to, cell }: Placed): boolean {
    const typed = this.typedInCell ? this.caretInCell() : this.typed;
    if (!typed || typed.cell !== (cell?.element ?? null) || typed.at < from || typed.at > to) return false;
    const caret = typed.cell ? getCellSelectionOffsets(typed.cell)?.head : this.view.state.selection.main.head;
    return caret === typed.at;
  }

  private caretInCell(): TypedAt | null {
    const cell = findCell(focusedElementIn(this.view)), caret = cell && getCellSelectionOffsets(cell);
    return caret ? { cell, at: caret.head } : null;
  }

  // --- Underlines --------------------------------------------------------------------------

  private show(): void {
    if (this.stale) return;
    // An answer can come at any time.
    if (this.busy()) return this.schedule(TYPING_PAUSE_MS);
    this.view.dispatch({ effects: proofingPlaced.of(null) });
    this.paint();
  }

  private marksFor(): DecorationSet {
    const { options } = this.config, ranges: DecorationRange<Decoration>[] = [];
    if (!options.active || !options.underlines || this.stale) return Decoration.none;
    for (const placed of this.placed(this.blocks, null)) {
      if (!this.unfinished(placed)) for (const range of placed.ranges) ranges.push(marks[placed.issue.kind].range(range.from, range.to));
    }
    return Decoration.set(ranges, true);
  }

  private queuePaint(): void {
    if (this.paintQueued) return;
    this.paintQueued = true;
    queueMicrotask(() => { this.paintQueued = false; if (!this.destroyed) this.paint(); });
  }

  private paint(): void {
    const { options } = this.config, painted: Record<ProofingKind, Range[]> = { spelling: [], grammar: [] };
    if (options.active && options.underlines) {
      for (const cell of this.cells()) for (const placed of this.inCell(cell)) if (!this.unfinished(placed)) painted[placed.issue.kind].push(...this.domRanges(placed));
      const titles = this.stale ? [] : this.titles();
      if (titles.length > 0) for (const placed of this.placed(this.blocks, null)) painted[placed.issue.kind].push(...this.titleRanges(placed, titles));
    }
    for (const kind of KINDS) setCellHighlight(this.view, highlightName(kind), painted[kind]);
  }

  private drawsTitle({ target, addedNodes }: MutationRecord): boolean {
    return target instanceof Element && Array.from(addedNodes).some(node => node instanceof Element && (node.matches(TITLE_SELECTOR) || node.querySelector(TITLE_SELECTOR)));
  }

  private titles(): HTMLElement[] { return Array.from(this.view.contentDOM.querySelectorAll<HTMLElement>(".mlrt-preview-callout[data-preview-from]")); }

  /** The page's ranges for an issue in a callout title that is drawn by its widget. */
  private titleRanges({ ranges, from }: Placed, titles = this.titles()): Range[] {
    const { doc } = this.view.state, line = doc.lineAt(from);
    for (const widget of titles) {
      const start = Number(widget.dataset.previewFrom), text = widget.querySelector(TITLE_SELECTOR)?.lastChild;
      if (start < line.from || start > from || !(text instanceof this.win.Text)) continue;
      // The widget writes a space and then the title as it is in the source.
      const title = text.data.slice(1), titleFrom = line.from + line.text.lastIndexOf(title);
      if (titleFrom < line.from || ranges.some(range => range.from < titleFrom || range.to > titleFrom + title.length)) return [];
      return ranges.map(range => domRange(text, range.from - titleFrom + 1, text, range.to - titleFrom + 1));
    }
    return [];
  }

  private domRanges(placed: Placed): Range[] {
    if (placed.cell) return placed.ranges.flatMap(({ from, to }) => cellRangeForOffsets(placed.cell!.element, from, to) ?? []);
    const title = this.titleRanges(placed);
    if (title.length > 0) return title;
    return placed.ranges.map(({ from, to }) => {
      const start = this.view.domAtPos(from, 1), end = this.view.domAtPos(to, -1);
      return domRange(start.node, start.offset, end.node, end.offset);
    });
  }

  private boxes(placed: Placed): DOMRect[] {
    return this.domRanges(placed).flatMap(range => Array.from(range.getClientRects())).filter(box => box.width > 0);
  }

  // --- The issue under the pointer, or selected ----------------------------------------------

  /** Also finds what is not underlined: with the underlines off, and in a word that is being typed. */
  at(x: number, y: number): Placed | null {
    if (!this.config.options.active) return null;
    const element = this.view.dom.ownerDocument.elementFromPoint(x, y);
    if (!element || !this.view.contentDOM.contains(element)) return null;
    const cell = findCell(element);
    let candidates: Placed[];
    if (cell) candidates = this.inCell(cell);
    else if (element.closest(TITLE_SELECTOR)) candidates = this.inText().filter(placed => this.titleRanges(placed).length > 0);
    else {
      const position = this.view.posAtCoords({ x, y });
      candidates = position === null ? [] : this.inText().filter(({ from, to }) => position >= from && position <= to);
    }
    return candidates.find(placed => this.boxes(placed).some(box => x >= box.left - 1 && x <= box.right + 1 && y >= box.top - 2 && y <= box.bottom + 3)) ?? null;
  }

  private selected(): Placed | null {
    const focused = focusedElementIn(this.view), cell = findCell(focused);
    let from: number, to: number, candidates: Placed[];
    if (cell) {
      const selection = getCellSelectionOffsets(cell);
      if (!selection) return null;
      ({ from, to } = { from: Math.min(selection.anchor, selection.head), to: Math.max(selection.anchor, selection.head) });
      candidates = this.inCell(cell);
    } else {
      if (focused !== this.view.contentDOM || this.view.state.selection.ranges.length !== 1) return null;
      ({ from, to } = this.view.state.selection.main);
      candidates = this.inText();
    }
    if (from === to) return null;
    return candidates.find(placed => {
      if (from >= placed.to || to <= placed.from) return false;
      const { parts, text } = placed.block, first = parts.find(part => from < part.from + part.length), last = parts.filter(part => part.from < to).at(-1);
      return !!first && !!last && selectionAsksFor(text, { from: first.at + Math.max(0, from - first.from), to: last.at + Math.min(last.length, to - last.from) }, placed.issue);
    }) ?? null;
  }

  // --- Corrections ----------------------------------------------------------------------------

  private change({ block, issue, cell }: Placed, correction: string): ReturnType<typeof proseCorrection> {
    const { from, to } = correction ? issue : removalRange(block.text, issue.from, issue.to);
    return proseCorrection(cell ? cell.value : this.view.state.doc, block, from, to, correction);
  }

  private corrections(placed: Placed): readonly string[] {
    return placed.issue.suggestions.filter(correction => this.change(placed, correction));
  }

  /** Writes a correction as one edit, with the caret after the word. */
  private correct(placed: Placed, correction: string): void {
    this.close();
    const change = this.change(placed, correction), { cell } = placed;
    if (!change || this.view.state.readOnly || cell && (!cell.element.isConnected || readCellDisplayValue(cell.element) !== cell.value)) {
      this.config.announce("The text changed. Open the corrections again.");
      return;
    }
    const caret = placed.to + change.insert.length - (change.to - change.from);
    if (cell) {
      cell.element.focus({ preventScroll: true });
      editTableCell(cell.element, { value: cell.value.slice(0, change.from) + change.insert + cell.value.slice(change.to), caretOffset: Math.max(change.from, caret) });
      return;
    }
    this.view.dispatch({ changes: change, selection: EditorSelection.cursor(Math.max(change.from, caret)), userEvent: "input.proofing" });
    this.view.focus();
  }

  private accept(placed: Placed): void {
    const { block, issue } = placed;
    if (issue.kind === "spelling") {
      const word = wordOf(block, issue);
      this.acceptedHere.add(word);
      this.config.act({ action: "addWord", word });
      this.config.announce(`Added “${word}” to the dictionary.`);
    } else {
      this.acceptedHere.add(`rule:${issue.rule}`);
      this.config.act({ action: "disableRule", rule: issue.rule });
      this.config.announce("This is not checked for any more. The setting “Disabled Rules” brings it back.");
    }
    this.close();
    this.show();
  }

  private ignore({ block, issue }: Placed, all: boolean): void {
    const key = (all ? ignoreAllKey : ignoreOnceKey)(block.text, issue);
    this.ignoredHere.add(key);
    this.config.act({ action: "ignore", key });
    this.close();
    this.show();
  }

  private otherChoices(placed: Placed): { label: string; action: string; run: () => void }[] {
    return [
      { label: placed.issue.kind === "spelling" ? "Add to Dictionary" : "Don't Check for This", action: "proofing-accept", run: () => this.accept(placed) },
      { label: "Ignore Once", action: "proofing-ignore-once", run: () => this.ignore(placed, false) },
      { label: "Ignore All", action: "proofing-ignore-all", run: () => this.ignore(placed, true) },
    ];
  }

  menu(x: number, y: number): ProofingMenu | null {
    const { options, act } = this.config;
    if (!options.active) return null;
    this.close();
    this.win.clearTimeout(this.hoverTimer);
    const placed = this.at(x, y), first: ProofingMenuRow[] = [];
    if (placed) {
      const corrections = this.corrections(placed);
      if (placed.issue.kind === "grammar") first.push({ kind: "reason", text: reasonOf(placed) });
      else if (corrections.length === 0) first.push({ kind: "reason", text: "No suggestions" });
      for (const correction of corrections) first.push({ kind: "row", label: labelOf(placed, correction), action: "proofing-correction", run: () => this.correct(placed, correction) });
      if (corrections.length > 0) first.push({ kind: "separator" });
      for (const choice of this.otherChoices(placed)) first.push({ kind: "row", ...choice });
      first.push({ kind: "separator" });
    }
    const toggle = (setting: "underlines" | "suggestOnHover", label: string): ProofingMenuRow =>
      ({ kind: "row", label, action: `proofing-${setting}`, checked: options[setting], run: () => act({ action: "toggle", setting, value: !options[setting] }) });
    return { first, chooses: placed !== null && this.corrections(placed).length > 0, last: [{ kind: "separator" }, toggle("underlines", "Underline Spelling and Grammar"), toggle("suggestOnHover", "Suggestions on Hover"),
      { kind: "row", label: "Spelling and Grammar Settings…", action: "proofing-settings", run: () => act({ action: "openSettings" }) }] };
  }

  // --- The card at the word --------------------------------------------------------------------

  private open(placed: Placed, trigger: Trigger): void {
    if (this.card && sameIssue(this.card.placed, placed)) return;
    this.close();
    const box = this.boxes(placed)[0], shown = this.view.scrollDOM.getBoundingClientRect();
    if (!box || box.bottom < shown.top || box.top > shown.bottom) return;
    const rows: CardRow[] = this.corrections(placed).map(correction => ({ label: labelOf(placed, correction), run: () => this.correct(placed, correction) }));
    rows.push(...this.otherChoices(placed).map(({ label, run }) => ({ label, run, secondary: true })));
    const card = new ProofingCard(this.view.dom.ownerDocument, trigger === "selection", reasonOf(placed), rows, row => row.run());
    card.place(box satisfies CaretBox, this.win.innerWidth, this.win.innerHeight);
    this.card = { card, placed, trigger };
    if (trigger === "selection") this.say(`${reasonOf(placed)} ${card.spoken()}`);
  }

  /** For a screen reader alone, because the keys stay in the text. Everyone else sees the card. */
  private say(text: string): void {
    if (!this.voice) {
      this.voice = this.view.dom.ownerDocument.createElement("div");
      this.voice.className = "mlrt-proofing-voice";
      this.voice.setAttribute("role", "status");
      this.view.dom.ownerDocument.body.append(this.voice);
    }
    this.voice.textContent = text;
  }

  private close(): void {
    this.win.clearTimeout(this.leaveTimer);
    this.leaveTimer = undefined;
    this.card?.card.destroy();
    this.card = null;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const { card } = this;
    this.win.clearTimeout(this.hoverTimer);
    // The caret leaves the word, and the word is finished.
    if (/^(?:Arrow|Home|End|Page)/u.test(event.key)) this.typedInCell = false;
    if (!card) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.isComposing;
    if (plain && event.key === "Escape") this.close();
    else if (card.trigger === "selection" && plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      card.card.move(event.key === "ArrowDown" ? 1 : -1);
      this.say(card.card.spoken());
    }
    else if (card.trigger === "selection" && plain && event.key === "Enter" && card.card.current()) card.card.current()?.run();
    else {
      // Any other key is for the text: a letter replaces the word as it always does.
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) this.close();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  /** Selecting with the keys ends when Shift is let go. */
  private readonly onKeyUp = (event: KeyboardEvent): void => { if (event.key === "Shift") this.askForSelection(); };

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.pressed = true;
    this.typedInCell = false;
    this.win.clearTimeout(this.hoverTimer);
    if (!isSuggestEvent(event)) this.close();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.pressed = false;
    if (event.button === 0 && event.target instanceof Node && this.view.contentDOM.contains(event.target)) this.askForSelection();
  };

  private askForSelection(): void {
    const { options } = this.config;
    if (!options.active || !options.suggestOnSelection) return;
    this.win.clearTimeout(this.selectionTimer);
    // The selection is read once the editor has taken it over from the browser.
    this.selectionTimer = this.win.setTimeout(() => {
      const placed = this.destroyed || composingIn(this.view) || this.menuOpen() ? null : this.selected();
      if (placed) this.open(placed, "selection");
    }, 30);
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const { options } = this.config, { clientX: x, clientY: y } = event;
    // The button can have been let go outside the window.
    if (event.buttons === 0) this.pressed = false;
    this.win.clearTimeout(this.hoverTimer);
    if (this.card?.trigger === "hover") {
      const near = isSuggestEvent(event) || this.boxes(this.card.placed).some(box => x >= box.left - 4 && x <= box.right + 4 && y >= box.top - 4 && y <= box.bottom + 8);
      if (near) { this.win.clearTimeout(this.leaveTimer); this.leaveTimer = undefined; }
      else this.leaveTimer ??= this.win.setTimeout(() => { if (this.card?.trigger === "hover") this.close(); }, LEAVE_MS);
      return;
    }
    if (!options.active || !options.suggestOnHover || this.card || event.buttons !== 0 || !(event.target instanceof Node) || !this.view.contentDOM.contains(event.target)) return;
    this.hoverTimer = this.win.setTimeout(() => {
      if (this.destroyed || this.card || this.menuOpen() || composingIn(this.view)) return;
      const placed = this.at(x, y);
      if (placed && !this.unfinished(placed)) this.open(placed, "hover");
    }, HOVER_MS);
  };

  private menuOpen(): boolean {
    return this.view.dom.ownerDocument.querySelector(".mlrt-clipboard-menu, .mlrt-table-structure-menu, .mlrt-suggest-widget") !== null;
  }

  private readonly onInput = (event: Event): void => {
    const cell = findCell(event.target);
    if (!cell) return;
    this.close();
    const caret = getCellSelectionOffsets(cell);
    this.typed = caret ? { cell, at: caret.head } : null;
  };

  private readonly onSelectionChange = (): void => {
    const { typed } = this;
    if (typed?.cell && getCellSelectionOffsets(typed.cell)?.head !== typed.at) { this.typed = null; this.schedule(SCROLL_PAUSE_MS); }
  };

  private readonly onScroll = (): void => {
    this.win.clearTimeout(this.hoverTimer);
    this.close();
    this.schedule(SCROLL_PAUSE_MS);
  };

  private readonly onBlur = (): void => { this.pressed = false; this.win.clearTimeout(this.hoverTimer); this.close(); };

  private readonly onVisibilityChange = (): void => { if (!this.view.dom.ownerDocument.hidden) this.schedule(0); };

  // --- The next issue, anywhere in the document --------------------------------------------------

  async next(): Promise<void> {
    const { options, announce } = this.config, { state } = this.view, { doc } = state;
    if (!options.active) return announce("Spelling and grammar are not checked here.");
    if (this.busy()) return;
    this.close();
    interface Spot { readonly from: number; readonly blocks: readonly ProseBlock[]; readonly cell?: CellAddress & { value: string } }
    // A table in a folded list item is not on the page, and none of its cells can be gone to.
    const tables = getParsedTables(doc), shown = tables.filter(table => !markdownListRangeHidden(state, table));
    const spots: Spot[] = documentProse(doc, markdownRenderTree(state), tables, [{ from: 0, to: doc.length }]).map(block => ({ from: block.from, blocks: [block] }));
    for (const table of shown) [table.header, ...table.body].forEach((row, index) => row.cells.slice(0, table.columnCount).forEach((cell, column) => {
      const value = markdownCellToDisplayText(cell.raw), blocks = this.blocksOf(value);
      if (blocks.length > 0) spots.push({ from: cell.start, blocks, cell: { table: table.from, row: index, column, value } });
    }));
    spots.sort((a, b) => a.from - b.from);
    const focused = findCell(focusedElementIn(this.view)), offsets = focused && getCellSelectionOffsets(focused), at = focused && cellAddress(focused);
    const here = at ? spots.findIndex(({ cell }) => cell && cell.table === at.table && cell.row === at.row && cell.column === at.column) : -1;
    // A cell without prose is no spot. What comes next is what stands after it in the source.
    const own = at && tables.find(table => table.from === at.table), row = own && (at.row === 0 ? own.header : own.body[at.row - 1]);
    const caret = here >= 0 ? Math.max(offsets?.anchor ?? 0, offsets?.head ?? 0) : at ? row?.cells[at.column]?.start ?? at.table : state.selection.main.to;
    const isAfter = (spot: Spot, index: number, placed: Placed): boolean => index === here ? placed.from >= caret : here < 0 && !spot.cell && placed.from >= caret;
    const start = here >= 0 ? here : Math.max(0, spots.findIndex(spot => (spot.blocks.at(-1)?.to ?? 0) >= caret && !spot.cell || spot.cell && spot.from >= caret));
    // Once around, and the first spot again for what comes before the caret in it.
    for (let step = 0; step <= spots.length; step += 40) {
      const part = Array.from({ length: Math.min(40, spots.length + 1 - step) }, (_, index) => (start + step + index) % Math.max(1, spots.length));
      const unknown = part.flatMap(index => spots[index]?.blocks ?? []).filter(block => !this.answers.has(proseKey(block)) && !this.failed.has(proseKey(block)));
      if (unknown.length > 0 && !await this.ask(unknown)) return announce("Spelling and grammar cannot be checked right now.");
      if (this.destroyed || this.view.state.doc !== doc || this.busy()) return;
      for (let index = 0; index < part.length; index++) {
        const spot = spots[part[index]], first = step + index === 0;
        if (!spot) continue;
        const found = this.placed(spot.blocks, null).filter(placed => (!first || isAfter(spot, part[index], placed) || here < 0 && !!spot.cell) && (spot.cell || !this.folded(placed)));
        if (found.length > 0) return this.go(found[0], spot.cell);
      }
    }
    announce("No spelling or grammar issues found.");
  }

  private folded({ from, to }: Placed): boolean { return markdownListRangeHidden(this.view.state, { from, to }); }

  private cellAt({ table, row, column }: CellAddress): HTMLElement | null {
    const kind = row === 0 ? '[data-row-kind="header"]' : `[data-row-kind="body"][data-row-index="${row - 1}"]`;
    return this.view.contentDOM.querySelector<HTMLElement>(`.mlrt-table-widget[data-src-from="${table}"] ${TABLE_CELL_SELECTOR}${kind}[data-column="${column}"]`);
  }

  private go(placed: Placed, cell: CellAddress | undefined): void {
    if (!cell) {
      this.view.dispatch({ selection: EditorSelection.range(placed.from, placed.to), effects: EditorView.scrollIntoView(placed.from, { y: "center" }), userEvent: "select.proofing" });
      this.view.focus();
      this.openAfterScrolling(() => this.selected());
      return;
    }
    this.view.dispatch({ effects: EditorView.scrollIntoView(cell.table, { y: "nearest" }) });
    let attempts = 10;
    const show = (): void => {
      const element = this.cellAt(cell);
      if (this.destroyed || !element && attempts-- <= 0) return;
      if (!element) { this.win.requestAnimationFrame(show); return; }
      element.scrollIntoView({ block: "center", inline: "nearest" });
      element.focus({ preventScroll: true });
      setCellSelectionOffsets(element, placed.from, placed.to);
      this.openAfterScrolling(() => this.selected());
    };
    this.win.requestAnimationFrame(show);
  }

  /** Scrolling closes a card, so it opens once the page rests. */
  private openAfterScrolling(find: () => Placed | null): void {
    this.win.clearTimeout(this.selectionTimer);
    this.selectionTimer = this.win.setTimeout(() => {
      const placed = this.destroyed ? null : find();
      if (placed) this.open(placed, "selection");
    }, 120);
  }
}

/** A cell by its table's place in the source. The header is row 0. */
interface CellAddress { readonly table: number; readonly row: number; readonly column: number }

function cellAddress(cell: HTMLElement): CellAddress {
  const { rowKind, rowIndex, column } = cell.dataset, table = cell.closest<HTMLElement>(".mlrt-table-widget")?.dataset.srcFrom;
  return { table: Number(table ?? -1), row: rowKind === "header" ? 0 : Number(rowIndex ?? 0) + 1, column: Number(column ?? 0) };
}

function domRange(start: Node, startOffset: number, end: Node, endOffset: number): Range {
  const range = start.ownerDocument!.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  return range;
}

function wordOf(block: ProseBlock, issue: ProseIssue): string {
  return block.text.slice(issue.from, issue.to).replace(/['’]s$/u, "");
}

function sameIssue(a: Placed, b: Placed): boolean {
  return a.from === b.from && a.to === b.to && a.cell?.element === b.cell?.element && a.issue === b.issue;
}

/** What the engine says, without the marks it sets names in. */
function reasonOf({ issue, block }: Placed): string {
  return issue.kind === "spelling" ? `Not in the dictionary: “${block.text.slice(issue.from, issue.to)}”` : issue.message.replace(/`([^`]*)`/gu, "“$1”");
}

function labelOf({ block, issue }: Placed, correction: string): string {
  return correction || `Remove “${block.text.slice(issue.from, issue.to).trim()}”`;
}

const proofingController = ViewPlugin.fromClass(ProofingController, { decorations: controller => controller.decorations });

/** The rows for a right-click menu opened at a point, or null where nothing is checked. */
export function proofingMenuAt(view: EditorView, x: number, y: number): ProofingMenu | null {
  return view.plugin(proofingController)?.menu(x, y) ?? null;
}

export function goToNextIssue(view: EditorView): void {
  void view.plugin(proofingController)?.next();
}

export function createProofing(config: ProofingConfig): Extension {
  return [proofingConfig.of(config), proofingController];
}
