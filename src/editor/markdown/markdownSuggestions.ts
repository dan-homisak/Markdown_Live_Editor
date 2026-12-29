import {
  acceptCompletion, autocompletion, closeCompletion, Completion, CompletionContext, CompletionResult, completionKeymap, completionStatus,
  moveCompletionSelection, pickedCompletion, selectedCompletion, selectedCompletionIndex, setSelectedCompletion, startCompletion,
} from "@codemirror/autocomplete";
import { SyntaxNode } from "@lezer/common";
import { EditorState, Extension, Facet, Prec, TransactionSpec } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { parse } from "yaml";
import { normalizeTag } from "../../shared/noteMetadata";
import { MAX_SUGGESTION_EXCLUDES, MAX_SUGGESTION_QUERY_LENGTH, Suggestion, SuggestionKind } from "../../shared/noteSuggestions";
import { propertyBounds, propertyCompletions } from "./markdownProperties";
import { markdownRenderTree } from "./markdownRenderTree";

/**
 * Suggestions while typing, in the stock editor's suggest widget: notes
 * after `[[`, tags in a note's `tags` property, and the property names the
 * properties block offers. Typing the second `[` of `[[` also writes the
 * closing `]]`. Only the host can see the folder, so notes and tags come
 * from a provider; without one, wikilinks and tags get no suggestions.
 */

/** Asks for suggestions; null when there is no answer. */
export type MarkdownSuggestionProvider =
  (kind: SuggestionKind, query: string, exclude: readonly string[]) => Promise<readonly Suggestion[] | null>;

const providerFacet = Facet.define<MarkdownSuggestionProvider | null, MarkdownSuggestionProvider | null>({
  combine: values => values.find(value => value !== null) ?? null,
});

/** The source of note and tag suggestions for this editor. */
export function markdownSuggestionProvider(provider: MarkdownSuggestionProvider | null): Extension {
  return providerFacet.of(provider);
}

/** Text in these nodes is code or markup, where `[[` is not a link. */
const CODE_NODES = new Set(["InlineCode", "CodeText", "CodeMark", "CodeInfo", "FencedCode", "CodeBlock",
  "Comment", "CommentBlock", "HTMLBlock", "HTMLTag"]);

function inCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = markdownRenderTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (CODE_NODES.has(node.name)) return true;
  }
  return false;
}

/** The single caret, or null for a selection or several cursors. */
function caret(state: EditorState): number | null {
  const { ranges, main } = state.selection;
  return ranges.length === 1 && main.empty ? main.head : null;
}

export interface WikiLinkCompletionContext {
  /** Just after `[[`. */
  readonly from: number;
  /** Where the link's target ends: before `|`, `#` or `]]`, or the caret when the link is not closed. */
  readonly to: number;
  /** What has been typed of the target. */
  readonly query: string;
  /** Where the link's closing `]]` starts, or -1 when it has none on this line. */
  readonly closer: number;
}

/**
 * The wikilink target the caret is typing, or null: after `[[` on the same
 * line, with no `]`, `[`, `|` or `#` between it and the caret, and not in code.
 */
export function wikiLinkCompletionContext(state: EditorState, pos: number): WikiLinkCompletionContext | null {
  const line = state.doc.lineAt(pos), before = line.text.slice(0, pos - line.from);
  const open = before.lastIndexOf("[[");
  if (open < 0 || before[open - 1] === "\\") return null;
  const query = before.slice(open + 2);
  if (/[[\]|#]/u.test(query) || query.length > MAX_SUGGESTION_QUERY_LENGTH) return null;
  if (inCode(state, pos)) return null;
  const after = line.text.slice(pos - line.from), close = after.indexOf("]]"), next = after.indexOf("[[");
  const closer = close >= 0 && (next < 0 || next > close) && !after.slice(0, close).includes("[") ? pos + close : -1;
  const end = closer < 0 ? 0 : after.slice(0, close).search(/[|#]/u);
  return { from: line.from + open + 2, to: closer < 0 ? pos : pos + (end < 0 ? close : end), query, closer };
}

/**
 * Typing the second `[` of `[[` writes `]]` after the caret in the same
 * step, so one Undo removes all of it. Only where the link would end
 * anyway: at the end of the line, or before a space or closing punctuation.
 */
export function planWikiLinkOpen(state: EditorState, from: number, to: number, text: string): TransactionSpec | null {
  if (text !== "[" || from !== to || state.readOnly || caret(state) !== from) return null;
  const line = state.doc.lineAt(from), before = line.text.slice(0, from - line.from), after = line.text.slice(from - line.from);
  if (!before.endsWith("[") || before.endsWith("[[") || before.endsWith("\\[")) return null;
  if (after && !/^[\s)\]}>.,;:!?]/u.test(after)) return null;
  if (inCode(state, from)) return null;
  const present = /^\]{0,2}/u.exec(after)![0].length;
  return { changes: { from, insert: `[${"]".repeat(2 - present)}` }, selection: { anchor: from + 1 },
    userEvent: "input.type", scrollIntoView: true };
}

/** Typing `]` before a wikilink's own `]` steps over it instead of adding one. */
export function planWikiLinkCloseOvertype(state: EditorState, from: number, to: number, text: string): TransactionSpec | null {
  if (text !== "]" || from !== to || state.readOnly || caret(state) !== from) return null;
  const line = state.doc.lineAt(from), before = line.text.slice(0, from - line.from);
  if (line.text[from - line.from] !== "]" || !/\[\[[^[\]\n]*\]?$/u.test(before) || inCode(state, from)) return null;
  if (before.endsWith("]") && line.text[from - line.from + 1] === "]") return null;
  return { selection: { anchor: from + 1 }, userEvent: "input.type", scrollIntoView: true };
}

/** Backspace in an empty `[[]]` takes back what typing the second `[` added. */
export function planWikiLinkBackspace(state: EditorState): TransactionSpec | null {
  const pos = caret(state);
  if (pos === null || state.readOnly) return null;
  const line = state.doc.lineAt(pos), before = line.text.slice(0, pos - line.from), after = line.text.slice(pos - line.from);
  if (!before.endsWith("[[") || before.endsWith("[[[") || before.endsWith("\\[[") || !after.startsWith("]]") || after.startsWith("]]]")) return null;
  // In code `[[]]` is text, and Backspace deletes one character of it.
  if (inCode(state, pos)) return null;
  return { changes: { from: pos - 1, to: pos + 2 }, selection: { anchor: pos - 1 }, userEvent: "delete.backward" };
}

/**
 * Writes a chosen note into the link being typed and puts the caret after
 * its `]]`, adding the `]]` when the link has none. A label the link
 * already has is kept, and an alias then adds none.
 */
export function planWikiLinkCompletion(state: EditorState, insert: string): TransactionSpec | null {
  const pos = caret(state), link = pos === null ? null : wikiLinkCompletionContext(state, pos);
  if (!link) return null;
  const bar = insert.indexOf("|"), target = bar < 0 ? insert : insert.slice(0, bar), alias = bar < 0 ? "" : insert.slice(bar);
  if (link.closer < 0) {
    const text = `${target}${alias}]]`;
    return { changes: { from: link.from, to: link.to, insert: text }, selection: { anchor: link.from + text.length },
      userEvent: "input.complete", scrollIntoView: true };
  }
  const tail = state.sliceDoc(link.to, link.closer);
  const changes = state.changes([{ from: link.from, to: link.to, insert: target },
    ...(alias && !tail.includes("|") ? [{ from: link.closer, insert: alias }] : [])]);
  return { changes, selection: { anchor: changes.mapPos(link.closer + 2, 1) }, userEvent: "input.complete", scrollIntoView: true };
}

export interface TagCompletionContext {
  /** The tag being typed, from its first character to the end of what it replaces. */
  readonly from: number;
  readonly to: number;
  /** What has been typed of it, without `#`. */
  readonly query: string;
  /** The tags the note already lists, apart from the one being typed. */
  readonly exclude: readonly string[];
}

const indentOf = (text: string): number => /^[ \t]*/u.exec(text)![0].length;
const TAG_KEYS = new Set(["tags", "tag"]);

/** The tags the properties list, apart from the value at `from`..`to`. */
function listedTags(state: EditorState, from: number, to: number): string[] {
  const bounds = propertyBounds(state.doc);
  if (!bounds) return [];
  let yaml: unknown;
  try {
    // An empty string in place of the tag being typed keeps `[a, , b]` valid YAML.
    yaml = parse(`${state.sliceDoc(bounds.contentFrom, from)}""${state.sliceDoc(to, bounds.contentTo)}`, { uniqueKeys: false });
  } catch { return []; }
  if (!yaml || typeof yaml !== "object") return [];
  const value = (yaml as Record<string, unknown>).tags ?? (yaml as Record<string, unknown>).tag;
  // An empty item is null, not the tag "null".
  const items = typeof value === "string" ? value.split(/[,\s]+/u) : Array.isArray(value)
    ? value.filter(item => typeof item === "string" || typeof item === "number").map(String) : [];
  return items.map(item => normalizeTag(item)).filter((tag): tag is string => !!tag).slice(0, MAX_SUGGESTION_EXCLUDES);
}

/**
 * The tag the caret is typing in the properties, or null: an item of the
 * `tags` list, or a value of `tags: a, b` or `tags: [a, b]`. Quoted values
 * are left alone.
 */
export function tagCompletionContext(state: EditorState, pos: number): TagCompletionContext | null {
  const range = tagCompletionRange(state, pos);
  return range && { ...range, exclude: listedTags(state, range.from, range.to) };
}

/** Where a value starting at `start` ends before `limit`: before trailing space and a YAML comment. */
function valueEnd(text: string, start: number, limit: number): number {
  const value = text.slice(start, limit), comment = value.search(/[ \t]#/u);
  return start + (comment < 0 ? value : value.slice(0, comment)).replace(/[ \t]+$/u, "").length;
}

/** The same without the tags the note lists, which takes parsing the properties. */
function tagCompletionRange(state: EditorState, pos: number): Omit<TagCompletionContext, "exclude"> | null {
  const bounds = propertyBounds(state.doc);
  if (!bounds) return null;
  const line = state.doc.lineAt(pos);
  if (line.from < bounds.contentFrom || line.from >= bounds.contentTo) return null;
  const text = line.text, column = pos - line.from;
  let start: number, end: number;
  const item = /^([ \t]*)-(?:[ \t]+|$)/u.exec(text);
  if (item) {
    if (column < item[0].length) return null;
    let owner: string | null = null;
    for (let number = line.number - 1; number > 1; number--) {
      const above = state.doc.line(number);
      if (above.from < bounds.contentFrom) break;
      if (!above.text.trim() || /^[ \t]*-(?:[ \t]|$)/u.test(above.text) && indentOf(above.text) === item[1].length) continue;
      const key = /^([ \t]*)([^\s:#'"][^:]*?)[ \t]*:[ \t]*(?:#.*)?$/u.exec(above.text);
      if (key && key[1].length <= item[1].length) owner = key[2];
      break;
    }
    if (!owner || !TAG_KEYS.has(owner)) return null;
    start = item[0].length;
    end = valueEnd(text, start, text.length);
  } else {
    const inline = /^(tags|tag)[ \t]*:[ \t]*/u.exec(text);
    if (!inline || column < inline[0].length) return null;
    const flow = text[inline[0].length] === "[";
    if (flow && column === inline[0].length) return null;
    const left = Math.max(text.lastIndexOf(",", column - 1), flow ? inline[0].length : inline[0].length - 1) + 1;
    start = left + indentOf(text.slice(left));
    const stop = text.slice(column).search(flow ? /[,\]]/u : /,/u);
    end = valueEnd(text, start, stop < 0 ? text.length : column + stop);
  }
  if (column < start || column > Math.max(end, start)) return null;
  const query = text.slice(start, column).replace(/^#/u, "");
  if (/^["']/u.test(text.slice(start)) || /[\s,[\]{}]/u.test(query) || query.length > MAX_SUGGESTION_QUERY_LENGTH) return null;
  return { from: line.from + start, to: line.from + Math.max(end, column), query };
}

/** Writes a chosen tag over the one being typed. */
export function planTagCompletion(state: EditorState, tag: string): TransactionSpec | null {
  const pos = caret(state), range = pos === null ? null : tagCompletionRange(state, pos);
  if (!range) return null;
  // `-tag` and `tags:tag` are not a list item and a property: YAML needs the space.
  const insert = /[-:]$/u.test(state.sliceDoc(range.from - 1, range.from)) ? ` ${tag}` : tag;
  return { changes: { from: range.from, to: range.to, insert }, selection: { anchor: range.from + insert.length },
    userEvent: "input.complete", scrollIntoView: true };
}

interface SuggestionCompletion extends Completion {
  readonly matches: readonly number[];
}

function completionFor(item: Suggestion): SuggestionCompletion {
  return {
    label: item.label, detail: item.detail || undefined, type: `mlrt-suggest-${item.type}`, matches: item.matches,
    apply(view, completion) {
      const plan = item.type === "tag" ? planTagCompletion(view.state, item.insert) : planWikiLinkCompletion(view.state, item.insert);
      if (plan) view.dispatch({ ...plan, annotations: pickedCompletion.of(completion) });
    },
  };
}

function resultFrom(from: number, items: readonly Suggestion[] | null, context: CompletionContext): CompletionResult | null {
  if (!items?.length || context.aborted) return null;
  return { from, options: items.map(completionFor), filter: false,
    getMatch: completion => (completion as SuggestionCompletion).matches ?? [] };
}

export async function wikiLinkCompletions(context: CompletionContext): Promise<CompletionResult | null> {
  const { state, pos } = context, provider = state.facet(providerFacet);
  if (!provider || state.readOnly || caret(state) !== pos) return null;
  const link = wikiLinkCompletionContext(state, pos);
  if (!link) return null;
  return resultFrom(link.from, await provider("note", link.query, []), context);
}

export async function tagCompletions(context: CompletionContext): Promise<CompletionResult | null> {
  const { state, pos } = context, provider = state.facet(providerFacet);
  if (!provider || state.readOnly || caret(state) !== pos) return null;
  const tag = tagCompletionContext(state, pos);
  if (!tag) return null;
  return resultFrom(tag.from, await provider("tag", tag.query, tag.exclude), context);
}

const SUGGEST_TYPES = new Set(["mlrt-suggest-note", "mlrt-suggest-file", "mlrt-suggest-alias", "mlrt-suggest-tag"]);

/** Which widget style the caret's context gets: the suggest widget, or the properties' menu. */
function tooltipClass(state: EditorState): string {
  const pos = caret(state);
  return pos !== null && (wikiLinkCompletionContext(state, pos) || tagCompletionRange(state, pos))
    ? "mlrt-suggest-widget" : "mlrt-property-suggestions";
}

const SVG = "http://www.w3.org/2000/svg";
/** A small glyph before each suggestion, as the stock widget shows a kind icon. */
function renderIcon(completion: Completion, _state: EditorState, view: EditorView): Node | null {
  if (!completion.type || !SUGGEST_TYPES.has(completion.type)) return null;
  const document = view.dom.ownerDocument, icon = document.createElement("span");
  icon.className = `mlrt-suggest-icon ${completion.type}`;
  icon.setAttribute("aria-hidden", "true");
  if (completion.type === "mlrt-suggest-tag") {
    icon.textContent = "#";
    return icon;
  }
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-linejoin", "round");
  // A page with a folded corner; an alias adds an arrow, another file a filled corner.
  path.setAttribute("d", "M4 1.5h5.5L12.5 4.5v10h-8.5z M9.5 1.5v3h3");
  svg.append(path);
  if (completion.type === "mlrt-suggest-alias") {
    const arrow = document.createElementNS(SVG, "path");
    arrow.setAttribute("fill", "none");
    arrow.setAttribute("stroke", "currentColor");
    arrow.setAttribute("d", "M6 10.5h4.5 M8.5 8.5l2 2-2 2");
    svg.append(arrow);
  } else if (completion.type === "mlrt-suggest-file") {
    const corner = document.createElementNS(SVG, "path");
    corner.setAttribute("fill", "currentColor");
    corner.setAttribute("d", "M9.5 1.5v3h3z");
    svg.append(corner);
  }
  icon.append(svg);
  return icon;
}

type DeferredKey = "up" | "down" | "accept";
const MAX_HELD_KEYS = 20;
const deferredKeys = new WeakMap<EditorView, DeferredKey[]>();

/**
 * While the list waits for the host's next answer it cannot be used, and
 * the arrows and Enter would move the caret or break the line inside the
 * link. In a wikilink they are held and replayed when the answer arrives.
 */
function holdWhileWaiting(key: DeferredKey) {
  return (view: EditorView): boolean => {
    const waiting = view.dom.querySelector(".cm-tooltip-autocomplete-disabled.mlrt-suggest-widget");
    const pos = caret(view.state);
    if (!waiting || completionStatus(view.state) !== "pending" || pos === null || !wikiLinkCompletionContext(view.state, pos)) return false;
    if (key === "accept" && !waiting.querySelector("li[aria-selected]")) return false;
    const held = deferredKeys.get(view) ?? [];
    // A host that never answers would let held keys pile up; the list times out first.
    if (held.length < MAX_HELD_KEYS) held.push(key);
    deferredKeys.set(view, held);
    return true;
  };
}

/**
 * A tag typed out in full is already what the chosen suggestion would
 * write: Enter closes the list and goes on to the next item, as it would
 * with no list open.
 */
function enterOnTypedTag(view: EditorView): boolean {
  const chosen = selectedCompletion(view.state), pos = caret(view.state);
  if (chosen?.type !== "mlrt-suggest-tag" || pos === null) return false;
  const range = tagCompletionRange(view.state, pos);
  if (range && view.state.sliceDoc(range.from, range.to).replace(/^#/u, "") === chosen.label) closeCompletion(view);
  return false;
}

class SuggestionBehavior {
  private timer: number | undefined;
  private destroyed = false;
  constructor(readonly view: EditorView) {}

  update(update: ViewUpdate): void {
    const status = completionStatus(update.state), before = completionStatus(update.startState);
    const held = deferredKeys.get(this.view);
    // Held keys belong to the list as it was. Typing or moving after them would run them
    // out of order against a newer list, so they are dropped instead.
    if (held?.length && (update.docChanged || update.selectionSet)) deferredKeys.delete(this.view);
    else if (held?.length && status !== "pending") {
      deferredKeys.delete(this.view);
      if (status === "active") queueMicrotask(() => this.replay(held));
    }
    // An empty tag item opens its list with nothing chosen: Enter still ends the list.
    if (status === "active" && before !== "active" && selectedCompletionIndex(update.state) === 0) {
      const pos = caret(update.state), tag = pos === null ? null : tagCompletionRange(update.state, pos);
      if (tag && !tag.query) queueMicrotask(() => {
        if (!this.destroyed && completionStatus(this.view.state) === "active") this.view.dispatch({ effects: setSelectedCompletion(-1) });
      });
    }
    if (update.docChanged || update.selectionSet || update.focusChanged) this.suggestEmptyTag();
  }

  private replay(keys: readonly DeferredKey[]): void {
    for (const key of keys) {
      const view = this.view;
      if (this.destroyed || view.composing || view.compositionStarted || completionStatus(view.state) !== "active") return;
      if (key === "accept") { acceptCompletion(this.view); return; }
      moveCompletionSelection(key === "down")(this.view);
    }
  }

  /** On an empty item of the tags list, the list of tags opens by itself. */
  private suggestEmptyTag(): void {
    const win = this.view.dom.ownerDocument.defaultView!;
    win.clearTimeout(this.timer);
    this.timer = win.setTimeout(() => {
      const view = this.view, state = view.state, pos = caret(state);
      if (this.destroyed || !view.hasFocus || view.composing || view.compositionStarted || completionStatus(state) ||
          pos === null || !state.facet(providerFacet)) return;
      const tag = tagCompletionRange(state, pos);
      if (tag && tag.from === tag.to) startCompletion(view);
    }, 80);
  }

  destroy(): void {
    this.destroyed = true;
    this.view.dom.ownerDocument.defaultView?.clearTimeout(this.timer);
    deferredKeys.delete(this.view);
  }
}

/** Every completion this editor offers shares one configuration. */
export function createMarkdownSuggestions(readOnly = false): Extension {
  if (readOnly) return [];
  return [
    autocompletion({
      override: [propertyCompletions, tagCompletions, wikiLinkCompletions], defaultKeymap: false, icons: false,
      tooltipClass, optionClass: completion => completion.type && SUGGEST_TYPES.has(completion.type) ? "mlrt-suggest-option" : "mlrt-property-option",
      addToOptions: [{ render: renderIcon, position: 20 }],
      // Notes and tags come from the host: ask at once, so the list waits as little as it can.
      activateOnTypingDelay: 0, interactionDelay: 0, maxRenderedOptions: 50,
    }),
    Prec.highest(keymap.of([
      { key: "ArrowDown", run: holdWhileWaiting("down") },
      { key: "ArrowUp", run: holdWhileWaiting("up") },
      { key: "Enter", run: holdWhileWaiting("accept") },
      { key: "Enter", run: enterOnTypedTag },
      ...completionKeymap,
      { key: "Backspace", run: view => {
        if (view.composing || view.compositionStarted) return false;
        const plan = planWikiLinkBackspace(view.state);
        if (!plan) return false;
        view.dispatch(plan); return true;
      } },
    ])),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (view.composing || view.compositionStarted) return false;
      const plan = planWikiLinkOpen(view.state, from, to, text) ?? planWikiLinkCloseOvertype(view.state, from, to, text);
      if (!plan) return false;
      view.dispatch(plan); return true;
    }),
    ViewPlugin.fromClass(SuggestionBehavior),
  ];
}
