import assert from "node:assert/strict";
import { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, TransactionSpec } from "@codemirror/state";
import { markdownRenderTreeField } from "../editor/markdown/markdownRenderTree";
import { planTagCompletion, tagCompletionContext, tagCompletions } from "../editor/markdown/markdownSuggestions";
import { markdownParserExtensions } from "../editor/markdown/markdownSyntax";
import { markdownSuggestionProvider, MarkdownSuggestionProvider } from "../editor/suggest/suggestionProvider";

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

// The completion source asks the provider and hands back what it says.
async function sources(): Promise<void> {
  const asked: unknown[][] = [];
  const provider: MarkdownSuggestionProvider = async (kind, query, exclude) => {
    asked.push([kind, query, [...exclude]]);
    return [{ label: "project", detail: "", insert: "project", type: "tag", matches: [0, 1] }];
  };
  const run = (state: EditorState): Promise<CompletionResult | null> =>
    tagCompletions(new CompletionContext(state, state.selection.main.head, false));
  const typing = "---\ntags:\n  - a\n  - p‸\n---\n";
  const tags = await run(at(typing, provider));
  assert.equal(tags?.from, 20);
  assert.equal(tags?.filter, false, "the host ranks; the list keeps its order");
  assert.deepEqual(tags?.options.map(option => [option.label, option.detail, option.type]), [["project", undefined, "tag"]]);
  assert.deepEqual(tags?.getMatch?.(tags.options[0]), [0, 1]);
  assert.deepEqual(asked, [["tag", "p", ["a"]]]);
  assert.equal(await run(at("Plain ‸text", provider)), null);
  assert.equal(await run(at(typing)), null, "no provider, no suggestions");
  assert.equal(await run(at(typing, provider, true)), null, "none in a read-only document");
  assert.equal(await run(at(typing, async () => [])), null, "an empty answer opens no list");
  assert.equal(asked.length, 1);
}
void sources().then(() => console.log("Markdown suggestion checks passed: tag contexts, choosing, the completion source."),
  error => { console.error(error); process.exitCode = 1; });
