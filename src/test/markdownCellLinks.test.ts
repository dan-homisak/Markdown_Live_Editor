import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownCellPresentation } from "../editor/table/markdownCellPresentation";
import { markdownCellParser, markdownRenderingParser } from "../editor/markdown/markdownSyntax";
import { markdownLinkDefinitions } from "../shared/markdownLinkValidation";
import { findTableCellLink } from "../shared/tableCellLinks";
import { parseMarkdownTables } from "../shared/tableModel";

const shown = (value: string): string => markdownCellPresentation(value).map(run => run.text).join("");

test("a wikilink in a cell shows its alias, whichever way its pipe is written", () => {
  assert.equal(shown("See [[Note\\|Alias]]."), "See Alias.");
  assert.equal(shown("See [[Note|Alias]]."), "See Alias.", "written as an entity, the pipe is shown as itself");
  assert.equal(shown("[[Note#Part\\|A \\| B]]"), "A \\| B", "only the first pipe divides; the next belongs to the alias");
  assert.equal(shown("[[Note]]"), "Note");
  assert.equal(shown("`[[Note\\|Alias]]`"), "[[Note\\|Alias]]", "code keeps its text");
});

test("outside a table the pipe of a wikilink is not escaped", () => {
  const target = (parser: typeof markdownRenderingParser, text: string): string | null => {
    let found: string | null = null;
    parser.parse(text).iterate({ enter(node) { if (node.name === "WikiTarget") found = text.slice(node.from, node.to); } });
    return found;
  };
  assert.equal(target(markdownRenderingParser, "[[Note\\|Alias]]"), "Note\\|Alias", "as before");
  assert.equal(target(markdownCellParser, "[[Note\\|Alias]]"), "Note");
  assert.equal(target(markdownCellParser, "[[Note|Alias]]"), "Note");
});

const linkRuns = (value: string): [string, string | undefined][] => {
  const drawn = new Map<unknown, [string, string | undefined]>();
  for (const { link, text } of markdownCellPresentation(value)) {
    if (link) drawn.set(link, [(drawn.get(link)?.[0] ?? "") + text, link.note]);
  }
  return Array.from(drawn.values());
};

test("the links of a cell are drawn as one piece each, and a wikilink names its note", () => {
  assert.deepEqual(linkRuns("See [[projects/Plan#Part\\|the plan]], [a **bold** site](https://example.test) and [[Other]]"),
    [["the plan", "projects/Plan"], ["a bold site", undefined], ["Other", "Other"]]);
  assert.deepEqual(linkRuns("https://example.test"), [["https://example.test", undefined]]);
  assert.deepEqual(linkRuns("`[[Code]]` and ![[Embed]]"), []);
});

test("the host finds the link of a cell again in the document's own table", () => {
  const text = ["before", "", "| [[Head]] | b |", "| --- | --- |", "| a&#124;b [[Note\\|Alias]] | [x][ref] |", "| short |", "", "[ref]: https://example.test"].join("\n");
  const tables = parseMarkdownTables(text), tree = markdownRenderingParser.parse(text), table = tables[0].from;
  const find = (row: number, column: number, position: number, from = table) =>
    findTableCellLink(tables, { table: from, row, column }, position, () => markdownLinkDefinitions(text, tree, tables));
  assert.equal(find(0, 0, 0)?.destination, "Head");
  const note = find(1, 0, 4);
  assert.deepEqual([note?.destination, note?.from, note?.to, note?.kind], ["Note", 4, 19, "wiki"], "ranges are in the text the cell shows");
  assert.equal(find(1, 0, 1), null);
  assert.equal(find(1, 1, 0)?.destination, "https://example.test", "a reference is defined outside the table");
  for (const missing of [find(2, 1, 0), find(3, 0, 0), find(1, 2, 0), find(0, 0, 0, table + 1)]) assert.equal(missing, null);
});
