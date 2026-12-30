import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownCellPresentation } from "../editor/table/markdownCellPresentation";
import { markdownCellParser, markdownRenderingParser } from "../editor/markdown/markdownSyntax";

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
