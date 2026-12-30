import {
  autocompletion, closeCompletion, Completion, CompletionContext, CompletionResult, completionKeymap, completionStatus,
  pickedCompletion, selectedCompletion, selectedCompletionIndex, setSelectedCompletion, startCompletion,
} from "@codemirror/autocomplete";
import { EditorState, Extension, Prec, TransactionSpec } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { parse } from "yaml";
import { normalizeTag } from "../../shared/noteMetadata";
import { MAX_SUGGESTION_EXCLUDES, MAX_SUGGESTION_QUERY_LENGTH, Suggestion } from "../../shared/noteSuggestions";
import { createInlineSuggestions } from "../suggest/suggestController";
import { suggestIcon } from "../suggest/suggestIcon";
import { suggestionProviderFacet } from "../suggest/suggestionProvider";
import { propertyBounds, propertyCompletions } from "./markdownProperties";

/**
 * Suggestions in a note's properties, by CodeMirror's own completion: tags
 * for its `tags` property, in the stock editor's suggest widget, and the
 * property names the properties block offers. Tags come from the host, and
 * without a provider there are none. What is suggested anywhere else, in the
 * text and in table cells, is in `src/editor/suggest/`.
 */

/** The single caret, or null for a selection or several cursors. */
function caret(state: EditorState): number | null {
  const { ranges, main } = state.selection;
  return ranges.length === 1 && main.empty ? main.head : null;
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

/** The type of a tag's completion, apart from the property names. */
const TAG = "tag";

interface SuggestionCompletion extends Completion {
  readonly matches: readonly number[];
}

function completionFor(item: Suggestion): SuggestionCompletion {
  return {
    label: item.label, detail: item.detail || undefined, type: TAG, matches: item.matches,
    apply(view, completion) {
      const plan = planTagCompletion(view.state, item.insert);
      if (plan) view.dispatch({ ...plan, annotations: pickedCompletion.of(completion) });
    },
  };
}

function resultFrom(from: number, items: readonly Suggestion[] | null, context: CompletionContext): CompletionResult | null {
  if (!items?.length || context.aborted) return null;
  return { from, options: items.map(completionFor), filter: false,
    getMatch: completion => (completion as SuggestionCompletion).matches ?? [] };
}

export async function tagCompletions(context: CompletionContext): Promise<CompletionResult | null> {
  const { state, pos } = context, provider = state.facet(suggestionProviderFacet);
  if (!provider || state.readOnly || caret(state) !== pos) return null;
  const tag = tagCompletionContext(state, pos);
  if (!tag) return null;
  return resultFrom(tag.from, await provider("tag", tag.query, tag.exclude), context);
}

/** Which widget style the caret's context gets: the suggest widget, or the properties' menu. */
function tooltipClass(state: EditorState): string {
  const pos = caret(state);
  return pos !== null && tagCompletionRange(state, pos) ? "mlrt-suggest-widget" : "mlrt-property-suggestions";
}

/**
 * A tag typed out in full is already what the chosen suggestion would
 * write: Enter closes the list and goes on to the next item, as it would
 * with no list open.
 */
function enterOnTypedTag(view: EditorView): boolean {
  const chosen = selectedCompletion(view.state), pos = caret(view.state);
  if (chosen?.type !== TAG || pos === null) return false;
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
    // An empty tag item opens its list with nothing chosen: Enter still ends the list.
    if (status === "active" && before !== "active" && selectedCompletionIndex(update.state) === 0) {
      const pos = caret(update.state), tag = pos === null ? null : tagCompletionRange(update.state, pos);
      if (tag && !tag.query) queueMicrotask(() => {
        if (!this.destroyed && completionStatus(this.view.state) === "active") this.view.dispatch({ effects: setSelectedCompletion(-1) });
      });
    }
    if (update.docChanged || update.selectionSet || update.focusChanged) this.suggestEmptyTag();
  }

  /** On an empty item of the tags list, the list of tags opens by itself. */
  private suggestEmptyTag(): void {
    const win = this.view.dom.ownerDocument.defaultView!;
    win.clearTimeout(this.timer);
    this.timer = win.setTimeout(() => {
      const view = this.view, state = view.state, pos = caret(state);
      if (this.destroyed || !view.hasFocus || view.composing || view.compositionStarted || completionStatus(state) ||
          pos === null || !state.facet(suggestionProviderFacet)) return;
      const tag = tagCompletionRange(state, pos);
      if (tag && tag.from === tag.to) startCompletion(view);
    }, 80);
  }

  destroy(): void {
    this.destroyed = true;
    this.view.dom.ownerDocument.defaultView?.clearTimeout(this.timer);
  }
}

/** Everything this editor suggests: in the properties here, and elsewhere by the shared controller. */
export function createMarkdownSuggestions(readOnly = false): Extension {
  if (readOnly) return [];
  return [
    createInlineSuggestions(),
    autocompletion({
      override: [propertyCompletions, tagCompletions], defaultKeymap: false, icons: false,
      tooltipClass, optionClass: completion => completion.type === TAG ? "mlrt-suggest-option" : "mlrt-property-option",
      addToOptions: [{ render: (completion, _state, view) => completion.type === TAG ? suggestIcon(view.dom.ownerDocument, "tag") : null, position: 20 }],
      // Tags come from the host: ask at once, so the list waits as little as it can.
      activateOnTypingDelay: 0, interactionDelay: 0, maxRenderedOptions: 50,
    }),
    Prec.highest(keymap.of([{ key: "Enter", run: enterOnTypedTag }, ...completionKeymap])),
    ViewPlugin.fromClass(SuggestionBehavior),
  ];
}
