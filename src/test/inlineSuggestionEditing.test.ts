import assert from "node:assert/strict";
import { test } from "node:test";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, Extension, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownRenderTreeField } from "../editor/markdown/markdownRenderTree";
import { markdownParserExtensions } from "../editor/markdown/markdownSyntax";
import { linkSuggestions } from "../editor/suggest/linkSuggestions";
import { backspacePlan, typingPlan } from "../editor/suggest/suggestController";
import { markdownSuggestionProvider, MarkdownSuggestionProvider } from "../editor/suggest/suggestionProvider";
import { SuggestLists } from "../editor/suggest/suggestSource";
import { TextPlace } from "../editor/suggest/suggestPlace";
import { InlinePlan } from "../shared/inlineSuggestions";
import { Suggestion } from "../shared/noteSuggestions";
import { createTableSourceChangeFilter } from "../shared/tableSourceProtection";

/** An editor without a page: a state that takes transactions. `‸` marks the caret in its text. */
class Page {
  state: EditorState;
  steps = 0;
  constructor(marked: string, provider: MarkdownSuggestionProvider | null = null, readOnly = false, extra: Extension = []) {
    const anchor = marked.indexOf("‸");
    assert.ok(anchor >= 0);
    this.state = EditorState.create({ doc: marked.slice(0, anchor) + marked.slice(anchor + 1), selection: { anchor },
      extensions: [markdown({ extensions: [...markdownParserExtensions] }), markdownRenderTreeField,
        markdownSuggestionProvider(provider), EditorState.readOnly.of(readOnly), extra] });
  }
  dispatch(spec: TransactionSpec): void { this.state = this.state.update(spec).state; this.steps++; }
  get view(): EditorView { return this as unknown as EditorView; }
  get place(): TextPlace { return new TextPlace(this.view); }
  get marked(): string {
    const text = this.state.doc.toString(), { head } = this.state.selection.main;
    return text.slice(0, head) + "‸" + text.slice(head);
  }
  /** The text after a plan is written in one step, or null when there is none. */
  after(plan: InlinePlan | null): string | null {
    if (!plan) return null;
    this.place.write(plan, "input.type");
    assert.equal(this.steps, 1);
    return this.marked;
  }
  async lists(): Promise<SuggestLists | null> {
    const line = this.place.line();
    return await (line && linkSuggestions.context(this.view, this.place, line, null)?.load()) ?? null;
  }
}
const typed = (marked: string, text: string): string | null => {
  const page = new Page(marked);
  return page.after(typingPlan(page.place, text));
};
const backspaced = (marked: string): string | null => {
  const page = new Page(marked);
  return page.after(backspacePlan(page.place));
};

test("the second [ of [[ brings its ]]", () => {
  assert.equal(typed("See [‸", "["), "See [[‸]]");
  assert.equal(typed("[‸", "["), "[[‸]]");
  assert.equal(typed("See ![‸ and more", "["), "See ![[‸]] and more", "an embed, before a space");
  assert.equal(typed("([‸)", "["), "([[‸]])", "before closing punctuation");
  assert.equal(typed("[‸]", "["), "[[‸]]", "a `]` already there counts");
  assert.equal(typed("First\nSee [‸\nLast", "["), "First\nSee [[‸]]\nLast", "on a line in the middle");
  assert.equal(typed("See [‸word", "["), null, "not directly before text");
  assert.equal(typed("See ‸", "["), null, "a single `[` brings nothing");
  assert.equal(typed("[[‸]]", "["), null, "nor does a third");
  assert.equal(typed("\\[‸", "["), null, "an escaped bracket is no link");
  assert.equal(typed("`code [‸`", "["), null, "not in inline code");
  assert.equal(typed("```\n[‸\n```", "["), null, "not in a code block");
  const locked = new Page("[‸", null, true);
  assert.equal(typingPlan(locked.place, "["), null, "nothing in a read-only document");
  const selected = new Page("[ and [‸");
  selected.dispatch({ selection: { anchor: 1, head: 0 } });
  assert.equal(typingPlan(selected.place, "["), null, "not with a selection");
});

test("] steps over the link's own closing brackets", () => {
  assert.equal(typed("[[Note‸]]", "]"), "[[Note]‸]");
  assert.equal(typed("[[Note]‸]", "]"), "[[Note]]‸");
  assert.equal(typed("[[Note|Label‸]]", "]"), "[[Note|Label]‸]");
  assert.equal(typed("Text‸]", "]"), null, "outside a wikilink `]` is typed");
  assert.equal(typed("[[a]] b‸]", "]"), null);
});

test("Backspace in an empty link takes back the step", () => {
  assert.equal(backspaced("x [[‸]] y"), "x [‸ y");
  assert.equal(backspaced("[[a‸]]"), null);
  assert.equal(backspaced("[[[‸]]]"), null);
  assert.equal(backspaced("```\ngrid = [[‸]]\n```"), null, "in code Backspace deletes one character");
  assert.equal(backspaced("`[[‸]]`"), null);
});

const note = (label: string, insert = label): Suggestion => ({ label, detail: "projects", insert, type: "note", matches: [0, 2] });

test("a link asks the provider for what has been typed of it", async () => {
  const asked: unknown[][] = [];
  const provider: MarkdownSuggestionProvider = async (kind, query, exclude) => {
    if (kind === "title") return [];
    asked.push([kind, query, [...exclude]]);
    return [note("Plan")];
  };
  const lists = await new Page("See [[Pl‸]]", provider).lists();
  assert.deepEqual(lists?.lower.map(row => [row.label, row.detail, row.type, row.matches]), [["Plan", "projects", "note", [0, 2]]]);
  assert.deepEqual(asked, [["note", "Pl", []]]);
  assert.equal(await new Page("Plain ‸text", provider).lists(), null);
  assert.equal(await new Page("[[Note|Lab‸]]", provider).lists(), null, "the label is not the target");
  assert.equal(await new Page("[[Note#He‸]]", provider).lists(), null, "nor is a heading");
  assert.equal(await new Page("`[[a‸`", provider).lists(), null, "not in code");
  assert.equal(await new Page("See [[Pl‸]]").lists(), null, "no provider, no suggestions");
  assert.equal(await new Page("See [[Pl‸]]", provider, true).lists(), null, "none in a read-only document");
  assert.equal(asked.length, 1);
});

test("a chosen note is written in one step, with the caret after ]]", async () => {
  const choose = async (marked: string, insert: string): Promise<string> => {
    const page = new Page(marked, async kind => kind === "title" ? [] : [note("Plan", insert)]);
    assert.equal((await page.lists())!.lower[0].choose(page.place, false), "close", "the lists close");
    assert.equal(page.steps, 1);
    return page.marked;
  };
  assert.equal(await choose("See [[Pl‸]] now", "Plan"), "See [[Plan]]‸ now");
  assert.equal(await choose("One\nSee [[Pl‸\nThree", "Plan"), "One\nSee [[Plan]]‸\nThree", "a link without ]] gets one");
  assert.equal(await choose("[[Pl‸an#Heading]]", "projects/Plan"), "[[projects/Plan#Heading]]‸", "the rest of the link is kept");
  assert.equal(await choose("[[Ro‸#Part]]", "Plan|Roadmap"), "[[Plan#Part|Roadmap]]‸", "an alias goes after the heading");
  assert.equal(await choose("[[Ro‸|Mine]]", "Plan|Roadmap"), "[[Plan|Mine]]‸", "a label already written wins");
});

const title = (name: string, written: string): Suggestion => ({ label: name, detail: written, insert: written, type: "title", matches: [] });
const titlesAnd = (notes: readonly Suggestion[], asked: unknown[] = []): MarkdownSuggestionProvider => async (kind, _query, _exclude, request) => {
  if (kind !== "title") return notes;
  asked.push(request);
  return [title("Stamp", "202612301405"), title("Date", "2026-12-30 ")];
};

test("titles are offered above the notes, the first one nearest the caret", async () => {
  const asked: unknown[] = [], page = new Page("# Part\n\nSee [[‸]]", titlesAnd([note("Plan")], asked)), lists = await page.lists();
  assert.deepEqual(lists?.upper?.map(row => [row.label, row.detail]), [["Date", "2026-12-30"], ["Stamp", "202612301405"]]);
  assert.deepEqual(asked, [{ line: 2, selection: "", template: undefined }]);
  assert.equal(lists!.upper![0].choose(page.place, false), "more", "the lists stay open for more to be typed");
  assert.equal(page.steps, 1);
  assert.equal(page.marked, "# Part\n\nSee [[2026-12-30 ‸]]");
});

test("a link with a title from a template is finished by the first row, and so is one no note matches", async () => {
  const rows = (lists: SuggestLists | null): string[] => lists!.lower.map(row => `${row.type} ${row.label}`);
  const page = new Page("[[‸]]", titlesAnd([note("Plan"), note("2026-12-30 Old")]));
  assert.deepEqual(rows(await page.lists()), ["note Plan", "note 2026-12-30 Old"]);
  (await page.lists())!.upper![0].choose(page.place, false);
  assert.deepEqual(rows(await page.lists()), ["new 2026-12-30", "note Plan", "note 2026-12-30 Old"]);
  page.dispatch({ changes: { from: 13, insert: "Standup" }, selection: { anchor: 20 } });
  const lists = await page.lists();
  assert.equal(rows(lists)[0], "new 2026-12-30 Standup");
  assert.equal(lists!.lower[0].choose(page.place, false), "close");
  assert.equal(page.marked, "[[2026-12-30 Standup]]‸");

  assert.deepEqual(rows(await new Page("[[Nothing like it‸]]", titlesAnd([])).lists()), ["new Nothing like it"]);
  assert.deepEqual(rows(await new Page("[[plan‸]]", titlesAnd([note("Plan")])).lists()), ["note Plan"], "a typed name goes on finding notes");
  assert.deepEqual(rows(await new Page("[[‸]]", titlesAnd([])).lists()), [], "an empty link names nothing");
});

test("a title that names an existing note links it", async () => {
  const page = new Page("[[‸]]", titlesAnd([note("2026-12-30")]));
  (await page.lists())!.upper![0].choose(page.place, false);
  assert.deepEqual((await page.lists())!.lower.map(row => row.type), ["note"]);
});

test("beside a table at the text's start or end a command writes on a line of its own", () => {
  const table = "| a | b |\n| --- | --- |\n| x | [[y |", write = (marked: string): string => {
    const page = new Page(marked, null, false, [createTableSourceChangeFilter()]);
    assert.deepEqual(page.place.selected(), { text: "", from: 0, to: 0 });
    page.place.write({ edits: [{ from: 0, to: 0, insert: "[[2026-12-30]]" }], caret: 14 }, "input.complete");
    assert.equal(page.steps, 1);
    return page.marked;
  };
  assert.equal(write(`${table}‸`), `${table}\n[[2026-12-30]]‸`);
  assert.equal(write(`‸${table}`), `[[2026-12-30]]‸\n${table}`);
  assert.equal(new Page(`${table}\n\nmore‸`).place.selected()!.text, "more");
});
