import assert from "node:assert/strict";
import { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, TransactionSpec } from "@codemirror/state";
import { markdownRenderTreeField } from "../editor/markdown/markdownRenderTree";
import {
  markdownSuggestionProvider, MarkdownSuggestionProvider, planTagCompletion, planWikiLinkBackspace, planWikiLinkCloseOvertype,
  planWikiLinkCompletion, planWikiLinkOpen, tagCompletionContext, tagCompletions, wikiLinkCompletionContext, wikiLinkCompletions,
} from "../editor/markdown/markdownSuggestions";
import { markdownParserExtensions } from "../editor/markdown/markdownSyntax";

/** `‸` marks the caret in these documents. */
function at(marked: string, provider: MarkdownSuggestionProvider | null = null, readOnly = false): EditorState {
  const anchor = marked.indexOf("‸");
  assert.ok(anchor >= 0);
  return EditorState.create({ doc: marked.slice(0, anchor) + marked.slice(anchor + 1), selection: { anchor },
    extensions: [markdown({ extensions: [...markdownParserExtensions] }), markdownRenderTreeField,
      markdownSuggestionProvider(provider), EditorState.readOnly.of(readOnly)] });
}
/** The document after a plan, with `‸` at the caret; null when there is no plan. */
function after(state: EditorState, plan: TransactionSpec | null): string | null {
  if (!plan) return null;
  const next = state.update(plan).state, head = next.selection.main.head, text = next.doc.toString();
  return text.slice(0, head) + "‸" + text.slice(head);
}
const typed = (marked: string, text: string): string | null => {
  const state = at(marked), pos = state.selection.main.head;
  return after(state, planWikiLinkOpen(state, pos, pos, text) ?? planWikiLinkCloseOvertype(state, pos, pos, text));
};

// The second `[` of `[[` brings its `]]`.
assert.equal(typed("See [‸", "["), "See [[‸]]");
assert.equal(typed("[‸", "["), "[[‸]]");
assert.equal(typed("See ![‸ and more", "["), "See ![[‸]] and more", "an embed, before a space");
assert.equal(typed("([‸)", "["), "([[‸]])", "before closing punctuation");
assert.equal(typed("[‸]", "["), "[[‸]]", "a `]` already there counts");
assert.equal(typed("See [‸word", "["), null, "not directly before text");
assert.equal(typed("See ‸", "["), null, "a single `[` brings nothing");
assert.equal(typed("[[‸]]", "["), null, "nor does a third");
assert.equal(typed("\\[‸", "["), null, "an escaped bracket is no link");
assert.equal(typed("`code [‸`", "["), null, "not in inline code");
assert.equal(typed("```\n[‸\n```", "["), null, "not in a code block");
{
  const state = at("[‸", null, true), pos = state.selection.main.head;
  assert.equal(planWikiLinkOpen(state, pos, pos, "["), null, "nothing in a read-only document");
}
{
  const state = EditorState.create({ doc: "[ and [", selection: { anchor: 1, head: 0 } });
  assert.equal(planWikiLinkOpen(state, 1, 1, "["), null, "not with a selection");
}
// `]` steps over the link's own closing brackets.
assert.equal(typed("[[Note‸]]", "]"), "[[Note]‸]");
assert.equal(typed("[[Note]‸]", "]"), "[[Note]]‸");
assert.equal(typed("[[Note|Label‸]]", "]"), "[[Note|Label]‸]");
assert.equal(typed("Text‸]", "]"), null, "outside a wikilink `]` is typed");
assert.equal(typed("[[a]] b‸]", "]"), null);
// Backspace in an empty link takes back the step.
assert.equal(after(at("x [[‸]] y"), planWikiLinkBackspace(at("x [[‸]] y"))), "x [‸ y");
assert.equal(planWikiLinkBackspace(at("[[a‸]]")), null);
assert.equal(planWikiLinkBackspace(at("[[[‸]]]")), null);
assert.equal(planWikiLinkBackspace(at("```\ngrid = [[‸]]\n```")), null, "in code Backspace deletes one character");
assert.equal(planWikiLinkBackspace(at("`[[‸]]`")), null);

// The link being typed.
assert.deepEqual(wikiLinkCompletionContext(at("See [[Pl‸]] now"), 8), { from: 6, to: 8, query: "Pl", closer: 8 });
assert.deepEqual(wikiLinkCompletionContext(at("[[Pl‸an#Heading|Label]]"), 4), { from: 2, to: 6, query: "Pl", closer: 20 });
assert.deepEqual(wikiLinkCompletionContext(at("[[Pl‸"), 4), { from: 2, to: 4, query: "Pl", closer: -1 });
assert.deepEqual(wikiLinkCompletionContext(at("[[Pl‸ [[x]]"), 4), { from: 2, to: 4, query: "Pl", closer: -1 }, "another link's closer is not this one's");
assert.equal(wikiLinkCompletionContext(at("[[Note|Lab‸]]"), 10), null, "the label is not the target");
assert.equal(wikiLinkCompletionContext(at("[[Note#He‸]]"), 9), null, "nor is a heading");
assert.equal(wikiLinkCompletionContext(at("[[a]] b‸"), 7), null);
assert.equal(wikiLinkCompletionContext(at("`[[a‸`"), 4), null, "not in code");

// Choosing a note.
const choose = (marked: string, insert: string) => after(at(marked), planWikiLinkCompletion(at(marked), insert));
assert.equal(choose("See [[Pl‸]] now", "Plan"), "See [[Plan]]‸ now", "the caret lands after ]]");
assert.equal(choose("See [[Pl‸", "Plan"), "See [[Plan]]‸", "a link without ]] gets one");
assert.equal(choose("[[Pl‸an#Heading]]", "projects/Plan"), "[[projects/Plan#Heading]]‸", "the rest of the link is kept");
assert.equal(choose("[[Ro‸]]", "Plan|Roadmap"), "[[Plan|Roadmap]]‸", "an alias");
assert.equal(choose("[[Ro‸#Part]]", "Plan|Roadmap"), "[[Plan#Part|Roadmap]]‸", "an alias goes after the heading");
assert.equal(choose("[[Ro‸|Mine]]", "Plan|Roadmap"), "[[Plan|Mine]]‸", "a label already written wins");
assert.equal(choose("Text‸", "Plan"), null);

// The tag being typed in the properties.
const tag = (marked: string) => {
  const state = at(marked), context = tagCompletionContext(state, state.selection.main.head);
  return context && { text: state.sliceDoc(context.from, context.to), query: context.query, exclude: context.exclude };
};
assert.deepEqual(tag("---\ntags:\n  - one\n  - pro‸\n---\nBody"), { text: "pro", query: "pro", exclude: ["one"] });
assert.deepEqual(tag("---\ntags:\n  - ‸\n  - two\n---\n"), { text: "", query: "", exclude: ["two"] });
assert.deepEqual(tag("---\ntags:\n- #pr‸\n---\n"), { text: "#pr", query: "pr", exclude: [] }, "an item at the key's indentation; a typed #");
assert.deepEqual(tag("---\ntags:\n  - pr‸oj\n---\n"), { text: "proj", query: "pr", exclude: [] }, "the whole item is replaced");
assert.deepEqual(tag("---\ntags: one, tw‸\n---\n"), { text: "tw", query: "tw", exclude: ["one"] });
assert.deepEqual(tag("---\ntags: [one, tw‸, three]\n---\n"), { text: "tw", query: "tw", exclude: ["one", "three"] });
assert.deepEqual(tag("---\ntags: [‸]\n---\n"), { text: "", query: "", exclude: [] });
assert.deepEqual(tag("---\ntags: ‸\n---\n"), { text: "", query: "", exclude: [] });
assert.equal(tag("---\naliases:\n  - pro‸\n---\n"), null, "only the tags property");
assert.equal(tag("---\ntags:\n  - \"quo‸\"\n---\n"), null, "quoted values are left alone");
assert.equal(tag("---\ntags:\n  - two words‸\n---\n"), null);
assert.equal(tag("---\ntitle: x\n---\ntags:\n  - pro‸\n"), null, "only inside the properties");
assert.equal(tag("---\nlist:\n  - a\ntags:\n  - x\nother:\n  - pro‸\n---\n"), null);
const chooseTag = (marked: string, value: string) => after(at(marked), planTagCompletion(at(marked), value));
assert.equal(chooseTag("---\ntags:\n  - pro‸\n---\n", "project"), "---\ntags:\n  - project‸\n---\n");
assert.equal(chooseTag("---\ntags:\n  - pr‸oj\n---\n", "project"), "---\ntags:\n  - project‸\n---\n");
assert.equal(chooseTag("---\ntags:\n  -‸\n---\n", "project"), "---\ntags:\n  - project‸\n---\n", "YAML needs the space after -");
assert.equal(chooseTag("---\ntags:‸\n---\n", "project"), "---\ntags: project‸\n---\n", "and after the colon");
assert.equal(chooseTag("---\ntags: [one, t‸]\n---\n", "two"), "---\ntags: [one, two‸]\n---\n");
assert.equal(chooseTag("---\ntags:\n  - pro‸ # main tags\n---\n", "project"), "---\ntags:\n  - project‸ # main tags\n---\n",
  "a comment after the tag is kept");
assert.equal(chooseTag("---\ntags: a, pro‸ # c\n---\n", "project"), "---\ntags: a, project‸ # c\n---\n");
assert.equal(tag(`---\ntags:\n  - ${"x".repeat(201)}‸\n---\n`), null, "a query longer than the host accepts asks nothing");

// The completion sources ask the provider and hand back what it says.
async function sources(): Promise<void> {
  const asked: unknown[][] = [];
  const provider: MarkdownSuggestionProvider = async (kind, query, exclude) => {
    asked.push([kind, query, [...exclude]]);
    return [{ label: "Plan", detail: "projects", insert: "Plan", type: "note", matches: [0, 2] }];
  };
  const run = (state: EditorState, source: (context: CompletionContext) => Promise<CompletionResult | null>) =>
    source(new CompletionContext(state, state.selection.main.head, false));
  const note = await run(at("See [[Pl‸]]", provider), wikiLinkCompletions);
  assert.equal(note?.from, 6);
  assert.equal(note?.filter, false, "the host ranks; the list keeps its order");
  assert.deepEqual(note?.options.map(option => [option.label, option.detail, option.type]), [["Plan", "projects", "mlrt-suggest-note"]]);
  assert.deepEqual(note?.getMatch?.(note.options[0]), [0, 2]);
  await run(at("---\ntags:\n  - a\n  - p‸\n---\n", provider), tagCompletions);
  assert.deepEqual(asked, [["note", "Pl", []], ["tag", "p", ["a"]]]);
  assert.equal(await run(at("Plain ‸text", provider), wikiLinkCompletions), null);
  assert.equal(await run(at("See [[Pl‸]]"), wikiLinkCompletions), null, "no provider, no suggestions");
  assert.equal(await run(at("See [[Pl‸]]", provider, true), wikiLinkCompletions), null, "none in a read-only document");
  assert.equal(await run(at("See [[Pl‸]]", async () => []), wikiLinkCompletions), null, "an empty answer opens no list");
  assert.equal(asked.length, 2);
}
void sources().then(() => console.log("Markdown suggestion checks passed: [[ closing, overtyping, Backspace, link and tag contexts, choosing, sources."),
  error => { console.error(error); process.exitCode = 1; });
